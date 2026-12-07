/**
 * Mutual-exclusion control state machine, HID auto-yielding,
 * 30s single-use stream ticket registry, authEpoch revocation,
 * and 15s bridge disconnect grace timer.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  ComputerError,
  type ActiveStreamSession,
  type AuthEpochValue,
  type ControlMode,
  type ContextControlMode,
  type IssuedStreamTicket,
  type RevokeFilter,
  type StreamTicketBinding,
} from "./types.ts";

export interface ControlStateOptions {
  readonly hidYieldSeconds?: number;
  readonly hidWaitTimeoutMs?: number;
  readonly hidPollIntervalMs?: number;
  readonly ticketTtlMs?: number;
  readonly bridgeDisconnectGraceMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly onStateChange?: (mode: ControlMode, previous: ControlMode, reason: string) => void;
  readonly onRevokeStreams?: (sessionIds: readonly string[], reason: string) => void;
  readonly onEmergencyCleanup?: (reason: string) => void;
}

export interface BotActionProbe {
  readonly screenLocked: boolean;
  readonly tccReady: boolean;
  readonly hidIdleSeconds: number;
  readonly humanIdleSeconds?: number;
  readonly humanActive?: boolean;
}

export interface BotActionLease {
  readonly release: () => void;
}

interface StoredTicket extends IssuedStreamTicket {
  readonly ticketBuf: Buffer;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function canonicalizeAuthEpoch(epoch: AuthEpochValue): string {
  if (typeof epoch === "string" || typeof epoch === "number") {
    return String(epoch);
  }
  const keys = Object.keys(epoch).sort() as Array<keyof typeof epoch>;
  const normalized: Record<string, string | number> = {};
  for (const key of keys) {
    const val = epoch[key];
    if (val !== undefined) {
      normalized[key] = val;
    }
  }
  return JSON.stringify(normalized);
}

export function authEpochsEqual(a: AuthEpochValue, b: AuthEpochValue): boolean {
  return canonicalizeAuthEpoch(a) === canonicalizeAuthEpoch(b);
}

export function toContextControlMode(mode: ControlMode): ContextControlMode {
  return mode === "estop" ? "idle" : mode;
}

export class ControlStateMachine {
  private currentMode: ControlMode = "idle";
  private takeoverActor: string | null = null;
  private botWaitAbort: AbortController | null = null;
  private botLeaseCount = 0;

  private readonly hidYieldSeconds: number;
  private readonly hidWaitTimeoutMs: number;
  private readonly hidPollIntervalMs: number;
  private readonly ticketTtlMs: number;
  private readonly bridgeDisconnectGraceMs: number;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;

  private readonly stateListeners = new Set<(mode: ControlMode, previous: ControlMode, reason: string) => void>();
  private readonly revokeListeners = new Set<(sessionIds: readonly string[], reason: string) => void>();
  private readonly cleanupListeners = new Set<(reason: string) => void>();

  private readonly pendingTickets = new Map<string, StoredTicket>();
  private readonly activeSessions = new Map<string, ActiveStreamSession>();
  private bridgeGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private bridgeConnected = false;

  constructor(options: ControlStateOptions = {}) {
    this.hidYieldSeconds = options.hidYieldSeconds ?? 3;
    this.hidWaitTimeoutMs = options.hidWaitTimeoutMs ?? 15_000;
    this.hidPollIntervalMs = options.hidPollIntervalMs ?? 250;
    this.ticketTtlMs = options.ticketTtlMs ?? 30_000;
    this.bridgeDisconnectGraceMs = options.bridgeDisconnectGraceMs ?? 15_000;
    this.now = options.now ?? (() => Date.now());
    this.sleepFn = options.sleep ?? defaultSleep;
    if (options.onStateChange) this.stateListeners.add(options.onStateChange);
    if (options.onRevokeStreams) this.revokeListeners.add(options.onRevokeStreams);
    if (options.onEmergencyCleanup) this.cleanupListeners.add(options.onEmergencyCleanup);
  }

  get mode(): ControlMode {
    return this.currentMode;
  }

  get isBridgeConnected(): boolean {
    return this.bridgeConnected;
  }

  get activeTakeoverActor(): string | null {
    return this.takeoverActor;
  }

  onStateChange(listener: (mode: ControlMode, previous: ControlMode, reason: string) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onRevokeStreams(listener: (sessionIds: readonly string[], reason: string) => void): () => void {
    this.revokeListeners.add(listener);
    return () => this.revokeListeners.delete(listener);
  }

  onEmergencyCleanup(listener: (reason: string) => void): () => void {
    this.cleanupListeners.add(listener);
    return () => this.cleanupListeners.delete(listener);
  }

  private transition(next: ControlMode, reason: string): void {
    if (this.currentMode === next) return;
    const prev = this.currentMode;
    this.currentMode = next;
    for (const listener of this.stateListeners) {
      try {
        listener(next, prev, reason);
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private emitEmergencyCleanup(reason: string): void {
    for (const listener of this.cleanupListeners) {
      try {
        listener(reason);
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private emitRevoke(sessionIds: readonly string[], reason: string): void {
    if (sessionIds.length === 0) return;
    for (const listener of this.revokeListeners) {
      try {
        listener(sessionIds, reason);
      } catch {
        // Isolate listener failures.
      }
    }
  }

  /**
   * Acquire exclusive Bot GUI execution lease.
   * Enforces screen-lock, TCC readiness, takeover/estop lockout, and HID-active yielding.
   */
  async beginBotAction(probe: () => Promise<BotActionProbe> | BotActionProbe): Promise<BotActionLease> {
    this.assertBotAllowed();

    const startedAt = this.now();
    let yielded = false;

    while (true) {
      this.assertBotAllowed();
      const status = await probe();
      if (status.screenLocked) {
        if (yielded && this.currentMode === "yielding") {
          this.transition("idle", "screen-locked");
        }
        throw new ComputerError("computer/screen-locked", "Mac screen is locked; Layer 2 GUI control is unavailable");
      }
      if (!status.tccReady) {
        if (yielded && this.currentMode === "yielding") {
          this.transition("idle", "permission-missing");
        }
        throw new ComputerError(
          "computer/permission-missing",
          "macOS Screen Recording or Accessibility TCC permission is missing",
        );
      }

      const effectiveIdle = status.humanIdleSeconds ?? status.hidIdleSeconds;
      const hostBusy = status.humanActive === true || effectiveIdle < this.hidYieldSeconds;

      if (!hostBusy) {
        this.assertBotAllowed();
        this.botLeaseCount += 1;
        this.transition("bot_active", yielded ? "hid-idle-resumed" : "bot-action-start");
        let released = false;
        return {
          release: () => {
            if (released) return;
            released = true;
            this.botLeaseCount = Math.max(0, this.botLeaseCount - 1);
            if (this.botLeaseCount === 0 && this.currentMode === "bot_active") {
              this.transition("idle", "bot-action-complete");
            }
          },
        };
      }

      const elapsed = this.now() - startedAt;
      if (elapsed >= this.hidWaitTimeoutMs) {
        if (this.currentMode === "yielding") {
          this.transition("idle", "hid-yield-timeout");
        }
        throw new ComputerError(
          "computer/host-busy",
          `Host user is actively using Mac (HID idle ${effectiveIdle.toFixed(1)}s < ${this.hidYieldSeconds}s); Bot yielded`,
          { hidIdleSeconds: effectiveIdle, waitedMs: elapsed },
        );
      }

      if (!yielded) {
        yielded = true;
        this.transition("yielding", "host-hid-active");
      }

      const waitMs = Math.min(this.hidPollIntervalMs, Math.max(1, this.hidWaitTimeoutMs - elapsed));
      const ac = new AbortController();
      this.botWaitAbort = ac;
      try {
        await this.sleepFn(waitMs, ac.signal);
      } catch {
        // Aborted by takeover, estop, or disconnect.
        this.assertBotAllowed();
        throw new ComputerError("computer/host-busy", "Bot GUI action interrupted while yielding");
      } finally {
        if (this.botWaitAbort === ac) {
          this.botWaitAbort = null;
        }
      }
    }
  }

  private assertBotAllowed(): void {
    if (this.currentMode === "human_takeover") {
      throw new ComputerError("computer/takeover-active", "Human takeover is active; Bot GUI input is suspended");
    }
    if (this.currentMode === "estop") {
      throw new ComputerError("computer/unavailable", "Emergency stop is active; release or clear estop before resuming Bot actions");
    }
  }

  /** Switch into human takeover mode (suspends Bot GUI input & enables remote input forwarding). */
  requestTakeover(actor = "admin"): ControlMode {
    this.takeoverActor = actor;
    this.botLeaseCount = 0;
    this.botWaitAbort?.abort();
    this.botWaitAbort = null;
    this.transition("human_takeover", `takeover:${actor}`);
    return this.currentMode;
  }

  /** Release human takeover (or clear estop) back to idle. */
  releaseTakeover(actor = "admin"): ControlMode {
    this.takeoverActor = null;
    this.botLeaseCount = 0;
    this.transition("idle", `release:${actor}`);
    return this.currentMode;
  }

  /** Emergency stop: abort waiting Bot loops, release modifiers, kill execs, and downgrade to read-only. */
  triggerEstop(reason = "estop"): ControlMode {
    this.takeoverActor = null;
    this.botLeaseCount = 0;
    this.botWaitAbort?.abort();
    this.botWaitAbort = null;
    this.transition("estop", reason);
    this.emitEmergencyCleanup(reason);
    return this.currentMode;
  }

  clearEstop(reason = "estop-cleared"): ControlMode {
    if (this.currentMode === "estop") {
      this.transition("idle", reason);
    }
    return this.currentMode;
  }

  /** Accepts remote mouse/key upstream events ONLY when human_takeover is active. */
  canAcceptRemoteInput(): boolean {
    return this.currentMode === "human_takeover";
  }

  // MARK: - Stream Ticket Registry (30s TTL, Single-Use, Bound to Identity + authEpoch)

  pruneExpiredTickets(): number {
    const current = this.now();
    let removed = 0;
    for (const [sessionId, ticket] of this.pendingTickets) {
      if (current >= ticket.expiresAt) {
        this.pendingTickets.delete(sessionId);
        removed += 1;
      }
    }
    return removed;
  }

  issueStreamTicket(binding: StreamTicketBinding): IssuedStreamTicket {
    this.pruneExpiredTickets();
    if (!binding.accountId || !binding.deviceId || !binding.registrationId) {
      throw new ComputerError(
        "computer/invalid-argument",
        "stream ticket requires accountId, deviceId, and registrationId",
      );
    }
    const sessionId = binding.sessionId && binding.sessionId.trim().length > 0
      ? binding.sessionId.trim()
      : "cs_" + randomBytes(16).toString("hex");
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + this.ticketTtlMs;

    const stored: StoredTicket = {
      sessionId,
      ticket,
      ticketBuf: Buffer.from(ticket, "utf8"),
      expiresAt,
      accountId: binding.accountId,
      deviceId: binding.deviceId,
      registrationId: binding.registrationId,
      authEpoch: binding.authEpoch,
    };
    this.pendingTickets.set(sessionId, stored);

    return {
      sessionId: stored.sessionId,
      ticket: stored.ticket,
      expiresAt: stored.expiresAt,
      accountId: stored.accountId,
      deviceId: stored.deviceId,
      registrationId: stored.registrationId,
      authEpoch: stored.authEpoch,
    };
  }

  /**
   * Atomically verify and consume a single-use stream ticket.
   * Rejects unknown, expired, mismatched, or already-consumed tickets.
   */
  consumeStreamTicket(sessionId: string, ticket: string): ActiveStreamSession {
    this.pruneExpiredTickets();
    if (!sessionId || !ticket) {
      throw new ComputerError("computer/auth-failed", "Missing sessionId or ticket");
    }
    const stored = this.pendingTickets.get(sessionId);
    if (!stored) {
      throw new ComputerError("computer/auth-failed", "Invalid, expired, or already consumed stream ticket");
    }
    // Delete immediately for strict single-use semantics (even on bad-ticket probe).
    this.pendingTickets.delete(sessionId);

    const nowMs = this.now();
    if (nowMs >= stored.expiresAt) {
      throw new ComputerError("computer/auth-failed", "Stream ticket expired");
    }

    const providedBuf = Buffer.from(ticket, "utf8");
    const match = providedBuf.length === stored.ticketBuf.length
      && timingSafeEqual(providedBuf, stored.ticketBuf);
    if (!match) {
      throw new ComputerError("computer/auth-failed", "Stream ticket mismatch");
    }

    const session: ActiveStreamSession = {
      sessionId: stored.sessionId,
      accountId: stored.accountId,
      deviceId: stored.deviceId,
      registrationId: stored.registrationId,
      authEpoch: stored.authEpoch,
      connectedAt: nowMs,
    };
    this.activeSessions.set(session.sessionId, session);
    return session;
  }

  unregisterStreamSession(sessionId: string): void {
    this.activeSessions.delete(sessionId);
    // If the last stream disconnects during human_takeover, safely release takeover back to idle.
    if (this.activeSessions.size === 0 && this.currentMode === "human_takeover") {
      this.takeoverActor = null;
      this.transition("idle", "all-streams-closed");
    }
  }

  getActiveSessions(): readonly ActiveStreamSession[] {
    return [...this.activeSessions.values()];
  }

  getPendingTicketCount(): number {
    this.pruneExpiredTickets();
    return this.pendingTickets.size;
  }

  /**
   * Revoke pending tickets and active stream sessions matching filter.
   * If `currentAuthEpoch` semantics are desired (kick any stale epoch != latest),
   * use `revokeStaleAuthEpoch()`.
   */
  revokeStreams(filter: RevokeFilter): string[] {
    const reason = filter.reason ?? "revoked";
    const matches = (entry: {
      sessionId: string;
      accountId: string;
      deviceId: string;
      registrationId: string;
      authEpoch: AuthEpochValue;
    }): boolean => {
      if (filter.all) return true;
      if (filter.sessionId !== undefined && entry.sessionId !== filter.sessionId) return false;
      if (filter.accountId !== undefined && entry.accountId !== filter.accountId) return false;
      if (filter.deviceId !== undefined && entry.deviceId !== filter.deviceId) return false;
      if (filter.registrationId !== undefined && entry.registrationId !== filter.registrationId) return false;
      if (filter.authEpoch !== undefined && !authEpochsEqual(entry.authEpoch, filter.authEpoch)) return false;
      return (
        filter.sessionId !== undefined
        || filter.accountId !== undefined
        || filter.deviceId !== undefined
        || filter.registrationId !== undefined
        || filter.authEpoch !== undefined
      );
    };

    for (const [sid, ticket] of this.pendingTickets) {
      if (matches(ticket)) {
        this.pendingTickets.delete(sid);
      }
    }

    const revokedSessionIds: string[] = [];
    for (const [sid, session] of this.activeSessions) {
      if (matches(session)) {
        this.activeSessions.delete(sid);
        revokedSessionIds.push(sid);
      }
    }

    if (revokedSessionIds.length > 0) {
      if (this.activeSessions.size === 0 && this.currentMode === "human_takeover") {
        this.takeoverActor = null;
        this.transition("idle", `takeover-revoked:${reason}`);
        this.emitEmergencyCleanup(`takeover-revoked:${reason}`);
      }
      this.emitRevoke(revokedSessionIds, reason);
    }

    return revokedSessionIds;
  }

  /**
   * Revoke all pending tickets and active stream sessions for an account (or all accounts)
   * whose bound authEpoch no longer equals `currentAuthEpoch`.
   */
  revokeStaleAuthEpoch(
    currentAuthEpoch: AuthEpochValue,
    scope: { accountId?: string; reason?: string } = {},
  ): string[] {
    const reason = scope.reason ?? "auth-epoch-changed";
    for (const [sid, ticket] of this.pendingTickets) {
      if (scope.accountId && ticket.accountId !== scope.accountId) continue;
      if (!authEpochsEqual(ticket.authEpoch, currentAuthEpoch)) {
        this.pendingTickets.delete(sid);
      }
    }
    const revokedSessionIds: string[] = [];
    for (const [sid, session] of this.activeSessions) {
      if (scope.accountId && session.accountId !== scope.accountId) continue;
      if (!authEpochsEqual(session.authEpoch, currentAuthEpoch)) {
        this.activeSessions.delete(sid);
        revokedSessionIds.push(sid);
      }
    }
    if (revokedSessionIds.length > 0) {
      if (this.activeSessions.size === 0 && this.currentMode === "human_takeover") {
        this.takeoverActor = null;
        this.transition("idle", `takeover-revoked:${reason}`);
        this.emitEmergencyCleanup(`takeover-revoked:${reason}`);
      }
      this.emitRevoke(revokedSessionIds, reason);
    }
    return revokedSessionIds;
  }

  revokeAllStreams(reason = "revoked-all"): string[] {
    return this.revokeStreams({ all: true, reason });
  }

  // MARK: - Reverse Bridge Connectivity & 15s Grace Revocation

  onBridgeConnected(): void {
    this.bridgeConnected = true;
    if (this.bridgeGraceTimer) {
      clearTimeout(this.bridgeGraceTimer);
      this.bridgeGraceTimer = null;
    }
  }

  onBridgeDisconnected(): void {
    this.bridgeConnected = false;
    if (this.bridgeGraceTimer) return;
    this.bridgeGraceTimer = setTimeout(() => {
      this.bridgeGraceTimer = null;
      if (this.bridgeConnected) return;
      this.handleBridgeGraceExpired();
    }, this.bridgeDisconnectGraceMs);
    this.bridgeGraceTimer.unref?.();
  }

  private handleBridgeGraceExpired(): void {
    const reason = "bridge-disconnected-grace-expired";
    this.botWaitAbort?.abort();
    this.botWaitAbort = null;
    this.takeoverActor = null;
    this.botLeaseCount = 0;
    if (this.currentMode !== "idle") {
      this.transition("idle", reason);
    }
    this.revokeAllStreams(reason);
    this.emitEmergencyCleanup(reason);
  }

  dispose(): void {
    if (this.bridgeGraceTimer) {
      clearTimeout(this.bridgeGraceTimer);
      this.bridgeGraceTimer = null;
    }
    this.botWaitAbort?.abort();
    this.botWaitAbort = null;
    this.revokeAllStreams("daemon-shutdown");
  }
}

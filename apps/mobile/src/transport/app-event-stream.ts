/**
 * Unified Gateway lightweight App event stream client (`app-events/v1`, CET-20 D5/D6).
 *
 * Pure TypeScript (zero React Native imports) so `node --test` drives full
 * Gateway ↔ App loopback integration tests directly against `startPlatform`.
 *
 * Guarantees:
 *  - Single public WSS connection to `/api/v1/app/events` (no Tailscale required).
 *  - Query-free URL; first-frame `event/auth` with platform login token + device PoP.
 *  - Silent downgrade to `"unsupported"` on legacy Gateways lacking `app-events/v1`
 *    or answering 404/405/501 (no errors, no retry storms).
 *  - Cursor persistence scoped by `SHA-256([platformOrigin, accountId])`, wiped on
 *    logout, account switch, registration change, or auth-revoked close codes.
 *  - Replay signals (`replay: true`) buffered until `event/replay-end` and committed
 *    via `notificationCenter.ingestReplayBatch(...)` (D6: silent unread + 1 aggregated
 *    alert for unexpired urgent pending/confirm cards).
 */
import {
  APP_EVENT_STREAM_CLOSE_CODES,
  APP_EVENT_STREAM_HEARTBEAT_MS,
  APP_EVENT_STREAM_PATH,
  parseAppEventServerFrame,
  utf8,
  type AppEventBotGroupTarget,
  type AppEventBotTarget,
  type AppEventClientState,
  type AppEventDshTarget,
  type AppEventSignalFrame,
} from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import { PRIVATE_CHAT_V2 } from "../chat/private-chat-variant.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { PublicWssSocket, PublicWssTransport } from "../contracts/transport.ts";
import type { DefaultNetworkState } from "../native/default-network.ts";
import type {
  NotificationCenter,
  NotificationKind,
  NotificationSignal,
} from "../store/notification-center.ts";
import { botTargetKey, groupTargetKey, hostTargetKey } from "../store/notification-prefs.ts";

const CURSOR_STORAGE_PREFIX = "dsh-mobile.app-events.cursor.v1.";
const DEFAULT_MIN_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;
const DEFAULT_WATCHDOG_MULTIPLIER = 2.5;
const LOCAL_CLOSE_REASON_RE = /^(?:background|network-offline|invalidated|stopped|scope-changed)$/;

export type AppEventStreamStatus =
  | "idle"
  | "probing"
  | "connecting"
  | "connected"
  | "unsupported"
  | "stopped";

export interface AppEventStreamSnapshot {
  readonly status: AppEventStreamStatus;
  readonly lastSeq: number;
  readonly accountId: string | null;
  readonly registrationId: string | null;
  readonly truncated: boolean;
  readonly lastError?: string;
}

export interface AppEventSourceLabelResolvers {
  readonly host: (hostId: string) => string;
  readonly bot: (nodeId: string, botId: string) => string;
  readonly group: (nodeId: string, groupId: string, shared: boolean) => string;
}

export interface AppEventStreamOptions {
  readonly account: Pick<
    PlatformAccountClient,
    | "getAuthorizedSession"
    | "getPlatformOrigin"
    | "currentGeneration"
    | "getAppEventsCapabilities"
    | "createAppEventAuthFrame"
  >;
  readonly transport: PublicWssTransport;
  readonly notificationCenter: NotificationCenter;
  readonly getRegistrationId: () => string | null;
  readonly resolveSourceLabel: AppEventSourceLabelResolvers;
  readonly keepAliveInBackground?: () => boolean;
  readonly initialForeground?: boolean;
  readonly initialNetworkState?: DefaultNetworkState;
  /** Optional cursor persistence (integer seq only, zero message content). */
  readonly storage?: KeyValueStore;
  /** Loopback test override; production dials `wss://<originHost>/api/v1/app/events`. */
  readonly resolveStreamUrl?: (platformOrigin: string) => string;
  readonly now?: () => number;
  readonly minBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly watchdogMultiplier?: number;
}

function cursorStorageKey(origin: string, accountId: string): string {
  return `${CURSOR_STORAGE_PREFIX}${bytesToHex(sha256(utf8(JSON.stringify([origin, accountId]))))}`;
}

function defaultStreamUrl(platformOrigin: string): string {
  const url = new URL(platformOrigin);
  return `wss://${url.host}${APP_EVENT_STREAM_PATH}`;
}

function parseStoredCursor(raw: string | null): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).v === 1
    ) {
      const seq = (parsed as Record<string, unknown>).seq;
      if (typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0) return seq;
    }
  } catch {
    // ignore corrupt cursor
  }
  return 0;
}

function mapDshKind(kind: "session/turn-ended" | "approval/request" | "question/request"): NotificationKind {
  if (kind === "approval/request") return "approval";
  if (kind === "question/request") return "question";
  return "turn-result";
}

export class AppEventStream {
  private readonly options: AppEventStreamOptions;
  private readonly now: () => number;
  private readonly minBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly watchdogMultiplier: number;
  private readonly keepAliveInBackground: () => boolean;
  private readonly listeners = new Set<() => void>();

  private started = false;
  private foreground: boolean;
  private networkState: DefaultNetworkState;
  private epoch = 0;
  private scopeKey: string | null = null;
  private cursorScopeKey: string | null = null;
  private activeAccountId: string | null = null;
  private activeRegistrationId: string | null = null;
  private activeOrigin: string | null = null;
  private lastSeq = 0;
  private cursorLoadedFor: string | null = null;
  private probedLoginKey: string | null = null;
  private unsupportedLoginKey: string | null = null;
  private revokedScopeKey: string | null = null;

  private status: AppEventStreamStatus = "idle";
  private truncated = false;
  private lastError: string | undefined;

  private socket: PublicWssSocket | null = null;
  private socketEpoch = 0;
  private inFlightAbort: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private heartbeatMs: number = APP_EVENT_STREAM_HEARTBEAT_MS;
  private awaitingReplay = false;
  private sentAfterSeq = false;
  private replayBuffer: NotificationSignal[] = [];

  private snapshot: AppEventStreamSnapshot = {
    status: "idle",
    lastSeq: 0,
    accountId: null,
    registrationId: null,
    truncated: false,
  };

  constructor(options: AppEventStreamOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.minBackoffMs = options.minBackoffMs ?? DEFAULT_MIN_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.watchdogMultiplier = options.watchdogMultiplier ?? DEFAULT_WATCHDOG_MULTIPLIER;
    this.keepAliveInBackground = options.keepAliveInBackground ?? (() => false);
    this.foreground = options.initialForeground ?? true;
    this.networkState = options.initialNetworkState ?? "online";
  }

  readonly getSnapshot = (): AppEventStreamSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    this.snapshot = {
      status: this.status,
      lastSeq: this.lastSeq,
      accountId: this.activeAccountId,
      registrationId: this.activeRegistrationId,
      truncated: this.truncated,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Keep listeners isolated.
      }
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private refreshWatchdog(expectedEpoch: number): void {
    this.clearWatchdog();
    const timeoutMs = Math.max(5_000, Math.round(this.heartbeatMs * this.watchdogMultiplier));
    this.watchdogTimer = setTimeout(() => {
      if (this.epoch !== expectedEpoch || !this.socket) return;
      this.closeSocket(APP_EVENT_STREAM_CLOSE_CODES.TIMEOUT, "watchdog-timeout");
      this.scheduleReconnect();
    }, timeoutMs);
    if (typeof (this.watchdogTimer as { unref?: () => void }).unref === "function") {
      (this.watchdogTimer as { unref: () => void }).unref();
    }
  }

  private abortInFlight(): void {
    if (this.inFlightAbort) {
      this.inFlightAbort.abort();
      this.inFlightAbort = null;
    }
  }

  private closeSocket(code = 1000, reason = "closed"): void {
    this.clearWatchdog();
    this.awaitingReplay = false;
    this.sentAfterSeq = false;
    this.replayBuffer = [];
    const current = this.socket;
    this.socket = null;
    this.socketEpoch = 0;
    if (current) {
      try {
        current.close(code, reason);
      } catch {
        // ignore close errors
      }
    }
  }

  private persistCursor(origin: string, accountId: string, seq: number): void {
    if (!this.options.storage) return;
    const key = cursorStorageKey(origin, accountId);
    void this.options.storage.set(key, JSON.stringify({ v: 1, seq })).catch(() => undefined);
  }

  private deleteCursor(origin: string | null, accountId: string | null): void {
    if (!this.options.storage || !origin || !accountId) return;
    const key = cursorStorageKey(origin, accountId);
    void this.options.storage.delete(key).catch(() => undefined);
  }

  private currentClientState(): AppEventClientState {
    return this.foreground ? "foreground" : "background";
  }

  private canConnect(): boolean {
    if (!this.started) return false;
    if (!this.scopeKey || !this.activeAccountId || !this.activeRegistrationId) return false;
    if (this.networkState === "offline") return false;
    if (this.revokedScopeKey === this.scopeKey) return false;
    const loginKey = this.currentLoginKey();
    if (loginKey && this.unsupportedLoginKey === loginKey) return false;
    return this.foreground || this.keepAliveInBackground();
  }

  private currentLoginKey(): string | null {
    const session = this.options.account.getAuthorizedSession();
    if (!session) return null;
    return `${this.options.account.getPlatformOrigin()}\0${session.loginSessionId}`;
  }

  private toNotificationSignal(frame: AppEventSignalFrame): NotificationSignal {
    if (frame.domain === "dsh") {
      const target = frame.target as AppEventDshTarget;
      const kind = mapDshKind(frame.kind);
      const destination =
        (kind === "approval" || kind === "question") && target.pendingId
          ? {
              kind: "dsh-pending" as const,
              hostId: target.hostId,
              sessionId: target.sessionId,
              pendingId: target.pendingId,
              pendingKind: kind,
            }
          : {
              kind: "dsh-session" as const,
              hostId: target.hostId,
              sessionId: target.sessionId,
            };
      return {
        eventId: frame.eventId,
        domain: "dsh",
        kind,
        targetKey: hostTargetKey(target.hostId),
        sourceLabel: this.options.resolveSourceLabel.host(target.hostId),
        urgent: frame.urgent,
        occurredAt: frame.occurredAt,
        expiresAt: frame.expiresAt,
        seq: frame.seq,
        source: "app-events",
        ...(frame.replay === true ? { replay: true } : {}),
        destination,
      };
    }

    if (frame.domain === "bot") {
      const target = frame.target as AppEventBotTarget;
      const destination =
        frame.kind === "bot/confirm-request" && target.confirmId
          ? {
              kind: "bot-confirm" as const,
              nodeId: target.nodeId,
              botId: target.botId,
              confirmId: target.confirmId,
              threadId: target.threadId,
            }
          : {
              kind: "bot-chat" as const,
              nodeId: target.nodeId,
              botId: target.botId,
              threadId: target.threadId,
            };
      return {
        eventId: frame.eventId,
        domain: "bot",
        kind: frame.kind,
        targetKey: botTargetKey(target.nodeId, target.botId),
        sourceLabel: this.options.resolveSourceLabel.bot(target.nodeId, target.botId),
        urgent: frame.urgent,
        occurredAt: frame.occurredAt,
        expiresAt: frame.expiresAt,
        seq: frame.seq,
        source: "app-events",
        ...(frame.replay === true ? { replay: true } : {}),
        destination,
      };
    }

    const target = frame.target as AppEventBotGroupTarget;
    return {
      eventId: frame.eventId,
      domain: "bot-group",
      kind: frame.kind,
      targetKey: groupTargetKey(target.nodeId, target.groupId, target.shared),
      sourceLabel: this.options.resolveSourceLabel.group(target.nodeId, target.groupId, target.shared),
      urgent: frame.urgent,
      occurredAt: frame.occurredAt,
      expiresAt: frame.expiresAt,
      seq: frame.seq,
      source: "app-events",
      ...(target.mentioned === true || frame.kind === "bot/group-mention" ? { mentioned: true } : {}),
      ...(frame.replay === true ? { replay: true } : {}),
      destination: {
        kind: "bot-group",
        nodeId: target.nodeId,
        groupId: target.groupId,
        shared: target.shared,
        ...(target.confirmId ? { confirmId: target.confirmId } : {}),
      },
    };
  }

  private scheduleReconnect(): void {
    this.clearReconnect();
    if (!this.canConnect()) return;
    const delayMs = Math.min(this.maxBackoffMs, this.minBackoffMs * 2 ** Math.min(this.failures, 10));
    this.failures = Math.min(this.failures + 1, 10);
    const expectedEpoch = this.epoch;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.epoch !== expectedEpoch || !this.canConnect() || this.socket || this.inFlightAbort) return;
      void this.connect();
    }, delayMs);
    if (typeof (this.reconnectTimer as { unref?: () => void }).unref === "function") {
      (this.reconnectTimer as { unref: () => void }).unref();
    }
  }

  private async ensureCursorLoaded(expectedEpoch: number, origin: string, accountId: string): Promise<void> {
    const key = `${origin}\0${accountId}`;
    if (this.cursorLoadedFor === key) return;
    if (!this.options.storage) {
      this.cursorLoadedFor = key;
      return;
    }
    try {
      const raw = await this.options.storage.get(cursorStorageKey(origin, accountId));
      if (this.epoch !== expectedEpoch || this.cursorScopeKey !== key) return;
      this.lastSeq = Math.max(this.lastSeq, parseStoredCursor(raw));
      this.cursorLoadedFor = key;
    } catch {
      this.cursorLoadedFor = key;
    }
  }

  private async connect(): Promise<void> {
    if (!this.canConnect() || this.socket || this.inFlightAbort) return;
    const session = this.options.account.getAuthorizedSession();
    const registrationId = this.activeRegistrationId;
    const origin = this.activeOrigin;
    if (!session || !registrationId || !origin) return;

    const myEpoch = ++this.epoch;
    const abort = new AbortController();
    this.inFlightAbort = abort;
    const loginKey = `${origin}\0${session.loginSessionId}`;

    try {
      // Private approval negotiation is bound to the transport generation, not just the login.
      if (PRIVATE_CHAT_V2 || this.probedLoginKey !== loginKey) {
        this.status = "probing";
        this.emit();
        const cap = await this.options.account.getAppEventsCapabilities(abort.signal);
        if (this.epoch !== myEpoch || abort.signal.aborted) return;
        if (!cap.ok) {
          this.lastError = cap.code ?? cap.error;
          this.status = "idle";
          this.emit();
          if (cap.recoverable) this.scheduleReconnect();
          return;
        }
        this.probedLoginKey = loginKey;
        if (!cap.value) {
          this.unsupportedLoginKey = loginKey;
          this.lastError = undefined;
          this.status = "unsupported";
          this.emit();
          return;
        }
      }

      await this.ensureCursorLoaded(myEpoch, origin, session.accountId);
      if (this.epoch !== myEpoch || abort.signal.aborted || !this.canConnect()) return;

      this.status = "connecting";
      this.emit();

      const useAfterSeq = this.lastSeq > 0 ? this.lastSeq : undefined;
      const authRes = await this.options.account.createAppEventAuthFrame({
        registrationId,
        ...(useAfterSeq !== undefined ? { afterSeq: useAfterSeq } : {}),
        clientState: this.currentClientState(),
        signal: abort.signal,
      });
      if (this.epoch !== myEpoch || abort.signal.aborted) return;
      if (!authRes.ok) {
        // Older Gateways reject unknown challenge path with 400/404/405/501: silently degrade.
        if (authRes.status === 400 || authRes.status === 404 || authRes.status === 405 || authRes.status === 501) {
          this.unsupportedLoginKey = loginKey;
          this.status = "unsupported";
          this.lastError = undefined;
          this.emit();
          return;
        }
        if (authRes.status === 401 || authRes.status === 403) {
          this.revokedScopeKey = this.scopeKey;
          this.lastSeq = 0;
          this.deleteCursor(origin, session.accountId);
          this.status = "stopped";
          this.lastError = authRes.code ?? authRes.error;
          this.emit();
          return;
        }
        this.lastError = authRes.code ?? authRes.error;
        this.status = "idle";
        this.emit();
        if (authRes.recoverable) this.scheduleReconnect();
        return;
      }

      this.inFlightAbort = null;
      const dialUrl = this.options.resolveStreamUrl
        ? this.options.resolveStreamUrl(origin)
        : defaultStreamUrl(origin);
      this.sentAfterSeq = useAfterSeq !== undefined;
      this.awaitingReplay = useAfterSeq !== undefined;
      this.replayBuffer = [];
      this.socketEpoch = myEpoch;

      let socket: PublicWssSocket;
      try {
        socket = this.options.transport.openSocket(
          dialUrl,
          { generation: authRes.value.generation, platformOrigin: origin },
          {
            onOpen: () => {
              if (this.epoch !== myEpoch || this.socketEpoch !== myEpoch) return;
              try {
                socket.send(JSON.stringify(authRes.value.frame));
              } catch {
                this.closeSocket(1006, "auth-send-failed");
                this.scheduleReconnect();
              }
            },
            onText: (text) => {
              if (this.epoch !== myEpoch || this.socketEpoch !== myEpoch) return;
              this.handleServerText(myEpoch, origin, session.accountId, text);
            },
            onError: (_message, nativeCode) => {
              if (this.epoch !== myEpoch || this.socketEpoch !== myEpoch) return;
              this.lastError = nativeCode ?? "network";
              if (nativeCode === "ERR_BOT_ENDPOINT_NOT_FOUND") {
                this.unsupportedLoginKey = loginKey;
                this.status = "unsupported";
                this.closeSocket(1000, "invalidated");
                this.emit();
              }
            },
            onClose: (code, reason) => {
              if (this.socketEpoch !== myEpoch) return;
              this.clearWatchdog();
              this.socket = null;
              this.socketEpoch = 0;
              this.awaitingReplay = false;
              this.sentAfterSeq = false;
              this.replayBuffer = [];
              if (this.epoch !== myEpoch) return;

              if (
                code === APP_EVENT_STREAM_CLOSE_CODES.AUTH_FAILED ||
                code === APP_EVENT_STREAM_CLOSE_CODES.REVOKED
              ) {
                this.revokedScopeKey = this.scopeKey;
                this.lastSeq = 0;
                this.deleteCursor(origin, session.accountId);
                this.status = "stopped";
                this.lastError = reason || `close:${code}`;
                this.emit();
                return;
              }
              if (this.status === "unsupported") return;
              if (code === 1000 && LOCAL_CLOSE_REASON_RE.test(reason)) {
                this.status = "idle";
                this.emit();
                return;
              }
              this.status = "idle";
              this.emit();
              this.scheduleReconnect();
            },
          },
        );
      } catch (error) {
        this.socketEpoch = 0;
        this.lastError = error instanceof Error ? error.message : "open-failed";
        this.status = "idle";
        this.emit();
        this.scheduleReconnect();
        return;
      }
      this.socket = socket;
    } finally {
      if (this.inFlightAbort === abort) {
        this.inFlightAbort = null;
      }
    }
  }

  private handleServerText(expectedEpoch: number, origin: string, accountId: string, text: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      return;
    }
    const frame = parseAppEventServerFrame(parsedJson);
    if (!frame) return;

    switch (frame.t) {
      case "event/ready": {
        this.heartbeatMs = frame.heartbeatMs;
        this.truncated = frame.truncated;
        if (!this.sentAfterSeq && this.lastSeq === 0 && frame.latestSeq > 0) {
          this.lastSeq = frame.latestSeq;
          this.persistCursor(origin, accountId, this.lastSeq);
        }
        this.failures = 0;
        this.lastError = undefined;
        this.status = "connected";
        this.refreshWatchdog(expectedEpoch);
        this.emit();
        return;
      }
      case "event/signal": {
        this.refreshWatchdog(expectedEpoch);
        if (frame.seq > this.lastSeq) {
          this.lastSeq = frame.seq;
          this.persistCursor(origin, accountId, this.lastSeq);
        }
        const signal = this.toNotificationSignal(frame);
        if (frame.replay === true || this.awaitingReplay) {
          this.replayBuffer.push(signal);
        } else {
          this.options.notificationCenter.ingest(signal);
          this.emit();
        }
        return;
      }
      case "event/replay-end": {
        this.refreshWatchdog(expectedEpoch);
        if (frame.latestSeq > this.lastSeq) {
          this.lastSeq = frame.latestSeq;
          this.persistCursor(origin, accountId, this.lastSeq);
        }
        const batch = this.replayBuffer;
        this.replayBuffer = [];
        this.awaitingReplay = false;
        if (batch.length > 0) {
          this.options.notificationCenter.ingestReplayBatch(batch);
        }
        this.emit();
        return;
      }
      case "event/revoked": {
        this.refreshWatchdog(expectedEpoch);
        if (frame.seq > this.lastSeq) {
          this.lastSeq = frame.seq;
          this.persistCursor(origin, accountId, this.lastSeq);
        }
        if (this.replayBuffer.length > 0) {
          this.replayBuffer = this.replayBuffer.filter((item) => item.eventId !== frame.eventId);
        }
        this.options.notificationCenter.revoke(frame.eventId, frame.targetKey);
        this.emit();
        return;
      }
      case "event/ping": {
        this.refreshWatchdog(expectedEpoch);
        try {
          this.socket?.send(JSON.stringify({ t: "event/pong", at: this.now() }));
        } catch {
          // ignore
        }
        return;
      }
      case "event/error": {
        this.lastError = frame.code;
        this.emit();
        return;
      }
    }
  }

  start(): void {
    this.started = true;
    this.syncSession();
  }

  stop(): void {
    this.started = false;
    ++this.epoch;
    this.clearReconnect();
    this.abortInFlight();
    this.closeSocket(1000, "stopped");
    this.status = "stopped";
    this.emit();
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (this.socket) {
      try {
        this.socket.send(JSON.stringify({ t: "event/state", clientState: this.currentClientState() }));
      } catch {
        // ignore
      }
      if (!foreground && !this.keepAliveInBackground()) {
        this.clearReconnect();
        this.closeSocket(1000, "background");
        this.status = "idle";
        this.emit();
      }
      return;
    }
    if (!foreground && !this.keepAliveInBackground()) {
      this.clearReconnect();
      this.abortInFlight();
      this.status = "idle";
      this.emit();
      return;
    }
    if (foreground && this.canConnect()) {
      this.clearReconnect();
      this.failures = 0;
      void this.connect();
    }
  }

  /** Re-evaluate background keepalive after background service or user toggle changes. */
  syncKeepAlive(): void {
    if (this.foreground) return;
    if (!this.keepAliveInBackground()) {
      this.clearReconnect();
      this.abortInFlight();
      if (this.socket) {
        this.closeSocket(1000, "background");
        this.status = "idle";
        this.emit();
      }
      return;
    }
    if (this.canConnect() && !this.socket && !this.inFlightAbort && this.reconnectTimer === null) {
      this.failures = 0;
      void this.connect();
    }
  }

  setNetworkState(state: DefaultNetworkState): void {
    if (this.networkState === state) return;
    this.networkState = state;
    if (state === "offline") {
      this.clearReconnect();
      this.abortInFlight();
      if (this.socket) {
        this.closeSocket(1000, "network-offline");
      }
      this.status = "idle";
      this.emit();
      return;
    }
    if (this.canConnect() && !this.socket && !this.inFlightAbort) {
      this.clearReconnect();
      this.failures = 0;
      void this.connect();
    }
  }

  syncSession(): void {
    const session = this.options.account.getAuthorizedSession();
    const registrationId = this.options.getRegistrationId();
    const origin = this.options.account.getPlatformOrigin();
    const nextScopeKey = session && registrationId
      ? `${origin}\0${session.accountId}\0${session.loginSessionId}\0${registrationId}`
      : null;
    const nextCursorKey = session ? `${origin}\0${session.accountId}` : null;

    if (nextScopeKey !== this.scopeKey) {
      const oldOrigin = this.activeOrigin;
      const oldAccountId = this.activeAccountId;
      ++this.epoch;
      this.clearReconnect();
      this.abortInFlight();
      this.closeSocket(1000, "scope-changed");
      this.scopeKey = nextScopeKey;
      this.revokedScopeKey = null;
      this.truncated = false;
      this.lastError = undefined;
      this.failures = 0;

      if (nextCursorKey !== this.cursorScopeKey) {
        if (oldOrigin && oldAccountId) {
          this.deleteCursor(oldOrigin, oldAccountId);
        }
        this.cursorScopeKey = nextCursorKey;
        this.cursorLoadedFor = null;
        this.lastSeq = 0;
      }

      if (session && registrationId) {
        this.activeOrigin = origin;
        this.activeAccountId = session.accountId;
        this.activeRegistrationId = registrationId;
      } else {
        this.activeOrigin = null;
        this.activeAccountId = null;
        this.activeRegistrationId = null;
        this.probedLoginKey = null;
        this.unsupportedLoginKey = null;
      }
      this.status =
        session && this.unsupportedLoginKey === `${origin}\0${session.loginSessionId}`
          ? "unsupported"
          : "idle";
      this.emit();
    }

    if (this.canConnect() && !this.socket && !this.inFlightAbort && this.reconnectTimer === null) {
      void this.connect();
    }
  }

  invalidate(): void {
    const oldOrigin = this.activeOrigin;
    const oldAccountId = this.activeAccountId;
    ++this.epoch;
    this.clearReconnect();
    this.abortInFlight();
    this.closeSocket(1000, "invalidated");
    if (oldOrigin && oldAccountId) {
      this.deleteCursor(oldOrigin, oldAccountId);
    }
    this.scopeKey = null;
    this.cursorScopeKey = null;
    this.cursorLoadedFor = null;
    this.activeOrigin = null;
    this.activeAccountId = null;
    this.activeRegistrationId = null;
    this.probedLoginKey = null;
    this.unsupportedLoginKey = null;
    this.revokedScopeKey = null;
    this.lastSeq = 0;
    this.truncated = false;
    this.lastError = undefined;
    this.failures = 0;
    this.status = "idle";
    this.emit();
  }
}

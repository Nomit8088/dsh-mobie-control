import {
  IROH_BACKGROUND_GRACE_MS,
  computeLeaseRenewalDelayMs,
  type AccountContextV2,
  type BusinessLease,
  type IrohV4BootstrapPayload,
  type IrohV4HostInfo,
} from "@dsh-mobile/protocol";
import type { PlatformCloseReason, PlatformProbeOutcome } from "../contracts/platform-diagnostics.ts";
import type { PinnedSocket } from "../contracts/transport.ts";
import { PlatformBusinessRpc } from "../protocol/platform-client.ts";
import { createPlatformScope, type PlatformRuntimeFence, type PlatformScope } from "../store/platform-scope.ts";

export interface PlatformConnectionSubject {
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly accountId: string;
  readonly loginSessionId: string;
  readonly hostId: string;
  readonly registrationId: string;
  readonly registrationEpoch: number;
  readonly deviceId: string;
  readonly deviceKeyFingerprint: string;
}

type ConnectionFailure = { readonly ok: false };
export interface OpenedPlatformConnection {
  readonly ok: true;
  readonly accepted: { readonly context: AccountContextV2; readonly lease: BusinessLease; readonly socket: PinnedSocket };
  readonly endpoint?: { readonly httpsOrigin: string; readonly expectedSpkiB64: string };
  readonly expiresAt: number;
  readonly authorized: () => boolean;
  /** Present on iroh v4 connections: embedded hostInfo (eliminates serial host/info RTT). */
  readonly hostInfo?: IrohV4HostInfo;
  /** Present on iroh v4 connections: pipelined bootstrap snapshot. */
  readonly consumeBootstrap?: () => IrohV4BootstrapPayload | null;
  /** Present on iroh v4 connections: silent in-band lease renewal (zero disconnect). */
  readonly renewInBand?: () => Promise<{ readonly context: AccountContextV2; readonly expiresAt: number } | null>;
  /** True when backed by QUIC Connection Migration (90s background grace + roaming). */
  readonly quicMigrating?: boolean;
}

export interface PlatformConnection {
  readonly subject: PlatformConnectionSubject;
  readonly identity: PlatformScope & PlatformRuntimeFence;
  readonly context: AccountContextV2;
  readonly lease: BusinessLease;
  readonly rpc: PlatformBusinessRpc;
  readonly probeTailnetPath?: PinnedSocket["probeTailnetPath"];
  readonly endpoint?: { readonly httpsOrigin: string; readonly expectedSpkiB64: string };
  readonly hostInfo?: IrohV4HostInfo;
  readonly consumeBootstrap?: () => IrohV4BootstrapPayload | null;
  readonly isCurrent: () => boolean;
}

interface ConnectionListener {
  keepInBackground?: boolean;
  onFrame?(frame: Record<string, unknown>): void;
  onClosed?(): void;
}

type Result<F> = { readonly ok: true; readonly connection: PlatformConnection } | F;

export interface PlatformConnectionHold<F extends ConnectionFailure> {
  readonly ready: Promise<Result<F>>;
  release(): void;
}

interface Options<F extends ConnectionFailure> {
  open(subject: PlatformConnectionSubject, controller: AbortController, isCurrent: () => boolean,
    callbacks: { onText(text: string): void; onClosed(reason: PlatformCloseReason): void }): Promise<OpenedPlatformConnection | F>;
  current(subject: PlatformConnectionSubject): boolean;
  cancelled(): F;
  bootId(): string;
  now(): number;
  onForegroundProbe?(subject: PlatformConnectionSubject, outcome: PlatformProbeOutcome, durationMs: number): void;
  onFrame?(connection: PlatformConnection, frame: Record<string, unknown>): void;
  onClosed?(connection: PlatformConnection, reason: PlatformCloseReason): void;
}

interface Entry<F extends ConnectionFailure> {
  readonly subject: PlatformConnectionSubject;
  readonly controller: AbortController;
  readonly holders: Set<ConnectionListener>;
  ready: Promise<Result<F>>;
  connection?: PlatformConnection;
  timer?: ReturnType<typeof setTimeout>;
  renewTimer?: ReturnType<typeof setTimeout>;
  bgGraceTimer?: ReturnType<typeof setTimeout>;
  quicMigrating?: boolean;
}

/** Holds one authenticated socket and one RPC sequence for each live binding subject. */
export class PlatformConnections<F extends ConnectionFailure> {
  private readonly options: Options<F>;
  private readonly entries = new Map<string, Entry<F>>();
  private sequence = 0;
  private foreground = false;

  constructor(options: Options<F>) { this.options = options; }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    for (const [key, entry] of this.entries) {
      if (foreground && entry.connection && !entry.connection.isCurrent()) {
        this.options.onForegroundProbe?.(entry.subject, "stale", 0);
        this.close(key, entry, "auth");
        continue;
      }
      this.updateHeartbeat(entry, !foreground);
      if (foreground) entry.connection?.rpc.probeIfIdle();
    }
  }

  networkRestored(): void {
    for (const [key, entry] of this.entries) {
      if (!entry.connection) continue;
      if (!entry.connection.isCurrent()) this.close(key, entry, "auth");
      // For QUIC-migrating iroh connections, only run a lightweight foreground probe;
      // Rust iroh already migrates the underlying UDP/Relay path automatically.
      else if (this.foreground || !entry.quicMigrating) entry.connection.rpc.probe(this.foreground);
    }
  }

  private updateHeartbeat(entry: Entry<F>, leavingForeground = false): void {
    const hasBgHolder = [...entry.holders].some(holder => holder.keepInBackground);
    if (this.foreground || hasBgHolder) {
      if (entry.bgGraceTimer) { clearTimeout(entry.bgGraceTimer); entry.bgGraceTimer = undefined; }
      entry.connection?.rpc.setHeartbeatEnabled(true, false);
      return;
    }
    // For QUIC connections, keep alive for a 90s grace window so short app switches resume in 0ms.
    if (entry.quicMigrating && leavingForeground && !entry.bgGraceTimer) {
      entry.bgGraceTimer = setTimeout(() => {
        entry.bgGraceTimer = undefined;
        if (!this.foreground && ![...entry.holders].some(h => h.keepInBackground)) {
          entry.connection?.rpc.setHeartbeatEnabled(false, true);
        }
      }, IROH_BACKGROUND_GRACE_MS);
      return;
    }
    if (!entry.bgGraceTimer) {
      entry.connection?.rpc.setHeartbeatEnabled(false, leavingForeground);
    }
  }

  acquire(subject: PlatformConnectionSubject, listener: ConnectionListener = {}, signal?: AbortSignal): PlatformConnectionHold<F> {
    if (signal?.aborted || !this.options.current(subject)) return { ready: Promise.resolve(this.options.cancelled()), release() {} };
    const key = JSON.stringify([subject.platformId, subject.platformOrigin, subject.accountId, subject.loginSessionId,
      subject.registrationId, subject.registrationEpoch, subject.deviceId, subject.deviceKeyFingerprint, subject.hostId]);
    let existing = this.entries.get(key);
    if (existing?.connection && !existing.connection.isCurrent()) {
      this.close(key, existing, "auth");
      existing = undefined;
    }
    const entry = existing ?? this.start(key, subject);
    // Each acquisition gets its own ownership even if callers pass the same listener object.
    const holder = { ...listener };
    entry.holders.add(holder);
    this.updateHeartbeat(entry);
    let released = false;
    let settle: (result: Result<F>) => void;
    const ready = new Promise<Result<F>>(resolve => { settle = resolve; });
    const release = () => {
      if (released) return;
      released = true;
      signal?.removeEventListener("abort", release);
      settle(this.options.cancelled());
      entry.holders.delete(holder);
      if (!entry.holders.size) this.close(key, entry, "released");
      else this.updateHeartbeat(entry);
    };
    // Closing the physical socket also detaches signals held by long-lived owners.
    holder.onClosed = () => {
      release();
      listener.onClosed?.();
    };
    signal?.addEventListener("abort", release, { once: true });
    if (signal?.aborted) release();
    void entry.ready.then(result => {
      if (released) return;
      settle(result);
      if (!result.ok) release();
    });
    return { ready, release };
  }

  hasReady(matches: (connection: PlatformConnection) => boolean): boolean {
    for (const { connection } of this.entries.values()) {
      if (connection?.isCurrent() && matches(connection)) return true;
    }
    return false;
  }

  invalidate(matches: (subject: PlatformConnectionSubject) => boolean, beforeClose?: (connection: PlatformConnection) => void): void {
    for (const [key, entry] of this.entries) {
      if (!matches(entry.subject)) continue;
      if (entry.connection) beforeClose?.(entry.connection);
      this.close(key, entry, "auth");
    }
  }

  private start(key: string, subject: PlatformConnectionSubject): Entry<F> {
    const { options } = this;
    const controller = new AbortController();
    const isCurrent = () => this.entries.get(key) === entry && !controller.signal.aborted && options.current(subject);
    const ready = Promise.resolve().then(async (): Promise<Result<F>> => {
      if (!isCurrent()) return options.cancelled();
      const opened = await options.open(subject, controller, isCurrent, {
        onText: text => { if (isCurrent()) entry.connection?.rpc.receive(text); },
        onClosed: (reason = "unknown") => this.close(key, entry, reason),
      });
      if (!opened.ok) return opened;
      if (!isCurrent() || !opened.authorized()) {
        if (!controller.signal.aborted) controller.abort();
        opened.accepted.socket.close();
        return options.cancelled();
      }
      const { context, lease, socket } = opened.accepted;
      const authorized = () => isCurrent() && opened.authorized();
      const identity = Object.freeze({ ...createPlatformScope(context.scope), bootId: options.bootId(),
        connectionGeneration: ++this.sequence, taskGeneration: 0 });
      const rpc = new PlatformBusinessRpc(socket, authorized, frame => {
        if (entry.connection && authorized()) options.onFrame?.(entry.connection, frame);
        for (const holder of [...entry.holders]) if (authorized() && entry.holders.has(holder)) holder.onFrame?.(frame);
      }, reason => this.close(key, entry, reason), (outcome, durationMs) => options.onForegroundProbe?.(subject, outcome, durationMs));
      entry.quicMigrating = opened.quicMigrating === true;
      entry.connection = {
        subject,
        identity,
        context,
        lease,
        rpc,
        ...(socket.probeTailnetPath && { probeTailnetPath: socket.probeTailnetPath }),
        ...(opened.endpoint ? { endpoint: opened.endpoint } : {}),
        ...(opened.hostInfo ? { hostInfo: opened.hostInfo } : {}),
        ...(opened.consumeBootstrap ? { consumeBootstrap: opened.consumeBootstrap } : {}),
        isCurrent: authorized,
      };
      this.updateHeartbeat(entry);
      const scheduleDeadlines = (issuedAt: number, expiresAt: number) => {
        clearTimeout(entry.timer);
        clearTimeout(entry.renewTimer);
        entry.timer = setTimeout(() => this.close(key, entry, "auth"), Math.max(0, expiresAt - options.now()));
        if (opened.renewInBand) {
          const delayMs = computeLeaseRenewalDelayMs(options.now(), issuedAt, expiresAt);
          entry.renewTimer = setTimeout(() => {
            if (!isCurrent()) return;
            void opened.renewInBand!().then((renewed) => {
              if (!renewed || !isCurrent()) return;
              scheduleDeadlines(options.now(), renewed.expiresAt);
            }).catch(() => {
              // If silent renewal fails, the hard expiry timer remains the fail-closed backstop.
            });
          }, delayMs);
        }
      };
      scheduleDeadlines(lease.issuedAt, opened.expiresAt);
      return { ok: true, connection: entry.connection };
    }).catch(() => options.cancelled());
    const entry: Entry<F> = { subject, controller, holders: new Set(), ready };
    this.entries.set(key, entry);
    return entry;
  }

  private close(key: string, entry: Entry<F>, reason: PlatformCloseReason): void {
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    clearTimeout(entry.timer);
    clearTimeout(entry.renewTimer);
    clearTimeout(entry.bgGraceTimer);
    entry.connection?.rpc.close();
    if (entry.connection) this.options.onClosed?.(entry.connection, reason);
    entry.controller.abort();
    for (const holder of [...entry.holders]) holder.onClosed?.();
    entry.holders.clear();
  }
}

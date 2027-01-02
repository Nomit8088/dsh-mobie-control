import {
  DEFAULT_LIMITS,
  parseSessionAccessRevokedFrame,
  platformCanonicalJson,
  type SessionAccessSetArgs,
  type SessionAccessView,
  type MethodArgsMap,
  type MethodValueMap,
  type WorkspaceManagementMethod,
  type ForgeMethod,
  type TerminalMethod,
  type NasReadRequest,
  type NasTarget,
  type PingFrame,
  type ReqFrame,
} from "@dsh-mobile/protocol";
import { platformElapsedMs, platformMonotonicNow, type PlatformCloseReason, type PlatformProbeOutcome } from "../contracts/platform-diagnostics.ts";
import type { PinnedSocket } from "../contracts/transport.ts";

const FOREGROUND_PROBE_IDLE_MS = 5_000;
// Fit both attempts into one normal pong window when the user returns.
const FOREGROUND_PROBE_TIMEOUT_MS = DEFAULT_LIMITS.pongTimeoutMs / 2;
const REQUEST_TIMEOUT_MS = 15_000;
// Allow the host's 120-second compaction deadline to settle before the RPC expires.
const COMPACTION_REQUEST_TIMEOUT_MS = 135_000;

/** Shared business envelopes on an already accepted v3 connection. No dial or retry. */
type MutatingMethod = "session/create" | "session/fork" | "session/send" | "session/stop" | "session/queue/update"
  | "session/rename" | "session/archive" | "session/unarchive" | "session/pin" | "session/unpin" | "session/reorder"
  | "session/timeline/update" | "session/team/update" | "session/activity/send"
  | "session/goal/update" | "session/job/kill" | "approval/respond" | "question/respond" | "session/settings/update" | "command/execute";
type ReadMethod = "host/info" | "workspace/list" | "session/list" | "session/list/page" | "session/search" | "session/history" | "session/subscribe" | "session/unsubscribe" | "session/projections" | "session/attachment" | "pending/list" | "notification/subscribe"
  | "session/goal/get" | "session/activity" | "session/activity/history" | "session/job/output" | "command/list" | "skill/list"
  | "session/timeline/get" | "session/timeline/overview/get" | "session/team/get"
  | "control/catalog" | "session/settings/get" | "session/references/list"
  | "session/turn-diff/summary" | "session/turn-diff/patch"
  | "workspace/git-diff/summary" | "workspace/git-diff/patch" | "workspace/tree" | "workspace/file/read"
  | "dev-preview/ports" | "dev-preview/open" | "dev-preview/renew" | "dev-preview/close"
  | "schedule/catalog" | "schedule/get" | "schedule/history" | "plugin/interactions/list"
  | "file/list" | "file/stat" | "file/read" | "file/read/abort" | "file/preview/stat" | "file/preview/read" | "file/preview/abort"
  | "file/resource/stat" | "file/resource/read" | "file/resource/abort"
  | "attachment/begin" | "attachment/chunk" | "attachment/commit" | "attachment/abort"
  | ForgeMethod
  | TerminalMethod;
/** Host methods with their own exact request contracts, including any required operationId. */
type HostMethod = WorkspaceManagementMethod | "schedule/update" | "schedule/delete" | "schedule/pause" | "schedule/resume" | "schedule/run"
  | "plugin/interactions/invoke" | "plugin/interactions/cancel";
type PlatformArgs = Pick<MethodArgsMap, ReadMethod | HostMethod> & {
  [M in MutatingMethod]: MethodArgsMap[M] & { operationId: string } &
    (M extends "approval/respond" | "question/respond" ? { sessionId: string } : unknown);
} & {
  "session/access/get": { sessionId: string };
  "session/access/set": SessionAccessSetArgs;
  "session/operation/get": { operationId: string };
  "nas/list": Record<string, never>;
  "nas/directory": NasTarget;
  "nas/read": NasReadRequest;
};
type PlatformValues = Pick<MethodValueMap, ReadMethod | HostMethod | MutatingMethod> & {
  "session/access/get": SessionAccessView;
  "session/access/set": SessionAccessView;
  "session/operation/get": unknown;
  "nas/list": unknown;
  "nas/directory": unknown;
  "nas/read": unknown;
};
export type PlatformBusinessMethod = keyof PlatformArgs;

interface PlatformRequestOptions {
  /** Capture the session at dispatch, including RPCs whose wire args have no sessionId. */
  sessionId?: string;
  isCurrent?: () => boolean;
  signal?: AbortSignal;
  owner?: object;
}

export type PlatformBusinessRpcView = Pick<PlatformBusinessRpc, "request" | "retireSession" | "close">;

export class PlatformBusinessRpcError extends Error {
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;
  constructor(code: string, details?: Readonly<Record<string, unknown>>) {
    super(code);
    this.code = code;
    this.name = "PlatformBusinessRpcError";
    if (details !== undefined) this.details = details;
  }
}

interface Pending extends PlatformRequestOptions {
  finish(error: PlatformBusinessRpcError | null, value?: unknown): void;
}

export function businessRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export class PlatformBusinessRpc {
  private requests = new Map<string, Pending>();
  private sequence = 0;
  private closed = false;
  private readonly socket: PinnedSocket;
  private readonly isCurrent: () => boolean;

  private readonly onPush: (frame: Record<string, unknown>) => void;
  private readonly onUnresponsive: (reason: PlatformCloseReason) => void;
  private heartbeatEnabled = false;
  private heartbeatTimer?: ReturnType<typeof setTimeout>;
  private pendingPing?: { at: number; deadline: number; started: number; foreground: boolean };
  private readonly onForegroundProbe?: (outcome: PlatformProbeOutcome, durationMs: number) => void;
  private lastPingAt = 0;
  private lastRoundTripAt: number | undefined = Date.now();
  private missedPongs = 0;

  constructor(socket: PinnedSocket, isCurrent: () => boolean, onPush: (frame: Record<string, unknown>) => void,
    onUnresponsive: (reason: PlatformCloseReason) => void, onForegroundProbe?: (outcome: PlatformProbeOutcome, durationMs: number) => void) {
    this.socket = socket;
    this.isCurrent = isCurrent;
    this.onPush = onPush;
    this.onUnresponsive = onUnresponsive;
    this.onForegroundProbe = onForegroundProbe;
  }

  setHeartbeatEnabled(enabled: boolean, leavingForeground = false): void {
    if (this.closed || this.heartbeatEnabled === enabled) return;
    // Refresh the bridge idle window once, then discard the wait and stop all heartbeat timers.
    if (!enabled && leavingForeground && !this.pendingPing && this.isIdle()) this.sendPing();
    this.heartbeatEnabled = enabled;
    clearTimeout(this.heartbeatTimer);
    this.finishPing("cancelled");
    this.missedPongs = 0;
    if (enabled) this.schedulePing(DEFAULT_LIMITS.pingIntervalMs);
  }

  private isIdle(): boolean {
    if (this.lastRoundTripAt === undefined) return true;
    const idle = Date.now() - this.lastRoundTripAt;
    return idle < 0 || idle >= FOREGROUND_PROBE_IDLE_MS;
  }

  probeIfIdle(): void {
    if (this.isIdle()) this.probe(true);
  }

  probe(foreground: boolean): void {
    // A round trip on the previous network cannot vouch for the new one, even on a short pause.
    this.lastRoundTripAt = undefined;
    if (!this.heartbeatEnabled || this.closed) return;
    const pending = this.pendingPing;
    if (pending) {
      const remaining = pending.deadline - Date.now();
      if (remaining > 0 && remaining <= DEFAULT_LIMITS.pongTimeoutMs) {
        if (foreground && !pending.foreground) {
          this.missedPongs = 0;
          this.waitForPong(pending.at, true, Math.min(remaining, FOREGROUND_PROBE_TIMEOUT_MS), pending.started);
        }
        return;
      }
      // A suspended JS runtime may only now be able to process the old timeout.
      this.finishPing("timeout");
    }
    if (foreground || pending) this.missedPongs = 0;
    this.sendPing(foreground);
  }

  private schedulePing(delay: number): void {
    clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = setTimeout(() => this.sendPing(), delay);
  }

  private sendPing(foreground = false): void {
    if (!this.heartbeatEnabled || this.closed) return;
    if (!this.isCurrent()) { this.onUnresponsive("auth"); return; }
    const at = Math.max(Date.now(), this.lastPingAt + 1);
    this.lastPingAt = at;
    this.waitForPong(at, foreground, foreground ? FOREGROUND_PROBE_TIMEOUT_MS : DEFAULT_LIMITS.pongTimeoutMs);
    const frame: PingFrame = { t: "ping", at };
    try { this.socket.send(platformCanonicalJson(frame)); }
    catch { this.onUnresponsive("unknown"); }
  }

  private waitForPong(at: number, foreground: boolean, delay: number, started = platformMonotonicNow()): void {
    clearTimeout(this.heartbeatTimer);
    const pending = this.pendingPing = { at, started, deadline: Date.now() + delay, foreground };
    this.heartbeatTimer = setTimeout(() => {
      if (this.pendingPing !== pending) return;
      this.finishPing("timeout");
      if (++this.missedPongs >= 2) this.onUnresponsive(this.isCurrent() ? "timeout" : "auth");
      else if (foreground) this.sendPing(true);
      else this.schedulePing(DEFAULT_LIMITS.pingIntervalMs - DEFAULT_LIMITS.pongTimeoutMs);
    }, delay);
  }

  private finishPing(outcome: PlatformProbeOutcome): void {
    const pending = this.pendingPing;
    this.pendingPing = undefined;
    if (pending?.foreground) this.onForegroundProbe?.(outcome, platformElapsedMs(pending.started));
  }

  private noteRoundTrip(outcome: "pong" | "rpc"): void {
    this.lastRoundTripAt = Date.now();
    this.finishPing(outcome);
    this.missedPongs = 0;
    if (this.heartbeatEnabled) this.schedulePing(DEFAULT_LIMITS.pingIntervalMs);
  }

  request<M extends PlatformBusinessMethod>(method: M, args: PlatformArgs[M], options: PlatformRequestOptions = {}): Promise<PlatformValues[M]> {
    if (this.closed || !this.isCurrent()) return Promise.reject(new PlatformBusinessRpcError("authority/unavailable"));
    if (options.signal?.aborted) return Promise.reject(new PlatformBusinessRpcError("transport/request-cancelled"));
    if (options.isCurrent?.() === false) return Promise.reject(new PlatformBusinessRpcError("resource/not-found"));
    if (this.requests.size >= DEFAULT_LIMITS.maxInFlight) return Promise.reject(new PlatformBusinessRpcError("transport/queue-full"));
    const id = "p" + (++this.sequence).toString(36);
    const frame: ReqFrame = { t: "req", id, method, args: Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) };
    let encoded: string;
    try {
      encoded = platformCanonicalJson(frame);
    } catch {
      return Promise.reject(new PlatformBusinessRpcError("request/invalid"));
    }
    const timeoutMs = method === "command/execute" && frame.args?.name === "compact"
      ? COMPACTION_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new PlatformBusinessRpcError("transport/request-timeout")), timeoutMs);
      const cancel = () => finish(new PlatformBusinessRpcError("transport/request-cancelled"));
      const finish = (error: PlatformBusinessRpcError | null, value?: unknown) => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", cancel);
        this.requests.delete(id);
        if (error !== null) reject(error);
        else resolve(value as PlatformValues[M]);
      };
      this.requests.set(id, { ...options, finish });
      options.signal?.addEventListener("abort", cancel, { once: true });
      try {
        this.socket.send(encoded);
      } catch {
        finish(new PlatformBusinessRpcError("authority/unavailable"));
      }
    });
  }

  /** Closing a screen's view rejects just its pending responses on a shared socket. */
  view(isCurrent: () => boolean): PlatformBusinessRpcView {
    const owner = {};
    let closed = false;
    return {
      request: <M extends PlatformBusinessMethod>(method: M, args: PlatformArgs[M], options: PlatformRequestOptions = {}) =>
        this.request(method, args, { ...options, owner, isCurrent: () => !closed && isCurrent() && options.isCurrent?.() !== false }),
      retireSession: sessionId => this.retireSession(sessionId),
      close: () => {
        closed = true;
        for (const request of this.requests.values()) {
          if (request.owner === owner) request.finish(new PlatformBusinessRpcError("authority/unavailable"));
        }
      },
    };
  }

  receive(text: string): void {
    if (this.closed || !this.isCurrent()) return;
    let frame: Record<string, unknown> | undefined;
    try { frame = businessRecord(JSON.parse(text)); } catch { return; }
    if (frame === undefined) return;
    if (frame.t === "pong") {
      if (this.pendingPing?.at !== undefined && frame.at === this.pendingPing.at) this.noteRoundTrip("pong");
      return;
    }
    const revoked = parseSessionAccessRevokedFrame(frame);
    if (revoked !== null) this.retireSession(revoked.sessionId);
    if (frame.t !== "res") {
      this.onPush(frame);
      return;
    }
    if (typeof frame.id !== "string") return;
    const pending = this.requests.get(frame.id);
    if (pending === undefined) return;
    const error = frame.ok === false ? businessRecord(frame.error) : undefined;
    const code = error?.code;
    if (frame.ok === true || typeof code === "string") this.noteRoundTrip("rpc");
    if (pending.isCurrent?.() === false) pending.finish(new PlatformBusinessRpcError("resource/not-found"));
    else if (frame.ok === true) pending.finish(null, frame.value);
    else {
      const details = businessRecord(error?.details);
      pending.finish(new PlatformBusinessRpcError(typeof code === "string" ? code : "protocol/bad-frame", details));
    }
  }

  retireSession(sessionId: string): void {
    for (const pending of this.requests.values()) {
      if (pending.sessionId === sessionId) pending.finish(new PlatformBusinessRpcError("resource/not-found"));
    }
  }

  close(): void {
    this.finishPing("closed");
    this.setHeartbeatEnabled(false);
    this.closed = true;
    for (const pending of this.requests.values()) pending.finish(new PlatformBusinessRpcError("authority/unavailable"));
  }
}

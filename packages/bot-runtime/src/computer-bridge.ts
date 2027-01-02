/**
 * Loopback-only internal reverse WebSocket bridge server for Mac mini host daemon
 * (`ws://127.0.0.1:8789/internal/computer/v1`).
 *
 * Security invariants:
 * - Binds strictly to loopback (`127.0.0.1` / `::1` / `localhost`) by default; only when
 *   `allowContainerBind === true` is `"0.0.0.0"` permitted for container port forwarding mapped
 *   strictly to host `127.0.0.1:<port>`. Arbitrary non-loopback IPs are always refused and the
 *   bridge is never mounted on the `/bot/v1` listener.
 * - Rejects proxied upgrade requests carrying `x-forwarded-for` / `forwarded` headers.
 * - Constant-time Bearer authentication against a 256-bit shared secret and exact protocol header `1`.
 * - Maps M1 daemon `spkiFingerprint` (43-char base64url) into protocol `tlsSpkiSha256B64` and strictly
 *   validates `tailnetUrl` and SPKI format before returning to clients.
 * - Tracks issued stream sessions so account/permission/login/registration revocations and `authEpoch`
 *   advances immediately push `{ t: "auth_epoch" }` / `{ t: "revoke" }` to tear down active Tailnet streams.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  BOT_ERROR_DEFINITIONS,
  BotError,
  botAuthEpochsEqual,
  isBotComputerContext,
  isBotComputerSessionId,
  isBotComputerStateMode,
  parseBotComputerControlResult,
  parseBotComputerStreamOpenResult,
  parseMacHostProfile,
  type BotAuthEpoch,
  type BotComputerContext,
  type BotComputerControlAction,
  type BotComputerControlMode,
  type BotComputerControlResult,
  type BotComputerDisplay,
  type BotComputerStateFrame,
  type BotComputerStateMode,
  type BotComputerStatusResult,
  type BotComputerStreamCloseResult,
  type BotComputerStreamOpenResult,
  type BotErrorCode,
  type MacBrowserAction,
  type MacHostProfile,
} from "@dsh-mobile/protocol";
import {
  isAllowedComputerListenHost,
  validateComputerSharedSecret,
  type ResolvedBotComputerConfig,
} from "./config.ts";
import type { BotLedger } from "./ledger.ts";

export const COMPUTER_INTERNAL_BRIDGE_PATH = "/internal/computer/v1" as const;
const MAX_BRIDGE_PAYLOAD_BYTES = 8 * 1024 * 1024; // Accommodates observe JPEG payloads from local daemon
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const DEFAULT_DISPLAY: BotComputerDisplay = { width: 1280, height: 800 };

export interface ComputerObservePayload {
  readonly ok: true;
  readonly frameSeq: number;
  readonly timestampMs: number;
  readonly width: number;
  readonly height: number;
  readonly mimeType: "image/jpeg";
  readonly byteLength: number;
  readonly jpegBase64: string;
  readonly frontmostApp: string | null;
  readonly botDisplayWindows: readonly {
    readonly app: string;
    readonly title: string;
    readonly x?: number;
    readonly y?: number;
    readonly width?: number;
    readonly height?: number;
  }[];
}

export interface ComputerMouseParams {
  readonly action: "click" | "double_click" | "right_click" | "move" | "drag" | "scroll";
  readonly x: number;
  readonly y: number;
  readonly toX?: number;
  readonly toY?: number;
  readonly button?: "left" | "right" | "middle";
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly restoreCursor?: boolean;
  readonly captureAfter?: boolean;
  readonly botId?: string;
  readonly botName?: string;
}

export interface ComputerKeyboardParams {
  readonly action: "type" | "hotkey" | "key_press" | "key_down" | "key_up";
  readonly text?: string;
  readonly mode?: "auto" | "unicode" | "clipboard";
  readonly key?: string;
  readonly modifiers?: readonly string[];
  readonly captureAfter?: boolean;
  readonly botId?: string;
  readonly botName?: string;
}

export interface ComputerAppParams {
  readonly action: "open" | "focus" | "wait";
  readonly appName?: string;
  readonly bundleId?: string;
  readonly url?: string;
  readonly moveToBotDisplay?: boolean;
  readonly waitMs?: number;
  readonly captureAfter?: boolean;
  readonly botId?: string;
  readonly botName?: string;
}

export interface ComputerExecParams {
  readonly bin?: string;
  readonly args?: readonly string[];
  readonly command?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly actor?: string;
}

export interface ComputerExecResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly durationMs: number;
  readonly effectiveTimeoutMs: number;
}

export interface TrackedComputerStreamSession {
  readonly sessionId: string;
  readonly accountId: string;
  readonly botId: string;
  readonly deviceId: string;
  readonly registrationId: string;
  readonly loginSessionId: string;
  readonly authEpoch: BotAuthEpoch;
  readonly expiresAt: number;
}

export interface ComputerBridgeServerOptions {
  readonly canStartWork?: () => boolean;
  readonly config: ResolvedBotComputerConfig;
  readonly ledger?: BotLedger;
  readonly nodeId?: string;
  readonly now?: () => number;
  readonly rpcTimeoutMs?: number;
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly cleanupAbort?: () => void;
}

function sha256Buf(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = sha256Buf(provided);
  const b = sha256Buf(expected);
  const hashEqual = timingSafeEqual(a, b);
  return hashEqual && Buffer.byteLength(provided, "utf8") === Buffer.byteLength(expected, "utf8");
}

function toContextMode(mode: BotComputerStateMode): BotComputerControlMode {
  return mode === "estop" ? "idle" : mode;
}

function mapDaemonWireError(err: unknown): BotError {
  if (err && typeof err === "object") {
    const rec = err as { code?: unknown; message?: unknown; details?: unknown };
    const rawCode = typeof rec.code === "string" ? rec.code : "";
    const message = typeof rec.message === "string" && rec.message.length > 0 ? rec.message : undefined;
    const details =
      rec.details && typeof rec.details === "object" && !Array.isArray(rec.details)
        ? (rec.details as Record<string, unknown>)
        : undefined;
    if (Object.hasOwn(BOT_ERROR_DEFINITIONS, rawCode)) {
      return new BotError(rawCode as BotErrorCode, message, details);
    }
    if (rawCode === "computer/invalid-argument") {
      return new BotError("protocol/args-invalid", message ?? "invalid computer argument", details);
    }
    if (rawCode === "computer/auth-failed") {
      return new BotError("auth/invalid", message ?? "computer stream auth failed", details);
    }
    return new BotError("computer/unavailable", message ?? "Mac computer daemon returned an error", details);
  }
  return new BotError("computer/unavailable", String(err));
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

function parseObservePayload(raw: unknown): ComputerObservePayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.frameSeq !== "number" ||
    !Number.isSafeInteger(r.frameSeq) ||
    typeof r.width !== "number" ||
    !Number.isSafeInteger(r.width) ||
    r.width <= 0 ||
    typeof r.height !== "number" ||
    !Number.isSafeInteger(r.height) ||
    r.height <= 0 ||
    typeof r.jpegBase64 !== "string" ||
    r.jpegBase64.length === 0
  ) {
    return null;
  }
  const timestampMs = typeof r.timestampMs === "number" && Number.isFinite(r.timestampMs) ? Math.floor(r.timestampMs) : Date.now();
  const byteLength = typeof r.byteLength === "number" && Number.isSafeInteger(r.byteLength) && r.byteLength >= 0
    ? r.byteLength
    : Buffer.byteLength(r.jpegBase64, "base64");
  const frontmostApp = typeof r.frontmostApp === "string" && r.frontmostApp.length > 0 ? r.frontmostApp : null;
  const rawWindows = Array.isArray(r.botDisplayWindows) ? r.botDisplayWindows : [];
  const botDisplayWindows = rawWindows
    .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === "object" && !Array.isArray(w)))
    .slice(0, 128)
    .map(w => ({
      app: typeof w.app === "string" ? w.app.slice(0, 256) : "Unknown",
      title: typeof w.title === "string" ? w.title.slice(0, 256) : "",
      ...(typeof w.x === "number" && Number.isFinite(w.x) ? { x: w.x } : {}),
      ...(typeof w.y === "number" && Number.isFinite(w.y) ? { y: w.y } : {}),
      ...(typeof w.width === "number" && Number.isFinite(w.width) ? { width: w.width } : {}),
      ...(typeof w.height === "number" && Number.isFinite(w.height) ? { height: w.height } : {}),
    }));
  return {
    ok: true,
    frameSeq: r.frameSeq,
    timestampMs,
    width: r.width,
    height: r.height,
    mimeType: "image/jpeg",
    byteLength,
    jpegBase64: r.jpegBase64,
    frontmostApp,
    botDisplayWindows,
  };
}

export class ComputerBridgeServer {
  readonly #config: ResolvedBotComputerConfig;
  readonly #authToken: string;
  readonly #ledger?: BotLedger;
  readonly #nodeId?: string;
  readonly #now: () => number;
  readonly #defaultRpcTimeoutMs: number;

  readonly #httpServer: Server;
  readonly #wss: WebSocketServer;
  readonly #pendingRpcs = new Map<number, PendingRpc>();
  readonly #stateListeners = new Set<(frame: BotComputerStateFrame) => void>();
  readonly #trackedSessions = new Map<string, TrackedComputerStreamSession>();
  readonly #unconfirmedRevokes = new Set<string>();
  #openingStreams = 0;

  #listening = false;
  #host: string;
  #port: number;
  #daemonWs: WebSocket | null = null;
  #daemonReady = false;
  #browserReady = false;
  #browserGeneration = 0;
  #rpcSeq = 1;
  #daemonId: string | null = null;
  #hostName: string | null = null;
  #controlMode: BotComputerStateMode = "idle";
  #context: BotComputerContext;

  constructor(options: ComputerBridgeServerOptions) {
    if (!isAllowedComputerListenHost(options.config.internalListenHost, options.config.allowContainerBind === true)) {
      throw new BotError(
        "protocol/args-invalid",
        `ComputerBridgeServer refuses host "${options.config.internalListenHost}" (allowContainerBind=${options.config.allowContainerBind === true})`,
      );
    }
    this.#config = options.config;
    this.#authToken = validateComputerSharedSecret(options.config.authToken, "computer.authToken");
    this.#ledger = options.ledger;
    this.#nodeId = options.nodeId;
    this.#now = options.now ?? (() => Date.now());
    this.#defaultRpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.#host = options.config.internalListenHost;
    this.#port = options.config.internalListenPort;

    this.#context = {
      enabled: true,
      daemonOnline: false,
      displayReady: false,
      screenLocked: false,
      tccReady: false,
      execEnabled: this.#config.execEnabled,
      controlMode: "idle",
      display: DEFAULT_DISPLAY,
    };

    this.#httpServer = createHttpServer((_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
    this.#wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_BRIDGE_PAYLOAD_BYTES,
    });
    this.#httpServer.on("upgrade", (req, socket, head) => {
      if (options.canStartWork?.() === false) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        return;
      }
      this.handleUpgrade(req, socket, head);
    });
  }

  get ownerAccountId(): string {
    return this.#config.ownerAccountId;
  }

  get execEnabled(): boolean {
    return this.#config.execEnabled;
  }

  get host(): string {
    return this.#host;
  }

  get port(): number {
    return this.#port;
  }

  get url(): string {
    const formattedHost = this.#host.includes(":") ? `[${this.#host}]` : this.#host;
    return `ws://${formattedHost}:${this.#port}${COMPUTER_INTERNAL_BRIDGE_PATH}`;
  }

  get isListening(): boolean {
    return this.#listening;
  }

  get browserReady(): boolean {
    return this.isDaemonOnline && this.#browserReady;
  }

  get browserGeneration(): number {
    return this.#browserGeneration;
  }

  get isDaemonOnline(): boolean {
    return this.#daemonReady && this.#daemonWs !== null && this.#daemonWs.readyState === WebSocket.OPEN;
  }

  get daemonId(): string | null {
    return this.#daemonId;
  }

  get hostName(): string | null {
    return this.#hostName;
  }

  get controlMode(): BotComputerStateMode {
    return this.#controlMode;
  }

  get hasComputerActivity(): boolean {
    return this.#openingStreams > 0 || this.#unconfirmedRevokes.size > 0 || this.#trackedSessions.size > 0 ||
      this.#pendingRpcs.size > 0 || this.#controlMode !== "idle";
  }

  getContext(): BotComputerContext {
    return {
      ...this.#context,
      daemonOnline: this.isDaemonOnline,
      execEnabled: this.#context.execEnabled && this.#config.execEnabled,
      controlMode: toContextMode(this.#controlMode),
      display: { ...this.#context.display },
    };
  }

  getStateFrame(reason?: string): BotComputerStateFrame {
    const ctx = this.getContext();
    return {
      t: "bot/computer/state",
      daemonOnline: ctx.daemonOnline,
      displayReady: ctx.displayReady,
      screenLocked: ctx.screenLocked,
      tccReady: ctx.tccReady,
      execEnabled: ctx.execEnabled,
      controlMode: this.isDaemonOnline ? this.#controlMode : "idle",
      display: ctx.display,
      ...(ctx.activeOwnerBotId ? { activeOwnerBotId: ctx.activeOwnerBotId } : {}),
      ...(ctx.activeOwnerBotName ? { activeOwnerBotName: ctx.activeOwnerBotName } : {}),
      ...(reason ? { reason: reason.slice(0, 256) } : {}),
      at: this.#now(),
    };
  }

  onStateChange(listener: (frame: BotComputerStateFrame) => void): () => void {
    this.#stateListeners.add(listener);
    return () => {
      this.#stateListeners.delete(listener);
    };
  }

  getTrackedSessions(): readonly TrackedComputerStreamSession[] {
    return [...this.#trackedSessions.values()];
  }

  async listen(): Promise<{ host: string; port: number; url: string }> {
    if (this.#listening) {
      return { host: this.#host, port: this.#port, url: this.url };
    }
    if (!isAllowedComputerListenHost(this.#config.internalListenHost, this.#config.allowContainerBind === true)) {
      throw new BotError(
        "protocol/args-invalid",
        `ComputerBridgeServer refuses host "${this.#config.internalListenHost}" (allowContainerBind=${this.#config.allowContainerBind === true})`,
      );
    }

    await new Promise<void>((resolve, reject) => {
      this.#httpServer.once("error", reject);
      this.#httpServer.listen(this.#config.internalListenPort, this.#config.internalListenHost, () => {
        this.#httpServer.off("error", reject);
        resolve();
      });
    });

    const addr = this.#httpServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to determine ComputerBridgeServer bound address");
    }
    this.#host = this.#config.internalListenHost;
    this.#port = addr.port;
    this.#listening = true;
    return { host: this.#host, port: this.#port, url: this.url };
  }

  async close(): Promise<void> {
    this.rejectAllPendingRpcs(new BotError("computer/unavailable", "computer bridge server closing"));
    if (this.#daemonWs) {
      const ws = this.#daemonWs;
      this.#daemonWs = null;
      this.#daemonReady = false;
      try {
        ws.close(1001, "bridge-shutdown");
      } catch {
        ws.terminate();
      }
    }
    this.#trackedSessions.clear();
    this.#unconfirmedRevokes.clear();
    await new Promise<void>(resolve => {
      this.#wss.close(() => resolve());
    });
    if (this.#listening) {
      this.#listening = false;
      this.#httpServer.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        this.#httpServer.close(err => (err ? reject(err) : resolve()));
      });
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const rawUrl = req.url ?? "";
    if (rawUrl !== COMPUTER_INTERNAL_BRIDGE_PATH) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (req.headers["x-forwarded-for"] !== undefined || req.headers.forwarded !== undefined) {
      this.audit("computer.bridge.rejected", "forwarded-header-forbidden");
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const protoHeader = req.headers["x-cetus-computer-protocol"];
    const protoValue = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
    if (protoValue !== "1") {
      this.audit("computer.bridge.rejected", "bad-protocol-header");
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const authHeader = req.headers.authorization;
    const authValue = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    const bearerPrefix = "Bearer ";
    if (!authValue || !authValue.startsWith(bearerPrefix)) {
      this.audit("computer.bridge.rejected", "missing-bearer");
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const providedToken = authValue.slice(bearerPrefix.length);
    if (!constantTimeTokenMatch(providedToken, this.#authToken)) {
      this.audit("computer.bridge.rejected", "invalid-token");
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    this.#wss.handleUpgrade(req, socket, head, ws => {
      this.attachDaemon(ws);
    });
  }

  private attachDaemon(ws: WebSocket): void {
    // Supersede any previous stale daemon socket cleanly
    if (this.#daemonWs && this.#daemonWs !== ws) {
      const prev = this.#daemonWs;
      this.#daemonWs = null;
      this.#daemonReady = false;
      this.rejectAllPendingRpcs(new BotError("computer/unavailable", "daemon reconnected"));
      try {
        prev.removeAllListeners();
        prev.close(1000, "superseded");
      } catch {
        prev.terminate();
      }
    }

    this.#daemonWs = ws;
    this.#daemonReady = false;

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (this.#daemonWs !== ws || isBinary) return;
      this.handleDaemonMessage(ws, rawDataToString(data));
    });

    ws.on("close", () => {
      if (this.#daemonWs !== ws) return;
      this.#daemonWs = null;
      const wasReady = this.#daemonReady;
      this.#daemonReady = false;
      this.#controlMode = "idle";
      const { activeOwnerBotId: _ownerId, activeOwnerBotName: _ownerName, ...baseCtx } = this.#context;
      this.#context = {
        ...baseCtx,
        daemonOnline: false,
        controlMode: "idle",
      };
      this.rejectAllPendingRpcs(new BotError("computer/unavailable", "Mac computer daemon disconnected"));
      if (wasReady) {
        this.audit("computer.bridge.disconnected", "closed");
        this.emitStateChange("daemon-disconnected");
      }
    });

    ws.on("error", () => {
      // Followed by close; avoid unhandled error event
    });
  }

  private handleDaemonMessage(ws: WebSocket, raw: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.t === "ping") {
      this.sendJson(ws, { t: "pong", ts: typeof msg.ts === "number" ? msg.ts : this.#now() });
      return;
    }
    if (msg.t === "pong") {
      return;
    }

    if (msg.t === "hello") {
      if (msg.protocolVersion !== 1) {
        ws.close(1002, "unsupported-protocol-version");
        return;
      }
      this.#daemonId = typeof msg.daemonId === "string" ? msg.daemonId : null;
      this.#hostName = typeof msg.hostName === "string" ? msg.hostName : null;
      this.applyIncomingState(msg.state, msg.controlMode);
      this.#browserReady = msg.browserReady === true;
      this.#browserGeneration++;
      this.#daemonReady = true;
      this.reconcileStreams(msg.streamSessionIds);
      this.#context = { ...this.#context, daemonOnline: true };
      this.audit("computer.bridge.connected", this.#daemonId ?? "daemon");
      this.emitStateChange("daemon-connected");
      return;
    }

    if (msg.t === "stream_sessions" && this.#daemonReady) {
      this.reconcileStreams(msg.sessionIds);
      return;
    }

    if (msg.t === "state") {
      this.applyIncomingState(msg.state, msg.controlMode);
      const reason = typeof msg.reason === "string" ? msg.reason : undefined;
      this.emitStateChange(reason);
      return;
    }

    if (msg.t === "rpc_result" && typeof msg.id === "number") {
      const pending = this.#pendingRpcs.get(msg.id);
      if (!pending) return;
      this.#pendingRpcs.delete(msg.id);
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      if (msg.ok === true) {
        pending.resolve(msg.result);
      } else {
        pending.reject(mapDaemonWireError(msg.error));
      }
    }
  }

  private reconcileStreams(raw: unknown): void {
    // A heartbeat and an RPC response may arrive in the same socket read, before openStream resumes.
    if (this.#openingStreams > 0) return;
    // Older daemons lack snapshots. Never expire a viewer based on the one-time ticket deadline.
    if (!Array.isArray(raw) || !raw.every(isBotComputerSessionId)) return;
    const live = new Set(raw);
    for (const id of this.#trackedSessions.keys()) {
      if (!live.has(id)) this.#trackedSessions.delete(id);
    }
    // A reconnect can outlive a lost revoke or even a runtime restart. Do not adopt orphan streams.
    this.#unconfirmedRevokes.clear();
    for (const sessionId of live) {
      if (this.#trackedSessions.has(sessionId)) continue;
      this.#unconfirmedRevokes.add(sessionId);
      this.pushRevoke({ sessionId, reason: "untracked_stream" });
    }
  }

  private applyIncomingState(rawState: unknown, rawControlMode: unknown): void {
    if (isBotComputerStateMode(rawControlMode)) {
      this.#controlMode = rawControlMode;
    }
    if (isBotComputerContext(rawState)) {
      if (!isBotComputerStateMode(rawControlMode)) {
        this.#controlMode = rawState.controlMode;
      }
      this.#context = {
        ...rawState,
        daemonOnline: true,
        execEnabled: rawState.execEnabled && this.#config.execEnabled,
        controlMode: toContextMode(this.#controlMode),
      };
    }
  }

  private emitStateChange(reason?: string): void {
    const frame = this.getStateFrame(reason);
    for (const listener of this.#stateListeners) {
      try {
        listener(frame);
      } catch {
        // Isolate listener failures
      }
    }
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private rejectAllPendingRpcs(error: Error): void {
    for (const [id, pending] of this.#pendingRpcs) {
      this.#pendingRpcs.delete(id);
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      pending.reject(error);
    }
  }

  private audit(event: string, outcome: string, subject?: string): void {
    if (!this.#ledger || !this.#nodeId) return;
    try {
      this.#ledger.appendAudit({
        at: this.#now(),
        event,
        nodeId: this.#nodeId,
        accountId: this.#config.ownerAccountId,
        subject: subject ?? this.#daemonId ?? "computer-bridge",
        outcome,
      });
    } catch {
      // Never break transport on audit failure
    }
  }

  /**
   * Forwards an RPC request to the connected Mac mini host daemon over the loopback reverse bridge.
   */
  callRpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
  ): Promise<T> {
    if (!this.isDaemonOnline || !this.#daemonWs) {
      return Promise.reject(new BotError("computer/unavailable", "Mac computer daemon is not connected"));
    }
    if (options.signal?.aborted) {
      return Promise.reject(new BotError("turn/cancelled", "computer RPC aborted"));
    }

    const ws = this.#daemonWs;
    const id = this.#rpcSeq++;
    const timeoutMs = options.timeoutMs ?? this.#defaultRpcTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      const cancelBrowser = () => {
        if (method === "computer/browser") this.sendJson(ws, { t: "rpc_cancel", id });
      };
      const onAbort = () => {
        const entry = this.#pendingRpcs.get(id);
        if (!entry) return;
        this.#pendingRpcs.delete(id);
        clearTimeout(entry.timer);
        cancelBrowser();
        reject(new BotError("turn/cancelled", `computer RPC ${method} aborted`));
      };
      const cleanupAbort = options.signal
        ? () => options.signal!.removeEventListener("abort", onAbort)
        : undefined;
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        const entry = this.#pendingRpcs.get(id);
        if (!entry) return;
        this.#pendingRpcs.delete(id);
        cleanupAbort?.();
        cancelBrowser();
        const code: BotErrorCode = method === "computer/exec" ? "computer/exec-timeout" : "computer/unavailable";
        reject(new BotError(code, `computer RPC ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      this.#pendingRpcs.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        cleanupAbort,
      });

      const sent = this.sendJson(ws, { t: "rpc", id, method, params });
      if (!sent) {
        this.#pendingRpcs.delete(id);
        clearTimeout(timer);
        cleanupAbort?.();
        reject(new BotError("computer/unavailable", "Failed to send RPC to Mac computer daemon"));
      }
    });
  }

  // -------------------------------------------------------------------------
  // High-level typed RPC wrappers
  // -------------------------------------------------------------------------

  async getStatus(signal?: AbortSignal): Promise<BotComputerStatusResult> {
    if (!this.isDaemonOnline) {
      return { context: this.getContext(), profile: null };
    }
    const statusRaw = await this.callRpc<Record<string, unknown>>("computer/status", {}, { signal });
    if (statusRaw && typeof statusRaw === "object") {
      this.applyIncomingState(statusRaw.context, statusRaw.controlMode);
    }
    let profile: MacHostProfile | null = null;
    try {
      profile = await this.getProfile(signal);
    } catch {
      profile = null;
    }
    return {
      context: this.getContext(),
      profile,
    };
  }

  async getProfile(signal?: AbortSignal): Promise<MacHostProfile> {
    const raw = await this.callRpc<unknown>("computer/profile", {}, { signal });
    const parsed = parseMacHostProfile(raw);
    if (!parsed) {
      throw new BotError("computer/unavailable", "Mac computer daemon returned malformed host profile");
    }
    return parsed;
  }

  async observe(
    params: { readonly quality?: number; readonly botId?: string; readonly botName?: string } = {},
    signal?: AbortSignal,
  ): Promise<ComputerObservePayload> {
    const raw = await this.callRpc<unknown>(
      "computer/observe",
      {
        ...(params.quality !== undefined ? { quality: params.quality } : {}),
        ...(params.botId ? { botId: params.botId } : {}),
        ...(params.botName ? { botName: params.botName } : {}),
      },
      { signal },
    );
    const parsed = parseObservePayload(raw);
    if (!parsed) {
      throw new BotError("computer/unavailable", "Mac computer daemon returned malformed observe payload");
    }
    return parsed;
  }

  async mouse(
    params: ComputerMouseParams,
    signal?: AbortSignal,
  ): Promise<{ readonly raw: Record<string, unknown>; readonly observe: ComputerObservePayload | null }> {
    const raw = await this.callRpc<Record<string, unknown>>("computer/mouse", { ...params }, { signal });
    const observe = raw && typeof raw === "object" ? parseObservePayload(raw.observe) : null;
    return { raw: raw && typeof raw === "object" ? raw : { ok: true }, observe };
  }

  async keyboard(
    params: ComputerKeyboardParams,
    signal?: AbortSignal,
  ): Promise<{ readonly raw: Record<string, unknown>; readonly observe: ComputerObservePayload | null }> {
    const raw = await this.callRpc<Record<string, unknown>>("computer/keyboard", { ...params }, { signal });
    const observe = raw && typeof raw === "object" ? parseObservePayload(raw.observe) : null;
    return { raw: raw && typeof raw === "object" ? raw : { ok: true }, observe };
  }

  async browser(
    params: { accountId: string; botId: string; botName?: string; threadId: string; input: MacBrowserAction },
    signal: AbortSignal,
  ): Promise<{ result: Record<string, unknown>; observe: ComputerObservePayload | null }> {
    if (params.accountId !== this.#config.ownerAccountId || !params.botId || !params.threadId) {
      throw new BotError("permission/denied", "Missing or invalid Mac browser owner");
    }
    if (!this.browserReady) throw new BotError("computer/unavailable", "Dedicated Mac Chrome unavailable");
    const raw = await this.callRpc<Record<string, unknown>>("computer/browser", params, { signal });
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BotError("computer/unavailable", "Invalid Mac browser response");
    }
    const { jpegBase64, ...result } = raw;
    const observe = jpegBase64 === undefined ? null : parseObservePayload({
      ...raw, frameSeq: raw.frameSeq ?? this.#now(), frontmostApp: "Bot Chrome",
    });
    if (jpegBase64 !== undefined && !observe) throw new BotError("computer/unavailable", "Invalid Chrome frame");
    return { result, observe };
  }

  async app(
    params: ComputerAppParams,
    signal?: AbortSignal,
  ): Promise<{ readonly raw: Record<string, unknown>; readonly observe: ComputerObservePayload | null }> {
    const raw = await this.callRpc<Record<string, unknown>>("computer/app", { ...params }, { signal });
    const observe = raw && typeof raw === "object" ? parseObservePayload(raw.observe) : null;
    return { raw: raw && typeof raw === "object" ? raw : { ok: true }, observe };
  }

  async exec(params: ComputerExecParams, signal?: AbortSignal): Promise<ComputerExecResult> {
    if (!this.#config.execEnabled) {
      throw new BotError("computer/exec-denied", "Host command execution is disabled in bot-runtime config");
    }
    const timeoutMs = Math.max(35_000, Math.min(130_000, (params.timeoutMs ?? 30_000) + 10_000));
    const raw = await this.callRpc<Record<string, unknown>>("computer/exec", { ...params }, { timeoutMs, signal });
    if (!raw || typeof raw !== "object") {
      throw new BotError("computer/unavailable", "Mac computer daemon returned invalid exec result");
    }
    if (raw.timedOut === true) {
      return {
        ok: false,
        exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null,
        signal: typeof raw.signal === "string" ? raw.signal : null,
        timedOut: true,
        aborted: raw.aborted === true,
        stdout: typeof raw.stdout === "string" ? raw.stdout : "",
        stderr: typeof raw.stderr === "string" ? raw.stderr : "",
        truncated: raw.truncated === true,
        durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
        effectiveTimeoutMs: typeof raw.effectiveTimeoutMs === "number" ? raw.effectiveTimeoutMs : (params.timeoutMs ?? 30_000),
      };
    }
    return {
      ok: raw.ok === true,
      exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null,
      signal: typeof raw.signal === "string" ? raw.signal : null,
      timedOut: false,
      aborted: raw.aborted === true,
      stdout: typeof raw.stdout === "string" ? raw.stdout : "",
      stderr: typeof raw.stderr === "string" ? raw.stderr : "",
      truncated: raw.truncated === true,
      durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
      effectiveTimeoutMs: typeof raw.effectiveTimeoutMs === "number" ? raw.effectiveTimeoutMs : (params.timeoutMs ?? 30_000),
    };
  }

  /**
   * Requests a 30s single-use Tailnet stream ticket from M1 daemon.
   * Explicitly maps M1's `spkiFingerprint` (43-char base64url) into protocol `tlsSpkiSha256B64`
   * and validates strictly via `parseBotComputerStreamOpenResult`.
   */
  async openStream(
    binding: {
      readonly accountId: string;
      readonly botId: string;
      readonly deviceId: string;
      readonly registrationId: string;
      readonly loginSessionId: string;
      readonly authEpoch: BotAuthEpoch;
    },
    signal?: AbortSignal,
  ): Promise<BotComputerStreamOpenResult> {
    if (binding.accountId !== this.#config.ownerAccountId) {
      throw new BotError("permission/denied", "computer stream is restricted to configured ownerAccountId");
    }
    let raw: Record<string, unknown>;
    this.#openingStreams++;
    try {
      raw = await this.callRpc<Record<string, unknown>>("computer/stream/open", {
        accountId: binding.accountId,
        botId: binding.botId,
        deviceId: binding.deviceId,
        registrationId: binding.registrationId,
        authEpoch: binding.authEpoch,
      }, { signal });
    } finally {
      this.#openingStreams--;
    }
    if (!raw || typeof raw !== "object") {
      throw new BotError("computer/unavailable", "Mac computer daemon returned empty stream open result");
    }
    // Critical SPKI alignment: use M1 daemon's `spkiFingerprint` (43-char unpadded base64url)
    // rather than M1's 44-char standard base64 `tlsSpkiSha256B64`.
    const candidate = {
      sessionId: raw.sessionId,
      ticket: raw.ticket,
      expiresAt: raw.expiresAt,
      tailnetUrl: raw.tailnetUrl,
      tlsSpkiSha256B64: raw.spkiFingerprint,
      ...(raw.iroh !== undefined && { iroh: raw.iroh }),
      display: raw.display,
      controlMode: raw.controlMode,
    };
    const parsed = parseBotComputerStreamOpenResult(candidate);
    if (!parsed) {
      throw new BotError(
        "computer/unavailable",
        "Mac computer daemon returned invalid stream URL or 43-char base64url SPKI pin",
      );
    }

    this.#trackedSessions.set(parsed.sessionId, {
      sessionId: parsed.sessionId,
      accountId: binding.accountId,
      botId: binding.botId,
      deviceId: binding.deviceId,
      registrationId: binding.registrationId,
      loginSessionId: binding.loginSessionId,
      authEpoch: binding.authEpoch,
      expiresAt: parsed.expiresAt,
    });
    this.audit("computer.stream.opened", "ok", parsed.sessionId);
    return parsed;
  }

  async closeStream(
    sessionId: string,
    accountId: string,
    signal?: AbortSignal,
  ): Promise<BotComputerStreamCloseResult> {
    if (accountId !== this.#config.ownerAccountId) {
      throw new BotError("permission/denied", "computer stream close is restricted to configured ownerAccountId");
    }
    const tracked = this.#trackedSessions.get(sessionId);
    if (tracked && tracked.accountId !== accountId) {
      throw new BotError("permission/denied", "stream session belongs to another account");
    }
    if (!this.isDaemonOnline) {
      return { closed: false, sessionId };
    }
    const reply = await this.callRpc<{ ok: boolean }>("computer/stream/close", { sessionId }, { signal });
    if (reply?.ok !== true) throw new BotError("computer/unavailable", "Mac daemon did not confirm stream close");
    this.#trackedSessions.delete(sessionId);
    this.#unconfirmedRevokes.delete(sessionId);
    this.audit("computer.stream.closed", "ok", sessionId);
    return { closed: true, sessionId };
  }

  async control(
    action: BotComputerControlAction,
    actor: string,
    signal?: AbortSignal,
  ): Promise<{ readonly result: BotComputerControlResult; readonly observe: ComputerObservePayload | null }> {
    const raw = await this.callRpc<Record<string, unknown>>(
      "computer/control",
      {
        action,
        actor,
        ...(action === "release" ? { captureAfter: true } : {}),
      },
      { signal },
    );
    if (!raw || typeof raw !== "object") {
      throw new BotError("computer/unavailable", "Mac computer daemon returned invalid control response");
    }
    if (isBotComputerStateMode(raw.controlMode)) {
      this.#controlMode = raw.controlMode;
      this.#context = { ...this.#context, controlMode: toContextMode(this.#controlMode) };
    }
    const observe = action === "release" ? parseObservePayload(raw.observe) : null;
    const candidate = {
      ok: true as const,
      action,
      controlMode: isBotComputerStateMode(raw.controlMode) ? raw.controlMode : this.#controlMode,
      ...(typeof raw.abortedExecs === "number" ? { abortedExecs: raw.abortedExecs } : {}),
      ...(typeof raw.releasedModifiers === "number" ? { releasedModifiers: raw.releasedModifiers } : {}),
    };
    const parsed = parseBotComputerControlResult(candidate);
    if (!parsed) {
      throw new BotError("computer/unavailable", "Mac computer daemon returned invalid control result");
    }
    this.audit(`computer.control.${action}`, "ok", actor);
    return { result: parsed, observe };
  }

  // -------------------------------------------------------------------------
  // Active revocation & authEpoch push to Mac daemon
  // -------------------------------------------------------------------------

  private markRevoked(sessionId: string): void {
    // A best-effort revoke is not proof that a viewer stopped. Only a snapshot or close ACK can clear busy.
    this.#trackedSessions.delete(sessionId);
    this.#unconfirmedRevokes.add(sessionId);
  }

  revokeSubject(
    subject: Pick<TrackedComputerStreamSession, "accountId" | "botId" | "deviceId" | "registrationId" | "authEpoch">,
    reason: string,
  ): void {
    const { accountId, botId, deviceId, registrationId, authEpoch } = subject;
    for (const [sessionId, session] of this.#trackedSessions) {
      if (session.accountId !== accountId || session.botId !== botId || session.deviceId !== deviceId ||
          session.registrationId !== registrationId || !botAuthEpochsEqual(session.authEpoch, authEpoch)) continue;
      this.markRevoked(sessionId);
      // Even old daemons support a precise session ID. Never send a device's epoch as account-wide truth.
      if (!this.browserReady) this.pushRevoke({ sessionId, accountId, reason });
    }
    if (this.browserReady) this.pushRevoke({ accountId, botId, deviceId, registrationId, authEpoch, reason });
  }

  pushAuthEpoch(params: {
    readonly authEpoch: BotAuthEpoch;
    readonly accountId?: string;
    readonly reason?: string;
  }): boolean {
    for (const [sid, session] of this.#trackedSessions) {
      if (params.accountId && session.accountId !== params.accountId) continue;
      if (!botAuthEpochsEqual(session.authEpoch, params.authEpoch)) {
        this.markRevoked(sid);
      }
    }
    if (!this.#daemonWs || this.#daemonWs.readyState !== WebSocket.OPEN) return false;
    this.audit("computer.bridge.push_auth_epoch", params.reason ?? "auth_epoch_updated");
    return this.sendJson(this.#daemonWs, {
      t: "auth_epoch",
      authEpoch: params.authEpoch,
      ...(params.accountId ? { accountId: params.accountId } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
    });
  }

  pushRevoke(params: {
    readonly botId?: string;
    readonly sessionId?: string;
    readonly accountId?: string;
    readonly deviceId?: string;
    readonly registrationId?: string;
    readonly authEpoch?: BotAuthEpoch;
    readonly currentAuthEpoch?: BotAuthEpoch;
    readonly all?: boolean;
    readonly reason?: string;
  }): boolean {
    if (!this.#daemonWs || this.#daemonWs.readyState !== WebSocket.OPEN) return false;
    this.audit("computer.bridge.push_revoke", params.reason ?? "revoked", params.sessionId ?? params.accountId);
    return this.sendJson(this.#daemonWs, {
      t: "revoke",
      ...params,
    });
  }

  revokeLoginSession(loginSessionId: string, accountId: string, reason = "login_revoked"): number {
    let pushed = 0;
    for (const [sid, session] of this.#trackedSessions) {
      if (session.loginSessionId === loginSessionId && session.accountId === accountId) {
        this.markRevoked(sid);
        if (this.pushRevoke({ sessionId: sid, accountId, reason })) {
          pushed++;
        }
      }
    }
    return pushed;
  }

  revokeRegistration(accountId: string, registrationId: string, reason = "registration_revoked"): boolean {
    for (const [sid, session] of this.#trackedSessions) {
      if (session.accountId === accountId && session.registrationId === registrationId) {
        this.markRevoked(sid);
      }
    }
    return this.pushRevoke({ accountId, registrationId, reason });
  }

  revokeForBot(botId: string, accountId: string, reason = "bot_computer_disabled"): number {
    let pushed = 0;
    for (const [sid, session] of this.#trackedSessions) {
      if (session.botId === botId && session.accountId === accountId) {
        this.markRevoked(sid);
        if (this.pushRevoke({ sessionId: sid, accountId, reason })) {
          pushed++;
        }
      }
    }
    // Browser processes can outlive all viewing sessions. Only capable daemons understand bot-scoped revocation.
    if (this.browserReady) this.pushRevoke({ botId, accountId, reason });
    return pushed;
  }

  revokeAllForAccount(accountId: string, reason = "account_revoked"): boolean {
    for (const [sid, session] of this.#trackedSessions) {
      if (session.accountId === accountId) {
        this.markRevoked(sid);
      }
    }
    return this.pushRevoke({ accountId, all: true, reason });
  }
}

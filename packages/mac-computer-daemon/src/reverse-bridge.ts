/**
 * Outbound reverse WebSocket client from Mac mini host daemon to
 * `bot-runtime` loopback endpoint (`ws://127.0.0.1:8789/internal/computer/v1`).
 *
 * Authenticates with a 256-bit shared secret, maintains exponential-backoff reconnect
 * and ping/pong heartbeat, serves bot-runtime tool RPCs, issues/revokes stream tickets,
 * and pushes real-time state transitions.
 */
import { parseMacBrowserAction } from "@dsh-mobile/protocol";
import type { BrowserManager } from "./browser-manager.ts";
import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { WebSocket, type RawData } from "ws";
import type { AuditLogger } from "./audit.ts";
import { validateLoopbackWsUrl, validateSharedSecret } from "./config.ts";
import { toContextControlMode, type ControlStateMachine } from "./control-state.ts";
import type { ExecRunner } from "./exec-runner.ts";
import type { HelperRpcClient, SensitiveAppPolicy } from "./helper-client.ts";
import { collectMacHostProfile } from "./host-profile.ts";
import type { StreamServer } from "./stream-server.ts";
import {
  ComputerError,
  type AppActionParams,
  type AuthEpochValue,
  type BotActionOwner,
  type BotComputerContext,
  type ExecRequest,
  type HelperStatusSnapshot,
  type KeyboardActionParams,
  type MouseActionParams,
  type RevokeFilter,
  type StreamOpenResult,
  type StreamTicketBinding,
  type TlsMaterial,
} from "./types.ts";

export interface ReverseBridgeOptions {
  readonly browser?: BrowserManager;
  readonly url: string;
  readonly authToken: string;
  readonly daemonId?: string;
  readonly hostName?: string;
  readonly execEnabled: boolean;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly controlState: ControlStateMachine;
  readonly helper: HelperRpcClient;
  readonly sensitiveAppPolicy: SensitiveAppPolicy;
  readonly execRunner: ExecRunner;
  readonly streamServer: StreamServer;
  readonly irohStreamDescriptor?: () => { readonly endpointId: string; readonly relayUrl?: string; readonly directAddrs?: readonly string[] } | null;
  readonly tls: TlsMaterial;
  readonly audit?: AuditLogger;
  readonly heartbeatIntervalMs?: number;
  readonly heartbeatTimeoutMs?: number;
  readonly initialReconnectMs?: number;
  readonly maxReconnectMs?: number;
  readonly postActionCaptureDelayMs?: number;
}

export class ReverseBridgeClient {
  private static readonly MOUSE_CAPTURE_QUALITY = 0.62;
  private readonly browser?: BrowserManager;
  private readonly browserCalls = new Map<unknown, { controller: AbortController; accountId: string; botId: string }>();
  private readonly url: string;
  private readonly authToken: string;
  private readonly daemonId: string;
  private readonly hostName: string;
  private readonly execEnabled: boolean;
  private readonly displayWidth: number;
  private readonly displayHeight: number;
  private readonly controlState: ControlStateMachine;
  private readonly helper: HelperRpcClient;
  private readonly sensitiveAppPolicy: SensitiveAppPolicy;
  private readonly execRunner: ExecRunner;
  private readonly streamServer: StreamServer;
  private readonly irohStreamDescriptor?: () => { readonly endpointId: string; readonly relayUrl?: string; readonly directAddrs?: readonly string[] } | null;
  private readonly tls: TlsMaterial;
  private readonly audit?: AuditLogger;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly initialReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly postActionCaptureDelayMs: number;

  private ws: WebSocket | null = null;
  private running = false;
  private connected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubState: (() => void) | null = null;
  private lastHelperStatus: HelperStatusSnapshot | null = null;

  constructor(options: ReverseBridgeOptions) {
    this.browser = options.browser;
    this.url = validateLoopbackWsUrl(options.url);
    this.authToken = validateSharedSecret(options.authToken);
    this.daemonId = options.daemonId ?? "mcd_" + randomBytes(8).toString("hex");
    this.hostName = options.hostName ?? hostname();
    this.execEnabled = options.execEnabled;
    this.displayWidth = options.displayWidth;
    this.displayHeight = options.displayHeight;
    this.controlState = options.controlState;
    this.helper = options.helper;
    this.sensitiveAppPolicy = options.sensitiveAppPolicy;
    this.execRunner = options.execRunner;
    this.streamServer = options.streamServer;
    this.irohStreamDescriptor = options.irohStreamDescriptor;
    this.tls = options.tls;
    this.audit = options.audit;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000;
    this.initialReconnectMs = options.initialReconnectMs ?? 500;
    this.maxReconnectMs = options.maxReconnectMs ?? 15_000;
    this.postActionCaptureDelayMs = options.postActionCaptureDelayMs ?? 350;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubState = this.controlState.onStateChange((mode, _prev, reason) => {
      if (mode === "human_takeover" || mode === "estop") this.browser?.invalidateApprovals();
      void this.pushStateNotification(mode, reason);
    });
    this.connectNow();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.cancelBrowserCalls();
    this.unsubState?.();
    this.unsubState = null;
    this.clearTimers();

    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      this.connected = false;
      try {
        sock.removeAllListeners();
        sock.close(1000, "daemon-shutdown");
      } catch {
        // Ignore.
      }
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private connectNow(): void {
    if (!this.running) return;
    this.clearTimers();

    const ws = new WebSocket(this.url, {
      headers: {
        Authorization: `Bearer ${this.authToken}`,
        "X-Cetus-Computer-Protocol": "1",
        "X-Cetus-Daemon-Id": this.daemonId,
      },
      handshakeTimeout: 5_000,
    });
    this.ws = ws;

    ws.on("open", () => {
      if (this.ws !== ws) {
        ws.close();
        return;
      }
      this.connected = true;
      this.reconnectAttempt = 0;
      this.controlState.onBridgeConnected();
      this.startHeartbeat(ws);
      void this.sendHello(ws);
      this.audit?.log({
        event: "bridge.connected",
        outcome: "ok",
        summary: `Connected reverse bridge to ${this.url}`,
      });
    });

    ws.on("pong", () => {
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) return;
      void this.handleIncomingMessage(ws, rawToString(data));
    });

    ws.on("close", (code, reasonBuf) => {
      if (this.ws !== ws) return;
      const wasConnected = this.connected;
      this.ws = null;
      this.connected = false;
      this.clearTimers();
      this.cancelBrowserCalls();
      this.controlState.onBridgeDisconnected();
      if (wasConnected) {
        this.audit?.log({
          event: "bridge.disconnected",
          outcome: "info",
          summary: `Reverse bridge closed (code=${code}, reason=${reasonBuf.toString("utf8") || "none"})`,
        });
      }
      if (this.running) {
        this.scheduleReconnect();
      }
    });

    ws.on("error", () => {
      // Followed immediately by 'close'; avoid unhandled error event.
    });
  }

  private startHeartbeat(ws: WebSocket): void {
    this.heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.ping();
        this.sendJson(ws, { t: "stream_sessions", sessionIds: this.controlState.getStreamSessionIds() });
      } catch {
        return;
      }
      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        if (this.ws === ws) {
          ws.terminate();
        }
      }, this.heartbeatTimeoutMs);
      this.pongTimer.unref?.();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    const base = Math.min(this.maxReconnectMs, this.initialReconnectMs * Math.pow(2, this.reconnectAttempt));
    const jitter = Math.floor(Math.random() * Math.min(250, base * 0.25));
    const delayMs = base + jitter;
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectNow();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private async buildContextSnapshot(): Promise<BotComputerContext> {
    let st: HelperStatusSnapshot | null = null;
    if (this.helper.isConnected) {
      try {
        st = await this.helper.getStatus();
        this.lastHelperStatus = st;
      } catch {
        st = this.lastHelperStatus;
      }
    }
    const tccReady = Boolean(st && st.tcc.screenCapture && st.tcc.accessibility && st.tcc.postEvent);
    const activeOwner = this.controlState.activeOwner;
    return {
      enabled: true,
      daemonOnline: true,
      displayReady: Boolean(st?.display.virtualReady),
      screenLocked: Boolean(st?.screenLocked),
      tccReady,
      execEnabled: this.execEnabled,
      controlMode: toContextControlMode(this.controlState.mode),
      display: {
        width: st?.display.width ?? this.displayWidth,
        height: st?.display.height ?? this.displayHeight,
      },
      ...(activeOwner?.botId ? { activeOwnerBotId: activeOwner.botId } : {}),
      ...(activeOwner?.botName ? { activeOwnerBotName: activeOwner.botName } : {}),
    };
  }

  private async sendHello(ws: WebSocket): Promise<void> {
    const state = await this.buildContextSnapshot();
    this.sendJson(ws, {
      t: "hello",
      ...(this.browser ? { browserReady: true } : {}),
      streamSessionIds: this.controlState.getStreamSessionIds(),
      protocolVersion: 1,
      daemonId: this.daemonId,
      hostName: this.hostName,
      stream: {
        host: this.streamServer.host,
        port: this.streamServer.port,
        path: "/computer/v1/stream",
        tailnetUrl: this.streamServer.tailnetUrl,
        spkiFingerprint: this.tls.spkiFingerprint,
        tlsSpkiSha256B64: this.tls.tlsSpkiSha256B64,
      },
      display: state.display,
      state,
      controlMode: this.controlState.mode,
    });
  }

  private async pushStateNotification(mode: string, reason: string): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const state = await this.buildContextSnapshot();
    this.sendJson(this.ws, {
      t: "state",
      controlMode: mode,
      reason,
      state,
    });
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private async handleIncomingMessage(ws: WebSocket, raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.t === "ping") {
      this.sendJson(ws, { t: "pong", ts: msg.ts ?? Date.now() });
      return;
    }

    // Immediate async revocation push from bot-runtime.
    if (msg.t === "revoke") {
      this.handleRevokePayload(msg);
      return;
    }

    if (msg.t === "rpc_cancel") {
      this.browserCalls.get(msg.id)?.controller.abort();
      return;
    }
    if (msg.t === "auth_epoch") {
      if (msg.authEpoch !== undefined) {
        this.revokeBrowsers(msg);
        this.controlState.revokeStaleAuthEpoch(msg.authEpoch as AuthEpochValue, {
          accountId: typeof msg.accountId === "string" ? msg.accountId : undefined,
          reason: typeof msg.reason === "string" ? msg.reason : "auth-epoch-updated",
        });
      }
      return;
    }

    if (msg.t !== "rpc" || typeof msg.method !== "string") {
      return;
    }

    const id = msg.id;
    const params = (typeof msg.params === "object" && msg.params !== null ? msg.params : {}) as Record<string, unknown>;

    try {
      const result = await this.dispatchRpc(msg.method, params, id);
      this.sendJson(ws, { t: "rpc_result", id, ok: true, result });
    } catch (err) {
      const wireErr = err instanceof ComputerError
        ? err.toWire()
        : { code: "computer/unavailable", message: err instanceof Error ? err.message : String(err) };
      this.sendJson(ws, { t: "rpc_result", id, ok: false, error: wireErr });
    }
  }

  private handleRevokePayload(payload: Record<string, unknown>): { revokedSessionIds: string[] } {
    if (!payload.sessionId) this.revokeBrowsers(payload);
    if (payload.currentAuthEpoch !== undefined) {
      const revokedSessionIds = this.controlState.revokeStaleAuthEpoch(
        payload.currentAuthEpoch as AuthEpochValue,
        {
          accountId: typeof payload.accountId === "string" ? payload.accountId : undefined,
          reason: typeof payload.reason === "string" ? payload.reason : "auth-epoch-changed",
        },
      );
      return { revokedSessionIds };
    }

    const filter: RevokeFilter = {
      botId: typeof payload.botId === "string" ? payload.botId : undefined,
      sessionId: typeof payload.sessionId === "string" ? payload.sessionId : undefined,
      accountId: typeof payload.accountId === "string" ? payload.accountId : undefined,
      deviceId: typeof payload.deviceId === "string" ? payload.deviceId : undefined,
      registrationId: typeof payload.registrationId === "string" ? payload.registrationId : undefined,
      authEpoch: payload.authEpoch as AuthEpochValue | undefined,
      all: payload.all === true,
      reason: typeof payload.reason === "string" ? payload.reason : "bridge-revoke",
    };
    const revokedSessionIds = this.controlState.revokeStreams(filter);
    if (filter.all) {
      this.execRunner.abortAll("bridge-revoke-all");
      void this.safeReleaseModifiers();
    }
    return { revokedSessionIds };
  }

  private cancelBrowserCalls(accountId?: string, botId?: string): void {
    if (!accountId) this.browser?.invalidateApprovals();
    for (const call of this.browserCalls.values()) {
      if ((!accountId || accountId === call.accountId) && (!botId || botId === call.botId)) call.controller.abort();
    }
  }

  private revokeBrowsers(payload: Record<string, unknown>): void {
    const accountId = typeof payload.accountId === "string" ? payload.accountId : undefined;
    const botId = typeof payload.botId === "string" ? payload.botId : undefined;
    this.cancelBrowserCalls(accountId, botId);
    void this.browser?.close(accountId ? { accountId, botId } : undefined).catch(() => {
      this.audit?.log({ event: "browser.close", outcome: "error" });
    });
  }

  private async browserAction(params: Record<string, unknown>, id: unknown): Promise<unknown> {
    if (!this.browser) throw new ComputerError("computer/unavailable", "Dedicated Chrome unavailable");
    const { accountId, botId, threadId } = params;
    const input = parseMacBrowserAction(params.input, "runtime");
    if (!input || !validId(accountId) || !validId(botId) || !validId(threadId) || this.browserCalls.has(id)) {
      throw new ComputerError("computer/invalid-argument", "Invalid browser request");
    }
    const controller = new AbortController();
    const { signal } = controller;
    this.browserCalls.set(id, { controller, accountId, botId });
    const unsubscribe = this.controlState.onStateChange(mode => {
      if (mode === "human_takeover") controller.abort("takeover");
      if (mode === "estop") controller.abort();
    });
    try {
      const lease = await this.controlState.beginBotAction(async () => {
        const status = await this.helper.getStatus();
        return { screenLocked: status.screenLocked, tccReady: status.tcc.screenCapture, hidIdleSeconds: status.hidIdleSeconds };
      }, { owner: extractBotOwner(params), signal, skipHidYield: true });
      try {
        signal.throwIfAborted();
        const result = await this.browser.run({ accountId, botId, threadId }, input, signal);
        signal.throwIfAborted();
        this.audit?.log({ event: `browser.${input.action}`, actor: botId, outcome: result.approvalRequired ? "info" : "ok" });
        return result;
      } finally {
        lease.release();
      }
    } catch (err) {
      this.audit?.log({ event: `browser.${input.action}`, actor: botId, outcome: "error" });
      if (this.controlState.mode === "human_takeover") throw new ComputerError("computer/takeover-active", "Human takeover active");
      if (err instanceof ComputerError) throw err;
      throw new ComputerError("computer/unavailable", signal.aborted ? "Browser action cancelled" : "Browser action failed");
    } finally {
      unsubscribe();
      this.browserCalls.delete(id);
    }
  }

  /** Directly dispatch an RPC method (also exposed for unit/smoke testing). */
  async dispatchRpc(method: string, params: Record<string, unknown>, id: unknown = Symbol()): Promise<unknown> {
    switch (method) {
      case "computer/browser": return this.browserAction(params, id);
      case "computer/status": {
        const context = await this.buildContextSnapshot();
        return {
          context,
          controlMode: this.controlState.mode,
          activeStreams: this.streamServer.activeClientCount,
          helperConnected: this.helper.isConnected,
          stream: {
            tailnetUrl: this.streamServer.tailnetUrl,
            spkiFingerprint: this.tls.spkiFingerprint,
            tlsSpkiSha256B64: this.tls.tlsSpkiSha256B64,
          },
        };
      }

      case "computer/profile": {
        let helperStatus: HelperStatusSnapshot | null = null;
        if (this.helper.isConnected) {
          try {
            helperStatus = await this.helper.getStatus();
            this.lastHelperStatus = helperStatus;
          } catch {
            helperStatus = null;
          }
        }
        return collectMacHostProfile({
          helperStatus,
          sensitiveAppPolicy: this.sensitiveAppPolicy,
          fallbackDisplay: { width: this.displayWidth, height: this.displayHeight },
        });
      }

      case "computer/observe": {
        return this.performBotObserveLocked(
          typeof params.quality === "number" ? params.quality : 0.65,
          extractBotOwner(params),
        );
      }

      case "computer/mouse": {
        const owner = extractBotOwner(params);
        const { botId: _b, botName: _n, ...mouseParams } = params;
        return this.performBotMouse(mouseParams as unknown as MouseActionParams, owner);
      }

      case "computer/keyboard": {
        const owner = extractBotOwner(params);
        const { botId: _b, botName: _n, ...keyParams } = params;
        return this.performBotKeyboard(keyParams as unknown as KeyboardActionParams, owner);
      }

      case "computer/app": {
        const owner = extractBotOwner(params);
        const { botId: _b, botName: _n, ...appParams } = params;
        return this.performBotApp(appParams as unknown as AppActionParams, owner);
      }

      case "computer/exec": {
        if (!this.execEnabled) {
          throw new ComputerError("computer/exec-denied", "Host command execution is disabled in daemon config");
        }
        const req: ExecRequest = {
          bin: typeof params.bin === "string" ? params.bin : undefined,
          args: Array.isArray(params.args) ? params.args.map(String) : undefined,
          command: typeof params.command === "string" ? params.command : undefined,
          cwd: typeof params.cwd === "string" ? params.cwd : undefined,
          timeoutMs: typeof params.timeoutMs === "number" ? params.timeoutMs : undefined,
        };
        const actor = typeof params.actor === "string" ? params.actor : "admin";
        return this.execRunner.run(req, actor);
      }

      case "computer/stream/open": {
        const binding: StreamTicketBinding = {
          ...(validId(params.botId) ? { botId: params.botId } : {}),
          accountId: String(params.accountId ?? ""),
          deviceId: String(params.deviceId ?? ""),
          registrationId: String(params.registrationId ?? ""),
          authEpoch: (params.authEpoch ?? 0) as AuthEpochValue,
          sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined,
        };
        const issued = this.controlState.issueStreamTicket(binding);
        const irohDesc = this.irohStreamDescriptor?.() ?? null;
        const result: StreamOpenResult = {
          sessionId: issued.sessionId,
          ticket: issued.ticket,
          expiresAt: issued.expiresAt,
          tailnetUrl: this.streamServer.tailnetUrl,
          spkiFingerprint: this.tls.spkiFingerprint,
          tlsSpkiSha256B64: this.tls.tlsSpkiSha256B64,
          ...(irohDesc && { iroh: irohDesc }),
          display: { width: this.displayWidth, height: this.displayHeight },
          controlMode: this.controlState.mode,
        };
        this.audit?.log({
          event: "stream.ticket_issued",
          outcome: "ok",
          actor: binding.accountId,
          details: { sessionId: issued.sessionId, deviceId: binding.deviceId, expiresAt: issued.expiresAt },
        });
        return result;
      }

      case "computer/stream/close": {
        const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
        if (!sessionId) {
          throw new ComputerError("computer/invalid-argument", "sessionId is required");
        }
        const revoked = this.controlState.revokeStreams({ sessionId, reason: "stream-close" });
        return { ok: true, revokedSessionIds: revoked };
      }

      case "computer/control": {
        const action = params.action;
        const actor = typeof params.actor === "string" ? params.actor : "admin";
        if (action === "takeover") {
          const mode = this.controlState.requestTakeover(actor);
          this.audit?.log({ event: "control.takeover", outcome: "ok", actor });
          return { ok: true, controlMode: mode };
        }
        if (action === "release") {
          const mode = this.controlState.releaseTakeover(actor);
          this.audit?.log({ event: "control.release", outcome: "ok", actor });
          let postReleaseFrame: unknown = null;
          if (params.captureAfter !== false && this.helper.isConnected) {
            try {
              postReleaseFrame = await this.performBotObserve(0.65);
            } catch {
              postReleaseFrame = null;
            }
          }
          return { ok: true, controlMode: mode, observe: postReleaseFrame };
        }
        if (action === "estop") {
          const mode = this.controlState.triggerEstop("rpc-estop");
          this.revokeBrowsers({ all: true });
          const abortedExecs = this.execRunner.abortAll("estop");
          const modRes = await this.safeReleaseModifiers();
          this.audit?.log({
            event: "control.estop",
            outcome: "ok",
            actor,
            details: { abortedExecs, releasedModifiers: modRes.releasedModifiers },
          });
          return {
            ok: true,
            controlMode: mode,
            abortedExecs,
            releasedModifiers: modRes.releasedModifiers,
          };
        }
        if (action === "clear_estop") {
          const mode = this.controlState.clearEstop("rpc-clear-estop");
          return { ok: true, controlMode: mode };
        }
        throw new ComputerError("computer/invalid-argument", `Unsupported control action: ${String(action)}`);
      }

      case "computer/revoke": {
        return { ok: true, ...this.handleRevokePayload(params) };
      }

      default:
        throw new ComputerError("computer/invalid-argument", `Unknown RPC method: ${method}`);
    }
  }

  private async safeReleaseModifiers(): Promise<{ ok: boolean; releasedModifiers: number }> {
    if (!this.helper.isConnected) return { ok: false, releasedModifiers: 0 };
    try {
      return await this.helper.releaseModifiers();
    } catch {
      return { ok: false, releasedModifiers: 0 };
    }
  }

  private async performBotObserveLocked(
    quality: number,
    owner?: BotActionOwner,
  ): Promise<Record<string, unknown>> {
    const lease = await this.controlState.beginBotAction(
      async () => {
        const st = await this.helper.getStatus();
        this.lastHelperStatus = st;
        return {
          screenLocked: st.screenLocked,
          tccReady: st.tcc.screenCapture,
          hidIdleSeconds: st.hidIdleSeconds,
          humanIdleSeconds: st.humanIdleSeconds,
          humanActive: st.humanActive,
        };
      },
      { owner, skipHidYield: true },
    );

    try {
      return await this.performBotObserve(quality);
    } finally {
      lease.release();
    }
  }

  private async performBotObserve(quality: number): Promise<Record<string, unknown>> {
    const status = await this.helper.getStatus();
    this.lastHelperStatus = status;
    if (status.screenLocked) {
      throw new ComputerError("computer/screen-locked", "Mac screen is locked; cannot observe GUI");
    }
    if (!status.tcc.screenCapture) {
      throw new ComputerError("computer/permission-missing", "Screen Recording TCC permission is missing");
    }
    this.sensitiveAppPolicy.assertStatusAllowed(status);

    const frame = await this.helper.captureFrame(quality);
    return {
      ok: true,
      ...frame,
      frontmostApp: status.frontmostApp?.name || status.frontmostApp?.bundleId || null,
      botDisplayWindows: status.botDisplayWindows.map((w) => ({
        app: w.app,
        title: w.title.slice(0, 120),
        x: w.x,
        y: w.y,
        width: w.width,
        height: w.height,
      })),
    };
  }

  private async captureFrameHashQuietly(quality = ReverseBridgeClient.MOUSE_CAPTURE_QUALITY): Promise<string | undefined> {
    try {
      const frame = await this.helper.captureFrame(quality);
      if (!frame.jpegBase64) return undefined;
      return createHash("sha256").update(frame.jpegBase64, "base64").digest("hex");
    } catch {
      return undefined;
    }
  }

  private async performBotMouse(
    params: MouseActionParams,
    owner?: BotActionOwner,
  ): Promise<Record<string, unknown>> {
    const lease = await this.controlState.beginBotAction(
      async () => {
        const st = await this.helper.getStatus();
        this.lastHelperStatus = st;
        return {
          screenLocked: st.screenLocked,
          tccReady: st.tcc.accessibility && st.tcc.postEvent,
          hidIdleSeconds: st.hidIdleSeconds,
          humanIdleSeconds: st.humanIdleSeconds,
          humanActive: st.humanActive,
        };
      },
      { owner },
    );

    try {
      const st = await this.helper.getStatus();
      this.lastHelperStatus = st;
      this.sensitiveAppPolicy.assertStatusAllowed(st);

      const beforeHash = params.captureAfter && st.tcc.screenCapture
        ? await this.captureFrameHashQuietly(ReverseBridgeClient.MOUSE_CAPTURE_QUALITY)
        : undefined;

      const res = await this.helper.mouse({
        ...params,
        restoreCursor: params.restoreCursor ?? true,
      });

      if (params.captureAfter) {
        await delay(this.postActionCaptureDelayMs);
        try {
          const observe = await this.performBotObserve(ReverseBridgeClient.MOUSE_CAPTURE_QUALITY);
          const afterHash = typeof observe.jpegBase64 === "string" && observe.jpegBase64.length > 0
            ? createHash("sha256").update(observe.jpegBase64, "base64").digest("hex")
            : undefined;
          const frameChanged = beforeHash && afterHash ? afterHash !== beforeHash : undefined;
          return {
            ...res,
            ...(frameChanged !== undefined ? { frameChanged } : {}),
            observe,
          };
        } catch (err) {
          const code = err instanceof ComputerError ? err.code : "computer/unavailable";
          return {
            ...res,
            postActionCaptureError: code,
          };
        }
      }
      return res;
    } finally {
      lease.release();
    }
  }

  private async performBotKeyboard(
    params: KeyboardActionParams,
    owner?: BotActionOwner,
  ): Promise<Record<string, unknown>> {
    const lease = await this.controlState.beginBotAction(
      async () => {
        const st = await this.helper.getStatus();
        this.lastHelperStatus = st;
        return {
          screenLocked: st.screenLocked,
          tccReady: st.tcc.accessibility && st.tcc.postEvent,
          hidIdleSeconds: st.hidIdleSeconds,
          humanIdleSeconds: st.humanIdleSeconds,
          humanActive: st.humanActive,
        };
      },
      { owner },
    );

    try {
      const st = await this.helper.getStatus();
      this.lastHelperStatus = st;
      this.sensitiveAppPolicy.assertStatusAllowed(st);

      const res = await this.helper.keyboard(params);

      if (params.captureAfter) {
        await delay(this.postActionCaptureDelayMs);
        try {
          const observe = await this.performBotObserve(0.62);
          return { ...res, observe };
        } catch {
          return res;
        }
      }
      return res;
    } finally {
      lease.release();
    }
  }

  private async performBotApp(
    params: AppActionParams,
    owner?: BotActionOwner,
  ): Promise<Record<string, unknown>> {
    if (params.action === "wait") {
      const ms = Math.max(50, Math.min(10_000, Math.round(params.waitMs ?? 1_000)));
      const lease = await this.controlState.beginBotAction(
        async () => {
          const st = await this.helper.getStatus();
          this.lastHelperStatus = st;
          return {
            screenLocked: st.screenLocked,
            tccReady: st.tcc.screenCapture,
            hidIdleSeconds: st.hidIdleSeconds,
            humanIdleSeconds: st.humanIdleSeconds,
            humanActive: st.humanActive,
          };
        },
        { owner, skipHidYield: true },
      );
      try {
        await delay(ms);
        if (params.captureAfter) {
          const observe = await this.performBotObserve(0.62);
          return { ok: true, waitedMs: ms, observe };
        }
        return { ok: true, waitedMs: ms };
      } finally {
        lease.release();
      }
    }

    // Check target app against sensitive app blacklist BEFORE opening or focusing.
    this.sensitiveAppPolicy.assertAllowedTarget({
      bundleId: params.bundleId,
      appName: params.appName,
    });

    const lease = await this.controlState.beginBotAction(
      async () => {
        const st = await this.helper.getStatus();
        this.lastHelperStatus = st;
        return {
          screenLocked: st.screenLocked,
          tccReady: st.tcc.accessibility,
          hidIdleSeconds: st.hidIdleSeconds,
          humanIdleSeconds: st.humanIdleSeconds,
          humanActive: st.humanActive,
        };
      },
      { owner },
    );

    try {
      const res = await this.helper.openApp({
        appName: params.appName,
        bundleId: params.bundleId,
        url: params.url,
        moveToBotDisplay: params.moveToBotDisplay ?? true,
      });
      if (params.captureAfter) {
        await delay(this.postActionCaptureDelayMs);
        try {
          const observe = await this.performBotObserve(0.62);
          return { ...res, observe };
        } catch {
          return res;
        }
      }
      return res;
    } finally {
      lease.release();
    }
  }
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && value.trim().length > 0 && value.trim() === value;
}

function extractBotOwner(params: Record<string, unknown>): BotActionOwner | undefined {
  const rawId = typeof params.botId === "string" ? params.botId.trim() : "";
  if (!rawId) return undefined;
  const botId = rawId.slice(0, 128);
  const rawName = typeof params.botName === "string" ? params.botName.trim() : "";
  return rawName ? { botId, botName: rawName.slice(0, 128) } : { botId };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    const t = setTimeout(resolvePromise, ms);
    t.unref?.();
  });
}

function rawToString(data: RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

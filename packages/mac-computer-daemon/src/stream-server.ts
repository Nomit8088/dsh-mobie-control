/**
 * Tailscale-only TLS + SPKI WebSocket desktop stream server.
 *
 * Wire contract (docs/bot/mac-computer.md §6.1):
 *  - Endpoint: wss://<tailnet-ipv4>:<streamPort>/computer/v1/stream
 *  - Client first frame (text JSON): { t: "auth", sessionId, ticket }
 *  - Server auth ok (text JSON):     { t: "ready", width, height, mode, fps }
 *  - Server video frame (binary):    [1B 0x01][4B seq uint32BE][8B tsMs float64BE][2B w uint16BE][2B h uint16BE][JPEG]
 *  - Client upstream (text JSON):    mouse / key (accepted ONLY in human_takeover, otherwise silently dropped), mode, ping
 */
import type { IncomingMessage } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { AuditLogger } from "./audit.ts";
import type { ControlStateMachine } from "./control-state.ts";
import type { HelperRpcClient } from "./helper-client.ts";
import { isTailnetIpv4 } from "./tls.ts";
import {
  ComputerError,
  type ActiveStreamSession,
  type BinaryVideoFrame,
  type ControlMode,
  type KeyboardActionParams,
  type MouseActionParams,
  type TlsMaterial,
} from "./types.ts";

export const STREAM_PATH = "/computer/v1/stream";
export const VIDEO_FRAME_TYPE = 0x01;
export const VIDEO_FRAME_HEADER_BYTES = 17; // 1B type + 4B seq + 8B tsMs + 2B w + 2B h

const DEFAULT_MAX_FRAME_BYTES = 1_572_864; // 1.5 MiB
const DEFAULT_MAX_BUFFERED_BYTES = 2 * 1024 * 1024; // 2 MiB backpressure skip threshold
const MAX_CLIENT_TEXT_BYTES = 16_384;

export function encodeStreamVideoFrame(frame: BinaryVideoFrame): Buffer {
  const buf = Buffer.allocUnsafe(VIDEO_FRAME_HEADER_BYTES + frame.jpeg.length);
  buf.writeUInt8(VIDEO_FRAME_TYPE, 0);
  buf.writeUInt32BE(frame.seq >>> 0, 1);
  buf.writeDoubleBE(frame.timestampMs, 5);
  buf.writeUInt16BE(frame.width & 0xffff, 13);
  buf.writeUInt16BE(frame.height & 0xffff, 15);
  frame.jpeg.copy(buf, VIDEO_FRAME_HEADER_BYTES);
  return buf;
}

export function decodeStreamVideoFrame(packet: Buffer): BinaryVideoFrame {
  if (packet.length < VIDEO_FRAME_HEADER_BYTES) {
    throw new Error(`video frame packet too short: ${packet.length} bytes`);
  }
  const type = packet.readUInt8(0);
  if (type !== VIDEO_FRAME_TYPE) {
    throw new Error(`unexpected video frame type: 0x${type.toString(16)}`);
  }
  const seq = packet.readUInt32BE(1);
  const timestampMs = packet.readDoubleBE(5);
  const width = packet.readUInt16BE(13);
  const height = packet.readUInt16BE(15);
  const jpeg = Buffer.from(packet.subarray(VIDEO_FRAME_HEADER_BYTES));
  return { seq, timestampMs, width, height, jpeg };
}

export interface StreamServerOptions {
  readonly bindHost: string;
  readonly port: number;
  readonly tls: TlsMaterial;
  readonly controlState: ControlStateMachine;
  readonly helper: HelperRpcClient;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly watchFps?: number;
  readonly watchQuality?: number;
  readonly takeoverFps?: number;
  readonly takeoverQuality?: number;
  readonly maxFrameBytes?: number;
  readonly maxBufferedBytes?: number;
  readonly authTimeoutMs?: number;
  readonly audit?: AuditLogger;
  /** Test-only flag permitting 127.0.0.1 bind (still rejects 0.0.0.0, ::, LAN IPs). */
  readonly allowTestLoopback?: boolean;
}

interface AuthenticatedClient {
  readonly ws: WebSocket;
  readonly session: ActiveStreamSession;
  requestedFps?: number;
}

export class StreamServer {
  private readonly bindHost: string;
  private readonly requestedPort: number;
  private readonly tls: TlsMaterial;
  private readonly controlState: ControlStateMachine;
  private readonly helper: HelperRpcClient;
  private readonly displayWidth: number;
  private readonly displayHeight: number;
  private readonly watchFps: number;
  private readonly watchQuality: number;
  private readonly takeoverFps: number;
  private readonly takeoverQuality: number;
  private readonly maxFrameBytes: number;
  private readonly maxBufferedBytes: number;
  private readonly authTimeoutMs: number;
  private readonly audit?: AuditLogger;

  private httpsServer: HttpsServer | null = null;
  private wss: WebSocketServer | null = null;
  private boundPort: number;
  private readonly clients = new Map<string, AuthenticatedClient>();
  private readonly pendingSockets = new Set<WebSocket>();
  private helperStreaming = false;
  private unsubFrame: (() => void) | null = null;
  private unsubState: (() => void) | null = null;
  private unsubRevoke: (() => void) | null = null;

  public droppedInputsCount = 0;
  public droppedFramesCount = 0;
  public broadcastFramesCount = 0;

  constructor(options: StreamServerOptions) {
    const host = options.bindHost.trim();
    const isAllowed = isTailnetIpv4(host) || (options.allowTestLoopback === true && host === "127.0.0.1");
    if (!isAllowed) {
      throw new Error(
        `StreamServer refuses non-Tailscale bind address "${host}" (0.0.0.0 / LAN / wildcard binding is strictly forbidden)`,
      );
    }

    this.bindHost = host;
    this.requestedPort = options.port;
    this.boundPort = options.port;
    this.tls = options.tls;
    this.controlState = options.controlState;
    this.helper = options.helper;
    this.displayWidth = options.displayWidth;
    this.displayHeight = options.displayHeight;
    this.watchFps = options.watchFps ?? 4;
    this.watchQuality = options.watchQuality ?? 0.58;
    this.takeoverFps = options.takeoverFps ?? 10;
    this.takeoverQuality = options.takeoverQuality ?? 0.65;
    this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
    this.maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
    this.authTimeoutMs = options.authTimeoutMs ?? 5_000;
    this.audit = options.audit;
  }

  get host(): string {
    return this.bindHost;
  }

  get port(): number {
    return this.boundPort;
  }

  get tailnetUrl(): string {
    return `wss://${this.bindHost}:${this.boundPort}${STREAM_PATH}`;
  }

  get activeClientCount(): number {
    return this.clients.size;
  }

  async start(): Promise<{ host: string; port: number; tailnetUrl: string }> {
    if (this.httpsServer) {
      return { host: this.bindHost, port: this.boundPort, tailnetUrl: this.tailnetUrl };
    }

    const httpsServer = createHttpsServer(
      {
        cert: this.tls.certPem,
        key: this.tls.keyPem,
        minVersion: "TLSv1.2",
      },
      (_req, res) => {
        res.statusCode = 404;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Not Found\n");
      },
    );

    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_CLIENT_TEXT_BYTES,
    });

    httpsServer.on("upgrade", (req: IncomingMessage, socket, head) => {
      let pathname = "";
      try {
        pathname = new URL(req.url ?? "/", `https://${this.bindHost}`).pathname;
      } catch {
        socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      if (pathname !== STREAM_PATH) {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws);
      });
    });

    await new Promise<void>((resolvePromise, rejectPromise) => {
      httpsServer.once("error", rejectPromise);
      httpsServer.listen(this.requestedPort, this.bindHost, () => {
        httpsServer.removeListener("error", rejectPromise);
        const addr = httpsServer.address() as AddressInfo | null;
        if (addr && typeof addr.port === "number") {
          this.boundPort = addr.port;
        }
        resolvePromise();
      });
    });

    this.httpsServer = httpsServer;
    this.wss = wss;

    this.unsubFrame = this.helper.onFrame((frame) => {
      this.broadcastFrame(frame);
    });
    this.unsubState = this.controlState.onStateChange((mode) => {
      this.handleModeChange(mode);
    });
    this.unsubRevoke = this.controlState.onRevokeStreams((sessionIds, reason) => {
      this.revokeSessions(sessionIds, reason);
    });

    this.audit?.log({
      event: "stream.server_started",
      outcome: "ok",
      summary: `Listening on ${this.tailnetUrl}`,
      details: { spkiFingerprint: this.tls.spkiFingerprint },
    });

    return { host: this.bindHost, port: this.boundPort, tailnetUrl: this.tailnetUrl };
  }

  async stop(): Promise<void> {
    this.unsubFrame?.();
    this.unsubFrame = null;
    this.unsubState?.();
    this.unsubState = null;
    this.unsubRevoke?.();
    this.unsubRevoke = null;

    for (const ws of this.pendingSockets) {
      try {
        ws.close(1001, "server-shutdown");
      } catch {
        // Ignore.
      }
    }
    this.pendingSockets.clear();

    for (const [, client] of this.clients) {
      try {
        client.ws.close(1001, "server-shutdown");
      } catch {
        // Ignore.
      }
    }
    this.clients.clear();

    await this.stopHelperStreamIfIdle();

    if (this.wss) {
      await new Promise<void>((resolvePromise) => {
        this.wss!.close(() => resolvePromise());
      });
      this.wss = null;
    }
    if (this.httpsServer) {
      await new Promise<void>((resolvePromise) => {
        this.httpsServer!.close(() => resolvePromise());
      });
      this.httpsServer = null;
    }
  }

  private targetStreamProfile(): { fps: number; quality: number } {
    const isTakeover = this.controlState.mode === "human_takeover";
    let baseFps = isTakeover ? this.takeoverFps : this.watchFps;
    const maxAllowed = isTakeover ? 12 : 4;
    for (const client of this.clients.values()) {
      if (client.requestedFps !== undefined) {
        baseFps = Math.max(1, Math.min(maxAllowed, client.requestedFps));
      }
    }
    return {
      fps: baseFps,
      quality: isTakeover ? this.takeoverQuality : this.watchQuality,
    };
  }

  private async ensureHelperStreamRunning(forceKeyframe = false): Promise<void> {
    if (this.clients.size === 0 || !this.helper.isConnected) return;
    const { fps, quality } = this.targetStreamProfile();
    try {
      if (!this.helperStreaming) {
        await this.helper.startStream(fps, quality);
        this.helperStreaming = true;
      } else {
        await this.helper.updateStream(fps, quality);
        if (forceKeyframe) {
          await this.helper.requestKeyframe();
        }
      }
    } catch (err) {
      const code = err instanceof ComputerError ? err.code : "computer/unavailable";
      const message = err instanceof Error ? err.message : String(err);
      this.broadcastJson({ t: "error", code, message });
    }
  }

  private async stopHelperStreamIfIdle(): Promise<void> {
    if (this.clients.size > 0 || !this.helperStreaming) return;
    this.helperStreaming = false;
    if (this.helper.isConnected) {
      try {
        await this.helper.stopStream();
      } catch {
        // Ignore stop errors during teardown.
      }
    }
  }

  private handleConnection(ws: WebSocket): void {
    this.pendingSockets.add(ws);
    let authenticated: AuthenticatedClient | null = null;

    const authTimer = setTimeout(() => {
      if (!authenticated) {
        this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "Stream authentication timed out" });
        ws.close(4001, "auth-timeout");
      }
    }, this.authTimeoutMs);
    authTimer.unref?.();

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        if (!authenticated) {
          clearTimeout(authTimer);
          this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "First frame must be text JSON auth" });
          ws.close(4001, "binary-before-auth");
        }
        return;
      }

      const rawText = rawDataToString(data);
      let msg: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawText);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("not object");
        }
        msg = parsed as Record<string, unknown>;
      } catch {
        if (!authenticated) {
          clearTimeout(authTimer);
          this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "Malformed JSON auth frame" });
          ws.close(4001, "malformed-auth");
        }
        return;
      }

      if (!authenticated) {
        clearTimeout(authTimer);
        if (msg.t !== "auth" || typeof msg.sessionId !== "string" || typeof msg.ticket !== "string") {
          this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "Expected { t: 'auth', sessionId, ticket }" });
          ws.close(4001, "invalid-auth-frame");
          return;
        }
        try {
          const session = this.controlState.consumeStreamTicket(msg.sessionId, msg.ticket);
          // Replace any stale socket with same sessionId.
          const existing = this.clients.get(session.sessionId);
          if (existing) {
            existing.ws.close(4009, "session-replaced");
            this.clients.delete(session.sessionId);
          }

          authenticated = { ws, session };
          this.pendingSockets.delete(ws);
          this.clients.set(session.sessionId, authenticated);

          const { fps } = this.targetStreamProfile();
          this.sendJson(ws, {
            t: "ready",
            sessionId: session.sessionId,
            width: this.displayWidth,
            height: this.displayHeight,
            mode: this.controlState.mode,
            fps,
          });
          this.audit?.log({
            event: "stream.client_authenticated",
            outcome: "ok",
            actor: session.accountId,
            details: { sessionId: session.sessionId, deviceId: session.deviceId },
          });
          void this.ensureHelperStreamRunning(true);
        } catch (err) {
          const code = err instanceof ComputerError ? err.code : "computer/auth-failed";
          const message = err instanceof Error ? err.message : "Authentication failed";
          this.audit?.log({
            event: "stream.auth_failed",
            outcome: "denied",
            summary: message,
            details: { sessionId: msg.sessionId, code },
          });
          this.sendJson(ws, { t: "error", code, message });
          ws.close(4003, "auth-failed");
        }
        return;
      }

      void this.handleClientMessage(authenticated, msg);
    });

    ws.on("close", () => {
      clearTimeout(authTimer);
      this.pendingSockets.delete(ws);
      if (authenticated) {
        const current = this.clients.get(authenticated.session.sessionId);
        if (current?.ws === ws) {
          this.clients.delete(authenticated.session.sessionId);
          this.controlState.unregisterStreamSession(authenticated.session.sessionId);
          void this.stopHelperStreamIfIdle();
        }
      }
    });

    ws.on("error", () => {
      // Close event handles cleanup.
    });
  }

  private async handleClientMessage(client: AuthenticatedClient, msg: Record<string, unknown>): Promise<void> {
    const type = msg.t;
    if (type === "ping") {
      this.sendJson(client.ws, { t: "pong", ts: msg.ts ?? null, serverTs: Date.now() });
      return;
    }

    if (type === "mode") {
      if (typeof msg.fps === "number" && Number.isFinite(msg.fps) && msg.fps >= 1) {
        client.requestedFps = Math.round(msg.fps);
        await this.ensureHelperStreamRunning(false);
        const { fps } = this.targetStreamProfile();
        this.sendJson(client.ws, { t: "state", mode: this.controlState.mode, fps });
      }
      return;
    }

    if (type === "mouse") {
      // Strictly accept mouse input ONLY in human_takeover mode; silently drop otherwise.
      if (!this.controlState.canAcceptRemoteInput()) {
        this.droppedInputsCount += 1;
        return;
      }
      const action = msg.action;
      const x = msg.x;
      const y = msg.y;
      if (
        typeof action !== "string"
        || !["click", "double_click", "right_click", "move", "drag", "scroll"].includes(action)
        || typeof x !== "number"
        || typeof y !== "number"
        || !Number.isFinite(x)
        || !Number.isFinite(y)
        || x < 0
        || x > this.displayWidth
        || y < 0
        || y > this.displayHeight
      ) {
        return;
      }
      const params: MouseActionParams = {
        action: action as MouseActionParams["action"],
        x,
        y,
        ...(typeof msg.toX === "number" && Number.isFinite(msg.toX) ? { toX: msg.toX } : {}),
        ...(typeof msg.toY === "number" && Number.isFinite(msg.toY) ? { toY: msg.toY } : {}),
        ...(msg.button === "left" || msg.button === "right" || msg.button === "middle" ? { button: msg.button } : {}),
        ...(typeof msg.deltaX === "number" && Number.isFinite(msg.deltaX) ? { deltaX: msg.deltaX } : {}),
        ...(typeof msg.deltaY === "number" && Number.isFinite(msg.deltaY) ? { deltaY: msg.deltaY } : {}),
        restoreCursor: false,
      };
      try {
        await this.helper.mouse(params);
      } catch (err) {
        const code = err instanceof ComputerError ? err.code : "computer/unavailable";
        this.sendJson(client.ws, { t: "error", code, message: (err as Error).message });
      }
      return;
    }

    if (type === "key") {
      // Strictly accept keyboard input ONLY in human_takeover mode; silently drop otherwise.
      if (!this.controlState.canAcceptRemoteInput()) {
        this.droppedInputsCount += 1;
        return;
      }
      const action = msg.action;
      if (
        typeof action !== "string"
        || !["type", "hotkey", "key_press", "key_down", "key_up"].includes(action)
      ) {
        return;
      }
      const modifiers = Array.isArray(msg.modifiers)
        ? msg.modifiers.filter((m): m is string => typeof m === "string").slice(0, 6)
        : undefined;
      const params: KeyboardActionParams = {
        action: action as KeyboardActionParams["action"],
        ...(typeof msg.text === "string" ? { text: msg.text } : {}),
        ...(msg.mode === "auto" || msg.mode === "unicode" || msg.mode === "clipboard" ? { mode: msg.mode } : {}),
        ...(typeof msg.key === "string" ? { key: msg.key } : {}),
        ...(modifiers ? { modifiers } : {}),
      };
      try {
        // Note: typed text during takeover (passwords/2FA) is NEVER logged or sent to bot-runtime.
        await this.helper.keyboard(params);
      } catch (err) {
        const code = err instanceof ComputerError ? err.code : "computer/unavailable";
        this.sendJson(client.ws, { t: "error", code, message: (err as Error).message });
      }
    }
  }

  /** Broadcast a binary video frame to all authenticated viewers with size and backpressure guards. */
  broadcastFrame(frame: BinaryVideoFrame): boolean {
    if (frame.jpeg.length === 0 || frame.jpeg.length > this.maxFrameBytes) {
      this.droppedFramesCount += 1;
      return false;
    }
    if (this.clients.size === 0) {
      return false;
    }
    const packet = encodeStreamVideoFrame(frame);
    let sent = 0;
    for (const client of this.clients.values()) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.ws.bufferedAmount > this.maxBufferedBytes) {
        this.droppedFramesCount += 1;
        continue;
      }
      client.ws.send(packet, { binary: true });
      sent += 1;
    }
    if (sent > 0) {
      this.broadcastFramesCount += 1;
      return true;
    }
    return false;
  }

  private handleModeChange(mode: ControlMode): void {
    const { fps } = this.targetStreamProfile();
    this.broadcastJson({ t: "state", mode, fps });
    if (this.clients.size > 0) {
      void this.ensureHelperStreamRunning(false);
    }
  }

  private revokeSessions(sessionIds: readonly string[], reason: string): void {
    for (const sessionId of sessionIds) {
      const client = this.clients.get(sessionId);
      if (!client) continue;
      this.clients.delete(sessionId);
      this.sendJson(client.ws, { t: "revoked", sessionId, reason });
      try {
        client.ws.close(4008, reason.slice(0, 100));
      } catch {
        // Ignore.
      }
    }
    if (this.clients.size === 0) {
      void this.stopHelperStreamIfIdle();
    }
    this.audit?.log({
      event: "stream.sessions_revoked",
      outcome: "info",
      summary: `Revoked ${sessionIds.length} stream session(s): ${reason}`,
      details: { count: sessionIds.length, reason },
    });
  }

  private broadcastJson(payload: Record<string, unknown>): void {
    const encoded = JSON.stringify(payload);
    for (const client of this.clients.values()) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(encoded);
      }
    }
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

/**
 * iroh QUIC desktop stream server for Mac Computer Daemon (`cetus/computer/v1`).
 *
 * Uses the exact same ticket authentication, binary JPEG frame encoding, and
 * human-takeover input guards as `StreamServer`, but runs directly over iroh
 * QUIC P2P + domestic self-hosted Relay (no Tailscale `utun` required).
 */
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  IROH_ALPN_COMPUTER_V1,
  IROH_IDLE_TIMEOUT_MS,
  IROH_KEEPALIVE_INTERVAL_MS,
  type IrohEndpointDescriptor,
} from "@dsh-mobile/protocol";
import type { AuditLogger } from "./audit.ts";
import type { ControlStateMachine } from "./control-state.ts";
import type { HelperRpcClient } from "./helper-client.ts";
import { encodeStreamVideoFrame } from "./stream-server.ts";
import type { ActiveStreamSession } from "./types.ts";

interface IrohNodeLike {
  readonly endpointId: string;
  localAddrs(): string[];
  sendText(connId: number, text: string): void;
  sendBinary(connId: number, data: Uint8Array): void;
  closeConnection(connId: number, code?: number, reason?: string): void;
  shutdown(): Promise<void>;
}

export interface IrohStreamServerOptions {
  readonly stateDir: string;
  readonly relayUrl?: string;
  readonly controlState: ControlStateMachine;
  readonly helper: HelperRpcClient;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly watchFps?: number;
  readonly watchQuality?: number;
  readonly takeoverFps?: number;
  readonly takeoverQuality?: number;
  readonly authTimeoutMs?: number;
  readonly audit?: AuditLogger;
  readonly startNode?: (
    cfg: { stateDir?: string; relayUrl?: string; alpns: string[]; keepaliveSecs: number; idleTimeoutSecs: number },
    onEvent: (ev: { type: string; connId: number; alpn?: string; text?: string }) => void,
  ) => Promise<IrohNodeLike>;
}

interface AuthedIrohClient {
  readonly connId: number;
  readonly session: ActiveStreamSession;
}

export class IrohStreamServer {
  private readonly opts: IrohStreamServerOptions;
  private node: IrohNodeLike | null = null;
  private readonly pending = new Map<number, NodeJS.Timeout>();
  private readonly clients = new Map<string, AuthedIrohClient>();
  private readonly connToSession = new Map<number, string>();
  private unsubFrame: (() => void) | null = null;
  private unsubState: (() => void) | null = null;
  private unsubRevoke: (() => void) | null = null;
  private streaming = false;

  constructor(opts: IrohStreamServerOptions) {
    this.opts = opts;
  }

  descriptor(): IrohEndpointDescriptor | null {
    if (!this.node) return null;
    const directAddrs = this.node.localAddrs().slice(0, 16);
    return {
      endpointId: this.node.endpointId,
      ...(this.opts.relayUrl && { relayUrl: this.opts.relayUrl }),
      ...(directAddrs.length > 0 && { directAddrs }),
    };
  }

  async start(): Promise<IrohEndpointDescriptor> {
    if (this.node) return this.descriptor()!;
    const startFn = this.opts.startNode ?? (async (cfg, onEv) => {
      const candidates = [
        new URL("../cetus-iroh/index.mjs", import.meta.url),
        new URL("../../cetus-iroh/index.mjs", import.meta.url),
      ];
      const chosen = candidates.find((u) => existsSync(fileURLToPath(u)));
      const specifier = chosen ? pathToFileURL(fileURLToPath(chosen)).href : "../../cetus-iroh/index.mjs";
      const mod = (await import(specifier)) as { IrohNode: { start: (c: unknown, cb: (ev: never) => void) => Promise<IrohNodeLike> } };
      return mod.IrohNode.start(cfg, onEv as never);
    });

    this.node = await startFn(
      {
        stateDir: this.opts.stateDir,
        ...(this.opts.relayUrl && { relayUrl: this.opts.relayUrl }),
        alpns: [IROH_ALPN_COMPUTER_V1],
        keepaliveSecs: Math.round(IROH_KEEPALIVE_INTERVAL_MS / 1000),
        idleTimeoutSecs: Math.round(IROH_IDLE_TIMEOUT_MS / 1000),
      },
      (ev) => this.handleEvent(ev),
    );

    this.unsubFrame = this.opts.helper.onFrame((frame) => {
      if (!this.node || this.clients.size === 0) return;
      const packet = encodeStreamVideoFrame(frame);
      for (const client of this.clients.values()) {
        try {
          this.node.sendBinary(client.connId, packet);
        } catch {
          // Backpressure / closed stream: skip frame cleanly
        }
      }
    });

    this.unsubState = this.opts.controlState.onStateChange((mode) => {
      const fps = mode === "human_takeover" ? (this.opts.takeoverFps ?? 10) : (this.opts.watchFps ?? 3);
      for (const client of this.clients.values()) {
        try {
          this.node?.sendText(client.connId, JSON.stringify({ t: "state", mode, fps }));
        } catch { /* ignore */ }
      }
      void this.reconcileHelperStream();
    });

    this.unsubRevoke = this.opts.controlState.onRevokeStreams((sessionIds, reason) => {
      for (const sessionId of sessionIds) {
        const client = this.clients.get(sessionId);
        if (!client) continue;
        this.node?.closeConnection(client.connId, 4003, reason);
        this.detachConn(client.connId);
      }
    });

    return this.descriptor()!;
  }

  async stop(): Promise<void> {
    this.unsubFrame?.();
    this.unsubState?.();
    this.unsubRevoke?.();
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    for (const client of [...this.clients.values()]) {
      this.node?.closeConnection(client.connId, 1001, "daemon_stopping");
      this.opts.controlState.unregisterStreamSession(client.session.sessionId);
    }
    this.clients.clear();
    this.connToSession.clear();
    await this.reconcileHelperStream();
    const node = this.node;
    this.node = null;
    if (node) await node.shutdown();
  }

  private handleEvent(ev: { type: string; connId: number; alpn?: string; text?: string }): void {
    if (ev.type === "incoming") {
      if (ev.alpn !== IROH_ALPN_COMPUTER_V1) {
        this.node?.closeConnection(ev.connId, 4002, "unsupported_alpn");
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(ev.connId);
        this.node?.closeConnection(ev.connId, 4001, "auth_timeout");
      }, this.opts.authTimeoutMs ?? 10_000);
      timer.unref?.();
      this.pending.set(ev.connId, timer);
      return;
    }

    if (ev.type === "closed") {
      this.detachConn(ev.connId);
      return;
    }

    if (ev.type !== "text" || typeof ev.text !== "string") return;
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(ev.text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const existingSessionId = this.connToSession.get(ev.connId);
    if (!existingSessionId) {
      if (msg.t !== "auth" || typeof msg.sessionId !== "string" || typeof msg.ticket !== "string") {
        this.node?.closeConnection(ev.connId, 4002, "expected_auth");
        return;
      }
      const timer = this.pending.get(ev.connId);
      if (timer) clearTimeout(timer);
      this.pending.delete(ev.connId);

      try {
        const session = this.opts.controlState.consumeStreamTicket(msg.sessionId, msg.ticket);
        this.clients.set(session.sessionId, { connId: ev.connId, session });
        this.connToSession.set(ev.connId, session.sessionId);
        const mode = this.opts.controlState.mode;
        const fps = mode === "human_takeover" ? (this.opts.takeoverFps ?? 10) : (this.opts.watchFps ?? 3);
        this.node?.sendText(
          ev.connId,
          JSON.stringify({ t: "ready", width: this.opts.displayWidth, height: this.opts.displayHeight, mode, fps }),
        );
        this.opts.audit?.log({ event: "stream.iroh_authenticated", outcome: "ok", actor: session.accountId, details: { sessionId: session.sessionId } });
        void this.reconcileHelperStream();
      } catch {
        this.node?.closeConnection(ev.connId, 4003, "invalid_ticket");
      }
      return;
    }

    if (msg.t === "ping") {
      try { this.node?.sendText(ev.connId, JSON.stringify({ t: "pong", at: msg.at ?? Date.now() })); } catch { /* ignore */ }
      return;
    }

    if (!this.opts.controlState.canAcceptRemoteInput()) return;
    if (msg.t === "mouse" && msg.input && typeof msg.input === "object") {
      void this.opts.helper.mouse(msg.input as never).catch(() => {});
    } else if (msg.t === "key" && msg.input && typeof msg.input === "object") {
      void this.opts.helper.keyboard(msg.input as never).catch(() => {});
    }
  }

  private detachConn(connId: number): void {
    const timer = this.pending.get(connId);
    if (timer) clearTimeout(timer);
    this.pending.delete(connId);
    const sessionId = this.connToSession.get(connId);
    if (sessionId) {
      this.connToSession.delete(connId);
      const client = this.clients.get(sessionId);
      if (client?.connId === connId) {
        this.clients.delete(sessionId);
        this.opts.controlState.unregisterStreamSession(sessionId);
      }
      void this.reconcileHelperStream();
    }
  }

  private async reconcileHelperStream(): Promise<void> {
    const want = this.clients.size > 0;
    if (want && !this.streaming) {
      const takeover = this.opts.controlState.mode === "human_takeover";
      const fps = takeover ? (this.opts.takeoverFps ?? 10) : (this.opts.watchFps ?? 3);
      const quality = takeover ? (this.opts.takeoverQuality ?? 68) : (this.opts.watchQuality ?? 55);
      await this.opts.helper.startStream(fps, quality).catch(() => {});
      this.streaming = true;
    } else if (!want && this.streaming) {
      this.streaming = false;
      await this.opts.helper.stopStream().catch(() => {});
    }
  }
}

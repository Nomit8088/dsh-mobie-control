/**
 * Bridge-side iroh QUIC transport (`cetus/mobile/v4`).
 *
 * Replaces Tailnet WSS with native QUIC P2P + domestic self-hosted iroh-relay:
 *  - 1-RTT channel-bound auth (`v4/hello` -> `v4/accepted` with embedded `hostInfo`)
 *  - Pipelined server-side concurrent `v4/bootstrap` (sessions + workspaces + pending + notify)
 *  - In-band `v4/renew` -> `v4/renewed` (zero disconnect on lease rotation)
 *  - 300s idle timeout + native 15s QUIC keepalive
 *  - Reuses existing Bridge `onRequest` / `sendFrame` / `MobileConnection`-compatible shape
 */
import {
  CLOSE_CODES,
  IROH_ALPN_MOBILE_V4,
  IROH_IDLE_TIMEOUT_MS,
  IROH_KEEPALIVE_INTERVAL_MS,
  MAX_CONNECTIONS_PER_HOST,
  CAP_WORKSPACE_LIST,
  deriveDefaultIrohRelayUrl,
  encodeFrame,
  makePong,
  makeResError,
  parseInboundFrame,
  platformCanonicalJson,
  type AccountContextV2,
  type IrohEndpointDescriptor,
  type IrohV4BootstrapPayload,
  type IrohV4BootstrapRequest,
  type IrohV4HostInfo,
  type OutboundFrame,
  type Principal,
  type ReqFrame,
  type ResFrame,
} from "@dsh-mobile/protocol";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PlatformAdmissionGate, PlatformConnectionAuthorization } from "./platform-admission.ts";
import type { LocalBinding, PlatformHandshakeDeps } from "./platform-handshake.ts";
import { authenticateIrohV4Hello, renewIrohV4Session } from "./iroh-handshake.ts";

export interface IrohNodeLike {
  readonly endpointId: string;
  localAddrs(): string[];
  waitOnline(timeoutMs?: number): Promise<void>;
  sendText(connId: number, text: string): void;
  closeConnection(connId: number, code?: number, reason?: string): void;
  shutdown(): Promise<void>;
}

export interface IrohBridgeConnection {
  readonly id: string;
  readonly connId: number;
  readonly remoteEndpointId: string;
  readonly tlsBinding: string;
  readonly transportKind: "iroh";
  readonly openedAt: number;
  generation: number;
  state: "awaiting-hello" | "ready" | "closing" | "closed";
  bindingId: string | undefined;
  deviceId: string | undefined;
  authEpoch: number | undefined;
  negotiatedCapabilities: readonly string[];
  platformPrincipal: Principal | undefined;
  platformContext: AccountContextV2 | undefined;
  platformAuthorization: PlatformConnectionAuthorization | undefined;
  localBinding: LocalBinding | undefined;
  sendFrame(frame: OutboundFrame): boolean;
  sendRawJson(obj: unknown): boolean;
  close(code: number, reason: string): void;
  isAlive(): boolean;
}

export interface IrohTransportDeps {
  stateDir: string;
  relayUrl?: string;
  relayQuicPort?: number;
  handshakeDeps: () => PlatformHandshakeDeps;
  admission: PlatformAdmissionGate;
  isPlatformAvailable: () => boolean;
  buildHostInfo: (context: AccountContextV2) => IrohV4HostInfo;
  onRequest: (connection: IrohBridgeConnection, frame: ReqFrame) => Promise<ResFrame> | ResFrame;
  onReady?: (connection: IrohBridgeConnection, principal: Principal, context: AccountContextV2) => void;
  onClose?: (connection: IrohBridgeConnection, code: number, reason: string) => void;
  /** Optional custom factory for isolated unit/integration tests. */
  startNode?: (
    config: { stateDir?: string; relayUrl?: string; relayQuicPort?: number; alpns: string[]; keepaliveSecs: number; idleTimeoutSecs: number },
    onEvent: (ev: { type: string; connId: number; remoteEndpointId?: string; alpn?: string; tlsBinding?: string; text?: string; code?: number; reason?: string }) => void,
  ) => Promise<IrohNodeLike>;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

const HANDSHAKE_TIMEOUT_MS = 30_000;

export class IrohMobileTransport {
  private readonly deps: IrohTransportDeps;
  private node: IrohNodeLike | undefined;
  private readonly byConnId = new Map<number, IrohBridgeConnection & { _idle?: NodeJS.Timeout; _hs?: NodeJS.Timeout }>();
  private readonly byBinding = new Map<string, IrohBridgeConnection & { _idle?: NodeJS.Timeout; _hs?: NodeJS.Timeout }>();
  private relayUrl: string | undefined;

  constructor(deps: IrohTransportDeps) {
    this.deps = deps;
  }

  get endpointId(): string | undefined {
    return this.node?.endpointId;
  }

  descriptor(): IrohEndpointDescriptor | null {
    if (!this.node) return null;
    const directAddrs = this.node.localAddrs().slice(0, 16);
    return {
      endpointId: this.node.endpointId,
      ...(this.relayUrl && { relayUrl: this.relayUrl }),
      ...(directAddrs.length > 0 && { directAddrs }),
    };
  }

  async start(): Promise<IrohEndpointDescriptor> {
    if (this.node) return this.descriptor()!;
    const origin = this.deps.handshakeDeps().origin;
    this.relayUrl = this.deps.relayUrl ?? (origin ? deriveDefaultIrohRelayUrl(origin) : undefined);

    const startFn = this.deps.startNode ?? (async (cfg, onEv) => {
      // Dynamic import so pure-TS tests without compiled N-API can still import Bridge modules.
      // Check bundled standalone package path (../cetus-iroh) before monorepo path (../../cetus-iroh).
      const candidates = [
        new URL("../cetus-iroh/index.mjs", import.meta.url),
        new URL("../../cetus-iroh/index.mjs", import.meta.url),
      ];
      const chosen = candidates.find((u) => existsSync(fileURLToPath(u)));
      const specifier = chosen ? pathToFileURL(fileURLToPath(chosen)).href : "../../cetus-iroh/index.mjs";
      const mod = (await import(specifier)) as { IrohNode: { start: (c: unknown, cb: (ev: never) => void) => Promise<IrohNodeLike> } };
      return mod.IrohNode.start(cfg, onEv as never);
    });

    const startedNode = await startFn(
      {
        stateDir: this.deps.stateDir,
        ...(this.relayUrl && { relayUrl: this.relayUrl }),
        ...(this.deps.relayQuicPort !== undefined && { relayQuicPort: this.deps.relayQuicPort }),
        alpns: [IROH_ALPN_MOBILE_V4],
        keepaliveSecs: Math.round(IROH_KEEPALIVE_INTERVAL_MS / 1000),
        idleTimeoutSecs: Math.round(IROH_IDLE_TIMEOUT_MS / 1000),
      },
      (event) => this.handleEvent(event),
    );
    this.node = startedNode;
    this.deps.log?.("info", `iroh v4 transport listening endpointId=${startedNode.endpointId}`);
    return this.descriptor()!;
  }

  async stop(): Promise<void> {
    for (const conn of [...this.byConnId.values()]) {
      conn.close(1001, "bridge_stopping");
    }
    this.byConnId.clear();
    this.byBinding.clear();
    const node = this.node;
    this.node = undefined;
    if (node) await node.shutdown();
  }

  /** Re-verify all active connections after a policy update / revocation from Gateway. */
  recheckConnections(): void {
    for (const conn of [...this.byConnId.values()]) {
      if (conn.state !== "ready" || !conn.platformAuthorization) continue;
      if (!this.deps.isPlatformAvailable() || !this.deps.admission.recheckConnection(conn.platformAuthorization).admit) {
        conn.close(CLOSE_CODES.revoked, "authority_revoked");
      }
    }
  }

  activeConnections(): IrohBridgeConnection[] {
    return [...this.byConnId.values()].filter((c) => c.state === "ready");
  }

  private handleEvent(ev: {
    type: string;
    connId: number;
    remoteEndpointId?: string;
    alpn?: string;
    tlsBinding?: string;
    text?: string;
    code?: number;
    reason?: string;
  }): void {
    switch (ev.type) {
      case "incoming": {
        if (ev.alpn !== IROH_ALPN_MOBILE_V4 || !ev.remoteEndpointId || !ev.tlsBinding) {
          this.node?.closeConnection(ev.connId, CLOSE_CODES.versionUnsupported, "unsupported_alpn");
          return;
        }
        if (this.byConnId.size >= MAX_CONNECTIONS_PER_HOST * 2) {
          this.node?.closeConnection(ev.connId, CLOSE_CODES.rateLimited, "rate_limited");
          return;
        }
        this.deps.log?.("info", `iroh v4 incoming connId=${ev.connId} remote=${ev.remoteEndpointId.slice(0, 12)}`);
        this.registerIncoming(ev.connId, ev.remoteEndpointId, ev.tlsBinding);
        return;
      }
      case "text": {
        const conn = this.byConnId.get(ev.connId);
        if (!conn || typeof ev.text !== "string") return;
        this.resetIdle(conn);
        void this.handleText(conn, ev.text).catch((err) => {
          this.deps.log?.("warn", `iroh v4 frame handler threw: ${err instanceof Error ? err.message : String(err)}`);
          conn.close(1011, "frame_error");
        });
        return;
      }
      case "closed": {
        const conn = this.byConnId.get(ev.connId);
        if (!conn) return;
        this.cleanup(conn, ev.code ?? 1006, ev.reason ?? "closed");
        return;
      }
    }
  }

  private registerIncoming(connId: number, remoteEndpointId: string, tlsBinding: string): void {
    const self = this;
    const conn: IrohBridgeConnection & { _idle?: NodeJS.Timeout; _hs?: NodeJS.Timeout } = {
      id: `iroh_${randomUUID().slice(0, 12)}`,
      connId,
      remoteEndpointId,
      tlsBinding,
      transportKind: "iroh",
      openedAt: Date.now(),
      generation: 1,
      state: "awaiting-hello",
      bindingId: undefined,
      deviceId: undefined,
      authEpoch: undefined,
      negotiatedCapabilities: [],
      platformPrincipal: undefined,
      platformContext: undefined,
      platformAuthorization: undefined,
      localBinding: undefined,
      sendRawJson(obj: unknown): boolean {
        if (this.state === "closed" || this.state === "closing" || !self.node) return false;
        try {
          self.node.sendText(connId, platformCanonicalJson(obj));
          self.resetIdle(conn);
          return true;
        } catch {
          return false;
        }
      },
      sendFrame(frame: OutboundFrame): boolean {
        if (this.state !== "ready" || !self.node) return false;
        try {
          self.node.sendText(connId, encodeFrame(frame));
          self.resetIdle(conn);
          return true;
        } catch {
          return false;
        }
      },
      close(code: number, reason: string): void {
        if (this.state === "closed") return;
        this.state = "closing";
        self.node?.closeConnection(connId, code, reason);
        self.cleanup(conn, code, reason);
      },
      isAlive(): boolean {
        return this.state === "ready";
      },
    };

    conn._hs = setTimeout(() => {
      if (conn.state === "awaiting-hello") conn.close(CLOSE_CODES.authTimeout, "handshake_timeout");
    }, HANDSHAKE_TIMEOUT_MS);
    conn._hs.unref?.();

    this.byConnId.set(connId, conn);
    this.resetIdle(conn);
  }

  private resetIdle(conn: IrohBridgeConnection & { _idle?: NodeJS.Timeout }): void {
    if (conn._idle) clearTimeout(conn._idle);
    if (conn.state === "closed" || conn.state === "closing") return;
    conn._idle = setTimeout(() => {
      conn.close(CLOSE_CODES.idleTimeout, "idle_timeout");
    }, IROH_IDLE_TIMEOUT_MS);
    conn._idle.unref?.();
  }

  private cleanup(conn: IrohBridgeConnection & { _idle?: NodeJS.Timeout; _hs?: NodeJS.Timeout }, code: number, reason: string): void {
    if (conn.state === "closed") return;
    conn.state = "closed";
    if (conn._idle) clearTimeout(conn._idle);
    if (conn._hs) clearTimeout(conn._hs);
    this.byConnId.delete(conn.connId);
    if (conn.bindingId && this.byBinding.get(conn.bindingId) === conn) {
      this.byBinding.delete(conn.bindingId);
    }
    this.deps.log?.("info", `iroh v4 closed connId=${conn.connId} code=${code} reason=${reason}`);
    this.deps.onClose?.(conn, code, reason);
  }

  private async handleText(conn: IrohBridgeConnection & { _idle?: NodeJS.Timeout; _hs?: NodeJS.Timeout }, rawText: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      conn.close(CLOSE_CODES.versionUnsupported, "invalid_json");
      return;
    }

    // Phase 1: 1-RTT v4/hello authentication
    if (conn.state === "awaiting-hello") {
      if (!this.deps.isPlatformAvailable()) {
        conn.sendRawJson({ t: "v4/rejected", code: "authority/unavailable" });
        conn.close(CLOSE_CODES.authFailed, "authority_unavailable");
        return;
      }
      let outcome;
      try {
        outcome = authenticateIrohV4Hello(
          this.deps.handshakeDeps(),
          parsed,
          conn.tlsBinding,
          (context) => this.deps.buildHostInfo(context),
        );
      } catch (err) {
        this.deps.log?.("warn", `iroh v4 hello threw: ${err instanceof Error ? err.message : String(err)}`);
        conn.sendRawJson({ t: "v4/rejected", code: "internal/error" });
        conn.close(CLOSE_CODES.authFailed, "handshake_error");
        return;
      }
      if (!outcome.ok) {
        this.deps.log?.("warn", `iroh v4 hello rejected connId=${conn.connId} code=${outcome.code}`);
        conn.sendRawJson(outcome.rejectedFrame);
        conn.close(CLOSE_CODES.authFailed, outcome.code);
        return;
      }

      if (conn._hs) clearTimeout(conn._hs);
      // Supersede any prior active connection for the exact same bindingId.
      const prior = this.byBinding.get(outcome.binding.bindingId);
      if (prior && prior !== conn) {
        prior.close(CLOSE_CODES.superseded, "superseded");
      }

      conn.bindingId = outcome.binding.bindingId;
      conn.deviceId = outcome.binding.deviceId;
      conn.authEpoch = outcome.principal.authEpoch.grant;
      conn.negotiatedCapabilities = outcome.negotiatedCapabilities;
      conn.platformPrincipal = outcome.principal;
      conn.platformContext = outcome.context;
      conn.platformAuthorization = outcome.authorization;
      conn.localBinding = outcome.binding;
      conn.state = "ready";
      this.byBinding.set(outcome.binding.bindingId, conn);

      // Immediately emit v4/accepted (includes embedded hostInfo & caps — zero host/info RTT!)
      this.deps.log?.("info", `iroh v4 accepted connId=${conn.connId} binding=${outcome.binding.bindingId.slice(0, 12)}`);
      conn.sendRawJson(outcome.acceptedFrame);
      this.deps.onReady?.(conn, outcome.principal, outcome.context);

      // Immediately execute pipelined bootstrap reads concurrently in the SAME RTT!
      if (outcome.bootstrap && conn.state === "ready") {
        await this.runBootstrap(conn, outcome.bootstrap, outcome.acceptedFrame.hostInfo.caps);
      }
      return;
    }

    if (conn.state !== "ready") return;

    // Phase 2: In-band lease renewal (`v4/renew`) — ZERO socket disconnect!
    if (parsed && typeof parsed === "object" && (parsed as { t?: unknown }).t === "v4/renew") {
      if (!conn.localBinding || !conn.platformPrincipal) {
        conn.close(CLOSE_CODES.authFailed, "missing_principal");
        return;
      }
      const renewed = renewIrohV4Session(this.deps.handshakeDeps(), parsed, {
        binding: conn.localBinding,
        principal: conn.platformPrincipal,
        tlsBinding: conn.tlsBinding,
      });
      if (!renewed.ok) {
        conn.sendRawJson(renewed.rejectedFrame);
        conn.close(CLOSE_CODES.revoked, renewed.code);
        return;
      }
      conn.platformPrincipal = renewed.principal;
      conn.platformContext = renewed.context;
      conn.platformAuthorization = renewed.authorization;
      conn.sendRawJson(renewed.renewedFrame);
      return;
    }

    // Phase 3: Standard business RPC & Ping frames
    if (!conn.platformAuthorization || !this.deps.admission.recheckConnection(conn.platformAuthorization).admit) {
      conn.close(CLOSE_CODES.revoked, "authority_revoked");
      return;
    }

    const inbound = parseInboundFrame(rawText);
    if (!inbound) {
      conn.close(CLOSE_CODES.versionUnsupported, "bad_frame");
      return;
    }

    if (inbound.t === "ping") {
      conn.sendFrame(makePong(inbound.at));
      return;
    }

    if (inbound.t === "req") {
      try {
        const res = await this.deps.onRequest(conn, inbound);
        if (conn.state === "ready") conn.sendFrame(res);
      } catch (err) {
        if (conn.state === "ready") {
          conn.sendFrame(makeResError(inbound.id, { code: "internal/error", message: err instanceof Error ? err.message : "request failed", retryable: false }));
        }
      }
    }
  }

  private async runBootstrap(
    conn: IrohBridgeConnection,
    req: IrohV4BootstrapRequest,
    caps: readonly string[],
  ): Promise<void> {
    const capSet = new Set(caps);
    const call = async (method: string, args: Record<string, unknown>): Promise<unknown | null> => {
      if (conn.state !== "ready") return null;
      try {
        const frame: ReqFrame = { t: "req", id: `boot_${method}_${Date.now()}`, method, args };
        const res = await this.deps.onRequest(conn, frame);
        return res.ok ? res.value : null;
      } catch {
        return null;
      }
    };

    const [workspaces, sessions, pending, notifications, resume] = await Promise.all([
      req.includeWorkspaces && capSet.has(CAP_WORKSPACE_LIST) ? call(CAP_WORKSPACE_LIST, {}) : null,
      req.includeSessions && capSet.has("session/list")
        ? call("session/list", req.archivedFilter && req.archivedFilter !== "hide" ? { archived: req.archivedFilter } : {})
        : null,
      req.includePending && capSet.has("pending/list") ? call("pending/list", {}) : null,
      req.notificationCursor && capSet.has("notification/subscribe")
        ? call("notification/subscribe", { cursor: req.notificationCursor })
        : null,
      req.resumeSession && capSet.has("session/subscribe")
        ? call("session/subscribe", { sessionId: req.resumeSession.sessionId })
        : null,
    ]);

    if (conn.state !== "ready") return;
    const payload: IrohV4BootstrapPayload = {
      ...(req.includeWorkspaces && { workspaces: workspaces as IrohV4BootstrapPayload["workspaces"] }),
      ...(req.includeSessions && { sessions: sessions as IrohV4BootstrapPayload["sessions"] }),
      ...(req.includePending && { pending: pending as IrohV4BootstrapPayload["pending"] }),
      ...(req.notificationCursor && { notifications: notifications as IrohV4BootstrapPayload["notifications"] }),
      ...(req.resumeSession && {
        resume: resume ? { sessionId: req.resumeSession.sessionId, snapshot: resume } : null,
      }),
    };
    conn.sendRawJson({ t: "v4/bootstrap", payload });
  }
}

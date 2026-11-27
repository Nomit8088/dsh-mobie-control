/**
 * Tailnet WSS transport for mobile/v3 business connections, with canonical-JSON
 * platform handshake, per-binding supersede, app-level ping, idle timeout, and
 * outbound backpressure (docs/shared/platform.md & protocol.md).
 */
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { createRequire } from "node:module";
import type { WebSocket, WebSocketServer } from "ws";

const require = createRequire(import.meta.url);
const wsModule = require("ws");
const RealWebSocket = (wsModule.WebSocket ?? wsModule) as typeof WebSocket;
const RealWebSocketServer = (wsModule.WebSocketServer ?? wsModule.Server) as typeof WebSocketServer;
import {
  CLOSE_CODES,
  DEFAULT_LIMITS,
  MAX_CONNECTIONS_PER_HOST,
  OUTBOUND_BUFFER_MAX_BYTES,
  OUTBOUND_BUFFER_MAX_FRAMES,
  BridgeError,
  toWireError,
  encodeFrame,
  frameByteLength,
  makeBye,
  makeErrorFrame,
  makePong,
  makeResError,
  parseInboundFrame,
  type ClientResFrame,
  type DeviceToolProgressFrame,
  type DeviceToolResultFrame,
  type DeviceControlEventFrame,
  type InboundFrame,
  type OutboundFrame,
  type ReqFrame,
  type ResFrame,
  type Ed25519Identity,
  isTailnetHost,
  type AccountContextV2,
  type Principal,
  type PlatformBusinessHandshake,
  PLATFORM_BUSINESS_PATH,
  PLATFORM_REQUIRED_CAPABILITIES,
  parsePlatformCanonicalWire,
  platformCanonicalJson,
} from "@dsh-mobile/protocol";
import type { BridgeStore } from "./store.ts";
import type { TlsMaterial } from "./types.ts";
import type { PlatformHandshakeSession } from "./platform-handshake.ts";
import type { PlatformAdmissionGate, PlatformConnectionAuthorization } from "./platform-admission.ts";

/** Optional platform (mobile/v3) business-transport wiring. Absent ⇒ /mobile/v3 404s. */
export interface PlatformTransportOptions {
  /** Platform HTTPS origin the handshake challenges are bound to. */
  origin: string;
  /** Fresh per-connection handshake session factory. */
  createSession: () => PlatformHandshakeSession;
  /** Instance admission gate shared with the request dispatcher. */
  admission: PlatformAdmissionGate;
  /** Object-fenced optional capabilities, selected from the active host composition. */
  capabilities?: (context: AccountContextV2) => readonly string[];
}

export interface TransportDeps {
  store: BridgeStore;
  hostIdentity: Ed25519Identity;
  hostId: string;
  hostName: string;
  platform: string;
  dshVersion: string;
  bridgeVersion: string;
  tls: TlsMaterial;
  caps: readonly string[];
  hostBootId: string;
  bindHost: string;
  port: number;
  /** Bridge→mobile frame ceiling (`limits.maxFrameBytes`). Defaults to {@link DEFAULT_LIMITS}. */
  maxFrameBytes?: number;
  /** Present only when the platform business plane is configured. */
  platformTransport?: PlatformTransportOptions;
  /** True when a platform origin/platform id is configured (503 vs 404 when temporarily unavailable). */
  platformRequired?: boolean;
  /** Live availability probe for the platform business plane. */
  isPlatformAvailable?: () => boolean;
  /** Optional diagnostic reason when `isPlatformAvailable()` returns false. */
  platformUnavailableReason?: () => string;
  /** Optional best-effort recovery trigger on rejected `/mobile/v3` upgrade. */
  onPlatformUnavailableUpgrade?: () => void;
  /** Optional authenticated dev-preview HTTP reverse-proxy handler under `/mobile/v3/dev-preview/*`. */
  devPreviewHttp?: (request: IncomingMessage, response: ServerResponse) => boolean;
  /** Optional authenticated dev-preview WebSocket upgrade handler under `/mobile/v3/dev-preview/*`. */
  devPreviewUpgrade?: (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
}

/** Result of deciding how to route an inbound WebSocket upgrade path. */
export type TransportUpgrade =
  | { action: "v3" }
  | { action: "reject"; reason: string; status?: 404 | 503 };

/**
 * Pure, side-effect-free upgrade routing. Matches `rawTarget` byte-exactly
 * (no `new URL` normalization) and accepts only `/mobile/v3` when available.
 */
export function decideTransportUpgrade(
  rawTarget: string,
  platformRequired: boolean,
  platformAvailable: boolean,
): TransportUpgrade {
  if (rawTarget.includes("?") || rawTarget.includes("#")) {
    return { action: "reject", status: 404, reason: "non-canonical target" };
  }
  if (rawTarget === PLATFORM_BUSINESS_PATH) {
    if (platformAvailable) return { action: "v3" };
    return {
      action: "reject",
      status: platformRequired ? 503 : 404,
      reason: "platform business path unavailable",
    };
  }
  return { action: "reject", status: 404, reason: "unknown path" };
}

export interface TransportCallbacks {
  onRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame> | ResFrame;
  onClose(connection: MobileConnection, code: number, reason: string): void;
  /** Fired after a mobile/v3 platform handshake fully verifies and admits the principal. */
  onPlatformReady?(connection: MobileConnection, principal: Principal, context: AccountContextV2): void;
  /** Optional synchronous principal/policy fence. */
  authorizePublication?(connection: MobileConnection): void;
  /** Last object check in the same turn that writes an RPC response. */
  authorizeResponse?(connection: MobileConnection, request: ReqFrame): void;
  /** Phone reply to a bridge→phone device req (§5.12); unused ids are ignored. */
  onDeviceRes?(connection: MobileConnection, frame: ClientResFrame): void;
  /** Final outcome of one dispatched device call (§5.12). */
  onDeviceResult?(connection: MobileConnection, frame: DeviceToolResultFrame): void;
  /** Optional progress frames; dropped silently when no handler is set. */
  onDeviceProgress?(connection: MobileConnection, frame: DeviceToolProgressFrame): void;
  onDeviceControlEvent?(connection: MobileConnection, frame: DeviceControlEventFrame): void;
}

const CHALLENGE_TIMEOUT_MS = 30_000;

function closeCodeFor(error: BridgeError): number {
  switch (error.code) {
    case "protocol/version-unsupported":
    case "protocol/unsupported-capability":
    case "protocol/bad-frame":
      return CLOSE_CODES.versionUnsupported;
    case "transport/frame-too-large":
      return CLOSE_CODES.frameTooLarge;
    case "transport/rate-limited":
      return CLOSE_CODES.rateLimited;
    case "transport/backpressure":
      return CLOSE_CODES.backpressure;
    case "transport/idle-timeout":
      return CLOSE_CODES.idleTimeout;
    case "auth/binding-revoked":
      return CLOSE_CODES.revoked;
    case "auth/challenge-expired":
      return CLOSE_CODES.authTimeout;
    default:
      return CLOSE_CODES.authFailed;
  }
}

export interface TransportSocketLike {
  on(event: "message", cb: (data: WebSocket.RawData, isBinary: boolean) => void): this;
  on(event: "close", cb: (code: number, reason: Buffer | string) => void): this;
  on(event: "error", cb: (err: Error) => void): this;
  send(data: string | Buffer, cb?: (err?: Error) => void): void;
  close(code?: number, reason?: string): void;
  readonly readyState: number;
  readonly bufferedAmount?: number;
}

interface PublicationScope {
  generation: number;
  bindingId: string;
  deviceId: string;
  authEpoch: number;
}

export class MobileConnection {
  readonly id: string;
  readonly remoteIp: string;
  readonly openedAt: number;
  readonly transportKind: "tailnet";
  generation = 0;
  negotiatedCapabilities: readonly string[] = [];
  state: "awaiting-hello" | "ready" | "closing" | "closed" = "awaiting-hello";
  bindingId: string | undefined;
  deviceId: string | undefined;
  authEpoch: number | undefined;
  /** Always true for mobile/v3 platform business connections. */
  readonly platformMode = true as const;
  /** The verified platform principal once the business handshake is accepted. */
  platformPrincipal: Principal | undefined;
  platformContext: AccountContextV2 | undefined;
  /** The full admission authorization (principal + binding + deadlines) captured at accept. */
  platformAuthorization: PlatformConnectionAuthorization | undefined;
  private platformSession: PlatformHandshakeSession | undefined;
  private challengeTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private closedNotified = false;
  private pendingFrames = 0;
  private publicationScope: PublicationScope | undefined;
  private readonly lifetime = new AbortController();
  /** Aborted when this socket leaves the authenticated generation. */
  get signal(): AbortSignal { return this.lifetime.signal; }

  readonly transport: MobileTransport;
  private readonly socket: TransportSocketLike;
  private readonly now: () => number;

  constructor(
    transport: MobileTransport,
    socket: TransportSocketLike,
    remoteIp: string,
    now: () => number,
    transportKind: "tailnet" = "tailnet",
  ) {
    this.transport = transport;
    this.socket = socket;
    this.now = now;
    this.transportKind = transportKind;
    this.id = "conn_" + Math.random().toString(36).slice(2, 10);
    this.remoteIp = remoteIp;
    this.openedAt = now();
    socket.on("message", (data, isBinary) => void this.handleMessage(data, isBinary));
    socket.on("close", (code, reason) => this.handleSocketClose(code, reason.toString()));
    socket.on("error", (error) => this.transport.log("warn", "mobile connection error: " + error.message));
    this.platformSession = transport.deps.platformTransport?.createSession();
    this.challengeTimer = setTimeout(() => {
      if (this.state === "awaiting-hello") this.closeWithError(new BridgeError("auth/challenge-expired"));
    }, CHALLENGE_TIMEOUT_MS);
    this.challengeTimer.unref?.();
  }

  private async handleMessage(data: WebSocket.RawData, isBinary: boolean): Promise<void> {
    this.touchIdle();
    if (isBinary) {
      this.closeWithError(new BridgeError("protocol/bad-frame", "binary frames are not supported"));
      return;
    }
    await this.handlePlatformMessage(data.toString());
  }

  private sendPlatformFrame(frame: PlatformBusinessHandshake): boolean {
    return this.sendText(platformCanonicalJson(frame));
  }

  private async handlePlatformMessage(text: string): Promise<void> {
    const parsed = parsePlatformCanonicalWire(Buffer.from(text, "utf8"));
    if (!parsed.ok) {
      this.closeWithError(new BridgeError("protocol/bad-frame", "platform frame is not canonical JSON"));
      return;
    }
    const raw = parsed.value;
    try {
      if (this.state === "awaiting-hello") {
        const session = this.platformSession;
        if (!session) {
          this.closeWithError(new BridgeError("protocol/bad-frame", "platform handshake unavailable"));
          return;
        }
        const t = raw && typeof raw === "object" ? (raw as { t?: unknown }).t : undefined;
        if (t === "platform/offer") {
          const origin = this.transport.deps.platformTransport?.origin ?? "";
          const step = await session.offer(raw, { origin, method: "POST", path: PLATFORM_BUSINESS_PATH });
          if (!step.ok) {
            this.sendPlatformFrame({ t: "platform/rejected", code: step.code });
            this.close(CLOSE_CODES.authFailed, "platform rejected:" + step.code, false);
            return;
          }
          this.sendPlatformFrame(step.frame);
          return;
        }
        if (t === "platform/hello") {
          const step = session.hello(raw);
          if (!step.ok) {
            this.sendPlatformFrame({ t: "platform/rejected", code: step.code });
            this.close(CLOSE_CODES.authFailed, "platform rejected:" + step.code, false);
            return;
          }
          if (step.state !== "accepted") {
            this.closeWithError(new BridgeError("protocol/bad-frame", "platform handshake did not accept"));
            return;
          }
          const accepted = this.acceptPlatform(step.principal, step.context, step.authorization);
          if (!accepted) {
            this.sendPlatformFrame({ t: "platform/rejected", code: "auth/invalid" });
            this.close(CLOSE_CODES.authFailed, "platform binding unavailable", false);
            return;
          }
          if (!this.sendPlatformFrame(step.frame)) return;
          this.transport.callbacks.onPlatformReady?.(this, step.principal, step.context);
          return;
        }
        this.closeWithError(new BridgeError("protocol/bad-frame", "expected platform/offer"));
        return;
      }
      if (this.state !== "ready") return;
      if (this.platformPrincipal === undefined) {
        this.closeWithError(new BridgeError("protocol/not-authenticated", "platform principal missing"));
        return;
      }
      let frame: InboundFrame;
      try {
        frame = parseInboundFrame(text, this.negotiatedCapabilities);
      } catch (error) {
        this.closeWithError(error instanceof BridgeError ? error : new BridgeError("protocol/bad-frame"));
        return;
      }
      if (frame.t === "ping") this.send(makePong(frame.at));
      else if (frame.t === "bye") this.close(frame.code, frame.reason ?? "client bye", false);
      else if (frame.t === "req") await this.handleRequest(frame);
      else if (frame.t === "res") this.transport.callbacks.onDeviceRes?.(this, frame);
      else if (frame.t === "device/tool/result") this.transport.callbacks.onDeviceResult?.(this, frame);
      else if (frame.t === "device/control/event") this.transport.callbacks.onDeviceControlEvent?.(this, frame);
      else if (frame.t === "device/tool/progress") this.transport.callbacks.onDeviceProgress?.(this, frame);
      else this.closeWithError(new BridgeError("protocol/bad-frame", "unsupported platform frame"));
    } catch (error) {
      if (error instanceof BridgeError) this.closeWithError(error);
      else this.closeWithError(new BridgeError("internal/bridge-error", error instanceof Error ? error.message : String(error)));
    }
  }

  /** Promote a verified platform handshake to a ready business connection. */
  private acceptPlatform(principal: Principal, context: AccountContextV2, authorization: PlatformConnectionAuthorization): boolean {
    if (this.state !== "awaiting-hello") return false;
    const gate = this.transport.deps.platformTransport?.admission;
    if (gate === undefined) return false;
    const decision = gate.recheckConnection(authorization);
    if (!decision.admit) return false;
    this.transport.checkReadyCapacity(principal.bindingId);
    this.state = "ready";
    this.bindingId = principal.bindingId;
    this.deviceId = principal.deviceId;
    this.authEpoch = principal.authEpoch.account;
    this.negotiatedCapabilities = [...new Set([
      ...PLATFORM_REQUIRED_CAPABILITIES,
      ...(this.transport.deps.platformTransport?.capabilities?.(context) ?? []),
    ])];
    this.platformPrincipal = principal;
    this.platformContext = context;
    this.platformAuthorization = authorization;
    if (this.challengeTimer !== undefined) clearTimeout(this.challengeTimer);
    this.challengeTimer = undefined;
    this.generation = this.transport.nextGeneration();
    this.publicationScope = {
      generation: this.generation,
      bindingId: principal.bindingId,
      deviceId: principal.deviceId,
      authEpoch: this.authEpoch,
    };
    this.transport.supersede(principal.bindingId, this);
    return true;
  }

  private async handleRequest(frame: ReqFrame): Promise<void> {
    if (this.state !== "ready") {
      if (this.state === "awaiting-hello") this.sendControl(makeResError(frame.id, new BridgeError("protocol/not-authenticated").toWire()));
      return;
    }
    const generation = this.generation;
    const guard = this.capturePublicationGuard();
    let response: ResFrame;
    try {
      guard();
      response = await this.transport.callbacks.onRequest(this, frame);
    } catch (error) {
      response = makeResError(frame.id, toWireError(error));
    }
    if (this.state !== "ready" || this.generation !== generation) return;
    try {
      guard();
    } catch (error) {
      const failure = error instanceof BridgeError ? error : new BridgeError("auth/unknown-binding");
      const answer = frame.method === "approval/respond" || frame.method === "question/respond";
      const responseError = answer && failure.code === "auth/binding-revoked" ? new BridgeError("interaction/revoked") : failure;
      this.sendControl(makeResError(frame.id, responseError.toWire()));
      this.closeWithError(failure);
      return;
    }
    try {
      this.transport.callbacks.authorizeResponse?.(this, frame);
    } catch (error) {
      const code = error instanceof BridgeError && error.code === "revision/conflict" ? error.code : "session/not-found";
      response = makeResError(frame.id, new BridgeError(code).toWire());
    }
    this.send(response);
  }

  /** Capture the initiating identity for asynchronous work and publication. */
  capturePublicationGuard(): () => void {
    const scope = this.publicationScope;
    return () => {
      if (scope === undefined || this.state !== "ready" || this.publicationScope !== scope
        || this.generation !== scope.generation || this.bindingId !== scope.bindingId
        || this.deviceId !== scope.deviceId || this.authEpoch !== scope.authEpoch) {
        throw new BridgeError("protocol/not-authenticated", "connection is no longer current");
      }
      const gate = this.transport.deps.platformTransport?.admission;
      if (this.platformAuthorization === undefined || gate === undefined) {
        throw new BridgeError("protocol/not-authenticated", "platform principal missing");
      }
      const decision = gate.recheckConnection(this.platformAuthorization);
      if (!decision.admit) {
        throw new BridgeError(decision.code === "auth/expired" ? "auth/expired" : "auth/binding-revoked", "platform admission fence denied: " + decision.code);
      }
      this.transport.callbacks.authorizePublication?.(this);
    };
  }

  touchIdle(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.state === "ready") this.closeWithError(new BridgeError("transport/idle-timeout"));
    }, DEFAULT_LIMITS.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  send(frame: OutboundFrame): boolean {
    switch (frame.t) {
      case "pong":
      case "error":
      case "bye":
      case "binding/revoked":
        return this.sendControl(frame);
      default:
        return this.sendText(encodeFrame(frame), this.capturePublicationGuard());
    }
  }

  private sendControl(frame: OutboundFrame): boolean {
    return this.sendText(encodeFrame(frame));
  }

  private sendText(text: string, guard?: () => void): boolean {
    if (this.state === "closed" || this.socket.readyState !== RealWebSocket.OPEN) return false;
    try {
      guard?.();
    } catch (error) {
      this.closeWithError(error instanceof BridgeError ? error : new BridgeError("auth/unknown-binding"));
      return false;
    }
    const wireBytes = frameByteLength(text);
    if (wireBytes > this.transport.maxFrameBytes) {
      this.transport.log("warn", "outbound frame exceeds maxFrameBytes; closing connection for resync");
      this.closeWithError(new BridgeError("transport/frame-too-large", "outbound frame exceeds maxFrameBytes"));
      return false;
    }
    if (this.pendingFrames >= OUTBOUND_BUFFER_MAX_FRAMES || (this.socket.bufferedAmount ?? 0) > OUTBOUND_BUFFER_MAX_BYTES) {
      this.closeWithError(new BridgeError("transport/backpressure"));
      return false;
    }
    this.pendingFrames += 1;
    this.socket.send(text, () => {
      this.pendingFrames = Math.max(0, this.pendingFrames - 1);
    });
    return true;
  }

  closeWithError(error: BridgeError): void {
    if (this.state === "closed" || this.state === "closing") return;
    this.state = "closing";
    this.send(makeErrorFrame(error.toWire()));
    this.close(closeCodeFor(error), error.code, true);
  }

  close(code: number, reason: string, notify = true): void {
    if (this.state === "closed") return;
    if (this.state !== "closing" && notify) this.send(makeBye(code, reason));
    this.state = "closing";
    this.cleanupTimers();
    try {
      this.socket.close(code, reason.slice(0, 120));
    } catch {
      // Socket already gone.
    }
    this.state = "closed";
    this.transport.retireConnection(this);
    if (!this.closedNotified) {
      this.closedNotified = true;
      this.transport.callbacks.onClose(this, code, reason);
    }
  }

  private handleSocketClose(code: number, reason: string): void {
    this.state = "closed";
    this.cleanupTimers();
    this.transport.retireConnection(this);
    if (!this.closedNotified) {
      this.closedNotified = true;
      this.transport.callbacks.onClose(this, code, reason);
    }
  }

  private cleanupTimers(): void {
    if (!this.lifetime.signal.aborted) this.lifetime.abort();
    if (this.challengeTimer !== undefined) clearTimeout(this.challengeTimer);
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.challengeTimer = undefined;
    this.idleTimer = undefined;
  }

  subscribeIdle(): void {
    this.touchIdle();
  }
}

export class MobileTransport {
  readonly deps: TransportDeps;
  readonly callbacks: TransportCallbacks;
  private httpServer: Server | undefined;
  private wss: WebSocketServer | undefined;
  private readonly connections = new Set<MobileConnection>();
  private generationCounter = 0;
  private lastUnavailableLogAt = 0;
  private readonly now: () => number;
  readonly log: (level: string, message: string) => void;

  constructor(deps: TransportDeps, callbacks: TransportCallbacks, log: (level: string, message: string) => void, now: () => number = Date.now) {
    this.deps = deps;
    this.callbacks = callbacks;
    this.log = log;
    this.now = now;
  }

  get storeData() { return this.deps.store.current; }
  get hostIdentity(): Ed25519Identity { return this.deps.hostIdentity; }
  get hostId(): string { return this.deps.hostId; }
  get hostName(): string { return this.deps.hostName; }
  get hostBootId(): string { return this.deps.hostBootId; }
  get hostDescriptor() {
    return {
      hostId: this.deps.hostId,
      name: this.deps.hostName,
      platform: this.deps.platform,
      dshVersion: this.deps.dshVersion,
      bridgeVersion: this.deps.bridgeVersion,
    };
  }
  get caps(): readonly string[] { return this.deps.caps; }

  /** Effective bridge→mobile frame ceiling (config override or protocol default). */
  get maxFrameBytes(): number {
    return this.deps.maxFrameBytes ?? DEFAULT_LIMITS.maxFrameBytes;
  }

  nextGeneration(): number {
    this.generationCounter += 1;
    return this.generationCounter;
  }

  supersede(bindingId: string, current: MobileConnection): void {
    for (const connection of this.connections) {
      if (connection === current) continue;
      if (connection.bindingId === bindingId && connection.state === "ready") {
        connection.close(CLOSE_CODES.superseded, "superseded");
      }
    }
  }

  readyConnections(): MobileConnection[] {
    return [...this.connections].filter((connection) => connection.state === "ready");
  }

  activeConnectionsForDevice(deviceId: string): MobileConnection[] {
    return [...this.connections].filter((connection) => connection.state === "ready" && connection.deviceId === deviceId);
  }

  activeConnectionsForBinding(bindingId: string): MobileConnection[] {
    return [...this.connections].filter((connection) => connection.state === "ready" && connection.bindingId === bindingId);
  }

  retireConnection(connection: MobileConnection): void {
    this.connections.delete(connection);
  }

  /** Reserve authenticated capacity only after proving which binding is reconnecting. */
  checkReadyCapacity(bindingId: string): void {
    const others = this.readyConnections().filter((connection) => connection.bindingId !== bindingId);
    if (others.length >= MAX_CONNECTIONS_PER_HOST) {
      throw new BridgeError("transport/rate-limited", "too many authenticated connections");
    }
  }

  registerConnection(socket: TransportSocketLike, remoteIp: string): MobileConnection | undefined {
    const pending = [...this.connections].filter((connection) => connection.state === "awaiting-hello").length;
    if (pending >= MAX_CONNECTIONS_PER_HOST) {
      socket.close(CLOSE_CODES.rateLimited, "too many pending connections");
      return undefined;
    }
    const connection = new MobileConnection(this, socket, remoteIp, this.now, "tailnet");
    this.connections.add(connection);
    socket.on("close", () => this.connections.delete(connection));
    return connection;
  }

  async start(): Promise<{ wsUrl: string; httpUrl: string; listenAddress: string; port: number }> {
    if (!isTailnetHost(this.deps.bindHost)) throw new Error("bridge listener requires a Tailscale IP address");
    const { certPem, keyPem } = this.deps.tls;
    const httpsServer = createServer({ cert: certPem, key: keyPem }, (request, response) => {
      if (this.deps.devPreviewHttp?.(request, response) === true) return;
      response.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: new BridgeError("protocol/not-found", "not found").toWire() }));
    });
    const wss = new RealWebSocketServer({ noServer: true });
    httpsServer.on("upgrade", (request, socket, head) => {
      if (this.deps.devPreviewUpgrade?.(request, socket, head) === true) return;
      const rawTarget = request.url ?? "/";
      const upgrade = decideTransportUpgrade(
        rawTarget,
        this.deps.platformRequired === true,
        this.deps.isPlatformAvailable ? this.deps.isPlatformAvailable() : this.deps.platformTransport !== undefined,
      );
      if (upgrade.action === "reject") {
        if (upgrade.status === 503) {
          const now = this.now();
          if (now - this.lastUnavailableLogAt >= 10_000) {
            this.lastUnavailableLogAt = now;
            const detail = this.deps.platformUnavailableReason?.() ?? upgrade.reason;
            this.log("warn", "rejected /mobile/v3 upgrade (HTTP 503): " + detail);
          }
          this.deps.onPlatformUnavailableUpgrade?.();
          socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nX-Cetus-Error: authority/unavailable\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        const raw = request.socket;
        raw.setNoDelay(true);
        raw.setKeepAlive(true, 30_000);
        const remoteIp = request.socket.remoteAddress ?? "unknown";
        this.registerConnection(ws, remoteIp);
      });
    });
    await new Promise<void>((resolve, reject) => {
      httpsServer.once("error", reject);
      httpsServer.listen(this.deps.port, this.deps.bindHost, () => resolve());
    });
    this.httpServer = httpsServer;
    this.wss = wss;
    const address = httpsServer.address() as AddressInfo | null;
    const port = address?.port ?? this.deps.port;
    const advertisedHost = this.deps.bindHost;
    const hostForUrl = advertisedHost.includes(":") ? "[" + advertisedHost + "]" : advertisedHost;
    const platformAvailable = this.deps.isPlatformAvailable
      ? this.deps.isPlatformAvailable()
      : this.deps.platformTransport !== undefined;
    const advertisePath = platformAvailable ? PLATFORM_BUSINESS_PATH : null;
    const wsUrl = advertisePath === null ? "" : "wss://" + hostForUrl + ":" + port + advertisePath;
    if (advertisePath === null) {
      const detail = this.deps.platformUnavailableReason?.() ?? "platform authority not ready";
      this.log("warn", "platform business endpoint waiting (" + detail + "); /mobile/v3 answers HTTP 503 until ready");
    } else {
      this.log("info", advertisePath + " listening on " + wsUrl);
    }
    return {
      wsUrl,
      httpUrl: "https://" + hostForUrl + ":" + port,
      listenAddress: this.deps.bindHost,
      port,
    };
  }

  async stop(): Promise<void> {
    for (const connection of [...this.connections]) connection.close(CLOSE_CODES.hostRestart, "host-restart", false);
    this.connections.clear();
    const server = this.httpServer;
    this.httpServer = undefined;
    if (this.wss !== undefined) {
      this.wss.close();
      this.wss = undefined;
    }
    if (server !== undefined) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}

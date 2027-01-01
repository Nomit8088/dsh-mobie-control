import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import type { Duplex } from "node:stream";
import type { WebSocket, WebSocketServer } from "ws";
import {
  BOT_CAP_DSH_TIMELINE_READ, BOT_DSH_CONFIG, BOT_DSH_CONFIG_HEADER, BOT_DSH_CONFIG_ROUTE_HEADER,
  BOT_DSH_DISPATCH_WATCH, BOT_DSH_DISPATCH_WATCH_HEADER,
  BOT_DSH_KNOWLEDGE, BOT_DSH_KNOWLEDGE_HEADER,
  BOT_DSH_OBSERVE, BOT_DSH_OBSERVE_HEADER, BOT_DSH_TIMELINE_HEADER,
  BOT_DSH_WORK_OBSERVE, BOT_DSH_WORK_OBSERVE_HEADER, BOT_DSH_WORK_DETAIL, BOT_DSH_WORK_DETAIL_HEADER,
  botDshConfigConnectionScopeDigest, botDshConfigScopeDigest, botDshTimelineConnectionScopeDigest,
  BOT_DSH_PATH, botTaskProofSigningBytes, parseBotTaskOffer, parseBotTaskHello, type BotTaskSignedLease, type BotTaskChallenge, BridgeError, CLOSE_CODES, DEFAULT_LIMITS, MAX_INBOUND_FRAME_BYTES, OUTBOUND_BUFFER_MAX_BYTES,
  botDshProofSigningBytes, isTailnetHost, makeResError, parseBotDshEndpoint, parseBotDshHello, parseBotDshOffer,
  parsePlatformCanonicalWire, platformCanonicalJson, platformExact,
  type BotDshAuthEpoch, type BotDshBridgeReply, type DshDispatchChangedEvent, type PlatformErrorCode, type PlatformSigned, type ReqFrame, type ResFrame,
} from "@dsh-mobile/protocol";
import type { PlatformAdmissionGate } from "./platform-admission.ts";
import { sha256Hex, verifyEd25519, type Ed25519Signer } from "./platform-http.ts";
import {
  agreeBindRefusal, bindRefusalProofSigningBytes, parseBindRefusalHello, parseBindRefusalOffer, BIND_REFUSAL_VERSION,
  type BindChannel, type BindRefusalChallenge,
} from "@dsh-mobile/protocol/task-journal";

const require = createRequire(import.meta.url);
const BotWebSocketServer = require("ws").WebSocketServer as typeof WebSocketServer;
const MAX_PENDING = 8;
const MAX_READY = 8;
const MAX_ACTIVE_REQUESTS = 32;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const FENCE_INTERVAL_MS = 1_000;
const CLOSE_TIMEOUT_MS = 1_000;

type BotLease = PlatformSigned<"bot-dsh-lease"> | BotTaskSignedLease;
type BotDshRejectCode = PlatformErrorCode | "protocol/bad-frame";

export function botDshEndpointFor(mobileEndpoint: string, dnsHost?: string): string | null {
  if (dnsHost !== undefined && (!dnsHost.endsWith(".ts.net") || !isTailnetHost(dnsHost))) return null;
  const url = new URL(mobileEndpoint);
  if (dnsHost !== undefined) url.hostname = dnsHost;
  return parseBotDshEndpoint(url.origin + BOT_DSH_PATH);
}

/** The node proves possession of the key in the current persisted grant. */
export class BotDshHandshake {
  private transcript?: {
    lease: BotLease; digest: string; nonce: string; v3?: boolean;
    observeScope?: string; timelineScope?: string; knowledgeScope?: string;
    configLease?: PlatformSigned<"bot-dsh-config-lease">; configScope?: string; ordinaryDigest?: string;
  };
  observeScope?: string;
  timelineScope?: string;
  knowledgeScope?: string;
  configScope?: string;
  configLease?: PlatformSigned<"bot-dsh-config-lease">;
  configMandatory = false;
  private readonly admission: PlatformAdmissionGate;
  private readonly signer: Ed25519Signer;
  private readonly expectedRoute?: "ordinary" | "personal";

  readonly tasks: boolean;
  readonly taskWrites: boolean;
  /** Host side of the optional bind refusal capability. Off unless the task writer itself can decide. */
  readonly bindRefusal: boolean;
  /** Wire version this connection negotiated; 3 only with an authenticated v3 offer and host support. */
  version: 2 | 3 = 2;
  /** Present only after a complete v3 hello; never derived from a request or reply body. */
  channel: BindChannel | undefined;
  constructor(
    admission: PlatformAdmissionGate,
    signer: Ed25519Signer,
    tasks = false,
    taskWrites = false,
    bindRefusal = false,
    expectedRoute?: "ordinary" | "personal",
  ) {
    this.taskWrites = taskWrites;
    this.tasks = tasks;
    this.bindRefusal = tasks && bindRefusal;
    this.admission = admission;
    this.signer = signer;
    this.expectedRoute = expectedRoute;
  }

  private checkOfferAdmission(
    lease: BotLease,
    configLease?: PlatformSigned<"bot-dsh-config-lease">,
    ordinaryDigest?: string,
  ) {
    if (configLease && lease.purpose === "bot-dsh-lease" && ordinaryDigest) {
      return this.admission.recheckBotDshConfig(lease, configLease, ordinaryDigest);
    }
    return this.admission.recheckBotDsh(lease);
  }

  offer(raw: unknown, allowObserve = false, allowConfig = false, allowKnowledge = false, allowTimeline = false): BotDshBridgeReply | BotTaskChallenge | BindRefusalChallenge {
    const v3 = this.tasks && this.bindRefusal ? parseBindRefusalOffer(raw) : null;
    const offer = v3 ?? (this.tasks ? parseBotTaskOffer(raw) : parseBotDshOffer(raw));
    if (!offer || this.transcript) return this.rejected("protocol/bad-frame");
    const observe = 'observe' in offer ? offer.observe : undefined;
    const timeline = 'timeline' in offer ? offer.timeline : undefined;
    const config = 'config' in offer ? offer.config : undefined;
    const knowledge = 'knowledge' in offer ? offer.knowledge : undefined;
    if (knowledge && (!allowKnowledge || !config || observe || timeline || this.tasks)) return this.rejected('protocol/bad-frame');
    if ((observe && (!allowObserve || this.tasks)) || (timeline && (!allowObserve || !allowTimeline || this.tasks || offer.lease.payload.policyRevision === undefined))) {
      return this.rejected('protocol/bad-frame');
    }
    if (config && (!allowConfig || this.tasks || offer.lease.purpose !== "bot-dsh-lease" || offer.lease.payload.policyRevision === undefined)) {
      return this.rejected('protocol/bad-frame');
    }
    let ordinaryDigest: string | undefined;
    let configScope: string | undefined;
    if (config && offer.lease.purpose === "bot-dsh-lease") {
      ordinaryDigest = sha256Hex(platformCanonicalJson(offer.lease));
      if (this.expectedRoute && config.configLease.payload.route !== this.expectedRoute) {
        return this.rejected("permission/denied");
      }
      const expectedScope = botDshConfigScopeDigest({
        leaseId: config.configLease.payload.leaseId,
        pairedLeaseDigest: ordinaryDigest,
        accountId: config.configLease.payload.accountId,
        nodeId: config.configLease.payload.nodeId,
        botId: config.configLease.payload.botId,
        hostId: config.configLease.payload.hostId,
        route: config.configLease.payload.route,
        grantEpoch: config.configLease.payload.botHostGrantEpoch,
        policyRevision: config.configLease.payload.policyRevision,
        authEpoch: config.configLease.payload.authEpoch,
        allowedMethods: config.configLease.payload.allowedMethods,
        enforcementMode: config.configLease.payload.enforcementMode,
      }, sha256Hex);
      if (config.scopeDigest !== expectedScope) return this.rejected("permission/denied");
      configScope = botDshConfigConnectionScopeDigest(offer.lease.payload.authEpoch, config.scopeDigest, sha256Hex);
    }
    const decision = this.checkOfferAdmission(offer.lease, config?.configLease, ordinaryDigest);
    if (!decision.admit) return this.rejected(decision.code);
    // Reject bare leases whenever mandatory dispatch-config policy applies.
    if (!this.tasks && decision.configMandatory && !config) return this.rejected("permission/denied");
    const digest = sha256Hex(platformCanonicalJson(offer));
    const nonce = randomBytes(32).toString("base64url");
    const bytes = v3 ? bindRefusalProofSigningBytes : this.tasks ? botTaskProofSigningBytes : botDshProofSigningBytes;
    const hostProof = this.signer.sign(bytes("host-proof", digest, nonce));
    this.transcript = {
      lease: offer.lease, digest, nonce, v3: Boolean(v3),
      ...(observe ? { observeScope: sha256Hex(platformCanonicalJson([offer.lease.payload.authEpoch, observe.scopeDigest])) } : {}),
      ...(timeline ? { timelineScope: botDshTimelineConnectionScopeDigest(offer.lease.payload.authEpoch, timeline.scopeDigest, sha256Hex) } : {}),
      ...(knowledge ? { knowledgeScope: knowledge.scopeDigest } : {}),
      ...(config && configScope && ordinaryDigest ? { configLease: config.configLease, configScope, ordinaryDigest } : {}),
    };
    this.configMandatory = Boolean(decision.configMandatory);
    this.version = v3 ? 3 : 2;
    if (v3) {
      return { t:"platform/task-challenge", schemaVersion:3, nonce, hostProof: Buffer.from(hostProof).toString("base64url"),
        bindRefusal: BIND_REFUSAL_VERSION };
    }
    if (this.tasks) return { t:"platform/task-challenge", schemaVersion:2, nonce, hostProof:Buffer.from(hostProof).toString("base64url") };
    return { t: "platform/bot-challenge", schemaVersion: 1, nonce, hostProof: Buffer.from(hostProof).toString("base64url") };
  }

  hello(raw: unknown): { lease: BotLease; configLease?: PlatformSigned<"bot-dsh-config-lease">; ordinaryDigest?: string } | { code: BotDshRejectCode } {
    const transcript = this.transcript;
    delete this.transcript;
    const v3 = transcript?.v3 === true;
    const hello = v3 ? parseBindRefusalHello(raw) : this.tasks ? parseBotTaskHello(raw) : parseBotDshHello(raw);
    if (!transcript || !hello) return { code: "protocol/bad-frame" };
    const decision = this.checkOfferAdmission(transcript.lease, transcript.configLease, transcript.ordinaryDigest);
    if (!decision.admit) return { code: decision.code };
    if (!this.tasks && decision.configMandatory && !transcript.configLease) return { code: "permission/denied" };
    const bytes = v3 ? bindRefusalProofSigningBytes : this.tasks ? botTaskProofSigningBytes : botDshProofSigningBytes;
    const message = bytes("bot-node-proof", transcript.digest, transcript.nonce);
    if (!verifyEd25519(Buffer.from(decision.grant.nodePublicKey, "base64url"), message, Buffer.from(hello.botNodeProof, "base64url"))) {
      return { code: "auth/invalid" };
    }
    if (v3) {
      const channel = agreeBindRefusal({ authenticated: true, version: BIND_REFUSAL_VERSION },
        { authenticated: true, version: BIND_REFUSAL_VERSION });
      if (!channel) return { code: "protocol/bad-frame" };
      this.channel = channel;
    }
    if (transcript.observeScope) this.observeScope = transcript.observeScope;
    if (transcript.timelineScope) this.timelineScope = transcript.timelineScope;
    if (transcript.knowledgeScope) this.knowledgeScope = transcript.knowledgeScope;
    if (transcript.configScope && transcript.configLease) {
      this.configScope = transcript.configScope;
      this.configLease = transcript.configLease;
    }
    this.configMandatory = Boolean(decision.configMandatory);
    return {
      lease: transcript.lease,
      ...(transcript.configLease ? { configLease: transcript.configLease } : {}),
      ...(transcript.ordinaryDigest ? { ordinaryDigest: transcript.ordinaryDigest } : {}),
    };
  }

  recheckOffer() {
    return this.transcript && this.checkOfferAdmission(this.transcript.lease, this.transcript.configLease, this.transcript.ordinaryDigest);
  }

  private rejected(code: BotDshRejectCode): BotDshBridgeReply {
    return { t: "platform/bot-rejected", schemaVersion: 1, code };
  }
}

export interface BotDshRequestScope {
  readonly observeScope?: string;
  readonly workObserveClient?: boolean;
  readonly workDetailClient?: boolean;
  readonly timelineScope?: string;
  readonly knowledgeScope?: string;
  readonly configScope?: string;
  readonly configLease?: PlatformSigned<"bot-dsh-config-lease">;
  readonly configMandatory?: boolean;
  readonly dispatchWatchClient?: boolean;
  readonly taskWrites: boolean;
  readonly taskLease?: BotTaskSignedLease;
  /** Negotiated on this exact connection; only task writers with a pre-create decision receive one. */
  readonly bindChannel?: BindChannel;
  readonly connectionId: string;
  readonly accountId: string;
  readonly nodeId: string;
  readonly hostId?: string;
  readonly grantEpoch?: number;
  readonly timelineLeaseId?: string;
  readonly timelineAuthEpoch?: BotDshAuthEpoch;
  readonly timelinePolicyRevision?: number;
  authorize(): void;
  /** Trusted wall clock from the admission gate's time anchor (throws fail-closed when untrusted). */
  trustedNow?(): number;
  /** Remaining ms on the lesser of lease.expiresAt and policy.expiresAt from admission recheck. */
  leaseRemainingMs?(): number;
}

export interface BotDshTransportOptions {
  readonly allowObserve?: boolean;
  readonly timelineAvailable?: () => boolean;
  readonly allowConfig?: boolean;
  readonly allowKnowledge?: boolean;
  /** Advertise and allow zero-content `dispatch/watch` event hints on config sockets. */
  readonly allowDispatchWatch?: boolean;
  /** True only when the Bot Runtime advertised `x-cetus-dispatch-watch: dispatch/watch-v1` on upgrade. */
  readonly dispatchWatchClient?: boolean;
  /** Upgrade hint only. The signed paired offer must still match the handshake's expected route. */
  readonly configRoute?: "ordinary" | "personal";
  available(): boolean;
  createHandshake(): BotDshHandshake;
  admission: PlatformAdmissionGate;
  maxFrameBytes: number;
  onRequest(scope: BotDshRequestScope, frame: ReqFrame): Promise<ResFrame>;
  onClose(connectionId: string): void;
}

/** An independent WebSocket server on the Bridge TLS listener. */
export class BotDshTransport {
  private readonly wss = new BotWebSocketServer({ noServer: true, maxPayload: MAX_INBOUND_FRAME_BYTES });
  private readonly connections = new Set<BotDshConnection>();
  private activeRequests = 0;
  private stopped = false;
  readonly options: BotDshTransportOptions;

  constructor(options: BotDshTransportOptions) {
    this.options = options;
    if (options.allowObserve || options.allowConfig) {
      this.wss.on('headers', headers => {
        headers.push(`${BOT_DSH_WORK_DETAIL_HEADER}: ${BOT_DSH_WORK_DETAIL}`);
        if (options.allowObserve) {
          headers.push(`${BOT_DSH_OBSERVE_HEADER}: ${BOT_DSH_OBSERVE}`);
          if (options.timelineAvailable?.()) {
            headers.push(`${BOT_DSH_TIMELINE_HEADER}: ${BOT_CAP_DSH_TIMELINE_READ}`);
            headers.push(`${BOT_DSH_WORK_OBSERVE_HEADER}: ${BOT_DSH_WORK_OBSERVE}`);
          }
        }
        if (options.allowConfig) {
          headers.push(`${BOT_DSH_CONFIG_HEADER}: ${BOT_DSH_CONFIG}`);
          if (options.allowKnowledge) headers.push(`${BOT_DSH_KNOWLEDGE_HEADER}: ${BOT_DSH_KNOWLEDGE}`);
          if (options.configRoute) headers.push(`${BOT_DSH_CONFIG_ROUTE_HEADER}: ${options.configRoute}`);
          if (options.allowDispatchWatch) headers.push(`${BOT_DSH_DISPATCH_WATCH_HEADER}: ${BOT_DSH_DISPATCH_WATCH}`);
        }
      });
    }
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const pending = [...this.connections].filter(connection => !connection.accepted).length;
    const failure = this.stopped || !this.options.available() ? "503 Service Unavailable"
      : pending >= MAX_PENDING ? "429 Too Many Requests" : undefined;
    if (failure) {
      socket.write(`HTTP/1.1 ${failure}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      const dispatchWatchClient = this.options.allowConfig === true
        && this.options.allowDispatchWatch === true
        && request.headers[BOT_DSH_DISPATCH_WATCH_HEADER] === BOT_DSH_DISPATCH_WATCH;
      const workObserveClient = request.headers[BOT_DSH_WORK_OBSERVE_HEADER] === BOT_DSH_WORK_OBSERVE;
      const detail = request.headers[BOT_DSH_WORK_DETAIL_HEADER] === BOT_DSH_WORK_DETAIL;
      this.connections.add(new BotDshConnection(this, ws, dispatchWatchClient, workObserveClient, detail));
    });
  }

  hasReadyCapacity(): boolean {
    return [...this.connections].filter(connection => connection.accepted).length < MAX_READY;
  }

  get busy(): boolean {
    return this.activeRequests > 0 || [...this.connections].some(connection => connection.accepted);
  }

  retire(connection: BotDshConnection): void {
    this.connections.delete(connection);
    this.options.onClose(connection.id);
  }

  recheckConnections(): void {
    for (const connection of this.connections) connection.recheck();
  }

  /** Send a zero-content `dispatch/changed` event strictly to a live authorized config socket. */
  sendDispatchEvent(connectionId: string, event: DshDispatchChangedEvent): boolean {
    for (const connection of this.connections) {
      if (connection.id !== connectionId) continue;
      return connection.sendDispatchEvent(event);
    }
    return false;
  }

  acquireRequest(): boolean {
    if (this.activeRequests >= MAX_ACTIVE_REQUESTS) return false;
    this.activeRequests++;
    return true;
  }

  releaseRequest(): void {
    this.activeRequests--;
  }

  stop(): void {
    this.stopped = true;
    for (const connection of this.connections) connection.shutdown();
    this.wss.close();
  }
}

function isRequest(value: unknown): value is ReqFrame {
  return platformExact(value, {
    t: t => t === "req",
    id: id => typeof id === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(id),
    method: method => typeof method === "string" && method.length > 0 && method.length <= 128,
    args: args => !!args && typeof args === "object" && !Array.isArray(args),
  });
}

class BotDshConnection {
  readonly id = "bot-dsh-" + randomBytes(16).toString("hex");
  private readonly handshake: BotDshHandshake;
  private lease?: BotLease;
  private configLease?: PlatformSigned<"bot-dsh-config-lease">;
  private ordinaryDigest?: string;
  private bindChannel?: BindChannel;
  private closing = false;
  private offered = false;
  private handshakeTimer?: NodeJS.Timeout;
  private fenceTimer?: NodeJS.Timeout;
  private closeTimer?: NodeJS.Timeout;
  private readonly inFlight = new Set<string>();
  private readonly transport: BotDshTransport;
  private readonly socket: WebSocket;
  private readonly dispatchWatchClient: boolean;
  private readonly workObserveClient: boolean;
  private readonly workDetailClient: boolean;

  constructor(transport: BotDshTransport, socket: WebSocket, dispatchWatchClient = false, workObserveClient = false,
    workDetailClient = false) {
    this.transport = transport;
    this.socket = socket;
    this.dispatchWatchClient = dispatchWatchClient;
    this.workObserveClient = workObserveClient;
    this.workDetailClient = workDetailClient;
    this.handshake = transport.options.createHandshake();
    socket.on("message", (data, binary) => void this.handleMessage(data, binary));
    socket.on("error", () => this.close(1002, "socket error"));
    socket.once("close", () => {
      this.closing = true;
      this.clearTimers();
      clearTimeout(this.closeTimer);
      this.transport.retire(this);
    });
    this.handshakeTimer = setTimeout(() => this.reject("auth/expired"), HANDSHAKE_TIMEOUT_MS).unref();
  }

  get accepted(): boolean { return this.lease !== undefined; }

  sendDispatchEvent(event: DshDispatchChangedEvent): boolean {
    if (this.closing || this.socket.readyState !== this.socket.OPEN) return false;
    if (!this.lease || !this.configLease?.payload.allowedMethods.includes("dispatch/inspect")) return false;
    if (!this.recheck()) return false;
    const text = platformCanonicalJson(event);
    const bytes = Buffer.byteLength(text);
    if (bytes > this.transport.options.maxFrameBytes || this.socket.bufferedAmount + bytes > OUTBOUND_BUFFER_MAX_BYTES) {
      return false;
    }
    try {
      this.socket.send(text);
      return true;
    } catch {
      return false;
    }
  }

  private clearTimers(): void {
    clearTimeout(this.handshakeTimer);
    clearTimeout(this.fenceTimer);
  }

  private close(code: number, reason: string): void {
    if (this.closing) return;
    this.closing = true;
    this.clearTimers();
    this.socket.close(code, reason);
    this.closeTimer = setTimeout(() => this.socket.terminate(), CLOSE_TIMEOUT_MS).unref();
  }

  shutdown(): void {
    this.close(CLOSE_CODES.hostRestart, "host restart");
    this.socket.terminate();
  }

  private send(text: string): void {
    if (this.closing || this.socket.readyState !== this.socket.OPEN) return;
    const bytes = Buffer.byteLength(text);
    if (bytes > this.transport.options.maxFrameBytes || this.socket.bufferedAmount + bytes > OUTBOUND_BUFFER_MAX_BYTES) {
      this.close(CLOSE_CODES.backpressure, "response too large");
      return;
    }
    this.socket.send(text);
  }

  private reject(code: BotDshRejectCode): void {
    this.send(platformCanonicalJson({ t: "platform/bot-rejected", schemaVersion: 1, code }));
    this.close(CLOSE_CODES.authFailed, code);
  }

  recheck(): boolean {
    if (this.closing || this.socket.readyState !== this.socket.OPEN) return false;
    if (!this.transport.options.available()) {
      if (this.lease) this.close(CLOSE_CODES.revoked, "authority/unavailable");
      else this.reject("authority/unavailable");
      return false;
    }
    const decision = this.lease
      ? (this.configLease && this.lease.purpose === "bot-dsh-lease" && this.ordinaryDigest
        ? this.transport.options.admission.recheckBotDshConfig(this.lease, this.configLease, this.ordinaryDigest)
        : this.transport.options.admission.recheckBotDsh(this.lease))
      : this.handshake.recheckOffer();
    if (!decision) return true;
    if (!decision.admit) {
      if (this.lease) this.close(CLOSE_CODES.revoked, decision.code);
      else this.reject(decision.code);
      return false;
    }
    if (this.lease && !this.handshake.tasks && decision.configMandatory && !this.configLease) {
      this.close(CLOSE_CODES.revoked, "permission/denied");
      return false;
    }
    // Retain the next deadline even when a request rechecks between timer ticks.
    if (!this.fenceTimer) {
      this.fenceTimer = setTimeout(() => {
        delete this.fenceTimer;
        this.recheck();
      }, Math.min(decision.expiresInMs, FENCE_INTERVAL_MS)).unref();
    }
    return true;
  }

  private async handleMessage(data: WebSocket.RawData, binary: boolean): Promise<void> {
    if (this.closing) return;
    try {
      const raw = !binary && parsePlatformCanonicalWire(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      if (!raw || !raw.ok) {
        if (this.lease) this.close(1002, "invalid frame");
        else this.reject("protocol/bad-frame");
        return;
      }
      if (!this.lease) {
        if (!this.recheck()) return;
         await this.handleHandshake(raw.value);
        return;
      }
      if (!this.recheck()) return;
      if (!isRequest(raw.value) || this.inFlight.has(raw.value.id)) {
        this.close(1002, "invalid request");
        return;
      }
      await this.dispatch(this.lease, raw.value);
    } catch {
      this.close(1002, "invalid frame or response");
    }
  }

  private handleHandshake(raw: unknown): void {
    if (!this.offered) {
      const { allowObserve, allowConfig, allowKnowledge } = this.transport.options;
      const reply = this.handshake.offer(raw, allowObserve, allowConfig, allowKnowledge, this.transport.options.timelineAvailable?.());
      this.send(platformCanonicalJson(reply));
      if (reply.t === "platform/bot-rejected") this.close(CLOSE_CODES.authFailed, reply.code);
      else {
        this.offered = true;
        this.recheck();
      }
      return;
    }
    const hello = this.handshake.hello(raw);
    if ("code" in hello) return this.reject(hello.code);
    if (!this.transport.hasReadyCapacity()) {
      this.close(CLOSE_CODES.rateLimited, "too many authenticated connections");
      return;
    }
    this.lease = hello.lease;
    this.configLease = hello.configLease;
    this.ordinaryDigest = hello.ordinaryDigest;
    this.bindChannel = this.handshake.channel;
    clearTimeout(this.handshakeTimer);
    if (this.recheck()) this.send(platformCanonicalJson(this.handshake.tasks
      ? (this.handshake.version === 3
        ? { t:"platform/task-accepted", schemaVersion:3, bindRefusal: BIND_REFUSAL_VERSION }
        : { t:"platform/task-accepted", schemaVersion:2 })
       : {
         t: "platform/bot-accepted",
         schemaVersion: 1,
         ...(this.handshake.observeScope ? { observe: BOT_DSH_OBSERVE } : {}),
         ...(this.handshake.timelineScope ? { timeline: BOT_CAP_DSH_TIMELINE_READ } : {}),
         ...(this.handshake.knowledgeScope ? { knowledge: BOT_DSH_KNOWLEDGE } : {}),
         ...(this.handshake.configScope ? { config: BOT_DSH_CONFIG } : {}),
       }));
  }

  private async dispatch(lease: BotLease, frame: ReqFrame): Promise<void> {
    if (this.inFlight.size >= DEFAULT_LIMITS.maxInFlight || !this.transport.acquireRequest()) {
      this.send(JSON.stringify(makeResError(frame.id, new BridgeError("transport/rate-limited").toWire())));
      return;
    }
    this.inFlight.add(frame.id);
    const scope: BotDshRequestScope = {
      taskWrites: this.handshake.taskWrites,
      ...(this.workDetailClient && { workDetailClient: true }),
      ...(this.handshake.observeScope ? {observeScope:this.handshake.observeScope} : {}),
      ...(this.workObserveClient && this.handshake.observeScope && this.handshake.timelineScope ? { workObserveClient: true } : {}),
      ...(this.handshake.timelineScope ? {timelineScope:this.handshake.timelineScope} : {}),
      ...(this.handshake.knowledgeScope ? { knowledgeScope: this.handshake.knowledgeScope } : {}),
      ...(this.handshake.configScope && this.handshake.configLease ? {
        configScope: this.handshake.configScope,
        configLease: this.handshake.configLease,
        configMandatory: this.handshake.configMandatory,
      } : {}),
      ...(this.dispatchWatchClient ? { dispatchWatchClient: true } : {}),
      ...(this.handshake.timelineScope ? {timelineLeaseId: lease.payload.leaseId, timelineAuthEpoch: lease.payload.authEpoch,
        timelinePolicyRevision: lease.payload.policyRevision} : {}),
      ...(lease.purpose === "bot-task-lease" ? {taskLease:lease} : {}),
      ...(this.bindChannel ? {bindChannel:this.bindChannel} : {}),
      connectionId: this.id,
      accountId: lease.payload.accountId,
      nodeId: lease.payload.nodeId,
      hostId: lease.payload.hostId,
      grantEpoch: lease.payload.botHostGrantEpoch,
      authorize: () => {
        if (!this.recheck()) throw new BridgeError("permission/denied");
      },
      trustedNow: () => {
        const now = this.transport.options.admission.trustedNow();
        if (now === null) throw new BridgeError("permission/denied");
        return now;
      },
      leaseRemainingMs: () => {
        const decision = this.transport.options.admission.recheckBotDsh(lease);
        if (!decision.admit || !(decision.expiresInMs > 0)) throw new BridgeError("permission/denied");
        return decision.expiresInMs;
      },
    };
    try {
      let response: ResFrame;
      try {
        response = await this.transport.options.onRequest(scope, frame);
      } catch (error) {
        const code = error instanceof BridgeError ? error.code : "internal/bridge-error";
        const sessionId = error instanceof BridgeError && code === "operation/unknown" ? error.details?.sessionId : undefined;
        const details = typeof sessionId === "string" ? { sessionId } : undefined;
        // Host exceptions can contain paths, content or operational details.
        response = makeResError(frame.id, new BridgeError(code, undefined, details).toWire());
      }
      if (this.recheck()) this.send(JSON.stringify(response));
    } finally {
      this.inFlight.delete(frame.id);
      this.transport.releaseRequest();
    }
  }
}

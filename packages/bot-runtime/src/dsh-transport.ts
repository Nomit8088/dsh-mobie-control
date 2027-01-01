import { createHash, timingSafeEqual, X509Certificate } from "node:crypto";
import { lookup } from "node:dns/promises";
import { addAbortListener } from "node:events";
import { createServer } from "node:http";
import { isIP, type Socket } from "node:net";
import { connect as connectTls, type ConnectionOptions, type TLSSocket } from "node:tls";
import { WebSocket, WebSocketServer } from "ws";
import {
  BOT_CAP_DSH_TIMELINE_READ, BOT_DSH_CONFIG, BOT_DSH_CONFIG_HEADER,
  BOT_DSH_DISPATCH_WATCH, BOT_DSH_DISPATCH_WATCH_HEADER,
  BOT_DSH_KNOWLEDGE, BOT_DSH_KNOWLEDGE_HEADER,
  BOT_DSH_WORK_OBSERVE, BOT_DSH_WORK_OBSERVE_HEADER, BOT_DSH_WORK_DETAIL, BOT_DSH_WORK_DETAIL_HEADER,
  BOT_DSH_PATH, BOT_DSH_OBSERVE, BOT_DSH_OBSERVE_HEADER, BOT_DSH_TIMELINE_HEADER, BOT_TASK_PATH, parseBotTaskEndpoint, MAX_INBOUND_FRAME_BYTES, OUTBOUND_BUFFER_MAX_BYTES,
  BOT_DSH_CONFIG_ROUTE_HEADER, type BotDispatchRoute, isPlatformBase64url, isTailnetHost, parseBotDshEndpoint,
} from "@dsh-mobile/protocol";

export interface DshSocket {
  readonly observeAdvertised?: boolean;
  readonly workObserveAdvertised?: boolean;
  readonly workDetailAdvertised?: boolean;
  readonly timelineAdvertised?: boolean;
  readonly configAdvertised?: boolean;
  readonly knowledgeAdvertised?: boolean;
  readonly dispatchWatchAdvertised?: boolean;
  readonly configRoute?: BotDispatchRoute;
  send(text: string): void;
  /** Read the next text message. Only one read may be pending. An aborted read closes the socket. */
  next(signal: AbortSignal): Promise<string>;
  close(): void;
}

type DshTarget = { readonly taskVersion?: 2; readonly tailnetEndpoint: string; readonly tlsSpkiSha256B64: string };

/** The signal owns the resulting connection as well as the dial. */
export type DshDialer = (target: DshTarget, signal: AbortSignal) => Promise<DshSocket>;

export const DSH_TAILNET_RELAY_PATH = "/internal/dsh-relay/v1";
export const DSH_TAILNET_RELAY_SLOTS = 8;
export const DSH_TAILNET_RELAY_READY = "ready";
const CONNECT_TIMEOUT_MS = 10_000;
const RELAY_HEARTBEAT_MS = 15_000;
const MAX_WAITING_DIALS = 32;
const MAX_BUFFERED_FRAMES = 128;
const WS_LIMITS = {
  maxPayload: MAX_INBOUND_FRAME_BYTES,
  maxFragments: 1024,
  maxBufferedChunks: 1024,
  perMessageDeflate: false,
} as const;

type AbortSubscription = ReturnType<typeof addAbortListener>;
type ResolvedAddress = { readonly address: string; readonly family: number };

export interface DirectDshDependencies {
  readonly lookup?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
  readonly connectTls?: (options: ConnectionOptions) => TLSSocket;
  readonly connectTimeoutMs?: number;
}

function connectionDeadline(owner: AbortSignal, timeoutMs = CONNECT_TIMEOUT_MS) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > CONNECT_TIMEOUT_MS) {
    throw new Error("Invalid DSH connection timeout");
  }
  owner.throwIfAborted();
  const controller = new AbortController();
  const timeout = new Error("DSH connection timed out");
  const expiresAt = performance.now() + timeoutMs;
  const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
  const subscription = addAbortListener(owner, () => controller.abort(owner.reason));
  return {
    signal: controller.signal,
    check() {
      controller.signal.throwIfAborted();
      if (performance.now() >= expiresAt) throw timeout;
    },
    dispose() {
      clearTimeout(timer);
      subscription[Symbol.dispose]();
    },
  };
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let subscription: AbortSubscription | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      operation.then(resolve, reject);
      subscription = addAbortListener(signal, () => reject(signal.reason));
    });
  } finally {
    subscription?.[Symbol.dispose]();
  }
}

function waitForConnection(socket: TLSSocket | WebSocket, event: "secureConnect" | "open", signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.off(event, onConnect);
      socket.off("error", onError);
      socket.off("close", onClose);
      subscription[Symbol.dispose]();
    };
    const onConnect = () => { cleanup(); resolve(); };
    const onError = (error: unknown) => { cleanup(); reject(error); };
    const onClose = () => onError(new Error("DSH socket closed during connection"));
    const subscription = addAbortListener(signal, () => onError(signal.reason));
    socket.once(event, onConnect);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

function targetUrl(target: DshTarget, requireDns: boolean): URL {
  const path = target.taskVersion === 2 ? BOT_TASK_PATH : BOT_DSH_PATH;
  const endpoint = path === BOT_TASK_PATH ? parseBotTaskEndpoint(target.tailnetEndpoint)
    : target.taskVersion === undefined ? parseBotDshEndpoint(target.tailnetEndpoint) : null;
  if (!endpoint || !isPlatformBase64url(target.tlsSpkiSha256B64, 32)) {
    throw new Error("Invalid DSH Tailnet endpoint or SPKI pin");
  }
  const url = new URL(endpoint);
  if (url.pathname !== path || url.port === "0" || (requireDns && !url.hostname.endsWith(".ts.net"))) {
    throw new Error("Invalid DSH Tailnet target");
  }
  return url;
}

export function parseDshRelayRequest(text: string): DshTarget {
  if (Buffer.byteLength(text) > 1024) throw new Error("Invalid DSH relay request size");
  const target: DshTarget = JSON.parse(text);
  if (!target || typeof target !== "object" || Object.keys(target).length !== (target.taskVersion === 2 ? 3 : 2)) {
    throw new Error("Invalid DSH relay request");
  }
  targetUrl(target, true);
  return target;
}

async function resolveTailnetAddress(
  hostname: string, dependencies: DirectDshDependencies, signal: AbortSignal,
): Promise<ResolvedAddress> {
  const literal = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  const family = isIP(literal);
  if (family) return { address: literal, family };

  // Resolve the absolute name through the system resolver for MagicDNS. Dial only the checked numeric result.
  const absoluteName = `${hostname}.`;
  const resolved = await abortable(dependencies.lookup
    ? dependencies.lookup(absoluteName)
    : lookup(absoluteName, { all: true, verbatim: true }), signal);
  const first = resolved[0];
  if (!first || resolved.some(({ address, family }) =>
    (family !== 4 && family !== 6) || isIP(address) !== family || !isTailnetHost(address))) {
    throw new Error("DSH DNS must resolve exclusively to Tailnet addresses");
  }
  return first;
}

function verifyPeerPin(socket: TLSSocket, expectedPin: string): void {
  const raw = socket.getPeerCertificate().raw;
  if (!raw) throw new Error("DSH TLS peer certificate missing");
  const certificate = new X509Certificate(raw);
  const key = certificate.publicKey.export({ type: "spki", format: "der" });
  const digest = createHash("sha256").update(key).digest();
  if (!timingSafeEqual(digest, Buffer.from(expectedPin, "base64url"))) {
    throw new Error("DSH TLS SPKI pin mismatch");
  }
  const now = Date.now();
  if (!(Date.parse(certificate.validFrom) <= now && now < Date.parse(certificate.validTo))) {
    throw new Error("DSH TLS peer certificate is outside its validity period");
  }
}

class TextWebSocket implements DshSocket {
  observeAdvertised = false;
  workObserveAdvertised = false;
  workDetailAdvertised = false;
  timelineAdvertised = false;
  configAdvertised = false;
  knowledgeAdvertised = false;
  dispatchWatchAdvertised = false;
  configRoute?: BotDispatchRoute;
  readonly #ws: WebSocket;
  readonly #closed = new AbortController();
  readonly #queue: { text: string; bytes: number }[] = [];
  #queuedBytes = 0;
  #pendingWrites = 0;
  #reader?: { resolve: (text: string) => void; reject: (reason: unknown) => void };

  constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.on("message", (data, binary) => {
      // ws emits Buffer for text messages with its default binaryType.
      if (binary || !Buffer.isBuffer(data)) {
        this.#terminate(new Error("DSH transport requires text messages"));
        return;
      }
      if (this.closed.aborted) return;
      if (this.#reader) {
        this.#reader.resolve(data.toString("utf8"));
        return;
      }
      if (this.#queue.length >= MAX_BUFFERED_FRAMES || this.#queuedBytes + data.length > OUTBOUND_BUFFER_MAX_BYTES) {
        this.#terminate(new Error("DSH receive buffer limit exceeded"));
        return;
      }
      this.#queue.push({ text: data.toString("utf8"), bytes: data.length });
      this.#queuedBytes += data.length;
    });
    ws.on("error", error => this.#terminate(error));
    ws.once("close", () => this.close());
  }

  get closed(): AbortSignal { return this.#closed.signal; }

  own(signal: AbortSignal): void {
    if (this.closed.aborted) return;
    if (signal.aborted) {
      this.#terminate(signal.reason);
      return;
    }
    const subscription = addAbortListener(signal, () => this.#terminate(signal.reason));
    this.closed.addEventListener("abort", () => subscription[Symbol.dispose](), { once: true });
  }

  heartbeat(): void {
    let responsive = true;
    this.#ws.on("pong", () => { responsive = true; });
    const timer = setInterval(() => {
      if (!responsive) {
        this.#terminate(new Error("DSH relay heartbeat expired"));
        return;
      }
      responsive = false;
      this.#ws.ping((error?: Error) => { if (error) this.#terminate(error); });
    }, RELAY_HEARTBEAT_MS);
    timer.unref();
    this.closed.addEventListener("abort", () => clearInterval(timer), { once: true });
  }

  send(text: string): void {
    this.closed.throwIfAborted();
    const bytes = Buffer.byteLength(text);
    if (this.#ws.readyState !== WebSocket.OPEN || bytes > MAX_INBOUND_FRAME_BYTES
      || this.#pendingWrites >= MAX_BUFFERED_FRAMES || this.#ws.bufferedAmount + bytes > OUTBOUND_BUFFER_MAX_BYTES) {
      const error = new Error("DSH socket cannot send within transport limits");
      this.#terminate(error);
      throw error;
    }
    this.#pendingWrites++;
    this.#ws.send(text, { binary: false }, error => {
      this.#pendingWrites--;
      if (error) this.#terminate(error);
    });
  }

  async next(signal: AbortSignal): Promise<string> {
    if (signal.aborted) this.#terminate(signal.reason);
    signal.throwIfAborted();
    this.closed.throwIfAborted();
    if (this.#reader) throw new Error("DSH socket already has a pending read");
    const queued = this.#queue.shift();
    if (queued) {
      this.#queuedBytes -= queued.bytes;
      return queued.text;
    }
    return new Promise((resolve, reject) => {
      const settle = () => {
        this.#reader = undefined;
        subscription[Symbol.dispose]();
      };
      const subscription = addAbortListener(signal, () => this.#terminate(signal.reason));
      this.#reader = {
        resolve: text => { settle(); resolve(text); },
        reject: reason => { settle(); reject(reason); },
      };
    });
  }

  close(): void { this.#terminate(new Error("DSH socket closed")); }

  #terminate(reason: unknown): void {
    if (this.closed.aborted) return;
    this.#closed.abort(reason);
    this.#reader?.reject(reason);
    this.#queue.length = 0;
    this.#queuedBytes = 0;
    this.#ws.terminate();
  }
}

export async function openDirectDshSocket(
  target: DshTarget, signal: AbortSignal, dependencies: DirectDshDependencies = {},
): Promise<DshSocket> {
  const url = targetUrl(target, false);
  const expectedPin = target.tlsSpkiSha256B64;
  const deadline = connectionDeadline(signal, dependencies.connectTimeoutMs);
  let tls: TLSSocket | undefined;
  let channel: TextWebSocket | undefined;
  try {
    const { address } = await resolveTailnetAddress(url.hostname, dependencies, deadline.signal);
    deadline.check();
    const socket = tls = (dependencies.connectTls ?? connectTls)({
      host: address,
      port: Number(url.port || 443),
      ...(url.hostname.endsWith(".ts.net") ? { servername: url.hostname } : {}),
      minVersion: "TLSv1.2",
      ALPNProtocols: ["http/1.1"],
      // The signed SPKI is the trust anchor. Bridge certificates can be self-signed and lack a DNS SAN.
      rejectUnauthorized: false,
    });
    // Consume socket errors while ownership is transferred from TLS to the upgrade request.
    socket.on("error", () => {});
    await waitForConnection(socket, "secureConnect", deadline.signal);
    deadline.check();
    verifyPeerPin(socket, expectedPin);
    socket.disableRenegotiation();
    deadline.check();
    // Node uses this socket directly, without an HTTPS Agent or a second connection.
    const ws = new WebSocket(url, {
      ...WS_LIMITS,
      createConnection: () => socket,
      followRedirects: false,
      ...(!target.taskVersion ? { headers: { [BOT_DSH_DISPATCH_WATCH_HEADER]: BOT_DSH_DISPATCH_WATCH,
        [BOT_DSH_WORK_OBSERVE_HEADER]: BOT_DSH_WORK_OBSERVE, [BOT_DSH_WORK_DETAIL_HEADER]: BOT_DSH_WORK_DETAIL } } : {}),
    });
    channel = new TextWebSocket(ws);
    const direct = channel;
    ws.once('upgrade', response => {
      direct.observeAdvertised = !target.taskVersion && response.headers[BOT_DSH_OBSERVE_HEADER] === BOT_DSH_OBSERVE;
      direct.timelineAdvertised = !target.taskVersion && response.headers[BOT_DSH_TIMELINE_HEADER] === BOT_CAP_DSH_TIMELINE_READ;
      direct.workObserveAdvertised = direct.observeAdvertised && direct.timelineAdvertised
        && response.headers[BOT_DSH_WORK_OBSERVE_HEADER] === BOT_DSH_WORK_OBSERVE;
      direct.workDetailAdvertised = !target.taskVersion && response.headers[BOT_DSH_WORK_DETAIL_HEADER] === BOT_DSH_WORK_DETAIL;
      direct.configAdvertised = !target.taskVersion && response.headers[BOT_DSH_CONFIG_HEADER] === BOT_DSH_CONFIG;
      direct.knowledgeAdvertised = direct.configAdvertised && response.headers[BOT_DSH_KNOWLEDGE_HEADER] === BOT_DSH_KNOWLEDGE;
      direct.dispatchWatchAdvertised = direct.configAdvertised && response.headers[BOT_DSH_DISPATCH_WATCH_HEADER] === BOT_DSH_DISPATCH_WATCH;
      const route = response.headers[BOT_DSH_CONFIG_ROUTE_HEADER];
      if (direct.configAdvertised && (route === 'personal' || route === 'ordinary')) direct.configRoute = route;
    });
    channel.own(signal);
    await waitForConnection(ws, "open", deadline.signal);
    deadline.check();
    channel.closed.throwIfAborted();
    return channel;
  } catch (error) {
    channel?.close();
    tls?.destroy();
    throw deadline.signal.aborted ? deadline.signal.reason : error;
  } finally {
    deadline.dispose();
  }
}

function relayHost(host: string, allowContainerBind = false): string {
  if (host === "localhost" || host === "127.0.0.1") return "127.0.0.1";
  if (host === "::1") return "::1";
  if (allowContainerBind && host === "0.0.0.0") return host;
  throw new Error("DSH relay requires a loopback host or explicit container bind");
}

function validatePort(port: number, minimum: number): void {
  if (!Number.isInteger(port) || port < minimum || port > 65535) throw new Error("Invalid DSH relay port");
}

function relayUrl(host: string, port: number): string {
  return `ws://${host === "::1" ? "[::1]" : host}:${port}${DSH_TAILNET_RELAY_PATH}`;
}

function secretBytes(token: string): Buffer {
  if (!isPlatformBase64url(token, 32)) throw new Error("DSH relay secret must be 32 bytes encoded as base64url");
  return Buffer.from(token, "base64url");
}

function tokenMatches(header: string | undefined, expected: Buffer): boolean {
  const provided = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const valid = isPlatformBase64url(provided, 32);
  const matches = timingSafeEqual(valid ? Buffer.from(provided, "base64url") : Buffer.alloc(32), expected);
  return valid && matches;
}

export interface DshTailnetRelayServerOptions {
  readonly host: string;
  readonly port: number;
  readonly authToken: string;
  readonly allowContainerBind?: boolean;
}

/** Container-side listener. Each reverse WebSocket serves one DSH connection. */
export class DshTailnetRelayServer {
  readonly #server = createServer({ maxHeaderSize: 4096 }, (_req, res) => {
    res.writeHead(404, { Connection: "close" }).end();
  });
  readonly #wss = new WebSocketServer({ ...WS_LIMITS, noServer: true, clientTracking: false });
  readonly #connections = new Set<Socket>();
  readonly #closed = new AbortController();
  readonly #slots = new Map<TextWebSocket, boolean>();
  readonly #idle = new Set<TextWebSocket>();
  readonly #waiting = new Set<(channel: TextWebSocket) => void>();
  readonly #host: string;
  readonly #port: number;
  #listenPromise?: Promise<{ host: string; port: number; url: string }>;
  #closePromise?: Promise<void>;

  constructor(options: DshTailnetRelayServerOptions, dependencies: { readonly connectTimeoutMs?: number } = {}) {
    this.#host = relayHost(options.host, options.allowContainerBind === true);
    validatePort(options.port, 0);
    this.#port = options.port;
    const expectedToken = secretBytes(options.authToken);
    this.#server.maxConnections = DSH_TAILNET_RELAY_SLOTS * 2;
    this.#server.setTimeout(CONNECT_TIMEOUT_MS);
    this.#server.on("connection", socket => {
      this.#connections.add(socket);
      socket.once("close", () => this.#connections.delete(socket));
    });
    this.#server.on("upgrade", (req, socket, head) => {
      const fail = (status: string) => socket.end(
        `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy(),
      );
      if (req.url !== DSH_TAILNET_RELAY_PATH) return fail("404 Not Found");
      if (Object.keys(req.headers).some(name =>
        name === "forwarded" || name.startsWith("x-forwarded-") || name === "via" || name === "x-real-ip")) {
        return fail("403 Forbidden");
      }
      const authorization = req.headersDistinct.authorization;
      if (!tokenMatches(req.headers.authorization, expectedToken) || authorization?.length !== 1) {
        return fail("401 Unauthorized");
      }
      if (this.#closed.signal.aborted || this.#slots.size >= DSH_TAILNET_RELAY_SLOTS) return fail("503 Service Unavailable");
      this.#wss.handleUpgrade(req, socket, head, ws => {
        const channel = new TextWebSocket(ws);
        this.#slots.set(channel, false);
        channel.heartbeat();
        channel.closed.addEventListener("abort", () => {
          this.#slots.delete(channel);
          this.#idle.delete(channel);
        }, { once: true });
        ws.on("message", () => { if (!this.#slots.get(channel)) channel.close(); });
        const waiter = this.#waiting.values().next().value;
        if (waiter) waiter(channel);
        else this.#idle.add(channel);
      });
    });
    this.dial = async (target, signal) => {
      const open = { tailnetEndpoint: target.tailnetEndpoint, tlsSpkiSha256B64: target.tlsSpkiSha256B64,
        ...(target.taskVersion === undefined ? {} : { taskVersion: target.taskVersion }) };
      targetUrl(open, true);
      const lifetime = AbortSignal.any([signal, this.#closed.signal]);
      const deadline = connectionDeadline(lifetime, dependencies.connectTimeoutMs);
      let channel: TextWebSocket | undefined;
      try {
        channel = await this.#claimSlot(deadline.signal);
        deadline.check();
        channel.closed.throwIfAborted();
        channel.own(lifetime);
        this.#slots.set(channel, true);
        channel.send(JSON.stringify(open));
        if (await channel.next(deadline.signal) !== DSH_TAILNET_RELAY_READY) throw new Error("Invalid DSH relay response");
        deadline.check();
        channel.closed.throwIfAborted();
        return channel;
      } catch (error) {
        channel?.close();
        throw error;
      } finally {
        deadline.dispose();
      }
    };
  }

  readonly dial: DshDialer;

  #claimSlot(signal: AbortSignal): Promise<TextWebSocket> {
    signal.throwIfAborted();
    if (!this.#server.listening) throw new Error("DSH relay is not listening");
    const idle = this.#idle.values().next().value;
    if (idle) {
      this.#idle.delete(idle);
      return Promise.resolve(idle);
    }
    if (this.#waiting.size >= MAX_WAITING_DIALS) throw new Error("DSH relay dial queue is full");
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.#waiting.delete(onAvailable);
        subscription[Symbol.dispose]();
      };
      const onAvailable = (channel: TextWebSocket) => { cleanup(); resolve(channel); };
      const subscription = addAbortListener(signal, () => { cleanup(); reject(signal.reason); });
      this.#waiting.add(onAvailable);
    });
  }

  listen(): Promise<{ host: string; port: number; url: string }> {
    if (this.#closePromise) return Promise.reject(new Error("DSH relay is closed"));
    return this.#listenPromise ??= new Promise<{ host: string; port: number; url: string }>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(this.#port, this.#host, () => {
        this.#server.off("error", reject);
        const address = this.#server.address();
        if (!address || typeof address === "string") return reject(new Error("DSH relay listen failed"));
        resolve({ host: this.#host, port: address.port, url: relayUrl(this.#host, address.port) });
      });
    }).catch(error => {
      this.#listenPromise = undefined;
      throw error;
    });
  }

  close(): Promise<void> {
    return this.#closePromise ??= this.#shutdown();
  }

  async #shutdown(): Promise<void> {
    this.#closed.abort(new Error("DSH relay is closed"));
    for (const channel of this.#slots.keys()) channel.close();
    await this.#listenPromise?.catch(() => {});
    if (this.#server.listening) {
      const closing = new Promise<void>((resolve, reject) => {
        this.#server.close(error => error ? reject(error) : resolve());
      });
      for (const socket of this.#connections) socket.destroy();
      await closing;
    }
    await new Promise<void>(resolve => this.#wss.close(() => resolve()));
  }
}

/** Validate local host-agent settings before starting its connection loop. */
export function validateDshRelayClient(options: { host?: string; port: number; authToken: string }): string {
  validatePort(options.port, 1);
  secretBytes(options.authToken);
  return relayUrl(relayHost(options.host ?? "127.0.0.1"), options.port);
}

export async function openDshRelaySlot(
  options: { host?: string; port: number; authToken: string }, signal: AbortSignal,
): Promise<DshSocket & { readonly closed: AbortSignal }> {
  const url = validateDshRelayClient(options);
  const deadline = connectionDeadline(signal);
  let channel: TextWebSocket | undefined;
  try {
    const ws = new WebSocket(url, {
      ...WS_LIMITS, agent: false, followRedirects: false,
      headers: { Authorization: `Bearer ${options.authToken}` },
    });
    channel = new TextWebSocket(ws);
    channel.own(signal);
    await waitForConnection(ws, "open", deadline.signal);
    deadline.check();
    channel.closed.throwIfAborted();
    channel.heartbeat();
    return channel;
  } catch (error) {
    channel?.close();
    throw deadline.signal.aborted ? deadline.signal.reason : error;
  } finally {
    deadline.dispose();
  }
}

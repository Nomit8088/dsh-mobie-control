/**
 * Node implementation of the pinned transport + device crypto contracts.
 *
 * e2e/unit-test only: the Android App uses the native Expo module instead
 * (contracts/transport.ts, contracts/crypto.ts). The implementation mirrors the
 * P1 bridge-probe fake phone (tools/bridge-probe/bridge-probe.mjs):
 *   - TLS: `rejectUnauthorized: false` + `checkServerIdentity` disabled, and the
 *     peer certificate SPKI SHA-256 must equal the paired `tlsFp` *before* any
 *     frame is written (docs/shared/protocol.md §2.1, §14.4). There is no
 *     "ignore TLS" mode: a mismatch destroys the socket and reports 4013.
 *   - Ed25519: Node WebCrypto with an in-memory identity (optionally seeded for
 *     reconnect/restart tests).
 *
 * This file is not imported by the App bundle (RN has no node:tls/node:https).
 */
import { createHash, randomBytes as nodeRandomBytes, X509Certificate } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { WebSocket } from "ws";
import {
  b64urlDecode,
  b64urlEncode,
  deriveDeviceId,
  generateEd25519Identity,
  signText as protocolSignText,
  verifyText as protocolVerifyText,
} from "@dsh-mobile/protocol";
import {
  TlsPinMismatchError,
  TransportError,
  type PinnedHttpResponse,
  type PinnedRequestOptions,
  type PinnedSocket,
  type PinnedSocketHandlers,
  type PinnedTransport,
  type TlsInfo,
} from "../../src/contracts/transport.ts";
import type { DeviceCrypto, DeviceIdentity } from "../../src/contracts/crypto.ts";

const PIN_FAILURE_CLOSE_CODE = 4013;
const SOCKET_OPEN_TIMEOUT_MS = 15_000;
const HTTPS_TIMEOUT_MS = 30_000;
const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024;

function peerSpkiFingerprint(socket: TLSSocket): string {
  const peer = socket.getPeerCertificate(true);
  if (peer === null || typeof peer !== "object" || peer.raw === undefined || peer.raw.length === 0) {
    throw new TransportError("peer did not present a certificate", false);
  }
  const certificate = new X509Certificate(peer.raw);
  const spki = certificate.publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest("base64url");
}

function tlsInfoOf(socket: TLSSocket, peerSpkiB64: string): TlsInfo {
  return {
    protocol: socket.getProtocol() ?? "unknown",
    cipher: socket.getCipher()?.name ?? "unknown",
    peerSpkiB64,
  };
}

interface PinnedTlsConnection {
  socket: TLSSocket;
  tls: TlsInfo;
}

function requestAborted(): Error {
  const error = new Error("request aborted");
  error.name = "AbortError";
  return error;
}

async function connectPinned(host: string, port: number, expectedSpkiB64: string, signal?: AbortSignal): Promise<PinnedTlsConnection> {
  if (signal?.aborted) throw requestAborted();
  if (expectedSpkiB64.length === 0) throw new TransportError("missing TLS SPKI pin", false);
  const socket = tlsConnect({
    host,
    port,
    // Identity is pinned by SPKI + host Ed25519 key; tailnet address changes must not
    // invalidate the pin, so hostname verification is not used (§2.1).
    rejectUnauthorized: false,
    checkServerIdentity: () => undefined,
    minVersion: "TLSv1.2",
  });
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => { signal?.removeEventListener("abort", onAbort); };
    const onAbort = () => { cleanup(); socket.destroy(); reject(requestAborted()); };
    const onError = (error: Error): void => {
      cleanup(); socket.destroy();
      reject(signal?.aborted ? requestAborted() : new TransportError("TLS connect failed: " + error.message, true));
    };
    socket.once("secureConnect", () => {
      cleanup(); socket.removeListener("error", onError);
      resolve();
    });
    socket.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
  if (signal?.aborted) { socket.destroy(); throw requestAborted(); }
  const peerSpkiB64 = peerSpkiFingerprint(socket);
  if (peerSpkiB64 !== expectedSpkiB64) {
    socket.destroy();
    throw new TlsPinMismatchError(expectedSpkiB64, peerSpkiB64);
  }
  // A TLS socket can emit 'error' at any later point (reset, server hangup).
  // Keep a permanent listener so a post-handshake reset can never become an
  // uncaughtException; request()/ws attach their own forwarding handlers too.
  socket.on("error", () => undefined);
  return { socket, tls: tlsInfoOf(socket, peerSpkiB64) };
}

function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Node PinnedTransport over node:tls/node:https + ws. */
export class NodePinnedTransport implements PinnedTransport {
  readonly kind = "node" as const;

  async request(url: string, expectedSpkiB64: string, options: PinnedRequestOptions = {}): Promise<PinnedHttpResponse> {
    if (options.signal?.aborted) throw requestAborted();
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      throw new TransportError("pinned Node transport only supports https:// (got " + parsed.protocol + ")", false);
    }
    const port = parsed.port === "" ? 443 : Number(parsed.port);
    const pinned = await connectPinned(parsed.hostname, port, expectedSpkiB64, options.signal);
    if (options.signal?.aborted) { pinned.socket.destroy(); throw requestAborted(); }
    const body = options.body;
    const headers: Record<string, string> = { accept: "application/json", connection: "close", ...(options.headers ?? {}) };
    if (body !== undefined) {
      headers["content-type"] = headers["content-type"] ?? "application/json";
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    return new Promise<PinnedHttpResponse>((resolve, reject) => {
      let settled = false;
      const onAbort = (): void => { fail(requestAborted()); };
      const cleanup = (): void => {
        options.signal?.removeEventListener("abort", onAbort);
        pinned.socket.removeListener("error", onSocketError);
        if (!pinned.socket.destroyed) pinned.socket.destroy();
      };
      const onSocketError = (error: Error): void => {
        fail(new TransportError("pinned TLS socket failed: " + error.message, true), false);
      };
      const fail = (error: Error, closeSocket = true): void => {
        if (settled) return;
        settled = true;
        if (closeSocket) cleanup();
        else {
          options.signal?.removeEventListener("abort", onAbort);
          pinned.socket.removeListener("error", onSocketError);
        }
        reject(error);
      };
      pinned.socket.on("error", onSocketError);
      const request = httpsRequest(
        {
          host: parsed.hostname,
          port,
          path: parsed.pathname + parsed.search,
          method: options.method ?? "GET",
          headers,
          agent: false,
          rejectUnauthorized: false,
          createConnection: () => pinned.socket,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_HTTP_BODY_BYTES) {
              fail(new TransportError("HTTP response body exceeds " + String(MAX_HTTP_BODY_BYTES) + " bytes", false));
              return;
            }
            chunks.push(chunk);
          });
          response.on("end", () => {
            if (settled) return;
            settled = true;
            const text = Buffer.concat(chunks).toString("utf8");
            cleanup();
            resolve({
              status: response.statusCode ?? 0,
              text,
              json: parseJsonSafe(text),
              tls: pinned.tls,
            });
          });
          response.on("error", (error: Error) => fail(new TransportError("pinned HTTPS response failed: " + error.message, true)));
        },
      );
      request.setTimeout(HTTPS_TIMEOUT_MS, () => {
        request.destroy(new TransportError("pinned HTTPS request timed out", true));
      });
      request.on("error", (error: Error) => fail(new TransportError("pinned HTTPS request failed: " + error.message, true)));
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) { onAbort(); return; }
      if (body !== undefined) request.write(body);
      request.end();
    });
  }

  openSocket(url: string, expectedSpkiB64: string, handlers: PinnedSocketHandlers): PinnedSocket {
    const parsed = new URL(url);
    if (parsed.protocol !== "wss:") {
      throw new TransportError("pinned Node transport only supports wss:// (got " + parsed.protocol + ")", false);
    }
    let closed = false;
    let closeRequested = false;
    const finishClose = (code: number, reason: string): void => {
      if (closed) return;
      closed = true;
      handlers.onClose(code, reason);
    };
    let pinFailed = false;
    let ws: WebSocket;
    const socket = new WebSocket(url, {
      createConnection: () => {
        // No `servername` for IP literals: SNI to an IP triggers DEP0123 and the
        // host identity is pinned by SPKI + hostProof, not by TLS hostname.
        const tlsSocket = tlsConnect({
          host: parsed.hostname,
          port: parsed.port === "" ? 443 : Number(parsed.port),
          rejectUnauthorized: false,
          checkServerIdentity: () => undefined,
          minVersion: "TLSv1.2",
        });
        // TLS sockets may emit 'error' before ws attaches its own listener (e.g.
        // pin mismatch, close race). Always keep a listener so a late ECONNRESET
        // cannot become an uncaughtException in long-running e2e processes.
        tlsSocket.on("error", () => undefined);
        tlsSocket.on("close", () => {
          // The ws layer reports the close; this is only a safety net for a
          // socket that dies between handshake and the ws close event.
          if (!closed && pinFailed) finishClose(PIN_FAILURE_CLOSE_CODE, "tls-pin-mismatch");
        });
        tlsSocket.once("secureConnect", () => {
          try {
            const peerSpkiB64 = peerSpkiFingerprint(tlsSocket);
            if (peerSpkiB64 !== expectedSpkiB64) {
              pinFailed = true;
              tlsSocket.destroy(new TlsPinMismatchError(expectedSpkiB64, peerSpkiB64));
            }
          } catch (error) {
            pinFailed = true;
            tlsSocket.destroy(error instanceof Error ? error : new Error(String(error)));
          }
        });
        return tlsSocket;
      },
    });
    ws = socket;
    const openTimer = setTimeout(() => {
      if (closed) return;
      finishClose(1006, "socket open timeout");
      try {
        ws.terminate();
      } catch {
        // Already closed.
      }
    }, SOCKET_OPEN_TIMEOUT_MS);
    const unref = (handle: ReturnType<typeof setTimeout>): void => {
      const candidate = handle as unknown as { unref?: () => void };
      if (typeof candidate.unref === "function") candidate.unref();
    };
    unref(openTimer);
    ws.on("open", () => {
      clearTimeout(openTimer);
      if (!closed && !closeRequested) handlers.onOpen?.();
    });
    ws.on("message", (data) => {
      if (!closed && !closeRequested) handlers.onText(typeof data === "string" ? data : data.toString());
    });
    ws.on("close", (code, reason) => {
      clearTimeout(openTimer);
      finishClose(code, reason.toString());
    });
    ws.on("error", (error: Error) => {
      const pinMismatch = pinFailed || error instanceof TlsPinMismatchError || /pin mismatch/i.test(error.message);
      handlers.onError(error.message);
      if (pinMismatch) {
        // Surface a fatal, non-retryable close code (§2.8 4013) instead of the
        // generic 1006 so the App never retries a pin failure.
        clearTimeout(openTimer);
        try {
          ws.terminate();
        } catch {
          // Already closed.
        }
        finishClose(PIN_FAILURE_CLOSE_CODE, "tls-pin-mismatch");
      }
    });
    return {
      send(text: string): void {
        if (ws.readyState !== WebSocket.OPEN) throw new TransportError("socket is not open", true);
        ws.send(text);
      },
      close(code?: number, reason?: string): void {
        if (closed || closeRequested) return;
        closeRequested = true;
        const closeCode = code ?? 1000;
        try {
          ws.close(closeCode, reason);
        } catch {
          // Fall through to the forced finish below.
        }
        // Native sockets always report close; ws can be slow, so bound it.
        const timer = setTimeout(() => {
          if (closed) return;
          try {
            ws.terminate();
          } catch {
            // Already closed.
          }
          finishClose(closeCode, reason ?? "");
        }, 1_000);
        unref(timer);
      },
    };
  }
}

/** Factory used by the e2e harness and tests. */
export function createNodeTransport(): NodePinnedTransport {
  return new NodePinnedTransport();
}

// ---------------------------------------------------------------------------
// Node DeviceCrypto (in-memory Ed25519 identity, WebCrypto)
// ---------------------------------------------------------------------------

/** Raw key material that can be seeded into a new NodeDeviceCrypto instance. */
export interface NodeIdentityMaterial {
  /** Raw 32-byte Ed25519 public key. */
  publicKey: Uint8Array;
  /** PKCS#8 DER private key. */
  privateKeyPkcs8: Uint8Array;
}

export interface NodeIdentityJson {
  publicKeyB64url: string;
  privateKeyPkcs8B64url: string;
}

export type NodeIdentitySeed = NodeIdentityMaterial | NodeIdentityJson;

export interface NodeDeviceCryptoOptions {
  /** Reuse an existing identity (reconnect / host-restart tests). */
  identity?: NodeIdentitySeed;
}

function isRawIdentity(seed: NodeIdentitySeed): seed is NodeIdentityMaterial {
  if (!("publicKey" in seed)) return false;
  const candidate = seed as Partial<NodeIdentityMaterial>;
  return candidate.publicKey instanceof Uint8Array && candidate.privateKeyPkcs8 instanceof Uint8Array;
}

export class NodeDeviceCrypto implements DeviceCrypto {
  private material: NodeIdentityMaterial | undefined;
  private cached: DeviceIdentity | undefined;

  constructor(options: NodeDeviceCryptoOptions = {}) {
    const seed = options.identity;
    if (seed === undefined) return;
    if (isRawIdentity(seed)) {
      this.material = { publicKey: new Uint8Array(seed.publicKey), privateKeyPkcs8: new Uint8Array(seed.privateKeyPkcs8) };
    } else {
      this.material = {
        publicKey: b64urlDecode(seed.publicKeyB64url),
        privateKeyPkcs8: b64urlDecode(seed.privateKeyPkcs8B64url),
      };
    }
  }

  private async computeIdentity(): Promise<DeviceIdentity> {
    if (this.cached !== undefined) return this.cached;
    if (this.material === undefined) {
      const generated = await generateEd25519Identity();
      this.material = { publicKey: generated.publicKey, privateKeyPkcs8: generated.privateKey };
    }
    const material = this.material;
    const identity: DeviceIdentity = {
      deviceId: await deriveDeviceId(material.publicKey),
      publicKeyB64url: b64urlEncode(material.publicKey),
    };
    this.cached = identity;
    return identity;
  }

  async ensureIdentity(): Promise<DeviceIdentity> {
    return this.computeIdentity();
  }

  async getIdentity(): Promise<DeviceIdentity | null> {
    if (this.material === undefined) return null;
    return this.computeIdentity();
  }

  async deleteIdentity(): Promise<void> {
    this.material = undefined;
    this.cached = undefined;
  }

  async signText(context: string): Promise<string> {
    await this.computeIdentity();
    const material = this.material;
    if (material === undefined) throw new Error("device identity is not loaded");
    return protocolSignText(material.privateKeyPkcs8, context);
  }

  async verifyText(publicKeyB64url: string, context: string, signatureB64url: string): Promise<boolean> {
    let raw: Uint8Array;
    try {
      raw = b64urlDecode(publicKeyB64url);
    } catch {
      return false;
    }
    if (raw.length !== 32) return false;
    return protocolVerifyText(raw, context, signatureB64url);
  }

  async randomBytes(length: number): Promise<Uint8Array> {
    return new Uint8Array(nodeRandomBytes(length));
  }

  /** Export key material so a test can recreate the same device identity. */
  async exportIdentity(): Promise<NodeIdentityJson> {
    await this.computeIdentity();
    const material = this.material;
    if (material === undefined) throw new Error("device identity is not loaded");
    return {
      publicKeyB64url: b64urlEncode(material.publicKey),
      privateKeyPkcs8B64url: b64urlEncode(material.privateKeyPkcs8),
    };
  }
}

/** Factory used by the e2e harness and tests (e2e alias: createNodeDeviceCrypto). */
export function createNodeCrypto(options: NodeDeviceCryptoOptions = {}): NodeDeviceCrypto {
  return new NodeDeviceCrypto(options);
}

export function createNodeDeviceCrypto(options: NodeDeviceCryptoOptions = {}): NodeDeviceCrypto {
  return new NodeDeviceCrypto(options);
}

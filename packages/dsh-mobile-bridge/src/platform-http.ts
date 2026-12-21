/**
 * Shared transport + proof primitives for the bridge's *consumer* side of the
 * Phase-B platform control plane (work items 14/15).
 *
 * This file deliberately contains **no** policy decisions, no trust decisions
 * and no durable state. It only knows how to:
 *   - build the special single-origin HTTP client the gateway demands,
 *   - hash/sign/verify with Ed25519 the way the protocol wire expects,
 *   - turn a JSON target request into the two proof headers
 *     (`X-Platform-Identity` / `X-Platform-Proof`) plus the challenge call.
 *
 * All decisions about *whether* a proof is acceptable live in the protocol
 * package (`verifyPlatformProof`, `verifyPlatformSigned`, decisions) which this
 * layer is not allowed to fork.
 */
import { createHash, createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerify } from "node:crypto";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import {
  CAP_RESOURCES_V1, ENVIRONMENT_HEADER, CAP_ENVIRONMENTS_V1, ENVIRONMENT_PATHS,
  CAP_ENVIRONMENT_SETUP_V1, ENVIRONMENT_SETUP_HEADER, ENVIRONMENT_SETUP_PATHS,
  checkPlatformWindow,
  parsePlatformChallenge,
  type PlatformTime,
  PLATFORM_MAX_HTTP_BODY_BYTES,
  isPublicPlatformOrigin,
  platformCanonicalJson,
  platformSigningBytes,
  type PlatformChallenge,
  type PlatformUnsigned,
  type PlatformVerify,
} from "@dsh-mobile/protocol";

/** Raw Ed25519 SubjectPublicKeyInfo prefix (everything before the 32 raw bytes). */
export const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
/** Raw Ed25519 PKCS#8 prefix (everything before the 32-byte seed). */
export const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** `kid` for a platform identity key: SHA-256 of the raw 32-byte public key. */
export function ed25519Fingerprint(publicKeyBase64url: string): string {
  return sha256Hex(Buffer.from(publicKeyBase64url, "base64url"));
}

/** Build a Node KeyObject from a raw 32-byte Ed25519 public key (base64url). */
export function ed25519PublicKeyObject(publicKeyBase64url: string): ReturnType<typeof createPublicKey> {
  const raw = Buffer.from(publicKeyBase64url, "base64url");
  if (raw.length !== 32) throw new TypeError("platform-http: public key must be 32 raw bytes");
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

/** Build a Node KeyObject from a raw 32-byte Ed25519 private seed (base64url). */
export function ed25519PrivateKeyObject(privateKeyBase64url: string): ReturnType<typeof createPrivateKey> {
  const raw = Buffer.from(privateKeyBase64url, "base64url");
  if (raw.length !== 32) throw new TypeError("platform-http: private key must be 32 raw bytes");
  return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" });
}

/** The protocol-shaped verifier: raw (publicKey32, message, signature64) → boolean. */
export const verifyEd25519: PlatformVerify = (publicKey, message, signature) => {
  try {
    return nodeVerify(null, message, ed25519PublicKeyObject(Buffer.from(publicKey).toString("base64url")), signature);
  } catch {
    return false;
  }
};

export interface Ed25519Signer {
  /** lowercase hex SHA-256 fingerprint of the raw public key — the `kid`. */
  readonly fingerprint: string;
  /** raw 32-byte public key, base64url. */
  readonly publicKey: string;
  /** sign `message`, returning the raw 64-byte signature. */
  sign(message: Uint8Array): Uint8Array;
}

/** Build a signer from the bridge's stored host identity (raw base64url keys). */
export function ed25519Signer(publicKeyBase64url: string, privateKeyBase64url: string): Ed25519Signer {
  const key = ed25519PrivateKeyObject(privateKeyBase64url);
  return {
    fingerprint: ed25519Fingerprint(publicKeyBase64url),
    publicKey: publicKeyBase64url,
    sign: (message) => new Uint8Array(nodeSign(null, message, key)),
  };
}

/**
 * Build a signer from a raw `Ed25519Identity` (raw 32-byte public key + PKCS#8
 * DER private key), e.g. the bridge's stored host instance identity used to
 * sign the host-proof of the platform business handshake.
 */
export function ed25519SignerFromIdentity(identity: { publicKey: Uint8Array; privateKey: Uint8Array }): Ed25519Signer {
  const publicKeyB64 = Buffer.from(identity.publicKey).toString("base64url");
  const key = createPrivateKey({ key: Buffer.from(identity.privateKey), format: "der", type: "pkcs8" });
  return {
    fingerprint: ed25519Fingerprint(publicKeyB64),
    publicKey: publicKeyB64,
    sign: (message) => new Uint8Array(nodeSign(null, message, key)),
  };
}

export interface PlatformHttpRequest {
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string>;
  body?: string;
  /** Total deadline, including agent queueing and response body. */
  timeoutMs?: number;
  signal?: AbortSignal;
  control?: boolean;
}

export interface PlatformHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json<T = unknown>(): T;
}

export interface PlatformHttpTransport {
  /** The configured public HTTPS origin this transport is bound to (used to Host-check). */
  readonly origin: string;
  readonly baseUrl?: string;
  send(request: PlatformHttpRequest): Promise<PlatformHttpResponse>;
  close?(): void;
}

export function platformRetryAfterMs(value: string | string[] | undefined): number | undefined {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
  const ms = Number(value) * 1000;
  return Number.isSafeInteger(ms) ? ms : undefined;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/**
 * Node HTTP(S) transport bound to a single public HTTPS origin.
 *
 * Production passes `baseUrl === origin` (an `https://platform.example.com`
 * URL) so the system CA + hostname verification applies and no redirects are
 * followed (node does not follow redirects for `http.request`). The integration
 * test passes a loopback `http://127.0.0.1:<port>` base URL while still sending
 * `Host: <origin host>` — the gateway's own loopback guard then re-checks the
 * Host header. A non-HTTPS, non-loopback base URL is refused so the "trusted
 * HTTPS origin" rule cannot be silently downgraded.
 */
export function createNodePlatformTransport(options: { baseUrl: string; origin: string; timeoutMs?: number }): PlatformHttpTransport {
  const base = new URL(options.baseUrl);
  const origin = options.origin;
  const originHost = new URL(origin).host;
  if (!isPublicPlatformOrigin(origin) || (options.baseUrl !== origin && !(base.protocol === "http:" && LOOPBACK.has(base.hostname)))) {
    throw new TypeError("platform-http: transport must use the trusted HTTPS origin (or loopback http for isolated tests)");
  }
  const doRequest = base.protocol === "https:" ? httpsRequest : httpRequest;
  const Agent = base.protocol === "https:" ? HttpsAgent : HttpAgent;
  const timeoutMs = options.timeoutMs ?? 35_000;
  const control = new Agent({ keepAlive: true, maxSockets: 2, maxFreeSockets: 1, timeout: timeoutMs });
  const background = new Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 2, timeout: timeoutMs });
  const pending = new Set<() => void>();
  const closedError = () => Object.assign(new Error("platform-http: transport closed"), { code: "ERR_TRANSPORT_CLOSED" });
  let closed = false;
  return {
    origin,
    baseUrl: options.baseUrl,
    close() {
      if (closed) return;
      closed = true;
      for (const cancel of pending) cancel();
      for (const agent of [control, background]) {
        // Node may allocate a replacement while draining already-cancelled queued requests.
        agent.keepSocketAlive = () => false;
        agent.destroy();
      }
    },
    send(request) {
      if (closed) return Promise.reject(closedError());
      const abortedError = () => Object.assign(new Error("platform-http: request aborted"), { code: "ABORT_ERR" });
      if (request.signal?.aborted) return Promise.reject(abortedError());
      const payload = request.body;
      const headers: Record<string, string> = {
        Host: originHost,
        Accept: "application/json",
        ...request.headers,
      };
      if (payload !== undefined) {
        headers["Content-Length"] = String(Buffer.byteLength(payload));
        headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
      }
      let cleanup: (() => void) | undefined;
      return new Promise<PlatformHttpResponse>((resolve, reject) => {
        const req = doRequest(
          {
            protocol: base.protocol,
            hostname: base.hostname,
            port: base.port || (base.protocol === "https:" ? 443 : 80),
            path: request.path,
            method: request.method,
            agent: request.control ? control : background,
            headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("error", reject);
            res.on("end", () => {
              const text = Buffer.concat(chunks).toString("utf8");
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                text,
                json<T = unknown>() {
                  return JSON.parse(text) as T;
                },
              });
            });
          },
        );
        req.on("error", reject);
        // A queued ClientRequest may not emit its error until a socket becomes available.
        const fail = (error: Error) => { req.destroy(error); reject(error); };
        const timeout = (phase: "connect" | "request") => fail(Object.assign(
          new Error(`platform-http: ${request.method} ${request.path} timed out`), { code: "ETIMEDOUT", phase },
        ));
        const cancel = () => fail(closedError());
        const abort = () => fail(abortedError());
        pending.add(cancel);
        request.signal?.addEventListener("abort", abort, { once: true });
        let connecting: NodeJS.Timeout | undefined;
        req.once("socket", socket => {
          if (!socket.connecting || req.destroyed) return;
          connecting = setTimeout(() => timeout("connect"), 4_000);
          socket.once(base.protocol === "https:" ? "secureConnect" : "connect", () => clearTimeout(connecting));
        });
        // Keep inactivity semantics for large background transfers without an explicit deadline.
        const total = request.timeoutMs ?? (request.control ? timeoutMs : undefined);
        const deadline = total === undefined ? undefined : setTimeout(() => timeout("request"), total);
        if (total === undefined) req.setTimeout(timeoutMs, () => timeout("request"));
        cleanup = () => {
          clearTimeout(connecting);
          clearTimeout(deadline);
          request.signal?.removeEventListener("abort", abort);
          pending.delete(cancel);
        };
        req.end(payload);
      }).finally(() => cleanup?.());
    },
  };
}

/** Four identity fields, exactly the way `POST /api/v1/auth/challenges` wants them. */
export interface PlatformIdentityFields {
  deviceId: string | null;
  publicKey: string | null;
  hostId: string | null;
  registrationId: string | null;
}

export interface PlatformProofKey {
  readonly fingerprint: string;
  readonly publicKey: string;
  sign(message: Uint8Array): Uint8Array;
}

function encodeHeader(value: unknown): string {
  return Buffer.from(platformCanonicalJson(value)).toString("base64url");
}

/**
 * Prove a target request (mirrors the gateway's `prepareProof` in its HTTP test):
 *   1. compute the body digest over the canonical target payload,
 *   2. POST it to `/api/v1/auth/challenges` with the identity fields,
 *   3. sign the challenge envelope with the held identity key,
 *   4. return the `X-Platform-Identity` / `X-Platform-Proof` headers.
 *
 * For GET requests (the control poll) the payload travels in the
 * `X-Platform-Poll` header and the request has no body; for POST the payload is
 * the canonical JSON body. The caller still has to send the result — this
 * helper only computes it, so a single call can be retried against a fresh
 * challenge when a proof is rejected.
 */
export async function signPlatformRequest(
  transport: PlatformHttpTransport,
  key: PlatformProofKey,
  input: Pick<PlatformHttpRequest, "method" | "path" | "timeoutMs" | "signal" | "control"> & {
    payload: unknown;
    identity: PlatformIdentityFields;
    bearer?: string;
    resources?: { platformId: string; time(): PlatformTime };
    hostControl?: { platformId: string; time(): PlatformTime };
  },
): Promise<{ headers: Record<string, string>; body?: string }> {
  const bodyDigest = sha256Hex(platformCanonicalJson(input.payload));
  const environment = input.path === ENVIRONMENT_PATHS.plan || input.path === ENVIRONMENT_PATHS.report;
  const setup = input.path === ENVIRONMENT_SETUP_PATHS.plan || input.path === ENVIRONMENT_SETUP_PATHS.report || input.path === ENVIRONMENT_SETUP_PATHS.evidence;
  const capability = setup ? CAP_ENVIRONMENT_SETUP_V1 : environment ? CAP_ENVIRONMENTS_V1 : CAP_RESOURCES_V1;
  const header = setup ? ENVIRONMENT_SETUP_HEADER : environment ? ENVIRONMENT_HEADER : 'x-cetus-resources';
  const resourceHeaders = input.resources ? { [header]: capability } : undefined;
  const challengeResponse = await transport.send({
    method: "POST",
    path: "/api/v1/auth/challenges",
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    control: input.control,
    headers: input.bearer === undefined ? resourceHeaders : { Authorization: `Bearer ${input.bearer}` },
    body: platformCanonicalJson({
      path: input.path,
      bodyDigest,
      deviceId: input.identity.deviceId,
      publicKey: input.identity.publicKey,
      hostId: input.identity.hostId,
      registrationId: input.identity.registrationId,
    }),
  });
  if (challengeResponse.status !== 201) {
    // `challengeStatus` and `challengeResources` let a caller tell an unknown path from a negotiated refusal.
    throw Object.assign(new Error(`platform-http: challenge failed (${challengeResponse.status}) ${challengeResponse.text}`), {
      challengeStatus: challengeResponse.status,
      retryAfterMs: platformRetryAfterMs(challengeResponse.headers?.["retry-after"]),
      challengeResources: challengeResponse.headers?.['x-cetus-resources'] === CAP_RESOURCES_V1,
    });
  }
  const challenge = challengeResponse.json<PlatformChallenge>();
  const control = input.resources ?? input.hostControl;
  if (control && ((input.resources && challengeResponse.headers[header] !== capability)
    || !parsePlatformChallenge(challenge) || challenge.purpose !== 'host-control'
    || challenge.issuer !== input.identity.hostId || challenge.origin !== transport.origin
    || challenge.audience.kind !== 'platform' || challenge.audience.platformId !== control.platformId
    || challenge.subject !== null || challenge.connectionNonce !== null || challenge.loginSessionId !== null
    || challenge.leaseId !== null || challenge.bindingId !== null || challenge.method !== input.method
    || challenge.path !== input.path || challenge.bodyDigest !== bodyDigest
    || !checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, control.time()).ok)) {
    throw new Error(input.resources ? 'platform-http: invalid resource challenge' : 'platform-http: invalid host control challenge');
  }
  const purpose: "app-proof" | "host-proof" = input.identity.deviceId !== null ? "app-proof" : "host-proof";
  const issuer = input.identity.deviceId ?? input.identity.hostId;
  const unsigned = {
    schemaVersion: 1,
    purpose,
    issuer,
    audience: challenge.audience,
    kid: key.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge },
  } as unknown as PlatformUnsigned;
  const signature = Buffer.from(key.sign(platformSigningBytes(unsigned))).toString("base64url");
  const headers: Record<string, string> = {
    ...resourceHeaders,
    "X-Platform-Proof": encodeHeader({ ...unsigned, signature }),
    "X-Platform-Identity": encodeHeader({
      deviceId: input.identity.deviceId,
      publicKey: input.identity.publicKey,
      hostId: input.identity.hostId,
      registrationId: input.identity.registrationId,
    }),
  };
  if (input.method === "GET") {
    headers["X-Platform-Poll"] = encodeHeader(input.payload);
    return { headers };
  }
  return { headers, body: platformCanonicalJson(input.payload) };
}

/** Guard the raw HTTP body size the same way the Serve face does. */
export function assertPlatformBodySize(text: string): void {
  if (Buffer.byteLength(text) > PLATFORM_MAX_HTTP_BODY_BYTES) {
    throw new Error("platform-http: request body exceeds PLATFORM_MAX_HTTP_BODY_BYTES");
  }
}

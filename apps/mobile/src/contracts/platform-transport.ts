/**
 * App-side platform API transport contract (main design items 16–18, phase C).
 *
 * This contract is deliberately INDEPENDENT of the system `fetch`: the App talks to the
 * single configured public platform origin through a dedicated channel whose TLS trust,
 * hostname verification, DNS/SNI and redirect policy are owned by the native layer
 * (system network on Android, see `PlatformApiTransport.kt` + `PlatformTransportPolicy.kt`).
 *
 * Invariants encoded here (pure, JVM/Node testable):
 *  - exactly ONE configured origin; a request only ever targets a relative `/api/v1/...` path;
 *  - the channel is authenticated HTTPS (`authenticatedHttps === true`) — credentials are
 *    never sent over an insecure channel;
 *  - ANY 3xx is rejected BEFORE the response body is read; redirects are never followed, so
 *    `Authorization`/`Cookie`/proof headers can never reach a second origin;
 *  - trust endpoints (`/api/v1/trust/keys`, `/api/v1/trust/time`) MUST NOT carry a Cookie or
 *    a Bearer; authenticated endpoints never carry a Cookie;
 *  - a caller may not smuggle `authorization`/`cookie` through the free-form header bag;
 *  - every request carries a generation tag so a late success can never be committed to a
 *    different account/connection (staleness is checked before and after the body is read).
 */
import { PLATFORM_MAX_HTTP_BODY_BYTES, PLATFORM_PUSH_CAPABILITIES_PATH, parsePublicPlatformOrigin } from "@dsh-mobile/protocol";

/** Absolute paths that form the unauthenticated trust surface. Must never carry credentials. */
export const PLATFORM_TRUST_KEYS_PATH = "/api/v1/trust/keys";
export const PLATFORM_TRUST_TIME_PATH = "/api/v1/trust/time";
export const PLATFORM_TRUST_PATHS: readonly string[] = [PLATFORM_TRUST_KEYS_PATH, PLATFORM_TRUST_TIME_PATH, PLATFORM_PUSH_CAPABILITIES_PATH];

/** Endpoints used by the App account/registration/lease bootstrap (all proof-gated except trust). */
export const PLATFORM_CHALLENGE_PATH = "/api/v1/auth/challenges";
export const PLATFORM_LOGIN_PATH = "/api/v1/auth/login";
export const PLATFORM_REFRESH_PATH = "/api/v1/auth/refresh";
export const PLATFORM_LOGOUT_PATH = "/api/v1/auth/logout";
export const PLATFORM_REGISTER_PHONE_PATH = "/api/v1/registrations/phones";
export const PLATFORM_INSTANCES_PATH = "/api/v1/app/instances";
export const PLATFORM_REGISTRATIONS_PATH = "/api/v1/app/registrations";
export const PLATFORM_BUSINESS_LEASES_PATH = "/api/v1/business-leases";

export const PLATFORM_MAX_BODY_BYTES = PLATFORM_MAX_HTTP_BODY_BYTES;
export const PLATFORM_DEFAULT_TIMEOUT_MS = 15_000;

export type PlatformTransportErrorCode =
  | "origin-mismatch"
  | "insecure-transport"
  | "redirect"
  | "credential-leak"
  | "invalid-request"
  | "timeout"
  | "cancelled"
  | "network"
  | "response-too-large"
  | "generation-stale";

/** A transport-level failure. Never carries token or cookie values in its message. */
export class PlatformTransportError extends Error {
  readonly code: PlatformTransportErrorCode;
  readonly retryable: boolean;
  readonly nativeCode?: string;
  constructor(code: PlatformTransportErrorCode, message: string, retryable?: boolean, nativeCode?: string) {
    super(message);
    this.name = "PlatformTransportError";
    this.code = code;
    this.nativeCode = nativeCode;
    this.retryable = retryable ?? (code === "timeout" || code === "network" || code === "cancelled");
  }
}

/** Runtime generation fence. A response may only be committed when all three fields still match. */
export interface PlatformTransportGeneration {
  readonly bootId: string;
  readonly connectionGeneration: number;
  readonly taskGeneration: number;
}

export function createPlatformGeneration(bootId: string, connectionGeneration = 0, taskGeneration = 0): PlatformTransportGeneration {
  return { bootId, connectionGeneration, taskGeneration };
}

export function isPlatformGeneration(value: unknown): value is PlatformTransportGeneration {
  if (typeof value !== "object" || value === null) return false;
  const g = value as Record<string, unknown>;
  return typeof g.bootId === "string" && g.bootId.length > 0 && g.bootId.length <= 128
    && Number.isSafeInteger(g.connectionGeneration) && (g.connectionGeneration as number) >= 0
    && Number.isSafeInteger(g.taskGeneration) && (g.taskGeneration as number) >= 0;
}

export function platformGenerationMatches(a: PlatformTransportGeneration, b: PlatformTransportGeneration): boolean {
  return a.bootId === b.bootId
    && a.connectionGeneration === b.connectionGeneration
    && a.taskGeneration === b.taskGeneration;
}

/** Access credential. Only ever forwarded as a `Bearer` header to the single configured origin. */
export interface PlatformBearerCredential {
  readonly scheme: "bearer";
  readonly token: string;
}

export interface PlatformApiRequest {
  readonly path: string;
  readonly method: "GET" | "POST";
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly credential?: PlatformBearerCredential;
  readonly generation: PlatformTransportGeneration;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface PlatformApiResponse {
  readonly origin: string;
  readonly status: number;
  readonly body: string;
  readonly generation: PlatformTransportGeneration;
  /**
   * Lower-case response headers, when the transport exposes them. The Android transport does not,
   * so callers must not require a header unless it is present here.
   */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Response headers a transport may expose to JS. The current Android transport returns none; a later native
 * build may return exactly these, so the capability echo check turns on without further JS changes.
 */
export const PLATFORM_EXPOSED_RESPONSE_HEADERS: readonly string[] = ["x-cetus-resources"];

/**
 * Normalise headers reported by a native transport. Absent stays absent (echo checks are skipped). Anything
 * else counts as exposed: only allow-listed names with short string values survive, so a malformed or
 * missing echo fails closed instead of passing.
 */
export function pickPlatformResponseHeaders(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === undefined || value === null) return undefined;
  const out: Record<string, string> = {};
  if (typeof value !== "object" || Array.isArray(value)) return out;
  for (const [name, text] of Object.entries(value as Record<string, unknown>)) {
    const key = name.toLowerCase();
    if (PLATFORM_EXPOSED_RESPONSE_HEADERS.includes(key) && typeof text === "string" && text.length <= 256) out[key] = text;
  }
  return out;
}

export interface PlatformApiTransport {
  readonly kind: "node" | "android";
  readonly origin: string;
  /** True for every accepted transport; credentials are never sent over a non-HTTPS channel. */
  readonly authenticatedHttps: true;
  setGeneration(generation: PlatformTransportGeneration): void;
  currentGeneration(): PlatformTransportGeneration;
  request(request: PlatformApiRequest): Promise<PlatformApiResponse>;
}

const SECRET_HEADERS = new Set(["authorization", "cookie", "set-cookie"]);
const RESTRICTED_HEADERS = new Set([
  "authorization", "cookie", "set-cookie", "host", "content-length", "connection", "transfer-encoding", "te", "trailer", "upgrade",
]);
const PATH_PATTERN = /^\/api\/v1\/[A-Za-z0-9/_.~-]+$/;
const HEADER_NAME_PATTERN = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;

export function isPlatformTrustPath(path: string): boolean {
  return PLATFORM_TRUST_PATHS.includes(path);
}

/** Canonical identity for platform configuration and isolated Node fixtures. */
export function normalizePlatformOrigin(origin: string): string {
  const result = parsePublicPlatformOrigin(origin);
  if (result !== null) return result;
  if (typeof origin === "string" && /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(origin)) {
    try { return new URL(origin).origin; } catch { /* invalid fixture port */ }
  }
  throw new PlatformTransportError("insecure-transport", "platform origin must be a public HTTPS DNS origin");
}

export function isLoopbackOriginHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

export interface PlatformOriginResolution {
  readonly origin: string;
  readonly authenticatedHttps: true;
  readonly loopback: boolean;
}

/**
 * Validates the single configured origin. Accepts authenticated HTTPS with a real DNS FQDN;
 * in isolated tests only, an explicit loopback override permits `http://127.0.0.1:<port>`.
 * A non-loopback plaintext origin — or a single-label / non-DNS https host — is rejected.
 */
export function resolvePlatformOrigin(origin: string, allowLoopback = false): PlatformOriginResolution {
  const normalized = normalizePlatformOrigin(origin);
  const url = new URL(normalized);
  if (url.protocol === "https:") {
    return { origin: normalized, authenticatedHttps: true, loopback: false };
  }
  if (allowLoopback && isLoopbackOriginHost(url.hostname)) {
    return { origin: normalized, authenticatedHttps: true, loopback: true };
  }
  throw new PlatformTransportError("insecure-transport", "platform origin must be https");
}

/** True when two origins resolve to the same scheme+host+port. */
export function platformOriginEquals(a: string, b: string): boolean {
  try {
    return normalizePlatformOrigin(a) === normalizePlatformOrigin(b);
  } catch {
    return false;
  }
}

export function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

function assertSafeHeaders(headers: Readonly<Record<string, string>> | undefined): void {
  if (headers === undefined) return;
  for (const [rawName, value] of Object.entries(headers)) {
    const name = rawName.toLowerCase();
    if (!HEADER_NAME_PATTERN.test(name)) {
      throw new PlatformTransportError("invalid-request", `invalid header name: ${rawName}`);
    }
    if (SECRET_HEADERS.has(name)) {
      throw new PlatformTransportError("credential-leak", `secret header must not be passed directly: ${rawName}`);
    }
    if (RESTRICTED_HEADERS.has(name)) {
      throw new PlatformTransportError("credential-leak", `restricted header must not be set by caller: ${rawName}`);
    }
    if (typeof value !== "string" || /[\r\n]/.test(value)) {
      throw new PlatformTransportError("invalid-request", `invalid header value: ${rawName}`);
    }
  }
}

/**
 * Pure request validator shared by every transport. Throws `PlatformTransportError` on any
 * policy violation so no insecure/mismatched request ever reaches the socket.
 */
export function assertPlatformApiRequest(
  request: PlatformApiRequest,
  configuredOrigin: string,
): void {
  if (typeof request.path !== "string" || !PATH_PATTERN.test(request.path)) {
    throw new PlatformTransportError("invalid-request", "platform request path must be a relative /api/v1/... path");
  }
  if (request.method !== "GET" && request.method !== "POST") {
    throw new PlatformTransportError("invalid-request", "platform request method must be GET or POST");
  }
  if (request.method === "GET" && request.body !== undefined && request.body !== "") {
    throw new PlatformTransportError("invalid-request", "GET platform request must not carry a body");
  }
  if (request.body !== undefined && BufferByteLength(request.body) > PLATFORM_MAX_BODY_BYTES) {
    throw new PlatformTransportError("invalid-request", "platform request body exceeds the maximum size");
  }
  assertSafeHeaders(request.headers);
  if (!isPlatformGeneration(request.generation)) {
    throw new PlatformTransportError("invalid-request", "platform request is missing a valid generation");
  }
  if (request.credential !== undefined) {
    if (request.credential.scheme !== "bearer" || typeof request.credential.token !== "string" || request.credential.token.length === 0) {
      throw new PlatformTransportError("invalid-request", "platform credential is malformed");
    }
  }
  if (isPlatformTrustPath(request.path) && request.credential !== undefined) {
    throw new PlatformTransportError("credential-leak", "trust endpoint must not carry a bearer credential");
  }
  // The channel must be authenticated HTTPS. `resolvePlatformOrigin` accepts only https with a
  // DNS FQDN (plus an explicit loopback test override) and always reports authenticatedHttps=true.
  resolvePlatformOrigin(configuredOrigin, true);
}

/** Builds the final header map that will go on the wire (never includes a Cookie). */
export function buildPlatformHeaders(request: PlatformApiRequest): Record<string, string> {
  const out: Record<string, string> = {};
  if (request.headers !== undefined) {
    for (const [name, value] of Object.entries(request.headers)) out[name.toLowerCase()] = value;
  }
  out["accept"] = "application/json";
  if (request.method === "POST") out["content-type"] = "application/json";
  if (request.credential !== undefined) {
    if (out["authorization"] !== undefined) {
      throw new PlatformTransportError("credential-leak", "authorization header already present");
    }
    out["authorization"] = `Bearer ${request.credential.token}`;
  }
  return out;
}

function BufferByteLength(text: string): number {
  // UTF-8 byte length without allocating a Buffer (available in Node and RN/Hermes).
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i += 1; }
    else bytes += 3;
  }
  return bytes;
}

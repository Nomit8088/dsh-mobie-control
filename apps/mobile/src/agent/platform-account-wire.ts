/**
 * Wire types, storage keys, failure mappers, and stateless parsers for PlatformAccountClient.
 */
import {
  b64urlDecode,
  b64urlEncode,
  parsePhoneRegistration,
  parsePlatformInstance,
  platformCanonicalJson,
  sha256,
  toHex,
  utf8,
  PLATFORM_APP_BOTS_PATH,
  PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
  PLATFORM_APP_BOT_PUSH_STATUS_PATH,
  PLATFORM_APP_PROFILE_NAME_PATH,
  PLATFORM_APP_PROFILE_PASSWORD_PATH,
  PLATFORM_APP_PROFILE_PATH,
  PLATFORM_APP_PUSH_CHANNEL_PATH,
  PLATFORM_APP_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_PUSH_RESOLVE_PATH,
  PLATFORM_APP_PUSH_STATUS_PATH,
  PLATFORM_APP_PUSH_WEBHOOKS_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH,
  PLATFORM_APP_VERSION_REPORT_PATH,
  PLATFORM_BOT_CONNECT_PATH,
  PLATFORM_BUSINESS_BINDINGS_PATH,
  PLATFORM_BUSINESS_CONNECT_PATH,
  PLATFORM_IROH_ENDPOINTS_PATH,
  PLATFORM_OVERLAY_ENROLL_PATH,
  PLATFORM_OVERLAY_NODES_PATH,
  PLATFORM_PUSH_CAPABILITIES_PATH,
  type AppBotDirectoryItem,
  type BusinessLease,
  type PhoneRegistration,
  type PlatformAppVersionReport,
  type PlatformBusinessBinding,
  type PlatformInstance,
  type PlatformInstancePresence,
  type PlatformSigned,
} from "@dsh-mobile/protocol";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import { safePlatformCode, type PlatformFailureDiagnostics } from "../contracts/platform-diagnostics.ts";
import {
  PLATFORM_BUSINESS_LEASES_PATH,
  PLATFORM_CHALLENGE_PATH,
  PLATFORM_INSTANCES_PATH,
  PLATFORM_LOGIN_PATH,
  PLATFORM_LOGOUT_PATH,
  PLATFORM_REFRESH_PATH,
  PLATFORM_REGISTRATIONS_PATH,
  PLATFORM_REGISTER_PHONE_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  PLATFORM_TRUST_TIME_PATH,
  PlatformTransportError,
  type PlatformApiRequest,
  type PlatformApiResponse,
  type PlatformApiTransport,
  type PlatformTransportGeneration,
} from "../contracts/platform-transport.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { parsePlatformScope, type PlatformScope } from "../store/platform-scope.ts";

export const diagnosticPaths: ReadonlySet<string> = new Set([
  PLATFORM_TRUST_KEYS_PATH, PLATFORM_TRUST_TIME_PATH, PLATFORM_CHALLENGE_PATH,
  PLATFORM_LOGIN_PATH, PLATFORM_REFRESH_PATH, PLATFORM_LOGOUT_PATH, PLATFORM_REGISTER_PHONE_PATH,
  PLATFORM_INSTANCES_PATH, PLATFORM_REGISTRATIONS_PATH, PLATFORM_BUSINESS_LEASES_PATH,
  PLATFORM_BUSINESS_BINDINGS_PATH, PLATFORM_BUSINESS_CONNECT_PATH, PLATFORM_IROH_ENDPOINTS_PATH, PLATFORM_APP_VERSION_REPORT_PATH, PLATFORM_OVERLAY_ENROLL_PATH, PLATFORM_OVERLAY_NODES_PATH,
  PLATFORM_APP_PROFILE_PATH, PLATFORM_APP_PROFILE_NAME_PATH, PLATFORM_APP_PROFILE_PASSWORD_PATH,
  PLATFORM_PUSH_CAPABILITIES_PATH, PLATFORM_APP_PUSH_CHANNEL_PATH, PLATFORM_APP_PUSH_PREFERENCES_PATH, PLATFORM_APP_PUSH_RESOLVE_PATH, PLATFORM_APP_PUSH_STATUS_PATH,
  PLATFORM_APP_PUSH_WEBHOOKS_PATH, PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH, PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH,
  PLATFORM_APP_BOTS_PATH, PLATFORM_BOT_CONNECT_PATH,
  PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH, PLATFORM_APP_BOT_PUSH_STATUS_PATH, PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
]);

/** Durable platform trust-anchor store key (keyset + key history). Holds no credentials/business state. */
export const PLATFORM_TRUST_STORAGE_KEY = "dsh-mobile.platform.trust.v1";
/** Durable signed-time high-water store key (lastTrustedNow + consumed challenge ids). */
export const PLATFORM_TIME_STORAGE_KEY = "dsh-mobile.platform.time.v1";
/**
 * Durable "retirement pending" marker: the scope being retired, written before credentials/state are
 * deleted so an interrupted logout/switch can be completed on the next boot (never a false local
 * retirement, never re-hydrating live credentials).
 */
export const PLATFORM_RETIREMENT_STORAGE_KEY = "{{SECRET_re7iremk}}";

export type PlatformAccountErrorCode =
  | "not-logged-in"
  | "invalid-input"
  | "network"
  | "timeout"
  | "cancelled"
  | "storage"
  | "unauthorized"
  | "conflict"
  | "server"
  | "invalid-response"
  | "stale-generation"
  | "lease-invalid"
  | "time-untrusted";

export interface PlatformAccountFailure extends PlatformFailureDiagnostics {
  readonly ok: false;
  readonly error: PlatformAccountErrorCode;
  /** True when retrying later may succeed without operator action. */
  readonly recoverable: boolean;
  readonly status?: number;
  /** Server-provided platform error code (e.g. "device/not-approved"), when present. */
  readonly code?: string;
  /**
   * Optional structured detail the gateway attaches only to an authenticated 403
   * `permission/denied` from `POST /api/v1/business-leases`: `missing-member` or
   * `missing-phone-grant`. Everywhere else it stays undefined (unknown and invisible hosts both
   * yield the identical `missing-member` result, so this detail cannot be used as an oracle).
   */
  readonly detail?: PlatformAccountErrorDetail | string;
}

export type PlatformAccountErrorDetail = "missing-member" | "missing-phone-grant";

export interface PlatformAccountSuccess<T> {
  readonly ok: true;
  readonly value: T;
}

export type PlatformAccountResult<T> = PlatformAccountSuccess<T> | PlatformAccountFailure;

export interface PlatformLogoutOutcome {
  /** True only when the gateway confirmed the logout (center-recorded revocation). */
  readonly serverRevoked: boolean;
  /** True when local credentials + scoped state were durably retired. */
  readonly localRetired: boolean;
}

export interface PlatformActivation {
  readonly lease: BusinessLease;
  readonly signedLease: PlatformSigned<"business-lease">;
}

export interface PlatformBusinessConnectBundle {
  readonly binding: PlatformBusinessBinding;
  readonly activation: PlatformActivation;
  readonly presence: PlatformInstancePresence | null;
}

export type AppBotsDirectoryResult =
  | { readonly supported: true; readonly bots: readonly AppBotDirectoryItem[] }
  | {
      readonly supported: false;
      readonly bots: readonly AppBotDirectoryItem[];
      readonly reason: "gateway-unsupported";
    };

/** Why the current account/connection was invalidated (drives a synchronous business teardown). */
export type PlatformInvalidationReason = "logout" | "switch" | "expired" | "key-loss";

/** Synchronous invalidation notification: fired at the instant a generation is bumped / session dropped. */
export interface PlatformInvalidation {
  readonly reason: PlatformInvalidationReason;
  readonly bindingOnly?: true;
  readonly generation: PlatformTransportGeneration;
  readonly accountId: string | null;
}

/** Evidence accepted with an already-verified binding scope (from the handshake) before it is persisted. */
export interface PlatformScopeAcceptInput {
  /** The generation the caller captured before awaiting the handshake; a bump during the write is fenced. */
  readonly generation: PlatformTransportGeneration;
  /** The verified BusinessLease that backs this binding (exact-principal checked against the live session). */
  readonly lease: BusinessLease;
  readonly retainOtherHost?: boolean;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

/** Signed server-time anchor recovered from the independent trust/time endpoint. */
export interface PlatformTimeSync {
  /** Verified wall clock derived from the signed response + bounded local round trip. */
  readonly serverTime: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  /** True only after full Ed25519 signature + freshness verification (never structural-only). */
  readonly trusted: boolean;
}

export interface PlatformAccountClientOptions {
  readonly transport: PlatformApiTransport;
  readonly crypto: DeviceCrypto;
  readonly store: KeyValueStore;
  /** Optional; must equal the transport's configured origin. */
  readonly origin?: string;
  /** Optional configured platform authority id; when set, the verified keyset issuer MUST equal it. */
  readonly platformId?: string;
  /** Stable per-process boot id. Generated when omitted. */
  readonly bootId?: string;
  readonly now?: () => number;
  /**
   * Monotonic clock in milliseconds (never decreases within a boot). Defaults to performance.now.
   */
  readonly monotonic?: () => number;
  /**
   * SHA-256 over raw bytes. Defaults to the shared protocol helper, which uses `crypto.subtle`.
   * Hermes has no `crypto.subtle`, so the Android wiring layer MUST pass a pure-JS implementation
   * (`@noble/hashes`) exactly as it does for Ed25519 verification; otherwise every platform
   * fingerprint/digest throws on device even though Node-based tests pass.
   */
  readonly sha256?: (bytes: Uint8Array) => Promise<Uint8Array>;
  /** Installed Android build read by the runtime. Omit when PackageManager build info is unavailable. */
  readonly installedVersion?: PlatformAppVersionReport;
  /**
   * Durable retirement hook. Invoked with the OLD scope BEFORE any of its local scoped state is
   * deleted on logout, account switch or a commit that replaces a different scope. Wiring layer uses
   * it to durably retire platform notifications (mark-retired → cancel visible → clear records) first
   * so a crash mid-retirement fails closed rather than reviving stale actions.
   */
  readonly onScopeRetired?: (scope: PlatformScope) => void | Promise<void>;
  /** Durable retirement of login-wide data, including metadata from previously connected hosts. */
  readonly onLoginRetired?: () => Promise<void>;
  /**
   * Synchronous invalidation observer, fired at the exact moment the account/connection generation is
   * bumped or the session is dropped (logout, account switch, expired hydrate, device-key loss). It is
   * called without awaiting so the business layer can synchronously fence/release its own connections
   * before any further async step; durable per-partition retirement still belongs in `onScopeRetired`.
   */
  readonly onInvalidated?: (event: PlatformInvalidation) => void;
  /** Wake foreground approval discovery after a durable login or successful registration. */
  readonly onRegistrationChanged?: () => void;
  /** Read-only check for an already running overlay. Bot admission never enrolls or starts it. */
  readonly isBotTailnetReady?: (registrationId: string) => boolean;
}

export interface ProvenTarget {
  readonly path: string;
  readonly method: "GET" | "POST";
  readonly body?: unknown;
  readonly headers?: PlatformApiRequest["headers"];
  /** Also sent on the challenge request, for routes whose challenge negotiates a capability header. */
  readonly challengeHeaders?: PlatformApiRequest["headers"];
  /**
   * Headers a 2xx challenge and target response must echo. Checked only when the transport exposes
   * response headers; a mismatch fails with `PLATFORM_ECHO_MISSING`.
   */
  readonly echoHeaders?: PlatformApiRequest["headers"];
  readonly identity: {
    readonly deviceId: string;
    readonly publicKey: string | null;
    readonly hostId: string | null;
    readonly registrationId: string | null;
  };
  readonly credential?: { readonly scheme: "bearer"; readonly token: string };
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly expectedProfileLogin?: string;
  readonly expectedProofPurpose?: "lease-request";
  readonly beforeDispatch?: () => Promise<PlatformAccountResult<void>>;
}

export type ProfileRequestOptions = { signal?: AbortSignal; timeoutMs?: number; expectedLoginSessionId?: string };
export type PasswordChangeNotice = "changed" | "rejected" | "outcome-unknown" | "local-retirement-pending";

export interface PendingRefresh {
  readonly requestId: string;
  readonly deadline: number;
  readonly token: string;
}

/** Failure code of a 2xx response whose exposed headers lack a required capability echo. */
export const PLATFORM_ECHO_MISSING = "header/echo-missing";

export function missingEcho(response: PlatformApiResponse, expected: PlatformApiRequest["headers"]): boolean {
  if (!expected || response.headers === undefined) return false;
  return Object.entries(expected).some(([name, value]) => response.headers?.[name.toLowerCase()] !== value);
}

export function ok<T>(value: T): PlatformAccountSuccess<T> {
  return { ok: true, value };
}

export function fail(
  error: PlatformAccountErrorCode,
  recoverable: boolean,
  extra: { status?: number; code?: string; detail?: string } = {},
): PlatformAccountFailure {
  return { ok: false, error, recoverable, ...extra };
}

export function safeJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

/** Public overlay metadata accompanies the strict registration entity on the discovery route. */
export type PlatformPhoneView = PhoneRegistration & {
  overlayStatus?: "pending" | "enrolled" | "revoke_pending" | "revoked";
  overlayHostname?: string;
};

export function parsePlatformPhoneView(value: unknown): PlatformPhoneView | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { revision, overlayStatus, overlayHostname, ...entity } = value as Record<string, unknown>;
  const phone = parsePhoneRegistration(entity);
  if (!phone || (overlayStatus === undefined && overlayHostname === undefined)) return phone;
  if (overlayStatus !== "pending" && overlayStatus !== "enrolled" && overlayStatus !== "revoke_pending" && overlayStatus !== "revoked") return null;
  if (typeof overlayHostname !== "string" || !/^cetus-phone-[a-z0-9-]{7}[a-z0-9]$/.test(overlayHostname)) return null;
  return { ...phone, overlayStatus, overlayHostname };
}

export function errorCodeFrom(body: string): string | undefined {
  const parsed = safeJson(body);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  return safePlatformCode(record.error) ?? safePlatformCode(record.code);
}

export function errorDetailFrom(status: number, body: string): PlatformAccountErrorDetail | undefined {
  // The gateway attaches a top-level `reason` ONLY to an authenticated 403 `permission/denied` from
  // POST /business-leases. Unknown and invisible hosts intentionally produce the identical
  // `missing-member` result after proof, so this field is not a host-existence oracle.
  if (status !== 403) return undefined;
  const parsed = safeJson(body);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.error !== "permission/denied") return undefined;
  if (record.reason === "missing-member" || record.reason === "missing-phone-grant") return record.reason;
  return undefined;
}

export function statusFailure(status: number, body: string): PlatformAccountFailure {
  const code = errorCodeFrom(body);
  const detail = errorDetailFrom(status, body);
  const withDetail = detail !== undefined ? { status, code, detail } : { status, code };
  if (status === 401) return fail("unauthorized", false, withDetail);
  if (status === 409) return fail("conflict", false, withDetail);
  if (status === 429 || status === 503) return fail("server", true, withDetail);
  if (status >= 500) return fail("server", true, withDetail);
  if (status >= 400) return fail("server", false, withDetail);
  return fail("server", false, withDetail);
}

export function transportFailure(error: unknown): PlatformAccountFailure {
  if (error instanceof PlatformTransportError) {
    const diagnostic = { code: safePlatformCode(error.nativeCode) ?? error.code };
    switch (error.code) {
      case "timeout":
        return fail("timeout", true, diagnostic);
      case "cancelled":
        return fail("cancelled", false, diagnostic);
      case "network":
        return fail("network", true, diagnostic);
      case "generation-stale":
        return fail("stale-generation", true, diagnostic);
      case "response-too-large":
        return fail("server", false, diagnostic);
      default:
        // origin-mismatch, insecure-transport, redirect, credential-leak, invalid-request are
        // configuration/safety violations: never retryable, never a transient network fault.
        return fail("server", false, diagnostic);
    }
  }
  return fail("server", true);
}

export async function fingerprintOfPublicKey(
  publicKeyB64url: string,
  digest: (bytes: Uint8Array) => Promise<Uint8Array> = sha256,
): Promise<string> {
  return toHex(await digest(b64urlDecode(publicKeyB64url)));
}

/** Encodes a value as the base64url(canonical JSON UTF-8) form the gateway header parsers expect. */
export function canonicalHeaderValue(value: unknown): string {
  return b64urlEncode(utf8(platformCanonicalJson(value)));
}

/** Parses a v2 retirement marker; returns null for a legacy/unknown shape (caller fails closed). */
export function parseRetirementMarker(value: unknown): {
  reason: "logout" | "switch";
  scope: PlatformScope | null;
  nextAccountId: string | null;
  nextLoginSessionId: string | null;
} | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 2) return null;
  if (record.reason !== "logout" && record.reason !== "switch") return null;
  let scope: PlatformScope | null = null;
  if (record.scope !== null) {
    const parsed = parsePlatformScope(record.scope);
    if (!parsed.ok) return null;
    scope = parsed.scope;
  }
  const nextAccountId = typeof record.nextAccountId === "string" ? record.nextAccountId : null;
  const nextLoginSessionId = typeof record.nextLoginSessionId === "string" ? record.nextLoginSessionId : null;
  return { reason: record.reason, scope, nextAccountId, nextLoginSessionId };
}

export function parsePlatformInstanceList(parsed: unknown): readonly PlatformInstance[] | null {
  if (!Array.isArray(parsed)) return null;
  const out: PlatformInstance[] = [];
  for (const item of parsed) {
    const instance = parsePlatformInstance(item);
    if (instance === null) return null;
    out.push(instance);
  }
  return out;
}

export function parsePlatformRegistrationList(body: string): readonly PlatformPhoneView[] | null {
  const parsed = safeJson(body);
  if (!Array.isArray(parsed)) return null;
  const out: PlatformPhoneView[] = [];
  for (const item of parsed) {
    const registration = parsePlatformPhoneView(item);
    if (registration === null) return null;
    out.push(registration);
  }
  return out;
}

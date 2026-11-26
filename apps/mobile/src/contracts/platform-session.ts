/**
 * App-side persisted platform login session (main design items 16–18).
 *
 * The App stores exactly ONE platform account session per install (single-account scope).
 * This module defines the durable record written to the secure store and the strict parser
 * that rejects tampered or FUTURE-schema records before they are ever trusted.
 *
 * Lifetime math is authoritative on the server; the client validates and preserves it:
 *  - access token: 15 min (refreshed transparently);
 *  - login absolute expiry: 30 days from login and NEVER extended by a refresh;
 *  - a refresh may only shorten the current access window, never push `absoluteExpiresAt`.
 */
import {
  b64urlEncode, isPlatformAccountId, isPlatformBase64url, isPlatformDisplayName, isPlatformProfileUsername,
  parsePlatformProfile, platformExact, utf8, type PlatformProfile,
} from "@dsh-mobile/protocol";

export const PLATFORM_SESSION_SCHEMA_VERSION = 2;
export const PLATFORM_LOGIN_ACCESS_MS = 900_000;
export const PLATFORM_LOGIN_ABSOLUTE_MS = 2_592_000_000;
export const PLATFORM_REFRESH_WINDOW_MS = 30_000;

const ACCOUNT_ID = /^acc_[A-Za-z0-9_-]{16,}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbsentOrNull(value: unknown): boolean {
  return value === undefined || value === null;
}

type PlatformAccountIdentity = Pick<PlatformProfile, "accountId" | "username" | "displayName">;
export type PlatformAccountProfile = Readonly<PlatformAccountIdentity & Partial<Omit<PlatformProfile, keyof PlatformAccountIdentity>>>;

function parseAccountProfile(value: unknown): PlatformAccountProfile | null {
  if (!isRecord(value)) return null;
  // Login/refresh also carry authorization metadata. Only the profile projection enters the cache.
  const { accountId, username, displayName, schemaVersion, role, status, createdAt, updatedAt, accountRevision } = value;
  if (!isPlatformAccountId(accountId) || !isPlatformProfileUsername(username) || !isPlatformDisplayName(displayName)) return null;
  return parsePlatformProfile({ accountId, username, displayName, schemaVersion, role, status, createdAt, updatedAt, accountRevision })
    ?? { accountId, username, displayName };
}

/** Parsed AppLogin body returned by both login and refresh. */
export interface PlatformLoginResult {
  readonly accountId: string;
  readonly profile: PlatformAccountProfile | null;
  readonly loginSessionId: string;
  readonly deviceKeyFingerprint: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly rotation: number;
  readonly accessExpiresAt: number;
  readonly absoluteExpiresAt: number;
}

function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Strict parser for an AppLogin response. Returns null on any structural violation. */
export function parsePlatformLoginResult(value: unknown): PlatformLoginResult | null {
  if (!isRecord(value)) return null;
  const principal = value.principal;
  if (!isRecord(principal)) return null;
  const account = principal.account;
  if (!isRecord(account) || typeof account.accountId !== "string" || !ACCOUNT_ID.test(account.accountId)) return null;
  if (typeof principal.loginSessionId !== "string" || principal.loginSessionId.length === 0) return null;
  if (typeof principal.deviceKeyFingerprint !== "string" || !FINGERPRINT.test(principal.deviceKeyFingerprint)) return null;
  if (!positiveInt(principal.accessExpiresAt) || !positiveInt(principal.absoluteExpiresAt)) return null;
  if (principal.absoluteExpiresAt < principal.accessExpiresAt) return null;
  if (!positiveInt(principal.rotation) || !positiveInt(value.rotation) || principal.rotation !== value.rotation) return null;
  if (!isPlatformBase64url(value.accessToken, 32) || !isPlatformBase64url(value.refreshToken, 32)) return null;
  return {
    accountId: account.accountId,
    profile: parseAccountProfile(account),
    loginSessionId: principal.loginSessionId,
    deviceKeyFingerprint: principal.deviceKeyFingerprint,
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    rotation: value.rotation,
    accessExpiresAt: principal.accessExpiresAt,
    absoluteExpiresAt: principal.absoluteExpiresAt,
  };
}

/** The durable single-account session record persisted in the secure store. */
export interface PlatformSessionRecord {
  readonly schemaVersion: 2;
  readonly platformOrigin: string;
  readonly platformId: string | null;
  readonly deviceId: string;
  readonly accountId: string;
  readonly loginSessionId: string;
  readonly deviceKeyFingerprint: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly rotation: number;
  readonly accessExpiresAt: number;
  readonly absoluteExpiresAt: number;
}

export type PlatformSessionParse =
  | { readonly ok: true; readonly record: PlatformSessionRecord }
  | { readonly ok: false; readonly reason: "invalid" | "future-schema" };

/** Strict parser for a persisted session. Rejects a FUTURE schema before anything is trusted. */
export function parsePlatformSessionRecord(value: unknown): PlatformSessionParse {
  if (!isRecord(value)) return { ok: false, reason: "invalid" };
  if (value.schemaVersion !== PLATFORM_SESSION_SCHEMA_VERSION) {
    // A higher version means a newer writer produced this record: refuse to reinterpret it.
    if (typeof value.schemaVersion === "number" && value.schemaVersion > PLATFORM_SESSION_SCHEMA_VERSION) {
      return { ok: false, reason: "future-schema" };
    }
    return { ok: false, reason: "invalid" };
  }
  const exact = platformExact(value, {
    schemaVersion: v => v === PLATFORM_SESSION_SCHEMA_VERSION,
    platformOrigin: v => typeof v === "string" && v.length > 0,
    platformId: v => v === null || (typeof v === "string" && v.length > 0),
    deviceId: v => typeof v === "string" && /^d_[0-9a-f]{32}$/.test(v),
    accountId: v => typeof v === "string" && ACCOUNT_ID.test(v),
    loginSessionId: v => typeof v === "string" && v.length > 0 && v.length <= 128,
    deviceKeyFingerprint: v => typeof v === "string" && FINGERPRINT.test(v),
    accessToken: v => isPlatformBase64url(v, 32),
    refreshToken: v => isPlatformBase64url(v, 32),
    rotation: positiveInt,
    accessExpiresAt: positiveInt,
    absoluteExpiresAt: positiveInt,
  });
  if (!exact) return { ok: false, reason: "invalid" };
  const record = value as unknown as PlatformSessionRecord;
  if (record.absoluteExpiresAt < record.accessExpiresAt) return { ok: false, reason: "invalid" };
  return { ok: true, record };
}

export function createPlatformSessionRecord(input: {
  platformOrigin: string;
  platformId: string | null;
  deviceId: string;
  accountId: string;
  loginSessionId: string;
  deviceKeyFingerprint: string;
  accessToken: string;
  refreshToken: string;
  rotation: number;
  accessExpiresAt: number;
  absoluteExpiresAt: number;
}): PlatformSessionRecord {
  return { schemaVersion: PLATFORM_SESSION_SCHEMA_VERSION, ...input };
}

/**
 * Stable secure-store key for the single active login session.
 *
 * Keyed by the install device id only: there is exactly ONE platform account per install, so the
 * record must be locatable at bootstrap BEFORE any account id is known (we recover the account id
 * from the record itself). Switching accounts overwrites this key only after the old account's
 * scoped state has been durably retired.
 */
export function platformLoginStorageKey(deviceId: string): string {
  if (!/^d_[0-9a-f]{32}$/.test(deviceId)) {
    throw new TypeError("invalid platform login key");
  }
  return "dsh-mobile.platform.login.v1." + b64urlEncode(utf8(`device\u0000${deviceId}`));
}

/** Profile cache for the active login. Its scope must match the separately stored credentials. */
export function parsePlatformAccountProfileRecord(value: unknown, session: PlatformSessionRecord): PlatformAccountProfile | null {
  if (!platformExact(value, {
    schemaVersion: v => v === 1,
    platformOrigin: v => v === session.platformOrigin,
    platformId: v => v === session.platformId,
    loginSessionId: v => v === session.loginSessionId,
    deviceKeyFingerprint: v => v === session.deviceKeyFingerprint,
    profile: isRecord,
  }) || !isRecord(value)) return null;
  const profile = parseAccountProfile(value.profile);
  return profile?.accountId === session.accountId ? profile : null;
}

export function createPlatformAccountProfileRecord(session: PlatformSessionRecord, profile: PlatformAccountProfile) {
  return {
    schemaVersion: 1,
    platformOrigin: session.platformOrigin,
    platformId: session.platformId,
    loginSessionId: session.loginSessionId,
    deviceKeyFingerprint: session.deviceKeyFingerprint,
    profile,
  };
}

export function platformAccountProfileStorageKey(deviceId: string): string {
  if (!/^d_[0-9a-f]{32}$/.test(deviceId)) {
    throw new TypeError("invalid platform account profile key");
  }
  return "dsh-mobile.platform.profile.v1." + b64urlEncode(utf8(`device\u0000${deviceId}`));
}

export function isPlatformLoginAbsent(value: unknown): boolean {
  return isAbsentOrNull(value);
}

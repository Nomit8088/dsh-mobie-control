/**
 * Phase C single-account platform scope (main design §18, phase-c-contracts).
 *
 * A platform login is scoped by four durable identifiers — accountId, hostId,
 * registrationId, bindingId — so that a new account on the *same* host can never
 * read or overwrite the previous account's persisted state. Transient generation
 * tokens (boot id, connection generation, task generation) are layered on top to
 * fence late async completions that belong to a superseded connection or account.
 *
 * This module is intentionally pure: it computes identity, canonical storage keys,
 * future-schema rejection and the retirement manifest, but performs no I/O. The
 * account lifecycle owns the actual persistence.
 */
import { b64urlEncode, platformCanonicalJson, utf8 } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";

/** Bumped only when the persisted scope layout changes incompatibly. */
export const PLATFORM_SCOPE_SCHEMA_VERSION = 1;

/** Durable platform scope. Persisted once per active account/host/registration/binding. */
export interface PlatformScope {
  schemaVersion: 1;
  accountId: string;
  hostId: string;
  registrationId: string;
  bindingId: string;
}

/**
 * Transient runtime fence layered over a durable scope. `connectionGeneration`
 * and `taskGeneration` are in-memory counters that change whenever a connection
 * or long-lived task is torn down, so a late completion from an older generation
 * is recognisably stale even within the same account.
 */
export interface PlatformRuntimeFence {
  bootId: string;
  connectionGeneration: number;
  taskGeneration: number;
}

export type PlatformScopeParse =
  | { ok: true; scope: PlatformScope }
  | { ok: false; reason: "invalid" | "future-schema" };

const ID_PATTERNS = {
  accountId: /^acc_[A-Za-z0-9_-]{16,}$/,
  hostId: /^h_[0-9a-f]{32}$/,
  registrationId: /^reg_[A-Za-z0-9_-]{16,}$/,
  bindingId: /^b_[0-9a-f]{32}$/,
} as const;

function idValue(value: unknown, field: keyof typeof ID_PATTERNS): string {
  if (typeof value !== "string" || !ID_PATTERNS[field].test(value)) {
    throw new TypeError("invalid platform scope " + field);
  }
  return value;
}

/** Build a validated durable scope from the four identifiers. */
export function createPlatformScope(input: {
  accountId: string;
  hostId: string;
  registrationId: string;
  bindingId: string;
}): PlatformScope {
  return {
    schemaVersion: PLATFORM_SCOPE_SCHEMA_VERSION,
    accountId: idValue(input.accountId, "accountId"),
    hostId: idValue(input.hostId, "hostId"),
    registrationId: idValue(input.registrationId, "registrationId"),
    bindingId: idValue(input.bindingId, "bindingId"),
  };
}

/** Parse a stored scope; a newer schema version is rejected before any write. */
export function parsePlatformScope(value: unknown): PlatformScopeParse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, reason: "invalid" };
  const record = value as Record<string, unknown>;
  const version = record.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) return { ok: false, reason: "invalid" };
  if (version > PLATFORM_SCOPE_SCHEMA_VERSION) return { ok: false, reason: "future-schema" };
  if (version !== PLATFORM_SCOPE_SCHEMA_VERSION) return { ok: false, reason: "invalid" };
  try {
    return {
      ok: true,
      scope: createPlatformScope({
        accountId: idValue(record.accountId, "accountId"),
        hostId: idValue(record.hostId, "hostId"),
        registrationId: idValue(record.registrationId, "registrationId"),
        bindingId: idValue(record.bindingId, "bindingId"),
      }),
    };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

/** Canonical identity string for the durable scope (stable ordering). */
export function platformScopeKey(scope: PlatformScope): string {
  return platformCanonicalJson({
    schemaVersion: scope.schemaVersion,
    accountId: scope.accountId,
    hostId: scope.hostId,
    registrationId: scope.registrationId,
    bindingId: scope.bindingId,
  });
}

/** True only when every durable identifier matches. */
export function platformScopeMatches(a: PlatformScope, b: PlatformScope): boolean {
  return (
    a.accountId === b.accountId &&
    a.hostId === b.hostId &&
    a.registrationId === b.registrationId &&
    a.bindingId === b.bindingId
  );
}

/**
 * True only when a scope *and* the transient generation both belong to the
 * current account/connection. A late request from an older connection (or an
 * older account) must not write into the current scope.
 */
export function platformFenceMatches(
  current: PlatformScope & PlatformRuntimeFence,
  candidate: PlatformScope & PlatformRuntimeFence,
): boolean {
  return (
    platformScopeMatches(current, candidate) &&
    current.bootId === candidate.bootId &&
    current.connectionGeneration === candidate.connectionGeneration &&
    current.taskGeneration === candidate.taskGeneration
  );
}

/**
 * Namespaced storage key for a scope-bound value; keeps accounts fully separated.
 *
 * The canonical scope JSON is ~200 characters for a real account/host/registration/binding tuple
 * (~270 in base64url), which exceeds the native secure store's 200-character key bound
 * (`PlatformSecureStore.validateKey`), so an encoded scope must NOT be embedded verbatim. The
 * variable part is a fixed-size digest of the canonical scope identity: still unique and stable
 * per scope, but bounded (~85 characters including the readable category prefix).
 */
export function platformScopedStorageKey(scope: PlatformScope, category: string): string {
  const digest = b64urlEncode(sha256(utf8(platformScopeKey(scope))));
  return "dsh-mobile.platform." + category + ".v1." + digest;
}

/** The single well-known key holding the persisted active scope record. */
export const PLATFORM_SCOPE_RECORD_KEY = "dsh-mobile.platform.scope.v1";

/**
 * Categories of persisted/transient state that must be retired when switching or
 * logging out of an account (main design §18). Enumerated so the lifecycle can
 * assert every category is cleared before the new account is allowed to install;
 * cleaning only the in-memory store is not sufficient.
 */
export const PLATFORM_RETIREMENT_CATEGORIES = [
  "connection",
  "credentials",
  "binding-host-index",
  "drafts",
  "reading-position",
  "history-cache",
  "in-flight-requests",
  "notifications",
  "action-capability",
] as const;

export type PlatformRetirementCategory = (typeof PLATFORM_RETIREMENT_CATEGORIES)[number];

export interface PlatformRetirementManifest {
  scopeKey: string;
  categories: readonly PlatformRetirementCategory[];
}

/**
 * Build the retirement manifest for a scope being retired. Callers must mark each
 * category retired durably *before* unblocking the next account (item §18 / §19).
 */
export function platformRetirementManifest(scope: PlatformScope): PlatformRetirementManifest {
  return { scopeKey: platformScopeKey(scope), categories: PLATFORM_RETIREMENT_CATEGORIES };
}

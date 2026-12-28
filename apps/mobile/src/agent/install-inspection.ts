import {
  isPlatformBase64url, isPublicPlatformOrigin, parseTrustState, platformCanonicalJson, platformExact, platformInteger, type TrustState,
} from "@dsh-mobile/protocol";
import type { DeviceIdentity } from "../contracts/crypto.ts";
import { parsePlatformSessionRecord, platformLoginStorageKey } from "../contracts/platform-session.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { ACTIVE_KEY, parseActive, type ActiveRecord } from "../access/active.ts";
import { parsePlatformScope, PLATFORM_SCOPE_RECORD_KEY, platformScopeMatches } from "../store/platform-scope.ts";
import {
  fingerprintOfPublicKey, parseRetirementMarker, PLATFORM_RETIREMENT_STORAGE_KEY, PLATFORM_TIME_STORAGE_KEY,
  PLATFORM_TRUST_STORAGE_KEY, safeJson,
} from "./platform-account-wire.ts";
import { platformSha256 } from "./platform-verify.ts";

export const ACCESS_KEY = "cetus.access.v1";
export interface PlatformSource { origin: string; issuer: string }
export interface AccessIndex {
  schema: 1;
  activeId: "managed" | null;
  revision: number;
  profile: { profileId: "managed"; kind: "managed"; displayName: string; createdAt: number; sourceRef: PlatformSource };
  deviceId: string | null;
  initialTrust: TrustState | null;
}

export function isIssuer(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value === value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value);
}

// A previous writer used sorted keys, which may differ from JS enumeration for numeric names.
// Neither serialization can reproduce a duplicate (including an escaped spelling of the same key).
function storedJson(raw: string) {
  const value = safeJson(raw);
  if (JSON.stringify(value) === raw) return value;
  try { return platformCanonicalJson(value) === raw ? value : null; } catch { return null; }
}

function parseIndex(raw: string): AccessIndex | null {
  const value = storedJson(raw);
  if (!platformExact(value, {
    schema: v => v === 1, revision: platformInteger, activeId: v => v === "managed" || v === null,
    deviceId: v => v === null || typeof v === "string" && /^d_[a-f0-9]{32}$/.test(v),
    initialTrust: v => v === null || parseTrustState(v) !== null,
    profile: p => platformExact(p, {
      profileId: v => v === "managed", kind: v => v === "managed", createdAt: platformInteger,
      displayName: v => typeof v === "string" && !!v.trim() && v.length <= 64,
      sourceRef: v => platformExact(v, { origin: isPublicPlatformOrigin, issuer: isIssuer }),
    }),
  })) return null;
  const index = value as AccessIndex;
  if (index.activeId === null) {
    if (index.revision !== 0 || (index.initialTrust !== null && (index.deviceId !== null
      || index.initialTrust.issuer !== index.profile.sourceRef.issuer))) return null;
  } else if (!index.revision || !index.deviceId || index.initialTrust !== null) return null;
  return index;
}

export interface InstallReader {
  inspectInstall(retirementKey: string): Promise<{
    state: "absent" | "managed" | "retiring" | "ambiguous" | "unavailable";
    identity?: DeviceIdentity;
    records?: Record<string, string>;
  }>;
}

type Inspection = ({ state: "managed" | "retiring"; identity?: DeviceIdentity; source: PlatformSource; index: AccessIndex | null; loginOnly?: true }
  | { state: "absent" } | { state: "unavailable" } | { state: "ambiguous" }) & { active?: ActiveRecord };
const ambiguous = { state: "ambiguous" } as const;

function recordKeys(deviceId: string) {
  return [platformLoginStorageKey(deviceId), PLATFORM_TRUST_STORAGE_KEY, PLATFORM_TIME_STORAGE_KEY,
    PLATFORM_SCOPE_RECORD_KEY, PLATFORM_RETIREMENT_STORAGE_KEY, ACCESS_KEY];
}

/** Only a credential bound to this public key, authenticated trust, or our sealed profile can supply the origin. */
async function inspectRecords(identity: DeviceIdentity, records: Record<string, string>): Promise<Inspection> {
  if (!isPlatformBase64url(identity.publicKeyB64url, 32)) return ambiguous;
  const fingerprint = await fingerprintOfPublicKey(identity.publicKeyB64url, platformSha256);
  if (identity.deviceId !== `d_${fingerprint.slice(0, 32)}`) return ambiguous;
  const keys = recordKeys(identity.deviceId);
  if (Object.keys(records).some(key => !keys.includes(key) || typeof records[key] !== "string")) return ambiguous;
  const rawIndex = records[ACCESS_KEY];
  const index = rawIndex === undefined ? null : parseIndex(rawIndex);
  if (rawIndex !== undefined && (!index || index.deviceId !== null && index.deviceId !== identity.deviceId)) return ambiguous;
  let source = index?.profile.sourceRef;
  function matches(value: unknown): boolean {
    if (!value || typeof value !== "object" || !("platformOrigin" in value) || !("platformId" in value)
      || !isPublicPlatformOrigin(value.platformOrigin) || !isIssuer(value.platformId)) return false;
    source ??= { origin: value.platformOrigin, issuer: value.platformId };
    return source.origin === value.platformOrigin && source.issuer === value.platformId;
  }
  const rawLogin = records[platformLoginStorageKey(identity.deviceId)];
  const login = rawLogin === undefined ? null : parsePlatformSessionRecord(storedJson(rawLogin));
  if (login && (!login.ok || login.record.deviceId !== identity.deviceId || login.record.deviceKeyFingerprint !== fingerprint
    || !matches(login.record))) return ambiguous;
  const rawTrust = records[PLATFORM_TRUST_STORAGE_KEY];
  if (rawTrust !== undefined) {
    const saved = storedJson(rawTrust);
    if (!matches(saved) || !platformExact(saved, { platformId: isIssuer, platformOrigin: isPublicPlatformOrigin,
      trust: v => parseTrustState(v)?.issuer === source?.issuer })) return ambiguous;
  }
  if (!source) return ambiguous;
  const rawTime = records[PLATFORM_TIME_STORAGE_KEY];
  if (rawTime !== undefined) {
    const time = storedJson(rawTime);
    if (rawTrust === undefined || !matches(time) || !platformExact(time, {
      schemaVersion: v => v === 1, platformOrigin: isPublicPlatformOrigin, platformId: isIssuer, lastTrustedNow: platformInteger,
      consumedChallengeIds: v => Array.isArray(v) && v.every(x => typeof x === "string"),
    })) return ambiguous;
  }
  const rawMarker = records[PLATFORM_RETIREMENT_STORAGE_KEY];
  const markerValue = rawMarker === undefined ? null : storedJson(rawMarker);
  const marker = parseRetirementMarker(markerValue);
  if (rawMarker !== undefined) {
    if (!marker || !platformExact(markerValue, {
      schemaVersion: v => v === 2, reason: v => v === marker.reason,
      scope: v => platformCanonicalJson(v) === platformCanonicalJson(marker.scope),
      nextAccountId: v => v === null || typeof v === "string" && /^acc_[A-Za-z0-9_-]{16,}$/.test(v),
      nextLoginSessionId: v => v === null || typeof v === "string" && v.length > 0 && v.length <= 128,
    }) || (marker.nextAccountId === null) !== (marker.nextLoginSessionId === null)
      || (marker.reason === "logout" && marker.nextAccountId !== null)) return ambiguous;
    // A host-only switch has no next login. For an account switch require the committed replacement.
    if (marker.nextAccountId !== null) {
      if (!login?.ok || marker.nextAccountId !== login.record.accountId || marker.nextLoginSessionId !== login.record.loginSessionId) return ambiguous;
    } else if (login?.ok && marker.scope && marker.scope.accountId !== login.record.accountId) return ambiguous;
  }
  const rawScope = records[PLATFORM_SCOPE_RECORD_KEY];
  if (rawScope !== undefined) {
    const saved = storedJson(rawScope);
    const parsed = parsePlatformScope(saved);
    if (!parsed.ok || !matches(saved) || platformCanonicalJson(saved) !== platformCanonicalJson({
      ...parsed.scope, platformOrigin: source.origin, platformId: source.issuer,
    }) || (marker ? !marker.scope || !platformScopeMatches(marker.scope, parsed.scope)
      : !login?.ok || parsed.scope.accountId !== login.record.accountId)) return ambiguous;
  }
  return { state: marker ? "retiring" : "managed", identity, source, index,
    ...(!index && rawTrust === undefined ? { loginOnly: true as const } : {}) };
}

/** Never call the creating/repairing storage APIs while classifying an installation. */
export async function inspectInstall(native: InstallReader): Promise<Inspection> {
  try {
    const { state, identity, records: snapshot = {} } = await native.inspectInstall(PLATFORM_RETIREMENT_STORAGE_KEY);
    if (state === "unavailable") return { state };
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return ambiguous;
    const { [ACTIVE_KEY]: raw, ...records } = snapshot;
    let active: ActiveRecord | undefined;
    try { if (raw !== undefined) active = parseActive(raw); } catch { return ambiguous; }
    if (state === "absent" && !identity) {
      if (!Object.keys(records).length) return { state, active };
      // First explicit selection may have been interrupted before the device key was generated.
      const index = records[ACCESS_KEY] && parseIndex(records[ACCESS_KEY]);
      if (index && index.activeId === null && index.deviceId === null && Object.keys(records).length === 1) {
        return { state: "managed", source: index.profile.sourceRef, index, active };
      }
    }
    if (!identity || (state !== "managed" && state !== "retiring")) return ambiguous;
    const result = await inspectRecords(identity, records);
    return result.state === state ? { ...result, active } : ambiguous;
  } catch {
    return { state: "unavailable" };
  }
}

/** Re-read and validate all authorities before the account client can resume retirement or delete anything. */
export async function readAccountSnapshot(identity: DeviceIdentity, store: KeyValueStore, origin: string, issuer: string | null) {
  const rawActive = await store.get(ACTIVE_KEY);
  if (rawActive !== null) {
    const active = parseActive(rawActive);
    if (active.intent || active.activeId !== "managed") throw new Error("inactive platform");
  }
  const records: Record<string, string> = {};
  for (const key of recordKeys(identity.deviceId)) {
    const raw = await store.get(key);
    if (raw !== null) records[key] = raw;
  }
  const result = await inspectRecords(identity, records);
  if (!("source" in result) || result.source.origin !== origin || result.source.issuer !== issuer) throw new Error("invalid install");
  return records;
}

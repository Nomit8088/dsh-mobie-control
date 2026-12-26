/**
 * Platform signing trust: leaf keys, the freshness-only keyset document and the
 * key authorization rule shared by every signed-object verifier (DSH and Bot).
 *
 * - A leaf key's own windows bound what it signs: objects are issued inside
 *   [notBefore, signUntil] and remain verifiable until verifyUntil, which always
 *   covers MAX_LIFETIME + REPLAY_RETENTION + CLOCK_TOLERANCE past signUntil.
 * - The keyset document only says "this key list is recent": it must be
 *   unexpired when used, but never has to cover an object's lifetime.
 * - Removal from the document is retirement; revocation is explicit
 *   (`revokedKeys`).
 *
 * This module has no dependency on platform-sign.ts (which imports it).
 */
import { PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_KEY_PREPUBLISH_MS, PLATFORM_MAX_LIFETIME_MS, PLATFORM_REPLAY_RETENTION_MS,
  isPlatformBase64url, platformExact, platformInteger } from './platform.ts';
import { platformParseData } from './platform-data.ts';
import { b64urlDecode } from './util.ts';

export const TRUST_KEYSET_SCHEMA_VERSION = 2 as const;
/** A keyset document is "fresh" for at most this long after issuance. */
export const PLATFORM_KEYSET_FRESHNESS_MS = 259_200_000; // 72h
/** The issuer re-signs the document at least this often. */
export const PLATFORM_KEYSET_RESIGN_INTERVAL_MS = 3_600_000; // 1h
/** Routine signing period of one leaf key. */
export const PLATFORM_KEY_SIGNING_PERIOD_MS = 1_209_600_000; // 14d
/** Overlap between consecutive leaf keys; also the planner failure repair budget. */
export const PLATFORM_KEY_ROTATION_BUFFER_MS = 259_200_000; // 3d
/** Upper bound accepted on the wire for one key's signing period. */
export const PLATFORM_KEY_MAX_SIGNING_PERIOD_MS = 2_678_400_000; // 31d
/** verifyUntil - signUntil: every object signed in the signing period stays verifiable through retention. */
export const PLATFORM_KEY_VERIFY_GRACE_MS = PLATFORM_MAX_LIFETIME_MS + PLATFORM_REPLAY_RETENTION_MS + PLATFORM_CLOCK_TOLERANCE_MS;
export const TRUST_MAX_KEYS = 64;
export const TRUST_MAX_REVOKED_KEYS = 1_024;

export const TRUST_DOMAIN_PURPOSES = {
  dsh: ['business-lease', 'host-policy', 'login-revocation', 'platform-time', 'session-share-receipt', 'bot-dsh-lease', 'bot-dsh-config-lease', 'skill-release', 'host-skill-delivery', 'host-environment-config', 'host-environment-setup', 'bot-task-directory', 'bot-task-lease'],
  bot: ['bot-lease', 'bot-policy', 'bot-login-revocation', 'bot-personal-command', 'bot-skill-delivery', 'bot-upgrade-intent'],
} as const;
export type TrustDomain = keyof typeof TRUST_DOMAIN_PURPOSES;
export const TRUST_DOMAINS = Object.keys(TRUST_DOMAIN_PURPOSES) as TrustDomain[];
export type TrustObjectPurpose = typeof TRUST_DOMAIN_PURPOSES[TrustDomain][number];
/** Restrictions may reference a past revocation instant; they never extend authority. */
const BACKDATED_PURPOSES: readonly string[] = ['login-revocation', 'bot-login-revocation'];

export function trustDomainOf(purpose: string): TrustDomain | null {
  for (const domain of TRUST_DOMAINS) if ((TRUST_DOMAIN_PURPOSES[domain] as readonly string[]).includes(purpose)) return domain;
  return null;
}

export interface TrustRoot { kid: string; publicKey: string }
/**
 * `algorithm`, `domain` and `purposes` are open strings on the wire so a newer
 * issuer can add keys that older consumers simply never select.
 */
export interface TrustKey {
  kid: string; algorithm: string; publicKey: string; domain: string; purposes: string[];
  notBefore: number; signUntil: number; verifyUntil: number;
}
export interface TrustKeyset {
  schemaVersion: typeof TRUST_KEYSET_SCHEMA_VERSION; issuer: string; version: number; issuedAt: number; expiresAt: number;
  root: TrustRoot; keys: TrustKey[]; revokedKeys: string[];
}

// --- SHA-256 (sync, dependency-free; only used for 32-byte key fingerprints) ---
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
export function trustSha256Hex(data: Uint8Array): string {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const length = data.length, padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
  padded.set(data); padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000)); view.setUint32(padded.length - 4, (length << 3) >>> 0);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as number[];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e! >>> 6) | (e! << 26)) ^ ((e! >>> 11) | (e! << 21)) ^ ((e! >>> 25) | (e! << 7));
      const t1 = (hh! + S1 + ((e! & f!) ^ (~e! & g!)) + K[i]! + w[i]!) >>> 0;
      const S0 = ((a! >>> 2) | (a! << 30)) ^ ((a! >>> 13) | (a! << 19)) ^ ((a! >>> 22) | (a! << 10));
      const t2 = (S0 + ((a! & b!) ^ (a! & c!) ^ (b! & c!))) >>> 0;
      hh = g; g = f; f = e; e = (d! + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a!) >>> 0; h[1] = (h[1]! + b!) >>> 0; h[2] = (h[2]! + c!) >>> 0; h[3] = (h[3]! + d!) >>> 0;
    h[4] = (h[4]! + e!) >>> 0; h[5] = (h[5]! + f!) >>> 0; h[6] = (h[6]! + g!) >>> 0; h[7] = (h[7]! + hh!) >>> 0;
  }
  return Array.from(h, x => x.toString(16).padStart(8, '0')).join('');
}
/** kid = lowercase hex SHA-256 of the raw 32-byte Ed25519 public key (same as the Gateway's historical kid). */
export function trustKeyFingerprint(publicKey: string): string {
  return trustSha256Hex(b64urlDecode(publicKey));
}

// --- wire parsing ---
type Check = (value: unknown) => boolean;
const text: Check = v => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const positive: Check = v => platformInteger(v) && (v as number) > 0;
const uniqueTextArray = (max: number): Check => v => {
  if (!Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype || v.length > max || Reflect.ownKeys(v).length !== v.length + 1) return false;
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const d = Object.getOwnPropertyDescriptor(v, String(i));
    if (!d || !Object.hasOwn(d, 'value') || !d.enumerable || !text(d.value) || seen.has(d.value as string)) return false;
    seen.add(d.value as string);
  }
  return true;
};
const keyArray: Check = v => {
  if (!Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype || v.length > TRUST_MAX_KEYS || Reflect.ownKeys(v).length !== v.length + 1) return false;
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const d = Object.getOwnPropertyDescriptor(v, String(i));
    if (!d || !Object.hasOwn(d, 'value') || !d.enumerable || !trustKeyCheck(d.value) || seen.has((d.value as TrustKey).kid)) return false;
    seen.add((d.value as TrustKey).kid);
  }
  return true;
};
const ed25519Identity = (kid: unknown, publicKey: unknown) => isPlatformBase64url(publicKey, 32) && typeof kid === 'string'
  && /^[0-9a-f]{64}$/.test(kid) && trustKeyFingerprint(publicKey) === kid;
export const trustRootCheck: Check = v => platformExact(v, { kid: text, publicKey: text })
  && ed25519Identity((v as TrustRoot).kid, (v as TrustRoot).publicKey);
const trustKeyCheck: Check = v => {
  if (!platformExact(v, { kid: text, algorithm: text, publicKey: text, domain: text, purposes: uniqueTextArray(16),
    notBefore: platformInteger, signUntil: platformInteger, verifyUntil: platformInteger })) return false;
  const k = v as TrustKey;
  if (k.purposes.length === 0 || k.signUntil <= k.notBefore || k.signUntil - k.notBefore > PLATFORM_KEY_MAX_SIGNING_PERIOD_MS
    || !Number.isSafeInteger(k.signUntil + PLATFORM_KEY_VERIFY_GRACE_MS) || k.verifyUntil < k.signUntil + PLATFORM_KEY_VERIFY_GRACE_MS) return false;
  // Unknown algorithms are carried but never selected; Ed25519 identities must be self-certifying.
  return k.algorithm !== 'Ed25519' || ed25519Identity(k.kid, k.publicKey);
};
const trustKeysetCheck: Check = v => {
  if (!platformExact(v, { schemaVersion: x => x === TRUST_KEYSET_SCHEMA_VERSION, issuer: text, version: positive,
    issuedAt: platformInteger, expiresAt: platformInteger, root: trustRootCheck, keys: keyArray,
    revokedKeys: uniqueTextArray(TRUST_MAX_REVOKED_KEYS) })) return false;
  const ks = v as TrustKeyset;
  return ks.expiresAt > ks.issuedAt && ks.expiresAt - ks.issuedAt <= PLATFORM_KEYSET_FRESHNESS_MS
    && ks.keys.every(k => k.kid !== ks.root.kid);
};
export const parseTrustKey = (v: unknown) => platformParseData<TrustKey>(v, trustKeyCheck);
export const parseTrustRoot = (v: unknown) => platformParseData<TrustRoot>(v, trustRootCheck);
export const parseTrustKeyset = (v: unknown) => platformParseData<TrustKeyset>(v, trustKeysetCheck);

// --- schedule ---
export interface TrustKeyWindows { notBefore: number; signUntil: number; verifyUntil: number }
export function trustKeyWindows(notBefore: number, signingPeriodMs = PLATFORM_KEY_SIGNING_PERIOD_MS): TrustKeyWindows {
  const signUntil = notBefore + signingPeriodMs, verifyUntil = signUntil + PLATFORM_KEY_VERIFY_GRACE_MS;
  if (!platformInteger(notBefore) || !positive(signingPeriodMs) || signingPeriodMs > PLATFORM_KEY_MAX_SIGNING_PERIOD_MS
    || !Number.isSafeInteger(verifyUntil)) throw new TypeError('Invalid trust key window');
  return { notBefore, signUntil, verifyUntil };
}

// --- authorization ---
export interface TrustTime { now: number; lastTrustedNow: number; trusted: boolean }
export type TrustKeyError = 'auth/time-untrusted' | 'trust/stale' | 'auth/unknown-kid' | 'auth/key-revoked' | 'auth/purpose' | 'auth/expired';
export type TrustKeyResult = { ok: true; key: TrustKey } | { ok: false; error: TrustKeyError };
/**
 * The single key rule for every signed object. `lifetime` is the object's own
 * authorization window; the caller still checks it against `now` and verifies
 * the signature with `key.publicKey`.
 */
export function authorizeTrustKey(keyset: TrustKeyset, kid: string, purpose: string,
  lifetime: { issuedAt: number; expiresAt: number }, time: TrustTime): TrustKeyResult {
  if (!time.trusted || !platformInteger(time.now) || !platformInteger(time.lastTrustedNow) || time.now < time.lastTrustedNow) return { ok: false, error: 'auth/time-untrusted' };
  if (keyset.issuedAt > time.now + PLATFORM_CLOCK_TOLERANCE_MS || time.now >= keyset.expiresAt) return { ok: false, error: 'trust/stale' };
  const key = keyset.keys.find(k => k.kid === kid);
  if (!key || key.algorithm !== 'Ed25519') return { ok: false, error: 'auth/unknown-kid' };
  if (keyset.revokedKeys.includes(kid)) return { ok: false, error: 'auth/key-revoked' };
  const domain = trustDomainOf(purpose);
  if (domain === null || key.domain !== domain || !key.purposes.includes(purpose)) return { ok: false, error: 'auth/purpose' };
  if ((!BACKDATED_PURPOSES.includes(purpose) && lifetime.issuedAt < key.notBefore)
    || lifetime.issuedAt > key.signUntil + PLATFORM_CLOCK_TOLERANCE_MS
    || lifetime.expiresAt > key.verifyUntil || time.now >= key.verifyUntil) return { ok: false, error: 'auth/expired' };
  return { ok: true, key };
}

// --- rotation planning (pure; the Gateway executes the actions) ---
export interface TrustPlannerKey {
  kid: string; domain: TrustDomain; publishedAt: number; notBefore: number; signUntil: number; verifyUntil: number; revoked: boolean;
}
export interface TrustPlannerInput {
  now: number; keys: readonly TrustPlannerKey[];
  keysetIssuedAt: number | null; keysetExpiresAt: number | null;
  /** Published key list or revocations differ from the current document. */
  documentStale: boolean;
}
export interface TrustPlannerGenerate { domain: TrustDomain; notBefore: number; signUntil: number; verifyUntil: number }
export type TrustImpactReason = `${TrustDomain}-signing` | 'keyset-freshness';
export interface TrustPlan {
  generate: TrustPlannerGenerate[];
  /** No object signed by these keys can still be valid; drop them from the document. */
  retire: string[];
  resign: boolean;
  impactAt: number; impactReason: TrustImpactReason;
}
export function selectTrustSigningKey<T extends Omit<TrustPlannerKey, 'publishedAt'>>(keys: readonly T[], domain: TrustDomain, now: number): T | null {
  let best: T | null = null;
  for (const k of keys) {
    if (k.domain !== domain || k.revoked || now < k.notBefore || now > k.signUntil) continue;
    if (!best || k.notBefore > best.notBefore) best = k;
  }
  return best;
}
export function planTrustRotation(input: TrustPlannerInput): TrustPlan {
  const { now } = input;
  if (!platformInteger(now)) throw new TypeError('Invalid planner time');
  const generate: TrustPlannerGenerate[] = [];
  let impactAt = Number.MAX_SAFE_INTEGER, impactReason: TrustImpactReason = 'keyset-freshness';
  for (const domain of TRUST_DOMAINS) {
    const usable = input.keys.filter(k => k.domain === domain && !k.revoked && k.signUntil >= now);
    const latest = usable.reduce<TrustPlannerKey | null>((a, k) => (!a || k.signUntil > a.signUntil ? k : a), null);
    const active = selectTrustSigningKey(usable, domain, now);
    // Nothing can sign right now (first start, emergency revocation): impact is immediate.
    const horizon = active === null ? now : latest!.signUntil;
    if (active === null || now >= latest!.signUntil - PLATFORM_KEY_PREPUBLISH_MS - PLATFORM_KEY_ROTATION_BUFFER_MS) {
      // Routine: pre-publish for P. Late: activate no later than the last usable key ends.
      // Nothing active: activate immediately (consumers re-fetch on an unknown kid).
      const notBefore = active === null ? now : Math.max(now, Math.min(now + PLATFORM_KEY_PREPUBLISH_MS, latest!.signUntil));
      generate.push({ domain, ...trustKeyWindows(notBefore) });
    }
    if (horizon < impactAt) { impactAt = horizon; impactReason = `${domain}-signing`; }
  }
  const retire = input.keys.filter(k => now >= k.verifyUntil + PLATFORM_REPLAY_RETENTION_MS).map(k => k.kid);
  const resign = generate.length > 0 || retire.length > 0 || input.documentStale || input.keysetIssuedAt === null
    || now - input.keysetIssuedAt >= PLATFORM_KEYSET_RESIGN_INTERVAL_MS;
  const keysetImpact = input.keysetExpiresAt ?? now;
  if (keysetImpact < impactAt) { impactAt = keysetImpact; impactReason = 'keyset-freshness'; }
  return { generate, retire, resign, impactAt, impactReason };
}
export type TrustHealthLevel = 'green' | 'yellow' | 'red';
export const TRUST_HEALTH_YELLOW_MS = 172_800_000; // 48h
export const TRUST_HEALTH_RED_MS = 86_400_000; // 24h
/**
 * `impactAt` is measured BEFORE executing the plan, so a healthy planner that
 * just generated a successor still reports the successor's horizon on the next run.
 */
export function trustHealth(impactAt: number, now: number, plannerFailing: boolean): TrustHealthLevel {
  const left = impactAt - now;
  if (left < TRUST_HEALTH_RED_MS) return 'red';
  if (plannerFailing || left < TRUST_HEALTH_YELLOW_MS) return 'yellow';
  return 'green';
}

import { b64urlDecode, utf8 } from './util.ts';
import { PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_LIFETIME_MS, PLATFORM_KEY_PREPUBLISH_MS, PLATFORM_REPLAY_RETENTION_MS, isPlatformBase64url, parsePlatformChallenge, parsePlatformKeyset, parsePlatformSigned, platformExact, platformInteger,
  type PlatformChallenge, type PlatformAudience, type PlatformKey, type PlatformKeyset, type PlatformPurpose, type PlatformResult, type PlatformSigned } from './platform.ts';
import { platformDataSnapshot, platformParseData } from './platform-data.ts';

/** Cross-runtime injection: publicKey is Ed25519 raw32, signature raw64; no PKCS8/SPKI ambiguity. */
export type PlatformVerify = (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array) => boolean;
/** Deliberately smaller than JSON/JCS: ASCII member names, integer numbers, no lossy values or hooks. */
export function platformCanonicalJson(value: unknown): string {
  const active = new Set<object>(); let budget = 0;
  function encode(v: unknown, depth: number): string {
    if (++budget > 262_144 || depth > 32) throw new TypeError('Invalid platform canonical value');
    if (v === null || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0)) return JSON.stringify(v);
    if (typeof v === 'string') {
      // Reject lone surrogates rather than allowing runtime-dependent UTF8 replacement.
      for (let i = 0; i < v.length; i++) {
        const c = v.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) { const n = v.charCodeAt(++i); if (!(n >= 0xdc00 && n <= 0xdfff)) throw new TypeError('Invalid platform canonical string'); }
        else if (c >= 0xdc00 && c <= 0xdfff) throw new TypeError('Invalid platform canonical string');
      }
      return JSON.stringify(v);
    }
    if (!v || typeof v !== 'object' || active.has(v)) throw new TypeError('Invalid platform canonical value');
    active.add(v);
    let result: string;
    if (Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Array.prototype || v.length > 10_000
        || Reflect.ownKeys(v).length !== v.length + 1) throw new TypeError('Invalid platform canonical array');
      const parts: string[] = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !Object.hasOwn(d, 'value') || !d.enumerable) throw new TypeError('Invalid platform canonical array');
        parts.push(encode(d.value, depth + 1));
      }
      result = `[${parts.join(',')}]`;
    } else {
      if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw new TypeError('Invalid platform canonical object');
      const keys = Reflect.ownKeys(v);
      if (!keys.every(k => typeof k === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(k) && !['constructor', 'prototype'].includes(k))) throw new TypeError('Invalid platform canonical member');
      result = `{${(keys as string[]).sort().map(k => {
        const d = Object.getOwnPropertyDescriptor(v, k)!;
        if (!Object.hasOwn(d, 'value') || !d.enumerable) throw new TypeError('Invalid platform canonical member');
        return `${JSON.stringify(k)}:${encode(d.value, depth + 1)}`;
      }).join(',')}}`;
    }
    active.delete(v); return result;
  }
  const result = encode(platformDataSnapshot(value), 0);
  if (utf8(result).length > 1_048_576) throw new TypeError('Platform canonical value too large');
  return result;
}
export type PlatformUnsigned = PlatformSigned extends infer S ? S extends PlatformSigned ? Omit<S, 'signature'> : never : never;
/** Exactly UTF8(sorted JSON(envelope without signature)); no newline, BOM or Unicode normalization. */
export function platformSigningBytes(value: PlatformUnsigned | PlatformSigned): Uint8Array {
  const snapshot = platformDataSnapshot(value);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new TypeError('Invalid platform signing envelope');
  // Strip only after validating this same snapshot, including any supplied signature/extension.
  const parsed = parsePlatformSigned(Object.hasOwn(snapshot, 'signature') ? snapshot : { ...snapshot, signature: 'A'.repeat(86) });
  if (!parsed) throw new TypeError('Invalid platform signing envelope');
  const { signature: ignored, ...unsigned } = parsed;
  return utf8(platformCanonicalJson(unsigned));
}
export interface PlatformTime {
  now: number; lastTrustedNow: number; trusted: boolean;
}
export function checkPlatformTime(time: PlatformTime): PlatformResult<number> {
  if (!time.trusted || !platformInteger(time.now) || !platformInteger(time.lastTrustedNow)
    || time.now < time.lastTrustedNow) return { ok: false, error: 'auth/time-untrusted' };
  return { ok: true, value: time.now };
}
export function checkPlatformWindow(issuedAt: number, expiresAt: number, time: PlatformTime): PlatformResult<number> {
  const checked = checkPlatformTime(time); if (!checked.ok) return checked;
  if (!platformInteger(issuedAt) || !platformInteger(expiresAt) || expiresAt <= issuedAt) return { ok: false, error: 'request/invalid' };
  // Tolerance only admits future issuance; it never extends expiry or login absolute lifetime.
  if (issuedAt > time.now + PLATFORM_CLOCK_TOLERANCE_MS || time.now >= expiresAt) return { ok: false, error: 'auth/expired' };
  return checked;
}
export interface PlatformVerifyContext {
  purpose: PlatformPurpose; issuer: string; audience: PlatformAudience; keyset: PlatformKeyset;
  time: PlatformTime; verify: PlatformVerify;
}
export function verifyPlatformSigned(value: unknown, context: PlatformVerifyContext): PlatformResult<PlatformSigned> {
  try {
    const signed = parsePlatformSigned(value); const keyset = parsePlatformKeyset(context.keyset);
    if (!signed || !keyset) return { ok: false, error: 'request/invalid' };
    if (signed.purpose !== context.purpose) return { ok: false, error: 'auth/purpose' };
    if (signed.issuer !== context.issuer || keyset.issuer !== context.issuer) return { ok: false, error: 'auth/issuer' };
    if (platformCanonicalJson(signed.audience) !== platformCanonicalJson(context.audience)) return { ok: false, error: 'auth/audience' };
    const clock = checkPlatformWindow(keyset.issuedAt, keyset.expiresAt, context.time); if (!clock.ok) return clock;
    const key = keyset.keys.find(k => k.kid === signed.kid);
    if (!key) return { ok: false, error: 'auth/unknown-kid' };
    if (!key.purposes.includes(signed.purpose)) return { ok: false, error: 'auth/purpose' };
    if (context.time.now < key.notBefore || context.time.now >= key.expiresAt) return { ok: false, error: 'auth/expired' };
    const lifetime = platformSignedLifetime(signed);
    // A rotation is a signed migration of trust, not an offline authorization under the old keyset.
    if (key.notBefore > lifetime.issuedAt || (signed.purpose !== 'keyset' && (key.expiresAt < lifetime.expiresAt
      || keyset.expiresAt < lifetime.expiresAt))) return { ok: false, error: 'auth/expired' };
    const window = checkPlatformWindow(lifetime.issuedAt, lifetime.expiresAt, context.time); if (!window.ok) return window;
    if ((signed.purpose === 'app-proof' || signed.purpose === 'host-proof')) {
      const window = checkPlatformWindow(signed.payload.challenge.issuedAt, signed.payload.challenge.expiresAt, context.time); if (!window.ok) return window;
    }
    if (signed.purpose === 'keyset' && signed.payload.issuer !== signed.issuer) return { ok: false, error: 'auth/issuer' };
    if (!context.verify(b64urlDecode(key.publicKey), platformSigningBytes(signed), b64urlDecode(signed.signature))) return { ok: false, error: 'auth/invalid' };
    return { ok: true, value: signed };
  } catch { return { ok: false, error: 'auth/invalid' }; }
}
/** Authorization end, not just issuance time. Revocations remain authoritative through retention. */
export function platformSignedLifetime(signed: PlatformSigned): { issuedAt: number; expiresAt: number } {
  if (signed.purpose === 'app-proof' || signed.purpose === 'host-proof') return signed.payload.challenge;
  if (signed.purpose === 'login-revocation') return { issuedAt: signed.payload.revokedAt, expiresAt: signed.payload.retainUntil };
  return signed.payload;
}
/** Signing guard: a retiring key cannot manufacture shortened product leases. */
export function canIssuePlatformLease(key: PlatformKey, keyset: PlatformKeyset, issuedAt: number): boolean {
  const trusted = parsePlatformKeyset(keyset); if (!trusted) return false;
  const candidate = parsePlatformKeyset({ ...trusted, keys: [key] })?.keys[0]; if (!candidate) return false;
  const member = trusted.keys.find(k => k.kid === candidate.kid);
  if (!member || platformCanonicalJson(member) !== platformCanonicalJson(candidate)) return false;
  const expiresAt = issuedAt + PLATFORM_MAX_LIFETIME_MS;
  return platformInteger(issuedAt) && Number.isSafeInteger(expiresAt) && member.purposes.includes('business-lease')
    && issuedAt >= member.notBefore && issuedAt >= trusted.issuedAt && member.expiresAt >= expiresAt && trusted.expiresAt >= expiresAt;
}
/** Persist atomically with issuance/acceptance and retain tombstones after key removal. Never restore lower watermarks. */
export interface PlatformKeyHistory { kid: string; publicKey: string; purposes: PlatformPurpose[]; notBefore: number; expiresAt: number; maxSignedExpiresAt: number }
export interface PlatformTrustState { keyset: PlatformKeyset; keyHistory: PlatformKeyHistory[] }
/** Storage corruption/missing lifetime high-water is not an implicit fresh bootstrap. */
export function parsePlatformTrustState(value: unknown): PlatformTrustState | null {
  return platformParseData<PlatformTrustState>(value, v => {
    if (!platformExact(v, { keyset: k => !!parsePlatformKeyset(k), keyHistory: h => Array.isArray(h) && h.length > 0 && h.length <= 10_000 })) return false;
    const state = v as PlatformTrustState, seen = new Set<string>();
    for (const entry of state.keyHistory) {
      if (!platformExact(entry, { kid: x => typeof x === 'string', publicKey: x => isPlatformBase64url(x, 32), purposes: Array.isArray,
        notBefore: platformInteger, expiresAt: platformInteger, maxSignedExpiresAt: platformInteger }) || seen.has(entry.kid)) return false;
      seen.add(entry.kid);
      if (!parsePlatformKeyset({ ...state.keyset, keys: [{ kid: entry.kid, algorithm: 'Ed25519', publicKey: entry.publicKey, purposes: entry.purposes, notBefore: entry.notBefore, expiresAt: entry.expiresAt }] })) return false;
    }
    return state.keyset.keys.every(key => state.keyHistory.some(h => h.kid === key.kid && h.publicKey === key.publicKey
      && platformCanonicalJson(h.purposes) === platformCanonicalJson(key.purposes) && h.notBefore === key.notBefore && h.expiresAt === key.expiresAt));
  });
}
export function recordPlatformSignedLifetime(state: PlatformTrustState, verifiedOrIssued: PlatformSigned): PlatformTrustState | null {
  const checked = parsePlatformTrustState(state), signed = parsePlatformSigned(verifiedOrIssued); if (!checked || !signed) return null;
  state = checked;
  const key = state.keyHistory.find(k => k.kid === signed.kid);
  if (!key || signed.issuer !== state.keyset.issuer || !key.purposes.includes(signed.purpose)) return null;
  const end = platformSignedLifetime(signed).expiresAt;
  return { keyset: state.keyset, keyHistory: state.keyHistory.map(k => ({ ...k, purposes: [...k.purposes],
    maxSignedExpiresAt: k.kid === signed.kid ? Math.max(k.maxSignedExpiresAt, end) : k.maxSignedExpiresAt })) };
}
export function bootstrapPlatformTrust(value: unknown): PlatformTrustState | null {
  const keyset = parsePlatformKeyset(value); if (!keyset) return null;
  return { keyset, keyHistory: keyset.keys.map(({ kid, publicKey, purposes, notBefore, expiresAt }) => ({ kid, publicKey, purposes: [...purposes],
    notBefore, expiresAt, maxSignedExpiresAt: 0 })) };
}
export function rotatePlatformKeyset(state: PlatformTrustState, signed: unknown, context: Omit<PlatformVerifyContext, 'purpose' | 'keyset'>): PlatformResult<PlatformTrustState> {
  const checked = parsePlatformTrustState(state); if (!checked) return { ok: false, error: 'trust/key-conflict' };
  state = checked;
  const verified = verifyPlatformSigned(signed, { ...context, purpose: 'keyset', keyset: state.keyset });
  if (!verified.ok) return verified;
  if (verified.value.purpose !== 'keyset') return { ok: false, error: 'auth/purpose' };
  const next = verified.value.payload;
  if (next.version <= state.keyset.version || next.issuedAt < state.keyset.issuedAt) return { ok: false, error: 'trust/rollback' };
  // A refreshed keyset cannot cut short any locally observed object. Its publisher
  // must enforce this against the GLOBAL issued-object ledger for all consumers.
  if (state.keyHistory.some(k => k.maxSignedExpiresAt > context.time.now && k.maxSignedExpiresAt > next.expiresAt)) return { ok: false, error: 'trust/key-conflict' };
  const history = new Map<string, PlatformKeyHistory>();
  const identity = (k: { publicKey: string; purposes: PlatformPurpose[] }) => platformCanonicalJson({ publicKey: k.publicKey, purposes: k.purposes });
  for (const k of state.keyHistory) {
    if (!isPlatformBase64url(k.publicKey, 32) || !platformInteger(k.notBefore) || !platformInteger(k.expiresAt)
      || !platformInteger(k.maxSignedExpiresAt) || history.has(k.kid)) return { ok: false, error: 'trust/key-conflict' };
    history.set(k.kid, { ...k, purposes: [...k.purposes] });
  }
  for (const k of state.keyset.keys) if (!history.has(k.kid) || identity(history.get(k.kid)!) !== identity(k)) return { ok: false, error: 'trust/key-conflict' };
  for (const old of state.keyset.keys) {
    const replacement = next.keys.find(k => k.kid === old.kid);
    if (replacement && (replacement.notBefore !== old.notBefore || replacement.expiresAt < old.expiresAt)) return { ok: false, error: 'trust/key-conflict' };
    if (!replacement && !canRetirePlatformKey(Math.max(old.expiresAt, history.get(old.kid)!.maxSignedExpiresAt), context.time)) return { ok: false, error: 'trust/key-conflict' };
  }
  for (const k of next.keys) {
    const prior = history.get(k.kid);
    if (prior && (identity(prior) !== identity(k) || prior.notBefore !== k.notBefore || k.expiresAt < prior.expiresAt)) return { ok: false, error: 'trust/key-conflict' };
    if (!history.has(k.kid) && (!Number.isSafeInteger(next.issuedAt + PLATFORM_KEY_PREPUBLISH_MS)
      || k.notBefore < next.issuedAt + PLATFORM_KEY_PREPUBLISH_MS)) return { ok: false, error: 'trust/key-conflict' };
    history.set(k.kid, { kid: k.kid, publicKey: k.publicKey, purposes: [...k.purposes], notBefore: k.notBefore,
      expiresAt: k.expiresAt, maxSignedExpiresAt: prior?.maxSignedExpiresAt ?? 0 });
  }
  const updated = recordPlatformSignedLifetime({ keyset: next, keyHistory: [...history.values()] }, verified.value);
  return updated ? { ok: true, value: updated } : { ok: false, error: 'trust/key-conflict' };
}
/** Schedule checks consume persisted publication/high-water evidence; they never manufacture it. */
export function canActivatePlatformKey(firstPublishedAt: number, notBefore: number, time: PlatformTime): boolean {
  return platformInteger(firstPublishedAt) && platformInteger(notBefore) && checkPlatformTime(time).ok
    && Number.isSafeInteger(firstPublishedAt + PLATFORM_KEY_PREPUBLISH_MS)
    && notBefore >= firstPublishedAt + PLATFORM_KEY_PREPUBLISH_MS && time.now >= notBefore;
}
export function platformKeyRetirementAt(maxSignedExpiresAt: number): number {
  const until = maxSignedExpiresAt + PLATFORM_REPLAY_RETENTION_MS;
  if (!platformInteger(maxSignedExpiresAt) || !Number.isSafeInteger(until)) throw new TypeError('Invalid platform key retirement time');
  return until;
}
export function canRetirePlatformKey(maxSignedExpiresAt: number, time: PlatformTime): boolean {
  return checkPlatformTime(time).ok && time.now >= platformKeyRetirementAt(maxSignedExpiresAt);
}
export interface PlatformProofVerifyContext {
  purpose: 'app-proof' | 'host-proof'; issuer: string; audience: PlatformAudience;
  /** Trusted binding/registration key, never taken from the unverified proof. */
  publicKey: string; keyFingerprint: string; challenge: PlatformChallenge;
  consumedChallengeIds: readonly string[]; time: PlatformTime; verify: PlatformVerify;
}
/** Verifies an identity proof independently of the platform authority signing keyset. */
export function verifyPlatformProof(value: unknown, context: PlatformProofVerifyContext): PlatformResult<PlatformSigned<'app-proof' | 'host-proof'>> {
  const challenge = parsePlatformChallenge(context.challenge);
  if (!challenge || !isPlatformBase64url(context.publicKey, 32)) return { ok: false, error: 'request/invalid' };
  const signed = parsePlatformSigned(value);
  if (!signed) return { ok: false, error: 'request/invalid' };
  if (signed.purpose !== context.purpose) return { ok: false, error: 'auth/purpose' };
  if (signed.issuer !== context.issuer) return { ok: false, error: 'auth/issuer' };
  if (platformCanonicalJson(signed.audience) !== platformCanonicalJson(context.audience)) return { ok: false, error: 'auth/audience' };
  if (signed.kid !== context.keyFingerprint) return { ok: false, error: 'auth/unknown-kid' };
  const window = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, context.time); if (!window.ok) return window;
  try {
    if (!context.verify(b64urlDecode(context.publicKey), platformSigningBytes(signed), b64urlDecode(signed.signature))) return { ok: false, error: 'auth/invalid' };
  } catch { return { ok: false, error: 'auth/invalid' }; }
  if (signed.purpose !== 'app-proof' && signed.purpose !== 'host-proof') return { ok: false, error: 'auth/purpose' };
  const hostPurpose = ['host-register', 'host-control', 'host-control-ack', 'session-share'].includes(signed.payload.challenge.purpose);
  if ((signed.purpose === 'app-proof' && hostPurpose) || (signed.purpose === 'host-proof' && !hostPurpose && signed.payload.challenge.purpose !== 'business-handshake')) return { ok: false, error: 'auth/purpose' };
  if (signed.payload.keyFingerprint !== context.keyFingerprint || platformCanonicalJson(signed.payload.challenge) !== platformCanonicalJson(challenge)) return { ok: false, error: 'auth/invalid' };
  if (context.consumedChallengeIds.includes(challenge.challengeId)) return { ok: false, error: 'auth/replay' };
  return { ok: true, value: signed };
}



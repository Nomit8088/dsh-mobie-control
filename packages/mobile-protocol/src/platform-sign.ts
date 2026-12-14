import { b64urlDecode, utf8 } from './util.ts';
import { PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_SIGNED_BYTES, isPlatformBase64url, parsePlatformChallenge, parsePlatformSigned, platformInteger,
  type PlatformChallenge, type PlatformAudience, type PlatformPurpose, type PlatformResult, type PlatformSigned } from './platform.ts';
import { platformDataSnapshot } from './platform-data.ts';
import { authorizeTrustKey, parseTrustKeyset, type TrustKeyset } from './trust-keys.ts';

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
  if (utf8(result).length > PLATFORM_MAX_SIGNED_BYTES) throw new TypeError('Platform canonical value too large');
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
  purpose: PlatformPurpose; issuer: string; audience: PlatformAudience;
  /** Effective trusted keyset (see `trustEffectiveKeyset`). */
  keyset: TrustKeyset;
  time: PlatformTime; verify: PlatformVerify;
}
export function verifyPlatformSigned(value: unknown, context: PlatformVerifyContext): PlatformResult<PlatformSigned> {
  try {
    const signed = parsePlatformSigned(value); const keyset = parseTrustKeyset(context.keyset);
    if (!signed || !keyset) return { ok: false, error: 'request/invalid' };
    if (signed.purpose !== context.purpose) return { ok: false, error: 'auth/purpose' };
    if (signed.issuer !== context.issuer || keyset.issuer !== context.issuer) return { ok: false, error: 'auth/issuer' };
    if (platformCanonicalJson(signed.audience) !== platformCanonicalJson(context.audience)) return { ok: false, error: 'auth/audience' };
    if (signed.purpose === 'app-proof' || signed.purpose === 'host-proof') return { ok: false, error: 'auth/purpose' };
    const lifetime = platformSignedLifetime(signed);
    const authorized = authorizeTrustKey(keyset, signed.kid, signed.purpose, lifetime, context.time);
    if (!authorized.ok) return authorized;
    const window = checkPlatformWindow(lifetime.issuedAt, lifetime.expiresAt, context.time); if (!window.ok) return window;
    if (!context.verify(b64urlDecode(authorized.key.publicKey), platformSigningBytes(signed), b64urlDecode(signed.signature))) return { ok: false, error: 'auth/invalid' };
    return { ok: true, value: signed };
  } catch { return { ok: false, error: 'auth/invalid' }; }
}
/** Authorization end, not just issuance time. Revocations remain authoritative through retention. */
export function platformSignedLifetime(signed: PlatformSigned): { issuedAt: number; expiresAt: number } {
  if (signed.purpose === 'app-proof' || signed.purpose === 'host-proof') return signed.payload.challenge;
  if (signed.purpose === 'login-revocation') return { issuedAt: signed.payload.revokedAt, expiresAt: signed.payload.retainUntil };
  return signed.payload;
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



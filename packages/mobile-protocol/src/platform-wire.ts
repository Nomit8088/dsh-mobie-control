import { PLATFORM_MAX_SIGNED_BYTES, parsePlatformSigned, type PlatformResult, type PlatformSigned } from './platform.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { utf8 } from './util.ts';

/** Canonical wire JSON only. Comparing the original bytes also rejects duplicate JSON members. */
export function parsePlatformCanonicalWire(bytes: Uint8Array): PlatformResult<unknown> {
  if (!(bytes instanceof Uint8Array)) return { ok: false, error: 'request/invalid' };
  if (bytes.byteLength > PLATFORM_MAX_SIGNED_BYTES) return { ok: false, error: 'request/too-large' };
  try {
    // Keep a BOM visible so it cannot be silently consumed. Malformed UTF8 must never become U+FFFD.
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const value: unknown = JSON.parse(source);
    const canonical = utf8(platformCanonicalJson(value));
    if (canonical.length !== bytes.length || canonical.some((b, i) => b !== bytes[i])) return { ok: false, error: 'request/invalid' };
    return { ok: true, value };
  } catch { return { ok: false, error: 'request/invalid' }; }
}
/** Parse only; callers must verify purpose/issuer/audience/signature/time before trusting the result. */
export function parsePlatformSignedWire(bytes: Uint8Array): PlatformResult<PlatformSigned> {
  const decoded = parsePlatformCanonicalWire(bytes);
  if (!decoded.ok) return decoded;
  const signed = parsePlatformSigned(decoded.value);
  return signed ? { ok: true, value: signed } : { ok: false, error: 'request/invalid' };
}

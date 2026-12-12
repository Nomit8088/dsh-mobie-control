import { isPlatformBase64url, isPlatformSessionId, platformExact, platformInteger, PLATFORM_CLOCK_TOLERANCE_MS,
  PLATFORM_MAX_LIFETIME_MS, type PlatformResult } from './platform.ts';
import { platformDataSnapshot, platformParseData } from './platform-data.ts';
import { checkPlatformWindow, platformCanonicalJson, type PlatformTime, type PlatformVerify } from './platform-sign.ts';
import { authorizeTrustKey, parseTrustKeyset, type TrustKeyset } from './trust-keys.ts';
import { b64urlDecode, utf8 } from './util.ts';
import { isSkillDigest, isSkillReport, isSkillResourceId, isSkillTarget, isSkillVersion, type SkillTarget } from './skill-resources.ts';

interface Artifact { releaseId: string; manifestDigest: string; bundleDigest: string; treeDigest: string; bytes: number }
export interface SkillReleaseEvidence extends Artifact { skillId: string; version: string; createdAt: number }
interface Binding { target: SkillTarget; grantEpoch: number; policyRevision: number }
export type SkillDelivery = Binding & {
  deliveryId: string; skillId: string; desiredRevision: number; issuedAt: number; expiresAt: number;
} & ({ action: 'remove' } | ({ action: 'install' | 'rollback' } & Artifact));
export type SkillUnsigned = { schemaVersion: 1; issuer: string; kid: string } & (
  { purpose: 'skill-release'; payload: SkillReleaseEvidence }
  | { purpose: 'host-skill-delivery' | 'bot-skill-delivery'; payload: SkillDelivery });
export type SkillSigned = SkillUnsigned & { signature: string };
export interface SkillVerifyContext { issuer: string; keyset: TrustKeyset; time: PlatformTime; verify: PlatformVerify }

const positive = (x: unknown) => platformInteger(x) && Number(x) > 0;
const skillId = (x: unknown) => isSkillResourceId(x, 'skill');
const artifact = { releaseId: (x: unknown) => isSkillResourceId(x, 'release'), bytes: positive,
  manifestDigest: isSkillDigest, bundleDigest: isSkillDigest, treeDigest: isSkillDigest };
export function isSkillReleaseEvidence(v: unknown): v is SkillReleaseEvidence {
  return platformExact(v, { ...artifact, skillId, version: isSkillVersion, createdAt: platformInteger });
}
export function isSkillDelivery(v: unknown): v is SkillDelivery {
  const base = { skillId, deliveryId: (x: unknown) => isSkillResourceId(x, 'delivery'), target: isSkillTarget,
    grantEpoch: positive, policyRevision: platformInteger, desiredRevision: positive, issuedAt: platformInteger, expiresAt: platformInteger };
  if (!platformExact(v, { ...base, action: x => x === 'remove' })
    && !platformExact(v, { ...base, ...artifact, action: x => x === 'install' || x === 'rollback' })) return false;
  const { issuedAt, expiresAt } = v as SkillDelivery;
  return expiresAt > issuedAt && expiresAt - issuedAt <= PLATFORM_MAX_LIFETIME_MS;
}
export function matchesSkillReport(report: unknown, delivery: SkillDelivery): boolean {
  if (!isSkillReport(report) || !isSkillDelivery(delivery) || report.deliveryId !== delivery.deliveryId
    || report.desiredRevision !== delivery.desiredRevision) return false;
  if (delivery.action === 'remove') return !('releaseId' in report);
  return report.state !== 'removed' && report.releaseId === delivery.releaseId
    && (report.state !== 'applied' || report.observedDigest === delivery.treeDigest);
}
function deliveryPurpose(target: SkillTarget) {
  return target.targetKind === 'host' ? 'host-skill-delivery' : 'bot-skill-delivery';
}
export function parseSkillSigned(value: unknown): SkillSigned | null {
  return platformParseData<SkillSigned>(value, v => platformExact(v, { schemaVersion: x => x === 1, issuer: isPlatformSessionId,
    kid: isSkillDigest, signature: x => isPlatformBase64url(x, 64), purpose: x => typeof x === 'string', payload: x => {
      const { purpose } = v as SkillSigned;
      return purpose === 'skill-release' ? isSkillReleaseEvidence(x) : isSkillDelivery(x) && purpose === deliveryPurpose(x.target);
    } }));
}
export function skillSigningBytes(value: SkillUnsigned | SkillSigned): Uint8Array {
  const snapshot = platformDataSnapshot(value);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new TypeError('Invalid Skill envelope');
  const signed = parseSkillSigned(Object.hasOwn(snapshot, 'signature') ? snapshot : { ...snapshot, signature: 'A'.repeat(86) });
  if (!signed) throw new TypeError('Invalid Skill envelope');
  const { signature, ...unsigned } = signed;
  return utf8(platformCanonicalJson(unsigned));
}
function verify(signed: SkillSigned, ctx: SkillVerifyContext): PlatformResult<true> {
  const keyset = parseTrustKeyset(ctx.keyset);
  if (!keyset || signed.issuer !== ctx.issuer || keyset.issuer !== ctx.issuer) return { ok: false, error: 'auth/issuer' };
  // Release evidence attests an instant. Only a separate, live delivery can authorize installation.
  const lifetime = signed.purpose === 'skill-release'
    ? { issuedAt: signed.payload.createdAt, expiresAt: signed.payload.createdAt } : signed.payload;
  const auth = authorizeTrustKey(keyset, signed.kid, signed.purpose, lifetime, ctx.time);
  if (!auth.ok) return auth;
  if (signed.purpose === 'skill-release') {
    if (signed.payload.createdAt > ctx.time.now + PLATFORM_CLOCK_TOLERANCE_MS) return { ok: false, error: 'auth/expired' };
  } else {
    const window = checkPlatformWindow(lifetime.issuedAt, lifetime.expiresAt, ctx.time);
    if (!window.ok) return window;
  }
  try {
    if (ctx.verify(b64urlDecode(auth.key.publicKey), skillSigningBytes(signed), b64urlDecode(signed.signature))) return { ok: true, value: true };
  } catch { /* Invalid key or signature. */ }
  return { ok: false, error: 'auth/invalid' };
}
export function verifySkillRelease(value: unknown, ctx: SkillVerifyContext): PlatformResult<SkillReleaseEvidence> {
  const signed = parseSkillSigned(value);
  if (!signed || signed.purpose !== 'skill-release') return { ok: false, error: 'auth/purpose' };
  const result = verify(signed, ctx);
  return result.ok ? { ok: true, value: signed.payload } : result;
}
export function verifySkillDelivery(value: unknown, ctx: SkillVerifyContext & Binding): PlatformResult<SkillDelivery> {
  const signed = parseSkillSigned(value);
  if (!signed || signed.purpose === 'skill-release') return { ok: false, error: 'auth/purpose' };
  const payload = signed.payload;
  if (!isSkillTarget(ctx.target) || platformCanonicalJson(payload.target) !== platformCanonicalJson(ctx.target)
    || payload.grantEpoch !== ctx.grantEpoch || payload.policyRevision !== ctx.policyRevision) return { ok: false, error: 'auth/audience' };
  const result = verify(signed, ctx);
  return result.ok ? { ok: true, value: payload } : result;
}

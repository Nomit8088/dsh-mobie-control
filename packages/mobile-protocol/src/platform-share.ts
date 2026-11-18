import { isPlatformBase64url, parsePrincipal, parseSessionAccess, platformInteger, type PlatformResult, type PlatformSigned, type Principal, type SessionAccess } from './platform.ts';
import { platformParseData } from './platform-data.ts';
import { platformCanonicalJson, verifyPlatformSigned, type PlatformVerifyContext } from './platform-sign.ts';
import { utf8 } from './util.ts';

export interface SessionShareIntent { operationId: string; hostId: string; sessionId: string; ownerAccountId: string; sharedWithAccountIds: string[]; expectedAclRevision: number; nonce: string }
export interface SessionShareRecord {
  intent: SessionShareIntent; receipt: PlatformSigned<'session-share-receipt'>;
  status: 'unknown' | 'applied' | 'failed'; resultAcl: SessionAccess | null;
}
/** One canonical target-list representation for every runtime: distinct account IDs sorted by ASCII. */
export function platformShareTargetBytes(accountIds: readonly string[]): Uint8Array {
  const snapshot = platformParseData<string[]>(accountIds, x => Array.isArray(x) && x.length <= 1000
    && x.every(v => typeof v === 'string' && v.startsWith('acc_') && isPlatformBase64url(v.slice(4), 16)));
  if (!snapshot) throw new TypeError('Invalid share targets');
  return utf8(platformCanonicalJson([...new Set(snapshot)].sort()));
}
export interface SessionShareContext {
  /** Caller already checked authenticated query permission, including for retry-result retrieval. */
  queryAuthorized: boolean; principal: Principal; intent: SessionShareIntent; existing: SessionShareRecord | null;
  currentAcl: SessionAccess; consumedNonces: readonly string[]; verification: Omit<PlatformVerifyContext, 'purpose' | 'audience'>;
  sha256: (bytes: Uint8Array) => string;
}
export type SessionShareDecision = { kind: 'reuse-result' | 'reconcile-original'; record: SessionShareRecord }
  | { kind: 'commit-share'; expectedAclRevision: number; consumeNonce: string; nextAcl: SessionAccess; record: SessionShareRecord };
/** No ACL effect here. The complete new result and global issuer+nonce consumption require one durable transaction. */
export function decideSessionShareReceipt(value: unknown, context: SessionShareContext): PlatformResult<SessionShareDecision> {
  try {
    if (!context.queryAuthorized) return { ok: false, error: 'permission/denied' };
    const principal = parsePrincipal(context.principal), acl = parseSessionAccess(context.currentAcl);
    const intent = platformParseData<SessionShareIntent>(context.intent, x => {
      const v = x as SessionShareIntent;
      if (!v || Object.keys(v).sort().join(',') !== 'expectedAclRevision,hostId,nonce,operationId,ownerAccountId,sessionId,sharedWithAccountIds') return false;
      return typeof v.operationId === 'string' && v.operationId.startsWith('bop_') && isPlatformBase64url(v.operationId.slice(4), 16) && isPlatformBase64url(v.nonce, 32)
        && platformInteger(v.expectedAclRevision) && v.expectedAclRevision > 0
        && !!parseSessionAccess({ schemaVersion: 1, hostId: v.hostId, sessionId: v.sessionId, ownerAccountId: v.ownerAccountId,
          visibility: 'shared', sharedWithAccountIds: JSON.parse(new TextDecoder().decode(platformShareTargetBytes(v.sharedWithAccountIds))), aclRevision: v.expectedAclRevision });
    });
    if (!principal || !acl || !intent) return { ok: false, error: 'request/invalid' };
    if (principal.hostId !== intent.hostId || principal.accountId !== intent.ownerAccountId
      || acl.hostId !== intent.hostId || acl.sessionId !== intent.sessionId) return { ok: false, error: 'permission/denied' };
    const normalized = { ...intent, sharedWithAccountIds: JSON.parse(new TextDecoder().decode(platformShareTargetBytes(intent.sharedWithAccountIds))) as string[] };
    // Dedup precedes expiry and fresh ACL CAS. Reusing an ID never submits a second effect, even after expiry.
    if (context.existing) {
      const original = context.existing;
      if (platformCanonicalJson(original.intent) !== platformCanonicalJson(normalized)
        || platformCanonicalJson(original.receipt) !== platformCanonicalJson(value)) return { ok: false, error: 'operation/conflict' };
      return { ok: true, value: { kind: original.status === 'unknown' ? 'reconcile-original' : 'reuse-result', record: original } };
    }
    const verified = verifyPlatformSigned(value, { ...context.verification, purpose: 'session-share-receipt', audience: { kind: 'host', hostId: intent.hostId } });
    if (!verified.ok) return verified;
    if (verified.value.purpose !== 'session-share-receipt') return { ok: false, error: 'auth/purpose' };
    const receipt = verified.value, p = receipt.payload;
    if (p.operationId !== intent.operationId || p.hostId !== intent.hostId || p.sessionId !== intent.sessionId || p.ownerAccountId !== intent.ownerAccountId
      || p.expectedAclRevision !== intent.expectedAclRevision || p.nonce !== intent.nonce
      || p.sharedWithDigest !== context.sha256(platformShareTargetBytes(normalized.sharedWithAccountIds))) return { ok: false, error: 'auth/invalid' };
    const consumeNonce = `${receipt.issuer}:${p.nonce}`;
    if (context.consumedNonces.includes(consumeNonce)) return { ok: false, error: 'auth/replay' };
    if (acl.ownerAccountId !== intent.ownerAccountId) return { ok: false, error: 'permission/denied' };
    if (acl.aclRevision !== intent.expectedAclRevision || !Number.isSafeInteger(acl.aclRevision + 1)) return { ok: false, error: 'revision/conflict' };
    const nextAcl: SessionAccess = { ...acl, visibility: normalized.sharedWithAccountIds.length ? 'shared' : 'private', sharedWithAccountIds: normalized.sharedWithAccountIds, aclRevision: acl.aclRevision + 1 };
    return { ok: true, value: { kind: 'commit-share', expectedAclRevision: acl.aclRevision, consumeNonce, nextAcl,
      record: { intent: normalized, receipt, status: 'applied', resultAcl: nextAcl } } };
  } catch { return { ok: false, error: 'request/invalid' }; }
}
/** CAS callback must atomically check absent operation + unused issuer/nonce + ACL revision/owner and persist all three. */
export function consumeSessionShareReceipt(value: unknown, context: SessionShareContext,
  commitCompareAndSwap: (proposal: Extract<SessionShareDecision, { kind: 'commit-share' }>) => boolean): PlatformResult<SessionShareDecision> {
  const decision = decideSessionShareReceipt(value, context);
  if (!decision.ok || decision.value.kind !== 'commit-share') return decision;
  return commitCompareAndSwap(decision.value) ? decision : { ok: false, error: 'revision/conflict' };
}

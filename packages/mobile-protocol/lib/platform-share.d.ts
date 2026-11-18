import { type PlatformResult, type PlatformSigned, type Principal, type SessionAccess } from './platform.ts';
import { type PlatformVerifyContext } from './platform-sign.ts';
export interface SessionShareIntent {
    operationId: string;
    hostId: string;
    sessionId: string;
    ownerAccountId: string;
    sharedWithAccountIds: string[];
    expectedAclRevision: number;
    nonce: string;
}
export interface SessionShareRecord {
    intent: SessionShareIntent;
    receipt: PlatformSigned<'session-share-receipt'>;
    status: 'unknown' | 'applied' | 'failed';
    resultAcl: SessionAccess | null;
}
/** One canonical target-list representation for every runtime: distinct account IDs sorted by ASCII. */
export declare function platformShareTargetBytes(accountIds: readonly string[]): Uint8Array;
export interface SessionShareContext {
    /** Caller already checked authenticated query permission, including for retry-result retrieval. */
    queryAuthorized: boolean;
    principal: Principal;
    intent: SessionShareIntent;
    existing: SessionShareRecord | null;
    currentAcl: SessionAccess;
    consumedNonces: readonly string[];
    verification: Omit<PlatformVerifyContext, 'purpose' | 'audience'>;
    sha256: (bytes: Uint8Array) => string;
}
export type SessionShareDecision = {
    kind: 'reuse-result' | 'reconcile-original';
    record: SessionShareRecord;
} | {
    kind: 'commit-share';
    expectedAclRevision: number;
    consumeNonce: string;
    nextAcl: SessionAccess;
    record: SessionShareRecord;
};
/** No ACL effect here. The complete new result and global issuer+nonce consumption require one durable transaction. */
export declare function decideSessionShareReceipt(value: unknown, context: SessionShareContext): PlatformResult<SessionShareDecision>;
/** CAS callback must atomically check absent operation + unused issuer/nonce + ACL revision/owner and persist all three. */
export declare function consumeSessionShareReceipt(value: unknown, context: SessionShareContext, commitCompareAndSwap: (proposal: Extract<SessionShareDecision, {
    kind: 'commit-share';
}>) => boolean): PlatformResult<SessionShareDecision>;

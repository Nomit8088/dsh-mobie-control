import { type BusinessLease, type BusinessOperation, type ControlOperation, type HostPolicySnapshot, type LoginRevocation, type PlatformAuthEpoch, type PlatformChallenge, type PlatformResult, type Principal, type SessionAccess } from './platform.ts';
import { type PlatformTime } from './platform-sign.ts';
export declare function platformEpochsEqual(a: PlatformAuthEpoch, b: PlatformAuthEpoch): boolean;
export declare function platformLeaseExpiresAt(issuedAt: number, loginAbsoluteExpiresAt: number): number;
export declare function platformRevocationRetainUntil(maxIssuedLeaseExpiresAt: number, revokedAt: number): number;
/** Exact host+login match. Never key revocation by account/device/registration. */
export declare function platformLoginIsRevoked(revocations: readonly LoginRevocation[], hostId: string, loginSessionId: string): boolean;
export declare function canPrunePlatformRevocation(revocation: LoginRevocation, time: PlatformTime): boolean;
export interface PlatformChallengeCheck {
    expected: PlatformChallenge;
    received: unknown;
    time: PlatformTime;
    consumedChallengeIds: readonly string[];
}
/** Caller must atomically consume challengeId after proof verification, before admitting any work. */
export declare function checkPlatformChallenge(input: PlatformChallengeCheck): PlatformResult<PlatformChallenge>;
export interface PlatformHandshakeInput {
    /** Must be successfully signature-verified by the caller, never plain RPC data. */
    lease: BusinessLease;
    policy: HostPolicySnapshot;
    proofChallenge: PlatformChallenge;
    /** These are verifier results, not booleans read from the wire. */
    leaseSignatureVerified: boolean;
    policySignatureVerified: boolean;
    proofVerifiedAndConsumed: boolean;
    bindingId: string;
    boundDeviceId: string;
    boundDeviceKeyFingerprint: string;
    time: PlatformTime;
}
/** Admission gate: call before business welcome, list, subscribe, attachment reads or mutation. */
export declare function decidePlatformHandshake(input: PlatformHandshakeInput): PlatformResult<Principal>;
/** Same operation ID binds the immutable request. Status/revision/time changes are responses. */
export declare function decideControlOperation(existing: ControlOperation | null, incoming: ControlOperation): 'submit' | 'reuse' | 'conflict';
/** Deduplication precedes new-operation CAS, after the caller has checked query permission. */
export declare function decideControlAdmission(existing: ControlOperation | null, incoming: ControlOperation, currentRevision: number): PlatformResult<'submit' | 'reuse'>;
export declare function decideControlRecovery(operation: ControlOperation): 'reconcile-original' | 'observe' | 'terminal';
export declare function isRestrictiveControl(operation: ControlOperation): boolean;
/** A blocked/unknown mode target never enters the effective snapshot. A later restrictive op can proceed. */
export declare function decidePolicyAdvance(current: HostPolicySnapshot, operation: ControlOperation): PlatformResult<{
    policyRevision: number;
    mode: HostPolicySnapshot['mode'];
    exclusiveOwnerAccountId: string | null;
    applyRestriction: boolean;
}>;
/** No host call here: the caller must commit intent and acquire a single dispatcher claim first. */
export declare function decideBusinessAdmission(existing: BusinessOperation | null, incoming: BusinessOperation): 'persist-intent' | 'reuse' | 'conflict';
export type PlatformCreationEvidence = {
    kind: 'none';
} | {
    kind: 'host-record';
    operationId: string;
    hostId: string;
    sessionId: string;
    creatorAccountId: string;
};
/** Host records must be trustworthy, operation-bound results. List differences/empty content are not evidence. */
export declare function decideBusinessRecovery(operation: BusinessOperation, evidence: PlatformCreationEvidence, existingAcl: SessionAccess | null): 'reconcile-original' | 'terminal' | 'publish-committed' | 'assign-new-private' | 'preserve-acl' | 'quarantine';
export declare function decideSessionOwnerAssignment(existing: SessionAccess, ownerAccountId: string, candidateState: 'unclaimed' | 'reserved' | 'unknown'): 'assign-unowned' | 'reuse' | 'conflict';
export declare const PLATFORM_REQUIRED_CAPABILITIES: readonly ["account/context/v2", "platform/lease/v1", "session/access/v1"];
/** Invoke before replacing a binding's live connection or publishing any business data. */
export declare function decidePlatformNegotiation(capabilities: readonly string[], authorizationSchemaVersion: number): PlatformResult<true>;
export declare function decideControlWhileModeUnsettled(operation: ControlOperation, pendingMode: ControlOperation | null): PlatformResult<true>;
/** Revision equality is reconciliation only if the complete canonical snapshot agrees. */
export declare function decidePlatformPolicyInstall(current: HostPolicySnapshot, next: HostPolicySnapshot, time: PlatformTime): PlatformResult<'reuse' | 'install'>;

import { PLATFORM_REPLAY_RETENTION_MS, PLATFORM_MAX_LIFETIME_MS, parseBusinessLease, parseHostPolicySnapshot, parsePlatformChallenge,
  parsePrincipal, parseSessionAccess, type BusinessLease, type BusinessOperation, type ControlOperation, type HostPolicySnapshot,
  type LoginRevocation, type PlatformAuthEpoch, type PlatformChallenge, type PlatformResult, type Principal, type SessionAccess } from './platform.ts';
import { checkPlatformTime, checkPlatformWindow, platformCanonicalJson, type PlatformTime } from './platform-sign.ts';
import { CAP_PLATFORM_SESSION_ACCESS } from './platform-session-access.ts';

export function platformEpochsEqual(a: PlatformAuthEpoch, b: PlatformAuthEpoch): boolean {
  return a.account === b.account && a.host === b.host && a.registration === b.registration
    && a.membership === b.membership && a.grant === b.grant;
}
export function platformLeaseExpiresAt(issuedAt: number, loginAbsoluteExpiresAt: number): number {
  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(loginAbsoluteExpiresAt) || issuedAt < 0 || loginAbsoluteExpiresAt <= issuedAt
    || !Number.isSafeInteger(issuedAt + PLATFORM_MAX_LIFETIME_MS)) throw new TypeError('Invalid platform lease lifetime');
  return Math.min(issuedAt + PLATFORM_MAX_LIFETIME_MS, loginAbsoluteExpiresAt);
}
export function platformRevocationRetainUntil(maxIssuedLeaseExpiresAt: number, revokedAt: number): number {
  const until = Math.max(maxIssuedLeaseExpiresAt, revokedAt) + PLATFORM_REPLAY_RETENTION_MS;
  if (!Number.isSafeInteger(maxIssuedLeaseExpiresAt) || maxIssuedLeaseExpiresAt < 0 || !Number.isSafeInteger(revokedAt) || revokedAt < 0 || !Number.isSafeInteger(until)) throw new TypeError('Invalid platform revocation lifetime');
  return until;
}
/** Exact host+login match. Never key revocation by account/device/registration. */
export function platformLoginIsRevoked(revocations: readonly LoginRevocation[], hostId: string, loginSessionId: string): boolean {
  return revocations.some(r => r.hostId === hostId && r.loginSessionId === loginSessionId);
}
export function canPrunePlatformRevocation(revocation: LoginRevocation, time: PlatformTime): boolean {
  return checkPlatformTime(time).ok && time.now >= revocation.retainUntil
    && revocation.retainUntil >= platformRevocationRetainUntil(revocation.maxIssuedLeaseExpiresAt, revocation.revokedAt);
}
export interface PlatformChallengeCheck {
  expected: PlatformChallenge; received: unknown; time: PlatformTime; consumedChallengeIds: readonly string[];
}
/** Caller must atomically consume challengeId after proof verification, before admitting any work. */
export function checkPlatformChallenge(input: PlatformChallengeCheck): PlatformResult<PlatformChallenge> {
  const expected = parsePlatformChallenge(input.expected), received = parsePlatformChallenge(input.received);
  if (!expected || !received) return { ok: false, error: 'request/invalid' };
  if (received.purpose !== expected.purpose) return { ok: false, error: 'auth/purpose' };
  if (received.issuer !== expected.issuer) return { ok: false, error: 'auth/issuer' };
  if (platformCanonicalJson(received.audience) !== platformCanonicalJson(expected.audience)) return { ok: false, error: 'auth/audience' };
  if (input.consumedChallengeIds.includes(received.challengeId)) return { ok: false, error: 'auth/replay' };
  if (platformCanonicalJson(expected) !== platformCanonicalJson(received)) return { ok: false, error: 'auth/invalid' };
  const window = checkPlatformWindow(received.issuedAt, received.expiresAt, input.time); if (!window.ok) return window;
  return { ok: true, value: received };
}
export interface PlatformHandshakeInput {
  /** Must be successfully signature-verified by the caller, never plain RPC data. */
  lease: BusinessLease; policy: HostPolicySnapshot; proofChallenge: PlatformChallenge;
  /** These are verifier results, not booleans read from the wire. */
  leaseSignatureVerified: boolean; policySignatureVerified: boolean; proofVerifiedAndConsumed: boolean;
  bindingId: string; boundDeviceId: string; boundDeviceKeyFingerprint: string; time: PlatformTime;
}
/** Admission gate: call before business welcome, list, subscribe, attachment reads or mutation. */
export function decidePlatformHandshake(input: PlatformHandshakeInput): PlatformResult<Principal> {
  const lease = parseBusinessLease(input.lease), policy = parseHostPolicySnapshot(input.policy), challenge = parsePlatformChallenge(input.proofChallenge);
  if (!lease || !policy || !challenge) return { ok: false, error: 'request/invalid' };
  if (!input.leaseSignatureVerified || !input.policySignatureVerified || !input.proofVerifiedAndConsumed) return { ok: false, error: 'auth/invalid' };
  const leaseWindow = checkPlatformWindow(lease.issuedAt, lease.expiresAt, input.time); if (!leaseWindow.ok) return leaseWindow;
  const policyWindow = checkPlatformWindow(policy.issuedAt, policy.expiresAt, input.time); if (!policyWindow.ok) return policyWindow;
  const proofWindow = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, input.time); if (!proofWindow.ok) return proofWindow;
  if (lease.hostId !== policy.hostId || lease.deviceId !== input.boundDeviceId || lease.deviceKeyFingerprint !== input.boundDeviceKeyFingerprint
    || challenge.purpose !== 'business-handshake' || challenge.leaseId !== lease.leaseId || challenge.loginSessionId !== lease.loginSessionId
    || challenge.bindingId !== input.bindingId || platformCanonicalJson(challenge.subject) !== platformCanonicalJson({ accountId: lease.accountId,
      hostId: lease.hostId, registrationId: lease.registrationId, deviceId: lease.deviceId })
    || challenge.audience.kind !== 'host' || challenge.audience.hostId !== lease.hostId) return { ok: false, error: 'auth/invalid' };
  if (policy.policyRevision < lease.policyRevision) return { ok: false, error: 'revision/conflict' };
  if (policy.hostStatus !== 'enabled' || policy.hostApproval !== 'approved' || policy.hostEpoch !== lease.authEpoch.host
    || (policy.mode === 'exclusive' && policy.exclusiveOwnerAccountId !== lease.accountId)) return { ok: false, error: 'permission/denied' };
  if (platformLoginIsRevoked(policy.revokedLoginSessions, lease.hostId, lease.loginSessionId)) return { ok: false, error: 'auth/invalid' };
  const matches = (s: { accountId: string; registrationId: string; deviceId: string }) => s.accountId === lease.accountId
    && s.registrationId === lease.registrationId && s.deviceId === lease.deviceId;
  const member = policy.members.find(m => m.accountId === lease.accountId);
  const grant = policy.phoneGrants.find(matches), epochs = policy.subjectEpochs.find(matches);
  if (!member || member.status !== 'enabled' || !grant || grant.status !== 'enabled' || !epochs
    || epochs.accountStatus !== 'active' || epochs.registrationStatus !== 'enabled' || epochs.registrationApproval !== 'approved'
    || member.membershipEpoch !== lease.authEpoch.membership || grant.grantEpoch !== lease.authEpoch.grant
    || !platformEpochsEqual(epochs.authEpoch, lease.authEpoch)) return { ok: false, error: 'permission/denied' };
  const principal = parsePrincipal({ schemaVersion: 1, accountId: lease.accountId, hostId: lease.hostId, registrationId: lease.registrationId,
    deviceId: lease.deviceId, loginSessionId: lease.loginSessionId, leaseId: lease.leaseId, bindingId: input.bindingId,
    deviceKeyFingerprint: lease.deviceKeyFingerprint, authEpoch: lease.authEpoch, policyRevision: policy.policyRevision });
  return principal ? { ok: true, value: principal } : { ok: false, error: 'request/invalid' };
}
/** Same operation ID binds the immutable request. Status/revision/time changes are responses. */
export function decideControlOperation(existing: ControlOperation | null, incoming: ControlOperation): 'submit' | 'reuse' | 'conflict' {
  if (!existing) return 'submit';
  if (existing.operationId !== incoming.operationId || existing.requestedBy !== incoming.requestedBy || existing.type !== incoming.type
    || existing.expectedRevision !== incoming.expectedRevision || existing.payloadHash !== incoming.payloadHash
    || platformCanonicalJson(existing.payload) !== platformCanonicalJson(incoming.payload)) return 'conflict';
  return 'reuse';
}
/** Deduplication precedes new-operation CAS, after the caller has checked query permission. */
export function decideControlAdmission(existing: ControlOperation | null, incoming: ControlOperation, currentRevision: number): PlatformResult<'submit' | 'reuse'> {
  const decision = decideControlOperation(existing, incoming);
  if (decision === 'conflict') return { ok: false, error: 'operation/conflict' };
  if (decision === 'reuse') return { ok: true, value: 'reuse' };
  return incoming.expectedRevision === currentRevision ? { ok: true, value: 'submit' } : { ok: false, error: 'revision/conflict' };
}
export function decideControlRecovery(operation: ControlOperation): 'reconcile-original' | 'observe' | 'terminal' {
  if (operation.status === 'unknown' || operation.status === 'applying') return 'reconcile-original';
  if (['applied', 'blocked', 'failed'].includes(operation.status)) return 'terminal';
  return 'observe';
}
export function isRestrictiveControl(operation: ControlOperation): boolean {
  switch (operation.type) {
    case 'user.status.set': case 'registration.status.set': case 'instance.status.set':
    case 'instance.member.set': case 'instance.phone-grant.set': return operation.payload.status === 'disabled' || operation.payload.status === 'revoked';
    case 'registration.approval.set': case 'instance.approval.set': return !operation.payload.approved;
    case 'user.role.set': return operation.payload.role === 'user';
    default: return false;
  }
}
/** A blocked/unknown mode target never enters the effective snapshot. A later restrictive op can proceed. */
export function decidePolicyAdvance(current: HostPolicySnapshot, operation: ControlOperation): PlatformResult<{ policyRevision: number; mode: HostPolicySnapshot['mode']; exclusiveOwnerAccountId: string | null; applyRestriction: boolean }> {
  if (operation.status !== 'applied' || operation.resultRevision === null || operation.resultRevision <= current.policyRevision) return { ok: false, error: 'revision/conflict' };
  if (operation.type === 'instance.mode.set' && operation.expectedRevision !== current.policyRevision) return { ok: false, error: 'revision/conflict' };
  if ('hostId' in operation.payload && operation.payload.hostId !== current.hostId) return { ok: false, error: 'permission/denied' };
  return { ok: true, value: { policyRevision: operation.resultRevision,
    mode: operation.type === 'instance.mode.set' ? operation.payload.mode : current.mode,
    exclusiveOwnerAccountId: operation.type === 'instance.mode.set' ? operation.payload.exclusiveOwnerAccountId : current.exclusiveOwnerAccountId,
    applyRestriction: isRestrictiveControl(operation) } };
}
/** No host call here: the caller must commit intent and acquire a single dispatcher claim first. */
export function decideBusinessAdmission(existing: BusinessOperation | null, incoming: BusinessOperation): 'persist-intent' | 'reuse' | 'conflict' {
  if (!existing) return incoming.status === 'intent' && incoming.sessionId === null ? 'persist-intent' : 'conflict';
  return existing.operationId === incoming.operationId && existing.accountId === incoming.accountId && existing.hostId === incoming.hostId
    && existing.type === incoming.type && existing.sourceSessionId === incoming.sourceSessionId && existing.requestDigest === incoming.requestDigest ? 'reuse' : 'conflict';
}
export type PlatformCreationEvidence = { kind: 'none' } | { kind: 'host-record'; operationId: string; hostId: string; sessionId: string; creatorAccountId: string };
/** Host records must be trustworthy, operation-bound results. List differences/empty content are not evidence. */
export function decideBusinessRecovery(operation: BusinessOperation, evidence: PlatformCreationEvidence, existingAcl: SessionAccess | null): 'reconcile-original' | 'terminal' | 'publish-committed' | 'assign-new-private' | 'preserve-acl' | 'quarantine' {
  if (operation.status === 'failed') return 'terminal';
  if (evidence.kind === 'none') return 'reconcile-original';
  if (evidence.operationId !== operation.operationId || evidence.hostId !== operation.hostId || evidence.creatorAccountId !== operation.accountId
    || (operation.sessionId !== null && operation.sessionId !== evidence.sessionId)) return 'quarantine';
  if (existingAcl) {
    const acl = parseSessionAccess(existingAcl);
    if (!acl || acl.hostId !== operation.hostId || acl.sessionId !== evidence.sessionId) return 'quarantine';
    return operation.status === 'committed' && operation.sessionId === acl.sessionId && acl.ownerAccountId === operation.accountId ? 'publish-committed' : 'preserve-acl';
  }
  return operation.status === 'committed' ? 'quarantine' : 'assign-new-private';
}
export function decideSessionOwnerAssignment(existing: SessionAccess, ownerAccountId: string, candidateState: 'unclaimed' | 'reserved' | 'unknown'): 'assign-unowned' | 'reuse' | 'conflict' {
  const next = parseSessionAccess({ ...existing, ownerAccountId });
  if (!next) return 'conflict';
  return existing.ownerAccountId === null ? candidateState === 'unclaimed' ? 'assign-unowned' : 'conflict'
    : existing.ownerAccountId === ownerAccountId ? 'reuse' : 'conflict';
}
export const PLATFORM_REQUIRED_CAPABILITIES = ['account/context/v2', 'platform/lease/v1', CAP_PLATFORM_SESSION_ACCESS] as const;
/** Invoke before replacing a binding's live connection or publishing any business data. */
export function decidePlatformNegotiation(capabilities: readonly string[], authorizationSchemaVersion: number): PlatformResult<true> {
  return authorizationSchemaVersion === 1 && PLATFORM_REQUIRED_CAPABILITIES.every(c => capabilities.includes(c))
    ? { ok: true, value: true } : { ok: false, error: 'permission/denied' };
}
export function decideControlWhileModeUnsettled(operation: ControlOperation, pendingMode: ControlOperation | null): PlatformResult<true> {
  const unsettled = pendingMode?.type === 'instance.mode.set' && ['submitted', 'pending_sync', 'applying', 'unknown'].includes(pendingMode.status);
  if (unsettled && !isRestrictiveControl(operation)) return { ok: false, error: 'instance/mode-blocked' };
  return { ok: true, value: true };
}
/** Revision equality is reconciliation only if the complete canonical snapshot agrees. */
export function decidePlatformPolicyInstall(current: HostPolicySnapshot, next: HostPolicySnapshot, time: PlatformTime): PlatformResult<'reuse' | 'install'> {
  const old = parseHostPolicySnapshot(current), fresh = parseHostPolicySnapshot(next);
  if (!old || !fresh || old.hostId !== fresh.hostId) return { ok: false, error: 'request/invalid' };
  const window = checkPlatformWindow(fresh.issuedAt, fresh.expiresAt, time); if (!window.ok) return window;
  if (old.fixedOwnerDomainId !== fresh.fixedOwnerDomainId || (old.fixedOwnerDomainId && old.exclusiveOwnerAccountId !== fresh.exclusiveOwnerAccountId)) {
    return { ok: false, error: 'revision/conflict' };
  }
  if (fresh.policyRevision < old.policyRevision || fresh.hostEpoch < old.hostEpoch) return { ok: false, error: 'revision/conflict' };
  if (fresh.policyRevision === old.policyRevision) return platformCanonicalJson(old) === platformCanonicalJson(fresh)
    ? { ok: true, value: 'reuse' } : { ok: false, error: 'revision/conflict' };
  if (old.revokedLoginSessions.some(r => !canPrunePlatformRevocation(r, time)
    && !fresh.revokedLoginSessions.some(n => n.hostId === r.hostId && n.loginSessionId === r.loginSessionId && n.retainUntil >= r.retainUntil))) return { ok: false, error: 'revision/conflict' };
  for (const s of old.subjectEpochs) {
    const n = fresh.subjectEpochs.find(n => n.accountId === s.accountId && n.registrationId === s.registrationId && n.deviceId === s.deviceId);
    if (n && (Object.keys(s.authEpoch) as (keyof PlatformAuthEpoch)[]).some(k => n.authEpoch[k] < s.authEpoch[k])) return { ok: false, error: 'revision/conflict' };
  }
  return { ok: true, value: 'install' };
}


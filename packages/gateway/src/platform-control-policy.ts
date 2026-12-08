/**
 * Pure policy snapshot projection & lease/share validation helpers extracted from PlatformControl.
 */
import {
  PLATFORM_MAX_LIFETIME_MS, PLATFORM_MAX_SIGNED_BYTES,
  parseHostPolicySnapshot, platformCanonicalJson, platformEpochsEqual, platformLeaseExpiresAt,
  type BusinessLease, type HostPolicySnapshot, type InstanceMembership, type LoginRevocation,
  type PhoneInstanceGrant, type PhoneRegistration, type PlatformInstance, type PlatformSubject,
} from '@dsh-mobile/protocol';
import { LeasePermissionError, requirePlatform, sha256 } from './platform-common.ts';
import type { AccountRow, LoginRow, ProjectionAllowance } from './platform-control-helpers.ts';

export interface SnapshotGrantRecord {
  grant: PhoneInstanceGrant;
  deviceId: string;
  phone: PhoneRegistration;
  account: AccountRow;
}

export function assembleHostPolicySnapshot(input: {
  host: PlatformInstance;
  revision: number;
  now: number;
  allowance: ProjectionAllowance;
  old: HostPolicySnapshot | null;
  memberships: InstanceMembership[];
  grants: SnapshotGrantRecord[];
  revokedLoginSessions: LoginRevocation[];
  fixedOwnerDomainId: string | undefined;
  policySigningDeadline: number;
  botHostGrants: NonNullable<HostPolicySnapshot['botHostGrants']>;
}): HostPolicySnapshot | null {
  const { host, revision, now, allowance, old, memberships, grants, revokedLoginSessions, fixedOwnerDomainId, policySigningDeadline } = input;
  if (host.mode === null) return null;
  const oldMembers = new Map(old?.members.map(member => [member.accountId, member]));
  const oldGrants = new Map(old?.phoneGrants.map(grant => [grant.registrationId, grant]));
  const oldEpochs = new Map(old?.subjectEpochs.map(epoch => [epoch.registrationId, epoch]));

  const members = memberships.flatMap(member => {
    const prior = oldMembers.get(member.accountId);
    const status = member.status === 'enabled' && member.accountId !== allowance.member ? prior?.status : member.status;
    return status ? [{ accountId: member.accountId, status, membershipEpoch: member.membershipEpoch }] : [];
  });
  const projectedMembers = new Map(members.map(member => [member.accountId, member]));
  const phoneGrants: HostPolicySnapshot['phoneGrants'] = [];
  const subjectEpochs: HostPolicySnapshot['subjectEpochs'] = [];

  for (const { grant, deviceId, phone, account } of grants) {
    const prior = oldGrants.get(grant.registrationId);
    const member = projectedMembers.get(grant.accountId);
    const status = grant.status === 'enabled' && grant.registrationId !== allowance.grant ? prior?.status : grant.status;
    if (!status || !member) continue;
    const oldEpoch = oldEpochs.get(grant.registrationId);
    const subject = { accountId: grant.accountId, hostId: grant.hostId, registrationId: grant.registrationId, deviceId };
    phoneGrants.push({ ...subject, status, grantEpoch: grant.grantEpoch });
    const accountEnabled = account.status === 'active' && grant.accountId !== allowance.deniedAccount
      && (grant.accountId === allowance.account || oldEpoch?.accountStatus === 'active' || !oldEpoch);
    subjectEpochs.push({
      ...subject,
      accountStatus: accountEnabled ? 'active' : 'disabled',
      registrationStatus: phone.status === 'enabled' && grant.registrationId !== allowance.registration && oldEpoch ? oldEpoch.registrationStatus : phone.status,
      registrationApproval: phone.approval === 'approved' && grant.registrationId !== allowance.registration && oldEpoch ? oldEpoch.registrationApproval : phone.approval,
      authEpoch: {
        account: account.account_epoch,
        host: host.hostEpoch,
        registration: phone.registrationEpoch,
        membership: member.membershipEpoch,
        grant: grant.grantEpoch,
      },
    });
  }

  const expiresAt = Math.min(now + PLATFORM_MAX_LIFETIME_MS, policySigningDeadline);
  requirePlatform(expiresAt > now, 'authority/unavailable');
  const hostStatus = old && host.status === 'enabled' && !allowance.hostStatus ? old.hostStatus : host.status;
  const hostApproval = old && host.approval === 'approved' && !allowance.hostApproval ? old.hostApproval : host.approval;
  const botHostGrants = input.botHostGrants.filter(grant => {
    const member = projectedMembers.get(grant.accountId);
    return host.mode === 'exclusive' && hostStatus === 'enabled' && hostApproval === 'approved'
      && grant.accountId === host.exclusiveOwnerAccountId && grant.authEpoch.host === host.hostEpoch
      && member?.status === 'enabled' && member.membershipEpoch === grant.authEpoch.membership;
  });
  const policy = parseHostPolicySnapshot({
    schemaVersion: 1,
    hostId: host.hostId,
    policyRevision: revision,
    ...(fixedOwnerDomainId ? { fixedOwnerDomainId } : {}),
    mode: host.mode,
    exclusiveOwnerAccountId: host.exclusiveOwnerAccountId,
    hostEpoch: host.hostEpoch,
    hostStatus,
    hostApproval,
    issuedAt: now,
    expiresAt,
    members,
    phoneGrants,
    subjectEpochs,
    revokedLoginSessions,
    ...(botHostGrants.length ? { botHostGrants } : {}),
  });
  if (!policy) return null;
  try {
    if (Buffer.byteLength(platformCanonicalJson(policy)) > PLATFORM_MAX_SIGNED_BYTES - 8192) return null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  return policy;
}

export function evaluateLeaseSubject(input: {
  account: AccountRow;
  login: LoginRow | undefined;
  accountId: string;
  loginSessionId: string;
  host: PlatformInstance;
  phone: PhoneRegistration;
  member: InstanceMembership | null;
  grant: PhoneInstanceGrant | null;
  grantDeviceId: string | undefined;
  snapshot: HostPolicySnapshot | null;
  now: number;
  requireAccessToken: boolean;
}): { claims: Omit<BusinessLease, 'leaseId'>; snapshot: HostPolicySnapshot } {
  const { account, login, accountId, loginSessionId, host, phone, member, grant, grantDeviceId, snapshot, now, requireAccessToken } = input;
  requirePlatform(login?.account_id === accountId && login.client_type === 'app' && login.revoked_at === null, 'auth/invalid');
  requirePlatform(login.absolute_expires_at > now && (!requireAccessToken || login.access_expires_at > now), 'auth/expired');
  requirePlatform(host.status === 'enabled' && host.approval === 'approved'
    && (host.mode !== 'exclusive' || host.exclusiveOwnerAccountId === accountId), 'permission/denied');
  requirePlatform(phone.accountId === accountId && phone.deviceKeyFingerprint === login.device_key_fingerprint, 'permission/denied');
  requirePlatform(phone.approval === 'approved' && phone.status === 'enabled', 'device/not-approved');
  if (member?.status !== 'enabled') throw new LeasePermissionError('missing-member');
  if (grant?.status !== 'enabled' || grantDeviceId !== phone.deviceId || grant.accountId !== accountId
    || grant.hostId !== host.hostId || grant.registrationId !== phone.registrationId) {
    throw new LeasePermissionError('missing-phone-grant');
  }
  requirePlatform(snapshot && snapshot.expiresAt > now, 'auth/expired');
  const authEpoch = {
    account: account.account_epoch,
    host: host.hostEpoch,
    registration: phone.registrationEpoch,
    membership: member.membershipEpoch,
    grant: grant.grantEpoch,
  };
  const subject = { accountId, hostId: host.hostId, registrationId: phone.registrationId, deviceId: phone.deviceId };
  const matches = (s: PlatformSubject) =>
    s.accountId === subject.accountId && s.hostId === subject.hostId && s.registrationId === subject.registrationId && s.deviceId === subject.deviceId;
  const appliedMember = snapshot.members.find(m => m.accountId === account.account_id);
  const appliedGrant = snapshot.phoneGrants.find(matches);
  const appliedEpoch = snapshot.subjectEpochs.find(matches);
  requirePlatform(snapshot.mode === host.mode && snapshot.exclusiveOwnerAccountId === host.exclusiveOwnerAccountId
    && snapshot.hostStatus === 'enabled' && snapshot.hostApproval === 'approved' && snapshot.hostEpoch === host.hostEpoch
    && appliedMember?.status === 'enabled' && appliedMember.membershipEpoch === authEpoch.membership
    && appliedGrant?.status === 'enabled' && appliedGrant.grantEpoch === authEpoch.grant && appliedEpoch?.accountStatus === 'active'
    && appliedEpoch.registrationStatus === 'enabled' && appliedEpoch.registrationApproval === 'approved'
    && platformEpochsEqual(appliedEpoch.authEpoch, authEpoch)
    && !snapshot.revokedLoginSessions.some(r => r.loginSessionId === loginSessionId), 'permission/denied');
  return {
    snapshot,
    claims: {
      ...subject,
      schemaVersion: 1,
      loginSessionId,
      deviceKeyFingerprint: phone.deviceKeyFingerprint,
      authEpoch,
      policyRevision: snapshot.policyRevision,
      issuedAt: now,
      expiresAt: platformLeaseExpiresAt(now, login.absolute_expires_at),
      loginAbsoluteExpiresAt: login.absolute_expires_at,
    },
  };
}

export function hashPublicKeyB64(publicKeyB64: string): string {
  return sha256(Buffer.from(publicKeyB64, 'base64url'));
}

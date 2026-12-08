/**
 * Pure policy snapshot projection & lease/share validation helpers extracted from PlatformControl.
 */
import { type BusinessLease, type HostPolicySnapshot, type InstanceMembership, type LoginRevocation, type PhoneInstanceGrant, type PhoneRegistration, type PlatformInstance } from '@dsh-mobile/protocol';
import type { AccountRow, LoginRow, ProjectionAllowance } from './platform-control-helpers.ts';
export interface SnapshotGrantRecord {
    grant: PhoneInstanceGrant;
    deviceId: string;
    phone: PhoneRegistration;
    account: AccountRow;
}
export declare function assembleHostPolicySnapshot(input: {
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
}): HostPolicySnapshot | null;
export declare function evaluateLeaseSubject(input: {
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
}): {
    claims: Omit<BusinessLease, 'leaseId'>;
    snapshot: HostPolicySnapshot;
};
export declare function hashPublicKeyB64(publicKeyB64: string): string;

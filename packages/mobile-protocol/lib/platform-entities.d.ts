/** Phase A centre/local storage contracts. Never serialize secret-bearing records as API views. */
import { type PlatformApproval, type PlatformBusinessBinding, type PlatformMode, type PlatformRole, type PlatformSigned, type PlatformStatus } from './platform.ts';
export declare const PLATFORM_WEB_IDLE_MS = 1800000;
export declare const PLATFORM_WEB_ABSOLUTE_MS = 43200000;
export declare const PLATFORM_APP_ACCESS_MS = 900000;
export declare const PLATFORM_APP_ABSOLUTE_MS = 2592000000;
export declare const PLATFORM_REFRESH_RETRY_MS = 30000;
export interface PlatformUser {
    schemaVersion: 1;
    accountId: string;
    username: string;
    displayName: string;
    role: PlatformRole;
    status: 'invited' | 'active' | 'disabled';
    accountEpoch: number;
    passwordHash: string | null;
    createdAt: number;
    updatedAt: number;
}
export interface PhoneRegistration {
    schemaVersion: 1;
    registrationId: string;
    accountId: string;
    deviceId: string;
    publicKey: string;
    deviceKeyFingerprint: string;
    approval: PlatformApproval;
    status: PlatformStatus;
    registrationEpoch: number;
    reviewedBy: string | null;
    reviewedAt: number | null;
    createdAt: number;
    updatedAt: number;
}
export interface PlatformInstance {
    schemaVersion: 1;
    hostId: string;
    publicKey: string;
    hostKeyFingerprint: string;
    displayName: string;
    description: string;
    osVersion: string;
    dshVersion: string;
    bridgeVersion: string;
    approval: PlatformApproval;
    status: PlatformStatus;
    hostEpoch: number;
    /** null until a complete inventory and global creation fence confirm initial activation. */
    mode: PlatformMode | null;
    exclusiveOwnerAccountId: string | null;
    desiredRevision: number;
    appliedRevision: number;
    policyIssuedAt: number | null;
    policyExpiresAt: number | null;
    pendingModeOperationId: string | null;
    createdAt: number;
    updatedAt: number;
}
export declare const PLATFORM_INSTANCE_PRESENCE_HEADER = "x-platform-instance-presence";
export declare const PLATFORM_INSTANCE_PRESENCE_VERSION = "1";
export declare const PLATFORM_INSTANCE_PRESENCE_MS = 60000;
export interface PlatformInstancePresence {
    hostId: string;
    state: 'online' | 'offline';
    /** Remaining validity at response construction. An omitted host has unknown presence. */
    validForMs: number;
}
export interface PlatformComputerDirectory {
    schemaVersion: 1;
    rows: readonly PlatformInstance[];
    presence: readonly PlatformInstancePresence[];
}
export interface PlatformBusinessConnectResponse {
    schemaVersion: 1;
    serverTime?: number;
    binding: PlatformBusinessBinding;
    lease: PlatformSigned<'business-lease'>;
    presence: PlatformInstancePresence | null;
}
export interface InstanceMembership {
    schemaVersion: 1;
    accountId: string;
    hostId: string;
    status: PlatformStatus;
    membershipEpoch: number;
    createdAt: number;
    updatedAt: number;
}
export interface PhoneInstanceGrant {
    schemaVersion: 1;
    accountId: string;
    registrationId: string;
    hostId: string;
    status: PlatformStatus;
    grantEpoch: number;
    createdAt: number;
    updatedAt: number;
}
export interface LoginSession {
    schemaVersion: 1;
    loginSessionId: string;
    accountId: string;
    clientType: 'web' | 'app';
    deviceKeyFingerprint: string | null;
    accessTokenHash: string;
    refreshTokenHash: string | null;
    rotation: number;
    previousRefreshTokenHash: string | null;
    previousRefreshValidUntil: number | null;
    createdAt: number;
    lastActiveAt: number;
    accessExpiresAt: number;
    absoluteExpiresAt: number;
    revokedAt: number | null;
}
export interface OneTimeCredential {
    schemaVersion: 1;
    credentialId: string;
    accountId: string;
    purpose: 'activate' | 'password-reset' | 'local-recovery';
    tokenHash: string;
    issuedAt: number;
    expiresAt: number;
    consumedAt: number | null;
    invalidatedAt: number | null;
}
export declare function parsePlatformUser(value: unknown): PlatformUser | null;
export declare function parsePhoneRegistration(value: unknown): PhoneRegistration | null;
export declare function parsePlatformInstance(value: unknown): PlatformInstance | null;
export declare function parsePlatformInstancePresence(value: unknown): PlatformInstancePresence | null;
export declare function parsePlatformBusinessConnectResponse(value: unknown): PlatformBusinessConnectResponse | null;
export declare function parsePlatformComputerDirectory(value: unknown): PlatformComputerDirectory | null;
export declare function parseInstanceMembership(value: unknown): InstanceMembership | null;
export declare function parsePhoneInstanceGrant(value: unknown): PhoneInstanceGrant | null;
export declare function parseLoginSession(value: unknown): LoginSession | null;
export declare function parseOneTimeCredential(value: unknown): OneTimeCredential | null;

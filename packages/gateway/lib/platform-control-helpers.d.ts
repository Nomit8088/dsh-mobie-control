/**
 * Shared types, wire validators, and pure formatting helpers for PlatformControl.
 */
import type { SQLInputValue } from 'node:sqlite';
import { type BotTaskMethod, type BusinessLease, type ControlOperation, type HostPolicySnapshot, type LoginRevocation, type PhoneInstanceGrant, type PhoneRegistration, type PlatformErrorCode, type PlatformInstance, type PlatformRole, type PlatformSessionInventoryReport, type PlatformStatus } from '@dsh-mobile/protocol';
import { PlatformHttpError } from './platform-common.ts';
import type { BusinessEndpoint } from './platform-fixed-domain.ts';
import type { OverlayView } from './platform-overlay.ts';
import type { PlatformStore } from './platform-store.ts';
export type ControlStore = Pick<PlatformStore, 'db' | 'transaction' | 'audit' | 'origin' | 'issuer'>;
type Intent<T> = T extends ControlOperation ? Pick<T, 'operationId' | 'type' | 'expectedRevision' | 'payload'> : never;
export type ControlIntent = Intent<ControlOperation>;
export declare class ControlSyncPendingError extends PlatformHttpError {
    constructor();
}
export type HostRegistrationInput = Pick<PlatformInstance, 'hostId' | 'publicKey' | 'displayName' | 'description' | 'osVersion' | 'dshVersion' | 'bridgeVersion'> & {
    fixedOwnerDomainId?: string;
    endpoint?: BusinessEndpoint;
    botDshEndpoint?: string;
    botTaskEndpoint?: string;
    botTaskCapabilities?: readonly BotTaskMethod[];
};
export type PhoneRegistrationInput = Pick<PhoneRegistration, 'deviceId' | 'publicKey'>;
export type LeaseEligibilityInput = Pick<BusinessLease, 'hostId' | 'registrationId' | 'accountId' | 'loginSessionId'>;
export interface ControlAck {
    operationId: string;
    status: 'applied' | 'blocked' | 'failed' | 'unknown';
    resultRevision: number | null;
    controlCursor: number;
    resultDigest: string;
    error: PlatformErrorCode | null;
}
export type ControlDelivery = {
    cursor: number;
    operationId: string;
    desiredRevision: number;
    baseAppliedRevision: number;
} & ({
    kind: 'operation';
    operation: ControlOperation;
    snapshot: HostPolicySnapshot | null;
} | {
    kind: 'login-revocation';
    revocation: LoginRevocation;
    snapshot: HostPolicySnapshot | null;
} | {
    kind: 'policy';
    snapshot: HostPolicySnapshot | null;
});
export interface ControlDeliveryResult {
    delivery: ControlDelivery;
    ack: ControlAck;
    operation: ControlOperation | null;
}
export interface ControlPoll {
    desiredRevision: number;
    appliedRevision: number;
    controlCursor: number;
    /** Highest pending restriction, including those still behind the cursor's next delivery. */
    restrictionPendingRevision: number | null;
    deliveries: ControlDelivery[];
    /** At most one explicitly requested result, in the caller's priority order. */
    reconciliation: ControlDeliveryResult[];
    /** Present only while the host is bound to a whole-domain fixed owner. */
    fixedOwnerCheckpoint?: {
        domainId: string;
        ownerId: string;
        policyRevision: number;
        controlCursor: number;
    };
    /** Current phone bindings for a fixed owner or an isolated shared host, ordered by registration ID. */
    phoneBindings?: {
        bindingId: string;
        accountId: string;
        registrationId: string;
        deviceId: string;
        publicKey: string;
    }[];
}
export type HostRow = {
    entity: string;
    delivered_cursor: number;
    consumed_cursor: number;
    next_cursor: number;
};
export type PhoneRow = {
    entity: string;
    revision: number;
};
export type ConsolePhoneRow = PhoneRow & {
    display_alias: string | null;
};
export type AccountRow = {
    account_id: string;
    status: 'active' | 'disabled' | 'invited';
    role: PlatformRole;
    account_epoch: number;
};
export type LoginRow = {
    account_id: string;
    client_type: 'web' | 'app';
    device_key_fingerprint: string | null;
    absolute_expires_at: number;
    access_expires_at: number;
    revoked_at: number | null;
};
export type GrantRow = {
    entity: string;
    device_id: string;
};
export type SessionInventory = PlatformSessionInventoryReport & {
    observedAt: number;
    desiredRevision: number;
};
export declare const sessionInventoryLifetimeMs = 60000;
export declare const controlAckWaitMs = 60000;
export type ConsoleDelivery = Pick<ControlDelivery, 'kind' | 'operationId' | 'desiredRevision' | 'baseAppliedRevision' | 'cursor'> & {
    hostId: string;
    hostDesiredRevision: number;
    hostAppliedRevision: number;
    contact: ConsoleHost['contact'];
    queuedAt: number | null;
    terminalAckAt: number | null;
    terminalAck: ControlAck | null;
    provisionalAckAt: number | null;
    provisionalAck: ControlAck | null;
    state: 'pending' | 'unverified' | 'unknown' | 'applied' | 'blocked' | 'failed';
};
export declare const phoneAliasMaxLength = 128;
export type ConsolePhone = PhoneRegistration & OverlayView & {
    alias: string | null;
    revision: number;
    lastAppActivityAt: number | null;
};
export type ConsoleHostAccess = {
    members: {
        accountId: string;
        desired: PlatformStatus;
        applied: PlatformStatus | null;
        current: boolean;
    }[];
    grants: {
        accountId: string;
        registrationId: string;
        desired: PlatformStatus;
        applied: PlatformStatus | null;
        current: boolean;
    }[];
};
export declare const hostAliasMaxLength = 128;
export type ConsoleHost = {
    alias: string | null;
    displayName: string;
    host: PlatformInstance;
    contact: 'online' | 'offline' | 'unobserved';
    lastContactAt: number | null;
    policy: 'unconfirmed' | 'current' | 'expired';
    sync: 'unconfirmed' | 'synced' | 'pending' | 'unverified' | 'diverged';
};
export type ConsoleOperation = {
    deliveries: ConsoleDelivery[];
    deliveryTracking: 'recorded' | 'historical' | 'restricted';
} & ({
    operation: ControlOperation;
} | {
    operation: null;
    revocation: Pick<LoginRevocation, 'operationId' | 'accountId' | 'revokedAt'>;
});
export type DeliveryRow = {
    cursor: number;
    body: string;
    ack: string | null;
    restrictive: number;
    projection: string | null;
};
export type ConsoleDeliveryRow = DeliveryRow & {
    host_id: string;
    queued_at: number | null;
    ack_at: number | null;
};
export type ProjectionAllowance = {
    hostApproval?: boolean;
    hostStatus?: boolean;
    member?: string;
    grant?: string;
    registration?: string;
    account?: string;
    deniedAccount?: string;
};
export type QueueIntent = {
    kind: 'operation';
    operation: ControlOperation;
} | {
    kind: 'login-revocation';
    revocation: LoginRevocation;
} | {
    kind: 'policy';
    operationId: string;
};
export declare const hostIdCheck: (value: unknown) => boolean;
export declare const prefixedId: (value: unknown, prefix: string) => boolean;
export declare const digestCheck: (value: unknown) => value is string;
export declare function normalizeDisplayAlias(value: string, maxLength: number): string | null;
export declare const increment: (value: number) => number;
/** Digest the result fields against the original host delivery, before authenticating the ACK body. */
export declare function controlAckResultDigest(hostId: string, delivery: Pick<ControlDelivery, 'operationId' | 'cursor' | 'desiredRevision'>, result: Omit<ControlAck, 'resultDigest'>): string;
export declare function createControlOperation(actor: string, input: ControlIntent, now: number): ControlOperation;
export declare function verifyAckShape(ack: ControlAck): void;
export declare function parseStoredHost(entity: string): PlatformInstance;
export declare function parseStoredPhone(entity: string): PhoneRegistration;
export declare function parseStoredOperation(body: string): ControlOperation;
export declare function parseStoredSnapshot(body: string): HostPolicySnapshot;
export declare function parseStoredGrant(entity: string): PhoneInstanceGrant;
export declare function parseStoredRevocation(body: string): LoginRevocation;
export declare function sqliteGet<T>(store: ControlStore, sql: string, ...parameters: SQLInputValue[]): T | undefined;
export declare function sqliteAll<T>(store: ControlStore, sql: string, ...parameters: SQLInputValue[]): T[];
export declare function sqliteRun(store: ControlStore, sql: string, ...parameters: SQLInputValue[]): void;
export {};

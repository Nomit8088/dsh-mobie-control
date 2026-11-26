import { type BusinessEndpoint } from './platform-fixed-domain.ts';
import { type BusinessLease, type ControlOperation, type HostPolicySnapshot, type LoginRevocation, type PhoneRegistration, type PlatformBusinessBinding, type PlatformErrorCode, type PlatformComputerDirectory, type PlatformInstance, type PlatformSessionInventoryReport, type PlatformStatus } from '@dsh-mobile/protocol';
import { PlatformHttpError } from './platform-common.ts';
import { type PlatformControlTestCapability } from './platform-control-test-capability.ts';
import type { PlatformStore } from './platform-store.ts';
export { CONTROL_SCHEMA } from './platform-control-schema.ts';
type ControlStore = Pick<PlatformStore, 'db' | 'transaction' | 'audit' | 'origin' | 'issuer'>;
type Intent<T> = T extends ControlOperation ? Pick<T, 'operationId' | 'type' | 'expectedRevision' | 'payload'> : never;
export type ControlIntent = Intent<ControlOperation>;
export declare class ControlSyncPendingError extends PlatformHttpError {
    constructor();
}
export type HostRegistrationInput = Pick<PlatformInstance, 'hostId' | 'publicKey' | 'displayName' | 'description' | 'osVersion' | 'dshVersion' | 'bridgeVersion'> & {
    fixedOwnerDomainId?: string;
    endpoint?: BusinessEndpoint;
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
import { type OverlayView } from './platform-overlay.ts';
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
export type ConsoleInventory = ReturnType<PlatformControl['unassignedSessions']> & {
    supported: boolean;
};
/** Digest the result fields against the original host delivery, before authenticating the ACK body. */
export declare function controlAckResultDigest(hostId: string, delivery: Pick<ControlDelivery, 'operationId' | 'cursor' | 'desiredRevision'>, result: Omit<ControlAck, 'resultDigest'>): string;
/** Phase B control authority. Route handlers must verify current login and PoP within the outer transaction. */
export declare class PlatformControl {
    private readonly store;
    private readonly domains;
    private readonly fixture;
    private readonly policySigningDeadline;
    private readonly sessionInventories;
    private readonly hostContacts;
    /** Record only authenticated Bridge contact, after the proof transaction commits. */
    noteHostContact(hostId: string, now: number): void;
    constructor(store: ControlStore, fixture?: PlatformControlTestCapability, policySigningDeadline?: () => number);
    private get;
    private all;
    private run;
    private account;
    private activeAccount;
    private admin;
    private login;
    private hostRow;
    private host;
    private writeHost;
    private phoneRow;
    private readPhone;
    registerHost(input: HostRegistrationInput): PlatformInstance;
    setHostAlias(accountId: string, hostId: string, value: string): void;
    registerPhone(accountId: string, input: PhoneRegistrationInput): PhoneRegistration;
    setPhoneAlias(accountId: string, registrationId: string, value: string): void;
    hostKey(hostId: string): {
        publicKey: string;
        keyFingerprint: string;
    } | null;
    overlayPhone(accountId: string, registrationId: string): PhoneRegistration | null;
    phoneKey(accountId: string, registrationId: string): {
        publicKey: string;
        keyFingerprint: string;
        deviceId: string;
    } | null;
    private instanceRows;
    instances(accountId: string, admin?: boolean): PlatformInstance[];
    appComputerDirectory(accountId: string, now: number): PlatformComputerDirectory;
    private registrationRows;
    private registrationView;
    registrations(accountId: string, admin?: boolean): (PhoneRegistration & OverlayView & {
        revision: number;
    })[];
    consolePhones(accountId: string, admin?: boolean): ConsolePhone[];
    hostContact(hostId: string, now: number): Pick<ConsoleHost, 'contact' | 'lastContactAt'>;
    consoleHosts(accountId: string, now: number, admin?: boolean): ConsoleHost[];
    consoleHostAccess(accountId: string, view: ConsoleHost, admin?: boolean): ConsoleHostAccess;
    private parseStoredOperation;
    private storedOperation;
    consoleOperations(accountId: string, attentionOnly?: boolean): ControlOperation[];
    consoleOperation(accountId: string, operationId: string, now: number): ConsoleOperation | null;
    private consoleDeliveries;
    operation(actorAccountId: string, operationId: string): ControlOperation | null;
    private newOperation;
    /** Treat a fresh browser operation ID for an unchanged review as a read, not an epoch change. */
    unchangedReview(intent: ControlIntent): boolean;
    /** Submit host or registration changes. Account mutations are handled by PlatformAuth. */
    submit(actorAccountId: string, input: ControlIntent): ControlOperation;
    claimFixedOwner(actor: string, input: {
        hostId: string;
        domainId: string;
        ownerAccountId: string;
        operationId: string;
        expectedRevision: number;
        consent: string;
    }): ControlOperation;
    private fixedConfirmed;
    /** Shared capability exists only for a verified, approved and currently shared test host. */
    private sharedFixture;
    hostShareKey(hostId: string): {
        publicKey: string;
        keyFingerprint: string;
    } | null;
    /** Called inside authenticated proof consumption. Publish only after this outer transaction commits. */
    prepareSessionInventory(hostId: string, value: PlatformSessionInventoryReport, now: number): () => {
        observedAt: number;
    };
    private freshSessionInventory;
    unassignedSessions(accountId: string, hostId: string): {
        hostId: string;
        policyRevision: number | null;
        observedAt: number | null;
        fresh: boolean;
        sessions: import("@dsh-mobile/protocol").PlatformUnassignedSession[];
    };
    consoleInventory(accountId: string, hostId: string): ConsoleInventory;
    consoleMode(accountId: string, hostId: string): {
        domainId: string | null;
        claimed: boolean;
        coordinated: boolean;
    };
    private readEndpoint;
    /**
     * Compose the center-authorized binding for one of the fixed owner's phones. The caller must
     * hold the login transaction; this re-reads the applied policy and every stored grant fact.
     */
    businessBinding(input: {
        accountId: string;
        hostId: string;
        registrationId: string;
        deviceId: string;
        now: number;
        loginSessionId?: string;
    }): PlatformBusinessBinding;
    private makeBinding;
    private insertOperation;
    private localResult;
    private submitPhone;
    private submitHost;
    private hasPendingDelivery;
    consoleHostSettled(host: PlatformInstance): boolean;
    private requireSettled;
    private validateMode;
    private validateModeMembership;
    /** Self-consistency of the exact signed proposal an ACK confirms. */
    private validateProposalMembership;
    private members;
    private member;
    private setMember;
    private setGrant;
    private hostsForRegistration;
    /** Published revisions are immutable. Default lookup is the last host-confirmed snapshot. */
    snapshot(hostId: string, revision?: number): HostPolicySnapshot | null;
    private buildSnapshot;
    private persistSnapshot;
    private enqueue;
    private queuePolicy;
    /** Invoked after account status/role or password epoch changes, in the account transaction. */
    projectAccountPolicy(now: number, accountId: string, parentOperationId?: string): void;
    /** Project only hosts on which this login actually received a signed lease. */
    projectLoginRevocation(now: number, accountId: string, loginSessionId: string, revokedAt?: number, parentOperationId?: string): void;
    /** Live revocations for one login, for signing within the account transaction. */
    loginRevocations(loginSessionId: string): LoginRevocation[];
    private delivery;
    private boundUnsentPolicy;
    private materializeDelivery;
    private cleanupRevocations;
    /** One unconsumed head and one durable result for the supplied IDs, regardless of the requested limit. */
    poll(hostId: string, afterCursor?: number, limit?: number, reconcileOperationIds?: readonly string[]): ControlPoll;
    private sharedPhoneBindings;
    private writeOperation;
    ack(hostId: string, ack: ControlAck): ControlDeliveryResult;
    private hasUnrepresentableRestriction;
    private liveLeaseSubject;
    /** Require an applied host mode and policy before accepting push authorization from the host. */
    pushPolicy(hostId: string, now: number): HostPolicySnapshot;
    /** Push uses the absolute app login deadline while the device is disconnected. */
    pushEligibility(input: LeaseEligibilityInput, now: number): Omit<BusinessLease, 'leaseId'>;
    leaseEligibility(input: LeaseEligibilityInput): Omit<BusinessLease, 'leaseId'>;
    /** Read authorization uses the authenticated connection's lease and absolute login deadline. */
    resourceEligibility(input: LeaseEligibilityInput, now: number): Omit<BusinessLease, 'leaseId'>;
    /** Recheck a verified owner lease against live authority in the receipt signing transaction. */
    shareAuthorization(hostId: string, lease: BusinessLease, targets: readonly string[], now: number): number;
    /** Called inside the signing transaction. Never publish a lease until the transaction commits. */
    recordLease(lease: BusinessLease): void;
}

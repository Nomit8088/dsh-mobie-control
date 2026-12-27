import { type BotDshGrantRequest, type BusinessLease, type ControlOperation, type HostPolicySnapshot, type LoginRevocation, type PhoneRegistration, type PlatformBusinessBinding, type PlatformComputerDirectory, type PlatformInstance, type PlatformInstancePresence, type PlatformSessionInventoryReport } from '@dsh-mobile/protocol';
import { type PlatformControlTestCapability } from './platform-control-test-capability.ts';
import { type OverlayView } from './platform-overlay.ts';
import { ControlSyncPendingError, controlAckResultDigest, hostAliasMaxLength, phoneAliasMaxLength, type ConsoleDelivery, type ConsoleHost, type ConsoleHostAccess, type ConsoleOperation, type ConsolePhone, type ControlAck, type ControlDelivery, type ControlDeliveryResult, type ControlIntent, type ControlPoll, type ControlStore, type HostRegistrationInput, type LeaseEligibilityInput, type PhoneRegistrationInput } from './platform-control-helpers.ts';
import { PlatformBotDsh } from './platform-bot-dsh.ts';
export { CONTROL_SCHEMA } from './platform-control-schema.ts';
export { ControlSyncPendingError, controlAckResultDigest, phoneAliasMaxLength, hostAliasMaxLength, type ControlIntent, type HostRegistrationInput, type PhoneRegistrationInput, type LeaseEligibilityInput, type ControlAck, type ControlDelivery, type ControlDeliveryResult, type ControlPoll, type ConsoleDelivery, type ConsolePhone, type ConsoleHostAccess, type ConsoleHost, type ConsoleOperation, };
export type ConsoleInventory = ReturnType<PlatformControl['unassignedSessions']> & {
    supported: boolean;
};
/** Revoked identities still matter when an administrator reviews a replacement. */
export declare function changedPhoneKeys<T extends PhoneRegistration>(phone: T, peers: readonly T[]): T[];
/** Phase B control authority. Route handlers must verify current login and PoP within the outer transaction. */
export declare class PlatformControl {
    readonly botDsh: PlatformBotDsh;
    private readonly store;
    private readonly domains;
    private readonly fixture;
    private readonly policySigningDeadline;
    private readonly onPhoneChanged?;
    private readonly sessionInventories;
    private readonly hostContacts;
    /** Personal library mode only: runs inside an applied policy ACK, so a newly eligible host gets its owner's skills. */
    skillHostApplied?: (hostId: string, now: number) => void;
    private readonly contactGenerations;
    contactGeneration(hostId: string, now: number): string | undefined;
    prepareHostContact(hostId: string, now: number): {
        generation: string;
        commit: () => void;
    };
    /** Record only authenticated Bridge contact, after the proof transaction commits. */
    noteHostContact(hostId: string, now: number): void;
    constructor(store: ControlStore, fixture?: PlatformControlTestCapability, policySigningDeadline?: () => number, onPhoneChanged?: (now: number, accountId: string, registrationId: string, restrictive: boolean, parentOperationId?: string) => void);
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
    setBotDshGrant(accountId: string, input: BotDshGrantRequest): import("@dsh-mobile/protocol").BotDshHostGrantView;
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
    hostPresence(hostId: string, now: number): PlatformInstancePresence | null;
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
    submit(actorAccountId: string, input: ControlIntent, webReview?: {
        verifiedFingerprint?: string;
    }): ControlOperation;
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
        claimOperationId: string | null;
        pendingOperationId: string | null;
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
    /**
     * `policySigned` reports whether a policy revision has a signature under the current trust.
     * A current policy without one (its signature was dropped when trust was rebuilt) cannot be
     * verified by the host, so it is reissued like an expired policy.
     */
    poll(hostId: string, afterCursor?: number, limit?: number, reconcileOperationIds?: readonly string[], policySigned?: (revision: number) => boolean): ControlPoll;
    private sharedPhoneBindings;
    private writeOperation;
    ack(hostId: string, ack: ControlAck): ControlDeliveryResult;
    private hasUnrepresentableRestriction;
    private liveLeaseSubject;
    /** Require an applied host mode and policy before accepting push authorization from the host. */
    pushPolicy(hostId: string, now: number): HostPolicySnapshot;
    /** Push uses the absolute app login deadline while the device is disconnected. */
    pushEligibility(input: LeaseEligibilityInput, now: number): Omit<BusinessLease, 'leaseId'>;
    /** Account-level host display name (alias preferred over Bridge-reported displayName). */
    hostDisplayName(hostId: string): string;
    /** Account-level eligibility for webhook notifications: active account + approved/enabled host + enabled membership. */
    webhookAccountEligibility(hostId: string, accountId: string, now: number): {
        accountEpoch: number;
        hostEpoch: number;
        membershipEpoch: number;
        policyRevision: number;
        expiresAt: number;
    } | null;
    leaseEligibility(input: LeaseEligibilityInput): Omit<BusinessLease, 'leaseId'>;
    /** Read authorization uses the authenticated connection's lease and absolute login deadline. */
    resourceEligibility(input: LeaseEligibilityInput, now: number): Omit<BusinessLease, 'leaseId'>;
    /** Recheck a verified owner lease against live authority in the receipt signing transaction. */
    shareAuthorization(hostId: string, lease: BusinessLease, targets: readonly string[], now: number): number;
    /** Called inside the signing transaction. Never publish a lease until the transaction commits. */
    recordLease(lease: BusinessLease): void;
}

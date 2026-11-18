import { type BusinessEndpoint } from './platform-fixed-domain.ts';
import { type BusinessLease, type ControlOperation, type HostPolicySnapshot, type LoginRevocation, type PhoneRegistration, type PlatformBusinessBinding, type PlatformErrorCode, type PlatformInstance } from '@dsh-mobile/protocol';
import { type PlatformControlTestCapability } from './platform-control-test-capability.ts';
import type { PlatformStore } from './platform-store.ts';
export { CONTROL_SCHEMA } from './platform-control-schema.ts';
type ControlStore = Pick<PlatformStore, 'db' | 'transaction' | 'audit' | 'origin' | 'issuer'>;
type Intent<T> = T extends ControlOperation ? Pick<T, 'operationId' | 'type' | 'expectedRevision' | 'payload'> : never;
export type ControlIntent = Intent<ControlOperation>;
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
    deliveries: ControlDelivery[];
    /** At most one explicitly requested result, in original cursor order. */
    reconciliation: ControlDeliveryResult[];
    /** Present only while the host is bound to a whole-domain fixed owner. */
    fixedOwnerCheckpoint?: {
        domainId: string;
        ownerId: string;
        policyRevision: number;
        controlCursor: number;
    };
    /** Enabled phone grants of the fixed owner in the applied policy, ordered by registration ID. */
    phoneBindings?: {
        bindingId: string;
        accountId: string;
        registrationId: string;
        deviceId: string;
        publicKey: string;
    }[];
}
/** Digest the result fields against the original host delivery, before authenticating the ACK body. */
export declare function controlAckResultDigest(hostId: string, delivery: Pick<ControlDelivery, 'operationId' | 'cursor' | 'desiredRevision'>, result: Omit<ControlAck, 'resultDigest'>): string;
/** Phase B control authority. Route handlers must verify current login and PoP within the outer transaction. */
export declare class PlatformControl {
    private readonly store;
    private readonly domains;
    private readonly fixture;
    constructor(store: ControlStore, fixture?: PlatformControlTestCapability);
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
    registerPhone(accountId: string, input: PhoneRegistrationInput): PhoneRegistration;
    hostKey(hostId: string): {
        publicKey: string;
        keyFingerprint: string;
    } | null;
    phoneKey(accountId: string, registrationId: string): {
        publicKey: string;
        keyFingerprint: string;
        deviceId: string;
    } | null;
    instances(accountId: string, admin?: boolean): PlatformInstance[];
    registrations(accountId: string, admin?: boolean): (PhoneRegistration & {
        revision: number;
    })[];
    private storedOperation;
    operation(actorAccountId: string, operationId: string): ControlOperation | null;
    private newOperation;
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
    }): PlatformBusinessBinding;
    private insertOperation;
    private localResult;
    private submitPhone;
    private submitHost;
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
    projectAccountPolicy(now: number, accountId: string): void;
    /** Project only hosts on which this login actually received a signed lease. */
    projectLoginRevocation(now: number, accountId: string, loginSessionId: string, revokedAt?: number): void;
    /** Live revocations for one login, for signing within the account transaction. */
    loginRevocations(loginSessionId: string): LoginRevocation[];
    private delivery;
    private materializeDelivery;
    private cleanupRevocations;
    /** One unconsumed head and one durable result for the supplied IDs, regardless of the requested limit. */
    poll(hostId: string, afterCursor?: number, limit?: number, reconcileOperationIds?: readonly string[]): ControlPoll;
    private writeOperation;
    ack(hostId: string, ack: ControlAck): ControlDeliveryResult;
    leaseEligibility(input: LeaseEligibilityInput): Omit<BusinessLease, 'leaseId'>;
    /** Called inside the signing transaction. Never publish a lease until the transaction commits. */
    recordLease(lease: BusinessLease): void;
}

import { type BotDshAuthEpoch, type BotDshConfigLease, type BotDshConfigLeaseRequest, type BotDshConfigPolicy, type BotDshGrantRequest, type BotDshHostGrant, type BotDshHostGrantView, type BotDshHostSummary, type BotDshHostsDirectory, type BotDshLeaseRequest, type HostPolicySnapshot, type BotTaskDirectory, type BotTaskLease, type BotTaskLeaseRequest, type PlatformSigned } from '@dsh-mobile/protocol';
import { type ControlStore, type HostRegistrationInput } from './platform-control-helpers.ts';
import { type BusinessEndpoint } from './platform-fixed-domain.ts';
type Projection = (now: number, id: string, restrictive: boolean) => void;
type GrantScope = {
    hostId: string;
} | {
    nodeId: string;
} | {
    accountId: string;
};
type GrantKey = {
    account_id: string;
    node_id: string;
    host_id: string;
};
type GrantRow = GrantKey & {
    status: 'enabled' | 'revoked';
    grant_epoch: number;
    revision: number;
    account_epoch: number;
    host_epoch: number;
    membership_epoch: number;
    node_epoch: number;
};
type HostAuthority = {
    host_id: string;
    display_name: string;
    display_alias: string | null;
    public_key: string;
    account_epoch: number;
    host_epoch: number;
    membership_epoch: number;
    applied_revision: number;
    domain_id: string;
    endpoint: string;
    tls_spki_sha256_b64: string;
};
/** The per-host delegation ledger shared by the App, host control, and Bot node control planes. */
export declare class PlatformBotDsh {
    private readonly store;
    private readonly projectHost;
    private projectNode?;
    constructor(store: ControlStore, projectHost: Projection);
    setNodeProjection(project: Projection): void;
    private get;
    private all;
    private node;
    private hosts;
    private appliedHost;
    private grant;
    private hostOwner;
    hasEnabledGrant(hostId: string): boolean;
    hasAppliedOwner(hostId: string, now: number): boolean;
    /** A full listener registration has to explicitly advertise the separate Bot endpoint. */
    reportEndpoint(hostId: string, endpoint: string | undefined, mobileEndpoint?: BusinessEndpoint): boolean;
    private hasTaskSchema;
    reportBotEndpoints(input: HostRegistrationInput, now: number): boolean;
    directory(accountId: string, now: number): BotDshHostsDirectory;
    setGrant(accountId: string, input: BotDshGrantRequest, now: number, requireHostSettled: () => void): BotDshHostGrantView;
    private revoke;
    adminRevoke(actorId: string, accountId: string, nodeId: string, hostId: string, expectedRevision: number): void;
    activeForConsole(accountId: string, now: number): ({
        configPolicy: null;
        nodeId: string;
        hostId: string;
        name: string;
        revision: number;
    } | {
        configPolicy: {
            acknowledged: boolean;
            mandatory: boolean;
            revision: number;
        };
        nodeId: string;
        hostId: string;
        name: string;
        revision: number;
    })[];
    /** Revoke changed authority in the mutation transaction; a later re-enable requires fresh owner consent. */
    reconcile(now: number, scope: GrantScope, projectHosts: boolean, endpointChanged?: boolean): void;
    refreshNodeForHost(hostId: string, now: number, restrictive: boolean, endpointWithdrawn?: boolean): void;
    hostGrants(hostId: string): BotDshHostGrant[];
    getConfigPolicy(accountId: string, nodeId: string, hostId: string): BotDshConfigPolicy | undefined;
    private configTarget;
    setConfigPolicy(actorId: string, input: {
        accountId: string;
        nodeId: string;
        hostId: string;
        mandatory: boolean;
        expectedRevision: number;
        expectedGrantRevision: number;
    }): BotDshConfigPolicy;
    private botAuthorizedForAccount;
    /** Null means the node has no DSH dispatch permission; an empty list carries no host metadata. */
    nodeHosts(accountId: string, nodeId: string, now: number): BotDshHostSummary[] | null;
    checkAppliedGrant(nodeId: string, nodeKeyFingerprint: string, input: Pick<BotDshLeaseRequest, 'accountId' | 'hostId' | 'grantEpoch'>, now: number): {
        host: HostAuthority;
        policy: HostPolicySnapshot;
        authEpoch: BotDshAuthEpoch;
        row: GrantRow;
    };
    taskDirectory(nodeId: string, nodeKeyFingerprint: string, input: BotDshLeaseRequest, now: number): BotTaskDirectory;
    taskLease(nodeId: string, nodeKeyFingerprint: string, input: BotTaskLeaseRequest, now: number): BotTaskLease;
    lease(nodeId: string, nodeKeyFingerprint: string, input: BotDshLeaseRequest, now: number): PlatformSigned<'bot-dsh-lease'>['payload'];
    /** Issue paired ordinary + config leases from a single authorization snapshot (CET-055). */
    issueConfigLeasePair(nodeId: string, nodeKeyFingerprint: string, input: BotDshConfigLeaseRequest, now: number): {
        ordinary: PlatformSigned<'bot-dsh-lease'>['payload'];
        configFor: (pairedLeaseDigest: string) => BotDshConfigLease;
    };
}
export {};

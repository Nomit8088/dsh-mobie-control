import { type BotDshGrantRequest, type BotDshHostGrant, type BotDshHostGrantView, type BotDshHostSummary, type BotDshHostsDirectory, type BotDshLeaseRequest, type PlatformSigned } from '@dsh-mobile/protocol';
import { type ControlStore } from './platform-control-helpers.ts';
import { type BusinessEndpoint } from './platform-fixed-domain.ts';
type Projection = (now: number, id: string, restrictive: boolean) => void;
type GrantScope = {
    hostId: string;
} | {
    nodeId: string;
} | {
    accountId: string;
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
    directory(accountId: string, now: number): BotDshHostsDirectory;
    setGrant(accountId: string, input: BotDshGrantRequest, now: number, requireHostSettled: () => void): BotDshHostGrantView;
    private revoke;
    adminRevoke(actorId: string, accountId: string, nodeId: string, hostId: string, expectedRevision: number): void;
    activeForConsole(accountId: string): {
        nodeId: string;
        hostId: string;
        name: string;
        revision: number;
    }[];
    /** Revoke changed authority in the mutation transaction; a later re-enable requires fresh owner consent. */
    reconcile(now: number, scope: GrantScope, projectHosts: boolean, endpointChanged?: boolean): void;
    refreshNodeForHost(hostId: string, now: number, restrictive: boolean, endpointWithdrawn?: boolean): void;
    hostGrants(hostId: string): BotDshHostGrant[];
    /** Null means the node has no DSH dispatch permission; an empty list carries no host metadata. */
    nodeHosts(accountId: string, nodeId: string, now: number): BotDshHostSummary[] | null;
    lease(nodeId: string, nodeKeyFingerprint: string, input: BotDshLeaseRequest, now: number): PlatformSigned<'bot-dsh-lease'>['payload'];
}
export {};

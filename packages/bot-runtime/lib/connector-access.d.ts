import { type BotAccountPermissions, type BotConnectorAccessReason, type BotConnectorAccessResponse, type BotConnectorApp, type BotConnectorBlockedBy, type BotConnectorChangedFrame, type BotConnectorConnectionState, type BotConnectorPolicy, type BotConnectorResource, type BotConnectorTarget, type BotConnectorUpstreamSummary, type BotErrorCode } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { BotConnectorActor } from "./google-connections.ts";
import { ConnectorAccessStore } from "./connector-access-store.ts";
import type { SpaceToolGate } from "./engine/space-tools.ts";
export type ConnectorScene = "private" | "personal_group" | "multi_account_group" | "schedule" | "personal_direct" | "unknown";
export interface EligibleBotSummary {
    readonly botId: string;
    readonly displayName: string;
}
export interface ConnectorAdapterSlotStatus {
    readonly target: BotConnectorTarget;
    readonly configured: boolean;
    readonly connection: BotConnectorConnectionState;
    /** Matches `connector_slots.generation` when connected and initialized by CET-079. */
    readonly generation?: string;
    readonly accountLabel?: string;
    readonly instanceLabel?: string;
    readonly upstream: BotConnectorUpstreamSummary;
    /** Actions actually backed by verified third-party credentials/grants, keyed by service. */
    readonly grantedActionsByService: ReadonlyMap<string, ReadonlySet<string>>;
    /** Rule/catalog version string for execution snapshot binding (e.g. MCP rule version). */
    readonly ruleVersion?: string;
}
export interface ConnectorAdapterAuthRequirement {
    readonly requiresAuth: boolean;
    readonly upstreamAdded: readonly string[];
}
export interface ConnectorAccessAdapter {
    readonly app: BotConnectorApp;
    listTargets(actor: BotConnectorActor): readonly BotConnectorTarget[];
    getSlotStatus(actor: BotConnectorActor, target: BotConnectorTarget): ConnectorAdapterSlotStatus | null;
    checkAuthRequirement(actor: BotConnectorActor, target: BotConnectorTarget, policy: BotConnectorPolicy, activePolicies: ReadonlyMap<string, BotConnectorPolicy>, email?: string): ConnectorAdapterAuthRequirement;
    disconnectSlot(session: BotSessionActor, target: BotConnectorTarget): Promise<void> | void;
    cancelAuthAttempt?(attemptId: string): void;
}
export interface ConnectorExecutionSnapshot {
    readonly ownerKey: string;
    readonly slotKey: string;
    readonly app: BotConnectorApp;
    readonly instance: string;
    readonly generation: string;
    readonly service: string;
    readonly serviceRev: number;
    readonly botId: string;
    readonly appExceptionRev: number;
    readonly serviceExceptionRev: number;
    readonly accountEpoch: number;
    readonly nodeEpoch: number;
    readonly botGrantEpoch: number;
    readonly scene: ConnectorScene;
    readonly spaceId: string | null;
    readonly ruleVersion: string;
    readonly resource: BotConnectorResource;
}
export type ConnectorResolveResult = {
    readonly allowed: true;
    readonly effectiveActions: readonly string[];
    readonly requiresApproval: boolean;
    readonly policy: BotConnectorPolicy;
    readonly snapshot: ConnectorExecutionSnapshot;
} | {
    readonly allowed: false;
    readonly reason: BotConnectorAccessReason;
    readonly blocked: boolean;
    readonly blockedBy?: BotConnectorBlockedBy;
    readonly effectiveActions: readonly string[];
};
export interface PendingAuthDraft {
    readonly ownerKey: string;
    readonly operationId: string;
    readonly ownerSessionKey: string;
    readonly target: BotConnectorTarget;
    readonly expectedRevision: number;
    readonly digest: string;
    readonly policy: BotConnectorPolicy;
    readonly email?: string;
    readonly expiresAt: number;
    activeAttemptId: string | null;
}
export interface ConnectorAccessServiceOptions {
    readonly store: ConnectorAccessStore;
    readonly platformId: string;
    readonly platformOrigin: string;
    readonly now: () => number;
    readonly assertSessionAccess: (session: BotSessionActor) => BotAccountPermissions;
    readonly listEligibleBots: (accountId: string, nodeId: string) => readonly EligibleBotSummary[];
    readonly isBotEligible: (accountId: string, botId: string) => boolean;
    readonly countPendingCards?: (owner: {
        accountId: string;
        nodeId: string;
        target: BotConnectorTarget;
        service?: string;
        botId?: string;
    }) => number;
    readonly countKnownSchedules?: (owner: {
        accountId: string;
        nodeId: string;
        botId?: string;
    }) => {
        count: number;
        morePossible: boolean;
    };
    readonly onRevoked?: (event: {
        accountId: string;
        nodeId: string;
        target: BotConnectorTarget;
        service?: string;
        botId?: string;
        disconnected?: boolean;
    }) => void;
    readonly onChanged?: (accountId: string, nodeId: string, frame: BotConnectorChangedFrame) => void;
}
export declare class ConnectorAccessService {
    #private;
    private readonly options;
    constructor(options: ConnectorAccessServiceOptions);
    get store(): ConnectorAccessStore;
    registerAdapter(adapter: ConnectorAccessAdapter): void;
    ownerKey(actor: Pick<BotConnectorActor, "nodeId" | "accountId">): string;
    slotKey(actor: Pick<BotConnectorActor, "nodeId" | "accountId">, target: BotConnectorTarget): string;
    expireInFlightOnStartup(): number;
    close(): void;
    private authKey;
    private sweepExpired;
    private cancelInFlightForSlot;
    /**
     * Authoritative single point of decision for every Bot connector access across
     * private chat, personal groups, schedules, spaces, static/dynamic tools, and views.
     */
    resolve(input: {
        readonly actor: BotConnectorActor;
        readonly target: BotConnectorTarget;
        readonly service: string;
        readonly action?: string;
        readonly resourceId?: string;
        readonly scene: ConnectorScene;
        readonly spaceGate?: SpaceToolGate;
        readonly permissions?: BotAccountPermissions;
        readonly skipEligibilityCheck?: boolean;
    }): ConnectorResolveResult;
    /** Re-validates a previously captured execution snapshot against current live state. */
    matchesSnapshot(actor: BotConnectorActor, snapshot: ConnectorExecutionSnapshot, action: string, resourceId?: string, spaceGate?: SpaceToolGate): boolean;
    /** Durable history/context dependency version for a specific Bot and service. */
    serviceDependencyVersion(actor: BotConnectorActor, target: BotConnectorTarget, service: string): string;
    /** Called by adapters when an upstream token refresh narrows scopes. */
    handleUpstreamScopeShrink(actor: Pick<BotConnectorActor, "nodeId" | "accountId">, target: BotConnectorTarget, allowedActionsByService: ReadonlyMap<string, ReadonlySet<string>>): void;
    /** Called by MCP adapter when server URL/identity/credentials change. */
    /** Initializes a default read-only service policy for non-OAuth slots created directly (e.g. Bearer/Headers/None MCP). */
    ensureDefaultServicePolicy(actor: Pick<BotConnectorActor, "nodeId" | "accountId">, target: BotConnectorTarget, policy: BotConnectorPolicy): void;
    handleConfigMutation(actor: Pick<BotConnectorActor, "nodeId" | "accountId">, target: BotConnectorTarget): {
        revision: number;
        generation: string;
    };
    /** Claims a pending `needs_auth` operation when the dedicated auth RPC (`start` / `connect` / `token` / `oauth_start`) is invoked. */
    claimAuthOperation(session: BotSessionActor, operationId: string, target: BotConnectorTarget, attemptId?: string): PendingAuthDraft;
    /** Returns active policies for a slot (used by Google OAuth to compute exact minimal union of retained services + requested change). */
    getActivePoliciesForSlot(actor: Pick<BotConnectorActor, "nodeId" | "accountId">, target: BotConnectorTarget): Map<string, BotConnectorPolicy>;
    /** Commits a `needs_auth` operation once third-party auth completes with verified scopes/credentials. */
    completeAuthOperation(input: {
        readonly ownerKey: string;
        readonly accountId: string;
        readonly nodeId: string;
        readonly operationId: string;
        readonly target: BotConnectorTarget;
        readonly grantedActionsByService: ReadonlyMap<string, ReadonlySet<string>>;
        readonly newGeneration?: string;
        readonly shrinkMissingRetained?: boolean;
    }): {
        readonly revision: number;
        readonly generation: string;
    };
    failAuthOperation(ownerKey: string, operationId: string, state: "cancelled" | "expired" | "failed" | "unknown", code?: BotErrorCode): void;
    private emitChanged;
    rpc(session: BotSessionActor, raw: unknown): Promise<BotConnectorAccessResponse>;
    private handleList;
    private handlePreview;
    private handleApply;
    private handleStatus;
    private handleCancel;
}

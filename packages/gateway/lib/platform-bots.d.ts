import { DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS, type AppBotsResponse, type BotAccountPermissions, type BotAccountPolicyStatus, type BotAccountQuotas, type BotAccountUsageItem, type BotApprovalStatus, type BotAuthEpoch, type BotConnectResponse, type BotLocalReviewDetails, type BotLocalReviewReceipt, type BotLocalReviewSaveResult, type BotLoginRevocation, type BotModelMetadata, type BotNodeCapabilitiesReport, type BotNodeControlAckRequest, type BotNodeControlDelivery, type BotNodeControlPollResponse, type BotNodeHttpChallenge, type BotNodePolicySnapshot, type BotNodePresence, type BotNodeProofPurpose, type BotNodeRegisterResponse, type BotNodeReportResponse, type BotNodeStatus, type BotNodeUsageReportResponse, type BotPersonalAppDirectory, type BotPersonalAvatar, type BotPersonalItem, type BotPersonalMutation, type BotPersonalNodeSyncRequest, type BotPersonalNodeSyncResponse, type BotPersonalState, type BotTransportKind } from '@dsh-mobile/protocol';
import { PlatformBotGroups } from './platform-bot-groups.ts';
import { PlatformBotSpaces } from './platform-bot-spaces.ts';
import type { PlatformControl } from './platform-control.ts';
import { type PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';
export declare const BOT_NODE_ALIAS_MAX_LENGTH = 128;
export type BotNodeProofIdentity = {
    nodeId: string;
    publicKey: string;
    keyFingerprint: string;
};
export type BotNodeProofRequest = {
    method: 'POST' | 'GET';
    path: string;
    bodyDigest: string;
    purpose: BotNodeProofPurpose;
};
/** Timeline read is a strict projection of the existing DSH dispatch grant. It never enables writes, files or queue access. */
export declare function projectBotDshTimelineRead(accountEnabled: boolean, dshDispatch: boolean, nodeSupportsDshDispatch: boolean): boolean;
export declare function botUtcDayKey(ms: number): string;
export interface AccountBotPolicySettings {
    readonly nodeId: string;
    readonly status: BotAccountPolicyStatus;
    readonly canCreate: boolean;
    readonly limit: number;
    readonly permissions: BotAccountPermissions;
    readonly allowedModels: readonly string[];
    readonly defaultModel: string | null;
    readonly quotas: BotAccountQuotas;
    readonly revision: number;
    readonly updatedAt: number;
}
export interface SetAccountBotPolicyInput {
    readonly nodeId: string;
    readonly status: BotAccountPolicyStatus;
    readonly canCreate: boolean;
    readonly limit: number;
    readonly permissions: BotAccountPermissions;
    readonly allowedModels: readonly string[];
    readonly defaultModel: string | null;
    readonly quotas: BotAccountQuotas;
    readonly expectedRevision: number;
}
export interface AccountBotNodeChoice {
    readonly nodeId: string;
    readonly nodeName: string;
    readonly online: boolean;
    readonly capabilities: BotNodeCapabilitiesReport | null;
    readonly models: readonly BotModelMetadata[];
}
export interface AccountBotItemView {
    readonly nodeId: string;
    readonly nodeName: string;
    readonly botId: string;
    readonly ownerAccountId: string;
    readonly displayName: string;
    readonly avatar: BotPersonalAvatar;
    readonly state: BotPersonalState;
    readonly createdAt: number;
    readonly revision: number;
    readonly operationId: string;
    readonly applied: boolean;
}
export interface AccountBotManagementView {
    readonly policy: AccountBotPolicySettings | null;
    readonly used: number;
    readonly dayKey: string;
    readonly usageToday: BotAccountUsageItem | null;
    readonly nodes: readonly AccountBotNodeChoice[];
    readonly bots: readonly AccountBotItemView[];
}
export interface BotOperationRecord {
    readonly operationId: string;
    readonly nodeId: string;
    readonly type: 'bot.node.approval.set' | 'bot.node.status.set' | 'bot.node.key.rotate';
    readonly actorId: string;
    readonly payload: Record<string, unknown>;
    readonly status: 'pending_sync' | 'applied' | 'failed' | 'unknown';
    readonly desiredRevision: number;
    readonly requestedAt: number;
    readonly updatedAt: number;
}
export interface ConsoleBotNodeView {
    readonly nodeId: string;
    readonly displayName: string;
    readonly reportedName: string;
    readonly alias: string | null;
    readonly keyFingerprint: string;
    readonly transport: BotTransportKind;
    readonly endpoint: string;
    readonly approval: BotApprovalStatus;
    readonly status: BotNodeStatus;
    readonly nodeEpoch: number;
    readonly desiredRevision: number;
    readonly appliedRevision: number;
    readonly policy: 'unconfirmed' | 'current' | 'expired';
    readonly contact: 'online' | 'offline' | 'unknown';
    readonly lastContactAt: number | null;
    readonly runtimeVersion: string;
    readonly capabilities: BotNodeCapabilitiesReport | null;
    readonly models: readonly BotModelMetadata[];
    readonly reportRevision: number;
    readonly reportedAt: number | null;
    readonly personalBotCount: number;
    readonly assignedAccountCount: number;
}
export interface BotConnectInput {
    readonly accountId: string;
    readonly loginSessionId: string;
    readonly deviceId: string;
    readonly deviceKeyFingerprint: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly registrationId: string;
}
type BotConnectionIdentity = Omit<BotConnectInput, 'nodeId' | 'botId'>;
export interface BotPushSubjectEligibility {
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly registrationId: string;
    readonly deviceId: string;
    readonly deviceKeyFingerprint: string;
    readonly loginSessionId: string;
    readonly loginAbsoluteExpiresAt: number;
    readonly policyRevision: number;
    readonly policyExpiresAt: number;
    readonly authEpoch: BotAuthEpoch;
}
export interface BotWebhookAccountEligibility {
    readonly accountEpoch: number;
    readonly nodeEpoch: number;
    readonly grantEpoch: number;
    readonly policyRevision: number;
    readonly policyExpiresAt: number;
}
export declare class PlatformBotProofs {
    private readonly store;
    constructor(store: PlatformStore);
    private buildChallenge;
    create(request: BotNodeProofRequest, identity: () => BotNodeProofIdentity): BotNodeHttpChallenge;
    private verify;
    consume<T>(id: string, proof: unknown, request: BotNodeProofRequest, identity: () => BotNodeProofIdentity, fn: (now: number) => T): T;
}
export declare class PlatformBots {
    readonly groups: PlatformBotGroups;
    readonly spaces: PlatformBotSpaces;
    private readonly review;
    private readonly store;
    private readonly control;
    private readonly signing?;
    private readonly nodeContacts;
    private readonly waiters;
    constructor(store: PlatformStore, control: PlatformControl, signing?: PlatformSigning);
    private get;
    private all;
    private run;
    private notifyNode;
    waitForNodeActivity(nodeId: string, timeoutMs: number, signal?: AbortSignal): Promise<void>;
    noteNodeContact(nodeId: string, now: number): void;
    nodePresence(nodeId: string, now: number): BotNodePresence;
    private account;
    private activeAccount;
    private admin;
    private login;
    private nodeRow;
    private requireNode;
    private nodeRegisterView;
    nodeKey(nodeId: string): {
        publicKey: string;
        keyFingerprint: string;
    } | null;
    approvedNodeKey(nodeId: string): {
        publicKey: string;
        keyFingerprint: string;
    } | null;
    registerNode(rawInput: unknown): BotNodeRegisterResponse;
    setNodeAlias(actorId: string, nodeId: string, value: string): void;
    private parseStoredOperation;
    private checkOperationReplay;
    private recordOperation;
    private nodeCatalog;
    private parseAccountPolicyRow;
    private deriveCapabilityPacks;
    private buildPolicySnapshot;
    private persistPolicySnapshot;
    private enqueuePolicy;
    private checkNodeRevision;
    approveNode(actorId: string, input: {
        operationId: string;
        nodeId: string;
        approved: boolean;
        expectedRevision: number;
    }): BotOperationRecord;
    setNodeStatus(actorId: string, input: {
        operationId: string;
        nodeId: string;
        status: BotNodeStatus;
        expectedRevision: number;
    }): BotOperationRecord;
    rotateNodeKey(actorId: string, input: {
        operationId: string;
        nodeId: string;
        publicKey: string;
        expectedRevision: number;
    }): BotOperationRecord;
    reportReviewStatus(nodeId: string, rawInput: unknown, now: number, challengeAt?: number): BotLocalReviewReceipt;
    reviewDetails(actorId: string, nodeId: string, now: number): BotLocalReviewDetails;
    setReview(actorId: string, nodeId: string, rawInput: unknown): BotLocalReviewSaveResult;
    reportCatalog(nodeId: string, rawInput: unknown, now: number, challengeAt?: number): BotNodeReportResponse;
    reportUsage(nodeId: string, rawInput: unknown, now: number): BotNodeUsageReportResponse;
    accountHasEnabledBotGrant(accountId: string): boolean;
    projectAccountPolicy(now: number, accountId: string, parentOperationId?: string): void;
    projectGroupDisplayName(accountId: string, now: number): void;
    projectPhoneChange(now: number, accountId: string, _registrationId: string, restrictive: boolean, parentOperationId?: string): void;
    projectLoginRevocation(now: number, accountId: string, loginSessionId: string, revokedAt?: number, parentOperationId?: string): void;
    loginRevocations(loginSessionId: string): BotLoginRevocation[];
    private sharedGroupCompatible;
    /** Never send an unsupported extension, even on redelivery or reconciliation. */
    private policyCompatible;
    private signOutboxDelivery;
    sharedGroupPollWait(nodeId: string, waitMs: number): number;
    private pendingRestriction;
    private cleanupGroupRenewals;
    private cleanupRevocations;
    appliedSnapshot(nodeId: string, revision?: number): BotNodePolicySnapshot | null;
    poll(nodeId: string, afterCursor: number, reconcileOperationIds: readonly string[], now: number): BotNodeControlPollResponse;
    ack(nodeId: string, rawAck: unknown, now: number): {
        delivery: BotNodeControlDelivery;
        ack: BotNodeControlAckRequest;
    };
    private personalBot;
    private accountPolicyRow;
    private personalCount;
    private personalRows;
    private personalItem;
    private personalNodeAvailable;
    private personalNodeHasCapacity;
    personalAppDirectory(accountId: string, now: number): BotPersonalAppDirectory;
    accountBotSummary(accountId: string, now: number): Omit<AccountBotManagementView, 'nodes' | 'bots'>;
    accountBotView(accountId: string, now: number): AccountBotManagementView;
    userBotPage(actorId: string, requestedPage: number, scope?: string): {
        items: {
            nodeId: string;
            nodeName: string;
            botId: string;
            ownerAccountId: string;
            displayName: string;
            avatar: "whale:slate" | "whale:blue" | "whale:teal" | "whale:amber" | "whale:rose" | "whale:violet" | "wave:slate" | "wave:blue" | "wave:teal" | "wave:amber" | "wave:rose" | "wave:violet" | "star:slate" | "star:blue" | "star:teal" | "star:amber" | "star:rose" | "star:violet" | "moon:slate" | "moon:blue" | "moon:teal" | "moon:amber" | "moon:rose" | "moon:violet" | "leaf:slate" | "leaf:blue" | "leaf:teal" | "leaf:amber" | "leaf:rose" | "leaf:violet" | "spark:slate" | "spark:blue" | "spark:teal" | "spark:amber" | "spark:rose" | "spark:violet" | "bun:slate" | "bun:blue" | "bun:teal" | "bun:amber" | "bun:rose" | "bun:violet" | "relay:slate" | "relay:blue" | "relay:teal" | "relay:amber" | "relay:rose" | "relay:violet" | "penguin:slate" | "penguin:blue" | "penguin:teal" | "penguin:amber" | "penguin:rose" | "penguin:violet" | "nailoong:slate" | "nailoong:blue" | "nailoong:teal" | "nailoong:amber" | "nailoong:rose" | "nailoong:violet" | "gemini:slate" | "gemini:blue" | "gemini:teal" | "gemini:amber" | "gemini:rose" | "gemini:violet" | "grok:slate" | "grok:blue" | "grok:teal" | "grok:amber" | "grok:rose" | "grok:violet" | "kit-t:slate" | "kit-t:blue" | "kit-t:teal" | "kit-t:amber" | "kit-t:rose" | "kit-t:violet";
            state: "ready" | "failed" | "disabled" | "preparing" | "deleting" | "deleted";
            createdAt: number;
            revision: number;
            operationId: string;
            applied: boolean;
        }[];
        total: number;
        pages: number;
        page: number;
        scope: string | undefined;
    };
    setAccountBotPolicy(actorId: string, accountId: string, input: SetAccountBotPolicyInput): {
        policy: AccountBotPolicySettings;
        isFirstEnableForAccount: boolean;
    };
    private recordPersonalOperation;
    private stopPersonalAccess;
    mutatePersonalBot(accountId: string, input: BotPersonalMutation, now: number): BotPersonalItem;
    private updatePersonalItem;
    disablePersonalBot(actorId: string, ownerId: string, nodeId: string, botId: string, expectedRevision: number, operationId: string): void;
    enablePersonalBot(actorId: string, ownerId: string, nodeId: string, botId: string, expectedRevision: number, operationId: string): void;
    syncPersonalBots(nodeId: string, input: BotPersonalNodeSyncRequest, now: number): BotPersonalNodeSyncResponse;
    private ackPersonalBot;
    private publishPersonalBot;
    private reconcilePersonalPolicy;
    appBots(accountId: string, now: number): AppBotsResponse;
    private evaluateConnectionIdentity;
    private evaluateBotAccess;
    botConnect(input: BotConnectInput, now: number): BotConnectResponse;
    groupConnect(input: BotConnectionIdentity & {
        groupId: string;
    }, now: number): BotConnectResponse;
    private issueBotConnection;
    botPushPolicy(nodeId: string, now: number): BotNodePolicySnapshot;
    botPushSubjectEligibility(input: BotConnectInput, now: number): BotPushSubjectEligibility;
    botWebhookAccountEligibility(nodeId: string, botId: string, accountId: string, now: number): BotWebhookAccountEligibility | null;
    botDisplayName(nodeId: string, botId: string): string;
    consoleBotNodes(actorId: string, now: number): ConsoleBotNodeView[];
}
export { DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS };

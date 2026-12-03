import { type AppBotsResponse, type BotApprovalStatus, type BotAuthEpoch, type BotCapabilityPack, type BotConnectResponse, type BotDefinitionStatus, type BotGrantRole, type BotGrantStatus, type BotLease, type BotLoginRevocation, type BotNodeControlAckRequest, type BotNodeControlDelivery, type BotNodeControlPollResponse, type BotNodeHttpChallenge, type BotNodePolicySnapshot, type BotNodePresence, type BotNodeProofPurpose, type BotNodeRegisterResponse, type BotNodeReportResponse, type BotNodeStatus, type BotPersonalAppDirectory, type BotPersonalItem, type BotPersonalMutation, type BotPersonalNodeSyncRequest, type BotPersonalNodeSyncResponse, type BotPersonalState, type BotTransportKind } from '@dsh-mobile/protocol';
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
export type PersonalBotAccountSettings = {
    nodeId: string;
    templateId: string;
    limit: number;
    enabled: boolean;
    revision: number;
};
export type PersonalBotAccountView = {
    settings: PersonalBotAccountSettings | null;
    used: number;
    nodes: readonly {
        nodeId: string;
        nodeName: string;
        templateId: string;
    }[];
    bots: readonly {
        nodeId: string;
        botId: string;
        templateId: string;
        state: BotPersonalState;
        createdAt: number;
        revision: number;
        operationId: string;
        applied: boolean;
    }[];
};
export interface BotOperationRecord {
    readonly operationId: string;
    readonly nodeId: string;
    readonly type: 'bot.node.approval.set' | 'bot.node.status.set' | 'bot.node.key.rotate' | 'bot.grant.set';
    readonly actorId: string;
    readonly payload: Record<string, unknown>;
    readonly status: 'pending_sync' | 'applied' | 'failed' | 'unknown';
    readonly desiredRevision: number;
    readonly requestedAt: number;
    readonly updatedAt: number;
}
export interface ConsoleBotView {
    readonly nodeId: string;
    readonly botId: string;
    readonly displayName: string;
    readonly description: string;
    readonly avatar: string | null;
    readonly status: BotDefinitionStatus;
    readonly definitionRevision: number;
    readonly capabilityPacks: readonly BotCapabilityPack[];
    readonly allowedModels: readonly string[];
    readonly reportedAt: number;
    readonly grants: readonly {
        readonly accountId: string;
        readonly role: BotGrantRole;
        readonly status: BotGrantStatus;
        readonly grantEpoch: number;
        readonly revision: number;
        readonly applied: boolean;
    }[];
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
    readonly personalBotCount: number;
    readonly bots: readonly ConsoleBotView[];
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
    private buildPolicySnapshot;
    private persistPolicySnapshot;
    private enqueuePolicy;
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
    reportCatalog(nodeId: string, rawInput: unknown, now: number): BotNodeReportResponse;
    accountHasEnabledBotGrant(accountId: string): boolean;
    setBotGrant(actorId: string, input: {
        operationId: string;
        nodeId: string;
        botId: string;
        accountId: string;
        role?: BotGrantRole;
        status: BotGrantStatus;
    }): {
        operation: BotOperationRecord;
        isFirstGrantForAccount: boolean;
    };
    projectAccountPolicy(now: number, accountId: string, parentOperationId?: string): void;
    projectPhoneChange(now: number, accountId: string, _registrationId: string, restrictive: boolean, parentOperationId?: string): void;
    projectLoginRevocation(now: number, accountId: string, loginSessionId: string, revokedAt?: number, parentOperationId?: string): void;
    loginRevocations(loginSessionId: string): BotLoginRevocation[];
    private signOutboxDelivery;
    private cleanupRevocations;
    appliedSnapshot(nodeId: string, revision?: number): BotNodePolicySnapshot | null;
    poll(nodeId: string, afterCursor: number, reconcileOperationIds: readonly string[], now: number): BotNodeControlPollResponse;
    ack(nodeId: string, rawAck: unknown, now: number): {
        delivery: BotNodeControlDelivery;
        ack: BotNodeControlAckRequest;
    };
    private personalBot;
    private personalAccount;
    private personalCount;
    private personalRows;
    private personalItem;
    private personalTemplate;
    private personalNodeAvailable;
    private personalNodeHasCapacity;
    personalAppDirectory(accountId: string, now: number): BotPersonalAppDirectory;
    personalAccountView(accountId: string, now: number): PersonalBotAccountView;
    setPersonalBotAccount(actorId: string, accountId: string, input: Omit<PersonalBotAccountSettings, 'revision'> & {
        expectedRevision: number;
    }): void;
    private recordPersonalOperation;
    private stopPersonalAccess;
    mutatePersonalBot(accountId: string, input: BotPersonalMutation, now: number): BotPersonalItem;
    private updatePersonalItem;
    disablePersonalBot(actorId: string, ownerId: string, nodeId: string, botId: string, expectedRevision: number, operationId: string): void;
    syncPersonalBots(nodeId: string, input: BotPersonalNodeSyncRequest, now: number): BotPersonalNodeSyncResponse;
    private ackPersonalBot;
    private publishPersonalBot;
    private reconcilePersonalPolicy;
    appBots(accountId: string, now: number): AppBotsResponse;
    private evaluateBotAccess;
    botConnect(input: BotConnectInput, now: number): BotConnectResponse;
    botPushPolicy(nodeId: string, now: number): BotNodePolicySnapshot;
    botPushSubjectEligibility(input: BotConnectInput, now: number): BotPushSubjectEligibility;
    authorizeConnectionSearch(lease: BotLease, now: number): void;
    botWebhookAccountEligibility(nodeId: string, botId: string, accountId: string, now: number): BotWebhookAccountEligibility | null;
    botDisplayName(nodeId: string, botId: string): string;
    consoleBotNodes(actorId: string, now: number): ConsoleBotNodeView[];
}

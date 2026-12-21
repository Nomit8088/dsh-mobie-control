import type { DatabaseSync } from "node:sqlite";
import { type BotGroupChainStatus, type BotGroupMember, type BotGroupMemoryItem, type BotGroupMessage, type BotGroupRecord, type BotMemoryCategory, type BotMemorySource, type BotSharedGroupPolicy } from "@dsh-mobile/protocol";
export interface GroupCreateInput {
    readonly groupId?: string;
    readonly nodeId: string;
    readonly ownerAccountId: string;
    readonly title: string;
    readonly visibilityMode?: BotGroupRecord["visibilityMode"];
    readonly routingMode?: BotGroupRecord["routingMode"];
    readonly maxChainReplies?: number;
    readonly quotaMode?: BotGroupRecord["quotaMode"];
    readonly botIds: readonly string[];
    readonly now?: number;
}
export interface GroupUpdatePatch {
    readonly title?: string;
    readonly routingMode?: BotGroupRecord["routingMode"];
    readonly maxChainReplies?: number;
    readonly quotaMode?: BotGroupRecord["quotaMode"];
    readonly status?: Exclude<BotGroupRecord["status"], "deleted">;
    readonly botIds?: readonly string[];
    readonly now?: number;
}
export type GroupMessageInput = Omit<BotGroupMessage, "seq" | "messageId" | "createdAt"> & {
    /** Local provenance only, never serialized on the wire. */
    readonly toolFree?: boolean;
    readonly messageId?: string;
    readonly createdAt?: number;
};
export interface GroupMessagePage {
    readonly items: BotGroupMessage[];
    readonly nextSeq?: number;
    readonly hasMore: boolean;
}
export interface GroupSummaryRecord {
    readonly groupId: string;
    readonly throughSeq: number;
    readonly text: string;
    readonly updatedAt: number;
}
export interface GroupChainRecord {
    readonly groupId: string;
    readonly chainId: string;
    readonly requestId: string;
    readonly requestFingerprint: string;
    readonly triggerAccountId: string;
    readonly groupRevision: number;
    readonly userMessageId: string;
    readonly userMessageSeq: number;
    readonly status: "active" | BotGroupChainStatus;
    readonly replyCount: number;
    readonly errorCode?: string;
    readonly errorMessage?: string;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface GroupChainBeginInput {
    readonly groupId: string;
    readonly chainId: string;
    readonly requestId: string;
    readonly requestFingerprint: string;
    readonly expectedRevision: number;
    readonly chatOnly?: boolean;
    readonly message: Omit<GroupMessageInput, "groupId" | "chainId" | "senderKind"> & {
        readonly senderKind: "account";
    };
    readonly now?: number;
}
export type BeginGroupChainResult = {
    readonly kind: "created";
    readonly record: GroupChainRecord;
    readonly message: BotGroupMessage;
} | {
    readonly kind: "in_flight" | "settled";
    readonly record: GroupChainRecord;
    readonly message?: BotGroupMessage;
} | {
    readonly kind: "conflict";
    readonly record: GroupChainRecord;
} | {
    readonly kind: "busy";
    readonly activeChainId: string;
};
export interface GroupMemoryWriteOptions {
    readonly groupId: string;
    readonly category?: BotMemoryCategory;
    readonly key?: string | null;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
    readonly locked?: boolean;
    readonly source?: BotMemorySource;
    readonly confidence?: number;
    readonly actor: "user" | "member" | "ai";
    readonly maxPerScope?: number;
    readonly now?: number;
}
export interface GroupMemoryUpsertInput extends GroupMemoryWriteOptions {
    readonly memoryId?: string;
    readonly content: string;
}
export interface GroupMemoryEditInput extends GroupMemoryWriteOptions {
    readonly memoryId: string;
    readonly content?: string;
}
export interface GroupMemoryUpsertResult {
    readonly item: BotGroupMemoryItem;
    readonly created: boolean;
    readonly previous?: BotGroupMemoryItem;
}
/** Trusted ledger storage. User-facing callers resolve node and account access before using a group ID. */
export declare class BotGroupStore {
    #private;
    constructor(db: DatabaseSync);
    private runTransaction;
    getGroup(groupId: string): BotGroupRecord | null;
    getSharedGroupEpoch(groupId: string): number | null;
    getSharedGroupMembershipRevision(groupId: string): number | null;
    private getSharedProjection;
    /** Apply a complete Gateway projection. Its savepoint also supports use inside a signed-policy transaction. */
    applySharedGroups(nodeId: string, groups: readonly BotSharedGroupPolicy[], now?: number): string[];
    getOwnedGroup(nodeId: string, ownerAccountId: string, groupId: string): BotGroupRecord | null;
    listGroups(nodeId: string, ownerAccountId: string, options?: {
        readonly includeArchived?: boolean;
    }): BotGroupRecord[];
    private requireGroup;
    createGroup(input: GroupCreateInput): BotGroupRecord;
    listMembers(groupId: string, options?: {
        readonly includeRemoved?: boolean;
    }): BotGroupMember[];
    updateGroup(groupId: string, expectedRevision: number, patch: GroupUpdatePatch): BotGroupRecord;
    private setBotMembers;
    /** Latest persisted sender label for a Bot in this group, used to keep deleted members readable. */
    getLatestBotSenderName(groupId: string, botId: string): string | undefined;
    /** Account-scoped grant removal can run inside the ledger's operation transaction. */
    removeBotMemberships(botId: string, accountId: string, now?: number, nodeId?: string, displayAlias?: string): string[];
    removeDeletedBotMemberships(nodeId: string, botId: string, now?: number, displayAlias?: string): string[];
    /** Call after syncing the complete authoritative grant mirror in the same ledger transaction. */
    removeUnavailableBotMemberships(nodeId: string, enabledBotIds: readonly string[], now: number, displayNames?: ReadonlyMap<string, string>): string[];
    private removeMemberships;
    deleteGroup(groupId: string, expectedRevision?: number): boolean;
    purgeOwnedSingleAccountGroups(ownerAccountId: string): number;
    getMessage(groupId: string, messageId: string): BotGroupMessage | null;
    /** Both directions return chronological items. A recent cursor walks to older pages. */
    listMessages(groupId: string, options?: {
        readonly order?: "recent" | "forward";
        readonly afterSeq?: number;
        readonly beforeSeq?: number;
        readonly limit?: number;
    }): GroupMessagePage;
    listChainMessages(groupId: string, chainId: string): BotGroupMessage[];
    private nextMessageSeq;
    private insertMessage;
    isPlainReply(messageId: string): boolean;
    appendMessage(input: GroupMessageInput): BotGroupMessage;
    private isActiveMember;
    getChain(groupId: string, chainId: string): GroupChainRecord | null;
    getChainByRequest(groupId: string, requestId: string, triggerAccountId?: string): GroupChainRecord | null;
    getActiveChain(groupId: string): GroupChainRecord | null;
    /** Reserve the request and append the original user message atomically. */
    beginChain(input: GroupChainBeginInput): BeginGroupChainResult;
    finishChain(groupId: string, chainId: string, status: BotGroupChainStatus, options?: {
        readonly errorCode?: string;
        readonly errorMessage?: string;
        readonly now?: number;
    }): GroupChainRecord | null;
    /** Invoke once during runtime startup, before accepting or replaying group requests. */
    reconcileActiveChains(now?: number): GroupChainRecord[];
    clearMessages(groupId: string): number;
    getSummary(groupId: string): GroupSummaryRecord | null;
    /** Advance coverage while the anchor message still exists in this group. */
    putSummary(input: {
        readonly groupId: string;
        readonly throughSeq: number;
        readonly text: string;
        readonly now?: number;
    }): GroupSummaryRecord | null;
    getMemory(groupId: string, memoryId: string): BotGroupMemoryItem | null;
    private getMemoryByKey;
    listMemories(input: {
        readonly groupId: string;
        readonly category?: BotMemoryCategory;
        readonly pinnedOnly?: boolean;
        readonly limit?: number;
        readonly offset?: number;
    }): {
        readonly items: BotGroupMemoryItem[];
        readonly total: number;
        readonly limit: number;
    };
    searchMemories(input: {
        readonly groupId: string;
        readonly query: string;
        readonly category?: BotMemoryCategory;
        readonly limit?: number;
    }): BotGroupMemoryItem[];
    upsertMemory(input: GroupMemoryUpsertInput): GroupMemoryUpsertResult;
    editMemory(input: GroupMemoryEditInput): GroupMemoryUpsertResult;
    private writeMemory;
    deleteMemory(input: Pick<GroupMemoryWriteOptions, "groupId" | "actor"> & {
        readonly memoryId: string;
    }): {
        readonly deleted: boolean;
        readonly previous?: BotGroupMemoryItem;
    };
    clearMemories(groupId: string, options?: {
        readonly includeLocked?: boolean;
        readonly actor?: GroupMemoryWriteOptions["actor"];
    }): number;
}

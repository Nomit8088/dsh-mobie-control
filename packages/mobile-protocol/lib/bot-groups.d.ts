/** Optional group chat over an authenticated `/bot/v1` connection. */
import { type BotAttachmentRef, type BotConfirmDecision, type BotPendingConfirmation, type BotTurnTerminalStatus, type BotWireError } from "./bot-contracts.ts";
import { type BotDshDispatchReceipt } from "./bot-dsh.ts";
import { type BotMemoryChangeEvent, type BotMemoryClearArgs, type BotMemoryDeleteArgs, type BotMemoryItem, type BotMemoryListArgs, type BotMemorySearchArgs, type BotMemoryUpsertArgs } from "./bot-memory.ts";
import { type BotConnectorHint, type BotTurnSource } from "./bot-turn-sources.ts";
export { BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_TITLE, isBotGroupId } from "./bot-group-base.ts";
export declare const BOT_CAP_GROUPS = "bot/v1/groups";
/**
 * Personal groups only. The App may send its account display name with `bot/group/turn/send`, and the node
 * confirms support with `context.groupSenderName: true` because older nodes echo unknown capability names.
 */
export declare const BOT_CAP_GROUP_SENDER_NAME = "bot/v1/group-sender-name";
/** Same budget as the platform display name (80 code points). */
export declare const BOT_GROUP_MAX_SENDER_NAME = 160;
export declare const BOT_GROUP_MAX_GROUPS_PER_ACCOUNT = 32;
export declare const BOT_GROUP_MIN_BOTS = 2;
export declare const BOT_GROUP_MAX_CHAIN_REPLIES = 5;
export declare const BOT_GROUP_DEFAULT_CHAIN_REPLIES = 3;
export declare const BOT_GROUP_MAX_TEXT = 32000;
export declare const BOT_GROUP_MAX_HISTORY_LIMIT = 100;
export declare const BOT_GROUP_MAX_ATTACHMENTS = 6;
export declare const BOT_GROUP_ROUTING_MODES: readonly ["auto", "mention_only", "all"];
export type BotGroupRoutingMode = typeof BOT_GROUP_ROUTING_MODES[number];
export type BotGroupVisibilityMode = "single_account" | "multi_account";
export type BotGroupQuotaMode = "trigger_account" | "owner_account";
export type BotGroupChainStatus = "completed" | "cancelled" | "partial" | "failed";
export interface BotGroupsContext {
    readonly enabled: true;
    readonly maxGroupsPerAccount: number;
    readonly maxBotsPerGroup: number;
    readonly maxChainReplies: number;
}
export interface BotGroupRecord {
    readonly groupId: string;
    readonly nodeId: string;
    readonly ownerAccountId: string;
    readonly title: string;
    readonly visibilityMode: BotGroupVisibilityMode;
    readonly routingMode: BotGroupRoutingMode;
    readonly maxChainReplies: number;
    readonly quotaMode: BotGroupQuotaMode;
    readonly status: "active" | "archived" | "deleted";
    readonly revision: number;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface BotGroupMember {
    readonly groupId: string;
    readonly memberKind: "account" | "bot";
    readonly memberId: string;
    readonly role: "owner" | "member";
    readonly addedByAccountId: string;
    readonly displayAlias?: string;
    readonly status: "active" | "removed";
    readonly joinedAt: number;
    readonly removedAt?: number;
}
export interface BotGroupBotView {
    readonly botId: string;
    readonly displayName: string;
    readonly avatar?: string;
    readonly status: "active" | "removed";
    readonly ready: boolean;
}
export interface BotGroupMessageMetadata {
    readonly sources?: readonly BotTurnSource[];
    readonly connectorHints?: readonly BotConnectorHint[];
    readonly dshDispatches?: readonly BotDshDispatchReceipt[];
    readonly memoryEvents?: readonly BotMemoryChangeEvent[];
}
export interface BotGroupMessage {
    readonly groupId: string;
    readonly seq: number;
    readonly messageId: string;
    readonly senderKind: "account" | "bot" | "system";
    readonly senderId: string;
    readonly senderName: string;
    readonly senderAvatar?: string;
    readonly chainId?: string;
    readonly turnId?: string;
    readonly replyToMessageId?: string;
    readonly mentions?: readonly string[];
    readonly text: string;
    readonly metadata?: BotGroupMessageMetadata;
    readonly createdAt: number;
}
export interface BotGroupSpeaker {
    readonly speakerBotId: string;
    readonly botName: string;
    readonly botAvatar?: string;
    readonly turnId: string;
}
export interface BotGroupActiveChain {
    readonly chainId: string;
    readonly requestId: string;
    readonly triggerAccountId?: string;
    readonly seq: number;
    readonly plannedBotIds: readonly string[];
    readonly queuedBotIds: readonly string[];
    readonly startedAt: number;
    readonly activeTurn?: BotGroupSpeaker & {
        readonly text: string;
        readonly confirmations: readonly BotPendingConfirmation[];
    };
}
export interface BotGroupSummary {
    readonly group: BotGroupRecord;
    readonly members: readonly BotGroupBotView[];
    readonly latestMessage: BotGroupMessage | null;
    readonly running: boolean;
}
export interface BotGroupDetail extends BotGroupSummary {
    readonly activeChain: BotGroupActiveChain | null;
}
export interface BotGroupHistoryPage {
    readonly groupId: string;
    readonly items: readonly BotGroupMessage[];
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
}
export type BotGroupMemoryItem = Omit<BotMemoryItem, "scope" | "botId"> & {
    readonly groupId: string;
};
export interface BotGroupIdArgs {
    readonly groupId: string;
}
export interface BotGroupCreateArgs {
    readonly title: string;
    readonly botIds: readonly string[];
    readonly routingMode?: BotGroupRoutingMode;
    readonly maxChainReplies?: number;
}
export interface BotGroupUpdateArgs extends BotGroupIdArgs, Partial<BotGroupCreateArgs> {
    readonly expectedRevision: number;
}
export interface BotGroupHistoryArgs extends BotGroupIdArgs {
    readonly order?: "recent";
    readonly cursor?: string;
    readonly limit?: number;
}
export interface BotGroupSendArgs extends BotGroupIdArgs {
    readonly requestId: string;
    readonly text: string;
    readonly mentions?: readonly string[];
    readonly attachments?: readonly BotAttachmentRef[];
    /** Requires {@link BOT_CAP_GROUP_SENDER_NAME}; personal groups only. Replaces the default "群主" sender label. */
    readonly senderName?: string;
}
export interface BotGroupSendResult {
    readonly chainId: string;
    readonly status: "running" | BotGroupChainStatus;
    readonly duplicate: boolean;
    readonly message?: BotGroupMessage;
}
export interface BotGroupCancelArgs extends BotGroupIdArgs {
    readonly chainId: string;
}
export interface BotGroupSubscribeArgs extends BotGroupIdArgs {
    readonly subscribe?: boolean;
}
export interface BotGroupConfirmArgs extends BotGroupCancelArgs {
    readonly speakerBotId: string;
    readonly turnId: string;
    readonly confirmId: string;
    readonly toolCallId: string;
    readonly argsDigest: string;
    readonly decision: BotConfirmDecision;
}
type GroupMemoryArgs<T> = BotGroupIdArgs & Omit<T, "scope">;
export interface BotGroupRpcArgsMap {
    "bot/group/list": Record<string, never>;
    "bot/group/get": BotGroupIdArgs;
    "bot/group/create": BotGroupCreateArgs;
    "bot/group/update": BotGroupUpdateArgs;
    "bot/group/clear": BotGroupIdArgs;
    "bot/group/delete": BotGroupIdArgs;
    "bot/group/history": BotGroupHistoryArgs;
    "bot/group/turn/send": BotGroupSendArgs;
    "bot/group/turn/cancel": BotGroupCancelArgs;
    "bot/group/turn/subscribe": BotGroupSubscribeArgs;
    "bot/group/confirm/respond": BotGroupConfirmArgs;
    "bot/group/memory/list": GroupMemoryArgs<BotMemoryListArgs>;
    "bot/group/memory/search": GroupMemoryArgs<BotMemorySearchArgs>;
    "bot/group/memory/upsert": GroupMemoryArgs<BotMemoryUpsertArgs>;
    "bot/group/memory/delete": GroupMemoryArgs<BotMemoryDeleteArgs>;
    "bot/group/memory/clear": GroupMemoryArgs<BotMemoryClearArgs>;
}
export interface BotGroupRpcResultMap {
    "bot/group/list": {
        readonly items: readonly BotGroupSummary[];
    };
    "bot/group/get": BotGroupDetail;
    "bot/group/create": BotGroupDetail;
    "bot/group/update": BotGroupDetail;
    "bot/group/clear": {
        readonly cleared: true;
    };
    "bot/group/delete": {
        readonly deleted: true;
    };
    "bot/group/history": BotGroupHistoryPage;
    "bot/group/turn/send": BotGroupSendResult;
    "bot/group/turn/cancel": {
        readonly cancelled: boolean;
    };
    "bot/group/turn/subscribe": {
        readonly activeChain: BotGroupActiveChain | null;
    };
    "bot/group/confirm/respond": {
        readonly accepted: true;
    };
    "bot/group/memory/list": {
        readonly items: readonly BotGroupMemoryItem[];
        readonly total: number;
        readonly limit: number;
    };
    "bot/group/memory/search": {
        readonly items: readonly BotGroupMemoryItem[];
    };
    "bot/group/memory/upsert": {
        readonly item: BotGroupMemoryItem;
        readonly created: boolean;
    };
    "bot/group/memory/delete": {
        readonly deleted: boolean;
    };
    "bot/group/memory/clear": {
        readonly deletedCount: number;
    };
}
interface ChainFrame {
    readonly groupId: string;
    readonly chainId: string;
    readonly seq: number;
}
type SpeakerFrame = ChainFrame & BotGroupSpeaker;
export type BotGroupPushFrame = (ChainFrame & {
    readonly t: "bot/group/chain/started";
    readonly requestId: string;
    readonly plannedBotIds: readonly string[];
    readonly message: BotGroupMessage;
    readonly startedAt: number;
}) | (SpeakerFrame & {
    readonly t: "bot/group/turn/started";
    readonly model: string;
    readonly queuedBotIds: readonly string[];
    readonly startedAt: number;
}) | (SpeakerFrame & {
    readonly t: "bot/group/turn/delta";
    readonly delta: string;
    readonly at: number;
}) | (SpeakerFrame & {
    readonly t: "bot/group/tool/progress";
    readonly toolCallId: string;
    readonly toolName: string;
    readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation";
    readonly summary?: string;
    readonly at: number;
}) | (SpeakerFrame & {
    readonly t: "bot/group/confirm/request";
    readonly confirmation: BotPendingConfirmation;
    readonly pushEventId?: string;
}) | (SpeakerFrame & {
    readonly t: "bot/group/confirm/closed";
    readonly confirmId: string;
}) | (SpeakerFrame & {
    readonly t: "bot/group/turn/terminal";
    readonly status: BotTurnTerminalStatus;
    readonly queuedBotIds?: readonly string[];
    readonly message?: BotGroupMessage;
    readonly error?: BotWireError;
    readonly finishedAt: number;
}) | (ChainFrame & {
    readonly t: "bot/group/chain/terminal";
    readonly status: BotGroupChainStatus;
    readonly finishedAt: number;
    readonly reason?: "mention_required";
    readonly error?: BotWireError;
    readonly pushEventId?: string;
}) | {
    readonly t: "bot/group/message/created";
    readonly groupId: string;
    readonly message: BotGroupMessage;
    readonly pushEventId?: string;
} | {
    readonly t: "bot/group/changed";
    readonly groupId: string;
    readonly change: "configuration" | "cleared" | "deleted";
};
export declare function isBotGroupsContext(value: unknown): value is BotGroupsContext;
export declare const checkBotGroupAttachmentRef: (v: unknown) => boolean;
export type BotGroupRpcMethod = keyof BotGroupRpcArgsMap;
export declare const BOT_GROUP_RPC_METHODS: readonly BotGroupRpcMethod[];
export declare function isBotGroupRpcMethod(method: string): method is BotGroupRpcMethod;
export declare function parseBotGroupRpcArgs<M extends BotGroupRpcMethod>(method: M, value: unknown): BotGroupRpcArgsMap[M] | null;
export declare function isBotGroupBotView(v: unknown): v is BotGroupBotView;
export declare function isBotGroupMessageMetadata(v: unknown): v is BotGroupMessageMetadata;
export declare function isBotGroupMessage(v: unknown): v is BotGroupMessage;
export declare function checkBotGroupConfirmation(v: unknown): boolean;
export declare function parseBotGroupRpcResult<M extends BotGroupRpcMethod>(method: M, value: unknown): BotGroupRpcResultMap[M] | null;
export declare function checkBotGroupPushFrame(value: unknown): value is BotGroupPushFrame;

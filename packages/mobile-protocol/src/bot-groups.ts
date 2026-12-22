/** Optional group chat over an authenticated `/bot/v1` connection. */
import {
  BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BOT_DEFAULT_LIMITS, BOT_ERROR_CODES,
  isAccountId, isBotId, isBotNodeId, isBotPersonalAvatar, isModelId, isPlainRecord, isSha256Hex,
  type BotAttachmentRef, type BotConfirmDecision, type BotPendingConfirmation,
  type BotTurnTerminalStatus, type BotWireError,
} from "./bot-contracts.ts";
import { BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_TITLE, isBotGroupId } from "./bot-group-base.ts";
import { parseBotDshDispatches, type BotDshDispatchReceipt } from "./bot-dsh.ts";
import {
  isBotMemoryChangeEvents, isBotMemoryItem, parseBotMemoryClearArgs, parseBotMemoryDeleteArgs,
  parseBotMemoryListArgs, parseBotMemorySearchArgs, parseBotMemoryUpsertArgs,
  type BotMemoryChangeEvent, type BotMemoryClearArgs, type BotMemoryDeleteArgs,
  type BotMemoryItem, type BotMemoryListArgs, type BotMemorySearchArgs, type BotMemoryUpsertArgs,
} from "./bot-memory.ts";
import { isBotConnectorHints, isBotTurnSources, type BotConnectorHint, type BotTurnSource } from "./bot-turn-sources.ts";
import { isBotGroupPushEventId } from "./bot-push.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";

export { BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_TITLE, isBotGroupId } from "./bot-group-base.ts";

export const BOT_CAP_GROUPS = "bot/v1/groups";
/**
 * Personal groups only. The App may send its account display name with `bot/group/turn/send`, and the node
 * confirms support with `context.groupSenderName: true` because older nodes echo unknown capability names.
 */
export const BOT_CAP_GROUP_SENDER_NAME = "bot/v1/group-sender-name";
/** Same budget as the platform display name (80 code points). */
export const BOT_GROUP_MAX_SENDER_NAME = 160;
export const BOT_GROUP_MAX_GROUPS_PER_ACCOUNT = 32;
export const BOT_GROUP_MIN_BOTS = 2;
export const BOT_GROUP_MAX_CHAIN_REPLIES = 5;
export const BOT_GROUP_DEFAULT_CHAIN_REPLIES = 3;
export const BOT_GROUP_MAX_TEXT = 32_000;
export const BOT_GROUP_MAX_HISTORY_LIMIT = 100;
export const BOT_GROUP_MAX_ATTACHMENTS = 6;
export const BOT_GROUP_ROUTING_MODES = ["auto", "mention_only", "all"] as const;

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

export type BotGroupMemoryItem = Omit<BotMemoryItem, "scope" | "botId"> & { readonly groupId: string };

export interface BotGroupIdArgs { readonly groupId: string }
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
export interface BotGroupCancelArgs extends BotGroupIdArgs { readonly chainId: string }
export interface BotGroupSubscribeArgs extends BotGroupIdArgs { readonly subscribe?: boolean }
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
  "bot/group/list": { readonly items: readonly BotGroupSummary[] };
  "bot/group/get": BotGroupDetail;
  "bot/group/create": BotGroupDetail;
  "bot/group/update": BotGroupDetail;
  "bot/group/clear": { readonly cleared: true };
  "bot/group/delete": { readonly deleted: true };
  "bot/group/history": BotGroupHistoryPage;
  "bot/group/turn/send": BotGroupSendResult;
  "bot/group/turn/cancel": { readonly cancelled: boolean };
  "bot/group/turn/subscribe": { readonly activeChain: BotGroupActiveChain | null };
  "bot/group/confirm/respond": { readonly accepted: true };
  "bot/group/memory/list": { readonly items: readonly BotGroupMemoryItem[]; readonly total: number; readonly limit: number };
  "bot/group/memory/search": { readonly items: readonly BotGroupMemoryItem[] };
  "bot/group/memory/upsert": { readonly item: BotGroupMemoryItem; readonly created: boolean };
  "bot/group/memory/delete": { readonly deleted: boolean };
  "bot/group/memory/clear": { readonly deletedCount: number };
}

interface ChainFrame {
  readonly groupId: string;
  readonly chainId: string;
  readonly seq: number;
}

type SpeakerFrame = ChainFrame & BotGroupSpeaker;
export type BotGroupPushFrame =
  | (ChainFrame & { readonly t: "bot/group/chain/started"; readonly requestId: string; readonly plannedBotIds: readonly string[]; readonly message: BotGroupMessage; readonly startedAt: number })
  | (SpeakerFrame & { readonly t: "bot/group/turn/started"; readonly model: string; readonly queuedBotIds: readonly string[]; readonly startedAt: number })
  | (SpeakerFrame & { readonly t: "bot/group/turn/delta"; readonly delta: string; readonly at: number })
  | (SpeakerFrame & { readonly t: "bot/group/tool/progress"; readonly toolCallId: string; readonly toolName: string; readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation"; readonly summary?: string; readonly at: number })
  | (SpeakerFrame & { readonly t: "bot/group/confirm/request"; readonly confirmation: BotPendingConfirmation; readonly pushEventId?: string })
  | (SpeakerFrame & { readonly t: "bot/group/confirm/closed"; readonly confirmId: string })
  | (SpeakerFrame & { readonly t: "bot/group/turn/terminal"; readonly status: BotTurnTerminalStatus; readonly queuedBotIds?: readonly string[]; readonly message?: BotGroupMessage; readonly error?: BotWireError; readonly finishedAt: number })
  | (ChainFrame & { readonly t: "bot/group/chain/terminal"; readonly status: BotGroupChainStatus; readonly finishedAt: number; readonly reason?: "mention_required"; readonly error?: BotWireError; readonly pushEventId?: string })
  | { readonly t: "bot/group/message/created"; readonly groupId: string; readonly message: BotGroupMessage; readonly pushEventId?: string }
  | { readonly t: "bot/group/changed"; readonly groupId: string; readonly change: "configuration" | "cleared" | "deleted" };

const token = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v);
const stringUpTo = (max: number) => (v: unknown): v is string => typeof v === "string" && v.length <= max;
const singleLine = (max: number) => (v: unknown): v is string => stringUpTo(max)(v) && v.trim().length > 0 && !/[\p{Cc}\p{Cs}]/u.test(v);
const integer = (min: number, max = Number.MAX_SAFE_INTEGER) => (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const boolean = (v: unknown) => typeof v === "boolean";
const listOf = (test: (v: unknown) => boolean, max: number) => (v: unknown) =>
  Array.isArray(v) && v.length <= max && v.every(test);
const botIds = (v: unknown): v is string[] => listOf(isBotId, BOT_GROUP_MAX_BOTS)(v) && new Set(v as string[]).size === (v as string[]).length;
const nullOr = (test: (v: unknown) => boolean) => (v: unknown) => v === null || test(v);
const has = (v: object, k: string) => Object.hasOwn(v, k);
const oneOf = (values: readonly string[]) => (v: unknown) => typeof v === "string" && values.includes(v);
const routingMode = oneOf(BOT_GROUP_ROUTING_MODES);
const maxChainReplies = integer(1, BOT_GROUP_MAX_CHAIN_REPLIES);
const chainStatus = oneOf(["completed", "cancelled", "partial", "failed"]);
const turnStatus = oneOf(["completed", "cancelled", "failed", "incomplete", "unknown"]);
const groupIdField = { groupId: isBotGroupId };
const groupOptions = { title: singleLine(BOT_GROUP_MAX_TITLE), botIds: (v: unknown) => botIds(v) && v.length >= BOT_GROUP_MIN_BOTS, routingMode, maxChainReplies };

function record(value: unknown, required: Record<string, (v: unknown) => boolean>, optional: Record<string, (v: unknown) => boolean> = {}): boolean {
  if (!isPlainRecord(value)) return false;
  const present = Object.fromEntries(Object.entries(optional).filter(([key]) => has(value, key)));
  return platformExact(value, { ...required, ...present });
}

export function isBotGroupsContext(value: unknown): value is BotGroupsContext {
  return platformExact(value, {
    enabled: v => v === true,
    maxGroupsPerAccount: integer(1, BOT_GROUP_MAX_GROUPS_PER_ACCOUNT),
    maxBotsPerGroup: integer(BOT_GROUP_MIN_BOTS, BOT_GROUP_MAX_BOTS),
    maxChainReplies,
  });
}

export const checkBotGroupAttachmentRef = (v: unknown): boolean => platformExact(v, {
  attachmentId: token,
  fileName: x => typeof x === "string" && x.length > 0 && x.length <= 256 && !/[\\/\u0000-\u001f\u007f\p{Cs}]/u.test(x),
  mimeType: oneOf(BOT_ALLOWED_ATTACHMENT_MIME_TYPES),
  bytes: integer(1, BOT_DEFAULT_LIMITS.maxAttachmentBytes),
  sha256: isSha256Hex,
});

function confirmDecision(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  return value.approved === true
    ? record(value, { approved: v => v === true }, { grantScope: oneOf(["once", "turn"]) })
    : record(value, { approved: v => v === false }, { reason: stringUpTo(256) });
}

const groupArgChecks = {
  "bot/group/list": v => record(v, {}),
  "bot/group/get": v => record(v, groupIdField),
  "bot/group/create": v => record(v, { title: groupOptions.title, botIds: groupOptions.botIds }, { routingMode, maxChainReplies }),
  "bot/group/update": v => record(v, { ...groupIdField, expectedRevision: integer(1) }, groupOptions) && Object.keys(v as object).length > 2,
  "bot/group/clear": v => record(v, groupIdField),
  "bot/group/delete": v => record(v, groupIdField),
  "bot/group/history": v => record(v, groupIdField, { order: oneOf(["recent"]), cursor: singleLine(256), limit: integer(1, BOT_GROUP_MAX_HISTORY_LIMIT) }),
  "bot/group/turn/send": v => {
    if (!record(v, {
      ...groupIdField, requestId: token,
      text: x => stringUpTo(BOT_GROUP_MAX_TEXT)(x) && !/\p{Cs}/u.test(x),
    }, { mentions: botIds, attachments: listOf(checkBotGroupAttachmentRef, BOT_GROUP_MAX_ATTACHMENTS),
      senderName: x => singleLine(BOT_GROUP_MAX_SENDER_NAME)(x) && x.trim() === x && [...x].length <= 80 })) return false;
    const { text, attachments } = v as BotGroupSendArgs;
    if (attachments && new Set(attachments.map(a => a.attachmentId)).size !== attachments.length) return false;
    return text.trim().length > 0 || (attachments?.length ?? 0) > 0;
  },
  "bot/group/turn/cancel": v => record(v, { ...groupIdField, chainId: token }),
  "bot/group/turn/subscribe": v => record(v, groupIdField, { subscribe: boolean }),
  "bot/group/confirm/respond": v => record(v, {
    ...groupIdField, chainId: token, speakerBotId: isBotId, turnId: token, confirmId: token,
    toolCallId: token, argsDigest: isSha256Hex, decision: confirmDecision,
  }),
  "bot/group/memory/list": v => groupMemoryArgs(v, parseBotMemoryListArgs),
  "bot/group/memory/search": v => groupMemoryArgs(v, parseBotMemorySearchArgs),
  "bot/group/memory/upsert": v => groupMemoryArgs(v, parseBotMemoryUpsertArgs),
  "bot/group/memory/delete": v => groupMemoryArgs(v, parseBotMemoryDeleteArgs),
  "bot/group/memory/clear": v => groupMemoryArgs(v, parseBotMemoryClearArgs),
} satisfies Record<keyof BotGroupRpcArgsMap, (value: unknown) => boolean>;

function groupMemoryArgs(value: unknown, parse: (v: unknown) => unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const { groupId, ...rest } = value;
  return isBotGroupId(groupId) && !has(rest, "scope") && parse({ ...rest, scope: "account" }) !== null;
}

export type BotGroupRpcMethod = keyof BotGroupRpcArgsMap;
export const BOT_GROUP_RPC_METHODS = Object.keys(groupArgChecks) as readonly BotGroupRpcMethod[];
export function isBotGroupRpcMethod(method: string): method is BotGroupRpcMethod {
  return has(groupArgChecks, method);
}
export function parseBotGroupRpcArgs<M extends BotGroupRpcMethod>(method: M, value: unknown): BotGroupRpcArgsMap[M] | null {
  return platformParseData<BotGroupRpcArgsMap[M]>(value, groupArgChecks[method]);
}

function groupRecord(v: unknown): boolean {
  return record(v, {
    ...groupIdField, nodeId: isBotNodeId, ownerAccountId: isAccountId, title: groupOptions.title,
    visibilityMode: oneOf(["single_account", "multi_account"]), routingMode, maxChainReplies,
    quotaMode: oneOf(["trigger_account", "owner_account"]), status: oneOf(["active", "archived", "deleted"]),
    revision: integer(1), createdAt: platformInteger, updatedAt: platformInteger,
  });
}

export function isBotGroupBotView(v: unknown): v is BotGroupBotView {
  return record(v, { botId: isBotId, displayName: singleLine(160), status: oneOf(["active", "removed"]), ready: boolean }, { avatar: isBotPersonalAvatar });
}

export function isBotGroupMessageMetadata(v: unknown): v is BotGroupMessageMetadata {
  return record(v, {}, {
    sources: isBotTurnSources, connectorHints: isBotConnectorHints, memoryEvents: isBotMemoryChangeEvents,
    dshDispatches: value => parseBotDshDispatches(value) !== null,
  });
}

export function isBotGroupMessage(v: unknown): v is BotGroupMessage {
  return record(v, {
    ...groupIdField, seq: integer(1), messageId: token,
    senderKind: oneOf(["account", "bot", "system"]), senderId: token, senderName: singleLine(160),
    text: stringUpTo(BOT_GROUP_MAX_TEXT), createdAt: platformInteger,
  }, {
    senderAvatar: isBotPersonalAvatar, chainId: token, turnId: token, replyToMessageId: token,
    mentions: botIds, metadata: isBotGroupMessageMetadata,
  });
}

const speaker = { speakerBotId: (v: unknown) => isBotId(v), botName: singleLine(160), turnId: token };
const speakerOption = { botAvatar: (v: unknown) => isBotPersonalAvatar(v) };
export function checkBotGroupConfirmation(v: unknown): boolean {
  return record(v, {
    confirmId: singleLine(128), turnId: singleLine(128), toolCallId: singleLine(128), toolName: singleLine(128),
    title: singleLine(256), summary: stringUpTo(2048), argsDigest: isSha256Hex, argsPreview: isPlainRecord,
    createdAt: platformInteger, expiresAt: platformInteger,
  }, { allowTurnGrant: boolean });
}

function activeChain(v: unknown): boolean {
  return record(v, { chainId: token, requestId: token, seq: integer(0), plannedBotIds: botIds, queuedBotIds: botIds, startedAt: platformInteger }, {
    triggerAccountId: isAccountId,
    activeTurn: x => record(x, { ...speaker, text: stringUpTo(BOT_GROUP_MAX_TEXT), confirmations: listOf(checkBotGroupConfirmation, 16) }, speakerOption)
      && (x as NonNullable<BotGroupActiveChain["activeTurn"]>).confirmations.every(c => c.turnId === (x as BotGroupSpeaker).turnId),
  });
}

const summaryFields = {
  group: groupRecord, members: listOf(isBotGroupBotView, BOT_GROUP_MAX_BOTS), latestMessage: nullOr(isBotGroupMessage), running: boolean,
};
function summaryMatches(v: unknown): boolean {
  const { group, latestMessage, members } = v as BotGroupSummary;
  return (!latestMessage || latestMessage.groupId === group.groupId) && new Set(members.map(m => m.botId)).size === members.length;
}
const groupSummary = (v: unknown) => record(v, summaryFields) && summaryMatches(v);
const detail = (v: unknown) => record(v, { ...summaryFields, activeChain: nullOr(activeChain) }) && summaryMatches(v);
const groupMemoryItem = (v: unknown) => {
  if (!isPlainRecord(v)) return false;
  const { groupId, ...rest } = v;
  return isBotGroupId(groupId) && !has(rest, "scope") && isBotMemoryItem({ ...rest, scope: "account" });
};

const groupResultChecks = {
  "bot/group/list": v => record(v, { items: listOf(groupSummary, BOT_GROUP_MAX_GROUPS_PER_ACCOUNT) }),
  "bot/group/get": detail,
  "bot/group/create": detail,
  "bot/group/update": detail,
  "bot/group/clear": v => record(v, { cleared: x => x === true }),
  "bot/group/delete": v => record(v, { deleted: x => x === true }),
  "bot/group/history": v => {
    if (!record(v, { ...groupIdField, items: listOf(isBotGroupMessage, BOT_GROUP_MAX_HISTORY_LIMIT), nextCursor: nullOr(singleLine(256)), hasMore: boolean })) return false;
    const { groupId, items, hasMore, nextCursor } = v as BotGroupHistoryPage;
    return hasMore === (nextCursor !== null) && items.every((item, i) => item.groupId === groupId && (i === 0 || items[i - 1]!.seq < item.seq));
  },
  "bot/group/turn/send": v => record(v, { chainId: token, status: x => x === "running" || chainStatus(x), duplicate: boolean }, { message: isBotGroupMessage }),
  "bot/group/turn/cancel": v => record(v, { cancelled: boolean }),
  "bot/group/turn/subscribe": v => record(v, { activeChain: nullOr(activeChain) }),
  "bot/group/confirm/respond": v => record(v, { accepted: x => x === true }),
  "bot/group/memory/list": v => record(v, { items: listOf(groupMemoryItem, 200), total: platformInteger, limit: integer(1, 200) }),
  "bot/group/memory/search": v => record(v, { items: listOf(groupMemoryItem, 50) }),
  "bot/group/memory/upsert": v => record(v, { item: groupMemoryItem, created: boolean }),
  "bot/group/memory/delete": v => record(v, { deleted: boolean }),
  "bot/group/memory/clear": v => record(v, { deletedCount: platformInteger }),
} satisfies Record<BotGroupRpcMethod, (value: unknown) => boolean>;

export function parseBotGroupRpcResult<M extends BotGroupRpcMethod>(method: M, value: unknown): BotGroupRpcResultMap[M] | null {
  return platformParseData<BotGroupRpcResultMap[M]>(value, groupResultChecks[method]);
}

const chain = { ...groupIdField, chainId: token, seq: integer(1) };
const speakerFrame = { ...chain, ...speaker };
const wireError = (v: unknown) => record(v, { code: oneOf(BOT_ERROR_CODES), message: stringUpTo(2048), retryable: boolean }, { details: isPlainRecord });
const pushFields = {
  "bot/group/chain/started": v => record(v, { ...chain, requestId: token, plannedBotIds: botIds, message: isBotGroupMessage, startedAt: platformInteger }),
  "bot/group/turn/started": v => record(v, { ...speakerFrame, model: isModelId, queuedBotIds: botIds, startedAt: platformInteger }, speakerOption),
  "bot/group/turn/delta": v => record(v, { ...speakerFrame, delta: stringUpTo(BOT_GROUP_MAX_TEXT), at: platformInteger }, speakerOption),
  "bot/group/tool/progress": v => record(v, { ...speakerFrame, toolCallId: token, toolName: singleLine(128),
    phase: oneOf(["started", "progress", "completed", "failed", "awaiting_confirmation"]), at: platformInteger,
  }, { ...speakerOption, summary: stringUpTo(2048) }),
  "bot/group/confirm/request": v => record(v, { ...speakerFrame, confirmation: checkBotGroupConfirmation }, { ...speakerOption, pushEventId: isBotGroupPushEventId }),
  "bot/group/confirm/closed": v => record(v, { ...speakerFrame, confirmId: token }, speakerOption),
  "bot/group/turn/terminal": v => record(v, { ...speakerFrame, status: turnStatus, finishedAt: platformInteger }, {
    ...speakerOption, queuedBotIds: botIds, message: isBotGroupMessage, error: wireError,
  }),
  "bot/group/chain/terminal": v => record(v, { ...chain, status: chainStatus, finishedAt: platformInteger }, { reason: oneOf(["mention_required"]), error: wireError, pushEventId: isBotGroupPushEventId }),
  "bot/group/message/created": v => record(v, { ...groupIdField, message: isBotGroupMessage }, { pushEventId: isBotGroupPushEventId }),
  "bot/group/changed": v => record(v, { ...groupIdField, change: oneOf(["configuration", "cleared", "deleted"]) }),
} satisfies Record<BotGroupPushFrame["t"], (v: unknown) => boolean>;

export function checkBotGroupPushFrame(value: unknown): value is BotGroupPushFrame {
  if (!isPlainRecord(value) || typeof value.t !== "string" || !has(pushFields, value.t)) return false;
  const { t, ...fields } = value;
  if (!pushFields[t as BotGroupPushFrame["t"]](fields)) return false;
  const frame = value as unknown as BotGroupPushFrame;
  if (frame.t === "bot/group/confirm/request") return frame.turnId === frame.confirmation.turnId;
  if (frame.t === "bot/group/message/created") {
    return frame.message.groupId === frame.groupId && frame.message.senderKind === "account";
  }
  if (frame.t === "bot/group/chain/started") {
    return frame.message.groupId === frame.groupId && frame.message.chainId === frame.chainId && frame.message.senderKind === "account";
  }
  if (frame.t === "bot/group/turn/terminal" && frame.message) {
    return frame.message.groupId === frame.groupId && frame.message.chainId === frame.chainId
      && frame.message.turnId === frame.turnId && frame.message.senderKind === "bot" && frame.message.senderId === frame.speakerBotId;
  }
  return true;
}

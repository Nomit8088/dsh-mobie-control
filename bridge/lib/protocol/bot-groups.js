/** Optional group chat over an authenticated `/bot/v1` connection. */
import { BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BOT_DEFAULT_LIMITS, BOT_ERROR_CODES, isAccountId, isBotId, isBotNodeId, isBotPersonalAvatar, isModelId, isPlainRecord, isSha256Hex, } from "./bot-contracts.js";
import { BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_TITLE, isBotGroupId } from "./bot-group-base.js";
import { parseBotDshDispatches } from "./bot-dsh.js";
import { isBotMemoryChangeEvents, isBotMemoryItem, parseBotMemoryClearArgs, parseBotMemoryDeleteArgs, parseBotMemoryListArgs, parseBotMemorySearchArgs, parseBotMemoryUpsertArgs, } from "./bot-memory.js";
import { isBotConnectorHints, isBotTurnSources } from "./bot-turn-sources.js";
import { isBotGroupPushEventId } from "./bot-push.js";
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
export { BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_TITLE, isBotGroupId } from "./bot-group-base.js";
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
export const BOT_GROUP_ROUTING_MODES = ["auto", "mention_only", "all"];
const token = (v) => typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v);
const stringUpTo = (max) => (v) => typeof v === "string" && v.length <= max;
const singleLine = (max) => (v) => stringUpTo(max)(v) && v.trim().length > 0 && !/[\p{Cc}\p{Cs}]/u.test(v);
const integer = (min, max = Number.MAX_SAFE_INTEGER) => (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const boolean = (v) => typeof v === "boolean";
const listOf = (test, max) => (v) => Array.isArray(v) && v.length <= max && v.every(test);
const botIds = (v) => listOf(isBotId, BOT_GROUP_MAX_BOTS)(v) && new Set(v).size === v.length;
const nullOr = (test) => (v) => v === null || test(v);
const has = (v, k) => Object.hasOwn(v, k);
const oneOf = (values) => (v) => typeof v === "string" && values.includes(v);
const routingMode = oneOf(BOT_GROUP_ROUTING_MODES);
const maxChainReplies = integer(1, BOT_GROUP_MAX_CHAIN_REPLIES);
const chainStatus = oneOf(["completed", "cancelled", "partial", "failed"]);
const turnStatus = oneOf(["completed", "cancelled", "failed", "incomplete", "unknown"]);
const groupIdField = { groupId: isBotGroupId };
const groupOptions = { title: singleLine(BOT_GROUP_MAX_TITLE), botIds: (v) => botIds(v) && v.length >= BOT_GROUP_MIN_BOTS, routingMode, maxChainReplies };
function record(value, required, optional = {}) {
    if (!isPlainRecord(value))
        return false;
    const present = Object.fromEntries(Object.entries(optional).filter(([key]) => has(value, key)));
    return platformExact(value, { ...required, ...present });
}
export function isBotGroupsContext(value) {
    return platformExact(value, {
        enabled: v => v === true,
        maxGroupsPerAccount: integer(1, BOT_GROUP_MAX_GROUPS_PER_ACCOUNT),
        maxBotsPerGroup: integer(BOT_GROUP_MIN_BOTS, BOT_GROUP_MAX_BOTS),
        maxChainReplies,
    });
}
export const checkBotGroupAttachmentRef = (v) => platformExact(v, {
    attachmentId: token,
    fileName: x => typeof x === "string" && x.length > 0 && x.length <= 256 && !/[\\/\u0000-\u001f\u007f\p{Cs}]/u.test(x),
    mimeType: oneOf(BOT_ALLOWED_ATTACHMENT_MIME_TYPES),
    bytes: integer(1, BOT_DEFAULT_LIMITS.maxAttachmentBytes),
    sha256: isSha256Hex,
});
function confirmDecision(value) {
    if (!isPlainRecord(value))
        return false;
    return value.approved === true
        ? record(value, { approved: v => v === true }, { grantScope: oneOf(["once", "turn"]) })
        : record(value, { approved: v => v === false }, { reason: stringUpTo(256) });
}
const groupArgChecks = {
    "bot/group/list": v => record(v, {}),
    "bot/group/get": v => record(v, groupIdField),
    "bot/group/create": v => record(v, { title: groupOptions.title, botIds: groupOptions.botIds }, { routingMode, maxChainReplies }),
    "bot/group/update": v => record(v, { ...groupIdField, expectedRevision: integer(1) }, groupOptions) && Object.keys(v).length > 2,
    "bot/group/clear": v => record(v, groupIdField),
    "bot/group/delete": v => record(v, groupIdField),
    "bot/group/history": v => record(v, groupIdField, { order: oneOf(["recent"]), cursor: singleLine(256), limit: integer(1, BOT_GROUP_MAX_HISTORY_LIMIT) }),
    "bot/group/turn/send": v => {
        if (!record(v, {
            ...groupIdField, requestId: token,
            text: x => stringUpTo(BOT_GROUP_MAX_TEXT)(x) && !/\p{Cs}/u.test(x),
        }, { mentions: botIds, attachments: listOf(checkBotGroupAttachmentRef, BOT_GROUP_MAX_ATTACHMENTS),
            senderName: x => singleLine(BOT_GROUP_MAX_SENDER_NAME)(x) && x.trim() === x && [...x].length <= 80 }))
            return false;
        const { text, attachments } = v;
        if (attachments && new Set(attachments.map(a => a.attachmentId)).size !== attachments.length)
            return false;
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
};
function groupMemoryArgs(value, parse) {
    if (!isPlainRecord(value))
        return false;
    const { groupId, ...rest } = value;
    return isBotGroupId(groupId) && !has(rest, "scope") && parse({ ...rest, scope: "account" }) !== null;
}
export const BOT_GROUP_RPC_METHODS = Object.keys(groupArgChecks);
export function isBotGroupRpcMethod(method) {
    return has(groupArgChecks, method);
}
export function parseBotGroupRpcArgs(method, value) {
    return platformParseData(value, groupArgChecks[method]);
}
function groupRecord(v) {
    return record(v, {
        ...groupIdField, nodeId: isBotNodeId, ownerAccountId: isAccountId, title: groupOptions.title,
        visibilityMode: oneOf(["single_account", "multi_account"]), routingMode, maxChainReplies,
        quotaMode: oneOf(["trigger_account", "owner_account"]), status: oneOf(["active", "archived", "deleted"]),
        revision: integer(1), createdAt: platformInteger, updatedAt: platformInteger,
    });
}
export function isBotGroupBotView(v) {
    return record(v, { botId: isBotId, displayName: singleLine(160), status: oneOf(["active", "removed"]), ready: boolean }, { avatar: isBotPersonalAvatar });
}
export function isBotGroupMessageMetadata(v) {
    return record(v, {}, {
        sources: isBotTurnSources, connectorHints: isBotConnectorHints, memoryEvents: isBotMemoryChangeEvents,
        dshDispatches: value => parseBotDshDispatches(value) !== null,
    });
}
export function isBotGroupMessage(v) {
    return record(v, {
        ...groupIdField, seq: integer(1), messageId: token,
        senderKind: oneOf(["account", "bot", "system"]), senderId: token, senderName: singleLine(160),
        text: stringUpTo(BOT_GROUP_MAX_TEXT), createdAt: platformInteger,
    }, {
        senderAvatar: isBotPersonalAvatar, chainId: token, turnId: token, replyToMessageId: token,
        mentions: botIds, metadata: isBotGroupMessageMetadata,
    });
}
const speaker = { speakerBotId: (v) => isBotId(v), botName: singleLine(160), turnId: token };
const speakerOption = { botAvatar: (v) => isBotPersonalAvatar(v) };
export function checkBotGroupConfirmation(v) {
    return record(v, {
        confirmId: singleLine(128), turnId: singleLine(128), toolCallId: singleLine(128), toolName: singleLine(128),
        title: singleLine(256), summary: stringUpTo(2048), argsDigest: isSha256Hex, argsPreview: isPlainRecord,
        createdAt: platformInteger, expiresAt: platformInteger,
    }, { allowTurnGrant: boolean });
}
function activeChain(v) {
    return record(v, { chainId: token, requestId: token, seq: integer(0), plannedBotIds: botIds, queuedBotIds: botIds, startedAt: platformInteger }, {
        triggerAccountId: isAccountId,
        activeTurn: x => record(x, { ...speaker, text: stringUpTo(BOT_GROUP_MAX_TEXT), confirmations: listOf(checkBotGroupConfirmation, 16) }, speakerOption)
            && x.confirmations.every(c => c.turnId === x.turnId),
    });
}
const summaryFields = {
    group: groupRecord, members: listOf(isBotGroupBotView, BOT_GROUP_MAX_BOTS), latestMessage: nullOr(isBotGroupMessage), running: boolean,
};
function summaryMatches(v) {
    const { group, latestMessage, members } = v;
    return (!latestMessage || latestMessage.groupId === group.groupId) && new Set(members.map(m => m.botId)).size === members.length;
}
const groupSummary = (v) => record(v, summaryFields) && summaryMatches(v);
const detail = (v) => record(v, { ...summaryFields, activeChain: nullOr(activeChain) }) && summaryMatches(v);
const groupMemoryItem = (v) => {
    if (!isPlainRecord(v))
        return false;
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
        if (!record(v, { ...groupIdField, items: listOf(isBotGroupMessage, BOT_GROUP_MAX_HISTORY_LIMIT), nextCursor: nullOr(singleLine(256)), hasMore: boolean }))
            return false;
        const { groupId, items, hasMore, nextCursor } = v;
        return hasMore === (nextCursor !== null) && items.every((item, i) => item.groupId === groupId && (i === 0 || items[i - 1].seq < item.seq));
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
};
export function parseBotGroupRpcResult(method, value) {
    return platformParseData(value, groupResultChecks[method]);
}
const chain = { ...groupIdField, chainId: token, seq: integer(1) };
const speakerFrame = { ...chain, ...speaker };
const wireError = (v) => record(v, { code: oneOf(BOT_ERROR_CODES), message: stringUpTo(2048), retryable: boolean }, { details: isPlainRecord });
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
};
export function checkBotGroupPushFrame(value) {
    if (!isPlainRecord(value) || typeof value.t !== "string" || !has(pushFields, value.t))
        return false;
    const { t, ...fields } = value;
    if (!pushFields[t](fields))
        return false;
    const frame = value;
    if (frame.t === "bot/group/confirm/request")
        return frame.turnId === frame.confirmation.turnId;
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

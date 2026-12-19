/** Multi-thread conversations and context reset contracts (`/bot/v1/threads`). Pure portable TS. */
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_THREADS = "bot/v1/threads";
/**
 * Optional Bot topic-switch suggestion. Requires {@link BOT_CAP_THREADS}. Only when negotiated may the node
 * attach `threadSuggestion` to `bot/turn/terminal` and `bot/history` items; strict older Apps reject the key.
 */
export const BOT_CAP_THREAD_SUGGEST = "bot/v1/thread-suggest";
export const BOT_THREAD_MAX_TITLE = 120;
export const BOT_THREAD_MAX_SUMMARY = 500;
export const BOT_THREAD_MAX_PER_BOT = 100;
const THREAD_SUFFIX_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SINGLE_LINE_CONTROL_RE = /[\p{Cc}\p{Cs}]/u;
function isPlainRecord(value) {
    if (!value || typeof value !== "object")
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
const isBool = (v) => typeof v === "boolean";
const isPositiveInt = (v) => platformInteger(v) && v > 0;
export function botCustomThreadId(botId, accountId, token) {
    return `t:${botId}:${accountId}:${token}`;
}
/** Reserved projection IDs route to the read-only task view, never to a chat turn. */
export function isBotCoordTopicId(value) {
    return typeof value === "string" && value.length <= 256 && /^t:[\w.@+-]+:[\w.@+-]+:ct_[a-f0-9]{32}$/.test(value);
}
/**
 * Checks whether a threadId strictly belongs to `(botId, accountId)`:
 * either the deterministic main thread `main:${botId}:${accountId}`
 * or a custom thread `t:${botId}:${accountId}:${token}`.
 */
export function isOwnedBotThreadId(threadId, botId, accountId) {
    if (typeof threadId !== "string" || threadId.length === 0 || threadId.length > 256)
        return false;
    if (threadId === `main:${botId}:${accountId}`)
        return true;
    const prefix = `t:${botId}:${accountId}:`;
    if (!threadId.startsWith(prefix))
        return false;
    return THREAD_SUFFIX_RE.test(threadId.slice(prefix.length));
}
export function isBotThreadId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 256 && !SINGLE_LINE_CONTROL_RE.test(value);
}
export function isBotThreadTitle(value) {
    if (typeof value !== "string")
        return false;
    const trimmed = value.trim();
    return trimmed.length > 0 && [...trimmed].length <= BOT_THREAD_MAX_TITLE && !SINGLE_LINE_CONTROL_RE.test(value);
}
export function isBotThreadsContext(value) {
    return platformExact(value, {
        activeThreadId: isBotThreadId,
        totalCount: v => platformInteger(v) && v >= 0 && v <= 1_000,
    });
}
export function isBotThreadSuggestion(value) {
    return platformExact(value, { title: isBotThreadTitle });
}
export function isBotThreadSummary(value) {
    if (!isPlainRecord(value))
        return false;
    return platformExact(value, {
        threadId: isBotThreadId,
        title: isBotThreadTitle,
        ...(Object.hasOwn(value, "summary")
            ? {
                summary: (v) => typeof v === "string" && v.length <= BOT_THREAD_MAX_SUMMARY && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v),
            }
            : {}),
        isMain: isBool,
        pinned: isBool,
        archived: isBool,
        messageCount: platformInteger,
        lastMessageAt: v => v === null || platformInteger(v),
        createdAt: platformInteger,
        updatedAt: platformInteger,
    });
}
export function parseBotThreadListArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            ...(Object.hasOwn(v, "includeArchived") ? { includeArchived: isBool } : {}),
            ...(Object.hasOwn(v, "limit")
                ? { limit: (x) => isPositiveInt(x) && x <= BOT_THREAD_MAX_PER_BOT }
                : {}),
        });
    });
}
export function parseBotThreadCreateArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            ...(Object.hasOwn(v, "title") ? { title: isBotThreadTitle } : {}),
        });
    });
}
export function parseBotThreadUpdateArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        if (!Object.hasOwn(v, "title") && !Object.hasOwn(v, "pinned") && !Object.hasOwn(v, "archived")) {
            return false;
        }
        return platformExact(v, {
            threadId: isBotThreadId,
            ...(Object.hasOwn(v, "title") ? { title: isBotThreadTitle } : {}),
            ...(Object.hasOwn(v, "pinned") ? { pinned: isBool } : {}),
            ...(Object.hasOwn(v, "archived") ? { archived: isBool } : {}),
        });
    });
}
export function parseBotThreadClearArgs(value) {
    return platformParseData(value, v => platformExact(v, {
        threadId: isBotThreadId,
    }));
}
export function parseBotThreadDeleteArgs(value) {
    return platformParseData(value, v => platformExact(v, {
        threadId: isBotThreadId,
    }));
}
export function parseBotThreadListResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        threads: list => Array.isArray(list) &&
            list.length <= BOT_THREAD_MAX_PER_BOT &&
            list.every(isBotThreadSummary),
    }));
}
export function parseBotThreadCreateResponse(value) {
    return platformParseData(value, v => platformExact(v, { thread: isBotThreadSummary }));
}
export function parseBotThreadUpdateResponse(value) {
    return platformParseData(value, v => platformExact(v, { thread: isBotThreadSummary }));
}
export function parseBotThreadClearResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        thread: isBotThreadSummary,
        clearedMessages: platformInteger,
    }));
}
export function parseBotThreadDeleteResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        threadId: isBotThreadId,
        deleted: d => d === true,
    }));
}

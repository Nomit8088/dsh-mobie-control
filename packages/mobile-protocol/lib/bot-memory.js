/** Three-tier Personal Agent memory contracts (`/bot/v1/memory`). Pure portable TS. */
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_MEMORY = "bot/v1/memory";
export const BOT_MEMORY_SCOPES = ["account", "bot"];
export const BOT_MEMORY_CATEGORIES = [
    "profile",
    "preference",
    "fact",
    "project",
    "workflow",
    "rule",
    "other",
];
export const BOT_MEMORY_SOURCES = ["explicit", "tool", "auto"];
export const BOT_MEMORY_EVENT_ACTIONS = ["created", "updated", "deleted"];
export const BOT_MEMORY_MAX_CONTENT = 500;
export const BOT_MEMORY_MAX_KEY = 120;
export const BOT_MEMORY_MAX_TAGS = 8;
export const BOT_MEMORY_MAX_TAG_LEN = 32;
export const BOT_MEMORY_DEFAULT_LIMIT = 500;
export const BOT_MEMORY_MAX_LIST_LIMIT = 200;
export const BOT_MEMORY_MAX_SEARCH_LIMIT = 50;
export const BOT_MEMORY_MAX_QUERY = 256;
export const BOT_MEMORY_MAX_EVENTS_PER_TURN = 16;
const MEMORY_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MEMORY_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,119}$/;
const BOT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u;
const SINGLE_LINE_CONTROL_RE = /[\p{Cc}\p{Cs}]/u;
function isPlainRecord(value) {
    if (!value || typeof value !== "object")
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
const isPositiveInt = (v) => platformInteger(v) && v > 0;
const isBool = (v) => typeof v === "boolean";
export function isBotMemoryScope(value) {
    return value === "account" || value === "bot";
}
export function isBotMemoryCategory(value) {
    return typeof value === "string" && BOT_MEMORY_CATEGORIES.includes(value);
}
export function isBotMemorySource(value) {
    return typeof value === "string" && BOT_MEMORY_SOURCES.includes(value);
}
export function isBotMemoryId(value) {
    return typeof value === "string" && MEMORY_ID_RE.test(value);
}
export function isBotMemoryKey(value) {
    return typeof value === "string" && value.length <= BOT_MEMORY_MAX_KEY && MEMORY_KEY_RE.test(value);
}
export function isBotMemoryContent(value) {
    if (typeof value !== "string")
        return false;
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= BOT_MEMORY_MAX_CONTENT && !CONTROL_CHAR_RE.test(value);
}
export function isBotMemoryTags(value) {
    if (!Array.isArray(value) || value.length > BOT_MEMORY_MAX_TAGS)
        return false;
    const seen = new Set();
    for (let i = 0; i < value.length; i++) {
        const tag = Object.getOwnPropertyDescriptor(value, i)?.value;
        if (typeof tag !== "string" ||
            tag.length === 0 ||
            tag.length > BOT_MEMORY_MAX_TAG_LEN ||
            tag.trim() !== tag ||
            SINGLE_LINE_CONTROL_RE.test(tag) ||
            seen.has(tag)) {
            return false;
        }
        seen.add(tag);
    }
    return true;
}
export function isBotMemoryContext(value) {
    return platformExact(value, {
        enabled: v => v === true,
        maxPerScope: v => isPositiveInt(v) && v <= 5_000,
    });
}
export function isBotMemoryItem(value) {
    if (!isPlainRecord(value))
        return false;
    const fields = {
        memoryId: isBotMemoryId,
        scope: isBotMemoryScope,
        ...(Object.hasOwn(value, "botId")
            ? { botId: (v) => typeof v === "string" && BOT_ID_RE.test(v) }
            : {}),
        category: isBotMemoryCategory,
        ...(Object.hasOwn(value, "key") ? { key: isBotMemoryKey } : {}),
        content: isBotMemoryContent,
        tags: isBotMemoryTags,
        pinned: isBool,
        locked: isBool,
        source: isBotMemorySource,
        confidence: v => platformInteger(v) && v >= 0 && v <= 100,
        createdAt: platformInteger,
        updatedAt: platformInteger,
    };
    if (!platformExact(value, fields))
        return false;
    if (value.scope === "bot" && !Object.hasOwn(value, "botId"))
        return false;
    if (value.scope === "account" && Object.hasOwn(value, "botId"))
        return false;
    return true;
}
export function isBotMemoryChangeEvent(value) {
    if (!isPlainRecord(value))
        return false;
    return platformExact(value, {
        eventId: isBotMemoryId,
        action: v => typeof v === "string" && BOT_MEMORY_EVENT_ACTIONS.includes(v),
        scope: isBotMemoryScope,
        memoryId: isBotMemoryId,
        summary: v => typeof v === "string" && v.length > 0 && v.length <= 200 && !SINGLE_LINE_CONTROL_RE.test(v),
        ...(Object.hasOwn(value, "previousContent") ? { previousContent: isBotMemoryContent } : {}),
        ...(Object.hasOwn(value, "previousCategory") ? { previousCategory: isBotMemoryCategory } : {}),
        ...(Object.hasOwn(value, "previousPinned") ? { previousPinned: isBool } : {}),
        ...(Object.hasOwn(value, "previousLocked") ? { previousLocked: isBool } : {}),
        at: platformInteger,
    });
}
export function isBotMemoryChangeEvents(value) {
    if (!Array.isArray(value) || value.length > BOT_MEMORY_MAX_EVENTS_PER_TURN)
        return false;
    const seen = new Set();
    for (let i = 0; i < value.length; i++) {
        const item = Object.getOwnPropertyDescriptor(value, i)?.value;
        if (!isBotMemoryChangeEvent(item) || seen.has(item.eventId))
            return false;
        seen.add(item.eventId);
    }
    return true;
}
export function parseBotMemoryListArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            scope: isBotMemoryScope,
            ...(Object.hasOwn(v, "category") ? { category: isBotMemoryCategory } : {}),
            ...(Object.hasOwn(v, "pinnedOnly") ? { pinnedOnly: isBool } : {}),
            ...(Object.hasOwn(v, "limit")
                ? { limit: (x) => isPositiveInt(x) && x <= BOT_MEMORY_MAX_LIST_LIMIT }
                : {}),
            ...(Object.hasOwn(v, "offset")
                ? { offset: (x) => platformInteger(x) && x <= 10_000 }
                : {}),
        });
    });
}
export function parseBotMemorySearchArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            ...(Object.hasOwn(v, "scope")
                ? { scope: (x) => x === "all" || isBotMemoryScope(x) }
                : {}),
            query: x => typeof x === "string" &&
                x.trim().length > 0 &&
                x.length <= BOT_MEMORY_MAX_QUERY &&
                !SINGLE_LINE_CONTROL_RE.test(x),
            ...(Object.hasOwn(v, "category") ? { category: isBotMemoryCategory } : {}),
            ...(Object.hasOwn(v, "limit")
                ? { limit: (x) => isPositiveInt(x) && x <= BOT_MEMORY_MAX_SEARCH_LIMIT }
                : {}),
        });
    });
}
export function parseBotMemoryUpsertArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            scope: isBotMemoryScope,
            ...(Object.hasOwn(v, "memoryId") ? { memoryId: isBotMemoryId } : {}),
            ...(Object.hasOwn(v, "category") ? { category: isBotMemoryCategory } : {}),
            ...(Object.hasOwn(v, "key") ? { key: (x) => x === null || isBotMemoryKey(x) } : {}),
            content: isBotMemoryContent,
            ...(Object.hasOwn(v, "tags") ? { tags: isBotMemoryTags } : {}),
            ...(Object.hasOwn(v, "pinned") ? { pinned: isBool } : {}),
            ...(Object.hasOwn(v, "locked") ? { locked: isBool } : {}),
        });
    });
}
export function parseBotMemoryDeleteArgs(value) {
    return platformParseData(value, v => platformExact(v, {
        scope: isBotMemoryScope,
        memoryId: isBotMemoryId,
    }));
}
export function parseBotMemoryClearArgs(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            scope: isBotMemoryScope,
            ...(Object.hasOwn(v, "includeLocked") ? { includeLocked: isBool } : {}),
        });
    });
}
export function parseBotMemoryListResponse(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        return platformExact(v, {
            scope: isBotMemoryScope,
            items: list => Array.isArray(list) &&
                list.length <= BOT_MEMORY_MAX_LIST_LIMIT &&
                list.every(isBotMemoryItem),
            total: platformInteger,
            limit: isPositiveInt,
        });
    });
}
export function parseBotMemorySearchResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        items: list => Array.isArray(list) &&
            list.length <= BOT_MEMORY_MAX_SEARCH_LIMIT &&
            list.every(isBotMemoryItem),
    }));
}
export function parseBotMemoryUpsertResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        item: isBotMemoryItem,
        created: isBool,
    }));
}
export function parseBotMemoryDeleteResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        scope: isBotMemoryScope,
        memoryId: isBotMemoryId,
        deleted: isBool,
    }));
}
export function parseBotMemoryClearResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        scope: isBotMemoryScope,
        deletedCount: platformInteger,
    }));
}

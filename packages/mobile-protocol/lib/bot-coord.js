import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
import { utf8 } from "./util.js";
import { isBotCoordTopicId } from "./bot-threads.js";
import { checkBotDshDispatchReceipt } from "./bot-dsh.js";
export const BOT_CAP_PENDING_DISPATCH = "bot/v1/pending-dispatch";
export const BOT_CAP_COORD_VIEW = "bot/v1/coord-view";
export const BOT_CAP_COORD_TOPICS = "bot/v1/coord-topics";
/** Optional P6 plan projection and per-item cancellation. */
export const BOT_CAP_COORD_PLAN = "bot/v1/coord-plan";
export const BOT_CAP_CHAT_FOLLOW = "bot/v1/chat-follow";
export const BOT_CHAT_FOLLOW_CHANGED = "chat_follow";
export const BOT_CHAT_FOLLOW_LIMIT = 128;
/** With zero revision and sequence, invalidate only the cross-topic projection. */
export const BOT_COORD_TOPICS_RESET = "topics";
export const BOT_COORD_TOPICS_CHANGED = "topics_changed";
export const BOT_CAP_TASK_PUSH = "bot/v1/task-push";
export const BOT_COORD_DEFAULT_LIMIT = 20;
export const BOT_COORD_MAX_LIMIT = 50;
export const BOT_COORD_PAGE_BYTES = 224 * 1024;
export const BOT_COORD_RPC_METHODS = ["bot/dispatch/pending", "bot/dispatch/decide", "bot/coord/list", "bot/coord/get", "bot/coord/events", "bot/coord/watch", "bot/coord/topic", "bot/coord/plan", "bot/coord/hold", "bot/coord/cancel", "bot/coord/follow"];
export function isBotCoordMethod(method) {
    return typeof method === "string" && BOT_COORD_RPC_METHODS.includes(method);
}
const object = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const id = (x) => typeof x === "string" && /^[\w.:@+-]{1,256}$/.test(x);
const key = (x) => id(x) && x.length <= 64;
const threadId = (x) => id(x) && !x.startsWith("group:");
const bool = (x) => typeof x === "boolean";
const text = (max) => (x) => typeof x === "string" && x.length > 0 && [...x].length <= max && !x.includes("\0");
const choice = (...values) => (x) => typeof x === "string" && values.includes(x);
const n = platformInteger;
const followTarget = (v) => v === "bot" || typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const followMode = (target) => target === "bot" ? choice("quiet", "key", "detail") : choice("off", "quiet", "key", "detail", "inherit");
const positive = (x) => typeof x === "number" && n(x) && x > 0;
const optional = (x, name, check) => Object.hasOwn(x, name) ? { [name]: check } : {};
const binding = { confirmId: id, turnId: id, toolCallId: text(128), argsDigest: (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x) };
export function parseBotCoordRpcArgs(method, raw) {
    return platformParseData(raw, x => {
        if (!object(x))
            return false;
        const limit = optional(x, "limit", v => typeof v === "number" && positive(v) && v <= BOT_COORD_MAX_LIMIT);
        const page = { threadId, ...limit, ...optional(x, "cursor", id) };
        switch (method) {
            case "bot/dispatch/pending": return platformExact(x, page);
            case "bot/dispatch/decide": return platformExact(x, { threadId, ...binding, approved: bool, operationId: id, expectedRevision: n });
            case "bot/coord/list": {
                const fields = { ...page, ...optional(x, "filter", choice("active", "pending", "completed", "archived")) };
                if (x.across !== true)
                    return platformExact(x, fields);
                const across = { ...fields, across: (v) => v === true };
                if (Object.hasOwn(x, "since"))
                    return platformExact(x, { ...across, since: n, until: n }) && Number(x.since) < Number(x.until);
                return platformExact(x, { ...across, ...optional(x, "topicThreadId", isBotCoordTopicId) });
            }
            case "bot/coord/topic":
            case "bot/coord/get": return platformExact(x, { threadId, goalId: key });
            case "bot/coord/events": return platformExact(x, { threadId, goalId: key, afterSeq: n, ...limit });
            case "bot/coord/watch": return platformExact(x, { threadId, enabled: bool });
            case "bot/coord/follow": return x.action === "get" ? platformExact(x, { threadId, action: choice("get") })
                : platformExact(x, { threadId, action: choice("set"), target: followTarget, mode: followMode(x.target), expectedRevision: n });
            case "bot/coord/plan": return platformExact(x, { threadId, goalId: key });
            case "bot/coord/hold": return platformExact(x, { threadId, goalId: key, operationId: id, expectedRevision: n, held: bool });
            case "bot/coord/cancel": return platformExact(x, { threadId, goalId: key, itemId: key, operationId: id, expectedRevision: n });
            default: return false;
        }
    });
}
export function isBotCoordChanged(x) {
    return platformExact(x, { t: choice("bot/coord/changed"), goalId: key, revision: n, lastSeq: n });
}
const preview = (x) => object(x) && platformExact(x, {
    title: text(256), summary: text(2048), action: choice("create_and_send", "send_to_session"), hostId: id,
    hostName: text(256), workspaceName: text(512), instruction: text(512), ...optional(x, "sessionName", text(512)),
    ...(x.action === "send_to_session" ? { sessionId: id } : {}),
});
const pending = (x) => platformExact(x, { ...binding, revision: positive, expiresAt: positive, preview });
const goal = (x) => object(x) && platformExact(x, { goalId: key, title: text(80), revision: n, originThreadId: threadId,
    updatedAt: n, ...optional(x, "completedAt", n), hold: bool });
const item = (x) => object(x) && platformExact(x, { itemId: key, route: choice("ordinary", "personal", "managed"),
    ...(x.route === "ordinary" ? optional(x, "receipt", checkBotDshDispatchReceipt) : {}),
    delivery: choice("prepared", "queued", "sending", "accepted", "denied", "failed", "unknown"),
    execution: choice("unknown", "running", "succeeded", "failed", "cancelled", "interrupted"),
    pending: choice("none", "approval", "question"), freshness: choice("current", "stale", "offline"), revision: n, updatedAt: n });
const planItem = (x) => object(x) && platformExact(x, { itemId: key, label: text(80), route: choice("ordinary", "personal", "managed"),
    ...(x.route === "ordinary" ? optional(x, "receipt", checkBotDshDispatchReceipt) : {}),
    delivery: choice("prepared", "queued", "sending", "accepted", "denied", "failed", "unknown"),
    execution: choice("unknown", "running", "succeeded", "failed", "cancelled", "interrupted"),
    pending: choice("none", "approval", "question"), freshness: choice("current", "stale", "offline"), revision: n, updatedAt: n,
    dependsOn: v => Array.isArray(v) && v.length <= BOT_COORD_MAX_LIMIT && v.every(key) && new Set(v).size === v.length, ready: bool,
    ...optional(x, "reason", choice("dependency", "resource-conflict", "authorization", "offline", "frozen", "completed")),
    ...optional(x, "resourceKey", key) });
const event = (x) => object(x) && platformExact(x, { eventId: key, itemId: key, seq: positive,
    kind: choice("progress", "milestone", "pending", "closed", "failure", "final"), occurredAt: n, revision: n,
    ...optional(x, "stageId", key), ...optional(x, "summary", text(240)) });
const rows = (field, check) => (v) => Array.isArray(v) && v.length <= BOT_COORD_MAX_LIMIT
    && v.every(check) && new Set(v.map(row => row[field])).size === v.length;
export function parseBotCoordResult(method, raw) {
    return platformParseData(raw, x => {
        if (!object(x) || utf8(JSON.stringify(x)).length > BOT_COORD_PAGE_BYTES)
            return false;
        const cursor = optional(x, "nextCursor", id);
        switch (method) {
            case "bot/dispatch/pending": return platformExact(x, { items: rows("confirmId", pending), ...cursor });
            case "bot/dispatch/decide": return platformExact(x, { confirmId: id, revision: positive, state: choice("claimed", "settled", "unknown", "denied", "expired", "invalidated") });
            case "bot/coord/list": return platformExact(x, { goals: rows("goalId", goal), ...cursor, syncedAt: n });
            case "bot/coord/topic": return !isBotCoordTopicId(x.originThreadId) && platformExact(x, {
                goalId: key, originThreadId: threadId, revision: n,
                ...(Object.hasOwn(x, "topicThreadId") ? { topicThreadId: isBotCoordTopicId, archived: bool } : {}),
            });
            case "bot/coord/get": return platformExact(x, { goal, items: rows("itemId", item), lastSeq: n, syncedAt: n });
            case "bot/coord/events": return platformExact(x, { goalId: key, events: rows("eventId", event), nextSeq: n, hasMore: bool, resetRequired: bool })
                && Array.isArray(x.events) && (!x.resetRequired || (!x.hasMore && !x.events.length)) && (!x.hasMore || x.events.length > 0)
                && x.events.every((e, i, all) => e.seq === Number(x.nextSeq) - all.length + i + 1);
            case "bot/coord/watch": return platformExact(x, { enabled: bool });
            case "bot/coord/follow": return platformExact(x, { threadId, revision: n, changes: v => Array.isArray(v)
                    && v.length <= (BOT_CHAT_FOLLOW_LIMIT + 1) * 8 && v.every(change => object(change)
                    && platformExact(change, { target: followTarget, mode: followMode(change.target), at: n })) });
            case "bot/coord/plan": return platformExact(x, { goalId: key, revision: n, items: rows("itemId", planItem),
                summary: (v) => object(v) && platformExact(v, { total: n, ready: n, received: n, successful: n, failed: n, blocked: n }), syncedAt: n });
            case "bot/coord/hold": return platformExact(x, { goalId: key, revision: positive, held: bool });
            case "bot/coord/cancel": return platformExact(x, { goalId: key, itemId: key, revision: positive, state: choice("cancelled", "already-finished", "unknown") });
            default: return false;
        }
    });
}

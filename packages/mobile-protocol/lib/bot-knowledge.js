import { platformParseData } from "./platform-data.js";
import { BOT_KNOWLEDGE_PROVIDERS, isBotSpaceId } from "./bot-spaces.js";
/**
 * P6 knowledge libraries per space (design 08). Optional capability `bot/v1/knowledge`, offered only
 * together with `bot/v1/spaces` and only when the node configuration enables knowledge; the accepted
 * context then carries `knowledge: true`.
 *
 * Every method is owner-only in a private chat. `spaceId` only selects one of the spaces the live
 * signed policy already allows for this account and Bot; it never widens a grant. `libraryId` must be
 * a knowledge-library resource of that space. Upstream locations, tokens and note content never
 * travel to Gateway. Errors: `permission/denied` (`scope/denied`) for scope, ownership, revoke and
 * stale-revision refusals; `capability/unavailable` without negotiation or when the provider is not
 * configured on the node; `protocol/args-invalid` for rejected frames. Provider failures are returned
 * as `permission/denied` with message `knowledge/<reason>` (see {@link BOT_KNOWLEDGE_REASONS}).
 */
export const BOT_CAP_KNOWLEDGE = "bot/v1/knowledge";
export const BOT_KNOWLEDGE_RPC_METHODS = [
    "bot/knowledge/list",
    "bot/knowledge/connection",
    "bot/knowledge/roots",
    "bot/knowledge/roots/select",
    "bot/knowledge/query",
    "bot/knowledge/sync",
    "bot/knowledge/template/preview",
    "bot/knowledge/template/confirm",
];
export function isBotKnowledgeRpcMethod(method) {
    return typeof method === "string" && BOT_KNOWLEDGE_RPC_METHODS.includes(method);
}
/**
 * `unconnected`: no node connection. `awaiting_roots`: Notion authorized but no root selected.
 * `ready`: last verification succeeded. `stale`: offline but authorized, last verified copy only.
 * `conflict`: Git replica refused (local commits, dirty tree, divergence). `revoked`: upstream or
 * policy access lost; nothing is readable. `error`: unknown failure; nothing is readable.
 */
export const BOT_KNOWLEDGE_STATES = ["unconnected", "awaiting_roots", "ready", "stale", "conflict", "revoked", "error"];
export const BOT_KNOWLEDGE_REASONS = [
    "disconnected", "select-roots", "denied", "rate-limited", "truncated", "unsupported", "conflict", "unavailable",
    "offline", "callback", "preview", "unknown", "unverified", "busy",
];
export const BOT_KNOWLEDGE_TEMPLATES = ["inbox", "ideas", "learning", "plans"];
export const BOT_KNOWLEDGE_CONNECTION_ACTIONS = ["view", "connect", "disconnect"];
export const BOT_KNOWLEDGE_MAX_LIBRARIES = 32;
export const BOT_KNOWLEDGE_MAX_ROOTS = 64;
export const BOT_KNOWLEDGE_MAX_ITEMS = 100;
export const BOT_KNOWLEDGE_TITLE_MAX = 512;
export const BOT_KNOWLEDGE_QUERY_MAX = 512;
/** Upper bound of one returned note or page body (UTF-16 code units). */
export const BOT_KNOWLEDGE_CONTENT_MAX = 65_536;
export const BOT_KNOWLEDGE_URL_MAX = 2048;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function exact(value, required, optional = {}) {
    if (!record(value))
        return false;
    for (const key of Object.keys(required))
        if (!Object.hasOwn(value, key))
            return false;
    return Object.keys(value).every(key => {
        const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : undefined;
        return check !== undefined && check(value[key]);
    });
}
const oneOf = (list) => v => typeof v === "string" && list.includes(v);
const bool = v => typeof v === "boolean";
const nonNegative = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
const positive = v => nonNegative(v) && v >= 1;
const threadId = v => isBotSpaceId(v) && !v.startsWith("group:");
const title = v => typeof v === "string" && v.length <= BOT_KNOWLEDGE_TITLE_MAX && !/[\p{Cc}\p{Cs}]/u.test(v);
const text = (max, min = 0) => v => typeof v === "string" && v.length >= min && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v);
/** Note paths and page IDs: printable, no traversal, bounded. */
export function isBotKnowledgeRef(value) {
    return typeof value === "string" && value.length >= 1 && value.length <= 1024 && value.trim() === value
        && !/[\p{Cc}\p{Cs}\\]/u.test(value) && !value.split("/").some(part => part === "" || part === "." || part === "..");
}
const cursor = v => typeof v === "string" && v.length >= 1 && v.length <= 512 && /^[\w.:@+/=-]+$/.test(v);
const actions = v => Array.isArray(v) && v.length <= 4 && v.every(oneOf(["read", "sync", "write", "manage"]))
    && new Set(v).size === v.length;
const root = v => exact(v, { rootId: isBotSpaceId, title });
const rootList = v => Array.isArray(v) && v.length <= BOT_KNOWLEDGE_MAX_ROOTS && v.every(root)
    && new Set(v.map(r => r.rootId)).size === v.length;
const library = { threadId, spaceId: isBotSpaceId, libraryId: isBotSpaceId };
export function checkBotKnowledgeLibraryView(value) {
    if (!exact(value, {
        libraryId: isBotSpaceId,
        spaceId: isBotSpaceId,
        provider: oneOf(BOT_KNOWLEDGE_PROVIDERS),
        actions,
        state: oneOf(BOT_KNOWLEDGE_STATES),
        revision: positive,
    }, { roots: rootList, lastSyncedAt: nonNegative, reason: oneOf(BOT_KNOWLEDGE_REASONS) }))
        return false;
    const view = value;
    return view.provider === "notion" || view.roots === undefined;
}
function parse(value, check) {
    return platformParseData(value, check);
}
export function parseBotKnowledgeRpcArgs(method, value) {
    switch (method) {
        case "bot/knowledge/list":
            return parse(value, v => exact(v, { threadId, spaceId: isBotSpaceId }));
        case "bot/knowledge/connection":
            return parse(value, v => exact(v, { ...library, action: oneOf(BOT_KNOWLEDGE_CONNECTION_ACTIONS) }));
        case "bot/knowledge/roots":
            return parse(value, v => exact(v, library, { cursor }));
        case "bot/knowledge/roots/select":
            return parse(value, v => exact(v, {
                ...library,
                rootIds: l => Array.isArray(l) && l.length <= BOT_KNOWLEDGE_MAX_ROOTS && l.every(isBotSpaceId) && new Set(l).size === l.length,
                expectedRevision: positive,
            }));
        case "bot/knowledge/query":
            return parse(value, v => exact(v, library, {
                query: text(BOT_KNOWLEDGE_QUERY_MAX, 1),
                ref: isBotKnowledgeRef,
            }) && (Object.hasOwn(v, "query") !== Object.hasOwn(v, "ref")));
        case "bot/knowledge/sync":
            return parse(value, v => exact(v, library));
        case "bot/knowledge/template/preview":
            return parse(value, v => exact(v, {
                ...library, parentId: isBotSpaceId, template: oneOf(BOT_KNOWLEDGE_TEMPLATES),
            }));
        case "bot/knowledge/template/confirm":
            return parse(value, v => exact(v, {
                ...library, previewId: isBotSpaceId, decision: oneOf(["approve", "cancel"]),
            }));
        default:
            return null;
    }
}
export function parseBotKnowledgeListResponse(value) {
    return parse(value, v => exact(v, {
        items: l => Array.isArray(l) && l.length <= BOT_KNOWLEDGE_MAX_LIBRARIES && l.every(checkBotKnowledgeLibraryView)
            && new Set(l.map(item => item.libraryId)).size === l.length,
    }));
}
export function parseBotKnowledgeConnectionResponse(value) {
    return parse(value, v => exact(v, { library: checkBotKnowledgeLibraryView }, {
        authUrl: u => typeof u === "string" && u.length <= BOT_KNOWLEDGE_URL_MAX && /^https:\/\/[^\s]+$/.test(u),
    }));
}
export function parseBotKnowledgeRootsResponse(value) {
    return parse(value, v => exact(v, { items: rootList }, { nextCursor: cursor }));
}
export function parseBotKnowledgeSelectRootsResponse(value) {
    return parse(value, v => exact(v, { library: checkBotKnowledgeLibraryView }));
}
const item = v => exact(v, { ref: isBotKnowledgeRef, title }, {
    snippet: text(4096),
    content: text(BOT_KNOWLEDGE_CONTENT_MAX),
    truncated: bool,
});
export function parseBotKnowledgeQueryResponse(value) {
    return parse(value, v => exact(v, {
        items: l => Array.isArray(l) && l.length <= BOT_KNOWLEDGE_MAX_ITEMS && l.every(item),
        freshness: oneOf(["fresh", "stale"]),
    }, { lastSyncedAt: nonNegative }));
}
export function parseBotKnowledgeSyncResponse(value) {
    return parse(value, v => exact(v, {
        status: oneOf(["updated", "unchanged", "offline", "conflict"]),
        library: checkBotKnowledgeLibraryView,
    }));
}
export function parseBotKnowledgeTemplatePreviewResponse(value) {
    return parse(value, v => exact(v, {
        previewId: isBotSpaceId, parentId: isBotSpaceId, title: v2 => title(v2) && v2.length > 0,
        text: text(BOT_KNOWLEDGE_CONTENT_MAX),
    }));
}
export function parseBotKnowledgeTemplateConfirmResponse(value) {
    return parse(value, v => exact(v, { state: oneOf(["written", "cancelled", "unknown"]) }, { pageId: isBotSpaceId })
        && (Object.hasOwn(v, "pageId") === (v.state === "written")));
}

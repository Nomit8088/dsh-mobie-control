import { platformParseData } from "./platform-data.js";
import { isBotVaultPath } from "./bot-app-connections.js";
import { BOT_DSH_MAX_HOSTS } from "./bot-dsh.js";
import { BOT_KNOWLEDGE_PROVIDERS, BOT_SPACE_ID_MAX, isBotSpaceId } from "./bot-spaces.js";
import { isBotCoordTopicId } from "./bot-threads.js";
import { utf8 } from "./util.js";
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
export const BOT_CAP_KNOWLEDGE_HUB = "bot/v1/knowledge-hub";
export const BOT_KNOWLEDGE_HUB_RPC_METHODS = [
    "bot/knowledge/catalog",
    "bot/knowledge/register",
    "bot/knowledge/forget",
    "bot/knowledge/default",
    "bot/knowledge/settings",
    "bot/knowledge/browse",
    "bot/knowledge/status",
    "bot/knowledge/pull",
    "bot/knowledge/preview",
    "bot/knowledge/confirm",
    "bot/knowledge/receipt",
];
export function isBotKnowledgeHubRpcMethod(method) {
    return typeof method === "string" && BOT_KNOWLEDGE_HUB_RPC_METHODS.includes(method);
}
export const BOT_KNOWLEDGE_RPC_METHODS = [
    "bot/knowledge/list",
    "bot/knowledge/connection",
    "bot/knowledge/roots",
    "bot/knowledge/roots/select",
    "bot/knowledge/query",
    "bot/knowledge/sync",
    "bot/knowledge/template/preview",
    "bot/knowledge/template/confirm",
    ...BOT_KNOWLEDGE_HUB_RPC_METHODS,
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
/** Owner registrations plus preconfigured libraries across spaces. */
export const BOT_KNOWLEDGE_MAX_CATALOG = 2 * BOT_KNOWLEDGE_MAX_LIBRARIES;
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
const text = (max, min = 0) => (v) => typeof v === "string" && v.length >= min && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v);
/** Note paths and page IDs: printable, no traversal, bounded. */
export function isBotKnowledgeRef(value) {
    return typeof value === "string" && value.length >= 1 && value.length <= 1024 && value.trim() === value
        && !/[\p{Cc}\p{Cs}\\]/u.test(value) && !value.split("/").some(part => part === "" || part === "." || part === "..");
}
export function isBotKnowledgeCommit(value) {
    return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
}
export function isBotKnowledgeBranch(value) {
    return typeof value === "string" && value.length <= 200 && value !== "HEAD" && !value.includes("..")
        && value.split("/").every(part => /^\w[\w.-]*$/u.test(part) && !part.endsWith(".") && !part.endsWith(".lock"));
}
/** Both Git writers must be able to address the exact path shown at confirmation. */
export function isKnowledgeWritePath(v) {
    if (!isBotVaultPath(v) || utf8(v).length > 1024 || v.split("/").length > 48)
        return false;
    return v.split("/").every(part => {
        const key = part.normalize("NFKC").toLowerCase();
        return utf8(part).length <= 255 && !/\p{Default_Ignorable_Code_Point}/u.test(key)
            && !key.startsWith(".") && key !== "skills" && key !== "git~1"
            && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/u.test(key);
    });
}
export const isKnowledgeWriteText = text(BOT_KNOWLEDGE_CONTENT_MAX, 1);
const cursor = v => typeof v === "string" && v.length >= 1 && v.length <= 512 && /^[\w.:@+/=-]+$/.test(v);
const actions = v => Array.isArray(v) && v.length <= 4 && v.every(oneOf(["read", "sync", "write", "manage"]))
    && new Set(v).size === v.length;
const root = v => exact(v, { rootId: isBotSpaceId, title });
const rootList = v => Array.isArray(v) && v.length <= BOT_KNOWLEDGE_MAX_ROOTS && v.every(root)
    && new Set(v.map(r => r.rootId)).size === v.length;
const library = { threadId, spaceId: isBotSpaceId, libraryId: isBotSpaceId };
const privateThread = v => threadId(v) && !isBotCoordTopicId(v);
const hubLibrary = { ...library, threadId: privateThread };
const optionalSpace = { spaceId: isBotSpaceId };
const defaultSpaceId = v => v === null || isBotSpaceId(v);
const label = v => typeof v === "string" && v.length >= 1 && v.length <= BOT_SPACE_ID_MAX
    && v.trim() === v && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v);
const hostId = v => typeof v === "string" && /^h_[a-f0-9]{32}$/u.test(v);
const settings = { mode: oneOf(["read", "bot", "dsh"]), autoSync: bool, suggest: bool };
const markdown = /\.md$/iu;
const draft = {
    ref: (v) => isBotKnowledgeRef(v) && (markdown.test(v) ? isKnowledgeWritePath(v) : isBotSpaceId(v)),
    title: (v) => title(v) && v.trim().length > 0,
    text: isKnowledgeWriteText,
};
/** Syntax only. The node enforces the connector allowlist and pins the approved address. */
function remoteUrl(value) {
    if (typeof value !== "string" || value.length > BOT_KNOWLEDGE_URL_MAX
        || !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/(?:[\w.-]+\/)*[\w.-]+\/?$/u.test(value))
        return false;
    const url = new URL(value);
    return url.href === value && !/^[\d.]+$/.test(url.hostname)
        && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(url.hostname);
}
function registration(value) {
    if (!record(value))
        return false;
    const input = { threadId: privateThread, label };
    if (value.provider === "notion")
        return exact(value, { ...input, provider: oneOf(["notion"]) }, optionalSpace);
    return exact(value, { ...input, provider: oneOf(["obsidian"]), remoteUrl, branch: isBotKnowledgeBranch }, {
        ...optionalSpace, notesSubdir: isBotVaultPath, intranet: bool,
        token: v => typeof v === "string" && /^[\x21-\x7e]{1,2048}$/u.test(v),
    });
}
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
        case "bot/knowledge/catalog":
            return parse(value, v => exact(v, { threadId: privateThread }, optionalSpace));
        case "bot/knowledge/register":
            return parse(value, registration);
        case "bot/knowledge/forget":
            return parse(value, v => exact(v, { threadId: privateThread, libraryId: isBotSpaceId, expectedRevision: positive }, optionalSpace));
        case "bot/knowledge/default":
            return parse(value, v => exact(v, { threadId: privateThread, defaultSpaceId }, optionalSpace));
        case "bot/knowledge/settings":
            return parse(value, v => exact(v, { ...hubLibrary, ...settings, expectedRevision: positive }));
        case "bot/knowledge/browse":
            return parse(value, v => exact(v, hubLibrary, { prefix: isBotKnowledgeRef, cursor }));
        case "bot/knowledge/status":
            return parse(value, v => exact(v, hubLibrary));
        case "bot/knowledge/pull":
            return parse(value, v => exact(v, { ...hubLibrary, hostId, baseVersion: isBotKnowledgeCommit }));
        case "bot/knowledge/preview":
            return parse(value, v => exact(v, { ...hubLibrary, ...draft }, { hostId })
                && (!Object.hasOwn(v, "hostId") || markdown.test(v.ref)));
        case "bot/knowledge/confirm":
            return parse(value, v => exact(v, {
                ...hubLibrary, previewId: isBotSpaceId, decision: oneOf(["approve", "cancel"]),
            }));
        case "bot/knowledge/receipt":
            return parse(value, v => exact(v, { ...hubLibrary, previewId: isBotSpaceId }));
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
function catalogItem(value) {
    if (!exact(value, {
        libraryId: isBotSpaceId, provider: oneOf(BOT_KNOWLEDGE_PROVIDERS), label, ...settings, revision: positive, managed: bool,
    }, { branch: isBotKnowledgeBranch, notesSubdir: isBotVaultPath }))
        return false;
    const item = value;
    if (item.provider === "notion")
        return !item.autoSync && item.mode !== "dsh" && item.branch === undefined && item.notesSubdir === undefined;
    return !item.managed || item.mode !== "bot";
}
export function parseBotKnowledgeCatalogResponse(value) {
    return parse(value, v => exact(v, {
        items: list => Array.isArray(list) && list.length <= BOT_KNOWLEDGE_MAX_CATALOG && list.every(catalogItem)
            && new Set(list.map(item => item.libraryId)).size === list.length,
        notionAvailable: bool,
    }, { defaultSpaceId: isBotSpaceId }));
}
export function parseBotKnowledgeRegisterResponse(value) {
    return parse(value, v => exact(v, { item: catalogItem }));
}
export const parseBotKnowledgeSettingsResponse = parseBotKnowledgeRegisterResponse;
export function parseBotKnowledgeForgetResponse(value) {
    return parse(value, v => exact(v, { removed: flag => flag === true }));
}
export function parseBotKnowledgeDefaultResponse(value) {
    return parse(value, v => exact(v, { defaultSpaceId }));
}
const entry = v => exact(v, { kind: oneOf(["folder", "note"]), ref: isBotKnowledgeRef, title });
export function parseBotKnowledgeBrowseResponse(value) {
    return parse(value, v => exact(v, {
        items: list => Array.isArray(list) && list.length <= BOT_KNOWLEDGE_MAX_ITEMS && list.every(entry)
            && new Set(list.map(item => item.ref)).size === list.length,
        freshness: oneOf(["fresh", "stale"]),
    }, { nextCursor: cursor, lastSyncedAt: nonNegative }));
}
const host = v => exact(v, {
    hostId, label: x => title(x) && x.length > 0,
    state: oneOf(["current", "behind", "dirty", "offline", "unknown", "conflict"]),
}, { commit: isBotKnowledgeCommit });
const event = v => exact(v, { at: nonNegative, state: isBotSpaceId }, { commit: isBotKnowledgeCommit });
export function parseBotKnowledgeStatusResponse(value) {
    return parse(value, v => exact(v, {
        hosts: list => Array.isArray(list) && list.length <= BOT_DSH_MAX_HOSTS && list.every(host)
            && new Set(list.map(item => item.hostId)).size === list.length,
        events: list => Array.isArray(list) && list.length <= BOT_KNOWLEDGE_MAX_ITEMS && list.every(event),
    }, { botCommit: isBotKnowledgeCommit, remoteCommit: isBotKnowledgeCommit, lastSyncedAt: nonNegative }));
}
export function parseBotKnowledgePullResponse(value) {
    return parse(value, v => exact(v, { state: oneOf(["pulled"]), commit: isBotKnowledgeCommit })
        || exact(v, { state: oneOf(["conflict", "failed", "unknown"]) }));
}
export function parseBotKnowledgePreviewResponse(value) {
    return parse(value, v => {
        if (!exact(v, {
            previewId: isBotSpaceId, libraryId: isBotSpaceId, ...draft, mode: oneOf(["bot", "dsh"]), baseVersion: isBotSpaceId, expiresAt: positive,
        }, { hostId }))
            return false;
        const preview = v;
        if (preview.mode === "bot")
            return preview.hostId === undefined;
        return preview.hostId !== undefined && markdown.test(preview.ref) && isBotKnowledgeCommit(preview.baseVersion);
    });
}
export function parseBotKnowledgeConfirmResponse(value) {
    return parse(value, v => {
        if (!exact(v, {
            previewId: isBotSpaceId, state: oneOf(["cancelled", "written", "pushed", "indexed", "conflict", "unknown", "pending", "failed"]),
        }, { commit: isBotKnowledgeCommit, pageId: isBotSpaceId }))
            return false;
        const result = v;
        if (result.state === "written")
            return result.pageId !== undefined && result.commit === undefined;
        if (result.pageId !== undefined)
            return false;
        if (result.state === "pushed" || result.state === "indexed")
            return result.commit !== undefined;
        return result.state === "unknown" || result.commit === undefined;
    });
}
export const parseBotKnowledgeReceiptResponse = parseBotKnowledgeConfirmResponse;

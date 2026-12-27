import { BOT_MEMORY_CATEGORIES } from "./bot-memory.js";
import { platformParseData } from "./platform-data.js";
/**
 * P7 spaces (design 09): topic routing, owner labels, confirmed cross-space transfer and owner
 * memory management. Optional capability: when a node does not advertise it the App keeps the
 * legacy single-scope behaviour and never sends these methods.
 *
 * The node offers `bot/v1/spaces` only when its configuration enables spaces and the signed policy
 * of the account carries a `spaces` section; the accepted context then carries `spaces: true`.
 * Wire errors reuse existing codes: `permission/denied` (message `scope/denied`) for every scope,
 * egress, ownership, digest, expiry or replay refusal, `capability/unavailable` when the session
 * did not negotiate the capability, and `protocol/args-invalid` for frames the parsers reject.
 */
export const BOT_CAP_SPACES = "bot/v1/spaces";
export const BOT_SPACE_RPC_METHODS = [
    "bot/space/list",
    "bot/space/configure",
    "bot/space/resolve",
    "bot/space/transfer/prepare",
    "bot/space/transfer/confirm",
    "bot/space/memory/classify",
    "bot/space/memory/list",
    "bot/space/memory/undo",
    "bot/space/memory/delete",
];
export function isBotSpaceRpcMethod(method) {
    return typeof method === "string" && BOT_SPACE_RPC_METHODS.includes(method);
}
export const BOT_SPACE_KINDS = ["personal", "technical", "business"];
export const BOT_SPACE_RESOLVE_MODES = ["primary", "temporary", "choose", "unassigned", "legacy"];
export const BOT_SPACE_TRANSFER_DECISIONS = ["approve", "reject", "cancel"];
/**
 * `pending` until the owner decides. `approved` carries a single-use `approvedRef`; `written` and
 * `unknown` are the writer's outcomes (unknown is never offered again). `rejected`, `cancelled`,
 * `expired` and `invalidated` (digest, target or revision changed) never yield a usable reference.
 */
export const BOT_SPACE_TRANSFER_STATES = [
    "pending", "approved", "rejected", "cancelled", "expired", "invalidated", "written", "unknown",
];
export const BOT_SPACE_MEMORY_LEVELS = ["global", "space"];
export const BOT_SPACE_ID_MAX = 256;
export const BOT_SPACE_MAX_ITEMS = 64;
export const BOT_SPACE_LABEL_MAX = 80;
export const BOT_SPACE_TRANSFER_MAX_REFS = 16;
export const BOT_SPACE_TRANSFER_EXCERPT_MAX = 4096;
export const BOT_SPACE_TRANSFER_TITLE_MAX = 120;
/** Upper bound of the UTF-8 bytes (title + text) a transfer may move. */
export const BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES = 16 * 1024;
/** Matches the node-side batch limit of the memory migration. */
export const BOT_SPACE_CLASSIFY_MAX_IDS = 100;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** Exact keys: all of `required`, any of `optional`, nothing else. */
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
export function isBotSpaceId(value) {
    return typeof value === "string" && value.length >= 1 && value.length <= BOT_SPACE_ID_MAX && /^[\w.:@+-]+$/.test(value);
}
const threadId = v => isBotSpaceId(v) && !v.startsWith("group:");
const revision = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
const positive = v => revision(v) && v >= 1;
const bool = v => typeof v === "boolean";
const oneOf = (list) => v => typeof v === "string" && list.includes(v);
const sha256Hex = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const line = (max) => v => typeof v === "string" && v.length >= 1 && v.length <= max && v.trim() === v && !/[\p{Cc}\p{Cs}]/u.test(v);
/** Multi-line text: tabs and newlines allowed, other controls and lone surrogates rejected. */
const body = (max, min = 1) => v => typeof v === "string" && v.length >= min && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v);
const uniqueList = (item, max, key) => v => Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(item)
    && new Set(key ? v.map(key) : v).size === v.length;
const labelCheck = line(BOT_SPACE_LABEL_MAX);
export function isBotSpaceLabel(value) {
    return labelCheck(value);
}
const kind = oneOf(BOT_SPACE_KINDS);
const item = v => exact(v, {
    spaceId: isBotSpaceId, kind, revision: positive, egress: bool, labelRevision: revision,
}, { label: isBotSpaceLabel }) && (v.label === undefined) === (v.labelRevision === 0);
const choice = v => exact(v, { spaceId: isBotSpaceId, kind }, { label: isBotSpaceLabel });
const sourceRef = v => exact(v, { messageId: isBotSpaceId }, { excerpt: body(BOT_SPACE_TRANSFER_EXCERPT_MAX) });
const targetRef = v => exact(v, { libraryId: isBotSpaceId, rootRef: isBotSpaceId });
const byId = (v) => (record(v) ? v.messageId : v);
function parse(value, check) {
    return platformParseData(value, check);
}
export function parseBotSpaceListArgs(value) {
    return parse(value, v => exact(v, { threadId }));
}
export function parseBotSpaceListResponse(value) {
    return parse(value, v => exact(v, {
        items: list => Array.isArray(list) && list.length <= BOT_SPACE_MAX_ITEMS && list.every(item)
            && new Set(list.map(entry => entry.spaceId)).size === list.length,
    }));
}
export function parseBotSpaceConfigureArgs(value) {
    return parse(value, v => exact(v, { threadId, spaceId: isBotSpaceId, label: isBotSpaceLabel, expectedRevision: revision }));
}
export function parseBotSpaceConfigureResponse(value) {
    return parse(value, v => exact(v, { spaceId: isBotSpaceId, revision: positive }));
}
export function parseBotSpaceResolveArgs(value) {
    return parse(value, v => exact(v, { threadId, messageId: isBotSpaceId }, { explicitTarget: isBotSpaceId }));
}
export function parseBotSpaceResolveResponse(value) {
    return parse(value, v => {
        if (!exact(v, { mode: oneOf(BOT_SPACE_RESOLVE_MODES) }, {
            spaceId: isBotSpaceId,
            contextId: isBotSpaceId,
            choices: uniqueList(choice, BOT_SPACE_MAX_ITEMS, c => (record(c) ? c.spaceId : c)),
        }))
            return false;
        const r = v;
        const routed = r.mode === "primary" || r.mode === "temporary";
        return (r.spaceId !== undefined) === routed && (r.contextId !== undefined) === routed
            && (r.choices !== undefined) === (r.mode === "choose");
    });
}
export function parseBotSpaceTransferPrepareArgs(value) {
    return parse(value, v => exact(v, {
        threadId,
        sourceRefs: uniqueList(sourceRef, BOT_SPACE_TRANSFER_MAX_REFS, byId),
        toSpaceId: isBotSpaceId,
        targetRef,
    }, { title: line(BOT_SPACE_TRANSFER_TITLE_MAX) }));
}
export function parseBotSpaceTransferPrepareResponse(value) {
    return parse(value, v => exact(v, {
        transferId: isBotSpaceId,
        preview: p => exact(p, {
            fromSpaceId: isBotSpaceId,
            toSpaceId: isBotSpaceId,
            targetRef,
            title: line(BOT_SPACE_TRANSFER_TITLE_MAX),
            text: body(BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES),
            bytes: v2 => positive(v2) && v2 <= BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES,
        }) && p.fromSpaceId !== p.toSpaceId,
        digest: sha256Hex,
        expiresAt: positive,
    }));
}
export function parseBotSpaceTransferConfirmArgs(value) {
    return parse(value, v => exact(v, {
        threadId, transferId: isBotSpaceId, digest: sha256Hex, decision: oneOf(BOT_SPACE_TRANSFER_DECISIONS),
    }));
}
export function parseBotSpaceTransferConfirmResponse(value) {
    return parse(value, v => exact(v, { state: oneOf(BOT_SPACE_TRANSFER_STATES) }, { approvedRef: isBotSpaceId })
        && (v.approvedRef !== undefined) === (v.state === "approved"));
}
export function parseBotSpaceMemoryClassifyArgs(value) {
    return parse(value, v => {
        if (!exact(v, {
            threadId,
            batchId: isBotSpaceId,
            memoryIds: uniqueList(isBotSpaceId, BOT_SPACE_CLASSIFY_MAX_IDS),
            targetLevel: oneOf(BOT_SPACE_MEMORY_LEVELS),
        }, { spaceId: isBotSpaceId, explicitSourceId: isBotSpaceId }))
            return false;
        const a = v;
        return a.targetLevel === "space"
            ? a.spaceId !== undefined && a.explicitSourceId === undefined
            : a.spaceId === undefined && a.explicitSourceId !== undefined;
    });
}
export function parseBotSpaceMemoryClassifyResponse(value) {
    return parse(value, v => exact(v, { revision: revision, changed: revision }));
}
// ---------------------------------------------------------------------------
// Owner memory management (`bot/space/memory/list|undo|delete`)
// ---------------------------------------------------------------------------
/** `unclassified` lists the legacy L1/L2 rows, which are never injected while spaces are routed. */
export const BOT_SPACE_MEMORY_LIST_LEVELS = ["global", "space", "unclassified"];
export const BOT_SPACE_MEMORY_LIST_MAX = 100;
export const BOT_SPACE_MEMORY_CONTENT_MAX = 4096;
const category = v => typeof v === "string" && BOT_MEMORY_CATEGORIES.includes(v);
const timestamp = v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export function parseBotSpaceMemoryListArgs(value) {
    return parse(value, v => {
        if (!exact(v, { threadId, level: oneOf(BOT_SPACE_MEMORY_LIST_LEVELS) }, {
            spaceId: isBotSpaceId,
            limit: l => positive(l) && l <= BOT_SPACE_MEMORY_LIST_MAX,
            offset: revision,
        }))
            return false;
        const a = v;
        return (a.spaceId !== undefined) === (a.level === "space");
    });
}
const memoryEntry = v => {
    if (!exact(v, {
        memoryId: isBotSpaceId,
        level: oneOf(BOT_SPACE_MEMORY_LIST_LEVELS),
        category,
        content: body(BOT_SPACE_MEMORY_CONTENT_MAX),
        pinned: bool,
        locked: bool,
        createdAt: timestamp,
        updatedAt: timestamp,
    }, {
        spaceId: isBotSpaceId,
        legacyLevel: oneOf(["account", "bot"]),
        evidence: oneOf(["user_message", "owner_classify"]),
    }))
        return false;
    const e = v;
    return (e.spaceId !== undefined) === (e.level === "space")
        && (e.legacyLevel !== undefined) === (e.level === "unclassified")
        && (e.evidence !== undefined) === (e.level === "global");
};
export function parseBotSpaceMemoryListResponse(value) {
    return parse(value, v => exact(v, {
        items: list => Array.isArray(list) && list.length <= BOT_SPACE_MEMORY_LIST_MAX && list.every(memoryEntry),
        total: revision,
    }));
}
export function parseBotSpaceMemoryUndoArgs(value) {
    return parse(value, v => exact(v, { threadId, batchId: isBotSpaceId }));
}
export function parseBotSpaceMemoryDeleteArgs(value) {
    return parse(value, v => {
        if (!exact(v, { threadId, level: oneOf(BOT_SPACE_MEMORY_LEVELS), memoryId: isBotSpaceId }, { spaceId: isBotSpaceId }))
            return false;
        const a = v;
        return (a.spaceId !== undefined) === (a.level === "space");
    });
}
export function parseBotSpaceMemoryDeleteResponse(value) {
    return parse(value, v => exact(v, { deleted: bool }));
}
/** Strict args check for every `bot/space/*` method, used by the shared frame parser. */
export function parseBotSpaceRpcArgs(method, value) {
    switch (method) {
        case "bot/space/list": return parseBotSpaceListArgs(value);
        case "bot/space/configure": return parseBotSpaceConfigureArgs(value);
        case "bot/space/resolve": return parseBotSpaceResolveArgs(value);
        case "bot/space/transfer/prepare": return parseBotSpaceTransferPrepareArgs(value);
        case "bot/space/transfer/confirm": return parseBotSpaceTransferConfirmArgs(value);
        case "bot/space/memory/classify": return parseBotSpaceMemoryClassifyArgs(value);
        case "bot/space/memory/list": return parseBotSpaceMemoryListArgs(value);
        case "bot/space/memory/undo": return parseBotSpaceMemoryUndoArgs(value);
        case "bot/space/memory/delete": return parseBotSpaceMemoryDeleteArgs(value);
        default: return null;
    }
}
export function isBotTurnSpaceRoute(value) {
    return exact(value, { mode: oneOf(["primary", "temporary"]), spaceId: isBotSpaceId, contextId: isBotSpaceId });
}
// ---------------------------------------------------------------------------
// Signed policy section (Gateway → node, inside `bot-policy` account entries)
// ---------------------------------------------------------------------------
/**
 * Trusted upper bound of one account's spaces on one node. Gateway signs it; the node intersects it
 * with live local state (connections, credentials, topic bindings). Gateway never stores or sends
 * note titles, indexes, bodies or tokens. Absent on nodes that did not report `spaces: true`.
 */
export const BOT_SPACE_RESOURCE_TYPES = ["knowledge-library", "dsh-host", "connector"];
export const BOT_KNOWLEDGE_PROVIDERS = ["notion", "obsidian"];
export const BOT_KNOWLEDGE_ACTIONS = ["read", "sync", "write", "manage"];
/** Upper bound only. The Gateway gates expanded Obsidian grants on node support. */
export const BOT_KNOWLEDGE_PROVIDER_ACTIONS = {
    notion: ["read", "write", "manage"],
    obsidian: BOT_KNOWLEDGE_ACTIONS,
};
/** Account-level connectors a space may additionally bind. Unbound connectors are not mounted in routed turns. */
export const BOT_SPACE_CONNECTOR_IDS = ["google", "mail", "cli", "mcp", "gitlab", "cteam"];
export const BOT_SPACE_CONNECTOR_ACTIONS = ["read", "write"];
export const BOT_SPACE_POLICY_MAX_SPACES = 64;
export const BOT_SPACE_POLICY_MAX_RESOURCES = 32;
const actionsOf = (allowed) => v => Array.isArray(v) && v.length >= 1 && v.length <= allowed.length && v.every(a => typeof a === "string" && allowed.includes(a))
    && new Set(v).size === v.length;
export function checkBotSpacePolicyResource(value) {
    if (!record(value))
        return false;
    switch (value.resourceType) {
        case "knowledge-library": {
            const provider = value.provider;
            return exact(value, {
                resourceType: v => v === "knowledge-library",
                resourceId: isBotSpaceId,
                provider: oneOf(BOT_KNOWLEDGE_PROVIDERS),
                actions: v => BOT_KNOWLEDGE_PROVIDERS.includes(provider)
                    && actionsOf(BOT_KNOWLEDGE_PROVIDER_ACTIONS[provider])(v)
                    && (provider !== "obsidian" || (Array.isArray(v) && (!v.includes("write") || v.includes("manage"))
                        && (!v.includes("manage") || v.includes("read")))),
                revision: positive,
            });
        }
        case "dsh-host":
            return exact(value, {
                resourceType: v => v === "dsh-host",
                resourceId: isBotSpaceId,
                actions: actionsOf(["dispatch"]),
                revision: positive,
            });
        case "connector":
            return exact(value, {
                resourceType: v => v === "connector",
                resourceId: oneOf(BOT_SPACE_CONNECTOR_IDS),
                actions: v => actionsOf(BOT_SPACE_CONNECTOR_ACTIONS)(v) && v.includes("read"),
                revision: positive,
            });
        default:
            return false;
    }
}
export function checkBotSpacePolicyGrant(value) {
    return exact(value, {
        botId: isBotSpaceId,
        spaceId: isBotSpaceId,
        kind,
        revision: positive,
        enabled: bool,
        egress: bool,
        resources: v => Array.isArray(v) && v.length <= BOT_SPACE_POLICY_MAX_RESOURCES && v.every(checkBotSpacePolicyResource)
            && new Set(v.map(r => `${r.resourceType}\0${r.resourceId}`)).size === v.length,
    });
}
export function checkBotAccountSpacePolicy(value) {
    return exact(value, {
        revision: positive,
        items: v => Array.isArray(v) && v.length <= BOT_SPACE_POLICY_MAX_SPACES && v.every(checkBotSpacePolicyGrant)
            && new Set(v.map(g => `${g.botId}\0${g.spaceId}`)).size === v.length,
    });
}
export function parseBotAccountSpacePolicy(value) {
    return parse(value, checkBotAccountSpacePolicy);
}
// ---------------------------------------------------------------------------
// App → Gateway space policy management (registered App requests)
// ---------------------------------------------------------------------------
export const PLATFORM_APP_BOT_SPACES_LIST_PATH = "/api/v1/app/bot-spaces/list";
export const PLATFORM_APP_BOT_SPACES_POLICY_PATH = "/api/v1/app/bot-spaces/policy";
/** Web console / admin equivalent of design 09's `POST /api/v1/resources/spaces/policy`. */
export const PLATFORM_SPACES_POLICY_PATH = "/api/v1/resources/spaces/policy";
const resourceInput = v => record(v) && checkBotSpacePolicyResource({ ...v, revision: 1 }) && !Object.hasOwn(v, "revision");
export function parsePlatformBotSpacePolicyRequest(value) {
    return parse(value, v => exact(v, {
        nodeId: isBotSpaceId,
        botId: isBotSpaceId,
        spaceId: isBotSpaceId,
        kind,
        enabled: bool,
        egress: bool,
        resources: list => Array.isArray(list) && list.length <= BOT_SPACE_POLICY_MAX_RESOURCES && list.every(resourceInput)
            && new Set(list.map(r => `${r.resourceType}\0${r.resourceId}`)).size === list.length,
        expectedRevision: revision,
    }, { registrationId: isBotSpaceId }));
}
export function parsePlatformBotSpacePolicyResponse(value) {
    return parse(value, v => exact(v, { spaceId: isBotSpaceId, revision: positive, policyRevision: positive }));
}
export function parsePlatformBotSpaceListRequest(value) {
    return parse(value, v => exact(v, { nodeId: isBotSpaceId, botId: isBotSpaceId }, { registrationId: isBotSpaceId }));
}
export function parsePlatformBotSpaceListResponse(value) {
    return parse(value, v => exact(v, {
        policyRevision: revision,
        items: list => Array.isArray(list) && list.length <= BOT_SPACE_POLICY_MAX_SPACES && list.every(checkBotSpacePolicyGrant),
    }));
}

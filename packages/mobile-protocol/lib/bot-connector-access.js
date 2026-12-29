import { actionOf, bool, isSha256Hex, literal, positiveInt } from "./bot-fields.js";
import { BOT_ERROR_DEFINITIONS, isBotId } from "./bot-contracts.js";
import { isBotMailAddress } from "./bot-mail.js";
import { isBotMcpServerId } from "./bot-mcp.js";
import { isBotPrivateOperationId } from "./bot-private.js";
import { platformParseData } from "./platform-data.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { utf8 } from "./util.js";
export const BOT_CAP_CONNECTOR_ACCESS = "bot/v1/connector-access";
export const BOT_CAP_ACCOUNT_CONNECTORS = "bot/v1/account-connectors";
export const BOT_CONNECTOR_ACCESS_DEFAULT_LIMIT = 20;
export const BOT_CONNECTOR_ACCESS_MAX_LIMIT = 50;
export const BOT_CONNECTOR_ACCESS_PAGE_BYTES = 224 * 1024;
export const BOT_CONNECTOR_MAX_ACTIONS = 32;
export const BOT_CONNECTOR_MAX_SELECTED_IDS = 100;
export const BOT_CONNECTOR_MAX_UPSTREAM_LABELS = 32;
export const BOT_CONNECTOR_APPS = ["google", "qq", "github", "feishu", "wecom", "mcp"];
export const BOT_CONNECTOR_CONNECTION_STATES = ["disconnected", "connected", "reauthorize"];
export const BOT_CONNECTOR_UPSTREAM_STATES = ["verified", "partial", "unknown"];
export const BOT_CONNECTOR_ACCESS_REASONS = [
    "ok",
    "disabled",
    "blocked",
    "unavailable",
    "reauthorize",
    "restricted",
];
export const BOT_CONNECTOR_BLOCKED_BY = ["app", "service", "both"];
export const BOT_CONNECTOR_OPERATION_STATES = [
    "needs_auth",
    "pending",
    "applied",
    "cancelled",
    "expired",
    "failed",
    "unknown",
];
function makeSpec(input) {
    const sensitiveActions = input.sensitiveActions ?? [];
    return {
        ...input,
        sensitiveActions,
        allActions: [...new Set([...input.readActions, ...input.writeActions, ...sensitiveActions])],
    };
}
export const BOT_CONNECTOR_SERVICE_CATALOG = [
    makeSpec({
        app: "google",
        service: "calendar",
        readActions: ["search", "read"],
        writeActions: ["create_event", "update_event"],
        sensitiveActions: ["delete_event"],
        allowedResources: ["primary"],
        defaultResource: "primary",
        allowGroupRead: true,
        allowScheduleRead: true,
    }),
    makeSpec({
        app: "google",
        service: "gmail",
        readActions: ["search", "read"],
        writeActions: ["create_draft"],
        sensitiveActions: ["send"],
        allowedResources: ["account"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: true,
    }),
    makeSpec({
        app: "google",
        service: "drive",
        readActions: ["search", "read"],
        // Drive REST API v3 lacks atomic If-Match / version locking on files.update; keep update_file disabled.
        writeActions: ["create_file"],
        allowedResources: ["account", "selected"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: true,
    }),
    makeSpec({
        app: "qq",
        service: "mail",
        readActions: ["list_folders", "list", "search", "read"],
        writeActions: ["create_draft", "mark_read", "mark_unread"],
        sensitiveActions: ["send", "delete"],
        allowedResources: ["account", "selected"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: true,
    }),
    makeSpec({
        app: "github",
        service: "github",
        readActions: ["list", "view"],
        writeActions: ["create_issue", "comment_issue", "create_pr", "comment_pr"],
        allowedResources: ["account", "selected"],
        defaultResource: "selected",
        allowGroupRead: true,
        allowScheduleRead: false,
    }),
    makeSpec({
        app: "feishu",
        service: "calendar",
        readActions: ["search", "read"],
        writeActions: ["create_event", "update_event"],
        allowedResources: ["account", "primary"],
        defaultResource: "primary",
        allowGroupRead: true,
        allowScheduleRead: false,
    }),
    makeSpec({
        app: "feishu",
        service: "drive",
        readActions: ["search", "read"],
        writeActions: [],
        allowedResources: ["account", "selected"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: false,
    }),
    makeSpec({
        app: "feishu",
        service: "im",
        readActions: ["search", "read"],
        writeActions: [],
        sensitiveActions: ["send"],
        allowedResources: ["account", "selected"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: false,
    }),
    makeSpec({
        app: "wecom",
        service: "doc",
        readActions: ["search", "read"],
        writeActions: [],
        allowedResources: ["account", "selected"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: false,
    }),
    makeSpec({
        app: "wecom",
        service: "im",
        readActions: ["search", "read"],
        writeActions: [],
        sensitiveActions: ["send"],
        allowedResources: ["account", "selected"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: false,
    }),
    makeSpec({
        app: "mcp",
        service: "mcp",
        readActions: ["read"],
        writeActions: ["write"],
        allowedResources: ["account", "selected"],
        defaultResource: "account",
        allowGroupRead: true,
        allowScheduleRead: false,
    }),
];
const SERVICE_SPEC_MAP = new Map(BOT_CONNECTOR_SERVICE_CATALOG.map(spec => [`${spec.app}:${spec.service}`, spec]));
export function getBotConnectorServiceSpec(app, service) {
    return SERVICE_SPEC_MAP.get(`${app}:${service}`);
}
export function listBotConnectorServiceSpecs(app) {
    return BOT_CONNECTOR_SERVICE_CATALOG.filter(spec => spec.app === app);
}
const record = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const optional = (x, name, check) => Object.hasOwn(x, name) ? { [name]: check } : {};
const nonNegInt = (v) => typeof v === "number" && platformInteger(v) && v >= 0;
const limitOk = (v) => positiveInt(v) && v <= BOT_CONNECTOR_ACCESS_MAX_LIMIT;
export function isBotConnectorApp(value) {
    return typeof value === "string" && BOT_CONNECTOR_APPS.includes(value);
}
export function isBotConnectorPreviewId(value) {
    return isPlatformBase64url(value, 16);
}
export function isBotConnectorCursor(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}
const cleanText = (maxCodePoints) => (value) => typeof value === "string"
    && value.length > 0
    && value.trim() === value
    && [...value].length <= maxCodePoints
    && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const labelOk = cleanText(128);
const selectedIdOk = cleanText(256);
const displayNameOk = cleanText(128);
export function isBotConnectorTarget(value) {
    if (!record(value))
        return false;
    if (!platformExact(value, { app: isBotConnectorApp, instance: (v) => typeof v === "string" }))
        return false;
    const target = value;
    return target.app === "mcp" ? isBotMcpServerId(target.instance) : target.instance === "default";
}
function isResourceForSpec(spec, value) {
    if (!record(value) || typeof value.kind !== "string" || !spec.allowedResources.includes(value.kind)) {
        return false;
    }
    if (value.kind === "primary" || value.kind === "account") {
        return platformExact(value, { kind: literal(value.kind) });
    }
    if (value.kind === "selected") {
        return platformExact(value, {
            kind: literal("selected"),
            ids: (ids) => Array.isArray(ids)
                && ids.length >= 1
                && ids.length <= BOT_CONNECTOR_MAX_SELECTED_IDS
                && ids.every(selectedIdOk)
                && new Set(ids).size === ids.length,
        });
    }
    return false;
}
export function isBotConnectorPolicyForApp(app, value) {
    if (!record(value) || typeof value.service !== "string")
        return false;
    const spec = getBotConnectorServiceSpec(app, value.service);
    if (!spec)
        return false;
    if (!platformExact(value, {
        service: literal(spec.service),
        actions: (items) => Array.isArray(items)
            && items.length <= BOT_CONNECTOR_MAX_ACTIONS
            && items.every(item => typeof item === "string" && item.length >= 1 && item.length <= 64 && spec.allActions.includes(item))
            && new Set(items).size === items.length,
        resource: (res) => isResourceForSpec(spec, res),
        groupRead: bool,
        scheduleRead: bool,
    }))
        return false;
    const policy = value;
    const hasRead = policy.actions.some(action => spec.readActions.includes(action));
    if (policy.actions.length === 0 && (policy.groupRead || policy.scheduleRead))
        return false;
    if (!hasRead && (policy.groupRead || policy.scheduleRead))
        return false;
    if (policy.groupRead && !spec.allowGroupRead)
        return false;
    if (policy.scheduleRead && !spec.allowScheduleRead)
        return false;
    return true;
}
function isPolicyAnyApp(value) {
    if (!record(value) || typeof value.service !== "string")
        return false;
    return BOT_CONNECTOR_APPS.some(app => isBotConnectorPolicyForApp(app, value));
}
function isChangeRequest(app, value) {
    if (!record(value) || typeof value.kind !== "string")
        return false;
    switch (value.kind) {
        case "service":
            if (Object.hasOwn(value, "email") && app !== "qq")
                return false;
            return platformExact(value, {
                kind: literal("service"),
                policy: (p) => isBotConnectorPolicyForApp(app, p),
                ...optional(value, "email", isBotMailAddress),
            });
        case "exception":
            return platformExact(value, {
                kind: literal("exception"),
                service: (s) => typeof s === "string" && (s === "*" || Boolean(getBotConnectorServiceSpec(app, s))),
                botId: isBotId,
                blocked: bool,
            });
        case "disconnect":
            return platformExact(value, { kind: literal("disconnect") });
        default:
            return false;
    }
}
function isChangeSnapshot(value) {
    if (!record(value))
        return false;
    if (Object.hasOwn(value, "connected")) {
        return platformExact(value, { connected: bool });
    }
    if (value.kind === "service") {
        return platformExact(value, { kind: literal("service"), policy: isPolicyAnyApp });
    }
    if (value.kind === "exception") {
        return platformExact(value, {
            kind: literal("exception"),
            service: (s) => typeof s === "string" && (s === "*" || BOT_CONNECTOR_SERVICE_CATALOG.some(spec => spec.service === s)),
            botId: isBotId,
            blocked: bool,
        });
    }
    return false;
}
const isConnectionState = (v) => typeof v === "string" && BOT_CONNECTOR_CONNECTION_STATES.includes(v);
const isUpstreamState = (v) => typeof v === "string" && BOT_CONNECTOR_UPSTREAM_STATES.includes(v);
const isReason = (v) => typeof v === "string" && BOT_CONNECTOR_ACCESS_REASONS.includes(v);
const isBlockedBy = (v) => typeof v === "string" && BOT_CONNECTOR_BLOCKED_BY.includes(v);
const isOpState = (v) => typeof v === "string" && BOT_CONNECTOR_OPERATION_STATES.includes(v);
const isErrorCode = (v) => typeof v === "string" && Object.hasOwn(BOT_ERROR_DEFINITIONS, v);
const isLabelList = (v) => Array.isArray(v) && v.length <= BOT_CONNECTOR_MAX_UPSTREAM_LABELS && v.every(labelOk) && new Set(v).size === v.length;
function isUpstreamSummary(value) {
    return platformExact(value, {
        state: isUpstreamState,
        labels: isLabelList,
    });
}
function isActionList(spec, value) {
    return Array.isArray(value)
        && value.length <= BOT_CONNECTOR_MAX_ACTIONS
        && value.every(item => typeof item === "string" && spec.allActions.includes(item))
        && new Set(value).size === value.length;
}
function isAccessRow(value) {
    if (!record(value) || !isBotConnectorTarget(value.target) || typeof value.service !== "string")
        return false;
    const spec = getBotConnectorServiceSpec(value.target.app, value.service);
    if (!spec)
        return false;
    const hasBotView = Object.hasOwn(value, "botId");
    const blocked = value.blocked === true;
    if (!hasBotView && (Object.hasOwn(value, "blocked") || Object.hasOwn(value, "blockedBy")
        || Object.hasOwn(value, "effectiveActions") || Object.hasOwn(value, "reason"))) {
        return false;
    }
    if (hasBotView && !blocked && Object.hasOwn(value, "blockedBy"))
        return false;
    return platformExact(value, {
        target: isBotConnectorTarget,
        service: literal(spec.service),
        connection: isConnectionState,
        revision: positiveInt,
        upstream: isUpstreamSummary,
        policy: (p) => isBotConnectorPolicyForApp(spec.app, p) && p.service === spec.service,
        following: nonNegInt,
        excluded: nonNegInt,
        ...optional(value, "accountLabel", labelOk),
        ...optional(value, "instanceLabel", labelOk),
        ...(hasBotView ? {
            botId: isBotId,
            blocked: bool,
            ...(blocked ? { blockedBy: isBlockedBy } : {}),
            effectiveActions: (actions) => isActionList(spec, actions),
            reason: isReason,
        } : {}),
    });
}
function isMemberRow(value) {
    if (!record(value))
        return false;
    const blocked = value.blocked === true;
    if (!blocked && Object.hasOwn(value, "blockedBy"))
        return false;
    return platformExact(value, {
        botId: isBotId,
        displayName: displayNameOk,
        blocked: bool,
        ...(blocked ? { blockedBy: isBlockedBy } : {}),
        effectiveActions: (items) => Array.isArray(items)
            && items.length <= BOT_CONNECTOR_MAX_ACTIONS
            && items.every(item => typeof item === "string" && item.length >= 1 && item.length <= 64 && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(item))
            && new Set(items).size === items.length,
        reason: isReason,
    });
}
function isOperationPayload(action, value) {
    if (!record(value) || !isOpState(value.state))
        return false;
    const base = {
        schemaVersion: literal(1),
        action: literal(action),
        operationId: isBotPrivateOperationId,
        state: isOpState,
    };
    switch (value.state) {
        case "applied":
            return platformExact(value, { ...base, revision: positiveInt });
        case "needs_auth":
            return platformExact(value, { ...base, expiresAt: positiveInt });
        case "pending":
            return platformExact(value, { ...base, ...optional(value, "expiresAt", positiveInt) });
        case "failed":
        case "cancelled":
        case "expired":
        case "unknown":
            return platformExact(value, { ...base, ...optional(value, "code", isErrorCode) });
    }
}
export function parseBotConnectorAccessRequest(raw) {
    return platformParseData(raw, value => {
        if (!record(value) || value.schemaVersion !== 1)
            return false;
        const action = actionOf(value);
        switch (action) {
            case "list": {
                if (value.view === "apps") {
                    return platformExact(value, {
                        schemaVersion: literal(1),
                        action: literal("list"),
                        view: literal("apps"),
                        ...optional(value, "cursor", isBotConnectorCursor),
                        ...optional(value, "limit", limitOk),
                    });
                }
                if (value.view === "bot") {
                    return platformExact(value, {
                        schemaVersion: literal(1),
                        action: literal("list"),
                        view: literal("bot"),
                        botId: isBotId,
                        ...optional(value, "cursor", isBotConnectorCursor),
                        ...optional(value, "limit", limitOk),
                    });
                }
                if (value.view === "members") {
                    if (!isBotConnectorTarget(value.target))
                        return false;
                    const target = value.target;
                    return platformExact(value, {
                        schemaVersion: literal(1),
                        action: literal("list"),
                        view: literal("members"),
                        target: isBotConnectorTarget,
                        service: (s) => typeof s === "string" && Boolean(getBotConnectorServiceSpec(target.app, s)),
                        ...optional(value, "cursor", isBotConnectorCursor),
                        ...optional(value, "limit", limitOk),
                    });
                }
                return false;
            }
            case "preview": {
                if (!isBotConnectorTarget(value.target))
                    return false;
                const target = value.target;
                return platformExact(value, {
                    schemaVersion: literal(1),
                    action: literal("preview"),
                    target: isBotConnectorTarget,
                    expectedRevision: positiveInt,
                    change: (c) => isChangeRequest(target.app, c),
                });
            }
            case "apply":
                return platformExact(value, {
                    schemaVersion: literal(1),
                    action: literal("apply"),
                    previewId: isBotConnectorPreviewId,
                    expectedRevision: positiveInt,
                    operationId: isBotPrivateOperationId,
                });
            case "status":
            case "cancel":
                return platformExact(value, {
                    schemaVersion: literal(1),
                    action: literal(action),
                    operationId: isBotPrivateOperationId,
                });
            default:
                return false;
        }
    });
}
export function parseBotConnectorAccessResponse(raw) {
    return platformParseData(raw, value => {
        if (!record(value) || value.schemaVersion !== 1)
            return false;
        if (utf8(JSON.stringify(value)).length > BOT_CONNECTOR_ACCESS_PAGE_BYTES)
            return false;
        const action = actionOf(value);
        switch (action) {
            case "list": {
                if (!platformExact(value, {
                    schemaVersion: literal(1),
                    action: literal("list"),
                    snapshotRevision: isSha256Hex,
                    items: (items) => Array.isArray(items) && items.length <= BOT_CONNECTOR_ACCESS_MAX_LIMIT
                        && (items.every(isAccessRow) || items.every(isMemberRow)),
                    ...optional(value, "nextCursor", isBotConnectorCursor),
                }))
                    return false;
                const items = value.items;
                if (items.length > 0 && Object.hasOwn(items[0], "target")) {
                    const botView = Object.hasOwn(items[0], "botId");
                    const seen = new Set();
                    for (const item of items) {
                        if (Object.hasOwn(item, "botId") !== botView)
                            return false;
                        const target = item.target;
                        const key = `${target.app}:${target.instance}:${String(item.service)}:${botView ? String(item.botId) : ""}`;
                        if (seen.has(key))
                            return false;
                        seen.add(key);
                    }
                }
                else {
                    const seen = new Set();
                    for (const item of items) {
                        const botId = String(item.botId);
                        if (seen.has(botId))
                            return false;
                        seen.add(botId);
                    }
                }
                return true;
            }
            case "preview": {
                if (!platformExact(value, {
                    schemaVersion: literal(1),
                    action: literal("preview"),
                    previewId: isBotConnectorPreviewId,
                    expiresAt: positiveInt,
                    revision: positiveInt,
                    before: isChangeSnapshot,
                    after: isChangeSnapshot,
                    affected: (aff) => platformExact(aff, {
                        following: nonNegInt,
                        excluded: nonNegInt,
                        pendingCards: nonNegInt,
                        knownSchedules: nonNegInt,
                        morePossible: bool,
                    }),
                    upstreamAdded: isLabelList,
                    requiresAuth: bool,
                }))
                    return false;
                const before = value.before;
                const after = value.after;
                return Object.hasOwn(before, "connected") === Object.hasOwn(after, "connected")
                    && before.kind === after.kind;
            }
            case "apply":
            case "status":
            case "cancel":
                return isOperationPayload(action, value);
            default:
                return false;
        }
    });
}
export function isBotConnectorChangedFrame(value) {
    return platformExact(value, {
        t: literal("bot/connector/changed"),
        schemaVersion: literal(1),
        target: isBotConnectorTarget,
        revision: positiveInt,
    });
}

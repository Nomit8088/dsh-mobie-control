import { platformParseData } from "./platform-data.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { isBotPushEventId } from "./bot-push.js";
import { isBotSpaceId } from "./bot-spaces.js";
import { isBotCoordTopicId, isBotThreadId } from "./bot-threads.js";
import { isBotPrivateReview, isBotReviewTrust } from "./bot-auto-review.js";
import { utf8 } from "./util.js";
export const BOT_CAP_PRIVATE_RECORDS = "bot/v1/private-records";
export const BOT_CAP_REPLY_ACTIONS = "bot/v1/reply-actions";
export const BOT_REPLY_ACTION_MAX_ITEMS = 3;
export const BOT_REPLY_ACTION_TTL_MS = 300_000;
export const BOT_ACTION_KINDS = ["query", "brief", "plan", "save", "dispatch", "locateApproval", "locateTask",
    "refreshTask", "retryRead", "viewFile", "openWorkbench"];
export const BOT_CAP_PRIVATE_APPROVAL = "bot/v1/private-approval";
export const BOT_CAP_PRIVATE_REVISE = "bot/v1/private-revise";
export const BOT_CAP_PRIVATE_LEGACY_LIVE = "bot/v1/private-legacy-live";
export const BOT_PRIVATE_DEFAULT_LIMIT = 20;
export const BOT_PRIVATE_MAX_LIMIT = 50;
export const BOT_PRIVATE_PAGE_BYTES = 224 * 1024;
export const BOT_PRIVATE_MAX_STEPS = 32;
export const BOT_PRIVATE_RPC_METHODS = [
    "bot/private/records", "bot/private/card", "bot/private/decide", "bot/private/lookup", "bot/private/retryRead",
    "bot/private/trust", "bot/private/revise", "bot/action/list", "bot/action/invoke",
];
export function isBotPrivateMethod(method) {
    return typeof method === "string" && BOT_PRIVATE_RPC_METHODS.includes(method);
}
/** Shared, argument-free names for live steps and their ledger projections. */
export function botComputerStepLabel(name) {
    switch (name) {
        case "bot_computer_profile": return "查看电脑信息";
        case "bot_computer_observe": return "查看电脑画面";
        case "bot_computer_mouse": return "操作电脑鼠标";
        case "bot_computer_keyboard": return "操作电脑键盘";
        case "bot_computer_app": return "操作电脑应用";
        case "bot_computer_exec": return "执行电脑命令";
        case "bot_computer_browser_confirm": return "核对浏览器操作";
        default: return "操作电脑";
    }
}
export const BOT_PRIVATE_EDIT_FIELDS = ["to", "cc", "bcc", "subject", "body", "summary", "start", "end", "attendees", "description", "location", "name", "content", "title"];
const record = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const optional = (x, name, check) => Object.hasOwn(x, name) ? { [name]: check } : {};
const choice = (...values) => (x) => typeof x === "string" && values.includes(x);
const id = (x) => typeof x === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(x);
const actionMessageId = (x) => id(x) && !/^(turn|user):/.test(x);
const threadId = (x) => isBotThreadId(x) && x.trim() === x && !x.startsWith("group:") && !isBotCoordTopicId(x);
const bool = (x) => typeof x === "boolean";
const positive = (x) => typeof x === "number" && platformInteger(x) && x > 0;
const text = (max) => (x) => typeof x === "string" && x.length <= max && !!x.trim()
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u.test(x);
const version = { schemaVersion: (x) => x === 1 };
const topic = (x) => ({ threadId, ...optional(x, "spaceId", isBotSpaceId), ...optional(x, "contextId", isBotSpaceId) });
const cardKey = { confirmId: id, turnId: id, toolCallId: id, argsDigest: (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x) };
export function isBotPrivateOperationId(x) {
    return typeof x === "string" && x.startsWith("op_") && isPlatformBase64url(x.slice(3), 16);
}
const operationId = isBotPrivateOperationId;
const decision = (x) => record(x) && (x.approved === true
    ? platformExact(x, { approved: bool, grantScope: choice("once", "turn") })
    : platformExact(x, { approved: bool, ...optional(x, "reason", text(512)) }));
export function parseBotPrivateRpcArgs(method, raw) {
    return platformParseData(raw, x => {
        if (!record(x))
            return false;
        const fields = { ...version, ...topic(x) };
        switch (method) {
            case "bot/private/records": return platformExact(x, {
                ...fields, filter: choice("all", "pending"), ...optional(x, "cursor", id),
                ...optional(x, "limit", v => positive(v) && Number(v) <= BOT_PRIVATE_MAX_LIMIT),
            });
            case "bot/private/card": return platformExact(x, { ...fields, confirmId: id });
            case "bot/private/revise": return platformExact(x, { ...fields, ...cardKey, expectedRevision: positive,
                ...(Object.hasOwn(x, "prompt") ? { prompt: text(240) } : { changes: edits(2_000) }) });
            case "bot/private/trust": return platformExact(x, {
                ...fields, turnId: id, action: choice("get", "grant", "revoke"), ...(x.action === "get" ? {} : { scopeId: id }),
            });
            case "bot/private/decide": return platformExact(x, { ...fields, ...cardKey, operationId, expectedRevision: platformInteger, decision });
            case "bot/private/lookup": return x.namespace === "action"
                ? platformExact(x, { ...fields, namespace: choice("action"), requestId: id })
                : platformExact(x, { ...fields, namespace: choice("decide"), operationId });
            case "bot/action/list": return platformExact(x, {
                ...fields, displayGeneration: positive, ...optional(x, "sourceMessageId", actionMessageId),
            });
            case "bot/action/invoke": return platformExact(x, {
                ...fields, requestId: id, actionId: id, sourceMessageId: actionMessageId, setRevision: platformInteger,
            });
            case "bot/private/retryRead": return platformExact(x, { ...fields, operationId, toolCallId: id, expectedRevision: platformInteger, requestId: id });
            default: return false;
        }
    });
}
const source = (x) => record(x) && platformExact(x, {
    ...topic(x), requestId: id, turnId: id, sourceMessageId: id, sourceKind: choice("assistant", "operation", "user"), sourceRevision: platformInteger,
});
const step = (x) => record(x) && platformExact(x, {
    toolCallId: id, order: platformInteger, label: text(120), revision: platformInteger,
    state: choice("preparing", "waiting", "running", "succeeded", "failed", "stopped", "unknown"),
    ...(x.state === "stopped" || x.state === "failed" ? optional(x, "retryable", v => v === true) : {}),
});
const rows = (field, check, max = BOT_PRIVATE_MAX_LIMIT) => (x) => Array.isArray(x)
    && x.length <= max && x.every(check) && new Set(x.map(row => row[field])).size === x.length;
const edits = (limit) => (x) => Array.isArray(x) && x.length > 0 && rows("key", item => platformExact(item, { key: choice(...BOT_PRIVATE_EDIT_FIELDS), value: v => v === "" || text(limit)(v) }), BOT_PRIVATE_EDIT_FIELDS.length)(x);
const operation = (x) => record(x) && platformExact(x, {
    source, operationId, revision: platformInteger, at: platformInteger, label: text(120),
    steps: rows("toolCallId", step, BOT_PRIVATE_MAX_STEPS), total: platformInteger, truncated: bool,
    ...optional(x, "confirmId", id), ...optional(x, "attemptId", id), ...optional(x, "originRef", id),
}) && Array.isArray(x.steps) && x.steps.length <= Number(x.total) && x.truncated === (x.steps.length < Number(x.total))
    && x.steps.every((s, i, all) => !i || s.order > all[i - 1].order);
function card(x) {
    if (!record(x))
        return false;
    const execution = x.decision === "pending" ? choice("not_started") : x.decision === "approved"
        ? choice("waiting", "running", "succeeded", "failed", "not_executed", "unknown") : choice("not_executed");
    return platformExact(x, {
        ...cardKey, source: v => source(v) && x.turnId === v.turnId, mode: choice("live", "detached", "dispatch"), revision: platformInteger,
        title: text(120), target: text(512), impact: text(512), risk: text(512), needsSecondCheck: bool,
        allowTurnGrant: v => v === false || (v === true && x.mode === "live" && !x.needsSecondCheck),
        ...optional(x, "grantScope", v => x.decision === "approved" && (v === "once" || (v === "turn" && x.allowTurnGrant === true))),
        expiresAt: positive, updatedAt: platformInteger,
        decision: choice("pending", "approved", "declined", "expired", "cancelled", "revoked"), execution,
        ...optional(x, "evidenceRef", id), ...optional(x, "previewId", id), ...optional(x, "reasonCode", id),
        ...optional(x, "review", v => x.mode === "live" && isBotPrivateReview(v) && (v.source === "human"
            || (x.decision === "approved" && x.needsSecondCheck === false && x.allowTurnGrant === false))),
    });
}
function actionResult(x) {
    if (!record(x))
        return false;
    const base = { ...version, requestId: id, operationId };
    switch (x.kind) {
        case "read": return platformExact(x, { ...base, kind: choice("read"), turnId: id });
        case "approval": return platformExact(x, { ...base, kind: choice("approval"), confirmId: id });
        case "dispatch": return platformExact(x, { ...base, kind: choice("dispatch"), originRef: id,
            originRevision: platformInteger, ...optional(x, "previewId", id) });
        case "navigate": return platformExact(x, { ...base, kind: choice("navigate"),
            target: choice("message", "approval", "task", "file", "workbench"), ref: id });
        default: return false;
    }
}
function actionList(x) {
    let first;
    const sameSource = (v) => {
        if (!source(v) || v.sourceKind === "user" || !actionMessageId(v.sourceMessageId))
            return false;
        first ??= v;
        return v.threadId === first.threadId && v.spaceId === first.spaceId && v.contextId === first.contextId
            && v.requestId === first.requestId && v.turnId === first.turnId && v.sourceMessageId === first.sourceMessageId
            && v.sourceKind === first.sourceKind && v.sourceRevision === first.sourceRevision;
    };
    const knownKind = choice(...BOT_ACTION_KINDS);
    const item = (v) => {
        if (!record(v))
            return false;
        const key = knownKind(v.kind) ? (k) => k === v.kind : id;
        return platformExact(v, {
            actionId: id, kind: id, source: sameSource, setRevision: n => n === x.setRevision,
            labelKey: key, iconKey: key,
            expiresAt: n => positive(n) && n > Number(x.serverTime) && n - Number(x.serverTime) <= BOT_REPLY_ACTION_TTL_MS,
        });
    };
    if (!platformExact(x, { ...version, setRevision: platformInteger, serverTime: platformInteger,
        items: rows("actionId", item, BOT_REPLY_ACTION_MAX_ITEMS) }) || !Array.isArray(x.items))
        return false;
    // Drop future kinds only after validating the entire set on the fresh data snapshot.
    x.items = x.items.filter(row => knownKind(row.kind));
    return true;
}
export function parseBotPrivateResult(method, raw) {
    return platformParseData(raw, x => {
        if (!record(x) || utf8(JSON.stringify(x)).length > BOT_PRIVATE_PAGE_BYTES)
            return false;
        switch (method) {
            case "bot/private/records": return platformExact(x, {
                ...version, operations: rows("operationId", operation), cards: rows("confirmId", card),
                tasks: v => Array.isArray(v) && !v.length, snapshotRevision: platformInteger, serverTime: platformInteger,
                ...optional(x, "nextCursor", id),
            });
            case "bot/private/revise":
            case "bot/private/card": return platformExact(x, {
                ...version, card, complete: bool, details: v => Array.isArray(v) && v.length <= 32
                    && v.every(d => platformExact(d, { label: text(120), value: text(64_000) })),
                ...optional(x, "editable", edits(64_000)),
            }) && (method === "bot/private/card" && !x.editable || (x.complete === true && card(x.card)
                && x.card.decision === "pending" && x.card.mode !== "dispatch" && !x.card.allowTurnGrant && !x.card.review));
            case "bot/private/decide": return platformExact(x, { ...version, operationId, card: v => card(v) && v.decision !== "pending" });
            case "bot/private/trust": return platformExact(x, { ...version, turnId: id, ...optional(x, "trust", isBotReviewTrust) });
            case "bot/private/lookup": return x.state === "recorded"
                ? platformExact(x, { ...version, state: choice("recorded"), ref: v => platformExact(v, { kind: choice("card"), confirmId: id })
                        || platformExact(v, { kind: choice("action"), value: actionResult }) })
                : platformExact(x, { ...version, state: choice("pending", "unknown") });
            case "bot/action/list": return actionList(x);
            case "bot/action/invoke": return actionResult(x);
            case "bot/private/retryRead": return platformExact(x, { ...version, requestId: id, turnId: id });
            default: return false;
        }
    });
}
export function isBotPrivateChanged(value) {
    if (!record(value))
        return false;
    const base = { ...version, t: choice("bot/private/changed"), threadId, revision: platformInteger };
    if (value.kind === "action")
        return platformExact(value, { ...base, kind: choice("action"), id });
    return platformExact(value, { ...base, kind: choice("operation"), id: operationId }) || platformExact(value, {
        ...base, kind: choice("card"), id,
        ...(Object.hasOwn(value, "pushEventId") ? { pushEventId: isBotPushEventId, ...optional(value, "expiresAt", positive) } : {}),
    });
}
/** Both command representations must be complete before a host action can be approved. */
export function isCompleteComputerExecPreview(input) {
    if (!record(input))
        return false;
    const visible = (max) => (value) => text(max)(value)
        && !/\[REDACTED\]|\[URL\]|\p{Cf}|(?:…|\.\.\.)\s*$/iu.test(String(value));
    const common = { ...optional(input, "cwd", visible(512)), ...optional(input, "timeoutMs", value => typeof value === "number" && positive(value) && value >= 1_000 && value <= 120_000) };
    return Object.hasOwn(input, "command") ? platformExact(input, { ...common, command: visible(4096) })
        : platformExact(input, { ...common, bin: visible(256), ...optional(input, "args", values => Array.isArray(values)
                && values.length <= 64 && values.every(visible(4096))) });
}
/** Old and new confirmation paths must show the same identifiable target and change. */
export function isCompleteBrowserPreview({ action, host, label, ref, option, fileName, key }) {
    const visible = (value) => typeof value === "string" && !!value.trim()
        && !/\[REDACTED\]|\[URL\]|[\p{Cc}\p{Cf}\p{Cs}]|(?:…|\.\.\.)\s*$/iu.test(value);
    if (!visible(host) || !/^[a-z0-9.-]{1,253}$/i.test(host) || !visible(label) || label === action
        || !visible(ref) || !/^e\d{1,12}$/.test(ref))
        return false;
    switch (action) {
        case "click": return true;
        case "select": return visible(option);
        case "press": return visible(key) && label !== key;
        case "upload": return visible(fileName) && label !== fileName;
        default: return false;
    }
}

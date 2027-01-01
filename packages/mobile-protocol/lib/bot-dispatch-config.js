/**
 * CET-055 shared contracts for model & reasoning-effort selection before Bot → DSH dispatch.
 * Covers both negotiation segments strictly:
 *   1. App ↔ Runtime: `bot/v1/dispatch-config` over `/bot/v1`
 *   2. Runtime ↔ Gateway ↔ Bridge: `dispatch/config-v1` + `bot-dsh-config-lease` over `/mobile/bot-v1`
 */
import { platformParseData } from "./platform-data.js";
import { platformCanonicalJson } from "./platform-sign.js";
import { BOT_DSH_LEASE_MAX_MS, isBotNodeId, isPlatformBase64url, parsePlatformSigned, platformExact, platformInteger, } from "./platform.js";
import { BOT_PRIVATE_MAX_LIMIT, BOT_PRIVATE_PAGE_BYTES, isBotPrivateOperationId, } from "./bot-private.js";
import { isBotSpaceId } from "./bot-spaces.js";
import { isBotCoordTopicId, isBotThreadId } from "./bot-threads.js";
import { utf8 } from "./util.js";
export const BOT_CAP_DISPATCH_CONFIG = "bot/v1/dispatch-config";
export const BOT_CAP_DISPATCH_PLAN = "bot/v1/dispatch-plan";
export const BOT_DISPATCH_PLAN_MAX_ITEMS = 16;
/** Optional capability gating `DispatchWireTask.receiptMessageId` and `BotHistoryItem.{turnId,dispatchReceipt}`. */
export const BOT_CAP_DISPATCH_RECEIPTS = "bot/v1/dispatch-receipts";
export const BOT_DSH_CONFIG = "dispatch/config-v1";
export const BOT_DSH_CONFIG_HEADER = "x-cetus-dispatch-config";
/** Discovery hint only. The signed lease and Bridge independently enforce the route. */
export const BOT_DSH_CONFIG_ROUTE_HEADER = "x-cetus-dispatch-route";
/** Optional zero-content push channel on `/mobile/bot-v1` (authorized by existing `dispatch/inspect` lease). */
export const BOT_DSH_DISPATCH_WATCH = "dispatch/watch-v1";
export const BOT_DSH_DISPATCH_WATCH_HEADER = "x-cetus-dispatch-watch";
export const BOT_DSH_DISPATCH_WATCH_METHODS = ["dispatch/watch", "dispatch/unwatch"];
export const DSH_DISPATCH_WATCH_EVENT_KINDS = [
    "step_start",
    "assistant_message",
    "turn_end",
    "needs_user",
    "pending_resolved",
];
export const PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH = "/api/v1/bot-nodes/dsh-config-leases";
export const BOT_DSH_CONFIG_ORDINARY_METHODS = [
    "dispatch/catalog",
    "dispatch/open",
    "dispatch/send",
    "dispatch/inspect",
];
export const BOT_DSH_CONFIG_PERSONAL_METHODS = [
    "dispatch/catalog",
    "dispatch/open",
    "dispatch/send",
    "dispatch/inspect",
];
export const BOT_DSH_CONFIG_METHODS = [
    "dispatch/catalog",
    "dispatch/open",
    "dispatch/send",
    "dispatch/inspect",
];
const BOT_DISPATCH_PLAN_RPC_METHODS = [
    "bot/dispatch/plans",
    "bot/dispatch/plan",
    "bot/dispatch/control",
];
export function isBotDispatchPlanMethod(method) {
    return typeof method === "string" && BOT_DISPATCH_PLAN_RPC_METHODS.includes(method);
}
export const BOT_DISPATCH_CONFIG_RPC_METHODS = [
    ...BOT_DISPATCH_PLAN_RPC_METHODS,
    "bot/dispatch/origin",
    "bot/dispatch/options",
    "bot/dispatch/prepare",
    "bot/dispatch/preview",
    "bot/dispatch/models",
    "bot/dispatch/revise",
    "bot/dispatch/confirm",
    "bot/dispatch/dismiss",
    "bot/dispatch/inspect",
    "bot/dispatch/calls",
    "bot/dispatch/personal/inspect",
    "bot/private/resolve",
];
export const BOT_DISPATCH_ACTUAL_MAX_INLINE = 32;
export const BOT_DISPATCH_CATALOG_MAX_PAGE = 50;
export const BOT_DISPATCH_INSTRUCTION_MAX = 16_000;
export const BOT_DISPATCH_FILES_MAX = 32;
export const BOT_DISPATCH_DISCLOSURE = "该电脑会话后续也沿用此配置，不改变电脑默认值和小鲸的对话模型";
export function isBotDispatchConfigMethod(method) {
    return typeof method === "string" && BOT_DISPATCH_CONFIG_RPC_METHODS.includes(method);
}
export function isBotDshConfigMethod(method) {
    return typeof method === "string" && BOT_DSH_CONFIG_METHODS.includes(method);
}
export function isBotDshDispatchWatchMethod(method) {
    return typeof method === "string" && BOT_DSH_DISPATCH_WATCH_METHODS.includes(method);
}
export function isBotDshConfigAllowedForRoute(route, method) {
    const list = route === "personal" ? BOT_DSH_CONFIG_PERSONAL_METHODS : BOT_DSH_CONFIG_ORDINARY_METHODS;
    return list.includes(method);
}
export const BOT_DISPATCH_LOOKUP_NAMESPACES = ["origin", "prepare", "revise", "confirm", "dismiss"];
const rec = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const opt = (x, name, check) => Object.hasOwn(x, name) ? { [name]: check } : {};
const oneOf = (...vals) => (x) => typeof x === "string" && vals.includes(x);
const bool = (x) => typeof x === "boolean";
const positive = (x) => typeof x === "number" && platformInteger(x) && x > 0;
const nonNeg = platformInteger;
const digest = (x) => typeof x === "string" && /^[a-f0-9]{64}$/u.test(x);
const hostId = (x) => typeof x === "string" && /^h_[a-f0-9]{32}$/u.test(x);
const accountId = (x) => typeof x === "string" && x.startsWith("acc_") && isPlatformBase64url(x.slice(4), 16);
const sendReqId = (x) => typeof x === "string" && /^bot_[a-f0-9]{32}$/u.test(x);
const idToken = (x) => typeof x === "string" && /^[A-Za-z0-9._:@+-]{1,256}$/u.test(x);
const modelIdToken = (x) => typeof x === "string" && /^[A-Za-z0-9._:@+/-]{1,256}$/u.test(x) && !x.includes("..");
const shortId = (x) => typeof x === "string" && /^[A-Za-z0-9._:-]{1,128}$/u.test(x);
const actionMessageId = (x) => shortId(x) && !/^(turn|user):/.test(x);
const threadId = (x) => isBotThreadId(x) && x.trim() === x && !x.startsWith("group:") && !isBotCoordTopicId(x);
const routeCheck = oneOf("ordinary", "personal");
const noControl = (max) => (x) => typeof x === "string" && x.length > 0 && x.length <= max && !!x.trim()
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u.test(x);
const instructionText = (x) => typeof x === "string" && x.length > 0 && x.length <= BOT_DISPATCH_INSTRUCTION_MAX
    && !!x.trim() && !/[\0\p{Cs}]/u.test(x);
const topicFields = (x) => ({
    threadId,
    ...opt(x, "spaceId", isBotSpaceId),
    ...opt(x, "contextId", isBotSpaceId),
});
const version = { schemaVersion: (x) => x === 1 };
export function checkDispatchModelChoice(x) {
    if (!rec(x))
        return false;
    const base = { provider: modelIdToken, model: modelIdToken };
    switch (x.effortMode) {
        case "explicit":
            return platformExact(x, { ...base, effortMode: oneOf("explicit"), reasoningEffort: idToken });
        case "default":
            return platformExact(x, { ...base, effortMode: oneOf("default"), effectiveDefault: idToken });
        case "unsupported":
            return platformExact(x, { ...base, effortMode: oneOf("unsupported") });
        default:
            return false;
    }
}
export function sameDispatchModelChoice(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    return platformCanonicalJson(a) === platformCanonicalJson(b);
}
/** Canonical wire comparison ignoring adapter-default materialization difference? No: exact match. */
export function choiceToHostSelection(choice) {
    return choice.effortMode === "explicit"
        ? { provider: choice.provider, model: choice.model, reasoningEffort: choice.reasoningEffort }
        : { provider: choice.provider, model: choice.model };
}
export function checkDispatchTarget(x) {
    if (!rec(x))
        return false;
    const base = { hostId, workspaceId: idToken, route: routeCheck };
    if (x.mode === "create")
        return platformExact(x, { ...base, mode: oneOf("create") });
    if (x.mode === "continue")
        return platformExact(x, { ...base, mode: oneOf("continue"), sessionId: idToken });
    return false;
}
const sourceCheck = x => rec(x) && platformExact(x, {
    ...topicFields(x),
    requestId: shortId,
    turnId: shortId,
    sourceMessageId: shortId,
    sourceKind: oneOf("assistant", "operation", "user"),
    sourceRevision: nonNeg,
});
const humanSourceCheck = x => rec(x) && platformExact(x, {
    ...topicFields(x),
    turnId: shortId,
    userMessageId: shortId,
    textDigest: digest,
    origin: oneOf("user_message", "direct_entry"),
    revision: nonNeg,
});
const modelOptionCheck = x => rec(x) && platformExact(x, {
    provider: modelIdToken,
    model: modelIdToken,
    name: noControl(128),
    efforts: v => Array.isArray(v) && v.length <= 32 && v.every(idToken) && new Set(v).size === v.length,
    ...opt(x, "defaultEffort", idToken),
    effortSupport: oneOf("selectable", "unsupported", "unknown"),
}) && (x.effortSupport === "unsupported"
    ? x.efforts.length === 0 && !Object.hasOwn(x, "defaultEffort")
    : x.effortSupport === "unknown"
        ? x.efforts.length === 0
        : x.efforts.length > 0
            && (x.defaultEffort === undefined || x.efforts.includes(x.defaultEffort)));
const catalogCheck = x => rec(x) && platformExact(x, {
    catalogRevision: digest,
    configRevision: digest,
    models: v => Array.isArray(v) && v.length <= BOT_DISPATCH_CATALOG_MAX_PAGE && v.every(modelOptionCheck)
        && new Set(v.map((m) => JSON.stringify([m.provider, m.model]))).size === v.length,
    ...opt(x, "selected", checkDispatchModelChoice),
    origin: oneOf("host_default", "session"),
    partial: bool,
    busy: bool,
    expiresAt: positive,
    ...opt(x, "nextCursor", idToken),
});
const modelPickCheck = x => rec(x) && platformExact(x, {
    provider: modelIdToken,
    model: modelIdToken,
    ...opt(x, "choice", c => checkDispatchModelChoice(c) && c.provider === x.provider && c.model === x.model),
});
const previewCheck = x => {
    if (!rec(x))
        return false;
    const ok = platformExact(x, {
        previewId: shortId,
        originRef: shortId,
        source: sourceCheck,
        confirmId: shortId,
        target: checkDispatchTarget,
        hostName: noControl(256),
        workspaceName: noControl(512),
        ...opt(x, "sessionName", noControl(512)),
        instruction: instructionText,
        instructionDigest: digest,
        catalog: catalogCheck,
        ...opt(x, "pick", p => platformExact(p, { provider: modelIdToken, model: modelIdToken })),
        ...opt(x, "choice", checkDispatchModelChoice),
        scope: oneOf("session"),
        revision: positive,
        bindingDigest: digest,
        expiresAt: positive,
        ready: bool,
        ...opt(x, "humanSource", humanSourceCheck),
        ...opt(x, "executeBy", positive),
        ...opt(x, "reasonCode", shortId),
        ...opt(x, "needsSecondCheck", v => v === true),
    });
    if (!ok)
        return false;
    const target = x.target;
    const isPersonal = target.route === "personal";
    if (isPersonal !== (Object.hasOwn(x, "humanSource") && Object.hasOwn(x, "executeBy")))
        return false;
    if (!isPersonal && (Object.hasOwn(x, "humanSource") || Object.hasOwn(x, "executeBy")))
        return false;
    if (x.ready === true) {
        if (!Object.hasOwn(x, "choice"))
            return false;
        const choice = x.choice;
        const pick = x.pick;
        if (pick && (pick.provider !== choice.provider || pick.model !== choice.model))
            return false;
    }
    return true;
};
const actualCallCheck = x => rec(x) && platformExact(x, {
    step: positive,
    attempt: positive,
    headerSeq: nonNeg,
    eventSeq: nonNeg,
    eventKind: oneOf("assistant/attempt", "assistant/message"),
    choice: checkDispatchModelChoice,
});
const progressCheck = x => rec(x) && platformExact(x, {
    treeId: idToken,
    sourceRevision: nonNeg,
    observedAt: positive,
    ...opt(x, "weightedProgress", v => typeof v === "number" && nonNeg(v) && v <= 10_000),
    ...opt(x, "leaves", v => rec(v) && platformExact(v, { done: nonNeg, total: positive }) && Number(v.done) <= Number(v.total)),
    ...opt(x, "stage", noControl(120)),
});
const deliveryCheck = oneOf("prepared", "creating", "created", "queued", "configuring", "configured", "sending", "accepted", "denied", "unknown");
const taskResultCheck = oneOf("pending", "running", "needs_user", "turn_end", "succeeded", "paused", "not_sent", "failed", "interrupted", "cancelled", "unknown");
const wireTaskCheck = x => {
    if (!rec(x))
        return false;
    const ok = platformExact(x, {
        dispatchId: shortId,
        attemptId: shortId,
        sendRequestId: sendReqId,
        source: sourceCheck,
        target: checkDispatchTarget,
        ...opt(x, "boundSessionId", idToken),
        ...opt(x, "taskId", idToken),
        ...opt(x, "planMember", v => v === true),
        ...opt(x, "goalVerified", v => v === true),
        ...opt(x, "runId", idToken),
        revision: positive,
        title: noControl(160),
        hostName: noControl(256),
        workspaceName: noControl(512),
        ...opt(x, "sessionName", noControl(512)),
        origin: oneOf("host_default", "session"),
        ...opt(x, "queue", q => platformExact(q, { itemId: shortId, revision: positive, executeBy: positive })),
        statusText: noControl(240),
        ...opt(x, "workbenchRef", shortId),
        actualTruncated: bool,
        requested: checkDispatchModelChoice,
        ...opt(x, "applied", checkDispatchModelChoice),
        ...opt(x, "actual", a => Array.isArray(a) && a.length <= BOT_DISPATCH_ACTUAL_MAX_INLINE && a.every(actualCallCheck)),
        verification: oneOf("pending", "matched", "mismatch", "unknown"),
        delivery: deliveryCheck,
        result: taskResultCheck,
        freshness: oneOf("current", "stale", "offline"),
        updatedAt: positive,
        ...opt(x, "verifiedAt", positive),
        ...opt(x, "progress", progressCheck),
        ...opt(x, "evidenceRef", shortId),
        files: f => Array.isArray(f) && f.length <= BOT_DISPATCH_FILES_MAX && f.every(item => platformExact(item, { ref: shortId, name: noControl(256) }))
            && new Set(f.map((item) => item.ref)).size === f.length,
        canOpenWorkbench: bool,
        ...opt(x, "reasonCode", shortId),
        ...opt(x, "receiptMessageId", shortId),
    });
    if (!ok)
        return false;
    const target = x.target;
    if (target.mode === "continue" && x.boundSessionId !== undefined && x.boundSessionId !== target.sessionId)
        return false;
    if (x.result === "succeeded" && (x.delivery !== "accepted" || x.verification !== "matched" || !x.runId || !x.evidenceRef))
        return false;
    if (x.goalVerified && (x.result !== "succeeded" || x.freshness !== "current" || !x.taskId))
        return false;
    return true;
};
const targetOptionCheck = x => {
    if (!rec(x))
        return false;
    const base = { label: noControl(256), revision: positive, expiresAt: positive };
    if (x.kind === "host" || x.kind === "workspace") {
        return platformExact(x, { ...base, kind: oneOf("host", "workspace"), optionId: idToken });
    }
    if (x.kind === "target") {
        return platformExact(x, {
            ...base,
            kind: oneOf("target"),
            targetRef: idToken,
            mode: oneOf("create", "continue"),
            route: routeCheck,
            ...opt(x, "sessionId", idToken),
        });
    }
    return false;
};
const optionPageCheck = x => rec(x) && platformExact(x, {
    items: v => Array.isArray(v) && v.length <= BOT_DISPATCH_CATALOG_MAX_PAGE && v.every(targetOptionCheck),
    revision: positive,
    ...opt(x, "nextCursor", idToken),
});
const boundCheck = x => rec(x) && platformExact(x, {
    dispatchId: shortId,
    attemptId: shortId,
    sendRequestId: sendReqId,
    target: checkDispatchTarget,
    choice: checkDispatchModelChoice,
    catalogRevision: digest,
    configRevision: digest,
    instructionDigest: digest,
    bindingDigest: digest,
    executeBy: positive,
    originRevision: nonNeg,
    sourceRevision: nonNeg,
});
// ---------------------------------------------------------------------------
// App ↔ Runtime parsers
// ---------------------------------------------------------------------------
export function isBotDispatchLookupArgs(raw) {
    return rec(raw) && typeof raw.namespace === "string"
        && BOT_DISPATCH_LOOKUP_NAMESPACES.includes(raw.namespace);
}
export function parseBotDispatchLookupArgs(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        ...version,
        ...topicFields(x),
        namespace: oneOf(...BOT_DISPATCH_LOOKUP_NAMESPACES),
        operationId: isBotPrivateOperationId,
    }));
}
export function parseBotDispatchLookupResult(raw) {
    return platformParseData(raw, x => {
        if (!rec(x))
            return false;
        if (x.state === "pending" || x.state === "unknown") {
            return platformExact(x, { ...version, state: oneOf("pending", "unknown") });
        }
        if (x.state !== "recorded")
            return false;
        return platformExact(x, {
            ...version,
            state: oneOf("recorded"),
            ref: r => {
                if (!rec(r))
                    return false;
                switch (r.kind) {
                    case "origin": return platformExact(r, { kind: oneOf("origin"), originRef: shortId, originRevision: positive });
                    case "preview": return platformExact(r, { kind: oneOf("preview"), previewId: shortId });
                    case "task": return platformExact(r, { kind: oneOf("task"), dispatchId: shortId, attemptId: shortId });
                    case "dismissed": return platformExact(r, { kind: oneOf("dismissed"), originRef: shortId, ...opt(r, "previewId", shortId) });
                    default: return false;
                }
            },
        });
    });
}
export function isBotDispatchTaskChanged(value) {
    return rec(value) && platformExact(value, {
        ...version,
        t: oneOf("bot/private/changed"),
        threadId,
        kind: oneOf("task"),
        id: shortId,
        revision: positive,
    });
}
export function isBotDispatchPreviewChanged(value) {
    return rec(value) && platformExact(value, {
        ...version,
        t: oneOf("bot/private/changed"),
        threadId,
        kind: oneOf("preview"),
        id: shortId,
        revision: positive,
        originRef: shortId,
    });
}
function planIds(value) {
    return Array.isArray(value) && value.length <= BOT_DISPATCH_PLAN_MAX_ITEMS && value.every(shortId)
        && new Set(value).size === value.length;
}
function planItems(value) {
    if (!Array.isArray(value) || value.length > BOT_DISPATCH_PLAN_MAX_ITEMS)
        return false;
    const previous = new Set(), attempts = new Set(), dispatches = new Set();
    for (const item of value) {
        if (!rec(item) || !platformExact(item, {
            previewId: shortId, title: noControl(160), dependsOn: planIds,
            state: oneOf("pending", "waiting", "submitted", "cancelled", "expired"),
            ...(item.state === "submitted" ? { dispatchId: shortId, attemptId: shortId } : {}),
        }))
            return false;
        const row = item;
        if (previous.has(row.previewId) || !row.dependsOn.every(id => previous.has(id)))
            return false;
        previous.add(row.previewId);
        if (row.attemptId && row.dispatchId) {
            if (attempts.has(row.attemptId) || dispatches.has(row.dispatchId))
                return false;
            attempts.add(row.attemptId);
            dispatches.add(row.dispatchId);
        }
    }
    return true;
}
export function parseBotDispatchConfigRpcArgs(method, raw) {
    return platformParseData(raw, x => {
        if (!rec(x))
            return false;
        const base = { ...version, ...topicFields(x) };
        switch (method) {
            case "bot/dispatch/plans":
                return platformExact(x, { ...base, ...opt(x, "cursor", shortId) });
            case "bot/dispatch/plan":
                return platformExact(x, { ...base, ...(Object.hasOwn(x, "previewId") ? { previewId: shortId } : { turnId: shortId }),
                    ...opt(x, "operationId", isBotPrivateOperationId) });
            case "bot/dispatch/control": {
                const common = { ...base, turnId: shortId, operationId: isBotPrivateOperationId, expectedRevision: positive };
                if (x.action === "authorize")
                    return platformExact(x, { ...common, action: oneOf("authorize"),
                        items: rows => Array.isArray(rows) && rows.length > 0 && rows.length <= BOT_DISPATCH_PLAN_MAX_ITEMS
                            && rows.every(row => platformExact(row, { previewId: shortId, confirmId: shortId, expectedRevision: positive,
                                bindingDigest: digest, choice: checkDispatchModelChoice })) && planIds(rows.map(row => row.previewId)) });
                if (x.action === "withdraw" || x.action === "cancel")
                    return platformExact(x, { ...common, action: oneOf("withdraw", "cancel"),
                        previewIds: ids => planIds(ids) && ids.length > 0 });
                return platformExact(x, { ...common, action: oneOf("pause", "resume") });
            }
            case "bot/dispatch/origin": {
                const common = { ...base, operationId: isBotPrivateOperationId };
                switch (x.kind) {
                    case "message": return platformExact(x, { ...common, kind: oneOf("message"), turnId: shortId, userMessageId: shortId });
                    case "pending": return platformExact(x, { ...common, kind: oneOf("pending"), confirmId: shortId });
                    case "direct": return platformExact(x, {
                        ...common, kind: oneOf("direct"), text: instructionText,
                        ...opt(x, "replace", r => platformExact(r, { itemId: shortId, queueRevision: positive })),
                    });
                    case "recheck": return platformExact(x, {
                        ...common, kind: oneOf("recheck"), dispatchId: shortId, attemptId: shortId,
                        ...opt(x, "queueRevision", positive),
                    });
                    default: return false;
                }
            }
            case "bot/dispatch/options": {
                const hasOrigin = Object.hasOwn(x, "originRef");
                const hasPreview = Object.hasOwn(x, "previewId");
                if (hasOrigin === hasPreview)
                    return false;
                return platformExact(x, {
                    ...base,
                    ...(hasOrigin ? { originRef: shortId } : { previewId: shortId }),
                    ...opt(x, "parentOptionId", idToken),
                    ...opt(x, "expectedRevision", positive),
                    ...opt(x, "cursor", idToken),
                    ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_PRIVATE_MAX_LIMIT),
                });
            }
            case "bot/dispatch/prepare": {
                const hasTarget = Object.hasOwn(x, "targetRef");
                const hasOptRev = Object.hasOwn(x, "optionsRevision");
                if (hasTarget !== hasOptRev)
                    return false;
                return platformExact(x, {
                    ...base,
                    operationId: isBotPrivateOperationId,
                    originRef: shortId,
                    originRevision: positive,
                    ...(hasTarget ? { targetRef: idToken, optionsRevision: positive } : {}),
                });
            }
            case "bot/dispatch/preview":
                return platformExact(x, { ...base, previewId: shortId });
            case "bot/dispatch/models":
                return platformExact(x, {
                    ...base,
                    previewId: shortId,
                    expectedRevision: positive,
                    catalogRevision: digest,
                    ...opt(x, "cursor", idToken),
                    ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_CATALOG_MAX_PAGE),
                });
            case "bot/dispatch/revise": {
                const hasTarget = Object.hasOwn(x, "targetRef");
                const hasPick = Object.hasOwn(x, "pick");
                if (Number(hasTarget) + Number(hasPick) + Number(Object.hasOwn(x, "instruction")) !== 1)
                    return false;
                return platformExact(x, {
                    ...base,
                    previewId: shortId,
                    operationId: isBotPrivateOperationId,
                    expectedRevision: positive,
                    ...(hasTarget ? { targetRef: idToken, optionsRevision: positive } : hasPick ? { pick: modelPickCheck } : { instruction: instructionText }),
                });
            }
            case "bot/dispatch/confirm":
                return platformExact(x, {
                    ...base,
                    previewId: shortId,
                    confirmId: shortId,
                    operationId: isBotPrivateOperationId,
                    expectedRevision: positive,
                    bindingDigest: digest,
                    choice: checkDispatchModelChoice,
                    scope: oneOf("session"),
                    ...opt(x, "secondCheckConfirmed", v => v === true),
                });
            case "bot/dispatch/dismiss": {
                const hasPreview = Object.hasOwn(x, "previewId");
                const hasOrigin = Object.hasOwn(x, "originRef");
                if (hasPreview === hasOrigin)
                    return false;
                return platformExact(x, {
                    ...base,
                    operationId: isBotPrivateOperationId,
                    expectedRevision: positive,
                    ...(hasPreview ? { previewId: shortId } : { originRef: shortId }),
                });
            }
            case "bot/dispatch/inspect":
                return platformExact(x, { ...base, dispatchId: shortId, attemptId: shortId });
            case "bot/dispatch/calls":
                return platformExact(x, {
                    ...base,
                    dispatchId: shortId,
                    attemptId: shortId,
                    expectedRevision: positive,
                    ...opt(x, "cursor", idToken),
                    ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_ACTUAL_MAX_INLINE),
                });
            case "bot/dispatch/personal/inspect":
                return platformExact(x, { ...base, hostId, sessionId: idToken });
            case "bot/private/resolve":
                return platformExact(x, {
                    ...base,
                    ref: shortId,
                    kind: oneOf("navigate", "file", "workbench"),
                    ...opt(x, "dispatchId", shortId),
                    ...opt(x, "attemptId", shortId),
                }) && (x.kind !== "file" || (Object.hasOwn(x, "dispatchId") && Object.hasOwn(x, "attemptId")));
            default:
                return false;
        }
    });
}
export function parseBotDispatchConfigResult(method, raw) {
    return platformParseData(raw, x => {
        if (!rec(x) || utf8(JSON.stringify(x)).length > BOT_PRIVATE_PAGE_BYTES)
            return false;
        switch (method) {
            case "bot/dispatch/plans":
                return platformExact(x, { ...version, ...opt(x, "nextCursor", shortId),
                    entries: rows => Array.isArray(rows) && rows.length <= BOT_PRIVATE_MAX_LIMIT
                        && rows.every(item => platformExact(item, { previewId: shortId, originRevision: positive, turnId: shortId, state: oneOf("pending", "waiting") }))
                        && new Set(rows.map(row => row.previewId)).size === rows.length });
            case "bot/dispatch/plan":
            case "bot/dispatch/control":
                return platformExact(x, { ...version, turnId: shortId, revision: positive, paused: bool, items: planItems,
                    ...opt(x, "operationRecorded", bool) });
            case "bot/dispatch/origin":
                return platformExact(x, {
                    ...version,
                    originRef: shortId,
                    originRevision: positive,
                    expiresAt: positive,
                    ...opt(x, "previewId", shortId),
                });
            case "bot/dispatch/options":
                return platformExact(x, {
                    ...version,
                    items: v => Array.isArray(v) && v.length <= BOT_DISPATCH_CATALOG_MAX_PAGE && v.every(targetOptionCheck),
                    revision: positive,
                    ...opt(x, "nextCursor", idToken),
                });
            case "bot/dispatch/prepare":
                return x.kind === "preview"
                    ? platformExact(x, { ...version, kind: oneOf("preview"), preview: previewCheck })
                    : platformExact(x, { ...version, kind: oneOf("select"), originRef: shortId, originRevision: positive, page: optionPageCheck });
            case "bot/dispatch/preview":
                return platformExact(x, { ...version, preview: previewCheck, ...opt(x, "expired", v => v === true) });
            case "bot/dispatch/models":
                return platformExact(x, { ...version, catalog: catalogCheck });
            case "bot/dispatch/revise":
                return platformExact(x, { ...version, preview: previewCheck });
            case "bot/dispatch/confirm":
                return platformExact(x, {
                    ...version,
                    operationId: isBotPrivateOperationId,
                    dispatchId: shortId,
                    attemptId: shortId,
                    task: wireTaskCheck,
                });
            case "bot/dispatch/dismiss":
                return platformExact(x, {
                    ...version,
                    state: oneOf("cancelled", "already_claimed"),
                    ...opt(x, "dispatchId", shortId),
                    ...opt(x, "attemptId", shortId),
                });
            case "bot/dispatch/inspect":
                return platformExact(x, { ...version, task: wireTaskCheck });
            case "bot/dispatch/calls":
                return platformExact(x, {
                    ...version,
                    items: v => Array.isArray(v) && v.length <= BOT_DISPATCH_ACTUAL_MAX_INLINE && v.every(actualCallCheck),
                    ...opt(x, "nextCursor", idToken),
                });
            case "bot/dispatch/personal/inspect":
                return platformExact(x, {
                    ...version,
                    hostId,
                    sessionId: idToken,
                    queueRevision: positive,
                    paused: bool,
                    reason: v => typeof v === "string" && v.length <= 512,
                    items: v => Array.isArray(v) && v.length <= 128 && v.every(item => rec(item) && platformExact(item, {
                        itemId: shortId,
                        ...opt(item, "dispatchId", shortId),
                        ...opt(item, "attemptId", shortId),
                        state: oneOf("waiting", "configuring", "sending", "accepted", "unknown", "paused"),
                        textDigest: digest,
                        text: instructionText,
                        revision: positive,
                        ...opt(item, "executeBy", positive),
                        ...opt(item, "boundChoice", checkDispatchModelChoice),
                        ...opt(item, "legacyUnbound", f => f === true),
                        ...opt(item, "reasonCode", shortId),
                    })),
                });
            case "bot/private/resolve":
                switch (x.kind) {
                    case "navigate": return platformExact(x, { ...version, kind: oneOf("navigate"), target: oneOf("message", "approval", "task"), id: shortId });
                    case "file": return platformExact(x, { ...version, kind: oneOf("file"), hostId, sessionId: idToken, seq: nonNeg, index: nonNeg, name: noControl(256) });
                    case "workbench": return platformExact(x, { ...version, kind: oneOf("workbench"), hostId, hostName: noControl(256), sessionId: idToken, workspaceName: noControl(512) });
                    default: return false;
                }
            default:
                return false;
        }
    });
}
/** Validate `bot/private/records` when `dispatchConfig` is negotiated (permits non-empty `tasks`). */
export function parseDispatchRecordsTasks(tasks) {
    return platformParseData(tasks, v => Array.isArray(v) && v.length <= BOT_PRIVATE_MAX_LIMIT
        && v.every(wireTaskCheck) && new Set(v.map((t) => t.attemptId)).size === v.length);
}
export function isValidDispatchActionMessageId(value) {
    return actionMessageId(value);
}
// ---------------------------------------------------------------------------
// Gateway / Bridge paired lease & RPC parsers
// ---------------------------------------------------------------------------
export function parseBotDshConfigLeaseRequest(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        ...version,
        accountId,
        botId: idToken,
        hostId,
        grantEpoch: positive,
        route: routeCheck,
        requestedCaps: caps => Array.isArray(caps) && caps.length > 0 && caps.length <= BOT_DSH_CONFIG_METHODS.length
            && caps.every(c => isBotDshConfigAllowedForRoute(x.route, String(c)))
            && new Set(caps).size === caps.length,
    }));
}
export function parseBotDshConfigSignedLease(v) {
    const lease = parsePlatformSigned(v);
    return lease?.purpose === "bot-dsh-config-lease" ? lease : null;
}
export function parseBotDshConfigLeasePair(raw) {
    return platformParseData(raw, x => {
        if (!rec(x))
            return false;
        const ok = platformExact(x, {
            ...version,
            lease: l => parsePlatformSigned(l)?.purpose === "bot-dsh-lease",
            configLease: l => parseBotDshConfigSignedLease(l) !== null,
        });
        if (!ok)
            return false;
        const ord = parsePlatformSigned(x.lease);
        const cfg = parseBotDshConfigSignedLease(x.configLease);
        return checkConfigLeaseMatchesOrdinary(ord, cfg);
    });
}
export function checkConfigLeaseMatchesOrdinary(ordinary, config, ordinaryDigestHex) {
    const o = ordinary.payload;
    const c = config.payload;
    if (o.policyRevision === undefined || c.policyRevision !== o.policyRevision)
        return false;
    if (c.pairedLeaseId !== o.leaseId)
        return false;
    if (ordinaryDigestHex !== undefined && c.pairedLeaseDigest !== ordinaryDigestHex)
        return false;
    if (c.accountId !== o.accountId || c.nodeId !== o.nodeId || c.nodeKeyFingerprint !== o.nodeKeyFingerprint
        || c.hostId !== o.hostId || c.hostPublicKey !== o.hostPublicKey || c.botHostGrantEpoch !== o.botHostGrantEpoch)
        return false;
    if (platformCanonicalJson(c.authEpoch) !== platformCanonicalJson(o.authEpoch))
        return false;
    if (c.expiresAt > o.expiresAt || c.expiresAt - c.issuedAt > BOT_DSH_LEASE_MAX_MS || c.expiresAt <= c.issuedAt)
        return false;
    return c.allowedMethods.every(m => isBotDshConfigAllowedForRoute(c.route, m));
}
export function botDshConfigScopeDigest(input, sha256Hex) {
    return sha256Hex(platformCanonicalJson([
        "dispatch/config-v1",
        input.leaseId,
        input.pairedLeaseDigest,
        input.accountId,
        input.nodeId,
        input.botId,
        input.hostId,
        input.route,
        input.grantEpoch,
        input.policyRevision,
        input.authEpoch,
        [...input.allowedMethods].sort(),
        input.enforcementMode,
    ]));
}
export function botDshConfigConnectionScopeDigest(authEpoch, offerScopeDigest, sha256Hex) {
    return sha256Hex(platformCanonicalJson(["dispatch-config-connection/v1", authEpoch, offerScopeDigest]));
}
export function parseDshConfigCatalogArgs(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        ...version,
        target: checkDispatchTarget,
        ...opt(x, "cursor", idToken),
        ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_CATALOG_MAX_PAGE),
    }));
}
export function parseDshConfigOpenArgs(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        ...version,
        bound: b => boundCheck(b) && b.target.mode === "create",
    }));
}
export function parseDshConfigOpenReply(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        dispatchId: shortId,
        sessionId: idToken,
        workspaceId: idToken,
        revision: positive,
        boundConfigRevision: digest,
        ...opt(x, "defaultDrifted", v => v === true),
        ...opt(x, "nonBlank", v => v === true),
    }));
}
export function parseDshConfigSendArgs(raw) {
    return platformParseData(raw, x => {
        if (!rec(x))
            return false;
        const ok = platformExact(x, {
            ...version,
            bound: boundCheck,
            sessionId: idToken,
            text: instructionText,
            ...opt(x, "cursor", idToken),
            ...opt(x, "boundConfigRevision", digest),
        });
        if (!ok)
            return false;
        const b = x.bound;
        if (b.target.mode === "continue" && b.target.sessionId !== x.sessionId)
            return false;
        if (b.target.route === "personal" && !Object.hasOwn(x, "cursor"))
            return false;
        if (b.target.mode === "create" && !Object.hasOwn(x, "boundConfigRevision"))
            return false;
        return true;
    });
}
export function parseDshConfigSendReply(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        dispatchId: shortId,
        sessionId: idToken,
        sendRequestId: sendReqId,
        applied: checkDispatchModelChoice,
        accepted: v => v === true,
        revision: positive,
    }));
}
export function parseDshConfigInspectArgs(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        ...version,
        dispatchId: shortId,
        attemptId: shortId,
        sendRequestId: sendReqId,
        ...opt(x, "sessionId", idToken),
        ...opt(x, "cursor", idToken),
        ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_ACTUAL_MAX_INLINE),
    }));
}
export function parseDshConfigInspectReply(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        delivery: deliveryCheck,
        ...opt(x, "sessionId", idToken),
        revision: positive,
        ...opt(x, "applied", checkDispatchModelChoice),
        ...opt(x, "actual", a => Array.isArray(a) && a.length <= BOT_DISPATCH_ACTUAL_MAX_INLINE && a.every(actualCallCheck)),
        ...opt(x, "actualTruncated", bool),
        ...opt(x, "nextCursor", idToken),
        verification: oneOf("pending", "matched", "mismatch", "unknown"),
        ...opt(x, "runId", idToken),
        observedAt: positive,
        ...opt(x, "boundConfigRevision", digest),
        ...opt(x, "executionEnded", bool),
        ...opt(x, "turnOutcome", oneOf("completed", "failed", "cancelled", "interrupted", "unknown")),
        ...opt(x, "sessionBusy", bool),
        ...opt(x, "pendingInteraction", bool),
        ...opt(x, "files", f => Array.isArray(f) && f.length <= BOT_DISPATCH_FILES_MAX
            && f.every(item => platformExact(item, { seq: nonNeg, index: nonNeg, name: noControl(256) }))),
        ...opt(x, "reasonCode", shortId),
    }));
}
export function parseDshDispatchWatchArgs(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        ...version,
        dispatchId: shortId,
        attemptId: shortId,
        sendRequestId: sendReqId,
        sessionId: idToken,
    }));
}
export function parseDshDispatchWatchReply(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        watching: v => v === true,
        dispatchId: shortId,
        attemptId: shortId,
        sessionId: idToken,
    }));
}
export function parseDshDispatchUnwatchArgs(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        ...version,
        dispatchId: shortId,
        attemptId: shortId,
    }));
}
export function parseDshDispatchUnwatchReply(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        unwatched: v => v === true,
    }));
}
export function parseDshDispatchChangedEvent(raw) {
    return platformParseData(raw, x => rec(x) && platformExact(x, {
        t: oneOf("event"),
        event: oneOf("dispatch/changed"),
        ...version,
        dispatchId: shortId,
        attemptId: shortId,
        sessionId: idToken,
        eventKind: oneOf(...DSH_DISPATCH_WATCH_EVENT_KINDS),
        seq: nonNeg,
        at: positive,
    }));
}
/** Canonical digest binding every security-relevant property of a preview / confirmed dispatch. */
export function computeDispatchBindingDigest(input, sha256Hex) {
    return sha256Hex(platformCanonicalJson([
        "cetus/dispatch-binding/v1",
        input.previewId,
        input.originRef,
        input.confirmId,
        input.accountId,
        input.nodeId,
        input.botId,
        input.threadId,
        input.target,
        input.instructionDigest,
        input.catalogRevision,
        input.configRevision,
        input.choice,
        input.scope,
        input.executeBy ?? null,
        input.humanSourceDigest ?? null,
        input.policyRevision ?? null,
        input.grantEpoch ?? null,
        input.switchRevision ?? null,
    ]));
}
export { isBotNodeId };

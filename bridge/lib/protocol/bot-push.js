/** Bot push and Webhook contracts. */
import { botCanonicalJson, checkArray, isAccountId, isBotId, isBotNodeId, isPlainRecord, isRegistrationId, literal, oneOf, positiveInt, } from "./bot-contracts.js";
import { platformParseData } from "./platform-data.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { utf8 } from "./util.js";
export const PLATFORM_BOT_NODE_PUSH_EVENTS_PATH = "/api/v1/bot-nodes/push/events";
export const PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH = "/api/v1/app/bot-push/preferences";
export const PLATFORM_APP_BOT_PUSH_STATUS_PATH = "/api/v1/app/bot-push/status";
export const PLATFORM_APP_BOT_PUSH_RESOLVE_PATH = "/api/v1/app/bot-push/resolve";
export const BOT_PUSH_EVENT_LIFETIME_MS = 600_000;
// ---------------------------------------------------------------------------
// Bot Push & Webhook event contracts (isolated from DSH pd_ / pe_ / ps_)
// ---------------------------------------------------------------------------
export const BOT_TASK_PUSH_KINDS = ["bot/task-milestone", "bot/task-attention", "bot/task-result"];
export const isBotTaskPushKind = (v) => BOT_TASK_PUSH_KINDS.some(kind => kind === v);
export const BOT_PUSH_KINDS = [
    "bot/turn-ended",
    "bot/confirm-request",
    "bot/schedule-fired",
    ...BOT_TASK_PUSH_KINDS,
];
export const isBotPushEventId = (v) => typeof v === "string" && /^bpe_[0-9a-f]{64}$/.test(v);
export const isBotPushDeliveryId = (v) => typeof v === "string" && v.startsWith("bpd_") && isPlatformBase64url(v.slice(4), 24);
export const isBotPushSubscriptionId = (v) => typeof v === "string" && v.startsWith("bps_") && isPlatformBase64url(v.slice(4), 24);
const isBotPushRequestId = v => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v);
const isBotPushRef = v => typeof v === "string" &&
    v.length > 0 &&
    v.length <= 256 &&
    v === v.trim() &&
    !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(v);
const checkBotPushKind = oneOf(BOT_PUSH_KINDS);
export function botPushEventIdentityBytes(nodeId, botId, kind, threadId, source) {
    if (!isBotNodeId(nodeId) ||
        !isBotId(botId) ||
        !checkBotPushKind(kind) ||
        !isBotPushRef(threadId) ||
        !(typeof source === "number" ? platformInteger(source) : isBotPushRef(source))) {
        throw new TypeError("invalid bot push event identity");
    }
    return utf8(botCanonicalJson(["cetus-bot-push/v1", nodeId, botId, kind, threadId, source]));
}
export function makeBotPushEventId(nodeId, botId, kind, threadId, source, sha256Hex) {
    return `bpe_${sha256Hex(botPushEventIdentityBytes(nodeId, botId, kind, threadId, source))}`;
}
export function parseBotTaskPushCapabilitiesRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1), action: literal("capabilities"), botId: isBotId,
        accountId: isAccountId, policyRevision: positiveInt,
    }));
}
export function parseBotTaskPushCapabilitiesResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1), action: literal("capabilities"),
        kinds: checkArray(isBotTaskPushKind, k => k, BOT_TASK_PUSH_KINDS.length),
    }));
}
const checkDecimalPositive = v => typeof v === "string" && /^[1-9][0-9]{0,15}$/.test(v) && positiveInt(Number(v));
const checkBool = v => typeof v === "boolean";
export function parseBotPushEventRequest(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        if (v.action === "revoke") {
            return platformExact(v, {
                schemaVersion: literal(1),
                action: literal("revoke"),
                requestId: isBotPushRequestId,
                eventId: isBotPushEventId,
                expiresAt: positiveInt,
            });
        }
        if (v.action !== "publish")
            return false;
        const isConfirm = v.kind === "bot/confirm-request";
        const fields = {
            schemaVersion: literal(1),
            action: literal("publish"),
            requestId: isBotPushRequestId,
            eventId: isBotPushEventId,
            botId: isBotId,
            accountId: isAccountId,
            threadId: isBotPushRef,
            kind: checkBotPushKind,
            policyRevision: positiveInt,
            occurredAt: positiveInt,
            expiresAt: positiveInt,
            ...(isConfirm ? { confirmId: isBotPushRef } : {}),
            ...(Object.hasOwn(v, "online") ? { online: checkBool } : {}),
        };
        if (!platformExact(v, fields))
            return false;
        const req = v;
        return req.expiresAt > req.occurredAt && req.expiresAt - req.occurredAt <= BOT_PUSH_EVENT_LIFETIME_MS;
    });
}
export function parseBotPushEventResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        eventId: isBotPushEventId,
        state: literal("revoked"),
    }) ||
        platformExact(v, {
            schemaVersion: literal(1),
            eventId: isBotPushEventId,
            state: literal("recorded"),
            queued: platformInteger,
            accepted: platformInteger,
            invalidated: platformInteger,
        }));
}
export function parseBotPushPreferencesRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        requestId: isBotPushRequestId,
        registrationId: isRegistrationId,
        channelGeneration: positiveInt,
        nodeId: isBotNodeId,
        botId: isBotId,
        revision: positiveInt,
        kinds: checkArray(checkBotPushKind, k => k, BOT_PUSH_KINDS.length),
    }));
}
const checkBotPushSubscription = v => platformExact(v, {
    kind: checkBotPushKind,
    subscriptionId: isBotPushSubscriptionId,
});
export function parseBotPushPreferencesResponse(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            revision: positiveInt,
            subscriptions: checkArray(checkBotPushSubscription, s => s.kind, BOT_PUSH_KINDS.length),
        })) {
            return false;
        }
        const res = v;
        return new Set(res.subscriptions.map(s => s.subscriptionId)).size === res.subscriptions.length;
    });
}
export function parseBotPushStatusRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        ...(isPlainRecord(v) && Object.hasOwn(v, "taskPush") ? { taskPush: literal(true) } : {}),
        schemaVersion: literal(1),
        registrationId: isRegistrationId,
        nodeId: isBotNodeId,
        botId: isBotId,
    }));
}
export function parseBotPushStatusResponse(value) {
    return platformParseData(value, v => {
        const base = {
            schemaVersion: literal(1), nodeAvailable: checkBool,
            ...(isPlainRecord(v) && Object.hasOwn(v, "taskPush") ? { taskPush: literal(true) } : {}),
        };
        return platformExact(v, {
            ...base,
            channelGeneration: x => x === null,
            channelActive: literal(false),
            channelState: literal("missing"),
        }) ||
            platformExact(v, {
                ...base,
                channelGeneration: positiveInt,
                channelActive: literal(true),
                channelState: literal("active"),
            }) ||
            platformExact(v, {
                ...base,
                channelGeneration: positiveInt,
                channelActive: literal(false),
                channelState: oneOf(["retired", "invalid-token"]),
            });
    });
}
export function parseBotPushResolveRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        registrationId: isRegistrationId,
        deliveryId: isBotPushDeliveryId,
    }));
}
export function parseBotPushResolveResponse(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        const isConfirm = v.kind === "bot/confirm-request";
        return platformExact(v, {
            schemaVersion: literal(1),
            targetKind: literal("bot"),
            nodeId: isBotNodeId,
            botId: isBotId,
            threadId: isBotPushRef,
            kind: checkBotPushKind,
            ...(isConfirm ? { confirmId: isBotPushRef } : {}),
            eventId: isBotPushEventId,
            expiresAt: positiveInt,
        });
    });
}
export function parseBotPushProviderData(value) {
    return platformParseData(value, v => platformExact(v, {
        v: literal("1"),
        deliveryId: isBotPushDeliveryId,
        subscriptionId: isBotPushSubscriptionId,
        eventId: isBotPushEventId,
        channelGeneration: checkDecimalPositive,
        expiresAt: checkDecimalPositive,
    }));
}

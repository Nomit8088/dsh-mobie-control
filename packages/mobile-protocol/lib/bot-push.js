/** Bot push and Webhook contracts. */
import { botCanonicalJson, checkArray, isAccountId, isBotId, isBotNodeId, isPlainRecord, isRegistrationId, literal, oneOf, positiveInt, } from "./bot-contracts.js";
import { isBotGroupId } from "./bot-group-base.js";
import { platformParseData } from "./platform-data.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { utf8 } from "./util.js";
export const PLATFORM_BOT_NODE_PUSH_EVENTS_PATH = "/api/v1/bot-nodes/push/events";
export const PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH = "/api/v1/bot-nodes/group-push/events";
export const PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH = "/api/v1/app/bot-push/preferences";
export const PLATFORM_APP_BOT_PUSH_STATUS_PATH = "/api/v1/app/bot-push/status";
export const PLATFORM_APP_BOT_PUSH_RESOLVE_PATH = "/api/v1/app/bot-push/resolve";
export const PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH = "/api/v1/app/bot-group-push/preferences";
export const PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH = "/api/v1/app/bot-group-push/status";
export const BOT_PUSH_EVENT_LIFETIME_MS = 600_000;
export const BOT_GROUP_PUSH_MAX_ACCOUNTS = 16;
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
export const BOT_GROUP_PUSH_KINDS = [
    "bot/group-message",
    "bot/group-mention",
    "bot/group-confirm-request",
];
export const isBotGroupPushKind = (v) => BOT_GROUP_PUSH_KINDS.some(kind => kind === v);
export const isBotPushEventId = (v) => typeof v === "string" && /^bpe_[0-9a-f]{64}$/.test(v);
export const isBotPushDeliveryId = (v) => typeof v === "string" && v.startsWith("bpd_") && isPlatformBase64url(v.slice(4), 24);
export const isBotPushSubscriptionId = (v) => typeof v === "string" && v.startsWith("bps_") && isPlatformBase64url(v.slice(4), 24);
export const isBotGroupPushEventId = (v) => typeof v === "string" && /^bge_[0-9a-f]{64}$/.test(v);
export const isBotGroupPushDeliveryId = (v) => typeof v === "string" && v.startsWith("bgd_") && isPlatformBase64url(v.slice(4), 24);
export const isBotGroupPushSubscriptionId = (v) => typeof v === "string" && v.startsWith("bgs_") && isPlatformBase64url(v.slice(4), 24);
export const isAnyBotPushDeliveryId = (v) => isBotPushDeliveryId(v) || isBotGroupPushDeliveryId(v);
const isBotPushRequestId = v => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v);
const isBotPushRef = v => typeof v === "string" &&
    v.length > 0 &&
    v.length <= 256 &&
    v === v.trim() &&
    !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(v);
const checkBotPushKind = v => BOT_PUSH_KINDS.some(kind => kind === v);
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
export function botGroupPushEventIdentityBytes(nodeId, groupId, kind, stableKey) {
    if (!isBotNodeId(nodeId) ||
        !isBotGroupId(groupId) ||
        !isBotGroupPushKind(kind) ||
        !isBotPushRef(stableKey)) {
        throw new TypeError("invalid bot group push event identity");
    }
    return utf8(botCanonicalJson(["cetus-bot-group-push/v1", nodeId, groupId, kind, stableKey]));
}
export function makeBotGroupPushEventId(nodeId, groupId, kind, stableKey, sha256Hex) {
    return `bge_${sha256Hex(botGroupPushEventIdentityBytes(nodeId, groupId, kind, stableKey))}`;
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
export const isBotPushBotResolveResponse = (value) => value.targetKind === "bot";
export const isBotPushGroupResolveResponse = (value) => value.targetKind === "group";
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
            ...(isConfirm && Object.hasOwn(v, "privateApproval") ? { privateApproval: (x) => x === true } : {}),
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
        deliveryId: isAnyBotPushDeliveryId,
    }));
}
export function parseBotPushResolveResponse(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        if (v.targetKind === "bot") {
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
        }
        if (v.targetKind === "group") {
            const isConfirm = v.kind === "bot/group-confirm-request";
            if (isConfirm && v.shared === true)
                return false;
            return platformExact(v, {
                schemaVersion: literal(1),
                targetKind: literal("group"),
                nodeId: isBotNodeId,
                groupId: isBotGroupId,
                shared: checkBool,
                kind: isBotGroupPushKind,
                ...(isConfirm ? { confirmId: isBotPushRef } : {}),
                eventId: isBotGroupPushEventId,
                expiresAt: positiveInt,
            });
        }
        return false;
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
export function parseBotGroupPushProviderData(value) {
    return platformParseData(value, v => platformExact(v, {
        v: literal("1"),
        deliveryId: isBotGroupPushDeliveryId,
        subscriptionId: isBotGroupPushSubscriptionId,
        eventId: isBotGroupPushEventId,
        channelGeneration: checkDecimalPositive,
        expiresAt: checkDecimalPositive,
    }));
}
const checkAccountIdList = v => checkArray(isAccountId, id => id, BOT_GROUP_PUSH_MAX_ACCOUNTS)(v);
export function parseBotGroupPushEventRequest(value) {
    return platformParseData(value, v => {
        if (!isPlainRecord(v))
            return false;
        if (v.action === "revoke") {
            return platformExact(v, {
                schemaVersion: literal(1),
                action: literal("revoke"),
                requestId: isBotPushRequestId,
                eventId: isBotGroupPushEventId,
                expiresAt: positiveInt,
            });
        }
        if (v.action !== "publish")
            return false;
        const isConfirm = v.kind === "bot/group-confirm-request";
        if (isConfirm && v.groupKind === "shared")
            return false;
        const fields = {
            schemaVersion: literal(1),
            action: literal("publish"),
            requestId: isBotPushRequestId,
            eventId: isBotGroupPushEventId,
            groupId: isBotGroupId,
            groupKind: oneOf(["personal", "shared"]),
            kind: isBotGroupPushKind,
            policyRevision: positiveInt,
            occurredAt: positiveInt,
            expiresAt: positiveInt,
            ...(Object.hasOwn(v, "senderAccountId") ? { senderAccountId: isAccountId } : {}),
            ...(Object.hasOwn(v, "mentionedAccountIds") ? { mentionedAccountIds: checkAccountIdList } : {}),
            ...(isConfirm ? { confirmId: isBotPushRef } : {}),
            ...(Object.hasOwn(v, "onlineAccountIds") ? { onlineAccountIds: checkAccountIdList } : {}),
        };
        if (!platformExact(v, fields))
            return false;
        const req = v;
        return req.expiresAt > req.occurredAt && req.expiresAt - req.occurredAt <= BOT_PUSH_EVENT_LIFETIME_MS;
    });
}
export function parseBotGroupPushEventResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        eventId: isBotGroupPushEventId,
        state: literal("revoked"),
    }) ||
        platformExact(v, {
            schemaVersion: literal(1),
            eventId: isBotGroupPushEventId,
            state: literal("recorded"),
            queued: platformInteger,
            accepted: platformInteger,
            invalidated: platformInteger,
        }));
}
export function parseBotGroupPushPreferencesRequest(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            requestId: isBotPushRequestId,
            registrationId: isRegistrationId,
            channelGeneration: positiveInt,
            nodeId: isBotNodeId,
            groupId: isBotGroupId,
            shared: checkBool,
            revision: positiveInt,
            kinds: checkArray(isBotGroupPushKind, k => k, BOT_GROUP_PUSH_KINDS.length),
        }))
            return false;
        const req = v;
        return !(req.shared && req.kinds.includes("bot/group-confirm-request"));
    });
}
const checkBotGroupPushSubscription = v => platformExact(v, {
    kind: isBotGroupPushKind,
    subscriptionId: isBotGroupPushSubscriptionId,
});
export function parseBotGroupPushPreferencesResponse(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            revision: positiveInt,
            subscriptions: checkArray(checkBotGroupPushSubscription, s => s.kind, BOT_GROUP_PUSH_KINDS.length),
        }))
            return false;
        const res = v;
        return new Set(res.subscriptions.map(s => s.subscriptionId)).size === res.subscriptions.length;
    });
}
export function parseBotGroupPushStatusRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        registrationId: isRegistrationId,
        nodeId: isBotNodeId,
        groupId: isBotGroupId,
        shared: checkBool,
    }));
}
export function parseBotGroupPushStatusResponse(value) {
    return platformParseData(value, v => {
        const base = { schemaVersion: literal(1), nodeAvailable: checkBool };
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

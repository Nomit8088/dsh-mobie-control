/**
 * Gateway unified lightweight App event stream contract (`app-events/v1`, CET-20 D5/D6).
 *
 * Security invariants:
 *  - Zero content: frames carry ONLY opaque event IDs, domain/kind enums, timestamps,
 *    sequence numbers, and desensitized target coordinates. Never message bodies, group
 *    titles, Bot names, host names, or credentials.
 *  - No URL query token: `/api/v1/app/events` is strictly query-free. Authentication
 *    happens in the first `event/auth` frame using the existing platform login token
 *    plus a single-use `app-proof` signed by the installed device Ed25519 key.
 *  - Strict closed schemas via `platformExact` reject unknown fields on every frame.
 */
import { isBotId, isRegistrationId } from "./bot-contracts.js";
import { isBotGroupId } from "./bot-group-base.js";
import { BOT_PUSH_KINDS, isBotGroupPushEventId, isBotGroupPushKind, isBotPushEventId, } from "./bot-push.js";
import { platformParseData } from "./platform-data.js";
import { isBotNodeId, isPlatformBase64url, parsePlatformSigned, platformExact, platformInteger, } from "./platform.js";
import { APP_EVENTS_CAPABILITY, APP_EVENTS_CAPABILITY_HEADER, PUSH_KINDS, isPushEventId, } from "./push.js";
export { APP_EVENTS_CAPABILITY, APP_EVENTS_CAPABILITY_HEADER };
export const APP_EVENT_STREAM_PATH = "/api/v1/app/events";
export const APP_EVENT_STREAM_PROTOCOL = "cetus.app-events.v1";
export const APP_EVENT_STREAM_HELLO = Object.freeze({ protocol: APP_EVENT_STREAM_PROTOCOL });
export const APP_EVENT_STREAM_MAX_BYTES = 32_768;
export const APP_EVENT_STREAM_HEARTBEAT_MS = 30_000;
export const APP_EVENT_STREAM_TIMEOUT_MS = 75_000;
export const APP_EVENT_STREAM_AUTH_TIMEOUT_MS = 10_000;
export const APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT = 500;
export const APP_EVENT_STREAM_RETENTION_MS = 15 * 60_000;
export const APP_EVENT_STREAM_MAX_LIFETIME_MS = 30 * 60_000;
export const APP_EVENT_STREAM_CLOSE_CODES = Object.freeze({
    PROTOCOL_ERROR: 4400,
    AUTH_FAILED: 4401,
    REVOKED: 4403,
    TIMEOUT: 4408,
    LIMIT_EXCEEDED: 4429,
});
const CONTROL_OR_SURROGATE_RE = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;
const HOST_ID_RE = /^h_[0-9a-f]{32}$/;
const DEVICE_ID_RE = /^d_[0-9a-f]{32}$/;
const ERROR_CODE_RE = /^[a-z0-9][a-z0-9/_-]{0,63}$/;
const isPositiveInt = (v) => platformInteger(v) && v > 0;
const isNonNegInt = (v) => platformInteger(v);
const isBoolean = (v) => typeof v === "boolean";
const isLiteral = (expected) => (v) => v === expected;
const isClientState = (v) => v === "foreground" || v === "background";
const isDomain = (v) => v === "dsh" || v === "bot" || v === "bot-group";
const isHostId = (v) => typeof v === "string" && HOST_ID_RE.test(v);
const isDeviceId = (v) => typeof v === "string" && DEVICE_ID_RE.test(v);
const isLoginToken = (v) => isPlatformBase64url(v, 32);
const isErrorCode = (v) => typeof v === "string" && ERROR_CODE_RE.test(v);
const isPushKind = (v) => PUSH_KINDS.includes(v);
const isBotPushKindLocal = (v) => BOT_PUSH_KINDS.includes(v);
const isSafeRef = (v) => typeof v === "string" &&
    v.length > 0 &&
    v.length <= 256 &&
    v === v.trim() &&
    !CONTROL_OR_SURROGATE_RE.test(v);
const isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
export function isAppEventUrgentKind(kind) {
    return (kind === "approval/request" ||
        kind === "question/request" ||
        kind === "bot/confirm-request" ||
        kind === "bot/task-attention" ||
        kind === "bot/group-mention" ||
        kind === "bot/group-confirm-request");
}
export function isValidAppEventTargetKey(domain, targetKey) {
    if (typeof targetKey !== "string" || targetKey.length === 0 || targetKey.length > 256 || CONTROL_OR_SURROGATE_RE.test(targetKey)) {
        return false;
    }
    if (domain === "dsh") {
        return targetKey.startsWith("host:") && isHostId(targetKey.slice(5));
    }
    if (domain === "bot") {
        const parts = targetKey.split(":");
        return parts.length === 3 && parts[0] === "bot" && isBotNodeId(parts[1]) && isBotId(parts[2]);
    }
    const parts = targetKey.split(":");
    return (parts.length === 3 &&
        (parts[0] === "group" || parts[0] === "shared") &&
        isBotNodeId(parts[1]) &&
        isBotGroupId(parts[2]));
}
export function appEventTargetKey(domain, target) {
    if (domain === "dsh") {
        return `host:${target.hostId}`;
    }
    if (domain === "bot") {
        const bot = target;
        return `bot:${bot.nodeId}:${bot.botId}`;
    }
    const group = target;
    return `${group.shared ? "shared" : "group"}:${group.nodeId}:${group.groupId}`;
}
function isEventIdForDomain(domain, eventId) {
    if (domain === "dsh")
        return isPushEventId(eventId);
    if (domain === "bot")
        return isBotPushEventId(eventId);
    return isBotGroupPushEventId(eventId);
}
function checkTargetForDomainKind(domain, kind, target) {
    if (!isPlainObject(target))
        return false;
    if (domain === "dsh") {
        if (!isPushKind(kind))
            return false;
        if (kind === "session/turn-ended") {
            return platformExact(target, { hostId: isHostId, sessionId: isSafeRef });
        }
        return platformExact(target, { hostId: isHostId, sessionId: isSafeRef, pendingId: isSafeRef });
    }
    if (domain === "bot") {
        if (!isBotPushKindLocal(kind))
            return false;
        if (kind === "bot/confirm-request") {
            return platformExact(target, { nodeId: isBotNodeId, botId: isBotId, threadId: isSafeRef, confirmId: isSafeRef });
        }
        return platformExact(target, { nodeId: isBotNodeId, botId: isBotId, threadId: isSafeRef });
    }
    if (!isBotGroupPushKind(kind))
        return false;
    if (kind === "bot/group-confirm-request") {
        return platformExact(target, {
            nodeId: isBotNodeId,
            groupId: isBotGroupId,
            shared: isLiteral(false),
            confirmId: isSafeRef,
            ...(Object.hasOwn(target, "mentioned") ? { mentioned: isBoolean } : {}),
        });
    }
    return platformExact(target, {
        nodeId: isBotNodeId,
        groupId: isBotGroupId,
        shared: isBoolean,
        ...(Object.hasOwn(target, "mentioned") ? { mentioned: isBoolean } : {}),
    });
}
export function parseAppEventTarget(domain, kind, value) {
    return platformParseData(value, v => checkTargetForDomainKind(domain, kind, v));
}
export function parseAppEventClientFrame(value) {
    return platformParseData(value, v => {
        if (!isPlainObject(v))
            return false;
        if (v.t === "event/auth") {
            const fields = {
                t: isLiteral("event/auth"),
                schemaVersion: isLiteral(1),
                deviceId: isDeviceId,
                registrationId: isRegistrationId,
                loginToken: isLoginToken,
                proof: x => parsePlatformSigned(x)?.purpose === "app-proof",
                ...(Object.hasOwn(v, "privateApproval") ? { privateApproval: (x) => x === true } : {}),
                ...(Object.hasOwn(v, "afterSeq") ? { afterSeq: isNonNegInt } : {}),
                ...(Object.hasOwn(v, "clientState") ? { clientState: isClientState } : {}),
            };
            return platformExact(v, fields);
        }
        if (v.t === "event/state") {
            return platformExact(v, { t: isLiteral("event/state"), clientState: isClientState });
        }
        if (v.t === "event/pong") {
            return platformExact(v, { t: isLiteral("event/pong"), at: isPositiveInt });
        }
        return false;
    });
}
export function parseAppEventServerFrame(value) {
    return platformParseData(value, v => {
        if (!isPlainObject(v))
            return false;
        switch (v.t) {
            case "event/ready":
                return platformExact(v, {
                    t: isLiteral("event/ready"),
                    serverTime: isPositiveInt,
                    latestSeq: isNonNegInt,
                    truncated: isBoolean,
                    heartbeatMs: isPositiveInt,
                });
            case "event/signal": {
                if (!isDomain(v.domain) || typeof v.kind !== "string")
                    return false;
                const fields = {
                    t: isLiteral("event/signal"),
                    seq: isPositiveInt,
                    eventId: x => isEventIdForDomain(v.domain, x),
                    domain: isLiteral(v.domain),
                    kind: isLiteral(v.kind),
                    urgent: isBoolean,
                    occurredAt: isPositiveInt,
                    expiresAt: isPositiveInt,
                    target: x => checkTargetForDomainKind(v.domain, v.kind, x),
                    ...(Object.hasOwn(v, "replay") ? { replay: isBoolean } : {}),
                };
                if (!platformExact(v, fields))
                    return false;
                return v.expiresAt > v.occurredAt;
            }
            case "event/replay-end":
                return platformExact(v, {
                    t: isLiteral("event/replay-end"),
                    latestSeq: isNonNegInt,
                    replayedCount: isNonNegInt,
                });
            case "event/revoked":
                return (isDomain(v.domain) &&
                    platformExact(v, {
                        t: isLiteral("event/revoked"),
                        seq: isPositiveInt,
                        eventId: x => isEventIdForDomain(v.domain, x),
                        domain: isLiteral(v.domain),
                        targetKey: x => isValidAppEventTargetKey(v.domain, x),
                        revokedAt: isPositiveInt,
                    }));
            case "event/ping":
                return platformExact(v, { t: isLiteral("event/ping"), at: isPositiveInt });
            case "event/error":
                return platformExact(v, { t: isLiteral("event/error"), code: isErrorCode });
            default:
                return false;
        }
    });
}

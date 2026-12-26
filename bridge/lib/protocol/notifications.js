/** Optional host-wide live notifications, independent of session/follow. */
import { BridgeError } from "./errors.js";
import { isPushEventId } from "./push.js";
function row(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}
function text(value, max = 256) { return typeof value === "string" && value.length > 0 && value.length <= max; }
function nonnegative(value) { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function cursor(value) {
    const item = row(value);
    return item && text(item.hostBootId, 128) && nonnegative(item.seq) ? { hostBootId: item.hostBootId, seq: item.seq } : undefined;
}
export function parseNotificationSubscribeArgs(value) {
    const args = row(value);
    if (!args)
        throw new BridgeError("protocol/args-invalid", "notification subscription must be an object");
    if (args.cursor === undefined)
        return {};
    const parsed = cursor(args.cursor);
    if (!parsed)
        throw new BridgeError("protocol/args-invalid", "invalid notification cursor");
    return { cursor: parsed };
}
export function parseNotificationEventFrame(value) {
    const frame = row(value), event = row(frame?.event), parsed = cursor(event?.cursor);
    const outcomes = ["succeeded", "failed", "error", "cancelled", "interrupted", "unknown"];
    if (frame?.t !== "notification/event" || !event || !parsed || !text(event.id, 512) || event.kind !== "session/turn-ended" || !text(event.sessionId) || !nonnegative(event.turn) || !nonnegative(event.seq) || !nonnegative(event.at) || !outcomes.includes(event.outcome) || !text(event.reason, 128) || (event.workspaceId !== undefined && !text(event.workspaceId)) || (event.pushEventId !== undefined && !isPushEventId(event.pushEventId))) {
        throw new BridgeError("protocol/bad-frame", "invalid notification event");
    }
    return { t: "notification/event", event: { id: event.id, cursor: parsed, kind: "session/turn-ended", sessionId: event.sessionId, turn: event.turn, seq: event.seq, at: event.at, outcome: event.outcome, reason: event.reason, ...(event.workspaceId === undefined ? {} : { workspaceId: event.workspaceId }), ...(event.pushEventId === undefined ? {} : { pushEventId: event.pushEventId }) } };
}
export function parsePendingNotificationFrame(value) {
    const frame = row(value), event = row(frame?.event);
    if (frame?.t !== "notification/pending" || !event || !isPushEventId(event.id)
        || (event.kind !== "approval" && event.kind !== "question") || (event.state !== "opened" && event.state !== "closed")
        || !text(event.sessionId) || !text(event.pendingId) || !nonnegative(event.at) || !nonnegative(event.expiresAt)
        || (event.state === "opened" && event.expiresAt <= event.at)) {
        throw new BridgeError("protocol/bad-frame", "invalid pending notification event");
    }
    return { t: "notification/pending", event: { id: event.id, kind: event.kind, state: event.state,
            sessionId: event.sessionId, pendingId: event.pendingId, at: event.at, expiresAt: event.expiresAt } };
}

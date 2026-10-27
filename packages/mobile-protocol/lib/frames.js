/**
 * mobile/v1 wire frames: server-side constructors, client-side parsers and the
 * exact frame shapes frozen by docs/shared/protocol.md §2–§7.
 */
import { MAX_INBOUND_FRAME_BYTES, DEFAULT_LIMITS, PROTOCOL_VERSION } from "./constants.js";
import { BridgeError } from "./errors.js";
import { utf8 } from "./util.js";
import { isDeviceControlMethod, validateDeviceControlArgs, parseDeviceControlEvent } from "./device-control.js";
export function encodeFrame(frame) {
    return JSON.stringify(frame);
}
export function frameByteLength(text) {
    return utf8(text).length;
}
function asRecord(value, field) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new BridgeError("protocol/bad-frame", field + " must be an object");
    return value;
}
function asString(value, field) {
    if (typeof value !== "string" || value.length === 0)
        throw new BridgeError("protocol/bad-frame", field + " must be a non-empty string");
    return value;
}
function asInt(value, field) {
    if (typeof value !== "number" || !Number.isSafeInteger(value))
        throw new BridgeError("protocol/bad-frame", field + " must be a safe integer");
    return value;
}
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/** Parse and validate one inbound client frame. */
export function parseInboundFrame(text, negotiatedCapabilities) {
    if (frameByteLength(text) > MAX_INBOUND_FRAME_BYTES)
        throw new BridgeError("transport/frame-too-large");
    let decoded;
    try {
        decoded = JSON.parse(text);
    }
    catch {
        throw new BridgeError("protocol/bad-frame", "frame is not JSON");
    }
    const frame = asRecord(decoded, "frame");
    const type = asString(frame.t, "t");
    switch (type) {
        case "hello": {
            const proof = asRecord(frame.proof, "proof");
            const authEpoch = asInt(frame.authEpoch, "authEpoch");
            if (authEpoch <= 0)
                throw new BridgeError("protocol/bad-frame", "authEpoch must be positive");
            const app = frame.app === undefined ? undefined : asRecord(frame.app, "app");
            const caps = frame.caps === undefined ? undefined : Array.isArray(frame.caps) && frame.caps.every((item) => typeof item === "string") ? frame.caps : undefined;
            if (frame.caps !== undefined && caps === undefined)
                throw new BridgeError("protocol/bad-frame", "caps must be a string array");
            return {
                t: "hello",
                v: asString(frame.v, "v"),
                nonce: asString(frame.nonce, "nonce"),
                hostId: asString(frame.hostId, "hostId"),
                deviceId: asString(frame.deviceId, "deviceId"),
                bindingId: asString(frame.bindingId, "bindingId"),
                authEpoch,
                proof: { alg: String(proof.alg), sig: asString(proof.sig, "proof.sig") },
                ...(app === undefined ? {} : { app: app }),
                ...(caps === undefined ? {} : { caps }),
            };
        }
        case "req": {
            const id = asString(frame.id, "id");
            const method = asString(frame.method, "method");
            const control = isDeviceControlMethod(method);
            if (!(control ? /^[A-Za-z0-9._:-]{1,64}$/ : REQUEST_ID_PATTERN).test(id))
                throw new BridgeError("protocol/bad-frame", "invalid request id");
            const args = asRecord(frame.args, "args");
            if (control)
                validateDeviceControlArgs(method, args);
            return { t: "req", id, method, args };
        }
        case "ping": {
            return { t: "ping", at: asInt(frame.at, "at") };
        }
        case "res": {
            // Phone reply to a bridge→phone device req (§5.12). Same shape as the
            // bridge's own res frames; id must match an outstanding h_* request.
            const id = asString(frame.id, "id");
            if (!/^[A-Za-z0-9._:-]{1,64}$/.test(id))
                throw new BridgeError("protocol/bad-frame", "invalid request id");
            if (frame.ok === true)
                return { t: "res", id, ok: true, ...(frame.value === undefined ? {} : { value: frame.value }) };
            if (frame.ok === false) {
                const error = asRecord(frame.error, "error");
                return { t: "res", id, ok: false, error: error };
            }
            throw new BridgeError("protocol/bad-frame", "res.ok must be a boolean");
        }
        case "device/control/event": {
            return parseDeviceControlEvent(frame, negotiatedCapabilities ?? []);
        }
        case "device/tool/result": {
            const result = {
                t: "device/tool/result",
                callId: asString(frame.callId, "callId"),
                ok: frame.ok === true,
                ...(frame.value === undefined ? {} : { value: frame.value }),
                ...(frame.error === undefined ? {} : { error: asRecord(frame.error, "error") }),
                ...(frame.durationMs === undefined ? {} : { durationMs: asInt(frame.durationMs, "durationMs") }),
            };
            if (!result.ok && result.error === undefined)
                throw new BridgeError("protocol/bad-frame", "failed result must carry error");
            return result;
        }
        case "device/tool/progress": {
            return {
                t: "device/tool/progress",
                callId: asString(frame.callId, "callId"),
                seq: asInt(frame.seq, "seq"),
                ...(frame.phase === undefined ? {} : { phase: String(frame.phase) }),
                ...(frame.done === undefined ? {} : { done: asInt(frame.done, "done") }),
                ...(frame.total === undefined ? {} : { total: asInt(frame.total, "total") }),
            };
        }
        case "bye": {
            const code = asInt(frame.code, "code");
            const reason = frame.reason === undefined ? undefined : String(frame.reason);
            return { t: "bye", code, ...(reason === undefined ? {} : { reason }) };
        }
        default:
            throw new BridgeError("protocol/bad-frame", "unknown frame type " + JSON.stringify(type));
    }
}
export function makeResOk(id, value) {
    return value === undefined ? { t: "res", id, ok: true } : { t: "res", id, ok: true, value };
}
export function makeResError(id, error) {
    return { t: "res", id, ok: false, error };
}
export function makeErrorFrame(error) {
    return { t: "error", error };
}
export function makeBye(code, reason) {
    return reason === undefined ? { t: "bye", code } : { t: "bye", code, reason };
}
export function makePong(at) {
    return { t: "pong", at };
}
export function makeHeads() {
    return { ...DEFAULT_LIMITS };
}
export function makeChallenge(input) {
    return { t: "challenge", v: PROTOCOL_VERSION, ...input };
}
export function makeHelloOk(input) {
    return { t: "hello_ok", v: PROTOCOL_VERSION, ...input };
}
export function makeEventFrame(input) {
    return { t: "event", ...input };
}
export function makeAssistantFrame(input) {
    return { t: "assistant", ...input };
}
export function makeSubEnd(input) {
    return { t: "sub_end", ...input };
}
export function makeApprovalFrame(input) {
    return { t: "approval/request", ...input };
}
export function makeQuestionFrame(input) {
    return { t: "question/request", ...input };
}
export function makeInteractionClosed(input) {
    return { t: "interaction/closed", ...input };
}
export function makeBindingRevoked(input) {
    return { t: "binding/revoked", ...input };
}
export function makeDeviceToolCall(input) {
    return { t: "req", method: "device/tool/call", ...input };
}
export function makeDeviceToolCancel(input) {
    return { t: "req", method: "device/tool/cancel", ...input };
}
export function makeRelayChallenge(input) {
    return { t: "relay/challenge", v: PROTOCOL_VERSION, ...input };
}
export function makeRelayHelloOk(input) {
    return { t: "relay/hello_ok", ...input };
}
export function makeUplinkHelloOk(input) {
    return { t: "uplink/hello_ok", ...input };
}
export function makeLinkOpen(input) {
    return { t: "link/open", ...input };
}
export function makeLinkClose(input) {
    return { t: "link/close", ...input };
}
export function makeLinkFrame(linkId, frame) {
    return { t: "link/frame", linkId, frame };
}
export function makeLinkRevalidateReq(input) {
    return { t: "link/revalidate", op: "req", ...input };
}
export function makeLinkRevalidateRes(input) {
    return { t: "link/revalidate", op: "res", ...input };
}

/**
 * Standalone `/bot/v1` wire protocol, identity/authorization contracts,
 * canonical signing/verification, handshake frames, RPC frames, push events,
 * and structured error codes.
 *
 * Cross-platform invariant: ZERO `node:*` imports (consumed directly by
 * React Native / Android in `apps/mobile` as well as Node in `packages/bot-runtime`
 * and `packages/gateway`). Ed25519 verification and SHA-256 hashing are injected
 * as pure callbacks, mirroring `platform-sign.ts`.
 */
import { b64urlDecode, base64Decode, utf8 } from "./util.js";
import { isTailnetHost } from "./tailnet.js";
import { PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_KEY_PREPUBLISH_MS, PLATFORM_KEYSET_LIFETIME_MS, PLATFORM_MAX_LIFETIME_MS, PLATFORM_MAX_REVOCATIONS, PLATFORM_REPLAY_RETENTION_MS, isPlatformBase64url, isPublicPlatformOrigin, platformExact, platformInteger, } from "./platform.js";
import { platformDataSnapshot, platformParseData } from "./platform-data.js";
import { checkPlatformTime, checkPlatformWindow, platformCanonicalJson, } from "./platform-sign.js";
// ---------------------------------------------------------------------------
// Protocol constants & defaults
// ---------------------------------------------------------------------------
export const BOT_PROTOCOL_VERSION = "bot/v1";
export const BOT_PROTOCOL_PATH = "/bot/v1";
export const BOT_SCHEMA_VERSION = 1;
export const BOT_CAP_CORE = "bot/v1/core";
export const BOT_CAP_SEARCH = "bot/v1/search";
export const BOT_CAP_BROWSER = "bot/v1/browser";
export const BOT_CAP_SCHEDULES = "bot/v1/schedules";
export const BOT_CAP_ATTACHMENTS = "bot/v1/attachments";
export const BOT_CAP_CONFIRMATIONS = "bot/v1/confirmations";
export const BOT_CAP_PERSONAL_SETTINGS = "bot/v1/personal-settings";
/**
 * Optional. When negotiated, the context may carry per-model reasoning efforts and the stored selection,
 * and `bot/model/set` accepts `reasoningEffort`. Without it neither field appears (older Apps validate the
 * context as an exact record).
 */
export const BOT_CAP_REASONING = "bot/v1/reasoning";
export const BOT_REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export const BOT_PERSONAL_MAX_NAME = 80;
export const BOT_PERSONAL_MAX_INSTRUCTIONS = 4_000;
export const BOT_PERSONAL_MAX_PER_ACCOUNT = 32;
export const BOT_PERSONAL_COMMAND_LIFETIME_MS = 120_000;
export const BOT_PERSONAL_SYNC_BATCH = 16;
export const BOT_PERSONAL_AVATAR_SHAPES = ["whale", "wave", "star", "moon", "leaf", "spark"];
export const BOT_PERSONAL_AVATAR_COLORS = ["slate", "blue", "teal", "amber", "rose", "violet"];
export const BOT_PERSONAL_DEFAULT_AVATAR = "whale:blue";
export function isBotPersonalAvatar(value) {
    if (typeof value !== "string")
        return false;
    return BOT_PERSONAL_AVATAR_SHAPES.some(shape => BOT_PERSONAL_AVATAR_COLORS.some(color => value === `${shape}:${color}`));
}
export const BOT_CAPABILITY_PACKS = ["core", "search", "browser", "media-openfilm"];
export const BOT_ALLOWED_ATTACHMENT_MIME_TYPES = [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "text/plain",
    "text/markdown",
    "text/csv",
    "application/json",
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];
export const BOT_DEFAULT_LIMITS = {
    maxFrameBytes: 256 * 1024,
    maxAttachmentBytes: 20 * 1024 * 1024,
    maxAttachmentChunkBytes: 48 * 1024,
    maxDeliverableChunkBytes: 48 * 1024,
    confirmationTtlMs: 5 * 60_000,
    attachmentStagingTtlMs: 30 * 60_000,
    maxUserSandboxBytes: 256 * 1024 * 1024,
    heartbeatIntervalMs: 15_000,
    idleTimeoutMs: 60_000,
};
export const BOT_MAX_BOTS_PER_NODE = 256;
export const BOT_MAX_GRANTS = 10_000;
export const BOT_MAX_SUBJECT_EPOCHS = 10_000;
export const BOT_MAX_REVOCATIONS = PLATFORM_MAX_REVOCATIONS;
export const BOT_MAX_MODELS_PER_BOT = 64;
// ---------------------------------------------------------------------------
// Deterministic scope key helpers
// ---------------------------------------------------------------------------
export function botAgentId(botId) {
    return `bot:${botId}`;
}
export function botResourceId(botId, accountId) {
    return `${botId}:${accountId}`;
}
export function botMainThreadId(botId, accountId) {
    return `main:${botId}:${accountId}`;
}
// ---------------------------------------------------------------------------
// Structured error codes
// ---------------------------------------------------------------------------
export const BOT_ERROR_DEFINITIONS = {
    "protocol/incompatible": { retryable: false, message: "bot protocol version or capability incompatible" },
    "protocol/bad-frame": { retryable: false, message: "malformed bot wire frame" },
    "protocol/unknown-method": { retryable: false, message: "unknown bot RPC method" },
    "protocol/args-invalid": { retryable: false, message: "invalid bot RPC arguments" },
    "protocol/not-authenticated": { retryable: false, message: "bot connection is not authenticated" },
    "transport/frame-too-large": { retryable: false, message: "frame exceeds maximum size limit" },
    "transport/idle-timeout": { retryable: true, message: "bot connection idle timeout" },
    "transport/rate-limited": { retryable: true, message: "bot request rate limited" },
    "transport/internal": { retryable: true, message: "bot transport internal error" },
    "auth/invalid": { retryable: false, message: "authentication proof or lease is invalid" },
    "auth/expired": { retryable: false, message: "lease, key, or challenge has expired" },
    "auth/replay": { retryable: false, message: "handshake challenge replay detected" },
    "auth/node-key-mismatch": { retryable: false, message: "node proof does not match attested nodePublicKey" },
    "auth/time-untrusted": { retryable: true, message: "trusted authority clock unavailable" },
    "permission/denied": { retryable: false, message: "bot authorization denied or revoked" },
    "personal/settings-conflict": { retryable: false, message: "personal bot instructions changed since they were loaded" },
    "authority/unavailable": { retryable: true, message: "fresh signed node policy unavailable" },
    "bot/keyset-upgrade-required": { retryable: true, message: "gateway bot keyset has not been initialized yet" },
    "bot/personal-limit": { retryable: false, message: "personal bot count limit reached" },
    "bot/personal-unavailable": { retryable: true, message: "personal bot template or node is currently unavailable" },
    "turn/busy": { retryable: true, message: "another turn is already active for this bot and user" },
    "turn/not-found": { retryable: false, message: "turn not found" },
    "turn/request-id-conflict": { retryable: false, message: "requestId already bound to different request content" },
    "turn/result-unknown": { retryable: false, message: "previous dispatched turn outcome is unknown; reconcile before retrying" },
    "turn/model-not-allowed": { retryable: false, message: "requested model is not in this bot's allowedModels" },
    "turn/quota-exceeded": { retryable: false, message: "daily turn or token budget exceeded" },
    "turn/cancelled": { retryable: false, message: "turn was cancelled" },
    "turn/failed": { retryable: false, message: "turn execution failed" },
    "confirm/not-found": { retryable: false, message: "confirmation card not found" },
    "confirm/expired": { retryable: false, message: "confirmation card has expired" },
    "confirm/already-consumed": { retryable: false, message: "confirmation card was already settled" },
    "confirm/mismatch": { retryable: false, message: "confirmation subject, turn, tool call, or argsDigest mismatch" },
    "confirm/closed": { retryable: false, message: "confirmation card is closed" },
    "schedule/not-found": { retryable: false, message: "schedule not found" },
    "schedule/invalid-params": { retryable: false, message: "invalid schedule timing or parameters" },
    "schedule/quota-exceeded": { retryable: false, message: "maximum active schedules reached for this bot" },
    "schedule/interval-too-short": { retryable: false, message: "schedule cadence violates minimum interval policy" },
    "schedule/forbidden": { retryable: false, message: "schedule does not belong to current user scope" },
    "attachment/not-found": { retryable: false, message: "attachment or upload session not found" },
    "attachment/expired": { retryable: false, message: "attachment staging upload expired" },
    "attachment/too-large": { retryable: false, message: "attachment exceeds maximum file size" },
    "attachment/quota-exceeded": { retryable: false, message: "user sandbox storage quota exceeded" },
    "attachment/mime-not-allowed": { retryable: false, message: "attachment MIME type is not allowed" },
    "attachment/invalid-chunk": { retryable: false, message: "attachment chunk sequence, encoding, or digest invalid" },
    "attachment/conflict": { retryable: false, message: "attachment uploadId is already in use" },
    "deliverable/not-found": { retryable: false, message: "deliverable not found" },
    "deliverable/forbidden": { retryable: false, message: "deliverable access denied" },
    "deliverable/invalid-range": { retryable: false, message: "deliverable read offset or length invalid" },
    "capability/unavailable": { retryable: false, message: "capability pack is not available on this runtime" },
    "capability/forbidden": { retryable: false, message: "capability is permanently forbidden on bot-runtime" },
    "search/quota-exceeded": { retryable: false, message: "daily search quota exceeded" },
    "search/timeout": { retryable: true, message: "search backend timed out" },
    "search/failed": { retryable: true, message: "search backend failed" },
    "internal/error": { retryable: false, message: "bot runtime internal error" },
};
export const BOT_ERROR_CODES = Object.keys(BOT_ERROR_DEFINITIONS);
export const BOT_HANDSHAKE_REJECT_CODES = [
    "protocol/incompatible",
    "auth/invalid",
    "auth/expired",
    "auth/replay",
    "auth/node-key-mismatch",
    "permission/denied",
    "authority/unavailable",
];
export class BotError extends Error {
    code;
    retryable;
    details;
    constructor(code, message, details) {
        const def = BOT_ERROR_DEFINITIONS[code];
        super(message ?? def.message);
        this.name = "BotError";
        this.code = code;
        this.retryable = def.retryable;
        this.details = details;
    }
    toWire() {
        return {
            code: this.code,
            message: this.message,
            retryable: this.retryable,
            ...(this.details !== undefined ? { details: this.details } : {}),
        };
    }
}
export function toBotWireError(error, fallbackCode = "internal/error") {
    if (error instanceof BotError)
        return error.toWire();
    if (error instanceof Error)
        return new BotError(fallbackCode, error.message).toWire();
    return new BotError(fallbackCode, String(error)).toWire();
}
// ---------------------------------------------------------------------------
// Identity, authorization & signed envelope types (separate from PlatformPurpose/Audience)
// ---------------------------------------------------------------------------
export const BOT_PURPOSES = [
    "bot-lease",
    "bot-policy",
    "bot-login-revocation",
    "bot-keyset",
    "node-proof",
    "app-proof",
];
export const BOT_RPC_METHODS = [
    "bot/turn/send",
    "bot/turn/cancel",
    "bot/turn/subscribe",
    "bot/history",
    "bot/confirm/respond",
    "bot/model/set",
    "bot/personal/settings/get",
    "bot/personal/settings/set",
    "bot/schedule/list",
    "bot/schedule/create",
    "bot/schedule/update",
    "bot/schedule/pause",
    "bot/schedule/delete",
    "bot/attachment/begin",
    "bot/attachment/chunk",
    "bot/attachment/commit",
    "bot/attachment/abort",
    "bot/deliverable/read",
];
/** Strict canonical JSON for signed Bot envelopes and offer digests (delegates to platformCanonicalJson). */
export function botCanonicalJson(value) {
    return platformCanonicalJson(value);
}
/**
 * Deterministic canonical JSON for arbitrary JSON values (e.g. tool call arguments,
 * turn request digests). Sorts object keys lexicographically, rejects cycles,
 * non-finite numbers, and lone UTF-16 surrogates.
 */
export function botValueCanonicalJson(value) {
    const active = new Set();
    let budget = 0;
    function encode(v, depth) {
        if (++budget > 262_144 || depth > 32)
            throw new TypeError("Invalid bot canonical value budget");
        if (v === null || typeof v === "boolean")
            return JSON.stringify(v);
        if (typeof v === "number") {
            if (!Number.isFinite(v))
                throw new TypeError("Non-finite number in canonical JSON");
            return JSON.stringify(Object.is(v, -0) ? 0 : v);
        }
        if (typeof v === "string") {
            for (let i = 0; i < v.length; i++) {
                const c = v.charCodeAt(i);
                if (c >= 0xd800 && c <= 0xdbff) {
                    const n = v.charCodeAt(++i);
                    if (!(n >= 0xdc00 && n <= 0xdfff))
                        throw new TypeError("Lone surrogate in canonical JSON");
                }
                else if (c >= 0xdc00 && c <= 0xdfff) {
                    throw new TypeError("Lone surrogate in canonical JSON");
                }
            }
            return JSON.stringify(v);
        }
        if (!v || typeof v !== "object" || active.has(v)) {
            throw new TypeError("Invalid bot canonical object");
        }
        active.add(v);
        let out;
        if (Array.isArray(v)) {
            if (Object.getPrototypeOf(v) !== Array.prototype || v.length > 10_000) {
                throw new TypeError("Invalid bot canonical array");
            }
            const parts = [];
            for (let i = 0; i < v.length; i++) {
                const d = Object.getOwnPropertyDescriptor(v, String(i));
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable) {
                    throw new TypeError("Invalid bot canonical array element");
                }
                parts.push(encode(d.value, depth + 1));
            }
            out = `[${parts.join(",")}]`;
        }
        else {
            const proto = Object.getPrototypeOf(v);
            if (proto !== Object.prototype && proto !== null) {
                throw new TypeError("Invalid bot canonical plain object");
            }
            const keys = Reflect.ownKeys(v);
            const stringKeys = [];
            for (const k of keys) {
                if (typeof k !== "string")
                    throw new TypeError("Symbol key in canonical JSON");
                const d = Object.getOwnPropertyDescriptor(v, k);
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable) {
                    throw new TypeError("Accessor property in canonical JSON");
                }
                if (d.value !== undefined)
                    stringKeys.push(k);
            }
            stringKeys.sort();
            out = `{${stringKeys
                .map(k => `${JSON.stringify(k)}:${encode(v[k], depth + 1)}`)
                .join(",")}}`;
        }
        active.delete(v);
        return out;
    }
    const result = encode(value, 0);
    if (utf8(result).length > 1_048_576)
        throw new TypeError("Bot canonical value too large");
    return result;
}
/** Domain-separated binding ID input tuple. Consumers hash UTF-8 bytes with SHA-256. */
export function botBindingIdInput(subject) {
    return JSON.stringify([
        "dsh-mobile/bot-binding/v1",
        subject.platformId,
        subject.platformOrigin,
        subject.nodeId,
        subject.botId,
        subject.accountId,
        subject.registrationId,
        subject.deviceId,
        subject.deviceKeyFingerprint,
    ]);
}
export function botBindingIdFromDigest(hex) {
    if (!/^[0-9a-f]{64}$/.test(hex))
        throw new TypeError("invalid bot binding digest");
    return `bb_${hex.slice(0, 32)}`;
}
export function computeBotBindingId(subject, sha256Hex) {
    return botBindingIdFromDigest(sha256Hex(utf8(botBindingIdInput(subject))));
}
export function computeBotOfferDigest(offer, sha256Hex) {
    return sha256Hex(utf8(botCanonicalJson(offer)));
}
export function botAuthEpochsEqual(a, b) {
    return (a.account === b.account &&
        a.node === b.node &&
        a.registration === b.registration &&
        a.botGrant === b.botGrant);
}
export function sameBotAudience(a, b) {
    return ((a.kind === "bot-node" && b.kind === "bot-node" && a.nodeId === b.nodeId) ||
        (a.kind === "device" && b.kind === "device" && a.deviceId === b.deviceId) ||
        (a.kind === "platform" && b.kind === "platform" && a.platformId === b.platformId));
}
// ---------------------------------------------------------------------------
// Pure JS/TS hostname & socketUrl validators (ZERO node:* imports)
// ---------------------------------------------------------------------------
const BLOCKED_PUBLIC_DNS_SUFFIXES = [
    ".localhost",
    ".local",
    ".internal",
    ".lan",
    ".home",
    ".arpa",
    ".ts.net",
    ".localdomain",
    ".corp",
    ".intranet",
    ".private",
];
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PUBLIC_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const IPV4_LITERAL_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
export function isBotPublicDnsHostname(hostname) {
    if (typeof hostname !== "string")
        return false;
    const lower = hostname.toLowerCase();
    if (!lower || lower.length > 253 || lower.startsWith(".") || lower.endsWith("."))
        return false;
    if (lower.includes(":") || lower.startsWith("[") || lower.endsWith("]"))
        return false;
    if (IPV4_LITERAL_RE.test(lower))
        return false;
    if (lower === "localhost" || BLOCKED_PUBLIC_DNS_SUFFIXES.some(suffix => lower.endsWith(suffix))) {
        return false;
    }
    const labels = lower.split(".");
    if (labels.length < 2)
        return false;
    if (!labels.every(label => DNS_LABEL_RE.test(label)))
        return false;
    const tld = labels[labels.length - 1];
    return PUBLIC_TLD_RE.test(tld);
}
/**
 * Strictly validates a `/bot/v1` WebSocket URL per ADR-1:
 * - `public-wss`: canonical `wss://<public-dns>[:port]/bot/v1` (rejects IPs, `.ts.net`,
 *   reserved suffixes, userinfo, query, fragment, non-canonical `:443`, wrong path).
 * - `tailnet-wss`: canonical `wss://<tailnet-host>[:port]/bot/v1` using `isTailnetHost`.
 */
export function parseBotSocketUrl(value, transport) {
    if (typeof value !== "string" || value.length === 0 || value.length > 512)
        return null;
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch {
        return null;
    }
    if (parsed.protocol !== "wss:")
        return null;
    if (parsed.username !== "" || parsed.password !== "")
        return null;
    if (parsed.search !== "" || parsed.hash !== "")
        return null;
    if (parsed.pathname !== BOT_PROTOCOL_PATH)
        return null;
    if (`${parsed.origin}${BOT_PROTOCOL_PATH}` !== value)
        return null;
    if (transport === "public-wss") {
        return isBotPublicDnsHostname(parsed.hostname) ? value : null;
    }
    if (transport === "tailnet-wss") {
        return isTailnetHost(parsed.hostname) ? value : null;
    }
    return null;
}
export function isValidBotSocketUrl(value, transport) {
    return parseBotSocketUrl(value, transport) !== null;
}
const isPlainRecord = (value) => {
    if (!value || typeof value !== "object")
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
};
const literal = (expected) => v => v === expected;
const oneOf = (values) => v => typeof v === "string" && values.includes(v);
const nullable = (check) => v => v === null || check(v);
const positiveInt = v => platformInteger(v) && v > 0;
const shortText = v => typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const prefixedId = (prefix) => v => typeof v === "string" && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
export const isBotNodeId = (v) => typeof v === "string" && /^bn_[0-9a-f]{32}$/.test(v);
export const isBotId = (v) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(v);
export const isBotBindingId = (v) => typeof v === "string" && /^bb_[0-9a-f]{32}$/.test(v);
const isAccountId = prefixedId("acc_");
const isRegistrationId = prefixedId("reg_");
const isLoginSessionId = prefixedId("ls_");
const isLeaseId = prefixedId("lease_");
const isOperationId = prefixedId("op_");
const isChallengeId = prefixedId("ch_");
const isDeviceId = v => typeof v === "string" && /^d_[0-9a-f]{32}$/.test(v);
const isSha256Hex = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isSpkiB64 = v => typeof v === "string" && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(v);
const isCapName = v => typeof v === "string" && /^[a-z][a-z0-9/-]{0,127}$/.test(v);
const isModelId = v => typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\p{Cc}\p{Cs}\s]/u.test(v);
const checkArray = (check, key, max = 10_000) => value => {
    if (!Array.isArray(value) ||
        Object.getPrototypeOf(value) !== Array.prototype ||
        value.length > max ||
        Reflect.ownKeys(value).length !== value.length + 1) {
        return false;
    }
    const seen = new Set();
    for (let i = 0; i < value.length; i++) {
        const d = Object.getOwnPropertyDescriptor(value, String(i));
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable || !check(d.value))
            return false;
        if (key) {
            const k = key(d.value);
            if (seen.has(k))
                return false;
            seen.add(k);
        }
    }
    return true;
};
const checkLifetime = (v, maxMs) => v.expiresAt > v.issuedAt && v.expiresAt - v.issuedAt <= maxMs;
const checkBotAuthEpoch = v => platformExact(v, {
    account: positiveInt,
    node: positiveInt,
    registration: positiveInt,
    botGrant: positiveInt,
});
const botSubjectFields = {
    nodeId: isBotNodeId,
    botId: isBotId,
    accountId: isAccountId,
    registrationId: isRegistrationId,
    deviceId: isDeviceId,
};
const checkBotSubject = v => platformExact(v, botSubjectFields);
const checkBotAudience = v => platformExact(v, { kind: literal("bot-node"), nodeId: isBotNodeId }) ||
    platformExact(v, { kind: literal("device"), deviceId: isDeviceId }) ||
    platformExact(v, { kind: literal("platform"), platformId: shortText });
const checkBotCapabilityPack = oneOf(BOT_CAPABILITY_PACKS);
const checkBotBinding = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        ...botSubjectFields,
        platformId: shortText,
        platformOrigin: isPublicPlatformOrigin,
        deviceKeyFingerprint: isSha256Hex,
        bindingId: isBotBindingId,
        transport: oneOf(["public-wss", "tailnet-wss"]),
        socketUrl: u => typeof u === "string" && u.length <= 512,
        tlsSpkiSha256B64: nullable(isSpkiB64),
        nodePublicKey: k => isPlatformBase64url(k, 32),
        nodeKeyFingerprint: isSha256Hex,
        definitionRevision: positiveInt,
        grantEpoch: positiveInt,
        leaseId: isLeaseId,
        expiresAt: positiveInt,
    })) {
        return false;
    }
    const b = v;
    if (!isValidBotSocketUrl(b.socketUrl, b.transport))
        return false;
    if (b.transport === "public-wss" && b.tlsSpkiSha256B64 !== null)
        return false;
    if (b.transport === "tailnet-wss" && b.tlsSpkiSha256B64 === null)
        return false;
    return true;
};
const checkBotLease = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        ...botSubjectFields,
        leaseId: isLeaseId,
        loginSessionId: isLoginSessionId,
        deviceKeyFingerprint: isSha256Hex,
        authEpoch: checkBotAuthEpoch,
        policyRevision: positiveInt,
        issuedAt: platformInteger,
        expiresAt: platformInteger,
        loginAbsoluteExpiresAt: platformInteger,
    })) {
        return false;
    }
    const l = v;
    return checkLifetime(l, PLATFORM_MAX_LIFETIME_MS) && l.expiresAt <= l.loginAbsoluteExpiresAt;
};
const checkBotGrantEntry = v => platformExact(v, {
    botId: isBotId,
    accountId: isAccountId,
    role: oneOf(["manager", "user"]),
    status: oneOf(["enabled", "disabled", "revoked"]),
    grantEpoch: positiveInt,
});
const checkBotDefinitionPolicyEntry = v => platformExact(v, {
    botId: isBotId,
    status: oneOf(["enabled", "disabled"]),
    definitionRevision: positiveInt,
    allowedModels: checkArray(isModelId, m => m, BOT_MAX_MODELS_PER_BOT),
    ...(isPlainRecord(v) && Object.hasOwn(v, "capabilityPacks")
        ? { capabilityPacks: checkArray(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length) }
        : {}),
});
const checkBotSubjectEpochEntry = v => platformExact(v, {
    ...botSubjectFields,
    devicePublicKey: k => isPlatformBase64url(k, 32),
    deviceKeyFingerprint: isSha256Hex,
    authEpoch: checkBotAuthEpoch,
    accountStatus: oneOf(["active", "disabled"]),
    registrationStatus: oneOf(["enabled", "disabled", "revoked"]),
    registrationApproval: oneOf(["pending", "approved", "rejected"]),
});
const checkBotLoginRevocation = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        accountId: isAccountId,
        loginSessionId: isLoginSessionId,
        operationId: isOperationId,
        revokedAt: platformInteger,
        maxIssuedLeaseExpiresAt: platformInteger,
        retainUntil: platformInteger,
    })) {
        return false;
    }
    const r = v;
    return r.retainUntil >= Math.max(r.maxIssuedLeaseExpiresAt, r.revokedAt) + PLATFORM_REPLAY_RETENTION_MS;
};
const botSubjectKey = (s) => [s.nodeId, s.botId, s.accountId, s.registrationId, s.deviceId].join(":");
const checkBotNodePolicySnapshot = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        policyRevision: positiveInt,
        nodeEpoch: positiveInt,
        nodeStatus: oneOf(["enabled", "disabled", "revoked"]),
        nodeApproval: oneOf(["pending", "approved", "rejected"]),
        issuedAt: platformInteger,
        expiresAt: platformInteger,
        bots: checkArray(checkBotDefinitionPolicyEntry, b => b.botId, BOT_MAX_BOTS_PER_NODE),
        grants: checkArray(checkBotGrantEntry, g => `${g.botId}:${g.accountId}`, BOT_MAX_GRANTS),
        subjectEpochs: checkArray(checkBotSubjectEpochEntry, botSubjectKey, BOT_MAX_SUBJECT_EPOCHS),
        revokedLoginSessions: checkArray(checkBotLoginRevocation, r => r.loginSessionId, BOT_MAX_REVOCATIONS),
    })) {
        return false;
    }
    const p = v;
    return (checkLifetime(p, PLATFORM_MAX_LIFETIME_MS) &&
        p.subjectEpochs.every(s => s.nodeId === p.nodeId && s.authEpoch.node === p.nodeEpoch) &&
        p.revokedLoginSessions.every(r => r.nodeId === p.nodeId));
};
const checkBotHandshakeChallenge = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        challengeId: isChallengeId,
        nonce: n => isPlatformBase64url(n, 32),
        purpose: literal("bot-handshake"),
        issuer: isBotNodeId,
        audience: checkBotAudience,
        subject: checkBotSubject,
        origin: isPublicPlatformOrigin,
        path: literal(BOT_PROTOCOL_PATH),
        offerDigest: isSha256Hex,
        connectionNonce: n => isPlatformBase64url(n, 32),
        loginSessionId: isLoginSessionId,
        leaseId: isLeaseId,
        bindingId: isBotBindingId,
        issuedAt: platformInteger,
        expiresAt: platformInteger,
    })) {
        return false;
    }
    const ch = v;
    return checkLifetime(ch, PLATFORM_CHALLENGE_LIFETIME_MS) && ch.subject.nodeId === ch.issuer;
};
const checkBotProof = v => platformExact(v, {
    schemaVersion: literal(1),
    challenge: checkBotHandshakeChallenge,
    keyFingerprint: isSha256Hex,
});
const checkBotKey = v => {
    if (!platformExact(v, {
        kid: shortText,
        algorithm: literal("Ed25519"),
        publicKey: k => isPlatformBase64url(k, 32),
        purposes: checkArray(oneOf(BOT_PURPOSES), p => p, BOT_PURPOSES.length),
        notBefore: platformInteger,
        expiresAt: platformInteger,
    })) {
        return false;
    }
    const k = v;
    return k.expiresAt > k.notBefore && k.purposes.length > 0;
};
const checkBotKeyset = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        issuer: shortText,
        version: positiveInt,
        issuedAt: platformInteger,
        expiresAt: platformInteger,
        keys: checkArray(checkBotKey, k => k.kid, 64),
    })) {
        return false;
    }
    const ks = v;
    return checkLifetime(ks, PLATFORM_KEYSET_LIFETIME_MS) && ks.keys.length > 0;
};
const botSignedPayloadChecks = {
    "bot-lease": checkBotLease,
    "bot-policy": checkBotNodePolicySnapshot,
    "bot-login-revocation": checkBotLoginRevocation,
    "bot-keyset": checkBotKeyset,
    "node-proof": checkBotProof,
    "app-proof": checkBotProof,
};
function checkBotSignedScope(v) {
    switch (v.purpose) {
        case "bot-lease":
        case "bot-policy":
        case "bot-login-revocation":
            return v.audience.kind === "bot-node" && v.audience.nodeId === v.payload.nodeId;
        case "bot-keyset":
            return (v.audience.kind === "platform" &&
                v.audience.platformId === v.issuer &&
                v.payload.issuer === v.issuer);
        case "node-proof":
            return (isBotNodeId(v.issuer) &&
                v.audience.kind === "device" &&
                sameBotAudience(v.audience, v.payload.challenge.audience) &&
                v.payload.challenge.subject.nodeId === v.issuer &&
                v.payload.challenge.subject.deviceId === v.audience.deviceId);
        case "app-proof":
            return (isDeviceId(v.issuer) &&
                v.audience.kind === "bot-node" &&
                sameBotAudience(v.audience, v.payload.challenge.audience) &&
                v.payload.challenge.subject.deviceId === v.issuer &&
                v.payload.challenge.subject.nodeId === v.audience.nodeId);
    }
}
const checkBotSigned = v => platformExact(v, {
    schemaVersion: literal(1),
    purpose: oneOf(BOT_PURPOSES),
    issuer: shortText,
    audience: checkBotAudience,
    kid: shortText,
    payload: p => isPlainRecord(v) &&
        typeof v.purpose === "string" &&
        Object.hasOwn(botSignedPayloadChecks, v.purpose) &&
        botSignedPayloadChecks[v.purpose](p),
    signature: s => isPlatformBase64url(s, 64),
}) && checkBotSignedScope(v);
export const parseBotBinding = (v) => platformParseData(v, checkBotBinding);
export const parseBotLease = (v) => platformParseData(v, checkBotLease);
export const parseBotLoginRevocation = (v) => platformParseData(v, checkBotLoginRevocation);
export const parseBotNodePolicySnapshot = (v) => platformParseData(v, checkBotNodePolicySnapshot);
export const parseBotHandshakeChallenge = (v) => platformParseData(v, checkBotHandshakeChallenge);
export const parseBotProof = (v) => platformParseData(v, checkBotProof);
export const parseBotKeyset = (v) => platformParseData(v, checkBotKeyset);
export const parseBotSigned = (v) => platformParseData(v, checkBotSigned);
// ---------------------------------------------------------------------------
// Signing bytes & verification (callback-injected verify + sha256Hex)
// ---------------------------------------------------------------------------
/** Canonical UTF-8 signing bytes: UTF8(botCanonicalJson(envelope without signature)). */
export function botSigningBytes(value) {
    const snapshot = platformDataSnapshot(value);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
        throw new TypeError("Invalid bot signing envelope");
    }
    const parsed = parseBotSigned(Object.hasOwn(snapshot, "signature") ? snapshot : { ...snapshot, signature: "A".repeat(86) });
    if (!parsed)
        throw new TypeError("Invalid bot signing envelope");
    const { signature: _ignored, ...unsigned } = parsed;
    return utf8(botCanonicalJson(unsigned));
}
export function botSignedLifetime(signed) {
    if (signed.purpose === "node-proof" || signed.purpose === "app-proof") {
        return signed.payload.challenge;
    }
    if (signed.purpose === "bot-login-revocation") {
        return { issuedAt: signed.payload.revokedAt, expiresAt: signed.payload.retainUntil };
    }
    return signed.payload;
}
export function verifyBotSigned(value, context) {
    try {
        const signed = parseBotSigned(value);
        const keyset = parseBotKeyset(context.keyset);
        if (!signed || !keyset)
            return { ok: false, error: "auth/invalid" };
        if (signed.purpose !== context.purpose)
            return { ok: false, error: "auth/invalid" };
        if (signed.issuer !== context.issuer || keyset.issuer !== context.issuer) {
            return { ok: false, error: "auth/invalid" };
        }
        if (!sameBotAudience(signed.audience, context.audience)) {
            return { ok: false, error: "auth/invalid" };
        }
        const clockCheck = checkPlatformTime(context.time);
        if (!clockCheck.ok)
            return { ok: false, error: "authority/unavailable" };
        const ksWindow = checkPlatformWindow(keyset.issuedAt, keyset.expiresAt, context.time);
        if (!ksWindow.ok) {
            return {
                ok: false,
                error: ksWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
            };
        }
        const key = keyset.keys.find(k => k.kid === signed.kid);
        if (!key || key.algorithm !== "Ed25519" || !key.purposes.includes(signed.purpose)) {
            return { ok: false, error: "auth/invalid" };
        }
        if (context.time.now < key.notBefore || context.time.now >= key.expiresAt) {
            return { ok: false, error: "auth/expired" };
        }
        const lifetime = botSignedLifetime(signed);
        if (key.notBefore > lifetime.issuedAt ||
            (signed.purpose !== "bot-keyset" &&
                (key.expiresAt < lifetime.expiresAt || keyset.expiresAt < lifetime.expiresAt))) {
            return { ok: false, error: "auth/expired" };
        }
        const payloadWindow = checkPlatformWindow(lifetime.issuedAt, lifetime.expiresAt, context.time);
        if (!payloadWindow.ok) {
            return {
                ok: false,
                error: payloadWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
            };
        }
        if (signed.purpose === "bot-lease" &&
            context.time.now >= signed.payload.loginAbsoluteExpiresAt) {
            return { ok: false, error: "auth/expired" };
        }
        if (!context.verify(b64urlDecode(key.publicKey), botSigningBytes(signed), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/invalid" };
        }
        return { ok: true, value: signed };
    }
    catch {
        return { ok: false, error: "auth/invalid" };
    }
}
/**
 * Verifies a node's `bot/challenge` (`node-proof`) strictly against the Gateway-attested
 * `BotBinding.nodePublicKey` and `nodeKeyFingerprint`, binding the channel to `offerDigest`
 * and `connectionNonce`.
 */
export function verifyBotNodeProof(value, context) {
    const binding = parseBotBinding(context.binding);
    if (!binding)
        return { ok: false, error: "auth/invalid" };
    const rawNodePub = b64urlDecode(binding.nodePublicKey);
    if (context.sha256Hex(rawNodePub) !== binding.nodeKeyFingerprint) {
        return { ok: false, error: "auth/node-key-mismatch" };
    }
    const signed = parseBotSigned(value);
    if (!signed || signed.purpose !== "node-proof") {
        return { ok: false, error: "auth/invalid" };
    }
    if (signed.issuer !== binding.nodeId ||
        !sameBotAudience(signed.audience, { kind: "device", deviceId: binding.deviceId })) {
        return { ok: false, error: "auth/invalid" };
    }
    if (signed.kid !== binding.nodeKeyFingerprint ||
        signed.payload.keyFingerprint !== binding.nodeKeyFingerprint) {
        return { ok: false, error: "auth/node-key-mismatch" };
    }
    try {
        if (!context.verify(rawNodePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/node-key-mismatch" };
        }
    }
    catch {
        return { ok: false, error: "auth/node-key-mismatch" };
    }
    const ch = signed.payload.challenge;
    const chWindow = checkPlatformWindow(ch.issuedAt, ch.expiresAt, context.time);
    if (!chWindow.ok) {
        return {
            ok: false,
            error: chWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
        };
    }
    const expectedOfferDigest = computeBotOfferDigest(context.offer, context.sha256Hex);
    if (ch.purpose !== "bot-handshake" ||
        ch.issuer !== binding.nodeId ||
        !sameBotAudience(ch.audience, { kind: "device", deviceId: binding.deviceId }) ||
        ch.origin !== binding.platformOrigin ||
        ch.path !== BOT_PROTOCOL_PATH ||
        ch.offerDigest !== expectedOfferDigest ||
        ch.connectionNonce !== context.offer.connectionNonce ||
        ch.leaseId !== binding.leaseId ||
        ch.bindingId !== binding.bindingId ||
        ch.subject.nodeId !== binding.nodeId ||
        ch.subject.botId !== binding.botId ||
        ch.subject.accountId !== binding.accountId ||
        ch.subject.registrationId !== binding.registrationId ||
        ch.subject.deviceId !== binding.deviceId) {
        return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed };
}
/**
 * Verifies the App's `bot/hello` (`app-proof`) strictly against the policy-attested
 * device public key and expected handshake challenge, rejecting replays.
 */
export function verifyBotAppProof(value, context) {
    const challenge = parseBotHandshakeChallenge(context.expectedChallenge);
    if (!challenge || !isPlatformBase64url(context.devicePublicKey, 32) || !isSha256Hex(context.deviceKeyFingerprint)) {
        return { ok: false, error: "auth/invalid" };
    }
    const rawDevicePub = b64urlDecode(context.devicePublicKey);
    if (context.sha256Hex(rawDevicePub) !== context.deviceKeyFingerprint) {
        return { ok: false, error: "auth/invalid" };
    }
    if (context.isChallengeConsumed(challenge.challengeId)) {
        return { ok: false, error: "auth/replay" };
    }
    const signed = parseBotSigned(value);
    if (!signed || signed.purpose !== "app-proof") {
        return { ok: false, error: "auth/invalid" };
    }
    if (context.isChallengeConsumed(signed.payload.challenge.challengeId)) {
        return { ok: false, error: "auth/replay" };
    }
    const chWindow = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, context.time);
    if (!chWindow.ok) {
        return {
            ok: false,
            error: chWindow.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
        };
    }
    if (signed.issuer !== challenge.subject.deviceId ||
        !sameBotAudience(signed.audience, { kind: "bot-node", nodeId: challenge.subject.nodeId }) ||
        signed.kid !== context.deviceKeyFingerprint ||
        signed.payload.keyFingerprint !== context.deviceKeyFingerprint ||
        botCanonicalJson(signed.payload.challenge) !== botCanonicalJson(challenge)) {
        return { ok: false, error: "auth/invalid" };
    }
    try {
        if (!context.verify(rawDevicePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/invalid" };
        }
    }
    catch {
        return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed };
}
// ---------------------------------------------------------------------------
// Accessor-safe general JSON snapshot for business wire frames & BotContextV1
// ---------------------------------------------------------------------------
function botDataSnapshot(value) {
    const active = new Set();
    let budget = 0;
    function copy(v, depth) {
        if (++budget > 262_144 || depth > 32)
            throw new TypeError("Invalid bot data budget");
        if (v === null || typeof v === "boolean" || typeof v === "string")
            return v;
        if (typeof v === "number") {
            if (!Number.isFinite(v) || Object.is(v, -0))
                throw new TypeError("Invalid bot number");
            return v;
        }
        if (!v || typeof v !== "object" || active.has(v))
            throw new TypeError("Invalid bot data");
        const proto = Object.getPrototypeOf(v);
        const keys = Reflect.ownKeys(v);
        active.add(v);
        let result;
        if (Array.isArray(v)) {
            const length = Object.getOwnPropertyDescriptor(v, "length");
            if (proto !== Array.prototype ||
                !length ||
                !Object.hasOwn(length, "value") ||
                !Number.isSafeInteger(length.value) ||
                length.value < 0 ||
                length.value > 10_000 ||
                keys.length !== length.value + 1) {
                throw new TypeError("Invalid bot array");
            }
            const items = [];
            for (let i = 0; i < length.value; i++) {
                const d = Object.getOwnPropertyDescriptor(v, String(i));
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable)
                    throw new TypeError("Invalid bot array element");
                items.push(copy(d.value, depth + 1));
            }
            result = items;
        }
        else {
            if (proto !== Object.prototype && proto !== null)
                throw new TypeError("Invalid bot record");
            const data = {};
            for (const key of keys) {
                if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") {
                    throw new TypeError("Invalid bot object key");
                }
                const d = Object.getOwnPropertyDescriptor(v, key);
                if (!d || !Object.hasOwn(d, "value") || !d.enumerable)
                    throw new TypeError("Invalid bot property descriptor");
                data[key] = copy(d.value, depth + 1);
            }
            result = data;
        }
        active.delete(v);
        return result;
    }
    return copy(value, 0);
}
// ---------------------------------------------------------------------------
// BotContextV1 & handshake frame parsers
// ---------------------------------------------------------------------------
const isNonEmptyString = (v, max = 1024) => typeof v === "string" && v.length > 0 && v.length <= max;
const checkBotLimits = v => platformExact(v, {
    maxFrameBytes: positiveInt,
    maxAttachmentBytes: positiveInt,
    maxAttachmentChunkBytes: positiveInt,
    maxDeliverableChunkBytes: positiveInt,
    confirmationTtlMs: positiveInt,
});
const checkBotActiveTurnSnapshot = v => platformExact(v, {
    turnId: x => isNonEmptyString(x, 128),
    requestId: x => isNonEmptyString(x, 128),
    threadId: x => isNonEmptyString(x, 256),
    status: oneOf(["running", "awaiting_confirmation"]),
    model: isModelId,
    startedAt: platformInteger,
    lastSeq: platformInteger,
});
const checkBotPendingConfirmation = v => platformExact(v, {
    confirmId: x => isNonEmptyString(x, 128),
    turnId: x => isNonEmptyString(x, 128),
    toolCallId: x => isNonEmptyString(x, 128),
    toolName: x => isNonEmptyString(x, 128),
    title: x => isNonEmptyString(x, 256),
    summary: x => typeof x === "string" && x.length <= 2048,
    argsDigest: isSha256Hex,
    argsPreview: x => isPlainRecord(x),
    createdAt: platformInteger,
    expiresAt: platformInteger,
});
const isBotReasoningEffort = v => typeof v === "string" && BOT_REASONING_EFFORTS.includes(v);
const checkBotModelEfforts = v => {
    if (!isPlainRecord(v))
        return false;
    const keys = Object.keys(v);
    return keys.length <= BOT_MAX_MODELS_PER_BOT && keys.every(key => {
        const efforts = v[key];
        return isModelId(key) && checkArray(isBotReasoningEffort, e => e, BOT_REASONING_EFFORTS.length)(efforts)
            && efforts.length > 0;
    });
};
/** The reasoning fields are optional keys; everything else stays an exact record. */
const checkBotContextV1 = v => {
    if (!isPlainRecord(v))
        return false;
    const { modelEfforts, selectedReasoningEffort, ...rest } = v;
    if (modelEfforts !== undefined && !checkBotModelEfforts(modelEfforts))
        return false;
    if (selectedReasoningEffort !== undefined && !nullable(isBotReasoningEffort)(selectedReasoningEffort))
        return false;
    // A selection only makes sense next to the per-model map that defines it.
    if (selectedReasoningEffort !== undefined && selectedReasoningEffort !== null) {
        const model = rest.selectedModel;
        const allowed = typeof model === "string" ? modelEfforts?.[model] : undefined;
        if (allowed === undefined || !allowed.includes(selectedReasoningEffort))
            return false;
    }
    return checkBotContextBase(rest);
};
const checkBotContextBase = v => platformExact(v, {
    schemaVersion: literal(1),
    protocolVersion: literal(BOT_PROTOCOL_VERSION),
    nodeId: isBotNodeId,
    botId: isBotId,
    accountId: isAccountId,
    registrationId: isRegistrationId,
    deviceId: isDeviceId,
    leaseId: isLeaseId,
    bindingId: isBotBindingId,
    threadId: x => isNonEmptyString(x, 256),
    negotiatedCaps: checkArray(isCapName, c => c, 128),
    limits: checkBotLimits,
    authEpoch: checkBotAuthEpoch,
    policyRevision: positiveInt,
    leaseExpiresAt: positiveInt,
    policyExpiresAt: positiveInt,
    selectedModel: nullable(isModelId),
    modelCatalog: checkArray(isModelId, m => m, BOT_MAX_MODELS_PER_BOT),
    capabilityPacks: checkArray(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length),
    activeTurn: nullable(checkBotActiveTurnSnapshot),
    pendingConfirmations: checkArray(checkBotPendingConfirmation, c => c.confirmId, 64),
});
export function parseBotContextV1(value) {
    try {
        const snap = botDataSnapshot(value);
        return checkBotContextV1(snap) ? snap : null;
    }
    catch {
        return null;
    }
}
export function parseBotHandshakeFrame(value) {
    let snap;
    try {
        snap = botDataSnapshot(value);
    }
    catch {
        return null;
    }
    if (!isPlainRecord(snap))
        return null;
    switch (snap.t) {
        case "bot/offer": {
            if (!platformExact(snap, {
                t: literal("bot/offer"),
                schemaVersion: literal(1),
                caps: checkArray(isCapName, c => c, 128),
                binding: checkBotBinding,
                connectionNonce: n => isPlatformBase64url(n, 32),
                lease: l => checkBotSigned(l) && l.purpose === "bot-lease",
            })) {
                return null;
            }
            return snap;
        }
        case "bot/challenge": {
            if (!platformExact(snap, {
                t: literal("bot/challenge"),
                proof: p => checkBotSigned(p) && p.purpose === "node-proof",
            })) {
                return null;
            }
            return snap;
        }
        case "bot/hello": {
            if (!platformExact(snap, {
                t: literal("bot/hello"),
                proof: p => checkBotSigned(p) && p.purpose === "app-proof",
            })) {
                return null;
            }
            return snap;
        }
        case "bot/accepted": {
            if (!platformExact(snap, {
                t: literal("bot/accepted"),
                context: checkBotContextV1,
            })) {
                return null;
            }
            return snap;
        }
        case "bot/rejected": {
            if (!platformExact(snap, {
                t: literal("bot/rejected"),
                code: oneOf(BOT_HANDSHAKE_REJECT_CODES),
                ...(Object.hasOwn(snap, "message")
                    ? { message: (m) => typeof m === "string" && m.length <= 512 }
                    : {}),
            })) {
                return null;
            }
            return snap;
        }
        default:
            return null;
    }
}
// ---------------------------------------------------------------------------
// Business RPC argument parsers & wire frame codecs
// ---------------------------------------------------------------------------
const ID_TOKEN_RE = /^[A-Za-z0-9._:-]{1,128}$/;
function checkOptionalKeys(obj, allowed) {
    return Object.keys(obj).every(k => allowed.includes(k));
}
function isCanonicalStandardBase64(text) {
    if (typeof text !== "string" || text.length === 0 || text.length % 4 !== 0)
        return false;
    try {
        base64Decode(text);
        return true;
    }
    catch {
        return false;
    }
}
const checkBotAttachmentRef = v => platformExact(v, {
    attachmentId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
    fileName: x => isNonEmptyString(x, 256) && !/[\\/\u0000-\u001f\u007f]/.test(x),
    mimeType: x => typeof x === "string" && BOT_ALLOWED_ATTACHMENT_MIME_TYPES.includes(x),
    bytes: x => positiveInt(x) && x <= BOT_DEFAULT_LIMITS.maxAttachmentBytes,
    sha256: isSha256Hex,
});
export function isBotRpcMethod(method) {
    return typeof method === "string" && BOT_RPC_METHODS.includes(method);
}
export function parseBotRpcArgs(method, rawArgs) {
    let args;
    try {
        args = botDataSnapshot(rawArgs);
    }
    catch {
        throw new BotError("protocol/args-invalid", `invalid args snapshot for ${method}`);
    }
    if (!isPlainRecord(args)) {
        throw new BotError("protocol/args-invalid", `${method} args must be a plain object`);
    }
    switch (method) {
        case "bot/turn/send": {
            if (!checkOptionalKeys(args, ["requestId", "text", "threadId", "attachments", "modelOverride"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/send");
            }
            if (typeof args.requestId !== "string" || !ID_TOKEN_RE.test(args.requestId)) {
                throw new BotError("protocol/args-invalid", "invalid requestId");
            }
            if (typeof args.text !== "string" || args.text.length > 64_000) {
                throw new BotError("protocol/args-invalid", "invalid text");
            }
            if (args.threadId !== undefined && (!isNonEmptyString(args.threadId, 256))) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.attachments !== undefined &&
                !checkArray(checkBotAttachmentRef, a => a.attachmentId, 16)(args.attachments)) {
                throw new BotError("protocol/args-invalid", "invalid attachments");
            }
            if (args.text.trim().length === 0 && (!args.attachments || args.attachments.length === 0)) {
                throw new BotError("protocol/args-invalid", "turn requires non-empty text or attachments");
            }
            if (args.modelOverride !== undefined && !isModelId(args.modelOverride)) {
                throw new BotError("protocol/args-invalid", "invalid modelOverride");
            }
            return args;
        }
        case "bot/turn/cancel": {
            if (!checkOptionalKeys(args, ["turnId", "threadId", "reason"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/cancel");
            }
            if (typeof args.turnId !== "string" || !ID_TOKEN_RE.test(args.turnId)) {
                throw new BotError("protocol/args-invalid", "invalid turnId");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.reason !== undefined && (typeof args.reason !== "string" || args.reason.length > 256)) {
                throw new BotError("protocol/args-invalid", "invalid reason");
            }
            return args;
        }
        case "bot/turn/subscribe": {
            if (!checkOptionalKeys(args, ["threadId", "turnId", "afterSeq"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/turn/subscribe");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.turnId !== undefined && (typeof args.turnId !== "string" || !ID_TOKEN_RE.test(args.turnId))) {
                throw new BotError("protocol/args-invalid", "invalid turnId");
            }
            if (args.afterSeq !== undefined && !platformInteger(args.afterSeq)) {
                throw new BotError("protocol/args-invalid", "invalid afterSeq");
            }
            return args;
        }
        case "bot/history": {
            if (!checkOptionalKeys(args, ["threadId", "cursor", "limit"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/history");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            if (args.cursor !== undefined && !isNonEmptyString(args.cursor, 256)) {
                throw new BotError("protocol/args-invalid", "invalid cursor");
            }
            if (args.limit !== undefined && (!positiveInt(args.limit) || args.limit > 200)) {
                throw new BotError("protocol/args-invalid", "invalid limit");
            }
            return args;
        }
        case "bot/confirm/respond": {
            if (!checkOptionalKeys(args, ["confirmId", "turnId", "toolCallId", "argsDigest", "decision"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/confirm/respond");
            }
            if (typeof args.confirmId !== "string" ||
                !ID_TOKEN_RE.test(args.confirmId) ||
                typeof args.turnId !== "string" ||
                !ID_TOKEN_RE.test(args.turnId) ||
                typeof args.toolCallId !== "string" ||
                !ID_TOKEN_RE.test(args.toolCallId) ||
                !isSha256Hex(args.argsDigest)) {
                throw new BotError("protocol/args-invalid", "invalid confirmation identifiers");
            }
            if (!isPlainRecord(args.decision) || typeof args.decision.approved !== "boolean") {
                throw new BotError("protocol/args-invalid", "invalid confirmation decision");
            }
            if (args.decision.approved) {
                if (!checkOptionalKeys(args.decision, ["approved"])) {
                    throw new BotError("protocol/args-invalid", "unexpected field in approved decision");
                }
            }
            else {
                if (!checkOptionalKeys(args.decision, ["approved", "reason"]) ||
                    (args.decision.reason !== undefined &&
                        (typeof args.decision.reason !== "string" || args.decision.reason.length > 512))) {
                    throw new BotError("protocol/args-invalid", "invalid declined decision");
                }
            }
            return args;
        }
        case "bot/model/set": {
            if (!checkOptionalKeys(args, ["model", "reasoningEffort"]) || !isModelId(args.model)) {
                throw new BotError("protocol/args-invalid", "invalid model");
            }
            if (args.reasoningEffort !== undefined && !isBotReasoningEffort(args.reasoningEffort)) {
                throw new BotError("protocol/args-invalid", "invalid reasoningEffort");
            }
            return args;
        }
        case "bot/personal/settings/get": {
            if (!platformExact(args, {})) {
                throw new BotError("protocol/args-invalid", "invalid personal Bot settings query");
            }
            return args;
        }
        case "bot/personal/settings/set": {
            if (!platformExact(args, { expectedRevision: positiveInt, instructions: checkBotPersonalInstructions })) {
                throw new BotError("protocol/args-invalid", "invalid personal Bot settings");
            }
            return args;
        }
        case "bot/schedule/list": {
            if (!checkOptionalKeys(args, ["threadId"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/list");
            }
            if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
                throw new BotError("protocol/args-invalid", "invalid threadId");
            }
            return args;
        }
        case "bot/schedule/create": {
            if (!checkOptionalKeys(args, ["name", "prompt", "cron", "runAt", "endAt", "timezone", "status"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/create");
            }
            if (!isNonEmptyString(args.prompt, 8_000)) {
                throw new BotError("protocol/args-invalid", "invalid schedule prompt");
            }
            if (args.name !== undefined && !isNonEmptyString(args.name, 128)) {
                throw new BotError("protocol/args-invalid", "invalid schedule name");
            }
            const hasCron = args.cron !== undefined;
            const hasRunAt = args.runAt !== undefined;
            if (hasCron === hasRunAt) {
                throw new BotError("protocol/args-invalid", "schedule requires exactly one of cron or runAt");
            }
            if (hasCron && !isNonEmptyString(args.cron, 128)) {
                throw new BotError("protocol/args-invalid", "invalid cron expression");
            }
            if (hasRunAt && !positiveInt(args.runAt)) {
                throw new BotError("protocol/args-invalid", "invalid runAt");
            }
            if (args.endAt !== undefined && (!hasCron || !positiveInt(args.endAt))) {
                throw new BotError("protocol/args-invalid", "invalid endAt");
            }
            if (args.timezone !== undefined && !isNonEmptyString(args.timezone, 100)) {
                throw new BotError("protocol/args-invalid", "invalid timezone");
            }
            if (args.status !== undefined && args.status !== "active" && args.status !== "paused") {
                throw new BotError("protocol/args-invalid", "invalid schedule status");
            }
            return args;
        }
        case "bot/schedule/update": {
            if (!checkOptionalKeys(args, [
                "scheduleId",
                "name",
                "prompt",
                "cron",
                "runAt",
                "endAt",
                "timezone",
                "status",
            ])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/update");
            }
            if (typeof args.scheduleId !== "string" || !ID_TOKEN_RE.test(args.scheduleId)) {
                throw new BotError("protocol/args-invalid", "invalid scheduleId");
            }
            if (args.name !== undefined && !isNonEmptyString(args.name, 128)) {
                throw new BotError("protocol/args-invalid", "invalid schedule name");
            }
            if (args.prompt !== undefined && !isNonEmptyString(args.prompt, 8_000)) {
                throw new BotError("protocol/args-invalid", "invalid schedule prompt");
            }
            if (args.cron !== undefined && !isNonEmptyString(args.cron, 128)) {
                throw new BotError("protocol/args-invalid", "invalid cron");
            }
            if (args.runAt !== undefined && !positiveInt(args.runAt)) {
                throw new BotError("protocol/args-invalid", "invalid runAt");
            }
            if (args.endAt !== undefined && args.endAt !== null && !positiveInt(args.endAt)) {
                throw new BotError("protocol/args-invalid", "invalid endAt");
            }
            if (args.timezone !== undefined && !isNonEmptyString(args.timezone, 100)) {
                throw new BotError("protocol/args-invalid", "invalid timezone");
            }
            if (args.status !== undefined && args.status !== "active" && args.status !== "paused") {
                throw new BotError("protocol/args-invalid", "invalid status");
            }
            return args;
        }
        case "bot/schedule/pause":
        case "bot/schedule/delete": {
            if (!checkOptionalKeys(args, ["scheduleId"])) {
                throw new BotError("protocol/args-invalid", `unexpected field in ${method}`);
            }
            if (typeof args.scheduleId !== "string" || !ID_TOKEN_RE.test(args.scheduleId)) {
                throw new BotError("protocol/args-invalid", "invalid scheduleId");
            }
            return args;
        }
        case "bot/attachment/begin": {
            if (!checkOptionalKeys(args, ["uploadId", "fileName", "mimeType", "totalBytes", "sha256"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/begin");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            if (!isNonEmptyString(args.fileName, 256) ||
                /[\\/\u0000-\u001f\u007f]/.test(args.fileName)) {
                throw new BotError("protocol/args-invalid", "invalid fileName");
            }
            if (!isNonEmptyString(args.mimeType, 160)) {
                throw new BotError("protocol/args-invalid", "invalid mimeType");
            }
            if (!positiveInt(args.totalBytes)) {
                throw new BotError("protocol/args-invalid", "invalid totalBytes");
            }
            if (args.sha256 !== undefined && !isSha256Hex(args.sha256)) {
                throw new BotError("protocol/args-invalid", "invalid sha256");
            }
            return args;
        }
        case "bot/attachment/chunk": {
            if (!checkOptionalKeys(args, ["uploadId", "seq", "data"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/chunk");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            if (!platformInteger(args.seq)) {
                throw new BotError("protocol/args-invalid", "invalid chunk seq");
            }
            if (typeof args.data !== "string" || !isCanonicalStandardBase64(args.data)) {
                throw new BotError("protocol/args-invalid", "invalid base64 chunk data");
            }
            return args;
        }
        case "bot/attachment/commit": {
            if (!checkOptionalKeys(args, ["uploadId", "sha256"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/commit");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            if (args.sha256 !== undefined && !isSha256Hex(args.sha256)) {
                throw new BotError("protocol/args-invalid", "invalid sha256");
            }
            return args;
        }
        case "bot/attachment/abort": {
            if (!checkOptionalKeys(args, ["uploadId"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/abort");
            }
            if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
                throw new BotError("protocol/args-invalid", "invalid uploadId");
            }
            return args;
        }
        case "bot/deliverable/read": {
            if (!checkOptionalKeys(args, ["deliverableId", "offset", "length"])) {
                throw new BotError("protocol/args-invalid", "unexpected field in bot/deliverable/read");
            }
            if (typeof args.deliverableId !== "string" || !ID_TOKEN_RE.test(args.deliverableId)) {
                throw new BotError("protocol/args-invalid", "invalid deliverableId");
            }
            if (args.offset !== undefined && !platformInteger(args.offset)) {
                throw new BotError("protocol/args-invalid", "invalid offset");
            }
            if (args.length !== undefined &&
                (!positiveInt(args.length) || args.length > BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes)) {
                throw new BotError("protocol/args-invalid", "invalid length");
            }
            return args;
        }
    }
}
export function encodeBotFrame(frame) {
    return JSON.stringify(frame);
}
/**
 * Parses and validates one inbound client frame on `/bot/v1`.
 * Throws `BotError` with `transport/frame-too-large`, `protocol/bad-frame`,
 * `protocol/unknown-method`, or `protocol/args-invalid`.
 */
export function parseBotClientFrame(rawText, maxBytes = BOT_DEFAULT_LIMITS.maxFrameBytes) {
    if (utf8(rawText).length > maxBytes) {
        throw new BotError("transport/frame-too-large");
    }
    let decoded;
    try {
        decoded = JSON.parse(rawText);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame is not valid JSON");
    }
    let snap;
    try {
        snap = botDataSnapshot(decoded);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame contains invalid values");
    }
    if (!isPlainRecord(snap) || typeof snap.t !== "string") {
        throw new BotError("protocol/bad-frame", "frame must be an object with string field t");
    }
    switch (snap.t) {
        case "bot/offer":
        case "bot/hello": {
            const hs = parseBotHandshakeFrame(snap);
            if (!hs || (hs.t !== "bot/offer" && hs.t !== "bot/hello")) {
                throw new BotError("protocol/bad-frame", `invalid ${snap.t} frame`);
            }
            return hs;
        }
        case "req": {
            if (!checkOptionalKeys(snap, ["t", "id", "method", "args"])) {
                throw new BotError("protocol/bad-frame", "unexpected field in req frame");
            }
            if (typeof snap.id !== "string" || !ID_TOKEN_RE.test(snap.id)) {
                throw new BotError("protocol/bad-frame", "invalid req id");
            }
            if (!isBotRpcMethod(snap.method)) {
                throw new BotError("protocol/unknown-method", `unknown bot method: ${String(snap.method)}`);
            }
            const args = parseBotRpcArgs(snap.method, snap.args);
            return { t: "req", id: snap.id, method: snap.method, args };
        }
        case "ping": {
            if (!platformExact(snap, { t: literal("ping"), at: platformInteger })) {
                throw new BotError("protocol/bad-frame", "invalid ping frame");
            }
            return snap;
        }
        case "bye": {
            if (!checkOptionalKeys(snap, ["t", "code", "reason"]) ||
                !platformInteger(snap.code) ||
                (snap.reason !== undefined && (typeof snap.reason !== "string" || snap.reason.length > 512))) {
                throw new BotError("protocol/bad-frame", "invalid bye frame");
            }
            return snap;
        }
        default:
            throw new BotError("protocol/bad-frame", `unsupported client frame type: ${snap.t}`);
    }
}
const checkBotWireError = v => isPlainRecord(v) &&
    checkOptionalKeys(v, ["code", "message", "retryable", "details"]) &&
    typeof v.code === "string" &&
    Object.hasOwn(BOT_ERROR_DEFINITIONS, v.code) &&
    typeof v.message === "string" &&
    typeof v.retryable === "boolean" &&
    (v.details === undefined || isPlainRecord(v.details));
const checkBotTurnUsage = v => platformExact(v, {
    inputTokens: platformInteger,
    outputTokens: platformInteger,
    totalTokens: platformInteger,
});
const checkBotDeliverableSummary = v => platformExact(v, {
    deliverableId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
    fileName: x => isNonEmptyString(x, 256),
    mimeType: x => isNonEmptyString(x, 160),
    bytes: platformInteger,
    sha256: isSha256Hex,
    createdAt: platformInteger,
});
/**
 * Parses and validates one outbound server frame on `/bot/v1`.
 */
export function parseBotServerFrame(rawText, maxBytes = BOT_DEFAULT_LIMITS.maxFrameBytes) {
    if (utf8(rawText).length > maxBytes) {
        throw new BotError("transport/frame-too-large");
    }
    let decoded;
    try {
        decoded = JSON.parse(rawText);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame is not valid JSON");
    }
    let snap;
    try {
        snap = botDataSnapshot(decoded);
    }
    catch {
        throw new BotError("protocol/bad-frame", "frame contains invalid values");
    }
    if (!isPlainRecord(snap) || typeof snap.t !== "string") {
        throw new BotError("protocol/bad-frame", "frame must be an object with string field t");
    }
    switch (snap.t) {
        case "bot/challenge":
        case "bot/accepted":
        case "bot/rejected": {
            const hs = parseBotHandshakeFrame(snap);
            if (!hs || (hs.t !== "bot/challenge" && hs.t !== "bot/accepted" && hs.t !== "bot/rejected")) {
                throw new BotError("protocol/bad-frame", `invalid ${snap.t} frame`);
            }
            return hs;
        }
        case "res": {
            if (typeof snap.id !== "string" || !ID_TOKEN_RE.test(snap.id) || typeof snap.ok !== "boolean") {
                throw new BotError("protocol/bad-frame", "invalid res frame");
            }
            if (snap.ok) {
                if (!checkOptionalKeys(snap, ["t", "id", "ok", "value"])) {
                    throw new BotError("protocol/bad-frame", "unexpected field in ok res frame");
                }
                return snap;
            }
            if (!checkOptionalKeys(snap, ["t", "id", "ok", "error"]) || !checkBotWireError(snap.error)) {
                throw new BotError("protocol/bad-frame", "invalid error res frame");
            }
            return snap;
        }
        case "pong": {
            if (!platformExact(snap, { t: literal("pong"), at: platformInteger })) {
                throw new BotError("protocol/bad-frame", "invalid pong frame");
            }
            return snap;
        }
        case "bye": {
            if (!checkOptionalKeys(snap, ["t", "code", "reason"]) ||
                !platformInteger(snap.code) ||
                (snap.reason !== undefined && typeof snap.reason !== "string")) {
                throw new BotError("protocol/bad-frame", "invalid bye frame");
            }
            return snap;
        }
        case "error": {
            if (!platformExact(snap, { t: literal("error"), error: checkBotWireError })) {
                throw new BotError("protocol/bad-frame", "invalid error frame");
            }
            return snap;
        }
        case "bot/turn/started": {
            if (!platformExact(snap, {
                t: literal("bot/turn/started"),
                turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                requestId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                threadId: x => isNonEmptyString(x, 256),
                seq: positiveInt,
                model: isModelId,
                startedAt: platformInteger,
            })) {
                throw new BotError("protocol/bad-frame", "invalid bot/turn/started frame");
            }
            return snap;
        }
        case "bot/turn/delta": {
            if (!platformExact(snap, {
                t: literal("bot/turn/delta"),
                turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                threadId: x => isNonEmptyString(x, 256),
                seq: positiveInt,
                kind: oneOf(["text", "reasoning"]),
                delta: x => typeof x === "string",
                at: platformInteger,
            })) {
                throw new BotError("protocol/bad-frame", "invalid bot/turn/delta frame");
            }
            return snap;
        }
        case "bot/tool/progress": {
            if (!checkOptionalKeys(snap, [
                "t",
                "turnId",
                "threadId",
                "seq",
                "toolCallId",
                "toolName",
                "phase",
                "summary",
                "deliverableIds",
                "at",
            ]) ||
                typeof snap.turnId !== "string" ||
                !ID_TOKEN_RE.test(snap.turnId) ||
                !isNonEmptyString(snap.threadId, 256) ||
                !positiveInt(snap.seq) ||
                typeof snap.toolCallId !== "string" ||
                !ID_TOKEN_RE.test(snap.toolCallId) ||
                !isNonEmptyString(snap.toolName, 128) ||
                !oneOf(["started", "progress", "completed", "failed", "awaiting_confirmation"])(snap.phase) ||
                (snap.summary !== undefined && typeof snap.summary !== "string") ||
                (snap.deliverableIds !== undefined &&
                    !checkArray(x => typeof x === "string" && ID_TOKEN_RE.test(x), id => id, 64)(snap.deliverableIds)) ||
                !platformInteger(snap.at)) {
                throw new BotError("protocol/bad-frame", "invalid bot/tool/progress frame");
            }
            return snap;
        }
        case "bot/confirm/request": {
            if (!platformExact(snap, {
                t: literal("bot/confirm/request"),
                turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
                threadId: x => isNonEmptyString(x, 256),
                seq: positiveInt,
                confirmation: checkBotPendingConfirmation,
            })) {
                throw new BotError("protocol/bad-frame", "invalid bot/confirm/request frame");
            }
            return snap;
        }
        case "bot/confirm/closed": {
            if (!checkOptionalKeys(snap, ["t", "confirmId", "turnId", "threadId", "seq", "reason", "at"]) ||
                typeof snap.confirmId !== "string" ||
                !ID_TOKEN_RE.test(snap.confirmId) ||
                typeof snap.turnId !== "string" ||
                !ID_TOKEN_RE.test(snap.turnId) ||
                !isNonEmptyString(snap.threadId, 256) ||
                (snap.seq !== undefined && !positiveInt(snap.seq)) ||
                !oneOf(["approved", "declined", "expired", "cancelled", "revoked", "turn_ended"])(snap.reason) ||
                !platformInteger(snap.at)) {
                throw new BotError("protocol/bad-frame", "invalid bot/confirm/closed frame");
            }
            return snap;
        }
        case "bot/turn/terminal": {
            if (!checkOptionalKeys(snap, [
                "t",
                "turnId",
                "requestId",
                "threadId",
                "seq",
                "status",
                "text",
                "usage",
                "deliverables",
                "error",
                "finishedAt",
            ]) ||
                typeof snap.turnId !== "string" ||
                !ID_TOKEN_RE.test(snap.turnId) ||
                typeof snap.requestId !== "string" ||
                !ID_TOKEN_RE.test(snap.requestId) ||
                !isNonEmptyString(snap.threadId, 256) ||
                !positiveInt(snap.seq) ||
                !oneOf(["completed", "cancelled", "failed", "incomplete", "unknown"])(snap.status) ||
                (snap.text !== undefined && typeof snap.text !== "string") ||
                (snap.usage !== undefined && !checkBotTurnUsage(snap.usage)) ||
                (snap.deliverables !== undefined &&
                    !checkArray(checkBotDeliverableSummary, d => d.deliverableId, 64)(snap.deliverables)) ||
                (snap.error !== undefined && !checkBotWireError(snap.error)) ||
                !platformInteger(snap.finishedAt)) {
                throw new BotError("protocol/bad-frame", "invalid bot/turn/terminal frame");
            }
            return snap;
        }
        case "bot/access/revoked": {
            if (!checkOptionalKeys(snap, ["t", "nodeId", "botId", "accountId", "reason", "authEpoch", "at"]) ||
                !isBotNodeId(snap.nodeId) ||
                !isBotId(snap.botId) ||
                !isAccountId(snap.accountId) ||
                !oneOf([
                    "grant_revoked",
                    "grant_disabled",
                    "account_disabled",
                    "registration_revoked",
                    "login_revoked",
                    "node_revoked",
                    "epoch_mismatch",
                    "lease_expired",
                    "policy_expired",
                    "time_untrusted",
                ])(snap.reason) ||
                (snap.authEpoch !== undefined && !checkBotAuthEpoch(snap.authEpoch)) ||
                !platformInteger(snap.at)) {
                throw new BotError("protocol/bad-frame", "invalid bot/access/revoked frame");
            }
            return snap;
        }
        default:
            throw new BotError("protocol/bad-frame", `unsupported server frame type: ${snap.t}`);
    }
}
export { PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_LIFETIME_MS };
// ---------------------------------------------------------------------------
// M3 Gateway HTTP Control-Plane, Trust Rotation, App Directory & Bot Push Contracts
// ---------------------------------------------------------------------------
export const PLATFORM_BOT_TRUST_KEYS_PATH = "/api/v1/trust/bot-keys";
export const PLATFORM_BOT_NODE_CHALLENGES_PATH = "/api/v1/bot-nodes/challenges";
export const PLATFORM_BOT_NODE_REGISTER_PATH = "/api/v1/bot-nodes/register";
export const PLATFORM_BOT_NODE_REPORT_PATH = "/api/v1/bot-nodes/report";
export const PLATFORM_BOT_NODE_CONTROL_PATH = "/api/v1/bot-nodes/control";
export const PLATFORM_BOT_NODE_CONTROL_ACKS_PATH = "/api/v1/bot-nodes/control-acks";
export const PLATFORM_BOT_NODE_PUSH_EVENTS_PATH = "/api/v1/bot-nodes/push/events";
export const PLATFORM_APP_BOTS_PATH = "/api/v1/app/bots";
export const PLATFORM_APP_PERSONAL_BOTS_PATH = "/api/v1/app/bots/personal";
export const PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH = "/api/v1/app/bots/personal/operations";
export const PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH = "/api/v1/bot-nodes/personal/sync";
export const PLATFORM_BOT_CONNECT_PATH = "/api/v1/bot-connect";
export const PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH = "/api/v1/app/bot-push/preferences";
export const PLATFORM_APP_BOT_PUSH_STATUS_PATH = "/api/v1/app/bot-push/status";
export const PLATFORM_APP_BOT_PUSH_RESOLVE_PATH = "/api/v1/app/bot-push/resolve";
export const BOT_KEYSET_UPGRADE_REQUIRED_CODE = "bot/keyset-upgrade-required";
export const BOT_MIN_APP_VERSION = "0.7.0";
export const BOT_NODE_PRESENCE_MS = 60_000;
export const BOT_CONTROL_MAX_WAIT_MS = 25_000;
export const BOT_PUSH_EVENT_LIFETIME_MS = 600_000;
export const BOT_NODE_PROOF_HEADER = "x-bot-node-proof";
export const BOT_NODE_IDENTITY_HEADER = "x-bot-node-identity";
export const BOT_NODE_POLL_HEADER = "x-bot-node-poll";
export function parseBotTrustState(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            keyset: k => checkBotKeyset(k),
            keyHistory: h => Array.isArray(h) && h.length > 0 && h.length <= 10_000,
        })) {
            return false;
        }
        const state = v;
        const seen = new Set();
        for (const entry of state.keyHistory) {
            if (!platformExact(entry, {
                kid: shortText,
                publicKey: x => isPlatformBase64url(x, 32),
                purposes: checkArray(oneOf(BOT_PURPOSES), p => p, BOT_PURPOSES.length),
                notBefore: platformInteger,
                expiresAt: platformInteger,
                maxSignedExpiresAt: platformInteger,
            }) ||
                entry.expiresAt <= entry.notBefore ||
                entry.purposes.length === 0 ||
                seen.has(entry.kid)) {
                return false;
            }
            seen.add(entry.kid);
        }
        return state.keyset.keys.every(key => state.keyHistory.some(h => h.kid === key.kid &&
            h.publicKey === key.publicKey &&
            botCanonicalJson(h.purposes) === botCanonicalJson(key.purposes) &&
            h.notBefore === key.notBefore &&
            h.expiresAt === key.expiresAt));
    });
}
export function bootstrapBotTrust(value) {
    const keyset = parseBotKeyset(value);
    if (!keyset)
        return null;
    return {
        keyset,
        keyHistory: keyset.keys.map(({ kid, publicKey, purposes, notBefore, expiresAt }) => ({
            kid,
            publicKey,
            purposes: [...purposes],
            notBefore,
            expiresAt,
            maxSignedExpiresAt: 0,
        })),
    };
}
export function recordBotSignedLifetime(state, verifiedOrIssued) {
    const checked = parseBotTrustState(state);
    const signed = parseBotSigned(verifiedOrIssued);
    if (!checked || !signed)
        return null;
    const key = checked.keyHistory.find(k => k.kid === signed.kid);
    if (!key || signed.issuer !== checked.keyset.issuer || !key.purposes.includes(signed.purpose))
        return null;
    const end = botSignedLifetime(signed).expiresAt;
    return {
        keyset: checked.keyset,
        keyHistory: checked.keyHistory.map(k => ({
            ...k,
            purposes: [...k.purposes],
            maxSignedExpiresAt: k.kid === signed.kid ? Math.max(k.maxSignedExpiresAt, end) : k.maxSignedExpiresAt,
        })),
    };
}
export function canIssueBotLease(key, keyset, issuedAt) {
    const trusted = parseBotKeyset(keyset);
    if (!trusted)
        return false;
    const member = trusted.keys.find(k => k.kid === key.kid);
    if (!member || botCanonicalJson(member) !== botCanonicalJson(key))
        return false;
    const expiresAt = issuedAt + PLATFORM_MAX_LIFETIME_MS;
    return (platformInteger(issuedAt) &&
        Number.isSafeInteger(expiresAt) &&
        member.purposes.includes("bot-lease") &&
        issuedAt >= member.notBefore &&
        issuedAt >= trusted.issuedAt &&
        member.expiresAt >= expiresAt &&
        trusted.expiresAt >= expiresAt);
}
export function rotateBotKeyset(state, signed, context) {
    const checked = parseBotTrustState(state);
    if (!checked)
        return { ok: false, error: "auth/invalid" };
    const verified = verifyBotSigned(signed, { ...context, purpose: "bot-keyset", keyset: checked.keyset });
    if (!verified.ok)
        return verified;
    const next = verified.value.payload;
    if (next.version <= checked.keyset.version || next.issuedAt < checked.keyset.issuedAt) {
        return { ok: false, error: "auth/invalid" };
    }
    if (checked.keyHistory.some(k => k.maxSignedExpiresAt > context.time.now && k.maxSignedExpiresAt > next.expiresAt)) {
        return { ok: false, error: "auth/invalid" };
    }
    const history = new Map();
    const identity = (k) => botCanonicalJson({ publicKey: k.publicKey, purposes: k.purposes });
    for (const k of checked.keyHistory) {
        history.set(k.kid, { ...k, purposes: [...k.purposes] });
    }
    for (const old of checked.keyset.keys) {
        const replacement = next.keys.find(k => k.kid === old.kid);
        if (replacement && (replacement.notBefore !== old.notBefore || replacement.expiresAt < old.expiresAt)) {
            return { ok: false, error: "auth/invalid" };
        }
        if (!replacement) {
            const retireAt = Math.max(old.expiresAt, history.get(old.kid).maxSignedExpiresAt) + PLATFORM_REPLAY_RETENTION_MS;
            if (!Number.isSafeInteger(retireAt) || context.time.now < retireAt) {
                return { ok: false, error: "auth/invalid" };
            }
        }
    }
    for (const k of next.keys) {
        const prior = history.get(k.kid);
        if (prior && (identity(prior) !== identity(k) || prior.notBefore !== k.notBefore || k.expiresAt < prior.expiresAt)) {
            return { ok: false, error: "auth/invalid" };
        }
        if (!prior &&
            (!Number.isSafeInteger(next.issuedAt + PLATFORM_KEY_PREPUBLISH_MS) ||
                k.notBefore < next.issuedAt + PLATFORM_KEY_PREPUBLISH_MS)) {
            return { ok: false, error: "auth/invalid" };
        }
        history.set(k.kid, {
            kid: k.kid,
            publicKey: k.publicKey,
            purposes: [...k.purposes],
            notBefore: k.notBefore,
            expiresAt: k.expiresAt,
            maxSignedExpiresAt: prior?.maxSignedExpiresAt ?? 0,
        });
    }
    const updated = recordBotSignedLifetime({ keyset: next, keyHistory: [...history.values()] }, verified.value);
    return updated ? { ok: true, value: updated } : { ok: false, error: "auth/invalid" };
}
// ---------------------------------------------------------------------------
// Bot node HTTP challenge & proof (independent of DSH PlatformChallenge)
// ---------------------------------------------------------------------------
export const BOT_NODE_PROOF_PURPOSES = [
    "bot-node-register",
    "bot-node-control",
    "bot-node-control-ack",
    "bot-node-push",
];
const isBotNodePath = p => typeof p === "string" && /^\/api\/v1\/bot-nodes\/[A-Za-z0-9/_-]+$/.test(p) && !p.includes("//");
const checkPlatformOnlyAudience = v => platformExact(v, { kind: literal("platform"), platformId: shortText });
const checkBotNodeChallengeRequest = v => platformExact(v, {
    path: isBotNodePath,
    bodyDigest: isSha256Hex,
    nodeId: isBotNodeId,
    publicKey: nullable(k => isPlatformBase64url(k, 32)),
});
const checkBotNodeHttpChallenge = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        challengeId: isChallengeId,
        nonce: n => isPlatformBase64url(n, 32),
        purpose: oneOf(BOT_NODE_PROOF_PURPOSES),
        issuer: isBotNodeId,
        audience: checkPlatformOnlyAudience,
        origin: isPublicPlatformOrigin,
        method: oneOf(["POST", "GET"]),
        path: isBotNodePath,
        bodyDigest: isSha256Hex,
        issuedAt: platformInteger,
        expiresAt: platformInteger,
    })) {
        return false;
    }
    return checkLifetime(v, PLATFORM_CHALLENGE_LIFETIME_MS);
};
const checkBotNodeHttpProofPayload = v => platformExact(v, {
    schemaVersion: literal(1),
    challenge: checkBotNodeHttpChallenge,
    keyFingerprint: isSha256Hex,
});
const checkBotNodeHttpSignedProof = v => {
    if (!platformExact(v, {
        schemaVersion: literal(1),
        purpose: literal("bot-node-http-proof"),
        issuer: isBotNodeId,
        audience: checkPlatformOnlyAudience,
        kid: isSha256Hex,
        payload: checkBotNodeHttpProofPayload,
        signature: s => isPlatformBase64url(s, 64),
    })) {
        return false;
    }
    const s = v;
    return (s.issuer === s.payload.challenge.issuer &&
        s.kid === s.payload.keyFingerprint &&
        sameBotAudience(s.audience, s.payload.challenge.audience));
};
export const parseBotNodeChallengeRequest = (v) => platformParseData(v, checkBotNodeChallengeRequest);
export const parseBotNodeHttpChallenge = (v) => platformParseData(v, checkBotNodeHttpChallenge);
export const parseBotNodeHttpSignedProof = (v) => platformParseData(v, checkBotNodeHttpSignedProof);
export function botNodeHttpProofSigningBytes(value) {
    const snapshot = platformDataSnapshot(value);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
        throw new TypeError("Invalid bot node HTTP proof envelope");
    }
    const parsed = parseBotNodeHttpSignedProof(Object.hasOwn(snapshot, "signature") ? snapshot : { ...snapshot, signature: "A".repeat(86) });
    if (!parsed)
        throw new TypeError("Invalid bot node HTTP proof envelope");
    const { signature: _ignored, ...unsigned } = parsed;
    return utf8(botCanonicalJson(unsigned));
}
export function verifyBotNodeHttpProof(value, context) {
    const challenge = parseBotNodeHttpChallenge(context.expectedChallenge);
    if (!challenge || !isPlatformBase64url(context.publicKey, 32) || !isSha256Hex(context.keyFingerprint)) {
        return { ok: false, error: "auth/invalid" };
    }
    const signed = parseBotNodeHttpSignedProof(value);
    if (!signed)
        return { ok: false, error: "auth/invalid" };
    if (signed.issuer !== context.nodeId ||
        signed.kid !== context.keyFingerprint ||
        signed.payload.keyFingerprint !== context.keyFingerprint ||
        botCanonicalJson(signed.payload.challenge) !== botCanonicalJson(challenge)) {
        return { ok: false, error: "auth/invalid" };
    }
    const win = checkPlatformWindow(challenge.issuedAt, challenge.expiresAt, context.time);
    if (!win.ok) {
        return {
            ok: false,
            error: win.error === "auth/time-untrusted" ? "authority/unavailable" : "auth/expired",
        };
    }
    try {
        if (!context.verify(b64urlDecode(context.publicKey), botNodeHttpProofSigningBytes(signed), b64urlDecode(signed.signature))) {
            return { ok: false, error: "auth/invalid" };
        }
    }
    catch {
        return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed };
}
// ---------------------------------------------------------------------------
// Bot node registration, catalog report, control long-poll & ACK
// ---------------------------------------------------------------------------
const safeDescription = v => typeof v === "string" && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const safeDisplayName = v => shortText(v) && v.trim() === v && [...v].length <= BOT_PERSONAL_MAX_NAME;
const safeAvatar = v => shortText(v) && v.length <= 256;
const safeVersionText = v => shortText(v) && v.trim() === v && v.length <= 64;
const checkBotDescriptor = v => platformExact(v, {
    botId: isBotId,
    displayName: safeDisplayName,
    description: safeDescription,
    avatar: nullable(safeAvatar),
    status: oneOf(["enabled", "disabled"]),
    definitionRevision: positiveInt,
    allowedModels: checkArray(isModelId, m => m, BOT_MAX_MODELS_PER_BOT),
    capabilityPacks: checkArray(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length),
}) &&
    v.allowedModels.length > 0 &&
    v.capabilityPacks.includes("core");
export const parseBotDescriptor = (v) => platformParseData(v, checkBotDescriptor);
const checkBotNodeEndpointFields = (transport, endpoint, spki) => {
    if (!isValidBotSocketUrl(endpoint, transport))
        return false;
    if (transport === "public-wss" && spki !== null)
        return false;
    if (transport === "tailnet-wss" && spki === null)
        return false;
    return true;
};
export function parseBotNodeRegisterRequest(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            nodeId: isBotNodeId,
            publicKey: k => isPlatformBase64url(k, 32),
            displayName: safeDisplayName,
            transport: oneOf(["public-wss", "tailnet-wss"]),
            endpoint: shortText,
            tlsSpkiSha256B64: nullable(isSpkiB64),
            runtimeVersion: safeVersionText,
        })) {
            return false;
        }
        const r = v;
        return checkBotNodeEndpointFields(r.transport, r.endpoint, r.tlsSpkiSha256B64);
    });
}
export function parseBotNodeRegisterResponse(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            schemaVersion: literal(1),
            nodeId: isBotNodeId,
            publicKey: k => isPlatformBase64url(k, 32),
            keyFingerprint: isSha256Hex,
            displayName: safeDisplayName,
            transport: oneOf(["public-wss", "tailnet-wss"]),
            endpoint: shortText,
            tlsSpkiSha256B64: nullable(isSpkiB64),
            approval: oneOf(["pending", "approved", "rejected"]),
            status: oneOf(["enabled", "disabled", "revoked"]),
            nodeEpoch: positiveInt,
            desiredRevision: platformInteger,
            appliedRevision: platformInteger,
            runtimeVersion: safeVersionText,
            createdAt: platformInteger,
            updatedAt: platformInteger,
        })) {
            return false;
        }
        const r = v;
        return checkBotNodeEndpointFields(r.transport, r.endpoint, r.tlsSpkiSha256B64);
    });
}
export function parseBotNodeReportRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        reportRevision: positiveInt,
        bots: checkArray(checkBotDescriptor, b => b.botId, BOT_MAX_BOTS_PER_NODE),
    }));
}
export function parseBotNodeReportResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        reportRevision: positiveInt,
        acceptedCount: platformInteger,
        reportedAt: platformInteger,
    }));
}
export function parseBotNodeControlPollRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        afterCursor: platformInteger,
        reconcileOperationIds: checkArray(isOperationId, id => id, 16),
        waitMs: x => platformInteger(x) && x <= BOT_CONTROL_MAX_WAIT_MS,
    }));
}
export const BOT_NODE_CONTROL_ACK_STATUSES = ["applied", "failed", "unknown"];
const checkBotControlAckErrorCode = v => typeof v === "string" && v.length > 0 && v.length <= 128 && /^[a-z][a-z0-9/_-]+$/.test(v);
const checkBotNodeControlAckRequest = v => {
    if (!platformExact(v, {
        operationId: isOperationId,
        status: oneOf(BOT_NODE_CONTROL_ACK_STATUSES),
        resultRevision: nullable(positiveInt),
        controlCursor: positiveInt,
        error: nullable(checkBotControlAckErrorCode),
        resultDigest: isSha256Hex,
    })) {
        return false;
    }
    const a = v;
    return (a.status === "applied") === (a.resultRevision !== null) && (a.status === "failed") === (a.error !== null);
};
export const parseBotNodeControlAckRequest = (value) => platformParseData(value, checkBotNodeControlAckRequest);
export function botNodeControlAckDigestBytes(nodeId, desiredRevision, result) {
    return utf8(botCanonicalJson({
        nodeId,
        desiredRevision,
        operationId: result.operationId,
        status: result.status,
        resultRevision: result.resultRevision,
        controlCursor: result.controlCursor,
        error: result.error,
    }));
}
const checkBotNodeControlDelivery = v => platformExact(v, {
    cursor: positiveInt,
    operationId: isOperationId,
    kind: oneOf(["policy", "login-revocation", "operation"]),
    desiredRevision: platformInteger,
    baseAppliedRevision: platformInteger,
    snapshot: nullable(s => checkBotSigned(s) && s.purpose === "bot-policy"),
    revocation: nullable(r => checkBotSigned(r) && r.purpose === "bot-login-revocation"),
});
const checkBotNodeControlReconciliation = v => platformExact(v, {
    delivery: checkBotNodeControlDelivery,
    ack: checkBotNodeControlAckRequest,
});
export const parseBotNodeControlDelivery = (value) => platformParseData(value, checkBotNodeControlDelivery);
export function parseBotNodeControlPollResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        nodeId: isBotNodeId,
        desiredRevision: platformInteger,
        appliedRevision: platformInteger,
        controlCursor: platformInteger,
        restrictionPendingRevision: nullable(positiveInt),
        deliveries: checkArray(checkBotNodeControlDelivery, d => String(d.cursor), 16),
        reconciliation: checkArray(checkBotNodeControlReconciliation, r => r.delivery.operationId, 16),
    }));
}
// ---------------------------------------------------------------------------
// App-side Bot directory & /api/v1/bot-connect contracts
// ---------------------------------------------------------------------------
export const BOT_NODE_PRESENCE_STATES = ["online", "offline", "unknown"];
export const BOT_PERSONAL_STATES = ["preparing", "ready", "failed", "disabled", "deleting", "deleted"];
const checkBotPersonalInstructions = value => typeof value === "string" && value.length <= BOT_PERSONAL_MAX_INSTRUCTIONS &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(value);
const personalAppearanceFields = { displayName: safeDisplayName, avatar: isBotPersonalAvatar };
const personalTargetFields = { nodeId: isBotNodeId, botId: isBotId, expectedRevision: positiveInt };
const checkBotPersonalItem = value => platformExact(value, {
    nodeId: isBotNodeId, botId: isBotId, revision: positiveInt, operationId: isOperationId,
    state: oneOf(BOT_PERSONAL_STATES), ...personalAppearanceFields,
});
export const parseBotPersonalItem = (value) => platformParseData(value, checkBotPersonalItem);
export const parseBotPersonalAppDirectory = (value) => platformParseData(value, item => platformExact(item, {
    schemaVersion: literal(1),
    creation: nullable(config => platformExact(config, {
        limit: count => positiveInt(count) && Number(count) <= BOT_PERSONAL_MAX_PER_ACCOUNT,
        used: platformInteger,
        available: flag => typeof flag === "boolean",
    })),
    bots: checkArray(checkBotPersonalItem, ({ nodeId, botId }) => `${nodeId}:${botId}`, 256),
}));
export const parseBotPersonalMutation = (value) => platformParseData(value, item => {
    if (!isPlainRecord(item))
        return false;
    const operationId = isOperationId;
    switch (item.type) {
        case "create": return platformExact(item, { type: literal("create"), operationId, ...personalAppearanceFields });
        case "update": return platformExact(item, { type: literal("update"), operationId, ...personalTargetFields, ...personalAppearanceFields });
        case "delete": return platformExact(item, { type: literal("delete"), operationId, ...personalTargetFields });
        default: return false;
    }
});
export const parseBotPersonalSettings = (value) => platformParseData(value, item => platformExact(item, {
    revision: positiveInt, instructions: checkBotPersonalInstructions,
}));
export function botPersonalCommandSigningBytes(payload) {
    return utf8(`dshmobile-bot-personal-command/v1\n${botCanonicalJson(payload)}`);
}
const checkBotPersonalNodeAck = value => platformExact(value, {
    operationId: isOperationId, botId: isBotId, revision: positiveInt,
    status: oneOf(["applied", "failed"]), descriptor: nullable(checkBotDescriptor),
    error: nullable(oneOf(["template-unavailable", "revision-conflict", "apply-failed"])),
}) && (value.status === "applied"
    ? value.error === null
    : value.descriptor === null && value.error !== null);
export const parseBotPersonalNodeSyncRequest = (value) => platformParseData(value, item => platformExact(item, {
    schemaVersion: literal(1), templateId: isBotId,
    acknowledgements: checkArray(checkBotPersonalNodeAck, ({ operationId }) => operationId, BOT_PERSONAL_SYNC_BATCH),
}));
const checkBotPersonalCommand = value => platformExact(value, {
    schemaVersion: literal(1), platformId: shortText, nodeId: isBotNodeId, operationId: isOperationId,
    botId: isBotId, ownerAccountId: isAccountId, templateId: isBotId, revision: positiveInt,
    issuedAt: positiveInt, expiresAt: positiveInt,
    change: change => platformExact(change, { type: literal("upsert"), ...personalAppearanceFields }) ||
        platformExact(change, { type: literal("delete") }),
}) && value.expiresAt > value.issuedAt &&
    value.expiresAt - value.issuedAt <= BOT_PERSONAL_COMMAND_LIFETIME_MS;
const checkBotPersonalSignedCommand = value => platformExact(value, {
    payload: checkBotPersonalCommand,
    keyId: isSha256Hex,
    signature: signature => isPlatformBase64url(signature, 64),
});
export const parseBotPersonalNodeSyncResponse = (value) => platformParseData(value, item => platformExact(item, {
    schemaVersion: literal(1),
    commands: checkArray(checkBotPersonalSignedCommand, ({ payload }) => payload.operationId, BOT_PERSONAL_SYNC_BATCH),
}));
const checkBotNodePresence = v => platformExact(v, {
    nodeId: isBotNodeId,
    state: oneOf(BOT_NODE_PRESENCE_STATES),
    validForMs: nullable(platformInteger),
});
const checkAppBotDirectoryItem = v => platformExact(v, {
    nodeId: isBotNodeId,
    nodeDisplayName: safeDisplayName,
    bot: checkBotDescriptor,
    role: oneOf(["manager", "user"]),
    grantEpoch: positiveInt,
    presence: oneOf(BOT_NODE_PRESENCE_STATES),
    presenceValidForMs: nullable(platformInteger),
});
export function parseAppBotsResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        bots: checkArray(checkAppBotDirectoryItem, item => `${item.nodeId}:${item.bot.botId}`, BOT_MAX_GRANTS),
    }));
}
export function parseBotConnectRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        nodeId: isBotNodeId,
        botId: isBotId,
        registrationId: isRegistrationId,
    }));
}
export function parseBotConnectResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        schemaVersion: literal(1),
        binding: checkBotBinding,
        lease: l => checkBotSigned(l) && l.purpose === "bot-lease",
        presence: checkBotNodePresence,
    }));
}
// ---------------------------------------------------------------------------
// Bot Push & Webhook event contracts (isolated from DSH pd_ / pe_ / ps_)
// ---------------------------------------------------------------------------
export const BOT_PUSH_KINDS = [
    "bot/turn-ended",
    "bot/confirm-request",
    "bot/schedule-fired",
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
        schemaVersion: literal(1),
        registrationId: isRegistrationId,
        nodeId: isBotNodeId,
        botId: isBotId,
    }));
}
export function parseBotPushStatusResponse(value) {
    const base = { schemaVersion: literal(1), nodeAvailable: checkBool };
    return platformParseData(value, v => platformExact(v, {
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
        }));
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

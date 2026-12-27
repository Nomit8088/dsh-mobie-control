/** Shared Bot identities, signed envelopes, and business data types. */
import {} from "./bot-cli-connectors.js";
import { isBotReviewerKey, isModelId, isSha256Hex } from "./bot-fields.js";
import { BOT_DSH_MAX_HOSTS, checkBotDshHostSummary } from "./bot-dsh.js";
import {} from "./bot-mail.js";
import {} from "./bot-mcp.js";
import {} from "./bot-memory.js";
import {} from "./bot-skills.js";
import { checkBotAccountSpacePolicy } from "./bot-spaces.js";
import {} from "./bot-groups.js";
import { BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_TITLE, isBotGroupId } from "./bot-group-base.js";
import {} from "./bot-threads.js";
import {} from "./bot-turn-sources.js";
import { platformDataSnapshot, platformParseData } from "./platform-data.js";
import { checkPlatformWindow, platformCanonicalJson } from "./platform-sign.js";
import { PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_MAX_LIFETIME_MS, PLATFORM_MAX_REVOCATIONS, PLATFORM_REPLAY_RETENTION_MS, isBotNodeId, isPlatformBase64url, isPublicPlatformOrigin, platformExact, platformInteger, } from "./platform.js";
import { isTailnetHost } from "./tailnet.js";
import { authorizeTrustKey, parseTrustKeyset } from "./trust-keys.js";
import { b64urlDecode, utf8 } from "./util.js";
// ---------------------------------------------------------------------------
// Protocol constants & defaults
// ---------------------------------------------------------------------------
export const BOT_PROTOCOL_VERSION = "bot/v1";
export const BOT_PROTOCOL_PATH = "/bot/v1";
export const BOT_SCHEMA_VERSION = 1;
/** Max fixed-version file reference ids selected by one explicit target task input. */
export const BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT = 8;
export const BOT_CAP_MULTI_USER_GROUPS = "bot/v1/multi-user-groups";
export const BOT_SHARED_GROUP_ANCHOR = "shared-group";
export const BOT_SHARED_GROUP_POLICY_TTL_MS = 25_000;
export const BOT_SHARED_GROUP_MAX_MEMBERS = 16;
export const BOT_SHARED_GROUP_MAX_PER_ACCOUNT = 16;
export const BOT_SHARED_GROUP_MAX_PER_NODE = 256;
export const BOT_CAP_CORE = "bot/v1/core";
export const BOT_CAP_SEARCH = "bot/v1/search";
export const BOT_CAP_BROWSER = "bot/v1/browser";
export const BOT_CAP_SCHEDULES = "bot/v1/schedules";
export const BOT_CAP_ATTACHMENTS = "bot/v1/attachments";
export const BOT_CAP_CHAT_FEATURES = "bot/v1/chat-features";
export const BOT_CAP_CONFIRMATIONS = "bot/v1/confirmations";
export const BOT_CAP_PERSONAL_SETTINGS = "bot/v1/personal-settings";
export const BOT_CAP_TURN_STATUS = "bot/v1/turn-status";
export const BOT_CAP_RECENT_HISTORY = "bot/v1/recent-history";
/**
 * Optional. When negotiated, the context may carry per-model reasoning efforts and the stored selection,
 * and `bot/model/set` accepts `reasoningEffort`. Without it neither field appears (older Apps validate the
 * context as an exact record).
 */
export const BOT_CAP_REASONING = "bot/v1/reasoning";
export const BOT_CAP_MODEL_OPTIONS = "bot/v1/model-options";
/**
 * Optional. When negotiated, `bot/personal/settings/{get,set}` supports extended agent profile fields
 * (`personaPreset`, `memoryEnabled`, `inheritAccountMemory`, `disabledSkillIds`) and 8,000-char instructions.
 */
export const BOT_CAP_AGENT_PROFILE = "bot/v1/agent-profile";
export const BOT_REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export const BOT_PERSONA_PRESETS = ["default", "companion", "assistant", "expert", "concise", "custom"];
export function isBotPersonaPreset(value) {
    return typeof value === "string" && BOT_PERSONA_PRESETS.includes(value);
}
export const BOT_PERSONAL_MAX_NAME = 80;
export const BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS = 4_000;
export const BOT_PERSONAL_MAX_INSTRUCTIONS = 8_000;
export const BOT_PERSONAL_MAX_DISABLED_SKILLS = 128;
export const BOT_PERSONAL_MAX_PER_ACCOUNT = 32;
export const BOT_PERSONAL_COMMAND_LIFETIME_MS = 120_000;
export const BOT_PERSONAL_SYNC_BATCH = 16;
export const BOT_PERSONAL_AVATAR_SHAPES = [
    "whale", "wave", "star", "moon", "leaf", "spark", "bun", "relay", "penguin",
    "nailoong", "gemini", "grok", "kit-t",
];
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
// The broader upload list remains valid for existing attachment references and older nodes.
export const BOT_CHAT_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const BOT_CHAT_DOCUMENT_MIME_TYPES = [
    "text/plain", "text/markdown", "text/csv", "application/json", "application/pdf",
];
export const BOT_CHAT_ATTACHMENT_MIME_TYPES = [...BOT_CHAT_IMAGE_MIME_TYPES, ...BOT_CHAT_DOCUMENT_MIME_TYPES];
export const BOT_MODEL_INPUT_MODALITIES = ["text", "image"];
export function isBotChatImageMimeType(value) {
    return BOT_CHAT_IMAGE_MIME_TYPES.includes(value);
}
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
export const BOT_MAX_MODELS_PER_NODE = 256;
export const BOT_MAX_ACCOUNT_POLICIES = 10_000;
export const BOT_MAX_USAGE_ACCOUNTS = 10_000;
export const BOT_MODEL_SOURCES = ["config", "discovered"];
export const BOT_QUOTA_BOUNDS = {
    maxDailyTokens: { min: 1, max: 1_000_000_000 },
    maxDailyTurns: { min: 1, max: 100_000 },
    maxDailySearches: { min: 1, max: 100_000 },
    maxDailyBrowserPages: { min: 1, max: 100_000 },
    maxBrowserMinutesPerTurn: { min: 1, max: 60 },
    maxActiveSchedules: { min: 1, max: 100 },
    minScheduleIntervalSec: { min: 60, max: 86_400 },
};
export const DEFAULT_BOT_ACCOUNT_PERMISSIONS = {
    search: true,
    browser: false,
    schedules: true,
    connectors: false,
};
export const DEFAULT_BOT_ACCOUNT_QUOTAS = {
    maxDailyTokens: 200_000,
    maxDailyTurns: 100,
    maxDailySearches: 50,
    maxDailyBrowserPages: 100,
    maxBrowserMinutesPerTurn: 5,
    maxActiveSchedules: 5,
    minScheduleIntervalSec: 1_800,
};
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
    "dsh/unavailable": { retryable: true, message: "DSH dispatch is unavailable" },
    "dsh/host-offline": { retryable: true, message: "the authorized DSH host is offline or unreachable" },
    "dsh/target-changed": { retryable: false, message: "the DSH grant or target changed; select it again and request a new confirmation" },
    "dsh/result-unknown": { retryable: false, message: "DSH did not confirm the result; check the original host and session before retrying" },
    "dispatch/config-mismatch": { retryable: false, message: "dispatch model configuration does not match target or binding" },
    "dispatch/config-unavailable": { retryable: true, message: "dispatch model configuration capability is unavailable" },
    "timeline/not-found": { retryable: false, message: "requested DSH Timeline tree was not found" },
    "timeline/truncated": { retryable: false, message: "DSH Timeline summary was truncated and cannot be treated as complete" },
    "personal/settings-conflict": { retryable: false, message: "personal bot instructions changed since they were loaded" },
    "google/connection-conflict": { retryable: false, message: "Google connection changed since it was loaded" },
    "cli/connection-conflict": { retryable: false, message: "CLI connection changed since it was loaded" },
    "mcp/connection-conflict": { retryable: false, message: "MCP server configuration changed since it was loaded" },
    "mcp/oauth-unsupported": { retryable: false, message: "MCP server does not support automatic OAuth discovery" },
    "mcp/limit-exceeded": { retryable: false, message: "maximum custom MCP servers reached for this account" },
    "mail/connection-conflict": { retryable: false, message: "mail connection changed since it was loaded" },
    "mail/auth-failed": { retryable: false, message: "mail server rejected email address or authorization code" },
    "mail/connect-failed": { retryable: true, message: "failed to connect to mail server" },
    "authority/unavailable": { retryable: true, message: "fresh signed node policy unavailable" },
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
    "private/stale": { retryable: false, message: "private record has changed" },
    "private/conflict": { retryable: false, message: "operationId already bound to a different decision" },
    "private/result-unknown": { retryable: false, message: "check the original private operation before continuing" },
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
    "file/not-found": { retryable: false, message: "task file snapshot not found" },
    "file/not-ready": { retryable: false, message: "task file snapshot is not ready" },
    "file/conflict": { retryable: false, message: "task file source version or digest changed" },
    "file/too-large": { retryable: false, message: "task file exceeds the snapshot size limit" },
    "file/type-denied": { retryable: false, message: "task file type is not allowed for snapshots" },
    "file/quota-exceeded": { retryable: false, message: "task file snapshot quota exceeded" },
    "capability/unavailable": { retryable: false, message: "capability pack is not available on this runtime" },
    "capability/forbidden": { retryable: false, message: "capability is permanently forbidden on bot-runtime" },
    "search/quota-exceeded": { retryable: false, message: "daily search quota exceeded" },
    "search/timeout": { retryable: true, message: "search backend timed out" },
    "search/failed": { retryable: true, message: "search backend failed" },
    "computer/unavailable": { retryable: true, message: "Mac computer daemon is unavailable or disabled" },
    "computer/permission-missing": { retryable: false, message: "macOS Screen Recording or Accessibility TCC permission is missing" },
    "computer/screen-locked": { retryable: false, message: "Mac screen is locked; GUI control is unavailable" },
    "computer/host-busy": { retryable: true, message: "host user is actively using Mac; Bot yielded" },
    "computer/blocked-app": { retryable: false, message: "target or foreground application is protected by sensitive-app policy" },
    "computer/takeover-active": { retryable: false, message: "human takeover is active; Bot GUI input is suspended" },
    "computer/model-no-vision": { retryable: false, message: "selected model does not support image input for computer GUI control" },
    "computer/exec-denied": { retryable: false, message: "host command rejected by security policy" },
    "computer/exec-timeout": { retryable: true, message: "host command timed out" },
    "computer/busy-by-other-bot": { retryable: true, message: "another Bot is currently using the Mac virtual display" },
    "memory/not-found": { retryable: false, message: "memory item not found" },
    "memory/locked": { retryable: false, message: "memory item is locked and cannot be automatically modified" },
    "memory/limit-exceeded": { retryable: false, message: "maximum memory items reached for this scope" },
    "memory/secret-rejected": { retryable: false, message: "memory content appears to contain credentials or secrets" },
    "thread/not-found": { retryable: false, message: "thread not found" },
    "thread/forbidden": { retryable: false, message: "thread does not belong to current bot and account scope" },
    "thread/has-active-schedules": { retryable: false, message: "thread has active schedules; pause or delete them first" },
    "thread/cannot-delete-main": { retryable: false, message: "main thread cannot be deleted; clear its context instead" },
    "thread/limit-exceeded": { retryable: false, message: "maximum threads reached for this bot" },
    "skill/not-found": { retryable: false, message: "skill not found" },
    "group/not-found": { retryable: false, message: "group not found" },
    "group/forbidden": { retryable: false, message: "group access is forbidden" },
    "group/limit-exceeded": { retryable: false, message: "group limit exceeded" },
    "group/member-invalid": { retryable: false, message: "group member is unavailable or invalid" },
    "group/busy": { retryable: true, message: "group already has an active chain" },
    "group/conflict": { retryable: false, message: "group revision or request conflicts" },
    "group/invite-invalid": { retryable: false, message: "group invitation is unavailable" },
    "group/owner-must-dissolve": { retryable: false, message: "the owner must dissolve the group to leave" },
    "skill/conflict": { retryable: false, message: "managed skill settings changed; reload and try again" },
    "skill/limit-exceeded": { retryable: false, message: "maximum private skills reached for this account" },
    "skill/invalid": { retryable: false, message: "skill definition is invalid or contains disallowed content" },
    "connector/target-blocked": { retryable: false, message: "destination is blocked by connector network policy" },
    "connector/auth-failed": { retryable: false, message: "connector credentials were rejected" },
    "connector/connect-failed": { retryable: true, message: "connector request could not be completed" },
    "connector/not-connected": { retryable: false, message: "connector is disconnected or needs authorization" },
    "connector/conflict": { retryable: false, message: "connector settings changed; reload and try again" },
    "connector/limit-exceeded": { retryable: false, message: "maximum connector instances reached" },
    "obsidian/unsafe-path": { retryable: false, message: "path is outside the allowed vault directory or is unsafe" },
    "obsidian/quota-exceeded": { retryable: false, message: "vault or note exceeds the configured size limit" },
    "obsidian/sync-failed": { retryable: true, message: "vault synchronization could not be completed" },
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
    "node-proof",
    "app-proof",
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
        subject.groupScope ? "dsh-mobile/bot-group-binding/v1" : "dsh-mobile/bot-binding/v1",
        subject.platformId,
        subject.platformOrigin,
        subject.nodeId,
        subject.botId,
        subject.accountId,
        subject.registrationId,
        subject.deviceId,
        subject.deviceKeyFingerprint,
        ...(subject.groupScope ? [subject.groupScope.groupId, subject.groupScope.groupEpoch, subject.groupScope.memberEpoch] : []),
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
    if (parsed.protocol !== "wss:" || parsed.port === "0")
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
export const isPlainRecord = (value) => {
    if (!value || typeof value !== "object")
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
};
export const literal = (expected) => v => v === expected;
export const oneOf = (values) => v => typeof v === "string" && values.includes(v);
export const nullable = (check) => v => v === null || check(v);
export const positiveInt = v => platformInteger(v) && v > 0;
export const shortText = v => typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const prefixedId = (prefix) => v => typeof v === "string" && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
export { isBotNodeId };
export const isBotId = (v) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(v);
export const isBotBindingId = (v) => typeof v === "string" && /^bb_[0-9a-f]{32}$/.test(v);
export const isAccountId = prefixedId("acc_");
export const isRegistrationId = prefixedId("reg_");
const isLoginSessionId = prefixedId("ls_");
export const isLeaseId = prefixedId("lease_");
export const isOperationId = prefixedId("op_");
export const isChallengeId = prefixedId("ch_");
export const isDeviceId = v => typeof v === "string" && /^d_[0-9a-f]{32}$/.test(v);
export { isModelId, isSha256Hex };
export const isSpkiB64 = v => typeof v === "string" && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(v);
export const isCapName = v => typeof v === "string" && /^[a-z][a-z0-9/-]{0,127}$/.test(v);
export const checkArray = (check, key, max = 10_000) => value => {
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
export const checkLifetime = (v, maxMs) => v.expiresAt > v.issuedAt && v.expiresAt - v.issuedAt <= maxMs;
export const checkBotAuthEpoch = v => platformExact(v, {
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
export const checkBotCapabilityPack = oneOf(BOT_CAPABILITY_PACKS);
export const checkBotBinding = v => {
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
        ...(isPlainRecord(v) && Object.hasOwn(v, "groupScope") ? { groupScope: checkBotSharedGroupScope } : {}),
        definitionRevision: positiveInt,
        grantEpoch: positiveInt,
        leaseId: isLeaseId,
        expiresAt: positiveInt,
    })) {
        return false;
    }
    const b = v;
    if ((b.botId === BOT_SHARED_GROUP_ANCHOR) !== (b.groupScope !== undefined))
        return false;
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
        ...(isPlainRecord(v) && Object.hasOwn(v, "groupScope") ? { groupScope: checkBotSharedGroupScope } : {}),
    })) {
        return false;
    }
    const l = v;
    return (l.botId === BOT_SHARED_GROUP_ANCHOR) === (l.groupScope !== undefined)
        && checkLifetime(l, PLATFORM_MAX_LIFETIME_MS) && l.expiresAt <= l.loginAbsoluteExpiresAt;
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
    allowedModels: checkArray(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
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
const isBool = v => typeof v === "boolean";
const boundedInt = (min, max) => v => platformInteger(v) && v >= min && v <= max;
const isProviderId = v => typeof v === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(v);
export const checkBotModelMetadata = v => {
    if (!isPlainRecord(v))
        return false;
    const fields = {
        id: isModelId,
        inputModalities: list => checkArray(oneOf(BOT_MODEL_INPUT_MODALITIES), m => m, BOT_MODEL_INPUT_MODALITIES.length)(list) &&
            list.includes("text"),
        source: oneOf(BOT_MODEL_SOURCES),
        ...(Object.hasOwn(v, "displayName") ? { displayName: safeDisplayName } : {}),
        ...(Object.hasOwn(v, "providerId") ? { providerId: isProviderId } : {}),
        ...(Object.hasOwn(v, "reasoningEfforts")
            ? {
                reasoningEfforts: list => checkArray(oneOf(BOT_REASONING_EFFORTS), e => e, BOT_REASONING_EFFORTS.length)(list) &&
                    list.length > 0,
            }
            : {}),
    };
    return platformExact(v, fields);
};
export const checkBotNodeCapabilitiesReport = v => isPlainRecord(v) && platformExact(v, {
    webSearch: isBool,
    webRead: isBool,
    browser: isBool,
    schedules: isBool,
    googleConnector: isBool,
    ...(Object.hasOwn(v, "computer") ? { computer: isBool } : {}),
    ...(Object.hasOwn(v, "gitlabConnector") ? { gitlabConnector: isBool } : {}),
    ...(Object.hasOwn(v, "cteamConnector") ? { cteamConnector: isBool } : {}),
    ...(Object.hasOwn(v, "obsidianConnector") ? { obsidianConnector: isBool } : {}),
    ...(Object.hasOwn(v, "multiUserGroups") ? { multiUserGroups: isBool } : {}),
    ...(Object.hasOwn(v, "dshDispatch") ? { dshDispatch: isBool } : {}),
    ...(Object.hasOwn(v, "spaces") ? { spaces: isBool } : {}),
    ...(Object.hasOwn(v, "knowledgeHub") ? { knowledgeHub: isBool } : {}),
    ...(Object.hasOwn(v, "localReview") ? { localReview: literal(true) } : {}),
}) && (v.knowledgeHub !== true || v.spaces === true);
export const checkBotAccountPermissions = v => isPlainRecord(v) && platformExact(v, {
    search: isBool,
    browser: isBool,
    schedules: isBool,
    connectors: isBool,
    ...(Object.hasOwn(v, "computer") ? { computer: isBool } : {}),
    ...(Object.hasOwn(v, "enterpriseConnectors") ? { enterpriseConnectors: isBool } : {}),
    ...(Object.hasOwn(v, "intranetConnectors") ? { intranetConnectors: isBool } : {}),
    ...(Object.hasOwn(v, "multiUserGroups") ? { multiUserGroups: isBool } : {}),
    ...(Object.hasOwn(v, "dshDispatch") ? { dshDispatch: isBool } : {}),
});
export const checkBotAccountQuotas = v => platformExact(v, {
    maxDailyTokens: boundedInt(BOT_QUOTA_BOUNDS.maxDailyTokens.min, BOT_QUOTA_BOUNDS.maxDailyTokens.max),
    maxDailyTurns: boundedInt(BOT_QUOTA_BOUNDS.maxDailyTurns.min, BOT_QUOTA_BOUNDS.maxDailyTurns.max),
    maxDailySearches: boundedInt(BOT_QUOTA_BOUNDS.maxDailySearches.min, BOT_QUOTA_BOUNDS.maxDailySearches.max),
    maxDailyBrowserPages: boundedInt(BOT_QUOTA_BOUNDS.maxDailyBrowserPages.min, BOT_QUOTA_BOUNDS.maxDailyBrowserPages.max),
    maxBrowserMinutesPerTurn: boundedInt(BOT_QUOTA_BOUNDS.maxBrowserMinutesPerTurn.min, BOT_QUOTA_BOUNDS.maxBrowserMinutesPerTurn.max),
    maxActiveSchedules: boundedInt(BOT_QUOTA_BOUNDS.maxActiveSchedules.min, BOT_QUOTA_BOUNDS.maxActiveSchedules.max),
    minScheduleIntervalSec: boundedInt(BOT_QUOTA_BOUNDS.minScheduleIntervalSec.min, BOT_QUOTA_BOUNDS.minScheduleIntervalSec.max),
});
export const checkBotAccountPolicyEntry = v => {
    if (!isPlainRecord(v) || !platformExact(v, {
        accountId: isAccountId,
        status: oneOf(["enabled", "disabled"]),
        permissions: checkBotAccountPermissions,
        allowedModels: checkArray(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
        defaultModel: nullable(isModelId),
        quotas: checkBotAccountQuotas,
        policyRevision: positiveInt,
        ...(Object.hasOwn(v, "dshHosts") ? {
            dshHosts: checkArray(checkBotDshHostSummary, host => host.hostId, BOT_DSH_MAX_HOSTS),
        } : {}),
        ...(Object.hasOwn(v, "spaces") ? { spaces: checkBotAccountSpacePolicy } : {}),
    })) {
        return false;
    }
    const entry = v;
    // A space may only bind DSH hosts that the same entry signs for the account.
    const hosts = new Set((entry.dshHosts ?? []).map(host => host.hostId));
    return (entry.defaultModel === null || entry.allowedModels.includes(entry.defaultModel))
        && (!entry.dshHosts?.length || (entry.status === "enabled" && entry.permissions.dshDispatch === true))
        && (entry.spaces?.items ?? []).every(item => item.resources.every(resource => resource.resourceType !== "dsh-host" || hosts.has(resource.resourceId)));
};
export const parseBotModelMetadata = (v) => platformParseData(v, checkBotModelMetadata);
export const parseBotNodeCapabilitiesReport = (v) => platformParseData(v, checkBotNodeCapabilitiesReport);
export const parseBotAccountPermissions = (v) => platformParseData(v, checkBotAccountPermissions);
export const parseBotAccountQuotas = (v) => platformParseData(v, checkBotAccountQuotas);
export const parseBotAccountPolicyEntry = (v) => platformParseData(v, checkBotAccountPolicyEntry);
export function checkBotSharedGroupScope(value) {
    return platformExact(value, { groupId: isBotGroupId, groupEpoch: positiveInt, memberEpoch: positiveInt });
}
export function sameBotSharedGroupScope(a, b) {
    return a === b || !!(a && b && a.groupId === b.groupId && a.groupEpoch === b.groupEpoch && a.memberEpoch === b.memberEpoch);
}
function displayText(value, max) {
    return typeof value === "string" && value.trim().length > 0 && [...value].length <= max && !/[\p{Cc}\p{Cs}]/u.test(value);
}
export function isBotSharedGroupTitle(value) {
    return typeof value === "string" && value.length <= BOT_GROUP_MAX_TITLE && displayText(value, BOT_GROUP_MAX_TITLE);
}
export function isBotSharedGroupBotIds(value) {
    return checkArray(id => isBotId(id) && id !== BOT_SHARED_GROUP_ANCHOR, id => id, BOT_GROUP_MAX_BOTS)(value);
}
function checkMember(value) {
    return platformExact(value, {
        accountId: isAccountId, role: role => role === "owner" || role === "member",
        displayName: name => displayText(name, 80), accountEpoch: positiveInt, memberEpoch: positiveInt,
    });
}
export function checkBotSharedGroupPolicy(value) {
    if (!platformExact(value, {
        groupId: isBotGroupId, ownerAccountId: isAccountId, title: isBotSharedGroupTitle,
        groupEpoch: positiveInt, membershipRevision: positiveInt,
        members: checkArray(checkMember, member => member.accountId, BOT_SHARED_GROUP_MAX_MEMBERS),
        botIds: isBotSharedGroupBotIds,
    }))
        return false;
    const group = value;
    return group.members.some(member => member.accountId === group.ownerAccountId)
        && group.members.every(member => member.memberEpoch <= group.membershipRevision
            && (member.role === "owner") === (member.accountId === group.ownerAccountId));
}
export function checkBotLocalReviewSettings(v) {
    if (!platformExact(v, { revision: platformInteger, enabled: isBool, reviewerKey: nullable(isBotReviewerKey),
        accountIds: checkArray(isAccountId, id => id, BOT_MAX_ACCOUNT_POLICIES) }))
        return false;
    const s = v;
    return (!s.enabled || (s.reviewerKey !== null && s.accountIds.length > 0))
        && (s.revision > 0 || (s.reviewerKey === null && !s.accountIds.length));
}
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
        accountPolicies: checkArray(checkBotAccountPolicyEntry, a => a.accountId, BOT_MAX_ACCOUNT_POLICIES),
        subjectEpochs: checkArray(checkBotSubjectEpochEntry, botSubjectKey, BOT_MAX_SUBJECT_EPOCHS),
        ...(isPlainRecord(v) && Object.hasOwn(v, "localReview") ? { localReview: checkBotLocalReviewSettings } : {}),
        ...(isPlainRecord(v) && Object.hasOwn(v, "sharedGroups") ? {
            sharedGroups: checkArray(checkBotSharedGroupPolicy, g => g.groupId, BOT_SHARED_GROUP_MAX_PER_NODE),
            sharedGroupsExpiresAt: positiveInt,
        } : {}),
        revokedLoginSessions: checkArray(checkBotLoginRevocation, r => r.loginSessionId, BOT_MAX_REVOCATIONS),
    })) {
        return false;
    }
    const p = v;
    if (p.localReview?.accountIds.length) {
        if (p.nodeStatus !== "enabled" || p.nodeApproval !== "approved")
            return false;
        const eligible = new Set(p.accountPolicies.filter(a => a.status === "enabled" && a.permissions.computer).map(a => a.accountId));
        if (p.localReview.accountIds.some(id => !eligible.has(id)))
            return false;
    }
    if (p.sharedGroups !== undefined) {
        const expiry = p.sharedGroupsExpiresAt;
        if (expiry <= p.issuedAt || expiry > Math.min(p.expiresAt, p.issuedAt + BOT_SHARED_GROUP_POLICY_TTL_MS))
            return false;
        const eligible = new Set(p.accountPolicies.filter(a => a.status === "enabled" && a.permissions.multiUserGroups === true).map(a => a.accountId));
        if (p.sharedGroups.some(group => group.members.some(member => !eligible.has(member.accountId))))
            return false;
    }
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
const botSignedPayloadChecks = {
    "bot-lease": checkBotLease,
    "bot-policy": checkBotNodePolicySnapshot,
    "bot-login-revocation": checkBotLoginRevocation,
    "node-proof": checkBotProof,
    "app-proof": checkBotProof,
};
function checkBotSignedScope(v) {
    switch (v.purpose) {
        case "bot-lease":
        case "bot-policy":
        case "bot-login-revocation":
            return v.audience.kind === "bot-node" && v.audience.nodeId === v.payload.nodeId;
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
export const checkBotSigned = v => platformExact(v, {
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
        const keyset = parseTrustKeyset(context.keyset);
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
        const lifetime = botSignedLifetime(signed);
        const authorized = authorizeTrustKey(keyset, signed.kid, signed.purpose, lifetime, context.time);
        if (!authorized.ok) {
            const error = authorized.error === "auth/time-untrusted" || authorized.error === "trust/stale" ? "authority/unavailable"
                : authorized.error === "auth/expired" ? "auth/expired" : "auth/invalid";
            return { ok: false, error };
        }
        const key = authorized.key;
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
const safeDescription = v => typeof v === "string" && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
export const safeDisplayName = v => shortText(v) && v.trim() === v && [...v].length <= BOT_PERSONAL_MAX_NAME;
const safeAvatar = v => shortText(v) && v.length <= 256;
export const checkBotDescriptor = v => platformExact(v, {
    botId: isBotId,
    displayName: safeDisplayName,
    description: safeDescription,
    avatar: nullable(safeAvatar),
    status: oneOf(["enabled", "disabled"]),
    definitionRevision: positiveInt,
    allowedModels: checkArray(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
    capabilityPacks: checkArray(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length),
}) &&
    v.capabilityPacks.includes("core");
export const parseBotDescriptor = (v) => platformParseData(v, checkBotDescriptor);
export const checkBotPersonalLegacyInstructions = value => typeof value === "string" && value.length <= BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(value);
export const checkBotPersonalInstructions = value => typeof value === "string" && value.length <= BOT_PERSONAL_MAX_INSTRUCTIONS &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(value);

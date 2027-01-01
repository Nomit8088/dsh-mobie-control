/** Shared Bot identities, signed envelopes, and business data types. */
import { type BotCliConnectorsContext } from "./bot-cli-connectors.ts";
import type { BotComputerContext } from "./bot-computer.ts";
import type { BotReviewStage } from "./bot-auto-review.ts";
import { isModelId, isSha256Hex, literal, positiveInt } from "./bot-fields.ts";
import { type BotDshDispatchReceipt, type BotDshHostSummary } from "./bot-dsh.ts";
import { type BotMailConnectionContext } from "./bot-mail.ts";
import { type BotMcpConnectionsContext } from "./bot-mcp.ts";
import { type BotMemoryChangeEvent, type BotMemoryContext } from "./bot-memory.ts";
import { type BotSkillsContext } from "./bot-skills.ts";
import { type BotAccountSpacePolicy } from "./bot-spaces.ts";
import { type BotGroupsContext } from "./bot-groups.ts";
import { type BotThreadSuggestion, type BotThreadsContext } from "./bot-threads.ts";
import { type BotConnectorHint, type BotTurnSource } from "./bot-turn-sources.ts";
import { type PlatformTime, type PlatformVerify } from "./platform-sign.ts";
import { isBotNodeId } from "./platform.ts";
import { type TrustKeyset } from "./trust-keys.ts";
export declare const BOT_PROTOCOL_VERSION: "bot/v1";
export declare const BOT_PROTOCOL_PATH: "/bot/v1";
export declare const BOT_SCHEMA_VERSION: 1;
/** Max fixed-version file reference ids selected by one explicit target task input. */
export declare const BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT = 8;
export declare const BOT_CAP_MULTI_USER_GROUPS = "bot/v1/multi-user-groups";
export declare const BOT_SHARED_GROUP_ANCHOR = "shared-group";
export declare const BOT_SHARED_GROUP_POLICY_TTL_MS = 25000;
export declare const BOT_SHARED_GROUP_MAX_MEMBERS = 16;
export declare const BOT_SHARED_GROUP_MAX_PER_ACCOUNT = 16;
export declare const BOT_SHARED_GROUP_MAX_PER_NODE = 256;
export declare const BOT_CAP_CORE: "bot/v1/core";
export declare const BOT_CAP_SEARCH: "bot/v1/search";
export declare const BOT_CAP_BROWSER: "bot/v1/browser";
export declare const BOT_CAP_SCHEDULES: "bot/v1/schedules";
export declare const BOT_CAP_ATTACHMENTS: "bot/v1/attachments";
export declare const BOT_CAP_CHAT_FEATURES: "bot/v1/chat-features";
export declare const BOT_CAP_CONFIRMATIONS: "bot/v1/confirmations";
export declare const BOT_CAP_PERSONAL_SETTINGS: "bot/v1/personal-settings";
export declare const BOT_CAP_TURN_STATUS: "bot/v1/turn-status";
export declare const BOT_CAP_RECENT_HISTORY: "bot/v1/recent-history";
/**
 * Optional. When negotiated, the context may carry per-model reasoning efforts and the stored selection,
 * and `bot/model/set` accepts `reasoningEffort`. Without it neither field appears (older Apps validate the
 * context as an exact record).
 */
export declare const BOT_CAP_REASONING: "bot/v1/reasoning";
export declare const BOT_CAP_MODEL_OPTIONS: "bot/v1/model-options";
/**
 * Optional. When negotiated, `bot/personal/settings/{get,set}` supports extended agent profile fields
 * (`personaPreset`, `memoryEnabled`, `inheritAccountMemory`, `disabledSkillIds`) and 8,000-char instructions.
 */
export declare const BOT_CAP_AGENT_PROFILE: "bot/v1/agent-profile";
export declare const BOT_REASONING_EFFORTS: readonly ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export type BotReasoningEffort = (typeof BOT_REASONING_EFFORTS)[number];
export declare const BOT_PERSONA_PRESETS: readonly ["default", "companion", "assistant", "expert", "concise", "custom"];
export type BotPersonaPreset = (typeof BOT_PERSONA_PRESETS)[number];
export declare function isBotPersonaPreset(value: unknown): value is BotPersonaPreset;
export declare const BOT_PERSONAL_MAX_NAME = 80;
export declare const BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS = 4000;
export declare const BOT_PERSONAL_MAX_INSTRUCTIONS = 8000;
export declare const BOT_PERSONAL_MAX_DISABLED_SKILLS = 128;
export declare const BOT_PERSONAL_MAX_PER_ACCOUNT = 32;
export declare const BOT_PERSONAL_COMMAND_LIFETIME_MS = 120000;
export declare const BOT_PERSONAL_SYNC_BATCH = 16;
export declare const BOT_PERSONAL_AVATAR_SHAPES: readonly ["whale", "wave", "star", "moon", "leaf", "spark", "bun", "relay", "penguin", "nailoong", "gemini", "grok", "kit-t"];
export declare const BOT_PERSONAL_AVATAR_COLORS: readonly ["slate", "blue", "teal", "amber", "rose", "violet"];
export type BotPersonalAvatar = `${(typeof BOT_PERSONAL_AVATAR_SHAPES)[number]}:${(typeof BOT_PERSONAL_AVATAR_COLORS)[number]}`;
export declare const BOT_PERSONAL_DEFAULT_AVATAR: BotPersonalAvatar;
export declare function isBotPersonalAvatar(value: unknown): value is BotPersonalAvatar;
export declare const BOT_CAPABILITY_PACKS: readonly ["core", "search", "browser", "media-openfilm"];
export type BotCapabilityPack = (typeof BOT_CAPABILITY_PACKS)[number];
export type BotTransportKind = "public-wss" | "tailnet-wss";
export type BotGrantRole = "manager" | "user";
export type BotGrantStatus = "enabled" | "disabled" | "revoked";
export type BotDefinitionStatus = "enabled" | "disabled";
export type BotNodeStatus = "enabled" | "disabled" | "revoked";
export type BotApprovalStatus = "pending" | "approved" | "rejected";
export type BotAccountStatus = "active" | "disabled";
export type BotTurnTerminalStatus = "completed" | "cancelled" | "failed" | "incomplete" | "unknown";
export declare const BOT_ALLOWED_ATTACHMENT_MIME_TYPES: readonly ["image/png", "image/jpeg", "image/webp", "image/gif", "text/plain", "text/markdown", "text/csv", "application/json", "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.presentationml.presentation"];
export declare const BOT_CHAT_IMAGE_MIME_TYPES: readonly ["image/png", "image/jpeg", "image/webp"];
export declare const BOT_CHAT_DOCUMENT_MIME_TYPES: readonly ["text/plain", "text/markdown", "text/csv", "application/json", "application/pdf"];
export declare const BOT_CHAT_ATTACHMENT_MIME_TYPES: readonly ["image/png", "image/jpeg", "image/webp", "text/plain", "text/markdown", "text/csv", "application/json", "application/pdf"];
export type BotChatAttachmentMimeType = typeof BOT_CHAT_ATTACHMENT_MIME_TYPES[number];
export declare const BOT_MODEL_INPUT_MODALITIES: readonly ["text", "image"];
export type BotModelInputModality = typeof BOT_MODEL_INPUT_MODALITIES[number];
export declare function isBotChatImageMimeType(value: string): value is typeof BOT_CHAT_IMAGE_MIME_TYPES[number];
export declare const BOT_DEFAULT_LIMITS: {
    readonly maxFrameBytes: number;
    readonly maxAttachmentBytes: number;
    readonly maxAttachmentChunkBytes: number;
    readonly maxDeliverableChunkBytes: number;
    readonly confirmationTtlMs: number;
    readonly attachmentStagingTtlMs: number;
    readonly maxUserSandboxBytes: number;
    readonly heartbeatIntervalMs: 15000;
    readonly idleTimeoutMs: 60000;
};
export declare const BOT_MAX_BOTS_PER_NODE = 256;
export declare const BOT_MAX_GRANTS = 10000;
export declare const BOT_MAX_SUBJECT_EPOCHS = 10000;
export declare const BOT_MAX_REVOCATIONS = 10000;
export declare const BOT_MAX_MODELS_PER_BOT = 64;
export declare const BOT_MAX_MODELS_PER_NODE = 256;
export declare const BOT_MAX_ACCOUNT_POLICIES = 10000;
export declare const BOT_MAX_USAGE_ACCOUNTS = 10000;
export declare const BOT_MODEL_SOURCES: readonly ["config", "discovered"];
export type BotModelSource = (typeof BOT_MODEL_SOURCES)[number];
export type BotAccountPolicyStatus = "enabled" | "disabled";
export interface BotModelMetadata {
    readonly id: string;
    readonly displayName?: string;
    readonly providerId?: string;
    readonly inputModalities: readonly BotModelInputModality[];
    readonly reasoningEfforts?: readonly BotReasoningEffort[];
    readonly source: BotModelSource;
}
export interface BotNodeCapabilitiesReport {
    readonly localReview?: true;
    readonly webSearch: boolean;
    readonly webRead: boolean;
    readonly browser: boolean;
    readonly schedules: boolean;
    readonly googleConnector: boolean;
    readonly computer?: boolean;
    readonly gitlabConnector?: boolean;
    readonly cteamConnector?: boolean;
    readonly obsidianConnector?: boolean;
    readonly dshDispatch?: boolean;
    readonly multiUserGroups?: boolean;
    /** P6/P7: node routes spaces and validates the signed `spaces` account section. */
    readonly spaces?: boolean;
    /** Node supports the hub's expanded Obsidian grants in signed space policies. */
    readonly knowledgeHub?: boolean;
}
export interface BotAccountPermissions {
    readonly search: boolean;
    readonly browser: boolean;
    readonly schedules: boolean;
    readonly connectors: boolean;
    readonly computer?: boolean;
    readonly enterpriseConnectors?: boolean;
    readonly intranetConnectors?: boolean;
    readonly dshDispatch?: boolean;
    readonly multiUserGroups?: boolean;
}
export interface BotAccountQuotas {
    readonly maxDailyTokens: number;
    readonly maxDailyTurns: number;
    readonly maxDailySearches: number;
    readonly maxDailyBrowserPages: number;
    readonly maxBrowserMinutesPerTurn: number;
    readonly maxActiveSchedules: number;
    readonly minScheduleIntervalSec: number;
}
export declare const BOT_QUOTA_BOUNDS: {
    readonly maxDailyTokens: {
        readonly min: 1;
        readonly max: 1000000000;
    };
    readonly maxDailyTurns: {
        readonly min: 1;
        readonly max: 100000;
    };
    readonly maxDailySearches: {
        readonly min: 1;
        readonly max: 100000;
    };
    readonly maxDailyBrowserPages: {
        readonly min: 1;
        readonly max: 100000;
    };
    readonly maxBrowserMinutesPerTurn: {
        readonly min: 1;
        readonly max: 60;
    };
    readonly maxActiveSchedules: {
        readonly min: 1;
        readonly max: 100;
    };
    readonly minScheduleIntervalSec: {
        readonly min: 60;
        readonly max: 86400;
    };
};
export declare const DEFAULT_BOT_ACCOUNT_PERMISSIONS: BotAccountPermissions;
export declare const DEFAULT_BOT_ACCOUNT_QUOTAS: BotAccountQuotas;
export interface BotAccountPolicyEntry {
    readonly accountId: string;
    readonly status: BotAccountPolicyStatus;
    readonly permissions: BotAccountPermissions;
    readonly allowedModels: readonly string[];
    readonly defaultModel: string | null;
    readonly quotas: BotAccountQuotas;
    readonly policyRevision: number;
    readonly dshHosts?: readonly BotDshHostSummary[];
    /** P7 trusted space upper bound; only sent to nodes that reported `spaces: true`. */
    readonly spaces?: BotAccountSpacePolicy;
}
export declare function botAgentId(botId: string): string;
export declare function botResourceId(botId: string, accountId: string): string;
export declare function botMainThreadId(botId: string, accountId: string): string;
export declare const BOT_ERROR_DEFINITIONS: {
    readonly "protocol/incompatible": {
        readonly retryable: false;
        readonly message: "bot protocol version or capability incompatible";
    };
    readonly "protocol/bad-frame": {
        readonly retryable: false;
        readonly message: "malformed bot wire frame";
    };
    readonly "protocol/unknown-method": {
        readonly retryable: false;
        readonly message: "unknown bot RPC method";
    };
    readonly "protocol/args-invalid": {
        readonly retryable: false;
        readonly message: "invalid bot RPC arguments";
    };
    readonly "protocol/not-authenticated": {
        readonly retryable: false;
        readonly message: "bot connection is not authenticated";
    };
    readonly "transport/frame-too-large": {
        readonly retryable: false;
        readonly message: "frame exceeds maximum size limit";
    };
    readonly "transport/idle-timeout": {
        readonly retryable: true;
        readonly message: "bot connection idle timeout";
    };
    readonly "transport/rate-limited": {
        readonly retryable: true;
        readonly message: "bot request rate limited";
    };
    readonly "transport/internal": {
        readonly retryable: true;
        readonly message: "bot transport internal error";
    };
    readonly "auth/invalid": {
        readonly retryable: false;
        readonly message: "authentication proof or lease is invalid";
    };
    readonly "auth/expired": {
        readonly retryable: false;
        readonly message: "lease, key, or challenge has expired";
    };
    readonly "auth/replay": {
        readonly retryable: false;
        readonly message: "handshake challenge replay detected";
    };
    readonly "auth/node-key-mismatch": {
        readonly retryable: false;
        readonly message: "node proof does not match attested nodePublicKey";
    };
    readonly "auth/time-untrusted": {
        readonly retryable: true;
        readonly message: "trusted authority clock unavailable";
    };
    readonly "permission/denied": {
        readonly retryable: false;
        readonly message: "bot authorization denied or revoked";
    };
    readonly "dsh/unavailable": {
        readonly retryable: true;
        readonly message: "DSH dispatch is unavailable";
    };
    readonly "dsh/host-offline": {
        readonly retryable: true;
        readonly message: "the authorized DSH host is offline or unreachable";
    };
    readonly "dsh/target-changed": {
        readonly retryable: false;
        readonly message: "the DSH grant or target changed; select it again and request a new confirmation";
    };
    readonly "dsh/result-unknown": {
        readonly retryable: false;
        readonly message: "DSH did not confirm the result; check the original host and session before retrying";
    };
    readonly "dispatch/config-mismatch": {
        readonly retryable: false;
        readonly message: "dispatch model configuration does not match target or binding";
    };
    readonly "dispatch/config-unavailable": {
        readonly retryable: true;
        readonly message: "dispatch model configuration capability is unavailable";
    };
    readonly "timeline/not-found": {
        readonly retryable: false;
        readonly message: "requested DSH Timeline tree was not found";
    };
    readonly "timeline/truncated": {
        readonly retryable: false;
        readonly message: "DSH Timeline summary was truncated and cannot be treated as complete";
    };
    readonly "personal/settings-conflict": {
        readonly retryable: false;
        readonly message: "personal bot instructions changed since they were loaded";
    };
    readonly "google/connection-conflict": {
        readonly retryable: false;
        readonly message: "Google connection changed since it was loaded";
    };
    readonly "cli/connection-conflict": {
        readonly retryable: false;
        readonly message: "CLI connection changed since it was loaded";
    };
    readonly "mcp/connection-conflict": {
        readonly retryable: false;
        readonly message: "MCP server configuration changed since it was loaded";
    };
    readonly "mcp/oauth-unsupported": {
        readonly retryable: false;
        readonly message: "MCP server does not support automatic OAuth discovery";
    };
    readonly "mcp/limit-exceeded": {
        readonly retryable: false;
        readonly message: "maximum custom MCP servers reached for this account";
    };
    readonly "mail/connection-conflict": {
        readonly retryable: false;
        readonly message: "mail connection changed since it was loaded";
    };
    readonly "mail/auth-failed": {
        readonly retryable: false;
        readonly message: "mail server rejected email address or authorization code";
    };
    readonly "mail/connect-failed": {
        readonly retryable: true;
        readonly message: "failed to connect to mail server";
    };
    readonly "authority/unavailable": {
        readonly retryable: true;
        readonly message: "fresh signed node policy unavailable";
    };
    readonly "bot/personal-limit": {
        readonly retryable: false;
        readonly message: "personal bot count limit reached";
    };
    readonly "bot/personal-unavailable": {
        readonly retryable: true;
        readonly message: "personal bot template or node is currently unavailable";
    };
    readonly "turn/busy": {
        readonly retryable: true;
        readonly message: "another turn is already active for this bot and user";
    };
    readonly "turn/not-found": {
        readonly retryable: false;
        readonly message: "turn not found";
    };
    readonly "turn/request-id-conflict": {
        readonly retryable: false;
        readonly message: "requestId already bound to different request content";
    };
    readonly "turn/result-unknown": {
        readonly retryable: false;
        readonly message: "previous dispatched turn outcome is unknown; reconcile before retrying";
    };
    readonly "turn/model-not-allowed": {
        readonly retryable: false;
        readonly message: "requested model is not in this bot's allowedModels";
    };
    readonly "turn/quota-exceeded": {
        readonly retryable: false;
        readonly message: "daily turn or token budget exceeded";
    };
    readonly "turn/cancelled": {
        readonly retryable: false;
        readonly message: "turn was cancelled";
    };
    readonly "turn/failed": {
        readonly retryable: false;
        readonly message: "turn execution failed";
    };
    readonly "confirm/not-found": {
        readonly retryable: false;
        readonly message: "confirmation card not found";
    };
    readonly "confirm/expired": {
        readonly retryable: false;
        readonly message: "confirmation card has expired";
    };
    readonly "confirm/already-consumed": {
        readonly retryable: false;
        readonly message: "confirmation card was already settled";
    };
    readonly "confirm/mismatch": {
        readonly retryable: false;
        readonly message: "confirmation subject, turn, tool call, or argsDigest mismatch";
    };
    readonly "confirm/closed": {
        readonly retryable: false;
        readonly message: "confirmation card is closed";
    };
    readonly "private/stale": {
        readonly retryable: false;
        readonly message: "private record has changed";
    };
    readonly "private/conflict": {
        readonly retryable: false;
        readonly message: "operationId already bound to a different decision";
    };
    readonly "private/result-unknown": {
        readonly retryable: false;
        readonly message: "check the original private operation before continuing";
    };
    readonly "schedule/not-found": {
        readonly retryable: false;
        readonly message: "schedule not found";
    };
    readonly "schedule/invalid-params": {
        readonly retryable: false;
        readonly message: "invalid schedule timing or parameters";
    };
    readonly "schedule/quota-exceeded": {
        readonly retryable: false;
        readonly message: "maximum active schedules reached for this bot";
    };
    readonly "schedule/interval-too-short": {
        readonly retryable: false;
        readonly message: "schedule cadence violates minimum interval policy";
    };
    readonly "schedule/forbidden": {
        readonly retryable: false;
        readonly message: "schedule does not belong to current user scope";
    };
    readonly "attachment/not-found": {
        readonly retryable: false;
        readonly message: "attachment or upload session not found";
    };
    readonly "attachment/expired": {
        readonly retryable: false;
        readonly message: "attachment staging upload expired";
    };
    readonly "attachment/too-large": {
        readonly retryable: false;
        readonly message: "attachment exceeds maximum file size";
    };
    readonly "attachment/quota-exceeded": {
        readonly retryable: false;
        readonly message: "user sandbox storage quota exceeded";
    };
    readonly "attachment/mime-not-allowed": {
        readonly retryable: false;
        readonly message: "attachment MIME type is not allowed";
    };
    readonly "attachment/invalid-chunk": {
        readonly retryable: false;
        readonly message: "attachment chunk sequence, encoding, or digest invalid";
    };
    readonly "attachment/conflict": {
        readonly retryable: false;
        readonly message: "attachment uploadId is already in use";
    };
    readonly "deliverable/not-found": {
        readonly retryable: false;
        readonly message: "deliverable not found";
    };
    readonly "deliverable/forbidden": {
        readonly retryable: false;
        readonly message: "deliverable access denied";
    };
    readonly "deliverable/invalid-range": {
        readonly retryable: false;
        readonly message: "deliverable read offset or length invalid";
    };
    readonly "file/not-found": {
        readonly retryable: false;
        readonly message: "task file snapshot not found";
    };
    readonly "file/not-ready": {
        readonly retryable: false;
        readonly message: "task file snapshot is not ready";
    };
    readonly "file/conflict": {
        readonly retryable: false;
        readonly message: "task file source version or digest changed";
    };
    readonly "file/too-large": {
        readonly retryable: false;
        readonly message: "task file exceeds the snapshot size limit";
    };
    readonly "file/type-denied": {
        readonly retryable: false;
        readonly message: "task file type is not allowed for snapshots";
    };
    readonly "file/quota-exceeded": {
        readonly retryable: false;
        readonly message: "task file snapshot quota exceeded";
    };
    readonly "capability/unavailable": {
        readonly retryable: false;
        readonly message: "capability pack is not available on this runtime";
    };
    readonly "capability/forbidden": {
        readonly retryable: false;
        readonly message: "capability is permanently forbidden on bot-runtime";
    };
    readonly "search/quota-exceeded": {
        readonly retryable: false;
        readonly message: "daily search quota exceeded";
    };
    readonly "search/timeout": {
        readonly retryable: true;
        readonly message: "search backend timed out";
    };
    readonly "search/failed": {
        readonly retryable: true;
        readonly message: "search backend failed";
    };
    readonly "computer/unavailable": {
        readonly retryable: true;
        readonly message: "Mac computer daemon is unavailable or disabled";
    };
    readonly "computer/permission-missing": {
        readonly retryable: false;
        readonly message: "macOS Screen Recording or Accessibility TCC permission is missing";
    };
    readonly "computer/screen-locked": {
        readonly retryable: false;
        readonly message: "Mac screen is locked; GUI control is unavailable";
    };
    readonly "computer/host-busy": {
        readonly retryable: true;
        readonly message: "host user is actively using Mac; Bot yielded";
    };
    readonly "computer/blocked-app": {
        readonly retryable: false;
        readonly message: "target or foreground application is protected by sensitive-app policy";
    };
    readonly "computer/takeover-active": {
        readonly retryable: false;
        readonly message: "human takeover is active; Bot GUI input is suspended";
    };
    readonly "computer/model-no-vision": {
        readonly retryable: false;
        readonly message: "selected model does not support image input for computer GUI control";
    };
    readonly "computer/exec-denied": {
        readonly retryable: false;
        readonly message: "host command rejected by security policy";
    };
    readonly "computer/exec-timeout": {
        readonly retryable: true;
        readonly message: "host command timed out";
    };
    readonly "computer/busy-by-other-bot": {
        readonly retryable: true;
        readonly message: "another Bot is currently using the Mac virtual display";
    };
    readonly "memory/not-found": {
        readonly retryable: false;
        readonly message: "memory item not found";
    };
    readonly "memory/locked": {
        readonly retryable: false;
        readonly message: "memory item is locked and cannot be automatically modified";
    };
    readonly "memory/limit-exceeded": {
        readonly retryable: false;
        readonly message: "maximum memory items reached for this scope";
    };
    readonly "memory/secret-rejected": {
        readonly retryable: false;
        readonly message: "memory content appears to contain credentials or secrets";
    };
    readonly "thread/not-found": {
        readonly retryable: false;
        readonly message: "thread not found";
    };
    readonly "thread/forbidden": {
        readonly retryable: false;
        readonly message: "thread does not belong to current bot and account scope";
    };
    readonly "thread/has-active-schedules": {
        readonly retryable: false;
        readonly message: "thread has active schedules; pause or delete them first";
    };
    readonly "thread/cannot-delete-main": {
        readonly retryable: false;
        readonly message: "main thread cannot be deleted; clear its context instead";
    };
    readonly "thread/limit-exceeded": {
        readonly retryable: false;
        readonly message: "maximum threads reached for this bot";
    };
    readonly "skill/not-found": {
        readonly retryable: false;
        readonly message: "skill not found";
    };
    readonly "group/not-found": {
        readonly retryable: false;
        readonly message: "group not found";
    };
    readonly "group/forbidden": {
        readonly retryable: false;
        readonly message: "group access is forbidden";
    };
    readonly "group/limit-exceeded": {
        readonly retryable: false;
        readonly message: "group limit exceeded";
    };
    readonly "group/member-invalid": {
        readonly retryable: false;
        readonly message: "group member is unavailable or invalid";
    };
    readonly "group/busy": {
        readonly retryable: true;
        readonly message: "group already has an active chain";
    };
    readonly "group/conflict": {
        readonly retryable: false;
        readonly message: "group revision or request conflicts";
    };
    readonly "group/invite-invalid": {
        readonly retryable: false;
        readonly message: "group invitation is unavailable";
    };
    readonly "group/owner-must-dissolve": {
        readonly retryable: false;
        readonly message: "the owner must dissolve the group to leave";
    };
    readonly "skill/conflict": {
        readonly retryable: false;
        readonly message: "managed skill settings changed; reload and try again";
    };
    readonly "skill/limit-exceeded": {
        readonly retryable: false;
        readonly message: "maximum private skills reached for this account";
    };
    readonly "skill/invalid": {
        readonly retryable: false;
        readonly message: "skill definition is invalid or contains disallowed content";
    };
    readonly "connector/target-blocked": {
        readonly retryable: false;
        readonly message: "destination is blocked by connector network policy";
    };
    readonly "connector/auth-failed": {
        readonly retryable: false;
        readonly message: "connector credentials were rejected";
    };
    readonly "connector/connect-failed": {
        readonly retryable: true;
        readonly message: "connector request could not be completed";
    };
    readonly "connector/not-connected": {
        readonly retryable: false;
        readonly message: "connector is disconnected or needs authorization";
    };
    readonly "connector/conflict": {
        readonly retryable: false;
        readonly message: "connector settings changed; reload and try again";
    };
    readonly "connector/limit-exceeded": {
        readonly retryable: false;
        readonly message: "maximum connector instances reached";
    };
    readonly "obsidian/unsafe-path": {
        readonly retryable: false;
        readonly message: "path is outside the allowed vault directory or is unsafe";
    };
    readonly "obsidian/quota-exceeded": {
        readonly retryable: false;
        readonly message: "vault or note exceeds the configured size limit";
    };
    readonly "obsidian/sync-failed": {
        readonly retryable: true;
        readonly message: "vault synchronization could not be completed";
    };
    readonly "internal/error": {
        readonly retryable: false;
        readonly message: "bot runtime internal error";
    };
};
export type BotErrorCode = keyof typeof BOT_ERROR_DEFINITIONS;
export declare const BOT_ERROR_CODES: readonly BotErrorCode[];
export type BotHandshakeRejectCode = "protocol/incompatible" | "auth/invalid" | "auth/expired" | "auth/replay" | "auth/node-key-mismatch" | "permission/denied" | "authority/unavailable";
export declare const BOT_HANDSHAKE_REJECT_CODES: readonly BotHandshakeRejectCode[];
export interface BotWireError {
    readonly code: BotErrorCode;
    readonly message: string;
    readonly retryable: boolean;
    readonly details?: Record<string, unknown>;
}
export declare class BotError extends Error {
    readonly code: BotErrorCode;
    readonly retryable: boolean;
    readonly details?: Record<string, unknown>;
    constructor(code: BotErrorCode, message?: string, details?: Record<string, unknown>);
    toWire(): BotWireError;
}
export declare function toBotWireError(error: unknown, fallbackCode?: BotErrorCode): BotWireError;
export type BotResult<T, E extends BotErrorCode = BotErrorCode> = {
    readonly ok: true;
    readonly value: T;
} | {
    readonly ok: false;
    readonly error: E;
};
export declare const BOT_PURPOSES: readonly ["bot-lease", "bot-policy", "bot-login-revocation", "node-proof", "app-proof"];
export type BotPurpose = (typeof BOT_PURPOSES)[number];
export type BotAudience = {
    readonly kind: "bot-node";
    readonly nodeId: string;
} | {
    readonly kind: "device";
    readonly deviceId: string;
} | {
    readonly kind: "platform";
    readonly platformId: string;
};
export interface BotDescriptor {
    readonly botId: string;
    readonly displayName: string;
    readonly description: string;
    readonly avatar: string | null;
    readonly status: BotDefinitionStatus;
    readonly definitionRevision: number;
    readonly allowedModels: readonly string[];
    readonly capabilityPacks: readonly BotCapabilityPack[];
}
export interface BotAuthEpoch {
    readonly account: number;
    readonly node: number;
    readonly registration: number;
    readonly botGrant: number;
}
export interface BotSubject {
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly registrationId: string;
    readonly deviceId: string;
}
export interface BotBindingSubject extends BotSubject {
    readonly groupScope?: BotSharedGroupScope;
    readonly platformId: string;
    readonly platformOrigin: string;
    readonly deviceKeyFingerprint: string;
}
export interface BotBinding extends BotBindingSubject {
    readonly schemaVersion: 1;
    readonly bindingId: string;
    readonly transport: BotTransportKind;
    readonly socketUrl: string;
    readonly tlsSpkiSha256B64: string | null;
    readonly nodePublicKey: string;
    readonly nodeKeyFingerprint: string;
    readonly definitionRevision: number;
    readonly grantEpoch: number;
    readonly leaseId: string;
    readonly expiresAt: number;
}
export interface BotLease extends BotSubject {
    readonly groupScope?: BotSharedGroupScope;
    readonly schemaVersion: 1;
    readonly leaseId: string;
    readonly loginSessionId: string;
    readonly deviceKeyFingerprint: string;
    readonly authEpoch: BotAuthEpoch;
    readonly policyRevision: number;
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly loginAbsoluteExpiresAt: number;
}
export interface BotGrantEntry {
    readonly botId: string;
    readonly accountId: string;
    readonly role: BotGrantRole;
    readonly status: BotGrantStatus;
    readonly grantEpoch: number;
}
export interface BotDefinitionPolicyEntry {
    readonly botId: string;
    readonly status: BotDefinitionStatus;
    readonly definitionRevision: number;
    readonly allowedModels: readonly string[];
    readonly capabilityPacks?: readonly BotCapabilityPack[];
}
export interface BotSubjectEpochEntry extends BotSubject {
    readonly devicePublicKey: string;
    readonly deviceKeyFingerprint: string;
    readonly authEpoch: BotAuthEpoch;
    readonly accountStatus: BotAccountStatus;
    readonly registrationStatus: BotNodeStatus;
    readonly registrationApproval: BotApprovalStatus;
}
export interface BotLoginRevocation {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly accountId: string;
    readonly loginSessionId: string;
    readonly operationId: string;
    readonly revokedAt: number;
    readonly maxIssuedLeaseExpiresAt: number;
    readonly retainUntil: number;
}
export interface BotSharedGroupMember {
    readonly accountId: string;
    readonly role: "owner" | "member";
    readonly displayName: string;
    readonly accountEpoch: number;
    readonly memberEpoch: number;
}
export interface BotSharedGroupPolicy {
    readonly groupId: string;
    readonly ownerAccountId: string;
    readonly title: string;
    readonly groupEpoch: number;
    readonly membershipRevision: number;
    readonly members: readonly BotSharedGroupMember[];
    readonly botIds: readonly string[];
}
export interface BotSharedGroupScope {
    readonly groupId: string;
    readonly groupEpoch: number;
    readonly memberEpoch: number;
}
export interface BotLocalReviewSettings {
    readonly revision: number;
    readonly enabled: boolean;
    readonly reviewerKey: string | null;
    readonly accountIds: readonly string[];
}
export interface BotNodePolicySnapshot {
    readonly localReview?: BotLocalReviewSettings;
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly policyRevision: number;
    readonly nodeEpoch: number;
    readonly nodeStatus: BotNodeStatus;
    readonly nodeApproval: BotApprovalStatus;
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly bots: readonly BotDefinitionPolicyEntry[];
    readonly grants: readonly BotGrantEntry[];
    readonly accountPolicies: readonly BotAccountPolicyEntry[];
    readonly subjectEpochs: readonly BotSubjectEpochEntry[];
    readonly revokedLoginSessions: readonly BotLoginRevocation[];
    readonly sharedGroups?: readonly BotSharedGroupPolicy[];
    readonly sharedGroupsExpiresAt?: number;
}
export interface BotHandshakeChallenge {
    readonly schemaVersion: 1;
    readonly challengeId: string;
    readonly nonce: string;
    readonly purpose: "bot-handshake";
    readonly issuer: string;
    readonly audience: BotAudience;
    readonly subject: BotSubject;
    readonly origin: string;
    readonly path: typeof BOT_PROTOCOL_PATH;
    readonly offerDigest: string;
    readonly connectionNonce: string;
    readonly loginSessionId: string;
    readonly leaseId: string;
    readonly bindingId: string;
    readonly issuedAt: number;
    readonly expiresAt: number;
}
export interface BotProof {
    readonly schemaVersion: 1;
    readonly challenge: BotHandshakeChallenge;
    readonly keyFingerprint: string;
}
export interface BotSignedPayloadMap {
    "bot-lease": BotLease;
    "bot-policy": BotNodePolicySnapshot;
    "bot-login-revocation": BotLoginRevocation;
    "node-proof": BotProof;
    "app-proof": BotProof;
}
export type BotSigned<P extends BotPurpose = BotPurpose> = P extends BotPurpose ? {
    readonly schemaVersion: 1;
    readonly purpose: P;
    readonly issuer: string;
    readonly audience: BotAudience;
    readonly kid: string;
    readonly payload: BotSignedPayloadMap[P];
    readonly signature: string;
} : never;
export type BotUnsigned<P extends BotPurpose = BotPurpose> = P extends BotPurpose ? Omit<BotSigned<P>, "signature"> : never;
export interface BotLimits {
    readonly maxFrameBytes: number;
    readonly maxAttachmentBytes: number;
    readonly maxAttachmentChunkBytes: number;
    readonly maxDeliverableChunkBytes: number;
    readonly confirmationTtlMs: number;
}
export interface BotAttachmentRef {
    readonly attachmentId: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly bytes: number;
    readonly sha256: string;
}
export interface BotDeliverableSummary {
    readonly deliverableId: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly createdAt: number;
}
export interface BotDeliverableChunk {
    readonly deliverableId: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly offset: number;
    readonly length: number;
    readonly data: string;
    readonly eof: boolean;
}
export interface BotPendingConfirmation {
    /** Server attestation for a live turn started without private approvals. */
    readonly legacyLive?: true;
    readonly confirmId: string;
    readonly turnId: string;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly title: string;
    readonly summary: string;
    readonly argsDigest: string;
    readonly argsPreview: Record<string, unknown>;
    /** Optional. Only `true` for L2 `bot_computer_exec` when server policy permits a turn-scoped grant. */
    readonly allowTurnGrant?: boolean;
    readonly createdAt: number;
    readonly expiresAt: number;
}
export type BotConfirmGrantScope = "once" | "turn";
export type BotConfirmDecision = {
    readonly approved: true;
    readonly grantScope?: BotConfirmGrantScope;
} | {
    readonly approved: false;
    readonly reason?: string;
};
export interface BotActiveTurnSnapshot {
    readonly turnId: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly status: "running" | "awaiting_confirmation";
    readonly model: string;
    readonly startedAt: number;
    readonly lastSeq: number;
}
export interface BotTurnUsage {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
}
export type BotDispatchReceiptMilestone = "needs_user" | "succeeded" | "turn_end" | "failed" | "interrupted" | "cancelled";
export interface BotDispatchReceiptMeta {
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly milestone: BotDispatchReceiptMilestone;
    readonly hostId: string;
    readonly hostName: string;
    readonly workspaceName: string;
    readonly sessionId?: string;
    readonly files?: readonly {
        readonly ref: string;
        readonly name: string;
    }[];
    readonly verifiedAt?: number;
}
export interface BotHistoryItemError {
    readonly code: string;
    readonly message: string;
}
export interface BotHistoryItem {
    readonly messageId: string;
    readonly role: "user" | "assistant" | "system" | "tool";
    readonly text: string;
    readonly createdAt: number;
    /** Durable server-bound turn identifier for assistant replies (never inferred on client). */
    readonly turnId?: string;
    readonly sources?: readonly BotTurnSource[];
    readonly connectorHints?: readonly BotConnectorHint[];
    readonly memoryEvents?: readonly BotMemoryChangeEvent[];
    readonly dshDispatches?: readonly BotDshDispatchReceipt[];
    /** Controlled follow-up receipt emitted on authoritative task milestones (no LLM turn). */
    readonly dispatchReceipt?: BotDispatchReceiptMeta;
    /** Only with `bot/v1/thread-suggest`, on assistant items. */
    readonly threadSuggestion?: BotThreadSuggestion;
    /** Persisted failure metadata for user turns that never committed to Mastra memory. */
    readonly turnError?: BotHistoryItemError;
}
export interface BotHistoryPage {
    readonly threadId: string;
    readonly items: readonly BotHistoryItem[];
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
}
export type BotScheduleStatus = "active" | "paused" | "completed" | "revoked" | "deleted";
export interface BotSchedule {
    readonly scheduleId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly name?: string;
    readonly prompt: string;
    readonly cron?: string;
    readonly runAt?: number;
    readonly endAt?: number;
    readonly timezone?: string;
    readonly status: BotScheduleStatus;
    readonly nextFireAt?: number;
    readonly lastFireAt?: number;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export type BotWebFeatureState = "available" | "unconfigured" | "disabled";
export interface BotChatFeatures {
    readonly webSearch: BotWebFeatureState;
    readonly webRead: BotWebFeatureState;
    readonly defaultModel: string | null;
    readonly imageModels: readonly string[];
    readonly attachmentMimeTypes: readonly BotChatAttachmentMimeType[];
}
export interface BotContextV1 {
    readonly schemaVersion: 1;
    readonly protocolVersion: typeof BOT_PROTOCOL_VERSION;
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly registrationId: string;
    readonly deviceId: string;
    readonly leaseId: string;
    readonly bindingId: string;
    readonly threadId: string;
    readonly negotiatedCaps: readonly string[];
    readonly limits: BotLimits;
    readonly authEpoch: BotAuthEpoch;
    readonly policyRevision: number;
    readonly leaseExpiresAt: number;
    readonly policyExpiresAt: number;
    readonly selectedModel: string | null;
    readonly modelCatalog: readonly string[];
    /** Present only with {@link BOT_CAP_REASONING}. Models absent from the map have no adjustable effort. */
    readonly modelEfforts?: Readonly<Record<string, readonly BotReasoningEffort[]>>;
    /** Present only with {@link BOT_CAP_REASONING}. `null` means the model default. */
    readonly selectedReasoningEffort?: BotReasoningEffort | null;
    /** Explicit node support for `bot/model/options`. Older runtimes may echo the capability alone. */
    readonly modelOptions?: true;
    /** Explicit node support. Older runtimes can echo the requested capability without supporting it. */
    readonly googleConnection?: true;
    /** Explicit node support for unified connector access (`bot/connector/access`, `bot/connector/changed`). */
    readonly connectorAccess?: true;
    /** Account-wide service policies with no per-Bot overrides. A capability echo alone is insufficient. */
    readonly accountConnectors?: true;
    /** Explicit node support. Requires {@link BOT_CAP_CLI_CONNECTORS}. Only configured connectors are present. */
    readonly cliConnectors?: BotCliConnectorsContext;
    /** Explicit node support. Requires {@link BOT_CAP_MCP_CONNECTIONS}. */
    readonly mcpConnections?: BotMcpConnectionsContext;
    /** Explicit node support. Requires {@link BOT_CAP_MAIL_CONNECTION}. */
    readonly mailConnection?: BotMailConnectionContext;
    readonly gitlabConnection?: true;
    readonly cteamConnection?: true;
    readonly obsidianConnection?: true;
    readonly dshDispatch?: true;
    /** 旧节点可能仅回显能力名，需同时核对本标记与调度能力。 */
    readonly routeOptions?: true;
    readonly pendingDispatch?: true;
    readonly coordView?: true;
    readonly coordTopics?: true;
    /** Explicit private work lookup support, in addition to negotiated threads. */
    readonly workLookup?: true;
    /** Explicit P6 plan projection and item cancellation support. */
    readonly coordPlan?: true;
    readonly chatFollow?: true;
    readonly taskPush?: true;
    readonly personal?: true;
    readonly tasks?: true;
    /** Explicit read-only managed task projection (`bot/task/list`, `bot/task/get`, `bot/task/events`, task-scoped `bot/task/context/read`). Requires {@link BOT_CAP_TASKS_VIEW}. */
    readonly tasksView?: true;
    /** Explicit read-only pending interaction hints & correlation (`interactionKey`, `pending_opened`/`pending_closed`). Requires {@link BOT_CAP_TASK_INTERACTIONS} and {@link tasksView}. */
    readonly taskInteractions?: true;
    /** Explicit read-only task deliverable snapshots (`bot/task/file/*`). Requires {@link BOT_CAP_TASK_FILES} and {@link tasksView}. */
    readonly taskFiles?: true;
    /** Explicit fixed-version task file references; requires {@link BOT_CAP_TASK_FILE_REFS}, {@link taskFiles}, {@link tasksView} and node `dshDispatch.taskFileRefs`. */
    readonly taskFileRefs?: true;
    /** Explicit node offline queue (`bot/task/queue/*`, `queue_item_updated` events). Requires {@link BOT_CAP_TASK_QUEUE} and {@link tasksView}. */
    readonly taskQueue?: true;
    /** Explicit managed task execution (`bot/task/send` and `bot/task/status`). Requires {@link BOT_CAP_TASKS_EXECUTE} and node `dshDispatch.taskWrites`. */
    readonly tasksExecute?: true;
    /** Explicit support for original command proofs. Legacy nodes can echo unknown caps. */
    readonly taskAnchors?: true;
    /** Explicit support for read-only command lookup. */
    readonly taskCommandRead?: true;
    /** P7: negotiated `bot/v1/spaces`; topic routing and `bot/space/*` are available. */
    readonly spaces?: true;
    /** P6 knowledge operations require `spaces`. */
    readonly knowledge?: true;
    /** Catalog, settings and confirmed writes require explicit `bot/v1/knowledge-hub` acceptance. */
    readonly knowledgeHub?: true;
    /** Explicit admin computer control state. Requires {@link BOT_CAP_COMPUTER} plus node and account double-lock. */
    readonly computer?: BotComputerContext;
    /** Explicit node support. Requires {@link BOT_CAP_TURN_STATUS}. */
    readonly turnStatus?: true;
    /** Explicit node support. Requires {@link BOT_CAP_RECENT_HISTORY}. */
    readonly recentHistory?: true;
    /** Explicit node support. Requires {@link BOT_CAP_TURN_SOURCES}. */
    readonly turnSources?: true;
    /** Explicit node support. Requires {@link BOT_CAP_MEMORY}. */
    readonly memory?: BotMemoryContext;
    /** Explicit node support. Requires {@link BOT_CAP_THREADS}. */
    readonly threadsSummary?: BotThreadsContext;
    /** Private extensions require explicit acceptance. Legacy nodes echo unrecognized caps. */
    readonly privateRecords?: true;
    readonly toolTrace?: true;
    readonly privateApproval?: true;
    readonly privateRevise?: true;
    readonly autoReview?: BotReviewStage;
    readonly reviewRouting?: true;
    readonly replyActions?: true;
    readonly dispatchConfig?: true;
    readonly dispatchPlan?: true;
    /** Explicit node support. Requires {@link BOT_CAP_AGENT_PROFILE}. */
    readonly agentProfile?: true;
    /** Explicit node support. Requires {@link BOT_CAP_SKILLS}. */
    readonly skills?: BotSkillsContext;
    /** Explicit node support and current space for bot/v1/managed-skills. */
    readonly managedSkillSpaceId?: string;
    /** Present only after negotiating `bot/v1/groups` on a personal Bot connection. */
    readonly groups?: BotGroupsContext;
    /** Explicit node support. Requires `bot/v1/group-sender-name` and {@link groups}. */
    readonly groupSenderName?: true;
    readonly multiUserGroups?: true;
    /** Present only with {@link BOT_CAP_CHAT_FEATURES}. Verify the field as well as the capability. */
    readonly chatFeatures?: BotChatFeatures;
    readonly capabilityPacks: readonly BotCapabilityPack[];
    readonly activeTurn: BotActiveTurnSnapshot | null;
    readonly pendingConfirmations: readonly BotPendingConfirmation[];
}
export type BotVerify = PlatformVerify;
/** Synchronous SHA-256 hex digest (64 lowercase hex chars), injected per runtime. */
export type BotSha256Hex = (data: Uint8Array) => string;
/** Strict canonical JSON for signed Bot envelopes and offer digests (delegates to platformCanonicalJson). */
export declare function botCanonicalJson(value: unknown): string;
/**
 * Deterministic canonical JSON for arbitrary JSON values (e.g. tool call arguments,
 * turn request digests). Sorts object keys lexicographically, rejects cycles,
 * non-finite numbers, and lone UTF-16 surrogates.
 */
export declare function botValueCanonicalJson(value: unknown): string;
/** Domain-separated binding ID input tuple. Consumers hash UTF-8 bytes with SHA-256. */
export declare function botBindingIdInput(subject: BotBindingSubject): string;
export declare function botBindingIdFromDigest(hex: string): string;
export declare function computeBotBindingId(subject: BotBindingSubject, sha256Hex: BotSha256Hex): string;
export declare function botAuthEpochsEqual(a: BotAuthEpoch, b: BotAuthEpoch): boolean;
export declare function sameBotAudience(a: BotAudience, b: BotAudience): boolean;
export declare function isBotPublicDnsHostname(hostname: string): boolean;
/**
 * Strictly validates a `/bot/v1` WebSocket URL per ADR-1:
 * - `public-wss`: canonical `wss://<public-dns>[:port]/bot/v1` (rejects IPs, `.ts.net`,
 *   reserved suffixes, userinfo, query, fragment, non-canonical `:443`, wrong path).
 * - `tailnet-wss`: canonical `wss://<tailnet-host>[:port]/bot/v1` using `isTailnetHost`.
 */
export declare function parseBotSocketUrl(value: unknown, transport: BotTransportKind): string | null;
export declare function isValidBotSocketUrl(value: unknown, transport: BotTransportKind): boolean;
export type Check = (value: unknown) => boolean;
export declare const isPlainRecord: (value: unknown) => value is Record<string, unknown>;
export { literal, positiveInt };
export declare const oneOf: (values: readonly string[]) => Check;
export declare const nullable: (check: Check) => Check;
export declare const shortText: Check;
export { isBotNodeId };
export declare const isBotId: (v: unknown) => v is string;
export declare const isBotBindingId: (v: unknown) => v is string;
export declare const isAccountId: Check;
export declare const isRegistrationId: Check;
export declare const isLeaseId: Check;
export declare const isOperationId: Check;
export declare const isChallengeId: Check;
export declare const isDeviceId: Check;
export { isModelId, isSha256Hex };
export declare const isSpkiB64: Check;
export declare const isCapName: Check;
export declare const checkArray: <T = unknown>(check: Check, key?: (item: T) => string, max?: number) => Check;
export declare const checkLifetime: (v: {
    issuedAt: number;
    expiresAt: number;
}, maxMs: number) => boolean;
export declare const checkBotAuthEpoch: Check;
export declare const checkBotCapabilityPack: Check;
export declare const checkBotBinding: Check;
export declare const checkBotModelMetadata: Check;
export declare const checkBotNodeCapabilitiesReport: Check;
export declare const checkBotAccountPermissions: Check;
export declare const checkBotAccountQuotas: Check;
export declare const checkBotAccountPolicyEntry: Check;
export declare const parseBotModelMetadata: (v: unknown) => BotModelMetadata | null;
export declare const parseBotNodeCapabilitiesReport: (v: unknown) => BotNodeCapabilitiesReport | null;
export declare const parseBotAccountPermissions: (v: unknown) => BotAccountPermissions | null;
export declare const parseBotAccountQuotas: (v: unknown) => BotAccountQuotas | null;
export declare const parseBotAccountPolicyEntry: (v: unknown) => BotAccountPolicyEntry | null;
export declare function checkBotSharedGroupScope(value: unknown): value is BotSharedGroupScope;
export declare function sameBotSharedGroupScope(a: BotSharedGroupScope | undefined, b: BotSharedGroupScope | undefined): boolean;
export declare function isBotSharedGroupTitle(value: unknown): value is string;
export declare function isBotSharedGroupBotIds(value: unknown): value is readonly string[];
export declare function checkBotSharedGroupPolicy(value: unknown): value is BotSharedGroupPolicy;
export declare function checkBotLocalReviewSettings(v: unknown): v is BotLocalReviewSettings;
export declare const checkBotSigned: Check;
export declare const parseBotBinding: (v: unknown) => BotBinding | null;
export declare const parseBotLease: (v: unknown) => BotLease | null;
export declare const parseBotLoginRevocation: (v: unknown) => BotLoginRevocation | null;
export declare const parseBotNodePolicySnapshot: (v: unknown) => BotNodePolicySnapshot | null;
export declare const parseBotHandshakeChallenge: (v: unknown) => BotHandshakeChallenge | null;
export declare const parseBotProof: (v: unknown) => BotProof | null;
export declare const parseBotSigned: (v: unknown) => BotSigned | null;
/** Canonical UTF-8 signing bytes: UTF8(botCanonicalJson(envelope without signature)). */
export declare function botSigningBytes(value: BotUnsigned | BotSigned): Uint8Array;
export declare function botSignedLifetime(signed: BotSigned): {
    issuedAt: number;
    expiresAt: number;
};
export interface BotVerifySignedContext<P extends BotPurpose> {
    readonly purpose: P;
    readonly issuer: string;
    readonly audience: BotAudience;
    /** Effective trusted keyset (see `trustEffectiveKeyset`). */
    readonly keyset: TrustKeyset;
    readonly time: PlatformTime;
    readonly verify: BotVerify;
}
export declare function verifyBotSigned<P extends "bot-lease" | "bot-policy" | "bot-login-revocation">(value: unknown, context: BotVerifySignedContext<P>): BotResult<BotSigned<P>, BotHandshakeRejectCode>;
export declare const safeDisplayName: Check;
export declare const checkBotDescriptor: Check;
export declare const parseBotDescriptor: (v: unknown) => BotDescriptor | null;
export declare const checkBotPersonalLegacyInstructions: Check;
export declare const checkBotPersonalInstructions: Check;

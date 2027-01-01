/** Shared Bot identities, signed envelopes, and business data types. */
import { type BotCliConnectorsContext } from "./bot-cli-connectors.ts";
import type { BotComputerContext } from "./bot-computer.ts";
import type { BotReviewStage } from "./bot-auto-review.ts";
import { isBotReviewerKey, isModelId, isSha256Hex, literal, positiveInt } from "./bot-fields.ts";
import { BOT_DSH_MAX_HOSTS, checkBotDshHostSummary, type BotDshDispatchReceipt, type BotDshHostSummary } from "./bot-dsh.ts";
import { type BotMailConnectionContext } from "./bot-mail.ts";
import { type BotMcpConnectionsContext } from "./bot-mcp.ts";
import { type BotMemoryChangeEvent, type BotMemoryContext } from "./bot-memory.ts";
import { type BotSkillsContext } from "./bot-skills.ts";
import { checkBotAccountSpacePolicy, type BotAccountSpacePolicy } from "./bot-spaces.ts";
import { type BotGroupsContext } from "./bot-groups.ts";
import { BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_TITLE, isBotGroupId } from "./bot-group-base.ts";
import { type BotThreadSuggestion, type BotThreadsContext } from "./bot-threads.ts";
import { type BotConnectorHint, type BotTurnSource } from "./bot-turn-sources.ts";
import { platformDataSnapshot, platformParseData } from "./platform-data.ts";
import { type PlatformTime, type PlatformVerify, checkPlatformWindow, platformCanonicalJson } from "./platform-sign.ts";
import {
  PLATFORM_CHALLENGE_LIFETIME_MS,
  PLATFORM_MAX_LIFETIME_MS,
  PLATFORM_MAX_REVOCATIONS,
  PLATFORM_REPLAY_RETENTION_MS,
  isBotNodeId,
  isPlatformBase64url,
  isPublicPlatformOrigin,
  platformExact,
  platformInteger,
} from "./platform.ts";
import { isTailnetHost } from "./tailnet.ts";
import { type TrustKeyset, authorizeTrustKey, parseTrustKeyset } from "./trust-keys.ts";
import { b64urlDecode, utf8 } from "./util.ts";

// ---------------------------------------------------------------------------
// Protocol constants & defaults
// ---------------------------------------------------------------------------

export const BOT_PROTOCOL_VERSION = "bot/v1" as const;
export const BOT_PROTOCOL_PATH = "/bot/v1" as const;
export const BOT_SCHEMA_VERSION = 1 as const;
/** Max fixed-version file reference ids selected by one explicit target task input. */
export const BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT = 8;

export const BOT_CAP_MULTI_USER_GROUPS = "bot/v1/multi-user-groups";
export const BOT_SHARED_GROUP_ANCHOR = "shared-group";
export const BOT_SHARED_GROUP_POLICY_TTL_MS = 25_000;
export const BOT_SHARED_GROUP_MAX_MEMBERS = 16;
export const BOT_SHARED_GROUP_MAX_PER_ACCOUNT = 16;
export const BOT_SHARED_GROUP_MAX_PER_NODE = 256;

export const BOT_CAP_CORE = "bot/v1/core" as const;
export const BOT_CAP_SEARCH = "bot/v1/search" as const;
export const BOT_CAP_BROWSER = "bot/v1/browser" as const;
export const BOT_CAP_SCHEDULES = "bot/v1/schedules" as const;
export const BOT_CAP_ATTACHMENTS = "bot/v1/attachments" as const;
export const BOT_CAP_CHAT_FEATURES = "bot/v1/chat-features" as const;
export const BOT_CAP_CONFIRMATIONS = "bot/v1/confirmations" as const;
export const BOT_CAP_PERSONAL_SETTINGS = "bot/v1/personal-settings" as const;
export const BOT_CAP_TURN_STATUS = "bot/v1/turn-status" as const;
export const BOT_CAP_RECENT_HISTORY = "bot/v1/recent-history" as const;
/**
 * Optional. When negotiated, the context may carry per-model reasoning efforts and the stored selection,
 * and `bot/model/set` accepts `reasoningEffort`. Without it neither field appears (older Apps validate the
 * context as an exact record).
 */
export const BOT_CAP_REASONING = "bot/v1/reasoning" as const;
export const BOT_CAP_MODEL_OPTIONS = "bot/v1/model-options" as const;
/**
 * Optional. When negotiated, `bot/personal/settings/{get,set}` supports extended agent profile fields
 * (`personaPreset`, `memoryEnabled`, `inheritAccountMemory`, `disabledSkillIds`) and 8,000-char instructions.
 */
export const BOT_CAP_AGENT_PROFILE = "bot/v1/agent-profile" as const;

export const BOT_REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type BotReasoningEffort = (typeof BOT_REASONING_EFFORTS)[number];

export const BOT_PERSONA_PRESETS = ["default", "companion", "assistant", "expert", "concise", "custom"] as const;
export type BotPersonaPreset = (typeof BOT_PERSONA_PRESETS)[number];

export function isBotPersonaPreset(value: unknown): value is BotPersonaPreset {
  return typeof value === "string" && (BOT_PERSONA_PRESETS as readonly string[]).includes(value);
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
] as const;
export const BOT_PERSONAL_AVATAR_COLORS = ["slate", "blue", "teal", "amber", "rose", "violet"] as const;
export type BotPersonalAvatar = `${(typeof BOT_PERSONAL_AVATAR_SHAPES)[number]}:${(typeof BOT_PERSONAL_AVATAR_COLORS)[number]}`;
export const BOT_PERSONAL_DEFAULT_AVATAR: BotPersonalAvatar = "whale:blue";

export function isBotPersonalAvatar(value: unknown): value is BotPersonalAvatar {
  if (typeof value !== "string") return false;
  return BOT_PERSONAL_AVATAR_SHAPES.some(shape =>
    BOT_PERSONAL_AVATAR_COLORS.some(color => value === `${shape}:${color}`));
}

export const BOT_CAPABILITY_PACKS = ["core", "search", "browser", "media-openfilm"] as const;
export type BotCapabilityPack = (typeof BOT_CAPABILITY_PACKS)[number];

export type BotTransportKind = "public-wss" | "tailnet-wss";
export type BotGrantRole = "manager" | "user";
export type BotGrantStatus = "enabled" | "disabled" | "revoked";
export type BotDefinitionStatus = "enabled" | "disabled";
export type BotNodeStatus = "enabled" | "disabled" | "revoked";
export type BotApprovalStatus = "pending" | "approved" | "rejected";
export type BotAccountStatus = "active" | "disabled";
export type BotTurnTerminalStatus = "completed" | "cancelled" | "failed" | "incomplete" | "unknown";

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
] as const;

// The broader upload list remains valid for existing attachment references and older nodes.
export const BOT_CHAT_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const BOT_CHAT_DOCUMENT_MIME_TYPES = [
  "text/plain", "text/markdown", "text/csv", "application/json", "application/pdf",
] as const;
export const BOT_CHAT_ATTACHMENT_MIME_TYPES = [...BOT_CHAT_IMAGE_MIME_TYPES, ...BOT_CHAT_DOCUMENT_MIME_TYPES] as const;
export type BotChatAttachmentMimeType = typeof BOT_CHAT_ATTACHMENT_MIME_TYPES[number];
export const BOT_MODEL_INPUT_MODALITIES = ["text", "image"] as const;
export type BotModelInputModality = typeof BOT_MODEL_INPUT_MODALITIES[number];

export function isBotChatImageMimeType(value: string): value is typeof BOT_CHAT_IMAGE_MIME_TYPES[number] {
  return (BOT_CHAT_IMAGE_MIME_TYPES as readonly string[]).includes(value);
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
} as const;

export const BOT_MAX_BOTS_PER_NODE = 256;
export const BOT_MAX_GRANTS = 10_000;
export const BOT_MAX_SUBJECT_EPOCHS = 10_000;
export const BOT_MAX_REVOCATIONS = PLATFORM_MAX_REVOCATIONS;
export const BOT_MAX_MODELS_PER_BOT = 64;
export const BOT_MAX_MODELS_PER_NODE = 256;
export const BOT_MAX_ACCOUNT_POLICIES = 10_000;
export const BOT_MAX_USAGE_ACCOUNTS = 10_000;

export const BOT_MODEL_SOURCES = ["config", "discovered"] as const;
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

export const BOT_QUOTA_BOUNDS = {
  maxDailyTokens: { min: 1, max: 1_000_000_000 },
  maxDailyTurns: { min: 1, max: 100_000 },
  maxDailySearches: { min: 1, max: 100_000 },
  maxDailyBrowserPages: { min: 1, max: 100_000 },
  maxBrowserMinutesPerTurn: { min: 1, max: 60 },
  maxActiveSchedules: { min: 1, max: 100 },
  minScheduleIntervalSec: { min: 60, max: 86_400 },
} as const;

export const DEFAULT_BOT_ACCOUNT_PERMISSIONS: BotAccountPermissions = {
  search: true,
  browser: false,
  schedules: true,
  connectors: false,
};

export const DEFAULT_BOT_ACCOUNT_QUOTAS: BotAccountQuotas = {
  maxDailyTokens: 200_000,
  maxDailyTurns: 100,
  maxDailySearches: 50,
  maxDailyBrowserPages: 100,
  maxBrowserMinutesPerTurn: 5,
  maxActiveSchedules: 5,
  minScheduleIntervalSec: 1_800,
};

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

// ---------------------------------------------------------------------------
// Deterministic scope key helpers
// ---------------------------------------------------------------------------

export function botAgentId(botId: string): string {
  return `bot:${botId}`;
}

export function botResourceId(botId: string, accountId: string): string {
  return `${botId}:${accountId}`;
}

export function botMainThreadId(botId: string, accountId: string): string {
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
} as const;

export type BotErrorCode = keyof typeof BOT_ERROR_DEFINITIONS;

export const BOT_ERROR_CODES = Object.keys(BOT_ERROR_DEFINITIONS) as readonly BotErrorCode[];

export type BotHandshakeRejectCode =
  | "protocol/incompatible"
  | "auth/invalid"
  | "auth/expired"
  | "auth/replay"
  | "auth/node-key-mismatch"
  | "permission/denied"
  | "authority/unavailable";

export const BOT_HANDSHAKE_REJECT_CODES: readonly BotHandshakeRejectCode[] = [
  "protocol/incompatible",
  "auth/invalid",
  "auth/expired",
  "auth/replay",
  "auth/node-key-mismatch",
  "permission/denied",
  "authority/unavailable",
] as const;

export interface BotWireError {
  readonly code: BotErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
}

export class BotError extends Error {
  readonly code: BotErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(code: BotErrorCode, message?: string, details?: Record<string, unknown>) {
    const def = BOT_ERROR_DEFINITIONS[code];
    super(message ?? def.message);
    this.name = "BotError";
    this.code = code;
    this.retryable = def.retryable;
    this.details = details;
  }

  toWire(): BotWireError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export function toBotWireError(error: unknown, fallbackCode: BotErrorCode = "internal/error"): BotWireError {
  if (error instanceof BotError) return error.toWire();
  if (error instanceof Error) return new BotError(fallbackCode, error.message).toWire();
  return new BotError(fallbackCode, String(error)).toWire();
}

export type BotResult<T, E extends BotErrorCode = BotErrorCode> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

// ---------------------------------------------------------------------------
// Identity, authorization & signed envelope types (separate from PlatformPurpose/Audience)
// ---------------------------------------------------------------------------

export const BOT_PURPOSES = [
  "bot-lease",
  "bot-policy",
  "bot-login-revocation",
  "node-proof",
  "app-proof",
] as const;

export type BotPurpose = (typeof BOT_PURPOSES)[number];

export type BotAudience =
  | { readonly kind: "bot-node"; readonly nodeId: string }
  | { readonly kind: "device"; readonly deviceId: string }
  | { readonly kind: "platform"; readonly platformId: string };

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

export type BotSigned<P extends BotPurpose = BotPurpose> = P extends BotPurpose
  ? {
      readonly schemaVersion: 1;
      readonly purpose: P;
      readonly issuer: string;
      readonly audience: BotAudience;
      readonly kid: string;
      readonly payload: BotSignedPayloadMap[P];
      readonly signature: string;
    }
  : never;

export type BotUnsigned<P extends BotPurpose = BotPurpose> = P extends BotPurpose
  ? Omit<BotSigned<P>, "signature">
  : never;

// ---------------------------------------------------------------------------
// Business domain data structures
// ---------------------------------------------------------------------------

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

export type BotConfirmDecision =
  | { readonly approved: true; readonly grantScope?: BotConfirmGrantScope }
  | { readonly approved: false; readonly reason?: string };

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

export type BotDispatchReceiptMilestone =
  | "needs_user"
  | "succeeded"
  | "turn_end"
  | "failed"
  | "interrupted"
  | "cancelled";

export interface BotDispatchReceiptMeta {
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly milestone: BotDispatchReceiptMilestone;
  readonly hostId: string;
  readonly hostName: string;
  readonly workspaceName: string;
  readonly sessionId?: string;
  readonly files?: readonly { readonly ref: string; readonly name: string }[];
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

// ---------------------------------------------------------------------------
// Crypto callback types & canonical JSON / binding helpers
// ---------------------------------------------------------------------------

export type BotVerify = PlatformVerify;
/** Synchronous SHA-256 hex digest (64 lowercase hex chars), injected per runtime. */
export type BotSha256Hex = (data: Uint8Array) => string;

/** Strict canonical JSON for signed Bot envelopes and offer digests (delegates to platformCanonicalJson). */
export function botCanonicalJson(value: unknown): string {
  return platformCanonicalJson(value);
}

/**
 * Deterministic canonical JSON for arbitrary JSON values (e.g. tool call arguments,
 * turn request digests). Sorts object keys lexicographically, rejects cycles,
 * non-finite numbers, and lone UTF-16 surrogates.
 */
export function botValueCanonicalJson(value: unknown): string {
  const active = new Set<object>();
  let budget = 0;
  function encode(v: unknown, depth: number): string {
    if (++budget > 262_144 || depth > 32) throw new TypeError("Invalid bot canonical value budget");
    if (v === null || typeof v === "boolean") return JSON.stringify(v);
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw new TypeError("Non-finite number in canonical JSON");
      return JSON.stringify(Object.is(v, -0) ? 0 : v);
    }
    if (typeof v === "string") {
      for (let i = 0; i < v.length; i++) {
        const c = v.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          const n = v.charCodeAt(++i);
          if (!(n >= 0xdc00 && n <= 0xdfff)) throw new TypeError("Lone surrogate in canonical JSON");
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          throw new TypeError("Lone surrogate in canonical JSON");
        }
      }
      return JSON.stringify(v);
    }
    if (!v || typeof v !== "object" || active.has(v)) {
      throw new TypeError("Invalid bot canonical object");
    }
    active.add(v);
    let out: string;
    if (Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Array.prototype || v.length > 10_000) {
        throw new TypeError("Invalid bot canonical array");
      }
      const parts: string[] = [];
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) {
          throw new TypeError("Invalid bot canonical array element");
        }
        parts.push(encode(d.value, depth + 1));
      }
      out = `[${parts.join(",")}]`;
    } else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError("Invalid bot canonical plain object");
      }
      const keys = Reflect.ownKeys(v);
      const stringKeys: string[] = [];
      for (const k of keys) {
        if (typeof k !== "string") throw new TypeError("Symbol key in canonical JSON");
        const d = Object.getOwnPropertyDescriptor(v, k);
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) {
          throw new TypeError("Accessor property in canonical JSON");
        }
        if (d.value !== undefined) stringKeys.push(k);
      }
      stringKeys.sort();
      out = `{${stringKeys
        .map(k => `${JSON.stringify(k)}:${encode((v as Record<string, unknown>)[k], depth + 1)}`)
        .join(",")}}`;
    }
    active.delete(v);
    return out;
  }
  const result = encode(value, 0);
  if (utf8(result).length > 1_048_576) throw new TypeError("Bot canonical value too large");
  return result;
}

/** Domain-separated binding ID input tuple. Consumers hash UTF-8 bytes with SHA-256. */
export function botBindingIdInput(subject: BotBindingSubject): string {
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

export function botBindingIdFromDigest(hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError("invalid bot binding digest");
  return `bb_${hex.slice(0, 32)}`;
}

export function computeBotBindingId(subject: BotBindingSubject, sha256Hex: BotSha256Hex): string {
  return botBindingIdFromDigest(sha256Hex(utf8(botBindingIdInput(subject))));
}

export function botAuthEpochsEqual(a: BotAuthEpoch, b: BotAuthEpoch): boolean {
  return (
    a.account === b.account &&
    a.node === b.node &&
    a.registration === b.registration &&
    a.botGrant === b.botGrant
  );
}

export function sameBotAudience(a: BotAudience, b: BotAudience): boolean {
  return (
    (a.kind === "bot-node" && b.kind === "bot-node" && a.nodeId === b.nodeId) ||
    (a.kind === "device" && b.kind === "device" && a.deviceId === b.deviceId) ||
    (a.kind === "platform" && b.kind === "platform" && a.platformId === b.platformId)
  );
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
] as const;

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PUBLIC_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const IPV4_LITERAL_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function isBotPublicDnsHostname(hostname: string): boolean {
  if (typeof hostname !== "string") return false;
  const lower = hostname.toLowerCase();
  if (!lower || lower.length > 253 || lower.startsWith(".") || lower.endsWith(".")) return false;
  if (lower.includes(":") || lower.startsWith("[") || lower.endsWith("]")) return false;
  if (IPV4_LITERAL_RE.test(lower)) return false;
  if (lower === "localhost" || BLOCKED_PUBLIC_DNS_SUFFIXES.some(suffix => lower.endsWith(suffix))) {
    return false;
  }
  const labels = lower.split(".");
  if (labels.length < 2) return false;
  if (!labels.every(label => DNS_LABEL_RE.test(label))) return false;
  const tld = labels[labels.length - 1]!;
  return PUBLIC_TLD_RE.test(tld);
}

/**
 * Strictly validates a `/bot/v1` WebSocket URL per ADR-1:
 * - `public-wss`: canonical `wss://<public-dns>[:port]/bot/v1` (rejects IPs, `.ts.net`,
 *   reserved suffixes, userinfo, query, fragment, non-canonical `:443`, wrong path).
 * - `tailnet-wss`: canonical `wss://<tailnet-host>[:port]/bot/v1` using `isTailnetHost`.
 */
export function parseBotSocketUrl(value: unknown, transport: BotTransportKind): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "wss:" || parsed.port === "0") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (parsed.pathname !== BOT_PROTOCOL_PATH) return null;
  if (`${parsed.origin}${BOT_PROTOCOL_PATH}` !== value) return null;
  if (transport === "public-wss") {
    return isBotPublicDnsHostname(parsed.hostname) ? value : null;
  }
  if (transport === "tailnet-wss") {
    return isTailnetHost(parsed.hostname) ? value : null;
  }
  return null;
}

export function isValidBotSocketUrl(value: unknown, transport: BotTransportKind): boolean {
  return parseBotSocketUrl(value, transport) !== null;
}

// ---------------------------------------------------------------------------
// Strict structural validators for signed & identity payloads
// ---------------------------------------------------------------------------

export type Check = (value: unknown) => boolean;

export const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export { literal, positiveInt };
export const oneOf = (values: readonly string[]): Check => v => typeof v === "string" && values.includes(v);
export const nullable = (check: Check): Check => v => v === null || check(v);
export const shortText: Check = v =>
  typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const prefixedId = (prefix: string): Check => v =>
  typeof v === "string" && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);

export { isBotNodeId };
export const isBotId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(v);
export const isBotBindingId = (v: unknown): v is string =>
  typeof v === "string" && /^bb_[0-9a-f]{32}$/.test(v);

export const isAccountId: Check = prefixedId("acc_");
export const isRegistrationId: Check = prefixedId("reg_");
const isLoginSessionId: Check = prefixedId("ls_");
export const isLeaseId: Check = prefixedId("lease_");
export const isOperationId: Check = prefixedId("op_");
export const isChallengeId: Check = prefixedId("ch_");
export const isDeviceId: Check = v => typeof v === "string" && /^d_[0-9a-f]{32}$/.test(v);
export { isModelId, isSha256Hex };
export const isSpkiB64: Check = v => typeof v === "string" && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(v);
export const isCapName: Check = v => typeof v === "string" && /^[a-z][a-z0-9/-]{0,127}$/.test(v);

export const checkArray = <T = unknown>(check: Check, key?: (item: T) => string, max = 10_000): Check => value => {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > max ||
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    return false;
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !Object.hasOwn(d, "value") || !d.enumerable || !check(d.value)) return false;
    if (key) {
      const k = key(d.value as T);
      if (seen.has(k)) return false;
      seen.add(k);
    }
  }
  return true;
};

export const checkLifetime = (v: { issuedAt: number; expiresAt: number }, maxMs: number): boolean =>
  v.expiresAt > v.issuedAt && v.expiresAt - v.issuedAt <= maxMs;

export const checkBotAuthEpoch: Check = v =>
  platformExact(v, {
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

const checkBotSubject: Check = v => platformExact(v, botSubjectFields);

const checkBotAudience: Check = v =>
  platformExact(v, { kind: literal("bot-node"), nodeId: isBotNodeId }) ||
  platformExact(v, { kind: literal("device"), deviceId: isDeviceId }) ||
  platformExact(v, { kind: literal("platform"), platformId: shortText });

export const checkBotCapabilityPack: Check = oneOf(BOT_CAPABILITY_PACKS);

export const checkBotBinding: Check = v => {
  if (
    !platformExact(v, {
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
    })
  ) {
    return false;
  }
  const b = v as BotBinding;
  if ((b.botId === BOT_SHARED_GROUP_ANCHOR) !== (b.groupScope !== undefined)) return false;
  if (!isValidBotSocketUrl(b.socketUrl, b.transport)) return false;
  if (b.transport === "public-wss" && b.tlsSpkiSha256B64 !== null) return false;
  if (b.transport === "tailnet-wss" && b.tlsSpkiSha256B64 === null) return false;
  return true;
};

const checkBotLease: Check = v => {
  if (
    !platformExact(v, {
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
    })
  ) {
    return false;
  }
  const l = v as BotLease;
  return (l.botId === BOT_SHARED_GROUP_ANCHOR) === (l.groupScope !== undefined)
    && checkLifetime(l, PLATFORM_MAX_LIFETIME_MS) && l.expiresAt <= l.loginAbsoluteExpiresAt;
};

const checkBotGrantEntry: Check = v =>
  platformExact(v, {
    botId: isBotId,
    accountId: isAccountId,
    role: oneOf(["manager", "user"]),
    status: oneOf(["enabled", "disabled", "revoked"]),
    grantEpoch: positiveInt,
  });

const checkBotDefinitionPolicyEntry: Check = v =>
  platformExact(v, {
    botId: isBotId,
    status: oneOf(["enabled", "disabled"]),
    definitionRevision: positiveInt,
    allowedModels: checkArray<string>(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
    ...(isPlainRecord(v) && Object.hasOwn(v, "capabilityPacks")
      ? { capabilityPacks: checkArray<string>(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length) }
      : {}),
  });

const checkBotSubjectEpochEntry: Check = v =>
  platformExact(v, {
    ...botSubjectFields,
    devicePublicKey: k => isPlatformBase64url(k, 32),
    deviceKeyFingerprint: isSha256Hex,
    authEpoch: checkBotAuthEpoch,
    accountStatus: oneOf(["active", "disabled"]),
    registrationStatus: oneOf(["enabled", "disabled", "revoked"]),
    registrationApproval: oneOf(["pending", "approved", "rejected"]),
  });

const checkBotLoginRevocation: Check = v => {
  if (
    !platformExact(v, {
      schemaVersion: literal(1),
      nodeId: isBotNodeId,
      accountId: isAccountId,
      loginSessionId: isLoginSessionId,
      operationId: isOperationId,
      revokedAt: platformInteger,
      maxIssuedLeaseExpiresAt: platformInteger,
      retainUntil: platformInteger,
    })
  ) {
    return false;
  }
  const r = v as BotLoginRevocation;
  return r.retainUntil >= Math.max(r.maxIssuedLeaseExpiresAt, r.revokedAt) + PLATFORM_REPLAY_RETENTION_MS;
};

const botSubjectKey = (s: BotSubject): string =>
  [s.nodeId, s.botId, s.accountId, s.registrationId, s.deviceId].join(":");

const isBool: Check = v => typeof v === "boolean";
const boundedInt = (min: number, max: number): Check => v =>
  platformInteger(v) && (v as number) >= min && (v as number) <= max;
const isProviderId: Check = v =>
  typeof v === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(v);

export const checkBotModelMetadata: Check = v => {
  if (!isPlainRecord(v)) return false;
  const fields: Record<string, Check> = {
    id: isModelId,
    inputModalities: list =>
      checkArray<string>(oneOf(BOT_MODEL_INPUT_MODALITIES), m => m, BOT_MODEL_INPUT_MODALITIES.length)(list) &&
      (list as readonly string[]).includes("text"),
    source: oneOf(BOT_MODEL_SOURCES),
    ...(Object.hasOwn(v, "displayName") ? { displayName: safeDisplayName } : {}),
    ...(Object.hasOwn(v, "providerId") ? { providerId: isProviderId } : {}),
    ...(Object.hasOwn(v, "reasoningEfforts")
      ? {
          reasoningEfforts: list =>
            checkArray<string>(oneOf(BOT_REASONING_EFFORTS), e => e, BOT_REASONING_EFFORTS.length)(list) &&
            (list as readonly string[]).length > 0,
        }
      : {}),
  };
  return platformExact(v, fields);
};

export const checkBotNodeCapabilitiesReport: Check = v =>
  isPlainRecord(v) && platformExact(v, {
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

export const checkBotAccountPermissions: Check = v =>
  isPlainRecord(v) && platformExact(v, {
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

export const checkBotAccountQuotas: Check = v =>
  platformExact(v, {
    maxDailyTokens: boundedInt(BOT_QUOTA_BOUNDS.maxDailyTokens.min, BOT_QUOTA_BOUNDS.maxDailyTokens.max),
    maxDailyTurns: boundedInt(BOT_QUOTA_BOUNDS.maxDailyTurns.min, BOT_QUOTA_BOUNDS.maxDailyTurns.max),
    maxDailySearches: boundedInt(BOT_QUOTA_BOUNDS.maxDailySearches.min, BOT_QUOTA_BOUNDS.maxDailySearches.max),
    maxDailyBrowserPages: boundedInt(BOT_QUOTA_BOUNDS.maxDailyBrowserPages.min, BOT_QUOTA_BOUNDS.maxDailyBrowserPages.max),
    maxBrowserMinutesPerTurn: boundedInt(BOT_QUOTA_BOUNDS.maxBrowserMinutesPerTurn.min, BOT_QUOTA_BOUNDS.maxBrowserMinutesPerTurn.max),
    maxActiveSchedules: boundedInt(BOT_QUOTA_BOUNDS.maxActiveSchedules.min, BOT_QUOTA_BOUNDS.maxActiveSchedules.max),
    minScheduleIntervalSec: boundedInt(BOT_QUOTA_BOUNDS.minScheduleIntervalSec.min, BOT_QUOTA_BOUNDS.minScheduleIntervalSec.max),
  });

export const checkBotAccountPolicyEntry: Check = v => {
  if (
    !isPlainRecord(v) || !platformExact(v, {
      accountId: isAccountId,
      status: oneOf(["enabled", "disabled"]),
      permissions: checkBotAccountPermissions,
      allowedModels: checkArray<string>(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
      defaultModel: nullable(isModelId),
      quotas: checkBotAccountQuotas,
      policyRevision: positiveInt,
      ...(Object.hasOwn(v, "dshHosts") ? {
        dshHosts: checkArray<BotDshHostSummary>(checkBotDshHostSummary, host => host.hostId, BOT_DSH_MAX_HOSTS),
      } : {}),
      ...(Object.hasOwn(v, "spaces") ? { spaces: checkBotAccountSpacePolicy } : {}),
    })
  ) {
    return false;
  }
  const entry = v as unknown as BotAccountPolicyEntry;
  // A space may only bind DSH hosts that the same entry signs for the account.
  const hosts = new Set((entry.dshHosts ?? []).map(host => host.hostId));
  return (entry.defaultModel === null || entry.allowedModels.includes(entry.defaultModel))
    && (!entry.dshHosts?.length || (entry.status === "enabled" && entry.permissions.dshDispatch === true))
    && (entry.spaces?.items ?? []).every(item => item.resources.every(resource =>
      resource.resourceType !== "dsh-host" || hosts.has(resource.resourceId)));
};

export const parseBotModelMetadata = (v: unknown): BotModelMetadata | null =>
  platformParseData<BotModelMetadata>(v, checkBotModelMetadata);
export const parseBotNodeCapabilitiesReport = (v: unknown): BotNodeCapabilitiesReport | null =>
  platformParseData<BotNodeCapabilitiesReport>(v, checkBotNodeCapabilitiesReport);
export const parseBotAccountPermissions = (v: unknown): BotAccountPermissions | null =>
  platformParseData<BotAccountPermissions>(v, checkBotAccountPermissions);
export const parseBotAccountQuotas = (v: unknown): BotAccountQuotas | null =>
  platformParseData<BotAccountQuotas>(v, checkBotAccountQuotas);
export const parseBotAccountPolicyEntry = (v: unknown): BotAccountPolicyEntry | null =>
  platformParseData<BotAccountPolicyEntry>(v, checkBotAccountPolicyEntry);

export function checkBotSharedGroupScope(value: unknown): value is BotSharedGroupScope {
  return platformExact(value, { groupId: isBotGroupId, groupEpoch: positiveInt, memberEpoch: positiveInt });
}

export function sameBotSharedGroupScope(a: BotSharedGroupScope | undefined, b: BotSharedGroupScope | undefined): boolean {
  return a === b || !!(a && b && a.groupId === b.groupId && a.groupEpoch === b.groupEpoch && a.memberEpoch === b.memberEpoch);
}

function displayText(value: unknown, max: number): boolean {
  return typeof value === "string" && value.trim().length > 0 && [...value].length <= max && !/[\p{Cc}\p{Cs}]/u.test(value);
}

export function isBotSharedGroupTitle(value: unknown): value is string {
  return typeof value === "string" && value.length <= BOT_GROUP_MAX_TITLE && displayText(value, BOT_GROUP_MAX_TITLE);
}

export function isBotSharedGroupBotIds(value: unknown): value is readonly string[] {
  return checkArray<string>(id => isBotId(id) && id !== BOT_SHARED_GROUP_ANCHOR, id => id, BOT_GROUP_MAX_BOTS)(value);
}

function checkMember(value: unknown): boolean {
  return platformExact(value, {
    accountId: isAccountId, role: role => role === "owner" || role === "member",
    displayName: name => displayText(name, 80), accountEpoch: positiveInt, memberEpoch: positiveInt,
  });
}

export function checkBotSharedGroupPolicy(value: unknown): value is BotSharedGroupPolicy {
  if (!platformExact(value, {
    groupId: isBotGroupId, ownerAccountId: isAccountId, title: isBotSharedGroupTitle,
    groupEpoch: positiveInt, membershipRevision: positiveInt,
    members: checkArray<BotSharedGroupMember>(checkMember, member => member.accountId, BOT_SHARED_GROUP_MAX_MEMBERS),
    botIds: isBotSharedGroupBotIds,
  })) return false;
  const group = value as BotSharedGroupPolicy;
  return group.members.some(member => member.accountId === group.ownerAccountId)
    && group.members.every(member => member.memberEpoch <= group.membershipRevision
      && (member.role === "owner") === (member.accountId === group.ownerAccountId));
}

export function checkBotLocalReviewSettings(v: unknown): v is BotLocalReviewSettings {
  if (!platformExact(v, { revision: platformInteger, enabled: isBool, reviewerKey: nullable(isBotReviewerKey),
    accountIds: checkArray<string>(isAccountId, id => id, BOT_MAX_ACCOUNT_POLICIES) })) return false;
  const s = v as BotLocalReviewSettings;
  return (!s.enabled || (s.reviewerKey !== null && s.accountIds.length > 0))
    && (s.revision > 0 || (s.reviewerKey === null && !s.accountIds.length));
}

const checkBotNodePolicySnapshot: Check = v => {
  if (
    !platformExact(v, {
      schemaVersion: literal(1),
      nodeId: isBotNodeId,
      policyRevision: positiveInt,
      nodeEpoch: positiveInt,
      nodeStatus: oneOf(["enabled", "disabled", "revoked"]),
      nodeApproval: oneOf(["pending", "approved", "rejected"]),
      issuedAt: platformInteger,
      expiresAt: platformInteger,
      bots: checkArray<BotDefinitionPolicyEntry>(
        checkBotDefinitionPolicyEntry,
        b => b.botId,
        BOT_MAX_BOTS_PER_NODE,
      ),
      grants: checkArray<BotGrantEntry>(
        checkBotGrantEntry,
        g => `${g.botId}:${g.accountId}`,
        BOT_MAX_GRANTS,
      ),
      accountPolicies: checkArray<BotAccountPolicyEntry>(
        checkBotAccountPolicyEntry,
        a => a.accountId,
        BOT_MAX_ACCOUNT_POLICIES,
      ),
      subjectEpochs: checkArray<BotSubjectEpochEntry>(
        checkBotSubjectEpochEntry,
        botSubjectKey,
        BOT_MAX_SUBJECT_EPOCHS,
      ),
      ...(isPlainRecord(v) && Object.hasOwn(v, "localReview") ? { localReview: checkBotLocalReviewSettings } : {}),
      ...(isPlainRecord(v) && Object.hasOwn(v, "sharedGroups") ? {
        sharedGroups: checkArray<BotSharedGroupPolicy>(checkBotSharedGroupPolicy, g => g.groupId, BOT_SHARED_GROUP_MAX_PER_NODE),
        sharedGroupsExpiresAt: positiveInt,
      } : {}),
      revokedLoginSessions: checkArray<BotLoginRevocation>(
        checkBotLoginRevocation,
        r => r.loginSessionId,
        BOT_MAX_REVOCATIONS,
      ),
    })
  ) {
    return false;
  }
  const p = v as BotNodePolicySnapshot;
  if (p.localReview?.accountIds.length) {
    if (p.nodeStatus !== "enabled" || p.nodeApproval !== "approved") return false;
    const eligible = new Set(p.accountPolicies.filter(a => a.status === "enabled" && a.permissions.computer).map(a => a.accountId));
    if (p.localReview.accountIds.some(id => !eligible.has(id))) return false;
  }
  if (p.sharedGroups !== undefined) {
    const expiry = p.sharedGroupsExpiresAt!;
    if (expiry <= p.issuedAt || expiry > Math.min(p.expiresAt, p.issuedAt + BOT_SHARED_GROUP_POLICY_TTL_MS)) return false;
    const eligible = new Set(p.accountPolicies.filter(a => a.status === "enabled" && a.permissions.multiUserGroups === true).map(a => a.accountId));
    if (p.sharedGroups.some(group => group.members.some(member => !eligible.has(member.accountId)))) return false;
  }
  return (
    checkLifetime(p, PLATFORM_MAX_LIFETIME_MS) &&
    p.subjectEpochs.every(s => s.nodeId === p.nodeId && s.authEpoch.node === p.nodeEpoch) &&
    p.revokedLoginSessions.every(r => r.nodeId === p.nodeId)
  );
};

const checkBotHandshakeChallenge: Check = v => {
  if (
    !platformExact(v, {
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
    })
  ) {
    return false;
  }
  const ch = v as BotHandshakeChallenge;
  return checkLifetime(ch, PLATFORM_CHALLENGE_LIFETIME_MS) && ch.subject.nodeId === ch.issuer;
};

const checkBotProof: Check = v =>
  platformExact(v, {
    schemaVersion: literal(1),
    challenge: checkBotHandshakeChallenge,
    keyFingerprint: isSha256Hex,
  });

const botSignedPayloadChecks: Record<BotPurpose, Check> = {
  "bot-lease": checkBotLease,
  "bot-policy": checkBotNodePolicySnapshot,
  "bot-login-revocation": checkBotLoginRevocation,
  "node-proof": checkBotProof,
  "app-proof": checkBotProof,
};

function checkBotSignedScope(v: BotSigned): boolean {
  switch (v.purpose) {
    case "bot-lease":
    case "bot-policy":
    case "bot-login-revocation":
      return v.audience.kind === "bot-node" && v.audience.nodeId === v.payload.nodeId;
    case "node-proof":
      return (
        isBotNodeId(v.issuer) &&
        v.audience.kind === "device" &&
        sameBotAudience(v.audience, v.payload.challenge.audience) &&
        v.payload.challenge.subject.nodeId === v.issuer &&
        v.payload.challenge.subject.deviceId === v.audience.deviceId
      );
    case "app-proof":
      return (
        isDeviceId(v.issuer) &&
        v.audience.kind === "bot-node" &&
        sameBotAudience(v.audience, v.payload.challenge.audience) &&
        v.payload.challenge.subject.deviceId === v.issuer &&
        v.payload.challenge.subject.nodeId === v.audience.nodeId
      );
  }
}

export const checkBotSigned: Check = v =>
  platformExact(v, {
    schemaVersion: literal(1),
    purpose: oneOf(BOT_PURPOSES),
    issuer: shortText,
    audience: checkBotAudience,
    kid: shortText,
    payload: p =>
      isPlainRecord(v) &&
      typeof v.purpose === "string" &&
      Object.hasOwn(botSignedPayloadChecks, v.purpose) &&
      botSignedPayloadChecks[v.purpose as BotPurpose](p),
    signature: s => isPlatformBase64url(s, 64),
  }) && checkBotSignedScope(v as BotSigned);

export const parseBotBinding = (v: unknown): BotBinding | null =>
  platformParseData<BotBinding>(v, checkBotBinding);
export const parseBotLease = (v: unknown): BotLease | null =>
  platformParseData<BotLease>(v, checkBotLease);
export const parseBotLoginRevocation = (v: unknown): BotLoginRevocation | null =>
  platformParseData<BotLoginRevocation>(v, checkBotLoginRevocation);
export const parseBotNodePolicySnapshot = (v: unknown): BotNodePolicySnapshot | null =>
  platformParseData<BotNodePolicySnapshot>(v, checkBotNodePolicySnapshot);
export const parseBotHandshakeChallenge = (v: unknown): BotHandshakeChallenge | null =>
  platformParseData<BotHandshakeChallenge>(v, checkBotHandshakeChallenge);
export const parseBotProof = (v: unknown): BotProof | null =>
  platformParseData<BotProof>(v, checkBotProof);
export const parseBotSigned = (v: unknown): BotSigned | null =>
  platformParseData<BotSigned>(v, checkBotSigned);

// ---------------------------------------------------------------------------
// Signing bytes & verification (callback-injected verify + sha256Hex)
// ---------------------------------------------------------------------------

/** Canonical UTF-8 signing bytes: UTF8(botCanonicalJson(envelope without signature)). */
export function botSigningBytes(value: BotUnsigned | BotSigned): Uint8Array {
  const snapshot = platformDataSnapshot(value);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Invalid bot signing envelope");
  }
  const parsed = parseBotSigned(
    Object.hasOwn(snapshot, "signature") ? snapshot : { ...snapshot, signature: "A".repeat(86) },
  );
  if (!parsed) throw new TypeError("Invalid bot signing envelope");
  const { signature: _ignored, ...unsigned } = parsed;
  return utf8(botCanonicalJson(unsigned));
}

export function botSignedLifetime(signed: BotSigned): { issuedAt: number; expiresAt: number } {
  if (signed.purpose === "node-proof" || signed.purpose === "app-proof") {
    return signed.payload.challenge;
  }
  if (signed.purpose === "bot-login-revocation") {
    return { issuedAt: signed.payload.revokedAt, expiresAt: signed.payload.retainUntil };
  }
  return signed.payload;
}

export interface BotVerifySignedContext<P extends BotPurpose> {
  readonly purpose: P;
  readonly issuer: string;
  readonly audience: BotAudience;
  /** Effective trusted keyset (see `trustEffectiveKeyset`). */
  readonly keyset: TrustKeyset;
  readonly time: PlatformTime;
  readonly verify: BotVerify;
}

export function verifyBotSigned<P extends "bot-lease" | "bot-policy" | "bot-login-revocation">(
  value: unknown,
  context: BotVerifySignedContext<P>,
): BotResult<BotSigned<P>, BotHandshakeRejectCode> {
  try {
    const signed = parseBotSigned(value);
    const keyset = parseTrustKeyset(context.keyset);
    if (!signed || !keyset) return { ok: false, error: "auth/invalid" };
    if (signed.purpose !== context.purpose) return { ok: false, error: "auth/invalid" };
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

    if (
      signed.purpose === "bot-lease" &&
      context.time.now >= signed.payload.loginAbsoluteExpiresAt
    ) {
      return { ok: false, error: "auth/expired" };
    }

    if (!context.verify(b64urlDecode(key.publicKey), botSigningBytes(signed), b64urlDecode(signed.signature))) {
      return { ok: false, error: "auth/invalid" };
    }
    return { ok: true, value: signed as BotSigned<P> };
  } catch {
    return { ok: false, error: "auth/invalid" };
  }
}

const safeDescription: Check = v =>
  typeof v === "string" && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);

export const safeDisplayName: Check = v =>
  shortText(v) && (v as string).trim() === v && [...(v as string)].length <= BOT_PERSONAL_MAX_NAME;

const safeAvatar: Check = v =>
  shortText(v) && (v as string).length <= 256;

export const checkBotDescriptor: Check = v =>
  platformExact(v, {
    botId: isBotId,
    displayName: safeDisplayName,
    description: safeDescription,
    avatar: nullable(safeAvatar),
    status: oneOf(["enabled", "disabled"]),
    definitionRevision: positiveInt,
    allowedModels: checkArray<string>(isModelId, m => m, BOT_MAX_MODELS_PER_NODE),
    capabilityPacks: checkArray<string>(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length),
  }) &&
  (v as BotDescriptor).capabilityPacks.includes("core");

export const parseBotDescriptor = (v: unknown): BotDescriptor | null =>
  platformParseData<BotDescriptor>(v, checkBotDescriptor);

export const checkBotPersonalLegacyInstructions: Check = value =>
  typeof value === "string" && value.length <= BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(value);

export const checkBotPersonalInstructions: Check = value =>
  typeof value === "string" && value.length <= BOT_PERSONAL_MAX_INSTRUCTIONS &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(value);

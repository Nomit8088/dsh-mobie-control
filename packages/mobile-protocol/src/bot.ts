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
import { b64urlDecode, base64Decode, utf8 } from "./util.ts";
import { isTailnetHost } from "./tailnet.ts";
import {
  PLATFORM_CHALLENGE_LIFETIME_MS,
  PLATFORM_CLOCK_TOLERANCE_MS,
  PLATFORM_KEYSET_LIFETIME_MS,
  PLATFORM_MAX_LIFETIME_MS,
  PLATFORM_MAX_REVOCATIONS,
  PLATFORM_REPLAY_RETENTION_MS,
  isPlatformBase64url,
  isPublicPlatformOrigin,
  platformExact,
  platformInteger,
} from "./platform.ts";
import { platformDataSnapshot, platformParseData } from "./platform-data.ts";
import {
  checkPlatformTime,
  checkPlatformWindow,
  platformCanonicalJson,
  type PlatformTime,
  type PlatformVerify,
} from "./platform-sign.ts";

// ---------------------------------------------------------------------------
// Protocol constants & defaults
// ---------------------------------------------------------------------------

export const BOT_PROTOCOL_VERSION = "bot/v1" as const;
export const BOT_PROTOCOL_PATH = "/bot/v1" as const;
export const BOT_SCHEMA_VERSION = 1 as const;

export const BOT_CAP_CORE = "bot/v1/core" as const;
export const BOT_CAP_SEARCH = "bot/v1/search" as const;
export const BOT_CAP_BROWSER = "bot/v1/browser" as const;
export const BOT_CAP_SCHEDULES = "bot/v1/schedules" as const;
export const BOT_CAP_ATTACHMENTS = "bot/v1/attachments" as const;
export const BOT_CAP_CONFIRMATIONS = "bot/v1/confirmations" as const;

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
  "authority/unavailable": { retryable: true, message: "fresh signed node policy unavailable" },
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
  "bot-keyset",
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

export interface BotNodePolicySnapshot {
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
  readonly subjectEpochs: readonly BotSubjectEpochEntry[];
  readonly revokedLoginSessions: readonly BotLoginRevocation[];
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

export interface BotKey {
  readonly kid: string;
  readonly algorithm: "Ed25519";
  readonly publicKey: string;
  readonly purposes: readonly BotPurpose[];
  readonly notBefore: number;
  readonly expiresAt: number;
}

export interface BotKeyset {
  readonly schemaVersion: 1;
  readonly issuer: string;
  readonly version: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly keys: readonly BotKey[];
}

export interface BotSignedPayloadMap {
  "bot-lease": BotLease;
  "bot-policy": BotNodePolicySnapshot;
  "bot-login-revocation": BotLoginRevocation;
  "bot-keyset": BotKeyset;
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
  readonly confirmId: string;
  readonly turnId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly title: string;
  readonly summary: string;
  readonly argsDigest: string;
  readonly argsPreview: Record<string, unknown>;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export type BotConfirmDecision =
  | { readonly approved: true }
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

export interface BotHistoryItem {
  readonly messageId: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly text: string;
  readonly createdAt: number;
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
  readonly capabilityPacks: readonly BotCapabilityPack[];
  readonly activeTurn: BotActiveTurnSnapshot | null;
  readonly pendingConfirmations: readonly BotPendingConfirmation[];
}

// ---------------------------------------------------------------------------
// Handshake, RPC & Push frames
// ---------------------------------------------------------------------------

export interface BotOfferFrame {
  readonly t: "bot/offer";
  readonly schemaVersion: 1;
  readonly caps: readonly string[];
  readonly binding: BotBinding;
  readonly connectionNonce: string;
  readonly lease: BotSigned<"bot-lease">;
}

export interface BotChallengeFrame {
  readonly t: "bot/challenge";
  readonly proof: BotSigned<"node-proof">;
}

export interface BotHelloFrame {
  readonly t: "bot/hello";
  readonly proof: BotSigned<"app-proof">;
}

export interface BotAcceptedFrame {
  readonly t: "bot/accepted";
  readonly context: BotContextV1;
}

export interface BotRejectedFrame {
  readonly t: "bot/rejected";
  readonly code: BotHandshakeRejectCode;
  readonly message?: string;
}

export type BotHandshakeFrame =
  | BotOfferFrame
  | BotChallengeFrame
  | BotHelloFrame
  | BotAcceptedFrame
  | BotRejectedFrame;

export interface BotPingFrame {
  readonly t: "ping";
  readonly at: number;
}

export interface BotPongFrame {
  readonly t: "pong";
  readonly at: number;
}

export interface BotByeFrame {
  readonly t: "bye";
  readonly code: number;
  readonly reason?: string;
}

export interface BotErrorFrame {
  readonly t: "error";
  readonly error: BotWireError;
}

export interface BotTurnSendArgs {
  readonly requestId: string;
  readonly text: string;
  readonly threadId?: string;
  readonly attachments?: readonly BotAttachmentRef[];
  readonly modelOverride?: string;
}

export interface BotTurnCancelArgs {
  readonly turnId: string;
  readonly threadId?: string;
  readonly reason?: string;
}

export interface BotTurnSubscribeArgs {
  readonly threadId?: string;
  readonly turnId?: string;
  readonly afterSeq?: number;
}

export interface BotHistoryArgs {
  readonly threadId?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface BotConfirmRespondArgs {
  readonly confirmId: string;
  readonly turnId: string;
  readonly toolCallId: string;
  readonly argsDigest: string;
  readonly decision: BotConfirmDecision;
}

export interface BotModelSetArgs {
  readonly model: string;
}

export interface BotScheduleListArgs {
  readonly threadId?: string;
}

export interface BotScheduleCreateArgs {
  readonly name?: string;
  readonly prompt: string;
  readonly cron?: string;
  readonly runAt?: number;
  readonly endAt?: number;
  readonly timezone?: string;
  readonly status?: "active" | "paused";
}

export interface BotScheduleUpdateArgs {
  readonly scheduleId: string;
  readonly name?: string;
  readonly prompt?: string;
  readonly cron?: string;
  readonly runAt?: number;
  readonly endAt?: number | null;
  readonly timezone?: string;
  readonly status?: "active" | "paused";
}

export interface BotSchedulePauseArgs {
  readonly scheduleId: string;
}

export interface BotScheduleDeleteArgs {
  readonly scheduleId: string;
}

export interface BotAttachmentBeginArgs {
  readonly uploadId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly totalBytes: number;
  readonly sha256?: string;
}

export interface BotAttachmentChunkArgs {
  readonly uploadId: string;
  readonly seq: number;
  readonly data: string;
}

export interface BotAttachmentCommitArgs {
  readonly uploadId: string;
  readonly sha256?: string;
}

export interface BotAttachmentAbortArgs {
  readonly uploadId: string;
}

export interface BotDeliverableReadArgs {
  readonly deliverableId: string;
  readonly offset?: number;
  readonly length?: number;
}

export interface BotRpcArgsMap {
  "bot/turn/send": BotTurnSendArgs;
  "bot/turn/cancel": BotTurnCancelArgs;
  "bot/turn/subscribe": BotTurnSubscribeArgs;
  "bot/history": BotHistoryArgs;
  "bot/confirm/respond": BotConfirmRespondArgs;
  "bot/model/set": BotModelSetArgs;
  "bot/schedule/list": BotScheduleListArgs;
  "bot/schedule/create": BotScheduleCreateArgs;
  "bot/schedule/update": BotScheduleUpdateArgs;
  "bot/schedule/pause": BotSchedulePauseArgs;
  "bot/schedule/delete": BotScheduleDeleteArgs;
  "bot/attachment/begin": BotAttachmentBeginArgs;
  "bot/attachment/chunk": BotAttachmentChunkArgs;
  "bot/attachment/commit": BotAttachmentCommitArgs;
  "bot/attachment/abort": BotAttachmentAbortArgs;
  "bot/deliverable/read": BotDeliverableReadArgs;
}

export type BotRpcMethod = keyof BotRpcArgsMap;

export const BOT_RPC_METHODS: readonly BotRpcMethod[] = [
  "bot/turn/send",
  "bot/turn/cancel",
  "bot/turn/subscribe",
  "bot/history",
  "bot/confirm/respond",
  "bot/model/set",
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
] as const;

export type BotReqFrame<M extends BotRpcMethod = BotRpcMethod> = M extends BotRpcMethod
  ? {
      readonly t: "req";
      readonly id: string;
      readonly method: M;
      readonly args: BotRpcArgsMap[M];
    }
  : never;

export type BotResFrame =
  | { readonly t: "res"; readonly id: string; readonly ok: true; readonly value?: unknown }
  | { readonly t: "res"; readonly id: string; readonly ok: false; readonly error: BotWireError };

export interface BotTurnStartedFrame {
  readonly t: "bot/turn/started";
  readonly turnId: string;
  readonly requestId: string;
  readonly threadId: string;
  readonly seq: number;
  readonly model: string;
  readonly startedAt: number;
}

export interface BotTurnDeltaFrame {
  readonly t: "bot/turn/delta";
  readonly turnId: string;
  readonly threadId: string;
  readonly seq: number;
  readonly kind: "text" | "reasoning";
  readonly delta: string;
  readonly at: number;
}

export interface BotToolProgressFrame {
  readonly t: "bot/tool/progress";
  readonly turnId: string;
  readonly threadId: string;
  readonly seq: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation";
  readonly summary?: string;
  readonly deliverableIds?: readonly string[];
  readonly at: number;
}

export interface BotConfirmRequestFrame {
  readonly t: "bot/confirm/request";
  readonly turnId: string;
  readonly threadId: string;
  readonly seq: number;
  readonly confirmation: BotPendingConfirmation;
}

export type BotConfirmClosedReason =
  | "approved"
  | "declined"
  | "expired"
  | "cancelled"
  | "revoked"
  | "turn_ended";

export interface BotConfirmClosedFrame {
  readonly t: "bot/confirm/closed";
  readonly confirmId: string;
  readonly turnId: string;
  readonly threadId: string;
  readonly seq?: number;
  readonly reason: BotConfirmClosedReason;
  readonly at: number;
}

export interface BotTurnTerminalFrame {
  readonly t: "bot/turn/terminal";
  readonly turnId: string;
  readonly requestId: string;
  readonly threadId: string;
  readonly seq: number;
  readonly status: BotTurnTerminalStatus;
  readonly text?: string;
  readonly usage?: BotTurnUsage;
  readonly deliverables?: readonly BotDeliverableSummary[];
  readonly error?: BotWireError;
  readonly finishedAt: number;
}

export type BotAccessRevokedReason =
  | "grant_revoked"
  | "grant_disabled"
  | "account_disabled"
  | "registration_revoked"
  | "login_revoked"
  | "node_revoked"
  | "epoch_mismatch"
  | "lease_expired"
  | "policy_expired"
  | "time_untrusted";

export interface BotAccessRevokedFrame {
  readonly t: "bot/access/revoked";
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly reason: BotAccessRevokedReason;
  readonly authEpoch?: BotAuthEpoch;
  readonly at: number;
}

export type BotPushFrame =
  | BotTurnStartedFrame
  | BotTurnDeltaFrame
  | BotToolProgressFrame
  | BotConfirmRequestFrame
  | BotConfirmClosedFrame
  | BotTurnTerminalFrame
  | BotAccessRevokedFrame;

export type BotClientFrame =
  | BotOfferFrame
  | BotHelloFrame
  | BotReqFrame
  | BotPingFrame
  | BotByeFrame;

export type BotServerFrame =
  | BotChallengeFrame
  | BotAcceptedFrame
  | BotRejectedFrame
  | BotResFrame
  | BotPushFrame
  | BotPongFrame
  | BotByeFrame
  | BotErrorFrame;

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

export function botBindingIdFromDigest(hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new TypeError("invalid bot binding digest");
  return `bb_${hex.slice(0, 32)}`;
}

export function computeBotBindingId(subject: BotBindingSubject, sha256Hex: BotSha256Hex): string {
  return botBindingIdFromDigest(sha256Hex(utf8(botBindingIdInput(subject))));
}

export function computeBotOfferDigest(offer: BotOfferFrame, sha256Hex: BotSha256Hex): string {
  return sha256Hex(utf8(botCanonicalJson(offer)));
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
  if (parsed.protocol !== "wss:") return null;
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

type Check = (value: unknown) => boolean;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const literal = <T extends string | number | boolean>(expected: T): Check => v => v === expected;
const oneOf = (values: readonly string[]): Check => v => typeof v === "string" && values.includes(v);
const nullable = (check: Check): Check => v => v === null || check(v);
const positiveInt: Check = v => platformInteger(v) && (v as number) > 0;
const shortText: Check = v =>
  typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
const prefixedId = (prefix: string): Check => v =>
  typeof v === "string" && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);

export const isBotNodeId = (v: unknown): v is string =>
  typeof v === "string" && /^bn_[0-9a-f]{32}$/.test(v);
export const isBotId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(v);
export const isBotBindingId = (v: unknown): v is string =>
  typeof v === "string" && /^bb_[0-9a-f]{32}$/.test(v);

const isAccountId: Check = prefixedId("acc_");
const isRegistrationId: Check = prefixedId("reg_");
const isLoginSessionId: Check = prefixedId("ls_");
const isLeaseId: Check = prefixedId("lease_");
const isOperationId: Check = prefixedId("op_");
const isChallengeId: Check = prefixedId("ch_");
const isDeviceId: Check = v => typeof v === "string" && /^d_[0-9a-f]{32}$/.test(v);
const isSha256Hex: Check = v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isSpkiB64: Check = v => typeof v === "string" && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(v);
const isCapName: Check = v => typeof v === "string" && /^[a-z][a-z0-9/-]{0,127}$/.test(v);
const isModelId: Check = v =>
  typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\p{Cc}\p{Cs}\s]/u.test(v);

const checkArray = <T = unknown>(check: Check, key?: (item: T) => string, max = 10_000): Check => value => {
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

const checkLifetime = (v: { issuedAt: number; expiresAt: number }, maxMs: number): boolean =>
  v.expiresAt > v.issuedAt && v.expiresAt - v.issuedAt <= maxMs;

const checkBotAuthEpoch: Check = v =>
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

const checkBotCapabilityPack: Check = oneOf(BOT_CAPABILITY_PACKS);

const checkBotBinding: Check = v => {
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
      definitionRevision: positiveInt,
      grantEpoch: positiveInt,
      leaseId: isLeaseId,
      expiresAt: positiveInt,
    })
  ) {
    return false;
  }
  const b = v as BotBinding;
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
    })
  ) {
    return false;
  }
  const l = v as BotLease;
  return checkLifetime(l, PLATFORM_MAX_LIFETIME_MS) && l.expiresAt <= l.loginAbsoluteExpiresAt;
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
    allowedModels: checkArray<string>(isModelId, m => m, BOT_MAX_MODELS_PER_BOT),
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
      subjectEpochs: checkArray<BotSubjectEpochEntry>(
        checkBotSubjectEpochEntry,
        botSubjectKey,
        BOT_MAX_SUBJECT_EPOCHS,
      ),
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

const checkBotKey: Check = v => {
  if (
    !platformExact(v, {
      kid: shortText,
      algorithm: literal("Ed25519"),
      publicKey: k => isPlatformBase64url(k, 32),
      purposes: checkArray<string>(oneOf(BOT_PURPOSES), p => p, BOT_PURPOSES.length),
      notBefore: platformInteger,
      expiresAt: platformInteger,
    })
  ) {
    return false;
  }
  const k = v as BotKey;
  return k.expiresAt > k.notBefore && k.purposes.length > 0;
};

const checkBotKeyset: Check = v => {
  if (
    !platformExact(v, {
      schemaVersion: literal(1),
      issuer: shortText,
      version: positiveInt,
      issuedAt: platformInteger,
      expiresAt: platformInteger,
      keys: checkArray<BotKey>(checkBotKey, k => k.kid, 64),
    })
  ) {
    return false;
  }
  const ks = v as BotKeyset;
  return checkLifetime(ks, PLATFORM_KEYSET_LIFETIME_MS) && ks.keys.length > 0;
};

const botSignedPayloadChecks: Record<BotPurpose, Check> = {
  "bot-lease": checkBotLease,
  "bot-policy": checkBotNodePolicySnapshot,
  "bot-login-revocation": checkBotLoginRevocation,
  "bot-keyset": checkBotKeyset,
  "node-proof": checkBotProof,
  "app-proof": checkBotProof,
};

function checkBotSignedScope(v: BotSigned): boolean {
  switch (v.purpose) {
    case "bot-lease":
    case "bot-policy":
    case "bot-login-revocation":
      return v.audience.kind === "bot-node" && v.audience.nodeId === v.payload.nodeId;
    case "bot-keyset":
      return (
        v.audience.kind === "platform" &&
        v.audience.platformId === v.issuer &&
        v.payload.issuer === v.issuer
      );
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

const checkBotSigned: Check = v =>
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
export const parseBotKeyset = (v: unknown): BotKeyset | null =>
  platformParseData<BotKeyset>(v, checkBotKeyset);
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
  readonly keyset: BotKeyset;
  readonly time: PlatformTime;
  readonly verify: BotVerify;
}

export function verifyBotSigned<P extends "bot-lease" | "bot-policy" | "bot-login-revocation" | "bot-keyset">(
  value: unknown,
  context: BotVerifySignedContext<P>,
): BotResult<BotSigned<P>, BotHandshakeRejectCode> {
  try {
    const signed = parseBotSigned(value);
    const keyset = parseBotKeyset(context.keyset);
    if (!signed || !keyset) return { ok: false, error: "auth/invalid" };
    if (signed.purpose !== context.purpose) return { ok: false, error: "auth/invalid" };
    if (signed.issuer !== context.issuer || keyset.issuer !== context.issuer) {
      return { ok: false, error: "auth/invalid" };
    }
    if (!sameBotAudience(signed.audience, context.audience)) {
      return { ok: false, error: "auth/invalid" };
    }

    const clockCheck = checkPlatformTime(context.time);
    if (!clockCheck.ok) return { ok: false, error: "authority/unavailable" };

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
    if (
      key.notBefore > lifetime.issuedAt ||
      (signed.purpose !== "bot-keyset" &&
        (key.expiresAt < lifetime.expiresAt || keyset.expiresAt < lifetime.expiresAt))
    ) {
      return { ok: false, error: "auth/expired" };
    }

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

export interface BotNodeProofVerifyContext {
  readonly binding: BotBinding;
  readonly offer: BotOfferFrame;
  readonly time: PlatformTime;
  readonly verify: BotVerify;
  readonly sha256Hex: BotSha256Hex;
}

/**
 * Verifies a node's `bot/challenge` (`node-proof`) strictly against the Gateway-attested
 * `BotBinding.nodePublicKey` and `nodeKeyFingerprint`, binding the channel to `offerDigest`
 * and `connectionNonce`.
 */
export function verifyBotNodeProof(
  value: unknown,
  context: BotNodeProofVerifyContext,
): BotResult<BotSigned<"node-proof">, BotHandshakeRejectCode> {
  const binding = parseBotBinding(context.binding);
  if (!binding) return { ok: false, error: "auth/invalid" };

  const rawNodePub = b64urlDecode(binding.nodePublicKey);
  if (context.sha256Hex(rawNodePub) !== binding.nodeKeyFingerprint) {
    return { ok: false, error: "auth/node-key-mismatch" };
  }

  const signed = parseBotSigned(value);
  if (!signed || signed.purpose !== "node-proof") {
    return { ok: false, error: "auth/invalid" };
  }
  if (
    signed.issuer !== binding.nodeId ||
    !sameBotAudience(signed.audience, { kind: "device", deviceId: binding.deviceId })
  ) {
    return { ok: false, error: "auth/invalid" };
  }
  if (
    signed.kid !== binding.nodeKeyFingerprint ||
    signed.payload.keyFingerprint !== binding.nodeKeyFingerprint
  ) {
    return { ok: false, error: "auth/node-key-mismatch" };
  }

  try {
    if (!context.verify(rawNodePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
      return { ok: false, error: "auth/node-key-mismatch" };
    }
  } catch {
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
  if (
    ch.purpose !== "bot-handshake" ||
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
    ch.subject.deviceId !== binding.deviceId
  ) {
    return { ok: false, error: "auth/invalid" };
  }

  return { ok: true, value: signed };
}

export interface BotAppProofVerifyContext {
  readonly expectedChallenge: BotHandshakeChallenge;
  readonly devicePublicKey: string;
  readonly deviceKeyFingerprint: string;
  readonly isChallengeConsumed: (challengeId: string) => boolean;
  readonly time: PlatformTime;
  readonly verify: BotVerify;
  readonly sha256Hex: BotSha256Hex;
}

/**
 * Verifies the App's `bot/hello` (`app-proof`) strictly against the policy-attested
 * device public key and expected handshake challenge, rejecting replays.
 */
export function verifyBotAppProof(
  value: unknown,
  context: BotAppProofVerifyContext,
): BotResult<BotSigned<"app-proof">, BotHandshakeRejectCode> {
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

  if (
    signed.issuer !== challenge.subject.deviceId ||
    !sameBotAudience(signed.audience, { kind: "bot-node", nodeId: challenge.subject.nodeId }) ||
    signed.kid !== context.deviceKeyFingerprint ||
    signed.payload.keyFingerprint !== context.deviceKeyFingerprint ||
    botCanonicalJson(signed.payload.challenge) !== botCanonicalJson(challenge)
  ) {
    return { ok: false, error: "auth/invalid" };
  }

  try {
    if (!context.verify(rawDevicePub, botSigningBytes(signed), b64urlDecode(signed.signature))) {
      return { ok: false, error: "auth/invalid" };
    }
  } catch {
    return { ok: false, error: "auth/invalid" };
  }

  return { ok: true, value: signed };
}

// ---------------------------------------------------------------------------
// Accessor-safe general JSON snapshot for business wire frames & BotContextV1
// ---------------------------------------------------------------------------

function botDataSnapshot(value: unknown): unknown {
  const active = new Set<object>();
  let budget = 0;
  function copy(v: unknown, depth: number): unknown {
    if (++budget > 262_144 || depth > 32) throw new TypeError("Invalid bot data budget");
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v) || Object.is(v, -0)) throw new TypeError("Invalid bot number");
      return v;
    }
    if (!v || typeof v !== "object" || active.has(v)) throw new TypeError("Invalid bot data");
    const proto = Object.getPrototypeOf(v);
    const keys = Reflect.ownKeys(v);
    active.add(v);
    let result: unknown;
    if (Array.isArray(v)) {
      const length = Object.getOwnPropertyDescriptor(v, "length");
      if (
        proto !== Array.prototype ||
        !length ||
        !Object.hasOwn(length, "value") ||
        !Number.isSafeInteger(length.value) ||
        length.value < 0 ||
        length.value > 10_000 ||
        keys.length !== length.value + 1
      ) {
        throw new TypeError("Invalid bot array");
      }
      const items: unknown[] = [];
      for (let i = 0; i < length.value; i++) {
        const d = Object.getOwnPropertyDescriptor(v, String(i));
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) throw new TypeError("Invalid bot array element");
        items.push(copy(d.value, depth + 1));
      }
      result = items;
    } else {
      if (proto !== Object.prototype && proto !== null) throw new TypeError("Invalid bot record");
      const data: Record<string, unknown> = {};
      for (const key of keys) {
        if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") {
          throw new TypeError("Invalid bot object key");
        }
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (!d || !Object.hasOwn(d, "value") || !d.enumerable) throw new TypeError("Invalid bot property descriptor");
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

const isNonEmptyString = (v: unknown, max = 1024): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

const checkBotLimits: Check = v =>
  platformExact(v, {
    maxFrameBytes: positiveInt,
    maxAttachmentBytes: positiveInt,
    maxAttachmentChunkBytes: positiveInt,
    maxDeliverableChunkBytes: positiveInt,
    confirmationTtlMs: positiveInt,
  });

const checkBotActiveTurnSnapshot: Check = v =>
  platformExact(v, {
    turnId: x => isNonEmptyString(x, 128),
    requestId: x => isNonEmptyString(x, 128),
    threadId: x => isNonEmptyString(x, 256),
    status: oneOf(["running", "awaiting_confirmation"]),
    model: isModelId,
    startedAt: platformInteger,
    lastSeq: platformInteger,
  });

const checkBotPendingConfirmation: Check = v =>
  platformExact(v, {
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

const checkBotContextV1: Check = v =>
  platformExact(v, {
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
    negotiatedCaps: checkArray<string>(isCapName, c => c, 128),
    limits: checkBotLimits,
    authEpoch: checkBotAuthEpoch,
    policyRevision: positiveInt,
    leaseExpiresAt: positiveInt,
    policyExpiresAt: positiveInt,
    selectedModel: nullable(isModelId),
    modelCatalog: checkArray<string>(isModelId, m => m, BOT_MAX_MODELS_PER_BOT),
    capabilityPacks: checkArray<string>(checkBotCapabilityPack, p => p, BOT_CAPABILITY_PACKS.length),
    activeTurn: nullable(checkBotActiveTurnSnapshot),
    pendingConfirmations: checkArray<BotPendingConfirmation>(
      checkBotPendingConfirmation,
      c => c.confirmId,
      64,
    ),
  });

export function parseBotContextV1(value: unknown): BotContextV1 | null {
  try {
    const snap = botDataSnapshot(value);
    return checkBotContextV1(snap) ? (snap as BotContextV1) : null;
  } catch {
    return null;
  }
}

export function parseBotHandshakeFrame(value: unknown): BotHandshakeFrame | null {
  let snap: unknown;
  try {
    snap = botDataSnapshot(value);
  } catch {
    return null;
  }
  if (!isPlainRecord(snap)) return null;
  switch (snap.t) {
    case "bot/offer": {
      if (
        !platformExact(snap, {
          t: literal("bot/offer"),
          schemaVersion: literal(1),
          caps: checkArray<string>(isCapName, c => c, 128),
          binding: checkBotBinding,
          connectionNonce: n => isPlatformBase64url(n, 32),
          lease: l => checkBotSigned(l) && (l as BotSigned).purpose === "bot-lease",
        })
      ) {
        return null;
      }
      return snap as unknown as BotOfferFrame;
    }
    case "bot/challenge": {
      if (
        !platformExact(snap, {
          t: literal("bot/challenge"),
          proof: p => checkBotSigned(p) && (p as BotSigned).purpose === "node-proof",
        })
      ) {
        return null;
      }
      return snap as unknown as BotChallengeFrame;
    }
    case "bot/hello": {
      if (
        !platformExact(snap, {
          t: literal("bot/hello"),
          proof: p => checkBotSigned(p) && (p as BotSigned).purpose === "app-proof",
        })
      ) {
        return null;
      }
      return snap as unknown as BotHelloFrame;
    }
    case "bot/accepted": {
      if (
        !platformExact(snap, {
          t: literal("bot/accepted"),
          context: checkBotContextV1,
        })
      ) {
        return null;
      }
      return snap as unknown as BotAcceptedFrame;
    }
    case "bot/rejected": {
      if (
        !platformExact(snap, {
          t: literal("bot/rejected"),
          code: oneOf(BOT_HANDSHAKE_REJECT_CODES),
          ...(Object.hasOwn(snap, "message")
            ? { message: (m: unknown) => typeof m === "string" && m.length <= 512 }
            : {}),
        })
      ) {
        return null;
      }
      return snap as unknown as BotRejectedFrame;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Business RPC argument parsers & wire frame codecs
// ---------------------------------------------------------------------------

const ID_TOKEN_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function checkOptionalKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every(k => allowed.includes(k));
}

function isCanonicalStandardBase64(text: string): boolean {
  if (typeof text !== "string" || text.length === 0 || text.length % 4 !== 0) return false;
  try {
    base64Decode(text);
    return true;
  } catch {
    return false;
  }
}

const checkBotAttachmentRef: Check = v =>
  platformExact(v, {
    attachmentId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
    fileName: x => isNonEmptyString(x, 256) && !/[\\/\u0000-\u001f\u007f]/.test(x as string),
    mimeType: x => typeof x === "string" && (BOT_ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(x),
    bytes: x => positiveInt(x) && (x as number) <= BOT_DEFAULT_LIMITS.maxAttachmentBytes,
    sha256: isSha256Hex,
  });

export function isBotRpcMethod(method: unknown): method is BotRpcMethod {
  return typeof method === "string" && (BOT_RPC_METHODS as readonly string[]).includes(method);
}

export function parseBotRpcArgs<M extends BotRpcMethod>(method: M, rawArgs: unknown): BotRpcArgsMap[M] {
  let args: unknown;
  try {
    args = botDataSnapshot(rawArgs);
  } catch {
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
      if (
        args.attachments !== undefined &&
        !checkArray<BotAttachmentRef>(checkBotAttachmentRef, a => a.attachmentId, 16)(args.attachments)
      ) {
        throw new BotError("protocol/args-invalid", "invalid attachments");
      }
      if (args.text.trim().length === 0 && (!args.attachments || (args.attachments as unknown[]).length === 0)) {
        throw new BotError("protocol/args-invalid", "turn requires non-empty text or attachments");
      }
      if (args.modelOverride !== undefined && !isModelId(args.modelOverride)) {
        throw new BotError("protocol/args-invalid", "invalid modelOverride");
      }
      return args as unknown as BotRpcArgsMap[M];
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
      return args as unknown as BotRpcArgsMap[M];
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
      return args as unknown as BotRpcArgsMap[M];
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
      if (args.limit !== undefined && (!positiveInt(args.limit) || (args.limit as number) > 200)) {
        throw new BotError("protocol/args-invalid", "invalid limit");
      }
      return args as unknown as BotRpcArgsMap[M];
    }

    case "bot/confirm/respond": {
      if (!checkOptionalKeys(args, ["confirmId", "turnId", "toolCallId", "argsDigest", "decision"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/confirm/respond");
      }
      if (
        typeof args.confirmId !== "string" ||
        !ID_TOKEN_RE.test(args.confirmId) ||
        typeof args.turnId !== "string" ||
        !ID_TOKEN_RE.test(args.turnId) ||
        typeof args.toolCallId !== "string" ||
        !ID_TOKEN_RE.test(args.toolCallId) ||
        !isSha256Hex(args.argsDigest)
      ) {
        throw new BotError("protocol/args-invalid", "invalid confirmation identifiers");
      }
      if (!isPlainRecord(args.decision) || typeof args.decision.approved !== "boolean") {
        throw new BotError("protocol/args-invalid", "invalid confirmation decision");
      }
      if (args.decision.approved) {
        if (!checkOptionalKeys(args.decision, ["approved"])) {
          throw new BotError("protocol/args-invalid", "unexpected field in approved decision");
        }
      } else {
        if (
          !checkOptionalKeys(args.decision, ["approved", "reason"]) ||
          (args.decision.reason !== undefined &&
            (typeof args.decision.reason !== "string" || args.decision.reason.length > 512))
        ) {
          throw new BotError("protocol/args-invalid", "invalid declined decision");
        }
      }
      return args as unknown as BotRpcArgsMap[M];
    }

    case "bot/model/set": {
      if (!checkOptionalKeys(args, ["model"]) || !isModelId(args.model)) {
        throw new BotError("protocol/args-invalid", "invalid model");
      }
      return args as unknown as BotRpcArgsMap[M];
    }

    case "bot/schedule/list": {
      if (!checkOptionalKeys(args, ["threadId"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/schedule/list");
      }
      if (args.threadId !== undefined && !isNonEmptyString(args.threadId, 256)) {
        throw new BotError("protocol/args-invalid", "invalid threadId");
      }
      return args as unknown as BotRpcArgsMap[M];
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
      return args as unknown as BotRpcArgsMap[M];
    }

    case "bot/schedule/update": {
      if (
        !checkOptionalKeys(args, [
          "scheduleId",
          "name",
          "prompt",
          "cron",
          "runAt",
          "endAt",
          "timezone",
          "status",
        ])
      ) {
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
      return args as unknown as BotRpcArgsMap[M];
    }

    case "bot/schedule/pause":
    case "bot/schedule/delete": {
      if (!checkOptionalKeys(args, ["scheduleId"])) {
        throw new BotError("protocol/args-invalid", `unexpected field in ${method}`);
      }
      if (typeof args.scheduleId !== "string" || !ID_TOKEN_RE.test(args.scheduleId)) {
        throw new BotError("protocol/args-invalid", "invalid scheduleId");
      }
      return args as unknown as BotRpcArgsMap[M];
    }

    case "bot/attachment/begin": {
      if (!checkOptionalKeys(args, ["uploadId", "fileName", "mimeType", "totalBytes", "sha256"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/begin");
      }
      if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
        throw new BotError("protocol/args-invalid", "invalid uploadId");
      }
      if (
        !isNonEmptyString(args.fileName, 256) ||
        /[\\/\u0000-\u001f\u007f]/.test(args.fileName)
      ) {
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
      return args as unknown as BotRpcArgsMap[M];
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
      return args as unknown as BotRpcArgsMap[M];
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
      return args as unknown as BotRpcArgsMap[M];
    }

    case "bot/attachment/abort": {
      if (!checkOptionalKeys(args, ["uploadId"])) {
        throw new BotError("protocol/args-invalid", "unexpected field in bot/attachment/abort");
      }
      if (typeof args.uploadId !== "string" || !ID_TOKEN_RE.test(args.uploadId)) {
        throw new BotError("protocol/args-invalid", "invalid uploadId");
      }
      return args as unknown as BotRpcArgsMap[M];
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
      if (
        args.length !== undefined &&
        (!positiveInt(args.length) || (args.length as number) > BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes)
      ) {
        throw new BotError("protocol/args-invalid", "invalid length");
      }
      return args as unknown as BotRpcArgsMap[M];
    }
  }
}

export function encodeBotFrame(frame: BotClientFrame | BotServerFrame): string {
  return JSON.stringify(frame);
}

/**
 * Parses and validates one inbound client frame on `/bot/v1`.
 * Throws `BotError` with `transport/frame-too-large`, `protocol/bad-frame`,
 * `protocol/unknown-method`, or `protocol/args-invalid`.
 */
export function parseBotClientFrame(
  rawText: string,
  maxBytes: number = BOT_DEFAULT_LIMITS.maxFrameBytes,
): BotClientFrame {
  if (utf8(rawText).length > maxBytes) {
    throw new BotError("transport/frame-too-large");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    throw new BotError("protocol/bad-frame", "frame is not valid JSON");
  }
  let snap: unknown;
  try {
    snap = botDataSnapshot(decoded);
  } catch {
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
      return { t: "req", id: snap.id, method: snap.method, args } as BotReqFrame;
    }
    case "ping": {
      if (!platformExact(snap, { t: literal("ping"), at: platformInteger })) {
        throw new BotError("protocol/bad-frame", "invalid ping frame");
      }
      return snap as unknown as BotPingFrame;
    }
    case "bye": {
      if (
        !checkOptionalKeys(snap, ["t", "code", "reason"]) ||
        !platformInteger(snap.code) ||
        (snap.reason !== undefined && (typeof snap.reason !== "string" || snap.reason.length > 512))
      ) {
        throw new BotError("protocol/bad-frame", "invalid bye frame");
      }
      return snap as unknown as BotByeFrame;
    }
    default:
      throw new BotError("protocol/bad-frame", `unsupported client frame type: ${snap.t}`);
  }
}

const checkBotWireError: Check = v =>
  isPlainRecord(v) &&
  checkOptionalKeys(v, ["code", "message", "retryable", "details"]) &&
  typeof v.code === "string" &&
  Object.hasOwn(BOT_ERROR_DEFINITIONS, v.code) &&
  typeof v.message === "string" &&
  typeof v.retryable === "boolean" &&
  (v.details === undefined || isPlainRecord(v.details));

const checkBotTurnUsage: Check = v =>
  platformExact(v, {
    inputTokens: platformInteger,
    outputTokens: platformInteger,
    totalTokens: platformInteger,
  });

const checkBotDeliverableSummary: Check = v =>
  platformExact(v, {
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
export function parseBotServerFrame(
  rawText: string,
  maxBytes: number = BOT_DEFAULT_LIMITS.maxFrameBytes,
): BotServerFrame {
  if (utf8(rawText).length > maxBytes) {
    throw new BotError("transport/frame-too-large");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    throw new BotError("protocol/bad-frame", "frame is not valid JSON");
  }
  let snap: unknown;
  try {
    snap = botDataSnapshot(decoded);
  } catch {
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
        return snap as unknown as BotResFrame;
      }
      if (!checkOptionalKeys(snap, ["t", "id", "ok", "error"]) || !checkBotWireError(snap.error)) {
        throw new BotError("protocol/bad-frame", "invalid error res frame");
      }
      return snap as unknown as BotResFrame;
    }
    case "pong": {
      if (!platformExact(snap, { t: literal("pong"), at: platformInteger })) {
        throw new BotError("protocol/bad-frame", "invalid pong frame");
      }
      return snap as unknown as BotPongFrame;
    }
    case "bye": {
      if (
        !checkOptionalKeys(snap, ["t", "code", "reason"]) ||
        !platformInteger(snap.code) ||
        (snap.reason !== undefined && typeof snap.reason !== "string")
      ) {
        throw new BotError("protocol/bad-frame", "invalid bye frame");
      }
      return snap as unknown as BotByeFrame;
    }
    case "error": {
      if (!platformExact(snap, { t: literal("error"), error: checkBotWireError })) {
        throw new BotError("protocol/bad-frame", "invalid error frame");
      }
      return snap as unknown as BotErrorFrame;
    }
    case "bot/turn/started": {
      if (
        !platformExact(snap, {
          t: literal("bot/turn/started"),
          turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          requestId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          threadId: x => isNonEmptyString(x, 256),
          seq: positiveInt,
          model: isModelId,
          startedAt: platformInteger,
        })
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/turn/started frame");
      }
      return snap as unknown as BotTurnStartedFrame;
    }
    case "bot/turn/delta": {
      if (
        !platformExact(snap, {
          t: literal("bot/turn/delta"),
          turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          threadId: x => isNonEmptyString(x, 256),
          seq: positiveInt,
          kind: oneOf(["text", "reasoning"]),
          delta: x => typeof x === "string",
          at: platformInteger,
        })
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/turn/delta frame");
      }
      return snap as unknown as BotTurnDeltaFrame;
    }
    case "bot/tool/progress": {
      if (
        !checkOptionalKeys(snap, [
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
          !checkArray<string>(x => typeof x === "string" && ID_TOKEN_RE.test(x), id => id, 64)(snap.deliverableIds)) ||
        !platformInteger(snap.at)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/tool/progress frame");
      }
      return snap as unknown as BotToolProgressFrame;
    }
    case "bot/confirm/request": {
      if (
        !platformExact(snap, {
          t: literal("bot/confirm/request"),
          turnId: x => typeof x === "string" && ID_TOKEN_RE.test(x),
          threadId: x => isNonEmptyString(x, 256),
          seq: positiveInt,
          confirmation: checkBotPendingConfirmation,
        })
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/confirm/request frame");
      }
      return snap as unknown as BotConfirmRequestFrame;
    }
    case "bot/confirm/closed": {
      if (
        !checkOptionalKeys(snap, ["t", "confirmId", "turnId", "threadId", "seq", "reason", "at"]) ||
        typeof snap.confirmId !== "string" ||
        !ID_TOKEN_RE.test(snap.confirmId) ||
        typeof snap.turnId !== "string" ||
        !ID_TOKEN_RE.test(snap.turnId) ||
        !isNonEmptyString(snap.threadId, 256) ||
        (snap.seq !== undefined && !positiveInt(snap.seq)) ||
        !oneOf(["approved", "declined", "expired", "cancelled", "revoked", "turn_ended"])(snap.reason) ||
        !platformInteger(snap.at)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/confirm/closed frame");
      }
      return snap as unknown as BotConfirmClosedFrame;
    }
    case "bot/turn/terminal": {
      if (
        !checkOptionalKeys(snap, [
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
          !checkArray<BotDeliverableSummary>(checkBotDeliverableSummary, d => d.deliverableId, 64)(
            snap.deliverables,
          )) ||
        (snap.error !== undefined && !checkBotWireError(snap.error)) ||
        !platformInteger(snap.finishedAt)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/turn/terminal frame");
      }
      return snap as unknown as BotTurnTerminalFrame;
    }
    case "bot/access/revoked": {
      if (
        !checkOptionalKeys(snap, ["t", "nodeId", "botId", "accountId", "reason", "authEpoch", "at"]) ||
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
        !platformInteger(snap.at)
      ) {
        throw new BotError("protocol/bad-frame", "invalid bot/access/revoked frame");
      }
      return snap as unknown as BotAccessRevokedFrame;
    }
    default:
      throw new BotError("protocol/bad-frame", `unsupported server frame type: ${snap.t}`);
  }
}

export { PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_LIFETIME_MS };

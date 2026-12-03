import { PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_LIFETIME_MS } from "./platform.ts";
import { type BotGoogleConnectionRequest } from "./bot-google.ts";
import { type BotConnectorHint, type BotTurnSource } from "./bot-turn-sources.ts";
import { type TrustKeyset } from "./trust-keys.ts";
import { type PlatformTime, type PlatformVerify } from "./platform-sign.ts";
export declare const BOT_PROTOCOL_VERSION: "bot/v1";
export declare const BOT_PROTOCOL_PATH: "/bot/v1";
export declare const BOT_SCHEMA_VERSION: 1;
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
export declare const BOT_REASONING_EFFORTS: readonly ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export type BotReasoningEffort = (typeof BOT_REASONING_EFFORTS)[number];
export declare const BOT_PERSONAL_MAX_NAME = 80;
export declare const BOT_PERSONAL_MAX_INSTRUCTIONS = 4000;
export declare const BOT_PERSONAL_MAX_PER_ACCOUNT = 32;
export declare const BOT_PERSONAL_COMMAND_LIFETIME_MS = 120000;
export declare const BOT_PERSONAL_SYNC_BATCH = 16;
export declare const BOT_PERSONAL_AVATAR_SHAPES: readonly ["whale", "wave", "star", "moon", "leaf", "spark"];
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
    readonly "personal/settings-conflict": {
        readonly retryable: false;
        readonly message: "personal bot instructions changed since they were loaded";
    };
    readonly "google/connection-conflict": {
        readonly retryable: false;
        readonly message: "Google connection changed since it was loaded";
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
export type BotConfirmDecision = {
    readonly approved: true;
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
export interface BotHistoryItem {
    readonly messageId: string;
    readonly role: "user" | "assistant" | "system" | "tool";
    readonly text: string;
    readonly createdAt: number;
    readonly sources?: readonly BotTurnSource[];
    readonly connectorHints?: readonly BotConnectorHint[];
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
    /** Explicit node support. Older runtimes can echo the requested capability without supporting it. */
    readonly googleConnection?: true;
    /** Explicit node support. Requires {@link BOT_CAP_TURN_STATUS}. */
    readonly turnStatus?: true;
    /** Explicit node support. Requires {@link BOT_CAP_RECENT_HISTORY}. */
    readonly recentHistory?: true;
    /** Explicit node support. Requires {@link BOT_CAP_TURN_SOURCES}. */
    readonly turnSources?: true;
    /** Present only with {@link BOT_CAP_CHAT_FEATURES}. Verify the field as well as the capability. */
    readonly chatFeatures?: BotChatFeatures;
    readonly capabilityPacks: readonly BotCapabilityPack[];
    readonly activeTurn: BotActiveTurnSnapshot | null;
    readonly pendingConfirmations: readonly BotPendingConfirmation[];
}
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
export type BotHandshakeFrame = BotOfferFrame | BotChallengeFrame | BotHelloFrame | BotAcceptedFrame | BotRejectedFrame;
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
export interface BotTurnStatusArgs {
    readonly requestId: string;
    readonly threadId: string;
}
export interface BotTurnStatusResponse {
    readonly requestId: string;
    readonly status: BotTurnTerminalStatus | "running" | "not_dispatched";
    /** May be absent for a request undergoing preflight or with no ledger record. */
    readonly turnId?: string;
}
export interface BotHistoryArgs {
    readonly threadId?: string;
    readonly cursor?: string;
    readonly limit?: number;
    /** Requires {@link BOT_CAP_RECENT_HISTORY}. Starts at the newest page and returns a cursor for older pages. */
    readonly order?: "recent";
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
    /** Requires {@link BOT_CAP_REASONING}. Omitted selects the model default. */
    readonly reasoningEffort?: BotReasoningEffort;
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
    "bot/turn/status": BotTurnStatusArgs;
    "bot/history": BotHistoryArgs;
    "bot/confirm/respond": BotConfirmRespondArgs;
    "bot/model/set": BotModelSetArgs;
    "bot/personal/settings/get": Record<string, never>;
    "bot/personal/settings/set": {
        readonly expectedRevision: number;
        readonly instructions: string;
    };
    "bot/google/connection": BotGoogleConnectionRequest;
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
export declare const BOT_RPC_METHODS: readonly BotRpcMethod[];
export type BotReqFrame<M extends BotRpcMethod = BotRpcMethod> = M extends BotRpcMethod ? {
    readonly t: "req";
    readonly id: string;
    readonly method: M;
    readonly args: BotRpcArgsMap[M];
} : never;
export type BotResFrame = {
    readonly t: "res";
    readonly id: string;
    readonly ok: true;
    readonly value?: unknown;
} | {
    readonly t: "res";
    readonly id: string;
    readonly ok: false;
    readonly error: BotWireError;
};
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
export type BotConfirmClosedReason = "approved" | "declined" | "expired" | "cancelled" | "revoked" | "turn_ended";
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
    readonly assistantMessageId?: string;
    readonly sources?: readonly BotTurnSource[];
    readonly connectorHints?: readonly BotConnectorHint[];
    readonly usage?: BotTurnUsage;
    readonly deliverables?: readonly BotDeliverableSummary[];
    readonly error?: BotWireError;
    readonly finishedAt: number;
}
export type BotAccessRevokedReason = "grant_revoked" | "grant_disabled" | "account_disabled" | "registration_revoked" | "login_revoked" | "node_revoked" | "epoch_mismatch" | "lease_expired" | "policy_expired" | "time_untrusted";
export interface BotAccessRevokedFrame {
    readonly t: "bot/access/revoked";
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly reason: BotAccessRevokedReason;
    readonly authEpoch?: BotAuthEpoch;
    readonly at: number;
}
export type BotPushFrame = BotTurnStartedFrame | BotTurnDeltaFrame | BotToolProgressFrame | BotConfirmRequestFrame | BotConfirmClosedFrame | BotTurnTerminalFrame | BotAccessRevokedFrame;
export type BotClientFrame = BotOfferFrame | BotHelloFrame | BotReqFrame | BotPingFrame | BotByeFrame;
export type BotServerFrame = BotChallengeFrame | BotAcceptedFrame | BotRejectedFrame | BotResFrame | BotPushFrame | BotPongFrame | BotByeFrame | BotErrorFrame;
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
export declare function computeBotOfferDigest(offer: BotOfferFrame, sha256Hex: BotSha256Hex): string;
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
export declare const isBotNodeId: (v: unknown) => v is string;
export declare const isBotId: (v: unknown) => v is string;
export declare const isBotBindingId: (v: unknown) => v is string;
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
export declare function verifyBotNodeProof(value: unknown, context: BotNodeProofVerifyContext): BotResult<BotSigned<"node-proof">, BotHandshakeRejectCode>;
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
export declare function verifyBotAppProof(value: unknown, context: BotAppProofVerifyContext): BotResult<BotSigned<"app-proof">, BotHandshakeRejectCode>;
export declare function parseBotContextV1(value: unknown): BotContextV1 | null;
export declare function parseBotHandshakeFrame(value: unknown): BotHandshakeFrame | null;
export declare function isBotRpcMethod(method: unknown): method is BotRpcMethod;
export declare function parseBotRpcArgs<M extends BotRpcMethod>(method: M, rawArgs: unknown): BotRpcArgsMap[M];
export declare function parseBotTurnStatusResponse(value: unknown): BotTurnStatusResponse | null;
export declare function encodeBotFrame(frame: BotClientFrame | BotServerFrame): string;
/**
 * Parses and validates one inbound client frame on `/bot/v1`.
 * Throws `BotError` with `transport/frame-too-large`, `protocol/bad-frame`,
 * `protocol/unknown-method`, or `protocol/args-invalid`.
 */
export declare function parseBotClientFrame(rawText: string, maxBytes?: number): BotClientFrame;
/**
 * Parses and validates one outbound server frame on `/bot/v1`.
 */
export declare function parseBotServerFrame(rawText: string, maxBytes?: number): BotServerFrame;
export { PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_LIFETIME_MS };
export declare const PLATFORM_BOT_NODE_CHALLENGES_PATH: "/api/v1/bot-nodes/challenges";
export declare const PLATFORM_BOT_NODE_REGISTER_PATH: "/api/v1/bot-nodes/register";
export declare const PLATFORM_BOT_NODE_REPORT_PATH: "/api/v1/bot-nodes/report";
export declare const PLATFORM_BOT_NODE_CONTROL_PATH: "/api/v1/bot-nodes/control";
export declare const PLATFORM_BOT_NODE_CONTROL_ACKS_PATH: "/api/v1/bot-nodes/control-acks";
export declare const PLATFORM_BOT_NODE_PUSH_EVENTS_PATH: "/api/v1/bot-nodes/push/events";
export declare const PLATFORM_APP_BOTS_PATH: "/api/v1/app/bots";
export declare const PLATFORM_APP_PERSONAL_BOTS_PATH: "/api/v1/app/bots/personal";
export declare const PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH: "/api/v1/app/bots/personal/operations";
export declare const PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH: "/api/v1/bot-nodes/personal/sync";
export declare const PLATFORM_BOT_CONNECT_PATH: "/api/v1/bot-connect";
export declare const PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH: "/api/v1/app/bot-push/preferences";
export declare const PLATFORM_APP_BOT_PUSH_STATUS_PATH: "/api/v1/app/bot-push/status";
export declare const PLATFORM_APP_BOT_PUSH_RESOLVE_PATH: "/api/v1/app/bot-push/resolve";
export declare const BOT_MIN_APP_VERSION: "0.7.0";
export declare const BOT_NODE_PRESENCE_MS: 60000;
export declare const BOT_CONTROL_MAX_WAIT_MS: 25000;
export declare const BOT_PUSH_EVENT_LIFETIME_MS: 600000;
export declare const BOT_NODE_PROOF_HEADER: "x-bot-node-proof";
export declare const BOT_NODE_IDENTITY_HEADER: "x-bot-node-identity";
export declare const BOT_NODE_POLL_HEADER: "x-bot-node-poll";
export declare const BOT_NODE_PROOF_PURPOSES: readonly ["bot-node-register", "bot-node-control", "bot-node-control-ack", "bot-node-push"];
export type BotNodeProofPurpose = (typeof BOT_NODE_PROOF_PURPOSES)[number];
export interface BotNodeChallengeRequest {
    readonly path: string;
    readonly bodyDigest: string;
    readonly nodeId: string;
    readonly publicKey: string | null;
}
export interface BotNodeHttpChallenge {
    readonly schemaVersion: 1;
    readonly challengeId: string;
    readonly nonce: string;
    readonly purpose: BotNodeProofPurpose;
    readonly issuer: string;
    readonly audience: {
        readonly kind: "platform";
        readonly platformId: string;
    };
    readonly origin: string;
    readonly method: "POST" | "GET";
    readonly path: string;
    readonly bodyDigest: string;
    readonly issuedAt: number;
    readonly expiresAt: number;
}
export interface BotNodeHttpProofPayload {
    readonly schemaVersion: 1;
    readonly challenge: BotNodeHttpChallenge;
    readonly keyFingerprint: string;
}
export interface BotNodeHttpSignedProof {
    readonly schemaVersion: 1;
    readonly purpose: "bot-node-http-proof";
    readonly issuer: string;
    readonly audience: {
        readonly kind: "platform";
        readonly platformId: string;
    };
    readonly kid: string;
    readonly payload: BotNodeHttpProofPayload;
    readonly signature: string;
}
export declare const parseBotNodeChallengeRequest: (v: unknown) => BotNodeChallengeRequest | null;
export declare const parseBotNodeHttpChallenge: (v: unknown) => BotNodeHttpChallenge | null;
export declare const parseBotNodeHttpSignedProof: (v: unknown) => BotNodeHttpSignedProof | null;
export declare function botNodeHttpProofSigningBytes(value: Omit<BotNodeHttpSignedProof, "signature"> | BotNodeHttpSignedProof): Uint8Array;
export interface BotNodeHttpProofVerifyContext {
    readonly nodeId: string;
    readonly publicKey: string;
    readonly keyFingerprint: string;
    readonly expectedChallenge: BotNodeHttpChallenge;
    readonly time: PlatformTime;
    readonly verify: BotVerify;
}
export declare function verifyBotNodeHttpProof(value: unknown, context: BotNodeHttpProofVerifyContext): BotResult<BotNodeHttpSignedProof, BotHandshakeRejectCode>;
export declare const parseBotDescriptor: (v: unknown) => BotDescriptor | null;
export interface BotNodeRegisterRequest {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly publicKey: string;
    readonly displayName: string;
    readonly transport: BotTransportKind;
    readonly endpoint: string;
    readonly tlsSpkiSha256B64: string | null;
    readonly runtimeVersion: string;
}
export interface BotNodeRegisterResponse {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly publicKey: string;
    readonly keyFingerprint: string;
    readonly displayName: string;
    readonly transport: BotTransportKind;
    readonly endpoint: string;
    readonly tlsSpkiSha256B64: string | null;
    readonly approval: BotApprovalStatus;
    readonly status: BotNodeStatus;
    readonly nodeEpoch: number;
    readonly desiredRevision: number;
    readonly appliedRevision: number;
    readonly runtimeVersion: string;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export declare function parseBotNodeRegisterRequest(value: unknown): BotNodeRegisterRequest | null;
export declare function parseBotNodeRegisterResponse(value: unknown): BotNodeRegisterResponse | null;
export interface BotNodeReportRequest {
    readonly schemaVersion: 1;
    readonly reportRevision: number;
    readonly bots: readonly BotDescriptor[];
}
export interface BotNodeReportResponse {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly reportRevision: number;
    readonly acceptedCount: number;
    readonly reportedAt: number;
}
export declare function parseBotNodeReportRequest(value: unknown): BotNodeReportRequest | null;
export declare function parseBotNodeReportResponse(value: unknown): BotNodeReportResponse | null;
export interface BotNodeControlPollRequest {
    readonly afterCursor: number;
    readonly reconcileOperationIds: readonly string[];
    readonly waitMs: number;
}
export declare function parseBotNodeControlPollRequest(value: unknown): BotNodeControlPollRequest | null;
export declare const BOT_NODE_CONTROL_ACK_STATUSES: readonly ["applied", "failed", "unknown"];
export type BotNodeControlAckStatus = (typeof BOT_NODE_CONTROL_ACK_STATUSES)[number];
export interface BotNodeControlAckRequest {
    readonly operationId: string;
    readonly status: BotNodeControlAckStatus;
    readonly resultRevision: number | null;
    readonly controlCursor: number;
    readonly error: string | null;
    readonly resultDigest: string;
}
export declare const parseBotNodeControlAckRequest: (value: unknown) => BotNodeControlAckRequest | null;
export declare function botNodeControlAckDigestBytes(nodeId: string, desiredRevision: number, result: Omit<BotNodeControlAckRequest, "resultDigest">): Uint8Array;
export type BotNodeControlDeliveryKind = "policy" | "login-revocation" | "operation";
export interface BotNodeControlDelivery {
    readonly cursor: number;
    readonly operationId: string;
    readonly kind: BotNodeControlDeliveryKind;
    readonly desiredRevision: number;
    readonly baseAppliedRevision: number;
    readonly snapshot: BotSigned<"bot-policy"> | null;
    readonly revocation: BotSigned<"bot-login-revocation"> | null;
}
export interface BotNodeControlReconciliation {
    readonly delivery: BotNodeControlDelivery;
    readonly ack: BotNodeControlAckRequest;
}
export interface BotNodeControlPollResponse {
    readonly schemaVersion: 1;
    readonly nodeId: string;
    readonly desiredRevision: number;
    readonly appliedRevision: number;
    readonly controlCursor: number;
    readonly restrictionPendingRevision: number | null;
    readonly deliveries: readonly BotNodeControlDelivery[];
    readonly reconciliation: readonly BotNodeControlReconciliation[];
}
export declare const parseBotNodeControlDelivery: (value: unknown) => BotNodeControlDelivery | null;
export declare function parseBotNodeControlPollResponse(value: unknown): BotNodeControlPollResponse | null;
export declare const BOT_NODE_PRESENCE_STATES: readonly ["online", "offline", "unknown"];
export type BotNodePresenceState = (typeof BOT_NODE_PRESENCE_STATES)[number];
export interface BotNodePresence {
    readonly nodeId: string;
    readonly state: BotNodePresenceState;
    readonly validForMs: number | null;
}
export interface AppBotDirectoryItem {
    readonly nodeId: string;
    readonly nodeDisplayName: string;
    readonly bot: BotDescriptor;
    readonly role: BotGrantRole;
    readonly grantEpoch: number;
    readonly presence: BotNodePresenceState;
    readonly presenceValidForMs: number | null;
}
export interface AppBotsResponse {
    readonly schemaVersion: 1;
    readonly bots: readonly AppBotDirectoryItem[];
}
export declare const BOT_PERSONAL_STATES: readonly ["preparing", "ready", "failed", "disabled", "deleting", "deleted"];
export type BotPersonalState = (typeof BOT_PERSONAL_STATES)[number];
export interface BotPersonalItem {
    readonly nodeId: string;
    readonly botId: string;
    readonly displayName: string;
    readonly avatar: BotPersonalAvatar;
    readonly revision: number;
    readonly operationId: string;
    readonly state: BotPersonalState;
}
export interface BotPersonalAppDirectory {
    readonly schemaVersion: 1;
    readonly creation: {
        readonly limit: number;
        readonly used: number;
        readonly available: boolean;
    } | null;
    readonly bots: readonly BotPersonalItem[];
}
interface BotPersonalAppearance {
    readonly displayName: string;
    readonly avatar: BotPersonalAvatar;
}
type BotPersonalTarget = {
    readonly nodeId: string;
    readonly botId: string;
    readonly expectedRevision: number;
};
export type BotPersonalMutation = {
    readonly operationId: string;
} & (({
    readonly type: "create";
} & BotPersonalAppearance) | ({
    readonly type: "update";
} & BotPersonalTarget & BotPersonalAppearance) | ({
    readonly type: "delete";
} & BotPersonalTarget));
export interface BotPersonalSettings {
    readonly revision: number;
    readonly instructions: string;
}
export declare const parseBotPersonalItem: (value: unknown) => BotPersonalItem | null;
export declare const parseBotPersonalAppDirectory: (value: unknown) => BotPersonalAppDirectory | null;
export declare const parseBotPersonalMutation: (value: unknown) => BotPersonalMutation | null;
export declare const parseBotPersonalSettings: (value: unknown) => BotPersonalSettings | null;
export interface BotPersonalCommand {
    readonly schemaVersion: 1;
    readonly platformId: string;
    readonly nodeId: string;
    readonly operationId: string;
    readonly botId: string;
    readonly ownerAccountId: string;
    readonly templateId: string;
    readonly revision: number;
    readonly issuedAt: number;
    readonly expiresAt: number;
    readonly change: ({
        readonly type: "upsert";
    } & BotPersonalAppearance) | {
        readonly type: "delete";
    };
}
export interface BotPersonalSignedCommand {
    readonly payload: BotPersonalCommand;
    readonly keyId: string;
    readonly signature: string;
}
export declare function botPersonalCommandSigningBytes(payload: BotPersonalCommand): Uint8Array;
/**
 * Verify a Gateway personal-bot command against the unified trust keyset
 * (bot domain, `bot-personal-command` purpose). The caller still checks
 * nodeId/platformId binding and operation idempotency.
 */
export declare function verifyBotPersonalCommand(signed: BotPersonalSignedCommand, context: {
    readonly keyset: TrustKeyset;
    readonly issuer: string;
    readonly time: PlatformTime;
    readonly verify: BotVerify;
}): BotResult<BotPersonalCommand, "auth/invalid" | "auth/expired" | "authority/unavailable">;
export interface BotPersonalNodeAck {
    readonly operationId: string;
    readonly botId: string;
    readonly revision: number;
    readonly status: "applied" | "failed";
    readonly descriptor: BotDescriptor | null;
    readonly error: "template-unavailable" | "revision-conflict" | "apply-failed" | null;
}
export interface BotPersonalNodeSyncRequest {
    readonly schemaVersion: 1;
    readonly templateId: string;
    readonly acknowledgements: readonly BotPersonalNodeAck[];
}
export interface BotPersonalNodeSyncResponse {
    readonly schemaVersion: 1;
    readonly commands: readonly BotPersonalSignedCommand[];
}
export declare const parseBotPersonalNodeSyncRequest: (value: unknown) => BotPersonalNodeSyncRequest | null;
export declare const parseBotPersonalNodeSyncResponse: (value: unknown) => BotPersonalNodeSyncResponse | null;
export interface BotConnectRequest {
    readonly nodeId: string;
    readonly botId: string;
    readonly registrationId: string;
}
export interface BotConnectResponse {
    readonly schemaVersion: 1;
    readonly binding: BotBinding;
    readonly lease: BotSigned<"bot-lease">;
    readonly presence: BotNodePresence;
}
export declare function parseAppBotsResponse(value: unknown): AppBotsResponse | null;
export declare function parseBotConnectRequest(value: unknown): BotConnectRequest | null;
export declare function parseBotConnectResponse(value: unknown): BotConnectResponse | null;
export declare const BOT_PUSH_KINDS: readonly ["bot/turn-ended", "bot/confirm-request", "bot/schedule-fired"];
export type BotPushKind = (typeof BOT_PUSH_KINDS)[number];
export declare const isBotPushEventId: (v: unknown) => v is string;
export declare const isBotPushDeliveryId: (v: unknown) => v is string;
export declare const isBotPushSubscriptionId: (v: unknown) => v is string;
export declare function botPushEventIdentityBytes(nodeId: string, botId: string, kind: BotPushKind, threadId: string, source: string | number): Uint8Array;
export declare function makeBotPushEventId(nodeId: string, botId: string, kind: BotPushKind, threadId: string, source: string | number, sha256Hex: BotSha256Hex): string;
export interface BotPushPublishRequest {
    readonly schemaVersion: 1;
    readonly action: "publish";
    readonly requestId: string;
    readonly eventId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly kind: BotPushKind;
    readonly confirmId?: string;
    readonly policyRevision: number;
    readonly occurredAt: number;
    readonly expiresAt: number;
    readonly online?: boolean;
}
export interface BotPushRevokeRequest {
    readonly schemaVersion: 1;
    readonly action: "revoke";
    readonly requestId: string;
    readonly eventId: string;
    readonly expiresAt: number;
}
export type BotPushEventRequest = BotPushPublishRequest | BotPushRevokeRequest;
export type BotPushEventResponse = {
    readonly schemaVersion: 1;
    readonly eventId: string;
} & ({
    readonly state: "recorded";
    readonly queued: number;
    readonly accepted: number;
    readonly invalidated: number;
} | {
    readonly state: "revoked";
});
export interface BotPushPreferencesRequest {
    readonly schemaVersion: 1;
    readonly requestId: string;
    readonly registrationId: string;
    readonly channelGeneration: number;
    readonly nodeId: string;
    readonly botId: string;
    readonly revision: number;
    readonly kinds: readonly BotPushKind[];
}
export interface BotPushSubscription {
    readonly kind: BotPushKind;
    readonly subscriptionId: string;
}
export interface BotPushPreferencesResponse {
    readonly schemaVersion: 1;
    readonly revision: number;
    readonly subscriptions: readonly BotPushSubscription[];
}
export interface BotPushStatusRequest {
    readonly schemaVersion: 1;
    readonly registrationId: string;
    readonly nodeId: string;
    readonly botId: string;
}
export type BotPushStatusResponse = {
    readonly schemaVersion: 1;
    readonly nodeAvailable: boolean;
} & ({
    readonly channelGeneration: null;
    readonly channelActive: false;
    readonly channelState: "missing";
} | {
    readonly channelGeneration: number;
    readonly channelActive: true;
    readonly channelState: "active";
} | {
    readonly channelGeneration: number;
    readonly channelActive: false;
    readonly channelState: "retired" | "invalid-token";
});
export interface BotPushResolveRequest {
    readonly schemaVersion: 1;
    readonly registrationId: string;
    readonly deliveryId: string;
}
export interface BotPushResolveResponse {
    readonly schemaVersion: 1;
    readonly targetKind: "bot";
    readonly nodeId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly kind: BotPushKind;
    readonly confirmId?: string;
    readonly eventId: string;
    readonly expiresAt: number;
}
export interface BotPushProviderData {
    readonly v: "1";
    readonly deliveryId: string;
    readonly subscriptionId: string;
    readonly eventId: string;
    readonly channelGeneration: string;
    readonly expiresAt: string;
}
export declare function parseBotPushEventRequest(value: unknown): BotPushEventRequest | null;
export declare function parseBotPushEventResponse(value: unknown): BotPushEventResponse | null;
export declare function parseBotPushPreferencesRequest(value: unknown): BotPushPreferencesRequest | null;
export declare function parseBotPushPreferencesResponse(value: unknown): BotPushPreferencesResponse | null;
export declare function parseBotPushStatusRequest(value: unknown): BotPushStatusRequest | null;
export declare function parseBotPushStatusResponse(value: unknown): BotPushStatusResponse | null;
export declare function parseBotPushResolveRequest(value: unknown): BotPushResolveRequest | null;
export declare function parseBotPushResolveResponse(value: unknown): BotPushResolveResponse | null;
export declare function parseBotPushProviderData(value: unknown): BotPushProviderData | null;

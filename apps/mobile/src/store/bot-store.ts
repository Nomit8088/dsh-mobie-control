import { BotCoordStore } from "./bot-coord.ts";
import { BotWork, managedDetailQuestion, supportsWorkEntry, workTimeZone } from "./bot-work.ts";
import { decodeQuotes } from "../chat/quote-cards.ts";
import type { WorkDisplay } from "../chat/work-progress.ts";
import { workFile, workOrder } from "../chat/work-order.ts";
import { BotCoordCenter, parseCoordQuestion, type CoordLookup } from "./bot-coord-topics.ts";
import { botHomeKey, confirmationBinding, dispatchBinding, queryBotHome, type BotHomeTarget } from "./bot-home-tasks.ts";
import type { HomeTask, HomeTaskSource } from "./home-tasks.ts";
/**
 * Pure-TS state store for independent remote Bots (`/bot/v1`, M4).
 *
 * Zero React Native imports so `node --test` drives the complete lifecycle directly:
 *  - Bot directory refresh (`GET /api/v1/app/bots`) with old-Gateway `404` & `503 keyset` graceful degradation;
 *  - On-demand `/bot/v1` session connection, 4-step Ed25519 handshake, `bot/history` load, and heartbeat;
 *  - Reconnection with `bot/turn/subscribe({ afterSeq })` and gap/snapshot reconciliation;
 *  - Streaming delta + tool progress projection, explicit cancellation, and strict NO auto-replay on `unknown` turns;
 *  - Confirmation cards (6-tuple binding, single-submit guard, `bot/confirm/closed` synchronization);
 *  - Whitelist model switching (`bot/model/set`), personal schedules CRUD (`bot/schedule/*`);
 *  - Chunked attachment upload (`bot/attachment/*`) and verified chunked deliverable reads (`bot/deliverable/read`);
 *  - Offline read-only fallback via Keystore-encrypted `BotCache`;
 *  - Immediate disconnect + cache retirement on `bot/access/revoked`, logout, account switch, or registrationEpoch bump.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
  BOT_DEFAULT_LIMITS,
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_COMPUTER,
  BOT_CAP_COORD_TOPICS,
  BOT_SHARED_GROUP_ANCHOR,
  parseBotDispatchConfigResult,
  parseBotClientFrame,
  isCompleteBrowserPreview, isCompleteComputerExecPreview, parseBotPrivateRpcArgs, type BotPrivateCard, type BotPrivateOperation, type BotPrivateStep, type BotPrivateTopic,
  type BotPrivateCardResult, type BotPrivateLookupResult, type BotWireAction, type BotActionResult,
  type BotPrivateDecideResult, type BotPrivateRetryReadResult, type BotPrivateRevision,
  BOT_CAP_COORD_VIEW,
  BOT_COORD_TOPICS_CHANGED,
  BOT_COORD_TOPICS_RESET,
  BOT_CAP_CTEAM_CONNECTION,
  BOT_CAP_DSH_DISPATCH,
  parseBotCoordResult,
  parseBotRouteCurrentResponse,
  parseBotRouteListResponse,
  parseBotRouteSelectResponse,
  type BotRouteListResponse,
  BOT_CAP_PERSONAL,
  parsePersonalRequest,
  parsePersonalView,
  type PersonalRequest,
  type PersonalView,
  BOT_CAP_TASKS,
  BOT_CAP_TASK_COMMAND_READ,
  BOT_CAP_TASK_ANCHORS,
  BOT_CAP_TASK_REFUSAL,
  BOT_CAP_TASK_BIND_REFUSAL,
  isTaskExecuteRpcMethod,
  isTaskFileRpcMethod,
  isTaskQueueRpcMethod,
  isTaskViewRpcMethod,
  parseBotSpaceListResponse,
  parseBotTaskContextReadResponse,
  parseBotTaskEventsResponse,
  type BotTaskEventsResponse,
  parseBotTaskGetResponse,
  parseBotTaskListResponse,
  parseBotTaskStatusReceipt,
  type BotTaskListFilter,
  type BotTaskStatusReceipt,
  type BotTaskFileAction,
  type BotTaskView,
  type TaskRpcMethod,
  BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_GITLAB_PROJECT_READ,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_GOOGLE_CONNECTION,
  parseBotConnectorAccessRequest,
  parseBotConnectorAccessResponse,
  type BotConnectorAccessRequest,
  type BotConnectorAccessResponse,
  type BotConnectorChangedFrame,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_MCP_TOOL_DIRECTORY,
  BOT_CAP_MEMORY,
  BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_REASONING,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MANAGED_SKILLS_DISPATCH,
  type BotManagedSkillSummary,
  parseBotManagedSkillListResponse,
  parseBotManagedSkillSetResponse,
  BOT_CAP_THREADS,
  BOT_CAP_TURN_STATUS,
  BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS,
  BOT_REASONING_EFFORTS,
  BotError,
  acceptsBotWork, isBotWorkThread, parseBotWorkEntryArgs,
  acceptsBotToolTrace, BOT_TOOL_TRACE_TTL_MS, isBotInternalTool, type BotToolTraceResult,
  botAuthEpochsEqual,
  checkBotPersonalInstructions,
  parseBotCliConnectionRequest,
  parseBotCliConnectionResponse,
  parseBotCTeamConnectionRequest,
  parseBotCTeamConnectionResponse,
  parseBotDshConnectionRequest,
  parseBotDshConnectionView,
  parseBotDshDispatches,
  parseBotGitLabConnectionRequest,
  parseBotGitLabConnectionResponse,
  parseBotGoogleConnectionRequest,
  parseBotGoogleConnectionResponse,
  parseBotMailConnectionRequest,
  parseBotMailConnectionResponse,
  parseBotMcpConnectionRequest,
  parseBotMcpConnectionResponse,
  parseBotMemoryClearResponse,
  parseBotMemoryDeleteResponse,
  parseBotMemoryListResponse,
  parseBotMemorySearchResponse,
  parseBotMemoryUpsertResponse,
  parseBotModelOptions,
  parseBotObsidianConnectionRequest,
  parseBotObsidianConnectionResponse,
  parseBotPersonalMutation,
  parseBotPersonalSettings,
  parseBotSkillDeleteResponse,
  parseBotSkillGetResponse,
  parseBotSkillListResponse,
  parseBotSkillUpsertResponse,
  parseBotThreadClearResponse,
  parseBotThreadCreateResponse,
  parseBotThreadDeleteResponse,
  parseBotThreadListResponse,
  parseBotThreadUpdateResponse,
  parseBotTurnStatusResponse,
  base64Decode,
  b64urlEncode,
  isBotChatImageMimeType,
  isBotChatModelId,
  isBotCoordTopicId,
  isOwnedBotThreadId,
  isBotMemoryChangeEvents,
  isBotThreadSuggestion,
  isBotTurnSources,
  makeBotPushEventId,
  type AppBotDirectoryItem,
  type BotAccessRevokedReason,
  type BotAttachmentRef,
  type BotChatAttachmentMimeType,
  type BotCliConnectionRequest,
  type BotCliConnectionResponse,
  type BotComputerContext,
  type BotComputerControlAction,
  type BotComputerControlResult,
  type BotComputerSettings,
  type BotComputerSettingsSetArgs,
  type BotComputerStateMode,
  type BotComputerStatusResult,
  type BotComputerStreamCloseResult,
  type BotComputerStreamOpenResult,
  type BotConfirmDecision,
  type BotCTeamConnectionRequest,
  type BotCTeamConnectionResponse,
  type BotGitLabConnectionRequest,
  type BotGitLabConnectionResponse,
  type BotObsidianConnectionRequest,
  type BotObsidianConnectionResponse,
  type BotReasoningEffort,
  type BotContextV1,
  type BotDeliverableChunk,
  type BotDeliverableSummary,
  type BotDispatchReceiptMeta,
  type BotDispatchReceiptMilestone,
  type BotDshConnectionRequest,
  type BotDshConnectionView,
  type BotDshDispatchReceipt,
  type BotGoogleConnectionRequest,
  type BotGoogleConnectionResponse,
  type BotMailConnectionRequest,
  type BotMailConnectionResponse,
  type BotMcpConnectionRequest,
  type BotMcpConnectionResponse,
  type BotHistoryItem,
  type BotHistoryPage,
  type BotMemoryChangeEvent,
  type BotThreadSuggestion,
  type BotMemoryClearArgs,
  type BotMemoryClearResponse,
  type BotMemoryDeleteArgs,
  type BotMemoryDeleteResponse,
  type BotMemoryListArgs,
  type BotMemoryListResponse,
  type BotMemorySearchArgs,
  type BotMemorySearchResponse,
  type BotMemoryUpsertArgs,
  type BotMemoryUpsertResponse,
  type BotPendingConfirmation,
  type BotPersonalAppDirectory,
  type BotPersonalAvatar,
  type BotPersonalItem,
  type BotPersonalMutation,
  type BotPersonalSettingsSetArgs,
  type BotPushFrame,
  type BotRpcArgsMap,
  type BotSchedule,
  type BotScheduleCreateArgs,
  type BotScheduleUpdateArgs,
  type BotSha256Hex,
  type BotSkillDeleteResponse,
  type BotSkillDetail,
  type BotSkillListResponse,
  type BotSkillSource,
  type BotSkillUpsertArgs,
  type BotSkillUpsertResponse,
  type BotThreadClearResponse,
  type BotThreadDeleteResponse,
  type BotThreadSummary,
  type BotThreadUpdateArgs,
  type BotTurnStatusResponse,
  type BotTurnSource,
  type BotVerify,
  type MacHostProfile,
} from "@dsh-mobile/protocol";
import { isChromeTool } from "../computer/browser.ts";
import type {
  AppBotsDirectoryResult,
  PlatformAccountClient,
  PlatformAccountFailure,
  PlatformAccountResult,
} from "../agent/platform-account.ts";
import {
  IDLE_THUMBNAIL_STATE,
  VolatileImageThumbnailCache,
  type ImageThumbnailEntry,
  type ThumbnailState,
} from "../attachments/image-thumbnail-cache.ts";
import { encodeBase64 } from "../preview/model.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import { platformElapsedMs, platformMonotonicNow } from "../contracts/platform-diagnostics.ts";
import type { DefaultNetworkState } from "../native/default-network.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import { platformGenerationMatches, type PlatformTransportGeneration } from "../contracts/platform-transport.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { PinnedTransport, PublicWssTransport } from "../contracts/transport.ts";
import {
  BotNetworkError,
  connectBotSession,
  supportsBotAutoReview,
  supportsBotKnowledge,
  supportsBotKnowledgeHub,
  supportsBotModelOptions,
  supportsBotRouteOptions,
  supportsBotPrivateApproval, supportsBotPrivateRecords, supportsBotPrivateRevise, supportsBotReplyActions,
  supportsBotSpaces,
  supportsBotTaskFiles,
  supportsBotTaskQueue,
  supportsBotTaskQueueSubmit,
  supportsBotTasks,
  supportsBotTasksExecute,
  supportsBotTasksView,
  type BotConnectionHandle,
} from "../transport/bot-connection.ts";
import { BOT_RECONNECT_DELAYS_MS, BOT_STABLE_CONNECTION_MS, botCloseReason, botDialError,
  emitBotConnectionEvent, observeBotDial, type BotConnectionEvent } from "./bot-reconnect.ts";
export type { BotConnectionEvent } from "./bot-reconnect.ts";
import { readAutoReview, readReviewTrust, reviewRejection, reviewTurn, sameReviewScope, writeAutoReview,
  type AutoReviewChange, type AutoReviewState } from "./bot-auto-review.ts";
import { BotTaskDispatch, knownTaskVersion } from "./bot-task-dispatch.ts";
import {
  BotTaskQueueController,
  currentTaskQueueState,
  taskQueueStageCandidates,
  type BotTaskQueueCandidate,
} from "./bot-task-queue.ts";
import {
  BotTaskFilesController,
  TaskFileByteCache,
  createMemoryTaskFileCacheOps,
  withTaskFileRetirement,
} from "./bot-task-files.ts";
import { isBotAvatarAccessory, type BotAvatarAccessory } from "../theme/bot-appearance.ts";
import {
  BotCache,
  botCacheOwnerKey,
  botCacheScopeKey,
  projectLatestMessagePreview,
  recheckBotReply,
  type BotCacheRegistration,
  type BotCacheScopeTuple,
  type CachedBotSummary,
} from "./bot-cache.ts";
import { BotGroupStore } from "./bot-group-store.ts";
import { SkillResourcesStore } from "./skill-resources.ts";
import { BotSpacesStore, SPACES_DENIED_TEXT, type BotSpaceScopeInfo } from "./bot-spaces.ts";
import { PRIVATE_CHAT_V2, TOOL_TRACE, WORK_LOOKUP } from "../chat/private-chat-variant.ts";
import { approvalOptions, sameApproval } from "../chat/private-approval.ts";
import { PrivateStepStore } from "./private-steps.ts";
import { ReplyActions } from "./reply-actions.ts";
import { newer, privateTopic, readPrivateRecords } from "./private-records.ts";
import { dispatchReceiptText, receiptLabels } from "./dispatch-receipt-text.ts";
import { dispatchFiles, PrivateDispatchController, type PrivateDispatchOptions } from "./private-dispatch.ts";
import { supportsBotDispatchConfig, supportsBotDispatchPlan } from "../transport/bot-connection.ts";
import { requestedConnector, type ConnectorRequest } from "./bot-connector-guide.ts";
import { BotKnowledgeStore, withKnowledgeReference } from "./bot-knowledge.ts";
import { BotSpacePolicyStore } from "./bot-space-policy.ts";
import { botPrefKey, getBotHomePrefsStore } from "./bot-home-prefs.ts";
import { botDshApprovalTarget, isBotDshWriteTool, isBotRouteApproval, scopedDshTasks } from "./bot-dsh-view.ts";
import { usesLiveConfirmation } from "../chat/private-approval.ts";
import {
  BOT_TASK_CACHE_LIMITS,
  BotTaskSnapshotCache,
  type BotTaskCacheScope,
  type BotTaskLocalDraft,
  type BotTaskLocalDraftStatus,
  type CachedBotTaskDetailSnapshot,
} from "./bot-task-cache.ts";
import {
  botTaskScopeKey,
  createEmptyBotTasksState,
  deriveTaskDegradedReason,
  describeBindRefusal,
  hasTaskBindRefusal, guardBindViews,
  hasTaskRefusal,
  isTerminalTaskState,
  mergeEvidenceMessages,
  mergeTaskEvents,
  mergeTaskViewIntoList,
  reconcileTaskCommandView,
  type BotTaskDegradedReason,
  type BotTaskDetailState,
  type BotTaskEventsState,
  type BotTaskEvidenceState,
  type BotTaskKnownHost,
  type BotTasksSessionState,
} from "./bot-tasks.ts";

export { BotTaskSnapshotCache };
export type {
  BotTaskDegradedReason,
  BotTaskDetailState,
  BotTaskEventsState,
  BotTaskEvidenceState,
  BotTaskKnownHost,
  BotTaskLocalDraft,
  BotTaskLocalDraftStatus,
  BotTasksSessionState,
};

export type BotDirectoryStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unsupported"
  | "error";

export type BotConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline"
  | "revoked"
  | "error";

export interface BotToolActivity {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation";
  readonly summary?: string;
  readonly deliverableIds?: readonly string[];
  readonly at: number;
}

export interface BotChatMessage {
  readonly attachments?: readonly BotAttachmentRef[];
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: number;
  readonly truncated?: true;
  readonly deliverables?: readonly BotDeliverableSummary[];
  readonly dshDispatches?: readonly BotDshDispatchReceipt[];
  /** Controlled zero-LLM follow-up receipt metadata emitted on authoritative task milestones. */
  readonly dispatchReceipt?: BotDispatchReceiptMeta;
  readonly sources?: readonly BotTurnSource[];
  readonly memoryEvents?: readonly BotMemoryChangeEvent[];
  /** `bot/v1/thread-suggest`: the Bot suggests continuing the triggering request in a new thread. */
  readonly threadSuggestion?: BotThreadSuggestion;
  /** Failure summary attached to user turns that failed without committing to Mastra memory. */
  readonly turnError?: { readonly code: string; readonly message: string };
}

// Only terminal and history frames establish this link. Never infer it from text or an ID prefix.
const replyTurns = new WeakMap<BotChatMessage, string>();

export function replyTurnId(message: BotChatMessage): string | undefined {
  return replyTurns.get(message);
}

export interface BotStreamingTurn {
  readonly turnId: string;
  readonly requestId: string;
  readonly threadId: string;
  readonly model: string;
  readonly startedAt: number;
  readonly lastSeq: number;
  readonly text: string;
  readonly thinking: boolean;
  readonly tools: readonly BotToolActivity[];
}

export interface BotInFlightTurnRequest {
  readonly threadId?: string;
  readonly draftScope?: string;
  readonly requestId: string;
  readonly createdAt: number;
  readonly text?: string;
  readonly attachments?: readonly BotAttachmentRef[];
  readonly outcome: "sending" | "dispatched" | "unknown";
  readonly turnId?: string;
}

export interface BotTurnRecovery {
  readonly request: BotInFlightTurnRequest;
  readonly status: BotTurnStatusResponse["status"] | "checking" | "legacy" | "unavailable";
}

export interface BotRouteChoice extends BotRouteListResponse {
  readonly sourceMessageId: string;
  readonly text: string;
  readonly intentId: string;
  readonly busy: boolean;
  readonly selectedOptionId?: string;
  readonly canReselect?: boolean;
  readonly error?: string;
}

const approvalEditTools = new Set(["bot_google_gmail_write", "bot_mail_write", "bot_google_calendar_write", "bot_google_drive_write", "bot_gitlab_write"]);

export interface BotConfirmationEntry {
  readonly routeChanged?: boolean;
  readonly confirmation: BotPendingConfirmation;
  readonly submitting: boolean;
  readonly error?: string;
}

export interface BotLoadedDeliverable {
  readonly deliverableId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly sha256: string;
}

/**
 * Memory-only record attaching an inline 16:10 Mac screen preview card to a completed
 * turn's assistant message. NEVER persisted to `BotCache`.
 *  - `live === true` ONLY while this is the most recent turn and no subsequent user turn
 *    has been sent yet (clickable to enter fullscreen `BotComputerModal`).
 *  - Once the user sends the next turn (or disconnects), `live` flips to `false` so the
 *    scrolling card turns into a grayed-out locked non-clickable box.
 */
export interface BotComputerTurnRecord {
  readonly browser?: boolean;
  readonly messageId: string;
  readonly turnId: string;
  readonly live: boolean;
  readonly summary: string;
  readonly toolCount: number;
  readonly finishedAt: number;
}

export interface ActiveBotSessionSnapshot {
  readonly autoReview?: AutoReviewState;
  readonly privateCards?: readonly BotPrivateCard[];
  readonly privateOperations?: readonly BotPrivateOperation[];
  readonly privateServerOffset?: number;
  /** First authoritative private page after foreground or connection change. No cached authority. */
  readonly privateRecovery?: { readonly syncedAt: number; readonly attempts: readonly string[] };
  readonly privateChecking?: readonly string[];
  readonly actionUncertain?: boolean;
  readonly cancellingTurnId?: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly nodeDisplayName: string;
  readonly description: string;
  readonly connectionState: BotConnectionState;
  readonly connectionSerial?: number;
  readonly connectorRequest?: (ConnectorRequest & { messageId: string; threadId: string; context: BotContextV1 }) | null;
  readonly dshAccess?: { context: BotContextV1; hosts: ReadonlySet<string> } | null;
  readonly routeChoice?: BotRouteChoice | null;
  /** Live visible assistant text only. History and replay update the body without notifying readers. */
  readonly replyBodyRevision?: number;
  readonly offlineReadOnly: boolean;
  readonly offlineSavedAt: number | null;
  readonly context: BotContextV1 | null;
  readonly managedSkills?: {
    readonly items: readonly BotManagedSkillSummary[];
    readonly busy: boolean;
    readonly message?: string;
  };
  readonly activeThreadId: string | null;
  readonly threads: readonly BotThreadSummary[];
  readonly threadsLoading: boolean;
  readonly threadsError: string | null;
  readonly undoneMemoryEventIds: readonly string[];
  readonly messages: readonly BotChatMessage[];
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly loadingHistory: boolean;
  readonly historyLoaded: boolean;
  readonly streaming: BotStreamingTurn | null;
  /** Most recent successful live terminal observed in this active session. */
  readonly completedTurnId: string | null;
  readonly inFlightRequest: BotInFlightTurnRequest | null;
  readonly turnRecovery: BotTurnRecovery | null;
  readonly pendingConfirmations: readonly BotConfirmationEntry[];
  readonly selectedModel: string | null;
  readonly modelCatalog: readonly string[];
  /** Adjustable efforts per model id from the handshake or a model options refresh. */
  readonly modelEfforts: Readonly<Record<string, readonly BotReasoningEffort[]>>;
  /** Stored effort for {@link selectedModel}. `null` means the model default. */
  readonly selectedReasoningEffort: BotReasoningEffort | null;
  readonly imageModels: readonly string[];
  /** Undefined when a legacy runtime did not advertise attachment types. */
  readonly attachmentMimeTypes: readonly BotChatAttachmentMimeType[] | undefined;
  readonly loadingModelOptions: boolean;
  readonly modelOptionsError: string | null;
  readonly savingModel: boolean;
  readonly schedules: readonly BotSchedule[];
  readonly schedulesLoading: boolean;
  readonly schedulesError: string | null;
  readonly tasks: BotTasksSessionState;
  readonly deliverables: readonly BotDeliverableSummary[];
  /** Admin Mac computer live state (memory-only; NEVER persisted to BotCache). */
  readonly computer: BotComputerContext | null;
  readonly computerStateMode: BotComputerStateMode | null;
  readonly computerStateReason: string | null;
  readonly computerProfile: MacHostProfile | null;
  readonly computerTurnRecords: readonly BotComputerTurnRecord[];
  readonly revokedReason: BotAccessRevokedReason | null;
  readonly lastError: string | null;
}

export type BotActiveState = ActiveBotSessionSnapshot;

function isBotReasoningEffort(value: unknown): value is BotReasoningEffort {
  return typeof value === "string" && (BOT_REASONING_EFFORTS as readonly string[]).includes(value);
}

/** An older runtime may echo the cap without the fields; then no effort UI is offered. */
function contextReasoning(ctx: BotContextV1): Pick<ActiveBotSessionSnapshot, "modelEfforts" | "selectedReasoningEffort"> {
  if (!ctx.negotiatedCaps.includes(BOT_CAP_REASONING) || ctx.modelEfforts === undefined) {
    return { modelEfforts: {}, selectedReasoningEffort: null };
  }
  return { modelEfforts: ctx.modelEfforts, selectedReasoningEffort: ctx.selectedReasoningEffort ?? null };
}

/** Fence for one P4-D file request: the exact connection, context, thread and task scope it was issued in. */
interface BotTaskFileToken {
  readonly conn: BotConnectionHandle;
  readonly context: BotContextV1;
  readonly threadId: string;
  readonly scopeKey: string;
}

/** Fence for one P6/P7 space or knowledge request: the exact connection, context and topic it was issued on. */
interface BotSpaceToken {
  readonly conn: BotConnectionHandle;
  readonly context: BotContextV1;
  readonly threadId: string;
}

interface BotTurnReplay {
  readonly turnId: string;
  throughSeq: number | null;
  readonly approvals: Map<string, { seq: number; confirmation: BotPendingConfirmation }>;
  readonly pendingBodySeqs: number[];
  pendingCompletion: { seq: number; previousCompletedTurnId: string | null } | null;
}

interface BotTurnProgress {
  seq: number;
  threadId?: string;
  superseded?: boolean;
  terminal?: "unknown" | "final";
  approvalsThrough?: number;
  replacingConfirmId?: string;
  routeUncertain?: boolean;
  selectedRoute?: { intentId: string; revision: number; optionId: string };
  closed?: Set<string>;
}

type PersonalCreateIntent = Extract<BotPersonalMutation, { type: "create" }> & {
  readonly accessory?: BotAvatarAccessory;
  /** In-memory only. Neither field belongs in the Gateway request or the create journal. */
  readonly instructions?: string;
  readonly target?: { readonly nodeId: string; readonly botId: string; readonly grantEpoch?: number; readonly retryAccessory?: boolean };
};

function pendingSetup(intent: PersonalCreateIntent, item: BotPersonalItem, retryAccessory: boolean): PersonalCreateIntent | null {
  if (!intent.instructions && !retryAccessory) return null;
  return { ...intent, target: { nodeId: item.nodeId, botId: item.botId, retryAccessory } };
}

function parsePersonalCreateIntent(saved: unknown): PersonalCreateIntent | null {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
  const { accessory, ...input } = saved as Record<string, unknown>;
  const mutation = parseBotPersonalMutation(input);
  if (mutation?.type !== "create") return null;
  return isBotAvatarAccessory(accessory) ? { ...mutation, accessory } : mutation;
}

interface PersonalBotsSnapshot {
  readonly scope: number | null;
  readonly status: "idle" | "ready" | "unsupported" | "error";
  readonly refreshing: boolean;
  readonly directory: BotPersonalAppDirectory | null;
  readonly error: PlatformAccountFailure | null;
  readonly createIntent: PersonalCreateIntent | null;
  readonly submitting: boolean;
  readonly journalError: boolean;
}

const emptyPersonalBots: PersonalBotsSnapshot = {
  scope: null, status: "idle", refreshing: false, directory: null, error: null,
  createIntent: null, submitting: false, journalError: false,
};

export function canCreatePersonalBot(personal: PersonalBotsSnapshot): boolean {
  return personal.scope !== null && personal.status === "ready" && personal.error === null && !personal.journalError
    && personal.directory?.creation?.available === true && !personal.createIntent && !personal.submitting;
}

function stalePersonalRequest() {
  return { ok: false, error: "stale-generation", recoverable: true } as const;
}

function unknownPersonalOutcome(failure: PlatformAccountFailure): boolean {
  return failure.error === "invalid-response" || (failure.recoverable === true && (failure.status === undefined || failure.status >= 500));
}

export interface BotMessagePreview {
  readonly text: string;
  readonly at: number;
}

export interface BotStoreSnapshot {
  readonly directoryStatus: BotDirectoryStatus;
  readonly bots: readonly AppBotDirectoryItem[];
  readonly cachedBots: readonly CachedBotSummary[];
  readonly recentPreviews?: Readonly<Record<string, BotMessagePreview>>;
  readonly directoryError: PlatformAccountFailure | null;
  readonly refreshingDirectory: boolean;
  readonly checkedAt: number | null;
  readonly personal: PersonalBotsSnapshot;
  readonly active: ActiveBotSessionSnapshot | null;
}

export type BotGroupNotificationSignalEvent =
  | {
      readonly action: "signal";
      readonly eventId: string;
      readonly nodeId: string;
      readonly groupId: string;
      readonly shared: boolean;
      readonly kind: "bot/group-message" | "bot/group-mention" | "bot/group-confirm-request";
      readonly confirmId?: string;
      readonly mentioned?: boolean;
      readonly urgent: boolean;
      readonly occurredAt: number;
      readonly expiresAt?: number;
    }
  | {
      readonly action: "revoke";
      readonly eventId: string;
      readonly nodeId: string;
      readonly groupId: string;
      readonly shared: boolean;
      readonly confirmId: string;
    };

export type BotNotificationSignalEvent =
  | {
      readonly action: "signal";
      readonly eventId: string;
      readonly nodeId: string;
      readonly botId: string;
      readonly threadId: string;
      readonly kind: "bot/turn-ended" | "bot/confirm-request";
      readonly confirmId?: string;
      readonly privateApproval?: true;
      readonly urgent: boolean;
      readonly occurredAt: number;
      readonly expiresAt?: number;
    }
  | {
      readonly action: "revoke";
      readonly eventId: string;
      readonly nodeId: string;
      readonly botId: string;
      readonly threadId: string;
      readonly kind: "bot/confirm-request";
      readonly confirmId: string;
      readonly occurredAt: number;
    };

export type BotPushThreadOpenOutcome =
  | "opened"
  | "thread-deleted-fallback-main"
  | "offline-cache"
  | "offline-unavailable"
  | "revoked"
  | "dropped";

export interface BotStoreOptions {
  readonly workLookup?: boolean;
  readonly toolTrace?: boolean;
  readonly workTimer?: import('../chat/work-progress.ts').WorkTimer;
  readonly account: Pick<
    PlatformAccountClient,
    | "getAuthorizedSession"
    | "listBots"
    | "connectBot"
    | "ensureBusinessTime"
    | "sampleTrustedTime"
    | "currentGeneration"
  > & Partial<Pick<PlatformAccountClient, "getAccountProfile" | "listPersonalBots" | "mutatePersonalBot" | "listSharedBotGroups" | "saveSharedBotGroup"
    | "retireSharedBotGroup" | "sharedBotGroupInvites" | "connectSharedBotGroup" | "skillResource" | "listBotSpacePolicies" | "setBotSpacePolicy">>;
  readonly personalStorage?: Pick<KeyValueStore, "get" | "set" | "delete">;
  readonly appearanceStorage?: KeyValueStore;
  readonly crypto: DeviceCrypto;
  readonly publicTransport: PublicWssTransport;
  readonly pinnedTransport?: Pick<PinnedTransport, "openSocket">;
  readonly cache: BotCache;
  readonly taskCache?: BotTaskSnapshotCache;
  /** P4-D phone copies of verified task snapshots; every task-cache retirement also wipes it. Defaults to memory. */
  readonly taskFileCache?: TaskFileByteCache;
  readonly sha256Hex?: BotSha256Hex;
  readonly verify?: BotVerify;
  readonly now?: () => number;
  readonly heartbeatIntervalMs?: number;
  readonly onConnectionEvent?: (event: BotConnectionEvent) => void;
  readonly onBotRevoked?: (event: { nodeId: string; botId: string; reason: BotAccessRevokedReason }) => void;
  readonly onConfirmClosed?: (event: { nodeId: string; botId: string; confirmId: string }) => void;
  /** Lightweight zero-body real-time signals for foreground banners and unread counters (CET-19). */
  readonly onNotificationSignal?: (event: BotNotificationSignalEvent) => void;
  /** Lightweight zero-body real-time group signals for foreground banners and unread counters (CET-19 Stage 2). */
  readonly onGroupNotificationSignal?: (event: BotGroupNotificationSignalEvent) => void;
  /** Stops all native Mac computer stream loopback proxies on teardown, switch, logout, or revocation. */
  readonly stopComputerStreams?: () => void;
  /** Waits before each controlled re-negotiation after a space policy save (at most this many attempts). */
  readonly spacesReconnectDelaysMs?: readonly number[];
  /** Timer used for those waits; tests pass a controlled clock. Defaults to `setTimeout`. */
  readonly spacesReconnectSleep?: (delayMs: number) => Promise<void>;
}

/** Default backoff of the controlled reconnects after a space policy save (Gateway re-signs, the node syncs). */
export const SPACES_RECONNECT_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000];

/**
 * `skipped`: already in effect, no dial; `negotiated`: in effect after a dial; `exhausted`: attempts used up while the
 * node still did not list the saved state; `unverified`: the last check could not read a valid list; `cancelled`.
 */
export type SpacesReconnectOutcome = "negotiated" | "exhausted" | "unverified" | "cancelled" | "skipped";

const APP_CONNECTION_CAPS = {
  gitlab: BOT_CAP_GITLAB_CONNECTION,
  cteam: BOT_CAP_CTEAM_CONNECTION,
  obsidian: BOT_CAP_OBSIDIAN_CONNECTION,
} as const;

export type BotAppConnector = keyof typeof APP_CONNECTION_CAPS;

const CONNECTOR_CAPS = {
  ...APP_CONNECTION_CAPS,
  google: BOT_CAP_GOOGLE_CONNECTION,
  cli: BOT_CAP_CLI_CONNECTORS,
  mail: BOT_CAP_MAIL_CONNECTION,
  mcp: BOT_CAP_MCP_CONNECTIONS,
} as const;
type ConnectorKind = keyof typeof CONNECTOR_CAPS;

function historyOrder(ctx: BotContextV1): { order: "recent" } | undefined {
  return ctx.recentHistory === true && ctx.negotiatedCaps.includes(BOT_CAP_RECENT_HISTORY) ? { order: "recent" } : undefined;
}

function hasTurnStatus(ctx: BotContextV1): boolean {
  return ctx.turnStatus === true && ctx.negotiatedCaps.includes(BOT_CAP_TURN_STATUS);
}

/** Shown when the node refuses a topic's history on a live connection (its space is no longer available). */
export const BOT_SPACE_UNAVAILABLE_TEXT = "该空间不可用：此话题的内容已从本机移除。";

function unknownSendResult() {
  return { ok: false, code: "turn/result-unknown", message: "发送状态待确认，请检查原消息状态" } as const;
}

function actionNotAdmitted(error: unknown): error is BotError {
  return error instanceof BotError && ["turn/quota-exceeded", "turn/busy", "turn/request-id-conflict"].includes(error.code);
}

const TURN_UNVERIFIED = "本次回复未完成，暂时无法核实结果。请到任务中心或原记录查看进展。";
const BOT_ACCESS_LOST = "Bot 访问授权已失效，本地加密缓存已清理。请回到原入口重新核对权限。";
const HAS_CHINESE_TEXT = /[\u3400-\u9fff]/u;

export function humanizeBotRpcError(code: string, fallback: string): string {
  switch (code) {
    case "turn/failed":
      return HAS_CHINESE_TEXT.test(fallback) ? fallback : TURN_UNVERIFIED;
    case "turn/quota-exceeded":
      return "今日账号 Bot 交互额度已用完（UTC 00:00 重置），如需调整请联系管理员。";
    case "turn/model-not-allowed":
      return "当前模型未分配给此账号，请在底部切换已分配的模型。";
    case "search/quota-exceeded":
      return "今日账号联网搜索次数已达上限（UTC 00:00 重置）。";
    case "schedule/quota-exceeded":
      return "账号活跃定时任务数量已达上限。";
    case "schedule/interval-too-short":
      return "定时任务触发间隔短于管理员配置的最小间隔。";
    case "capability/unavailable":
      return "管理员未对当前账号开放该能力，或节点尚未启用此能力。";
    case "permission/denied":
      return "当前账号未获授权或授权已失效，请回到原入口重新核对权限。";
    case "dsh/unavailable":
      return "DSH 派发服务暂不可用，请稍后重试。";
    case "dsh/host-offline":
      return "目标主机当前离线，请检查主机连接状态。";
    case "dsh/target-changed":
      return "任务目标或授权已变更，请刷新后重新核对。";
    case "dsh/result-unknown":
      return "结果待核实，未自动重发；请检查原主机或前往工作台核对";
    case "turn/busy":
      return "当前已有回合正在执行，请等待完成后重试。";
    case "computer/unavailable":
      return "Mac 宿主机守护进程未连接或未启用，请检查 Mac mini 运行状态。";
    case "computer/permission-missing":
      return "Mac 缺少「录屏与系统录音」或「辅助功能」权限，请在 Mac mini 系统设置中授权后重试。";
    case "computer/screen-locked":
      return "Mac 当前处于锁屏状态，桌面画面与 GUI 操作暂不可用（配置查询与审批命令仍可用）。";
    case "computer/host-busy":
      return "检测到你正在 Mac 本机操作键鼠，Bot 已自动暂停礼让。";
    case "computer/blocked-app":
      return "副屏前台命中受保护的敏感应用，Bot 已自动拦截，请改由手机人工接管处理。";
    case "computer/takeover-active":
      return "当前处于人工接管模式，已暂停 Bot 键鼠操作；点击「交还 Bot」后继续。";
    case "computer/model-no-vision":
      return "当前所选模型不支持图片输入，无法执行视觉桌面操作，请切换支持图片的模型。";
    case "computer/exec-denied":
      return "该本机命令触及宿主机安全护栏，已被硬性拒绝。";
    case "computer/exec-timeout":
      return "Mac 本机命令执行超时并已中止，请缩小范围或延长超时后重试。";
    case "computer/busy-by-other-bot":
      return "另一只 Bot 正在使用 Mac 副屏，请稍后再试。";
    case "memory/locked":
      return "该条记忆已锁定，无法自动改删，请先在记忆管理页解锁。";
    case "memory/secret-rejected":
      return "内容疑似包含密码、Token 或密钥，已自动拦截，不会写入长期记忆。";
    case "memory/limit-exceeded":
      return "当前作用域的记忆条目已达上限，请先清理部分旧记忆后再保存。";
    case "memory/not-found":
      return "未找到对应的记忆条目，可能已被删除。";
    case "thread/has-active-schedules":
      return "该话题下仍有活跃定时任务，请先暂停或删除相关定时任务后再删除话题。";
    case "thread/cannot-delete-main":
      return "默认主话题不支持删除，如需重置对话请使用「清空当前上下文」。";
    case "thread/limit-exceeded":
      return "该 Bot 的话题数量已达上限，请先归档或删除不再需要的话题。";
    case "thread/forbidden":
      return "无权访问或修改该话题。";
    case "thread/not-found":
      return "未找到对应的话题，可能已被删除。";
    case "skill/invalid":
      return "Skill 格式或内容不符合安全规范（仅支持声明式 Markdown，≤ 16 KiB，禁止脚本）。";
    case "skill/limit-exceeded":
      return "账号私有 Skill 数量已达上限，请先删除不需要的 Skill 后再添加。";
    case "skill/not-found":
      return "未找到对应的 Skill。";
    case "connector/target-blocked":
      return "节点的连接策略拦截了此目标，请检查地址或联系管理员。";
    case "connector/auth-failed":
      return "授权验证失败，请检查访问令牌和权限。";
    case "connector/connect-failed":
      return "节点暂时无法连接到此服务，请检查服务地址和状态。";
    case "connector/not-connected":
      return "连接已断开或需要重新授权，请刷新后查看。";
    case "connector/conflict":
      return "连接设置已变更，请刷新后重试。";
    case "connector/limit-exceeded":
      return "连接数量已达上限，请先断开不再使用的连接。";
    case "obsidian/unsafe-path":
      return "笔记或 Skills 目录不符合安全规则，请使用仓库内的相对路径。";
    case "obsidian/quota-exceeded":
      return "仓库超出同步容量上限，请缩小同步范围或清理仓库后重试。";
    case "obsidian/sync-failed":
      return "仓库同步失败，请检查分支、访问权限及远程仓库状态。";
    default:
      return fallback;
  }
}

function botErrorMessage(error: { code?: string; message: string } | undefined, fallback: string): string {
  if (error && HAS_CHINESE_TEXT.test(error.message)) return error.message;
  return error?.code ? humanizeBotRpcError(error.code, fallback) : fallback;
}

function chatTurnError(error?: BotChatMessage["turnError"]) {
  return {
    code: (error?.code ?? "turn/failed").slice(0, 64),
    message: botErrorMessage(error, TURN_UNVERIFIED).slice(0, 300),
  };
}

function defaultSha256Hex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

function sameSession(a: PlatformSessionRecord | null, b: PlatformSessionRecord | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.loginSessionId === b.loginSessionId &&
      a.accountId === b.accountId &&
      a.deviceId === b.deviceId &&
      a.deviceKeyFingerprint === b.deviceKeyFingerprint &&
      a.platformOrigin === b.platformOrigin &&
      a.platformId === b.platformId)
  );
}

function parseBotDispatchReceiptMeta(raw: unknown, messageId: string): BotDispatchReceiptMeta | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.dispatchId !== "string" || !r.dispatchId || typeof r.attemptId !== "string" || !r.attemptId) return undefined;
  if (typeof r.milestone !== "string" || !Object.hasOwn(receiptLabels, r.milestone)
    || messageId !== `drec:${r.attemptId}:${r.milestone}`) return undefined;
  if (typeof r.hostId !== "string" || !r.hostId || typeof r.hostName !== "string" || typeof r.workspaceName !== "string") return undefined;
  const files = Array.isArray(r.files)
    ? r.files.filter((f): f is { ref: string; name: string } =>
        Boolean(f && typeof f === "object" && typeof (f as { ref?: unknown }).ref === "string" && typeof (f as { name?: unknown }).name === "string"))
        .map(f => ({ ref: f.ref, name: f.name }))
    : undefined;
  return {
    dispatchId: r.dispatchId,
    attemptId: r.attemptId,
    milestone: r.milestone as BotDispatchReceiptMilestone,
    hostId: r.hostId,
    hostName: r.hostName,
    workspaceName: r.workspaceName,
    ...(typeof r.sessionId === "string" && r.sessionId ? { sessionId: r.sessionId } : {}),
    ...(files?.length ? { files } : {}),
    ...(typeof r.verifiedAt === "number" && Number.isFinite(r.verifiedAt) ? { verifiedAt: r.verifiedAt } : {}),
  };
}

function mergeHistoryItems(
  existing: readonly BotChatMessage[],
  incoming: readonly BotHistoryItem[],
  mode: "replace" | "prepend" | "append",
): BotChatMessage[] {
  const mapped: BotChatMessage[] = [];
  for (const item of incoming) {
    if (item.role !== "user" && item.role !== "assistant") continue;
    const dshDispatches = parseBotDshDispatches(item.dshDispatches);
    const dispatchReceipt = item.role === "assistant" ? parseBotDispatchReceiptMeta(item.dispatchReceipt, item.messageId) : undefined;
    const turnError = item.role === "user" && item.turnError && typeof item.turnError.code === "string"
      && typeof item.turnError.message === "string" && item.turnError.message.trim().length > 0
      ? chatTurnError(item.turnError)
      : undefined;
    const msg: BotChatMessage = {
      messageId: item.messageId,
      role: item.role,
      text: dispatchReceiptText(item.messageId.startsWith('read:') ? recheckBotReply(item) : item),
      createdAt: item.createdAt,
      ...(dshDispatches?.length ? { dshDispatches } : {}),
      ...(dispatchReceipt ? { dispatchReceipt } : {}),
      ...(isBotTurnSources(item.sources) ? { sources: item.sources } : {}),
      ...(isBotMemoryChangeEvents(item.memoryEvents) ? { memoryEvents: item.memoryEvents } : {}),
      ...(item.role === "assistant" && isBotThreadSuggestion(item.threadSuggestion) ? { threadSuggestion: item.threadSuggestion } : {}),
      ...(turnError ? { turnError } : {}),
    };
    if (item.role === "assistant" && typeof item.turnId === "string" && item.turnId.length > 0) {
      replyTurns.set(msg, item.turnId);
    }
    mapped.push(msg);
  }
  if (mode === "replace") {
    const previous = new Map(existing.map(message => [message.messageId, message] as const));
    return mapped.map(message => {
      const old = previous.get(message.messageId);
      if (!old) return message;
      const { truncated: _cachedPreview, dshDispatches: _previousDshDispatches, dispatchReceipt: _previousReceipt, ...metadata } = old;
      const merged = { ...metadata, ...message };
      const turnId = replyTurnId(message) ?? replyTurnId(old);
      if (turnId && merged.role === "assistant") replyTurns.set(merged, turnId);
      return merged;
    });
  }
  const seen = new Set(existing.map(m => m.messageId));
  const additions = mapped.filter(m => !seen.has(m.messageId));
  if (mode === "prepend") return [...additions, ...existing];
  return [...existing, ...additions].sort((left, right) => left.createdAt - right.createdAt);
}

function applyLatestHistory(
  active: ActiveBotSessionSnapshot,
  page: BotHistoryPage,
  recent: boolean,
): Pick<ActiveBotSessionSnapshot, "messages" | "historyCursor" | "hasMoreHistory" | "historyLoaded"> {
  const messages = mergeHistoryItems(active.messages, page.items, "replace");
  if (recent && messages.length && active.historyLoaded) {
    const newIds = new Set(messages.map(message => message.messageId));
    const firstOverlap = active.messages.findIndex(message => newIds.has(message.messageId));
    if (firstOverlap > 0) {
      return {
        messages: [...active.messages.slice(0, firstOverlap), ...messages],
        historyCursor: active.historyCursor,
        hasMoreHistory: active.hasMoreHistory,
        historyLoaded: true,
      };
    }
  }
  return { messages, historyCursor: page.nextCursor, hasMoreHistory: page.hasMore, historyLoaded: true };
}

function toHistoryItemsForCache(messages: readonly BotChatMessage[]): BotHistoryItem[] {
  return messages.map(m => ({
    messageId: m.messageId,
    role: m.role,
    text: m.text,
    createdAt: m.createdAt,
  }));
}

const TERMINAL_TASK_STATES: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);

function isNewerOrEqualTaskView(candidate: BotTaskView, current: BotTaskView): boolean {
  if (candidate.revision !== current.revision) return candidate.revision > current.revision;
  if (TERMINAL_TASK_STATES.has(current.state) && !TERMINAL_TASK_STATES.has(candidate.state)) return false;
  if (candidate.lastSeq !== current.lastSeq) return candidate.lastSeq > current.lastSeq;
  return candidate.syncedAt >= current.syncedAt;
}

function hostsFromTaskItems(items: readonly BotTaskView[]): BotTaskKnownHost[] {
  const seen = new Map<string, string>();
  for (const item of items) {
    if (!seen.has(item.target.hostId)) {
      seen.set(item.target.hostId, item.target.hostName?.trim() || item.target.hostId);
    }
  }
  return [...seen.entries()].map(([hostId, label]) => ({ hostId, label }));
}

function mergeKnownHosts(
  existing: readonly BotTaskKnownHost[],
  items: readonly BotTaskView[],
): BotTaskKnownHost[] {
  const seen = new Map<string, string>();
  for (const host of existing) seen.set(host.hostId, host.label);
  for (const item of items) {
    seen.set(item.target.hostId, item.target.hostName?.trim() || item.target.hostId);
  }
  return [...seen.entries()].map(([hostId, label]) => ({ hostId, label }));
}

function syncDetailFromTaskView(
  detail: BotTaskDetailState,
  matched: BotTaskView,
  syncedAt: number,
): BotTaskDetailState {
  let commands = detail.commands;
  const latest = matched.latestCommand;
  if (latest) {
    const idx = commands.findIndex(c => c.commandId === latest.commandId);
    commands = idx >= 0
      ? commands.map((c, i) => (i === idx ? latest : c))
      : [...commands, latest];
  }
  return {
    ...detail,
    task: matched,
    commands,
    syncedAt: Math.max(detail.syncedAt, matched.syncedAt, syncedAt),
  };
}

function mergeTaskListPage(existing: readonly BotTaskView[], incoming: readonly BotTaskView[]): BotTaskView[] {
  const out = [...existing];
  const indexById = new Map<string, number>();
  for (let i = 0; i < out.length; i++) {
    indexById.set(out[i]!.taskId, i);
  }
  for (const item of incoming) {
    const prevIdx = indexById.get(item.taskId);
    if (prevIdx !== undefined) {
      out[prevIdx] = item;
    } else {
      indexById.set(item.taskId, out.length);
      out.push(item);
    }
  }
  return out;
}

type PrivateDispatchHandlers = Pick<PrivateDispatchOptions, "onOpenFile" | "onOpenWorkbench" | "onError">;

export class BotStore {
  readonly work: BotWork;
  readonly groups: BotGroupStore;
  /** Gateway Skill resources of the current account, scoped to the same login and registration. */
  readonly skillResources: SkillResourcesStore;
  /** P7 spaces, topic routing, owner memory and transfer confirmation of the active Bot connection (memory-only). */
  readonly spaces: BotSpacesStore<BotSpaceToken>;
  /** P6 knowledge libraries per space of the active Bot connection (memory-only). */
  readonly knowledge: BotKnowledgeStore<BotSpaceToken>;
  /** Gateway space policy of one personal Bot (owner choice only; Gateway and node decide the grant). */
  readonly spacePolicies: BotSpacePolicyStore;
  readonly coordCenter = new BotCoordCenter();
  private topicEpoch = 0;
  private topicListRequest = 0;
  private deniedTopicHosts?: ReadonlySet<string>;
  private topicsIncludeArchived = false;
  readonly coord = new BotCoordStore({
    now: () => this.now(),
    denied: conn => {
      if (this.connection !== conn || !conn.context.coordTopics) return;
      // Revoke before publishing. Otherwise the ordinary snapshot update can bind a new watch immediately.
      this.dshViewRevision++;
      const hosts = new Set<string>();
      this.deniedTopicHosts = hosts;
      this.updateActive(a => ({ ...a, dshAccess: { context: conn.context, hosts }, tasks: scopedDshTasks(a.tasks, hosts) }));
      this.clearCoordTopics();
    },
    operationId: async () => `coord_${b64urlEncode(await this.options.crypto.randomBytes(16))}`,
    current: (conn, threadId) => this.foreground && this.connection === conn && this.currentThreadId(conn) === threadId
      && this.isCurrentDshConnection(conn.context) && !this.spaces.getSnapshot().threadRoutes[threadId],
  });
  private connectionSerial = 0;
  private dshViewRevision = 0;
  private routeRequest?: AbortController;
  private routeExpiry?: ReturnType<typeof setTimeout>;
  private spacesReconnectRun = 0;
  private spacesReconnect: Promise<SpacesReconnectOutcome> = Promise.resolve("skipped");
  private readonly connectionSerials = new WeakMap<BotConnectionHandle, number>();
  private spacesSeen: { conn: BotConnectionHandle | null; context: BotContextV1 | null; thread: string | null; owner: PlatformSessionRecord | null } | null = null;
  private groupDirectory: readonly AppBotDirectoryItem[] = [];
  private readonly options: BotStoreOptions;
  private readonly sha256Hex: BotSha256Hex;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();

  private owner: PlatformSessionRecord | null = null;
  private registration: BotCacheRegistration | null | undefined;
  private foreground = false;
  private network: DefaultNetworkState = "unknown";
  private retry: { attempt: number; kind: BotNetworkError["kind"]; generation: PlatformTransportGeneration;
    timer?: ReturnType<typeof setTimeout> } | null = null;
  private sessionGeneration = 0;

  private directoryAbort: AbortController | null = null;
  private homeRead?: {
    scope: string;
    controller: AbortController;
    results: HomeTaskSource[];
    listeners: Set<(rows: readonly HomeTaskSource[]) => void>;
    done: Promise<readonly HomeTaskSource[]>;
  };
  private homeLinks = new WeakMap<HomeTask, { scope: string; target: BotHomeTarget }>();
  private homeDestination?: BotHomeTarget;
  private personalAbort: AbortController | null = null;
  private mutationAbort: AbortController | null = null;
  private personalPoll: ReturnType<typeof setTimeout> | null = null;
  private personalScope = 0;
  private personalStorageKey: string | null = null;
  private personalJournal: Promise<void> = Promise.resolve();
  private connectAbort: AbortController | null = null;
  private connection: BotConnectionHandle | null = null;
  private modelOptionsRequest = 0;
  private reviewTrustRequest = 0;
  private taskListEpoch = 0;
  private taskDetailEpoch = 0;
  /** Bumped by every task wipe (revoke, denial, toggle-off, scope change); fences late persisted-cache writes. */
  private taskWipeEpoch = 0;
  private taskEvidenceEpoch = 0;
  private taskEventsEpoch = 0;
  private taskReconcileEpoch = 0;
  private cachedTaskScope: BotTaskCacheScope | null = null;
  private readonly taskFiles: BotTaskFilesController<BotTaskFileToken>;
  readonly taskDispatch: BotTaskDispatch;
  private readonly taskQueue: BotTaskQueueController<BotTaskFileToken>;
  private readonly trackedByThread = new Map<string, string>();
  private computerActiveTurnId: string | null = null;
  private turnReplay: BotTurnReplay | null = null;
  private readonly turnProgress = new Map<string, BotTurnProgress>();
  private readonly threadClears = new Map<string, { requests: Set<string> }>();
  private readonly deliverableCache = new Map<string, BotLoadedDeliverable>();
  private readonly sentAttachmentThumbnails = new VolatileImageThumbnailCache({ maxEntries: 10, maxBytes: 8 * 1024 * 1024 });
  private readonly threadStates = new Map<
    string,
    {
      readonly messages: readonly BotChatMessage[];
      readonly historyCursor: string | null;
      readonly hasMoreHistory: boolean;
      readonly historyLoaded: boolean;
    }
  >();

  private snapshot: BotStoreSnapshot;

  constructor(options: BotStoreOptions) {
    const taskFileBytes = options.taskFileCache ?? new TaskFileByteCache(createMemoryTaskFileCacheOps());
    this.options = {
      ...options,
      workLookup: WORK_LOOKUP && options.workLookup !== false,
      toolTrace: TOOL_TRACE && options.toolTrace !== false,
      ...(options.taskCache && { taskCache: withTaskFileRetirement(options.taskCache, taskFileBytes) }),
    };
    this.work = new BotWork(this.options, () => this.workPage());
    this.taskFiles = this.createTaskFilesController(taskFileBytes);
    this.taskQueue = this.createTaskQueueController();
    this.taskDispatch = new BotTaskDispatch({
      context: () => this.taskDispatchContext(),
      messages: () => this.snapshot.active?.messages ?? [],
      used: () => this.taskQueue.usedElsewhere(""),
      tasks: () => this.snapshot.active?.tasks,
      locks: options.taskCache?.dispatchLocks,
      persist: options.taskCache ? () => options.taskCache!.saveDispatchLocks() : undefined,
      login: () => this.owner?.loginSessionId,
      platformId: () => this.owner?.platformId ?? null,
      sha256: bytes => this.sha256Hex(bytes),
      detail: () => this.snapshot.active?.tasks.detail?.task,
      changed: () => this.updateActive(a => ({ ...a })),
      now: () => this.now(),
      operationId: async () => `dispatch_${b64urlEncode(await this.options.crypto.randomBytes(16))}`,
      request: (context, method, args) => this.taskRequest(context, method, args),
      denied: error => this.handleTaskPermissionDenied(null, error),
      refresh: taskId => { if (taskId) void this.openTaskDetail(taskId); else void this.refreshTasks(); },
    });
    this.privateDispatch = new PrivateDispatchController({
      requests: this.options.cache.requests,
      getConnection: () => this.connection,
      getOwnerKeys: () => this.requestOwner(),
      getTopic: () => {
        const conn = this.connection;
        if (!conn) return null;
        return this.replyTopic(this.currentThreadId(conn));
      },
      now: () => this.now(),
      onOpenFile: (coord, retry, current) => this.privateDispatchHandlers.onOpenFile?.(coord, retry, current),
      onOpenWorkbench: coord => this.privateDispatchHandlers.onOpenWorkbench?.(coord),
      onError: message => this.privateDispatchHandlers.onError?.(message),
      onTaskUpdated: task => {
        const conn = this.connection;
        const active = this.snapshot.active;
        const receiptId = task.receiptMessageId;
        if (!conn || !active || !receiptId) return;
        const currentThread = this.currentThreadId(conn);
        if (task.source.threadId !== currentThread) return;
        const key = `${active.nodeId}\0${active.botId}\0${currentThread}\0${receiptId}`;
        if (active.messages.some(m => m.messageId === receiptId)) {
          this.seenDispatchReceipts.add(key);
          this.dispatchReceiptRetries.delete(key);
          this.pendingDispatchReceipts.delete(key);
          return;
        }
        if (this.seenDispatchReceipts.has(key)) return;
        if (this.seenDispatchReceipts.size > 512) this.seenDispatchReceipts.clear();
        if (this.dispatchReceiptRetries.size > 512) this.dispatchReceiptRetries.clear();
        this.pendingDispatchReceipts.set(key, { conn, threadId: currentThread, receiptId });
        this.drainDispatchReceiptRefreshes();
      },
    });
    this.groups = new BotGroupStore(options);
    this.skillResources = new SkillResourcesStore({ account: options.account, crypto: options.crypto, now: options.now });
    this.spaces = this.createSpacesStore();
    this.spaces.subscribe(() => {
      this.work.check();
      this.checkToolTrace?.();
      const reference = this.knowledge?.getSnapshot().reference;
      if (reference && !this.knowledge.referenceValid(reference)) this.knowledge.clearReference();
      if (supportsBotReplyActions(this.snapshot?.active?.context)) this.syncReplyScope();
      if (this.snapshot?.active?.context?.coordTopics && !this.supportsCoordTopics()) this.clearCoordTopics();
    });
    this.coord.subscribe(() => {
      const ctx = this.snapshot?.active?.context;
      if (ctx?.coordTopics && !this.coord.getSnapshot() && !this.isCurrentDshConnection(ctx)) this.clearCoordTopics();
    });
    this.knowledge = this.createKnowledgeStore();
    this.spacePolicies = new BotSpacePolicyStore({
      account: options.account,
      registration: () => this.registration,
      randomId: async () => b64urlEncode(await options.crypto.randomBytes(12)),
      onSaved: (target, saved, draft) => { void this.reconnectForSpaces(target.nodeId, target.botId, { ...saved, enabled: draft.enabled }); },
    });
    this.sha256Hex = options.sha256Hex ?? defaultSha256Hex;
    this.now = options.now ?? Date.now;
    this.snapshot = {
      directoryStatus: "idle",
      bots: [],
      cachedBots: options.cache.getSnapshot().bots,
      recentPreviews: {},
      directoryError: null,
      refreshingDirectory: false,
      checkedAt: null,
      personal: emptyPersonalBots,
      active: null,
    };
    options.cache.subscribe(() => {
      const cachedBots = options.cache.getSnapshot().bots;
      if (cachedBots !== this.snapshot.cachedBots) {
        this.publish({ ...this.snapshot, cachedBots });
      }
    });
  }

  readonly getSnapshot = (): BotStoreSnapshot => this.snapshot;
  readonly getTailnetProbe = () => {
    if (this.groups.getSnapshot().active) return this.groups.getTailnetProbe();
    return this.connection && this.isCurrentAuthorizedConnection(this.connection) ? this.connection.probeTailnetPath : undefined;
  };

  readonly subscribeTailnetProbe = (listener: () => void) => {
    const privateChat = this.subscribe(listener);
    const group = this.groups.subscribe(listener);
    return () => { privateChat(); group(); };
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private privateEpoch = 0;
  private liveReadRequest?: string;
  private closeToolTrace?: () => void;
  private checkToolTrace?: () => void;
  readonly privateSteps = new PrivateStepStore();
  readonly replyActions = new ReplyActions();
  readonly privateDispatch: PrivateDispatchController;
  private privateDispatchHandlers: PrivateDispatchHandlers = {};
  setPrivateDispatchHandlers(handlers: PrivateDispatchHandlers): void {
    this.privateDispatchHandlers = handlers;
  }
  private actionScope: string | null = null;
  private actionEpoch = 0;
  private invokingAction?: { scope: string; threadId: string; requestId?: string };
  private recordsEpoch = 0;
  private accessGeneration = 0;
  private preparingTurn = false;
  private readonly deciding = new Set<string>();
  private readonly details = new WeakMap<BotPrivateCard, BotPrivateCardResult>();
  private readonly ownerKeys = new WeakMap<BotContextV1, { scope: string; login: string }>();
  private readonly bindConflicts = new Set<string>();
  private readonly seenDispatchReceipts = new Set<string>();
  private readonly dispatchReceiptRetries = new Map<string, number>();
  private readonly pendingDispatchReceipts = new Map<string, { conn: BotConnectionHandle; threadId: string; receiptId: string }>();
  private dispatchReceiptRefreshInFlight: { conn: BotConnectionHandle; threadId: string } | null = null;
  private dispatchReceiptRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private drainDispatchReceiptRefreshes(): void {
    if (this.dispatchReceiptRefreshInFlight || this.pendingDispatchReceipts.size === 0) return;
    const conn = this.connection;
    const active = this.snapshot.active;
    if (!conn || !active) {
      this.pendingDispatchReceipts.clear();
      return;
    }
    const threadId = this.currentThreadId(conn);
    const batchKeys: string[] = [];
    for (const [key, entry] of this.pendingDispatchReceipts) {
      if (entry.conn !== conn || entry.threadId !== threadId) {
        this.pendingDispatchReceipts.delete(key);
        continue;
      }
      if (active.messages.some(m => m.messageId === entry.receiptId)) {
        this.seenDispatchReceipts.add(key);
        this.dispatchReceiptRetries.delete(key);
        this.pendingDispatchReceipts.delete(key);
        continue;
      }
      batchKeys.push(key);
    }
    if (!batchKeys.length) return;
    if (this.dispatchReceiptRetryTimer) {
      clearTimeout(this.dispatchReceiptRetryTimer);
      this.dispatchReceiptRetryTimer = null;
    }
    this.dispatchReceiptRefreshInFlight = { conn, threadId };
    void this.refreshRecoveryHistory(conn).finally(() => {
      if (this.dispatchReceiptRefreshInFlight?.conn === conn && this.dispatchReceiptRefreshInFlight.threadId === threadId) {
        this.dispatchReceiptRefreshInFlight = null;
      }
      if (this.connection !== conn || this.currentThreadId(conn) !== threadId) return;
      const latestMessages = this.snapshot.active?.messages ?? [];
      let needsRetry = false;
      for (const key of batchKeys) {
        const entry = this.pendingDispatchReceipts.get(key);
        if (!entry || entry.conn !== conn || entry.threadId !== threadId) continue;
        if (latestMessages.some(m => m.messageId === entry.receiptId)) {
          this.seenDispatchReceipts.add(key);
          this.dispatchReceiptRetries.delete(key);
          this.pendingDispatchReceipts.delete(key);
          continue;
        }
        const attempts = (this.dispatchReceiptRetries.get(key) ?? 0) + 1;
        if (attempts >= 3) {
          this.seenDispatchReceipts.add(key);
          this.dispatchReceiptRetries.delete(key);
          this.pendingDispatchReceipts.delete(key);
        } else {
          this.dispatchReceiptRetries.set(key, attempts);
          needsRetry = true;
        }
      }
      if (needsRetry || this.pendingDispatchReceipts.size > 0) {
        if (!this.dispatchReceiptRetryTimer) {
          this.dispatchReceiptRetryTimer = setTimeout(() => {
            this.dispatchReceiptRetryTimer = null;
            this.drainDispatchReceiptRefreshes();
          }, 250);
          this.dispatchReceiptRetryTimer.unref?.();
        }
      }
    });
  }
  private publish(next: BotStoreSnapshot): void {
    const current = next.active;
    const draft = next.personal.createIntent;
    if (draft?.target) {
      const { nodeId, botId, grantEpoch } = draft.target;
      const item = next.personal.directory?.bots.find(bot => bot.nodeId === nodeId && bot.botId === botId);
      const active = current?.nodeId === nodeId && current.botId === botId ? current : null;
      const grant = next.bots.find(bot => bot.nodeId === nodeId && bot.bot.botId === botId)?.grantEpoch;
      const connectedGrant = active?.context?.authEpoch.botGrant;
      const epoch = grantEpoch ?? connectedGrant ?? grant;
      // The personal directory can lag the receipt. Absence blocks the write, explicit loss of access retires the draft.
      if ((item && !["ready", "preparing", "failed"].includes(item.state)) || active?.connectionState === "revoked"
        || next.personal.error?.status === 403 || next.personal.error?.error === "unauthorized" || next.personal.error?.code === "permission/denied"
        || (connectedGrant !== undefined && connectedGrant !== epoch)
        || (next.bots !== this.snapshot.bots && next.directoryStatus === "ready" && grant !== epoch)) {
        this.clearPersonalCreateJournal();
        next = { ...next, personal: { ...next.personal, createIntent: null } };
      } else if (epoch !== undefined && grantEpoch === undefined) {
        next = { ...next, personal: { ...next.personal, createIntent: { ...draft, target: { ...draft.target, grantEpoch: epoch } } } };
      }
    }
    if (current?.tasks) {
      const live = current.connectionState === "connected" && !current.offlineReadOnly && current.tasks.degradedReason === "none"
        && current.context?.negotiatedCaps.includes(BOT_CAP_TASK_BIND_REFUSAL) === true
        && supportsBotTasksExecute(current.context) && supportsBotTasksView(current.context)
        && Math.min(current.context.leaseExpiresAt,current.context.policyExpiresAt) > this.now();
      const pending = live && current.context && current.tasks.snapshotSource === "live"
        ? this.taskDispatch.inspect(current.context,current.tasks,this.bindConflicts) : undefined;
      let tasks = guardBindViews(current.tasks,live,this.bindConflicts,this.snapshot.active?.tasks,pending);
      if (live && current.context && tasks !== current.tasks) this.taskDispatch.inspect(current.context,tasks,this.bindConflicts);
      const detail = tasks.detail;
      const latest = detail?.task.latestCommand;
      const review = live && current.context && current.tasks.snapshotSource === "live" && current.tasks.detail
        && latest?.kind === "message" ? this.taskDispatch.reviewConflict(current.context,current.tasks.detail) : undefined;
      const canReviewConflict = !!(live && current.context && detail && current.tasks.snapshotSource === "live"
        && this.supportsCommandRead(current.context) && this.taskDispatch.conflictCommands(current.context,detail));
      if (detail && !!detail.canReviewConflict !== canReviewConflict) {
        tasks = { ...tasks, detail: { ...detail, canReviewConflict, conflictAudit: undefined } };
      }
      if (review && detail) {
        tasks = { ...tasks, detail: { ...detail, canReviewConflict, task: { ...detail.task, canReconcileStatus: false }, reconcileMessage: review } };
      } else if (current.context && detail?.task.canReconcileStatus && latest?.kind === "message"
        && !this.taskDispatch.canQueryMessage(current.context,detail.taskId,latest.commandId,latest.requestId,detail)) {
        tasks = { ...tasks, detail: { ...detail, task: { ...detail.task, canReconcileStatus: false },
          reconcileMessage: "消息记录不完整或不一致，结果待核实，请刷新任务详情。仍无法核实请本人在原主机核查，勿重发" } };
      }
      if (tasks !== current.tasks) next = { ...next, active: { ...current, tasks } };
    }
    if (next.active?.managedSkills && (next.active.connectionState !== "connected" || next.active.context !== this.snapshot.active?.context)) {
      next = { ...next, active: { ...next.active, managedSkills: undefined } };
    }
    if ((this.routeRequest || next.active?.routeChoice) && (!this.foreground || !next.active?.streaming
      || next.active.streaming.turnId !== this.snapshot.active?.streaming?.turnId
      || next.active.context !== this.snapshot.active?.context || next.active.connectionState !== "connected"
      || next.active.activeThreadId !== this.snapshot.active?.activeThreadId || next.active.offlineReadOnly
      || next.active.dshAccess?.hosts.size === 0 || (this.snapshot.active?.dshAccess && !next.active.dshAccess))) {
      this.cancelRoutes();
      if (next.active?.routeChoice) next = { ...next, active: { ...next.active, routeChoice: null } };
    }
    if (next.active?.context !== this.snapshot.active?.context || next.active?.activeThreadId !== this.snapshot.active?.activeThreadId
      || next.active?.connectionState !== "connected") this.taskDispatch.reset();
    const choice = next.active?.routeChoice;
    if (choice?.selectedOptionId && next.active) {
      const canReselect = !!this.routeApproval(next.active);
      if (choice.canReselect !== canReselect) next = { ...next, active: { ...next.active,
        routeChoice: { ...choice, canReselect, ...(canReselect && { error: undefined }) } } };
    }
    const old = this.snapshot.active;
    if (next.active?.autoReview && (!old || !this.foreground || next.active.offlineReadOnly || next.active.revokedReason
      || next.active.connectionState !== "connected" || next.active.context !== old.context || next.active.activeThreadId !== old.activeThreadId
      || next.active.selectedModel !== old.selectedModel || (next.active.modelCatalog !== old.modelCatalog
        && (next.active.modelCatalog.length !== old.modelCatalog.length || next.active.modelCatalog.some((model, i) => model !== old.modelCatalog[i])))
      || next.active.computer?.botEnabled === false || reviewTurn(next.active) !== reviewTurn(old))) {
      next = { ...next, active: { ...next.active, autoReview: undefined } };
    }
    const latest = next.active?.messages.at(-1), previous = old?.messages.at(-1);
    if (supportsBotReplyActions(old?.context) && (old?.activeThreadId !== next.active?.activeThreadId
      || old?.context !== next.active?.context || next.active?.connectionState !== "connected" || next.active.offlineReadOnly
      || next.active.streaming || next.active.inFlightRequest || latest?.messageId !== previous?.messageId || latest?.text !== previous?.text)) {
      this.actionScope = null;
      this.replyActions.clear(old?.context === next.active?.context && next.active?.connectionState === "connected"
        && old?.activeThreadId !== next.active.activeThreadId);
    }
    if (next.active?.activeThreadId !== old?.activeThreadId || next.active?.context !== old?.context
      || next.active?.connectionState !== old?.connectionState) {
      this.liveReadRequest = undefined;
      if (next.active?.messages.some(m => recheckBotReply(m) !== m)) {
        next = { ...next, active: { ...next.active, messages: next.active.messages.map(recheckBotReply) } };
      }
      if (old?.activeThreadId !== next.active?.activeThreadId || old?.botId !== next.active?.botId) this.work.clear();
      else this.work.revoke();
      ++this.privateEpoch;
      const scope = PRIVATE_CHAT_V2 && next.active && next.active.connectionState !== "revoked" && this.activeCacheScope(next.active);
      this.privateSteps.reset(scope ? botCacheScopeKey(scope) : null);
      this.privateDispatch.reset(!!scope && !!old?.context && !!next.active?.context && old.activeThreadId === next.active.activeThreadId
        && old.context.bindingId === next.active.context.bindingId && botAuthEpochsEqual(old.context.authEpoch, next.active.context.authEpoch));
      if (next.active) {
        const pending = next.active.inFlightRequest;
        const switched = PRIVATE_CHAT_V2 && pending && pending.threadId !== (next.active.activeThreadId ?? next.active.context?.threadId);
        next = { ...next, active: { ...next.active, cancellingTurnId: undefined, turnRecovery: null,
          inFlightRequest: switched ? { requestId: pending.requestId, createdAt: pending.createdAt, threadId: pending.threadId,
            turnId: pending.turnId, outcome: pending.outcome } : pending,
          privateCards: undefined, privateChecking: undefined, privateOperations: undefined, privateRecovery: undefined, privateServerOffset: undefined, actionUncertain: undefined } };
      }
      if (next.active?.connectionState === "connected" && supportsBotPrivateRecords(next.active.context)) {
        const epoch = this.privateEpoch;
        queueMicrotask(() => { if (epoch === this.privateEpoch) void this.refreshPrivateRecords(); });
      }
    }
    if (next.active?.dshAccess && next.active.dshAccess.context === next.active.context
      && (next.active.dshAccess !== old?.dshAccess || next.active.activeThreadId !== old?.activeThreadId)) {
      this.privateDispatch.restrictHosts(next.active.dshAccess.hosts);
    }
    if (old?.context?.coordTopics && (next.active?.context !== old.context || next.active.activeThreadId !== old.activeThreadId
      || next.active.connectionState !== "connected" || next.active.offlineReadOnly || !this.foreground
      || (old.dshAccess && old.dshAccess !== next.active.dshAccess && [...old.dshAccess.hosts].some(id => !next.active?.dshAccess?.hosts.has(id))))) {
      this.topicEpoch++;
      this.topicListRequest++;
      if (this.deniedTopicHosts && old.dshAccess?.hosts === this.deniedTopicHosts) this.dshViewRevision++;
      this.topicsIncludeArchived = false;
      this.coordCenter.close();
      if (next.active) next = { ...next, active: { ...next.active, threads: next.active.threads.filter(t => !isBotCoordTopicId(t.threadId)) } };
    }
    if (old?.dshAccess && old.dshAccess !== next.active?.dshAccess
      && [...old.dshAccess.hosts].some(id => !next.active?.dshAccess?.hosts.has(id))) {
      this.work.revokeLocal();
      this.closeToolTrace?.();
    }
    this.snapshot = next;
    this.checkToolTrace?.();
    this.work.check();
    if (supportsBotReplyActions(next.active?.context) && (next.active?.messages !== old?.messages
      || next.active?.privateOperations !== old?.privateOperations || next.active?.dshAccess !== old?.dshAccess
      || next.active?.inFlightRequest !== old?.inFlightRequest || next.active?.streaming?.turnId !== old?.streaming?.turnId)) {
      this.syncReplyScope();
    }
    this.coord.bind(next.active, this.connection);
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
    this.syncSpaces();
  }

  /** Re-attach the space and knowledge stores when the connection, context, topic or login changed. */
  private syncSpaces(force = false): void {
    // Field initializers run before the constructor body assigns the stores.
    if (!this.spaces || !this.knowledge) return;
    const conn = this.connection;
    const context = this.snapshot.active?.context ?? null;
    const thread = conn ? this.currentThreadId(conn) : null;
    const seen = this.spacesSeen;
    if (!force && seen && seen.conn === conn && seen.context === context && seen.thread === thread && seen.owner === this.owner) return;
    this.spacesSeen = { conn, context, thread, owner: this.owner };
    this.spaces.syncScope();
    this.knowledge.syncScope();
  }

  private spaceToken(knowledge: boolean): BotSpaceToken | null {
    const conn = this.connection;
    const active = this.snapshot.active;
    if (!conn || !active || active.context !== conn.context) return null;
    if (!(knowledge ? supportsBotKnowledge(conn.context) : supportsBotSpaces(conn.context))) return null;
    if (!this.isCurrentAuthorizedConnection(conn)) return null;
    return { conn, context: conn.context, threadId: this.currentThreadId(conn) };
  }

  private spaceScope(token: BotSpaceToken): BotSpaceScopeInfo {
    const ctx = token.context;
    const owner = this.owner;
    return {
      connKey: JSON.stringify([ctx.nodeId, ctx.botId, ctx.accountId, ctx.registrationId, ctx.authEpoch, ctx.bindingId, ctx.leaseId,
        owner?.platformOrigin ?? null, owner?.loginSessionId ?? null, this.connectionSerials.get(token.conn) ?? 0]),
      threadId: this.connection === token.conn ? this.currentThreadId(token.conn) : token.threadId,
      knowledge: supportsBotKnowledge(ctx),
      knowledgeHub: supportsBotKnowledgeHub(ctx) && !isBotCoordTopicId(token.threadId),
    };
  }

  private isLiveSpaceToken(token: BotSpaceToken, knowledge: boolean): boolean {
    return this.connection === token.conn
      && this.snapshot.active?.context === token.context
      && (knowledge ? supportsBotKnowledge(token.context) : supportsBotSpaces(token.context))
      && this.isCurrentAuthorizedConnection(token.conn)
      && this.currentThreadId(token.conn) === token.threadId;
  }

  private createSpacesStore(): BotSpacesStore<BotSpaceToken> {
    return new BotSpacesStore<BotSpaceToken>({
      liveToken: () => this.spaceToken(false),
      isLive: token => this.isLiveSpaceToken(token, false),
      scope: token => this.spaceScope(token),
      request: (token, method, args) => token.conn.rpc(method, args as never),
      newId: async prefix => `${prefix}_${b64urlEncode(await this.options.crypto.randomBytes(12))}`,
      now: () => this.now(),
      isMainThread: threadId => {
        const active = this.snapshot.active;
        return threadId.startsWith("main:") || threadId === active?.context?.threadId
          || active?.threads.some(thread => thread.threadId === threadId && thread.isMain) === true;
      },
      onItems: (items, previous) => {
        if (previous.some(old => !items.some(item => item.spaceId === old.spaceId && item.revision === old.revision))) {
          this.knowledge.wipe();
        }
        this.reconcileCachedThreadSpaces(items, previous);
      },
      threadEmpty: threadId => {
        const active = this.snapshot.active;
        if (!active) return false;
        if ((active.activeThreadId ?? active.context?.threadId) === threadId) {
          return active.historyLoaded && active.messages.length === 0 && !active.streaming && !active.inFlightRequest;
        }
        return active.threads.find(thread => thread.threadId === threadId)?.messageCount === 0;
      },
      onScopeDenied: () => {
        this.knowledge.wipe(null);
        this.retireCachedSpaceThreads();
      },
    });
  }

  /** P7: remember in the offline cache which space a topic's cached content belongs to. */
  private recordCachedThreadSpace(threadId: string, turnId: string): void {
    const route = this.spaces.getSnapshot().turnRoutes[turnId];
    const scope = this.activeCacheScope();
    if (!route || !scope) return;
    const revision = this.spaces.getSnapshot().items.find(item => item.spaceId === route.spaceId)?.revision ?? 0;
    this.options.cache.recordThreadSpace(scope, threadId, route.spaceId, revision);
  }

  /** P7: a live space list retires cached topics whose space disappeared or changed its policy revision. */
  private reconcileCachedThreadSpaces(items: readonly { readonly spaceId: string; readonly revision: number }[], previous: typeof items): void {
    const active = this.snapshot.active;
    if (!active || !this.activeCacheScope()) return;
    const retired = this.options.cache.reconcileThreadSpaces(active.nodeId, active.botId, items);
    for (const threadId of retired) this.threadStates.delete(threadId);
    const revisions = new Map(items.map(item => [item.spaceId, item.revision]));
    const changed = retired.length > 0 || previous.some(item => revisions.get(item.spaceId) !== item.revision);
    if (changed) this.sentAttachmentThumbnails.clear();
    if (supportsBotPrivateRecords(active.context)) {
      if (changed) this.dropPrivateRecords();
      void this.refreshPrivateRecords();
    }
  }

  /** P7: a scope-level denial retires the offline cache of the current topic and of every space-scoped topic. */
  private retireCachedSpaceThreads(): void {
    this.dropPrivateRecords();
    this.sentAttachmentThumbnails.clear();
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active) return;
    const threadIds = new Set(Object.keys(this.options.cache.getThreadSpaces(active.nodeId, active.botId)));
    if (conn) threadIds.add(this.currentThreadId(conn));
    for (const threadId of threadIds) if (threadId !== (active.activeThreadId ?? conn?.context.threadId)) this.threadStates.delete(threadId);
    this.options.cache.retireThreads(active.nodeId, active.botId, [...threadIds]);
  }

  knowledgeSpace(): string | undefined {
    const { threadId, threadRoutes, selection } = this.spaces.getSnapshot();
    if (!threadId || !this.knowledge.getSnapshot().hub) return undefined;
    return selection ? (selection.mode === "bind" ? selection.spaceId : undefined) : threadRoutes[threadId]?.spaceId;
  }

  knowledgeMessageRoute(message: BotChatMessage) {
    const { threadId, threadRoutes, turnRoutes, selection } = this.spaces.getSnapshot();
    if (!threadId || selection || message.truncated || message.turnError || message.dispatchReceipt || !message.text.trim()) return;
    const turnId = replyTurnId(message);
    const route = turnId ? turnRoutes[turnId] : this.spaces.messageRoute(message.messageId);
    const primary = threadRoutes[threadId];
    if (primary && route?.threadId === threadId && route.mode === "primary" && route.spaceId === primary.spaceId
      && route.contextId === primary.contextId) return route;
  }

  private createKnowledgeStore(): BotKnowledgeStore<BotSpaceToken> {
    return new BotKnowledgeStore<BotSpaceToken>({
      liveToken: () => this.spaceToken(true),
      isLive: token => this.isLiveSpaceToken(token, true),
      scope: token => this.spaceScope(token),
      // A confirmed Git write may wait for a host push, its receipt and a fresh index in sequence.
      request: (token, method, args) => token.conn.rpc(method, args as never,
        method === "bot/knowledge/confirm" || method === "bot/knowledge/pull" || method === "bot/knowledge/preview"
          ? { timeoutMs: 90_000 } : undefined),
      spaceRevision: spaceId => this.spaces.getSnapshot().items.find(item => item.spaceId === spaceId)?.revision,
      chatSpace: () => this.knowledgeSpace(),
      owner: () => this.requestOwner(),
      requests: this.options.cache.requests,
      messageSpace: messageId => {
        const message = this.snapshot.active?.messages.find(item => item.messageId === messageId);
        return message && this.knowledgeMessageRoute(message)?.spaceId;
      },
      now: () => this.now(),
      onScopeDenied: () => this.spaces.markScopeDenied(),
    });
  }

  private updateActive(updater: (active: ActiveBotSessionSnapshot) => ActiveBotSessionSnapshot): void {
    const active = this.snapshot.active;
    if (!active) return;
    const next = updater(active);
    if (next !== active) {
      this.publish({ ...this.snapshot, active: next });
    }
  }

  private retireReadResults() {
    this.liveReadRequest = undefined;
    this.updateActive(a => a.messages.some(m => recheckBotReply(m) !== m) ? { ...a, messages: a.messages.map(recheckBotReply) } : a);
  }

  /** Sync with the active platform login session (called on boot and login/logout/switch). */
  syncSession(): void {
    const session = this.options.account.getAuthorizedSession();
    if (sameSession(this.owner, session)) return;
    this.resetSession(session);
    if (this.foreground && session) {
      void this.refreshDirectory();
    }
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!foreground) this.retireReadResults();
    if (!foreground) this.closeToolTrace?.();
    if (!foreground) this.work.revoke();
    if (!foreground) this.clearHomeTasks();
    if (foreground) this.syncSession();
    this.syncBotRecovery();
    ++this.privateEpoch;
    if (supportsBotAutoReview(this.snapshot.active?.context)) this.updateActive(a => ({ ...a, autoReview: undefined }));
    if (!foreground) this.replyActions.clear(true);
    if (!foreground && this.snapshot.active?.privateRecovery) this.updateActive(a => ({ ...a, privateRecovery: undefined }));
    if (foreground) void this.refreshPrivateRecords();
    if (!foreground) this.coordCenter.close();
    this.coord.bind(this.snapshot.active, this.connection);
    if (!foreground && this.taskDispatch.state) this.taskDispatch.cancel();
    if (!foreground && (this.snapshot.active?.dshAccess || this.routeRequest)) this.updateActive(a => ({ ...a, dshAccess: null }));
    this.groups.setForeground(foreground);
    if (foreground) void this.knowledge.onForeground();
    if (foreground) {
      if (this.owner) {
        void this.refreshRoutes();
        void this.refreshDirectory();
      }
    } else {
      this.directoryAbort?.abort();
      this.directoryAbort = null;
      this.personalAbort?.abort();
      this.personalAbort = null;
      if (this.snapshot.personal.refreshing) this.setPersonal({ refreshing: false });
      this.schedulePersonalPoll();
    }
  }

  setNetworkState(state: DefaultNetworkState): void {
    // Android also reports a change of default network when both links are online.
    const changed = state !== this.network;
    this.network = state;
    if (state === 'offline') this.retireReadResults();
    if (state === "offline") this.closeToolTrace?.();
    if (state === "offline") this.work.revoke();
    if (state === "offline") this.clearHomeTasks();
    this.groups.setNetworkState(state);
    if (changed || (state === "online" && this.connection)) this.syncBotRecovery(state === "online");
  }

  private connectionFailed(error: unknown, attempt: number, generation: PlatformTransportGeneration): void {
    emitBotConnectionEvent(this.options.onConnectionEvent, { kind: "closed", reason: botCloseReason(error) });
    this.spacesReconnectRun++;
    if (!(error instanceof BotNetworkError) || !platformGenerationMatches(generation, this.options.account.currentGeneration())) return;
    this.retry = { attempt, kind: error.kind, generation };
    this.syncBotRecovery();
  }

  private syncBotRecovery(networkRestored = false): void {
    const enabled = this.botLinkEnabled();
    this.connection?.setHeartbeatEnabled(enabled);
    if (!enabled) {
      if (this.retry) {
        clearTimeout(this.retry.timer);
        this.retry.timer = undefined;
      }
      if (this.retry && this.connectAbort) {
        this.connectAbort.abort();
        this.connectAbort = null;
        this.fallbackToOffline("等待恢复连接", false);
      }
      return;
    }
    if (this.connection) {
      if (this.isCurrentAuthorizedConnection(this.connection)) this.connection.probeIfIdle(networkRestored);
      return;
    }
    const retry = this.retry;
    if (!retry || retry.timer !== undefined || this.connectAbort || !this.registration || !this.owner) return;
    const wake = networkRestored && retry.kind !== "unavailable";
    if (wake) retry.attempt = 0;
    const delayMs = wake ? 0 : BOT_RECONNECT_DELAYS_MS[retry.attempt];
    if (delayMs === undefined) return;
    const attempt = retry.attempt + 1;
    retry.timer = setTimeout(() => {
      if (this.retry !== retry || !this.foreground || this.network === "offline" || !this.registration) return;
      this.retry = null;
      const active = this.snapshot.active;
      if (active && (active.connectionState === "offline" || active.connectionState === "error")
        && platformGenerationMatches(retry.generation, this.options.account.currentGeneration())
        && sameSession(this.owner, this.options.account.getAuthorizedSession())) {
        const personal = this.findPersonalBot(active.nodeId, active.botId);
        if (!personal || personal.state === "ready") void this.dialActiveBot(true, attempt, retry.kind);
      }
    }, delayMs);
    retry.timer.unref?.();
    emitBotConnectionEvent(this.options.onConnectionEvent, { kind: "retry", attempt, delayMs });
  }

  private botLinkEnabled(): boolean {
    return this.foreground && this.network !== "offline";
  }

  confirmRegistration(registration: BotCacheRegistration | null): void {
    const changed =
      this.registration === undefined ||
      this.registration?.registrationId !== registration?.registrationId ||
      this.registration?.epoch !== registration?.epoch;
    this.registration = registration;
    this.options.cache.confirmRegistration(registration);
    this.options.taskCache?.confirmRegistration(registration);
    if (changed) {
      this.clearHomeTasks();
      this.cachedTaskScope = null;
      this.taskQueue.forget();
      this.groupDirectory = [];
      this.groups.reset(registration);
      this.skillResources.reset(registration);
      this.spaces.reset();
      this.knowledge.reset();
      this.spacePolicies.reset();
      this.spacesReconnectRun++;
      this.resetPersonalAuthorization();
      if (registration && this.owner && this.options.account.listPersonalBots) {
        this.setPersonal({ scope: this.personalScope });
        this.restorePersonalCreateIntent(this.owner, registration);
        if (this.foreground) void this.refreshPersonalDirectory();
      }
      this.teardownConnection("registration-changed");
      this.threadStates.clear();
      if (this.snapshot.recentPreviews && Object.keys(this.snapshot.recentPreviews).length > 0) {
        this.publish({ ...this.snapshot, recentPreviews: {} });
      }
      this.updateActive(a => {
        const cached = registration ? this.options.cache.getActiveHistory(a.nodeId, a.botId) : null;
        return {
          ...a,
          connectionState: registration ? "offline" : "revoked",
          offlineReadOnly: Boolean(cached?.messages.length),
          offlineSavedAt: cached?.savedAt ?? null,
          context: null,
          activeThreadId: null,
          threads: [],
          threadsLoading: false,
          threadsError: null,
          undoneMemoryEventIds: [],
          messages: cached?.messages ?? [],
          historyCursor: null,
          hasMoreHistory: cached?.partial ?? false,
          historyLoaded: false,
          loadingHistory: false,
          streaming: null,
          completedTurnId: null,
          inFlightRequest: null,
          turnRecovery: null,
          pendingConfirmations: [],
          deliverables: [],
          computer: null,
          computerStateMode: null,
          computerStateReason: null,
          computerProfile: null,
          computerTurnRecords: [],
          schedules: [],
          schedulesLoading: false,
          schedulesError: null,
          tasks: createEmptyBotTasksState({ degradedReason: registration ? "offline" : "revoked" }),
          selectedModel: null,
          modelEfforts: {},
          selectedReasoningEffort: null,
          imageModels: [],
          attachmentMimeTypes: undefined,
          loadingModelOptions: false,
          modelOptionsError: null,
          savingModel: false,
          revokedReason: null,
          lastError: registration ? "手机登记已更新，请重新连接" : "手机登记已失效",
        };
      });
      if (registration && this.snapshot.bots.length > 0) {
        this.options.cache.reconcileDirectory(this.snapshot.bots);
      }
      if (registration && this.snapshot.active && this.foreground && this.snapshot.active.connectionState === "offline") {
        void this.reconnectActive();
      }
    }
  }

  /**
   * After a space policy save: the open connection negotiates spaces only in its handshake, so re-dial the same Bot
   * (existing reconnect path) until the connection negotiates spaces and the node lists the saved state (the saved
   * revision, or no entry for a disabled space), with the configured backoff and at most one dial per delay.
   * Before every attempt it waits until no turn runs and no other dial (manual, foreground or registration) is in
   * progress, then checks again: a policy already in effect is never re-dialed, so knowledge, sync, topic switches and
   * other calls on the connection are not cancelled for nothing. The check is a direct `bot/space/list` on the
   * connection's main thread and does not touch the visible space view. Its answer counts only if, when it returns,
   * the same connection is still live and idle; otherwise the flow waits again and re-checks the latest connection.
   * The dial starts in the same synchronous step as that last check. A list that cannot be read proves nothing: no
   * dial for it, the next delay checks again, and the flow ends `unverified` if it never could. A newer save, another
   * Bot, logout, registration change or revoke cancels it.
   */
  reconnectForSpaces(nodeId: string, botId: string, saved?: { readonly spaceId: string; readonly revision: number; readonly enabled?: boolean }): Promise<SpacesReconnectOutcome> {
    const run = ++this.spacesReconnectRun;
    const generation = this.sessionGeneration;
    const delays = this.options.spacesReconnectDelaysMs ?? SPACES_RECONNECT_DELAYS_MS;
    const sleep = this.options.spacesReconnectSleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const current = () => run === this.spacesReconnectRun && generation === this.sessionGeneration
      && this.snapshot.active?.nodeId === nodeId && this.snapshot.active.botId === botId
      && this.snapshot.active.connectionState !== "revoked";
    /** `applied`: in effect; `pending`: a dial is needed; `unknown`: the node's answer could not be read. */
    const check = async (conn: BotConnectionHandle | null): Promise<"applied" | "pending" | "unknown"> => {
      const active = this.snapshot.active;
      if (!active || !conn || active.connectionState !== "connected" || !supportsBotSpaces(active.context)) return "pending";
      if (!saved) return "applied";
      let parsed;
      try {
        parsed = parseBotSpaceListResponse(await conn.rpc("bot/space/list", { threadId: conn.context.threadId }));
      } catch {
        return "unknown";
      }
      if (!parsed) return "unknown";
      const item = parsed.items.find(entry => entry.spaceId === saved.spaceId);
      if (item && item.revision >= saved.revision) return "applied";
      // The node lists only enabled spaces: a disabled save is in effect once a valid list no longer has the space.
      return saved.enabled === false && !item ? "applied" : "pending";
    };
    /**
     * Settle, check, and accept the answer only if nothing changed while it was in flight (same live connection, no
     * turn, no dial). With `dial`, a `pending` answer starts the re-dial in that same synchronous step, so no turn or
     * other dial can begin between the last check and the dial. Each repeat first awaits a state change or an RPC.
     */
    const decide = async (dial: boolean): Promise<{ verdict: "applied" | "pending" | "unknown"; dialing?: Promise<void> } | null> => {
      for (;;) {
        if (!current()) return null;
        await this.waitForRedialIdle(current);
        if (!current()) return null;
        const conn = this.connection;
        const checked = this.snapshot.active;
        const verdict = await check(conn);
        if (!current()) return null;
        const now = this.snapshot.active;
        if (this.connection !== conn || now?.connectionState !== checked?.connectionState || now?.context !== checked?.context
          || !this.spacesRedialIdle()) continue;
        return { verdict, ...(dial && verdict === "pending" ? { dialing: this.reconnectActive() } : {}) };
      }
    };
    const flow = (async (): Promise<SpacesReconnectOutcome> => {
      if (!current()) return "skipped";
      // Immediate look (never dials): already in effect on the open connection.
      const opened = this.connection;
      let last = await check(opened);
      if (!current()) return "cancelled";
      if (last === "applied" && this.connection === opened) return "skipped";
      let dialed = false;
      for (const delay of delays) {
        await sleep(delay);
        const before = await decide(true);
        if (!before) return "cancelled";
        last = before.verdict;
        if (last === "applied") return dialed ? "negotiated" : "skipped";
        if (!before.dialing) continue;
        dialed = true;
        await before.dialing;
        // Another dial may have replaced this one; judge the connection it leaves behind.
        const after = await decide(false);
        if (!after) return "cancelled";
        last = after.verdict;
        if (last === "applied") return "negotiated";
      }
      return last === "unknown" ? "unverified" : "exhausted";
    })();
    this.spacesReconnect = flow;
    return flow;
  }

  /** The latest controlled space reconnect (tests and diagnostics). */
  pendingSpacesReconnect(): Promise<SpacesReconnectOutcome> {
    return this.spacesReconnect;
  }

  /** No turn runs and no dial is in progress on the active Bot. */
  private spacesRedialIdle(): boolean {
    const active = this.snapshot.active;
    if (!active) return true;
    if (active.connectionState === "connecting" || active.connectionState === "reconnecting") return false;
    // An unknown-outcome send is not running; re-dialing is how it is reconciled.
    return (active.inFlightRequest === null || active.inFlightRequest.outcome === "unknown") && active.streaming === null;
  }

  /** Resolves once {@link spacesRedialIdle} holds (or the flow is no longer current). */
  private waitForRedialIdle(current: () => boolean): Promise<void> {
    const idle = () => !current() || this.spacesRedialIdle();
    if (idle()) return Promise.resolve();
    return new Promise(resolve => {
      const stop = this.subscribe(() => {
        if (!idle()) return;
        stop();
        resolve();
      });
    });
  }

  /** Approved registration the Bot connections use, or `null` before it is confirmed. */
  registrationId(): string | null {
    return this.registration?.registrationId ?? null;
  }

  /** Synchronous fence on logout, account switch, or session expiration. */
  invalidate(): void {
    this.resetSession(null);
  }

  private resetSession(session: PlatformSessionRecord | null): void {
    this.work.clear();
    this.clearHomeTasks();
    this.sessionGeneration++;
    this.spacesReconnectRun++;
    this.owner = session;
    this.registration = undefined;
    this.cachedTaskScope = null;
    this.taskQueue.forget();
    this.directoryAbort?.abort();
    this.directoryAbort = null;
    this.resetPersonalAuthorization();
    this.teardownConnection("session-invalidated");
    this.threadStates.clear();
    this.deliverableCache.clear();
    this.sentAttachmentThumbnails.clear();
    this.options.publicTransport.closeAll?.();
    // Bootstrap has already loaded the cache for this login. Set the target owner directly.
    this.options.cache.setSession(session);
    this.options.taskCache?.setSession(session);
    this.groupDirectory = [];
    this.groups.reset(null);
    this.skillResources.reset(null);
    this.spaces.reset();
    this.knowledge.reset();
    this.spacePolicies.reset();
    this.publish({
      directoryStatus: "idle",
      bots: [],
      cachedBots: this.options.cache.getSnapshot().bots,
      recentPreviews: {},
      directoryError: null,
      refreshingDirectory: false,
      checkedAt: null,
      personal: emptyPersonalBots,
      active: null,
    });
  }

  async retireLogin(): Promise<void> {
    this.invalidate();
    await this.options.cache.retireLogin();
    await this.options.taskCache?.retireLogin();
  }

  private clearHomeTasks() {
    this.homeRead?.controller.abort();
    this.homeRead = undefined;
    this.homeLinks = new WeakMap();
    this.homeDestination = undefined;
  }

  private homeBots() {
    return this.snapshot.bots.filter(({ bot, nodeId }) => {
      const personal = this.findPersonalBot(nodeId, bot.botId);
      return bot.botId !== BOT_SHARED_GROUP_ANCHOR && bot.status !== "disabled" && (!personal || personal.state === "ready");
    });
  }

  /** Directory refresh timestamps are not authorization changes. */
  homeTaskScope(): string {
    if (!this.owner?.platformId || !this.registration || !this.botLinkEnabled() || this.snapshot.directoryStatus !== "ready"
      || this.snapshot.directoryError || !sameSession(this.owner, this.options.account.getAuthorizedSession())) return "";
    return JSON.stringify([this.sessionGeneration, this.registration.registrationId, this.registration.epoch,
      this.options.account.currentGeneration(), this.homeBots().map(b => [botHomeKey(b), b.bot.definitionRevision, b.presence])]);
  }

  /** Temporary sockets never replace the active chat, subscribe to turns or hydrate message history. */
  async readHomeTasks(signal: AbortSignal, onUpdate?: (sources: readonly HomeTaskSource[]) => void): Promise<readonly HomeTaskSource[]> {
    const scope = this.homeTaskScope(), owner = this.owner, registration = this.registration;
    if (!scope || !owner || !registration || signal.aborted) return [];
    const { account } = this.options;
    let read = this.homeRead;
    if (!read || read.scope !== scope || read.controller.signal.aborted) {
      this.clearHomeTasks();
      const bots = this.homeBots();
      const results = bots.map<HomeTaskSource>(entry => ({ key: botHomeKey(entry), label: entry.bot.displayName,
        status: entry.presence === "offline" ? "offline" : "loading", items: [] }));
      const controller = new AbortController();
      const listeners = new Set<(rows: readonly HomeTaskSource[]) => void>();
      const current = () => !controller.signal.aborted && this.homeTaskScope() === scope;
      const publish = () => { for (const listener of listeners) listener([...results]); };
      let index = 0;
      const worker = async () => {
        while (current() && index < bots.length) {
          const position = index++, entry = bots[position]!;
          if (entry.presence === "offline") continue;
          try {
            const { result, targets } = await queryBotHome(this.options, owner, registration, entry, controller.signal, current);
            if (!current()) return;
            for (const item of result.items) this.homeLinks.set(item, { scope, target: targets.get(item.key)! });
            results[position] = result;
          } catch {
            if (!current()) return;
            results[position] = { ...results[position]!, status: "unavailable" };
          }
          publish();
        }
      };
      const done = (async () => {
        try {
          if (results.some(source => source.status === "loading") && (await account.ensureBusinessTime({ signal: controller.signal })).ok) {
            await Promise.all([worker(), worker()]);
          }
        } catch { /* No trusted time. Keep the directory visible without task data. */ }
        return current() ? results.map(row => row.status === "loading" ? { ...row, status: "unavailable" as const } : row) : [];
      })();
      this.homeRead = read = { scope, controller, listeners, results, done };
    }
    const listener = (rows: readonly HomeTaskSource[]) => onUpdate?.(rows);
    read.listeners.add(listener);
    const release = () => {
      read.listeners.delete(listener);
      if (!read.listeners.size && this.homeRead === read) read.controller.abort();
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      listener([...read.results]);
      const result = await read.done;
      return signal.aborted || this.homeTaskScope() !== scope ? [] : result;
    } finally {
      signal.removeEventListener("abort", release);
      release();
      if (this.homeRead === read) this.homeRead = undefined;
    }
  }

  prepareHomeTask(item: HomeTask, presentation?: BotHomeTarget["presentation"], group = false): boolean {
    const entry = this.homeLinks.get(item);
    if (!entry || this.homeTaskScope() !== entry.scope || this.options.account.sampleTrustedTime().now >= entry.target.expiresAt
      || this.homeDestination) return false;
    this.homeDestination = presentation && (entry.target.link.kind === "dispatch" || entry.target.link.kind === "preview")
      ? { ...entry.target, presentation, group } : entry.target;
    return true;
  }

  takeHomeTask(nodeId: string, botId: string) {
    const target = this.homeDestination;
    this.homeDestination = undefined;
    return target?.origin.nodeId === nodeId && target.origin.botId === botId ? target : undefined;
  }

  /** Re-authorize the exact original object after the user opened its chat, never a similarly named fallback. */
  async locateHomeTask(target: BotHomeTarget, signal: AbortSignal) {
    const conn = this.connection;
    if (!conn) return false;
    const { origin, link } = target, { context } = conn, { threadId } = origin;
    const current = () => !signal.aborted && this.foreground && this.isCurrentAuthorizedConnection(conn)
      && context.bindingId === target.bindingId && context.nodeId === origin.nodeId && context.botId === origin.botId
      && botAuthEpochsEqual(context.authEpoch, target.authEpoch) && this.options.account.sampleTrustedTime().now < target.expiresAt;
    if (!current()) return false;
    if (this.currentThreadId(conn) !== threadId) {
      const before = this.currentThreadId(conn);
      const threads = await this.refreshThreads({ signal });
      if (!current() || before !== this.currentThreadId(conn) || !threads.some(t => t.threadId === threadId && !t.archived)
        || !await this.selectThread(threadId, signal)) return false;
    }
    const same = () => current() && this.currentThreadId(conn) === threadId;
    if (!same()) return false;
    if (link.kind === "turn") return this.snapshot.active?.streaming?.turnId === link.turnId;
    if (link.kind === "card") {
      if (link.checking) {
        await this.refreshPrivateRecords();
        if (!same()) return false;
      }
      const found = await this.loadPrivateCard(origin.confirmId!);
      return same() && !!found && found.card.source.threadId === threadId && found.card.source.spaceId === origin.spaceId
        && found.card.source.contextId === link.contextId && confirmationBinding(found.card) === link.confirmation
        && (!link.checking || found.card.decision !== "pending" || this.snapshot.active?.privateChecking?.includes(found.card.confirmId) === true);
    }
    if (link.kind === "live" && !link.hostId) return this.snapshot.active?.pendingConfirmations.some(row =>
      confirmationBinding(row.confirmation) === link.confirmation && this.isApprovalInThread(row.confirmation.turnId, threadId)) === true;
    const unscoped = () => {
      const spaces = this.spaces.getSnapshot(), turn = this.snapshot.active?.streaming?.turnId;
      return spaces.error !== SPACES_DENIED_TEXT && !this.spaces.threadSpace(threadId) && !this.spaces.sendTarget(threadId)
        && !(turn && spaces.turnRoutes[turn]);
    };
    if (!unscoped() || !this.isCurrentDshConnection(context)) return false;
    if (!this.snapshot.active?.dshAccess) await this.dshConnection(context, { action: "list" }, signal);
    const allowed = () => same() && unscoped() && this.snapshot.active?.dshAccess?.context === context && (link.kind === "goal"
      ? this.supportsCoordTopics() : !!link.hostId && this.snapshot.active.dshAccess.hosts.has(link.hostId));
    if (!allowed()) return false;
    if (link.kind === "preview") {
      if (!supportsBotDispatchPlan(context)) return false;
      const { previewId, turnId, originRef, originRevision, revision, state } = link;
      const result = parseBotDispatchConfigResult("bot/dispatch/preview", await conn.rpc("bot/dispatch/preview",
        { schemaVersion: 1, threadId, previewId }, { signal }));
      const preview = result?.preview;
      if (!allowed() || !preview || preview.previewId !== previewId || preview.originRef !== originRef
        || preview.source.threadId !== threadId || preview.source.turnId !== turnId || preview.source.spaceId || preview.source.contextId
        || preview.revision !== revision || preview.target.hostId !== link.hostId) return false;
      // A deferred grant has its own lifetime. Only the current plan can prove it still exists.
      if (link.planRevision !== undefined || state === "waiting") {
        const plan = parseBotDispatchConfigResult("bot/dispatch/plan", await conn.rpc("bot/dispatch/plan",
          { schemaVersion: 1, threadId, turnId }, { signal }));
        if (!allowed() || !plan || plan.turnId !== turnId || plan.revision !== link.planRevision
          || !plan.items.some(item => item.previewId === previewId && item.state === state)) return false;
      }
      if (state === "pending") {
        if (result?.expired || preview.expiresAt <= this.options.account.sampleTrustedTime().now) return false;
        await this.privateDispatch.openFromActionResult({ previewId, originRef, originRevision }, undefined,
          { expectedRevision: revision, current: allowed, autoOpen: true });
        if (!allowed()) return false;
        const { sheet } = this.privateDispatch.getSnapshot();
        if (sheet.plan?.turnId === turnId && sheet.plan.items.some(i => i.previewId === previewId && i.state === state)) {
          this.privateDispatch.reviewPlan(sheet.plan, previewId);
        }
        const shown = this.privateDispatch.getSnapshot().sheet;
        return shown.open && shown.preview?.previewId === previewId && shown.preview.revision === revision;
      }
      await this.privateDispatch.refreshPlan(turnId);
      const { plans, previews } = this.privateDispatch.getSnapshot();
      return allowed() && previews[previewId]?.revision === revision && plans[turnId]?.revision === link.planRevision
        && plans[turnId]?.items.some(item => item.previewId === previewId && item.state === state) === true;
    }
    if (link.kind === "goal") {
      await this.openCoord({ kind: "topic", threadId, goalId: link.goalId, minRevision: link.revision });
      return allowed() && this.coordCenter.getSnapshot()?.detail?.goal.goalId === link.goalId;
    }
    if (link.kind === "managed") {
      if (!supportsBotTasksView(context) || context.managedSkillSpaceId !== origin.spaceId) return false;
      await this.openTaskDetail(link.taskId, task => allowed() && task.bindingRevision === link.bindingRevision
        && task.contextId === link.contextId && task.target.hostId === link.hostId && task.latestCommand?.commandId === link.commandId);
      const detail = this.snapshot.active?.tasks.detail;
      return allowed() && detail?.taskId === link.taskId && !detail.error && detail.task.latestCommand?.commandId === link.commandId;
    }
    if (link.kind === "dispatch") {
      if (!supportsBotDispatchConfig(context)) return false;
      const result = parseBotDispatchConfigResult("bot/dispatch/inspect", await conn.rpc("bot/dispatch/inspect",
        { schemaVersion: 1, threadId, dispatchId: link.dispatchId, attemptId: link.attemptId }, { signal }));
      const task = result?.task;
      if (!allowed() || !task?.canOpenWorkbench || task.revision < link.revision || dispatchBinding(task) !== link.binding) return false;
      this.privateDispatch.ingestTasks([task]);
      const { tasks, expandedTaskIds } = this.privateDispatch.getSnapshot();
      const displayed = tasks[task.attemptId];
      if (!displayed?.canOpenWorkbench || dispatchBinding(displayed) !== link.binding) return false;
      if (!expandedTaskIds.includes(task.attemptId)) this.privateDispatch.toggleTaskExpanded(task.attemptId);
      return true;
    }
    if (link.kind === "pending") {
      await this.coord.refresh();
      const seen = new Set<string>();
      while (allowed()) {
        const page = this.coord.getSnapshot();
        if (!page?.online || page.threadId !== threadId) break;
        if (page.pending.some(row => confirmationBinding(row) === link.confirmation && row.preview.hostId === link.hostId
          && !this.snapshot.active?.privateChecking?.includes(row.confirmId))) return true;
        if (!page.pendingCursor || seen.has(page.pendingCursor) || seen.size >= 40) break;
        seen.add(page.pendingCursor);
        await this.coord.refresh("pending");
      }
      return false;
    }
    return this.snapshot.active?.pendingConfirmations.some(row => confirmationBinding(row.confirmation) === link.confirmation
      && this.isApprovalInThread(row.confirmation.turnId, threadId)) === true;
  }

  async refreshDirectory(): Promise<void> {
    this.syncSession();
    await Promise.all([this.refreshBotDirectory(), this.refreshPersonalDirectory()]);
  }

  private async refreshBotDirectory(): Promise<void> {
    const session = this.owner;
    if (!session) return;
    const gen = this.sessionGeneration;
    this.directoryAbort?.abort();
    const controller = new AbortController();
    this.directoryAbort = controller;
    this.publish({
      ...this.snapshot,
      refreshingDirectory: true,
      directoryStatus: this.snapshot.directoryStatus === "idle" ? "loading" : this.snapshot.directoryStatus,
      directoryError: null,
    });

    const result = await this.options.account
      .listBots({ signal: controller.signal })
      .catch(() => ({ ok: false, error: "network", recoverable: true } as const));

    if (controller.signal.aborted || gen !== this.sessionGeneration || !sameSession(this.owner, this.options.account.getAuthorizedSession())) {
      return;
    }
    if (this.directoryAbort === controller) this.directoryAbort = null;

    if (!result.ok) {
      this.publish({
        ...this.snapshot,
        directoryStatus: this.snapshot.bots.length > 0 ? "ready" : "error",
        directoryError: result,
        refreshingDirectory: false,
      });
      return;
    }

    const payload: AppBotsDirectoryResult = result.value;
    if (!payload.supported) {
      this.groupDirectory = [];
      this.options.cache.reconcileGroupGrants(this.groupDirectory);
      this.groups.syncDirectory(this.groupDirectory, this.snapshot.personal.directory?.bots ?? []);
      this.publish({
        ...this.snapshot,
        directoryStatus: "unsupported",
        bots: [],
        directoryError: null,
        refreshingDirectory: false,
        checkedAt: this.now(),
      });
      return;
    }

    const bots = payload.bots.flatMap(item => {
      const personal = this.findPersonalBot(item.nodeId, item.bot.botId);
      if (!personal) return [item];
      if (personal.state !== "ready") return [];
      return [{ ...item, bot: { ...item.bot, displayName: personal.displayName, avatar: personal.avatar } }];
    });
    const previousCache = this.snapshot.cachedBots;
    if (this.registration) {
      this.options.cache.reconcileDirectory(bots);
      const liveGrants = new Map(bots.map(b => [`${b.nodeId}:${b.bot.botId}`, b.grantEpoch] as const));
      for (const prev of previousCache) {
        const nextGrant = liveGrants.get(`${prev.nodeId}:${prev.botId}`);
        if (nextGrant === undefined || nextGrant !== prev.grantEpoch) {
          this.options.taskCache?.retireBot(prev.nodeId, prev.botId);
        }
      }
      // Task snapshots may exist for bots with no chat-cache entry: reconcile them against the live directory too.
      this.options.taskCache?.reconcileDirectory(liveGrants);
      this.groupDirectory = bots;
      this.groups.syncDirectory(bots, this.snapshot.personal.directory?.bots ?? []);
    }

    // Fence open history even if the socket has not yet authenticated for this launch.
    const active = this.snapshot.active;
    let nextActive = active;
    if (active) {
      const match = bots.find(b => b.nodeId === active.nodeId && b.bot.botId === active.botId);
      const cachedGrantEpoch = active.offlineSavedAt !== null
        ? previousCache.find(bot => bot.nodeId === active.nodeId && bot.botId === active.botId)?.grantEpoch
        : undefined;
      const cachedTaskGrantEpoch =
        this.cachedTaskScope && this.cachedTaskScope.nodeId === active.nodeId && this.cachedTaskScope.botId === active.botId
          ? this.cachedTaskScope.botGrantEpoch
          : undefined;
      const currentGrantEpoch = active.context?.authEpoch.botGrant ?? cachedGrantEpoch ?? cachedTaskGrantEpoch;
      const personal = this.findPersonalBot(active.nodeId, active.botId);
      const awaitingFirstGrant = personal?.state === "ready" && currentGrantEpoch === undefined;
      if ((!match && !awaitingFirstGrant) || (match && currentGrantEpoch !== undefined && match.grantEpoch !== currentGrantEpoch)) {
        this.teardownConnection("grant-changed");
        this.options.cache.retireBot(active.nodeId, active.botId);
        this.options.taskCache?.retireBot(active.nodeId, active.botId);
        this.cachedTaskScope = null;
        this.threadStates.clear();
        nextActive = {
          ...active,
          connectionState: "revoked",
          offlineReadOnly: false,
          activeThreadId: null,
          threads: [],
          threadsLoading: false,
          threadsError: null,
          undoneMemoryEventIds: [],
          messages: [],
          streaming: null,
          inFlightRequest: null,
          turnRecovery: null,
          pendingConfirmations: [],
          tasks: createEmptyBotTasksState({ degradedReason: "revoked" }),
          computer: null,
          computerStateMode: null,
          computerStateReason: null,
          computerProfile: null,
          computerTurnRecords: [],
          revokedReason: "grant_revoked",
          lastError: BOT_ACCESS_LOST,
        };
      } else if (match) {
        nextActive = {
          ...active,
          displayName: match.bot.displayName,
          nodeDisplayName: match.nodeDisplayName,
          description: match.bot.description,
        };
      }
    }

    this.publish({
      ...this.snapshot,
      directoryStatus: "ready",
      bots,
      cachedBots: this.options.cache.getSnapshot().bots,
      directoryError: null,
      refreshingDirectory: false,
      checkedAt: this.now(),
      active: nextActive,
    });
  }

  private setPersonal(update: Partial<PersonalBotsSnapshot>): void {
    this.publish({ ...this.snapshot, personal: { ...this.snapshot.personal, ...update } });
    if (update.directory !== undefined) this.groups.syncDirectory(this.groupDirectory, update.directory?.bots ?? []);
    this.schedulePersonalPoll();
  }

  private schedulePersonalPoll(): void {
    if (this.personalPoll) clearTimeout(this.personalPoll);
    this.personalPoll = null;
    const personal = this.snapshot.personal;
    if (!this.foreground || personal.refreshing || !personal.directory?.bots.some(item => item.state === "preparing" || item.state === "deleting")) return;
    this.personalPoll = setTimeout(() => {
      this.personalPoll = null;
      void this.refreshPersonalDirectory();
    }, personal.error ? 10_000 : 3_000);
  }

  private resetPersonalAuthorization(): void {
    this.personalScope++;
    this.personalAbort?.abort();
    this.personalAbort = null;
    this.mutationAbort?.abort();
    this.mutationAbort = null;
    this.clearPersonalCreateJournal();
    this.personalStorageKey = null;
    this.setPersonal(emptyPersonalBots);
  }

  private restorePersonalCreateIntent(session: PlatformSessionRecord, registration: BotCacheRegistration): void {
    const storage = this.options.personalStorage;
    if (!storage) return;
    const scope = this.personalScope;
    const tuple = [session.platformOrigin, session.platformId, session.accountId, session.loginSessionId,
      session.deviceId, session.deviceKeyFingerprint, registration.registrationId, registration.epoch];
    const key = `cetus.bot.personal.create.v1.${this.sha256Hex(new TextEncoder().encode(JSON.stringify(tuple)))}`;
    this.personalStorageKey = key;
    this.personalJournal = this.personalJournal.then(async () => {
      if (this.personalScope !== scope) return;
      try {
        const saved = await storage.get(key);
        if (this.personalScope !== scope) return;
        const intent = saved === null ? null : parsePersonalCreateIntent(JSON.parse(saved));
        this.setPersonal({ createIntent: intent });
      } catch {
        if (this.personalScope === scope) this.setPersonal({ journalError: true });
      }
    });
  }

  private clearPersonalCreateJournal(): void {
    const key = this.personalStorageKey;
    if (key) this.personalJournal = this.personalJournal.then(() => this.options.personalStorage?.delete(key)).catch(() => {});
  }

  private async savePersonalAccessory(item: BotPersonalItem, accessory: BotAvatarAccessory | null): Promise<void> {
    const storage = this.options.appearanceStorage;
    const owner = this.owner;
    if (!storage || !owner) throw new Error("Bot appearance storage unavailable");
    await getBotHomePrefsStore(storage, owner).setAppearance(botPrefKey(item.nodeId, item.botId), { avatar: null, accessory });
  }

  async refreshPersonalDirectory(): Promise<void> {
    const registration = this.registration;
    const account = this.options.account;
    const scope = this.snapshot.personal.scope;
    if (!registration || scope === null || !account.listPersonalBots || this.personalAbort) return;
    const generation = account.currentGeneration();
    const controller = new AbortController();
    this.personalAbort = controller;
    const current = () => !controller.signal.aborted && this.personalScope === scope
      && platformGenerationMatches(generation, account.currentGeneration())
      && sameSession(this.owner, account.getAuthorizedSession());
    this.setPersonal({ refreshing: true });
    try {
      await this.personalJournal;
      if (!current()) return;
      const result = await account.listPersonalBots(registration.registrationId, controller.signal);
      if (!current()) return;
      if (!result.ok) {
        this.setPersonal({ status: "error", error: result });
        return;
      }
      const directory = result.value;
      const becameReady = directory?.bots.some(item => item.state === "ready"
        && this.findPersonalBot(item.nodeId, item.botId)?.state === "preparing");
      const intent = this.snapshot.personal.createIntent;
      const match = !this.snapshot.personal.submitting && intent && !intent.target
        ? directory?.bots.find(item => item.operationId === intent.operationId)
        : undefined;
      let retryAccessory = false;
      if (match && intent?.accessory) {
        try { await this.savePersonalAccessory(match, intent.accessory); }
        catch { retryAccessory = true; }
        if (!current() || this.personalAbort !== controller) return;
      }
      if (match) this.clearPersonalCreateJournal();
      this.setPersonal({ status: directory ? "ready" : "unsupported", error: null, directory,
        ...(intent && match ? { createIntent: pendingSetup(intent, match, retryAccessory) } : {}) });
      this.enforcePersonalAvailability();
      if (becameReady) void this.refreshBotDirectory();
    } catch {
      if (current()) this.setPersonal({ status: "error", error: { ok: false, error: "network", recoverable: true } });
    } finally {
      if (this.personalAbort === controller) {
        this.personalAbort = null;
        this.setPersonal({ refreshing: false });
      }
    }
  }

  findPersonalBot(nodeId: string, botId: string): BotPersonalItem | undefined {
    return this.snapshot.personal.directory?.bots.find(item => item.nodeId === nodeId && item.botId === botId);
  }

  async newPersonalOperationId(): Promise<string> {
    return `op_${b64urlEncode(await this.options.crypto.randomBytes(16))}`;
  }

  async createPersonalBot(
    scope: number, displayName: string, avatar: BotPersonalAvatar, accessory: BotAvatarAccessory | null = null,
    instructions = "",
  ): Promise<PlatformAccountResult<BotPersonalItem>> {
    const personal = this.snapshot.personal;
    if (personal.scope !== scope || personal.createIntent?.target) return stalePersonalRequest();
    if (personal.createIntent) {
      const { operationId, displayName, avatar, accessory, instructions } = personal.createIntent;
      return this.mutatePersonalBot(scope, { type: "create", operationId, displayName, avatar }, accessory, instructions);
    }
    if (!canCreatePersonalBot(personal)) return { ok: false, error: "conflict", recoverable: true };
    if (!checkBotPersonalInstructions(instructions)) return { ok: false, error: "invalid-input", recoverable: false };
    let operationId: string;
    try { operationId = await this.newPersonalOperationId(); }
    catch { return { ok: false, error: "storage", recoverable: true }; }
    if (!canCreatePersonalBot(this.snapshot.personal)) return stalePersonalRequest();
    return this.mutatePersonalBot(scope, { type: "create", operationId, displayName: displayName.trim(), avatar }, accessory ?? undefined, instructions.trim());
  }

  async mutatePersonalBot(
    scope: number, input: BotPersonalMutation, accessory?: BotAvatarAccessory | null,
    instructions?: string,
  ): Promise<PlatformAccountResult<BotPersonalItem>> {
    const registration = this.registration;
    const account = this.options.account;
    if (!registration || this.snapshot.personal.scope !== scope || !account.mutatePersonalBot) return stalePersonalRequest();
    if (this.mutationAbort || this.snapshot.personal.submitting) return { ok: false, error: "conflict", recoverable: true };
    const mutation = parseBotPersonalMutation(input);
    if (!mutation || (accessory != null && !isBotAvatarAccessory(accessory))) {
      return { ok: false, error: "invalid-input", recoverable: false };
    }
    if (mutation.type === "create") {
      const pending = this.snapshot.personal.createIntent;
      if (pending && (pending.target || pending.operationId !== mutation.operationId)) return stalePersonalRequest();
    } else if (!this.findPersonalBot(mutation.nodeId, mutation.botId)) return stalePersonalRequest();
    if (mutation.type !== "delete" && accessory !== undefined && !this.options.appearanceStorage) {
      return { ok: false, error: "storage", recoverable: true };
    }
    const generation = account.currentGeneration();
    const controller = new AbortController();
    this.mutationAbort = controller;
    const current = () => !controller.signal.aborted && this.personalScope === scope
      && platformGenerationMatches(generation, account.currentGeneration())
      && sameSession(this.owner, account.getAuthorizedSession());
    this.setPersonal({ submitting: true });
    try {
      if (mutation.type === "create") {
        const key = this.personalStorageKey;
        const intent: PersonalCreateIntent = accessory ? { ...mutation, accessory } : mutation;
        if (key && this.snapshot.personal.createIntent?.operationId !== mutation.operationId) {
          const write = this.personalJournal.then(async () => {
            if (current()) await this.options.personalStorage?.set(key, JSON.stringify(intent));
          });
          this.personalJournal = write.catch(() => {});
          try { await write; }
          catch { return { ok: false, error: "storage", recoverable: true }; }
        }
        if (this.personalScope === scope) this.setPersonal({ createIntent: instructions ? { ...intent, instructions } : intent });
      }
      if (!current()) return stalePersonalRequest();
      let result: PlatformAccountResult<BotPersonalItem>;
      try { result = await account.mutatePersonalBot(registration.registrationId, mutation, controller.signal); }
      catch { result = { ok: false, error: "network", recoverable: true }; }
      if (!current()) return stalePersonalRequest();
      if (result.ok && (mutation.type === "create" ? result.value.operationId !== mutation.operationId
        : result.value.botId !== mutation.botId || result.value.nodeId !== mutation.nodeId)) {
        result = { ok: false, error: "invalid-response", recoverable: true };
      }
      if (mutation.type === "create" && !result.ok && unknownPersonalOutcome(result)) {
        const observed = this.snapshot.personal.directory?.bots.find(bot => bot.operationId === mutation.operationId);
        if (observed) result = { ok: true, value: observed };
      }
      let retryAccessory = false;
      if (result.ok && mutation.type !== "delete" && accessory !== undefined) {
        try { await this.savePersonalAccessory(result.value, accessory); }
        catch {
          if (mutation.type !== "create") return { ok: false, error: "storage", recoverable: true };
          retryAccessory = true;
        }
        if (!current()) return stalePersonalRequest();
      }
      if (mutation.type === "create" && (result.ok || !unknownPersonalOutcome(result))) {
        // Recovery from a confirmed create must never submit another creation, even if a local preference failed.
        this.clearPersonalCreateJournal();
        if (!result.ok) this.setPersonal({ createIntent: null });
      }
      if (result.ok) {
        const existing = this.snapshot.personal.directory;
        const item = result.value;
        const intent = this.snapshot.personal.createIntent;
        const bots = existing?.bots ?? [];
        const otherBots = bots.filter(bot => bot.nodeId !== item.nodeId || bot.botId !== item.botId);
        const previous = this.findPersonalBot(item.nodeId, item.botId);
        this.personalAbort?.abort();
        this.personalAbort = null;
        this.setPersonal({
          ...(mutation.type === "create" && intent ? { createIntent: pendingSetup(intent, item, retryAccessory) } : {}),
          directory: {
            schemaVersion: 1, creation: mutation.type === "update" ? existing?.creation ?? null : null,
            bots: [...otherBots, previous && previous.revision > item.revision ? previous : item],
          },
          refreshing: false,
        });
        this.enforcePersonalAvailability();
        if (item.state === "ready" || item.state === "deleted" || item.state === "deleting") void this.refreshBotDirectory();
        void this.refreshPersonalDirectory();
      } else if (result.status !== undefined) {
        void this.refreshPersonalDirectory();
      }
      return result;
    } finally {
      if (this.mutationAbort === controller) {
        this.mutationAbort = null;
        this.setPersonal({ submitting: false });
      }
    }
  }

  updateCreatedBotInstructions(scope: number, operationId: string, instructions: string | null): void {
    const { createIntent: draft, submitting } = this.snapshot.personal;
    if (scope !== this.personalScope || !draft?.target || draft.operationId !== operationId || submitting) return;
    this.setPersonal({ createIntent: instructions === null ? null : { ...draft, instructions } });
  }

  /** A single explicit attempt. Directory polling may finish preparation, but reconnect never replays a settings write. */
  async saveCreatedBotSettings(scope: number, operationId: string, signal: AbortSignal, isCurrent: () => boolean) {
    const draft = this.snapshot.personal.createIntent;
    if (!draft?.target || draft.operationId !== operationId || scope !== this.personalScope || this.snapshot.personal.submitting) return "stale";
    const { nodeId, botId } = draft.target;
    const instructions = draft.instructions?.trim();
    if (draft.instructions !== undefined && (!instructions || !checkBotPersonalInstructions(instructions))) return "invalid";
    const generation = this.options.account.currentGeneration();
    const current = () => {
      const pending = this.snapshot.personal.createIntent;
      return !signal.aborted && isCurrent() && this.foreground && this.personalScope === scope
        && pending?.operationId === operationId && pending.target?.nodeId === nodeId && pending.target.botId === botId
        && platformGenerationMatches(generation, this.options.account.currentGeneration())
        && sameSession(this.owner, this.options.account.getAuthorizedSession());
    };
    if (!current()) return "stale";
    let opened = false;
    const release = () => {
      const active = this.snapshot.active;
      if (opened && this.personalScope === scope && active?.nodeId === nodeId && active.botId === botId) this.closeBot();
      opened = false;
    };
    this.setPersonal({ submitting: true });
    let writing = false;
    try {
      const initial = this.findPersonalBot(nodeId, botId);
      if (this.snapshot.personal.error || !initial || initial.state === "failed") await this.refreshPersonalDirectory();
      const waiting = () => instructions && current() && !this.snapshot.personal.error && this.findPersonalBot(nodeId, botId)?.state === "preparing";
      if (waiting()) await new Promise<void>(resolve => {
        const stop = () => { unsubscribe(); signal.removeEventListener("abort", stop); resolve(); };
        const unsubscribe = this.subscribe(() => { if (!waiting()) stop(); });
        signal.addEventListener("abort", stop, { once: true });
      });
      if (!current()) return "stale";
      const item = this.findPersonalBot(nodeId, botId);
      if (this.snapshot.personal.error) return "offline";
      if (!item || (instructions && item.state !== "ready")) return "unavailable";
      if (draft.target.retryAccessory && draft.accessory) {
        try { await this.savePersonalAccessory(item, draft.accessory); }
        catch { return "accessory"; }
        if (!current()) return "stale";
        if (!instructions) {
          this.setPersonal({ createIntent: null });
          return item;
        }
        const pending = this.snapshot.personal.createIntent;
        if (pending?.target) this.setPersonal({ createIntent: { ...pending, target: { ...pending.target, retryAccessory: false } } });
      }
      if (!instructions || !current() || this.findPersonalBot(nodeId, botId)?.state !== "ready") return "stale";
      opened = true;
      signal.addEventListener("abort", release, { once: true });
      await this.openBot(nodeId, botId);
      const conn = this.connection;
      const live = () => current() && conn !== null && this.isCurrentAuthorizedConnection(conn)
        && !this.snapshot.active?.offlineReadOnly && !this.snapshot.active?.revokedReason
        && conn.context.nodeId === nodeId && conn.context.botId === botId && conn.context.accountId === this.owner?.accountId
        && this.findPersonalBot(nodeId, botId)?.state === "ready";
      if (!conn || !live()) return "offline";
      const caps = conn.context.negotiatedCaps;
      if (!caps.includes(BOT_CAP_PERSONAL_SETTINGS)) return "unsupported";
      if ((!caps.includes(BOT_CAP_AGENT_PROFILE) || !conn.context.agentProfile)
        && instructions.length > BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS) return "too-long";
      const latest = await this.personalSettings(nodeId, botId, undefined, signal);
      if (!live()) return "stale";
      // A lost acknowledgement may already have applied this draft. Never submit a preset or memory defaults.
      if (latest.instructions !== instructions) {
        writing = true;
        const saved = await this.personalSettings(nodeId, botId, { expectedRevision: latest.revision, instructions }, signal);
        if (!live() || saved.revision !== latest.revision + 1 || saved.instructions !== instructions) return "unknown";
      }
      opened = false; // The chat route adopts the authenticated connection.
      this.setPersonal({ createIntent: null });
      return item;
    } catch (error) {
      if (error instanceof BotError) {
        if (error.code === "personal/settings-conflict") return "conflict";
        if (error.code === "permission/denied" && current()) {
          this.setPersonal({ createIntent: null });
          return "stale";
        }
        if (error.code === "capability/unavailable") return "unsupported";
      }
      return writing ? "unknown" : "offline";
    } finally {
      signal.removeEventListener("abort", release);
      release();
      if (this.personalScope === scope) this.setPersonal({ submitting: false });
    }
  }

  private enforcePersonalAvailability(): void {
    const active = this.snapshot.active;
    for (const item of this.snapshot.personal.directory?.bots ?? []) {
      if (item.state === "ready") continue;
      if (active?.nodeId === item.nodeId && active.botId === item.botId) this.closeBot();
      if (item.state !== "preparing") {
        this.options.cache.retireBot(item.nodeId, item.botId);
        this.options.taskCache?.retireBot(item.nodeId, item.botId);
      }
    }
  }

  /** Open a Bot session: hydrates encrypted offline cache immediately, then connects `/bot/v1`. */
  async openBot(nodeId: string, botId: string): Promise<void> {
    this.syncSession();
    const session = this.owner;
    if (!session) return;

    const personal = this.findPersonalBot(nodeId, botId);
    if (personal && personal.state !== "ready") return;

    // Tear down any previous bot connection
    if (this.snapshot.active && (this.snapshot.active.nodeId !== nodeId || this.snapshot.active.botId !== botId)) {
      this.teardownConnection("switch-bot");
    } else if (this.connection?.isOpen() && this.snapshot.active?.nodeId === nodeId && this.snapshot.active?.botId === botId) {
      return;
    }

    const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);
    const cachedEntry = this.snapshot.cachedBots.find(b => b.nodeId === nodeId && b.botId === botId);
    const cachedHistory = this.options.cache.getActiveHistory(nodeId, botId, dirEntry?.grantEpoch);

    const initialMessages: BotChatMessage[] = cachedHistory
      ? cachedHistory.messages.map(m => ({
          messageId: m.messageId,
          role: m.role,
          text: m.text,
          createdAt: m.createdAt,
          ...(m.truncated ? { truncated: true } : {}),
        }))
      : [];

    this.bumpAllTaskEpochs();
    this.cachedTaskScope = null;
    this.resetTurnProgress();
    this.deliverableCache.clear();
    this.sentAttachmentThumbnails.clear();
    this.threadStates.clear();

    const cachedThreads = this.options.cache.getActiveThreads(nodeId, botId);
    const initialThreads: BotThreadSummary[] = cachedThreads
      ? cachedThreads.threads.filter(t => !isBotCoordTopicId(t.threadId)).map(t => ({
          threadId: t.threadId,
          title: t.title,
          isMain: t.isMain,
          pinned: t.pinned,
          archived: t.archived,
          messageCount: t.messageCount,
          lastMessageAt: t.lastMessageAt,
          createdAt: cachedThreads.savedAt,
          updatedAt: cachedThreads.savedAt,
        }))
      : [];

    const expectedGrantEpoch = dirEntry?.grantEpoch ?? cachedEntry?.grantEpoch;
    const cachedTasks = this.hydrateTasksFromCache(nodeId, botId, expectedGrantEpoch, cachedThreads?.activeThreadId)
      ?? this.hydrateTasksFromCache(nodeId, botId, expectedGrantEpoch);

    const activeSnapshot: ActiveBotSessionSnapshot = {
      nodeId,
      botId,
      displayName: personal?.displayName ?? dirEntry?.bot.displayName ?? cachedEntry?.displayName ?? botId,
      nodeDisplayName: dirEntry?.nodeDisplayName ?? cachedEntry?.nodeDisplayName ?? nodeId,
      description: dirEntry?.bot.description ?? cachedEntry?.description ?? "",
      connectionState: "connecting",
      offlineReadOnly: initialMessages.length > 0 || Boolean(cachedTasks?.items.length),
      offlineSavedAt: cachedHistory?.savedAt ?? cachedTasks?.syncedAt ?? null,
      context: null,
      activeThreadId: null,
      threads: initialThreads,
      threadsLoading: false,
      threadsError: null,
      undoneMemoryEventIds: [],
      messages: initialMessages,
      historyCursor: null,
      hasMoreHistory: cachedHistory?.partial ?? false,
      loadingHistory: false,
      historyLoaded: false,
      streaming: null,
      completedTurnId: null,
      inFlightRequest: null,
      turnRecovery: null,
      pendingConfirmations: [],
      selectedModel: null,
      modelEfforts: {},
      selectedReasoningEffort: null,
      modelCatalog: dirEntry?.bot.allowedModels ? [...dirEntry.bot.allowedModels] : cachedEntry?.allowedModels ? [...cachedEntry.allowedModels] : [],
      imageModels: [],
      attachmentMimeTypes: undefined,
      loadingModelOptions: false,
      modelOptionsError: null,
      savingModel: false,
      schedules: [],
      schedulesLoading: false,
      schedulesError: null,
      tasks: cachedTasks ?? createEmptyBotTasksState({ degradedReason: initialMessages.length > 0 ? "offline" : "no_permission" }),
      deliverables: [],
      computer: null,
      computerStateMode: null,
      computerStateReason: null,
      computerProfile: null,
      computerTurnRecords: [],
      revokedReason: null,
      lastError: null,
    };
    this.publish({ ...this.snapshot, active: activeSnapshot });

    await this.dialActiveBot(false);
  }

  async reconnectActive(): Promise<void> {
    if (!this.snapshot.active) return;
    await this.dialActiveBot(true);
  }

  closeBot(): void {
    this.spacesReconnectRun++;
    this.teardownConnection("user-closed");
    this.cachedTaskScope = null;
    this.computerActiveTurnId = null;
    this.sentAttachmentThumbnails.clear();
    this.threadStates.clear();
    if (this.snapshot.active !== null) {
      this.publish({ ...this.snapshot, active: null });
    }
  }

  private async dialActiveBot(isReconnect: boolean, attempt = 0, retryKind?: BotNetworkError["kind"]): Promise<void> {
    const active = this.snapshot.active;
    const session = this.owner;
    if (!active || !session) return;

    const registration = this.registration;
    if (!registration) {
      this.bumpAllTaskEpochs();
      this.cachedTaskScope = null;
      this.updateActive(a => ({
        ...a,
        connectionState: "offline",
        offlineReadOnly: true,
        tasks: this.offlineTasksState(a.tasks),
        lastError: "手机登记尚未确认，当前为离线只读视图",
      }));
      return;
    }

    const gen = this.sessionGeneration;
    this.teardownConnection("redial");
    const platformGeneration = this.options.account.currentGeneration();
    const currentGeneration = () => platformGenerationMatches(platformGeneration, this.options.account.currentGeneration());
    const controller = new AbortController();
    this.connectAbort = controller;
    if (retryKind) this.retry = { attempt: attempt - 1, kind: retryKind, generation: platformGeneration };
    const { nodeId, botId } = active;

    this.updateActive(a => {
      const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);
      const cachedEntry = this.snapshot.cachedBots.find(b => b.nodeId === nodeId && b.botId === botId);
      const expectedGrantEpoch = a.context?.authEpoch.botGrant ?? dirEntry?.grantEpoch ?? cachedEntry?.grantEpoch;
      const reconnectingTasks = isReconnect
        ? (a.tasks.items.length === 0
            ? (this.hydrateTasksFromCache(nodeId, botId, expectedGrantEpoch, a.activeThreadId ?? undefined)
                ?? this.hydrateTasksFromCache(nodeId, botId, expectedGrantEpoch)
                ?? this.offlineTasksState(a.tasks))
            : this.offlineTasksState(a.tasks))
        : {
            ...a.tasks,
            loading: false,
            loadingMore: false,
            detail: a.tasks.detail
              ? {
                  ...a.tasks.detail,
                  loading: false,
                  reconciling: false,
                  evidence: a.tasks.detail.evidence ? { ...a.tasks.detail.evidence, loading: false } : null,
                  events: a.tasks.detail.events ? { ...a.tasks.detail.events, loading: false } : null,
                }
              : null,
          };
      return {
        ...a,
        connectionState: isReconnect ? "reconnecting" : "connecting",
        loadingModelOptions: false,
        modelOptionsError: null,
        savingModel: false,
        inFlightRequest: a.inFlightRequest ? { ...a.inFlightRequest, outcome: "unknown" } : null,
        turnRecovery: a.turnRecovery?.status === "checking" ? null : a.turnRecovery,
        loadingHistory: false,
        tasks: reconnectingTasks,
        lastError: null,
        revokedReason: null,
      };
    });

    const isStillTarget = () =>
      !controller.signal.aborted &&
      gen === this.sessionGeneration &&
      sameSession(this.owner, this.options.account.getAuthorizedSession()) &&
      this.snapshot.active?.nodeId === nodeId &&
      this.snapshot.active?.botId === botId;

    let connected: BotConnectionHandle | undefined;
    const diagnostics = observeBotDial(this.options.onConnectionEvent,
      () => this.connection === connected && isStillTarget() && currentGeneration());
    try {
      if (this.network === "offline") throw new BotNetworkError("network", "手机网络不可用，等待恢复连接");
      const timeRes = await this.options.account.ensureBusinessTime({ signal: controller.signal });
      if (!isStillTarget()) return;
      if (!currentGeneration()) throw new BotError("authority/unavailable", "连接已更新");
      if (!timeRes.ok) throw botDialError(timeRes, "time");

      // Each attempt obtains a fresh binding and lease. No application writes are retried.
      const connectRes = await this.options.account.connectBot({ nodeId, botId,
        registrationId: registration.registrationId, signal: controller.signal });
      if (!isStillTarget()) return;
      if (!currentGeneration()) throw new BotError("authority/unavailable", "连接已更新");
      if (!connectRes.ok) throw botDialError(connectRes, "lease");
      const { binding, lease, tailnetRoute } = connectRes.value;
      if (lease.payload.loginSessionId !== session.loginSessionId || lease.payload.authEpoch.registration !== registration.epoch
        || binding.registrationId !== registration.registrationId || binding.deviceId !== session.deviceId
        || binding.nodeId !== nodeId || binding.botId !== botId || binding.accountId !== session.accountId) {
        throw new BotError("authority/unavailable", "手机登记或连接已更新");
      }
      let publicSocket = false;
      let connectedAt = 0;
      let earlyClose: BotError | undefined;
      const conn = await connectBotSession({
        binding,
        lease,
        tailnetRoute,
        ...diagnostics.hooks,
        onRoute: (route, fallback) => {
          publicSocket = route === "public-wss";
          diagnostics.hooks.onRoute?.(route, fallback);
        },
        publicTransport: this.options.publicTransport,
        pinnedTransport: this.options.pinnedTransport,
        crypto: this.options.crypto,
        generation: platformGeneration,
        // The public transport fences an open socket in native code. Pinned sockets share the bridge
        // transport and need to retain this platform-generation fence after the Bot handshake.
        isCurrent: () => isStillTarget() && ((!!connected && publicSocket) || currentGeneration()),
        time: () => this.options.account.sampleTrustedTime(),
        sha256Hex: this.sha256Hex,
        verify: this.options.verify,
        signal: controller.signal,
        heartbeatIntervalMs: this.options.heartbeatIntervalMs,
        toolTrace: this.options.toolTrace,
        onWorkView: this.options.workLookup ? frame => {
          if (connected && isStillTarget() && currentGeneration()) {
            this.work.frame(connected, frame);
            // A device-only answer has no counterpart in ordinary history, including after reconnect.
            const active = this.snapshot.active;
            if (active?.inFlightRequest?.requestId === frame.requestId && active.inFlightRequest.threadId === frame.threadId) {
              this.updateActive(a => ({ ...a, messages: a.messages.filter(m => m.messageId !== `local:${frame.requestId}`) }));
            }
          }
        } : undefined,
        onPush: frame => {
          if (isStillTarget() && currentGeneration()) {
            this.handlePushFrame(nodeId, botId, gen, frame);
          }
        },
        onRevoked: frame => {
          if (isStillTarget() && currentGeneration()) this.handleRevoked(nodeId, botId, gen, frame.reason);
        },
        onClosed: info => {
          if (!connected) earlyClose = info.error;
          else this.handleSocketClosed(nodeId, botId, gen, connected, info, platformElapsedMs(connectedAt) >= BOT_STABLE_CONNECTION_MS ? 0 : attempt);
        },
      });

      if (!isStillTarget()) {
        conn.close(1000, "superseded");
        return;
      }
      if (!currentGeneration() || !conn.isOpen()) {
        conn.close(1000, "stale-generation");
        throw earlyClose ?? new BotError("authority/unavailable", "连接已更新");
      }

      this.connection = conn;
      connected = conn;
      this.retry = null;
      connectedAt = platformMonotonicNow();
      this.connectionSerials.set(conn, ++this.connectionSerial);
      this.connectAbort = null;
      conn.setHeartbeatEnabled(this.botLinkEnabled());
      const ctx = conn.context;
      if (isBotCoordTopicId(ctx.threadId) || isBotCoordTopicId(ctx.activeTurn?.threadId)) {
        conn.close(1008, "invalid chat thread");
        return;
      }
      diagnostics.connected();
      const changedScope = !!active.context && !botAuthEpochsEqual(active.context.authEpoch, ctx.authEpoch);
      if (changedScope) {
        // The persisted chat key includes the grant but not account/node policy generations.
        this.options.cache.retireBot(nodeId, botId, false);
        this.options.taskCache?.retireBot(nodeId, botId);
        this.resetTurnProgress();
        this.threadStates.clear();
        this.sentAttachmentThumbnails.clear();
      }
      if (ctx.activeTurn) {
        const { threadId, turnId, lastSeq } = ctx.activeTurn;
        this.trackTurn(threadId, turnId);
        const progress = this.progressFor(turnId);
        progress.threadId = threadId;
        progress.approvalsThrough = Math.max(progress.approvalsThrough ?? 0, lastSeq);
      }
      const chatFeatures = ctx.negotiatedCaps.includes(BOT_CAP_CHAT_FEATURES) ? ctx.chatFeatures : undefined;
      const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);

      this.bumpAllTaskEpochs();
      this.updateActive(a => {
        const dropPreview = changedScope || (!a.context && a.offlineSavedAt !== null
          && !this.options.cache.getActiveHistory(nodeId, botId, ctx.authEpoch.botGrant));
        const computerCtx =
          ctx.negotiatedCaps.includes(BOT_CAP_COMPUTER) && ctx.computer?.enabled === true
            ? ctx.computer
            : null;
        const supportsThreads = ctx.negotiatedCaps.includes(BOT_CAP_THREADS);
        const preferredThreadId =
          supportsThreads && a.activeThreadId && !dropPreview
            ? a.activeThreadId
            : supportsThreads ? (ctx.threadsSummary?.activeThreadId ?? ctx.threadId) : ctx.threadId;
        const resolvedThreadId = isBotCoordTopicId(preferredThreadId) ? ctx.threadId : preferredThreadId;
        const baseSupported = supportsBotTasks(ctx);
        const tasksSupported = supportsBotTasksView(ctx);
        const tasksExecuteSupported = supportsBotTasksExecute(ctx);
        const nextTaskScopeKey = botTaskScopeKey(ctx, resolvedThreadId);
        const nextTaskDegradedReason = deriveTaskDegradedReason({
          context: ctx,
          connectionState: "connected",
          offlineReadOnly: false,
        });
        const preserveTasks = tasksSupported
          && !dropPreview
          && a.connectionState !== "revoked"
          && a.revokedReason === null
          && a.tasks.scopeKey !== null
          && a.tasks.scopeKey === nextTaskScopeKey;
        const nextCacheScope = tasksSupported ? this.buildTaskCacheScope(ctx, resolvedThreadId) : null;
        this.cachedTaskScope = nextCacheScope;
        const cachedScopeSnap = tasksSupported && !dropPreview && nextCacheScope
          ? this.options.taskCache?.getScopeSnapshot(nextCacheScope) ?? null
          : null;
        const nextDrafts = preserveTasks
          ? (Object.keys(a.tasks.localDrafts).length > 0 ? a.tasks.localDrafts : (cachedScopeSnap?.drafts ?? {}))
          : (cachedScopeSnap?.drafts ?? {});
        const nextTasks: BotTasksSessionState = preserveTasks
          ? {
              ...a.tasks,
              supported: tasksSupported,
              baseSupported,
              executeSupported: tasksExecuteSupported,
              degradedReason: nextTaskDegradedReason,
              scopeKey: nextTaskScopeKey,
              loading: false,
              loadingMore: false,
              error: null,
              localDrafts: nextDrafts,
              queue: supportsBotTaskQueue(ctx) ? a.tasks.queue : null,
              detail: a.tasks.detail
                ? {
                    ...a.tasks.detail,
                    loading: false,
                    reconciling: false,
                    evidence: a.tasks.detail.evidence ? { ...a.tasks.detail.evidence, loading: false } : null,
                    // The event stream is filtered by queue capability. Restart its cursor when the filter changes.
                    events: a.tasks.detail.events && supportsBotTaskQueue(a.context) === supportsBotTaskQueue(ctx)
                      ? { ...a.tasks.detail.events, loading: false } : null,
                  }
                : null,
            }
          : createEmptyBotTasksState({
              supported: tasksSupported,
              baseSupported,
              executeSupported: tasksExecuteSupported,
              degradedReason: nextTaskDegradedReason,
              scopeKey: nextTaskScopeKey,
              localDrafts: nextDrafts,
            });
        return {
          ...a,
          connectionState: "connected",
          connectionSerial: this.connectionSerial,
          dshAccess: null,
          connectorRequest: null,
          offlineReadOnly: false,
          offlineSavedAt: null,
          context: ctx,
          activeThreadId: resolvedThreadId,
          ...(supportsThreads && !dropPreview ? {} : { threads: [], threadsLoading: false, threadsError: null }),
          ...(dropPreview || (a.activeThreadId && a.activeThreadId !== resolvedThreadId) ? {
            messages: [], hasMoreHistory: false, historyCursor: null, historyLoaded: false,
            streaming: null, inFlightRequest: null, turnRecovery: null, completedTurnId: null, deliverables: [], computerTurnRecords: [],
            undoneMemoryEventIds: [], schedules: [], schedulesLoading: false, schedulesError: null,
          } : {}),
          selectedModel: ctx.selectedModel,
          modelCatalog: [...ctx.modelCatalog],
          ...contextReasoning(ctx),
          imageModels: chatFeatures?.imageModels ?? [],
          attachmentMimeTypes: chatFeatures?.attachmentMimeTypes,
          pendingConfirmations: this.approvalSnapshot(ctx.pendingConfirmations),
          tasks: nextTasks,
          computer: computerCtx,
          computerStateMode: computerCtx?.controlMode ?? null,
          computerStateReason: null,
          computerProfile: null,
          lastError: null,
          revokedReason: null,
        };
      });
      // A preserved queue view is an earlier reading: offer only 复核 / refresh until it is re-read.
      this.taskQueue.markStale();

      const scope = this.activeCacheScope();
      const key = this.privateDraftOwner();
      const rows = key ? await this.options.cache.requests.list(key).catch(() => null) : null;
      if (!isStillTarget() || this.connection !== conn) return;
      if (!rows) this.updateActive(a => ({ ...a, lastError: "无法读取待核实记录，请检查本机存储" }));
      const pending = rows?.find(row => row.namespace === "turn" && !row.continued) ?? (scope ? this.options.cache.getPendingTurn(scope) : null);
      if (hasTurnStatus(ctx)) {
        for (const row of rows ?? []) {
          if (row.namespace !== "turn" || !row.continued) continue;
          const { threadId, requestId } = row;
          void conn.rpc("bot/turn/status", { threadId, requestId }).then(raw => {
            if (!this.isCurrentAuthorizedConnection(conn)) return;
            const result = parseBotTurnStatusResponse(raw);
            if (result?.requestId === requestId && result.status !== "unknown" && result.status !== "running") this.clearPendingTurn(requestId);
          }).catch(() => {});
        }
      }
      if (pending) {
        this.updateActive(a => a.inFlightRequest ? a : {
          ...a,
          inFlightRequest: { requestId: pending.requestId, createdAt: pending.createdAt,
            ...("threadId" in pending && typeof pending.threadId === "string" && { threadId: pending.threadId }), outcome: "unknown" },
        });
      }

      // 4. Hydrate history & subscribe to active turn (with `afterSeq` on reconnect!).
      await this.hydrateAfterConnect(conn, dirEntry, isStillTarget);
    } catch (error) {
      if (!isStillTarget() || (connected && this.connection !== connected)) return;
      if (connected) this.teardownConnection("setup-failed");
      this.connectAbort = null;
      this.retry = null;
      const code = error instanceof BotError ? error.code : "transport/internal";
      if (code === "permission/denied") {
        this.handleRevoked(nodeId, botId, gen, error instanceof Error && error.message === "device/not-approved"
          ? "registration_revoked" : "grant_revoked");
      } else {
        const message =
          code === "auth/node-key-mismatch"
            ? "节点身份公钥校验失败，已拒绝连接"
            : botErrorMessage(error instanceof Error ? error : undefined, "连接 Bot 失败，请核对原入口和连接状态。");
        this.fallbackToOffline(message, code === "auth/node-key-mismatch");
        if (isStillTarget()) this.connectionFailed(error, attempt, platformGeneration);
      }
    }
  }

  private currentThreadId(conn: BotConnectionHandle): string {
    const active = this.snapshot.active;
    if (conn.context.negotiatedCaps.includes(BOT_CAP_THREADS) && active?.activeThreadId) {
      return active.activeThreadId;
    }
    return conn.context.threadId;
  }

  private async hydrateAfterConnect(
    conn: BotConnectionHandle,
    dirEntry: AppBotDirectoryItem | undefined,
    isStillTarget: () => boolean,
  ): Promise<void> {
    const ctx = conn.context;
    const targetThreadId = this.currentThreadId(conn);

    // Fetch latest persisted history for the active thread
    const clear = this.threadClears.get(targetThreadId);
    try {
      const historyRaw = (await conn.rpc("bot/history", { threadId: targetThreadId, limit: 40, ...historyOrder(ctx) })) as BotHistoryPage;
      if (!isStillTarget() || !this.isCurrentAuthorizedConnection(conn) || clear !== this.threadClears.get(targetThreadId)) return;
      if (historyRaw?.threadId !== targetThreadId) throw new BotError("protocol/bad-frame", "话题历史不匹配");
      this.updateActive(a => {
        if ((a.activeThreadId ?? ctx.threadId) !== targetThreadId) return a;
        return { ...a, ...applyLatestHistory(a, historyRaw, Boolean(historyOrder(ctx))) };
      });
      const active = this.snapshot.active;
      if (active && (active.activeThreadId ?? ctx.threadId) === targetThreadId) {
        this.persistActiveHistory(active.messages, active.hasMoreHistory, dirEntry);
      }
    } catch (error) {
      if (clear !== this.threadClears.get(targetThreadId)) return;
      if (isStillTarget() && this.isCurrentAuthorizedConnection(conn) && error instanceof BotError && error.code === "permission/denied") {
        this.handleThreadHistoryDenied(conn, targetThreadId);
        return;
      }
      /* Other history failures still allow subscribe/retry. */
    }

    if (!isStillTarget() || !this.isCurrentAuthorizedConnection(conn)) return;

    // Resume in-progress turn or catch up missed events after reconnect (`afterSeq`).
    const turnIdToSub = this.trackedByThread.get(ctx.activeTurn?.threadId ?? this.currentThreadId(conn))
      ?? this.snapshot.active?.inFlightRequest?.turnId;
    if (turnIdToSub) await this.resumeTurn(conn, turnIdToSub, dirEntry, isStillTarget);
    if (!isStillTarget() || this.connection !== conn) return;
    const pending = this.snapshot.active?.inFlightRequest;
    if (pending?.outcome === "unknown" && hasTurnStatus(conn.context)) {
      void this.checkTurnStatus(conn, pending);
    }
    // Snapshots cached under an older bot grant epoch are no longer authorized.
    this.options.taskCache?.retireOtherGrants(ctx.nodeId, ctx.botId, ctx.authEpoch.botGrant);
    // Load threads, schedules & read-only managed tasks best-effort
    if (ctx.negotiatedCaps.includes(BOT_CAP_THREADS)) {
      void this.refreshThreads();
    }
    void this.refreshSchedules();
    if (supportsBotTasksView(ctx) && this.currentThreadId(conn) === targetThreadId) {
      // On connect/reconnect: force all phone-local drafts to require explicit re-verification;
      // perform strictly read-only refreshTasks (+ refreshTaskDetail if open) with ZERO send/status/auto-submit!
      const cacheScope = this.buildTaskCacheScope(ctx, targetThreadId);
      const reverifyNotice = "重连后需先核验原任务状态，未自动发送";
      if (cacheScope) {
        this.cachedTaskScope = cacheScope;
        this.options.taskCache?.markDraftsReverifyRequired(cacheScope, reverifyNotice);
      }
      this.updateActive(a => {
        const draftEntries = Object.entries(a.tasks.localDrafts);
        if (draftEntries.length === 0) return a;
        const nextDrafts: Record<string, BotTaskLocalDraft> = {};
        for (const [taskId, draft] of draftEntries) {
          nextDrafts[taskId] = {
            ...draft,
            status: "reverify_required",
            statusDetail: reverifyNotice,
          };
        }
        return {
          ...a,
          tasks: {
            ...a.tasks,
            localDrafts: nextDrafts,
          },
        };
      });
      const openTaskId = this.snapshot.active?.tasks.selectedTaskId ?? null;
      void this.refreshTasks();
      if (openTaskId) {
        void this.refreshTaskDetail(openTaskId);
      }
    }
  }

  private liveBodyChange(turnId: string, seq: number): boolean {
    const replay = this.turnReplay;
    if (replay?.turnId !== turnId) return true;
    if (replay.throughSeq !== null) return seq > replay.throughSeq;
    // Pushes may arrive before subscribe resolves. Keep sequence numbers only.
    replay.pendingBodySeqs.push(seq);
    return false;
  }

  private async resumeTurn(
    conn: BotConnectionHandle,
    turnIdToSub: string,
    dirEntry: AppBotDirectoryItem | undefined,
    isStillTarget: () => boolean,
  ): Promise<void> {
    const ctx = conn.context;
    const progress = this.turnProgress.get(turnIdToSub);
    const pendingRequest = this.snapshot.active?.inFlightRequest;
    const targetThreadId = progress?.threadId ?? (pendingRequest?.turnId === turnIdToSub ? pendingRequest.threadId : undefined) ?? this.currentThreadId(conn);
    const clear = this.threadClears.get(targetThreadId);
    const afterSeq = progress?.seq ?? 0;
    const before = this.snapshot.active?.pendingConfirmations ?? [];
    const replay: BotTurnReplay = { turnId: turnIdToSub, throughSeq: null, pendingCompletion: null, pendingBodySeqs: [], approvals: new Map() };
    this.turnReplay = replay;
    try {
      const sub = (await conn.rpc("bot/turn/subscribe", {
        threadId: targetThreadId,
        turnId: turnIdToSub,
        afterSeq,
      })) as {
        active?: boolean;
        gap?: boolean;
        lastSeq?: number;
        activeTurn?: BotContextV1["activeTurn"];
        pendingConfirmations?: readonly BotPendingConfirmation[];
      };
      if (!isStillTarget() || this.turnReplay !== replay || !this.isCurrentAuthorizedConnection(conn) || clear !== this.threadClears.get(targetThreadId)) return;
      // The response's lastSeq covers the buffered frames sent through the push channel.
      const through = sub.lastSeq ?? Number.POSITIVE_INFINITY;
      replay.throughSeq = through;
      const live = replay.pendingBodySeqs.filter(seq => seq > through).length;
      replay.pendingBodySeqs.length = 0;
      if (live && this.connection === conn && this.currentThreadId(conn) === targetThreadId) {
        this.updateActive(a => ({ ...a, replyBodyRevision: (a.replyBodyRevision ?? 0) + live }));
        if (!isStillTarget() || this.turnReplay !== replay) return;
      }
      const pending = replay.pendingCompletion;
      replay.pendingCompletion = null;
      if (pending && pending.seq > replay.throughSeq) {
        this.updateActive(a => a.completedTurnId === pending.previousCompletedTurnId
          ? { ...a, completedTurnId: replay.turnId }
          : a);
      }
      if (!isStillTarget() || this.connection !== conn) return;
      this.applyReplayApprovals(replay, before, sub.pendingConfirmations, sub.lastSeq);
      if (sub.gap || !sub.active) {
        // Reload history snapshot to ensure zero missing turns if buffer wrapped or turn completed while offline.
        const refreshed = (await conn.rpc("bot/history", { threadId: targetThreadId, limit: 40, ...historyOrder(ctx) })) as BotHistoryPage;
        if (!isStillTarget() || this.turnReplay !== replay || !this.isCurrentAuthorizedConnection(conn)
          || clear !== this.threadClears.get(targetThreadId) || refreshed?.threadId !== targetThreadId) return;
        this.updateActive(a => {
          if ((a.activeThreadId ?? ctx.threadId) !== targetThreadId || (a.streaming && a.streaming.turnId !== turnIdToSub)) return a;
          return {
            ...a,
            ...applyLatestHistory(a, refreshed, Boolean(historyOrder(ctx))),
            ...(sub.active ? {} : { streaming: null }),
          };
        });
        const active = this.snapshot.active;
        if (active && (active.activeThreadId ?? ctx.threadId) === targetThreadId) {
          this.persistActiveHistory(active.messages, active.hasMoreHistory, dirEntry);
        }
      }
    } catch (error) {
      /* Subscribe failure is non-fatal; history is already synced. */
      replay.throughSeq ??= Number.POSITIVE_INFINITY;
      replay.pendingBodySeqs.length = 0;
      if (isStillTarget() && this.turnReplay === replay && this.isCurrentAuthorizedConnection(conn)) {
        if (error instanceof BotError && error.code === "permission/denied") return this.handleThreadHistoryDenied(conn, targetThreadId);
        this.applyReplayApprovals(replay, before);
      }
    }
  }

  private fallbackToOffline(message: string, securityReject: boolean): void {
    this.bumpAllTaskEpochs();
    if (securityReject) {
      this.cachedTaskScope = null;
    }
    this.updateActive(a => {
      const dirEntry = this.snapshot.bots.find(b => b.nodeId === a.nodeId && b.bot.botId === a.botId);
      const cachedEntry = this.snapshot.cachedBots.find(b => b.nodeId === a.nodeId && b.botId === a.botId);
      const expectedGrantEpoch = a.context?.authEpoch.botGrant ?? dirEntry?.grantEpoch ?? cachedEntry?.grantEpoch;
      const hydratedTasks = !securityReject && a.tasks.items.length === 0
        ? (this.hydrateTasksFromCache(a.nodeId, a.botId, expectedGrantEpoch, a.activeThreadId ?? undefined)
            ?? this.hydrateTasksFromCache(a.nodeId, a.botId, expectedGrantEpoch))
        : null;
      const nextTasks = securityReject
        ? createEmptyBotTasksState({ degradedReason: "no_permission" })
        : hydratedTasks ?? this.offlineTasksState(a.tasks);
      const hasCached = !securityReject && (a.messages.length > 0 || nextTasks.items.length > 0);
      return {
        ...a,
        connectionState: securityReject ? "error" : hasCached ? "offline" : "error",
        offlineReadOnly: hasCached,
        offlineSavedAt: a.offlineSavedAt ?? hydratedTasks?.syncedAt ?? null,
        tasks: nextTasks,
        lastError: message,
      };
    });
  }

  private handleSocketClosed(
    nodeId: string,
    botId: string,
    gen: number,
    conn: BotConnectionHandle,
    info: { code: number; reason: string; revoked?: unknown; error?: BotError },
    attempt: number,
  ): void {
    if (this.connection !== conn) return;
    this.connection = null;
    if (gen !== this.sessionGeneration) return;
    const active = this.snapshot.active;
    if (!active || active.nodeId !== nodeId || active.botId !== botId) return;
    if (active.connectionState === "revoked") return;

    // RED LINE: if a turn send was dispatched and socket dropped before terminal, mark as `unknown`
    // and NEVER auto-replay!
    const nextInFlight: BotInFlightTurnRequest | null =
      active.inFlightRequest && active.inFlightRequest.outcome !== "unknown"
        ? {
            ...active.inFlightRequest,
            outcome: "unknown",
          }
        : active.inFlightRequest;

    this.bumpAllTaskEpochs();
    this.stopComputerStreamsBestEffort();
    this.connectionFailed(info.error, attempt, conn.generation);
    this.updateActive(a => {
      const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);
      const cachedEntry = this.snapshot.cachedBots.find(b => b.nodeId === nodeId && b.botId === botId);
      const expectedGrantEpoch = a.context?.authEpoch.botGrant ?? dirEntry?.grantEpoch ?? cachedEntry?.grantEpoch;
      const hydratedTasks = a.tasks.items.length === 0
        ? (this.hydrateTasksFromCache(nodeId, botId, expectedGrantEpoch, a.activeThreadId ?? undefined)
            ?? this.hydrateTasksFromCache(nodeId, botId, expectedGrantEpoch))
        : null;
      const nextTasks = hydratedTasks ?? this.offlineTasksState(a.tasks);
      return {
        ...a,
        connectionState: "offline",
        offlineReadOnly: a.messages.length > 0 || nextTasks.items.length > 0,
        offlineSavedAt: a.offlineSavedAt ?? hydratedTasks?.syncedAt ?? nextTasks.syncedAt ?? null,
        loadingHistory: false,
        pendingConfirmations: [],
        dshAccess: null,
        connectorRequest: null,
        loadingModelOptions: false,
        modelOptionsError: null,
        savingModel: false,
        tasks: nextTasks,
        computer: null,
        computerStateMode: null,
        computerStateReason: null,
        computerProfile: null,
        computerTurnRecords: a.computerTurnRecords.map(r => (r.live ? { ...r, live: false } : r)),
        inFlightRequest: nextInFlight,
        turnRecovery: nextInFlight && a.turnRecovery?.status === "checking" ? null : a.turnRecovery,
        lastError: botErrorMessage(info.error, "与 Bot 节点的连接已断开"),
      };
    });
  }

  private handleRevoked(nodeId: string, botId: string, gen: number, reason: BotAccessRevokedReason): void {
    if (gen !== this.sessionGeneration) return;
    emitBotConnectionEvent(this.options.onConnectionEvent, { kind: "closed", reason: "auth" });
    this.spacesReconnectRun++;
    this.bumpAllTaskEpochs();
    this.stopComputerStreamsBestEffort();
    this.options.cache.retireBot(nodeId, botId, false);
    this.options.taskCache?.retireBot(nodeId, botId);
    if (this.snapshot.active?.nodeId === nodeId && this.snapshot.active?.botId === botId) {
      this.cachedTaskScope = null;
    }
    this.groups.retireAnchor(nodeId, botId, reason);
    this.spaces.reset();
    this.knowledge.reset();
    this.deliverableCache.clear();
    this.sentAttachmentThumbnails.clear();
    this.threadStates.clear();
    this.resetTurnProgress();
    this.computerActiveTurnId = null;
    const remainingBots = this.snapshot.bots.filter(b => !(b.nodeId === nodeId && b.bot.botId === botId));
    const active = this.snapshot.active;
    const nextActive =
      active && active.nodeId === nodeId && active.botId === botId
        ? {
            ...active,
            connectionState: "revoked" as const,
            offlineReadOnly: false,
            loadingModelOptions: false,
            modelOptionsError: null,
            savingModel: false,
            activeThreadId: null,
            threads: [],
            threadsLoading: false,
            threadsError: null,
            undoneMemoryEventIds: [],
            messages: [],
            streaming: null,
            inFlightRequest: null,
            turnRecovery: null,
            pendingConfirmations: [],
            tasks: createEmptyBotTasksState({ degradedReason: "revoked" }),
            deliverables: [],
            computer: null,
            computerStateMode: null,
            computerStateReason: null,
            computerProfile: null,
            computerTurnRecords: [],
            revokedReason: reason,
            lastError: BOT_ACCESS_LOST,
          }
        : active;
    const nextPreviews = { ...(this.snapshot.recentPreviews ?? {}) };
    delete nextPreviews[botPrefKey(nodeId, botId)];
    this.publish({
      ...this.snapshot,
      bots: remainingBots,
      cachedBots: this.options.cache.getSnapshot().bots,
      recentPreviews: nextPreviews,
      active: nextActive,
    });
    try {
      this.options.onBotRevoked?.({ nodeId, botId, reason });
    } catch { /* observer */ }
  }

  private resetTurnProgress(): void {
    this.trackedByThread.clear();
    this.turnProgress.clear();
    this.threadClears.clear();
  }

  private progressFor(turnId: string): BotTurnProgress {
    let progress = this.turnProgress.get(turnId);
    if (!progress) {
      progress = { seq: 0 };
      this.turnProgress.set(turnId, progress);
    }
    return progress;
  }

  private trackTurn(threadId: string, turnId: string): void {
    const previous = this.trackedByThread.get(threadId);
    if (previous === turnId) return;
    // A handshake can identify a turn before any of its buffered frames reach us (seq = 0).
    if (previous) this.progressFor(previous).superseded = true;
    this.progressFor(turnId).superseded = false;
    this.trackedByThread.set(threadId, turnId);
  }

  isApprovalInThread(turnId: string, threadId: string): boolean {
    return this.turnProgress.get(turnId)?.threadId === threadId;
  }

  private retireApproval(turnId: string, confirmId: string): void {
    const progress = this.progressFor(turnId);
    (progress.closed ??= new Set()).add(confirmId);
    if (progress.replacingConfirmId === confirmId) progress.replacingConfirmId = undefined;
  }

  private approvalSnapshot(snapshot: readonly BotPendingConfirmation[], live: readonly BotConfirmationEntry[] = []): BotConfirmationEntry[] {
    const cards = new Map<string, BotConfirmationEntry>();
    for (const confirmation of snapshot) {
      const progress = this.turnProgress.get(confirmation.turnId);
      if (progress?.terminal === "final" || progress?.closed?.has(confirmation.confirmId)) continue;
      cards.set(confirmation.confirmId, { confirmation, submitting: false,
        ...(progress?.replacingConfirmId && isBotRouteApproval(confirmation.toolName) && { routeChanged: true }) });
    }
    for (const entry of live) cards.set(entry.confirmation.confirmId, entry);
    return [...cards.values()];
  }

  private applyReplayApprovals(replay: BotTurnReplay, before: readonly BotConfirmationEntry[], snapshot?: readonly BotPendingConfirmation[], lastSeq?: number): void {
    if (!snapshot && !replay.approvals.size) return;
    // The response and replay can arrive in one socket read, before the RPC continuation runs.
    const progress = this.progressFor(replay.turnId);
    if (snapshot && lastSeq !== undefined) progress.approvalsThrough = Math.max(progress.approvalsThrough ?? 0, lastSeq);
    const pending = [...(snapshot ?? [])];
    for (const { seq, confirmation } of replay.approvals.values()) {
      if (seq > (progress.approvalsThrough ?? 0)) pending.push(confirmation);
    }
    replay.approvals.clear();
    // The snapshot covers all visible turns. Preserve cards pushed while the RPC was in flight.
    this.updateActive(a => ({ ...a, pendingConfirmations: this.approvalSnapshot(pending,
      snapshot ? a.pendingConfirmations.filter(entry => !before.includes(entry)) : a.pendingConfirmations) }));
  }

  private handlePushFrame(nodeId: string, botId: string, gen: number, frame: BotPushFrame): void {
    if (gen !== this.sessionGeneration) return;
    const active = this.snapshot.active;
    if (!active || active.nodeId !== nodeId || active.botId !== botId) return;

    if (frame.t === "bot/coord/changed") {
      const reset = frame.revision === 0 && frame.lastSeq === 0;
      if (reset && frame.goalId !== BOT_COORD_TOPICS_CHANGED) {
        this.retireReadResults();
        this.closeToolTrace?.();
        this.work.revokeLocal();
      }
      if (reset && frame.goalId === BOT_COORD_TOPICS_RESET && active.context?.coordTopics
        && active.context.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS)) {
        this.coord.changed(frame);
        void this.recheckCoordTopics(active.context);
      } else if (((reset && frame.goalId === BOT_COORD_TOPICS_CHANGED) || this.coord.changed(frame)) && this.supportsCoordTopics()) {
        if (reset && frame.goalId !== BOT_COORD_TOPICS_CHANGED) this.clearCoordTopics();
        const target = this.coordCenter.refreshTarget();
        if (target) void this.openCoord(target, true);
        void this.refreshThreads({ topicsOnly: true });
      }
      return;
    }
    if (frame.t === 'bot/gitlab/project-changed') {
      this.retireReadResults();
      this.closeToolTrace?.();
      return;
    }
    if (frame.t === "bot/connector/changed") {
      const ctx = active.context;
      if (!ctx || !this.isCurrentConnectorAccess(ctx)) return;
      const slotId = `${ctx.accountId}:${ctx.nodeId}:${frame.target.app}:${frame.target.instance}`;
      const prev = this.connectorSlotRevisions.get(slotId) ?? 0;
      if (frame.revision <= prev) return;
      this.connectorSlotRevisions.set(slotId, frame.revision);
      this.retireReadResults();
      this.closeToolTrace?.();
      if (supportsBotPrivateRecords(ctx) && this.connection && this.isCurrentAuthorizedConnection(this.connection)) {
        void this.refreshPrivateRecords();
      }
      for (const listener of this.connectorChangedListeners) {
        try { listener(frame); } catch { /* observer */ }
      }
      return;
    }
    if ("threadId" in frame && isBotCoordTopicId(frame.threadId)) return;
    if (frame.t === "bot/private/changed") {
      if (!supportsBotPrivateRecords(active.context) || !this.connection || !this.isCurrentAuthorizedConnection(this.connection)) return;
      if (active.autoReview && frame.threadId === this.currentThreadId(this.connection)
        && (frame.kind === "card" || frame.kind === "operation")) {
        if (active.autoReview.phase === "ready") {
          if (frame.kind === "card" || active.autoReview.trust) void this.refreshReviewTrust();
        } else ++this.reviewTrustRequest;
      }
      if (frame.kind === "card" && supportsBotPrivateApproval(active.context) && frame.pushEventId
        && frame.pushEventId === this.buildBotNotificationEventId(nodeId, botId, "bot/confirm-request", frame.threadId, frame.id)) {
        const common = { eventId: frame.pushEventId, nodeId, botId, threadId: frame.threadId, kind: "bot/confirm-request" as const,
          confirmId: frame.id, occurredAt: this.now() };
        if (frame.expiresAt) this.safeEmitNotificationSignal({ ...common, action: "signal", privateApproval: true, urgent: true, expiresAt: frame.expiresAt });
        else this.safeEmitNotificationSignal({ ...common, action: "revoke" });
      }
      if (frame.threadId === this.currentThreadId(this.connection) && (frame.kind === "card" || frame.kind === "task" || frame.kind === "preview" || active.streaming === null)) {
        if (frame.kind === "action") {
          if (frame.id === "retire") this.closeToolTrace?.();
          if (!this.replyActions.get().some(item => item.setRevision === frame.revision)) return;
          this.replyActions.clear();
        }
        if (frame.kind === "preview") {
          void this.privateDispatch.openFromActionResult({
            originRef: frame.originRef,
            originRevision: frame.revision,
            previewId: frame.id,
          });
          return;
        }
        if (frame.kind === "task") {
          const prev = this.privateDispatch.getSnapshot().tasks;
          const match = Object.values(prev).find(t => t.attemptId === frame.id);
          // Only re-inspect when the pushed revision is strictly newer (breaks changed -> inspect loops).
          if (!match || frame.revision > match.revision) {
            if (match) void this.privateDispatch.inspectTask(match.dispatchId, match.attemptId, { silent: true });
            else void this.refreshPrivateRecords();
          }
          return;
        }
        void this.refreshPrivateRecords();
      }
      return;
    }
    if ((frame.t === "bot/turn/started" || frame.t === "bot/turn/terminal") && this.threadClears.get(frame.threadId)?.requests.has(frame.requestId)) {
      this.progressFor(frame.turnId).terminal = "final";
      return;
    }
    if (frame.t === "bot/turn/terminal" && frame.threadId === (active.activeThreadId ?? active.context?.threadId)) void this.coord.refresh();
    // A definitive terminal seals its turn. An unknown outcome can still be reconciled by newer events.
    if (frame.t === "bot/turn/started" || frame.t === "bot/turn/delta" || frame.t === "bot/tool/progress" ||
      frame.t === "bot/turn/terminal" || frame.t === "bot/confirm/request" || frame.t === "bot/confirm/closed") {
      const { turnId, threadId, seq } = frame;
      if ("requestId" in frame && active.inFlightRequest?.requestId === frame.requestId && active.inFlightRequest.threadId
        && active.inFlightRequest.threadId !== threadId) return;
      if (frame.t === "bot/confirm/request" && frame.confirmation.turnId !== turnId) return;
      const progress = this.progressFor(turnId);
      if (progress.threadId && progress.threadId !== threadId) return;
      progress.threadId = threadId;
      const tracked = this.trackedByThread.get(threadId);
      if (frame.t === "bot/confirm/closed") {
        // Legacy closes have no sequence. Even a late close can settle its own outstanding card.
        this.retireApproval(turnId, frame.confirmId);
        if (seq !== undefined && !progress.terminal) progress.seq = Math.max(progress.seq, seq);
      } else {
        if (progress.terminal === "final" || frame.seq <= progress.seq) return;
        // A late result or approval can settle its own turn, but cannot displace a newer stream.
        const stream = frame.t !== "bot/turn/terminal" && frame.t !== "bot/confirm/request";
        if (stream && progress.superseded) return;
        if (!progress.superseded && (!tracked || stream || this.turnProgress.get(tracked)?.terminal === "final")) {
          this.trackTurn(threadId, turnId);
        }
        progress.seq = frame.seq;
        if (frame.t === "bot/confirm/request" && (frame.seq <= (progress.approvalsThrough ?? 0) ||
          progress.closed?.has(frame.confirmation.confirmId))) return;
      }
    }

    switch (frame.t) {
      case "bot/turn/started": {
        if (supportsBotSpaces(active.context)) {
          this.spaces.onTurnStarted(frame);
          this.recordCachedThreadSpace(frame.threadId, frame.turnId);
        }
        this.updateActive(a => {
          const currentThread = a.activeThreadId ?? a.context?.threadId;
          if (currentThread && frame.threadId !== currentThread) {
            return {
              ...a,
              inFlightRequest: a.inFlightRequest?.threadId === frame.threadId && a.inFlightRequest.requestId === frame.requestId
                ? { ...a.inFlightRequest, outcome: "dispatched", turnId: frame.turnId }
                : a.inFlightRequest,
            };
          }
          const sameTurn = a.streaming?.turnId === frame.turnId;
          return {
            ...a,
            streaming: {
              turnId: frame.turnId,
              requestId: frame.requestId,
              threadId: frame.threadId,
              model: frame.model,
              startedAt: frame.startedAt,
              lastSeq: Math.max(sameTurn ? a.streaming!.lastSeq : 0, frame.seq),
              text: sameTurn ? a.streaming!.text : "",
              thinking: sameTurn && a.streaming!.thinking,
              tools: sameTurn ? a.streaming!.tools : [],
            },
            turnRecovery: a.inFlightRequest?.threadId === frame.threadId && a.inFlightRequest.requestId === frame.requestId && a.inFlightRequest.outcome === "unknown"
              ? { request: { ...a.inFlightRequest, turnId: frame.turnId }, status: "running" }
              : a.turnRecovery,
            inFlightRequest: a.inFlightRequest?.threadId === frame.threadId && a.inFlightRequest.requestId === frame.requestId
              ? { ...a.inFlightRequest, outcome: "dispatched", turnId: frame.turnId }
              : a.inFlightRequest,
          };
        });
        return;
      }

      case "bot/turn/delta": {
        this.updateActive(a => {
          const currentThread = a.activeThreadId ?? a.context?.threadId;
          if (currentThread && frame.threadId !== currentThread) return a;
          const current = a.streaming;
          const base: BotStreamingTurn =
            current && current.turnId === frame.turnId
              ? current
              : {
                  turnId: frame.turnId,
                  requestId: a.inFlightRequest?.requestId ?? frame.turnId,
                  threadId: frame.threadId,
                  model: a.selectedModel ?? a.modelCatalog[0] ?? "",
                  startedAt: frame.at,
                  lastSeq: 0,
                  text: "",
                  thinking: false,
                  tools: [],
                };
          const live = frame.kind === "text" && frame.delta.trim() && this.liveBodyChange(frame.turnId, frame.seq);
          return {
            ...a,
            ...(live && { replyBodyRevision: (a.replyBodyRevision ?? 0) + 1 }),
            streaming: {
              ...base,
              lastSeq: frame.seq,
              text: frame.kind === "text" ? base.text + frame.delta : base.text,
              thinking: frame.kind === "reasoning" ? base.thinking || !!frame.delta.trim() : base.thinking && !frame.delta.trim(),
            },
          };
        });
        return;
      }

      case "bot/tool/progress": {
        // Older nodes may replay discovery as a successful call. Keep the sequence watermark only.
        if (isBotInternalTool(frame.toolName)) return;
        if (PRIVATE_CHAT_V2 && frame.threadId === (active.activeThreadId ?? active.context?.threadId)) {
          this.privateSteps.progress(frame, active.privateCards);
          // The computer preview and the execution-target picker also consume these legacy signals.
          if (active.streaming?.turnId === frame.turnId) {
            if (!frame.toolName.startsWith("bot_computer_") && frame.toolName !== "bot_resolve_execution_target") return;
            if (active.streaming.tools.some(t => t.toolCallId === frame.toolCallId && t.phase === frame.phase)) return;
          }
        }
        this.updateActive(a => {
          const currentThread = a.activeThreadId ?? a.context?.threadId;
          if (currentThread && frame.threadId !== currentThread) return a;
          const current = a.streaming;
          const base: BotStreamingTurn =
            current && current.turnId === frame.turnId
              ? current
              : {
                  turnId: frame.turnId,
                  requestId: a.inFlightRequest?.requestId ?? frame.turnId,
                  threadId: frame.threadId,
                  model: a.selectedModel ?? "",
                  startedAt: frame.at,
                  lastSeq: 0,
                  text: "",
                  thinking: false,
                  tools: [],
                };
          const idx = base.tools.findIndex(t => t.toolCallId === frame.toolCallId);
          const existing = idx >= 0 ? base.tools[idx] : undefined;
          const resolvedSummary = !PRIVATE_CHAT_V2 || frame.toolName.startsWith("bot_computer_")
            ? frame.summary ?? existing?.summary : undefined;
          const resolvedDeliverableIds = frame.deliverableIds !== undefined ? frame.deliverableIds : existing?.deliverableIds;
          const activity: BotToolActivity = {
            toolCallId: frame.toolCallId,
            toolName: frame.toolName,
            phase: frame.phase,
            ...(resolvedSummary !== undefined ? { summary: resolvedSummary } : {}),
            ...(resolvedDeliverableIds !== undefined ? { deliverableIds: resolvedDeliverableIds } : {}),
            at: frame.at,
          };
          const tools = idx >= 0
            ? base.tools.map((t, i) => (i === idx ? activity : t))
            : [...base.tools, activity];
          return {
            ...a,
            streaming: { ...base, lastSeq: frame.seq, tools },
          };
        });
        if (frame.toolName === "bot_resolve_execution_target" && frame.phase === "progress"
          && this.snapshot.active?.streaming?.turnId === frame.turnId) void this.refreshRoutes();
        return;
      }

      case "bot/confirm/request": {
        const replay = this.turnReplay;
        if (replay?.turnId === frame.turnId && replay.throughSeq === null) {
          replay.approvals.set(frame.confirmation.confirmId, { seq: frame.seq, confirmation: frame.confirmation });
          return;
        }
        const alreadyPending = active.pendingConfirmations.some(
          c => c.confirmation.confirmId === frame.confirmation.confirmId,
        );
        this.updateActive(a => {
          if (a.pendingConfirmations.some(c => c.confirmation.confirmId === frame.confirmation.confirmId)) {
            return a;
          }
          return {
            ...a,
            pendingConfirmations: [
              ...a.pendingConfirmations,
              { confirmation: frame.confirmation, submitting: false,
                ...(this.progressFor(frame.turnId).replacingConfirmId && isBotRouteApproval(frame.confirmation.toolName) && { routeChanged: true }) },
            ],
          };
        });
        if (!alreadyPending) {
          this.safeEmitNotificationSignal({
            action: "signal",
            eventId: this.buildBotNotificationEventId(
              nodeId,
              botId,
              "bot/confirm-request",
              frame.threadId,
              frame.confirmation.confirmId,
            ),
            nodeId,
            botId,
            threadId: frame.threadId,
            kind: "bot/confirm-request",
            confirmId: frame.confirmation.confirmId,
            urgent: true,
            occurredAt: frame.confirmation.createdAt,
            expiresAt: frame.confirmation.expiresAt,
          });
        }
        return;
      }

      case "bot/confirm/closed": {
        this.updateActive(a => ({
          ...a,
          pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.turnId !== frame.turnId || c.confirmation.confirmId !== frame.confirmId),
        }));
        this.safeEmitNotificationSignal({
          action: "revoke",
          eventId: this.buildBotNotificationEventId(
            nodeId,
            botId,
            "bot/confirm-request",
            frame.threadId,
            frame.confirmId,
          ),
          nodeId,
          botId,
          threadId: frame.threadId,
          kind: "bot/confirm-request",
          confirmId: frame.confirmId,
          occurredAt: frame.at,
        });
        try {
          this.options.onConfirmClosed?.({ nodeId, botId, confirmId: frame.confirmId });
        } catch { /* observer */ }
        return;
      }

      case "bot/turn/terminal": {
        this.work.terminal(frame.requestId);
        const currentThreadId = active.activeThreadId ?? active.context?.threadId;
        const isCurrentThread = !currentThreadId || frame.threadId === currentThreadId;
        const replayForTurn = this.turnReplay?.turnId === frame.turnId ? this.turnReplay : null;
        const isReplayTerminal =
          replayForTurn !== null && (replayForTurn.throughSeq === null || frame.seq <= replayForTurn.throughSeq);
        if (
          !isReplayTerminal &&
          (frame.status === "completed" || frame.status === "failed" || frame.status === "incomplete")
        ) {
          this.safeEmitNotificationSignal({
            action: "signal",
            eventId: this.buildBotNotificationEventId(
              nodeId,
              botId,
              "bot/turn-ended",
              frame.threadId,
              frame.turnId,
            ),
            nodeId,
            botId,
            threadId: frame.threadId,
            kind: "bot/turn-ended",
            urgent: false,
            occurredAt: frame.finishedAt,
          });
        }
        let completedTurnId = active.completedTurnId;
        const progress = this.progressFor(frame.turnId);
        if (this.turnReplay?.turnId === frame.turnId) this.turnReplay.approvals.clear();
        const wasUnknown = progress.terminal === "unknown";
        progress.terminal = frame.status === "unknown" ? "unknown" : "final";
        if (isCurrentThread) {
          this.privateSteps.finish(frame.turnId, frame.status === "cancelled");
          void this.refreshPrivateRecords();
          if (frame.status === "completed") {
            const replay = this.turnReplay;
            if (replay?.turnId !== frame.turnId || (replay.throughSeq !== null && frame.seq > replay.throughSeq)) {
              completedTurnId = frame.turnId;
            } else if (replay.throughSeq === null) {
              // A push can be delivered in the same batch as the subscribe response.
              replay.pendingCompletion = { seq: frame.seq, previousCompletedTurnId: completedTurnId };
            }
          }
        }
        const pending = active.inFlightRequest?.requestId === frame.requestId && active.inFlightRequest.threadId === frame.threadId
          ? active.inFlightRequest : null;
        const liveRead = this.liveReadRequest === frame.requestId && pending && pending.outcome !== 'unknown'
          && (!pending.turnId || pending.turnId === frame.turnId) && !isReplayTerminal && this.foreground && this.network !== 'offline'
          && !!this.connection && this.isCurrentAuthorizedConnection(this.connection);
        if (this.liveReadRequest === frame.requestId) this.liveReadRequest = undefined;
        if (frame.status !== "unknown" && (pending || PRIVATE_CHAT_V2)) this.clearPendingTurn(frame.requestId, frame.threadId);
        if (!isCurrentThread) {
          this.threadStates.delete(frame.threadId);
          this.updateActive(a => ({
            ...a,
            streaming: a.streaming?.turnId === frame.turnId ? null : a.streaming,
            inFlightRequest: pending
              ? frame.status === "unknown" ? { ...pending, outcome: "unknown", turnId: frame.turnId } : null
              : a.inFlightRequest,
            pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.turnId !== frame.turnId),
          }));
          if (this.connection?.context.negotiatedCaps.includes(BOT_CAP_THREADS)) {
            void this.refreshThreads();
          }
          return;
        }
        let nextMessagesForCache: BotChatMessage[] | null = null;
        this.updateActive(a => {
          const messages = [...a.messages];
          // A resolved request can replace a provisional ID. Only the terminal's own alias proves that link.
          const provisionalIndex = wasUnknown ? messages.findIndex(m => replyTurnId(m) === frame.turnId) : -1;
          const provisional = provisionalIndex >= 0 ? messages.splice(provisionalIndex, 1)[0] : undefined;
          const finishedStreaming = a.streaming?.turnId === frame.turnId ? a.streaming : null;
          const accumulated = finishedStreaming?.text ?? provisional?.text;
          const finalText = frame.text ?? accumulated ?? "";
          const cards = provisional ? { ...provisional, ...frame } : frame;
          const computerTools = finishedStreaming
            ? finishedStreaming.tools.filter(t => t.toolName.toLowerCase().startsWith("bot_computer_"))
            : [];
          const usedComputer =
            a.computer?.enabled === true &&
            (computerTools.length > 0 || this.computerActiveTurnId === frame.turnId);
          if (this.computerActiveTurnId === frame.turnId) {
            this.computerActiveTurnId = null;
          }
          let assistantMsgId: string | null = null;
          let liveBody = false;
          const turnError = frame.status === "failed" ? chatTurnError(frame.error) : undefined;
          if (turnError) {
            const targetIdx = messages.findIndex(m => m.role === "user" && (m.messageId === `local:${frame.requestId}` || m.messageId === `user:${frame.turnId}`));
            if (targetIdx >= 0) {
              messages[targetIdx] = { ...messages[targetIdx]!, turnError };
            }
          }
          if (
            finalText.trim() ||
            cards.deliverables?.length ||
            cards.sources?.length ||
            cards.dshDispatches?.length ||
            cards.memoryEvents?.length ||
            cards.threadSuggestion
          ) {
            assistantMsgId = frame.assistantMessageId ?? provisional?.messageId ?? `turn:${frame.turnId}`;
            const message: BotChatMessage = {
              messageId: assistantMsgId,
              role: "assistant",
              text: dispatchReceiptText({ role: "assistant", messageId: assistantMsgId, text: finalText }),
              createdAt: frame.finishedAt,
              ...(cards.deliverables?.length ? { deliverables: cards.deliverables } : {}),
              ...(cards.sources?.length ? { sources: cards.sources } : {}),
              ...(cards.dshDispatches?.length ? { dshDispatches: cards.dshDispatches } : {}),
              ...(cards.memoryEvents?.length ? { memoryEvents: cards.memoryEvents } : {}),
              ...(!frame.threadSuggestion && provisional?.threadSuggestion ? { threadSuggestion: provisional.threadSuggestion } : {}),
              ...(frame.threadSuggestion ? { threadSuggestion: frame.threadSuggestion } : {}),
            };
            const assistantMsg = assistantMsgId.startsWith('read:') && !liveRead ? recheckBotReply(message) : message;
            replyTurns.set(assistantMsg, frame.turnId);
            const existingIdx = messages.findIndex(m => m.messageId === assistantMsgId);
            const previous = accumulated ?? messages[existingIdx]?.text ?? "";
            liveBody = !!assistantMsg.text.trim() && assistantMsg.text.trim() !== previous.trim()
              && this.liveBodyChange(frame.turnId, frame.seq);
            if (existingIdx >= 0) messages[existingIdx] = assistantMsg;
            else if (provisionalIndex >= 0) messages.splice(provisionalIndex, 0, assistantMsg);
            else messages.push(assistantMsg);
          }
          let nextComputerTurnRecords = a.computerTurnRecords;
          if (provisional && provisional.messageId !== assistantMsgId) {
            nextComputerTurnRecords = a.computerTurnRecords.flatMap(record => record.turnId !== frame.turnId
              ? [record] : assistantMsgId ? [{ ...record, messageId: assistantMsgId }] : []);
          }
          if (usedComputer && assistantMsgId) {
            const lastTool = computerTools.length > 0 ? computerTools[computerTools.length - 1] : null;
            const summary = lastTool?.summary?.trim()
              || (computerTools.length > 0
                ? `本轮已完成 ${computerTools.length} 步 Mac ${isChromeTool(lastTool?.toolName) ? "专属 Chrome" : "桌面"}操作`
                : "本轮已完成 Mac 桌面操作");
            const retired = a.computerTurnRecords
              .filter(r => r.messageId !== assistantMsgId && r.turnId !== frame.turnId)
              .map(r => (r.live ? { ...r, live: false } : r));
            nextComputerTurnRecords = [
              ...retired,
              {
                messageId: assistantMsgId,
                turnId: frame.turnId,
                live: true,
                ...(isChromeTool(lastTool?.toolName) ? { browser: true } : {}),
                summary,
                toolCount: Math.max(1, computerTools.length),
                finishedAt: frame.finishedAt,
              },
            ].slice(-20);
          }
          const knownDeliverableIds = new Set(a.deliverables.map(d => d.deliverableId));
          const mergedDeliverables = [
            ...a.deliverables,
            ...(frame.deliverables ?? []).filter(d => !knownDeliverableIds.has(d.deliverableId)),
          ];
          nextMessagesForCache = messages;

          const nextInFlight: BotInFlightTurnRequest | null = pending
            ? frame.status === "unknown" ? { ...pending, outcome: "unknown", turnId: frame.turnId } : null
            : a.inFlightRequest;
          const recovered = pending && (pending.outcome === "unknown" || a.turnRecovery?.request.requestId === frame.requestId);
          const turnRecovery: BotTurnRecovery | null = recovered
            ? { request: { ...pending, turnId: frame.turnId }, status: frame.status }
            : a.turnRecovery;
          const request = pending?.text && !recovered && frame.status === "completed" && !frame.threadId.startsWith("group:")
            && (!pending.turnId || pending.turnId === frame.turnId) && !this.spaces.threadSpace(frame.threadId)
            && !this.spaces.messageRoute(`local:${frame.requestId}`) ? requestedConnector(pending.text) : null;

          return {
            ...a,
            messages,
            connectorRequest: request && assistantMsgId && a.context
              ? { ...request, messageId: assistantMsgId, threadId: frame.threadId, context: a.context } : null,
            streaming: a.streaming?.turnId === frame.turnId ? null : a.streaming,
            cancellingTurnId: a.cancellingTurnId === frame.turnId ? undefined : a.cancellingTurnId,
            completedTurnId,
            ...(liveBody && { replyBodyRevision: (a.replyBodyRevision ?? 0) + 1 }),
            inFlightRequest: nextInFlight,
            turnRecovery,
            pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.turnId !== frame.turnId),
            deliverables: mergedDeliverables,
            computerTurnRecords: nextComputerTurnRecords,
            lastError: turnError?.message ?? (frame.status === "unknown"
              ? "回合执行结果未知，请检查发送状态"
              : recovered ? null : a.lastError),
          };
        });
        if (nextMessagesForCache) {
          this.syncRecentPreview(nodeId, botId, nextMessagesForCache);
          const dirEntry = this.snapshot.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);
          this.persistActiveHistory(nextMessagesForCache, this.snapshot.active?.hasMoreHistory ?? false, dirEntry);
        }
        if (this.connection?.context.negotiatedCaps.includes(BOT_CAP_THREADS)) {
          void this.refreshThreads();
        }
        return;
      }

      case "bot/computer/state": {
        this.updateActive(a => {
          if (!a.context?.negotiatedCaps.includes(BOT_CAP_COMPUTER) || a.context.computer?.enabled !== true) {
            return a;
          }
          if (
            frame.controlMode === "bot_active" &&
            a.streaming?.turnId &&
            (!frame.activeOwnerBotId || frame.activeOwnerBotId === a.botId)
          ) {
            this.computerActiveTurnId = a.streaming.turnId;
          }
          const nextControlMode = frame.controlMode === "estop" ? "idle" : frame.controlMode;
          return {
            ...a,
            computer: {
              enabled: true,
              daemonOnline: frame.daemonOnline,
              displayReady: frame.displayReady,
              screenLocked: frame.screenLocked,
              tccReady: frame.tccReady,
              execEnabled: frame.execEnabled,
              controlMode: nextControlMode,
              display: frame.display,
              ...(a.computer?.botEnabled !== undefined ? { botEnabled: a.computer.botEnabled } : {}),
              ...(a.computer?.execPolicy !== undefined ? { execPolicy: a.computer.execPolicy } : {}),
              ...(frame.activeOwnerBotId !== undefined ? { activeOwnerBotId: frame.activeOwnerBotId } : {}),
              ...(frame.activeOwnerBotName !== undefined ? { activeOwnerBotName: frame.activeOwnerBotName } : {}),
            },
            computerStateMode: frame.controlMode,
            computerStateReason: frame.reason ?? null,
          };
        });
        return;
      }

      case "bot/access/revoked":
        return; // Handled in onRevoked
    }
  }

  private requestOwner() {
    const scope = this.activeCacheScope();
    const conn = this.connection;
    if (!scope || !conn || !this.isCurrentAuthorizedConnection(conn)
      || Math.min(conn.context.leaseExpiresAt, conn.context.policyExpiresAt) <= this.now()) return null;
    const { nodeId, botId, registrationEpoch, registrationId, botGrantEpoch: grant } = scope;
    const key = this.ownerKeys.get(conn.context) ?? { scope: botCacheScopeKey(scope), login: botCacheOwnerKey(scope) };
    this.ownerKeys.set(conn.context, key);
    return { ...key, nodeId, botId, registrationEpoch, registrationId, grant };
  }

  privateDraftOwner(): string | null {
    return this.requestOwner()?.scope ?? null;
  }

  privateDraftScope(): string | null {
    const owner = this.privateDraftOwner();
    const conn = this.connection;
    if (!owner || !conn) return null;
    const threadId = this.currentThreadId(conn);
    const { threadRoutes, items } = this.spaces.getSnapshot();
    const route = threadRoutes[threadId];
    const target = this.spaces.sendTarget(threadId);
    const revision = items.find(i => i.spaceId === (target ?? route?.spaceId))?.revision;
    if (PRIVATE_CHAT_V2 && ((target || route) && revision === undefined || this.spaces.getSnapshot().error === SPACES_DENIED_TEXT)) return null;
    return JSON.stringify([owner, conn.context.authEpoch.account, conn.context.authEpoch.node, threadId,
      route?.spaceId, route?.contextId, target, revision]);
  }

  private workThread(conn: BotConnectionHandle) {
    const active = this.snapshot.active;
    if (!this.options.workLookup || !active || !this.foreground || !this.isCurrentAuthorizedConnection(conn)
      || this.network === 'offline' || active.revokedReason || active.offlineReadOnly || conn.context.managedSkillSpaceId
      || !acceptsBotWork(conn.offeredCaps ?? [], conn.context)
      || Math.min(conn.context.leaseExpiresAt, conn.context.policyExpiresAt) <= this.now()) return null;
    const threadId = this.currentThreadId(conn);
    if (!isBotWorkThread(threadId) || !isOwnedBotThreadId(threadId, conn.context.botId, conn.context.accountId)
      || this.spaces.threadSpace(threadId) || this.spaces.sendTarget(threadId)
      || this.spaces.getSnapshot().error === SPACES_DENIED_TEXT) return null;
    return threadId;
  }

  private workPage() {
    const conn = this.connection, active = this.snapshot.active;
    if (!conn || !active || !this.owner || !this.registration || !this.isCurrentDshConnection(conn.context)
      || !conn.context.coordView || active.dshAccess?.hosts.size === 0 && !this.work.hasRemote) return null;
    const threadId = this.workThread(conn);
    if (!threadId) return null;
    return { conn, session: this.owner, registration: this.registration, threadId, serial: this.connectionSerial,
      planSelection: (ordinal: number) => this.coord.planSelection(ordinal),
      directory: this.snapshot.directoryStatus === 'ready' && !this.snapshot.directoryError ? this.homeBots() : [] };
  }

  private workRoute(text: string) {
    const { active, bots, cachedBots } = this.snapshot;
    const names = bots.map(b => ({ nodeId: b.nodeId, botId: b.bot.botId, name: b.bot.displayName,
      nodeName: b.nodeDisplayName, grantEpoch: b.grantEpoch }));
    // A cached name may prevent disclosure, but never authorizes a read.
    for (const b of cachedBots) if (!names.some(s => s.nodeId === b.nodeId && s.botId === b.botId)) {
      names.push({ nodeId: b.nodeId, botId: b.botId, name: b.displayName, nodeName: b.nodeDisplayName, grantEpoch: b.grantEpoch });
    }
    return this.work.route(text, names, active ?? { nodeId: '', botId: '' });
  }

  private workFileTask(ref: string) {
    const page = this.workPage();
    if (!page || !this.privateDispatchHandlers.onOpenFile) return;
    const matches = Object.values(this.privateDispatch.getSnapshot().tasks).filter(task =>
      task.source.threadId === page.threadId && !task.source.spaceId && dispatchFiles(task).some(file => file.ref === ref));
    const task = matches.length === 1 && matches[0];
    return task && this.snapshot.active?.dshAccess?.hosts.has(task.target.hostId) ? task : undefined;
  }

  canOpenWorkEntry(state: WorkDisplay, ordinal: number): boolean {
    const view = state.view;
    if (view?.outcome !== 'found' || state !== this.work.getSnapshot()) return false;
    const row = workOrder(view)?.tasks[ordinal - 1], item = view.items[ordinal - 1];
    if (!row?.entryRef || !item) return false;
    if (row.entryRef.startsWith('we_')) {
      const page = this.workPage();
      return !state.source && !!page && supportsWorkEntry(page.conn) && !!parseBotWorkEntryArgs({ schemaVersion: 1,
        threadId: page.threadId, viewRef: view.viewRef, entryRef: row.entryRef });
    }
    if (row.entryRef.startsWith('g_')) return !!state.source || this.supportsCoordTopics();
    return !state.source && workFile(row, item) === 'viewable' && !!this.workFileTask(row.entryRef);
  }

  async openWorkEntry(state: WorkDisplay, ordinal: number, navigate: (nodeId: string, botId: string) => void,
    openWorkbench?: (receipt: BotDshDispatchReceipt, options?: { interactionKey: string }) => void) {
    await this.work.open(state, ordinal, async (target, remote, current) => {
      const { origin, link } = target;
      if (link.kind !== 'goal') return false;
      if (remote) {
        if (this.homeDestination) return false;
        this.homeDestination = target;
        navigate(origin.nodeId, origin.botId);
        return true;
      }
      if (!this.supportsCoordTopics()) return false;
      await this.openCoord({ kind: 'topic', threadId: origin.threadId, goalId: link.goalId, minRevision: link.revision }, false, current);
      return this.coordCenter.getSnapshot()?.detail?.goal.goalId === link.goalId;
    }, async (ref, current) => {
      const task = this.workFileTask(ref);
      if (!task || !current()) return false;
      await this.privateDispatch.resolveFile(task.dispatchId, task.attemptId, ref, current);
      return current();
    }, source => navigate(source.nodeId, source.botId), async (entry, current, planOrdinal) => {
      const page = this.workPage();
      if (!page || !current()) return false;
      const { conn } = page, { context } = conn;
      if (entry.kind === 'workbench' || entry.kind === 'session') {
        if (!openWorkbench) return false;
        const view = await this.dshConnection(context, { action: 'list' });
        const host = view.hosts.find(h => h.hostId === entry.hostId);
        if (!current() || !view.botEnabled || !host || !this.snapshot.active?.dshAccess?.hosts.has(entry.hostId)) return false;
        openWorkbench({ hostId: host.hostId, hostName: host.displayAlias ?? host.displayName,
          sessionId: entry.sessionId, workspaceName: '' }, entry.kind === 'workbench' ? { interactionKey: entry.interactionKey } : undefined);
        return true;
      }
      const { threadId } = entry;
      if (!isBotWorkThread(threadId) || !isOwnedBotThreadId(threadId, context.botId, context.accountId)
        || this.spaces.threadSpace(threadId) || this.spaces.sendTarget(threadId)) return false;
      if (entry.kind === 'preview') {
        if (threadId !== page.threadId || !supportsBotDispatchConfig(context)) return false;
        await this.privateDispatch.openFromActionResult(entry, undefined, { autoOpen: true, expectedRevision: entry.revision, current });
        const { sheet } = this.privateDispatch.getSnapshot();
        return current() && sheet.open && !sheet.busy && !sheet.expired && !sheet.unverifiedOperationId && !sheet.error
          && sheet.preview?.previewId === entry.previewId && sheet.preview.revision === entry.revision;
      }
      if (entry.kind === 'dispatch' && (this.snapshot.active?.privateChecking?.includes(entry.confirmId) || !context.pendingDispatch)) return false;
      if (threadId === page.threadId) return this.coord.openOriginal(entry, current, planOrdinal);
      // Only an explicit tap may leave this conversation. Switching it retires the temporary view immediately.
      if (entry.kind !== 'dispatch' || !acceptsBotWork(conn.offeredCaps ?? [], context, 'visible')) return false;
      const threads = await this.refreshThreads();
      if (!current() || !threads.some(t => t.threadId === threadId && !t.archived) || this.spaces.threadSpace(threadId)
        || this.spaces.sendTarget(threadId)) return false;
      const epoch = this.privateEpoch + 1;
      if (!await this.selectThread(threadId)) return false;
      return this.coord.openOriginal(entry, () => this.privateEpoch === epoch && this.workPage()?.conn === conn
        && this.currentThreadId(conn) === threadId && !this.snapshot.active?.privateChecking?.includes(entry.confirmId));
    });
  }

  /** Send a turn message. Never auto-replays a previous `unknown` turn. */
  async sendMessage(
    text: string,
    options: { attachments?: readonly BotAttachmentRef[]; modelOverride?: string; expectedScope?: string; expectedConnectionSerial?: number;
      draftCurrent?: () => boolean; outcomeCurrent?: () => boolean; workAsk?: ReturnType<BotWork['askPosition']> } = {},
  ): Promise<{ ok: true; turnId?: string; status: string } | { ok: false; code: string; message: string }> {
    if (this.preparingTurn || this.invokingAction) return { ok: false, code: "turn/busy", message: "当前已有回合正在执行" };
    this.preparingTurn = true;
    try { return await this.sendFrozenMessage(text, options); }
    finally { this.work.endPreparation(); this.preparingTurn = false; }
  }

  private async sendFrozenMessage(text: string, options: NonNullable<Parameters<BotStore["sendMessage"]>[1]>): ReturnType<BotStore["sendMessage"]> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen() || isBotCoordTopicId(this.currentThreadId(conn))) {
      return { ok: false, code: "transport/internal", message: "当前未连接到 Bot 节点" };
    }
    if (active.inFlightRequest?.outcome === "unknown") {
      return {
        ok: false,
        code: "turn/result-unknown",
        message: "请先检查上一条消息的发送状态",
      };
    }
    if (active.streaming !== null || active.inFlightRequest) {
      return { ok: false, code: "turn/busy", message: "当前已有回合正在执行" };
    }
    const trimmed = text.trim();
    const preserveText = (PRIVATE_CHAT_V2 && supportsBotPrivateRecords(conn.context))
      || (conn.context.tasks && conn.context.negotiatedCaps.includes(BOT_CAP_TASKS));
    const reference = this.knowledge.getSnapshot().reference;
    if (reference && options.outcomeCurrent) return { ok: false, code: "permission/denied", message: "请先移除知识库引用" };
    if (reference && !this.knowledge.referenceValid(reference)) {
      return { ok: false, code: "permission/denied", message: "引用的笔记已不可用，请移除引用或重新选择。" };
    }
    const body = preserveText ? text : trimmed;
    const original = reference ? withKnowledgeReference(body, reference) : body;
    const attachments = options.attachments?.map(item => ({ ...item })) ?? [];
    if (!trimmed && attachments.length === 0) {
      return { ok: false, code: "protocol/args-invalid", message: "请输入内容或添加附件" };
    }
    const allowedMimeTypes = active.attachmentMimeTypes;
    if (allowedMimeTypes && attachments.length > 0) {
      if (attachments.some(attachment => !allowedMimeTypes.some(mime => mime === attachment.mimeType))) {
        return { ok: false, code: "attachment/mime-not-allowed", message: "此 Bot 无法读取其中的附件，请移除后重试。" };
      }
      const turnModel = options.modelOverride ?? active.selectedModel ?? conn.context.chatFeatures?.defaultModel;
      if (attachments.some(attachment => isBotChatImageMimeType(attachment.mimeType)) &&
          !active.imageModels.some(model => model === turnModel)) {
        return { ok: false, code: "capability/unavailable", message: "当前模型只支持文字，请选择支持图片的模型。" };
      }
    }

    const epoch = this.privateEpoch;
    const owner = this.requestOwner();
    const draftScope = this.privateDraftScope();
    const targetThreadId = this.currentThreadId(conn);
    const spaceTarget = supportsBotSpaces(conn.context) ? this.spaces.sendTarget(targetThreadId) : undefined;
    const modelOverride = options.modelOverride;
    const current = () => this.privateEpoch === epoch && this.isCurrentAuthorizedConnection(conn)
      && (options.outcomeCurrent?.() ?? true)
      && (reference ? this.knowledge.referenceValid(reference) : !this.knowledge.getSnapshot().reference)
      && draftScope === this.privateDraftScope() && active.selectedModel === this.snapshot.active?.selectedModel
      && active.selectedReasoningEffort === this.snapshot.active?.selectedReasoningEffort;
    if (!owner || !draftScope || (PRIVATE_CHAT_V2 && !this.foreground) || (options.expectedScope !== undefined && draftScope !== options.expectedScope)
      || (options.expectedConnectionSerial !== undefined && active.connectionSerial !== options.expectedConnectionSerial)) {
      return { ok: false, code: "permission/denied", message: "会话授权或话题已变更" };
    }
    const workRoute = this.workRoute(text);
    if (options.outcomeCurrent && (!current() || workRoute.kind !== 'local')) {
      return { ok: false, code: 'permission/denied', message: '请在原话题核对文件后提问。' };
    }
    const plain = !options.outcomeCurrent && !reference && !attachments.length && !modelOverride && !decodeQuotes(text).quotes.length;
    if (options.workAsk) {
      const handled = plain && await this.work.ask(options.workAsk, text, workRoute, () => current() && options.draftCurrent?.() === true);
      return handled ? { ok: true, status: 'lookup' }
        : { ok: false, code: 'turn/cancelled', message: '无法核实原追问，请清空草稿后重新选择查询结果。' };
    }
    if (plain && workRoute.kind === 'local' && !this.work.isolated && managedDetailQuestion(text)
      && (conn.context.managedSkillSpaceId || this.work.enabled && supportsWorkEntry(conn))) {
      const scope = botTaskScopeKey(conn.context, targetThreadId);
      this.work.explainTaskAccess(active.tasks.degradedReason !== 'no_permission'
        && this.isCurrentTaskScope(conn, conn.context, targetThreadId, scope));
      return { ok: true, status: 'lookup' };
    }
    const work = !options.outcomeCurrent && (workRoute.kind !== 'local' || this.work.enabled || this.work.isolated) ? await this.work.beforeSend(text, workRoute, plain,
      () => current() && (options.draftCurrent?.() ?? true)) : undefined;
    if (work === 'blocked') return { ok: false, code: 'capability/unavailable', message: '未发送，请核对来源与当前授权。' };
    if (work === 'handled') return { ok: true, status: 'lookup' };
    let requestId: string;
    try { requestId = `req_${b64urlEncode(await this.options.crypto.randomBytes(12))}`; }
    catch { return { ok: false, code: "transport/internal", message: "无法生成请求号，消息未发送" }; }
    if (!current()) return { ok: false, code: "transport/internal", message: "连接或话题已变更" };
    // A connector-only turn needs the local time zone, never a computer lookup or view reference.
    const workContext = work?.context ?? (plain && !this.work.enabled && this.workThread(conn) === targetThreadId
      ? { timeZone: workTimeZone() } : undefined);
    const args = { requestId, text: work ? text : original, threadId: targetThreadId,
      ...(workContext && { workContext }),
      ...(attachments.length && { attachments }), ...(modelOverride && { modelOverride }),
      ...(spaceTarget !== undefined ? { spaceTarget } : {}) };
    try {
      parseBotClientFrame(JSON.stringify({ t: "req", id: "r_9007199254740991", method: "bot/turn/send", args }), conn.context.limits.maxFrameBytes);
    } catch {
      return { ok: false, code: "protocol/args-invalid", message: "消息过长或附件无效，请调整后重试" };
    }
    if (this.snapshot.active?.inFlightRequest || this.snapshot.active?.streaming) {
      return { ok: false, code: "turn/busy", message: "当前已有回合正在执行" };
    }
    const userMessage: BotChatMessage = {
      messageId: `local:${requestId}`,
      role: "user",
      text: original || `[附件 ${attachments.map(a => a.fileName).join("、")}]`,
      ...(attachments.length > 0 && { attachments }),
      createdAt: this.now(),
    };

    const pending: BotInFlightTurnRequest = { requestId, threadId: targetThreadId, draftScope, createdAt: userMessage.createdAt, text, attachments, outcome: "sending" };
    const route = this.spaces.getSnapshot().threadRoutes[targetThreadId];
    const saved = await this.options.cache.requests.reserve(owner, { namespace: "turn", requestId,
      threadId: targetThreadId, spaceId: spaceTarget ?? route?.spaceId, contextId: route?.contextId, createdAt: pending.createdAt });
    if (!saved) return { ok: false, code: "storage/unavailable", message: "待核实记录未能保存，请先核实上次请求或检查本机存储" };
    if (!current() || (work && !work.current()) || (workContext && !work && this.workThread(conn) !== targetThreadId)
      || this.workRoute(text).kind !== 'local' || this.snapshot.active?.inFlightRequest || this.snapshot.active?.streaming) {
      void this.options.cache.requests.retire(row => row.scope === owner.scope && row.requestId === requestId).catch(() => {});
      return { ok: false, code: "turn/cancelled", message: "会话状态已变更，消息未发送" };
    }
    this.computerActiveTurnId = null;
    this.updateActive(a => ({
      ...a,
      messages: [...a.messages, userMessage],
      connectorRequest: null,
      inFlightRequest: pending,
      turnRecovery: null,
      lastError: null,
      // Starting the next turn immediately retires any previous inline computer preview box
      // so it scrolls up as a locked, grayed-out, non-clickable 16:10 box.
      computerTurnRecords: a.computerTurnRecords.map(r => (r.live ? { ...r, live: false } : r)),
    }));
    try {
      if (!current()) throw new BotError("turn/cancelled", "话题已变更，未发送");
      if (work) this.work.track(requestId);
      this.liveReadRequest = requestId;
      const res = (await conn.rpc("bot/turn/send", args)) as { turnId?: string; status?: string };

      if (this.connection !== conn) return unknownSendResult();
      const status = res?.status ?? "started";
      if (epoch === this.privateEpoch && reference) this.knowledge.sent(reference, requestId);
      if (status !== "unknown" && epoch === this.privateEpoch) this.spaces.onSendAccepted(targetThreadId, spaceTarget);
      if (status === "unknown") {
        this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : {
          ...a,
          inFlightRequest: { ...a.inFlightRequest, outcome: "unknown", ...(res?.turnId ? { turnId: res.turnId } : {}) },
        });
        return unknownSendResult();
      }

      const running = status === "started" || status === "in_flight";
      if (!running) { this.clearPendingTurn(requestId); this.work.terminal(requestId); }
      this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : {
        ...a,
        inFlightRequest: running
          ? { ...a.inFlightRequest, outcome: "dispatched", ...(res?.turnId ? { turnId: res.turnId } : {}) }
          : null,
      });
      if (!work && epoch === this.privateEpoch) this.syncRecentPreview(active.nodeId, active.botId, this.snapshot.active?.messages ?? [userMessage]);
      return { ok: true, ...(res?.turnId ? { turnId: res.turnId } : {}), status };
    } catch (error) {
      if (this.connection !== conn) return unknownSendResult();
      this.work.terminal(requestId);
      const botErr = error instanceof BotError ? error : new BotError("turn/failed", error instanceof Error ? error.message : String(error));
      // A refused explicit space target means the space grant changed: drop every space cache of this connection.
      if (epoch === this.privateEpoch) {
        if (spaceTarget !== undefined && botErr.code === "permission/denied") this.spaces.markScopeDenied();
      }
      const isUnknown = !(error instanceof BotError) || botErr.code === "turn/result-unknown" || botErr.code.startsWith("transport/");
      if (isUnknown && epoch === this.privateEpoch && reference) this.knowledge.sent(reference, requestId);
      if (!isUnknown) this.clearPendingTurn(requestId);
      this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : {
        ...a,
        messages: isUnknown ? a.messages : a.messages.filter(message => message.messageId !== userMessage.messageId),
        inFlightRequest: isUnknown ? { ...a.inFlightRequest, outcome: "unknown" } : null,
      });
      return isUnknown
        ? unknownSendResult()
        : { ok: false, ...chatTurnError(botErr) };
    }
  }

  /** Reconnect or look up the original request without dispatching anything. */
  async reconcileUnknownTurn(): Promise<void> {
    const active = this.snapshot.active;
    const pending = active?.inFlightRequest;
    if (active?.connectionState === "reconnecting" || pending?.outcome !== "unknown") return;
    const conn = this.connection;
    if (!conn?.isOpen()) {
      await this.reconnectActive();
      // New nodes are checked automatically after reconnect. Older nodes can refresh history.
      const restored = this.connection as BotConnectionHandle | null;
      if (restored && !hasTurnStatus(restored.context)) await this.checkTurnStatus(restored, pending);
      return;
    }
    await this.checkTurnStatus(conn, pending);
  }

  private async checkTurnStatus(conn: BotConnectionHandle, pending: BotInFlightTurnRequest): Promise<void> {
    const { requestId } = pending;
    const epoch = this.privateEpoch;
    const threadId = pending.threadId;
    if (PRIVATE_CHAT_V2 && (threadId !== this.currentThreadId(conn) || pending.draftScope && pending.draftScope !== this.privateDraftScope())) {
      pending = { requestId, threadId, turnId: pending.turnId, createdAt: pending.createdAt, outcome: pending.outcome };
    }
    const isCurrent = () => epoch === this.privateEpoch && this.isCurrentAuthorizedConnection(conn)
      && this.snapshot.active?.inFlightRequest?.requestId === requestId;
    if (!isCurrent() || this.snapshot.active?.turnRecovery?.status === "checking") return;
    const checking: BotTurnRecovery = { request: pending, status: "checking" };
    const stillChecking = () => isCurrent() && this.snapshot.active?.turnRecovery === checking;
    this.updateActive(a => ({ ...a, turnRecovery: checking }));
    if (!threadId || !hasTurnStatus(conn.context)) {
      const refreshed = !threadId || (this.currentThreadId(conn) === threadId && await this.refreshRecoveryHistory(conn));
      if (stillChecking()) this.updateActive(a => ({
        ...a,
        turnRecovery: { request: pending, status: refreshed ? "legacy" : "unavailable" },
        ...(refreshed ? { lastError: null } : {}),
      }));
      return;
    }

    try {
      const result = parseBotTurnStatusResponse(await conn.rpc("bot/turn/status", { requestId, threadId }));
      if (!stillChecking()) return;
      if (!result || result.requestId !== requestId) throw new BotError("protocol/args-invalid", "回合状态响应无效");
      const request = { ...pending, ...(result.turnId ? { turnId: result.turnId } : {}) };
      const settled = result.status !== "unknown" && result.status !== "running";
      if (settled) this.clearPendingTurn(requestId);
      this.updateActive(a => ({
        ...a,
        inFlightRequest: settled ? null : request,
        streaming: settled && result.turnId && a.streaming?.turnId === result.turnId ? null : a.streaming,
        turnRecovery: { request: this.currentThreadId(conn) === threadId ? request : { requestId, threadId, createdAt: request.createdAt, outcome: request.outcome }, status: result.status },
        lastError: null,
      }));
      if (threadId !== this.currentThreadId(conn)) return;
      if (settled && result.status !== "not_dispatched") {
        await this.refreshRecoveryHistory(conn);
      } else if (result.status === "running" && result.turnId && this.snapshot.active?.streaming?.turnId !== result.turnId) {
        const active = this.snapshot.active;
        const dirEntry = this.snapshot.bots.find(b => b.nodeId === active?.nodeId && b.bot.botId === active?.botId);
        await this.resumeTurn(conn, result.turnId, dirEntry, isCurrent);
      }
    } catch (error) {
      if (stillChecking() && error instanceof BotError && error.code === "permission/denied") {
        this.clearPendingTurn(requestId, threadId);
        this.updateActive(a => ({ ...a, inFlightRequest: null, turnRecovery: null, lastError: "原话题已无权查看" }));
      } else if (stillChecking()) this.updateActive(a => ({ ...a, turnRecovery: { request: pending, status: "unavailable" } }));
    }
  }

  private async refreshRecoveryHistory(conn: BotConnectionHandle): Promise<boolean> {
    const latestMessages = this.snapshot.active?.messages;
    const targetThreadId = this.currentThreadId(conn);
    try {
      const history = (await conn.rpc("bot/history", { threadId: targetThreadId, limit: 40, ...historyOrder(conn.context) })) as BotHistoryPage;
      if (!this.isCurrentAuthorizedConnection(conn) || (history.threadId !== undefined && history.threadId !== targetThreadId)) return false;
      const active = this.snapshot.active;
      if (!active || active.messages !== latestMessages || (active.activeThreadId ?? conn.context.threadId) !== targetThreadId) {
        return false;
      }
      const next = applyLatestHistory(active, history, Boolean(historyOrder(conn.context)));
      this.updateActive(a => ({ ...a, ...next }));
      const dirEntry = this.snapshot.bots.find(b => b.nodeId === active.nodeId && b.bot.botId === active.botId);
      this.persistActiveHistory(next.messages, next.hasMoreHistory, dirEntry);
      return true;
    } catch {
      return false;
    }
  }

  acknowledgeUnconfirmedTurn(): void {
    const active = this.snapshot.active;
    const recovery = active?.turnRecovery;
    if (!recovery || (recovery.status !== "unknown" && recovery.status !== "legacy" && recovery.status !== "unavailable") ||
        active?.inFlightRequest?.requestId !== recovery.request.requestId) return;
    const scope = this.privateDraftOwner();
    if (scope && recovery.request.threadId && active.context && hasTurnStatus(active.context)) {
      void this.options.cache.requests.continueChat(scope, recovery.request.requestId).catch(() => {
        if (this.privateDraftOwner() === scope) this.updateActive(a => ({ ...a, lastError: "未能保存继续聊天状态，请重新连接核实" }));
      });
    } else this.clearPendingTurn(recovery.request.requestId);
    this.updateActive(a => ({ ...a, inFlightRequest: null }));
  }

  takeUnsentDraft(): BotInFlightTurnRequest | null {
    const recovery = this.snapshot.active?.turnRecovery;
    if (recovery?.request.draftScope && recovery.request.draftScope !== this.privateDraftScope()) return null;
    if (recovery?.status !== "not_dispatched" || recovery.request.text === undefined) return null;
    this.updateActive(a => ({
      ...a,
      messages: a.messages.filter(m => m.messageId !== `local:${recovery.request.requestId}`),
      turnRecovery: null,
    }));
    return recovery.request;
  }

  async cancelActiveTurn(reason?: string, expected?: { threadId: string; turnId: string; connectionSerial?: number }): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    const turnId = active?.streaming?.turnId ?? active?.inFlightRequest?.turnId;
    const threadId = active?.streaming?.threadId ?? active?.inFlightRequest?.threadId;
    if (!active || !conn || !this.foreground || !this.requestOwner() || !turnId || !threadId || active.cancellingTurnId
      || this.currentThreadId(conn) !== threadId || this.turnProgress.get(turnId)?.terminal
      || (expected && (expected.turnId !== turnId || expected.threadId !== threadId
        || (expected.connectionSerial !== undefined && active.connectionSerial !== expected.connectionSerial)))) return false;
    const epoch = this.privateEpoch;
    this.updateActive(a => ({ ...a, cancellingTurnId: turnId }));
    try {
      if (epoch !== this.privateEpoch || !this.requestOwner() || this.snapshot.active?.cancellingTurnId !== turnId) return false;
      await conn.rpc("bot/turn/cancel", {
        turnId,
        threadId,
        ...(reason ? { reason } : {}),
      });
      return epoch === this.privateEpoch;
    } catch (error) {
      if (epoch !== this.privateEpoch || this.snapshot.active?.cancellingTurnId !== turnId) return false;
      this.updateActive(a => ({
        ...a,
        cancellingTurnId: undefined,
        lastError: "未能确认停止结果，请核实原回合",
      }));
      if (hasTurnStatus(conn.context) && active.inFlightRequest?.threadId === threadId) {
        await this.checkTurnStatus(conn, active.inFlightRequest);
      } else if (error instanceof BotError && error.code === "turn/not-found") {
        await this.refreshRecoveryHistory(conn);
      }
      return false;
    }
  }

  private dropPrivateRecords(): void {
    this.retireReadResults();
    ++this.accessGeneration;
    this.closeToolTrace?.();
    this.replyActions.clear(true);
    this.privateSteps.reset();
    this.privateDispatch.reset();
    this.seenDispatchReceipts.clear();
    this.dispatchReceiptRetries.clear();
    this.pendingDispatchReceipts.clear();
    this.dispatchReceiptRefreshInFlight = null;
    if (this.dispatchReceiptRetryTimer) {
      clearTimeout(this.dispatchReceiptRetryTimer);
      this.dispatchReceiptRetryTimer = null;
    }
    this.updateActive(a => !a.privateCards && !a.privateOperations && !a.privateRecovery && !a.actionUncertain && !a.autoReview ? a : {
      ...a, privateCards: undefined, privateOperations: undefined, privateChecking: undefined, privateRecovery: undefined, privateServerOffset: undefined, actionUncertain: undefined, autoReview: undefined,
    });
  }

  private privateSession(approval: boolean) {
    const conn = this.connection;
    const owner = this.requestOwner();
    if (!owner || !conn || !this.foreground || !(approval ? supportsBotPrivateApproval : supportsBotPrivateRecords)(conn.context)) return null;
    const threadId = this.currentThreadId(conn);
    if (threadId.startsWith("group:") || isBotCoordTopicId(threadId) || this.spaces.getSnapshot().error === SPACES_DENIED_TEXT) return null;
    const epoch = this.privateEpoch;
    const access = this.accessGeneration;
    const current = () => epoch === this.privateEpoch && access === this.accessGeneration && this.connection === conn
      && this.foreground && this.privateDraftOwner() === owner.scope;
    const visible = (source: BotPrivateTopic) => source.threadId === threadId && (!source.spaceId ||
      (supportsBotSpaces(conn.context) && this.spaces.getSnapshot().items.some(item => item.spaceId === source.spaceId)));
    return { conn, owner, threadId, current, visible };
  }

  replyRecordTurn(message: BotChatMessage): string | undefined {
    const active = this.snapshot.active;
    if (message.role !== "assistant" || message.dispatchReceipt || !active?.messages.includes(message)) return;
    const turn = replyTurnId(message);
    const source = active.privateOperations?.find(op => op.source.threadId === (active.activeThreadId ?? active.context?.threadId)
      && op.source.sourceKind === "assistant" && op.source.sourceMessageId === message.messageId)?.source;
    if (turn && source && source.turnId !== turn) return;
    return turn ?? source?.turnId;
  }

  private traceTarget(message: BotChatMessage) {
    if (!this.options.toolTrace || this.network === "offline") return;
    const session = this.privateSession(false), active = this.snapshot.active;
    if (!session || !active?.privateOperations || active.revokedReason || active.offlineReadOnly) return;
    const { conn, threadId } = session, { context } = conn;
    if (!acceptsBotToolTrace(conn.offeredCaps ?? [], context) || !isBotWorkThread(threadId)
      || !isOwnedBotThreadId(threadId, context.botId, context.accountId)) return;
    const turnId = this.replyRecordTurn(message);
    if (!turnId || this.spaces.threadSpace(threadId) || this.spaces.sendTarget(threadId)
      || this.spaces.messageRoute(message.messageId) || this.spaces.getSnapshot().turnRoutes[turnId]
      || active.privateOperations?.some(({ source }) => source.turnId === turnId
        && (source.threadId !== threadId || source.spaceId || source.contextId))) return;
    return { ...session, turnId };
  }

  canViewToolTrace(message: BotChatMessage) { return !!this.traceTarget(message); }

  // The sheet owns the only copy. Closing it cancels the pending RPC and releases the expiry timer.
  openToolTrace(message: BotChatMessage, show: (value: BotToolTraceResult) => void): () => void {
    this.closeToolTrace?.();
    const target = this.traceTarget(message);
    const unavailable = () => show({ schemaVersion: 1, state: "unavailable" });
    if (!target) { unavailable(); return () => {}; }
    const { conn, threadId, turnId } = target;
    const offset = this.snapshot.active?.privateServerOffset ?? 0;
    const replyExpiry = message.createdAt - offset + BOT_TOOL_TRACE_TTL_MS;
    let expires = Math.min(conn.context.leaseExpiresAt - offset, conn.context.policyExpiresAt - offset,
      replyExpiry, this.now() + BOT_TOOL_TRACE_TTL_MS);
    if (!(expires > this.now())) { unavailable(); return () => {}; }
    const request = new AbortController();
    const dispose = () => {
      if (request.signal.aborted) return;
      this.closeToolTrace = this.checkToolTrace = undefined;
      clearTimeout(timer);
      request.abort();
    };
    const close = () => { if (!request.signal.aborted) { dispose(); unavailable(); } };
    let timer = setTimeout(close, expires - this.now());
    this.closeToolTrace = close;
    const current = () => this.now() < expires && target.current() && this.traceTarget(message)?.turnId === turnId;
    this.checkToolTrace = () => { if (!current()) close(); };
    void conn.rpc("bot/private/toolTrace", { schemaVersion: 1, threadId, turnId }, { signal: request.signal }).then(value => {
      if (request.signal.aborted) return;
      const result = value as BotToolTraceResult;
      if (result.state !== "available") return close();
      expires = Math.min(expires, replyExpiry - result.elapsedMs);
      if (!current()) return close();
      clearTimeout(timer);
      timer = setTimeout(close, expires - this.now());
      show(result);
    }, close);
    return dispose;
  }

  private syncReplyScope() {
    const active = this.snapshot.active;
    const scope = this.privateDraftScope();
    const key = scope && active?.historyLoaded && !active.streaming && !active.inFlightRequest
      ? JSON.stringify([scope, active.connectionSerial, active.messages.at(-1)?.messageId, this.supportsCoordTopics()]) : null;
    if (key === this.actionScope) return;
    this.actionScope = key;
    ++this.actionEpoch;
    this.replyActions.clear(true);
    if (key && active?.privateOperations) void this.refreshReplyActions();
  }

  private replyTopic(threadId: string): BotPrivateTopic {
    const latest = this.snapshot.active?.messages.at(-1);
    const turn = latest && replyTurnId(latest);
    const spaces = this.spaces.getSnapshot();
    const route = (turn && spaces.turnRoutes[turn]) || spaces.threadRoutes[threadId];
    return privateTopic({ threadId, spaceId: route?.spaceId, contextId: route?.contextId });
  }

  private canInvoke(action: BotWireAction) {
    const active = this.snapshot.active;
    const { kind, source } = action;
    if (!active || active.streaming || active.inFlightRequest || active.actionUncertain || active.offlineReadOnly || !supportsBotReplyActions(active.context)
      || source.threadId !== (active.activeThreadId ?? active.context?.threadId)) return false;
    const topic = this.replyTopic(source.threadId);
    if (topic.spaceId !== source.spaceId || topic.contextId !== source.contextId || this.spaces.sendTarget(source.threadId)) return false;
    const last = active.messages.at(-1);
    if (source.sourceKind === "assistant") {
      if (last?.role !== "assistant" || last.messageId !== source.sourceMessageId
        || (replyTurnId(last) && replyTurnId(last) !== source.turnId)) return false;
    // A stopped turn's operation can refer to the original user message. Its action binds the record itself.
    } else if (!active.privateOperations?.some(op => op.source.sourceKind !== "assistant" && op.steps.length
      && op.operationId === source.sourceMessageId && op.source.turnId === source.turnId
      && op.source.requestId === source.requestId && op.revision === source.sourceRevision
      && op.source.spaceId === source.spaceId && op.source.contextId === source.contextId && op.source.threadId === source.threadId
      && (!last || op.at >= last.createdAt || replyTurnId(last) === source.turnId || last.messageId === op.source.sourceMessageId))) return false;
    switch (kind) {
      case "save": case "locateApproval": return supportsBotPrivateApproval(active.context);
      case "dispatch": return supportsBotDispatchConfig(active.context);
      case "locateTask": case "refreshTask": return this.supportsCoordTopics();
      case "query": case "brief": case "plan": case "retryRead": return true;
      default: return false;
    }
  }

  private async refreshReplyActions() {
    const session = this.privateSession(false);
    const active = this.snapshot.active;
    if (!session || !supportsBotReplyActions(session.conn.context) || !active?.historyLoaded || this.invokingAction
      || active.streaming || active.inFlightRequest || !this.privateDraftScope()) return;
    const { conn, owner, threadId, visible } = session;
    const ticket = ++this.actionEpoch;
    const current = () => ticket === this.actionEpoch && session.current() && !this.invokingAction;
    const topic = this.replyTopic(threadId);
    let checking = true;
    try {
      const pending = await this.options.cache.requests.actions(owner.scope);
      for (const row of pending) {
        if (!current()) return;
        if (!visible(row) || row.spaceId !== topic.spaceId || row.contextId !== topic.contextId) continue;
        let lookup: BotPrivateLookupResult;
        try {
          lookup = await conn.rpc("bot/private/lookup", { schemaVersion: 1, ...topic,
            namespace: "action", requestId: row.requestId }) as BotPrivateLookupResult;
        } catch (error) {
          if (!actionNotAdmitted(error)) throw error;
          await this.retireAction(owner.scope, row.requestId);
          if (current()) this.updateActive(a => ({ ...a, lastError: humanizeBotRpcError(error.code, "快捷操作未受理") }));
          continue;
        }
        if (!current()) return;
        if (lookup.state !== "recorded" || lookup.ref.kind !== "action") throw new Error("未核实操作");
        const result = lookup.ref.value;
        if (result.requestId !== row.requestId) throw new Error("操作请求号不符");
        if (result.kind === "approval" && !await this.loadPrivateCard(result.confirmId)) throw new Error("未核实审批");
        if (result.kind === "read" && this.turnProgress.get(result.turnId)?.terminal !== "final") {
          const status = hasTurnStatus(conn.context) && parseBotTurnStatusResponse(await conn.rpc("bot/turn/status",
            { requestId: result.requestId, threadId }));
          if (!current()) return;
          if (!status || status.requestId !== row.requestId || !status.turnId || status.turnId !== result.turnId
            || status.status === "unknown") throw new Error("未核实回合");
          if (status.status === "not_dispatched") {
            await this.retireAction(owner.scope, row.requestId);
            if (current()) this.updateActive(a => ({ ...a, lastError: "上次快捷操作未派发，未执行。" }));
            continue;
          }
          if (status.status === "running") {
            await this.resumeTurn(conn, result.turnId, this.snapshot.bots.find(b => b.bot.botId === owner.botId && b.nodeId === owner.nodeId), current);
            if (current() && !this.snapshot.active?.streaming) throw new Error("未核实回合");
            return;
          }
          if (!await this.refreshRecoveryHistory(conn)) throw new Error("未核实历史");
        }
        if (!current()) return;
        await this.retireAction(owner.scope, row.requestId);
      }
      checking = false;
      if (current() && this.snapshot.active?.actionUncertain) this.updateActive(a => ({ ...a, actionUncertain: false }));
      if (!current() || this.spaces.sendTarget(threadId)) return;
      await this.replyActions.load(conn, topic, () => this.now(), current, item => visible(item.source) && this.canInvoke(item));
    } catch {
      if (current()) {
        this.replyActions.clear();
        if (checking) this.updateActive(a => ({ ...a, actionUncertain: true }));
      }
    }
  }

  private retireAction(scope: string, requestId: string) {
    return this.options.cache.requests.retire(row => row.scope === scope && row.namespace === "action" && row.requestId === requestId);
  }

  async invokeReplyAction(action: BotWireAction): Promise<BotActionResult | null> {
    const session = this.privateSession(false);
    if (!session || this.invokingAction || this.preparingTurn) return null;
    const { conn, owner, current, visible } = session;
    const { actionId, setRevision, source } = action;
    const valid = () => current() && visible(source) && this.canInvoke(action) && this.replyActions.valid(action, this.now());
    if (!valid()) return null;
    const invoking: NonNullable<BotStore["invokingAction"]> = { scope: owner.scope, threadId: source.threadId };
    this.invokingAction = invoking;
    let dispatched = false;
    let requestId: string | undefined;
    try {
      requestId = `req_${b64urlEncode(await this.options.crypto.randomBytes(16))}`;
      invoking.requestId = requestId;
      const topic = privateTopic(source);
      const args = parseBotPrivateRpcArgs("bot/action/invoke", { schemaVersion: 1, ...topic,
        requestId, actionId, setRevision, sourceMessageId: source.sourceMessageId });
      if (!args || !valid()) return null;
      if (!await this.options.cache.requests.reserve(owner, { ...topic, namespace: "action", requestId, createdAt: this.now() })) {
        if (current()) this.updateActive(a => ({ ...a, lastError: "快捷操作未发送，请检查本机存储" }));
        return null;
      }
      if (!valid()) { await this.retireAction(owner.scope, requestId); return null; }
      this.replyActions.clear();
      dispatched = true;
      const result = await conn.rpc("bot/action/invoke", args) as BotActionResult;
      if (!current() || !visible(source)) return null;
      if (result.kind === "read" && this.turnProgress.get(result.turnId)?.terminal !== "final") return result;
      if (result.kind === "approval" && !await this.loadPrivateCard(result.confirmId)) return null;
      if (result.kind === "dispatch" && supportsBotDispatchConfig(conn.context)) {
        const activeMsg = this.snapshot.active?.messages.at(-1);
        void this.privateDispatch.openFromActionResult({
          originRef: result.originRef,
          originRevision: result.originRevision,
          ...(result.previewId ? { previewId: result.previewId } : {}),
        }, activeMsg ? { messageId: activeMsg.messageId } : undefined);
      }
      if (!current()) return null;
      await this.retireAction(owner.scope, requestId);
      return current() ? result : null;
    } catch (error) {
      const refused = error instanceof BotError && (["permission/denied", "private/stale", "capability/unavailable",
        "protocol/args-invalid", "transport/rate-limited"].includes(error.code) || actionNotAdmitted(error));
      if (refused && requestId) await this.retireAction(owner.scope, requestId).catch(() => {});
      const message = actionNotAdmitted(error) ? humanizeBotRpcError(error.code, "快捷操作未受理") : "快捷操作不可用，请刷新原记录";
      if (current()) this.updateActive(a => !dispatched || refused ? { ...a, lastError: message } : { ...a, actionUncertain: true });
      return null;
    } finally {
      if (this.invokingAction === invoking) {
        this.invokingAction = undefined;
        if (dispatched || !current()) void this.refreshPrivateRecords();
      }
    }
  }

  async refreshPrivateRecords(): Promise<void> {
    const session = this.privateSession(false);
    if (!session) return;
    const { conn, owner, threadId, visible } = session;
    const ticket = ++this.recordsEpoch;
    const current = () => session.current() && this.recordsEpoch === ticket;
    const approval = supportsBotPrivateApproval(conn.context);
    try {
      const pending = approval ? (await this.options.cache.requests.list(owner.scope)).filter(row => row.namespace === "decide" && visible(row)) : [];
      const depth = Math.max(50, (this.snapshot.active?.messages.length ?? 0) * 2);
      const page = await readPrivateRecords(conn, threadId, approval, depth, current);
      if (!page || !current()) return;
      const active = this.snapshot.active!;
      const previous = new Map(active.privateCards?.map(card => [card.confirmId, card]));
      const privateCards = page.cards.filter(card => visible(card.source)).map(card => newer(previous.get(card.confirmId), card));
      const previousOps = new Map(active.privateOperations?.map(op => [op.operationId, op]));
      const privateOperations = page.operations.filter(op => visible(op.source)).map(op => {
        const prior = previousOps.get(op.operationId);
        // A short-lived read handle can expire without a new durable revision.
        if (prior?.revision === op.revision && op.steps.some((s, i) => s.retryable !== prior.steps[i]?.retryable)) return op;
        return newer(prior, op);
      });
      for (const op of privateOperations) this.privateSteps.restore(op, privateCards);
      if (page.tasks.length && supportsBotDispatchConfig(conn.context)) {
        this.privateDispatch.ingestTasks(page.tasks.filter(task => visible(task.source)));
      }
      const privateChecking = pending.flatMap(row => row.namespace === "decide" ? [row.confirmId] : []);
      const same = <T>(before: readonly T[] | undefined, after: readonly T[]) => before?.length === after.length && after.every((v, i) => before[i] === v);
      const privateServerOffset = page.serverTime - this.now();
      if (!active.privateRecovery || !same(active.privateCards, privateCards) || !same(active.privateOperations, privateOperations)
        || !same(active.privateChecking, privateChecking) || Math.abs(privateServerOffset - (active.privateServerOffset ?? 0)) > 1000) {
        const privateRecovery = active.privateRecovery ?? { syncedAt: this.now(),
          attempts: page.tasks.filter(task => visible(task.source)).map(task => task.attemptId) };
        this.updateActive(a => ({ ...a, privateCards, privateOperations, privateChecking, privateServerOffset, privateRecovery }));
      }
      for (const row of pending) {
        if (row.namespace !== "decide" || !current() || this.deciding.has(row.confirmId)) continue;
        await this.lookupPrivateDecision(conn, row, current);
      }
      if (current() && supportsBotDispatchConfig(conn.context)) void this.privateDispatch.reconcilePending();
      if (current() && supportsBotReplyActions(conn.context)) void this.refreshReplyActions();
    } catch (error) {
      if (!current()) return;
      if (error instanceof BotError && error.code === "permission/denied") this.dropPrivateRecords();
      else this.updateActive(a => ({ ...a, lastError: "未能更新操作记录，请刷新核实" }));
    }
  }

  private async lookupPrivateDecision(conn: BotConnectionHandle,
    row: BotPrivateTopic & { scope: string; confirmId: string; requestId: string }, current: () => boolean) {
    const lookup = await conn.rpc("bot/private/lookup", { schemaVersion: 1, ...privateTopic(row), namespace: "decide",
      operationId: row.requestId }) as BotPrivateLookupResult;
    if (!current() || (lookup.state === "recorded" && (lookup.ref.kind !== "card" || lookup.ref.confirmId !== row.confirmId))) return;
    const detail = await this.loadPrivateCard(row.confirmId);
    if (current() && detail && detail.card.decision !== "pending" && detail.card.source.spaceId === row.spaceId
      && detail.card.source.contextId === row.contextId) {
      await this.options.cache.requests.retire(r => r.scope === row.scope && r.namespace === "decide" && r.requestId === row.requestId);
      if (current()) this.updateActive(a => ({ ...a, privateChecking: a.privateChecking?.filter(id => id !== row.confirmId) }));
    }
  }

  /** A verification tap must never dispatch another decision or start unrelated work. */
  async verifyPrivateDecision(confirmId: string): Promise<void> {
    const session = this.privateSession(true);
    if (!session || this.deciding.has(confirmId) || !this.snapshot.active?.privateChecking?.includes(confirmId)) return;
    const { conn, owner, current, visible } = session;
    try {
      const row = (await this.options.cache.requests.list(owner.scope)).find(r => r.namespace === "decide" && r.confirmId === confirmId && visible(r));
      if (row?.namespace === "decide" && current()) await this.lookupPrivateDecision(conn, row, current);
    } catch (error) {
      if (current() && error instanceof BotError && error.code === "permission/denied") this.dropPrivateRecords();
    }
  }

  private mergePrivateCard(incoming: BotPrivateCard): BotPrivateCard {
    const cards = this.snapshot.active?.privateCards ?? [];
    const prior = cards.find(c => c.confirmId === incoming.confirmId);
    const card = newer(prior, incoming);
    if (card !== prior) {
      const operation = this.privateSteps.get(card.turnId)?.operation;
      if (operation && card.execution === "running") this.privateSteps.restore(operation, [card]);
      this.updateActive(a => ({ ...a, privateCards: prior ? cards.map(c => c === prior ? card : c) : [...cards, card] }));
    }
    return card;
  }

  async loadPrivateCard(confirmId: string): Promise<BotPrivateCardResult | null> {
    const session = this.privateSession(true);
    if (!session) return null;
    const { conn, current, visible, threadId } = session;
    try {
      const detail = await conn.rpc("bot/private/card", { schemaVersion: 1, threadId, confirmId }) as BotPrivateCardResult;
      if (!current() || !visible(detail.card.source)) return null;
      const card = this.mergePrivateCard(detail.card);
      if (!sameApproval(card, detail.card)) return null;
      const result = { ...detail, card };
      this.details.set(card, result);
      return result;
    } catch (error) {
      if (current() && error instanceof BotError && error.code === "permission/denied") this.dropPrivateRecords();
      return null;
    }
  }

  async revisePrivateCard(card: BotPrivateCard, revision: BotPrivateRevision): Promise<BotPrivateCardResult | null> {
    const session = this.privateSession(true);
    const { confirmId, turnId, toolCallId, argsDigest, revision: expectedRevision } = card;
    const detail = this.details.get(card);
    const active = this.snapshot.active;
    if (!session || !supportsBotPrivateRevise(session.conn.context) || this.deciding.has(confirmId)
      || !active?.privateCards?.includes(card) || !session.visible(card.source) || !detail?.editable?.length
      || !approvalOptions(active, detail, this.now()).canApprove || Object.keys(revision).some(key => key !== "prompt" && key !== "changes")) return null;
    if (card.mode === "live") {
      const grant = active.pendingConfirmations.find(c => c.confirmation.confirmId === confirmId)?.confirmation;
      if (!grant || grant.turnId !== turnId || grant.toolCallId !== toolCallId || grant.allowTurnGrant
        || (card.revision === 1 && grant.argsDigest !== argsDigest) || !approvalEditTools.has(grant.toolName)) return null;
    }
    const args = parseBotPrivateRpcArgs("bot/private/revise", { schemaVersion: 1, ...privateTopic(card.source),
      confirmId, turnId, toolCallId, argsDigest, expectedRevision, ...revision });
    if (!args) return null;
    this.deciding.add(confirmId);
    try {
      const result = await session.conn.rpc("bot/private/revise", args) as BotPrivateCardResult;
      if (!session.current() || !session.visible(result.card.source) || result.card.source.requestId !== card.source.requestId
        || result.card.source.sourceMessageId !== card.source.sourceMessageId || result.card.argsDigest === argsDigest) return null;
      const next = this.mergePrivateCard(result.card);
      if (!sameApproval(next, result.card)) return null;
      const updated = { ...result, card: next };
      this.details.set(next, updated);
      return updated;
    } catch (error) {
      if (session.current()) {
        if (error instanceof BotError && error.code === "permission/denied") this.dropPrivateRecords();
        else await this.loadPrivateCard(confirmId);
      }
      return null;
    } finally { this.deciding.delete(confirmId); }
  }

  async decidePrivateCard(card: BotPrivateCard, decision: BotConfirmDecision): Promise<boolean> {
    const session = this.privateSession(true);
    if (!session || this.deciding.has(card.confirmId)) return false;
    const { owner, conn, current, visible } = session;
    const { confirmId, turnId, toolCallId, argsDigest, revision: expectedRevision } = card;
    const choice = decision.approved ? { approved: true, grantScope: decision.grantScope ?? "once" } : { ...decision };
    const valid = () => {
      const active = this.snapshot.active;
      if (!active || !current() || !visible(card.source) || !active.privateCards?.includes(card) || active.privateChecking?.includes(confirmId)) return false;
      const detail = this.details.get(card);
      const options = approvalOptions(active, detail ?? { card, details: [], complete: false }, this.now());
      if (!options.canReject || card.mode === "dispatch") return false;
      if (card.mode === "live") {
        const grant = active.pendingConfirmations.find(c => c.confirmation.confirmId === confirmId)?.confirmation;
        // The original live frame is immutable. Only an authenticated, editable revision can supersede its digest.
        const revised = grant && approvalEditTools.has(grant.toolName) && card.revision > 1 && detail?.editable?.length && supportsBotPrivateRevise(conn.context)
          && !card.allowTurnGrant && !grant?.allowTurnGrant && !card.review;
        if (!grant || grant.turnId !== turnId || grant.toolCallId !== toolCallId || (grant.argsDigest !== argsDigest && !revised)
          || isBotDshWriteTool(grant.toolName) || isBotRouteApproval(grant.toolName)
          || (grant.toolName.startsWith("bot_computer_") && !this.isCurrentComputerConnection(conn))
          || (choice.approved && grant.toolName === "bot_computer_exec" && !isCompleteComputerExecPreview(grant.argsPreview))
          || (choice.approved && grant.toolName === "bot_computer_browser_confirm" && !isCompleteBrowserPreview(grant.argsPreview ?? {}))) return false;
      }
      return !choice.approved || (options.canApprove && (choice.grantScope !== "turn" || options.canGrantTurn));
    };
    if (!valid()) return false;
    this.deciding.add(confirmId);
    let dispatched = false;
    try {
      const operationId = `op_${b64urlEncode(await this.options.crypto.randomBytes(16))}`;
      const topic = privateTopic(card.source);
      const args = parseBotPrivateRpcArgs("bot/private/decide", { schemaVersion: 1, ...topic, confirmId, turnId, toolCallId,
        argsDigest, expectedRevision, operationId, decision: choice });
      if (!valid() || !args) return false;
      const saved = await this.options.cache.requests.reserve(owner, { ...topic, namespace: "decide", confirmId,
        requestId: operationId, createdAt: this.now() });
      if (!saved) {
        if (current()) this.updateActive(a => ({ ...a, lastError: "决定未发送，请核实原卡或检查本机存储" }));
        return false;
      }
      const retire = () => this.options.cache.requests.retire(r => r.scope === owner.scope && r.namespace === "decide" && r.requestId === operationId);
      if (!valid()) { await retire(); return false; }
      dispatched = true;
      let result: BotPrivateDecideResult;
      try { result = await conn.rpc("bot/private/decide", args) as BotPrivateDecideResult; }
      catch (error) {
        // An explicit version refusal plus the replacement preview proves this decision did not run.
        if (current() && error instanceof BotError && (error.code === "private/stale" || error.code === "confirm/mismatch")) {
          const latest = (await this.loadPrivateCard(confirmId))?.card;
          if (current() && latest?.decision === "pending" && latest.revision > expectedRevision && latest.turnId === turnId
            && latest.toolCallId === toolCallId && latest.source.requestId === card.source.requestId && latest.argsDigest !== argsDigest
            && latest.source.spaceId === card.source.spaceId && latest.source.contextId === card.source.contextId) {
            await retire();
            return false;
          }
        }
        throw error;
      }
      if (!current() || !visible(result.card.source)) return false;
      this.mergePrivateCard(result.card);
      await retire();
      return current();
    } catch (error) {
      if (current()) {
        if (error instanceof BotError && error.code === "permission/denied") this.dropPrivateRecords();
        else this.updateActive(a => ({ ...a, privateChecking: dispatched ? [...(a.privateChecking ?? []), confirmId] : a.privateChecking,
          lastError: dispatched ? "决定待核实，请刷新原记录" : "未发送决定，请检查本机存储" }));
      }
      return false;
    } finally {
      this.deciding.delete(confirmId);
      if (dispatched && current()) {
        if (this.snapshot.active?.privateChecking?.includes(confirmId)) void this.verifyPrivateDecision(confirmId);
        else void this.refreshPrivateRecords();
      }
    }
  }

  async retryPrivateRead(turnId: string, step: BotPrivateStep): Promise<boolean> {
    const session = this.privateSession(false);
    const op = this.privateSteps.get(turnId)?.operation;
    if (!op || !session || !step.retryable || (step.state !== "failed" && step.state !== "stopped")) return false;
    const { conn, owner, current, visible, threadId } = session;
    const valid = () => current() && visible(op.source) && !this.snapshot.active?.streaming && !this.snapshot.active?.inFlightRequest
      && this.snapshot.active?.privateOperations?.includes(op) && this.privateSteps.get(turnId)?.steps.includes(step);
    if (!valid()) return false;
    const requestId = `req_${b64urlEncode(await this.options.crypto.randomBytes(12))}`;
    const createdAt = this.now();
    const topic = privateTopic(op.source);
    if (!valid()) return false;
    if (!await this.options.cache.requests.reserve(owner, { ...topic, namespace: "turn", createdAt, requestId })) {
      if (current()) this.updateActive(a => ({ ...a, lastError: "查询未发送，请检查待核实记录" }));
      return false;
    }
    if (!valid()) {
      void this.options.cache.requests.retire(row => row.scope === owner.scope && row.requestId === requestId).catch(() => {});
      return false;
    }
    this.updateActive(a => ({ ...a, turnRecovery: null, inFlightRequest: { requestId, threadId, createdAt, outcome: "sending" } }));
    try {
      if (!current()) throw new BotError("turn/cancelled", "话题已变更");
      const result = await conn.rpc("bot/private/retryRead", { schemaVersion: 1, ...topic, operationId: op.operationId,
        toolCallId: step.toolCallId, expectedRevision: step.revision, requestId }) as BotPrivateRetryReadResult;
      this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : { ...a,
        inFlightRequest: { ...a.inFlightRequest, turnId: result.turnId, outcome: "dispatched" } });
      return true;
    } catch (error) {
      const refused = error instanceof BotError && ["permission/denied", "turn/cancelled", "turn/busy", "capability/unavailable", "private/stale", "revision/conflict"].includes(error.code);
      if (refused && this.connection === conn) this.clearPendingTurn(requestId);
      this.updateActive(a => a.inFlightRequest?.requestId !== requestId ? a : { ...a,
        inFlightRequest: refused ? null : { ...a.inFlightRequest, outcome: "unknown" },
        lastError: refused ? "无法重新查询，请刷新原记录" : "查询结果待核实" });
      return false;
    }
  }

  /** Respond to a pending confirmation card (single-submit guarded, strict 6-tuple fields). */
  async respondConfirmation(confirmId: string, decision: BotConfirmDecision): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen()) return false;
    const entry = active.pendingConfirmations.find(c => c.confirmation.confirmId === confirmId);
    if (PRIVATE_CHAT_V2 && entry && (!this.foreground || entry.error || !this.isCurrentAuthorizedConnection(conn) || active.revokedReason || active.offlineReadOnly
      || entry.confirmation.expiresAt <= this.now() + (active.privateServerOffset ?? 0)
      || (entry.confirmation.toolName.startsWith("bot_computer_") && ["human_takeover", "yielding", "estop"].includes(active.computerStateMode ?? ""))
      || decision.approved && decision.grantScope === "turn" && (entry.confirmation.toolName !== "bot_computer_exec" || !entry.confirmation.allowTurnGrant)
      || !this.isApprovalInThread(entry.confirmation.turnId, this.currentThreadId(conn)))) return false;
    if (entry && !usesLiveConfirmation(conn.context, entry.confirmation)) return false;
    if (this.deciding.has(confirmId) || active.privateChecking?.includes(confirmId) || active.privateCards?.some(c => c.confirmId === confirmId)) return false;
    if (!entry || entry.submitting || (entry.routeChanged && decision.approved)) return false;
    if (decision.approved && entry.confirmation.toolName.startsWith("bot_computer_")) {
      const { toolName, argsPreview } = entry.confirmation;
      if (!this.isCurrentComputerConnection(conn) || (toolName === "bot_computer_exec" && !isCompleteComputerExecPreview(argsPreview))
        || (toolName === "bot_computer_browser_confirm" && !isCompleteBrowserPreview(argsPreview ?? {}))) return false;
    }
    if (decision.approved && isBotRouteApproval(entry.confirmation.toolName)) {
      const turnId = entry.confirmation.turnId;
      const progress = this.turnProgress.get(turnId);
      if (!this.foreground || (progress?.threadId && progress.threadId !== this.currentThreadId(conn))
        || entry.confirmation.expiresAt <= this.now() || progress?.routeUncertain) return false;
    }
    if (entry.confirmation.toolName === "bot_dsh_personal" && (!supportsBotRouteOptions(conn.context)
      || conn.context.personal !== true || !conn.context.negotiatedCaps.includes(BOT_CAP_PERSONAL))) return false;
    if (isBotDshWriteTool(entry.confirmation.toolName)) {
      const target = botDshApprovalTarget(entry.confirmation);
      if (!this.isCurrentDshConnection(conn.context) || !target || active.dshAccess?.context !== conn.context
        || !active.dshAccess.hosts.has(target.hostId) || (decision.approved && decision.grantScope === "turn")) return false;
    }

    this.updateActive(a => ({
      ...a,
      pendingConfirmations: a.pendingConfirmations.map(c =>
        c.confirmation.confirmId === confirmId ? { ...c, submitting: true, error: undefined } : c,
      ),
    }));

    try {
      await conn.rpc("bot/confirm/respond", {
        confirmId: entry.confirmation.confirmId,
        turnId: entry.confirmation.turnId,
        toolCallId: entry.confirmation.toolCallId,
        argsDigest: entry.confirmation.argsDigest,
        decision,
      });
      if (!this.isCurrentAuthorizedConnection(conn)) return false;
      this.retireApproval(entry.confirmation.turnId, confirmId);
      this.updateActive(a => ({
        ...a,
        pendingConfirmations: a.pendingConfirmations.filter(c => c.confirmation.confirmId !== confirmId),
      }));
      return true;
    } catch (error) {
      const botErr = error instanceof BotError ? error : new BotError("internal/error", String(error));
      if (!this.isCurrentAuthorizedConnection(conn)) return false;
      const terminal =
        botErr.code === "confirm/already-consumed" ||
        botErr.code === "confirm/expired" ||
        botErr.code === "confirm/closed" ||
        botErr.code === "confirm/not-found";
      if (terminal) this.retireApproval(entry.confirmation.turnId, confirmId);
      this.updateActive(a => ({
        ...a,
        pendingConfirmations: terminal
          ? a.pendingConfirmations.filter(c => c.confirmation.confirmId !== confirmId)
          : a.pendingConfirmations.map(c =>
              c.confirmation.confirmId === confirmId
                ? { ...c, submitting: false, error: botErrorMessage(botErr, "无法核实确认结果，请查看原记录。") }
                : c,
            ),
      }));
      return false;
    }
  }

  async refreshModelOptions(): Promise<void> {
    const conn = this.connection;
    if (!conn || !supportsBotModelOptions(conn.context) || !this.isCurrentAuthorizedConnection(conn)
      || this.snapshot.active?.savingModel) return;

    const request = ++this.modelOptionsRequest;
    const isCurrent = () => this.modelOptionsRequest === request && this.isCurrentAuthorizedConnection(conn);
    this.updateActive(a => ({ ...a, loadingModelOptions: true, modelOptionsError: null }));
    try {
      const raw = await conn.rpc("bot/model/options", {});
      if (!isCurrent()) return;
      const options = parseBotModelOptions(raw);
      if (!options) throw new Error("模型设置响应无效，请重试");
      const hasReasoning = conn.context.negotiatedCaps.includes(BOT_CAP_REASONING);
      this.updateActive(a => ({
        ...a,
        ...options,
        modelEfforts: hasReasoning ? options.modelEfforts : {},
        selectedReasoningEffort: hasReasoning ? options.selectedReasoningEffort : null,
        loadingModelOptions: false,
      }));
    } catch (error) {
      if (!isCurrent()) return;
      this.updateActive(a => ({
        ...a,
        loadingModelOptions: false,
        modelOptionsError: error instanceof BotError
          ? humanizeBotRpcError(error.code, error.message)
          : error instanceof Error ? error.message : "读取模型设置失败",
      }));
    }
  }

  async setModel(model: string, reasoningEffort?: string): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !this.isCurrentAuthorizedConnection(conn)
      || active.loadingModelOptions || active.modelOptionsError !== null || active.savingModel) return false;
    if (!isBotChatModelId(model) || (active.modelCatalog.length > 0 && !active.modelCatalog.includes(model))) {
      this.updateActive(a => ({ ...a, lastError: "所选模型不在该 Bot 的允许白名单内" }));
      return false;
    }
    const negotiated = conn.context.negotiatedCaps.includes(BOT_CAP_REASONING);
    let effort: BotReasoningEffort | undefined;
    if (reasoningEffort !== undefined) {
      if (!negotiated || !isBotReasoningEffort(reasoningEffort) || !active.modelEfforts[model]?.includes(reasoningEffort)) {
        this.updateActive(a => ({ ...a, lastError: "所选模型不支持该思考强度" }));
        return false;
      }
      effort = reasoningEffort;
    }
    this.updateActive(a => ({ ...a, savingModel: true, lastError: null }));
    try {
      const res = (await conn.rpc("bot/model/set", {
        model,
        ...(effort === undefined ? {} : { reasoningEffort: effort }),
      })) as { model?: string; reasoningEffort?: unknown };
      if (!this.isCurrentAuthorizedConnection(conn)) return false;
      const applied = typeof res?.model === "string" && res.model !== "" ? res.model : model;
      if (!isBotChatModelId(applied)) throw new BotError("protocol/bad-frame", "无效的对话模型");
      this.updateActive(a => ({
        ...a,
        selectedModel: applied,
        selectedReasoningEffort: negotiated && isBotReasoningEffort(res?.reasoningEffort)
          && a.modelEfforts[applied]?.includes(res.reasoningEffort) ? res.reasoningEffort : null,
        savingModel: false,
      }));
      return true;
    } catch (error) {
      if (!this.isCurrentAuthorizedConnection(conn)) return false;
      const botErr = error instanceof BotError ? error : null;
      this.updateActive(a => ({
        ...a,
        savingModel: false,
        lastError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "切换模型失败"),
      }));
      return false;
    }
  }

  async loadMoreHistory(): Promise<void> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen() || active.loadingHistory || !active.hasMoreHistory || !active.historyCursor) {
      return;
    }
    this.updateActive(a => ({ ...a, loadingHistory: true }));
    const targetThreadId = this.currentThreadId(conn);
    const clear = this.threadClears.get(targetThreadId);
    try {
      const page = (await conn.rpc("bot/history", {
        threadId: targetThreadId,
        cursor: active.historyCursor,
        limit: 40,
        ...historyOrder(conn.context),
      })) as BotHistoryPage;
      if (this.connection !== conn || clear !== this.threadClears.get(targetThreadId)) return;
      this.updateActive(a => {
        if ((a.activeThreadId ?? conn.context.threadId) !== targetThreadId) return { ...a, loadingHistory: false };
        return {
          ...a,
          messages: mergeHistoryItems(a.messages, page.items, historyOrder(conn.context) ? "prepend" : "append"),
          historyCursor: page.nextCursor,
          hasMoreHistory: page.hasMore,
          loadingHistory: false,
        };
      });
      void this.refreshPrivateRecords();
    } catch (error) {
      if (this.connection !== conn || clear !== this.threadClears.get(targetThreadId)) return;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleThreadHistoryDenied(conn, targetThreadId);
        return;
      }
      this.updateActive(a => ({
        ...a,
        loadingHistory: false,
        lastError: botErrorMessage(error instanceof Error ? error : undefined, "加载历史记录失败"),
      }));
    }
  }

  /**
   * `bot/history` refused for a topic on a live connection (e.g. its space was revoked): drop the topic's in-memory
   * messages and derived state, its offline cache and the space caches, and say so instead of showing old content.
   */
  private handleThreadHistoryDenied(conn: BotConnectionHandle, threadId: string): void {
    const active = this.snapshot.active;
    if (!active || this.connection !== conn) return;
    this.threadStates.delete(threadId);
    this.trackedByThread.delete(threadId);
    this.options.cache.retireThreads(active.nodeId, active.botId, [threadId]);
    if (threadId === (active.activeThreadId ?? conn.context.threadId)) {
      this.dropPrivateRecords();
      this.deliverableCache.clear();
      this.sentAttachmentThumbnails.clear();
      const nextPreviews = { ...(this.snapshot.recentPreviews ?? {}) };
      if (threadId === conn.context.threadId && delete nextPreviews[botPrefKey(active.nodeId, active.botId)]) {
        this.publish({ ...this.snapshot, recentPreviews: nextPreviews });
      }
      this.updateActive(a => ((a.activeThreadId ?? conn.context.threadId) !== threadId ? a : {
        ...a,
        messages: [],
        historyCursor: null,
        hasMoreHistory: false,
        historyLoaded: true,
        loadingHistory: false,
        streaming: a.streaming?.threadId === threadId ? null : a.streaming,
        pendingConfirmations: a.pendingConfirmations.filter(entry => !this.isApprovalInThread(entry.confirmation.turnId, threadId)),
        inFlightRequest: a.inFlightRequest?.threadId === threadId ? null : a.inFlightRequest,
        turnRecovery: a.turnRecovery?.request.threadId === threadId ? null : a.turnRecovery,
        deliverables: [],
        computerTurnRecords: [],
        lastError: BOT_SPACE_UNAVAILABLE_TEXT,
      }));
    }
    if (supportsBotSpaces(conn.context)) this.spaces.markScopeDenied();
  }

  private readonly connectorSlotRevisions = new Map<string, number>();
  private readonly connectorChangedListeners = new Set<(frame: BotConnectorChangedFrame) => void>();

  subscribeConnectorChanged(listener: (frame: BotConnectorChangedFrame) => void): () => void {
    this.connectorChangedListeners.add(listener);
    return () => { this.connectorChangedListeners.delete(listener); };
  }

  getConnectorOpStorage(): Pick<KeyValueStore, "get" | "set" | "delete"> | undefined {
    return this.options.personalStorage;
  }

  isCurrentConnectorAccess(context: BotContextV1): boolean {
    return this.connection?.context === context
      && !context.multiUserGroups
      && context.connectorAccess === true
      && this.isCurrentCapabilityConnection(BOT_CAP_CONNECTOR_ACCESS)
      && Math.min(context.leaseExpiresAt, context.policyExpiresAt) > this.now();
  }

  async connectorAccess(
    context: BotContextV1,
    request: BotConnectorAccessRequest,
    signal?: AbortSignal,
  ): Promise<BotConnectorAccessResponse> {
    const conn = this.connection;
    const current = () => this.connection === conn && this.isCurrentConnectorAccess(context);
    if (!conn || !current()) throw new BotError("capability/unavailable", "Connector access requires the current Bot connection");
    const parsed = parseBotConnectorAccessRequest(request);
    if (!parsed || (parsed.action === "list" && parsed.view !== "apps")
      || (parsed.action === "preview" && parsed.change.kind === "exception")) {
      throw new BotError("protocol/args-invalid", "Invalid account connector access request");
    }
    const assertCurrent = () => {
      if (signal?.aborted || !current()) throw new BotError("turn/cancelled", "Connector connection changed");
    };
    if (parsed.action === 'apply') this.retireReadResults();
    assertCurrent();
    let raw: unknown;
    try {
      raw = await conn.rpc("bot/connector/access", parsed, { signal });
    } catch (error) {
      if (error instanceof BotError && (error.code === "authority/unavailable" || error.code === "auth/expired")) throw error;
      assertCurrent();
      throw error;
    }
    assertCurrent();
    const result = parseBotConnectorAccessResponse(raw);
    if (!result || result.action !== parsed.action
      || (result.action === "list" && result.items.some(item => "botId" in item))
      || (result.action === "preview" && [result.before, result.after].some(item => "kind" in item && item.kind === "exception"))
      || ("operationId" in parsed && (!("operationId" in result) || result.operationId !== parsed.operationId))) {
      throw new BotError("protocol/bad-frame", "Invalid connector access response");
    }
    return result;
  }

  isCurrentGoogleConnection(context: BotContextV1): boolean {
    return this.isCurrentAppConnection("google", context);
  }

  async googleConnection(
    context: BotContextV1,
    request: BotGoogleConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotGoogleConnectionResponse> {
    return this.appConnectionRpc("google", context,
      parseBotGoogleConnectionRequest(request), parseBotGoogleConnectionResponse, signal);
  }

  isCurrentCliConnection(context: BotContextV1): boolean {
    return this.isCurrentAppConnection("cli", context);
  }

  async cliConnection(
    context: BotContextV1,
    request: BotCliConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotCliConnectionResponse> {
    return this.appConnectionRpc("cli", context,
      parseBotCliConnectionRequest(request), parseBotCliConnectionResponse, signal);
  }

  isCurrentMcpConnection(context: BotContextV1): boolean {
    return this.isCurrentAppConnection("mcp", context);
  }

  async mcpConnection(
    context: BotContextV1,
    request: BotMcpConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotMcpConnectionResponse> {
    return this.appConnectionRpc("mcp", context,
      parseBotMcpConnectionRequest(request),
      value => parseBotMcpConnectionResponse(value, context.negotiatedCaps.includes(BOT_CAP_MCP_TOOL_DIRECTORY)), signal);
  }

  isCurrentMailConnection(context: BotContextV1): boolean {
    return this.isCurrentAppConnection("mail", context);
  }

  async mailConnection(
    context: BotContextV1,
    request: BotMailConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotMailConnectionResponse> {
    return this.appConnectionRpc("mail", context,
      parseBotMailConnectionRequest(request), parseBotMailConnectionResponse, signal);
  }

  async refreshTaskSources(context: BotContextV1): Promise<void> {
    const active = this.snapshot.active;
    if (this.connection && active && !active.inFlightRequest && !active.streaming && !active.loadingHistory
      && this.taskDispatchContext() === context && active.messages.some(m => m.messageId.startsWith("local:"))) {
      await this.refreshRecoveryHistory(this.connection);
    }
  }

  private taskMainThread(context: BotContextV1): boolean {
    const active = this.snapshot.active;
    const thread = context.threadId;
    return active?.activeThreadId === thread && !thread.startsWith("group:") && !this.spaces.threadSpace(thread)
      && !this.spaces.sendTarget(thread) && active.threads.some(t => t.threadId === thread && t.isMain && !t.archived);
  }

  taskDispatchContext(): BotContextV1 | null {
    const conn = this.connection;
    const active = this.snapshot.active;
    const context = active?.context;
    if (!conn || !context || !this.foreground || !this.taskMainThread(context) || !supportsBotTasksView(context) || !supportsBotTasksExecute(context)
      || (active.dshAccess?.context === context && !active.dshAccess.hosts.size)
      || active.tasks.degradedReason === "no_permission" || active.tasks.degradedReason === "revoked"
      || Math.min(context.leaseExpiresAt, context.policyExpiresAt) <= this.now()
      || !this.isCurrentTaskScope(conn, context, context.threadId, botTaskScopeKey(context, context.threadId))) return null;
    return context;
  }

  private supportsCommandRead(context: BotContextV1) {
    return supportsBotTasksView(context) && supportsBotTasksExecute(context)
      && context.taskAnchors === true && context.taskCommandRead === true
      && context.negotiatedCaps.includes(BOT_CAP_TASK_ANCHORS) && context.negotiatedCaps.includes(BOT_CAP_TASK_COMMAND_READ)
      && Math.min(context.leaseExpiresAt,context.policyExpiresAt) > this.now();
  }

  async taskRequest(context: BotContextV1, method: TaskRpcMethod, args: Record<string, unknown>, signal?: AbortSignal) {
    const conn = this.connection;
    const requiresView = isTaskViewRpcMethod(method)
      || (method === "bot/task/context/read" && args.taskId !== undefined);
    const requiresExecute = isTaskExecuteRpcMethod(method);
    const requiresFiles = isTaskFileRpcMethod(method);
    const requiresQueue = isTaskQueueRpcMethod(method);
    const hasCaps = supportsBotTasks(context)
      && (method !== "bot/task/command/get" || this.supportsCommandRead(context))
      && (!requiresView || supportsBotTasksView(context))
      && (!requiresExecute || supportsBotTasksExecute(context))
      && (!requiresFiles || supportsBotTaskFiles(context))
      && (!requiresQueue || supportsBotTaskQueue(context))
      && (method !== "bot/task/queue/submit" || supportsBotTaskQueueSubmit(context));
    if (
      !conn
      || signal?.aborted
      || !hasCaps
      || !this.isCurrentDshConnection(context)
      || !this.isCurrentCapabilityConnection(BOT_CAP_TASKS, conn)
    ) {
      throw new BotError("capability/unavailable");
    }
    const threadId = this.currentThreadId(conn);
    if (!threadId || threadId.startsWith("group:")) {
      throw new BotError("capability/unavailable");
    }
    const result = await conn.rpc(method, { ...args, threadId }, { signal });
    if (
      signal?.aborted
      || this.connection !== conn
      || !this.isCurrentDshConnection(context)
      || !this.isCurrentCapabilityConnection(BOT_CAP_TASKS, conn)
      || threadId !== this.currentThreadId(conn)
    ) {
      throw new BotError("turn/cancelled");
    }
    if (method === "bot/task/command/get" && !this.supportsCommandRead(context)) throw new BotError("capability/unavailable");
    if (result && typeof result === "object" && "commandAnchors" in result
      && (method !== "bot/task/get" || !supportsBotTasksView(context) || !supportsBotTasksExecute(context)
        || context.taskAnchors !== true || !context.negotiatedCaps.includes(BOT_CAP_TASK_ANCHORS))) {
      throw new BotError("protocol/bad-frame", "未协商任务历史查证");
    }
    if (!context.negotiatedCaps.includes(BOT_CAP_TASK_REFUSAL) && hasTaskRefusal(result)) {
      throw new BotError("protocol/bad-frame", "未协商任务拒绝回执");
    }
    if ((!supportsBotTasksView(context) || !supportsBotTasksExecute(context) || !context.negotiatedCaps.includes(BOT_CAP_TASK_BIND_REFUSAL)) && hasTaskBindRefusal(result)) {
      throw new BotError("protocol/bad-frame", "未协商任务绑定拒绝回执");
    }
    return result;
  }

  private bumpAllTaskEpochs(): void {
    this.bumpTaskDetailEpochs();
    this.taskWipeEpoch++;
    this.taskListEpoch++;
  }

  private bumpTaskDetailEpochs(): void {
    this.taskDispatch.reset();
    this.taskFiles.reset();
    this.taskQueue.reset();
    this.taskDetailEpoch++;
    this.taskEvidenceEpoch++;
    this.taskEventsEpoch++;
    this.taskReconcileEpoch++;
  }

  private buildTaskCacheScope(context: BotContextV1, threadId: string): BotTaskCacheScope | null {
    const owner = this.owner;
    const reg = this.registration;
    if (
      !owner
      || owner.platformId === null
      || !reg
      || context.registrationId !== reg.registrationId
      || context.authEpoch.registration !== reg.epoch
      || !context.managedSkillSpaceId
      || !threadId
      || threadId.startsWith("group:")
    ) {
      return null;
    }
    return {
      platformId: owner.platformId,
      platformOrigin: owner.platformOrigin,
      accountId: owner.accountId,
      loginSessionId: owner.loginSessionId,
      deviceId: owner.deviceId,
      deviceKeyFingerprint: owner.deviceKeyFingerprint,
      registrationId: reg.registrationId,
      registrationEpoch: reg.epoch,
      nodeId: context.nodeId,
      botId: context.botId,
      botGrantEpoch: context.authEpoch.botGrant,
      spaceId: context.managedSkillSpaceId,
      threadId,
    };
  }

  private activeTaskCacheScope(overrideThreadId?: string): BotTaskCacheScope | null {
    const active = this.snapshot.active;
    const owner = this.owner;
    const reg = this.registration;
    if (!active || !owner || owner.platformId === null || !reg) return null;
    if (active.context) {
      return this.buildTaskCacheScope(active.context, overrideThreadId ?? active.activeThreadId ?? active.context.threadId);
    }
    const cached = this.cachedTaskScope;
    if (
      cached
      && cached.platformId === owner.platformId
      && cached.platformOrigin === owner.platformOrigin
      && cached.accountId === owner.accountId
      && cached.loginSessionId === owner.loginSessionId
      && cached.deviceId === owner.deviceId
      && cached.deviceKeyFingerprint === owner.deviceKeyFingerprint
      && cached.registrationId === reg.registrationId
      && cached.registrationEpoch === reg.epoch
      && cached.nodeId === active.nodeId
      && cached.botId === active.botId
      && (overrideThreadId === undefined || cached.threadId === overrideThreadId)
    ) {
      return cached;
    }
    return null;
  }

  private hydrateTasksFromCache(
    nodeId: string,
    botId: string,
    expectedGrantEpoch?: number,
    threadId?: string,
  ): BotTasksSessionState | null {
    const snap = this.options.taskCache?.getLatestBotSnapshot(nodeId, botId, expectedGrantEpoch, threadId);
    if (!snap) return null;
    const owner = this.owner;
    const reg = this.registration;
    if (owner && owner.platformId !== null && reg) {
      this.cachedTaskScope = {
        platformId: owner.platformId,
        platformOrigin: owner.platformOrigin,
        accountId: owner.accountId,
        loginSessionId: owner.loginSessionId,
        deviceId: owner.deviceId,
        deviceKeyFingerprint: owner.deviceKeyFingerprint,
        registrationId: reg.registrationId,
        registrationEpoch: reg.epoch,
        nodeId,
        botId,
        botGrantEpoch: snap.botGrantEpoch,
        spaceId: snap.spaceId,
        threadId: snap.threadId,
      };
    }
    return {
      ...createEmptyBotTasksState({
        supported: true,
        baseSupported: true,
        executeSupported: false,
        degradedReason: "offline",
        snapshotSource: "cache",
        localDrafts: snap.drafts,
      }),
      knownHosts: hostsFromTaskItems(snap.items),
      items: snap.items,
      summaryItems: snap.items,
      loaded: true,
      syncedAt: snap.syncedAt,
    };
  }

  private createConnectedTasksState(context: BotContextV1, threadId: string): BotTasksSessionState {
    const supported = supportsBotTasksView(context);
    const cacheScope = supported ? this.buildTaskCacheScope(context, threadId) : null;
    this.cachedTaskScope = cacheScope;
    const cachedSnap = cacheScope ? this.options.taskCache?.getScopeSnapshot(cacheScope) ?? null : null;
    return createEmptyBotTasksState({
      supported,
      baseSupported: supportsBotTasks(context),
      executeSupported: supportsBotTasksExecute(context),
      degradedReason: deriveTaskDegradedReason({
        context,
        connectionState: "connected",
        offlineReadOnly: false,
      }),
      scopeKey: botTaskScopeKey(context, threadId),
      localDrafts: cachedSnap?.drafts ?? {},
    });
  }

  private offlineTasksState(tasks: BotTasksSessionState): BotTasksSessionState {
    return {
      ...tasks,
      degradedReason: "offline",
      snapshotSource: tasks.items.length > 0 || tasks.detail !== null ? "cache" : tasks.snapshotSource,
      loading: false,
      loadingMore: false,
      detail: tasks.detail
        ? {
            ...tasks.detail,
            loading: false,
            reconciling: false,
            evidence: tasks.detail.evidence ? { ...tasks.detail.evidence, loading: false } : null,
            events: tasks.detail.events ? { ...tasks.detail.events, loading: false } : null,
          }
        : null,
    };
  }

  private isCurrentTaskScope(
    conn: BotConnectionHandle,
    context: BotContextV1,
    threadId: string,
    scopeKey: string,
  ): boolean {
    const active = this.snapshot.active;
    return this.connection === conn
      && active !== null
      && active.connectionState === "connected"
      && !active.offlineReadOnly
      && active.context === context
      && this.isCurrentDshConnection(context)
      && supportsBotTasksView(context)
      && this.currentThreadId(conn) === threadId
      && active.tasks.scopeKey === scopeKey;
  }

  private handleTaskPermissionDenied(taskId: string | null, error: BotError): void {
    this.taskQueue.forget();
    const message = humanizeBotRpcError(error.code, error.message);
    if (taskId === null) {
      const active = this.snapshot.active;
      if (active) {
        this.options.taskCache?.retireBot(active.nodeId, active.botId);
      }
      this.cachedTaskScope = null;
      this.bumpAllTaskEpochs();
      this.updateActive(a => ({
        ...a,
        tasks: {
          ...createEmptyBotTasksState({
            supported: supportsBotTasksView(a.context),
            baseSupported: supportsBotTasks(a.context),
            executeSupported: supportsBotTasksExecute(a.context),
            degradedReason: "no_permission",
            scopeKey: a.tasks.scopeKey,
            hostFilter: a.tasks.hostFilter,
            stateFilter: a.tasks.stateFilter,
          }),
          error: message,
        },
      }));
      return;
    }
    const cacheScope = this.activeTaskCacheScope();
    if (cacheScope) {
      this.options.taskCache?.evictTask(cacheScope, taskId);
    }
    this.taskWipeEpoch++;
    this.bumpTaskDetailEpochs();
    this.updateActive(a => {
      const nextDrafts = { ...a.tasks.localDrafts };
      delete nextDrafts[taskId];
      return {
        ...a,
        tasks: {
          ...a.tasks,
          items: a.tasks.items.filter(item => item.taskId !== taskId),
          summaryItems: a.tasks.summaryItems.filter(item => item.taskId !== taskId),
          selectedTaskId: a.tasks.selectedTaskId === taskId ? null : a.tasks.selectedTaskId,
          detail: a.tasks.detail?.taskId === taskId ? null : a.tasks.detail,
          localDrafts: nextDrafts,
          error: message,
        },
      };
    });
  }

  async refreshTasks(options?: { hostId?: string | null; state?: BotTaskListFilter }): Promise<void> {
    const active = this.snapshot.active;
    if (!active) return;
    const hostFilter = options && "hostId" in options ? (options.hostId ?? null) : active.tasks.hostFilter;
    const stateFilter: BotTaskListFilter = options?.state ?? active.tasks.stateFilter;
    const conn = this.connection;
    const context = active.context;

    if (
      !conn
      || !conn.isOpen()
      || active.connectionState !== "connected"
      || active.offlineReadOnly
      || !context
      || conn.context !== context
      || !this.isCurrentDshConnection(context)
      || !supportsBotTasksView(context)
    ) {
      const degradedReason = deriveTaskDegradedReason({
        context,
        connectionState: active.connectionState,
        offlineReadOnly: active.offlineReadOnly,
      });
      this.updateActive(a => ({
        ...a,
        tasks: {
          ...a.tasks,
          hostFilter,
          stateFilter,
          supported: supportsBotTasksView(a.context),
          baseSupported: supportsBotTasks(a.context),
          executeSupported: supportsBotTasksExecute(a.context),
          degradedReason,
          loading: false,
          loadingMore: false,
          ...(degradedReason === "revoked"
            ? {
                snapshotSource: "none" as const,
                items: [],
                summaryItems: [],
                knownHosts: [],
                nextCursor: null,
                selectedTaskId: null,
                detail: null,
                localDrafts: {},
                loaded: false,
                syncedAt: null,
              }
            : {}),
        },
      }));
      return;
    }

    const threadId = this.currentThreadId(conn);
    const scopeKey = botTaskScopeKey(context, threadId);
    const epoch = ++this.taskListEpoch;

    this.updateActive(a => ({
      ...a,
      tasks: {
        ...a.tasks,
        supported: true,
        baseSupported: supportsBotTasks(context),
        executeSupported: supportsBotTasksExecute(context),
        degradedReason: deriveTaskDegradedReason({
          context,
          connectionState: "connected",
          offlineReadOnly: false,
        }),
        scopeKey,
        hostFilter,
        stateFilter,
        loading: true,
        loadingMore: false,
        error: null,
      },
    }));

    try {
      const args: Record<string, unknown> = { limit: 30 };
      if (hostFilter) args.hostId = hostFilter;
      if (stateFilter !== "all") args.state = stateFilter;
      const raw = await this.taskRequest(context, "bot/task/list", args);
      if (this.taskListEpoch !== epoch || !this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return;
      const parsed = parseBotTaskListResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "任务列表响应格式无效");
      if (parsed.items.some(item => item.originThreadId !== threadId || item.spaceId !== context.managedSkillSpaceId)) {
        throw new BotError("protocol/bad-frame", "任务列表包含跨话题或跨空间记录，已拒绝");
      }
      const isUnfiltered = hostFilter === null && stateFilter === "all";
      const completeUnfiltered = isUnfiltered && !parsed.nextCursor;
      let evictedOpenDetail = false;
      let nextItemsForCache: readonly BotTaskView[] = parsed.items;
      this.updateActive(a => {
        if (a.tasks.scopeKey !== scopeKey) return a;
        let nextItems: readonly BotTaskView[] = parsed.items;
        let nextDetail = a.tasks.detail;
        let nextSelectedTaskId = a.tasks.selectedTaskId;
        if (nextDetail) {
          const matched = parsed.items.find(item => item.taskId === nextDetail!.taskId);
          if (matched) {
            if (isNewerOrEqualTaskView(matched, nextDetail.task)) {
              nextDetail = syncDetailFromTaskView(nextDetail, matched, parsed.syncedAt);
            } else {
              nextItems = mergeTaskViewIntoList(parsed.items, nextDetail.task);
            }
          } else if (completeUnfiltered) {
            // Complete unfiltered list omitted the open task (e.g. host revoked): close stale detail immediately.
            nextDetail = null;
            nextSelectedTaskId = null;
            evictedOpenDetail = true;
          }
        }
        nextItemsForCache = nextItems;
        let nextDrafts = a.tasks.localDrafts;
        if (completeUnfiltered && Object.keys(nextDrafts).length > 0) {
          const liveIds = new Set(nextItems.map(item => item.taskId));
          const pruned: Record<string, BotTaskLocalDraft> = {};
          for (const [draftTaskId, draft] of Object.entries(nextDrafts)) {
            if (liveIds.has(draftTaskId)) pruned[draftTaskId] = draft;
          }
          nextDrafts = pruned;
        }
        const nextKnownHosts = completeUnfiltered
          ? hostsFromTaskItems(nextItems)
          : mergeKnownHosts(a.tasks.knownHosts, nextItems);
        const nextSummaryItems = isUnfiltered ? nextItems : a.tasks.summaryItems;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            snapshotSource: "live",
            items: nextItems,
            summaryItems: nextSummaryItems,
            knownHosts: nextKnownHosts,
            nextCursor: parsed.nextCursor ?? null,
            loading: false,
            loadingMore: false,
            loaded: true,
            syncedAt: parsed.syncedAt,
            error: null,
            selectedTaskId: nextSelectedTaskId,
            detail: nextDetail,
            localDrafts: nextDrafts,
          },
        };
      });
      if (isUnfiltered) {
        const cacheScope = this.buildTaskCacheScope(context, threadId);
        if (cacheScope) {
          this.cachedTaskScope = cacheScope;
          this.options.taskCache?.recordListSnapshot(cacheScope, this.snapshot.active?.tasks.items ?? nextItemsForCache, parsed.syncedAt, {
            completeUnfiltered,
          });
        }
      }
      if (evictedOpenDetail) {
        this.bumpTaskDetailEpochs();
      }
    } catch (error) {
      if (this.taskListEpoch !== epoch || !this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(null, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "读取任务列表失败");
      this.updateActive(a => ({
        ...a,
        tasks: {
          ...a.tasks,
          loading: false,
          loadingMore: false,
          error: message,
        },
      }));
    }
  }

  async loadMoreTasks(): Promise<void> {
    const active = this.snapshot.active;
    const conn = this.connection;
    const context = active?.context;
    if (
      !active
      || !conn
      || !context
      || conn.context !== context
      || active.tasks.loading
      || active.tasks.loadingMore
      || !active.tasks.nextCursor
    ) {
      return;
    }
    const threadId = this.currentThreadId(conn);
    const scopeKey = botTaskScopeKey(context, threadId);
    if (!this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return;

    const cursor = active.tasks.nextCursor;
    const { hostFilter, stateFilter } = active.tasks;
    const epoch = ++this.taskListEpoch;
    this.updateActive(a => ({
      ...a,
      tasks: {
        ...a.tasks,
        loadingMore: true,
        error: null,
      },
    }));

    try {
      const args: Record<string, unknown> = { cursor, limit: 30 };
      if (hostFilter) args.hostId = hostFilter;
      if (stateFilter !== "all") args.state = stateFilter;
      const raw = await this.taskRequest(context, "bot/task/list", args);
      if (this.taskListEpoch !== epoch || !this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return;
      const parsed = parseBotTaskListResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "任务列表分页响应格式无效");
      if (parsed.items.some(item => item.originThreadId !== threadId || item.spaceId !== context.managedSkillSpaceId)) {
        throw new BotError("protocol/bad-frame", "任务列表包含跨话题或跨空间记录，已拒绝");
      }
      let nextItemsForCache: readonly BotTaskView[] = [];
      const isUnfiltered = hostFilter === null && stateFilter === "all";
      this.updateActive(a => {
        if (a.tasks.scopeKey !== scopeKey) return a;
        let nextItems: readonly BotTaskView[] = mergeTaskListPage(a.tasks.items, parsed.items);
        let nextDetail = a.tasks.detail;
        if (nextDetail) {
          const matched = parsed.items.find(item => item.taskId === nextDetail!.taskId);
          if (matched) {
            if (isNewerOrEqualTaskView(matched, nextDetail.task)) {
              nextDetail = syncDetailFromTaskView(nextDetail, matched, parsed.syncedAt);
            } else {
              nextItems = mergeTaskViewIntoList(nextItems, nextDetail.task);
            }
          }
        }
        nextItemsForCache = nextItems;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            snapshotSource: "live",
            items: nextItems,
            summaryItems: isUnfiltered ? nextItems : a.tasks.summaryItems,
            knownHosts: mergeKnownHosts(a.tasks.knownHosts, parsed.items),
            nextCursor: parsed.nextCursor ?? null,
            loadingMore: false,
            loaded: true,
            syncedAt: parsed.syncedAt,
            error: null,
            detail: nextDetail,
          },
        };
      });
      if (isUnfiltered && nextItemsForCache.length > 0) {
        const cacheScope = this.buildTaskCacheScope(context, threadId);
        if (cacheScope) {
          this.cachedTaskScope = cacheScope;
          this.options.taskCache?.recordListSnapshot(cacheScope, this.snapshot.active?.tasks.items ?? nextItemsForCache, parsed.syncedAt, {
            completeUnfiltered: !parsed.nextCursor,
          });
        }
      }
    } catch (error) {
      if (this.taskListEpoch !== epoch || !this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return;
      if (error instanceof BotError && error.code === "dsh/target-changed") {
        this.updateActive(a => ({
          ...a,
          tasks: {
            ...a.tasks,
            nextCursor: null,
            loadingMore: false,
            error: null,
          },
        }));
        await this.refreshTasks();
        return;
      }
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(null, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "加载更多任务失败");
      this.updateActive(a => ({
        ...a,
        tasks: {
          ...a.tasks,
          loadingMore: false,
          error: message,
        },
      }));
    }
  }

  async setTaskFilters(filters: { hostId?: string | null; state?: BotTaskListFilter }): Promise<void> {
    const active = this.snapshot.active;
    if (!active) return;
    const hostFilter = "hostId" in filters ? (filters.hostId ?? null) : active.tasks.hostFilter;
    const stateFilter: BotTaskListFilter = filters.state ?? active.tasks.stateFilter;
    this.updateActive(a => ({
      ...a,
      tasks: {
        ...a.tasks,
        hostFilter,
        stateFilter,
        nextCursor: null,
        error: null,
      },
    }));
    await this.refreshTasks({ hostId: hostFilter, state: stateFilter });
  }

  closeTaskDetail(): void {
    this.bumpTaskDetailEpochs();
    this.updateActive(a =>
      a.tasks.selectedTaskId === null && a.tasks.detail === null
        ? a
        : {
            ...a,
            tasks: {
              ...a.tasks,
              selectedTaskId: null,
              detail: null,
            },
          },
    );
  }

  async openTaskDetail(taskId: string, matchesOrigin?: (task: BotTaskView) => boolean): Promise<void> {
    const active = this.snapshot.active;
    if (!active) return;
    const conn = this.connection;
    const context = active.context;
    const cached = active.tasks.items.find(item => item.taskId === taskId) ?? null;
    const existingDetail = active.tasks.detail?.taskId === taskId ? active.tasks.detail : null;
    const threadId = conn ? this.currentThreadId(conn) : (active.activeThreadId ?? "");
    const scopeKey = context ? botTaskScopeKey(context, threadId) : null;
    const canFetch = Boolean(
      conn
      && context
      && scopeKey
      && this.isCurrentTaskScope(conn, context, threadId, scopeKey),
    );

    this.bumpTaskDetailEpochs();
    const detailEpoch = this.taskDetailEpoch;
    const eventsEpoch = this.taskEventsEpoch;
    const evidenceEpoch = this.taskEvidenceEpoch;

    if (!canFetch) {
      if (matchesOrigin || active.connectionState === "revoked" || active.tasks.degradedReason === "revoked") {
        return;
      }
      const isOffline = !conn
        || !conn.isOpen()
        || active.connectionState !== "connected"
        || active.offlineReadOnly;
      let cachedDetail: CachedBotTaskDetailSnapshot | null = null;
      if (isOffline && this.options.taskCache) {
        const cacheScope = this.activeTaskCacheScope();
        if (cacheScope) {
          cachedDetail = this.options.taskCache.getScopeSnapshot(cacheScope)?.details[taskId] ?? null;
        }
        if (!cachedDetail) {
          const dirEntry = this.snapshot.bots.find(b => b.nodeId === active.nodeId && b.bot.botId === active.botId);
          const cachedEntry = this.snapshot.cachedBots.find(b => b.nodeId === active.nodeId && b.botId === active.botId);
          const expectedGrantEpoch = active.context?.authEpoch.botGrant ?? dirEntry?.grantEpoch ?? cachedEntry?.grantEpoch;
          // Only serve a detail cached under the thread the user is looking at.
          const viewThreadId = active.activeThreadId ?? this.cachedTaskScope?.threadId;
          const latestSnap = viewThreadId
            ? this.options.taskCache.getLatestBotSnapshot(active.nodeId, active.botId, expectedGrantEpoch, viewThreadId)
            : null;
          const candidate = latestSnap?.details[taskId] ?? null;
          cachedDetail = candidate && candidate.task.originThreadId === viewThreadId ? candidate : null;
        }
      }
      if (existingDetail || cachedDetail || cached) {
        const baseTask = existingDetail?.task ?? cachedDetail?.task ?? cached!;
        const resolvedTask = cached && isNewerOrEqualTaskView(cached, baseTask)
          ? cached
          : (cachedDetail && isNewerOrEqualTaskView(cachedDetail.task, baseTask) ? cachedDetail.task : baseTask);
        const seed: BotTaskDetailState = existingDetail
          ? {
              ...existingDetail,
              task: resolvedTask,
              commands: existingDetail.commands.length > 0 ? existingDetail.commands : (cachedDetail?.commands ?? existingDetail.commands),
              pendingHints: existingDetail.pendingHints.length > 0 ? existingDetail.pendingHints : (cachedDetail?.pendingHints ?? existingDetail.pendingHints),
              files: existingDetail.files.length > 0 ? existingDetail.files : (cachedDetail?.files ?? existingDetail.files),
              syncedAt: Math.max(existingDetail.syncedAt, cachedDetail?.syncedAt ?? 0, resolvedTask.syncedAt),
              loading: false,
              reconciling: false,
            }
          : cachedDetail
            ? {
                taskId,
                task: resolvedTask,
                commands: cachedDetail.commands,
                pendingHints: cachedDetail.pendingHints,
                files: cachedDetail.files,
                syncedAt: cachedDetail.syncedAt,
                loading: false,
                reconciling: false,
                reconcileMessage: null,
                error: null,
                evidence: null,
                events: null,
              }
            : {
                taskId,
                task: resolvedTask,
                commands: resolvedTask.latestCommand ? [resolvedTask.latestCommand] : [],
                pendingHints: [],
                files: [],
                syncedAt: resolvedTask.syncedAt,
                loading: false,
                reconciling: false,
                reconcileMessage: null,
                error: null,
                evidence: null,
                events: null,
              };
        this.updateActive(a => ({
          ...a,
          tasks: {
            ...a.tasks,
            ...(isOffline ? { degradedReason: "offline" as const, snapshotSource: "cache" as const } : {}),
            selectedTaskId: taskId,
            detail: seed,
          },
        }));
      }
      return;
    }

    const initialDetail: BotTaskDetailState | null = matchesOrigin ? null : existingDetail
      ? {
          ...existingDetail,
          task: cached ?? existingDetail.task,
          loading: true,
          error: null,
        }
      : cached
        ? {
            taskId,
            task: cached,
            commands: cached.latestCommand ? [cached.latestCommand] : [],
            pendingHints: [],
            files: [],
            syncedAt: cached.syncedAt,
            loading: true,
            reconciling: false,
            reconcileMessage: null,
            error: null,
            evidence: null,
            events: null,
          }
        : null;

    this.updateActive(a => ({
      ...a,
      tasks: {
        ...a.tasks,
        selectedTaskId: taskId,
        detail: initialDetail,
        error: null,
      },
    }));

    const isCurrent = () => this.taskDetailEpoch === detailEpoch
      && this.snapshot.active?.tasks.selectedTaskId === taskId
      && this.isCurrentTaskScope(conn!, context!, threadId, scopeKey!);

    try {
      const rawDetail = await this.taskRequest(context!, "bot/task/get", { taskId });
      if (!isCurrent()) return;
      const detailRes = parseBotTaskGetResponse(rawDetail);
      if (
        !detailRes
        || detailRes.task.taskId !== taskId
        || detailRes.task.originThreadId !== threadId
        || detailRes.task.spaceId !== context!.managedSkillSpaceId
        || (matchesOrigin && !matchesOrigin(detailRes.task))
      ) {
        throw new BotError("protocol/bad-frame", "任务详情响应无效或作用域不匹配");
      }

      this.updateActive(a => {
        if (a.tasks.selectedTaskId !== taskId || a.tasks.scopeKey !== scopeKey) return a;
        const prev = a.tasks.detail?.taskId === taskId ? a.tasks.detail : null;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            snapshotSource: "live",
            items: mergeTaskViewIntoList(a.tasks.items, detailRes.task),
            summaryItems: a.tasks.summaryItems.length > 0
              ? mergeTaskViewIntoList(a.tasks.summaryItems, detailRes.task)
              : a.tasks.summaryItems,
            knownHosts: mergeKnownHosts(a.tasks.knownHosts, [detailRes.task]),
            detail: {
              taskId,
              task: detailRes.task,
              commandAnchors: detailRes.commandAnchors,
              commands: detailRes.commands,
              pendingHints: detailRes.pendingHints,
              files: detailRes.files,
              syncedAt: detailRes.syncedAt,
              loading: true,
              reconciling: prev?.reconciling ?? false,
              reconcileMessage: prev?.reconcileMessage ?? null,
              error: null,
              evidence: prev?.evidence
                ? { ...prev.evidence, loading: true, error: null }
                : null,
              events: prev?.events
                ? { ...prev.events, loading: true, error: null }
                : null,
            },
          },
        };
      });
      const openCacheScope = this.buildTaskCacheScope(context!, threadId);
      if (openCacheScope) {
        this.cachedTaskScope = openCacheScope;
        this.options.taskCache?.recordDetailSnapshot(openCacheScope, {
          task: this.snapshot.active?.tasks.detail?.taskId === detailRes.task.taskId ? this.snapshot.active.tasks.detail.task : detailRes.task,
          commands: this.snapshot.active?.tasks.detail?.taskId === detailRes.task.taskId ? this.snapshot.active.tasks.detail.commands : detailRes.commands,
          pendingHints: detailRes.pendingHints,
          files: detailRes.files,
          syncedAt: detailRes.syncedAt,
        });
      }

      await Promise.all([
        this.fetchTaskEventsIntoDetail(
          conn!,
          context!,
          threadId,
          scopeKey!,
          taskId,
          detailEpoch,
          eventsEpoch,
          0,
          true,
          null,
        ),
        this.fetchTaskEvidenceIntoDetail(
          conn!,
          context!,
          threadId,
          scopeKey!,
          taskId,
          detailRes.task.contextId,
          detailEpoch,
          evidenceEpoch,
        ),
      ]);
      // Read-only: the node-held follow-ups of this task (never stages, edits, withdraws or submits).
      if (isCurrent() && supportsBotTaskQueue(context!)) void this.taskQueue.list(taskId);

      if (isCurrent()) {
        this.updateActive(a =>
          a.tasks.detail?.taskId === taskId
            ? {
                ...a,
                tasks: {
                  ...a.tasks,
                  detail: { ...a.tasks.detail, loading: false },
                },
              }
            : a,
        );
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(taskId, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "读取任务详情失败");
      this.updateActive(a => {
        if (a.tasks.selectedTaskId !== taskId) return a;
        if (a.tasks.detail?.taskId === taskId) {
          return {
            ...a,
            tasks: {
              ...a.tasks,
              detail: {
                ...a.tasks.detail,
                loading: false,
                error: message,
              },
            },
          };
        }
        return {
          ...a,
          tasks: {
            ...a.tasks,
            selectedTaskId: null,
            error: message,
          },
        };
      });
    }
  }

  async refreshTaskDetail(taskId?: string): Promise<void> {
    const active = this.snapshot.active;
    const targetTaskId = taskId ?? active?.tasks.selectedTaskId ?? null;
    if (!active || !targetTaskId || active.tasks.selectedTaskId !== targetTaskId) return;
    const conn = this.connection;
    const context = active.context;
    const threadId = conn ? this.currentThreadId(conn) : (active.activeThreadId ?? "");
    const scopeKey = context ? botTaskScopeKey(context, threadId) : null;

    if (!conn || !context || !scopeKey || !this.isCurrentTaskScope(conn, context, threadId, scopeKey)) {
      this.updateActive(a =>
        a.tasks.detail?.taskId === targetTaskId
          ? {
              ...a,
              tasks: {
                ...a.tasks,
                detail: { ...a.tasks.detail, loading: false },
              },
            }
          : a,
      );
      return;
    }

    const prevDetail = active.tasks.detail?.taskId === targetTaskId ? active.tasks.detail : null;
    const prevEvents = prevDetail?.events?.taskId === targetTaskId ? prevDetail.events : null;
    const prevEvidence = prevDetail?.evidence ?? null;

    const detailEpoch = ++this.taskDetailEpoch;
    const eventsEpoch = ++this.taskEventsEpoch;
    const evidenceEpoch = ++this.taskEvidenceEpoch;

    const isCurrent = () => this.taskDetailEpoch === detailEpoch
      && this.snapshot.active?.tasks.selectedTaskId === targetTaskId
      && this.isCurrentTaskScope(conn, context, threadId, scopeKey);

    this.updateActive(a =>
      a.tasks.detail?.taskId === targetTaskId
        ? {
            ...a,
            tasks: {
              ...a.tasks,
              detail: { ...a.tasks.detail, loading: true, error: null },
            },
          }
        : a,
    );

    try {
      const rawDetail = await this.taskRequest(context, "bot/task/get", { taskId: targetTaskId });
      if (!isCurrent()) return;
      const detailRes = parseBotTaskGetResponse(rawDetail);
      if (
        !detailRes
        || detailRes.task.taskId !== targetTaskId
        || detailRes.task.originThreadId !== threadId
        || detailRes.task.spaceId !== context.managedSkillSpaceId
      ) {
        throw new BotError("protocol/bad-frame", "任务详情响应无效或作用域不匹配");
      }

      const contextChanged = !prevEvidence
        || prevEvidence.contextId !== detailRes.task.contextId
        || prevEvidence.digest !== detailRes.task.contextDigest
        || prevEvidence.contextRevision !== detailRes.task.contextRevision;
      // task_events.seq is strictly monotonic across task revisions; only reset when empty or server demands resetRequired.
      const needFullEvents = !prevEvents || prevEvents.resetRequired;
      const afterSeq = needFullEvents ? 0 : prevEvents.nextSeq;

      this.updateActive(a => {
        if (a.tasks.selectedTaskId !== targetTaskId || a.tasks.scopeKey !== scopeKey) return a;
        const current = a.tasks.detail?.taskId === targetTaskId ? a.tasks.detail : null;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            snapshotSource: "live",
            items: mergeTaskViewIntoList(a.tasks.items, detailRes.task),
            summaryItems: a.tasks.summaryItems.length > 0
              ? mergeTaskViewIntoList(a.tasks.summaryItems, detailRes.task)
              : a.tasks.summaryItems,
            knownHosts: mergeKnownHosts(a.tasks.knownHosts, [detailRes.task]),
            detail: {
              taskId: targetTaskId,
              task: detailRes.task,
              commandAnchors: detailRes.commandAnchors,
              commands: detailRes.commands,
              pendingHints: detailRes.pendingHints,
              files: detailRes.files,
              syncedAt: detailRes.syncedAt,
              loading: true,
              reconciling: current?.reconciling ?? false,
              reconcileMessage: current?.reconcileMessage ?? null,
              error: null,
              evidence: current?.evidence
                ? { ...current.evidence, ...(contextChanged ? { loading: true, error: null } : {}) }
                : null,
              events: current?.events
                ? { ...current.events, loading: true, error: null }
                : null,
            },
          },
        };
      });
      const refreshCacheScope = this.buildTaskCacheScope(context, threadId);
      if (refreshCacheScope) {
        this.cachedTaskScope = refreshCacheScope;
        this.options.taskCache?.recordDetailSnapshot(refreshCacheScope, {
          task: this.snapshot.active?.tasks.detail?.taskId === detailRes.task.taskId ? this.snapshot.active.tasks.detail.task : detailRes.task,
          commands: this.snapshot.active?.tasks.detail?.taskId === detailRes.task.taskId ? this.snapshot.active.tasks.detail.commands : detailRes.commands,
          pendingHints: detailRes.pendingHints,
          files: detailRes.files,
          syncedAt: detailRes.syncedAt,
        });
      }

      const ops: Promise<void>[] = [
        this.fetchTaskEventsIntoDetail(
          conn,
          context,
          threadId,
          scopeKey,
          targetTaskId,
          detailEpoch,
          eventsEpoch,
          afterSeq,
          needFullEvents,
          prevEvents,
        ),
      ];
      if (contextChanged) {
        ops.push(
          this.fetchTaskEvidenceIntoDetail(
            conn,
            context,
            threadId,
            scopeKey,
            targetTaskId,
            detailRes.task.contextId,
            detailEpoch,
            evidenceEpoch,
          ),
        );
      }
      await Promise.all(ops);
      // Later queue changes arrive as `queue_item_updated` events; only an unread queue view is listed here.
      if (isCurrent() && supportsBotTaskQueue(context)) {
        const queue = this.snapshot.active ? currentTaskQueueState(this.snapshot.active.tasks) : null;
        if (!queue?.loaded || queue.stale) void this.taskQueue.list(targetTaskId);
      }

      if (isCurrent()) {
        this.updateActive(a =>
          a.tasks.detail?.taskId === targetTaskId
            ? {
                ...a,
                tasks: {
                  ...a.tasks,
                  detail: { ...a.tasks.detail, loading: false },
                },
              }
            : a,
        );
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(targetTaskId, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "刷新任务详情失败");
      this.updateActive(a =>
        a.tasks.detail?.taskId === targetTaskId
          ? {
              ...a,
              tasks: {
                ...a.tasks,
                detail: { ...a.tasks.detail, loading: false, error: message },
              },
            }
          : a,
      );
    }
  }

  private applyTaskEvents(scopeKey: string, page: BotTaskEventsResponse, replace: boolean, previous: BotTaskEventsState | null): void {
    const { taskId, revision, nextSeq, hasMore, resetRequired } = page;
    this.updateActive(a => {
      const detail = a.tasks.detail;
      if (detail?.taskId !== taskId || a.tasks.scopeKey !== scopeKey) return a;
      const base = replace ? null : detail.events ?? previous;
      const events: BotTaskEventsState = {
        taskId, revision, hasMore, resetRequired,
        events: mergeTaskEvents(base?.events ?? [], page.events),
        nextSeq: base ? Math.max(base.nextSeq, nextSeq) : nextSeq,
        loading: false,
        error: null,
      };
      return { ...a, tasks: { ...a.tasks, detail: { ...detail, events } } };
    });
    this.taskQueue.onEvents(taskId, page.events);
  }

  private async fetchTaskEventsIntoDetail(
    conn: BotConnectionHandle,
    context: BotContextV1,
    threadId: string,
    scopeKey: string,
    taskId: string,
    detailEpoch: number,
    eventsEpoch: number,
    afterSeq: number,
    replace: boolean,
    prevEvents: BotTaskEventsState | null,
  ): Promise<void> {
    const isCurrent = () => this.taskDetailEpoch === detailEpoch
      && this.taskEventsEpoch === eventsEpoch
      && this.snapshot.active?.tasks.detail?.taskId === taskId
      && this.isCurrentTaskScope(conn, context, threadId, scopeKey);

    try {
      const raw = await this.taskRequest(context, "bot/task/events", { taskId, afterSeq, limit: 30 });
      if (!isCurrent()) return;
      let parsed = parseBotTaskEventsResponse(raw);
      if (!parsed || parsed.taskId !== taskId) {
        throw new BotError("protocol/bad-frame", "任务事件流响应无效");
      }

      let isReplacement = replace;
      if (!replace && parsed.resetRequired) {
        const fullRaw = await this.taskRequest(context, "bot/task/events", { taskId, afterSeq: 0, limit: 30 });
        if (!isCurrent()) return;
        const fullParsed = parseBotTaskEventsResponse(fullRaw);
        if (!fullParsed || fullParsed.taskId !== taskId) {
          throw new BotError("protocol/bad-frame", "任务事件流全量刷新响应无效");
        }
        parsed = fullParsed;
        isReplacement = true;
      }

      this.applyTaskEvents(scopeKey, parsed, isReplacement, prevEvents);
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(taskId, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "读取任务事件流失败");
      this.updateActive(a => {
        const detail = a.tasks.detail;
        if (!detail || detail.taskId !== taskId) return a;
        const existing = detail.events;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            detail: {
              ...detail,
              events: existing
                ? { ...existing, loading: false, error: message }
                : {
                    taskId,
                    revision: detail.task.revision,
                    events: [],
                    nextSeq: 0,
                    hasMore: false,
                    resetRequired: false,
                    loading: false,
                    error: message,
                  },
            },
          },
        };
      });
    }
  }

  private async fetchTaskEvidenceIntoDetail(
    conn: BotConnectionHandle,
    context: BotContextV1,
    threadId: string,
    scopeKey: string,
    taskId: string,
    contextId: string,
    detailEpoch: number,
    evidenceEpoch: number,
  ): Promise<void> {
    const isCurrent = () => this.taskDetailEpoch === detailEpoch
      && this.taskEvidenceEpoch === evidenceEpoch
      && this.snapshot.active?.tasks.detail?.taskId === taskId
      && this.isCurrentTaskScope(conn, context, threadId, scopeKey);

    try {
      const raw = await this.taskRequest(context, "bot/task/context/read", { contextId, taskId, limit: 20 });
      if (!isCurrent()) return;
      const parsed = parseBotTaskContextReadResponse(raw);
      if (
        !parsed
        || parsed.items.some(msg => msg.threadId !== threadId || msg.spaceId !== context.managedSkillSpaceId)
      ) {
        throw new BotError("protocol/bad-frame", "任务证据上下文响应无效或作用域不匹配");
      }
      this.updateActive(a => {
        const detail = a.tasks.detail;
        if (!detail || detail.taskId !== taskId || a.tasks.scopeKey !== scopeKey) return a;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            detail: {
              ...detail,
              evidence: {
                contextId,
                contextRevision: parsed.revision,
                digest: parsed.digest,
                items: mergeEvidenceMessages([], parsed.items),
                deniedActions: parsed.deniedActions,
                nextCursor: parsed.nextCursor ?? null,
                loading: false,
                error: null,
              },
            },
          },
        };
      });
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(taskId, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "读取任务上下文证据失败");
      this.updateActive(a => {
        const detail = a.tasks.detail;
        if (!detail || detail.taskId !== taskId) return a;
        const existing = detail.evidence;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            detail: {
              ...detail,
              evidence: existing
                ? { ...existing, loading: false, error: message }
                : {
                    contextId,
                    contextRevision: detail.task.contextRevision,
                    digest: detail.task.contextDigest,
                    items: [],
                    deniedActions: detail.task.deniedActions,
                    nextCursor: null,
                    loading: false,
                    error: message,
                  },
            },
          },
        };
      });
    }
  }

  async loadMoreTaskEvidence(taskId?: string): Promise<void> {
    const active = this.snapshot.active;
    const conn = this.connection;
    const context = active?.context;
    const detail = active?.tasks.detail;
    const targetTaskId = taskId ?? detail?.taskId ?? active?.tasks.selectedTaskId ?? null;
    if (
      !active
      || !conn
      || !context
      || conn.context !== context
      || !detail
      || !targetTaskId
      || detail.taskId !== targetTaskId
    ) {
      return;
    }
    const evidence = detail.evidence;
    if (!evidence || evidence.loading || !evidence.nextCursor) return;

    const threadId = this.currentThreadId(conn);
    const scopeKey = botTaskScopeKey(context, threadId);
    if (!this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return;

    const detailEpoch = this.taskDetailEpoch;
    const evidenceEpoch = ++this.taskEvidenceEpoch;
    const isCurrent = () => this.taskDetailEpoch === detailEpoch
      && this.taskEvidenceEpoch === evidenceEpoch
      && this.snapshot.active?.tasks.detail?.taskId === targetTaskId
      && this.isCurrentTaskScope(conn, context, threadId, scopeKey);

    this.updateActive(a =>
      a.tasks.detail?.taskId === targetTaskId && a.tasks.detail.evidence
        ? {
            ...a,
            tasks: {
              ...a.tasks,
              detail: {
                ...a.tasks.detail,
                evidence: { ...a.tasks.detail.evidence, loading: true, error: null },
              },
            },
          }
        : a,
    );

    try {
      const raw = await this.taskRequest(context, "bot/task/context/read", {
        contextId: evidence.contextId,
        taskId: targetTaskId,
        cursor: evidence.nextCursor,
        limit: 20,
      });
      if (!isCurrent()) return;
      const parsed = parseBotTaskContextReadResponse(raw);
      if (
        !parsed
        || parsed.items.some(msg => msg.threadId !== threadId || msg.spaceId !== context.managedSkillSpaceId)
      ) {
        throw new BotError("protocol/bad-frame", "任务证据分页响应无效或作用域不匹配");
      }
      if (parsed.digest !== evidence.digest || parsed.revision !== evidence.contextRevision) {
        this.updateActive(a =>
          a.tasks.detail?.taskId === targetTaskId
            ? {
                ...a,
                tasks: {
                  ...a.tasks,
                  detail: { ...a.tasks.detail, evidence: null },
                },
              }
            : a,
        );
        await this.refreshTaskDetail(targetTaskId);
        return;
      }
      this.updateActive(a => {
        const curDetail = a.tasks.detail;
        if (!curDetail || curDetail.taskId !== targetTaskId || !curDetail.evidence) return a;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            detail: {
              ...curDetail,
              evidence: {
                ...curDetail.evidence,
                items: mergeEvidenceMessages(curDetail.evidence.items, parsed.items),
                deniedActions: parsed.deniedActions,
                nextCursor: parsed.nextCursor ?? null,
                loading: false,
                error: null,
              },
            },
          },
        };
      });
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof BotError && error.code === "dsh/target-changed") {
        this.updateActive(a =>
          a.tasks.detail?.taskId === targetTaskId
            ? {
                ...a,
                tasks: {
                  ...a.tasks,
                  detail: { ...a.tasks.detail, evidence: null },
                },
              }
            : a,
        );
        await this.refreshTaskDetail(targetTaskId);
        return;
      }
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(targetTaskId, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "加载更多证据失败");
      this.updateActive(a =>
        a.tasks.detail?.taskId === targetTaskId && a.tasks.detail.evidence
          ? {
              ...a,
              tasks: {
                ...a.tasks,
                detail: {
                  ...a.tasks.detail,
                  evidence: { ...a.tasks.detail.evidence, loading: false, error: message },
                },
              },
            }
          : a,
      );
    }
  }

  async loadMoreTaskEvents(taskId?: string): Promise<void> {
    const active = this.snapshot.active;
    const conn = this.connection;
    const context = active?.context;
    const detail = active?.tasks.detail;
    const targetTaskId = taskId ?? detail?.taskId ?? active?.tasks.selectedTaskId ?? null;
    if (
      !active
      || !conn
      || !context
      || conn.context !== context
      || !detail
      || !targetTaskId
      || detail.taskId !== targetTaskId
    ) {
      return;
    }
    const events = detail.events;
    if (!events || events.loading) return;

    const threadId = this.currentThreadId(conn);
    const scopeKey = botTaskScopeKey(context, threadId);
    if (!this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return;

    const detailEpoch = this.taskDetailEpoch;
    const eventsEpoch = ++this.taskEventsEpoch;
    const isCurrent = () => this.taskDetailEpoch === detailEpoch
      && this.taskEventsEpoch === eventsEpoch
      && this.snapshot.active?.tasks.detail?.taskId === targetTaskId
      && this.isCurrentTaskScope(conn, context, threadId, scopeKey);

    this.updateActive(a =>
      a.tasks.detail?.taskId === targetTaskId && a.tasks.detail.events
        ? {
            ...a,
            tasks: {
              ...a.tasks,
              detail: {
                ...a.tasks.detail,
                events: { ...a.tasks.detail.events, loading: true, error: null },
              },
            },
          }
        : a,
    );

    try {
      const raw = await this.taskRequest(context, "bot/task/events", {
        taskId: targetTaskId,
        afterSeq: events.nextSeq,
        limit: 30,
      });
      if (!isCurrent()) return;
      const parsed = parseBotTaskEventsResponse(raw);
      if (!parsed || parsed.taskId !== targetTaskId) {
        throw new BotError("protocol/bad-frame", "任务事件分页响应无效");
      }
      if (parsed.resetRequired) {
        this.updateActive(a =>
          a.tasks.detail?.taskId === targetTaskId
            ? {
                ...a,
                tasks: {
                  ...a.tasks,
                  detail: {
                    ...a.tasks.detail,
                    events: {
                      taskId: targetTaskId,
                      revision: parsed.revision,
                      events: [],
                      nextSeq: 0,
                      hasMore: false,
                      resetRequired: true,
                      loading: true,
                      error: null,
                    },
                  },
                },
              }
            : a,
        );
        await this.refreshTaskDetail(targetTaskId);
        return;
      }
      this.applyTaskEvents(scopeKey, parsed, false, events);
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(targetTaskId, error);
        return;
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "加载更多任务事件失败");
      this.updateActive(a =>
        a.tasks.detail?.taskId === targetTaskId && a.tasks.detail.events
          ? {
              ...a,
              tasks: {
                ...a.tasks,
                detail: {
                  ...a.tasks.detail,
                  events: { ...a.tasks.detail.events, loading: false, error: message },
                },
              },
            }
          : a,
      );
    }
  }

  private reviewingConflict = false;
  async reviewTaskConflict(taskId: string) {
    const active = this.snapshot.active;
    const detail = active?.tasks.detail;
    const context = active?.context;
    if (this.reviewingConflict || !context || !detail?.canReviewConflict || detail.taskId !== taskId) return;
    const epoch = this.taskDetailEpoch;
    const current = () => {
      const latest = this.snapshot.active;
      return this.taskDetailEpoch === epoch && latest?.context === context && latest.tasks.detail?.taskId === taskId
        && latest.tasks.detail.syncedAt === detail.syncedAt && latest.tasks.detail.canReviewConflict === true
        && latest.activeThreadId === active.activeThreadId && this.supportsCommandRead(context)
        && this.isCurrentDshConnection(context);
    };
    this.reviewingConflict = true;
    try {
      const conflictAudit = await this.taskDispatch.auditConflict(context,detail,current)
        .catch(() => "无法保存复核记录，保留锁定，勿重发");
      if (conflictAudit && current()) this.updateActive(a => ({ ...a, tasks: { ...a.tasks,
        detail: { ...a.tasks.detail!, conflictAudit } } }));
    } finally { this.reviewingConflict = false; }
  }

  /**
   * Explicit user-triggered status reconciliation (`bot/task/status`).
   * NEVER called automatically on connect, reconnect, or refresh, and NEVER calls `bot/task/send`.
   */
  async reconcileTaskStatus(
    taskId: string,
    commandId: string,
    requestId: string,
  ): Promise<BotTaskStatusReceipt | null> {
    const active = this.snapshot.active;
    const conn = this.connection;
    const context = active?.context;
    const detail = active?.tasks.detail;
    if (!active || !detail || detail.taskId !== taskId) return null;
    if (detail.reconciling) return null;

    if (
      !conn
      || !conn.isOpen()
      || active.connectionState !== "connected"
      || active.offlineReadOnly
      || !context
      || conn.context !== context
      || !this.isCurrentDshConnection(context)
      || !supportsBotTasksExecute(context)
    ) {
      const offline = !conn || !conn.isOpen() || active.connectionState !== "connected" || active.offlineReadOnly;
      this.updateActive(a =>
        a.tasks.detail?.taskId === taskId
          ? {
              ...a,
              tasks: {
                ...a.tasks,
                detail: {
                  ...a.tasks.detail,
                  reconcileMessage: offline
                    ? "当前离线，无法核实命令状态"
                    : "当前节点未开启任务写执行能力，无法核实命令状态",
                },
              },
            }
          : a,
      );
      return null;
    }

    const recorded = detail.commands.find(c => c.commandId === commandId)
      ?? (detail.task.latestCommand?.commandId === commandId ? detail.task.latestCommand : undefined);
    if (recorded?.kind === "message" && (!detail.task.canReconcileStatus || detail.error
      || detail.task.latestCommand?.commandId !== commandId || detail.task.latestCommand.requestId !== requestId
      || !this.taskDispatch.canQueryMessage(context,taskId,commandId,requestId))) return null;
    if (recorded?.kind === "bind" && context.negotiatedCaps.includes(BOT_CAP_TASK_BIND_REFUSAL)
      && !this.taskDispatch.canQuery(context,taskId,commandId,requestId)) return null;
    if (!commandId || !requestId || !recorded || recorded.requestId !== requestId) {
      this.updateActive(a =>
        a.tasks.detail?.taskId === taskId
          ? {
              ...a,
              tasks: {
                ...a.tasks,
                detail: {
                  ...a.tasks.detail,
                  reconcileMessage: "缺少原命令坐标，请前往工作台核对",
                },
              },
            }
          : a,
      );
      return null;
    }

    const threadId = this.currentThreadId(conn);
    const scopeKey = botTaskScopeKey(context, threadId);
    if (!this.isCurrentTaskScope(conn, context, threadId, scopeKey)) return null;

    const reconcileEpoch = ++this.taskReconcileEpoch;
    // Gate on reconcileEpoch (not taskDetailEpoch) so a concurrent refreshTaskDetail never strands reconciling=true.
    const isCurrent = () => this.taskReconcileEpoch === reconcileEpoch
      && this.snapshot.active?.tasks.detail?.taskId === taskId
      && this.isCurrentTaskScope(conn, context, threadId, scopeKey)
      && supportsBotTasksExecute(context);

    this.updateActive(a =>
      a.tasks.detail?.taskId === taskId
        ? {
            ...a,
            tasks: {
              ...a.tasks,
              detail: {
                ...a.tasks.detail,
                reconciling: true,
                reconcileMessage: null,
                error: null,
              },
            },
          }
        : a,
    );

    try {
      const raw = await this.taskRequest(context, "bot/task/status", { taskId, commandId, requestId });
      if (!isCurrent()) return null;
      const receipt = parseBotTaskStatusReceipt(raw);
      if (!receipt || receipt.requestId !== requestId) {
        if (receipt && recorded.kind === "bind") {
          this.taskDispatch.status(context,taskId,commandId,requestId,undefined,false);
          this.bindConflicts.add(JSON.stringify([scopeKey,taskId,commandId,requestId]));
        }
        throw new BotError("protocol/bad-frame", "任务状态回执格式无效或 requestId 不匹配");
      }
      const syncedAt = this.now();
      let consistent = true;
      let reconciledDetailForCache: CachedBotTaskDetailSnapshot | null = null;
      this.updateActive(a => {
        const curDetail = a.tasks.detail;
        if (!curDetail || curDetail.taskId !== taskId || a.tasks.scopeKey !== scopeKey) return a;
        const reconciled = reconcileTaskCommandView(
          curDetail.task,
          curDetail.commands,
          commandId,
          receipt,
          syncedAt,
        );
        consistent = reconciled.consistent;
        if (recorded.kind === "bind" && this.taskDispatch.status(context,taskId,commandId,requestId,receipt.bindRefusal,consistent,receipt.sessionId) === false) consistent = false;
        const reconcileMessage = !consistent
          ? "回执与原命令坐标冲突，结果待核实，请前往工作台核对"
          : receipt.bindRefusal
            ? describeBindRefusal({ kind: "bind", phase: "unknown", bindRefusal: receipt.bindRefusal })
            : receipt.phase === "unknown"
              ? "结果待核实，未自动重发；请检查原主机或前往工作台核对"
              : null;
        const nextSyncedAt = Math.max(curDetail.syncedAt, syncedAt);
        reconciledDetailForCache = {
          task: reconciled.task,
          commands: reconciled.commands,
          pendingHints: curDetail.pendingHints,
          files: curDetail.files,
          syncedAt: nextSyncedAt,
        };
        return {
          ...a,
          tasks: {
            ...a.tasks,
            snapshotSource: "live",
            items: mergeTaskViewIntoList(a.tasks.items, reconciled.task),
            summaryItems: a.tasks.summaryItems.length > 0
              ? mergeTaskViewIntoList(a.tasks.summaryItems, reconciled.task)
              : a.tasks.summaryItems,
            detail: {
              ...curDetail,
              task: reconciled.task,
              commands: reconciled.commands,
              syncedAt: nextSyncedAt,
              reconciling: false,
              reconcileMessage,
            },
          },
        };
      });
      if (reconciledDetailForCache) {
        const recCacheScope = this.buildTaskCacheScope(context, threadId);
        if (recCacheScope) {
          this.cachedTaskScope = recCacheScope;
          this.options.taskCache?.recordDetailSnapshot(recCacheScope, reconciledDetailForCache);
        }
      }
      if (consistent && isCurrent()) {
        await this.refreshTaskDetail(taskId);
      }
      return consistent ? receipt : null;
    } catch (error) {
      if (!isCurrent()) return null;
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(taskId, error);
        return null;
      }
      // The node may already have persisted a conflict before the status RPC failed.
      if (recorded.bindRefusal) this.bindConflicts.add(JSON.stringify([scopeKey,taskId,commandId,requestId]));
      const message = error instanceof BotError && error.code === "dsh/result-unknown"
        ? "结果待核实，未自动重发；请检查原主机或前往工作台核对"
        : error instanceof BotError
          ? humanizeBotRpcError(error.code, error.message)
          : (error instanceof Error ? error.message : "核实任务状态失败");
      this.updateActive(a =>
        a.tasks.detail?.taskId === taskId
          ? {
              ...a,
              tasks: {
                ...a.tasks,
                detail: {
                  ...a.tasks.detail,
                  reconciling: false,
                  reconcileMessage: message,
                },
              },
            }
          : a,
      );
      return null;
    }
  }

  isCurrentDshConnection(context: BotContextV1): boolean {
    return this.connection?.context === context && context.dshDispatch === true
      && Math.min(context.leaseExpiresAt, context.policyExpiresAt) > this.now()
      && this.isCurrentCapabilityConnection(BOT_CAP_DSH_DISPATCH);
  }

  private cancelRoutes(): void {
    this.routeRequest?.abort();
    this.routeRequest = undefined;
    clearTimeout(this.routeExpiry);
    this.routeExpiry = undefined;
  }

  private routeConnection(): BotConnectionHandle | null {
    const conn = this.connection;
    const active = this.snapshot.active;
    const turn = active?.streaming;
    if (!conn || !turn || !this.foreground || active.offlineReadOnly || active.dshAccess?.hosts.size === 0
      || !supportsBotRouteOptions(conn.context) || !this.isCurrentDshConnection(conn.context)
      || turn.threadId !== this.currentThreadId(conn) || turn.threadId.startsWith("group:")) return null;
    const spaces = this.spaces.getSnapshot();
    if ((spaces.turnRoutes[turn.turnId] || spaces.threadRoutes[turn.threadId]) && !active.dshAccess?.hosts.size) return null;
    return conn;
  }

  private clearRoutes(message?: string): void {
    this.cancelRoutes();
    this.updateActive(a => ({ ...a, routeChoice: null, ...(message && { lastError: message }) }));
  }

  private expireRoutes(conn: BotConnectionHandle, request: AbortController, expiresAt: number): void {
    clearTimeout(this.routeExpiry);
    this.routeExpiry = setTimeout(() => {
      if (this.routeRequest === request) this.clearRoutes("目标选择已过期，请在原对话重新核对。");
    }, Math.min(expiresAt, conn.context.leaseExpiresAt, conn.context.policyExpiresAt) - this.now());
  }

  private routeFailure(request: AbortController, error: unknown, selecting = false): void {
    if (this.routeRequest !== request) return;
    const code = error instanceof BotError ? error.code : null;
    if (!this.routeConnection() || code === "permission/denied" || code === "capability/unavailable") this.clearRoutes();
    else if (code === "dsh/target-changed") this.clearRoutes("目标或版本已变化，请在原对话重新核对。");
    else this.clearRoutes(selecting ? "选择结果待核实，请查看原回合，勿重复提交。" : "暂时无法核对目标，请在原对话澄清。");
  }

  async refreshRoutes(): Promise<void> {
    const conn = this.routeConnection();
    const active = this.snapshot.active;
    const turn = active?.streaming;
    if (!conn || !turn || active.routeChoice?.busy || this.turnProgress.get(turn.turnId)?.routeUncertain) return;
    const signalTool = turn.tools.find(tool => tool.toolName === "bot_resolve_execution_target" && tool.phase === "progress");
    if (!signalTool) return;
    const sourceMessageId = `user:${turn.turnId}`;
    const text = active.messages.find(m => m.role === "user" && !m.truncated && (m.messageId === sourceMessageId
      || (m.messageId === `local:${turn.requestId}` && active.inFlightRequest?.turnId === turn.turnId
        && active.inFlightRequest.requestId === turn.requestId)))?.text;
    if (!text) return;
    this.cancelRoutes();
    const request = this.routeRequest = new AbortController();
    if (active.routeChoice) this.updateActive(a => ({ ...a, routeChoice: null }));
    try {
      const current = parseBotRouteCurrentResponse(await conn.rpc("bot/route/current",
        { threadId: turn.threadId, sourceMessageId }, { signal: request.signal }));
      if (request.signal.aborted || this.routeConnection() !== conn) return;
      if (!current?.intentId || current.intentId !== signalTool.toolCallId || current.expiresAt <= this.now()) {
        this.clearRoutes();
        return;
      }
      const { intentId, revision, expiresAt } = current;
      const selected = this.progressFor(turn.turnId).selectedRoute;
      this.expireRoutes(conn, request, expiresAt);
      await this.readRoutePage(conn, request, { sourceMessageId, text, intentId, revision, expiresAt, options: [], complete: false, busy: false,
        ...(selected?.intentId === intentId && selected.revision === revision && { selectedOptionId: selected.optionId }) });
    } catch (error) { this.routeFailure(request, error); }
  }

  async loadMoreRoutes(choice: BotRouteChoice): Promise<void> {
    const conn = this.routeConnection();
    const request = this.routeRequest;
    if (!conn || !request || choice !== this.snapshot.active?.routeChoice || choice.busy || !choice.nextCursor
      || choice.expiresAt <= this.now()) return;
    this.updateActive(a => ({ ...a, routeChoice: { ...choice, busy: true } }));
    await this.readRoutePage(conn, request, choice);
  }

  private async readRoutePage(conn: BotConnectionHandle, request: AbortController, choice: BotRouteChoice): Promise<void> {
    const cursor = choice.nextCursor;
    try {
      const page = parseBotRouteListResponse(await conn.rpc("bot/route/list", {
        threadId: this.currentThreadId(conn), intentId: choice.intentId, ...(cursor && { cursor }),
      }, { signal: request.signal }));
      if (request.signal.aborted || this.routeConnection() !== conn) return;
      if (!page || page.revision !== choice.revision || page.expiresAt !== choice.expiresAt || page.expiresAt <= this.now()
        || (cursor && page.nextCursor === cursor) || page.options.some(o => choice.options.some(old => old.optionId === o.optionId))) {
        throw new BotError("dsh/target-changed");
      }
      this.updateActive(a => ({ ...a, routeChoice: { ...choice, ...page, busy: false, nextCursor: page.nextCursor,
        options: [...choice.options, ...page.options] } }));
    } catch (error) { this.routeFailure(request, error); }
  }

  private routeApproval(active: ActiveBotSessionSnapshot): BotConfirmationEntry | undefined {
    if (!active.dshAccess || active.dshAccess.context !== active.context) return;
    return active.pendingConfirmations.find(({ confirmation, routeChanged, submitting }) => !routeChanged && !submitting
      && confirmation.turnId === active.streaming?.turnId && isBotRouteApproval(confirmation.toolName)
      && confirmation.expiresAt > this.now() && active.dshAccess?.hosts.has(botDshApprovalTarget(confirmation)?.hostId ?? ""));
  }

  async selectRoute(choice: BotRouteChoice, optionId: string): Promise<void> {
    const conn = this.routeConnection();
    const request = this.routeRequest;
    const active = this.snapshot.active;
    if (!conn || !request || !active?.streaming || active.routeChoice !== choice || choice.busy || !choice.complete
      || choice.expiresAt <= this.now() || choice.selectedOptionId === optionId
      || !choice.options.some(option => option.optionId === optionId && option.available)) return;
    const { threadId, turnId } = active.streaming;
    const oldApproval = (entry: BotConfirmationEntry) => entry.confirmation.turnId === turnId
      && isBotRouteApproval(entry.confirmation.toolName);
    const previous = this.routeApproval(active);
    if (choice.selectedOptionId ? !previous || !choice.canReselect : active.pendingConfirmations.some(oldApproval)) return;
    if (previous) this.progressFor(turnId).replacingConfirmId = previous.confirmation.confirmId;
    this.updateActive(a => ({ ...a, routeChoice: { ...choice, busy: true, selectedOptionId: undefined },
      pendingConfirmations: a.pendingConfirmations.map(entry => oldApproval(entry) ? { ...entry, routeChanged: true } : entry) }));
    try {
      const operationId = `route_${b64urlEncode(await this.options.crypto.randomBytes(16))}`;
      if (request.signal.aborted || this.routeConnection() !== conn || choice.expiresAt <= this.now()) return;
      const progress = this.progressFor(turnId);
      progress.routeUncertain = true;
      const result = parseBotRouteSelectResponse(await conn.rpc("bot/route/select", {
        threadId, intentId: choice.intentId, optionId, operationId, expectedRevision: choice.revision,
      }, { signal: request.signal }));
      if (request.signal.aborted || this.routeConnection() !== conn) return;
      if (!result || result.intentId !== choice.intentId || result.revision <= choice.revision
        || result.expiresAt <= this.now()) throw new BotError("dsh/result-unknown");
      this.expireRoutes(conn, request, result.expiresAt);
      progress.routeUncertain = false;
      progress.selectedRoute = { intentId: choice.intentId, revision: result.revision, optionId };
      const selected = { ...choice, busy: false, revision: result.revision, expiresAt: result.expiresAt, selectedOptionId: optionId,
        canReselect: undefined, ...(previous && { error: "改选后原预览已失效，请等待新预览。若本轮结束仍未收到，请重新明确委托。" }) };
      // The node invalidates outstanding page cursors on every revision change.
      if (choice.nextCursor) await this.readRoutePage(conn, request, { ...selected, options: [], nextCursor: undefined });
      else this.updateActive(a => ({ ...a, routeChoice: { ...selected, nextCursor: undefined } }));
    } catch (error) { this.routeFailure(request, error, true); }
  }

  personalContext(): BotContextV1 | null {
    const active = this.snapshot.active;
    const context = active?.context;
    if (!context || !this.foreground || active.offlineReadOnly || !this.isCurrentDshConnection(context)
      || (active.dshAccess?.context === context && !active.dshAccess.hosts.size)
      || context.personal !== true || !context.negotiatedCaps.includes(BOT_CAP_PERSONAL)
      || Math.min(context.leaseExpiresAt, context.policyExpiresAt) <= this.now()
      || !this.taskMainThread(context)) return null;
    return context;
  }

  async personalQueue(context: BotContextV1, request: PersonalRequest, signal: AbortSignal): Promise<PersonalView> {
    const conn = this.connection;
    const current = () => !signal.aborted && this.connection === conn && this.personalContext() === context
      && this.snapshot.active?.dshAccess?.hosts.has(request.hostId) !== false;
    if (!conn || !current()) throw new BotError("capability/unavailable");
    const input = parsePersonalRequest(request);
    if (!input) throw new BotError("protocol/args-invalid");
    const result = parsePersonalView(await conn.rpc("bot/personal", input, { signal }));
    if (!current() || !result || result.hostId !== input.hostId || result.sessionId !== input.sessionId
      || result.revision < (input.revision ?? 0)) throw new BotError("dsh/result-unknown");
    return result;
  }

  async dshConnection(context: BotContextV1, request: BotDshConnectionRequest, signal?: AbortSignal): Promise<BotDshConnectionView> {
    const conn = this.connection;
    const current = () => !signal?.aborted && this.isCurrentDshConnection(context);
    if (!conn || !current()) throw new BotError("capability/unavailable");
    const input = parseBotDshConnectionRequest(request);
    if (!input) throw new BotError("protocol/args-invalid");
    if (input.action === "toggle" && this.routeRequest) this.clearRoutes();
    const revision = ++this.dshViewRevision;
    const closingTopics = context.coordTopics && input.action === "toggle" && !input.botEnabled;
    if (closingTopics) {
      // A reset from the old watch can arrive before the toggle receipt. Stop watching now so it cannot
      // start a competing list request. Retire task data and drafts only after a validated receipt.
      this.updateActive(a => ({ ...a, dshAccess: { context, hosts: new Set<string>() } }));
    }
    let result: BotDshConnectionView | null;
    try {
      const raw = await conn.rpc("bot/dsh/connection", input, { signal });
      if (!current() || revision !== this.dshViewRevision) throw new BotError("turn/cancelled");
      result = parseBotDshConnectionView(raw);
      if (!result || (input.action === "toggle" && result.botEnabled !== input.botEnabled)) {
        throw new Error("Invalid DSH connection response");
      }
    } catch (error) {
      if (revision === this.dshViewRevision && this.connection === conn && (!signal?.aborted || input.action === "toggle")) {
        if (this.routeRequest) this.clearRoutes();
        if (input.action === "list" && error instanceof BotError && error.code === "permission/denied") {
          this.privateDispatch.restrictHosts(new Set());
        }
        if (!closingTopics) this.updateActive(a => ({ ...a, dshAccess: null }));
      }
      throw error;
    }
    const hosts = new Set(result.botEnabled ? result.hosts.map(h => h.hostId) : []);
    if (!this.snapshot.active?.dshAccess && this.coordCenter.getSnapshot()?.error) this.coordCenter.close();
    this.updateActive(a => ({ ...a, dshAccess: { context, hosts }, tasks: scopedDshTasks(a.tasks, hosts) }));
    if (this.supportsCoordTopics()) void this.refreshThreads({ topicsOnly: true });
    this.options.taskCache?.retireHostsExcept(context.nodeId, context.botId, hosts);
    const review = this.taskDispatch.state;
    if (review && (!result.botEnabled || input.action === "toggle" || review.routes.some(route =>
      !result.hosts.some(host => host.hostId === route.target.hostId)))) this.taskDispatch.cancel();
    if (input.action === "toggle") {
      this.groups.invalidateDshSpeaker(context.nodeId, context.botId);
      if (!result.botEnabled) {
        this.bumpAllTaskEpochs();
        this.options.taskCache?.retireBot(context.nodeId, context.botId);
        this.cachedTaskScope = null;
        this.updateActive(a => ({
          ...a,
          tasks: createEmptyBotTasksState({
            supported: supportsBotTasksView(a.context),
            baseSupported: supportsBotTasks(a.context),
            executeSupported: supportsBotTasksExecute(a.context),
            degradedReason: "no_permission",
            scopeKey: a.tasks.scopeKey,
          }),
        }));
      } else {
        void this.refreshTasks();
      }
    }
    return result;
  }

  /**
   * Save a phone-local encrypted ordinary supplementary draft for a non-terminal task (P4-C).
   * Strictly local to this phone — ZERO network calls, NEVER node-queued, NEVER auto-sent.
   */
  saveTaskLocalDraft(
    taskId: string,
    text: string,
  ): { ok: true; draft: BotTaskLocalDraft } | { ok: false; reason: string } {
    const active = this.snapshot.active;
    if (!active || active.connectionState === "revoked" || active.tasks.degradedReason === "revoked") {
      return { ok: false, reason: "权限已撤销，无法保存本机草稿" };
    }
    if (typeof text !== "string" || text.trim().length === 0) {
      return { ok: false, reason: "请输入补充说明后再保存草稿" };
    }
    if (text.length > BOT_TASK_CACHE_LIMITS.maxDraftChars) {
      return { ok: false, reason: `草稿字数超出上限（最多 ${BOT_TASK_CACHE_LIMITS.maxDraftChars} 字）` };
    }
    const task =
      (active.tasks.detail?.taskId === taskId ? active.tasks.detail.task : null)
      ?? active.tasks.items.find(item => item.taskId === taskId)
      ?? null;
    if (!task) {
      return { ok: false, reason: "未找到对应任务，无法保存草稿" };
    }
    if (isTerminalTaskState(task.state)) {
      return { ok: false, reason: "任务已结束，不支持保存离线草稿" };
    }
    const draft: BotTaskLocalDraft = {
      taskId: task.taskId,
      hostId: task.target.hostId,
      ...(task.target.sessionId ? { sessionId: task.target.sessionId } : {}),
      expectedRevision: task.revision,
      contextId: task.contextId,
      contextDigest: task.contextDigest,
      text,
      savedAt: this.now(),
      status: "local_draft",
      statusDetail: "仅暂存于本机加密草稿（未送达节点）",
    };
    // Persist under the task's own thread scope only; never fall back to another thread's scope.
    const scope = this.activeTaskCacheScope(task.originThreadId);
    if (!scope || !this.options.taskCache || !this.options.taskCache.saveLocalDraft(scope, draft)) {
      return { ok: false, reason: "本机加密存储暂不可用（登记未确认或作用域不匹配），草稿未保存" };
    }
    this.updateActive(a => ({
      ...a,
      tasks: {
        ...a.tasks,
        localDrafts: { ...a.tasks.localDrafts, [task.taskId]: draft },
      },
    }));
    return { ok: true, draft };
  }

  /** Discard a phone-local draft from both memory and Keystore cache (ZERO network calls). */
  discardTaskLocalDraft(taskId: string): void {
    const active = this.snapshot.active;
    const scope = this.activeTaskCacheScope();
    if (scope) {
      this.options.taskCache?.removeLocalDraft(scope, taskId);
    }
    if (!active || !Object.hasOwn(active.tasks.localDrafts, taskId)) return;
    this.updateActive(a => {
      if (!Object.hasOwn(a.tasks.localDrafts, taskId)) return a;
      const nextDrafts = { ...a.tasks.localDrafts };
      delete nextDrafts[taskId];
      return {
        ...a,
        tasks: {
          ...a.tasks,
          localDrafts: nextDrafts,
        },
      };
    });
  }

  /**
   * Explicitly re-verify a phone-local draft against live `bot/task/get` after reconnect.
   * Strictly read-only — NEVER calls `bot/task/send`, NEVER calls `bot/task/status`, NEVER auto-submits.
   */
  async reverifyTaskLocalDraft(
    taskId: string,
  ): Promise<{
    readonly status: "verified" | "stale_target" | "revoked" | "offline";
    readonly draft: BotTaskLocalDraft | null;
    readonly reason: string;
  }> {
    const active = this.snapshot.active;
    if (!active || active.connectionState === "revoked" || active.tasks.degradedReason === "revoked") {
      return { status: "revoked", draft: null, reason: "权限已撤销，本地草稿已清理" };
    }
    const existing = active.tasks.localDrafts[taskId] ?? null;
    if (!existing) {
      return { status: "stale_target", draft: null, reason: "未找到该任务的本机草稿" };
    }
    const conn = this.connection;
    const context = active.context;
    if (
      !conn
      || !conn.isOpen()
      || active.connectionState !== "connected"
      || active.offlineReadOnly
      || !context
      || conn.context !== context
    ) {
      return { status: "offline", draft: existing, reason: "当前离线，重连后方可核验任务状态" };
    }
    if (!this.isCurrentDshConnection(context) || !supportsBotTasksView(context)) {
      this.discardTaskLocalDraft(taskId);
      return { status: "revoked", draft: null, reason: "当前会话无受管任务查询权限，本地草稿已清理" };
    }

    const threadId = this.currentThreadId(conn);
    const scopeKey = botTaskScopeKey(context, threadId);
    if (!this.isCurrentTaskScope(conn, context, threadId, scopeKey)) {
      return { status: "offline", draft: existing, reason: "当前离线，重连后方可核验任务状态" };
    }

    const wipeEpoch = this.taskWipeEpoch;
    try {
      const raw = await this.taskRequest(context, "bot/task/get", { taskId });
      if (!this.isCurrentTaskScope(conn, context, threadId, scopeKey)) {
        return {
          status: "offline",
          draft: this.snapshot.active?.tasks.localDrafts[taskId] ?? null,
          reason: "连接已变更，请重新核验任务状态",
        };
      }
      if (this.taskWipeEpoch !== wipeEpoch) {
        // A revoke/denial/toggle-off landed while the read was in flight: never write wiped data back.
        return {
          status: "revoked",
          draft: this.snapshot.active?.tasks.localDrafts[taskId] ?? null,
          reason: "任务授权已变更，本地草稿未恢复",
        };
      }
      const currentDraftBeforeWrite = this.snapshot.active?.tasks.localDrafts[taskId] ?? null;
      if (!currentDraftBeforeWrite) {
        return { status: "stale_target", draft: null, reason: "本机草稿已被丢弃" };
      }
      const detailRes = parseBotTaskGetResponse(raw);
      if (
        !detailRes
        || detailRes.task.taskId !== taskId
        || detailRes.task.originThreadId !== threadId
        || detailRes.task.spaceId !== context.managedSkillSpaceId
      ) {
        this.discardTaskLocalDraft(taskId);
        return { status: "revoked", draft: null, reason: "任务详情作用域不匹配，本地草稿已清理" };
      }

      const live = detailRes.task;
      const cacheScope = this.buildTaskCacheScope(context, threadId);
      if (cacheScope) {
        this.cachedTaskScope = cacheScope;
        this.options.taskCache?.recordDetailSnapshot(cacheScope, {
          task: detailRes.task,
          commands: detailRes.commands,
          pendingHints: detailRes.pendingHints,
          files: detailRes.files,
          syncedAt: detailRes.syncedAt,
        });
      }

      const currentDraft = currentDraftBeforeWrite;

      const unchanged =
        !isTerminalTaskState(live.state)
        && live.recordState !== "denied"
        && live.recordState !== "detached"
        && live.target.hostId === currentDraft.hostId
        && live.revision === currentDraft.expectedRevision
        && live.contextId === currentDraft.contextId
        && live.contextDigest === currentDraft.contextDigest
        && (live.target.sessionId ?? undefined) === (currentDraft.sessionId ?? undefined);

      const now = this.now();
      const executeSupported = supportsBotTasksExecute(context);
      const nextDraft: BotTaskLocalDraft = unchanged
        ? {
            ...currentDraft,
            verifiedAt: now,
            status: "local_draft",
            statusDetail: executeSupported
              ? "已核验任务未变更，可回原话题确认发送"
              : "已核验任务未变更（当前节点只读模式，未自动发送）",
          }
        : {
            ...currentDraft,
            verifiedAt: now,
            status: "stale_target",
            statusDetail: "任务状态或上下文已变化，请核对后再决定是否另发或丢弃",
          };

      if (cacheScope) {
        this.options.taskCache?.saveLocalDraft(cacheScope, nextDraft);
      }
      this.updateActive(a => {
        if (a.tasks.scopeKey !== scopeKey) return a;
        const curDetail = a.tasks.detail?.taskId === taskId ? a.tasks.detail : null;
        return {
          ...a,
          tasks: {
            ...a.tasks,
            snapshotSource: "live",
            items: mergeTaskViewIntoList(a.tasks.items, live),
            summaryItems: a.tasks.summaryItems.length > 0
              ? mergeTaskViewIntoList(a.tasks.summaryItems, live)
              : a.tasks.summaryItems,
            knownHosts: mergeKnownHosts(a.tasks.knownHosts, [live]),
            detail: curDetail
              ? {
                  ...curDetail,
                  task: live,
                  commandAnchors: detailRes.commandAnchors,
                  commands: detailRes.commands,
                  pendingHints: detailRes.pendingHints,
                  files: detailRes.files,
                  syncedAt: detailRes.syncedAt,
                }
              : a.tasks.detail,
            localDrafts: { ...a.tasks.localDrafts, [taskId]: nextDraft },
          },
        };
      });

      return unchanged
        ? { status: "verified", draft: nextDraft, reason: nextDraft.statusDetail! }
        : { status: "stale_target", draft: nextDraft, reason: nextDraft.statusDetail! };
    } catch (error) {
      if (!this.isCurrentTaskScope(conn, context, threadId, scopeKey)) {
        return {
          status: "offline",
          draft: this.snapshot.active?.tasks.localDrafts[taskId] ?? null,
          reason: "连接已变更，请重新核验任务状态",
        };
      }
      if (error instanceof BotError && error.code === "permission/denied") {
        this.handleTaskPermissionDenied(taskId, error);
        return { status: "revoked", draft: null, reason: "任务授权已撤销，本地草稿已清理" };
      }
      if (error instanceof BotError && error.code === "dsh/target-changed") {
        const cacheScope = this.buildTaskCacheScope(context, threadId);
        if (cacheScope) this.options.taskCache?.evictTask(cacheScope, taskId);
        this.discardTaskLocalDraft(taskId);
        return { status: "revoked", draft: null, reason: "原任务已不存在或授权已变更，本地草稿已清理" };
      }
      const message = error instanceof BotError
        ? humanizeBotRpcError(error.code, error.message)
        : (error instanceof Error ? error.message : "暂无法核验任务状态，请稍后重试");
      return { status: "offline", draft: existing, reason: message };
    }
  }

  isCurrentAppConnection(kind: ConnectorKind, context: BotContextV1): boolean {
    // Older nodes can echo unknown capabilities. Each connector also needs its explicit marker.
    if (this.connection?.context !== context || !this.isCurrentCapabilityConnection(CONNECTOR_CAPS[kind])
      || !(Math.min(context.leaseExpiresAt, context.policyExpiresAt) > this.now())) return false;
    switch (kind) {
      case "cli": return context.cliConnectors !== undefined;
      case "mcp": return context.mcpConnections?.enabled === true;
      case "mail": return context.mailConnection !== undefined;
      default: return context[`${kind}Connection`] === true;
    }
  }

  async gitlabConnection(
    context: BotContextV1,
    request: BotGitLabConnectionRequest,
    signal?: AbortSignal,
  ): Promise<BotGitLabConnectionResponse> {
    const { action } = request;
    const instanceId = 'instanceId' in request ? request.instanceId : undefined;
    const project = action === 'get_project_scope' || action === 'set_project_scope';
    const supportsProject = () => context.negotiatedCaps.includes(BOT_CAP_GITLAB_PROJECT_READ)
      && !!this.connection?.offeredCaps?.includes(BOT_CAP_GITLAB_PROJECT_READ);
    if (project && !supportsProject()) throw new BotError('capability/unavailable');
    const result = await this.appConnectionRpc("gitlab", context,
      parseBotGitLabConnectionRequest(request), parseBotGitLabConnectionResponse, signal);
    if (project && !supportsProject()) throw new BotError('capability/unavailable');
    if (result.action !== action || project && (!('instanceId' in result) || result.instanceId !== instanceId)
      || instanceId && 'connection' in result && result.connection && result.connection.instanceId !== instanceId) {
      throw new Error("Invalid GitLab connection instance");
    }
    return result;
  }

  cteamConnection(context: BotContextV1, request: BotCTeamConnectionRequest, signal?: AbortSignal): Promise<BotCTeamConnectionResponse> {
    return this.appConnectionRpc("cteam", context,
      parseBotCTeamConnectionRequest(request), parseBotCTeamConnectionResponse, signal);
  }

  obsidianConnection(context: BotContextV1, request: BotObsidianConnectionRequest, signal?: AbortSignal): Promise<BotObsidianConnectionResponse> {
    // Remote Git operations can run beyond the standard 30-second RPC deadline.
    const timeoutMs = request.action === "connect" || request.action === "sync" || request.action === "test" ? 120_000 : undefined;
    return this.appConnectionRpc("obsidian", context,
      parseBotObsidianConnectionRequest(request), parseBotObsidianConnectionResponse, signal, timeoutMs);
  }

  private async appConnectionRpc<K extends ConnectorKind, T extends { readonly action: string }>(
    kind: K,
    context: BotContextV1,
    request: BotRpcArgsMap[`bot/${K}/connection`] | null,
    parse: (value: unknown) => T | null,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    const conn = this.connection;
    const current = () => this.connection === conn && this.isCurrentAppConnection(kind, context);
    if (!conn || !current()) throw new BotError("capability/unavailable", "Connector requires the current Bot connection");
    if (!request || request.action === "toggle") throw new BotError("protocol/args-invalid", "Invalid connection request");
    const assertCurrent = () => {
      if (signal?.aborted || !current()) throw new BotError("turn/cancelled", "Connector connection changed");
    };
    if (['connect', 'disconnect', 'set_project_scope'].includes(request.action)) this.retireReadResults();
    assertCurrent();
    let raw: unknown;
    try {
      raw = await conn.rpc(`bot/${kind}/connection`, request, { signal, timeoutMs });
    } catch (error) {
      if (error instanceof BotError && (error.code === "authority/unavailable" || error.code === "auth/expired")) throw error;
      assertCurrent();
      throw error;
    }
    assertCurrent();
    const result = parse(raw);
    if (!result || result.action !== request.action) {
      const labels: Partial<Record<ConnectorKind, string>> = {
        google: "Google connection", cli: "CLI connector", mail: "mail connector", mcp: "MCP connector",
      };
      throw new Error(`Invalid ${labels[kind] ?? "connector"} response`);
    }
    return result;
  }

  async personalSettings(nodeId: string, botId: string, update?: BotPersonalSettingsSetArgs, signal?: AbortSignal) {
    const conn = this.connection;
    const active = this.snapshot.active;
    const scope = this.snapshot.personal.scope;
    const generation = this.options.account.currentGeneration();
    const current = () => this.connection === conn && !signal?.aborted && scope === this.snapshot.personal.scope
      && platformGenerationMatches(generation, this.options.account.currentGeneration())
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && this.findPersonalBot(nodeId, botId)?.state === "ready";
    if (!conn?.isOpen() || active?.nodeId !== nodeId || active.botId !== botId || !current()
      || !conn.context.negotiatedCaps.includes(BOT_CAP_PERSONAL_SETTINGS)) {
      throw new Error("请连接此 Bot 后再检查使用说明");
    }
    const payload = update
      ? conn.context.negotiatedCaps.includes(BOT_CAP_AGENT_PROFILE)
        ? update
        : { expectedRevision: update.expectedRevision, instructions: update.instructions }
      : undefined;
    const raw = payload
      ? await conn.rpc("bot/personal/settings/set", payload, { signal })
      : await conn.rpc("bot/personal/settings/get", {}, { signal });
    if (!current()) throw new Error("连接已更新，请重新读取使用说明");
    const settings = parseBotPersonalSettings(raw);
    if (!settings) throw new Error("无法读取使用说明");
    return settings;
  }

  // ----- Phase 1 Personal Agent: Threads, Memory, Skills -----------------

  private isCurrentAuthorizedConnection(conn: BotConnectionHandle): boolean {
    const active = this.snapshot.active;
    return this.connection === conn
      && conn.isOpen()
      && active?.connectionState === "connected"
      && active.context === conn.context
      && this.registration?.registrationId === conn.context.registrationId
      && this.registration.epoch === conn.context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  private isCurrentCapabilityConnection(cap: string, expected?: BotConnectionHandle): boolean {
    const conn = expected ?? this.connection;
    return conn !== null && conn.context.negotiatedCaps.includes(cap) && this.isCurrentAuthorizedConnection(conn);
  }

  private coordTopicScope(): boolean {
    const a = this.snapshot.active, ctx = a?.context;
    const threadId = a?.activeThreadId ?? ctx?.threadId;
    return !!(a && this.foreground && ctx?.coordTopics === true && ctx.coordView === true && ctx.threadsSummary
      && ctx.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS) && ctx.negotiatedCaps.includes(BOT_CAP_COORD_VIEW)
      && ctx.negotiatedCaps.includes(BOT_CAP_THREADS) && this.isCurrentDshConnection(ctx)
      && !a.offlineReadOnly && !a.revokedReason
      && threadId && !threadId.startsWith("group:") && !isBotCoordTopicId(threadId)
      && this.spaces.getSnapshot().error !== SPACES_DENIED_TEXT && !this.spaces.threadSpace(threadId) && !this.spaces.sendTarget(threadId)
      && !(a.streaming && this.spaces.getSnapshot().turnRoutes[a.streaming.turnId]));
  }

  supportsCoordTopics(): boolean {
    const a = this.snapshot.active;
    return !!(a?.dshAccess?.hosts.size && a.dshAccess.context === a.context && this.coordTopicScope());
  }

  private discardCoordSummaries() {
    this.topicListRequest++;
    this.updateActive(a => a.threads.some(t => isBotCoordTopicId(t.threadId))
      ? { ...a, threads: a.threads.filter(t => !isBotCoordTopicId(t.threadId)) } : a);
  }

  private clearCoordTopics() {
    this.topicEpoch++;
    this.coordCenter.close();
    this.discardCoordSummaries();
  }

  private async recheckCoordTopics(context: BotContextV1) {
    const link = this.coordCenter.getSnapshot()?.link;
    this.clearCoordTopics();
    if (!this.supportsCoordTopics()) return;
    const pending = link && this.coordCenter.checkingAccess(true);
    try {
      await this.dshConnection(context, { action: "list" });
      if (link && pending === this.coordCenter.getSnapshot() && this.supportsCoordTopics()) {
        await this.openCoord({ kind: "topic", threadId: link.topicThreadId ?? link.originThreadId,
          goalId: link.topicThreadId ? undefined : link.goalId, refresh: true });
      }
    } catch {
      // A failed or superseded access check cannot restore any previous detail.
    } finally {
      if (pending === this.coordCenter.getSnapshot()) this.coordCenter.close();
    }
  }

  /** A watch can be refused for one private topic. Verify the new thread before any host access. */
  private async retryTopicAccess(conn: BotConnectionHandle, threadId: string, signal?: AbortSignal) {
    const epoch = this.topicEpoch, revision = this.dshViewRevision;
    const current = () => !signal?.aborted && this.connection === conn && epoch === this.topicEpoch
      && this.currentThreadId(conn) === threadId && revision === this.dshViewRevision && this.coordTopicScope()
      && this.deniedTopicHosts && this.snapshot.active?.dshAccess?.hosts === this.deniedTopicHosts;
    if (!current()) return;
    try {
      const raw = await conn.rpc("bot/coord/list", { threadId, limit: 1 }, { signal });
      if (current() && parseBotCoordResult("bot/coord/list", raw)?.goals.every(g => g.originThreadId === threadId)) {
        await this.dshConnection(conn.context, { action: "list" }, signal);
      }
    } catch { /* Stay denied on this thread. Never retry in response to a state publication. */ }
  }

  private openCoord(lookup: CoordLookup, background = false, current?: () => boolean) {
    const conn = this.connection, hosts = this.snapshot.active?.dshAccess?.hosts;
    if (!conn || !hosts || !this.supportsCoordTopics()) return Promise.resolve();
    const epoch = this.topicEpoch, threadId = this.currentThreadId(conn);
    const { botId, accountId } = conn.context;
    return this.coordCenter.open({
      conn, hosts, threadId, now: this.now(),
      current: () => this.topicEpoch === epoch && this.connection === conn && this.supportsCoordTopics() && (!current || current()),
      allowedOrigin: id => (id === conn.context.threadId || isOwnedBotThreadId(id, botId, accountId))
        && !isBotCoordTopicId(id) && !this.spaces.threadSpace(id),
      discardSummaries: () => this.discardCoordSummaries(),
    }, lookup, background);
  }

  openCoordCenter() { return this.openCoord({ kind: "center" }); }
  openCoordTopic(threadId: string, goalId?: string) {
    const center = this.coordCenter.getSnapshot();
    const minRevision = goalId ? Math.max(
      center?.goals.find(g => g.goalId === goalId)?.revision ?? 0,
      center?.detail?.goal.goalId === goalId ? center.detail.goal.revision : 0,
      this.coord.getSnapshot()?.goals.find(g => g.goal.goalId === goalId)?.goal.revision ?? 0,
    ) : 0;
    return this.openCoord({ kind: "topic", threadId, goalId, minRevision });
  }
  closeCoordCenter() { this.coordCenter.close(); }
  tryCoordQuery(text: string): boolean {
    if (this.workRoute(text).kind !== 'local') return false;
    if (this.knowledge.getSnapshot().reference) return false;
    const query = parseCoordQuestion(text);
    if (!query) return false;
    const page = this.workPage();
    if (page && (query.kind !== 'pending' || supportsWorkEntry(page.conn))) return false;
    if (!this.coordTopicScope()) return false;
    if (!this.snapshot.active?.dshAccess) {
      this.coordCenter.checkingAccess(false);
      return true;
    }
    if (!this.supportsCoordTopics()) return false;
    void this.openCoord(query);
    return true;
  }

  private canEditTopic(threadId: string) {
    return this.supportsCoordTopics() && (this.snapshot.active?.threads.some(t => t.threadId === threadId)
      || this.coordCenter.getSnapshot()?.link?.topicThreadId === threadId);
  }

  private topicChangeFailed(epoch: number, error: unknown): never {
    if (epoch === this.topicEpoch) this.clearCoordTopics();
    if (error instanceof BotError && (error.code === "permission/denied" || error.code === "thread/not-found")) {
      throw new BotError("permission/denied", "当前无法更改任务话题，请刷新列表。");
    }
    throw new BotError("turn/result-unknown", "任务话题变更结果待核实，请刷新列表。");
  }

  private persistActiveThreads(threads: readonly BotThreadSummary[], activeThreadId?: string): void {
    const scope = this.activeCacheScope();
    if (!scope) return;
    this.options.cache.recordThreads(scope, threads.filter(t => !isBotCoordTopicId(t.threadId)), activeThreadId);
  }

  async refreshThreads(options: { includeArchived?: boolean; signal?: AbortSignal; topicsOnly?: boolean } = {}): Promise<readonly BotThreadSummary[]> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) return [];
    const allowTopics = this.supportsCoordTopics();
    if (options.topicsOnly && !allowTopics) return [];
    const request = ++this.topicListRequest;
    if (!options.topicsOnly) {
      this.topicsIncludeArchived = !!options.includeArchived;
      this.updateActive(a => ({ ...a, threadsLoading: true, threadsError: null }));
    }
    const includeArchived = options.topicsOnly ? this.topicsIncludeArchived : options.includeArchived;
    try {
      const raw = await conn.rpc(
        "bot/thread/list",
        includeArchived !== undefined ? { includeArchived } : {},
        { signal: options.signal },
      );
      if (options.signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) return [];
      const parsed = parseBotThreadListResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "话题列表响应无效");
      const live = request === this.topicListRequest && allowTopics && this.supportsCoordTopics();
      if (options.topicsOnly && !live) return [];
      const threads = parsed.threads.filter(t => !isBotCoordTopicId(t.threadId) || (live && !t.isMain
        && isOwnedBotThreadId(t.threadId, conn.context.botId, conn.context.accountId)));
      if (options.topicsOnly) {
        this.updateActive(a => ({ ...a, threads: [...a.threads.filter(t => !isBotCoordTopicId(t.threadId)),
          ...threads.filter(t => isBotCoordTopicId(t.threadId))] }));
      } else {
        this.updateActive(a => ({ ...a, threadsLoading: false, threadsError: null,
          threads: live ? threads : [...threads, ...a.threads.filter(t => isBotCoordTopicId(t.threadId))] }));
        this.persistActiveThreads(threads, this.snapshot.active?.activeThreadId ?? conn.context.threadId);
      }
      return threads;
    } catch (error) {
      if (this.connection !== conn) return [];
      if (allowTopics && request === this.topicListRequest && !options.signal?.aborted) this.clearCoordTopics();
      if (options.topicsOnly) return [];
      const botErr = error instanceof BotError ? error : null;
      this.updateActive(a => ({
        ...a,
        threadsLoading: false,
        threadsError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "读取话题列表失败"),
      }));
      return [];
    }
  }

  private safeEmitNotificationSignal(event: BotNotificationSignalEvent): void {
    try {
      this.options.onNotificationSignal?.(event);
    } catch {
      // Observer failures must never interrupt Bot state transitions.
    }
  }

  private buildBotNotificationEventId(
    nodeId: string,
    botId: string,
    kind: "bot/turn-ended" | "bot/confirm-request",
    threadId: string,
    refId: string,
  ): string {
    const accountId = this.owner?.accountId ?? "";
    const stableKey = accountId ? `${botId}:${accountId}:${refId}` : `${botId}:${refId}`;
    try {
      return makeBotPushEventId(nodeId, botId, kind, threadId, stableKey, this.sha256Hex);
    } catch {
      return `bot-ws:${nodeId}:${botId}:${kind}:${threadId}:${stableKey}`;
    }
  }

  private hasOfflineCacheForActive(active: ActiveBotSessionSnapshot | null): boolean {
    if (!active || active.revokedReason || active.connectionState === "revoked") return false;
    if (active.offlineReadOnly && active.messages.length > 0) return true;
    const dirEntry = this.snapshot.bots.find(b => b.nodeId === active.nodeId && b.bot.botId === active.botId);
    const cached = this.options.cache.getActiveHistory(active.nodeId, active.botId, dirEntry?.grantEpoch);
    return Boolean(cached && cached.messages.length > 0);
  }

  /**
   * Opens a push-targeted Bot topic and reports exact D3 fallback outcomes:
   *  - `"opened"`: target topic exists and loaded online;
   *  - `"thread-deleted-fallback-main"`: target topic no longer exists, fell back to main topic;
   *  - `"offline-cache"`: node unreachable, encrypted read-only cache available;
   *  - `"offline-unavailable"`: node unreachable and no cache available;
   *  - `"revoked"`: Bot access revoked;
   *  - `"dropped"`: caller no longer current/foreground.
   */
  async openPushThreadWithOutcome(threadId: string, isCurrent: () => boolean): Promise<BotPushThreadOpenOutcome> {
    if (!this.foreground || !isCurrent()) return "dropped";
    const active = this.snapshot.active;
    if (!active) return "dropped";
    if (active.revokedReason || active.connectionState === "revoked") return "revoked";
    if (isBotCoordTopicId(threadId)) return "dropped";

    const conn = this.connection;
    if (!conn || active.offlineReadOnly || active.connectionState === "offline" || active.connectionState === "error") {
      return this.hasOfflineCacheForActive(active) ? "offline-cache" : "offline-unavailable";
    }

    if (!conn.context.negotiatedCaps.includes(BOT_CAP_THREADS)) {
      const ok = await this.refreshRecoveryHistory(conn);
      if (!this.foreground || !isCurrent()) {
        return this.snapshot.active?.revokedReason || this.snapshot.active?.connectionState === "revoked"
          ? "revoked"
          : "dropped";
      }
      if (this.snapshot.active?.revokedReason || this.snapshot.active?.connectionState === "revoked") return "revoked";
      if (!ok || !this.isCurrentAuthorizedConnection(conn)) {
        return this.hasOfflineCacheForActive(this.snapshot.active) ? "offline-cache" : "offline-unavailable";
      }
      return threadId === conn.context.threadId ? "opened" : "thread-deleted-fallback-main";
    }

    const current = () => this.foreground && isCurrent() && this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn);
    const before = this.currentThreadId(conn);
    const threads = await this.refreshThreads();
    if (!current() || before !== this.currentThreadId(conn)) {
      if (this.snapshot.active?.revokedReason || this.snapshot.active?.connectionState === "revoked") return "revoked";
      if (!this.foreground || !isCurrent()) return "dropped";
      return this.hasOfflineCacheForActive(this.snapshot.active) ? "offline-cache" : "offline-unavailable";
    }
    if (this.snapshot.active?.threadsError) {
      return this.hasOfflineCacheForActive(this.snapshot.active) ? "offline-cache" : "offline-unavailable";
    }

    const targetExists = threads.some(t => t.threadId === threadId);
    const resolvedThreadId = targetExists
      ? threadId
      : (threads.find(t => t.isMain)?.threadId ?? conn.context.threadId);
    const switched = await (before === resolvedThreadId
      ? this.refreshRecoveryHistory(conn)
      : this.selectThread(resolvedThreadId));
    if (!current() || this.currentThreadId(conn) !== resolvedThreadId) {
      if (this.snapshot.active?.revokedReason || this.snapshot.active?.connectionState === "revoked") return "revoked";
      if (!this.foreground || !isCurrent()) return "dropped";
      return this.hasOfflineCacheForActive(this.snapshot.active) ? "offline-cache" : "offline-unavailable";
    }
    if (!switched) {
      return this.hasOfflineCacheForActive(this.snapshot.active) ? "offline-cache" : "offline-unavailable";
    }
    await this.coord.refresh();
    if (!current() || this.currentThreadId(conn) !== resolvedThreadId) {
      return this.snapshot.active?.revokedReason || this.snapshot.active?.connectionState === "revoked"
        ? "revoked"
        : "dropped";
    }
    return targetExists ? "opened" : "thread-deleted-fallback-main";
  }

  async refreshPushThread(threadId: string, isCurrent: () => boolean): Promise<boolean> {
    const conn = this.connection;
    if (!conn || !this.foreground || !isCurrent() || isBotCoordTopicId(threadId)) return false;
    if (!conn.context.negotiatedCaps.includes(BOT_CAP_THREADS)) {
      return threadId === conn.context.threadId && threadId === this.currentThreadId(conn) && this.isCurrentAuthorizedConnection(conn)
        && await this.refreshRecoveryHistory(conn) && this.foreground && isCurrent() && this.isCurrentAuthorizedConnection(conn);
    }
    const current = () => this.foreground && isCurrent() && this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn);
    const before = this.currentThreadId(conn);
    const threads = await this.refreshThreads();
    if (!current() || before !== this.currentThreadId(conn) || !threads.some(t => t.threadId === threadId)) return false;
    if (!(await (before === threadId ? this.refreshRecoveryHistory(conn) : this.selectThread(threadId)))) return false;
    if (!current() || this.currentThreadId(conn) !== threadId) return false;
    await this.coord.refresh();
    return current() && this.currentThreadId(conn) === threadId;
  }

  async selectThread(threadId: string, signal?: AbortSignal): Promise<boolean> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || isBotCoordTopicId(threadId) || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) return false;
    const currentId = active.activeThreadId ?? conn.context.threadId;
    if (currentId === threadId && active.historyLoaded) return true;

    // Save current thread state in memory before switching.
    this.threadStates.set(currentId, {
      messages: active.messages.map(recheckBotReply),
      historyCursor: active.historyCursor,
      hasMoreHistory: active.hasMoreHistory,
      historyLoaded: active.historyLoaded,
    });

    const switchedThread = currentId !== threadId;
    if (switchedThread) {
      this.bumpAllTaskEpochs();
    }

    const cached = this.threadStates.get(threadId);
    this.updateActive(a => ({
      ...a,
      activeThreadId: threadId,
      messages: cached?.messages ?? [],
      historyCursor: cached?.historyCursor ?? null,
      hasMoreHistory: cached?.hasMoreHistory ?? false,
      historyLoaded: cached?.historyLoaded ?? false,
      loadingHistory: !cached?.historyLoaded,
      streaming: a.streaming?.threadId === threadId ? a.streaming : null,
      ...(switchedThread ? { tasks: this.createConnectedTasksState(conn.context, threadId) } : {}),
      lastError: null,
    }));
    this.persistActiveThreads(active.threads, threadId);
    if (switchedThread && supportsBotTasksView(conn.context)) {
      void this.refreshTasks();
    }

    const clear = this.threadClears.get(threadId);
    try {
      const page = (await conn.rpc(
        "bot/history",
        { threadId, limit: 40, ...historyOrder(conn.context) },
        { signal },
      )) as BotHistoryPage;
      if (signal?.aborted || this.connection !== conn || clear !== this.threadClears.get(threadId) || (page.threadId !== undefined && page.threadId !== threadId)) return false;
      this.updateActive(a => {
        if (a.activeThreadId !== threadId) return a;
        return {
          ...a,
          ...applyLatestHistory(a, page, Boolean(historyOrder(conn.context))),
          loadingHistory: false,
        };
      });
      const updated = this.snapshot.active;
      if (updated && updated.activeThreadId === threadId) {
        this.threadStates.set(threadId, {
          messages: updated.messages.map(recheckBotReply),
          historyCursor: updated.historyCursor,
          hasMoreHistory: updated.hasMoreHistory,
          historyLoaded: true,
        });
        if (threadId === conn.context.threadId) {
          const dirEntry = this.snapshot.bots.find(b => b.nodeId === updated.nodeId && b.bot.botId === updated.botId);
          this.persistActiveHistory(updated.messages, updated.hasMoreHistory, dirEntry);
        }
        if (switchedThread && this.deniedTopicHosts && this.deniedTopicHosts === active.dshAccess?.hosts) {
          await this.retryTopicAccess(conn, threadId, signal);
        }
      }
      return true;
    } catch (error) {
      if (this.connection !== conn || clear !== this.threadClears.get(threadId)) return false;
      const botErr = error instanceof BotError ? error : null;
      if (botErr?.code === "permission/denied") {
        this.handleThreadHistoryDenied(conn, threadId);
        return false;
      }
      this.updateActive(a => ({
        ...a,
        loadingHistory: false,
        lastError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "切换话题失败"),
      }));
      return false;
    }
  }

  async createThread(title?: string, signal?: AbortSignal, initialSpaceId?: string): Promise<BotThreadSummary> {
    const conn = this.connection;
    const epoch = this.privateEpoch;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用多话题能力");
    }
    try {
      const trimmed = title?.trim();
      const raw = await conn.rpc("bot/thread/create", trimmed ? { title: trimmed } : {}, { signal });
      if (epoch !== this.privateEpoch || signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadCreateResponse(raw);
      if (!parsed || isBotCoordTopicId(parsed.thread.threadId)) throw new BotError("protocol/args-invalid", "创建话题响应无效");

      const currentActive = this.snapshot.active;
      if (currentActive) {
        const prevId = currentActive.activeThreadId ?? conn.context.threadId;
        this.threadStates.set(prevId, {
          messages: currentActive.messages.map(recheckBotReply),
          historyCursor: currentActive.historyCursor,
          hasMoreHistory: currentActive.hasMoreHistory,
          historyLoaded: currentActive.historyLoaded,
        });
      }
      const created = parsed.thread;
      this.threadStates.set(created.threadId, {
        messages: [],
        historyCursor: null,
        hasMoreHistory: false,
        historyLoaded: true,
      });
      this.bumpAllTaskEpochs();
      this.updateActive(a => {
        const nextThreads = [created, ...a.threads.filter(t => t.threadId !== created.threadId)];
        return {
          ...a,
          activeThreadId: created.threadId,
          threads: nextThreads,
          messages: [],
          historyCursor: null,
          hasMoreHistory: false,
          historyLoaded: true,
          loadingHistory: false,
          streaming: null,
          tasks: this.createConnectedTasksState(conn.context, created.threadId),
          lastError: null,
        };
      });
      const updated = this.snapshot.active;
      if (updated) this.persistActiveThreads(updated.threads, created.threadId);
      if (this.knowledge.getSnapshot().hub && !created.isMain && created.messageCount === 0) {
        const lookup = initialSpaceId ? Promise.resolve(initialSpaceId)
          : this.knowledge.catalog().then(result => result.ok ? result.value.defaultSpaceId : undefined);
        await this.spaces.chooseDefault(created.threadId, lookup);
      }
      if (this.deniedTopicHosts && this.deniedTopicHosts === currentActive?.dshAccess?.hosts) {
        await this.retryTopicAccess(conn, created.threadId, signal);
      }
      if (supportsBotTasksView(conn.context)) {
        void this.refreshTasks();
      }
      return created;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async updateThread(args: BotThreadUpdateArgs, signal?: AbortSignal): Promise<BotThreadSummary> {
    const conn = this.connection;
    const topic = isBotCoordTopicId(args.threadId), epoch = this.topicEpoch;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)
      || (topic && (!this.canEditTopic(args.threadId) || args.title !== undefined))) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用多话题能力");
    }
    try {
      const raw = await conn.rpc("bot/thread/update", args, { signal }).catch(async error => {
        if (!topic || signal?.aborted || this.topicEpoch !== epoch || !this.supportsCoordTopics()
          || !(error instanceof BotError) || !error.code.startsWith("transport/")) throw error;
        // A missing receipt may follow a committed restore. Reconcile this exact ID without replaying the write.
        const result = parseBotThreadListResponse(await conn.rpc("bot/thread/list", { includeArchived: true }, { signal }));
        const thread = result?.threads.find(t => t.threadId === args.threadId);
        if (!thread || (args.pinned !== undefined && thread.pinned !== args.pinned)
          || (args.archived !== undefined && thread.archived !== args.archived)) throw error;
        return { thread };
      });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)
        || (topic && (epoch !== this.topicEpoch || !this.supportsCoordTopics()))) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadUpdateResponse(raw);
      if (!parsed || parsed.thread.threadId !== args.threadId || (topic && parsed.thread.isMain)) throw new BotError("protocol/args-invalid", "更新话题响应无效");
      if (topic) this.topicListRequest++;
      this.updateActive(a => {
        const row = parsed.thread;
        if (topic && row.archived && !this.topicsIncludeArchived) return { ...a, threads: a.threads.filter(t => t.threadId !== row.threadId) };
        if (topic && !a.threads.some(t => t.threadId === row.threadId)) return { ...a, threads: [...a.threads, row] };
        return { ...a, threads: a.threads.map(t => t.threadId === row.threadId ? row : t) };
      });
      const updated = this.snapshot.active;
      if (updated && !topic) this.persistActiveThreads(updated.threads, updated.activeThreadId ?? conn.context.threadId);
      const link = this.coordCenter.getSnapshot()?.link;
      if (topic && link?.topicThreadId === args.threadId) await this.openCoordTopic(link.originThreadId, link.goalId);
      return parsed.thread;
    } catch (error) {
      if (topic) this.topicChangeFailed(epoch, error);
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async clearThread(threadId?: string, signal?: AbortSignal): Promise<BotThreadClearResponse> {
    this.closeToolTrace?.();
    this.work.revoke();
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用清空话题上下文能力");
    }
    const targetId = threadId ?? this.currentThreadId(conn);
    if (isBotCoordTopicId(targetId)) throw new BotError("capability/unavailable", "任务话题不能清空聊天记录");
    const owner = this.requestOwner();
    try {
      const raw = await conn.rpc("bot/thread/clear", { threadId: targetId }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadClearResponse(raw);
      if (!parsed || parsed.thread.threadId !== targetId) throw new BotError("protocol/args-invalid", "清空上下文响应无效");
      // Retire only on confirmed success. Keep the fence across redials of this Bot.
      const requests = this.threadClears.get(targetId)?.requests ?? new Set<string>();
      this.threadClears.set(targetId, { requests });
      const invoking = this.invokingAction;
      if (invoking && invoking.scope === owner?.scope && invoking.threadId === targetId) {
        if (invoking.requestId) requests.add(invoking.requestId);
        this.invokingAction = undefined;
      }
      this.trackedByThread.delete(targetId);
      for (const progress of this.turnProgress.values()) if (progress.threadId === targetId) progress.terminal = "final";
      const cleanup = owner && this.options.cache.requests.clearActions(owner.scope, targetId);
      if (conn.context.coordTopics) this.clearCoordTopics();
      this.threadStates.set(targetId, {
        messages: [],
        historyCursor: null,
        hasMoreHistory: false,
        historyLoaded: true,
      });
      const isTargetCurrentlyActive = (this.snapshot.active?.activeThreadId ?? conn.context.threadId) === targetId;
      if (isTargetCurrentlyActive) {
        // Revoke the old binding before updateActive rebinds this same thread and socket.
        if (this.knowledge.getSnapshot().hub) this.knowledge.wipe();
        this.dropPrivateRecords();
        this.sentAttachmentThumbnails.clear();
        this.coord.clear();
        this.bumpAllTaskEpochs();
      }
      this.updateActive(a => {
        const isTargetActive = (a.activeThreadId ?? conn.context.threadId) === targetId;
        const nextThreads = a.threads.some(t => t.threadId === parsed.thread.threadId)
          ? a.threads.map(t => (t.threadId === parsed.thread.threadId ? parsed.thread : t))
          : a.threads;
        return {
          ...a,
          threads: nextThreads,
          ...(isTargetActive
            ? {
                messages: [],
                historyCursor: null,
                hasMoreHistory: false,
                historyLoaded: true,
                loadingHistory: false,
                streaming: null,
                computerTurnRecords: [],
                tasks: this.createConnectedTasksState(conn.context, targetId),
              }
            : {}),
        };
      });
      const updated = this.snapshot.active;
      if (updated && targetId === conn.context.threadId) {
        const dirEntry = this.snapshot.bots.find(b => b.nodeId === updated.nodeId && b.bot.botId === updated.botId);
        this.persistActiveHistory([], false, dirEntry);
      }
      if (updated) this.persistActiveThreads(updated.threads, updated.activeThreadId ?? conn.context.threadId);
      if (isTargetCurrentlyActive && supportsBotTasksView(conn.context)) {
        void this.refreshTasks();
      }
      if (cleanup) {
        try {
          for (const id of await cleanup) requests.add(id);
        } catch {
          if (this.connection === conn && this.currentThreadId(conn) === targetId) {
            this.updateActive(a => ({ ...a, lastError: "话题已清空，本机快捷操作记录未能清除" }));
          }
        }
      }
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async deleteThread(threadId: string, signal?: AbortSignal): Promise<BotThreadDeleteResponse> {
    this.closeToolTrace?.();
    this.work.revoke();
    const conn = this.connection;
    const topic = isBotCoordTopicId(threadId), epoch = this.topicEpoch;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn) || (topic && !this.canEditTopic(threadId))) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用多话题能力");
    }
    try {
      const raw = await conn.rpc("bot/thread/delete", { threadId }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_THREADS, conn) || (topic && epoch !== this.topicEpoch)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotThreadDeleteResponse(raw);
      if (!parsed || parsed.threadId !== threadId) throw new BotError("protocol/args-invalid", "删除话题响应无效");
      this.options.cache.retireThreads(conn.context.nodeId, conn.context.botId, [threadId]);
      if (topic) {
        this.topicEpoch++;
        this.topicListRequest++;
        this.coordCenter.close();
      } else if (conn.context.coordTopics) this.clearCoordTopics();
      this.threadStates.delete(threadId);
      const wasActive = this.snapshot.active?.activeThreadId === threadId;
      if (wasActive) {
        this.sentAttachmentThumbnails.clear();
        this.bumpAllTaskEpochs();
      }
      this.updateActive(a => ({
        ...a,
        threads: a.threads.filter(t => t.threadId !== threadId),
        ...(wasActive ? { tasks: this.createConnectedTasksState(conn.context, conn.context.threadId) } : {}),
      }));
      const updated = this.snapshot.active;
      if (updated && !topic) this.persistActiveThreads(updated.threads, wasActive ? conn.context.threadId : (updated.activeThreadId ?? conn.context.threadId));
      if (wasActive) {
        await this.selectThread(conn.context.threadId, signal);
      }
      return parsed;
    } catch (error) {
      if (topic) this.topicChangeFailed(epoch, error);
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async listMemories(args: BotMemoryListArgs, signal?: AbortSignal): Promise<BotMemoryListResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/list", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryListResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "记忆列表响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async searchMemories(args: BotMemorySearchArgs, signal?: AbortSignal): Promise<BotMemorySearchResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆检索能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/search", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemorySearchResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "记忆检索响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async upsertMemory(args: BotMemoryUpsertArgs, signal?: AbortSignal): Promise<BotMemoryUpsertResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/upsert", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryUpsertResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "保存记忆响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async deleteMemory(args: BotMemoryDeleteArgs, signal?: AbortSignal): Promise<BotMemoryDeleteResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/delete", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryDeleteResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "删除记忆响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async clearMemories(args: BotMemoryClearArgs, signal?: AbortSignal): Promise<BotMemoryClearResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用记忆管理能力");
    }
    try {
      const raw = await conn.rpc("bot/memory/clear", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_MEMORY, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotMemoryClearResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "清空记忆响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  /** Reverts a single turn-level memory update capsule item (`created` -> delete, `updated`/`deleted` -> restore). */
  async undoMemoryEvent(event: BotMemoryChangeEvent, signal?: AbortSignal): Promise<void> {
    const active = this.snapshot.active;
    if (!active || active.undoneMemoryEventIds.includes(event.eventId)) return;
    if (event.action === "created") {
      await this.deleteMemory({ scope: event.scope, memoryId: event.memoryId }, signal);
    } else {
      if (!event.previousContent) {
        throw new BotError("memory/not-found", "缺少变更前的记忆内容，请进入记忆管理页手动编辑");
      }
      await this.upsertMemory(
        {
          scope: event.scope,
          memoryId: event.memoryId,
          content: event.previousContent,
          ...(event.previousCategory ? { category: event.previousCategory } : {}),
          ...(event.previousPinned !== undefined ? { pinned: event.previousPinned } : {}),
          ...(event.previousLocked !== undefined ? { locked: event.previousLocked } : {}),
        },
        signal,
      );
    }
    this.updateActive(a =>
      a.undoneMemoryEventIds.includes(event.eventId)
        ? a
        : { ...a, undoneMemoryEventIds: [...a.undoneMemoryEventIds, event.eventId] },
    );
  }

  isCurrentManagedSkillConnection(context: BotContextV1): boolean {
    return this.connection?.context === context && !!context.managedSkillSpaceId && context.skills?.enabled === true
      && this.findPersonalBot(context.nodeId, context.botId)?.state === "ready"
      && this.snapshot.active?.offlineReadOnly === false && this.isCurrentCapabilityConnection(BOT_CAP_MANAGED_SKILLS);
  }

  async refreshManagedSkills(context: BotContextV1, change?: { skill: BotManagedSkillSummary; enabled: boolean }): Promise<void> {
    const conn = this.connection;
    const state = this.snapshot.active?.managedSkills;
    if (!conn || !this.isCurrentManagedSkillConnection(context) || state?.busy) return;
    // Only the exact row shown on this connection can be submitted, once, with its displayed revision.
    // Dispatch rows (Bot starts, computer runs) are status only and have no switch.
    if (change && (!state?.items.includes(change.skill) || change.skill.enabled === change.enabled || change.skill.mode === "dispatch")) return;
    const pending = { busy: true, items: change ? state!.items : [] };
    this.updateActive(a => ({ ...a, managedSkills: pending }));
    const current = () => this.snapshot.active?.managedSkills === pending && this.isCurrentManagedSkillConnection(context);
    const finish = (items: readonly BotManagedSkillSummary[], message?: string) => {
      if (current()) this.updateActive(a => ({ ...a, managedSkills: { items, busy: false, message } }));
    };
    let notice: string | undefined;
    if (change) {
      const { skill: { skillId, spaceId, revision }, enabled } = change;
      try {
        const raw = await conn.rpc("bot/skill/managed/set", { skillId, spaceId, enabled, expectedRevision: revision });
        const saved = parseBotManagedSkillSetResponse(raw)?.skill;
        if (!saved || saved.skillId !== skillId || saved.spaceId !== spaceId || saved.enabled !== enabled || saved.revision <= revision) {
          notice = "未能确认保存结果，请核对当前开关。";
        }
      } catch (error) {
        const code = error instanceof BotError ? error.code : null;
        if (code === "permission/denied" || code === "capability/unavailable" || code === "auth/expired") {
          return finish([], "授权已变化，请重新连接此 Bot。");
        }
        notice = code === "skill/conflict" ? "开关已在其他位置修改，请核对后再操作。"
          : code === "skill/not-found" ? "此技能已不可用。" : "保存结果未知，请核对当前开关。";
      }
    }
    // Changing one switch can also change dependency availability. Never retry a write.
    if (!current()) return;
    try {
      const result = parseBotManagedSkillListResponse(await conn.rpc("bot/skill/managed/list", {}));
      const dispatch = this.isCurrentCapabilityConnection(BOT_CAP_MANAGED_SKILLS_DISPATCH, conn);
      if (!result || result.skills.some(s => s.spaceId !== context.managedSkillSpaceId || (!dispatch && Object.hasOwn(s, "mode")))) {
        return finish([], "技能列表与当前空间不符或格式无效，请重新读取。");
      }
      finish(result.skills, notice);
    } catch (error) {
      const denied = error instanceof BotError && ["permission/denied", "auth/expired", "capability/unavailable"].includes(error.code);
      finish([], denied ? "授权已变化，请重新连接此 Bot。" : `${notice ?? ""}未能读取技能，请刷新。`);
    }
  }

  async listSkills(includePublic = true, signal?: AbortSignal): Promise<BotSkillListResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/list", { includePublic }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillListResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "Skill 列表响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async getSkill(slug: string, source?: BotSkillSource, signal?: AbortSignal): Promise<BotSkillDetail> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/get", source ? { slug, source } : { slug }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillGetResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "Skill 详情响应无效");
      return parsed.skill;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async upsertSkill(args: BotSkillUpsertArgs, signal?: AbortSignal): Promise<BotSkillUpsertResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/upsert", args, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillUpsertResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "保存 Skill 响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async deleteSkill(slug: string, signal?: AbortSignal): Promise<BotSkillDeleteResponse> {
    const conn = this.connection;
    if (!conn || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
      throw new BotError("capability/unavailable", "当前 Bot 节点未启用 Skills 能力");
    }
    try {
      const raw = await conn.rpc("bot/skill/delete", { slug }, { signal });
      if (signal?.aborted || !this.isCurrentCapabilityConnection(BOT_CAP_SKILLS, conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      const parsed = parseBotSkillDeleteResponse(raw);
      if (!parsed) throw new BotError("protocol/args-invalid", "删除 Skill 响应无效");
      return parsed;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  // ----- Admin Mac Computer Control (`bot/computer/*`) -------------------

  autoReviewAvailable(turnId?: string): boolean {
    const active = this.snapshot.active;
    if (!active || active.offlineReadOnly || active.revokedReason || active.computer?.botEnabled === false
      || !supportsBotAutoReview(active.context) || (turnId && turnId !== reviewTurn(active))) return false;
    const session = this.privateSession(true), spaces = this.spaces.getSnapshot();
    return !!session && !spaces.threadRoutes[session.threadId] && !(active.streaming && spaces.turnRoutes[active.streaming.turnId]);
  }

  private async refreshReviewTrust(): Promise<void> {
    const state = this.snapshot.active?.autoReview, conn = this.connection;
    if (!conn || conn.context.autoReview !== "enforce" || state?.phase !== "ready" || !state.turnId
      || state.preference.mode !== "manual" || !this.autoReviewAvailable(state.turnId)) return;
    const serial = ++this.reviewTrustRequest;
    const next = await readReviewTrust(conn, state.threadId, state.turnId);
    if (serial !== this.reviewTrustRequest || this.snapshot.active?.autoReview !== state || !this.autoReviewAvailable(state.turnId)) return;
    if (state.trustError !== next.trustError || state.trust?.active !== next.trust?.active || !sameReviewScope(state.trust, next.trust)) {
      this.updateActive(a => ({ ...a, autoReview: { ...state, ...next } }));
    }
  }

  refreshAutoReview(): Promise<boolean> {
    return this.updateAutoReview();
  }

  async updateAutoReview(edit?: { expected: AutoReviewState; change: AutoReviewChange }): Promise<boolean> {
    const active = this.snapshot.active, session = this.privateSession(true);
    if (!active || !session || !this.autoReviewAvailable() || active.autoReview?.phase === "saving" || active.autoReview?.phase === "loading") return false;
    const { conn, threadId, current } = session;
    const turnId = reviewTurn(active);
    const previous = active.autoReview;
    if (edit && (!previous || previous !== edit.expected || previous.phase !== "ready" || previous.turnId !== turnId
      || previous.threadId !== threadId
      || (typeof edit.change === "string" && (!turnId || !previous.trust
        || previous.trust.expiresAt <= this.now() + (active.privateServerOffset ?? 0))))) return false;
    const pending: AutoReviewState = { phase: edit ? "saving" : "loading" };
    const original = this.reviewTrustRequest;
    // The exact in-memory snapshot is the write token. A reconnect, takeover or topic switch retires it.
    const valid = () => this.snapshot.active?.autoReview === pending && current() && this.autoReviewAvailable(turnId);
    this.updateActive(a => ({ ...a, autoReview: pending }));
    if (!valid()) return false;
    try {
      const result = edit && previous?.phase === "ready" ? await writeAutoReview(conn, previous, edit.change)
        : await readAutoReview(conn, active, threadId, turnId);
      if (!valid()) return false;
      this.updateActive(a => ({ ...a, autoReview: result }));
      // A change notification can precede the reply to our own read or grant.
      if (original !== this.reviewTrustRequest) void this.refreshReviewTrust();
      return true;
    } catch (error) {
      if (!valid()) return false;
      const rejection = edit && reviewRejection(error, edit.change);
      if (rejection) {
        // Only an explicit rejection permits an automatic read. Never replay the user's write.
        const fresh = await readAutoReview(conn, active, threadId, turnId).catch(() => undefined);
        if (!valid()) return false;
        if (fresh) {
          this.updateActive(a => ({ ...a, autoReview: { ...fresh, notice: `${rejection}已重新读取，请核对后再选择。` } }));
          if (original !== this.reviewTrustRequest) void this.refreshReviewTrust();
          return false;
        }
      }
      const message = rejection ? `${rejection}请重新读取审批设置。` : edit
        ? "更改结果待核实，请重新读取审批设置。" : "未能读取审批设置，请重试。";
      this.updateActive(a => ({ ...a, autoReview: { phase: "error", message } }));
      return false;
    }
  }

  private isCurrentComputerConnection(expected?: BotConnectionHandle): boolean {
    const conn = expected ?? this.connection;
    const active = this.snapshot.active;
    return conn !== null
      && this.connection === conn
      && conn.isOpen()
      && active?.connectionState === "connected"
      && active.context === conn.context
      && conn.context.negotiatedCaps.includes(BOT_CAP_COMPUTER)
      && conn.context.computer?.enabled === true
      && this.registration?.registrationId === conn.context.registrationId
      && this.registration.epoch === conn.context.authEpoch.registration
      && this.owner !== null
      && sameSession(this.owner, this.options.account.getAuthorizedSession())
      && platformGenerationMatches(conn.generation, this.options.account.currentGeneration());
  }

  async refreshComputerStatus(signal?: AbortSignal): Promise<BotComputerStatusResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制能力仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.computerStatus({ signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        computer: result.context,
        computerStateMode: result.context.controlMode,
        computerProfile: result.profile,
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async openComputerStream(signal?: AbortSignal): Promise<BotComputerStreamOpenResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑屏幕直连仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.openComputerStream({ signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        computerStateMode: result.controlMode,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                display: result.display,
                controlMode: result.controlMode === "estop" ? "idle" : result.controlMode,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async closeComputerStream(sessionId: string, signal?: AbortSignal): Promise<BotComputerStreamCloseResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑屏幕连接已关闭");
    }
    try {
      return await conn.closeComputerStream(sessionId, { signal });
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async controlComputer(action: BotComputerControlAction, signal?: AbortSignal): Promise<BotComputerControlResult> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制能力仅对当前已授权的管理员会话可用");
    }
    try {
      if (this.snapshot.active?.autoReview && action !== "release") this.updateActive(a => ({ ...a, autoReview: undefined }));
      const result = await conn.controlComputer(action, { signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        computerStateMode: result.controlMode,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                controlMode: result.controlMode === "estop" ? "idle" : result.controlMode,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async getComputerSettings(signal?: AbortSignal): Promise<BotComputerSettings> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制设置仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.getComputerSettings({ signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.updateActive(a => ({
        ...a,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                botEnabled: result.enabled,
                execPolicy: result.execPolicy,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async setComputerSettings(
    patch: BotComputerSettingsSetArgs,
    signal?: AbortSignal,
  ): Promise<BotComputerSettings> {
    const conn = this.connection;
    if (!conn || signal?.aborted || !this.isCurrentComputerConnection(conn)) {
      throw new BotError("capability/unavailable", "电脑控制设置仅对当前已授权的管理员会话可用");
    }
    try {
      const result = await conn.setComputerSettings(patch, { signal });
      if (signal?.aborted || !this.isCurrentComputerConnection(conn)) {
        throw new BotError("turn/cancelled", "Bot 连接已变更");
      }
      this.closeToolTrace?.();
      if (!result.enabled) {
        this.stopComputerStreamsBestEffort();
      }
      this.updateActive(a => ({
        ...a,
        autoReview: undefined,
        ...(a.computer
          ? {
              computer: {
                ...a.computer,
                botEnabled: result.enabled,
                execPolicy: result.execPolicy,
              },
            }
          : {}),
      }));
      return result;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  // ----- Personal Schedules CRUD (`bot/schedule/*`) -----------------------

  async refreshSchedules(): Promise<readonly BotSchedule[]> {
    const active = this.snapshot.active;
    const conn = this.connection;
    if (!active || !conn || !conn.isOpen()) return [];
    this.updateActive(a => ({ ...a, schedulesLoading: true, schedulesError: null }));
    try {
      const listArgs = conn.context.negotiatedCaps.includes(BOT_CAP_THREADS)
        ? {}
        : { threadId: conn.context.threadId };
      const res = (await conn.rpc("bot/schedule/list", listArgs)) as {
        schedules?: readonly BotSchedule[];
      };
      if (this.connection !== conn) return [];
      const schedules = res?.schedules ?? [];
      this.updateActive(a => ({ ...a, schedules, schedulesLoading: false, schedulesError: null }));
      return schedules;
    } catch (error) {
      const botErr = error instanceof BotError ? error : null;
      this.updateActive(a => ({
        ...a,
        schedulesLoading: false,
        schedulesError: botErr ? humanizeBotRpcError(botErr.code, botErr.message) : (error instanceof Error ? error.message : "读取定时任务失败"),
      }));
      return [];
    }
  }

  async createSchedule(args: BotScheduleCreateArgs): Promise<BotSchedule> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    try {
      const payload: BotScheduleCreateArgs =
        !args.threadId && conn.context.negotiatedCaps.includes(BOT_CAP_THREADS) && this.snapshot.active?.activeThreadId
          ? { ...args, threadId: this.snapshot.active.activeThreadId }
          : args;
      const res = (await conn.rpc("bot/schedule/create", payload)) as { schedule: BotSchedule };
      await this.refreshSchedules();
      return res.schedule;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async updateSchedule(args: BotScheduleUpdateArgs): Promise<BotSchedule> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    try {
      const res = (await conn.rpc("bot/schedule/update", args)) as { schedule: BotSchedule };
      await this.refreshSchedules();
      return res.schedule;
    } catch (error) {
      if (error instanceof BotError) throw new BotError(error.code, humanizeBotRpcError(error.code, error.message));
      throw error;
    }
  }

  async pauseSchedule(scheduleId: string): Promise<void> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    await conn.rpc("bot/schedule/pause", { scheduleId });
    await this.refreshSchedules();
  }

  async resumeSchedule(scheduleId: string): Promise<BotSchedule> {
    return this.updateSchedule({ scheduleId, status: "active" });
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) throw new BotError("transport/internal", "未连接到 Bot 节点");
    await conn.rpc("bot/schedule/delete", { scheduleId });
    await this.refreshSchedules();
  }

  // ----- Chunked Attachment Upload (`bot/attachment/*`) -------------------

  private attachmentThumbnailScope(conn?: BotConnectionHandle | null): string | null {
    const owner = this.owner;
    const reg = this.registration;
    const active = this.snapshot.active;
    const ctx = conn?.context ?? active?.context;
    if (!owner || !reg || !active || !ctx) return null;
    const threadId = active.activeThreadId ?? ctx.threadId;
    const route = this.spaces.getSnapshot().threadRoutes[threadId];
    const spaceRevision = route
      ? (this.spaces.getSnapshot().items.find(item => item.spaceId === route.spaceId)?.revision ?? 0)
      : 0;
    return JSON.stringify([
      owner.platformId,
      owner.platformOrigin,
      owner.accountId,
      owner.loginSessionId,
      owner.deviceId,
      owner.deviceKeyFingerprint,
      reg.registrationId,
      reg.epoch,
      active.nodeId,
      active.botId,
      ctx.authEpoch.account,
      ctx.authEpoch.node,
      ctx.authEpoch.registration,
      ctx.authEpoch.botGrant,
      threadId,
      route?.spaceId ?? null,
      spaceRevision,
    ]);
  }

  subscribeAttachmentThumbnails = (listener: () => void): (() => void) =>
    this.sentAttachmentThumbnails.subscribe(listener);

  readCachedAttachmentThumbnail(attachmentId: string): ImageThumbnailEntry | null {
    if (!attachmentId) return null;
    const scopeKey = this.attachmentThumbnailScope(this.connection);
    if (!scopeKey) return null;
    return this.sentAttachmentThumbnails.get(scopeKey, attachmentId);
  }

  getAttachmentThumbnailState(attachmentId: string): ThumbnailState {
    const entry = this.readCachedAttachmentThumbnail(attachmentId);
    return entry ? entry.readyState : IDLE_THUMBNAIL_STATE;
  }

  async uploadAttachment(input: {
    readonly fileName: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly width?: number | undefined;
    readonly height?: number | undefined;
    readonly signal?: AbortSignal;
    readonly onProgress?: (sentBytes: number, totalBytes: number) => void;
  }): Promise<BotAttachmentRef> {
    const conn = this.connection;
    if (!conn || !conn.isOpen()) {
      throw new BotError("transport/internal", "未连接到 Bot 节点");
    }
    const allowedMimeTypes = this.snapshot.active?.attachmentMimeTypes ?? BOT_ALLOWED_ATTACHMENT_MIME_TYPES;
    if (!allowedMimeTypes.some(mime => mime === input.mimeType)) {
      throw new BotError("attachment/mime-not-allowed", `不支持的附件类型：${input.mimeType}`);
    }
    const maxBytes = conn.context.limits.maxAttachmentBytes;
    if (input.bytes.byteLength <= 0 || input.bytes.byteLength > maxBytes) {
      throw new BotError("attachment/too-large", `附件大小超出限制（最大 ${Math.floor(maxBytes / (1024 * 1024))} MiB）`);
    }

    const digest = this.sha256Hex(input.bytes);
    const uploadId = `up_${b64urlEncode(await this.options.crypto.randomBytes(12))}`;
    const chunkSize = Math.min(
      conn.context.limits.maxAttachmentChunkBytes,
      BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
    );

    await conn.rpc(
      "bot/attachment/begin",
      {
        uploadId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        totalBytes: input.bytes.byteLength,
        sha256: digest,
      },
      { signal: input.signal },
    );

    try {
      let seq = 0;
      for (let offset = 0; offset < input.bytes.byteLength; offset += chunkSize) {
        if (input.signal?.aborted) throw new BotError("turn/cancelled", "附件上传已取消");
        const slice = input.bytes.subarray(offset, Math.min(offset + chunkSize, input.bytes.byteLength));
        await conn.rpc(
          "bot/attachment/chunk",
          {
            uploadId,
            seq,
            data: encodeBase64(slice),
          },
          { signal: input.signal },
        );
        seq++;
        input.onProgress?.(Math.min(offset + slice.byteLength, input.bytes.byteLength), input.bytes.byteLength);
      }
      const committed = (await conn.rpc(
        "bot/attachment/commit",
        { uploadId, sha256: digest },
        { signal: input.signal },
      )) as { attachment: BotAttachmentRef };
      if (conn === this.connection && isBotChatImageMimeType(committed.attachment.mimeType)) {
        const scopeKey = this.attachmentThumbnailScope(conn);
        if (scopeKey) {
          this.sentAttachmentThumbnails.set(scopeKey, committed.attachment.attachmentId, {
            mediaType: committed.attachment.mimeType,
            bytes: input.bytes,
            width: input.width,
            height: input.height,
          });
        }
      }
      return committed.attachment;
    } catch (error) {
      if (conn.isOpen()) {
        await conn.rpc("bot/attachment/abort", { uploadId }).catch(() => undefined);
      }
      throw error;
    }
  }

  // ----- P4-D Task Deliverable Snapshots (`bot/task/file/*`, logic in ./bot-task-files.ts) -----

  private createTaskFilesController(bytes: TaskFileByteCache): BotTaskFilesController<BotTaskFileToken> {
    return new BotTaskFilesController<BotTaskFileToken>({
      session: () => {
        const active = this.snapshot.active;
        return active ? { tasks: active.tasks, nodeId: active.nodeId, botId: active.botId } : null;
      },
      updateTasks: updater => this.updateActive(a => {
        const tasks = updater(a.tasks);
        return tasks === a.tasks ? a : { ...a, tasks };
      }),
      liveToken: () => {
        const conn = this.connection;
        const context = this.snapshot.active?.context ?? null;
        if (!conn || !context || !supportsBotTaskFiles(context)) return null;
        const threadId = this.currentThreadId(conn);
        const scopeKey = botTaskScopeKey(context, threadId);
        return this.isCurrentTaskScope(conn, context, threadId, scopeKey) ? { conn, context, threadId, scopeKey } : null;
      },
      isLive: token => supportsBotTaskFiles(token.context)
        && this.isCurrentTaskScope(token.conn, token.context, token.threadId, token.scopeKey),
      supported: () => supportsBotTaskFiles(this.snapshot.active?.context),
      request: (token, method, args) => this.taskRequest(token.context, method, args),
      // Phone copies are kept only when the task cache (and therefore every retirement hook) is wired.
      cacheScope: () => (this.options.taskCache ? this.activeTaskCacheScope() : null),
      sha256Hex: data => this.sha256Hex(data),
      now: () => this.now(),
      humanize: humanizeBotRpcError,
      permissionDenied: (taskId, error) => this.handleTaskPermissionDenied(taskId, error),
      recordDetailFiles: detail => {
        const scope = this.activeTaskCacheScope();
        if (!scope) return;
        this.options.taskCache?.recordDetailSnapshot(scope, {
          task: detail.task,
          commands: detail.commands,
          pendingHints: detail.pendingHints,
          files: detail.files,
          syncedAt: detail.syncedAt,
        });
      },
    }, bytes);
  }

  /** Refresh the node-held snapshot list (all tasks when `taskId` is omitted). Read-only. */
  listTaskFiles(taskId?: string) { return this.taskFiles.list(taskId); }

  /** Declared deliverables of the bound session that may be snapshotted. Read-only; needs the host online. */
  listTaskFileExports(taskId: string) { return this.taskFiles.exports(taskId); }

  /** Explicit user action only: copies one declared deliverable version into a node-held snapshot. */
  snapshotTaskFile(taskId: string, exportId: string) { return this.taskFiles.snapshot(taskId, exportId); }

  /** Verified chunked read of a `ready` snapshot; serves the phone copy for the same scope and digest first. */
  readTaskFile(snapshotId: string) { return this.taskFiles.read(snapshotId); }

  /** `delete` requires `{ confirmed: true }` from an explicit UI confirmation. */
  changeTaskFile(snapshotId: string, action: BotTaskFileAction, options?: { readonly confirmed?: boolean }) {
    return this.taskFiles.change(snapshotId, action, options);
  }

  /** Zero-RPC check for phone copies of the open task's ready snapshots. */
  checkTaskFileLocalCopies(taskId: string) { return this.taskFiles.checkLocalCopies(taskId); }

  clearTaskFileNotice(taskId: string) { this.taskFiles.clearNotice(taskId); }

  // ----- P5 Node-held Follow-ups (`bot/task/queue/*`, logic in ./bot-task-queue.ts) -----

  private followUpMessages(active: ActiveBotSessionSnapshot) {
    return active.messages.filter(m => !m.truncated && this.taskDispatch.available(active.context, m.messageId));
  }

  private createTaskQueueController(): BotTaskQueueController<BotTaskFileToken> {
    return new BotTaskQueueController<BotTaskFileToken>({
      session: () => {
        const active = this.snapshot.active;
        return active ? { tasks: active.tasks, activeThreadId: active.activeThreadId, messages: this.followUpMessages(active) } : null;
      },
      updateTasks: updater => this.updateActive(a => {
        const tasks = updater(a.tasks);
        return tasks === a.tasks ? a : { ...a, tasks };
      }),
      liveToken: () => {
        const conn = this.connection;
        const context = this.snapshot.active?.context ?? null;
        if (!conn || !context || !this.taskMainThread(context) || !supportsBotTaskQueue(context)) return null;
        const threadId = this.currentThreadId(conn);
        const scopeKey = botTaskScopeKey(context, threadId);
        return this.isCurrentTaskScope(conn, context, threadId, scopeKey) ? { conn, context, threadId, scopeKey } : null;
      },
      isLive: token => this.taskMainThread(token.context) && supportsBotTaskQueue(token.context)
        && this.isCurrentTaskScope(token.conn, token.context, token.threadId, token.scopeKey),
      supported: () => supportsBotTaskQueue(this.snapshot.active?.context),
      submitSupported: token => supportsBotTaskQueueSubmit(token.context) && this.taskDispatchContext() === token.context
        && !this.taskDispatch.state && knownTaskVersion(this.snapshot.active?.tasks.detail?.task.target.versionFamily ?? ""),
      request: (token, method, args) => this.taskRequest(token.context, method, args),
      newOperationId: async () => `qop_${b64urlEncode(await this.options.crypto.randomBytes(12))}`,
      now: () => this.now(),
      humanize: humanizeBotRpcError,
      permissionDenied: (taskId, error) => this.handleTaskPermissionDenied(taskId, error),
      refreshDetail: taskId => this.refreshTaskDetail(taskId),
    });
  }

  /** Read-only refresh of the open task's node-held follow-ups. */
  loadTaskQueue(taskId: string) { return this.taskQueue.list(taskId); }

  /** The user's own sent messages that may be staged as a follow-up of the open task (zero RPC). */
  taskQueueStageCandidates(taskId: string, options?: { readonly exclude?: string | null }): readonly BotTaskQueueCandidate[] {
    const active = this.snapshot.active;
    const detail = active?.tasks.detail;
    if (!active || !detail || detail.taskId !== taskId || !supportsBotTaskQueue(active.context)) return [];
    return taskQueueStageCandidates({
      task: detail.task,
      activeThreadId: active.activeThreadId,
      messages: this.followUpMessages(active),
      items: currentTaskQueueState(active.tasks)?.items ?? [],
      evidence: detail.evidence?.items ?? [],
      usedElsewhere: this.taskQueue.usedElsewhere(taskId),
      exclude: options?.exclude ?? null,
    });
  }

  /** Explicit user action only. */
  stageTaskQueueItem(taskId: string, messageId: string) { return this.taskQueue.stage(taskId, messageId); }

  /** Explicit user action only. */
  editTaskQueueItem(taskId: string, itemId: string, messageId: string) { return this.taskQueue.edit(taskId, itemId, messageId); }

  /** Explicit user action only. */
  withdrawTaskQueueItem(taskId: string, itemId: string) { return this.taskQueue.withdraw(taskId, itemId); }

  /** Explicit 复核 after reconnect; status-only, never sends. */
  reviewTaskQueueItem(taskId: string, itemId: string) { return this.taskQueue.review(taskId, itemId); }

  /** Requires `{ confirmed: true }` from an explicit UI confirmation. */
  submitTaskQueueItem(taskId: string, itemId: string, options?: { readonly confirmed?: boolean }) {
    return this.taskQueue.submit(taskId, itemId, options);
  }

  clearTaskQueueNotice(taskId: string) { this.taskQueue.clearNotice(taskId); }

  // ----- Chunked Deliverable Reading (`bot/deliverable/read`) -------------

  isCurrentDeliverableConnection(context: BotContextV1): boolean {
    const conn = this.connection;
    return conn !== null && conn.context === context && this.isCurrentAuthorizedConnection(conn)
      && Math.min(context.leaseExpiresAt, context.policyExpiresAt) > this.now();
  }

  async readDeliverable(deliverableId: string, signal?: AbortSignal): Promise<BotLoadedDeliverable> {
    if (signal?.aborted) throw new BotError("turn/cancelled", "读取交付物已取消");
    const conn = this.connection;
    if (!conn || !this.isCurrentDeliverableConnection(conn.context)) {
      throw new BotError("transport/internal", "未连接到 Bot 节点");
    }
    const threadId = this.currentThreadId(conn);
    const checkCurrent = () => {
      if (signal?.aborted || this.connection !== conn || !this.isCurrentDeliverableConnection(conn.context)
          || this.currentThreadId(conn) !== threadId) {
        throw new BotError("turn/cancelled", "读取交付物已取消");
      }
    };
    const cacheKey = JSON.stringify([threadId, deliverableId]);
    const cached = this.deliverableCache.get(cacheKey);
    if (cached) return cached;

    const chunkSize = Math.min(
      conn.context.limits.maxDeliverableChunkBytes,
      BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
    );

    const parts: Uint8Array[] = [];
    let offset = 0;
    let totalBytes = 0;
    let fileName = deliverableId;
    let mimeType = "application/octet-stream";
    let expectedSha256 = "";

    while (true) {
      checkCurrent();
      const chunk = (await conn.rpc(
        "bot/deliverable/read",
        { deliverableId, offset, length: chunkSize },
        { signal },
      )) as BotDeliverableChunk;
      checkCurrent();

      if (offset === 0) {
        totalBytes = chunk.bytes;
        fileName = chunk.fileName;
        mimeType = chunk.mimeType;
        expectedSha256 = chunk.sha256;
      } else if (chunk.sha256 !== expectedSha256 || chunk.bytes !== totalBytes) {
        throw new BotError("deliverable/invalid-range", "交付物分片元数据不一致");
      }

      const decoded = chunk.data.length > 0 ? base64Decode(chunk.data) : new Uint8Array(0);
      parts.push(decoded);
      offset += decoded.byteLength;
      if (chunk.eof || offset >= totalBytes) break;
      if (decoded.byteLength === 0) break;
    }

    const combined = new Uint8Array(offset);
    let cursor = 0;
    for (const part of parts) {
      combined.set(part, cursor);
      cursor += part.byteLength;
    }

    if (combined.byteLength !== totalBytes || this.sha256Hex(combined) !== expectedSha256) {
      throw new BotError("deliverable/invalid-range", "交付物校验和或字节长度不匹配");
    }

    checkCurrent();
    const loaded: BotLoadedDeliverable = {
      deliverableId,
      fileName,
      mimeType,
      bytes: combined,
      byteLength: combined.byteLength,
      sha256: expectedSha256,
    };
    // Bound in-memory deliverable cache to at most 8 items per open bot session.
    if (this.deliverableCache.size >= 8) {
      const oldest = this.deliverableCache.keys().next().value;
      if (oldest !== undefined) this.deliverableCache.delete(oldest);
    }
    this.deliverableCache.set(cacheKey, loaded);
    return loaded;
  }

  private activeCacheScope(active = this.snapshot.active): BotCacheScopeTuple | null {
    const owner = this.owner;
    const reg = this.registration;
    if (!active?.context || !owner || owner.platformId === null || !reg ||
        active.context.registrationId !== reg.registrationId || active.context.authEpoch.registration !== reg.epoch) return null;
    return {
      platformId: owner.platformId,
      platformOrigin: owner.platformOrigin,
      accountId: owner.accountId,
      loginSessionId: owner.loginSessionId,
      deviceId: owner.deviceId,
      deviceKeyFingerprint: owner.deviceKeyFingerprint,
      registrationId: reg.registrationId,
      registrationEpoch: reg.epoch,
      nodeId: active.nodeId,
      botId: active.botId,
      botGrantEpoch: active.context.authEpoch.botGrant,
    };
  }

  private clearPendingTurn(requestId: string, threadId?: string): void {
    const scope = this.activeCacheScope();
    if (!scope) return;
    const key = botCacheScopeKey(scope);
    void this.options.cache.requests.retire(row => row.scope === key && row.namespace === "turn" && row.requestId === requestId
      && (!threadId || threadId === row.threadId)).catch(() => {});
    this.options.cache.clearPendingTurn(scope, requestId);
  }

  private syncRecentPreview(nodeId: string, botId: string, messages: readonly BotChatMessage[]): void {
    const { lastMessagePreview: text, lastMessageAt: at } = projectLatestMessagePreview(messages);
    if (!text || at === undefined) return;
    const key = botPrefKey(nodeId, botId);
    const prev = this.snapshot.recentPreviews?.[key];
    if (prev?.text === text && prev.at === at) return;
    this.publish({
      ...this.snapshot,
      recentPreviews: {
        ...(this.snapshot.recentPreviews ?? {}),
        [key]: { text, at },
      },
    });
  }

  private persistActiveHistory(
    messages: readonly BotChatMessage[],
    partial: boolean,
    dirEntry: AppBotDirectoryItem | undefined,
  ): void {
    const active = this.snapshot.active;
    if (active) {
      this.syncRecentPreview(active.nodeId, active.botId, messages);
    }
    const scope = this.activeCacheScope();
    if (!active?.context || !scope) return;
    // Persist only the main thread's history to the 96 KiB offline Keystore cache.
    if (active.activeThreadId && active.activeThreadId !== active.context.threadId) return;
    const pendingId = active.inFlightRequest ? `local:${active.inFlightRequest.requestId}` : null;
    this.options.cache.recordHistory(scope, toHistoryItemsForCache(messages.filter(m => m.messageId !== pendingId)), partial, {
      nodeDisplayName: dirEntry?.nodeDisplayName ?? active.nodeDisplayName,
      displayName: dirEntry?.bot.displayName ?? active.displayName,
      description: dirEntry?.bot.description ?? active.description,
      avatar: dirEntry?.bot.avatar ?? null,
      role: dirEntry?.role ?? "user",
      capabilityPacks: active.context.capabilityPacks,
      allowedModels: active.context.modelCatalog,
    }, active.context.threadId);
  }

  private stopComputerStreamsBestEffort(): void {
    try {
      this.options.stopComputerStreams?.();
    } catch {
      /* best-effort native teardown */
    }
  }

  private teardownConnection(reason: string): void {
    this.closeToolTrace?.();
    this.work.revoke();
    clearTimeout(this.retry?.timer);
    this.retry = null;
    this.bumpAllTaskEpochs();
    this.stopComputerStreamsBestEffort();
    this.connectAbort?.abort();
    this.connectAbort = null;
    const conn = this.connection;
    this.connection = null;
    this.turnReplay = null;
    if (reason !== "redial") {
      this.resetTurnProgress();
      this.sentAttachmentThumbnails.clear();
    }
    this.deliverableCache.clear();
    if (conn) {
      try { conn.close(1000, reason); } catch { /* ignore */ }
    }
    this.syncSpaces(true);
  }
}

export const emptyBotStoreSnapshot: BotStoreSnapshot = {
  directoryStatus: "idle",
  bots: [],
  cachedBots: [],
  recentPreviews: {},
  directoryError: null,
  refreshingDirectory: false,
  checkedAt: null,
  personal: emptyPersonalBots,
  active: null,
};
export const noBotStoreSubscription = () => () => {};
export const getEmptyBotStoreSnapshot = () => emptyBotStoreSnapshot;

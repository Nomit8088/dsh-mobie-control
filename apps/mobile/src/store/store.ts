/**
 * App-wide zustand store (vanilla store + React hook in AppStoreProvider).
 *
 * Responsibilities (task P2 "UI"):
 * - own the injected contracts: AppClient / HostStore / PairingApi / DeviceCrypto
 *   (no transport/TLS/WS logic lives in the UI);
 * - custom lightweight navigation state (no expo-router);
 * - per-open-session ChatReducer instance wired to the client push frames;
 * - host switching clears every transient (pending / streaming / subId);
 * - pending centre state machine (pending -> submitted -> settled ...) with the
 *   protocol's "no fake success" rules (§7.5/§7.5.1);
 * - revoked / fatal / reconnecting phases, AppState foreground hook and the
 *   Settings connection self-test.
 *
 * Deliberately imports no React Native modules so the whole store can run in
 * `node --test` against the fake client.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  ApprovalRequestFrame,
  AnswerValue,
  ArchivedFilter,
  AssistantFrame,
  BindingRevokedFrame,
  ByeFrame,
  EventFrame,
  InteractionClosedFrame,
  PendingItem,
  QuestionAnswerItem,
  QuestionRequestFrame,
  RespondValue,
  SendContentPart,
  SessionSummary,
  SubEndFrame,
  WorkspaceListValue,
  ControlCatalog,
  ModelSelection,
  SessionControlSettings,
  SessionSettingsPatch,
  CommandExecuteValue,
  HostCommandSummary,
  HostSkillSummary,
} from "@dsh-mobile/protocol";
// Runtime helpers (not types): the update path verifies the manifest itself, so
// these must be real imports or `verbatimModuleSyntax` erases them.
import {
  CAP_DEVICE,
  CAP_FILE,
  CAP_SESSION_QUEUE,
  UPDATE_SIGNING_PUBLIC_KEY,
  b64urlEncode,
  verifyApkUpdate,
  type SignedApkUpdateManifest,
} from "@dsh-mobile/protocol";
import type { AttachmentLimits, AttachmentUploadState, DraftAttachment } from "../attachments/types.ts";
import { buildSendContent, hasSendableContent } from "../attachments/types.ts";
import {
  ATTACHMENT_UNAVAILABLE_TEXT,
  DEFAULT_ATTACHMENT_LIMITS,
  attachmentCountError,
  attachmentSizeError,
} from "../attachments/limits.ts";
import type { ChatReducer, ChatViewState } from "../contracts/chat.ts";
import { chatTurnActive } from "../chat/index.ts";
import { ChatHistoryCache } from "./chat-history-cache.ts";
import {
  composeQueueRows,
  reconcilePendingQueue,
  type QueuedMessageView,
  type SessionQueueView,
} from "../chat/queue.ts";
import type { HostNotificationPreferences, NotificationDestination, NotificationRuntimeSnapshot } from "../contracts/notifications.ts";
import type { ClientEvents } from "../contracts/client.ts";
import { hostHasGateway, type ConnectionPhase, type HostBinding, type HostBindingPatch } from "../contracts/host.ts";
import type { AppDependencies, RunSelfTestRow, SelfTestOptions, SelfTestStep } from "./deps.ts";
import {
  activePendingCount,
  allQuestionsAnswerable,
  applyClosedToPending,
  applyRespondResult,
  applyRespondStarted,
  buildQuestionAnswers,
  checkPairingRaw,
  clampText,
  describeError,
  describePairingError,
  errorCodeOf,
  formatOutcome,
  hasManualPairingErrors,
  isPairingPayloadExpired,
  isPendingActive,
  isPendingRespondable,
  isPendingRetryable,
  makeRequestId,
  mergePendingList,
  normalizePairCode,
  pendingCardFromApproval,
  pendingCardFromQuestion,
  pendingStatusLabel,
  pendingStatusTone,
  redactSensitive,
  sessionPendingCards,
  sortPendingCards,
  summarizeQuestionAnswers,
  summarizeSelfTest,
  validateManualPairing,
  type DescribedError,
  type ManualPairingInput,
  type PendingCard,
} from "./logic.ts";
import { UNGROUPED_KEY, resolveCurrentWorkspace } from "./workspaces.ts";
import { isSameHostOrder, reorderHostIds } from "../ui/codex/host-organization.ts";
import {
  decideUpdate,
  describeUpdateRefusal,
  describeDownloadFailure,
  artifactFileName,
  artifactUrl,
  decodeBase64Url,
  downloadMatchesManifest,
  type UpdateStatus,
} from "../update/logic.ts";
import type { AppBuildInfo, ApkDownloadInput, ApkDownloadState, DownloadedApk } from "../contracts/update.ts";
import { INITIAL_GOAL, createSessionGoalController, type SessionGoalState, type SessionGoalActions } from "./session-goal.ts";
import { INITIAL_ACTIVITY, createSessionActivityController, type SessionActivityState, type SessionActivityActions } from "./session-activity.ts";
import { createStreamPublisher, isCoalescibleChatChunk, type StreamPublisher } from "./stream-publisher.ts";
import type { ChatDraftScope } from "./chat-drafts.ts";
import { getChatReadingRepository } from "../chat/reading-position.ts";

/**
 * New-session failures need actionable copy: the three workspace codes each
 * imply a different user action (refresh workspaces / fix host config / do
 * nothing). Everything else keeps the generic non-retry warning (§4.4).
 */
function createSessionErrorText(error: unknown): string {
  const code = errorCodeOf(error);
  switch (code) {
    case "workspace/not-found":
      return "新建会话失败：目标工作区已不存在（请在电脑端确认后重选）";
    case "workspace/default-unavailable":
      return "新建会话失败：电脑端配置的默认工作区不可用（目录缺失或未注册）";
    case "workspace/attach-failed":
      return "会话已创建，但未能归入工作区（可在刷新后于「未分组」找到）";
    case "workspace/unavailable":
      return "新建会话失败：这台电脑不支持工作区分组";
    default:
      return `新建会话失败（不会自动重试）：${describeError(error)}`;
  }
}

// ---------------------------------------------------------------------------
// Session organization (归档筛选 / 置顶 / 排序 / 分叉)
// ---------------------------------------------------------------------------

/**
 * Capability strings gating the three organization affordances (protocol
 * §1.3/§2.3). The bridge advertises them only when its Workspace registry can
 * serve them, so a host without a registry never shows the matching UI.
 */
const CAP_SESSION_ARCHIVE = "session/archive";
const CAP_SESSION_PIN = "session/pin";
const CAP_SESSION_REORDER = "session/reorder";

/**
 * Failure copy for one organization mutation. `session/active` and
 * `session/not-grouped` are the two codes the user can act on, so they must not
 * be flattened into the generic "不会自动重试" warning (§1.4).
 */
function organizationErrorText(prefix: string, error: unknown): string {
  switch (errorCodeOf(error)) {
    case "session/active":
      return "归档失败：会话正在运行，请先停止其中的回合与后台任务";
    case "session/not-grouped":
      return "调整顺序失败：该会话不属于任何工作区，无法调整顺序";
    default:
      return `${prefix}（不会自动重试）：${describeError(error)}`;
  }
}

/** Uniform "this host cannot do that" refusal for an unavailable capability. */
function organizationUnsupportedText(action: string): string {
  return `这台电脑不支持${action}，请升级电脑端的 DSH Mobile bridge 后重试`;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

export type ScreenRoute =
  | { name: "hosts" }
  | { name: "sessions" }
  | { name: "chat"; sessionId: string; title?: string }
  | { name: "draft"; draftId: string }
  | { name: "pending" }
  | { name: "schedules" }
  | { name: "settings" }
  | { name: "device_control" }
  | { name: "host_settings" }
  | { name: "host_detail"; hostId: string }
  | { name: "pair"; mode?: "scan" | "manual" }
  /** Deliverable preview (protocol §5.11): coordinates only, never a path. */
  | { name: "file_preview"; sessionId: string; seq: number; index: number; title?: string }
  /** On-device assistant (需求③, D3): offline skills + optional cloud loop. */
  | { name: "local_assistant" };

// ---------------------------------------------------------------------------
// State shape
// ---------------------------------------------------------------------------

export interface HostRow {
  binding: HostBinding;
  /**
   * Reachable via the current LAN/relay connection, or via Gateway presence
   * for other enrolled hosts. Presence does not imply an active mobile/v1 socket.
   */
  online: boolean;
  revoked: boolean;
  revokedReason?: string;
  lastActiveAt?: number;
}

export interface PairingDraft {
  targetUri: string;
  hostName: string;
  hostId: string;
  /** base64url SHA-256 of the TLS SPKI, from the QR / manual form. */
  fingerprint: string;
  expiresAt: number;
  manual: boolean;
  /** False for manual entry without hk/fp: identity cannot be pinned. */
  identityPinned: boolean;
  wsUrl: string;
}

export interface PairingState {
  phase: "idle" | "confirm" | "claiming" | "error";
  draft?: PairingDraft;
  error?: DescribedError;
}

export interface ToastState {
  id: number;
  text: string;
  tone: "info" | "success" | "warn" | "error";
}

export interface SelfCheckState {
  running: boolean;
  results: SelfTestStep[];
  startedAt?: number;
  finishedAt?: number;
  ok?: boolean;
  error?: string;
}

export interface LastClose {
  code: number;
  reason?: string;
  at: number;
}

export interface LastSendAttempt {
  sessionId: string;
  text: string;
  mode: "queue" | "steer";
  requestId: string;
  /**
   * Exact `session/send` content of the failed attempt (text + committed
   * attachment ids). Retrying resends this with the same requestId, so the
   * bridge's §4.4 idempotency merges it instead of duplicating the prompt.
   */
  content: SendContentPart[];
  /**
   * Drafts of the attempt with any already-committed `attachmentId` filled in.
   * A retry only uploads the drafts that never reached commit.
   */
  attachments: DraftAttachment[];
}

export interface LocalSessionDraft {
  id: string;
  hostId: string;
  bindingId: string;
  workspaceId?: string;
  /** Workspace selector generation captured when this draft was opened. */
  selectionWorkspaceId?: string;
  allowUngrouped: boolean;
  status: "editing" | "creating" | "created" | "uncertain";
  /** Retained before settings, opening, or sending can fail. */
  sessionId?: string;
  createdPreset?: string;
  selection?: { model?: ModelSelection; preset?: string; permission?: string };
  text: string;
  attachments: DraftAttachment[];
}

export interface AppState extends SessionActivityState, SessionGoalState {
  /** True once initial host data has been loaded (success or failure). */
  ready: boolean;
  bootError?: string;
  routes: ScreenRoute[];

  notifications: NotificationRuntimeSnapshot;
  notificationSettingsBusy: string[];
  hosts: HostRow[];
  currentHostId: string | null;
  phase: ConnectionPhase;
  phaseReceivedAt: number;
  reconnecting: boolean;
  lastClose?: LastClose;
  lastConnectError?: string;

  sessions: SessionSummary[];
  sessionsLoading: boolean;
  sessionsError?: string;
  creatingSession: boolean;
  sessionsLoadedAt?: number;
  /**
   * Scoped, snapshot-paginated session list (protocol §5.8.5).
   *
   * `sessions` holds the rows loaded so far for the CURRENT scope; `total` is
   * the number of rows the host reports for that scope, so the list can say
   * "showing 50 of 372" instead of pretending the page is the whole list.
   */
  sessionsTotal: number;
  /** True when the host has more rows for this scope. */
  sessionsHasMore: boolean;
  /** Opaque continuation token; absent on the first page. */
  sessionsNextCursor?: string;
  /** The host is still recovering historical titles in the background. */
  sessionsTitlesPending: boolean;
  /** The search term the current page was loaded for. */
  sessionsQuery: string;
  /** True while an additional page is being appended. */
  sessionsLoadingMore: boolean;
  /**
   * The rows on screen came from the per-scope cache and a re-read is still in
   * flight. The screen uses this to keep the list visible (instead of an empty
   * state) while the host confirms the page.
   */
  sessionsFromCache: boolean;
  /**
   * The latest known summary per session id, across every scope the phone has
   * read.
   *
   * The list itself only holds the current scope's rows, but a title is needed
   * for a session opened from the pending centre or a chat started in another
   * workspace. This index keeps that lookup working without re-reading the
   * whole host.
   */
  sessionIndex: Record<string, SessionSummary>;

  /**
   * Workspace grouping (protocol §5.8). `workspaces` is null when the host does
   * not advertise the capability, which makes every groupings surface fall back
   * to a flat list instead of failing.
   */
  workspaces: WorkspaceListValue | null;
  workspacesLoading: boolean;
  workspacesError?: string;
  /**
   * Archived-row visibility for `session/list` (protocol §5.8.2). Default
   * "hide" preserves the v1 behaviour; the three-way filter only ever changes
   * what the bridge returns, never how the phone re-filters rows.
   */
  archivedFilter: ArchivedFilter;
  /**
   * Organization capabilities, recomputed on every phase change: a
   * disconnected/offline host is treated as "unknown" (false), so no
   * affordance is offered until a connected host actually advertises it.
   */
  archiveCapability: boolean;
  pinCapability: boolean;
  reorderCapability: boolean;
  /** The one current workspace; [] is the legacy host default-directory fallback. */
  workspaceFilter: string[];
  /** Same current workspace used by the session list and all default creates. */
  createWorkspaceId?: string;
  controlCatalog: ControlCatalog | null;
  controlsLoading: boolean;
  controlsSaving: boolean;
  controlsError?: string;
  sessionSettings: SessionControlSettings | null;
  createModel?: ModelSelection;
  createPreset?: string;
  createPermission?: string;
  presetPreferenceLoading: boolean;

  localDraft: LocalSessionDraft | null;
  activeSessionId: string | null;
  activeSessionTitle?: string;
  chat: ChatViewState | null;
  chatSubId: string | null;
  loadingHistory: boolean;
  sending: boolean;
  sendError?: string;
  sendHint?: string;
  stopping: boolean;
  lastSendAttempt?: LastSendAttempt;

  /**
   * Attachment surface (protocol §5.10). `attachmentCapability` is true only
   * while the connected host advertises the `attachment` cap; the composer must
   * hide/disable attachment actions otherwise. `attachmentUploads` holds
   * per-draft progress for the tray (keyed by DraftAttachment.localId).
   */
  attachmentCapability: boolean;
  /** Deliverable preview (protocol §5.11): true only on a ready connection whose bridge advertised `file`. */
  fileCapability: boolean;
  /** Device tools (protocol §5.12): true only on a ready connection whose bridge advertised `device`. */
  deviceCapability: boolean;

  /**
   * Pending-inbox queue mutation (protocol §5.13): true only on a ready
   * connection whose bridge advertised `session/queue`.
   *
   * Gates remove/steer ONLY. The queue VIEW comes from the `inbox` projection
   * (see `ChatViewState.queue`) and still renders read-only on a host that
   * advertises no queue verb, so an older computer shows an honest list instead
   * of a dead button.
   */
  queueCapability: boolean;
  /**
   * True only when the connected host advertises `session/projections`, i.e. the
   * phone can read the `inbox` projection at all.
   *
   * Separate from {@link queueCapability} on purpose: reading the queue and
   * mutating it are two different host capabilities, and a host can serve the
   * first without the second. When this is false the UI must say "this computer
   * cannot provide a queue" instead of showing an empty one.
   */
  queueViewCapability: boolean;
  /**
   * Locally queued messages awaiting the authoritative `inbox` projection
   * (protocol §5.13).
   *
   * These are NOT a second source of truth: every row carries the client
   * `requestId` of the send that created it and is dropped the moment the host
   * either reports it (`rpcId` match) or the grace window expires. They exist
   * only so the strip answers "did my send land?" within one poll instead of
   * five seconds of unexplained silence.
   */
  pendingQueue: QueuedMessageView[];
  /** Per-requestId arrival time, for the pending-row grace window. */
  pendingQueueAt: Record<string, number>;
  /** One in-flight queue mutation, keyed by item id, so a row cannot double-submit. */
  queueBusy: string | null;
  /** Action for the in-flight row, so the UI distinguishes cancellation from steering. */
  queueAction: "edit" | "remove" | "steer" | null;
  queueError?: string;

  /** Raw dependency container, exposed for screens that need optional seams (e.g. the preview cache). */
  deps: AppDependencies;
  attachmentLimits: AttachmentLimits;
  attachmentUploads: Record<string, AttachmentUploadState>;

  pending: Record<string, PendingCard>;
  pendingRevision: number;
  pendingLoading: boolean;
  pendingError?: string;

  pairing: PairingState;
  toast?: ToastState;
  selfCheck: SelfCheckState;
  /** Display-only app/build identity from the injected dependencies. */
  appVersion?: string;
  platform?: string;
  /** APK update surface (docs/shared/protocol.md §15); null when the build cannot self-update. */
  updateStatus: UpdateStatus;
  /** Installed build identity, read once at boot. */
  appBuild?: AppBuildInfo;
  /** True when the update bridge is present and this build can install updates. */
  updateSupported: boolean;
}

export interface AppActions extends SessionActivityActions, SessionGoalActions {
  init(): Promise<void>;
  dispose(): void;
  navigate(route: ScreenRoute): void;
  back(): void;
  /**
   * Leave the chat screen: pop it and release its session subscription.
   * Guarantees the navigation stack never ends up with `chat` as its only
   * route (which used to leave an empty chat page that Back could not escape).
   */
  leaveChat(): void;
  resetTo(route: ScreenRoute): void;
  replaceTop(route: ScreenRoute): void;
  /**
   * Show a toast. `options.log` replaces the text written to the app log with a
   * non-sensitive summary (approval bodies / commands must never be logged, A15).
   */
  showToast(text: string, tone?: ToastState["tone"], options?: { log?: string }): void;
  dismissToast(): void;

  setHostNotificationPreferences(hostId: string, patch: Partial<HostNotificationPreferences>): Promise<boolean>;
  requestNotificationPermission(): Promise<boolean>;
  openBackgroundSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  refreshHosts(): Promise<void>;
  selectHost(hostId: string): Promise<void>;
  connectCurrentHost(): Promise<void>;
  forgetHost(hostId: string): Promise<void>;
  renameHost(hostId: string, newName: string): Promise<boolean>;
  /** Home-list preference only; never changes selection, pairing or notifications. */
  setHostVisibility(hostId: string, visible: boolean): Promise<boolean>;
  /**
   * Move one computer in the paired-computer order (需求 1).
   *
   * `beforeHostId` is the row the moved computer lands in front of; omitting it
   * means "move to the end" — the same rule the bridge applies to sessions. The
   * order is a phone-local preference persisted through `HostStore.reorder`, so
   * `state.hosts` (and with it the home chip rail and the drawer list) follows
   * immediately. Returns false without touching storage when the move changes
   * nothing or the host id is unknown; a failed write rolls the order back.
   */
  reorderHost(hostId: string, beforeHostId?: string): Promise<boolean>;
  setPreferredTransport(hostId: string, transport: "lan" | "relay"): Promise<boolean>;
  setHostGateway(hostId: string, input: { url: string; pin: string }): Promise<boolean>;
  refreshGatewayPresence(): Promise<void>;
  renameSession(sessionId: string, title: string): Promise<boolean>;

  startPairingFlow(mode?: "scan" | "manual"): void;
  scanPairingPayload(raw: string): Promise<void>;
  manualPairing(input: ManualPairingInput): Promise<void>;
  confirmPairing(): Promise<void>;
  resetPairing(): void;

  refreshControlCatalog(): Promise<void>;
  refreshSessionSettings(): Promise<void>;
  /**
   * Command and skill catalogs for the open session. Null when offline.
   * A missing capability is reported as unavailable instead of throwing.
   */
  loadSessionPalette(): Promise<{
    commands: HostCommandSummary[];
    skills: HostSkillSummary[];
    commandsUnavailable: boolean;
    skillsUnavailable: boolean;
    commandsError?: string;
    skillsError?: string;
    truncated: boolean;
  } | null>;
  /** Runs one catalogued command. Does not retry. */
  executeSessionCommand(input: { name: string; args?: string; requestId: string }): Promise<CommandExecuteValue>;
  refreshSessionMetrics(): Promise<void>;
  setCreateModel(value: ModelSelection | undefined): void;
  setCreatePreset(value: string | undefined): void;
  setCreatePermission(value: string | undefined): void;
  updateSessionSettings(patch: Omit<SessionSettingsPatch, "sessionId">): Promise<boolean>;
  /** Select the one workspace used for both the session list and new tasks. */
  selectWorkspace(workspaceId?: string): void;
  refreshSessions(): Promise<void>;
  /** Append the next page for the current scope (protocol §5.8.5). */
  loadMoreSessions(): Promise<void>;
  /** Search the host's indexed titles/ids/directories, not just the loaded page. */
  searchSessions(query: string): Promise<void>;
  /** `workspace/list`; a host without the capability leaves `workspaces` null. */
  refreshWorkspaces(): Promise<void>;
  /**
   * Switch the archived-row visibility, then re-read the session list with the
   * new mode. Must never be applied by locally re-filtering `sessions`: the
   * bridge owns visibility (protocol §5.8.2).
   */
  setArchivedFilter(mode: ArchivedFilter): Promise<void>;
  /**
   * Archive/unarchive/pin/unpin/reorder/fork (protocol §5.8.2/§5.8.4). All are
   * non-idempotent and never auto-retried: success updates the cached
   * authoritative set (or re-reads the order) plus the session list and returns
   * true; failure toasts the reason and returns false.
   */
  archiveSession(sessionId: string, options?: { stopActivity?: boolean }): Promise<boolean>;
  unarchiveSession(sessionId: string): Promise<boolean>;
  pinSession(sessionId: string): Promise<boolean>;
  unpinSession(sessionId: string): Promise<boolean>;
  /** Move a session; the bridge derives the ordering container from ownership. */
  reorderSession(sessionId: string, beforeSessionId?: string): Promise<boolean>;
  /** Fork a session and return the new session id (undefined on failure). */
  forkSession(sessionId: string): Promise<string | undefined>;
  /**
   * Create a session. Without `workspaceId` the host's configured default
   * Workspace applies (protocol §5.9.2); `allowUngrouped` opts out for one call.
   */
  createSession(options?: { workspaceId?: string; allowUngrouped?: boolean }): Promise<boolean>;
  /** Compatibility alias; only the first supplied workspace is selected. */
  setWorkspaceFilter(workspaceIds: string[] | undefined): void;
  /** Compatibility alias for selectWorkspace; never an independent creation target. */
  setCreateWorkspace(workspaceId: string | undefined): void;
  openSession(sessionId: string, title?: string): Promise<void>;
  closeSession(): Promise<void>;

  loadOlderHistory(): Promise<void>;
  /**
   * Send the composer content. Attachments are uploaded first (each draft
   * without an `attachmentId`), then one `session/send` citing the committed
   * ids. Attachments-only sends (empty text) are allowed; text-only sends keep
   * the offline outbox behavior.
   */
  setLocalDraftContent(text: string, attachments?: readonly DraftAttachment[]): void;
  /** Call only after the user explicitly confirms abandoning an unknown create. */
  abandonUncertainDraft(): Promise<boolean>;
  sendChatMessage(text: string, mode: "queue" | "steer", attachments?: readonly DraftAttachment[]): Promise<boolean>;
  retryLastSend(): Promise<boolean>;
  stopCurrentSession(): Promise<void>;

  /**
   * Remove one still-pending queued message (protocol §5.13).
   *
   * Requires `queueCapability`; refuses locally otherwise instead of calling a
   * method the host never advertised. After acceptance the authoritative `inbox`
   * projection is re-read; until then the row remains visible with actions locked.
   */
  editQueuedMessage(itemId: string, text: string): Promise<boolean>;
  removeQueuedMessage(itemId: string): Promise<boolean>;
  /**
   * Promote one queued message into the running turn (protocol §5.13 "steer").
   *
   * Only legal while the agent is running and only for a `next-turn` item; the
   * host answers `session/steer-unavailable` otherwise, which the store turns into
   * a refresh plus an explanatory toast rather than a raw error.
   */
  steerQueuedMessage(itemId: string): Promise<boolean>;

  /**
   * Check the gateway for a newer APK (docs/shared/protocol.md §15).
   *
   * The manifest is verified against the release key COMPILED INTO THE APP before
   * anything else happens; an unsigned/tampered/expired/stale feed only ever
   * produces a status message, never a download. Returns the resulting status so
   * tests and the UI can assert on it.
   */
  checkForUpdate(): Promise<UpdateStatus>;
  /** Download the available APK (native, hash-checked) and hand it to the installer. */
  downloadAndInstallUpdate(options?: { redownload?: boolean }): Promise<UpdateStatus>;
  /** Reopen the installer using the verified cached APK, including while offline. */
  installDownloadedUpdate(): Promise<UpdateStatus>;
  clearStopping(): void;

  refreshPending(): Promise<void>;
  respondApproval(pendingId: string, value: AnswerValue): Promise<void>;
  respondQuestion(pendingId: string, answers: QuestionAnswerItem[]): Promise<void>;
  openPendingSession(pendingId: string): Promise<void>;

  setForeground(foreground: boolean): void;
  retryNow(): void;
  disconnect(): Promise<void>;
  runSelfCheck(options?: { includeSend?: boolean }): Promise<void>;
  /** Deep-link entry (`dshmobile://selftest?...`): runs only the bootstrap suite. */
  runSelftestSuite(options?: SelfTestOptions): Promise<void>;
}

export type AppStore = AppState & AppActions;
export type AppStoreApi = StoreApi<AppStore>;

const INITIAL_STATE: AppState = {
  ...INITIAL_GOAL,
  ...INITIAL_ACTIVITY,
  ready: false,
  routes: [{ name: "hosts" }],
  notifications: { supported: false, permissionGranted: false, backgroundRunning: false, hosts: [] },
  notificationSettingsBusy: [],
  hosts: [],
  currentHostId: null,
  phase: { kind: "offline" },
  phaseReceivedAt: 0,
  reconnecting: false,
  sessions: [],
  sessionsLoading: false,
  sessionsTotal: 0,
  sessionsHasMore: false,
  sessionsTitlesPending: false,
  sessionsQuery: "",
  sessionsLoadingMore: false,
  sessionsFromCache: false,
  sessionIndex: {},
  creatingSession: false,
  workspaces: null,
  workspacesLoading: false,
  workspaceFilter: [],
  archivedFilter: "hide",
  archiveCapability: false,
  pinCapability: false,
  reorderCapability: false,
  controlCatalog: null,
  controlsLoading: false,
  controlsSaving: false,
  sessionSettings: null,
  presetPreferenceLoading: false,
  localDraft: null,
  activeSessionId: null,
  chat: null,
  chatSubId: null,
  loadingHistory: false,
  sending: false,
  stopping: false,
  attachmentCapability: false,
  fileCapability: false,
  deviceCapability: false,
  queueCapability: false,
  queueViewCapability: false,
  pendingQueue: [],
  pendingQueueAt: {},
  queueBusy: null,
  queueAction: null,
  deps: undefined as unknown as AppDependencies,
  attachmentLimits: DEFAULT_ATTACHMENT_LIMITS,
  attachmentUploads: {},
  pending: {},
  pendingRevision: 0,
  pendingLoading: false,
  pairing: { phase: "idle" },
  selfCheck: { running: false, results: [] },
  updateStatus: { kind: "idle" },
  appBuild: undefined,
  updateSupported: false,
};

let toastCounter = 0;

/**
 * Rows per scoped page (protocol §5.8.5). The host caps a page at 100; 50 keeps
 * a first screen light on a cellular link while still covering a typical
 * workspace in one request.
 */
const SESSION_PAGE_LIMIT = 50;

/**
 * How many session-list scopes to remember at once.
 *
 * Switching workspace is a local UI gesture, but the rows for the new scope come
 * from the host. Holding only the CURRENT scope's rows (the shape the previous
 * scoping change left behind) meant every switch rendered an empty list until a
 * round-trip finished — the "每次切换工作区都要重新加载会话" regression. This cache
 * keeps the last few scopes so switching back is instant.
 *
 * Bounded because each entry holds up to `SESSION_PAGE_LIMIT` summaries: a host
 * with 32 workspaces read over a long session would otherwise retain every page
 * the user ever scrolled. 24 covers a realistic back-and-forth between the
 * workspaces a person is actually working in; the oldest is dropped first.
 */
const MAX_SESSION_SCOPE_CACHE = 24;

/** One cached page set, plus the mutation counter it was read under. */
interface SessionScopeCacheEntry {
  items: SessionSummary[];
  total: number;
  hasMore: boolean;
  nextCursor?: string;
  titlesPending: boolean;
  /** `sessionsMutation` when this page was written; a later bump invalidates it. */
  mutation: number;
}

/**
 * Identity of one session-list scope. Mirrors the bridge's own snapshot key
 * (`[archived, workspaceId, query]`) so a local cache hit corresponds to exactly
 * one host-side scope and never mixes rows from another workspace or filter.
 */
function sessionScopeKey(mode: ArchivedFilter, workspaceId: string | undefined, query: string): string {
  return JSON.stringify([mode, workspaceId ?? null, query]);
}

const SETTLE_TO_VALID = new Set<string>([
  "interaction/conflict",
  "interaction/unknown-pending",
  "interaction/unavailable",
  "interaction/expired",
  "interaction/turn-ended",
  "interaction/revoked",
]);

// ---------------------------------------------------------------------------
// Store factory
// ---------------------------------------------------------------------------

export function createAppStore(deps: AppDependencies): AppStoreApi {
  let reducer: ChatReducer | null = null;
  let reducerUnsubscribe: (() => void) | null = null;
  let currentSubId: string | null = null;
  // Raw pagination floor belongs to the reducer, independent of visible rows and cache eviction.
  let historyBeforeSeq: number | null = null;
  let resyncInFlight = false;
  let resyncAttempts = 0;
  let unsubscribeClientEvents: (() => void) | null = null;
  let revokeHandled = false;
  /**
   * Host boot id the local pendingRevision watermark belongs to. A host
   * restart restarts its pending/list counter, so the watermark must be
   * dropped when the boot id changes (A5).
   */
  let pendingScopeBootId: string | null = null;

  const store = createStore<AppStore>((set, get, api) => {
    // -- internal helpers -------------------------------------------------

    type ControlScope = { hostId: string; generation: number; epoch: number };
    type ChatPublication = { state: ChatViewState; request: number };
    let chatPublisher: StreamPublisher<ChatPublication> | null = null;
    let chunkReducer: ChatReducer | null = null;
    let disposed = false;
    let appForeground = true;
    let notificationsStarted = false;
    let notificationStart: Promise<boolean> | null = null;
    let notificationNavigationReady = false;
    let notificationUnsubscribe: (() => void) | null = null;
    let notificationNavigationUnsubscribe: (() => void) | null = null;
    let notificationStoreUnsubscribe: (() => void) | null = null;
    let notificationTarget: NotificationDestination | null = null;
    let notificationNavigating = false;
    const suspendedHosts = new Set<string>();

    function updateNotificationSnapshot(): void {
      if (!disposed && deps.notifications !== undefined) set({ notifications: deps.notifications.snapshot() });
    }

    function notificationFailure(error: unknown): void {
      if (!disposed) set({ notifications: { ...get().notifications, error: describeError(error) } });
    }

    async function refreshNotificationHosts(): Promise<void> {
      if (disposed || !notificationsStarted || deps.notifications === undefined) return;
      try {
        await deps.notifications.refreshHosts();
        updateNotificationSnapshot();
      } catch (error) { notificationFailure(error); }
    }

    function validNotificationHost(target: NotificationDestination): HostRow | undefined {
      if (target.hostId === undefined || target.bindingId === undefined) return undefined;
      return get().hosts.find((row) => !row.revoked && row.binding.hostId === target.hostId && row.binding.bindingId === target.bindingId);
    }

    async function drainNotificationNavigation(): Promise<void> {
      if (disposed || !notificationNavigationReady || notificationNavigating || notificationTarget === null || !get().ready || !appForeground) return;
      notificationNavigating = true;
      const target = notificationTarget;
      try {
        if (target.screen === "device_control" && target.hostId === undefined && target.bindingId === undefined) {
          notificationTarget = null;
          get().navigate({ name: "device_control" });
          return;
        }
        if (validNotificationHost(target) === undefined) {
          notificationTarget = null;
          get().showToast("该提醒的电脑配对已失效，请重新配对后查看", "warn");
          return;
        }
        if (target.screen === "device_control" || target.screen === "host_detail") {
          notificationTarget = null;
          get().navigate(target.screen === "device_control" ? { name: "device_control" } : { name: "host_detail", hostId: target.hostId! });
          return;
        }
        if (get().currentHostId !== target.hostId || get().phase.kind !== "ready") {
          await get().selectHost(target.hostId!);
        }
        if (disposed || notificationTarget !== target) return;
        if (validNotificationHost(target) === undefined) {
          notificationTarget = null;
          get().showToast("该提醒的电脑配对已失效，请重新配对后查看", "warn");
          return;
        }
        // Keep an offline target until a later ready phase; never infer its result.
        if (get().currentHostId !== target.hostId || get().phase.kind !== "ready") {
          get().showToast("暂时无法连接这台电脑，连接恢复后会打开该提醒", "info");
          return;
        }
        if (target.sessionId !== undefined) {
          await get().openSession(target.sessionId);
          if (disposed || notificationTarget !== target) return;
          if (get().phase.kind !== "ready") return;
          notificationTarget = null;
          if (get().activeSessionId !== target.sessionId) {
            get().navigate(target.screen === "pending" ? { name: "pending" } : { name: "sessions" });
          }
        } else {
          notificationTarget = null;
          get().navigate(target.screen === "pending" ? { name: "pending" } : { name: "sessions" });
        }
      } catch (error) {
        if (!disposed) get().showToast(`暂时无法打开提醒：${describeError(error)}`, "warn");
      } finally {
        notificationNavigating = false;
        if (!disposed && notificationTarget !== null && notificationTarget !== target) void drainNotificationNavigation();
      }
    }

    function syncVisibleNotificationSession(): void {
      if (disposed || deps.notifications === undefined) return;
      const state = get();
      const route = state.routes[state.routes.length - 1];
      const visible = route?.name === "chat" && state.activeSessionId === route.sessionId;
      deps.notifications.setVisibleSession(visible ? state.currentHostId : null, visible ? route.sessionId : route?.name === "device_control" ? "@device_control" : null);
    }

    async function startNotifications(): Promise<boolean> {
      if (notificationStart !== null) return notificationStart;
      notificationStart = initializeNotifications();
      try { return await notificationStart; }
      finally { notificationStart = null; }
    }

    async function initializeNotifications(): Promise<boolean> {
      if (disposed) return false;
      if (deps.notifications === undefined || notificationsStarted) return true;
      notificationsStarted = true;
      notificationUnsubscribe = deps.notifications.subscribe(updateNotificationSnapshot);
      notificationNavigationUnsubscribe = deps.notifications.subscribeNavigation((target) => {
        notificationTarget = { ...target };
        void drainNotificationNavigation();
      });
      notificationStoreUnsubscribe = api.subscribe((state, previous) => {
        if (state.routes !== previous.routes || state.currentHostId !== previous.currentHostId || state.activeSessionId !== previous.activeSessionId) syncVisibleNotificationSession();
        if ((state.phase !== previous.phase && state.phase.kind === "ready") || state.hosts !== previous.hosts) void drainNotificationNavigation();
      });
      try {
        deps.notifications.setForeground(appForeground);
        syncVisibleNotificationSession();
        await deps.notifications.start();
        await refreshNotificationHosts();
        updateNotificationSnapshot();
        return true;
      } catch (error) {
        notificationFailure(error);
        notificationsStarted = false;
        notificationUnsubscribe?.();
        notificationNavigationUnsubscribe?.();
        notificationStoreUnsubscribe?.();
        notificationUnsubscribe = notificationNavigationUnsubscribe = notificationStoreUnsubscribe = null;
        // Unknown persisted connection preferences must never be treated as permission to reconnect.
        return false;
      }
    }

    let updateOperation = false;
    let updateRevision = 0;
    let updateUnsubscribe: (() => void) | null = null;
    let expectedDownload: ApkDownloadInput | null = null;
    let downloadedUpdate: { apk: DownloadedApk; versionName: string } | null = null;
    let downloadingVersionName = "";
    let lastUpdateEventSequence = -1;

    function applyUpdateDownload(snapshot: ApkDownloadState): void {
      if (disposed || get().updateStatus.kind === "checking" || (updateOperation && expectedDownload === null)) return;
      if (snapshot.eventSequence !== undefined && snapshot.eventSequence <= lastUpdateEventSequence) return;
      if (expectedDownload !== null && (
        new URL(snapshot.url).href !== new URL(expectedDownload.url).href || snapshot.expectedSpkiB64 !== expectedDownload.expectedSpkiB64
        || snapshot.expectedSha256 !== expectedDownload.expectedSha256 || snapshot.expectedSizeBytes !== expectedDownload.expectedSizeBytes
      )) return;
      updateRevision += 1;
      if (snapshot.eventSequence !== undefined) lastUpdateEventSequence = snapshot.eventSequence;
      if (snapshot.status === "ready") {
        if (typeof snapshot.path !== "string" || !snapshot.path || snapshot.sha256 !== snapshot.expectedSha256
          || snapshot.sizeBytes !== snapshot.expectedSizeBytes) return;
        downloadedUpdate = {
          apk: { path: snapshot.path, sha256: snapshot.sha256, sizeBytes: snapshot.sizeBytes },
          versionName: snapshot.versionName ?? downloadingVersionName,
        };
        const previous = get().updateStatus;
        // A resume/snapshot read must not erase an install-permission message.
        if (previous.kind !== "ready-to-install") {
          set({ updateStatus: { kind: "ready-to-install", versionName: downloadedUpdate.versionName } });
        }
      } else if (snapshot.status === "failed") {
        downloadedUpdate = null;
        set({ updateStatus: { kind: "failed", message: describeDownloadFailure(snapshot.errorCode), retry: "download" } });
      } else if (snapshot.status === "verifying") {
        set({ updateStatus: { kind: "verifying", totalBytes: snapshot.totalBytes } });
      } else {
        set({ updateStatus: {
          kind: "downloading", receivedBytes: snapshot.receivedBytes, totalBytes: snapshot.totalBytes,
          bytesPerSecond: snapshot.bytesPerSecond,
        } });
      }
    }

    async function restoreUpdateDownload(): Promise<void> {
      if (deps.update?.getDownloadState === undefined) return;
      const revision = updateRevision;
      try {
        const snapshot = await deps.update.getDownloadState();
        if (!disposed && revision === updateRevision && snapshot !== null) applyUpdateDownload(snapshot);
      } catch (error) {
        console.log("[update] could not restore download: " + describeError(error));
      }
    }

    const activity = createSessionActivityController(deps, set, get, () => disposed);
    const goalController = createSessionGoalController(deps, set, get, () => reducer, () => disposed);
    let controlEpoch = 0;
    let workspaceEpoch = 0;
    let subscriptionRequest = 0;
    let sessionsRequest = 0;
    /**
     * Bumped by a local mutation (a rename) so a list read that started BEFORE
     * the mutation cannot overwrite it: the read's answer describes the old
     * title, and applying it would silently undo the rename the user just made.
     */
    let sessionsMutation = 0;
    /**
     * Page sets remembered per scope, so returning to a workspace paints its
     * rows immediately instead of waiting for the host (see
     * {@link MAX_SESSION_SCOPE_CACHE}). Insertion order is the LRU order: a read
     * or a cache hit re-inserts the key at the end, so the first key is always
     * the coldest one to evict.
     */
    const sessionScopeCache = new Map<string, SessionScopeCacheEntry>();
    const chatHistoryCache = new ChatHistoryCache();
    function chatCacheKey(sessionId: string): string | null {
      const state = get();
      const bindingId = currentBindingId();
      return state.currentHostId !== null && bindingId !== undefined && state.phase.kind === "ready"
        ? JSON.stringify([state.currentHostId, bindingId, state.phase.hostBootId, sessionId]) : null;
    }
    let workspacesRequest = 0;
    let catalogFlight: object | null = null;
    let settingsFlight: object | null = null;
    let metricsFlight: object | null = null;
    let saveFlight: object | null = null;
    let queueFlight: object | null = null;
    let pendingCatalog: Promise<void> | null = null;
    let pendingWorkspaces: Promise<void> | null = null;
    let presetPreferenceRevision = 0;
    let presetHydration: { token: object; scope: ControlScope; promise: Promise<void> } | null = null;
    let presetPreferenceError: string | undefined;
    const presetWrites = new Map<string, Promise<void>>();
    let draftSendFlight: object | null = null;
    let sendFlight: object | null = null;
    // A list diff cannot identify a lost create response when another client
    // creates concurrently. Retain uncertainty across leaving/reopening drafts.
    const uncertainDraftCreates = new Map<string, object>();
    const uncertainCreateText = "会话创建结果尚未确认，已阻止重复创建。请在电脑端核对记录，或确认后另开新会话。";
    function draftKey(draft: Pick<LocalSessionDraft, "hostId" | "bindingId" | "workspaceId" | "allowUngrouped">): string {
      return JSON.stringify([draft.hostId, draft.bindingId, draft.workspaceId ?? null, draft.allowUngrouped]);
    }
    const hostPreferenceWrites = new Map<string, Promise<unknown>>();
    let hostOrderWrites: Promise<unknown> = Promise.resolve();
    let hostRowsRevision = 0;
    function sameHostBinding(binding: Pick<HostBinding, "hostId" | "bindingId">): boolean {
      return !disposed && get().hosts.some((row) => row.binding.hostId === binding.hostId && row.binding.bindingId === binding.bindingId);
    }
    function patchHostBinding(binding: HostBinding, patch: HostBindingPatch): Promise<boolean> {
      const previous = hostPreferenceWrites.get(binding.hostId) ?? Promise.resolve();
      const pending = previous.then(async () => {
        if (!sameHostBinding(binding)) return false;
        const updated = await deps.hostStore.update(binding.hostId, binding.bindingId, patch);
        if (updated === null || !sameHostBinding(binding)) return false;
        hostRowsRevision += 1;
        // Merge just this patch onto current rows, never the old whole binding.
        set({ hosts: get().hosts.map((row) => row.binding.hostId === binding.hostId && row.binding.bindingId === binding.bindingId
          ? { ...row, binding: { ...row.binding, ...patch } } : row) });
        return true;
      });
      const settled = pending.catch(() => undefined);
      hostPreferenceWrites.set(binding.hostId, settled);
      void settled.then(() => { if (hostPreferenceWrites.get(binding.hostId) === settled) hostPreferenceWrites.delete(binding.hostId); });
      return pending;
    }
    function applyHostOrder(ids: readonly string[]): void {
      const rows = get().hosts;
      const byId = new Map(rows.map((row) => [row.binding.hostId, row]));
      const known = new Set(ids);
      hostRowsRevision += 1;
      set({ hosts: [...ids.flatMap((id) => { const row = byId.get(id); return row === undefined ? [] : [row]; }),
        ...rows.filter((row) => !known.has(row.binding.hostId))] });
    }
    function currentBindingId(): string | undefined {
      const state = get();
      return state.hosts.find((row) => row.binding.hostId === state.currentHostId)?.binding.bindingId;
    }
    function newDraftScope(draft: LocalSessionDraft): ChatDraftScope {
      return { hostId: draft.hostId, bindingId: draft.bindingId, kind: "new",
        workspaceId: draft.workspaceId, allowUngrouped: draft.allowUngrouped };
    }
    function sameDraft(draft: LocalSessionDraft): boolean {
      return !disposed && get().localDraft?.id === draft.id && get().currentHostId === draft.hostId && currentBindingId() === draft.bindingId;
    }
    function draftVisible(draft: LocalSessionDraft): boolean {
      const route = get().routes.at(-1);
      return sameDraft(draft) && route?.name === "draft" && route.draftId === draft.id;
    }

    function controlScope(): ControlScope | null {
      const state = get();
      return !disposed && state.currentHostId !== null && state.phase.kind === "ready"
        ? { hostId: state.currentHostId, generation: state.phase.generation, epoch: controlEpoch } : null;
    }
    function currentScope(scope: ControlScope | null): boolean {
      const current = controlScope();
      return scope !== null && current !== null && current.hostId === scope.hostId && current.generation === scope.generation && current.epoch === scope.epoch;
    }
    function clearControls(clearChoices = true): void {
      goalController.reset();
      activity.reset();
      clearPendingQueue();
      if (clearChoices) presetPreferenceRevision += 1;
      const draft = get().localDraft;
      if (draft?.status === "creating" && draft.sessionId === undefined) {
        uncertainDraftCreates.set(draftKey(draft), draftSendFlight ?? {});
        set({ localDraft: { ...draft, status: "uncertain" }, sendError: uncertainCreateText });
      }
      controlEpoch += 1;
      subscriptionRequest += 1;
      catalogFlight = settingsFlight = metricsFlight = saveFlight = null;
      presetHydration = null;
      pendingWorkspaces = null;
      pendingCatalog = null;
      presetPreferenceError = undefined;
      set({
        controlCatalog: null, sessionSettings: null, controlsLoading: false, controlsSaving: false,
        controlsError: undefined, presetPreferenceLoading: false, workspacesLoading: false, sessionsLoading: false, creatingSession: false,
        ...(clearChoices ? { createModel: undefined, createPreset: undefined, createPermission: undefined,
          workspaces: null, workspacesLoading: false, workspacesError: undefined,
          workspaceFilter: [], createWorkspaceId: undefined, creatingSession: false } : {}),
      });
    }
    function validateSelection(patch: Omit<SessionSettingsPatch, "sessionId">): void {
      const catalog = get().controlCatalog;
      if (patch.model !== undefined && (!catalog?.canSelectModel || !catalog.models.some((option) =>
        option.provider === patch.model!.provider && option.model === patch.model!.model &&
        (patch.model!.reasoningEffort === undefined || option.reasoningEffort === patch.model!.reasoningEffort || option.reasoningEfforts?.includes(patch.model!.reasoningEffort))))) {
        throw new Error("这台电脑不支持所选模型或推理强度，请刷新后重选");
      }
      if (patch.preset !== undefined && (!catalog?.canSelectPreset || !catalog.presets.some((option) => option.id === patch.preset))) {
        throw new Error("这台电脑不支持所选预设，请刷新后重选");
      }
      if (patch.permission !== undefined && (!catalog?.canSelectPermission || !catalog.permissions.some((option) => option.id === patch.permission))) {
        throw new Error("这台电脑不支持所选权限模式，请刷新后重选");
      }
    }
    function validateApplied(value: SessionControlSettings, patch: SessionSettingsPatch): void {
      if (value.sessionId !== patch.sessionId ||
        (patch.model !== undefined && (value.model?.provider !== patch.model.provider || value.model?.model !== patch.model.model ||
          (patch.model.reasoningEffort !== undefined && value.model?.reasoningEffort !== patch.model.reasoningEffort))) ||
        (patch.preset !== undefined && value.preset !== patch.preset) ||
        (patch.permission !== undefined && value.permission !== patch.permission)) {
        throw new Error("电脑返回的设置未应用所选选项，指令尚未发送");
      }
    }

    function now(): number {
      return Date.now();
    }

    /**
     * Single authoritative pending/list merge entry point (A5). Every path —
     * recovery reconciliation, explicit refresh, push-triggered refresh — goes
     * through here so a scope reset cannot be missed and an empty list still
     * invalidates the cards that vanished while the phone was offline.
     */
    function applyPendingList(revision: number, items: PendingItem[], options: { scopeReset: boolean }): void {
      const currentRevision = options.scopeReset ? 0 : get().pendingRevision;
      const merged = mergePendingList(get().pending, currentRevision, revision, items, now(), options);
      set({ pending: merged.cards, pendingRevision: merged.revision });
    }

    function onPendingReconciled(list: { revision: number; items: PendingItem[]; scopeReset: boolean }): void {
      if (list.scopeReset) {
        // The host restarted between two of our reads: its revision restarted,
        // so the local watermark must not reject the new (smaller) list. Re-arm
        // the boot scope with the boot this list belongs to (the current ready
        // phase) so later changes keep being detected.
        const phase = get().phase;
        pendingScopeBootId = phase.kind === "ready" ? phase.hostBootId : null;
      }
      applyPendingList(list.revision, list.items, { scopeReset: list.scopeReset });
    }

    function patchPending(pendingId: string, update: (card: PendingCard) => PendingCard): void {
      const current = get().pending[pendingId];
      if (current === undefined) return;
      set({ pending: { ...get().pending, [pendingId]: update(current) } });
    }

    function setChatState(state: ChatViewState | null): void {
      chatPublisher?.clear();
      set({ chat: state });
    }

    /**
     * Refresh the attachment surface from the client (protocol §5.10.1).
     * Called on every phase transition so the composer never offers an
     * attachment action the connected host cannot serve: ready + `attachment`
     * cap enables it, every other phase disables it.
     */
    function refreshAttachmentSurface(): void {
      const limits = deps.client.attachmentLimits ?? DEFAULT_ATTACHMENT_LIMITS;
      goalController.capabilities();
      const caps = deps.client.capabilities;
      const ready = get().phase.kind === "ready";
      const capability = ready && caps !== undefined && caps.includes("attachment");
      const fileCapability = ready && caps !== undefined && caps.includes(CAP_FILE);
      const deviceCapability = ready && caps !== undefined && caps.includes(CAP_DEVICE);
      const queueCapability = ready && caps !== undefined && caps.includes(CAP_SESSION_QUEUE);
      const queueViewCapability = ready && caps !== undefined && caps.includes("session/projections");
      set({
        attachmentCapability: capability,
        attachmentLimits: { ...limits },
        fileCapability,
        deviceCapability,
        queueCapability,
        queueViewCapability,
      });
    }

    /**
     * Recompute the organization capabilities (protocol §2.3). Like the
     * attachment surface this follows the connection: only a ready connection
     * whose hello_ok advertised the cap enables an affordance, so a
     * disconnected host is treated as "unknown" rather than "supported".
     */
    function refreshOrganizationSurface(): void {
      const caps = get().phase.kind === "ready" ? deps.client.capabilities : undefined;
      const has = (capability: string): boolean => caps !== undefined && caps.includes(capability);
      set({
        archiveCapability: has(CAP_SESSION_ARCHIVE),
        pinCapability: has(CAP_SESSION_PIN),
        reorderCapability: has(CAP_SESSION_REORDER),
      });
    }

    function setAttachmentUpload(state: AttachmentUploadState): void {
      if (disposed) return;
      set({ attachmentUploads: { ...get().attachmentUploads, [state.localId]: state } });
    }

    // -----------------------------------------------------------------------
    // Pending inbox queue (protocol §5.13)
    // -----------------------------------------------------------------------

    /**
     * How long a locally queued row survives without the host confirming it.
     *
     * The projection poll is 5s, so this must exceed one poll or every row would
     * blink out before its durable counterpart arrives. 15s gives up to three
     * polls of slack — enough for one dropped/slow request — while still
     * guaranteeing a phantom row cannot outlive the feature's credibility.
     */
    const PENDING_QUEUE_GRACE_MS = 15_000;

    /**
     * Re-derive the renderable queue from the authoritative view plus the local
     * optimistic rows, and retire the pending rows the host has now confirmed
     * (or that have outlived their grace window).
     *
     * Called on every projection application and after each optimistic send, so
     * the strip and the store can never disagree about what is queued.
     */
    function reconcileQueue(view: SessionQueueView | undefined): void {
      const nowMs = now();
      const kept = reconcilePendingQueue(
        get().pendingQueue,
        view ?? { status: "unknown", reason: "absent" },
        nowMs,
        PENDING_QUEUE_GRACE_MS,
        (key) => get().pendingQueueAt[key],
      );
      const previous = get().pendingQueue;
      const timeouts: Record<string, number> = {};
      for (const row of kept) {
        const key = row.rpcId ?? row.id;
        const at = get().pendingQueueAt[key];
        if (at !== undefined) timeouts[key] = at;
      }
      if (kept.length === previous.length && kept.every((row, index) => row.id === previous[index]?.id)) return;
      set({ pendingQueue: kept, pendingQueueAt: timeouts });
    }

    /**
     * Record one accepted send as a local queue row.
     *
     * Only while the turn is busy: an idle session's prompt starts a turn
     * immediately, so there is no queue to be in and an optimistic row would be a
     * lie. The row is keyed by the client `requestId`, which the host persists
     * into the queued message's `source.rpcId`, so reconciliation is an exact id
     * match rather than a text comparison.
     */
    function rememberQueuedSend(input: { text: string; requestId: string; mode: "queue" | "steer"; busy: boolean }): void {
      // Steer is admitted to a step boundary in the running turn, not a queued turn.
      if (input.mode !== "queue" || !input.busy) return;
      const trimmed = input.text.trim();
      if (trimmed.length === 0) return;
      const key = input.requestId;
      const localId = `local:${input.requestId}`;
      const next = get().pendingQueue.filter((row) => row.id !== localId);
      next.push({ id: localId, text: trimmed, target: "next-turn", rpcId: input.requestId });
      set({ pendingQueue: next, pendingQueueAt: { ...get().pendingQueueAt, [key]: now() } });
    }

    /** Forget every optimistic row: used on host switch/session release. */
    function clearPendingQueue(): void {
      queueFlight = null;
      set({ pendingQueue: [], pendingQueueAt: {}, queueBusy: null, queueAction: null, queueError: undefined });
    }

    /** Read after the write even when the metrics poll has a pre-write read in flight. */
    async function refreshQueueProjection(sessionId: string, target: ChatReducer | null, isCurrent: () => boolean): Promise<boolean> {
      if (target === null || deps.client.sessionProjections === undefined) return false;
      try {
        const value = await deps.client.sessionProjections(sessionId);
        if (!isCurrent()) return false;
        if (value !== null) target.applyProjections(value);
        return true;
      } catch (error) {
        if (isCurrent()) set({ queueError: `队列刷新失败，请刷新确认结果：${describeError(error)}` });
        return false;
      }
    }

    /**
     * Shared remove/steer path (protocol §5.13).
     *
     * Behavioural rules, all of them about not lying to the user:
     *  - refused locally (no dead call) when the host advertised no `session/queue`;
     *  - one mutation at a time, so a double tap cannot clear two rows;
     *  - keep rows visible while pending, then refresh the authoritative inbox;
     *    `queueBusy` prevents a second action until that refresh finishes;
     *  - `session/queue-item-not-found` is a RECONCILE, not a failure: the item
     *    already ran or was removed elsewhere. The row disappears and the user is
     *    told it is no longer queued, with no scary error and no retry offer;
     *  - `session/steer-unavailable` means the turn ended first: same treatment,
     *    because the queue's real state is now different, not broken.
     */
    async function mutateQueue(
      itemId: string,
      action: { kind: "edit"; content: { type: "text"; text: string }[] } | { kind: "remove" } | { kind: "steer" },
      successText: string,
    ): Promise<boolean> {
      const sessionId = get().activeSessionId;
      const scope = controlScope();
      const request = subscriptionRequest;
      const target = reducer;
      if (sessionId === null) return false;
      if (scope === null) {
        get().showToast("电脑未连接，无法修改队列", "warn");
        return false;
      }
      if (!get().queueCapability || deps.client.updateSessionQueue === undefined) {
        get().showToast("这台电脑不支持修改队列，请升级电脑端的 DSH Mobile bridge", "warn");
        return false;
      }
      if (get().queueBusy !== null) return false;
      const isPendingRow = itemId.startsWith("local:");
      // A local row has no host identity yet: removing/steering it would be a
      // request about a message the host may not have queued under that id.
      if (isPendingRow) {
        get().showToast("这条消息还在等待电脑确认，请稍后再试", "info");
        return false;
      }
      if (action.kind === "edit") {
        const item = get().chat?.queue;
        if (item?.status !== "ready" || item.items.find((row) => row.id === itemId)?.textOnly !== true) {
          set({ queueError: "这条消息暂不可编辑，请刷新队列" });
          return false;
        }
      }
      const token = {};
      queueFlight = token;
      const isCurrent = () => currentScope(scope) && get().activeSessionId === sessionId &&
        subscriptionRequest === request && reducer === target && queueFlight === token;
      set({ queueBusy: itemId, queueAction: action.kind, queueError: undefined });
      try {
        await deps.client.updateSessionQueue({ sessionId, itemId, action });
        if (!isCurrent()) return false;
        await refreshQueueProjection(sessionId, target, isCurrent);
        if (!isCurrent()) return false;
        get().showToast(successText, "success");
        return true;
      } catch (error) {
        if (!isCurrent()) return false;
        const code = errorCodeOf(error);
        if (code === "session/queue-item-not-found" || code === "session/steer-unavailable") {
          // Reconcile: the queue moved on without us. Refresh so the sheet shows
          // the host's actual pending list, and explain instead of alarming.
          const refreshed = await refreshQueueProjection(sessionId, target, isCurrent);
          if (!isCurrent()) return false;
          if (refreshed) set({ queueError: undefined });
          get().showToast(
            code === "session/steer-unavailable"
              ? "当前回合已结束，这条消息仍在队列中"
              : "这条消息已经不在队列里了，已刷新队列",
            "info",
          );
          return false;
        }
        set({ queueError: `队列操作失败：${describeError(error)}` });
        get().showToast(`队列操作失败（不会自动重试）：${describeError(error)}`, "error");
        return false;
      } finally {
        if (queueFlight === token) {
          queueFlight = null;
          if (currentScope(scope) && get().activeSessionId === sessionId && subscriptionRequest === request && reducer === target) {
            set({ queueBusy: null, queueAction: null });
          }
        }
      }
    }

    function clearAttachmentUploads(localIds: Iterable<string>): void {
      const uploads = { ...get().attachmentUploads };
      let changed = false;
      for (const localId of localIds) {
        if (localId in uploads) {
          delete uploads[localId];
          changed = true;
        }
      }
      if (changed) set({ attachmentUploads: uploads });
    }

    /** Localized, non-retryable attachment precondition failure. */
    function attachmentFailure(text: string): false {
      get().showToast(text, "warn");
      set({ sendError: text });
      return false;
    }

    /** Create at most once for this draft; retain its identity across setup failures. */
    async function sendLocalDraft(draft: LocalSessionDraft, text: string, mode: "queue" | "steer", attachments: readonly DraftAttachment[]): Promise<boolean> {
      const scope = controlScope();
      if (scope === null || !draftVisible(draft) || draftSendFlight !== null || get().sending) return false;
      if (draft.selectionWorkspaceId !== get().createWorkspaceId) return attachmentFailure("草稿的工作区已切换，请重新新建会话后发送");
      get().setLocalDraftContent(text, attachments);
      attachments = get().localDraft!.attachments;
      if (attachments.length > 0) {
        if (!get().attachmentCapability || deps.readAttachmentBytes === undefined) return attachmentFailure(ATTACHMENT_UNAVAILABLE_TEXT);
        const countError = attachmentCountError(attachments.length, get().attachmentLimits.maxCount);
        if (countError !== undefined) return attachmentFailure(countError);
        for (const attachment of attachments) {
          const sizeError = attachmentSizeError(attachment.byteLength, get().attachmentLimits.maxBytes, attachment.kind);
          if (sizeError !== undefined) return attachmentFailure(sizeError);
        }
      }
      if (draft.status === "uncertain" || uncertainDraftCreates.has(draftKey(draft))) {
        set({ sendError: uncertainCreateText, controlsError: uncertainCreateText });
        return false;
      }
      const token = {};
      draftSendFlight = token;
      const workspaceBefore = get().createWorkspaceId;
      const draftWorkspaceEpoch = workspaceEpoch;
      const valid = (): boolean => draftSendFlight === token && currentScope(scope) && sameDraft(draft) &&
        workspaceEpoch === draftWorkspaceEpoch && get().createWorkspaceId === workspaceBefore && draftVisible(draft);
      set({ sending: true, sendError: undefined, sendHint: undefined, controlsError: undefined });
      let creating = false;
      let creationDispatched = false;
      try {
        const selection = draft.selection ?? { model: get().createModel, preset: get().createPreset, permission: get().createPermission };
        validateSelection(selection);
        const needsUpdate = selection.model !== undefined || selection.permission !== undefined;
        if (needsUpdate && (deps.client.updateSessionSettings === undefined ||
            (deps.client.capabilities !== undefined && !deps.client.capabilities.includes("session/settings/update")))) {
          throw new Error("这台电脑不能应用所选模型或权限，未发送指令");
        }
        let sessionId = get().localDraft!.sessionId;
        if (sessionId === undefined) {
          creating = true;
          uncertainDraftCreates.set(draftKey(draft), token);
          set({ localDraft: { ...get().localDraft!, status: "creating", selection: {
            ...selection, ...(selection.model === undefined ? {} : { model: { ...selection.model } }) } }, creatingSession: true });
          if (deps.chatDrafts) {
            // Commit the guard before a side effect can reach the host. A crash
            // anywhere after this point requires explicit abandonment on restart.
            await deps.chatDrafts.saveContent(newDraftScope(draft), text, attachments.length > 0);
            await deps.chatDrafts.setCreateBlocked(newDraftScope(draft), true);
            if (!valid()) {
              if (uncertainDraftCreates.get(draftKey(draft)) === token) {
                // Queue the clear while we still own this operation. A newer
                // create must enqueue its guard after this clear, never before.
                const clearing = deps.chatDrafts.setCreateBlocked(newDraftScope(draft), false);
                uncertainDraftCreates.delete(draftKey(draft));
                await clearing.catch(() => undefined);
              }
              if (sameDraft(draft)) set({ localDraft: { ...get().localDraft!, status: "editing", selection: undefined } });
              return false;
            }
          }
          creationDispatched = true;
          const created = await deps.client.createSession({
            ...(draft.workspaceId === undefined ? {} : { workspaceId: draft.workspaceId }),
            ...(draft.allowUngrouped ? { allowUngrouped: true } : {}),
            ...(selection.preset === undefined ? {} : { agentPreset: selection.preset }),
          });
          creating = false;
          if (uncertainDraftCreates.get(draftKey(draft)) === token) uncertainDraftCreates.delete(draftKey(draft));
          // Remember a known identity even if a reconnect invalidated this turn;
          // never attach or send from the stale generation.
          if (sameDraft(draft)) set({ localDraft: { ...get().localDraft!, sessionId: created.sessionId,
            status: "created", ...(created.agentPreset === undefined ? {} : { createdPreset: created.agentPreset }) } });
          if (!valid()) return false;
          sessionId = created.sessionId;
        }
        if (selection.preset !== undefined) {
          const echo = get().localDraft!.createdPreset;
          if (echo !== undefined && echo !== selection.preset) throw new Error("新会话未应用所选预设，指令未发送");
          if (echo === undefined) {
            const confirmed = await deps.client.sessionSettings?.(sessionId);
            if (!valid()) return false;
            if (confirmed?.preset !== selection.preset) throw new Error("无法确认新会话已应用所选预设，指令未发送");
          }
        }
        if (needsUpdate) {
          set({ controlsSaving: true });
          const patch: SessionSettingsPatch = { sessionId,
            ...(selection.model === undefined ? {} : { model: selection.model }),
            ...(selection.permission === undefined ? {} : { permission: selection.permission }) };
          const value = await deps.client.updateSessionSettings!(patch);
          if (!valid()) return false;
          validateApplied(value, patch);
        }
        if (!valid()) return false;
        if (!await subscribeSession(sessionId) || !valid() || get().activeSessionId !== sessionId) return false;
        get().replaceTop({ name: "chat", sessionId });
        const sent = await performSend(sessionId, text, mode, attachments, makeRequestId());
        if (sameDraft(draft) && !sent && get().lastSendAttempt?.sessionId === sessionId) {
          set({ localDraft: { ...get().localDraft!, attachments: get().lastSendAttempt!.attachments } });
        }
        return sent;
      } catch (error) {
        if (creating) {
          const code = errorCodeOf(error);
          const details = typeof error === "object" && error !== null && "details" in error ? error.details : undefined;
          const createdId = code === "workspace/attach-failed" && typeof details === "object" && details !== null &&
            "sessionId" in details && typeof details.sessionId === "string" && details.sessionId.length > 0 ? details.sessionId : undefined;
          const knownFailure = !creationDispatched || ["workspace/not-found", "workspace/default-unavailable", "workspace/unavailable", "protocol/args-invalid", "agent-preset/not-found", "agent-preset/invalid"].includes(code ?? "");
          if ((knownFailure || createdId !== undefined) && uncertainDraftCreates.get(draftKey(draft)) === token) {
            // Schedule persistence before releasing ownership; a stale result
            // must never clear a newer operation's durable creation guard.
            const clearing = knownFailure ? deps.chatDrafts?.setCreateBlocked(newDraftScope(draft), false) : undefined;
            uncertainDraftCreates.delete(draftKey(draft));
            await clearing?.catch(() => {
              if (sameDraft(draft)) get().showToast("本机创建保护状态更新失败，重启后可能需要确认另开会话", "warn");
            });
          }
          if (sameDraft(draft)) set({ localDraft: { ...get().localDraft!,
            status: createdId !== undefined ? "created" : knownFailure ? "editing" : "uncertain",
            ...(createdId === undefined ? {} : { sessionId: createdId }),
            ...(knownFailure ? { selection: undefined } : {}) } });
        }
        if (valid()) {
          const message = uncertainDraftCreates.has(draftKey(draft)) ? `${createSessionErrorText(error)}。${uncertainCreateText}` : creating ? createSessionErrorText(error) : describeError(error);
          set({ sendError: message, controlsError: message });
        }
        return false;
      } finally {
        if (draftSendFlight === token) {
          draftSendFlight = null;
          if (!disposed) set({ sending: false, creatingSession: false, controlsSaving: false });
        }
      }
    }

    /** Upload missing attachments and preserve the same requestId for retries. */
    async function performSend(
      sessionId: string,
      text: string,
      mode: "queue" | "steer",
      attachments: readonly DraftAttachment[],
      requestId: string,
    ): Promise<boolean> {
      const queueScope = controlScope();
      const queueRequest = subscriptionRequest;
      const sendToken = {};
      const sendHost = get().currentHostId;
      const sendBinding = currentBindingId();
      const sendEpoch = controlEpoch;
      const currentSend = (): boolean => !disposed && sendFlight === sendToken && get().currentHostId === sendHost && currentBindingId() === sendBinding &&
        controlEpoch === sendEpoch && subscriptionRequest === queueRequest && get().activeSessionId === sessionId;
      const drafts = attachments.map((attachment) => ({ ...attachment }));
      if (drafts.length > 0) {
        // Attachments need a live upload path: never queue them behind an
        // offline outbox (the bytes would expire before a reconnect).
        if (get().phase.kind !== "ready") return attachmentFailure("附件需要先连接电脑再上传发送");
        if (!get().attachmentCapability) return attachmentFailure(ATTACHMENT_UNAVAILABLE_TEXT);
        const limits = get().attachmentLimits;
        const countError = attachmentCountError(drafts.length, limits.maxCount);
        if (countError !== undefined) return attachmentFailure(countError);
        for (const draft of drafts) {
          const sizeError = attachmentSizeError(draft.byteLength, limits.maxBytes, draft.kind);
          if (sizeError !== undefined) return attachmentFailure(sizeError);
        }
        if (deps.readAttachmentBytes === undefined) {
          return attachmentFailure("当前 App 无法读取本地附件内容，请更新 App 后重试");
        }
      }
      const uploadStates = new Map<string, AttachmentUploadState>();
      sendFlight = sendToken;
      set({ sending: true, sendError: undefined, sendHint: undefined });
      try {
        const committed: DraftAttachment[] = [];
        for (const draft of drafts) {
          if (draft.attachmentId !== undefined) {
            committed.push(draft);
            continue;
          }
          const bytes = await deps.readAttachmentBytes!(draft);
          if (!currentSend()) return false;
          const uploading: AttachmentUploadState = { localId: draft.localId, status: "uploading", progress: 0 };
          uploadStates.set(draft.localId, uploading);
          setAttachmentUpload(uploading);
          const uploaded = await deps.client.uploadAttachment(
            sessionId,
            {
              localId: draft.localId,
              kind: draft.kind,
              name: draft.name,
              ...(draft.mediaType === undefined ? {} : { mediaType: draft.mediaType }),
              byteLength: draft.byteLength,
              bytes,
            },
            (received, total) => {
              if (!currentSend()) return;
              const progress = total > 0 ? Math.max(0, Math.min(1, received / total)) : 0;
              const state: AttachmentUploadState = { localId: draft.localId, status: "uploading", progress };
              uploadStates.set(draft.localId, state);
              setAttachmentUpload(state);
            },
          );
          if (!currentSend()) return false;
          draft.attachmentId = uploaded.attachmentId;
          if (Number.isSafeInteger(uploaded.byteLength) && uploaded.byteLength > 0) draft.byteLength = uploaded.byteLength;
          const done: AttachmentUploadState = {
            localId: draft.localId,
            status: "uploaded",
            progress: 1,
            attachmentId: uploaded.attachmentId,
          };
          uploadStates.set(draft.localId, done);
          setAttachmentUpload(done);
          committed.push(draft);
        }
        const content = buildSendContent(text, committed);
        if (content.length === 0 || !hasSendableContent(text, committed)) {
          throw new Error("没有可发送的内容");
        }
        // Text-only sends keep sendMessage() so existing queue/outbox behavior
        // (and its audit trail) is unchanged; attachment sends use sendContent.
        if (!currentSend()) return false;
        const busy = chatTurnActive(get().chat);
        if (committed.length > 0) {
          await deps.client.sendContent(sessionId, requestId, content, mode);
        } else {
          await deps.client.sendMessage(sessionId, text, mode, requestId);
        }
        if (!currentSend()) return false;
        // Clear every draft's progress entry, including attachments re-used
        // from an earlier failed prompt (those never entered `uploadStates`).
        clearAttachmentUploads(drafts.map((draft) => draft.localId));
        // Show the accepted prompt in the queue strip immediately, before the
        // next projection poll can report it. Skipped when the turn is idle (the
        // prompt starts a turn, it is not queued) and for a steer (it interrupts
        // instead of waiting), so the strip never claims a queue entry that does
        // not exist on the host.
        if (currentScope(queueScope) && get().activeSessionId === sessionId && subscriptionRequest === queueRequest) {
          rememberQueuedSend({ text, requestId, mode, busy });
        }
        set({
          lastSendAttempt: undefined,
          sendHint: mode === "steer" ? "已请求打断并引导" : "已加入队列",
        });
        const completedDraft = get().localDraft;
        if (deps.chatDrafts && sendHost && sendBinding) {
          const savedScope: ChatDraftScope = completedDraft?.sessionId === sessionId ? newDraftScope(completedDraft) : {
            hostId: sendHost, bindingId: sendBinding, kind: "session", sessionId,
            workspaceId: get().sessions.find((item) => item.sessionId === sessionId)?.workspaceId,
          };
          void deps.chatDrafts.clear(savedScope, text).catch(() => {
            if (currentSend()) get().showToast("消息已发送，但本机草稿清理失败；请勿重复发送", "warn");
          });
        }
        if (completedDraft?.sessionId === sessionId) {
          set({ localDraft: null });
          void get().refreshWorkspaces().then(() => get().refreshSessions());
        }
        return true;
      } catch (error) {
        if (!currentSend()) return false;
        const code = errorCodeOf(error);
        const failedDraft = drafts.find((draft) => draft.attachmentId === undefined);
        if (failedDraft !== undefined) {
          const previous = uploadStates.get(failedDraft.localId);
          setAttachmentUpload({
            localId: failedDraft.localId,
            status: "failed",
            progress: previous?.progress ?? 0,
            ...(previous?.attachmentId === undefined ? {} : { attachmentId: previous.attachmentId }),
            error: redactSensitive(describeError(error)),
          });
        }
        set({
          sendError: describeError(error),
          lastSendAttempt: {
            sessionId,
            text,
            mode,
            requestId,
            content: buildSendContent(text, drafts.filter((draft) => draft.attachmentId !== undefined)),
            attachments: drafts,
          },
          ...(code === "session/agent-busy"
            ? { sendHint: "电脑端正在执行任务：可先「停止」，或用「打断并引导」发送。" }
            : {}),
        });
        return false;
      } finally {
        if (sendFlight === sendToken) {
          sendFlight = null;
          if (!disposed) set({ sending: false });
        }
      }
    }

    function attachReducer(sessionId: string): ChatReducer {
      detachReducer();
      const created = deps.createChatReducer(sessionId);
      reducer = created;
      let previous = created.getState();
      const originScope = controlScope();
      const originBindingId = currentBindingId();
      const publisher = createStreamPublisher<ChatPublication>((publication) => {
        if (disposed || reducer !== created || !currentScope(originScope)
            || currentBindingId() !== originBindingId || subscriptionRequest !== publication.request
            || get().activeSessionId !== sessionId) return;
        setChatState(publication.state);
      });
      chatPublisher = publisher;
      reducerUnsubscribe = created.subscribe((state) => {
        // Only UI publication waits: every chunk has already passed the reducer's
        // revision/index checks, and business projections still reconcile below.
        const deferred = chunkReducer === created && currentScope(originScope) && !get().stopping && isCoalescibleChatChunk(previous, state);
        previous = state;
        publisher.push({ state, request: subscriptionRequest }, deferred);
        // Every reducer emission may carry a new `inbox` derivation, so the
        // optimistic rows are reconciled here — one place, so the strip can never
        // render a row the projection has already retired.
        reconcileQueue(state.queue);
        goalController.reconcile(state);
      });
      return created;
    }

    function detachReducer(): void {
      chatPublisher?.dispose();
      chatPublisher = null;
      if (reducerUnsubscribe !== null) {
        reducerUnsubscribe();
        reducerUnsubscribe = null;
      }
      reducer = null;
      currentSubId = null;
      historyBeforeSeq = null;
      set({ chatSubId: null });
    }

    function clearTransientForHostSwitch(): void {
      clearControls();
      draftSendFlight = null;
      detachReducer();
      // The pending revision watermark belongs to the previous host/boot.
      pendingScopeBootId = null;
      set({
        localDraft: null,
        activeSessionId: null,
        activeSessionTitle: undefined,
        chat: null,
        chatSubId: null,
        loadingHistory: false,
        sending: false,
        sendError: undefined,
        sendHint: undefined,
        stopping: false,
        lastSendAttempt: undefined,
        attachmentUploads: {},
        pending: {},
        pendingRevision: 0,
        pendingLoading: false,
        pendingError: undefined,
        // Optimistic queue rows are host-scoped: the requestId that keys them
        // belongs to the previous computer, so they can never be confirmed there.
        pendingQueue: [],
        pendingQueueAt: {},
        queueBusy: null,
        queueAction: null,
        queueError: undefined,
        sessions: [],
        sessionsError: undefined,
        sessionsLoading: false,
        sessionsLoadedAt: undefined,
      });
    }

    /**
     * Replay durable events the client received after taking the recovery
     * snapshot but before the reducer was rebuilt (contracts/client.ts
     * openSession().bufferedEvents). They are applied after the snapshot and in
     * seq order, and only the ones beyond the snapshot cursor (no duplicates).
     * A gap cannot be repaired locally: the reducer raises resyncRequired and
     * the normal resync path rebuilds the window instead of silently dropping
     * the increment (A4).
     */
    function replayBufferedEvents(
      target: ChatReducer,
      buffered: EventFrame[] | undefined,
      cursor: number,
    ): boolean {
      if (buffered === undefined || buffered.length === 0) return false;
      const before = target.getState();
      const ordered = [...buffered].sort((left, right) => left.seq - right.seq);
      for (const frame of ordered) {
        if (frame.seq <= cursor) continue;
        // Detect a hole ourselves: not every reducer implementation reports the
        // gap, but a chat window with a missing seq must never be rendered.
        const lastSeq = target.getState().lastSeq;
        if (lastSeq !== null && frame.seq > lastSeq + 1) {
          target.markResyncRequired("replay-gap:seq");
          break;
        }
        try {
          target.applyEvent(frame.event, { truncated: frame.truncated, originalBytes: frame.originalBytes });
        } catch (error) {
          target.markResyncRequired("replay:" + describeError(error));
          break;
        }
      }
      return target.getState().resyncRequired > before.resyncRequired;
    }

    async function subscribeSession(sessionId: string, title?: string): Promise<boolean> {
      chatPublisher?.clear();
      goalController.reset();
      activity.reset();
      clearPendingQueue();
      const scope = controlScope();
      const request = ++subscriptionRequest;
      const cacheKey = chatCacheKey(sessionId);
      settingsFlight = metricsFlight = saveFlight = null;
      set({ sessionSettings: null, controlsSaving: false, controlsLoading: catalogFlight !== null });
      const opened = await deps.client.openSession(sessionId);
      if (!currentScope(scope) || request !== subscriptionRequest || cacheKey !== chatCacheKey(sessionId)) return false;
      const created = attachReducer(sessionId);
      currentSubId = opened.subId;
      const snapshot = cacheKey === null ? opened.snapshot : chatHistoryCache.acceptSnapshot(cacheKey, opened.snapshot);
      historyBeforeSeq = snapshot.records.reduce((floor, record) => Math.min(floor, record.event.seq), snapshot.cursor + 1);
      created.applySnapshot(snapshot, sessionId);
      const replayGap = replayBufferedEvents(created, opened.bufferedEvents, opened.snapshot.cursor);
      if (cacheKey !== null && !replayGap) {
        for (const frame of [...(opened.bufferedEvents ?? [])].sort((left, right) => left.seq - right.seq)) chatHistoryCache.append(cacheKey, frame);
      }
      set({
        activeSessionId: sessionId,
        activeSessionTitle: title ?? knownSession(sessionId)?.title,
        chat: created.getState(),
        chatSubId: opened.subId,
      });
      if (replayGap) {
        // The buffered window is not continuous: rebuild it through the normal
        // resync path instead of presenting a chat with a hole (A4).
        await resyncActiveSession("replay-gap");
      }
      void get().refreshSessionSettings();
      goalController.reconcile(created.getState());
      void get().refreshGoal();
      return true;
    }

    async function resyncActiveSession(reason: string): Promise<void> {
      chatPublisher?.clear();
      const sessionId = get().activeSessionId;
      if (sessionId === null || resyncInFlight) return;
      if (resyncAttempts >= 5) {
        get().showToast("会话同步多次失败，请返回会话列表重新进入", "error");
        return;
      }
      resyncInFlight = true;
      resyncAttempts += 1;
      try {
        // Protocol-dev: onResyncRequired is the single signal to rebuild the
        // view. openSession() returns the client's already-recovered snapshot
        // after a reconnect, and performs a fresh subscribe after a gap. Do
        // NOT close the session first: that would drop the recovered sub.
        await subscribeSession(sessionId, get().activeSessionTitle);
        get().showToast(`会话已重新同步（${redactSensitive(reason)}）`, "info");
      } catch (error) {
        set({ sendError: `会话同步失败：${describeError(error)}` });
      } finally {
        resyncInFlight = false;
      }
    }

    async function markHostRevoked(reason: string): Promise<void> {
      if (revokeHandled) return;
      revokeHandled = true;
      chatHistoryCache.clear();
      const current = get().currentHostId ?? deps.client.currentHost?.hostId ?? null;
      const binding = get().hosts.find((row) => row.binding.hostId === current)?.binding;
      detachReducer();
      clearTransientForHostSwitch();
      // Stop the reconnect loop first: its own phase events must not overwrite
      // the terminal "revoked" phase below.
      await deps.client.disconnect({ reason: "binding-revoked", stopReconnect: true }).catch(() => undefined);
      if (binding === undefined || !sameHostBinding(binding) || get().currentHostId !== current) return;
      if (current !== null) {
        // A12-3: revocation already cleared the credentials on the host side; a
        // local delete failure must be reported, not silently swallowed.
        try {
          await deps.hostStore.remove(current, binding.bindingId);
        } catch (error) {
          set({ bootError: `吊销后清除本机凭据失败：${redactSensitive(describeError(error))}` });
        }
      }
      if (!sameHostBinding(binding) || get().currentHostId !== current) return;
      hostRowsRevision += 1;
      set({
        hosts: get().hosts.map((row) => row.binding.hostId === current && row.binding.bindingId === binding.bindingId
          ? { ...row, revoked: true, online: false, revokedReason: reason } : row),
        currentHostId: null,
        phase: { kind: "revoked", reason },
        phaseReceivedAt: now(),
        reconnecting: false,
        lastConnectError: undefined,
      });
      await refreshNotificationHosts();
      get().showToast("授权已被电脑吊销，请重新配对（本机凭据已清除）", "error");
      refreshAttachmentSurface();
      refreshOrganizationSurface();
    }

    /**
     * Track which host boot the local pending revision belongs to. Returns true
     * when the boot changed, i.e. the revision sequence restarted and the local
     * watermark must be dropped before merging the next pending/list.
     */
    function resetPendingScopeForBoot(hostBootId: string): boolean {
      const previous = pendingScopeBootId;
      pendingScopeBootId = hostBootId;
      return previous !== null && previous !== hostBootId;
    }

    function applyPhase(phase: ConnectionPhase): void {
      if (disposed) return;
      const previous = get().phase;
      if (phase.kind !== "ready" || previous.kind !== "ready" || phase.generation !== previous.generation || phase.hostBootId !== previous.hostBootId) {
        chatPublisher?.clear();
        clearControls(false);
      }
      const hostId = get().currentHostId;
      set({
        phase,
        phaseReceivedAt: now(),
        reconnecting: deps.client.reconnecting,
        hosts: get().hosts.map((row) => ({
          ...row,
          online: row.binding.hostId === hostId ? phase.kind === "ready" : row.online,
          lastActiveAt: row.binding.hostId === hostId && phase.kind === "ready" ? now() : row.lastActiveAt,
        })),
      });
      if (phase.kind === "fatal" && phase.code === "auth/attempt-limit" && hostId !== null) {
        suspendedHosts.add(hostId);
        void deps.notifications?.suspendHost(hostId).catch((error: unknown) => notificationFailure(error));
        updateNotificationSnapshot();
      }
      if (phase.kind === "ready") {
        revokeHandled = false;
        set({ lastClose: undefined, lastConnectError: undefined });
        // A5: the host restarted, so its pending/list revision restarted too.
        // Drop the local watermark before any merge can see the new, smaller
        // revision. Cards are NOT cleared: the bridge re-pushes its live
        // pending frames and onPendingReconciled() is the authoritative
        // reconciliation point (protocol §7.6).
        if (resetPendingScopeForBoot(phase.hostBootId)) {
          set({ pendingRevision: 0 });
        }
        const host = deps.client.currentHost;
        if (host !== null && sameHostBinding(host)) {
          const times = { lastSeenAt: now(), lastUsedAt: now() };
          void patchHostBinding(host, times).catch(() => undefined);
          set({
            hosts: get().hosts.map((row) =>
              row.binding.hostId === host.hostId && row.binding.bindingId === host.bindingId
                ? { ...row, binding: { ...row.binding, ...times }, online: true, lastActiveAt: now() } : row,
            ),
          });
        }
        const active = get().activeSessionId;
        // On a new generation the AppClient performs the §6.6 recovery itself
        // (pending -> active session subscribe -> list) and then emits
        // onResyncRequired("reconnected"); the store rebuilds from there. Do
        // not race it with an extra subscribe here.
        void active;
        // The scope may have changed while the host was away (a session was
        // archived on the desktop, the workspace selection changed, a search is
        // active), so the list is re-read for the CURRENT scope instead of being
        // kept as-is. Skipping this because "we already have rows" is what left
        // archived sessions on screen after a reconnect.
        //
        // The workspace list is read FIRST: it names the scope (which workspace
        // the page belongs to) and carries the authoritative archived set, so a
        // session read before it would describe the previous scope.
        const preferenceScope = controlScope();
        if (preferenceScope !== null) void hydratePresetPreference(preferenceScope);
        void get().refreshWorkspaces().then(() => get().refreshSessions());
        void get().refreshControlCatalog();
        void get().refreshGatewayPresence();
        resyncAttempts = 0;
      } else if (phase.kind === "revoked") {
        void markHostRevoked(phase.reason);
      }
      // Capability/limits follow the connection: ready -> from hello_ok,
      // offline/revoked/fatal -> attachment send disabled.
      refreshAttachmentSurface();
      // Same rule for the organization affordances: a session/archive call on a
      // host that never advertised it would fail with control/unsupported.
      refreshOrganizationSurface();
      if (phase.kind !== "ready") activity.reset("offline");
    }

    function isActiveSession(sessionId: string): boolean {
      return get().activeSessionId === sessionId;
    }

    function onEvent(frame: EventFrame): void {
      if (!isActiveSession(frame.sessionId) || frame.subId !== currentSubId) return;
      const cacheKey = chatCacheKey(frame.sessionId);
      if (cacheKey !== null) chatHistoryCache.append(cacheKey, frame);
      // Truncation metadata from the bridge frame is forwarded to the reducer
      // (contracts/chat.ts applyEvent meta). The intersection cast keeps the
      // store compatible until the contract file exposes the optional param.
      const target = reducer as unknown as
        | {
            applyEvent(
              event: EventFrame["event"],
              meta?: { truncated?: boolean; originalBytes?: number },
            ): void;
          }
        | null;
      target?.applyEvent(frame.event, { truncated: frame.truncated, originalBytes: frame.originalBytes });
    }

    function onAssistant(frame: AssistantFrame): void {
      if (!isActiveSession(frame.sessionId) || frame.subId !== currentSubId) return;
      const previous = chunkReducer;
      chunkReducer = frame.frame?.type === "chunk" ? reducer : null;
      try {
        reducer?.applyAssistant(frame.frame);
      } finally {
        chunkReducer = previous;
      }
    }

    function onSubEnd(frame: SubEndFrame): void {
      if (frame.subId !== currentSubId) return;
      if (frame.reason === "unsubscribed") return;
      void resyncActiveSession(`sub_end:${frame.reason}`);
    }

    function onApproval(frame: ApprovalRequestFrame): void {
      chatPublisher?.flush();
      const existing = get().pending[frame.pendingId];
      const title = knownSession(frame.sessionId)?.title;
      const card = pendingCardFromApproval(frame);
      set({
        pending: { ...get().pending, [frame.pendingId]: { ...card, ...(title === undefined ? {} : { sessionTitle: title }) } },
      });
      if (existing === undefined) {
        // A15: the toast text is user-facing, but the approval body (commands,
        // paths, business context) must not be copied into the app log.
        get().showToast(`收到审批请求：${frame.displayReason ?? frame.reason ?? frame.toolName}`, "warn", {
          log: `收到审批请求（${frame.toolName}${frame.callId === undefined ? "" : `，callId ${frame.callId}`}）`,
        });
      }
      void get().refreshPending();
    }

    function onQuestion(frame: QuestionRequestFrame): void {
      chatPublisher?.flush();
      const existing = get().pending[frame.pendingId];
      const title = knownSession(frame.sessionId)?.title;
      const card = pendingCardFromQuestion(frame);
      set({
        pending: { ...get().pending, [frame.pendingId]: { ...card, ...(title === undefined ? {} : { sessionTitle: title }) } },
      });
      if (existing === undefined) {
        get().showToast(`需要回答的问题（${frame.questions.length} 个）`, "warn");
      }
      void get().refreshPending();
    }

    function onClosed(frame: InteractionClosedFrame): void {
      const existing = get().pending[frame.pendingId];
      if (existing === undefined) return;
      set({ pending: { ...get().pending, [frame.pendingId]: applyClosedToPending(existing, frame) } });
    }

    function onRevoked(frame: BindingRevokedFrame): void {
      if (get().phase.kind === "revoked") return;
      void markHostRevoked(frame.reason);
    }

    function onBye(frame: ByeFrame): void {
      set({ lastClose: { code: frame.code, ...(frame.reason === undefined ? {} : { reason: frame.reason }), at: now() } });
      // Safety net: a revoked close code must never leave an auto-reconnect loop.
      if (frame.code === 4001 && get().phase.kind !== "revoked") void markHostRevoked(frame.reason ?? "revoked");
    }

    function wireEvents(): void {
      if (unsubscribeClientEvents !== null) return;
      subscribeClientEvents();
    }

    function subscribeClientEvents(): void {
      const handlers: ClientEvents = {
        onPhase: applyPhase,
        onEvent,
        onAssistant,
        onInteractionClosed: onClosed,
        onApproval,
        onQuestion,
        onBindingRevoked: onRevoked,
        onBye,
        onSubEnd,
        onPendingReconciled,
        onResyncRequired: (sessionId, reason) => {
          if (!isActiveSession(sessionId)) return;
          // Clear transient state (streaming/staged rows) immediately, then
          // rebuild the durable window from a fresh snapshot.
          reducer?.markResyncRequired("resync:" + reason);
          void resyncActiveSession("resync:" + reason);
        },
        onAssistantRebaseline: (sessionId, _attemptId, reason) => {
          if (!isActiveSession(sessionId)) return;
          reducer?.markResyncRequired("rebaseline:" + reason);
          void resyncActiveSession("rebaseline:" + reason);
        },
      };
      unsubscribeClientEvents = deps.subscribeClientEvents(handlers);
    }

    async function connectHostInternal(binding: HostBinding): Promise<boolean> {
      if (!await startNotifications()) {
        get().showToast("无法读取消息与连接设置，暂未连接电脑，请重试", "warn");
        return false;
      }
      notificationNavigationReady = true;
      if (!sameHostBinding(binding) || get().currentHostId !== binding.hostId) return false;
      revokeHandled = false;
      set({ lastConnectError: undefined });
      try {
        await deps.client.connectHost(binding);
        if (!sameHostBinding(binding) || get().currentHostId !== binding.hostId) return false;
        await deps.hostStore.setCurrentHostId(binding.hostId).catch(() => undefined);
        return true;
      } catch (error) {
        set({ lastConnectError: describeError(error) });
        return false;
      }
    }

    function presetPreferenceKey(hostId: string): string {
      return `dsh-mobile.create-preset.${hostId}`;
    }

    function hydratePresetPreference(scope: ControlScope): Promise<void> {
      if (presetHydration !== null && currentScope(presetHydration.scope)) return presetHydration.promise;
      const token = {};
      const revision = presetPreferenceRevision;
      const key = presetPreferenceKey(scope.hostId);
      presetPreferenceError = undefined;
      set({ presetPreferenceLoading: true });
      const promise = (async () => {
        try {
          await presetWrites.get(key);
          const stored = await deps.settingsStore.get(key);
          if (currentScope(scope) && revision === presetPreferenceRevision) {
            set({ createPreset: stored === null || stored.length === 0 ? undefined : stored });
          }
        } catch (error) {
          if (currentScope(scope) && revision === presetPreferenceRevision) {
            presetPreferenceError = `读取新会话预设偏好失败：${describeError(error)}`;
            set({ controlsError: presetPreferenceError });
          }
        } finally {
          if (presetHydration?.token === token && currentScope(scope)) set({ presetPreferenceLoading: false });
        }
      })();
      presetHydration = { token, scope, promise };
      return promise;
    }

    function setPresetPreference(value: string | undefined): void {
      presetPreferenceRevision += 1;
      presetPreferenceError = undefined;
      set({ createPreset: value, controlsError: undefined });
      const hostId = get().currentHostId;
      if (hostId === null || disposed) return;
      const key = presetPreferenceKey(hostId);
      const revision = presetPreferenceRevision;
      const previous = presetWrites.get(key) ?? Promise.resolve();
      const write = previous.catch(() => undefined).then(async () => {
        if (value === undefined) await deps.settingsStore.delete(key);
        else await deps.settingsStore.set(key, value);
      });
      presetWrites.set(key, write);
      void write.catch((error: unknown) => {
        if (!disposed && get().currentHostId === hostId && revision === presetPreferenceRevision) {
          set({ controlsError: `保存新会话预设偏好失败：${describeError(error)}` });
        }
      });
    }

    function selectWorkspace(workspaceId?: string): void {
      const selected = resolveCurrentWorkspace(workspaceId, get().workspaces);
      if (selected !== get().createWorkspaceId) workspaceEpoch += 1;
      set({ createWorkspaceId: selected, workspaceFilter: selected === undefined ? [] : [selected] });
      const draft = get().localDraft;
      if (draft !== null && draftVisible(draft) && draft.status === "editing" && !get().sending) {
        set({ localDraft: { ...draft, workspaceId: selected === UNGROUPED_KEY ? undefined : selected,
          allowUngrouped: selected === UNGROUPED_KEY, selectionWorkspaceId: selected } });
      }
    }

    /**
     * Read one page of the CURRENT scope (workspace + archive mode + query.
     *
     * A host that advertises `session/list/page` returns a scoped page and an
     * opaque continuation token; an older host returns the whole list, which the
     * phone filters locally exactly as before. Both paths return the same shape
     * so the rest of the store does not care which host it talks to.
     *
     * The workspace scope is part of the request, so switching workspaces no
     * longer re-reads every session on the host (protocol §5.8.5.
     */
    async function loadSessionScope(
      scope: ControlScope,
      mode: ArchivedFilter,
      query: string,
      cursor: string | undefined,
    ): Promise<{ items: SessionSummary[]; total: number; hasMore: boolean; nextCursor?: string; titlesPending?: boolean }> {
      const client = deps.client;
      const scoped = currentSessionScopeWorkspace();
      // A search is a cross-workspace lookup: limiting it to the selected
      // workspace would hide a match the user knows exists. Without a search the
      // list follows the selected workspace, which is what keeps a host with many
      // workspaces cheap to read.
      const workspaceId = query.length === 0 ? scoped : undefined;
      if (client.refreshSessionPage === undefined || client.capabilities?.includes("session/list/page") !== true) {
        // Legacy host: one full list, narrowed locally to the same scope the
        // paged host would have served, so the count and the rows agree.
        const all = await client.refreshSessions(mode === "hide" ? {} : { archived: mode });
        const needle = query.toLocaleLowerCase();
        const items = all.filter((session) =>
          (workspaceId === undefined || (session.workspaceId ?? UNGROUPED_KEY) === workspaceId) &&
          (needle.length === 0 ||
            (session.title ?? "").toLocaleLowerCase().includes(needle) ||
            session.sessionId.toLocaleLowerCase().includes(needle) ||
            (session.cwd ?? "").toLocaleLowerCase().includes(needle)));
        return { items, total: items.length, hasMore: false };
      }
      const page = await client.refreshSessionPage({
        ...(mode === "hide" ? {} : { archived: mode }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(query.length === 0 ? {} : { query }),
        ...(cursor === undefined ? {} : { cursor }),
        limit: SESSION_PAGE_LIMIT,
      });
      void scope;
      return page;
    }

    /**
     * The workspace the session list currently follows. `undefined` means the
     * whole host, which is what a host without workspaces needs.
     */
    function currentSessionScopeWorkspace(): string | undefined {
      const state = get();
      if (state.workspaces === null) return undefined;
      const selected = state.workspaceFilter[0] ?? state.createWorkspaceId;
      if (selected === undefined) return undefined;
      return selected === UNGROUPED_KEY ? UNGROUPED_KEY : selected;
    }

    /**
     * The title of a session, wherever it was last seen.
     *
     * The list only holds the current scope's rows, but a pending card or an
     * open chat can name a session from another scope; the index keeps that
     * lookup available without re-reading the whole host.
     */
    function knownSession(sessionId: string): SessionSummary | undefined {
      const index = get().sessionIndex[sessionId];
      if (index !== undefined) return index;
      return get().sessions.find((session) => session.sessionId === sessionId);
    }

    /** Remember the rows of a page so a later lookup can still name them. */
    function rememberSessions(rows: readonly SessionSummary[]): void {
      if (rows.length === 0) return;
      const index = { ...get().sessionIndex };
      for (const row of rows) index[row.sessionId] = row;
      set({ sessionIndex: index });
    }

    // -- per-scope page cache (workspace switching) --------------------------

    /**
     * Store one scope's page set, evicting the coldest entry past the cap.
     *
     * Re-inserting the key moves it to the end of the Map's iteration order, so
     * the first key stays the least-recently-used one.
     */
    function writeScopeCache(key: string, entry: SessionScopeCacheEntry): void {
      sessionScopeCache.delete(key);
      sessionScopeCache.set(key, entry);
      while (sessionScopeCache.size > MAX_SESSION_SCOPE_CACHE) {
        const coldest = sessionScopeCache.keys().next().value;
        if (coldest === undefined) break;
        sessionScopeCache.delete(coldest);
      }
    }

    /**
     * Read one scope's page set, or undefined when it was never loaded (or was
     * invalidated by a mutation since).
     *
     * The mutation check is what keeps the cache honest: a rename bumps
     * `sessionsMutation`, so every entry written before it is ignored rather
     * than repainting a stale title over the user's edit.
     */
    function readScopeCache(key: string): SessionScopeCacheEntry | undefined {
      const entry = sessionScopeCache.get(key);
      if (entry === undefined) return undefined;
      if (entry.mutation !== sessionsMutation) {
        sessionScopeCache.delete(key);
        return undefined;
      }
      // A hit is a use: refresh its position so the LRU order stays meaningful.
      sessionScopeCache.delete(key);
      sessionScopeCache.set(key, entry);
      return entry;
    }

    /** The cache key for the CURRENT scope, or undefined when not connected. */
    function currentScopeCacheKey(mode: ArchivedFilter, query: string): string | undefined {
      if (controlScope() === null) return undefined;
      return sessionScopeKey(mode, currentSessionScopeWorkspace(), query);
    }

    /**
     * Drop cached pages after a mutation.
     *
     * Bumping the shared counter already makes every entry stale (see
     * {@link readScopeCache}); clearing the map as well just releases the rows
     * promptly instead of waiting for each scope to be revisited.
     */
    function invalidateScopeCache(): void {
      sessionScopeCache.clear();
    }

    // -- session organization (归档 / 置顶 / 排序 / 分叉) -------------------

    /**
     * Replace the authoritative archived/pinned sets with a mutation response
     * (protocol §5.8.2/§5.8.4). The host returns the *complete* set, so the
     * cached `workspaces` copy is replaced, never patched locally.
     */
    function applyOrganizationSets(sets: { archivedSessionIds?: string[]; pinnedSessionIds?: string[] }): void {
      const current = get().workspaces;
      if (current === null) return;
      set({
        workspaces: {
          ...current,
          ...(sets.archivedSessionIds === undefined ? {} : { archivedSessionIds: [...sets.archivedSessionIds] }),
          ...(sets.pinnedSessionIds === undefined ? {} : { pinnedSessionIds: [...sets.pinnedSessionIds] }),
        },
      });
      // The authoritative set also corrects the rows already on screen: a row
      // the host has archived must stop being presented as an ordinary session,
//      and a row the host unarchived must stop being presented as archived.
      // Without this, a stale row survives until the next successful read and the
      // list contradicts the host's own state.
      if (sets.archivedSessionIds !== undefined) applyArchivedSetToRows(sets.archivedSessionIds);
    }

    /** Re-project the authoritative archived set onto the loaded rows. */
    function applyArchivedSetToRows(archivedSessionIds: readonly string[]): void {
      const archived = new Set(archivedSessionIds);
      const mode = get().archivedFilter;
      const rows = get().sessions.map((session) => ({
        ...session,
        // The host never sends `archived: false`; a row that is not archived
        // must not carry the key at all, exactly like the bridge's own rows.
        ...(archived.has(session.sessionId) ? { archived: true as const } : { archived: undefined }),
      }));
      // `hide` drops archived rows, `only` keeps only them, `show` keeps all.
      const visible = mode === "hide"
        ? rows.filter((session) => session.archived !== true)
        : mode === "only"
          ? rows.filter((session) => session.archived === true)
          : rows;
      set({ sessions: visible });
    }

    /**
     * Re-read the authoritative organization sets after a successful mutation.
     * A host without a workspace registry keeps `workspaces === null` and gets
     * its state from the refreshed session list alone. Read failures are
     * non-fatal: the mutation already succeeded, and the caller's own
     * `refreshSessions()` still surfaces the new rows.
     */
    async function syncOrganizationSets(): Promise<void> {
      try {
        await get().refreshWorkspaces();
      } catch (error) {
        // refreshWorkspaces() records its own error surface; only log here.
        console.log(`[organization] workspace resync failed: ${describeError(error)}`);
      }
    }

    /**
     * Shared mutation path. Runs `mutate`, then mirrors the host's new
     * authoritative set (or re-reads the order via the session list) and returns
     * the action's result. Non-idempotent per protocol §4.4: a failure toasts
     * the actionable reason and returns false instead of retrying.
     */
    async function runOrganizationMutation<T>(
      capability: boolean,
      unsupportedText: string,
      failurePrefix: string,
      mutate: () => Promise<T>,
      isCurrent: () => boolean = () => true,
    ): Promise<{ ok: true; value: T } | { ok: false }> {
      if (!capability) {
        get().showToast(unsupportedText, "warn");
        return { ok: false };
      }
      if (!isCurrent()) return { ok: false };
      try {
        const value = await mutate();
        return isCurrent() ? { ok: true, value } : { ok: false };
      } catch (error) {
        if (isCurrent()) get().showToast(organizationErrorText(failurePrefix, error), "error");
        return { ok: false };
      }
    }

    // -- public actions ---------------------------------------------------

    return {
      ...INITIAL_STATE,
      deps,
      ...activity.actions,
      ...goalController.actions,

      async init() {
        wireEvents();
        if (updateUnsubscribe === null && deps.update?.subscribeDownloadState !== undefined) {
          updateUnsubscribe = deps.update.subscribeDownloadState(applyUpdateDownload);
        }
        // Offline defaults until the first hello_ok (labels/limits for pickers).
        refreshAttachmentSurface();
        // A13: a retry from the boot-error screen must not keep rendering the
        // stale error shell; clear it before touching the host store and again
        // on success.
        set({
          bootError: undefined,
          ...(deps.appVersion === undefined ? {} : { appVersion: deps.appVersion }),
          ...(deps.platform === undefined ? {} : { platform: deps.platform }),
          // Nullable-module probe: calling it here also proves the update bridge is
          // wired in this build, so the settings row can hide rather than fail.
          updateSupported: deps.update !== undefined && deps.verifyUpdateSignature !== undefined,
        });
        // Read the installed build identity once; it cannot change while running.
        if (deps.update !== undefined) {
          try {
            const build = await deps.update.getBuildInfo();
            if (!disposed) set({ appBuild: build });
          } catch (error) {
            console.log("[update] could not read build info: " + describeError(error));
          }
        }
        await restoreUpdateDownload();
        try {
          const bindings = await deps.hostStore.list();
          const storedCurrentId = await deps.hostStore.getCurrentHostId();
          const currentHostId =
            storedCurrentId !== null && bindings.some((binding) => binding.hostId === storedCurrentId)
              ? storedCurrentId
              : (bindings[0]?.hostId ?? null);
          set({
            hosts: bindings.map((binding) => ({ binding, online: false, revoked: false })),
            currentHostId,
            ready: true,
            bootError: undefined,
          });
          // Restore persisted pauses before opening any main business connection.
          const notificationReady = await startNotifications();
          const binding = bindings.find((candidate) => candidate.hostId === currentHostId);
          const suspended = binding !== undefined && get().notifications.hosts.some((host) => host.hostId === binding.hostId && host.bindingId === binding.bindingId && host.suspended);
          if (binding !== undefined && notificationReady && !suspended) await connectHostInternal(binding);
          else {
            if (binding !== undefined) suspendedHosts.add(binding.hostId);
            set({ phase: { kind: "offline" }, phaseReceivedAt: now() });
          }
          if (!notificationReady) set({ lastConnectError: "无法读取消息与连接设置，请点击重试连接" });
          await refreshNotificationHosts();
          notificationNavigationReady = notificationReady;
          void drainNotificationNavigation();
          void get().refreshGatewayPresence();
        } catch (error) {
          set({ ready: true, bootError: describeError(error), phase: { kind: "offline" }, phaseReceivedAt: now() });
        }
      },

      dispose() {
        disposed = true;
        chatHistoryCache.clear();
        notificationTarget = null;
        notificationUnsubscribe?.();
        notificationNavigationUnsubscribe?.();
        notificationStoreUnsubscribe?.();
        notificationUnsubscribe = notificationNavigationUnsubscribe = notificationStoreUnsubscribe = null;
        deps.notifications?.dispose();
        deps.diagnostics?.dispose();
        updateUnsubscribe?.();
        updateUnsubscribe = null;
        clearControls();
        detachReducer();
        if (unsubscribeClientEvents !== null) {
          unsubscribeClientEvents();
          unsubscribeClientEvents = null;
        }
      },

      navigate(route) {
        const routes = get().routes;
        const top = routes[routes.length - 1];
        // Chat is a detail page: never stack two chat screens on top of each
        // other, otherwise Back only swaps conversations instead of leaving.
        if ((route.name === "chat" || route.name === "draft") && (top?.name === "chat" || top?.name === "draft")) {
          set({ routes: [...routes.slice(0, -1), route] });
          return;
        }
        set({ routes: [...routes, route] });
      },
      back() {
        const routes = get().routes;
        if (routes.length <= 1) {
          // Root of the stack: nothing to pop. A lone `chat` entry must never
          // survive (see openSession); if one does, recover to the control
          // surface instead of leaving the user on an empty chat page.
          if (routes[0]?.name === "chat" || routes[0]?.name === "draft") {
            set({ routes: [{ name: "sessions" }] });
            void get().closeSession();
          }
          return;
        }
        const top = routes[routes.length - 1];
        set({ routes: routes.slice(0, -1) });
        // Leaving the chat screen releases its subscription; otherwise the
        // client keeps pushing frames into a reducer nobody renders.
        if (top?.name === "chat" || top?.name === "draft") void get().closeSession();
      },
      leaveChat() {
        const routes = get().routes;
        // "Leave the session" means leaving the whole chat section, not just a
        // chat screen that happens to be on top. The chat page opens child
        // routes of its own (the deliverable preview, ChatScreen →
        // `file_preview`); with the old top-must-be-chat test, leaving while one
        // of those was on top was a silent no-op — the caller (the back button,
        // or ChatScreen's released-session effect) asked to go home and nothing
        // happened. Pop everything down to the chat's own parent instead, so one
        // press always lands on the surface the chat was opened from.
        let chatIndex = -1;
        for (let index = routes.length - 1; index >= 0; index -= 1) {
          if (routes[index]?.name === "chat" || routes[index]?.name === "draft") {
            chatIndex = index;
            break;
          }
        }
        if (chatIndex < 0) return; // Not in the chat section: nothing to leave.
        const parent = routes.slice(0, chatIndex);
        // Defensive: a chat route with no parent can only come from a stale
        // persisted stack; fall back to the control surface.
        set({ routes: parent.length > 0 ? parent : [{ name: "sessions" }] });
        void get().closeSession();
      },
      resetTo(route) {
        chatPublisher?.clear();
        set({ routes: [route] });
      },
      replaceTop(route) {
        const routes = get().routes;
        if (routes.length === 0) {
          set({ routes: [route] });
          return;
        }
        set({ routes: [...routes.slice(0, -1), route] });
      },
      showToast(text, tone = "info", options) {
        toastCounter += 1;
        set({ toast: { id: toastCounter, text, tone } });
        // A15: never copy user/approval content verbatim into the app log.
        // Callers that know the content is sensitive pass a safe summary; the
        // generic fallback still redacts pairing codes and clamps the length.
        const logged = options?.log ?? clampText(redactSensitive(text), 120);
        console.log(`[ui] toast(${tone}): ${clampText(redactSensitive(logged), 120)}`);
      },
      dismissToast() {
        set({ toast: undefined });
      },

      async setHostNotificationPreferences(hostId, patch) {
        const runtime = deps.notifications;
        const row = get().hosts.find((item) => item.binding.hostId === hostId && !item.revoked);
        if (runtime === undefined || !get().notifications.supported || row === undefined || get().notificationSettingsBusy.includes(hostId)) return false;
        set({ notificationSettingsBusy: [...get().notificationSettingsBusy, hostId] });
        try {
          await runtime.setHostPreferences(hostId, patch);
          updateNotificationSnapshot();
          return true;
        } catch (error) {
          notificationFailure(error);
          get().showToast(`保存提醒设置失败：${describeError(error)}`, "error");
          return false;
        } finally {
          if (!disposed) set({ notificationSettingsBusy: get().notificationSettingsBusy.filter((id) => id !== hostId) });
        }
      },

      async requestNotificationPermission() {
        if (deps.notifications === undefined) return false;
        try {
          const granted = await deps.notifications.requestPermission();
          updateNotificationSnapshot();
          if (!granted) get().showToast("尚未允许通知，可在系统设置中开启", "warn");
          return granted;
        } catch (error) { notificationFailure(error); return false; }
      },

      async openBackgroundSettings() {
        const open = deps.notifications?.openBackgroundSettings;
        if (open === undefined) {
          get().showToast("当前版本无法直接打开后台设置，请从系统应用设置进入", "warn");
          return;
        }
        try { await open.call(deps.notifications); }
        catch (error) { get().showToast(`无法打开后台设置：${describeError(error)}`, "warn"); }
      },

      async openNotificationSettings() {
        try { await deps.notifications?.openSettings(); }
        catch (error) { get().showToast(`无法打开通知设置：${describeError(error)}`, "warn"); }
      },

      async refreshHosts() {
        const revision = hostRowsRevision;
        try {
          const bindings = await deps.hostStore.list();
          const currentHostId = await deps.hostStore.getCurrentHostId();
          if (disposed || revision !== hostRowsRevision) return;
          const existingRows = new Map(get().hosts.map((row) => [row.binding.hostId, row]));
          set({
            hosts: bindings.map((binding) => {
              const savedRow = existingRows.get(binding.hostId);
              const existing = savedRow?.binding.bindingId === binding.bindingId ? savedRow : undefined;
              return {
                binding,
                online: existing?.online ?? false,
                revoked: existing?.revoked ?? false,
                ...(existing?.revokedReason === undefined ? {} : { revokedReason: existing.revokedReason }),
                ...(existing?.lastActiveAt === undefined ? {} : { lastActiveAt: existing.lastActiveAt }),
              };
            }),
            currentHostId,
          });
          await refreshNotificationHosts();
        } catch (error) {
          get().showToast(`读取电脑列表失败：${describeError(error)}`, "error");
        }
      },

      async selectHost(hostId) {
        if (!await startNotifications()) {
          get().showToast("无法读取消息与连接设置，暂未连接电脑，请重试", "warn");
          return;
        }
        notificationNavigationReady = true;
        const row = get().hosts.find((candidate) => candidate.binding.hostId === hostId);
        if (row === undefined) return;
        if (row.revoked) {
          get().showToast("这台电脑的授权已被吊销，请重新配对", "warn");
          return;
        }
        if (!notificationNavigating && notificationTarget?.hostId !== hostId) notificationTarget = null;
        suspendedHosts.delete(hostId);
        try { await deps.notifications?.resumeHost(hostId); }
        catch (error) {
          notificationFailure(error);
          get().showToast("无法恢复这台电脑的连接设置，请重试", "warn");
          return;
        }
        if (get().currentHostId === hostId && get().phase.kind === "ready") {
          get().resetTo({ name: "sessions" });
          return;
        }
        clearTransientForHostSwitch();
        resyncAttempts = 0;
        const previous = get().currentHostId;
        set({
          currentHostId: hostId,
          hosts: get().hosts.map((item) => {
            if (item.binding.hostId === previous && previous !== hostId) {
              return { ...item, online: hostHasGateway(item.binding) ? item.online : false };
            }
            return item;
          }),
        });
        await deps.hostStore.setCurrentHostId(hostId).catch(() => undefined);
        let connected = false;
        try {
          await deps.client.switchHost(row.binding);
          connected = get().phase.kind === "ready";
        } catch (error) {
          // switchHost may resolve while the client retries; a thrown error is
          // reported but never swallowed.
          set({ lastConnectError: describeError(error) });
        }
        if (connected) await get().refreshSessions();
        get().resetTo({ name: "sessions" });
      },

      async connectCurrentHost() {
        const hostId = get().currentHostId;
        const row = hostId === null ? undefined : get().hosts.find((candidate) => candidate.binding.hostId === hostId);
        if (row === undefined || hostId === null) {
          set({ phase: { kind: "offline" }, phaseReceivedAt: now() });
          return;
        }
        if (row.revoked) {
          get().showToast("这台电脑的授权已被吊销，请重新配对", "warn");
          return;
        }
        suspendedHosts.delete(hostId);
        const connected = await connectHostInternal(row.binding);
        try { await deps.notifications?.resumeHost(hostId); }
        catch (error) { notificationFailure(error); }
        if (connected) {
          await get().refreshSessions();
          await get().refreshWorkspaces();
          await get().refreshPending();
        }
      },

      async forgetHost(hostId) {
        const row = get().hosts.find((candidate) => candidate.binding.hostId === hostId);
        if (row === undefined) return;
        const isCurrent = get().currentHostId === hostId;
        if (isCurrent) {
          detachReducer();
          clearTransientForHostSwitch();
          await deps.client.disconnect({ reason: "forget-host", stopReconnect: true }).catch(() => undefined);
          if (!sameHostBinding(row.binding)) return;
        }
        chatHistoryCache.clear();
        // A12-3: never claim success for a removal that failed. The secure store
        // now surfaces delete failures (secure-store.ts), so a swallowed error
        // would leave the binding physically on disk while the UI said "已忘记".
        try {
          await deps.hostStore.remove(hostId, row.binding.bindingId);
        } catch (error) {
          if (sameHostBinding(row.binding)) get().showToast(`忘记「${row.binding.hostName}」失败：${redactSensitive(describeError(error))}`, "error");
          return;
        }
        if (!sameHostBinding(row.binding)) return;
        const cleanups = await Promise.allSettled([
          deps.chatDrafts?.removeBinding(hostId, row.binding.bindingId),
          deps.chatReadingStore ? getChatReadingRepository(deps.chatReadingStore).removeBinding(hostId, row.binding.bindingId) : undefined,
        ]);
        if (cleanups.some((result) => result.status === "rejected")) {
          get().showToast("配对已移除，但本机草稿或阅读记录清理失败", "warn");
        }
        if (!sameHostBinding(row.binding)) return;
        if (get().currentHostId === hostId) {
          set({ currentHostId: null, phase: { kind: "offline" }, phaseReceivedAt: now(), reconnecting: false });
        }
        hostRowsRevision += 1;
        set({ hosts: get().hosts.filter((candidate) => candidate.binding.hostId !== hostId || candidate.binding.bindingId !== row.binding.bindingId) });
        // Deliverable bytes are cached per host and would otherwise outlive the
        // binding they came from: after a forget those files are unreachable but
        // still hold up to the whole cache budget. Clearing is best-effort — a
        // failed unlink must not turn a successful forget into an error, and
        // clearAll() empties its index first either way, so no stale hit can
        // survive the failure.
        await deps.deliverablePreview?.cache.clearAll().catch(() => undefined);
        if (get().hosts.some((candidate) => candidate.binding.hostId === hostId)) return;
        if (notificationTarget?.hostId === hostId) notificationTarget = null;
        suspendedHosts.delete(hostId);
        await refreshNotificationHosts();
        get().showToast(`已忘记「${row.binding.hostName}」的本机凭据`, "success");
      },

      async renameHost(hostId, newName) {
        const trimmed = newName.trim();
        if (trimmed.length === 0) {
          get().showToast("电脑名称不能为空", "warn");
          return false;
        }
        if (trimmed.length > 32) {
          get().showToast("电脑名称不能超过 32 个字符", "warn");
          return false;
        }
        const row = get().hosts.find((candidate) => candidate.binding.hostId === hostId);
        if (row === undefined) {
          get().showToast("未找到要修改的电脑", "error");
          return false;
        }
        try {
          if (!await patchHostBinding(row.binding, { hostName: trimmed })) return false;
        } catch (error) {
          if (sameHostBinding(row.binding)) get().showToast(`修改电脑名称失败：${redactSensitive(describeError(error))}`, "error");
          return false;
        }
        await refreshNotificationHosts();
        if (!sameHostBinding(row.binding)) return false;
        get().showToast(`电脑名称已修改为「${trimmed}」`, "success");
        return true;
      },

      async setHostVisibility(hostId, visible) {
        const row = get().hosts.find((candidate) => candidate.binding.hostId === hostId);
        if (row === undefined || typeof visible !== "boolean") return false;
        try {
          return await patchHostBinding(row.binding, { hidden: !visible });
        } catch (error) {
          if (sameHostBinding(row.binding)) get().showToast(`保存电脑显示设置失败：${redactSensitive(describeError(error))}`, "error");
          return false;
        }
      },

      async reorderHost(hostId, beforeHostId) {
        const binding = get().hosts.find((row) => row.binding.hostId === hostId)?.binding;
        if (binding === undefined) return false;
        const pending = hostOrderWrites.then(async () => {
          if (!sameHostBinding(binding)) return false;
          const bindings = get().hosts.map((row) => row.binding);
          const ordered = bindings.map((host) => host.hostId);
          const next = reorderHostIds(ordered, hostId, ...(beforeHostId === undefined ? [] : [beforeHostId]));
          if (isSameHostOrder(ordered, next)) return false;
          applyHostOrder(next);
          try {
            await deps.hostStore.reorder(next);
          } catch (error) {
            const live = get().hosts;
            const sameBindings = live.length === bindings.length && bindings.every((host) => live.some((row) =>
              row.binding.hostId === host.hostId && row.binding.bindingId === host.bindingId));
            // Pure preference edits keep their live row objects on rollback.
            // Replacement/deletion/addition changes the saved set: reconcile
            // storage instead of imposing an old operation's order on new rows.
            if (sameBindings) applyHostOrder(ordered);
            else await get().refreshHosts();
            if (sameHostBinding(binding)) get().showToast(`保存电脑顺序失败：${redactSensitive(describeError(error))}`, "error");
            return false;
          }
          return sameHostBinding(binding);
        });
        hostOrderWrites = pending.catch(() => undefined);
        return pending;
      },

      async setPreferredTransport(hostId, transport) {
        const selectedHostId = get().currentHostId;
        const row = get().hosts.find((candidate) => candidate.binding.hostId === hostId);
        if (row === undefined) {
          get().showToast("未找到要修改的电脑", "error");
          return false;
        }
        if (transport === "relay" && !hostHasGateway(row.binding)) {
          get().showToast("请先配置网关端点再选择中继", "warn");
          return false;
        }
        try {
          if (!await patchHostBinding(row.binding, { preferredTransport: transport })) return false;
        } catch (error) {
          if (sameHostBinding(row.binding)) get().showToast(`保存连接方式失败：${redactSensitive(describeError(error))}`, "error");
          return false;
        }
        if (get().currentHostId === hostId) {
          try {
            await deps.client.disconnect({ reason: "preferred-transport", stopReconnect: true });
          } catch {
            // Best-effort: connectCurrentHost uses the persisted binding.
          }
          if (!sameHostBinding(row.binding) || get().currentHostId !== hostId) return false;
          void get().connectCurrentHost();
        }
        await refreshNotificationHosts();
        if (!sameHostBinding(row.binding) || get().currentHostId !== selectedHostId) return false;
        get().showToast(transport === "relay" ? "已改为优先走网关中继" : "已改为优先使用主机连接", "success");
        return true;
      },

      async setHostGateway(hostId, input) {
        const url = input.url.trim();
        const pin = input.pin.trim();
        if (url.length === 0 || pin.length === 0) {
          get().showToast("请填写网关地址和证书指纹", "warn");
          return false;
        }
        let gatewayUrl: string;
        try {
          const parsed = new URL(url);
          if (parsed.protocol !== "wss:") {
            get().showToast("网关地址必须是 wss://", "warn");
            return false;
          }
          if (parsed.username !== "" || parsed.password !== "") {
            get().showToast("网关地址不能包含用户名或密码", "warn");
            return false;
          }
          gatewayUrl = parsed.protocol + "//" + parsed.host;
        } catch {
          get().showToast("网关地址不是合法 URL", "warn");
          return false;
        }
        if (!/^[A-Za-z0-9_-]{43}$/.test(pin)) {
          get().showToast("网关证书指纹应是 43 位 base64url", "warn");
          return false;
        }
        const row = get().hosts.find((candidate) => candidate.binding.hostId === hostId);
        if (row === undefined) {
          get().showToast("未找到要修改的电脑", "error");
          return false;
        }
        try {
          if (!await patchHostBinding(row.binding, { gatewayUrl, gatewayPin: pin })) return false;
        } catch (error) {
          if (sameHostBinding(row.binding)) get().showToast(`保存网关配置失败：${redactSensitive(describeError(error))}`, "error");
          return false;
        }
        void get().refreshGatewayPresence();
        await refreshNotificationHosts();
        if (!sameHostBinding(row.binding)) return false;
        get().showToast("已保存网关端点", "success");
        return true;
      },

      async refreshGatewayPresence() {
        const hosts = get().hosts.map((row) => row.binding);
        if (!hosts.some((host) => hostHasGateway(host))) return;
        try {
          const items = await deps.client.refreshGatewayPresence(hosts);
          if (items.length === 0) return;
          const byId = new Map(items.map((item) => [item.hostId, item]));
          const currentHostId = get().currentHostId;
          const phase = get().phase;
          set({
            hosts: get().hosts.map((row) => {
              const item = byId.get(row.binding.hostId);
              if (item === undefined) return row;
              const connected = row.binding.hostId === currentHostId && phase.kind === "ready";
              return {
                ...row,
                online: connected || item.online,
                ...(item.lastSeenAt === undefined ? {} : { lastActiveAt: item.lastSeenAt }),
              };
            }),
          });
        } catch (error) {
          get().showToast(`刷新网关在线状态失败：${describeError(error)}`, "warn");
        }
      },

      async renameSession(sessionId, title) {
        const trimmed = title.trim();
        if (trimmed.length === 0) {
          get().showToast("会话名称不能为空", "warn");
          return false;
        }
        if (trimmed.length > 80) {
          get().showToast("会话名称不能超过 80 个字符", "warn");
          return false;
        }
        try {
          await deps.client.renameSession(sessionId, trimmed);
        } catch (error) {
          get().showToast(`重命名会话失败：${describeError(error)}`, "error");
          return false;
        }
        // A rename is host state: any list read in flight describes the OLD
        // title, so it must not be allowed to overwrite this one.
        sessionsMutation += 1;
        deps.client.invalidateSessionLists?.();
        invalidateScopeCache();
        set({
          sessions: get().sessions.map((session) =>
            session.sessionId === sessionId ? { ...session, title: trimmed } : session,
          ),
          // The title also travels in the cross-scope index, so a session that
          // is not on the current page keeps its new name.
          sessionIndex: (() => {
            const known = get().sessionIndex[sessionId];
            if (known === undefined) return get().sessionIndex;
            return { ...get().sessionIndex, [sessionId]: { ...known, title: trimmed } };
          })(),
          ...(get().activeSessionId === sessionId ? { activeSessionTitle: trimmed } : {}),
        });
        get().showToast(`会话已重命名为「${trimmed}」`, "success");
        return true;
      },

      startPairingFlow(mode = "scan") {
        set({ pairing: { phase: "idle" } });
        get().navigate({ name: "pair", mode });
      },

      async scanPairingPayload(raw) {
        const checked = checkPairingRaw(raw);
        if (!checked.ok) {
          set({ pairing: { phase: "error", error: { title: checked.title, hint: checked.hint } } });
          return;
        }
        let payload: ReturnType<AppDependencies["pairing"]["parse"]>;
        try {
          payload = deps.pairing.parse(checked.uri);
        } catch (error) {
          set({ pairing: { phase: "error", error: describePairingError(error) } });
          return;
        }
        if (isPairingPayloadExpired(payload, now())) {
          set({
            pairing: {
              phase: "error",
              error: { title: "配对码已过期", hint: "配对码只有 60 秒有效期，请在电脑上重新生成后立即扫码。" },
            },
          });
          return;
        }
        set({
          pairing: {
            phase: "confirm",
            draft: {
              targetUri: checked.uri,
              hostName: payload.hn,
              hostId: payload.h,
              fingerprint: payload.fp,
              expiresAt: payload.exp,
              manual: false,
              identityPinned: true,
              wsUrl: payload.u,
            },
          },
        });
      },

      async manualPairing(input) {
        const errors = validateManualPairing(input);
        if (hasManualPairingErrors(errors)) {
          const first = Object.values(errors).find((value) => value !== undefined) ?? "手填信息不完整";
          set({ pairing: { phase: "error", error: { title: "手填信息不完整", hint: first } } });
          return;
        }
        const code = normalizePairCode(input.pairCode);
        if (code === null) {
          set({ pairing: { phase: "error", error: { title: "配对码格式不正确", hint: "配对码是 8 位字符，例如 K7Q2-M4XZ。" } } });
          return;
        }
        const tlsFp = input.tlsFp?.trim() ?? "";
        const hostId = input.hostId?.trim() ?? "";
        const hostPubKey = input.hostPubKey?.trim() ?? "";
        if (tlsFp.length === 0) {
          set({
            pairing: {
              phase: "error",
              error: {
                title: "手填配对缺少证书指纹",
                hint: "协议要求手填时必须提供电脑的 TLS 证书指纹 fp（用于固定连接，禁止降级）。请从电脑端 DSH Mobile bridge 页面复制。",
              },
            },
          });
          return;
        }
        if (hostId.length === 0) {
          set({
            pairing: {
              phase: "error",
              error: {
                title: "手填配对缺少主机 ID",
                hint: "手填配对需要主机 ID（h_…）；否则电脑端会以 pairing/host-id-required 拒绝。请扫码，或从电脑端复制主机 ID。",
              },
            },
          });
          return;
        }
        let target: { uri: string };
        try {
          target = deps.pairing.manualTarget({
            wsUrl: input.wsUrl.trim(),
            pairCode: code,
            hostId,
            ...(hostPubKey.length === 0 ? {} : { hostPubKey }),
            tlsFp,
          });
        } catch (error) {
          set({ pairing: { phase: "error", error: describePairingError(error) } });
          return;
        }
        set({
          pairing: {
            phase: "confirm",
            draft: {
              targetUri: target.uri,
              hostName: "电脑端 (手填)",
              hostId,
              fingerprint: tlsFp,
              expiresAt: now() + 3600_000,
              manual: true,
              // TLS pin is mandatory for manual entry (validated above); the
              // host identity is only pinned when the optional host public key
              // was supplied as well.
              identityPinned: hostPubKey.length > 0,
              wsUrl: input.wsUrl.trim(),
            },
          },
        });
      },

      async confirmPairing() {
        const draft = get().pairing.draft;
        if (draft === undefined || get().pairing.phase === "claiming") return;
        set({ pairing: { phase: "claiming", draft } });
        try {
          // The injected PairingApi is already bound by bootstrap to the pinned
          // native transport + device crypto (contracts/client.ts PairingApi).
          const outcome = await deps.pairing.claim({ uri: draft.targetUri });
          await hostPreferenceWrites.get(outcome.host.hostId);
          await deps.hostStore.upsert({ ...outcome.host, hidden: false }, true);
          const paired = await deps.hostStore.get(outcome.host.hostId);
          if (paired === null || paired.bindingId !== outcome.host.bindingId) throw new Error("电脑配对已变更，请重新选择电脑");
          await deps.hostStore.setCurrentHostId(paired.hostId);
          // A2: pairing a NEW host is a host switch like selectHost(): clear
          // the previous host's chat / pending / pendingRevision / session list
          // before the new connection can be reconciled. Otherwise the old
          // host's cards stay answerable in the new host's context and its
          // pendingRevision would also gate the new host's pending/list.
          clearTransientForHostSwitch();
          resyncAttempts = 0;
          hostRowsRevision += 1;
          const pairedRow: HostRow = { binding: paired, online: false, revoked: false };
          set({
            pairing: { phase: "idle" },
            currentHostId: paired.hostId,
            hosts: get().hosts.some((row) => row.binding.hostId === paired.hostId)
              ? get().hosts.map((row) => row.binding.hostId === paired.hostId ? pairedRow : row)
              : [...get().hosts, pairedRow],
            phase: { kind: "connecting", attempt: 1 },
            phaseReceivedAt: now(),
          });
          const isCurrentPairing = (): boolean => sameHostBinding(paired) && get().currentHostId === paired.hostId;
          await refreshNotificationHosts();
          if (!isCurrentPairing()) return;
          get().showToast(`已配对「${paired.hostName}」`, "success");
          try {
            await deps.client.connectHost(paired);
          } catch (error) {
            if (!isCurrentPairing()) return;
            set({ lastConnectError: describeError(error) });
            get().showToast(`已保存配对，但连接失败：${describeError(error)}`, "warn");
          }
          if (!isCurrentPairing()) return;
          await get().refreshSessions();
          if (!isCurrentPairing()) return;
          await get().refreshWorkspaces();
          if (!isCurrentPairing()) return;
          get().resetTo({ name: "sessions" });
        } catch (error) {
          set({ pairing: { phase: "error", draft, error: describePairingError(error) } });
        }
      },

      resetPairing() {
        set({ pairing: { phase: "idle" } });
      },

      setCreateModel(value) { if (get().localDraft?.selection !== undefined) return; set({ createModel: value, controlsError: undefined }); },
      setCreatePreset(value) { if (get().localDraft?.selection !== undefined) return; setPresetPreference(value); },
      setCreatePermission(value) { if (get().localDraft?.selection !== undefined) return; set({ createPermission: value, controlsError: undefined }); },
      selectWorkspace,

      refreshControlCatalog() {
        const scope = controlScope();
        if (scope === null) return Promise.resolve();
        if (pendingCatalog !== null) return pendingCatalog;
        const token = {};
        catalogFlight = token;
        set({ controlsLoading: true, controlsError: undefined });
        const pending = (async () => {
          try {
            const value = await deps.client.controlCatalog?.() ?? null;
            if (currentScope(scope)) set({ controlCatalog: value });
          } catch (error) {
            if (currentScope(scope)) set({ controlsError: `读取控制选项失败：${describeError(error)}` });
          } finally {
            if (catalogFlight === token) { catalogFlight = null; if (currentScope(scope)) set({ controlsLoading: settingsFlight !== null }); }
          }
        })().finally(() => { if (pendingCatalog === pending) pendingCatalog = null; });
        pendingCatalog = pending;
        return pending;
      },

      async loadSessionPalette() {
        const sessionId = get().activeSessionId;
        const draft = get().localDraft;
        const draftPalette = sessionId === null && draft !== null;
        if (get().phase.kind !== "ready" || (sessionId === null && !draftPalette)) return null;
        const caps = deps.client.capabilities ?? [];
        const commandsUnavailable = !caps.includes("command/list") || deps.client.commandList === undefined;
        const skillsUnavailable = !caps.includes("skill/list") || deps.client.skillList === undefined;
        const draftId = draft?.id;
        const [commandsResult, skillsResult] = await Promise.allSettled([
          draftPalette || commandsUnavailable ? Promise.resolve(null) : deps.client.commandList!(sessionId!),
          skillsUnavailable ? Promise.resolve(null) : deps.client.skillList!(draftPalette
            ? { draft: true, ...(draft?.workspaceId === undefined ? {} : { workspaceId: draft.workspaceId }) }
            : sessionId!),
        ]);
        if (get().phase.kind !== "ready") return null;
        if (draftPalette) {
          if (get().activeSessionId !== null || get().localDraft?.id !== draftId) return null;
        } else if (get().activeSessionId !== sessionId) return null;
        const commands = commandsResult.status === "fulfilled" ? commandsResult.value?.commands ?? [] : [];
        const skills = skillsResult.status === "fulfilled" ? skillsResult.value?.skills ?? [] : [];
        const commandsError = draftPalette
          ? "命令要在会话创建后执行。技能可以先插入第一条消息，发送时调用。"
          : !commandsUnavailable && commandsResult.status === "rejected" ? describeError(commandsResult.reason) : undefined;
        const skillsError = !skillsUnavailable && skillsResult.status === "rejected" ? describeError(skillsResult.reason) : undefined;
        const truncated = (commandsResult.status === "fulfilled" && commandsResult.value?.truncated === true)
          || (skillsResult.status === "fulfilled" && skillsResult.value?.truncated === true);
        return {
          commands, skills, commandsUnavailable, skillsUnavailable, truncated,
          ...(commandsError === undefined ? {} : { commandsError }),
          ...(skillsError === undefined ? {} : { skillsError }),
        };
      },

      async executeSessionCommand(input) {
        const sessionId = get().activeSessionId;
        if (get().phase.kind !== "ready" || sessionId === null) throw new Error("电脑未连接");
        if (deps.client.executeCommand === undefined || !(deps.client.capabilities ?? []).includes("command/execute")) {
          throw new Error("这台电脑不支持执行命令");
        }
        return deps.client.executeCommand({
          sessionId,
          requestId: input.requestId,
          name: input.name,
          ...(input.args === undefined || input.args.length === 0 ? {} : { args: input.args }),
        });
      },

      async refreshSessionSettings() {
        const scope = controlScope();
        const sessionId = get().activeSessionId;
        if (scope === null || sessionId === null || settingsFlight !== null || get().controlsSaving) return;
        const token = {};
        settingsFlight = token;
        set({ controlsLoading: true });
        try {
          const value = await deps.client.sessionSettings?.(sessionId) ?? null;
          if (currentScope(scope) && get().activeSessionId === sessionId && settingsFlight === token) {
            if (value !== null && value.sessionId !== sessionId) throw new Error("会话设置响应不匹配");
            set({ sessionSettings: value });
          }
        } catch (error) {
          if (currentScope(scope) && get().activeSessionId === sessionId && settingsFlight === token) set({ controlsError: `读取会话设置失败：${describeError(error)}` });
        } finally {
          if (settingsFlight === token) { settingsFlight = null; if (currentScope(scope)) set({ controlsLoading: catalogFlight !== null }); }
        }
      },

      async updateSessionSettings(patch) {
        const scope = controlScope();
        const sessionId = get().activeSessionId;
        if (scope === null || sessionId === null || saveFlight !== null || get().creatingSession) return false;
        const token = {};
        saveFlight = token;
        settingsFlight = null;
        set({ controlsSaving: true, controlsLoading: catalogFlight !== null, controlsError: undefined });
        try {
          validateSelection(patch);
          if (deps.client.updateSessionSettings === undefined) throw new Error("这台电脑不支持修改会话设置");
          const value = await deps.client.updateSessionSettings({ ...patch, sessionId });
          if (!currentScope(scope) || get().activeSessionId !== sessionId || saveFlight !== token) return false;
          validateApplied(value, { ...patch, sessionId });
          set({ sessionSettings: value });
          return true;
        } catch (error) {
          if (currentScope(scope) && get().activeSessionId === sessionId && saveFlight === token) set({ controlsError: `修改设置失败（不会自动重试）：${describeError(error)}` });
          return false;
        } finally {
          if (saveFlight === token) { saveFlight = null; if (currentScope(scope)) set({ controlsSaving: false }); }
        }
      },

      async refreshSessionMetrics() {
        void get().refreshGoal();
        const scope = controlScope();
        const sessionId = get().activeSessionId;
        const target = reducer;
        if (scope === null || sessionId === null || target === null || metricsFlight !== null || deps.client.sessionProjections === undefined ||
            (deps.client.capabilities !== undefined && !deps.client.capabilities.includes("session/projections"))) return;
        const token = {};
        metricsFlight = token;
        try {
          const value = await deps.client.sessionProjections(sessionId);
          if (value !== null && currentScope(scope) && get().activeSessionId === sessionId && reducer === target && metricsFlight === token) target.applyProjections(value);
        } catch (error) {
          if (currentScope(scope) && get().activeSessionId === sessionId && reducer === target && metricsFlight === token) set({ controlsError: `读取会话统计失败：${describeError(error)}` });
        } finally {
          if (metricsFlight === token) metricsFlight = null;
        }
      },

      async refreshSessions() {
        const scope = controlScope();
        // A refresh already in flight must not swallow this one: the archived
        // filter may have changed between the two, and dropping the newer call
        // would leave the list describing the previous mode (T5-F2 regression).
        // Overlapping reads are harmless because `sessionsRequest` keeps only
        // the newest response, so this only ever *replaces* a stale read.
        if (scope === null) return;
        const request = ++sessionsRequest;
        const mutation = sessionsMutation;
        // The archived-row visibility is part of the request, not a local
        // filter: the bridge owns it (protocol §5.8.2). Without this the
        // filter would silently reset to the v1 default on every refresh.
        // "hide" is the bridge's own default, so it is sent as an omission —
        // that keeps a filtered-mode refresh explicit while a plain one still
        // looks exactly like v1 on the wire.
        const mode = get().archivedFilter;
        const query = get().sessionsQuery.trim();
        const cacheKey = sessionScopeKey(mode, currentSessionScopeWorkspace(), query);
        // Paint the last known page for this scope BEFORE awaiting the host.
        // This is the whole point of the cache: a workspace switch must show its
        // rows immediately instead of an empty list and a spinner. `sessionsLoading`
        // still turns on (a re-read IS in flight), but `sessionsFromCache` marks the
        // rows as provisional so the screen keeps them visible instead of falling
        // back to the empty state while that read runs.
        const cached = readScopeCache(cacheKey);
        set({
          ...(cached === undefined
            ? { sessionsFromCache: false }
            : {
                sessions: cached.items,
                sessionsTotal: cached.total,
                sessionsHasMore: cached.hasMore,
                sessionsNextCursor: cached.nextCursor,
                sessionsTitlesPending: cached.titlesPending,
                sessionsFromCache: true,
              }),
          sessionsLoading: true,
          sessionsError: undefined,
        });
        if (cached !== undefined) rememberSessions(cached.items);
        try {

          const page = await loadSessionScope(scope, mode, query, undefined);
          if (!currentScope(scope) || request !== sessionsRequest) return;
          // A rename that landed while this read was in flight wins: the read's
          // answer still carries the old title, so applying it would undo it.
          if (mutation !== sessionsMutation) return;
          set({
            sessions: page.items,
            sessionsTotal: page.total,
            sessionsHasMore: page.hasMore,
            sessionsNextCursor: page.nextCursor,
            sessionsTitlesPending: page.titlesPending === true,
            sessionsLoadedAt: now(),
            sessionsFromCache: false,
          });
          rememberSessions(page.items);
          writeScopeCache(cacheKey, {
            items: page.items,
            total: page.total,
            hasMore: page.hasMore,
            nextCursor: page.nextCursor,
            titlesPending: page.titlesPending === true,
            mutation,
          });
        } catch (error) {
          if (currentScope(scope) && request === sessionsRequest) set({ sessionsError: `加载会话列表失败：${describeError(error)}` });
        } finally {
          if (currentScope(scope) && request === sessionsRequest) set({ sessionsLoading: false });
        }
      },

      async loadMoreSessions() {
        const scope = controlScope();
        if (scope === null) return;
        const cursor = get().sessionsNextCursor;
        // Without a cursor there is nothing more to load: the host says this
        // scope is complete, and repeating the request would only re-send the
        // first page.
        if (cursor === undefined || get().sessionsLoadingMore) return;
        const request = ++sessionsRequest;
        const mutation = sessionsMutation;
        set({ sessionsLoadingMore: true, sessionsError: undefined });
        try {
          const mode = get().archivedFilter;
          const query = get().sessionsQuery.trim();
          const cacheKey = sessionScopeKey(mode, currentSessionScopeWorkspace(), query);
          const page = await loadSessionScope(scope, mode, query, cursor);
          if (!currentScope(scope) || request !== sessionsRequest) return;
          // Append and de-duplicate: a session can move between pages when the
          // host's order changes, and a row must never appear twice.
          const merged = new Map<string, SessionSummary>();
          for (const session of get().sessions) merged.set(session.sessionId, session);
          for (const session of page.items) merged.set(session.sessionId, session);
          const items = [...merged.values()];
          const titlesPending = page.titlesPending === true;
          set({
            sessions: items,
            sessionsTotal: page.total,
            sessionsHasMore: page.hasMore,
            sessionsNextCursor: page.nextCursor,
            sessionsTitlesPending: titlesPending,
          });
          rememberSessions(page.items);
          // Page 2 belongs to the same scope, so the cache entry grows with it.
          // Switching away and back then keeps everything already scrolled, not
          // just the first page.
          writeScopeCache(cacheKey, {
            items,
            total: page.total,
            hasMore: page.hasMore,
            nextCursor: page.nextCursor,
            titlesPending,
            mutation,
          });
        } catch (error) {
          if (currentScope(scope) && request === sessionsRequest) set({ sessionsError: `加载更多会话失败：${describeError(error)}` });
        } finally {
          if (currentScope(scope) && request === sessionsRequest) set({ sessionsLoadingMore: false });
        }
      },

      async searchSessions(query) {
        const trimmed = query.trim();
        if (trimmed === get().sessionsQuery.trim()) return;
        set({ sessionsQuery: trimmed });
        await get().refreshSessions();
      },

      async setArchivedFilter(mode) {
        set({ archivedFilter: mode });
        // Re-read through the bridge so the visible rows and the local
        // archived/pinned sets always describe the same mode.
        await Promise.all([get().refreshWorkspaces(), get().refreshSessions()]);
      },

      async archiveSession(sessionId, options) {
        const result = await runOrganizationMutation(
          get().archiveCapability,
          organizationUnsupportedText("归档会话"),
          "归档会话失败",
          () => deps.client.archiveSession(sessionId, options),
        );
        if (!result.ok) return false;
        applyOrganizationSets({ archivedSessionIds: result.value });
        await syncOrganizationSets();
        await get().refreshSessions();
        return true;
      },

      async unarchiveSession(sessionId) {
        const result = await runOrganizationMutation(
          get().archiveCapability,
          organizationUnsupportedText("归档会话"),
          "取消归档失败",
          () => deps.client.unarchiveSession(sessionId),
        );
        if (!result.ok) return false;
        applyOrganizationSets({ archivedSessionIds: result.value });
        await syncOrganizationSets();
        await get().refreshSessions();
        return true;
      },

      async pinSession(sessionId) {
        const result = await runOrganizationMutation(
          get().pinCapability,
          organizationUnsupportedText("置顶会话"),
          "置顶会话失败",
          () => deps.client.pinSession(sessionId),
        );
        if (!result.ok) return false;
        applyOrganizationSets({ pinnedSessionIds: result.value });
        await syncOrganizationSets();
        await get().refreshSessions();
        return true;
      },

      async unpinSession(sessionId) {
        const result = await runOrganizationMutation(
          get().pinCapability,
          organizationUnsupportedText("置顶会话"),
          "取消置顶失败",
          () => deps.client.unpinSession(sessionId),
        );
        if (!result.ok) return false;
        applyOrganizationSets({ pinnedSessionIds: result.value });
        await syncOrganizationSets();
        await get().refreshSessions();
        return true;
      },

      async reorderSession(sessionId, beforeSessionId) {
        const scope = controlScope();
        const bindingId = currentBindingId();
        const workspaceId = currentSessionScopeWorkspace();
        const archived = get().archivedFilter;
        const query = get().sessionsQuery.trim();
        const loadedCount = get().sessions.length;
        const isCurrent = (): boolean => currentScope(scope) && currentBindingId() === bindingId &&
          currentSessionScopeWorkspace() === workspaceId && get().archivedFilter === archived && get().sessionsQuery.trim() === query;
        // Ownership (which container a session belongs to) still comes from the
        // bridge's Workspace registry, but its `sessionIds` is membership only —
        // never a display order (handoff §2.2). So there is deliberately no local
        // `workspaceId` precondition here: an ungrouped session is reorderable
        // too (its container is the "__ungrouped__" sentinel, which the phone
        // never interprets).
        const result = await runOrganizationMutation(
          get().reorderCapability,
          organizationUnsupportedText("拖拽排序"),
          "调整会话顺序失败",
          () =>
            deps.client.reorderSession(
              sessionId,
              ...(beforeSessionId === undefined ? [] : [beforeSessionId]),
            ),
          isCurrent,
        );
        if (!result.ok) return false;
        // Every read started before saving carries the previous order, including
        // AppClient's shared in-flight promise and cached pages in other scopes.
        sessionsMutation += 1;
        deps.client.invalidateSessionLists?.();
        invalidateScopeCache();
        set({ sessionsLoadingMore: false, sessionsHasMore: false, sessionsNextCursor: undefined, sessionsFromCache: false });
        // `sessionIds` is the container's new manual order, which the BRIDGE
        // keeps for itself in `manualOrders` (handoff §2.2 as revised on
        // 2026-10-21). The list baseline is NOT the registry's array order: DSH
        // desktop sorts by `updatedAt` descending and never displays that array
        // order, so projecting it would regress the phone to "oldest activity
        // first". The bridge therefore re-derives the order as pinned-first +
        // upstream order, overriding a container's members with its saved manual
        // order once the user has dragged — which is exactly what a re-read
        // authoritative re-read returns. The screen may preview the pending drop,
        // but only this fresh list confirms the persisted order.
        await get().refreshSessions();
        // Rebuilding the snapshot must not collapse a list already paged by the
        // user. Stop on errors, a scope change or a non-advancing cursor rather
        // than looping forever when the host cannot return the next page.
        while (isCurrent() && get().sessionsError === undefined && get().sessions.length < loadedCount && get().sessionsHasMore) {
          const cursor = get().sessionsNextCursor;
          if (cursor === undefined || get().sessionsLoadingMore) break;
          const count = get().sessions.length;
          await get().loadMoreSessions();
          if (get().sessionsNextCursor === cursor || get().sessions.length <= count) break;
        }
        return isCurrent();
      },

      async forkSession(sessionId) {
        try {
          const forked = await deps.client.forkSession(sessionId);
          await get().refreshSessions();
          get().showToast("已分叉会话", "success");
          return forked.sessionId;
        } catch (error) {
          get().showToast(`分叉会话失败（不会自动重试）：${describeError(error)}`, "error");
          return undefined;
        }
      },

      refreshWorkspaces() {
        const scope = controlScope();
        if (scope === null) return Promise.resolve();
        if (pendingWorkspaces !== null) return pendingWorkspaces;
        const request = ++workspacesRequest;
        set({ workspacesLoading: true, workspacesError: undefined });
        const pending = (async () => {
          try {
            const workspaces = await deps.client.refreshWorkspaces();
            if (!currentScope(scope) || request !== workspacesRequest) return;
            const selected = resolveCurrentWorkspace(get().createWorkspaceId, workspaces);
            set({ workspaces, createWorkspaceId: selected, workspaceFilter: selected === undefined ? [] : [selected] });
            // The host's archived set is authoritative for the rows already on
            // screen: a session archived on the desktop must stop being an
            // ordinary row even when the list read has not caught up yet.
            if (workspaces !== null) applyArchivedSetToRows(workspaces.archivedSessionIds);
          } catch (error) {
            if (currentScope(scope) && request === workspacesRequest) set({ workspacesError: `加载工作区失败：${describeError(error)}` });
          } finally {
            if (currentScope(scope) && request === workspacesRequest) set({ workspacesLoading: false });
          }
        })().finally(() => { if (pendingWorkspaces === pending) pendingWorkspaces = null; });
        pendingWorkspaces = pending;
        return pending;
      },

      setWorkspaceFilter(workspaceIds) {
        selectWorkspace(workspaceIds?.[0]);
      },

      setCreateWorkspace(workspaceId) {
        selectWorkspace(workspaceId);
      },

      async createSession(options = {}) {
        const scope = controlScope();
        if (scope === null || get().creatingSession || get().sending || get().controlsSaving) return false;
        const workspaceBefore = get().createWorkspaceId;
        const openingWorkspaceEpoch = workspaceEpoch;
        set({ creatingSession: true, sessionsError: undefined, controlsError: undefined });
        try {
          await hydratePresetPreference(scope);
          if (!currentScope(scope)) return false;
          if (presetPreferenceError !== undefined) throw new Error(presetPreferenceError);
          await Promise.all([get().refreshWorkspaces(), pendingCatalog ?? Promise.resolve()]);
          if (!currentScope(scope) || workspaceEpoch !== openingWorkspaceEpoch || (workspaceBefore !== undefined && workspaceBefore !== get().createWorkspaceId)) return false;
          if (get().workspacesError !== undefined) throw new Error("当前工作区尚未确认，请刷新后重试");
          validateSelection({ model: get().createModel, preset: get().createPreset, permission: get().createPermission });
          const rawWorkspaceId = options.workspaceId ?? get().createWorkspaceId;
          const allowUngrouped = options.allowUngrouped === true || rawWorkspaceId === UNGROUPED_KEY;
          const bindingId = currentBindingId();
          if (bindingId === undefined) return false;
          const draft: LocalSessionDraft = {
            id: makeRequestId(), hostId: scope.hostId, bindingId,
            ...(allowUngrouped || rawWorkspaceId === undefined ? {} : { workspaceId: rawWorkspaceId }),
            allowUngrouped, selectionWorkspaceId: get().createWorkspaceId, status: "editing", text: "", attachments: [],
          };
          if (deps.chatDrafts) {
            const saved = await deps.chatDrafts.load(newDraftScope(draft));
            if (!currentScope(scope) || workspaceEpoch !== openingWorkspaceEpoch) return false;
            draft.text = saved.text;
            if (saved.createBlocked) uncertainDraftCreates.set(draftKey(draft), {});
            if (saved.hasAttachments) get().showToast("已恢复文字草稿，附件需要重新选择", "info");
          }
          if (uncertainDraftCreates.has(draftKey(draft))) draft.status = "uncertain";
          // Release the previous subscription without yielding a rendered frame
          // between clearing its state and publishing the local draft route.
          void get().closeSession();
          if (!currentScope(scope)) return false;
          const routes = get().routes;
          const top = routes.at(-1);
          const route: ScreenRoute = { name: "draft", draftId: draft.id };
          set({ localDraft: draft, sendError: draft.status === "uncertain" ? uncertainCreateText : undefined,
            routes: top?.name === "chat" || top?.name === "draft" ? [...routes.slice(0, -1), route] : [...routes, route] });
          return true;
        } catch (error) {
          if (currentScope(scope)) set({ sessionsError: createSessionErrorText(error), controlsError: describeError(error) });
          return false;
        } finally {
          if (currentScope(scope)) set({ creatingSession: false });
        }
      },

      async openSession(sessionId, title) {
        if (get().phase.kind !== "ready") {
          get().showToast("尚未连接电脑，无法打开会话", "warn");
          return;
        }
        const scope = controlScope();
        try {
          draftSendFlight = null;
          detachReducer();
          const cacheKey = chatCacheKey(sessionId);
          const cached = cacheKey === null ? undefined : chatHistoryCache.read(cacheKey);
          const preview = cached === undefined ? null : deps.createChatReducer(sessionId);
          if (cached !== undefined) preview?.applySnapshot(cached, sessionId);
          set({ activeSessionId: sessionId, activeSessionTitle: title ?? knownSession(sessionId)?.title,
            chat: preview?.getState() ?? null, loadingHistory: false,
            sending: false, creatingSession: false, lastSendAttempt: undefined, attachmentUploads: {}, sendError: undefined });
          resyncAttempts = 0;
          const openRoute = { name: "chat" as const, sessionId, ...(title === undefined ? {} : { title }) };
          // The control surface is a single screen: switching from one chat to
          // another must not grow the navigation stack (otherwise Back looks
          // like a no-op). Opening a chat FROM the control surface, however,
          // must push on top of it: replacing the root route used to leave the
          // chat as the only entry, so Back had nothing to pop and the empty
          // chat page could never be escaped.
          const topRoute = get().routes[get().routes.length - 1];
          // Publish the real route and discard its predecessor draft atomically:
          // a mounted screen must never see draft route + missing localDraft.
          const routes = get().routes;
          set({ localDraft: null, routes: topRoute?.name === "chat" || topRoute?.name === "draft"
            ? [...routes.slice(0, -1), openRoute] : [...routes, openRoute] });
          await subscribeSession(sessionId, title);
        } catch (error) {
          if (currentScope(scope) && get().activeSessionId === sessionId) get().showToast(`打开会话失败：${describeError(error)}`, "error");
        }
      },

      async closeSession() {
        goalController.reset();
        activity.reset();
        clearPendingQueue();
        subscriptionRequest += 1;
        settingsFlight = metricsFlight = saveFlight = null;
        set({ sessionSettings: null, controlsSaving: false, controlsLoading: catalogFlight !== null });
        draftSendFlight = null;
        set({ localDraft: null, creatingSession: false });
        const sessionId = get().activeSessionId;
        detachReducer();
        set({
          activeSessionId: null,
          activeSessionTitle: undefined,
          chat: null,
          chatSubId: null,
          loadingHistory: false,
          sending: false,
          sendError: undefined,
          stopping: false,
          lastSendAttempt: undefined,
          attachmentUploads: {},
        });
        if (sessionId !== null) await deps.client.closeSession(sessionId).catch(() => undefined);
      },

      async loadOlderHistory() {
        const chat = get().chat;
        const sessionId = get().activeSessionId;
        const target = reducer;
        const scope = controlScope();
        const request = subscriptionRequest;
        if (chat === null || sessionId === null || target === null || currentSubId === null || get().loadingHistory) return;
        const cacheKey = chatCacheKey(sessionId);
        const current = () => currentScope(scope) && cacheKey === chatCacheKey(sessionId) && request === subscriptionRequest && reducer === target && get().activeSessionId === sessionId;
        if (!chat.hasMore) {
          get().showToast("没有更早的历史消息了", "info");
          return;
        }
        const earliest = chat.items.length > 0 ? chat.items[0]?.seq : undefined;
        const beforeSeq = historyBeforeSeq ?? earliest ?? chat.cursor;
        set({ loadingHistory: true });
        try {
          const page = await deps.client.loadHistory(sessionId, beforeSeq);
          if (!current()) return;
          if (cacheKey !== null) chatHistoryCache.prepend(cacheKey, page, beforeSeq);
          historyBeforeSeq = page.records.reduce((floor, record) => Math.min(floor, record.event.seq), beforeSeq);
          target.prependHistory(page);
          setChatState(target.getState());
        } catch (error) {
          if (current()) get().showToast(`加载更早历史失败：${describeError(error)}`, "error");
        } finally {
          if (current()) set({ loadingHistory: false });
        }
      },

      async abandonUncertainDraft() {
        const draft = get().localDraft;
        if (draft === null || !draftVisible(draft) || draft.status !== "uncertain" || get().sending ||
            draft.selectionWorkspaceId !== get().createWorkspaceId) return false;
        if (deps.chatDrafts) {
          try { await deps.chatDrafts.setCreateBlocked(newDraftScope(draft), false); }
          catch { get().showToast("无法更新本机草稿，请稍后重试", "warn"); return false; }
          if (!draftVisible(draft)) return false;
        }
        uncertainDraftCreates.delete(draftKey(draft));
        return get().createSession({ ...(draft.workspaceId === undefined ? {} : { workspaceId: draft.workspaceId }), allowUngrouped: draft.allowUngrouped });
      },

      setLocalDraftContent(text, attachments) {
        const draft = get().localDraft;
        if (draft === null || !sameDraft(draft)) return;
        set({ localDraft: { ...draft, text, attachments: attachments === undefined ? draft.attachments : attachments.map((item) => {
          const copy = { ...item };
          if (draft.sessionId === undefined) delete copy.attachmentId;
          return copy;
        }) } });
      },

      async sendChatMessage(text, mode, attachments) {
        if (get().sending || draftSendFlight !== null) return false;
        const trimmed = text.trim();
        const drafts = attachments === undefined ? [] : [...attachments];
        if (trimmed.length === 0 && drafts.length === 0) return false;
        const draft = get().localDraft;
        if (draft !== null && draftVisible(draft)) return sendLocalDraft(draft, trimmed, mode, drafts);
        const sessionId = get().activeSessionId;
        if (sessionId === null) return false;
        const attempt = get().lastSendAttempt;
        if (draft !== null && sameDraft(draft) && draft.sessionId === sessionId && attempt?.sessionId === sessionId &&
            attempt.text === trimmed && attempt.mode === mode && drafts.length === attempt.attachments.length &&
            drafts.every((item, index) => item.localId === attempt.attachments[index]?.localId && item.uri === attempt.attachments[index]?.uri)) {
          return performSend(sessionId, attempt.text, attempt.mode, attempt.attachments, attempt.requestId);
        }
        return performSend(sessionId, trimmed, mode, drafts, makeRequestId());
      },

      async retryLastSend() {
        if (get().sending || draftSendFlight !== null) return false;
        const attempt = get().lastSendAttempt;
        if (attempt === undefined) return false;
        if (attempt.sessionId !== get().activeSessionId) {
          get().showToast("会话已切换，无法重试上一次发送", "warn");
          return false;
        }
        // Same requestId + same content: the bridge merges §4.4 duplicates.
        // Drafts that already committed an attachmentId are NOT re-uploaded.
        return performSend(attempt.sessionId, attempt.text, attempt.mode, attempt.attachments, attempt.requestId);
      },

      async stopCurrentSession() {
        const sessionId = get().activeSessionId;
        if (sessionId === null || get().stopping) return;
        chatPublisher?.flush();
        // Never optimistically delete the streaming row / pending cards here:
        // wait for interaction/closed or the stream end (protocol §5.4).
        set({ stopping: true, sendError: undefined });
        try {
          await deps.client.stopSession(sessionId);
          get().showToast("已请求停止当前回合，等待电脑确认…", "info");
        } catch (error) {
          set({ stopping: false, sendError: `停止失败：${describeError(error)}` });
        }
      },

      clearStopping() {
        if (get().stopping) set({ stopping: false });
      },

      async editQueuedMessage(itemId, text) {
        if (text.trim().length === 0 || text.length > 32_000) {
          set({ queueError: text.trim().length === 0 ? "请输入消息内容" : "消息不能超过 32000 个字符" });
          return false;
        }
        return mutateQueue(itemId, { kind: "edit", content: [{ type: "text", text }] }, "已保存排队消息");
      },

      async removeQueuedMessage(itemId) {
        return mutateQueue(itemId, { kind: "remove" }, "已取消排队");
      },

      async steerQueuedMessage(itemId) {
        return mutateQueue(itemId, { kind: "steer" }, "已提交立即发送");
      },

      async refreshPending() {
        if (get().phase.kind !== "ready" || get().pendingLoading) return;
        set({ pendingLoading: true, pendingError: undefined });
        try {
          const result = await deps.client.refreshPending();
          applyPendingList(result.revision, result.items, { scopeReset: false });
        } catch (error) {
          set({ pendingError: `加载待处理项失败：${describeError(error)}` });
        } finally {
          set({ pendingLoading: false });
        }
      },

      async respondApproval(pendingId, value) {
        const card = get().pending[pendingId];
        if (card === undefined) return;
        // A double tap while a submit is in flight stays a silent no-op.
        if (card.status === "submitting" || card.status === "submitted") return;
        // A8: a card whose last submit failed transiently stays answerable on
        // the host, so the user may retry it. submitted/settled never pass.
        if (!isPendingRespondable(card)) {
          get().showToast("该审批已不可回答（请刷新）", "warn");
          return;
        }
        patchPending(pendingId, (current) => applyRespondStarted(current));
        try {
          const result: RespondValue = await deps.client.answerApproval(pendingId, value);
          patchPending(pendingId, (current) => ({
            ...applyRespondResult(current, result, now()),
            answeredSummary: value === "allowed-once" ? "允许一次" : "拒绝",
          }));
        } catch (error) {
          const code = errorCodeOf(error);
          if (code !== undefined && SETTLE_TO_VALID.has(code)) {
            patchPending(pendingId, (current) => ({
              ...current,
              status: "invalid",
              answerable: false,
              statusDetail: `未能提交：${redactSensitive(describeError(error))}`,
              updatedAt: now(),
            }));
          } else {
            patchPending(pendingId, (current) => ({
              ...current,
              status: "failed",
              statusDetail: `提交失败（可重试）：${redactSensitive(describeError(error))}`,
              updatedAt: now(),
            }));
          }
          get().showToast(`审批提交失败：${describeError(error)}`, "error");
        }
      },

      async respondQuestion(pendingId, answers) {
        const card = get().pending[pendingId];
        if (card === undefined) return;
        if (card.status === "submitting" || card.status === "submitted") return;
        // A8: same retry path as approvals; questions used to force
        // answerable=false on failure, which made the card unrecoverable.
        if (!isPendingRespondable(card)) {
          get().showToast("该问题已不可回答（请刷新）", "warn");
          return;
        }
        patchPending(pendingId, (current) => applyRespondStarted(current));
        try {
          const result = await deps.client.answerQuestion(pendingId, answers);
          patchPending(pendingId, (current) => ({
            ...applyRespondResult(current, result, now()),
            answeredSummary: summarizeQuestionAnswers(answers),
          }));
        } catch (error) {
          const code = errorCodeOf(error);
          const settled = code !== undefined && SETTLE_TO_VALID.has(code);
          patchPending(pendingId, (current) => ({
            ...current,
            status: settled ? "invalid" : "failed",
            // A transient failure must not strip `answerable`: the host still
            // lists the question, so the user has to be able to retry it (A8).
            answerable: settled ? false : current.answerable,
            statusDetail: `${settled ? "未能提交" : "提交失败（可重试）"}：${redactSensitive(describeError(error))}`,
            updatedAt: now(),
          }));
          get().showToast(`回答提交失败：${describeError(error)}`, "error");
        }
      },

      async checkForUpdate() {
        const current = get().updateStatus;
        if (disposed || updateOperation || current.kind === "checking" || current.kind === "downloading"
          || current.kind === "verifying" || current.kind === "ready-to-install") return current;
        updateRevision += 1;
        const bridge = deps.update;
        const verify = deps.verifyUpdateSignature;
        if (bridge === undefined || verify === undefined) {
          const status: UpdateStatus = { kind: "failed", message: "此版本不支持在线更新" };
          set({ updateStatus: status });
          return status;
        }
        const host = get().hosts.find((row) => row.binding.hostId === get().currentHostId)?.binding;
        if (host === undefined || !hostHasGateway(host) || host.gatewayUrl === undefined || host.gatewayPin === undefined) {
          // No pinned origin means no trustworthy source for a manifest. Refusing
          // is the correct behaviour: an update must never come from an unpinned host.
          const status: UpdateStatus = { kind: "failed", message: "当前电脑未配置网关，无法检查更新" };
          set({ updateStatus: status });
          return status;
        }
        set({ updateStatus: { kind: "checking" } });
        try {
          const build = get().appBuild ?? (await bridge.getBuildInfo());
          if (!disposed) set({ appBuild: build });
          const url = artifactUrl(host.gatewayUrl, "/v1/updates/apk/manifest");
          const response = await bridge.requestManifest(url, host.gatewayPin);
          if (response.status === 404) {
            // Nothing published yet is a normal state, not an error.
            const status: UpdateStatus = { kind: "up-to-date", versionName: build.versionName };
            set({ updateStatus: status });
            return status;
          }
          if (response.status !== 200 || response.json === undefined) {
            const status: UpdateStatus = { kind: "failed", message: `检查更新失败（HTTP ${String(response.status)}）` };
            set({ updateStatus: status });
            return status;
          }
          const manifest = response.json as SignedApkUpdateManifest;
          // Verify BEFORE reading any field from the manifest. The public key is
          // the one compiled into this build, never one supplied by the server.
          const verification = await verifyApkUpdate(
            decodeBase64Url(UPDATE_SIGNING_PUBLIC_KEY),
            manifest,
            { currentVersionCode: build.versionCode },
            (publicKeyRaw, message, signature) =>
              verify(b64urlEncode(publicKeyRaw), new TextDecoder().decode(message), b64urlEncode(signature)),
          );
          const status = decideUpdate(verification, verification.ok ? manifest : null, build);
          if (!disposed) set({ updateStatus: status });
          return status;
        } catch (error) {
          const status: UpdateStatus = { kind: "failed", message: `检查更新失败：${describeError(error)}` };
          set({ updateStatus: status });
          return status;
        }
      },

      async downloadAndInstallUpdate(options) {
        const current = get().updateStatus;
        if (disposed || updateOperation || current.kind === "checking" || current.kind === "downloading" || current.kind === "verifying"
          || (current.kind === "ready-to-install" && current.installing)) return current;
        if (downloadedUpdate !== null && !options?.redownload) return get().installDownloadedUpdate();
        const bridge = deps.update;
        const verify = deps.verifyUpdateSignature;
        if (bridge === undefined || verify === undefined) {
          const status: UpdateStatus = { kind: "failed", message: "此版本不支持在线更新" };
          set({ updateStatus: status });
          return status;
        }
        const host = get().hosts.find((row) => row.binding.hostId === get().currentHostId)?.binding;
        if (host === undefined || host.gatewayUrl === undefined || host.gatewayPin === undefined) {
          const status: UpdateStatus = downloadedUpdate !== null
            ? { kind: "ready-to-install", versionName: downloadedUpdate.versionName, message: "当前未配置网关，仍可安装已下载版本" }
            : { kind: "failed", message: "当前电脑未配置网关，无法下载更新", retry: "download" };
          set({ updateStatus: status });
          return status;
        }
        updateOperation = true;
        updateRevision += 1;
        expectedDownload = null;
        set({ updateStatus: { kind: "downloading", receivedBytes: 0, totalBytes: 0 } });
        try {
          const build = get().appBuild ?? (await bridge.getBuildInfo());
          // Fetch and VERIFY the manifest in the same breath as downloading it:
          // the digest we check the bytes against must come from a manifest that
          // was authenticated now, not from a status object left in state.
          const response = await bridge.requestManifest(
            artifactUrl(host.gatewayUrl, "/v1/updates/apk/manifest"),
            host.gatewayPin,
          );
          if (response.status !== 200 || response.json === undefined) {
            throw new Error(`获取更新信息失败（HTTP ${String(response.status)}）`);
          }
          const manifest = response.json as SignedApkUpdateManifest;
          const verification = await verifyApkUpdate(
            decodeBase64Url(UPDATE_SIGNING_PUBLIC_KEY),
            manifest,
            { currentVersionCode: build.versionCode },
            (publicKeyRaw, message, signature) =>
              verify(b64urlEncode(publicKeyRaw), new TextDecoder().decode(message), b64urlEncode(signature)),
          );
          if (!verification.ok) {
            const status: UpdateStatus = downloadedUpdate !== null
              ? { kind: "ready-to-install", versionName: downloadedUpdate.versionName, message: `无法获取新安装包，仍可安装已下载版本：${describeUpdateRefusal(verification.reason)}` }
              : { kind: "failed", message: describeUpdateRefusal(verification.reason) };
            set({ updateStatus: status });
            return status;
          }
          if (disposed) return get().updateStatus;
          downloadingVersionName = manifest.versionName;
          if (options?.redownload) {
            await bridge.clearDownloads();
            lastUpdateEventSequence = -1;
            downloadedUpdate = null;
          }
          expectedDownload = {
            url: artifactUrl(host.gatewayUrl, manifest.fileUrl),
            expectedSpkiB64: host.gatewayPin,
            expectedSha256: manifest.sha256,
            expectedSizeBytes: manifest.sizeBytes,
            fileName: artifactFileName(manifest.fileUrl),
          };
          set({ updateStatus: { kind: "downloading", receivedBytes: 0, totalBytes: manifest.sizeBytes } });
          const download = await bridge.downloadApk(expectedDownload);
          if (!downloadMatchesManifest(download, manifest)) {
            downloadedUpdate = null;
            // Defence in depth: the native layer already checked, but a regression
            // there must not become an installed file.
            throw new Error("下载文件与更新信息不一致");
          }
          downloadedUpdate = { apk: download, versionName: manifest.versionName };
          const ready: UpdateStatus = { kind: "ready-to-install", versionName: manifest.versionName };
          if (!disposed) set({ updateStatus: ready });
          // Background completion is announced by Android; launch UI only while active.
          updateOperation = false;
          if (!disposed && appForeground) return await get().installDownloadedUpdate();
          return ready;
        } catch (error) {
          // A requested fresh download may fail before clearing the old good file.
          const currentFailure = get().updateStatus;
          const code = errorCodeOf(error);
          const failureMessage = currentFailure.kind === "failed" ? currentFailure.message
            : code?.startsWith("ERR_") ? describeDownloadFailure(code) : `下载安装包失败：${describeError(error)}`;
          const status: UpdateStatus = downloadedUpdate !== null
            ? { kind: "ready-to-install", versionName: downloadedUpdate.versionName, message: `重新下载失败，仍可安装已下载版本：${describeError(error)}` }
            : { kind: "failed", message: failureMessage, retry: "download" };
          if (!disposed) set({ updateStatus: status });
          return status;
        } finally {
          updateOperation = false;
        }
      },

      async installDownloadedUpdate() {
        const current = get().updateStatus;
        if (disposed || updateOperation || (current.kind === "ready-to-install" && current.installing)) return current;
        const cached = downloadedUpdate;
        if (cached === null || deps.update === undefined) {
          const status: UpdateStatus = { kind: "failed", message: "安装包不可用，请重新下载", retry: "download" };
          set({ updateStatus: status });
          return status;
        }
        set({ updateStatus: { kind: "ready-to-install", versionName: cached.versionName, installing: true } });
        try {
          await deps.update.installApk(cached.apk.path);
          const ready: UpdateStatus = { kind: "ready-to-install", versionName: cached.versionName };
          if (!disposed) set({ updateStatus: ready });
          return ready;
        } catch (error) {
          const code = errorCodeOf(error);
          if (downloadedUpdate === null || code === "ERR_UPDATE_BAD_PATH" || code === "ERR_UPDATE_DIGEST_MISMATCH" || code === "ERR_UPDATE_SIZE_MISMATCH") {
            downloadedUpdate = null;
            const failed: UpdateStatus = { kind: "failed", message: "安装包已失效，请重新下载", retry: "download" };
            if (!disposed) set({ updateStatus: failed });
            return failed;
          }
          const permission = code === "ERR_UPDATE_INSTALL_PERMISSION";
          const ready: UpdateStatus = {
            kind: "ready-to-install", versionName: cached.versionName,
            message: permission ? "请允许安装此来源的应用，然后返回点击「立即安装」"
              : `未能打开安装器，可再次安装或重新下载：${describeError(error)}`,
          };
          if (!disposed) set({ updateStatus: ready });
          return ready;
        }
      },

      async openPendingSession(pendingId) {
        const card = get().pending[pendingId];
        if (card === undefined) return;
        if (get().activeSessionId !== card.sessionId) {
          const title = knownSession(card.sessionId)?.title;
          await get().openSession(card.sessionId, title);
        } else if (get().routes[get().routes.length - 1]?.name !== "chat") {
          // Same session already subscribed (e.g. opened before, then backed
          // out to the pending centre): push its chat page back on top.
          get().navigate({ name: "chat", sessionId: card.sessionId, ...(card.sessionTitle === undefined ? {} : { title: card.sessionTitle }) });
        }
      },

      setForeground(foreground) {
        appForeground = foreground;
        deps.client.setForeground(foreground);
        deps.notifications?.setForeground(foreground);
        deps.diagnostics?.record({ category: "lifecycle", code: foreground ? "start" : "stop", stage: foreground ? "foreground" : "background" });
        if (foreground) {
          void restoreUpdateDownload();
          void get().refreshGatewayPresence();
          void refreshNotificationHosts();
          const hostId = get().currentHostId;
          const suspended = hostId !== null && (suspendedHosts.has(hostId) || get().notifications.hosts.some((host) => host.hostId === hostId && host.suspended));
          // retryNow preserves the client's explicit stop flag; connectHost would reset it.
          if (!suspended) deps.client.retryNow();
          void drainNotificationNavigation();
        }
      },

      retryNow() {
        const hostId = get().currentHostId;
        if (hostId === null) return;
        suspendedHosts.delete(hostId);
        void (async () => {
          if (!await startNotifications()) {
            get().showToast("无法读取消息与连接设置，暂未连接电脑，请重试", "warn");
            return;
          }
          notificationNavigationReady = true;
          try { await deps.notifications?.resumeHost(hostId); }
          catch (error) {
            notificationFailure(error);
            get().showToast("无法恢复这台电脑的连接设置，请重试", "warn");
            return;
          }
          if (disposed || get().currentHostId !== hostId) return;
          if (get().phase.kind === "offline") await get().connectCurrentHost();
          else {
            deps.client.retryNow();
            get().showToast("正在立即重试连接…", "info");
          }
        })();
      },

      async disconnect() {
        const hostId = get().currentHostId;
        if (hostId !== null) {
          suspendedHosts.add(hostId);
          notificationTarget = null;
          try { await deps.notifications?.suspendHost(hostId); }
          catch (error) { notificationFailure(error); }
          updateNotificationSnapshot();
        }
        detachReducer();
        set({
          activeSessionId: null,
          activeSessionTitle: undefined,
          chat: null,
          chatSubId: null,
          pairing: { phase: "idle" },
        });
        await deps.client.disconnect({ reason: "user", stopReconnect: true }).catch(() => undefined);
        refreshAttachmentSurface();
        get().showToast("已断开连接，自动重连已停止", "info");
      },

      async runSelfCheck(options) {
        if (get().selfCheck.running) return;
        const startedAt = now();
        const steps: SelfTestStep[] = [];
        const includeSend = options?.includeSend ?? false;
        const add = (step: SelfTestStep): void => {
          steps.push(step);
          set({ selfCheck: { running: true, results: [...steps], startedAt } });
          const detail = step.detail === undefined ? "" : ` :: ${step.detail}`;
          // Keep this prefix stable: the Android acceptance flow greps
          // `adb logcat` for `[selftest]`.
          console.log(`[selftest] ${step.status.toUpperCase()} ${step.id} ${step.label}${detail}`);
        };
        const finish = (error?: string): void => {
          const summary = summarizeSelfTest(steps);
          set({
            selfCheck: {
              running: false,
              results: [...steps],
              startedAt,
              finishedAt: now(),
              ok: error === undefined ? summary.ok : false,
              ...(error === undefined ? {} : { error }),
            },
          });
          console.log(
            `[selftest] SUMMARY ok=${String(summary.ok)} pass=${String(summary.passed)} fail=${String(summary.failed)} skip=${String(summary.skipped)}${error === undefined ? "" : ` error=${error}`}`,
          );
        };
        set({ selfCheck: { running: true, results: [], startedAt } });

        // 1. Binding / pairing info present.
        let binding: HostBinding | null = deps.client.currentHost;
        if (binding === null) {
          const currentId = get().currentHostId ?? (await deps.hostStore.getCurrentHostId().catch(() => null));
          binding = currentId === null ? null : await deps.hostStore.get(currentId).catch(() => null);
        }
        if (binding === null) {
          add({ id: "binding", label: "本机存在电脑配对信息", status: "fail", detail: "没有已配对的电脑" });
          finish("缺少配对信息，无法继续");
          return;
        }
        add({
          id: "binding",
          label: "本机存在电脑配对信息",
          status: "pass",
          detail: `${binding.hostName} / ${binding.hostId}`,
        });

        // 2. Connect (or verify the current ready socket).
        try {
          const phaseBeforeConnect: ConnectionPhase = deps.client.phase;
          if (phaseBeforeConnect.kind === "ready") {
            add({
              id: "connect",
              label: "已建立并认证连接",
              status: "pass",
              detail: `phase=ready generation=${phaseBeforeConnect.generation}`,
            });
          } else {
            await deps.client.connectHost(binding);
            const phaseAfterConnect: ConnectionPhase = deps.client.phase;
            add({
              id: "connect",
              label: "已建立并认证连接",
              status: phaseAfterConnect.kind === "ready" ? "pass" : "fail",
              detail: `phase=${phaseAfterConnect.kind}`,
            });
          }
        } catch (error) {
          add({ id: "connect", label: "已建立并认证连接", status: "fail", detail: describeError(error) });
          finish("连接失败，后续步骤未执行");
          return;
        }

        // 3. session/list.
        let sessions: SessionSummary[] = [];
        try {
          sessions = await deps.client.refreshSessions();
          add({ id: "session-list", label: "session/list 返回会话列表", status: "pass", detail: `${sessions.length} 个会话` });
        } catch (error) {
          add({ id: "session-list", label: "session/list 返回会话列表", status: "fail", detail: describeError(error) });
        }

        // 4. Open a session and load its snapshot.
        let openedSessionId: string | null = null;
        let openedTemporarily = false;
        try {
          const target = get().activeSessionId ?? sessions[0]?.sessionId;
          if (target === undefined) {
            add({ id: "open-session", label: "打开会话并取得快照", status: "skip", detail: "没有可打开的会话" });
          } else {
            openedTemporarily = get().activeSessionId === null;
            const opened = await deps.client.openSession(target);
            openedSessionId = target;
            add({
              id: "open-session",
              label: "打开会话并取得快照",
              status: "pass",
              detail: `sessionId=${redactSensitive(target)} cursor=${String(opened.snapshot.cursor)} records=${String(opened.snapshot.records.length)}`,
            });
          }
        } catch (error) {
          add({ id: "open-session", label: "打开会话并取得快照", status: "fail", detail: describeError(error) });
        } finally {
          if (openedTemporarily && openedSessionId !== null) {
            await deps.client.closeSession(openedSessionId).catch(() => undefined);
          }
        }

        // 5. pending/list.
        try {
          const pending = await deps.client.refreshPending();
          add({
            id: "pending-list",
            label: "pending/list 可读取待处理项",
            status: "pass",
            detail: `revision=${String(pending.revision)} items=${String(pending.items.length)}`,
          });
        } catch (error) {
          add({ id: "pending-list", label: "pending/list 可读取待处理项", status: "fail", detail: describeError(error) });
        }

        // 6. Optional send probe (explicitly requested by the user).
        if (includeSend) {
          if (openedSessionId === null) {
            add({ id: "send", label: "发送测试消息（可选）", status: "skip", detail: "没有可用会话，未发送" });
          } else {
            try {
              const requestId = makeRequestId();
              const result = await deps.client.sendMessage(
                openedSessionId,
                `DSH Mobile 连接自检 ${new Date(startedAt).toISOString()}`,
                "queue",
                requestId,
              );
              add({
                id: "send",
                label: "发送测试消息（可选）",
                status: result.accepted ? "pass" : "fail",
                detail: `accepted=${String(result.accepted)} requestId=${requestId}`,
              });
            } catch (error) {
              add({ id: "send", label: "发送测试消息（可选）", status: "fail", detail: describeError(error) });
            }
          }
        }

        // 7. Optional bootstrap-provided advanced self test (R1-R7).
        // A7: the bootstrap suite is the `basic` acceptance run: it creates a
        // real session, sends a real prompt to the model and, in its finally
        // block, disconnects with stopReconnect:true. It must therefore only
        // run when the user explicitly enabled the send probe; otherwise the
        // "no test message" choice would still create + send + disconnect.
        if (deps.runSelfTest !== undefined && !includeSend) {
          add({
            id: "bootstrap:skipped",
            label: "bootstrap 高级自检（需要开启“包含测试消息发送”）",
            status: "skip",
            detail: "高级自检会新建会话并真实发送一条消息，关闭发送时不执行，连接保持不断开",
          });
        } else if (deps.runSelfTest !== undefined) {
          try {
            const rows = await deps.runSelfTest();
            for (const row of rows) {
              add({
                id: `bootstrap:${row.id}`,
                label: `bootstrap 自检 ${row.id}`,
                status: row.status === "PASS" ? "pass" : row.status === "FAIL" ? "fail" : "skip",
                detail: row.detail,
              });
            }
          } catch (error) {
            add({ id: "bootstrap:self-test", label: "bootstrap 高级自检", status: "fail", detail: describeError(error) });
          }
        }

        finish();
      },

      async runSelftestSuite(options) {
        if (get().selfCheck.running) return;
        const startedAt = now();
        const steps: SelfTestStep[] = [];
        const addRow = (row: RunSelfTestRow): void => {
          steps.push({
            id: row.id,
            label: row.id,
            status: row.status === "PASS" ? "pass" : row.status === "FAIL" ? "fail" : "skip",
            detail: row.detail,
          });
          // Stable format for `adb logcat` acceptance: [selftest] <id> <STATUS> <detail>
          console.log(`[selftest] ${row.id} ${row.status} ${row.detail}`);
          set({ selfCheck: { running: true, results: [...steps], startedAt } });
        };
        set({ selfCheck: { running: true, results: [], startedAt } });
        get().navigate({ name: "settings" });
        if (deps.runSelfTest === undefined) {
          addRow({
            id: "bootstrap:self-test",
            status: "SKIP",
            detail: "bootstrap 未注入 runSelfTest（深链自检不可用）",
          });
        } else {
          try {
            const rows = await deps.runSelfTest(options);
            for (const row of rows) addRow(row);
          } catch (error) {
            addRow({ id: "bootstrap:self-test", status: "FAIL", detail: describeError(error) });
          }
        }
        const failed = steps.some((step) => step.status === "fail");
        set({
          selfCheck: {
            running: false,
            results: [...steps],
            startedAt,
            finishedAt: now(),
            ok: !failed && steps.length > 0,
          },
        });
        console.log(`[selftest] SUMMARY-SUITE ok=${String(!failed)} steps=${String(steps.length)}`);
      },
    };
  });

  return store;
}

// ---------------------------------------------------------------------------
// Selectors (plain functions; screens derive memoised views from raw slices)
// ---------------------------------------------------------------------------

export function selectCurrentHostRow(state: AppStore): HostRow | undefined {
  if (state.currentHostId === null) return undefined;
  return state.hosts.find((row) => row.binding.hostId === state.currentHostId);
}

export function selectActiveSessionPending(state: AppStore): PendingCard[] {
  if (state.activeSessionId === null) return [];
  return sessionPendingCards(state.pending, state.activeSessionId);
}

export function selectPendingCards(state: AppStore): PendingCard[] {
  return sortPendingCards(Object.values(state.pending));
}

export function selectPendingBadgeCount(state: AppStore): number {
  return activePendingCount(Object.values(state.pending));
}

export function selectUnreadableSessionsError(state: AppStore): string | undefined {
  return state.sessionsError;
}

/** Utility used by the Chat screen composer (trim + max length guard). */
export function prepareOutgoingText(text: string): { ok: true; text: string } | { ok: false; reason: string } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: false, reason: "消息不能为空" };
  // 256 KiB phone->bridge frame limit (protocol §2.4); keep a safe UI margin.
  if (trimmed.length > 60_000) return { ok: false, reason: `消息过长（${String(trimmed.length)} 字符），请拆分发送` };
  return { ok: true, text: clampText(trimmed, 60_000) };
}

/** Re-exported pure helpers used by screens (single import point). */
export {
  activePendingCount,
  allQuestionsAnswerable,
  buildQuestionAnswers,
  formatOutcome,
  isPendingActive,
  isPendingRespondable,
  isPendingRetryable,
  pendingStatusLabel,
  pendingStatusTone,
  sortPendingCards,
};

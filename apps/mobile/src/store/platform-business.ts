import { sha256 } from "@noble/hashes/sha2.js";
import {
  BridgeError,
  b64urlEncode,
  base64Decode,
  base64Encode,
  CAP_ATTACHMENT,
  CAP_DEV_PREVIEW,
  CAP_FORGE_REVIEW,
  CAP_TERMINAL,
  isTerminalEventType,
  parseTerminalAttachValue,
  parseTerminalCreateValue,
  parseTerminalEnvironmentValue,
  parseTerminalEventFrame,
  parseTerminalHandBackValue,
  parseTerminalListValue,
  parseTerminalShellsValue,
  CAP_NAS,
  CAP_NOTIFICATION_PENDING,
  CAP_PENDING_INTERACTION_KEY,
  CAP_PLATFORM_SESSION_ACCESS,
  CAP_SESSION_QUEUE,
  CAP_SESSION_ATTACHMENT,
  CAP_SESSION_REFERENCES,
  CAP_SESSION_TURN_DIFF,
  CAP_WORKSPACE_GIT_DIFF,
  CAP_WORKSPACE_LIST,
  CAP_WORKSPACE_TREE,
  DEFAULT_LIMITS,
  SCHEDULE_MAX_PROMPT_BYTES,
  SESSION_ATTACHMENT_LIMITS,
  SESSION_REFERENCE_LIMITS,
  checkPlatformTime,
  decodeScheduleHistoryValue,
  decodeScheduleValue,
  isDurableAttachmentId,
  isPlatformShareTargetList,
  isSessionActivitySendArgs,
  isSessionActivitySendValue,
  isSessionTeamUpdateArgs,
  isSessionTeamValue,
  isSessionTimelineUpdateArgs,
  isSessionTimelineValue,
  parseDevPreviewCloseValue,
  parseDevPreviewOpenValue,
  parseDevPreviewPortsValue,
  parseDevPreviewRenewValue,
  parseForgeDetailValue,
  parseForgeDiffFilesValue,
  parseForgeDiffPatchValue,
  parseForgeListValue,
  parseForgeSessionBindingsValue,
  parseForgeSessionLinkValue,
  parseForgeSessionUnlinkValue,
  parseNotificationEventFrame,
  parsePendingNotificationFrame,
  parseNotificationSubscribeArgs,
  parseScheduleUpdateArgs,
  parseSessionAccessRevokedFrame,
  parseSessionAccessView,
  parseSessionAttachmentValue,
  parseTurnDiffPatch,
  parseTurnDiffSummary,
  parseWorkspaceFileReadValue,
  parseWorkspaceGitDiffSummary,
  parseWorkspaceTreeValue,
  pushEventIdentityBytes,
  toHex,
  utf8,
  type AccountContextV2,
  type ArchivedFilter,
  type CommandExecuteValue,
  type ControlCatalog,
  type ControlOption,
  type ImageMediaType,
  type ModelSelection,
  type SessionControlSettings,
  type DeliverableTarget,
  type DevPreviewCloseValue,
  type DevPreviewOpenValue,
  type DevPreviewPortsValue,
  type ForgeChangeRequestDetail,
  type ForgeDiffFilesValue,
  type ForgeDiffPatchValue,
  type ForgeListArgs,
  type ForgeListValue,
  type ForgeSessionBindingsValue,
  type ForgeSessionLinkValue,
  type ForgeSessionUnlinkValue,
  type DevPreviewRenewValue,
  type FileListItem,
  type FileResourceStatValue,
  type HostNotificationEvent,
  type MethodArgsMap,
  type NotificationCursor,
  type PendingItem,
  type PendingNotificationEvent,
  type PushResolveResponse,
  type QuestionItem,
  type RespondValue,
  type AssistantInnerFrame,
  type QueueItemAction,
  type SendContentPart,
  type SessionAccessView,
  type SessionAttachmentValue,
  type SessionReferenceCandidate,
  type SessionReferenceCandidatesResult,
  type UploadedAttachment,
  type HostCommandSummary,
  type HostSkillSummary,
  type SessionActivityValue,
  type SessionActivityHistoryValue,
  type SessionActivitySendValue,
  type SessionTeamValue,
  type SessionTimelineValue,
  type TimelineAction,
  type SessionGoalAction,
  type PluginInteractionView,
  type PluginInteractionsInvokeValue,
  type ScheduleCatalogEntry,
  type ScheduleHistoryValue,
  type ScheduleTimingChange,
  type SessionGoalValue,
  type SessionJob,
  type SessionJobChunk,
  type SessionJobOutputValue,
  type SessionPage,
  type SessionRecord,
  type TurnDiffPatch,
  type WorkspaceFileReadValue,
  type WorkspaceGitDiffSummary,
  type WorkspaceTreeValue,
} from "@dsh-mobile/protocol";
import { runAttachmentUpload } from "../attachments/upload.ts";
import { buildSendContent, type AttachmentUploadState, type DraftAttachment } from "../attachments/types.ts";
import { DEFAULT_ATTACHMENT_LIMITS, makeAttachmentLocalId } from "../attachments/limits.ts";
import { NewSessionDrafts, type NewSessionDraft, type NewSessionDraftPending, type NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import { composerPrompt, draftKey, isDraftSkillName, type PersistedDraft, type PersistedDraftAttachment } from "../chat/draft.ts";
import { existingDraftStorage } from "../chat/existing-draft-storage.ts";
import { prepareSessionResume } from "../protocol/session-resume.ts";
import { SessionWindows } from "./platform-business/session-windows.ts";
import { chatTurnActive, createChatReducer } from "../chat/index.ts";
import { latestTurnRunning } from "../chat/transcript.ts";
import type { QueuedMessageView } from "../chat/queue.ts";
import { hostOverview, overviewProgress, overviewSessions, timelineProgress } from "./host-home-tasks.ts";
import { encodeReadingPosition, parseReadingPosition, readingPositionKey } from "../chat/reading-position.ts";
import type { ChatEventMeta, ChatReducer, ChatViewState } from "../contracts/chat.ts";
import type { PlatformNotificationDestination } from "../contracts/notifications.ts";
import { platformElapsedMs, platformExceptionCode, platformMonotonicNow } from "../contracts/platform-diagnostics.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import { businessRecord, PlatformBusinessRpcError, type PlatformBusinessRpcView } from "../protocol/platform-client.ts";
import { createPlatformNasClient, type PlatformNasStatus } from "../protocol/platform-nas.ts";
import { PlatformConnections, type PlatformConnection, type PlatformConnectionSubject } from "../transport/platform-connections.ts";
import { PlatformHostConnector } from "./platform-business/host-connector.ts";
import { canCheckPendingOperation, pendingOperationResult } from "./pending-operations.ts";
import { WorkspaceManagement } from "./workspace-management.ts";
import { createForgeReviewController, type ForgeReviewController } from "./forge-review.ts";
import type { TerminalTransport } from "./terminal.ts";
import type { TerminalEventFrame } from "@dsh-mobile/protocol";
import { applyArchivedFilter, applyArchivedSet } from "../ui/codex/session-organization.ts";
import { hostAccessDenied, type ComputerAccessCheck } from "./platform-computers.ts";
import { createPlatformScope, platformFenceMatches, platformScopeKey, platformScopeMatches, type PlatformRuntimeFence, type PlatformScope } from "./platform-scope.ts";
import { validateQuestionAnswers } from "./logic.ts";
import {
  loadDeliverableFiles,
  previewDeliverableText,
  readDeliverableFile,
  readDeliverablePreviewResources,
  verifyDeliverableVersion,
  type DeliverableHostContext,
} from "./platform-business/files.ts";
import {
  isAssistantInner,
  isSessionRecord,
  isValidPermissionId,
  isValidPresetId,
  parseActivity,
  parseActivityHistory,
  parseControlCatalog,
  parseGoal,
  parseJobOutput,
  parseNamedRows,
  parsePending,
  parsePluginInvoke,
  parsePluginViews,
  parseSchedules,
  parseSessionControl,
  projectionEnvelope,
  queueAction,
  scheduleCas,
  sendContent,
  sessionSummary,
} from "./platform-business/parsers.ts";
import {
  CHAT_PUBLISH_DELAY_MS,
  SESSION_ATTACHMENT_CACHE_MAX_BYTES,
  SESSION_ATTACHMENT_CACHE_MAX_ENTRIES,
  badFrame,
  canMessageAgent,
  denied,
  emptySelection,
  emptyState,
  isNonAnswerableSettlement,
  lostSession,
  pendingKey,
  unavailable,
  visiblePlatformSessions,
  type ActiveSessionState as Active,
  type ConnectionNotifications,
  type PendingReminderClosedMeta,
  type PendingSettlementRecord,
  type PendingSettlementStatus,
  type PlatformBindingSubject,
  type PlatformBusinessConnectResult,
  type PlatformBusinessOptions as Options,
  type PlatformBusinessSession,
  type PlatformBusinessState,
  type PlatformHostOverview,
  type PlatformHostOverviewPendingItem,
  type PlatformHostOverviewRunningItem,
  type PlatformWorkspace,
  type SessionAttachmentData,
  type VerifiedPlatformBinding,
} from "./platform-business/types.ts";
import type { ViewerResource } from "../preview/viewer/model.ts";

export { isNonAnswerableSettlement, pendingKey, visiblePlatformSessions };
export { activeHostOverview, summarizeOverviewPending } from "./host-home-tasks.ts";
export type {
  PendingReminderClosedMeta,
  PendingSettlementRecord,
  PendingSettlementStatus,
  PlatformBindingSubject,
  PlatformBusinessConnectResult,
  PlatformBusinessSession,
  PlatformBusinessState,
  PlatformHostOverview,
  PlatformHostOverviewPendingItem,
  PlatformHostOverviewRunningItem,
  SessionAttachmentData,
  VerifiedPlatformBinding,
};

export type PlatformNotificationKind = "approval" | "question" | "turn-result";

export interface PlatformNotificationPresentationInput {
  hostId: string;
  sessionId: string;
  kind: PlatformNotificationKind;
  pendingId?: string;
}

export interface PlatformNotificationPresentation {
  suppressSystemAlert?: boolean;
  title?: string;
  body?: string;
  conceal?: boolean;
}

export interface PlatformNotificationSignalEvent {
  action: "signal" | "revoke";
  eventId: string;
  hostId: string;
  sessionId: string;
  kind: PlatformNotificationKind;
  pendingId?: string;
  occurredAt: number;
  expiresAt?: number;
}

export interface PlatformBusinessOptions extends Options {
  resolveNotificationPresentation?: (
    input: PlatformNotificationPresentationInput,
  ) => PlatformNotificationPresentation | null;
  onNotificationSignal?: (event: PlatformNotificationSignalEvent) => void;
}

type PendingOpen = { pendingSettled?: true; pendingStatus?: "expired" | "unavailable" | "readonly" | "unknown" };
type PendingTarget = Pick<PendingItem, "kind" | "pendingId" | "interactionKey">;
type OverviewRequest = { hostId: string; registrationId: string; signal: AbortSignal; expectedBindingId?: string; policyRevision?: number };

export type PlatformNotificationOpenOutcome =
  | ({ status: "opened"; active: PlatformBusinessState["active"] } & PendingOpen)
  | { status: "session-deleted"; active: PlatformBusinessState["active"] }
  | { status: "offline" }
  | { status: "denied" }
  | { status: "expired" };

/** Only the Team step after a confirmed create can offer first-message recovery. */
export class NewSessionTeamError extends PlatformBusinessRpcError {}

/** Platform view state belongs to one accepted authority and is discarded on retirement. */
export class PlatformBusinessStore {
  private state = emptyState;
  private active: Active | null = null;
  private attempt: AbortController | null = null;
  private attemptHostId: string | null = null;
  private readonly overviewControllers = new Set<AbortController>();
  private readonly retirementListeners = new Set<(hostId: string, sessionId: string) => void>();
  private listeners = new Set<() => void>();
  private listGeneration = 0;
  private historyGeneration = 0;
  private goalReadGeneration = 0;
  private timelineReadGeneration = 0;
  private teamReadGeneration = 0;
  private activityReadGeneration = 0;
  private currentFile: AbortController | null = null;
  private resourceAbort: AbortController | null = null;
  private readonly connectionNotifications = new WeakMap<PlatformConnection, ConnectionNotifications>();
  private readonly retiredSessions = new WeakMap<PlatformConnection, Set<string>>();
  private readonly notificationCheckpoints = new Map<string, NotificationCursor>();
  // Keep decision locks across a temporary disconnect. Only a fresh authorized list may restore them.
  private readonly pendingChecks = new Map<string, {
    subject: PlatformConnectionSubject;
    receipts: PlatformBusinessState["pendingSettlements"];
  }>();
  private readonly connections: PlatformConnections<Exclude<PlatformBusinessConnectResult, { ok: true }>>;
  private readonly connector: PlatformHostConnector;
  private chatReducer: ChatReducer | null = null;
  private readonly sessionWindows = new SessionWindows();
  private readonly attachmentStops = new Map<string, AbortController>();
  private readonly sessionAttachmentCache = new Map<string, { scopeKey: string; sessionId: string; value: SessionAttachmentData }>();
  private readonly compactionAttempts = new Map<string, {
    subject: PlatformConnectionSubject;
    operationId: string;
    afterSeq: number | null;
    status: "working" | "unknown";
  }>();
  private stopChat: (() => void) | null = null;
  private chatTimer: ReturnType<typeof setTimeout> | null = null;
  private chatQueued: ChatViewState | null = null;
  private chatImmediate = false;

  private readonly options: PlatformBusinessOptions;
  readonly defaultNetwork: PlatformBusinessOptions["defaultNetwork"];
  readonly workspaceManagement: WorkspaceManagement;
  readonly forgeReview: ForgeReviewController;
  private readonly terminalEventListeners = new Set<(frame: TerminalEventFrame) => void>();
  private readonly terminalDisconnectListeners = new Set<(reason: string) => void>();
  private readonly newSessionDrafts: NewSessionDrafts;
  private readonly deniedDraftHosts = new Map<string, string>();

  constructor(options: PlatformBusinessOptions) {
    this.options = options;
    this.defaultNetwork = options.defaultNetwork;
    this.connector = new PlatformHostConnector(options);
    this.connections = new PlatformConnections<Exclude<PlatformBusinessConnectResult, { ok: true }>>({
      open: (subject, controller, isCurrent, callbacks) => this.connector.openHost(subject, controller, isCurrent, callbacks),
      current: subject => this.connector.currentSubject(subject),
      cancelled: () => ({ ok: false, error: "connection-unavailable", stage: "ws", code: "stale-generation" }),
      bootId: () => options.account.currentGeneration().bootId,
      now: () => options.account.sampleTrustedTime().now,
      onForegroundProbe: (subject, outcome, durationMs) => {
        if (this.connector.currentSubject(subject)) options.account.recordConnectionDiagnostic({ path: "mobile/v3 foreground probe", outcome, durationMs },
          options.account.currentGeneration());
      },
      onFrame: (connection, frame) => this.receiveConnectionNotification(connection, frame),
      onClosed: (connection, reason) => {
        void options.notifications?.unbindScope(connection.identity, connection.identity).catch(() => {});
        if (reason !== "released" && this.connector.currentSubject(connection.subject)) {
          options.account.recordConnectionDiagnostic({ path: "mobile/v3 close", durationMs: 0, reason }, options.account.currentGeneration());
        }
      },
    });
    this.newSessionDrafts = new NewSessionDrafts(options.newSessionSettings ?? options.settings);
    this.workspaceManagement = new WorkspaceManagement({
      active: () => this.active, snapshot: this.getSnapshot, operations: options.workspaceOperations,
      operationId: () => this.operationId(), now: () => options.account.sampleTrustedTime().now,
      refresh: () => this.listSessions(), select: id => this.selectWorkspace(id), recent: options.recent,
    });
    this.forgeReview = createForgeReviewController(this);
  }

  readonly getSnapshot = (): PlatformBusinessState => this.state;
  readonly getTailnetProbe = () => this.active?.isCurrent() ? this.active.connection.probeTailnetPath : undefined;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  // An auxiliary host can lose access without changing the foreground session list.
  subscribeSessionRetirement(listener: (hostId: string, sessionId: string) => void) {
    this.retirementListeners.add(listener);
    return () => { this.retirementListeners.delete(listener); };
  }

  private publish(next: PlatformBusinessState): void {
    const previousUri = this.state.fileBytes?.tempFileUri;
    this.state = next;
    if (previousUri && previousUri !== next.fileBytes?.tempFileUri) {
      this.options.deleteDownloadFile?.(previousUri);
    }
    for (const listener of this.listeners) listener();
  }

  private releaseChat(): void {
    this.stopChat?.();
    this.stopChat = null;
    this.chatReducer = null;
    if (this.chatTimer !== null) {
      clearTimeout(this.chatTimer);
      this.chatTimer = null;
    }
    this.chatQueued = null;
  }

  private noteChat(state: ChatViewState): void {
    if (this.chatImmediate) {
      this.publishChat(state);
      return;
    }
    this.chatQueued = state;
    if (this.chatTimer !== null) return;
    this.chatTimer = setTimeout(() => {
      this.chatTimer = null;
      const queued = this.chatQueued;
      this.chatQueued = null;
      if (queued) this.publishChat(queued);
    }, CHAT_PUBLISH_DELAY_MS);
  }

  private publishChat(state: ChatViewState): void {
    if (this.chatReducer === null || this.state.sessionId !== state.sessionId) return;
    this.publish({ ...this.state, chat: state });
  }

  /** `immediate` publishes the snapshot/resync before the caller returns. Chunks stay coalesced. */
  private applyChat(run: (reducer: ChatReducer) => void, immediate: boolean): void {
    const reducer = this.chatReducer;
    if (reducer === null) return;
    if (!immediate) {
      run(reducer);
      return;
    }
    this.chatImmediate = true;
    try {
      run(reducer);
    } finally {
      this.chatImmediate = false;
      if (this.chatTimer !== null) {
        clearTimeout(this.chatTimer);
        this.chatTimer = null;
      }
      this.chatQueued = null;
    }
  }

  disconnect(): void {
    this.workspaceManagement.reset();
    this.options.stopDevPreviews?.();
    this.sessionWindows.clear();
    for (const controller of this.overviewControllers) controller.abort();
    this.overviewControllers.clear();
    for (const stop of this.attachmentStops.values()) stop.abort();
    this.attachmentStops.clear();
    this.sessionAttachmentCache.clear();
    this.releaseChat();
    this.resetFile();
    for (const listener of this.terminalDisconnectListeners) {
      try { listener("disconnected"); } catch { /* ignore */ }
    }
    const attempt = this.attempt;
    const active = this.active;
    this.attempt = null;
    this.attemptHostId = null;
    if (active !== null) {
      const { connection } = active;
      if (this.connector.currentSubject(connection.subject)) {
        const receipts = { ...this.pendingChecks.get(this.checkKey(connection))?.receipts };
        for (const [key, row] of Object.entries(this.state.pendingSettlements)) {
          if (!row.sessionId || row.status === "failed" || row.status === "revoked" || row.status === "expired") continue;
          receipts[key] = isInFlightSettlement(row.status) ? { ...row, status: "closed-unconfirmed",
            detail: "连接已中断，原操作结果待核实" } : row;
        }
        if (Object.keys(receipts).length) this.pendingChecks.set(this.checkKey(connection), { subject: connection.subject, receipts });
      }
      this.dropFollow(active);
      active.rpc.close();
    }
    this.active = null;
    attempt?.abort();
    if (active?.controller !== attempt) active?.controller.abort();
    if (this.state !== emptyState) this.publish(emptyState);
  }

  private revokeConnections(matches: (subject: PlatformConnectionSubject) => boolean): void {
    this.connector.invalidate(matches);
    for (const [key, attempt] of this.compactionAttempts) {
      if (matches(attempt.subject)) this.compactionAttempts.delete(key);
    }
    this.connections.invalidate(matches, connection => {
      this.notificationCheckpoints.delete(this.notificationKey(connection));
      void this.options.notifications?.retire(connection.identity).catch(() => {});
    });
    for (const [key, saved] of this.pendingChecks) if (matches(saved.subject)) this.pendingChecks.delete(key);
  }

  setForeground(foreground: boolean): void {
    this.workspaceManagement.setForeground(foreground);
    this.connections.setForeground(foreground);
  }

  networkRestored(): void {
    this.connections.networkRestored();
  }

  invalidateConnections(): void {
    this.connector.invalidate();
    this.compactionAttempts.clear();
    this.disconnect();
    this.connections.invalidate(() => true);
    this.notificationCheckpoints.clear();
    this.pendingChecks.clear();
  }

  async connect(input: { hostId: string; registrationId: string; displayName?: string; signal?: AbortSignal },
    expected?: { scope?: PlatformScope; expectedBindingId?: string; policyRevision?: number; isCurrent: () => boolean }): Promise<PlatformBusinessConnectResult> {
    this.disconnect();
    const { account } = this.options;
    const session = account.getAuthorizedSession();
    const subject = this.connector.subject(input.hostId, input.registrationId);
    if (!session || !subject) return { ok: false, error: "not-logged-in", recoverable: true };
    const controller = new AbortController();
    this.attempt = controller;
    this.attemptHostId = input.hostId;
    const cancel = () => controller.abort();
    input.signal?.addEventListener("abort", cancel, { once: true });
    if (input.signal?.aborted) cancel();
    const generation = account.currentGeneration();
    const stillCurrent = () => !controller.signal.aborted && this.connector.currentSubject(subject) && (expected?.isCurrent() ?? true)
      && platformGenerationMatches(generation, account.currentGeneration());
    const started = platformMonotonicNow();
    let scopeStarted: number | undefined;
    let attached = false;
    let failureCode: string | undefined;
    const fail = (code: string) => {
      failureCode = code;
      return { ok: false, error: "connection-unavailable", stage: "acceptScope", code } as const;
    };
    try {
      const hold = this.connections.acquire(subject, {
        onFrame: frame => { if (this.active?.controller === controller) this.receivePush(this.active, frame); },
        onClosed: () => { if (this.active?.controller === controller) this.disconnect(); },
      }, controller.signal);
      const result = await hold.ready;
      if (!result.ok) {
        if (stillCurrent()) this.retireDeniedHost({ ...input, session, failure: result });
        return result;
      }
      scopeStarted = platformMonotonicNow();
      const connection = result.connection;
      const { identity, context } = connection;
      if (!stillCurrent() || (expected?.scope && !platformScopeMatches(identity, expected.scope))
        || (expected?.expectedBindingId !== undefined && identity.bindingId !== expected.expectedBindingId)
        || (expected?.policyRevision !== undefined && context.principal.policyRevision !== expected.policyRevision)) return fail("stale-generation");
      const scope = createPlatformScope(identity);
      const committed = await account.acceptScope(scope, { generation, lease: connection.lease,
        signal: controller.signal, retainOtherHost: true });
      if (!committed.ok) {
        failureCode = committed.code ?? committed.error;
        return { ...committed, stage: "acceptScope" };
      }
      const isCurrent = () => {
        const current = account.getScope();
        return !controller.signal.aborted && connection.isCurrent() && current !== null && platformScopeMatches(scope, current);
      };
      if (!stillCurrent() || !isCurrent()) return fail("stale-generation");
      this.active = { controller, connection, identity, context, isCurrent, retiredSessions: this.retiredOn(connection),
        rpc: connection.rpc.view(isCurrent) };
      if (context.actions.includes("session.read")) this.options.recent?.recordConnection(scope, input.displayName, expected === undefined);
      else this.options.recent?.forgetHost(scope.hostId);
      this.deniedDraftHosts.delete(subject.hostId);
      this.options.onHostAccessChecked?.({ hostId: subject.hostId, registrationId: subject.registrationId, session, failure: null });
      this.publish({ ...emptyState, active: identity, policyRevision: context.principal.policyRevision,
        mode: context.mode, hostLabel: input.displayName?.trim() || null });
      attached = true;
      return { ok: true };
    } catch (error) {
      return fail(platformExceptionCode(error) ?? "connection-unavailable");
    } finally {
      if (scopeStarted !== undefined) {
        account.recordConnectionDiagnostic({ path: "mobile/v3 attach", durationMs: platformElapsedMs(started),
          stages: { acquire: Math.round(scopeStarted - started), acceptScope: platformElapsedMs(scopeStarted) },
          outcome: attached ? "connected" : controller.signal.aborted ? "cancelled" : "failed", code: failureCode }, generation);
      }
      input.signal?.removeEventListener("abort", cancel);
      if (this.attempt === controller) {
        this.attempt = null;
        this.attemptHostId = null;
      }
      if (this.active?.controller !== controller) controller.abort();
    }
  }

  private retireDeniedHost(result: ComputerAccessCheck): void {
    if (!result.failure || !hostAccessDenied(result.failure)) return;
    this.revokeConnections(subject => subject.hostId === result.hostId && subject.registrationId === result.registrationId);
    this.options.recent?.forgetHost(result.hostId);
    this.options.outbox?.forgetHost(result.hostId);
    void this.options.pendingOperations.forgetHost(result.hostId).catch(() => {});
    void this.options.workspaceOperations?.forgetHost(result.hostId).catch(() => {});
    this.noteDraftHostDenied(result.hostId);
    this.options.onHostAccessChecked?.(result);
  }

  /** Check the phone grant via the existing binding read without opening a socket or changing scope. */
  async verifyHostAccess(hostId: string, registrationId: string, signal: AbortSignal, registrationCurrent = () => true): Promise<void> {
    const account = this.options.account;
    const session = account.getAuthorizedSession();
    if (!session || signal.aborted || !registrationCurrent()) return;
    const active = this.active;
    const result = await account.getBusinessBinding({ hostId, registrationId, signal });
    if (signal.aborted || !registrationCurrent() || account.getAuthorizedSession()?.loginSessionId !== session.loginSessionId) return;
    if (!result.ok) {
      const failure = { ...result, stage: "binding" } as const;
      if (!hostAccessDenied(failure)) return;
      this.retireDeniedHost({ hostId, registrationId, session, failure });
      if (active && this.active === active && active.identity.hostId === hostId
        && active.identity.registrationId === registrationId) this.disconnect();
    } else {
      this.options.onHostAccessChecked?.({ hostId, registrationId, session, failure: null });
    }
  }

  /** Reconcile only from a successful list for the current login. */
  reconcileHosts(allowedHostIds: readonly string[]): void {
    const allowed = new Set(allowedHostIds);
    this.revokeConnections(subject => !allowed.has(subject.hostId));
    const scope = this.options.account.getScope();
    if (scope && !allowed.has(scope.hostId)) this.noteDraftHostDenied(scope.hostId);
    if ((this.active && !allowed.has(this.active.identity.hostId))
      || (this.attemptHostId && !allowed.has(this.attemptHostId))) this.disconnect();
    this.options.recent?.reconcileHosts(allowedHostIds);
    this.options.outbox?.reconcileHosts(allowedHostIds);
    void this.options.pendingOperations.reconcileHosts(allowedHostIds).catch(() => {});
    void this.options.workspaceOperations?.reconcileHosts(allowedHostIds).catch(() => {});
  }

  noteDraftHostDenied(hostId: string): void {
    const login = this.options.account.getSession()?.loginSessionId;
    if (!login || this.options.account.getScope()?.hostId !== hostId || this.deniedDraftHosts.get(hostId) === login) return;
    this.deniedDraftHosts.set(hostId, login);
    this.publish({ ...this.state });
  }

  /** The overview holder releases only its own requests, including when the chat shares the socket. */
  private async readOnHost<T>(input: OverviewRequest, read: (connection: PlatformConnection, rpc: PlatformBusinessRpcView,
    caps: readonly string[], guard: { signal: AbortSignal; isCurrent(): boolean }) => Promise<T>): Promise<T> {
    const { account } = this.options;
    const generation = account.currentGeneration();
    const session = account.getAuthorizedSession();
    const subject = this.connector.subject(input.hostId, input.registrationId);
    if (!session || !subject || input.signal.aborted) throw unavailable();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    input.signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 15_000);
    this.overviewControllers.add(controller);
    let rpc: PlatformBusinessRpcView | undefined;
    try {
      const result = await this.connections.acquire(subject, { onClosed: cancel }, controller.signal).ready;
      if (!result.ok) {
        if (!controller.signal.aborted && this.connector.currentSubject(subject)) this.retireDeniedHost({ ...input, session, failure: result });
        throw unavailable();
      }
      const connection = result.connection;
      const authorized = () => !controller.signal.aborted && connection.isCurrent()
        && platformGenerationMatches(generation, account.currentGeneration());
      if (!authorized() || !connection.context.actions.includes("session.read")
        || (input.expectedBindingId !== undefined && input.expectedBindingId !== connection.identity.bindingId)
        || (input.policyRevision !== undefined && input.policyRevision !== connection.context.principal.policyRevision)) throw unavailable();
      this.options.onHostAccessChecked?.({ hostId: input.hostId, registrationId: input.registrationId, session, failure: null });
      rpc = connection.rpc.view(authorized);
      const guard = { isCurrent: authorized, signal: controller.signal };
      const host = await rpc.request("host/info", {}, guard);
      if (!Array.isArray(host?.caps) || !host.caps.every(cap => typeof cap === "string") || !authorized()) throw unavailable();
      const value = await read(connection, rpc, host.caps, guard);
      if (!authorized()) throw unavailable();
      return value;
    } catch (error) {
      if (controller.signal.aborted) throw unavailable();
      throw error;
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", cancel);
      cancel();
      rpc?.close();
      this.overviewControllers.delete(controller);
    }
  }

  async readHostOverview(input: OverviewRequest): Promise<PlatformHostOverview> {
    return this.readOnHost(input, async (connection, rpc, caps, guard) => {
      const [sessions, decisions, locks] = await Promise.all([
        overviewSessions(rpc, caps, guard),
        caps.includes("pending/list") ? rpc.request("pending/list", {}, guard).catch(() => null) : null,
        this.options.pendingOperations.read(connection, caps).catch(() => null),
      ]);
      if (!guard.isCurrent() || !sessions) throw unavailable();
      const visible = () => sessions.filter(row => !this.retiredOn(connection).has(row.sessionId));
      const measurements = connection.context.mode === "exclusive"
        ? await overviewProgress(rpc, caps, visible(), guard).catch(() => []) : [];
      const active = this.active?.connection === connection ? this.state : undefined;
      return hostOverview({ hostId: input.hostId, bindingId: connection.identity.bindingId, caps, measurements,
        policyRevision: connection.context.principal.policyRevision, checkedAt: this.options.account.sampleTrustedTime().now,
        sessions: visible(), decisions: locks && Array.isArray(decisions?.items) ? decisions.items : undefined,
        settlements: { ...locks, ...(active?.pendingSettlements ?? this.pendingChecks.get(this.checkKey(connection))?.receipts) },
        recentTurns: active?.recentTurns ?? this.connectionNotifications.get(connection)?.recentTurns });
    });
  }

  async readHostTaskDetail(input: OverviewRequest & { sessionId: string; treeId?: string }): Promise<PlatformHostOverviewRunningItem | undefined> {
    return this.readOnHost(input, async (connection, rpc, caps, guard) => {
      const { sessionId, hostId } = input;
      if (connection.context.mode !== "exclusive" || !caps.includes("session/timeline/get") || this.retiredOn(connection).has(sessionId)) return;
      const view = await rpc.request("session/timeline/get", { sessionId }, { ...guard, sessionId });
      if (!guard.isCurrent() || this.retiredOn(connection).has(sessionId)) return;
      const progress = timelineProgress(sessionId, view);
      if (!progress || (input.treeId !== undefined && input.treeId !== progress.treeId)) return;
      return { hostId, ...progress };
    });
  }

  private requireActive(expected?: Active): Active {
    const active = this.active;
    if (active === null || (expected !== undefined && active !== expected)) throw unavailable();
    if (!active.isCurrent()) {
      this.disconnect();
      throw unavailable();
    }
    return active;
  }

  private requireSessionRead(): Active {
    const active = this.requireActive();
    if (!active.context.actions.includes("session.read")) throw new PlatformBusinessRpcError("permission/denied");
    return active;
  }

  private hasSession(active: Active, sessionId: string): boolean {
    return this.active === active && active.isCurrent() && !active.retiredSessions.has(sessionId)
      && this.state.sessions?.some((session) => session.sessionId === sessionId) === true;
  }

  private selection(active: Active, sessionId: string, select = true) {
    const generation = this.historyGeneration;
    const isCurrent = () => this.hasSession(active, sessionId)
      && (!select || (this.state.sessionId === sessionId && this.historyGeneration === generation));
    const check = () => {
      this.requireActive(active);
      if (!isCurrent()) throw lostSession();
    };
    check();
    return {
      check,
      request: { sessionId, isCurrent },
      settle: async <T>(result: Promise<T>, sessionScopedNotFound = false) => {
        try {
          return await result;
        } catch (error) {
          // Only shared hosts have per-session grants. An exclusive host reports a stale or
          // locally cancelled request the same way, which must not hide a session the host still lists.
          if (sessionScopedNotFound && active.context.mode === "shared" && error instanceof PlatformBusinessRpcError
            && error.code === "resource/not-found" && isCurrent()) this.retireSession(active, sessionId);
          throw error;
        }
      },
    };
  }

  private retireSession(active: Active, sessionId: string): void {
    if (this.active !== active || active.retiredSessions.has(sessionId)) return;
    this.retireConnectionSession(active.connection, sessionId);
    const scopeKey = this.sessionAttachmentScopeKey(active);
    for (const [key, entry] of this.sessionAttachmentCache) {
      if (entry.scopeKey === scopeKey && entry.sessionId === sessionId) this.sessionAttachmentCache.delete(key);
    }
    const settings = this.options.settings;
    if (settings) void existingDraftStorage(settings).retire(draftKey(platformScopeKey(active.identity), sessionId)).catch(() => {});
    active.rpc.retireSession(sessionId);
    const selected = this.state.sessionId === sessionId;
    if (selected) {
      ++this.historyGeneration;
      this.resetFile();
      this.dropFollow(active);
    }
    this.publish({ ...this.state, ...(selected ? { ...emptySelection, accessLost: true } : {}),
      sessions: this.state.sessions?.filter((session) => session.sessionId !== sessionId) ?? null,
      pending: this.state.pending.filter((item) => item.sessionId !== sessionId),
      pendingSettlements: filterPendingSettlements(this.state.pendingSettlements, (entry) => entry.sessionId !== sessionId),
      recentTurns: this.state.recentTurns.filter((item) => item.sessionId !== sessionId) });
  }

  private retiredOn(connection: PlatformConnection): Set<string> {
    let retired = this.retiredSessions.get(connection);
    if (!retired) this.retiredSessions.set(connection, retired = new Set());
    return retired;
  }

  private retireConnectionSession(connection: PlatformConnection, sessionId: string): void {
    const retired = this.retiredOn(connection);
    if (retired.has(sessionId)) return;
    retired.add(sessionId);
    for (const listener of this.retirementListeners) listener(connection.identity.hostId, sessionId);
    void this.options.pendingOperations.retireSession(connection, sessionId).catch(() => {});
    const notifications = this.connectionNotifications.get(connection);
    if (notifications?.recentTurns) notifications.recentTurns = notifications.recentTurns.filter(item => item.sessionId !== sessionId);
    const saved = this.pendingChecks.get(this.checkKey(connection));
    if (saved) saved.receipts = filterPendingSettlements(saved.receipts, row => row.sessionId !== sessionId);
    const { identity } = connection;
    if (this.active?.connection === connection) this.sessionWindows.remove(sessionId);
    this.compactionAttempts.delete(this.compactionAttemptKey(connection, sessionId));
    this.options.recent?.forgetSession(identity, sessionId);
    this.options.outbox?.forgetSession(identity, sessionId);
    void this.options.notifications?.retireSession(identity, identity, sessionId).catch(() => {
      const state = this.connectionNotifications.get(connection);
      if (state) state.nativeReady = false;
    });
  }

  private receivePush(active: Active, frame: Record<string, unknown>): void {
    if (!active.isCurrent()) return;
    const revoke = parseSessionAccessRevokedFrame(frame);
    if (revoke !== null) {
      this.retireSession(active, revoke.sessionId);
      return;
    }
    if (frame.t === "event" || frame.t === "sub_end" || frame.t === "assistant") {
      const follow = active.follow;
      if (follow === undefined) {
        const opening = active.followOpening;
        if (opening && this.state.sessionId === opening.sessionId && this.hasSession(active, opening.sessionId)
          && (frame.t === "sub_end" || frame.sessionId === opening.sessionId) && opening.events.length < 64) opening.events.push(frame);
        return;
      }
      if (frame.subId !== follow.subId || this.state.sessionId !== follow.sessionId || !this.hasSession(active, follow.sessionId)) return;
      if (frame.t === "sub_end") {
        active.follow = undefined;
        const reason = typeof frame.reason === "string" ? frame.reason : "error";
        this.applyChat((reducer) => reducer.markResyncRequired(reason), true);
        this.publish({ ...this.state, following: false });
        if (reason !== "unsubscribed") void this.followSession().catch(() => undefined);
      } else if (frame.t === "assistant") {
        if (frame.sessionId !== follow.sessionId || !isAssistantInner(frame.frame)) return;
        this.applyChat((reducer) => reducer.applyAssistant(frame.frame as AssistantInnerFrame), false);
      } else {
        const record = { type: "event", event: frame.event, ...(frame.truncated === true ? { truncated: true } : {}) };
        if (frame.sessionId !== follow.sessionId || !isSessionRecord(record) || frame.seq !== record.event.seq || record.event.seq <= follow.cursor) return;
        const records = [...(this.state.history?.records ?? []), record];
        follow.cursor = record.event.seq;
        const history = { records: records.slice(-500), hasMore: records.length > 500 || this.state.history?.hasMore === true };
        this.publish({ ...this.state, history });
        const meta: ChatEventMeta | undefined = frame.truncated === true || typeof frame.originalBytes === "number"
          ? { ...(frame.truncated === true ? { truncated: true } : {}), ...(typeof frame.originalBytes === "number" ? { originalBytes: frame.originalBytes } : {}) }
          : undefined;
        this.applyChat((reducer) => reducer.applyEvent(record.event, meta), false);
        const { type, seq, surfaceOp } = record.event;
        // Live splices keep a known queue current; without a baseline (or after a
        // splice that did not apply) only an authoritative read can recover it.
        if (type === "agent/inbox/spliced" && this.chatReducer?.getState().queue?.status !== "ready") this.recoverQueue();
        if ((type === "user/message" || type === "assistant/message" || surfaceOp !== undefined)
          && active.follow === follow && this.state.history === history && this.state.sessionId === follow.sessionId
          && this.hasSession(active, follow.sessionId) && this.chatReducer?.getState().lastSeq === seq) {
          this.options.recent?.recordHistory(active.identity, follow.sessionId, history);
        }
      }
      return;
    }
    if (isTerminalEventType(frame.t)) {
      try {
        const parsed = parseTerminalEventFrame(frame);
        for (const listener of this.terminalEventListeners) {
          try { listener(parsed); } catch { /* ignore */ }
        }
      } catch {
        // Ignore malformed terminal push frames.
      }
      return;
    }
    if (frame.t === "approval/request" || frame.t === "question/request") {
      const pending = parsePending({ ...frame, kind: frame.t === "approval/request" ? "approval" : "question" });
      if (pending !== null && this.hasSession(active, pending.sessionId)) {
        const key = pendingKey(pending);
        const settlement = this.state.pendingSettlements[key];
        const nextItem = active.pendingStorageUnavailable || (settlement && isNonAnswerableSettlement(settlement.status))
          ? { ...pending, answerable: false }
          : pending;
        this.updatePending(active, key, nextItem);
      }
      return;
    }
    if (frame.t === "interaction/closed" && (frame.kind === "approval" || frame.kind === "question") && typeof frame.pendingId === "string") {
      const { kind, pendingId } = frame;
      const supplied = frame.interactionKey;
      if ((supplied !== undefined && (typeof supplied !== "string" || !supplied.trim()))
        || (frame.sessionId !== undefined && (typeof frame.sessionId !== "string" || !frame.sessionId.trim()))) return;
      // Legacy events carry no sessionId. Only an unambiguous card or receipt can supply it.
      const matches = [...this.state.pending, ...Object.values(this.state.pendingSettlements)]
        .filter(row => row.kind === kind && row.pendingId === pendingId && row.sessionId &&
          (!supplied || !row.interactionKey || row.interactionKey === supplied));
      const ids = new Set(matches.map(row => row.sessionId));
      if (!frame.sessionId && ids.size > 1) return;
      const sessionId = frame.sessionId ?? matches[0]?.sessionId ?? "";
      if (active.retiredSessions.has(sessionId)) return;
      const key = pendingKey({ sessionId, kind, pendingId });
      const existingPending = this.state.pending.find(row => pendingKey(row) === key);
      const existingSettlement = this.state.pendingSettlements[key];
      if (existingPending?.interactionKey && existingSettlement?.interactionKey &&
        existingPending.interactionKey !== existingSettlement.interactionKey) return;
      const known = existingPending?.interactionKey ?? existingSettlement?.interactionKey;
      if (supplied && known && supplied !== known) return;
      const interactionKey = supplied ?? known;
      const mapped = mapInteractionClosedSettlement(frame.reason, frame.external === true);
      if (existingSettlement?.operationId && ["settled", "external", "expired", "revoked"].includes(mapped.status)) {
        void this.options.pendingOperations.settle(active.connection, { sessionId, kind, pendingId,
          operationId: existingSettlement.operationId }).catch(() => {});
      }
      const updatedAt = typeof frame.at === "number" && Number.isSafeInteger(frame.at)
        ? frame.at
        : this.options.account.sampleTrustedTime().now;
      const record: PendingSettlementRecord = {
        key,
        ...(existingSettlement?.operationId && { operationId: existingSettlement.operationId }),
        pendingId: frame.pendingId,
        sessionId,
        kind: frame.kind,
        ...(interactionKey === undefined ? {} : { interactionKey }),
        status: mapped.status,
        detail: mapped.detail,
        updatedAt,
      };
      active.pendingChanges?.set(key, null);
      const pending = this.state.pending.filter((row) => pendingKey(row) !== key);
      const pendingSettlements = withPendingSettlement(this.state.pendingSettlements, record);
      this.publish({ ...this.state, pending, pendingSettlements });
      if (sessionId.length > 0) {
        let reminderId: string | undefined;
        try {
          const pushKind = frame.kind === "approval" ? "approval/request" : "question/request";
          reminderId = "pe_" + toHex(sha256(pushEventIdentityBytes(active.identity.hostId, pushKind, sessionId, frame.pendingId)));
        } catch {
          // Non-push-eligible wire identifiers cannot form a pe_<sha256> push event ID.
        }
        if (reminderId !== undefined) {
          this.options.onPendingReminderClosed?.(active.identity.hostId, reminderId, {
            ...(interactionKey === undefined ? {} : { interactionKey }),
            sessionId,
            pendingId: frame.pendingId,
          });
        }
      }
      return;
    }
  }

  private updatePending(active: Active, key: string, item: PendingItem | null): void {
    active.pendingChanges?.set(key, item);
    const pending = this.state.pending.filter((row) => pendingKey(row) !== key);
    if (item !== null) pending.push(item);
    if (item !== null || pending.length !== this.state.pending.length) this.publish({ ...this.state, pending });
  }

  private notificationKey(connection: PlatformConnection): string {
    const { subject, identity } = connection;
    return JSON.stringify([platformScopeKey(identity), subject.loginSessionId, subject.registrationEpoch, subject.deviceKeyFingerprint]);
  }

  private checkKey(connection: PlatformConnection): string {
    const { policyRevision, authEpoch } = connection.context.principal;
    return JSON.stringify([this.notificationKey(connection), policyRevision, authEpoch]);
  }

  private notificationState(connection: PlatformConnection): ConnectionNotifications {
    let state = this.connectionNotifications.get(connection);
    if (!state) this.connectionNotifications.set(connection, state = {
      subscribed: false, nativeReady: false, pending: new Map(), cursor: this.notificationCheckpoints.get(this.notificationKey(connection)),
    });
    return state;
  }

  private advanceNotificationCursor(connection: PlatformConnection, state: ConnectionNotifications, cursor: NotificationCursor): boolean {
    const old = state.cursor;
    if (old?.hostBootId === cursor.hostBootId && old.seq >= cursor.seq) return false;
    state.cursor = cursor;
    if (this.notificationCheckpoints.size >= 256) this.notificationCheckpoints.delete(this.notificationCheckpoints.keys().next().value!);
    this.notificationCheckpoints.set(this.notificationKey(connection), cursor);
    return true;
  }

  private receiveConnectionNotification(connection: PlatformConnection, frame: Record<string, unknown>): void {
    const state = this.connectionNotifications.get(connection);
    const revoke = parseSessionAccessRevokedFrame(frame);
    if (revoke) {
      if (this.active?.connection !== connection) this.retireConnectionSession(connection, revoke.sessionId);
      return;
    }
    if (frame.t === "notification/pending") {
      try {
        const event = parsePendingNotificationFrame(frame).event;
        if (event.state === "closed") {
          const key = pendingKey(event);
          const liveInteractionKey = this.active?.connection === connection
            ? (this.state.pending.find((row) => pendingKey(row) === key)?.interactionKey
              ?? this.state.pendingSettlements[key]?.interactionKey)
            : undefined;
          this.options.onPendingReminderClosed?.(connection.identity.hostId, event.id, {
            ...(liveInteractionKey === undefined ? {} : { interactionKey: liveInteractionKey }),
            sessionId: event.sessionId,
            pendingId: event.pendingId,
          });
        }
        if (state?.nativeReady && state.caps?.includes(CAP_NOTIFICATION_PENDING)) this.recordPendingNotification(connection, state, event);
      } catch { /* Malformed live event. */ }
    }
    if (frame.t === "notification/event" && state?.caps?.includes("notification/subscribe")) {
      this.recordNotification(connection, state, frame, state.subscribed);
    }
  }

  private recordNotification(connection: PlatformConnection, state: ConnectionNotifications, value: unknown, alert: boolean): void {
    try {
      const { event } = parseNotificationEventFrame(value);
      if (this.retiredOn(connection).has(event.sessionId)) return;
      const active = this.active?.connection === connection ? this.active : null;
      if (active && !this.hasSession(active, event.sessionId) && this.state.sessions !== null) return;
      const previousBoot = state.cursor?.hostBootId;
      if (!this.advanceNotificationCursor(connection, state, event.cursor)) return;
      const recent = previousBoot === event.cursor.hostBootId ? state.recentTurns ?? [] : [];
      state.recentTurns = [event, ...recent.filter(item => item.sessionId !== event.sessionId)].slice(0, 50);
      if (active && this.hasSession(active, event.sessionId)) {
        const recentTurns = previousBoot === event.cursor.hostBootId ? this.state.recentTurns : [];
        this.publish({ ...this.state, recentTurns: [event, ...recentTurns.filter(item => item.sessionId !== event.sessionId)].slice(0, 50) });
      }
      if (state.nativeReady && this.options.notifications) void this.saveNotification(connection, state, event, alert).catch(() => {});
    } catch { /* Ignore malformed notification events. */ }
  }

  private safeResolveNotificationPresentation(
    input: PlatformNotificationPresentationInput,
  ): PlatformNotificationPresentation | null {
    try {
      return this.options.resolveNotificationPresentation?.(input) ?? null;
    } catch {
      return null;
    }
  }

  private safeEmitNotificationSignal(event: PlatformNotificationSignalEvent): void {
    try {
      this.options.onNotificationSignal?.(event);
    } catch {
      // Observer failures must never interrupt persistence or revocation.
    }
  }

  private async saveNotification(connection: PlatformConnection, state: ConnectionNotifications,
    event: ReturnType<typeof parseNotificationEventFrame>["event"], alert: boolean): Promise<void> {
    const { identity } = connection;
    const isCurrent = () => connection.isCurrent() && !this.retiredOn(connection).has(event.sessionId);
    const allowed = () => this.options.allowsReminder?.(identity.hostId, "turn-result") ?? true;
    if (!isCurrent() || !allowed()) return;
    let accessRevision: number | undefined;
    if (alert && connection.context.mode === "shared") {
      accessRevision = await this.notificationAccessRevision(connection, state, event.sessionId, isCurrent);
      if (accessRevision === undefined) return;
    }
    if (!isCurrent() || !allowed()) return;
    const now = Date.now();
    const expiresAt = now + 15 * 60_000;
    const presentation = alert
      ? this.safeResolveNotificationPresentation({
        hostId: identity.hostId,
        sessionId: event.sessionId,
        kind: "turn-result",
      })
      : null;
    if (alert) {
      this.safeEmitNotificationSignal({
        action: "signal",
        eventId: event.pushEventId ?? event.id,
        hostId: identity.hostId,
        sessionId: event.sessionId,
        kind: "turn-result",
        occurredAt: event.at,
        expiresAt,
      });
    }
    const effectiveAlert = alert && presentation?.suppressSystemAlert !== true;
    await this.options.notifications?.record({
      recordId: event.id,
      kind: event.kind,
      sessionId: event.sessionId,
      accessRevision,
      pushEventId: event.pushEventId,
      scopeKey: platformScopeKey(identity),
      actionIds: [],
      createdAt: now,
      expiresAt,
      ...(presentation?.title !== undefined ? { title: presentation.title } : {}),
      ...(presentation?.body !== undefined ? { body: presentation.body } : {}),
      ...(presentation?.conceal !== undefined ? { conceal: presentation.conceal } : {}),
    }, identity, identity, effectiveAlert);
  }

  private async notificationAccessRevision(connection: PlatformConnection, state: ConnectionNotifications,
    sessionId: string, isCurrent: () => boolean): Promise<number | undefined> {
    if (!state.caps?.includes(CAP_PLATFORM_SESSION_ACCESS)) return;
    const access = parseSessionAccessView(await connection.rpc.request("session/access/get", { sessionId }, { sessionId, isCurrent }));
    if (access?.sessionId === sessionId && isCurrent()) return access.accessRevision;
  }

  private recordPendingNotification(connection: PlatformConnection, state: ConnectionNotifications, event: PendingNotificationEvent): void {
    const { identity } = connection;
    const notifications = this.options.notifications;
    if (event.state === "closed") {
      state.pending.delete(event.id);
      this.safeEmitNotificationSignal({
        action: "revoke",
        eventId: event.id,
        hostId: identity.hostId,
        sessionId: event.sessionId,
        kind: event.kind,
        pendingId: event.pendingId,
        occurredAt: event.at,
        expiresAt: event.expiresAt,
      });
      if (notifications) void notifications.cancel(identity, identity, event.id).catch(() => {});
      return;
    }
    if (!notifications) return;
    const allowed = () => this.options.allowsReminder?.(identity.hostId, event.kind) ?? true;
    const time = this.options.account.sampleTrustedTime();
    if (!allowed() || !checkPlatformTime(time).ok || event.expiresAt <= time.now || state.pending.has(event.id)) return;
    for (const [id, pending] of state.pending) if (pending.expiresAt <= time.now) state.pending.delete(id);
    if (state.pending.size >= 128) return;
    state.pending.set(event.id, event);
    const isCurrent = () => connection.isCurrent() && state.pending.get(event.id) === event
      && !this.retiredOn(connection).has(event.sessionId) && this.options.account.sampleTrustedTime().now < event.expiresAt;
    void (async () => {
      // A live event is a hint. The host's pending projection confirms it is still answerable.
      const pending = await connection.rpc.request("pending/list", {}, { sessionId: event.sessionId, isCurrent });
      if (!Array.isArray(pending?.items)) return;
      const match = pending.items.map(item => parsePending(item)).find(item => item?.sessionId === event.sessionId
        && item.kind === event.kind && item.pendingId === event.pendingId && item.answerable
        && (item.expiresAt === undefined || item.expiresAt > this.options.account.sampleTrustedTime().now));
      if (!match) return;
      const accessRevision = connection.context.mode === "shared" ? await this.notificationAccessRevision(connection, state, event.sessionId, isCurrent) : undefined;
      if (!isCurrent() || !allowed() || (connection.context.mode === "shared" && accessRevision === undefined)) return;
      if (this.options.shouldNotifyPending?.(identity.hostId, match, state.caps?.includes(CAP_PENDING_INTERACTION_KEY) === true) === false) return;
      const trustedNow = this.options.account.sampleTrustedTime().now;
      if (event.expiresAt <= trustedNow) return;
      const now = Date.now();
      const expiresAt = now + Math.min(15 * 60_000, event.expiresAt - trustedNow);
      const presentation = this.safeResolveNotificationPresentation({
        hostId: identity.hostId,
        sessionId: event.sessionId,
        kind: event.kind,
        pendingId: event.pendingId,
      });
      this.safeEmitNotificationSignal({
        action: "signal",
        eventId: event.id,
        hostId: identity.hostId,
        sessionId: event.sessionId,
        kind: event.kind,
        pendingId: event.pendingId,
        occurredAt: event.at,
        expiresAt,
      });
      const alert = presentation?.suppressSystemAlert !== true;
      await notifications.record({
        recordId: event.id,
        pushEventId: event.id,
        kind: event.kind,
        sessionId: event.sessionId,
        pendingId: event.pendingId,
        accessRevision,
        scopeKey: platformScopeKey(identity),
        actionIds: [],
        createdAt: now,
        expiresAt,
        ...(presentation?.title !== undefined ? { title: presentation.title } : {}),
        ...(presentation?.body !== undefined ? { body: presentation.body } : {}),
        ...(presentation?.conceal !== undefined ? { conceal: presentation.conceal } : {}),
      }, identity, identity, alert);
      if (!isCurrent() || !allowed()) {
        this.safeEmitNotificationSignal({
          action: "revoke",
          eventId: event.id,
          hostId: identity.hostId,
          sessionId: event.sessionId,
          kind: event.kind,
          pendingId: event.pendingId,
          occurredAt: this.options.account.sampleTrustedTime().now,
          expiresAt: event.expiresAt,
        });
        await notifications.cancel(identity, identity, event.id);
      }
    })().catch(() => {});
  }

  async loadCapabilities(): Promise<void> {
    const active = this.requireActive();
    // Fast path (iroh v4): hostInfo + caps arrived embedded in `v4/accepted` (0ms, zero extra RTT!).
    const embedded = active.connection.hostInfo;
    const info = embedded
      ? { caps: embedded.caps, host: { dshVersion: embedded.dshVersion } }
      : businessRecord(await active.rpc.request("host/info", {}));
    this.requireActive(active);
    if (!Array.isArray(info?.caps) || !info.caps.every((cap) => typeof cap === "string")) throw badFrame();
    const caps = Array.from(new Set<string>(info.caps));
    const hostRecord = businessRecord(info?.host);
    const hostVersion = typeof hostRecord?.dshVersion === "string" && hostRecord.dshVersion.length > 0 ? hostRecord.dshVersion : null;
    this.notificationState(active.connection).caps = caps;
    this.publish({ ...this.state, caps, hostVersion,
      canCreate: active.context.actions.includes("session.create") && caps.includes("session/create"),
      canFork: active.context.actions.includes("session.fork") && caps.includes("session/fork"),
      ...(!caps.includes("session/timeline/get") && { timeline: null }),
      ...(!caps.includes("session/team/get") && { team: null }),
      ...(!caps.includes("session/activity") && { activity: null }),
      ...(!caps.includes(CAP_WORKSPACE_LIST) && { workspaces: null, workspaceId: null }),
    });
  }

  nasFor(expected: NonNullable<PlatformBusinessState["active"]>) {
    const active = this.active;
    if (!active || active.identity !== expected) return null;
    const status = (): PlatformNasStatus => {
      if (this.active !== active || !active.isCurrent()) return "disconnected";
      return this.state.caps.includes(CAP_NAS) ? "ready" : "unsupported";
    };
    return createPlatformNasClient(active.rpc, status);
  }

  async subscribeNotifications(): Promise<void> {
    const { connection } = this.requireSessionRead();
    await this.subscribeConnectionNotifications(connection);
    const onlineReminders = this.notificationState(connection).nativeReady && this.notificationState(connection).subscribed;
    if (this.active?.connection === connection && this.state.onlineReminders !== onlineReminders) this.publish({ ...this.state, onlineReminders });
  }

  private subscribeConnectionNotifications(connection: PlatformConnection): Promise<void> {
    const state = this.notificationState(connection);
    if (state.sync) return state.sync;
    if (state.subscribed) return Promise.resolve();
    const { identity, rpc } = connection;
    state.sync = (async () => {
      state.caps ??= (await rpc.request("host/info", {})).caps;
      if (!Array.isArray(state.caps) || !connection.isCurrent()
        || (!state.caps.includes("notification/subscribe") && !state.caps.includes(CAP_NOTIFICATION_PENDING))) return;
      state.nativeReady = await this.options.notifications?.bindScope(identity, identity, connection.isCurrent).catch(() => false) ?? false;
      if (!connection.isCurrent()) {
        if (state.nativeReady) await this.options.notifications?.unbindScope(identity, identity);
        return;
      }
      if (!state.caps.includes("notification/subscribe")) { state.subscribed = true; return; }
      const cursor = state.cursor;
      const response = await rpc.request("notification/subscribe", cursor ? { cursor } : {});
      if (!connection.isCurrent()) return;
      if (!Array.isArray(response?.events)) throw badFrame();
      const checkpoint = parseNotificationSubscribeArgs({ cursor: response.cursor }).cursor;
      for (const event of response.events) {
        if (checkpoint && (event?.cursor?.hostBootId !== checkpoint.hostBootId || event.cursor.seq > checkpoint.seq)) continue;
        if (state.cursor !== cursor && checkpoint && state.cursor?.hostBootId !== checkpoint.hostBootId) continue;
        this.recordNotification(connection, state, { t: "notification/event", event }, false);
      }
      if (checkpoint && (!state.cursor || state.cursor.hostBootId === checkpoint.hostBootId || state.cursor === cursor)) {
        if (response.reset && state.cursor === cursor) {
          state.recentTurns = [];
          if (this.active?.connection === connection && this.state.recentTurns.length > 0) this.publish({ ...this.state, recentTurns: [] });
        }
        this.advanceNotificationCursor(connection, state, checkpoint);
      }
      state.subscribed = true;
    })().finally(() => { state.sync = undefined; });
    return state.sync;
  }

  holdBackground(hostId: string, registrationId: string, signal: AbortSignal, onClosed: () => void) {
    const subject = this.connector.subject(hostId, registrationId);
    const session = this.options.account.getAuthorizedSession();
    if (!subject || !session) return { ready: Promise.resolve({ ok: false, denied: true } as const), release() {} };
    const hold = this.connections.acquire(subject, { keepInBackground: true, onClosed }, signal);
    return {
      release: hold.release,
      ready: hold.ready.then(async result => {
        if (!result.ok) {
          if (!signal.aborted && this.connector.currentSubject(subject)) this.retireDeniedHost({ hostId, registrationId, session, failure: result });
          return { ok: false, denied: hostAccessDenied(result),
            ...(result.retryAfterMs && { retryAfterMs: result.retryAfterMs }),
            ...((result.code === "ERR_TLS_PIN_MISMATCH" || result.code === "ERR_BRIDGE_ENDPOINT_NOT_FOUND"
              || result.error === "not-logged-in" || result.error === "unauthorized") && { stop: true }) } as const;
        }
        const { connection } = result;
        if (signal.aborted || !connection.isCurrent() || !connection.context.actions.includes("session.read")) return { ok: false, denied: true } as const;
        const state = this.notificationState(connection);
        // The service anchor requires a native fence regardless of the host's notification capabilities.
        state.nativeReady = await this.options.notifications?.bindScope(connection.identity, connection.identity, connection.isCurrent).catch(() => false) ?? false;
        if (signal.aborted || !connection.isCurrent()) {
          if (state.nativeReady) await this.options.notifications?.unbindScope(connection.identity, connection.identity).catch(() => {});
          return { ok: false, denied: false } as const;
        }
        if (!state.nativeReady) return { ok: false, denied: false } as const;
        await this.subscribeConnectionNotifications(connection).catch(() => {});
        if (signal.aborted || !connection.isCurrent()) {
          await this.options.notifications?.unbindScope(connection.identity, connection.identity).catch(() => {});
          return { ok: false, denied: false } as const;
        }
        this.options.onHostAccessChecked?.({ hostId, registrationId, session, failure: null });
        return { ok: true, identity: connection.identity,
          ...(state.caps && { capabilities: [
            ...(state.caps.includes("notification/subscribe") ? ["turn-result" as const] : []),
            ...(state.caps.includes(CAP_NOTIFICATION_PENDING) ? ["approval" as const, "question" as const] : []),
          ] }) } as const;
      }),
    };
  }

  async listSessions(homeOnly = false): Promise<void> {
    const active = this.requireSessionRead();
    const sequence = ++this.listGeneration;
    const selection = this.historyGeneration;
    const requestedFilter = this.state.archivedFilter;
    // Fast path (iroh v4): consume pipelined bootstrap snapshot if already pushed in the auth RTT!
    const boot = requestedFilter === "hide" ? active.connection.consumeBootstrap?.() ?? null : null;
    const [response, registry, locks] = await Promise.all([
      boot?.sessions
        ? boot.sessions
        : this.state.caps.includes("session/list")
          ? active.rpc.request("session/list", requestedFilter === "hide" ? {} : { archived: requestedFilter })
          : null,
      boot?.workspaces
        ? boot.workspaces
        : this.state.caps.includes(CAP_WORKSPACE_LIST) ? active.rpc.request(CAP_WORKSPACE_LIST, {}) : null,
      this.options.pendingOperations.read(active.connection, this.state.caps).catch(() => null),
    ]);
    this.requireActive(active);
    if (sequence !== this.listGeneration || (homeOnly && selection !== this.historyGeneration)) return;
    if ((this.state.caps.includes("session/list") && !Array.isArray(response?.items)) ||
      (this.state.caps.includes(CAP_WORKSPACE_LIST) && !Array.isArray(registry?.items))) throw badFrame();
    const workspaces: PlatformWorkspace[] | null = registry?.items.map((row: unknown) => {
      const item = businessRecord(row);
      if (typeof item?.workspaceId !== "string" || !item.workspaceId || typeof item.title !== "string" ||
        typeof item.sessionCount !== "number" || !Number.isSafeInteger(item.sessionCount) || item.sessionCount < 0) throw badFrame();
      if (item.runningCount !== undefined && (typeof item.runningCount !== "number" || !Number.isSafeInteger(item.runningCount)
        || item.runningCount < 0)) throw badFrame();
      return { workspaceId: item.workspaceId, title: item.title, sessionCount: item.sessionCount,
        ...(item.runningCount === undefined ? {} : { runningCount: item.runningCount }) };
    }) ?? null;
    const archivedSessionIds = Array.isArray(registry?.archivedSessionIds) && registry.archivedSessionIds.every((id) => typeof id === "string")
      ? (registry.archivedSessionIds as string[])
      : undefined;
    const effectiveFilter = this.state.archivedFilter;
    const parsedSessions: PlatformBusinessSession[] | null = response?.items.map((row: unknown): PlatformBusinessSession => {
      const item = businessRecord(row);
      if (typeof item?.sessionId !== "string" || item.sessionId === "" || item.sessionId.length > 512) throw badFrame();
      return sessionSummary(item);
    }).filter(({ sessionId }: PlatformBusinessSession) => !active.retiredSessions.has(sessionId)) ?? null;
    const sessions = parsedSessions === null
      ? null
      : archivedSessionIds !== undefined
        ? applyArchivedSet(parsedSessions, effectiveFilter, archivedSessionIds)
        : applyArchivedFilter(parsedSessions, effectiveFilter);
    if (requestedFilter === "hide" && effectiveFilter === "hide") {
      this.options.recent?.reconcileLists(active.identity, sessions, workspaces);
    }
    const currentIds = new Set(parsedSessions?.map(({ sessionId }) => sessionId));
    active.pendingStorageUnavailable = locks === null;
    const saved = this.pendingChecks.get(this.checkKey(active.connection));
    const recovered = filterPendingSettlements({ ...locks, ...saved?.receipts }, row => currentIds.has(row.sessionId));
    if (saved && parsedSessions !== null && requestedFilter !== "only") this.pendingChecks.delete(this.checkKey(active.connection));
    const settlements = { ...recovered, ...this.state.pendingSettlements };
    this.sessionWindows.retain(currentIds);
    const workspaceId = workspaces?.some((row) => row.workspaceId === this.state.workspaceId) ? this.state.workspaceId : null;
    const selected = this.state.sessionId;
    if (requestedFilter !== "only" && selected !== null && !sessions?.some((row) => row.sessionId === selected &&
      (this.state.pendingFocus !== null || workspaceId === null || row.workspaceId === workspaceId))) this.closeSelection();
    const nextState: PlatformBusinessState = {
      ...this.state,
      sessions,
      workspaceId,
      workspaces,
      ...(requestedFilter === "only"
        ? {}
        : {
            pending: this.state.pending.filter((item) => currentIds.has(item.sessionId)),
            recentTurns: this.state.recentTurns.filter((item) => currentIds.has(item.sessionId)),
          }),
      pendingSettlements: requestedFilter === "show"
        ? filterPendingSettlements(settlements, entry => entry.sessionId === "" || currentIds.has(entry.sessionId))
        : settlements,
    };
    if (archivedSessionIds !== undefined) this.publish({ ...nextState, archivedSessionIds });
    else {
      const { archivedSessionIds: _removed, ...withoutArchivedIds } = nextState;
      void _removed;
      this.publish(withoutArchivedIds);
    }
  }

  async setArchivedFilter(mode: ArchivedFilter): Promise<void> {
    this.requireSessionRead();
    if (mode === this.state.archivedFilter) return;
    this.publish({ ...this.state, archivedFilter: mode });
    if (this.state.caps.includes("session/list")) await this.listSessions();
  }

  selectWorkspace(workspaceId: string | null): void {
    this.requireSessionRead();
    if (workspaceId !== null && !this.state.workspaces?.some((row) => row.workspaceId === workspaceId)) throw denied();
    if (workspaceId === this.state.workspaceId) return;
    this.closeSelection();
    this.publish({ ...this.state, workspaceId });
  }

  private dropFollow(active: Active, subId = active.follow?.subId): void {
    if (subId === active.follow?.subId) {
      active.follow = undefined;
      this.releaseChat();
    }
    if (subId && this.active === active && active.isCurrent()) {
      void active.rpc.request("session/unsubscribe", { subId }).catch(() => {});
    }
  }

  private leaveSelection(): void {
    const active = this.active;
    if (active && this.chatReducer && this.state.sessionId && this.hasSession(active, this.state.sessionId)) {
      this.sessionWindows.remember(this.chatReducer.getState());
    }
    ++this.historyGeneration;
    this.resetFile();
    if (active) {
      // A late response must release its own subId, but must not block a newer selection.
      active.followAttempt = undefined;
      active.followOpening = undefined;
      this.dropFollow(active);
    }
  }

  closeSelection(): void {
    this.sessionAttachmentCache.clear();
    this.leaveSelection();
    this.publish({ ...this.state, ...emptySelection });
  }

  async openPending(item: PendingItem): Promise<void> {
    this.requireSessionRead();
    if (!this.state.pending.some((current) => current.sessionId === item.sessionId && pendingKey(current) === pendingKey(item))) throw lostSession();
    const { kind, pendingId, sessionId } = item;
    await this.openSelection(sessionId, () => true, { kind, pendingId, sessionId });
  }

  async openHistory(sessionId: string, isCurrent: () => boolean = () => true): Promise<void> {
    await this.openSelection(sessionId, isCurrent, null);
  }

  private async openSelection(sessionId: string, isCurrent: () => boolean, pendingFocus: PlatformBusinessState["pendingFocus"]): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.hasSession(active, sessionId)) throw lostSession();
    if (!this.state.caps.includes("session/subscribe") && !this.state.caps.includes("session/history")) throw denied();
    const workspaceId = this.state.workspaceId;
    const nextWorkspaceId = pendingFocus === null && workspaceId !== null &&
      !this.state.sessions?.some((row) => row.sessionId === sessionId && row.workspaceId === workspaceId) ? null : workspaceId;
    this.leaveSelection();
    const previewChat = this.sessionWindows.get(sessionId)?.preview;
    const started = platformMonotonicNow();
    this.publish({ ...this.state, ...emptySelection, workspaceId: nextWorkspaceId, sessionId, pendingFocus, previewChat, historyStatus: "loading" });
    const guard = this.selection(active, sessionId);
    try {
      if (this.state.caps.includes("session/subscribe")) await this.followSession(isCurrent);
      else await this.refreshHistory(isCurrent);
      if (isCurrent() && guard.request.isCurrent()) {
        const summary = this.state.sessions?.find(row => row.sessionId === sessionId);
        if (summary) this.options.recent?.recordOpened(active.identity, summary);
      }
    } catch (error) {
      if (guard.request.isCurrent() && this.state.history === null) {
        this.sessionWindows.remove(sessionId);
        this.publish({ ...this.state, historyStatus: "failed", previewChat: undefined });
        this.options.account.recordConnectionDiagnostic({ path: "mobile/v3 session", outcome: "failed",
          durationMs: platformElapsedMs(started), warm: !!previewChat }, this.options.account.currentGeneration());
      }
      throw error;
    }
  }

  async followSession(isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    const guard = this.selection(active, sessionId);
    const currentAttempt = active.followAttempt;
    if (currentAttempt) {
      try { await currentAttempt; } catch { /* The prior session may have closed. */ }
      guard.check();
      if (!isCurrent()) throw lostSession();
      if (active.follow?.sessionId === sessionId) return;
      return this.followSession(isCurrent);
    }
    this.dropFollow(active);
    if (this.state.following) this.publish({ ...this.state, following: false });
    const opening = { sessionId, events: [] as Record<string, unknown>[] };
    active.followOpening = opening;
    const started = platformMonotonicNow();
    const previous = this.sessionWindows.get(sessionId);
    const attempt = (async () => {
      // An obsolete successful subscribe still needs to release its host subscription.
      const resume = prepareSessionResume(this.state.caps, sessionId, previous?.records);
      const response = await guard.settle(active.rpc.request("session/subscribe", { sessionId, assistantStream: true, maxMessages: 40, ...resume.args }), true);
      const subId = typeof response?.subId === "string" && response.subId.length > 0 ? response.subId : undefined;
      try {
        guard.check();
        if (!isCurrent()) throw lostSession();
        const snapshot = resume.restore(response);
        if (!subId || !snapshot || !Number.isSafeInteger(snapshot.cursor) || snapshot.cursor < -1
          || typeof snapshot.hasMore !== "boolean" || !Array.isArray(snapshot.records)
          || (snapshot.cursor === -1 && (snapshot.records.length !== 0 || snapshot.hasMore))
          || !snapshot.records.every((record) => isSessionRecord(record) && record.event.seq <= snapshot.cursor)) throw badFrame();
        active.follow = { subId, sessionId, cursor: snapshot.cursor };
        active.followOpening = undefined;
        const reducer = createChatReducer(sessionId);
        const history = { records: snapshot.records, hasMore: snapshot.hasMore };
        const resumed = response.resumedDigest !== undefined;
        const older = this.sessionWindows.open(sessionId, history, resumed);
        // Publish the freshly verified snapshot and its contiguous cached pages together.
        reducer.applySnapshot(snapshot, sessionId);
        for (const page of older) reducer.prependHistory(page);
        this.releaseChat();
        this.chatReducer = reducer;
        this.stopChat = reducer.subscribe((state) => this.noteChat(state));
        this.publish({ ...this.state, following: true, historyStatus: null, previewChat: undefined, history, chat: reducer.getState() });
        this.options.account.recordConnectionDiagnostic({ path: "mobile/v3 session", outcome: resumed ? "resumed" : "snapshot",
          durationMs: platformElapsedMs(started), warm: !!previous?.preview }, this.options.account.currentGeneration());
        if (isCurrent() && guard.request.isCurrent() && this.state.history === history) {
          this.options.recent?.recordHistory(active.identity, sessionId, history);
        }
        for (const frame of opening.events) this.receivePush(active, frame);
        // Keep the live window and its paging control if optional history recovery fails.
        await this.restoreReading(active, reducer, guard, isCurrent).catch(() => undefined);
        guard.check();
        if (!isCurrent()) throw lostSession();
      } catch (error) {
        if (subId) this.dropFollow(active, subId);
        throw error;
      }
    })().finally(() => {
      if (active.followAttempt === attempt) {
        active.followOpening = undefined;
        active.followAttempt = undefined;
      }
    });
    active.followAttempt = attempt;
    return attempt;
  }

  async refreshHistory(isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    const guard = this.selection(active, sessionId);
    const started = platformMonotonicNow();
    const result = await guard.settle(active.rpc.request("session/history", { sessionId, throughSeq: Number.MAX_SAFE_INTEGER, maxMessages: 40 }, guard.request), true);
    guard.check();
    if (!isCurrent()) throw lostSession();
    if (!Array.isArray(result?.records) || typeof result.hasMore !== "boolean" || !result.records.every(isSessionRecord)) throw badFrame();
    this.publish({ ...this.state, history: result, historyStatus: null, previewChat: undefined });
    if (isCurrent() && guard.request.isCurrent() && this.state.history === result) {
      this.options.account.recordConnectionDiagnostic({ path: "mobile/v3 session", outcome: "history",
        durationMs: platformElapsedMs(started), warm: false }, this.options.account.currentGeneration());
      this.options.recent?.recordHistory(active.identity, sessionId, result);
    }
  }

  /** Page older durable history into the open chat reducer. */
  async loadOlderHistory(isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    if (!this.state.caps.includes("session/history")) return;
    const guard = this.selection(active, sessionId);
    // Opening a subscription can already be paging back to the saved position.
    if (active.followAttempt) await active.followAttempt;
    guard.check();
    const reducer = this.chatReducer;
    if (reducer === null || !await this.prependOlderHistory(active, reducer, guard, isCurrent)) return;
    const anchor = reducer.getHistoryBeforeSeq();
    if (anchor !== null && this.chatReducer === reducer && guard.request.isCurrent() && isCurrent()) {
      await this.noteReadingPosition(anchor);
    }
  }

  private async prependOlderHistory(active: Active, reducer: ChatReducer, guard: ReturnType<PlatformBusinessStore["selection"]>,
    isCurrent: () => boolean): Promise<boolean> {
    const { sessionId, cursor, hasMore } = reducer.getState();
    const beforeSeq = reducer.getHistoryBeforeSeq();
    const windowIsCurrent = () => this.chatReducer === reducer && this.state.following && isCurrent()
      && reducer.getHistoryBeforeSeq() === beforeSeq;
    if (!hasMore || beforeSeq === null || !windowIsCurrent()) return false;
    const result = await guard.settle(active.rpc.request("session/history", {
      sessionId, throughSeq: cursor, beforeSeq, maxMessages: 40,
    }, guard.request), true);
    guard.check();
    if (!windowIsCurrent()) return false;
    // A prepend can only extend the current raw event window. A missing range
    // must not let a distant page replace the window's pagination state.
    if (!Array.isArray(result?.records) || typeof result.hasMore !== "boolean"
      || (result.records.length === 0 && (beforeSeq !== 0 || result.hasMore))
      || !result.records.every((record, index) => isSessionRecord(record)
        && record.event.seq === beforeSeq - result.records.length + index)) throw badFrame();
    this.sessionWindows.append(sessionId, result);
    this.applyChat((chat) => chat.prependHistory(result), true);
    return result.records.length > 0;
  }

  private async operationId(): Promise<string> {
    const bytes = await this.options.crypto.randomBytes(16);
    if (bytes.length !== 16) throw new PlatformBusinessRpcError("operation/unknown");
    return "bop_" + b64urlEncode(bytes);
  }

  /** Host collaboration APIs require a UUID instead of the legacy bop_ operation ID. */
  private async collaborationId(): Promise<string> {
    const bytes = await this.options.crypto.randomBytes(16);
    if (bytes.length !== 16) throw new PlatformBusinessRpcError("operation/unknown");
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = toHex(bytes);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  private accessView(active: Active, sessionId: string, value: unknown): SessionAccessView {
    const access = parseSessionAccessView(value);
    const accountId = active.identity.accountId;
    if (access === null || access.sessionId !== sessionId || (access.canManageSharing &&
      (active.context.mode !== "shared" || access.ownerAccountId !== accountId || !active.context.actions.includes("session.share")))) throw badFrame();
    return access;
  }

  async openFromNotificationWithOutcome(
    target: PlatformNotificationDestination,
    isCurrent: () => boolean,
  ): Promise<PlatformNotificationOpenOutcome> {
    const { account } = this.options;
    const session = account.getAuthorizedSession();
    const expected = { ...target.scope, ...target.fence };
    const sameProcess = target.fence.bootId === account.currentGeneration().bootId;
    const ready = () => {
      if (sameProcess) return this.connections.hasReady(connection => platformFenceMatches(connection.identity, expected));
      const remembered = account.getScope();
      return remembered !== null && platformScopeMatches(remembered, target.scope);
    };
    const isExpired = () => Date.now() >= target.expiresAt;
    const stillCurrent = () => isCurrent() && !isExpired() && session?.accountId === target.scope.accountId
      && account.getAuthorizedSession()?.loginSessionId === session.loginSessionId && ready();
    try {
      if (isExpired()) return { status: "expired" };
      if (!stillCurrent()) return { status: "denied" };
      if (this.attempt !== null) return { status: "offline" };
      // Only a live, exact source fence can select the host in this process.
      if (!sameProcess && this.active) return { status: "denied" };
      if (!this.active || (sameProcess && !platformFenceMatches(this.active.identity, expected))) {
        const connection = await this.connect({ hostId: target.scope.hostId, registrationId: target.scope.registrationId },
          { scope: target.scope, isCurrent: stillCurrent });
        if (isExpired()) return { status: "expired" };
        if (!stillCurrent()) return { status: "denied" };
        if (!connection.ok) return classifyConnectFailure(connection);
      }
      const active = this.requireSessionRead();
      if (!platformScopeMatches(active.identity, target.scope)) return { status: "denied" };
      return this.openReminderSession(active, target.sessionId, stillCurrent, target.pending, { revision: target.accessRevision }, isExpired);
    } catch (error) {
      if (isExpired()) return { status: "expired" };
      if (error instanceof PlatformBusinessRpcError && error.code === "permission/denied") return { status: "denied" };
      return { status: "offline" };
    }
  }

  private locatePending(sessionId: string, target?: PendingTarget, interactionKey = target?.interactionKey):
    { focus: PlatformBusinessState["pendingFocus"]; outcome: PendingOpen } {
    const missing = (pendingStatus: NonNullable<PendingOpen["pendingStatus"]>) => ({ focus: null, outcome: { pendingStatus } });
    if (!target && interactionKey === undefined) return { focus: null, outcome: {} };
    if (!this.state.caps.includes("pending/list") || (interactionKey !== undefined &&
      (!interactionKey.trim() || !this.state.caps.includes(CAP_PENDING_INTERACTION_KEY)))) return missing("unavailable");
    if (target?.interactionKey !== undefined && target.interactionKey !== interactionKey) return missing("unknown");
    const matches = (item: PendingTarget & { sessionId: string }) => item.sessionId === sessionId
      && (!target || (item.kind === target.kind && item.pendingId === target.pendingId))
      && (interactionKey === undefined || item.interactionKey === interactionKey);
    const receipts = Object.values(this.state.pendingSettlements).filter(matches);
    const items = this.state.pending.filter(matches);
    if (new Set([...items, ...receipts].map(pendingKey)).size !== 1) return missing("unknown");
    const status = receipts[0]?.status;
    if (status === "settled" || status === "external") return { focus: null, outcome: { pendingSettled: true } };
    const item = items[0];
    if (status === "expired" || (item?.expiresAt !== undefined && item.expiresAt <= this.options.account.sampleTrustedTime().now)) return missing("expired");
    if (status === "revoked") return missing("unavailable");
    if (!item || (status && isNonAnswerableSettlement(status))) return missing("unknown");
    if (!item.answerable) return missing("readonly");
    return { focus: { sessionId, kind: item.kind, pendingId: item.pendingId }, outcome: {} };
  }

  async openHostSession(
    input: {
      hostId: string;
      registrationId: string;
      displayName?: string;
      sessionId: string;
      expectedBindingId?: string;
      policyRevision?: number;
      pending?: PendingTarget;
      interactionKey?: string;
    },
    isCurrent: () => boolean,
  ): Promise<({ ok: true } & PendingOpen) | { ok: false }> {
    const session = this.options.account.getAuthorizedSession();
    const subject = this.connector.subject(input.hostId, input.registrationId);
    const stillCurrent = () =>
      isCurrent() &&
      session !== null &&
      subject !== null &&
      this.connector.currentSubject(subject);
    if (!stillCurrent()) return { ok: false };
    if (this.attempt !== null) {
      try { await this.attempt; } catch { /* Previous connect settled; proceed below if still current. */ }
      if (!stillCurrent() || this.attempt !== null) return { ok: false };
    }
    try {
      if (
        this.active?.identity.hostId !== input.hostId ||
        this.active.identity.registrationId !== input.registrationId ||
        !this.active.isCurrent()
      ) {
        const result = await this.connect(
          { hostId: input.hostId, registrationId: input.registrationId, displayName: input.displayName },
          { isCurrent: stillCurrent, expectedBindingId: input.expectedBindingId, policyRevision: input.policyRevision },
        );
        if (!result.ok || !stillCurrent()) return { ok: false };
      }
      const active = this.requireSessionRead();
      if (active.identity.hostId !== input.hostId || active.identity.registrationId !== input.registrationId
        || (input.expectedBindingId !== undefined && input.expectedBindingId !== active.identity.bindingId)
        || (input.policyRevision !== undefined && input.policyRevision !== active.context.principal.policyRevision)) {
        return { ok: false };
      }
      if (active.retiredSessions.has(input.sessionId)) return { ok: false };
      if (this.state.caps.length === 0) await this.loadCapabilities();
      if (!stillCurrent() || this.active !== active) return { ok: false };
      if (this.state.archivedFilter === "only") {
        this.publish({ ...this.state, archivedFilter: "hide" });
      }
      await this.listSessions();
      if (!stillCurrent() || this.active !== active || !this.hasSession(active, input.sessionId)) return { ok: false };
      if (input.pending || input.interactionKey) {
        await this.refreshPending();
        if (!stillCurrent() || this.active !== active) return { ok: false };
      }
      const { focus } = this.locatePending(input.sessionId, input.pending, input.interactionKey);
      const selectionAttempt = this.historyGeneration + 1;
      await this.openSelection(input.sessionId, () => stillCurrent() && this.active === active, focus);
      if (
        stillCurrent() &&
        this.active === active &&
        this.hasSession(active, input.sessionId) &&
        this.historyGeneration === selectionAttempt &&
        this.state.sessionId === input.sessionId
      ) {
        return { ok: true, ...this.locatePending(input.sessionId, input.pending, input.interactionKey).outcome };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  }

  async openResolvedPushWithOutcome(
    target: PushResolveResponse,
    registrationId: string,
    isCurrent: () => boolean,
  ): Promise<PlatformNotificationOpenOutcome> {
    const isExpired = () => Date.now() >= target.expiresAt;
    const stillCurrent = () => isCurrent() && !isExpired();
    if (isExpired()) return { status: "expired" };
    if (!isCurrent()) return { status: "denied" };
    if (this.attempt !== null) return { status: "offline" };
    try {
      if (this.active?.identity.hostId !== target.hostId || this.active.identity.registrationId !== registrationId || !this.active.isCurrent()) {
        const result = await this.connect({ hostId: target.hostId, registrationId }, { isCurrent: stillCurrent });
        if (isExpired()) return { status: "expired" };
        if (!isCurrent()) return { status: "denied" };
        if (!result.ok) return classifyConnectFailure(result);
      }
      const active = this.requireSessionRead();
      if (active.identity.hostId !== target.hostId || active.identity.registrationId !== registrationId) return { status: "denied" };
      const pending = target.kind === "session/turn-ended" ? undefined : {
        kind: target.kind === "approval/request" ? "approval" as const : "question" as const,
        pendingId: target.pendingId,
      };
      return this.openReminderSession(active, target.sessionId, stillCurrent, pending, undefined, isExpired);
    } catch (error) {
      if (isExpired()) return { status: "expired" };
      if (error instanceof PlatformBusinessRpcError && error.code === "permission/denied") return { status: "denied" };
      return { status: "offline" };
    }
  }

  private async openReminderSession(
    active: Active,
    sessionId: string,
    isCurrent: () => boolean,
    pending: PlatformNotificationDestination["pending"],
    exactAccess?: { revision?: number },
    isExpired: () => boolean = () => false,
  ): Promise<PlatformNotificationOpenOutcome> {
    let selectionAttempt: number | undefined;
    const startingSelection = this.historyGeneration;
    const current = () => this.active === active && active.isCurrent() && isCurrent();
    const selected = () => current() && this.historyGeneration === startingSelection;
    const failNotCurrent = (): PlatformNotificationOpenOutcome => (isExpired() ? { status: "expired" } : { status: "denied" });
    try {
      if (!selected()) return failNotCurrent();
      if (active.retiredSessions.has(sessionId)) return { status: "denied" };
      if (this.state.caps.length === 0) await this.loadCapabilities();
      if (!selected()) return failNotCurrent();
      // Read current host authorization even if a previous list was cached in the foreground.
      await this.listSessions();
      if (!selected()) return failNotCurrent();
      if (active.retiredSessions.has(sessionId)) return { status: "denied" };
      if (this.state.sessions === null) return { status: "denied" };
      if (!this.hasSession(active, sessionId)) {
        return { status: "session-deleted", active: active.identity };
      }
      if (active.context.mode === "shared") {
        if (exactAccess && exactAccess.revision === undefined) return { status: "denied" };
        const guard = this.selection(active, sessionId, false);
        const response = await guard.settle(active.rpc.request("session/access/get", { sessionId }, guard.request), true);
        guard.check();
        const access = this.accessView(active, sessionId, response);
        if (!selected()) return failNotCurrent();
        if (exactAccess && access.accessRevision !== exactAccess.revision) return { status: "denied" };
      }
      if (pending) {
        await this.refreshPending();
        if (!selected()) return failNotCurrent();
      }
      const { focus } = this.locatePending(sessionId, pending);
      selectionAttempt = this.historyGeneration + 1;
      await this.openSelection(sessionId, current, focus);
      if (current() && this.hasSession(active, sessionId) && this.historyGeneration === selectionAttempt && this.state.sessionId === sessionId) {
        selectionAttempt = undefined;
        return { status: "opened", active: active.identity, ...this.locatePending(sessionId, pending).outcome };
      }
      return failNotCurrent();
    } catch (error) {
      if (isExpired()) return { status: "expired" };
      if (error instanceof PlatformBusinessRpcError) {
        if (error.code === "permission/denied") return { status: "denied" };
        if (error.code === "resource/not-found") {
          return active.retiredSessions.has(sessionId)
            ? { status: "denied" }
            : { status: "session-deleted", active: active.identity };
        }
        if (error.code === "authority/unavailable") return { status: "offline" };
      }
      return { status: "offline" };
    } finally {
      if (selectionAttempt !== undefined && this.active === active && this.historyGeneration === selectionAttempt) this.closeSelection();
    }
  }

  async getSessionAccess(): Promise<SessionAccessView> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes(CAP_PLATFORM_SESSION_ACCESS)) throw denied();
    const guard = this.selection(active, sessionId);
    const response = await guard.settle(active.rpc.request("session/access/get", { sessionId }, guard.request), true);
    guard.check();
    const access = this.accessView(active, sessionId, response);
    if (this.state.access === null || this.state.access.accessRevision <= access.accessRevision) {
      this.publish({ ...this.state, access });
    }
    return access;
  }

  async setSessionAccess(sharedWith: string[], expectedRevision: number): Promise<SessionAccessView> {
    const active = this.requireSessionRead();
    const { access, sessionId } = this.state;
    if (sessionId === null || access?.canManageSharing !== true || !this.state.caps.includes(CAP_PLATFORM_SESSION_ACCESS)) throw denied();
    if (access.accessRevision !== expectedRevision) throw new PlatformBusinessRpcError("revision/conflict");
    if (!isPlatformShareTargetList(sharedWith) || sharedWith.includes(access.ownerAccountId)) throw new PlatformBusinessRpcError("request/invalid");
    const guard = this.selection(active, sessionId);
    const desired = [...sharedWith];
    const operationId = await this.operationId();
    guard.check();
    if (this.state.access?.accessRevision !== expectedRevision) throw new PlatformBusinessRpcError("revision/conflict");
    const response = await guard.settle(active.rpc.request("session/access/set", {
      sessionId, sharedWith: desired, expectedRevision, operationId,
    }, guard.request), true);
    guard.check();
    const result = this.accessView(active, sessionId, response);
    if (result.accessRevision < expectedRevision || [...result.sharedWith].sort().join("\n") !== desired.sort().join("\n")) throw badFrame();
    if (this.state.access === null || this.state.access.accessRevision <= result.accessRevision) {
      this.publish({ ...this.state, access: result });
    }
    return result;
  }

  newSessionTarget(): NewSessionDraftTarget | null {
    const { active, hostLabel, workspaceId, workspaces, caps, canCreate } = this.state;
    const login = this.options.account.getAuthorizedSession();
    if (!active || !login || !canCreate || !caps.includes("session/send") || !caps.includes("session/list")
      || !(caps.includes("session/history") || caps.includes("session/subscribe"))) return null;
    const workspaceLabel = workspaces?.find(row => row.workspaceId === workspaceId)?.title;
    return { scope: active, loginSessionId: login.loginSessionId, hostLabel: hostLabel || active.hostId, workspaceId,
      ...(workspaceLabel && { workspaceLabel }) };
  }

  canAccessNewSessionDraft(target: NewSessionDraftTarget): boolean {
    const login = this.options.account.getAuthorizedSession();
    const scope = this.options.account.getScope();
    return login?.loginSessionId === target.loginSessionId && login.accountId === target.scope.accountId
      && this.deniedDraftHosts.get(target.scope.hostId) !== target.loginSessionId
      && scope !== null && platformScopeMatches(scope, target.scope);
  }

  async loadNewSessionDraft(target: NewSessionDraftTarget): Promise<NewSessionDraft | null> {
    if (!this.canAccessNewSessionDraft(target)) throw denied();
    const draft = await this.newSessionDrafts.load(target);
    if (!this.canAccessNewSessionDraft(target)) throw denied();
    return draft;
  }

  async saveNewSessionDraft(target: NewSessionDraftTarget, draft: NewSessionDraft | null, debounceMs = 0): Promise<void> {
    if (!this.canAccessNewSessionDraft(target)) throw denied();
    await (draft === null ? this.newSessionDrafts.clear(target) : this.newSessionDrafts.save(target, draft, debounceMs));
  }

  private newSessionGuard(target: NewSessionDraftTarget, active: Active, sessionId?: string) {
    const isCurrent = () => this.active === active && active.isCurrent()
      && platformScopeMatches(active.identity, target.scope) && this.canAccessNewSessionDraft(target)
      && (sessionId === undefined || !active.retiredSessions.has(sessionId));
    const check = () => { if (!isCurrent()) throw unavailable(); };
    check();
    return { check, isCurrent, ...(sessionId === undefined ? {} : { sessionId }) };
  }

  async loadNewSessionModels(target: NewSessionDraftTarget): Promise<ControlCatalog> {
    const active = this.requireSessionRead();
    const guard = this.newSessionGuard(target, active);
    if (!this.state.caps.includes("control/catalog")) throw denied();
    const catalog = await active.rpc.request("control/catalog", {}, guard);
    guard.check();
    return parseControlCatalog(catalog);
  }

  async listNewSessionSkills(target: NewSessionDraftTarget, sessionId?: string, preset?: string): Promise<readonly HostSkillSummary[]> {
    const active = this.requireSessionRead();
    const guard = this.newSessionGuard(target, active, sessionId);
    if (!this.state.caps.includes("skill/list")) throw denied();
    const result = await active.rpc.request("skill/list", sessionId ? { sessionId } : {
      draft: true,
      ...(target.workspaceId === null ? {} : { workspaceId: target.workspaceId }),
      ...(preset === undefined ? {} : { preset }),
    }, guard);
    guard.check();
    return parseNamedRows(result, "skills");
  }

  async listNewSessionReferences(target: NewSessionDraftTarget, sessionId: string | undefined, query: string, quoted: boolean,
    signal?: AbortSignal): Promise<SessionReferenceCandidatesResult> {
    const active = this.active;
    if (!active || !sessionId || !this.canAccessNewSessionDraft(target)) return { available: false };
    const isCurrent = () => this.active === active && active.isCurrent() && platformScopeMatches(active.identity, target.scope)
      && this.canAccessNewSessionDraft(target) && !active.retiredSessions.has(sessionId);
    return this.requestSessionReferences(active, { sessionId, query, quoted }, isCurrent, signal);
  }

  async listNewSessionCommands(target: NewSessionDraftTarget, sessionId: string): Promise<readonly HostCommandSummary[]> {
    const active = this.requireSessionRead();
    const guard = this.newSessionGuard(target, active, sessionId);
    if (!this.state.caps.includes("command/list")) throw denied();
    const result = await active.rpc.request("command/list", { sessionId }, guard);
    guard.check();
    return parseNamedRows(result, "commands");
  }

  private async runNewSessionMutation<T>(target: NewSessionDraftTarget, draft: NewSessionDraft, kind: NewSessionDraftPending["kind"],
    guard: ReturnType<PlatformBusinessStore["newSessionGuard"]>, save: (draft: NewSessionDraft) => Promise<void>,
    dispatch: (operationId: string) => Promise<T>): Promise<T> {
    if (draft.pending) throw new PlatformBusinessRpcError("operation/unknown");
    const operationId = await this.operationId();
    guard.check();
    try {
      await save({ ...draft, pending: { kind, operationId } });
    } catch (error) {
      if (this.canAccessNewSessionDraft(target)) await save(draft).catch(() => undefined);
      throw error;
    }
    if (!guard.isCurrent()) {
      if (this.canAccessNewSessionDraft(target)) await save(draft);
      throw unavailable();
    }
    try {
      return await dispatch(operationId);
    } catch (error) {
      // A host rejection is distinct from a lost response or an uncertain dispatch.
      if (guard.isCurrent() && error instanceof PlatformBusinessRpcError && ![
        "operation/unknown", "transport/request-timeout", "authority/unavailable", "protocol/bad-frame", "operation/conflict",
      ].includes(error.code)) await save(draft);
      throw error;
    }
  }

  async prepareNewSession(target: NewSessionDraftTarget, draft: NewSessionDraft,
    save: (draft: NewSessionDraft) => Promise<void>): Promise<NewSessionDraft & { sessionId: string }> {
    const active = this.requireSessionRead();
    const guard = this.newSessionGuard(target, active, draft.sessionId);
    if (draft.pending) throw new PlatformBusinessRpcError("operation/unknown");
    if (draft.sessionId !== undefined) return { ...draft, sessionId: draft.sessionId };
    if (draft.preset !== undefined && !isValidPresetId(draft.preset)) throw unavailable();
    this.checkSessionWorkspace(target.workspaceId);
    const sessionId = await this.runNewSessionMutation(target, draft, "create", guard, save,
      operationId => this.requestSessionCreate(active, target.workspaceId, operationId, guard, draft.preset));
    const prepared = { ...draft, sessionId };
    await save(prepared);
    guard.check();
    return prepared;
  }

  private async applyNewSessionSettings(active: Active, target: NewSessionDraftTarget, sessionId: string, desired: {
    model?: ModelSelection | undefined;
    preset?: string | undefined;
    permission?: string | undefined;
  }): Promise<void> {
    if (desired.model === undefined && desired.preset === undefined && desired.permission === undefined) return;
    const guard = this.newSessionGuard(target, active, sessionId);
    if (!this.state.caps.includes("session/settings/get") || !this.state.caps.includes("session/settings/update")) throw denied();
    const modelMatches = (settings: SessionControlSettings) => desired.model === undefined || (
      settings.model?.provider === desired.model.provider
      && settings.model.model === desired.model.model
      && settings.model.reasoningEffort === desired.model.reasoningEffort
    );
    const current = parseSessionControl(await active.rpc.request("session/settings/get", { sessionId }, guard), sessionId);
    guard.check();
    const needModel = !modelMatches(current);
    const needPreset = desired.preset !== undefined && current.blank && current.preset !== desired.preset;
    const needPermission = desired.permission !== undefined && current.permission !== desired.permission;
    if (!needModel && !needPreset && !needPermission) return;
    const operationId = await this.operationId();
    guard.check();
    const applied = parseSessionControl(await active.rpc.request("session/settings/update", {
      sessionId,
      operationId,
      ...(needModel && desired.model !== undefined ? { model: desired.model } : {}),
      ...(needPreset && desired.preset !== undefined ? { preset: desired.preset } : {}),
      ...(needPermission && desired.permission !== undefined ? { permission: desired.permission } : {}),
    }, guard), sessionId);
    guard.check();
    if (needPreset && applied.preset !== desired.preset) throw new PlatformBusinessRpcError("control/preset-unavailable");
    if (needModel && !modelMatches(applied)) throw new PlatformBusinessRpcError("control/model-unavailable");
    if (needPermission && applied.permission !== desired.permission) throw new PlatformBusinessRpcError("control/permission-unavailable");
  }

  private async readNewSessionTeam(active: Active, target: NewSessionDraftTarget, sessionId: string, expected?: boolean): Promise<boolean> {
    const guard = this.newSessionGuard(target, active, sessionId);
    if (active.context.mode !== "exclusive") {
      throw new PlatformBusinessRpcError("protocol/unsupported-capability", { reason: "not-exclusive" });
    }
    if (!this.state.caps.includes("session/team/get") || !this.state.caps.includes("session/team/update")) {
      throw new PlatformBusinessRpcError("protocol/unsupported-capability", { reason: "service-unavailable" });
    }
    const current = await active.rpc.request("session/team/get", { sessionId }, guard);
    guard.check();
    if (!isSessionTeamValue(current) || current.sessionId !== sessionId) throw badFrame();
    if (expected !== undefined && current.enabled !== expected) throw new PlatformBusinessRpcError("control/operation-failed", {
      reason: "readback-mismatch", requestedEnabled: expected, observedEnabled: current.enabled,
    });
    return current.enabled;
  }

  async checkNewSessionTeam(target: NewSessionDraftTarget, draft: NewSessionDraft): Promise<void> {
    if (draft.pending) throw new PlatformBusinessRpcError("operation/unknown");
    if (draft.sessionId === undefined || draft.teamEnabled === undefined) throw denied();
    await this.readNewSessionTeam(this.requireSessionRead(), target, draft.sessionId, draft.teamEnabled);
  }

  private async applyNewSessionTeam(active: Active, target: NewSessionDraftTarget, sessionId: string, desired: boolean): Promise<void> {
    if (await this.readNewSessionTeam(active, target, sessionId) === desired) return;
    const guard = this.newSessionGuard(target, active, sessionId);
    const operationId = await this.collaborationId();
    guard.check();
    let applied: unknown;
    try {
      applied = await active.rpc.request("session/team/update", { sessionId, enabled: desired, operationId }, guard);
    } catch (error) {
      if (guard.isCurrent() && error instanceof PlatformBusinessRpcError && error.details?.observedEnabled === undefined) {
        const readback = await active.rpc.request("session/team/get", { sessionId }, guard).catch(() => undefined);
        if (isSessionTeamValue(readback) && readback.sessionId === sessionId) {
          const reason = readback.enabled === desired ? "state-applied-with-error" : error.details?.reason;
          throw new PlatformBusinessRpcError(error.code, {
            ...error.details,
            observedEnabled: readback.enabled,
            requestedEnabled: desired,
            ...(reason === undefined ? {} : { reason }),
          });
        }
      }
      throw error;
    }
    guard.check();
    if (!isSessionTeamValue(applied) || applied.sessionId !== sessionId) throw badFrame();
    // Explicitly read back from host before allowing the first prompt to be sent.
    await this.readNewSessionTeam(active, target, sessionId, desired);
  }

  async sendNewSessionDraft(target: NewSessionDraftTarget, draft: NewSessionDraft, options: {
    save: (draft: NewSessionDraft) => Promise<void>;
    accepted: () => Promise<void>;
    readAttachment: (draft: DraftAttachment) => Promise<Uint8Array>;
    onUpload?: (state: AttachmentUploadState) => void;
  }): Promise<"opened" | "sent"> {
    const active = this.requireSessionRead();
    const { caps } = this.state;
    const prompt = composerPrompt(draft.text, draft.skill);
    const hasSettings = draft.model !== undefined || draft.preset !== undefined || draft.permission !== undefined;
    if (draft.teamEnabled !== undefined && (active.context.mode !== "exclusive"
      || !caps.includes("session/team/get") || !caps.includes("session/team/update"))) {
      throw new PlatformBusinessRpcError("protocol/unsupported-capability", {
        reason: active.context.mode !== "exclusive" ? "not-exclusive" : "service-unavailable",
      });
    }
    if (!caps.includes("session/send") || !caps.includes("session/list") || !(caps.includes("session/history") || caps.includes("session/subscribe"))
      || prompt.length > 4000 || (!prompt && draft.attachments.length === 0)
      || draft.attachments.length > DEFAULT_ATTACHMENT_LIMITS.maxCount
      || (draft.attachments.length > 0 && !caps.includes(CAP_ATTACHMENT))
      || (hasSettings && !(caps.includes("session/settings/get") && caps.includes("session/settings/update")))
      || (draft.preset !== undefined && !isValidPresetId(draft.preset))
      || (draft.permission !== undefined && !isValidPermissionId(draft.permission))
      || (draft.skill && !caps.includes("skill/list"))) throw denied();
    let prepared = await this.prepareNewSession(target, draft, options.save);
    const sessionId = prepared.sessionId;
    const guard = this.newSessionGuard(target, active, sessionId);
    if (draft.skill && !(await this.listNewSessionSkills(target, sessionId))
      .some(skill => skill.name === draft.skill && !skill.commandConflict)) throw new PlatformBusinessRpcError("skill/unavailable");
    await this.applyNewSessionSettings(active, target, sessionId, { model: draft.model, preset: draft.preset, permission: draft.permission });
    if (draft.teamEnabled !== undefined) {
      try {
        await this.applyNewSessionTeam(active, target, sessionId, draft.teamEnabled);
      } catch (error) {
        if (error instanceof PlatformBusinessRpcError) throw new NewSessionTeamError(error.code, error.details);
        throw error;
      }
    }
    const uploaded: DraftAttachment[] = [];
    for (let item of draft.attachments) {
      guard.check();
      try {
        const bytes = await options.readAttachment(item);
        guard.check();
        const upload = (attachment: DraftAttachment) => this.uploadToSession(active, sessionId, attachment, bytes, guard, options.onUpload, true);
        let receipt: UploadedAttachment;
        try {
          receipt = await upload(item);
        } catch (error) {
          if (!(error instanceof PlatformBusinessRpcError) || error.code !== "attachment/expired") throw error;
          const renewed = { ...item, localId: makeAttachmentLocalId() };
          prepared = { ...prepared, attachments: prepared.attachments.map(row => row.localId === item.localId ? renewed : row) };
          item = renewed;
          await options.save(prepared);
          guard.check();
          receipt = await upload(item);
        }
        uploaded.push({ ...item, attachmentId: receipt.attachmentId });
      } catch (error) {
        options.onUpload?.({ localId: item.localId, progress: 0, status: "failed" });
        throw error;
      }
    }
    const content = sendContent(buildSendContent(prompt, uploaded));
    await this.runNewSessionMutation(target, prepared, "send", guard, options.save,
      operationId => this.submitMessage(active, sessionId, operationId, content, "queue", guard.isCurrent));
    await options.accepted();
    return this.openSentNewSession(target, active, sessionId);
  }

  async executeNewSessionCommand(target: NewSessionDraftTarget, draft: NewSessionDraft, name: string, args: string | undefined,
    save: (draft: NewSessionDraft) => Promise<void>): Promise<CommandExecuteValue> {
    const active = this.requireSessionRead();
    const { sessionId } = draft;
    const hasSettings = draft.model !== undefined || draft.preset !== undefined || draft.permission !== undefined;
    if (sessionId === undefined || !this.state.caps.includes("command/execute")
      || (hasSettings && !(this.state.caps.includes("session/settings/get") && this.state.caps.includes("session/settings/update")))
      || (draft.preset !== undefined && !isValidPresetId(draft.preset))
      || (draft.permission !== undefined && !isValidPermissionId(draft.permission))) throw denied();
    const guard = this.newSessionGuard(target, active, sessionId);
    const command = (await this.listNewSessionCommands(target, sessionId)).find(item => item.name === name);
    if (!command || command.attachments) throw denied();
    await this.applyNewSessionSettings(active, target, sessionId, { model: draft.model, preset: draft.preset, permission: draft.permission });
    const result = await this.runNewSessionMutation(target, draft, "command", guard, save, async operationId => {
      const response = await active.rpc.request("command/execute", {
        sessionId, operationId, requestId: operationId.slice(4), name, ...(args?.trim() ? { args: args.trim() } : {}),
      }, guard);
      if ((response?.kind !== "success" && response?.kind !== "error") || (response.text !== undefined && typeof response.text !== "string")) throw badFrame();
      return response;
    });
    await save(draft);
    return result;
  }

  async checkNewSessionOperation(target: NewSessionDraftTarget, draft: NewSessionDraft, save: (draft: NewSessionDraft) => Promise<void>,
    accepted: () => Promise<void>): Promise<"opened" | "sent" | "confirmed" | "failed" | "unknown"> {
    const active = this.requireSessionRead();
    const guard = this.newSessionGuard(target, active, draft.sessionId);
    if (!draft.pending || active.context.mode !== "shared") return "unknown";
    const { kind, operationId } = draft.pending;
    const result = businessRecord(await active.rpc.request("session/operation/get", { operationId }, guard));
    guard.check();
    if (result?.operationId !== operationId) throw badFrame();
    const { pending: _pending, ...editable } = draft;
    if (result.status === "failed") { await save(editable); return "failed"; }
    if (result.status !== "committed") return "unknown";
    const { sessionId } = result;
    if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 512
      || (kind !== "create" && sessionId !== draft.sessionId)) throw badFrame();
    if (kind === "send") {
      await accepted();
      return this.openSentNewSession(target, active, sessionId);
    }
    await save({ ...editable, sessionId });
    return "confirmed";
  }

  private async openSentNewSession(target: NewSessionDraftTarget, active: Active, sessionId: string): Promise<"opened" | "sent"> {
    if (this.active !== active || !active.isCurrent() || !this.canAccessNewSessionDraft(target)) return "sent";
    const selection = this.historyGeneration;
    try {
      await this.listSessions();
      if (this.historyGeneration === selection && this.state.sessionId === null && this.hasSession(active, sessionId)) {
        await this.openHistory(sessionId);
      }
    } catch { /* The receipt is confirmed and a later list refresh can locate the session. */ }
    return this.active === active && this.state.sessionId === sessionId ? "opened" : "sent";
  }

  private checkSessionWorkspace(workspaceId: string | null): void {
    const { canCreate, caps, workspaces } = this.state;
    if (!canCreate || (caps.includes(CAP_WORKSPACE_LIST) && workspaces === null)) throw denied();
    if (workspaceId === null ? workspaces?.length : !workspaces?.some(row => row.workspaceId === workspaceId)) throw denied();
  }

  async createSession(): Promise<string> {
    const active = this.requireActive();
    const { workspaceId } = this.state;
    const selection = this.historyGeneration;
    const check = () => {
      this.requireActive(active);
      if (this.historyGeneration !== selection || this.state.workspaceId !== workspaceId) throw denied();
      this.checkSessionWorkspace(workspaceId);
    };
    check();
    const operationId = await this.operationId();
    check();
    const sessionId = await this.requestSessionCreate(active, workspaceId, operationId);
    this.requireActive(active);
    return sessionId;
  }

  private async requestSessionCreate(active: Active, workspaceId: string | null, operationId: string,
    request?: { isCurrent: () => boolean }, agentPreset?: string): Promise<string> {
    // Recheck after asynchronous operation-ID and pending-draft persistence.
    this.checkSessionWorkspace(workspaceId);
    const result = await active.rpc.request("session/create", {
      ...(workspaceId === null ? { allowUngrouped: true } : { workspaceId }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
      operationId,
    }, request);
    if (typeof result?.sessionId !== "string" || result.sessionId.length === 0 || result.sessionId.length > 512) throw badFrame();
    return result.sessionId;
  }

  async sendFirstMessage(message: string): Promise<"opened" | "sent"> {
    const active = this.requireSessionRead();
    const { workspaceId, caps } = this.state;
    const text = message.trim();
    if (!caps.includes("session/send") || !caps.includes("session/list") ||
      !(caps.includes("session/history") || caps.includes("session/subscribe")) || !text || text.length > 4000) throw denied();
    const generation = this.historyGeneration;
    const draftIsCurrent = () => this.active === active && active.isCurrent() &&
      this.historyGeneration === generation && this.state.workspaceId === workspaceId;
    const id = await this.createSession();
    const canSend = () => this.active === active && active.isCurrent() &&
      !active.retiredSessions.has(id) && this.state.caps.includes("session/send");
    if (!draftIsCurrent() || !canSend()) throw lostSession();
    const operationId = await this.operationId();
    if (!draftIsCurrent() || !canSend()) throw lostSession();

    // The create receipt identifies the new session. The host hides it from
    // the normal list while blank and still checks access on session/send.
    await this.submitMessage(active, id, operationId, [{ type: "text", text }], "queue", canSend);
    if (!draftIsCurrent()) return "sent";
    try {
      await this.listSessions();
      if (draftIsCurrent() && visiblePlatformSessions(this.state)?.some((row) => row.sessionId === id)) {
        await this.openHistory(id);
      }
    } catch {
      // The host already accepted the message. Chat can show a history error
      // if it opened, and the list can be refreshed if it did not.
    }
    return this.active === active && this.state.sessionId === id ? "opened" : "sent";
  }

  async forkSession(sessionId: string, source: "chat" | "list" = "chat", atSeq?: number): Promise<string> {
    const active = this.requireSessionRead();
    if (!this.state.canFork) throw denied();
    const guard = this.selection(active, sessionId, source === "chat");
    if (atSeq !== undefined && (!Number.isSafeInteger(atSeq) || atSeq < 0)) throw badFrame();
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/fork", {
      sessionId, operationId, ...(atSeq === undefined ? {} : { atSeq }),
    }, guard.request), true);
    guard.check();
    if (typeof result?.sessionId !== "string" || result.sessionId === "" || result.sessionId === sessionId) throw badFrame();
    return result.sessionId;
  }

  async sendMessage(
    message: string | readonly SendContentPart[],
    mode: "queue" | "steer" = "queue",
    options?: { clearDraft?: boolean },
  ): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId, history } = this.state;
    if (!this.state.caps.includes("session/send")) throw denied();
    if (sessionId === null || history === null || (mode !== "queue" && mode !== "steer")) throw unavailable();
    const content = sendContent(message);
    const guard = this.selection(active, sessionId);
    const settings = this.options.settings;
    const authorization = settings ? this.chatDraftAuthorization(active) : null;
    const storage = settings && authorization ? existingDraftStorage(settings) : null;
    const key = draftKey(platformScopeKey(active.identity), sessionId);
    const clearDraft = options?.clearDraft !== false;
    const send = async () => {
      guard.check();
      const operationId = await this.operationId();
      guard.check();
      await guard.settle(this.submitMessage(active, sessionId, operationId, content, mode, guard.request.isCurrent), true);
      // An acknowledged send clears the preceding draft even if its socket has closed.
      if (clearDraft && authorization?.isCurrent() && !active.retiredSessions.has(sessionId)) await storage?.clear(key).catch(() => {});
      guard.check();
    };
    if (storage && clearDraft) await storage.run(key, send);
    else await send();
  }

  private async submitMessage(active: Active, sessionId: string, operationId: string, content: SendContentPart[],
    mode: "queue" | "steer", isCurrent: () => boolean): Promise<void> {
    const result = await active.rpc.request("session/send", {
      sessionId, operationId, requestId: operationId.slice(4), mode, content,
    }, { sessionId, isCurrent });
    if (result?.accepted !== true) throw badFrame();
  }

  private chatDraftAuthorization(active: Active) {
    const { account } = this.options;
    const { identity } = active;
    const login = account.getAuthorizedSession();
    if (login === null || login.accountId !== identity.accountId) return null;
    const isCurrent = () => {
      const current = account.getAuthorizedSession();
      const scope = account.getScope();
      return current !== null && current.accountId === identity.accountId && current.loginSessionId === login.loginSessionId
        && current.deviceKeyFingerprint === login.deviceKeyFingerprint && scope !== null && platformScopeMatches(scope, identity);
    };
    return isCurrent() ? { loginSessionId: login.loginSessionId, isCurrent } : null;
  }

  /** Stage an edit while the composer owns a live session. Only the local I/O is delayed. */
  async saveDraft(sessionId: string, text: string, attachments: readonly DraftAttachment[] = [],
    owner?: NonNullable<PlatformBusinessState["active"]>, skill?: string, debounceMs = 0): Promise<void> {
    const store = this.options.settings;
    const active = this.active;
    if (!store || !active || !this.hasSession(active, sessionId)) return;
    if (owner ? active.identity !== owner : this.state.sessionId !== sessionId) return;
    const authorization = this.chatDraftAuthorization(active);
    if (authorization === null) return;
    const kept: PersistedDraftAttachment[] = [];
    for (const item of attachments) {
      if (item.attachmentId === undefined) continue;
      if ((item.kind !== "image" && item.kind !== "file") || item.attachmentId.length === 0 || item.attachmentId.length > 200) throw unavailable();
      kept.push({ attachmentId: item.attachmentId, kind: item.kind, ...(item.name ? { name: item.name } : {}) });
    }
    if (kept.length > 8 || text.length > 4000 || (skill !== undefined && !isDraftSkillName(skill))) throw unavailable();
    await existingDraftStorage(store).save(draftKey(platformScopeKey(active.identity), sessionId),
      { text, attachments: kept, ...(skill === undefined ? {} : { skill }) }, authorization.loginSessionId,
      () => authorization.isCurrent() && !active.retiredSessions.has(sessionId), debounceMs);
  }

  async loadDraft(sessionId = this.state.sessionId): Promise<PersistedDraft | null> {
    const store = this.options.settings;
    const active = this.active;
    if (!store || !active || sessionId === null || this.state.sessionId !== sessionId) return null;
    const guard = this.selection(active, sessionId);
    const authorization = this.chatDraftAuthorization(active);
    if (authorization === null) return null;
    return existingDraftStorage(store).read(draftKey(platformScopeKey(active.identity), sessionId), authorization.loginSessionId,
      () => authorization.isCurrent() && guard.request.isCurrent());
  }

  /** Remember the oldest loaded seq so the next open can page back to it. */
  async noteReadingPosition(seq: number): Promise<void> {
    const store = this.options.settings;
    const active = this.active;
    const sessionId = this.state.sessionId;
    if (!store || !active || sessionId === null || !this.hasSession(active, sessionId) || !Number.isSafeInteger(seq) || seq < 0) return;
    await store.set(readingPositionKey(platformScopeKey(active.identity), sessionId), encodeReadingPosition({ sessionId, seq }));
  }

  private async restoreReading(active: Active, reducer: ChatReducer, guard: ReturnType<PlatformBusinessStore["selection"]>,
    isCurrent: () => boolean): Promise<void> {
    const store = this.options.settings;
    if (!store || !this.state.caps.includes("session/history") || !reducer.getState().hasMore) return;
    const { sessionId } = reducer.getState();
    const position = parseReadingPosition(await store.get(readingPositionKey(platformScopeKey(active.identity), sessionId)), sessionId);
    guard.check();
    if (position === null) return;
    for (let beforeSeq = reducer.getHistoryBeforeSeq(); beforeSeq !== null && beforeSeq > position.seq;
      beforeSeq = reducer.getHistoryBeforeSeq()) {
      if (!await this.prependOlderHistory(active, reducer, guard, isCurrent)) return;
    }
  }

  async searchSessions(query: string, cursor?: string): Promise<{ items: PlatformBusinessSession[]; hasMore: boolean; nextCursor?: string }> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("session/search")) throw denied();
    const text = query.trim();
    if (text.length === 0 || text.length > 200) throw unavailable();
    const filter = this.state.archivedFilter;
    const result = await active.rpc.request("session/search", {
      query: text,
      ...(filter === "hide" ? {} : { archived: filter }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    this.requireActive(active);
    if (!Array.isArray(result?.items) || typeof result.hasMore !== "boolean") throw badFrame();
    if (result.nextCursor !== undefined && typeof result.nextCursor !== "string") throw badFrame();
    const items = result.items.map((row: unknown) => {
      const item = businessRecord(row);
      if (typeof item?.sessionId !== "string" || item.sessionId === "") throw badFrame();
      if (active.retiredSessions.has(item.sessionId)) throw lostSession();
      return sessionSummary(item);
    });
    const known = new Map((this.state.sessions ?? []).map((row) => [row.sessionId, row]));
    for (const item of items) known.set(item.sessionId, item);
    this.publish({ ...this.state, sessions: [...known.values()] });
    return { items, hasMore: result.hasMore, ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }) };
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("session/rename") || !this.hasSession(active, sessionId)) throw denied();
    const next = title.trim();
    if (next.length === 0 || next.length > 200) throw unavailable();
    const operationId = await this.operationId();
    const result = await active.rpc.request("session/rename", { sessionId, title: next, operationId });
    this.requireActive(active);
    if (typeof result?.title !== "string") throw badFrame();
    const sessions = this.state.sessions?.map((row) => row.sessionId === sessionId ? { ...row, title: result.title } : row) ?? null;
    this.options.recent?.renameSession(active.identity, sessionId, result.title);
    this.publish({ ...this.state, sessions });
  }

  async archiveSession(sessionId: string): Promise<void> {
    await this.organize(sessionId, "session/archive", {});
  }

  async unarchiveSession(sessionId: string): Promise<void> {
    await this.organize(sessionId, "session/unarchive", {});
  }

  async pinSession(sessionId: string): Promise<void> {
    await this.organize(sessionId, "session/pin", {});
  }

  async unpinSession(sessionId: string): Promise<void> {
    await this.organize(sessionId, "session/unpin", {});
  }

  async reorderSession(sessionId: string, beforeSessionId?: string): Promise<void> {
    await this.organize(sessionId, "session/reorder", beforeSessionId === undefined ? {} : { beforeSessionId });
  }

  private async organize(sessionId: string, method: "session/archive" | "session/unarchive" | "session/pin" | "session/unpin" | "session/reorder", extra: { beforeSessionId?: string }): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes(method) || !this.hasSession(active, sessionId)) throw denied();
    const operationId = await this.operationId();
    if (method === "session/reorder") await active.rpc.request(method, { sessionId, operationId, ...extra });
    else await active.rpc.request(method, { sessionId, operationId });
    this.requireActive(active);
    if (this.state.caps.includes("session/list")) await this.listSessions();
  }

  async updateQueue(itemId: string, action: QueueItemAction, expected?: QueuedMessageView): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (!this.state.caps.includes(CAP_SESSION_QUEUE) || sessionId === null) throw denied();
    if (itemId.trim().length === 0) throw unavailable();
    const normalized = queueAction(action);
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const queue = this.chatReducer?.getState().queue;
    const item = queue?.status === "ready" && queue.items.find(row => row.id === itemId);
    if (!item || (normalized.kind === "edit" && !item.textOnly)
      || (expected && (item.id !== expected.id || item.target !== expected.target || item.text !== expected.text
        || item.textOnly !== expected.textOnly))) {
      throw new PlatformBusinessRpcError("session/queue-item-not-found");
    }
    const result = await guard.settle(active.rpc.request("session/queue/update", {
      sessionId, operationId, itemId, action: normalized,
    }, guard.request), true);
    guard.check();
    if (result?.accepted !== true) throw badFrame();
  }

  private queueRecovery = false;

  private recoverQueue(): void {
    if (this.queueRecovery || !this.state.caps.includes("session/projections")) return;
    this.queueRecovery = true;
    void this.refreshProjections().catch(() => undefined).finally(() => { this.queueRecovery = false; });
  }

  /** Replace the open chat's queue and other projections from `session/projections`. */
  async refreshProjections(): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId, chat } = this.state;
    if (!this.state.caps.includes("session/projections") || sessionId === null || chat === null || chat.sessionId !== sessionId) return;
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("session/projections", { sessionId }, guard.request), true);
    guard.check();
    const asOfSeq = chat.projectionAsOfSeq ?? chat.cursor;
    this.applyChat((reducer) => reducer.applyProjections(projectionEnvelope(result, asOfSeq)), true);
  }

  /**
   * Upload one draft and return the committed attachment. The draft `localId` is the
   * upload id, so a later call with the same id resumes at the bridge `nextIndex`.
   */
  async uploadAttachment(draft: DraftAttachment, bytes: Uint8Array, onProgress?: (state: AttachmentUploadState) => void): Promise<UploadedAttachment> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes(CAP_ATTACHMENT)) throw denied();
    const guard = this.selection(active, sessionId);
    return guard.settle(this.uploadToSession(active, sessionId, draft, bytes, {
      check: guard.check, isCurrent: guard.request.isCurrent,
    }, onProgress), true);
  }

  private async uploadToSession(active: Active, sessionId: string, draft: DraftAttachment, bytes: Uint8Array,
    guard: { check: () => void; isCurrent: () => boolean }, onProgress?: (state: AttachmentUploadState) => void,
    recoverCommit = false): Promise<UploadedAttachment> {
    const controller = new AbortController();
    this.attachmentStops.set(draft.localId, controller);
    try {
      return await runAttachmentUpload({
        sessionId,
        draft,
        bytes,
        limitChunkBytes: DEFAULT_LIMITS.attachmentChunkBytes,
        isAborted: () => controller.signal.aborted,
        onProgress,
        recoverCommit,
        request: async (method, args) => {
          guard.check();
          const result = await active.rpc.request(method, args as never, { sessionId, isCurrent: guard.isCurrent });
          guard.check();
          return result;
        },
      });
    } finally {
      if (this.attachmentStops.get(draft.localId) === controller) this.attachmentStops.delete(draft.localId);
    }
  }

  /** Cancel a local upload and ask the bridge to drop its staged bytes. */
  async abortAttachment(uploadId: string): Promise<void> {
    this.attachmentStops.get(uploadId)?.abort();
    const active = this.active;
    const { sessionId } = this.state;
    if (active === null || sessionId === null || !active.isCurrent() || !this.state.caps.includes(CAP_ATTACHMENT)) return;
    await active.rpc.request("attachment/abort", { uploadId }).catch(() => undefined);
  }

  async stopSession(isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId, history, chat, caps } = this.state;
    if (sessionId === null || !history || !caps.includes("session/stop")) throw denied();
    const guard = this.selection(active, sessionId);
    const reducer = this.chatReducer;
    const sameTurn = () => {
      if (!caps.includes("session/subscribe")) return this.state.history === history && latestTurnRunning(history) === true;
      if (!this.state.following || !reducer || this.chatReducer !== reducer || !chat) return false;
      // The reducer may have advanced before the next coalesced UI publication.
      const live = reducer.getState();
      if (live.turnBoundary !== chat.turnBoundary) return false;
      if (live.turnBoundary?.running) return true;
      if (live.streaming) return live.streaming.attemptId === chat.streaming?.attemptId
        && live.streaming.startedAfterSeq >= (live.turnBoundary?.seq ?? 0);
      return !live.turnBoundary && !chat.streaming && chatTurnActive(live);
    };
    if (!isCurrent() || !sameTurn()) throw unavailable();
    const operationId = await this.operationId();
    guard.check();
    if (!isCurrent() || !sameTurn()) throw unavailable();
    const result = await guard.settle(active.rpc.request("session/stop", { sessionId, operationId }, guard.request), true);
    guard.check();
    if (result?.accepted !== true) throw badFrame();
    if (sameTurn()) this.applyChat((chat) => chat.noteStopAccepted(), true);
  }

  private async checkPendingOperations(active: Active, snapshot: ReadonlyMap<string, PendingItem>): Promise<void> {
    if (active.pendingStorageUnavailable || !canCheckPendingOperation(active.connection, this.state.caps)) return;
    const receipts = Object.values(this.state.pendingSettlements).filter(row => row.operationId &&
      ["closed-unconfirmed", "queued", "submitted"].includes(row.status) && this.hasSession(active, row.sessionId));
    // The original id is read-only. Missing, late or mismatched evidence leaves the lock intact.
    const check = async (row: PendingSettlementRecord) => {
      const { key, sessionId, operationId } = row;
      const isCurrent = () => {
        const card = active.pendingChanges?.get(key) ?? snapshot.get(key);
        return this.hasSession(active, sessionId) && this.state.pendingSettlements[key] === row
          && (!card?.interactionKey || card.interactionKey === row.interactionKey);
      };
      if (!operationId || !isCurrent()) return;
      const result = await active.rpc.request("session/operation/get", { operationId }, { sessionId, isCurrent }).catch(() => null);
      const status = pendingOperationResult(result, row);
      if (!status || !isCurrent()) return;
      const receipt: PendingSettlementRecord = { ...row, status, updatedAt: this.options.account.sampleTrustedTime().now,
        detail: status === "settled" ? "电脑端已确认原操作结算" : "原操作冲突，请在电脑端核实" };
      this.publish({ ...this.state, pendingSettlements: withPendingSettlement(this.state.pendingSettlements, receipt) });
    };
    for (let start = 0; start < receipts.length; start += 4) {
      await Promise.all(receipts.slice(start, start + 4).map(check));
    }
  }

  async refreshPending(): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("pending/list")) return;
    if (active.pendingSync) return active.pendingSync;
    const changes = new Map<string, PendingItem | null>();
    active.pendingChanges = changes;
    active.pendingSync = active.rpc.request("pending/list", {}).then(async (result) => {
      this.requireActive(active);
      if (!Array.isArray(result?.items)) throw badFrame();
      const pending = new Map<string, PendingItem>();
      for (const value of result.items) {
        const item = parsePending(value);
        if (item !== null) pending.set(pendingKey(item), item);
      }
      await this.checkPendingOperations(active, pending);
      this.requireActive(active);
      // Frames observed during the round trip take precedence over the older snapshot.
      for (const [key, item] of changes) {
        if (item === null) {
          const receipt = this.state.pendingSettlements[key];
          if (receipt?.sessionId === "") {
            // Older bridges may send a close before its list resolves, without a session ID.
            // Invalidate the stale read without attributing a decision to a guessed session.
            for (const [candidate, row] of pending) {
              if (row.kind === receipt.kind && row.pendingId === receipt.pendingId &&
                (!receipt.interactionKey || receipt.interactionKey === row.interactionKey)) pending.delete(candidate);
            }
          } else pending.delete(key);
        }
        else pending.set(key, item);
      }
      const now = this.options.account.sampleTrustedTime().now;
      const nextPending: PendingItem[] = [];
      const liveKeys = new Set<string>();
      const nextSettlements: Record<string, PendingSettlementRecord> = { ...this.state.pendingSettlements };
      let settlementsChanged = false;
      for (const item of pending.values()) {
        if (!this.hasSession(active, item.sessionId)) continue;
        const key = pendingKey(item);
        liveKeys.add(key);
        const settlement = nextSettlements[key];
        if (active.pendingStorageUnavailable || (settlement && isNonAnswerableSettlement(settlement.status))) {
          nextPending.push({ ...item, answerable: false });
        } else {
          nextPending.push(item);
        }
      }
      for (const [key, settlement] of Object.entries(nextSettlements)) {
        if (liveKeys.has(key)) continue;
        if (settlement.operationId && settlement.status === "settled" && this.hasSession(active, settlement.sessionId)) {
          void this.options.pendingOperations.settle(active.connection, { ...settlement, operationId: settlement.operationId }).catch(() => {});
        }
        if (settlement.sessionId !== "" && active.retiredSessions.has(settlement.sessionId)) {
          delete nextSettlements[key];
          settlementsChanged = true;
          continue;
        }
        // Vanishing from pending/list without interaction/closed NEVER proves settlement.
        if (settlement.status === "submitted" || settlement.status === "queued") {
          nextSettlements[key] = {
            ...settlement,
            status: "closed-unconfirmed",
            detail: "已不在待处理列表，状态待核实，请查看原会话",
            updatedAt: now,
          };
          settlementsChanged = true;
        }
      }
      this.publish({
        ...this.state,
        pending: nextPending,
        ...(settlementsChanged ? { pendingSettlements: nextSettlements } : {}),
      });
    }).finally(() => {
      active.pendingChanges = undefined;
      active.pendingSync = undefined;
    });
    return active.pendingSync;
  }

  async respondPending(sessionId: string, pendingId: string, answer:
    | { kind: "approval"; value: MethodArgsMap["approval/respond"]["value"] }
    | { kind: "question"; answers: MethodArgsMap["question/respond"]["answers"] }): Promise<RespondValue> {
    const active = this.requireSessionRead();
    const guard = this.selection(active, sessionId);
    if (active.pendingStorageUnavailable) throw new PlatformBusinessRpcError("interaction/storage");
    const key = pendingKey({ sessionId, kind: answer.kind, pendingId });
    const existingSettlement = this.state.pendingSettlements[key];
    if (existingSettlement && isNonAnswerableSettlement(existingSettlement.status)) {
      if (existingSettlement.status === "expired") {
        throw new PlatformBusinessRpcError("interaction/expired");
      }
      if (existingSettlement.status === "revoked") {
        throw new PlatformBusinessRpcError("interaction/revoked");
      }
      if (existingSettlement.status === "closed-unconfirmed") {
        throw new PlatformBusinessRpcError("interaction/unavailable");
      }
      throw new PlatformBusinessRpcError("interaction/conflict");
    }
    const pending = this.state.pending.find((item) => item.sessionId === sessionId && item.pendingId === pendingId && item.kind === answer.kind);
    if (!pending) throw denied();
    const trustedNow = this.options.account.sampleTrustedTime().now;
    if (pending.expiresAt !== undefined && pending.expiresAt <= trustedNow) {
      const expiredRecord: PendingSettlementRecord = {
        key,
        pendingId,
        sessionId,
        kind: answer.kind,
        ...(pending.interactionKey === undefined ? {} : { interactionKey: pending.interactionKey }),
        status: "expired",
        detail: "请求已过期，请刷新原会话",
        updatedAt: trustedNow,
      };
      const disabledPending = this.state.pending.map((row) => pendingKey(row) === key ? { ...row, answerable: false } : row);
      this.publish({
        ...this.state,
        pending: disabledPending,
        pendingSettlements: withPendingSettlement(this.state.pendingSettlements, expiredRecord),
      });
      throw new PlatformBusinessRpcError("interaction/expired");
    }
    if (pending.answerable !== true) throw denied();
    if (answer.kind === "approval") {
      if (answer.value !== "allowed-once" && answer.value !== "rejected") {
        throw new PlatformBusinessRpcError("protocol/args-invalid");
      }
    } else if (pending.kind === "question") {
      const validation = validateQuestionAnswers(pending.questions as QuestionItem[], answer.answers);
      if (!validation.ok) throw new PlatformBusinessRpcError("protocol/args-invalid");
    } else {
      throw denied();
    }
    const interactionKey = pending.interactionKey;
    const submittingRecord: PendingSettlementRecord = {
      key,
      pendingId,
      sessionId,
      kind: answer.kind,
      ...(interactionKey === undefined ? {} : { interactionKey }),
      status: "submitting",
      detail: "正在提交至电脑端…",
      updatedAt: trustedNow,
    };
    this.publish({
      ...this.state,
      pendingSettlements: withPendingSettlement(this.state.pendingSettlements, submittingRecord),
    });
    let reserved: (PendingSettlementRecord & { operationId: string }) | undefined;
    let dispatched = false;
    try {
      const operationId = await this.operationId();
      guard.check();
      await this.options.pendingOperations.reserve(active.connection, submittingRecord, operationId, () =>
        guard.request.isCurrent() && this.state.pendingSettlements[key] === submittingRecord);
      reserved = { ...submittingRecord, operationId };
      guard.check();
      const postOpSettlement = this.state.pendingSettlements[key];
      if (postOpSettlement !== submittingRecord) {
        if (postOpSettlement?.status === "expired") throw new PlatformBusinessRpcError("interaction/expired");
        if (postOpSettlement?.status === "revoked") throw new PlatformBusinessRpcError("interaction/revoked");
        if (postOpSettlement?.status === "closed-unconfirmed") throw new PlatformBusinessRpcError("interaction/unavailable");
        throw new PlatformBusinessRpcError("interaction/conflict");
      }
      const livePending = this.state.pending.find((item) => item.sessionId === sessionId && item.pendingId === pendingId && item.kind === answer.kind);
      const nowAfterOp = this.options.account.sampleTrustedTime().now;
      if (!livePending || livePending.interactionKey !== interactionKey || livePending.createdAt !== pending.createdAt
        || livePending.callId !== pending.callId) throw new PlatformBusinessRpcError("interaction/conflict");
      if (livePending.expiresAt !== undefined && livePending.expiresAt <= nowAfterOp) {
        const expiredRecord: PendingSettlementRecord = {
          key,
          pendingId,
          sessionId,
          kind: answer.kind,
          ...(interactionKey === undefined ? {} : { interactionKey }),
          status: "expired",
          detail: "请求已过期，请刷新原会话",
          updatedAt: nowAfterOp,
        };
        this.publish({
          ...this.state,
          pending: this.state.pending.map((row) => pendingKey(row) === key ? { ...row, answerable: false } : row),
          pendingSettlements: withPendingSettlement(this.state.pendingSettlements, expiredRecord),
        });
        throw new PlatformBusinessRpcError("interaction/expired");
      }
      if (livePending.answerable !== true) throw denied();

      this.publish({ ...this.state, pendingSettlements: withPendingSettlement(this.state.pendingSettlements, reserved) });
      guard.check();
      if (this.state.pendingSettlements[key] !== reserved) throw new PlatformBusinessRpcError("interaction/conflict");
      dispatched = true;
      const response = await guard.settle(answer.kind === "approval"
        ? active.rpc.request("approval/respond", { sessionId, pendingId, value: answer.value, operationId }, guard.request)
        : active.rpc.request("question/respond", { sessionId, pendingId, answers: answer.answers, operationId }, guard.request));
      guard.check();
      const settleState = response?.settleState;
      if (response?.submitted !== true || (settleState !== "submitted" && settleState !== "queued" && settleState !== "settled")) {
        throw badFrame();
      }
      const settledAt = this.options.account.sampleTrustedTime().now;
      const currentSettlement = this.state.pendingSettlements[key];
      if (settleState === "settled") {
        active.pendingChanges?.set(key, null);
        const nextPending = this.state.pending.filter((row) => pendingKey(row) !== key);
        const preserveRacedTerminal = currentSettlement !== undefined && currentSettlement.status !== "submitting";
        const nextSettlements = preserveRacedTerminal
          ? this.state.pendingSettlements
          : withPendingSettlement(this.state.pendingSettlements, {
              key,
              pendingId,
              sessionId,
              kind: answer.kind,
              ...(interactionKey === undefined ? {} : { interactionKey }),
              status: "settled",
              detail: "电脑端已确认结算",
              updatedAt: settledAt,
            });
        this.publish({ ...this.state, pending: nextPending, pendingSettlements: nextSettlements });
        void this.options.pendingOperations.settle(active.connection, reserved).catch(() => {});
      } else if (currentSettlement?.status === "submitting") {
        const currentCard = this.state.pending.find((row) => pendingKey(row) === key);
        const disabledCard = currentCard ? { ...currentCard, answerable: false } : undefined;
        if (disabledCard) active.pendingChanges?.set(key, disabledCard);
        const nextPending = disabledCard
          ? this.state.pending.map((row) => pendingKey(row) === key ? disabledCard : row)
          : this.state.pending;
        const detail = settleState === "queued"
          ? "已进入电脑端后续队列，等待结算…"
          : "已提交，等待电脑端结算确认…";
        const nextSettlements = withPendingSettlement(this.state.pendingSettlements, {
          key,
          operationId,
          pendingId,
          sessionId,
          kind: answer.kind,
          ...(interactionKey === undefined ? {} : { interactionKey }),
          status: settleState,
          detail,
          updatedAt: settledAt,
        });
        this.publish({ ...this.state, pending: nextPending, pendingSettlements: nextSettlements });
      }
      return response;
    } catch (error) {
      const code = error instanceof PlatformBusinessRpcError ? error.code : undefined;
      if (reserved && (!dispatched || code === "interaction/expired" || code === "interaction/revoked")) {
        void this.options.pendingOperations.settle(active.connection, reserved).catch(() => {});
      }
      if (this.active === active && active.isCurrent() && !active.retiredSessions.has(sessionId)
        && this.state.pendingSettlements[key]?.status === "submitting") {
        const mapped = mapRespondErrorSettlement(code, dispatched);
        if (mapped.status === "closed-unconfirmed" && !canCheckPendingOperation(active.connection, this.state.caps)) {
          mapped.detail = "电脑不支持原操作查询，请在电脑端核实，不能重复提交";
        }
        const failedAt = this.options.account.sampleTrustedTime().now;
        const nextPending = mapped.disable
          ? this.state.pending.map((row) => pendingKey(row) === key ? { ...row, answerable: false } : row)
          : this.state.pending;
        this.publish({
          ...this.state,
          pending: nextPending,
          pendingSettlements: withPendingSettlement(this.state.pendingSettlements, {
            key,
            ...(dispatched && reserved && { operationId: reserved.operationId }),
            pendingId,
            sessionId,
            kind: answer.kind,
            ...(interactionKey === undefined ? {} : { interactionKey }),
            status: mapped.status,
            detail: mapped.detail,
            updatedAt: failedAt,
          }),
        });
        if (mapped.refresh) void this.refreshPending().catch(() => {});
      }
      throw error;
    }
  }

  async loadGoal(): Promise<SessionGoalValue> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("session/goal/get")) throw denied();
    const guard = this.selection(active, sessionId);
    const generation = ++this.goalReadGeneration;
    const result = await guard.settle(active.rpc.request("session/goal/get", { sessionId }, guard.request), true);
    guard.check();
    const goal = parseGoal(result);
    if (generation === this.goalReadGeneration) this.publish({ ...this.state, goal });
    return goal;
  }

  async updateGoal(action: SessionGoalAction, expected?: { id: string; revision: number }): Promise<SessionGoalValue> {
    const active = this.requireSessionRead();
    const { sessionId, goal } = this.state;
    if (sessionId === null || goal?.goal == null || !this.state.caps.includes("session/goal/update")) throw denied();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const current = this.state.goal?.goal;
    const reference = expected ?? goal.goal;
    if (current == null || current.id !== reference.id || current.revision !== reference.revision) throw new PlatformBusinessRpcError("goal/stale-revision");
    const result = await guard.settle(active.rpc.request("session/goal/update", {
      sessionId, ref: { id: current.id, revision: current.revision }, action, operationId,
    }, guard.request), true);
    guard.check();
    const next = parseGoal(result);
    this.goalReadGeneration += 1;
    this.publish({ ...this.state, goal: next });
    return next;
  }

  private collaboration(method: "session/timeline/get" | "session/timeline/update" | "session/team/get" | "session/team/update" | "session/activity/send") {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    const supported = () => this.state.caps.includes(method)
      && (method !== "session/timeline/update" || this.state.caps.includes("session/timeline/get"))
      && (method !== "session/team/update" || this.state.caps.includes("session/team/get"));
    if (active.context.mode !== "exclusive" || sessionId === null || !supported()) throw denied();
    const guard = this.selection(active, sessionId);
    const check = () => {
      guard.check();
      if (!supported()) throw denied();
    };
    return { active, sessionId, request: guard.request, check };
  }

  async refreshTimeline(): Promise<SessionTimelineValue> {
    const { active, sessionId, request, check } = this.collaboration("session/timeline/get");
    const generation = ++this.timelineReadGeneration;
    const timeline = await active.rpc.request("session/timeline/get", { sessionId }, request);
    check();
    if (!isSessionTimelineValue(timeline) || timeline.sessionId !== sessionId) throw badFrame();
    if (generation === this.timelineReadGeneration) this.publish({ ...this.state, timeline });
    return timeline;
  }

  async updateTimeline(action: TimelineAction): Promise<SessionTimelineValue> {
    const { active, sessionId, request, check } = this.collaboration("session/timeline/update");
    const args = { ...action, sessionId, operationId: await this.collaborationId() };
    check();
    if (!this.state.timeline?.enabled || this.state.timeline.sessionId !== sessionId) throw denied();
    if (!isSessionTimelineUpdateArgs(args)) throw new PlatformBusinessRpcError("request/invalid");
    const timeline = await active.rpc.request("session/timeline/update", args, request);
    check();
    if (!isSessionTimelineValue(timeline) || timeline.sessionId !== sessionId) throw badFrame();
    this.timelineReadGeneration += 1;
    this.publish({ ...this.state, timeline });
    return timeline;
  }

  async loadTeam(): Promise<SessionTeamValue> {
    const { active, sessionId, request, check } = this.collaboration("session/team/get");
    const generation = ++this.teamReadGeneration;
    const team = await active.rpc.request("session/team/get", { sessionId }, request);
    check();
    if (!isSessionTeamValue(team) || team.sessionId !== sessionId) throw badFrame();
    if (generation === this.teamReadGeneration) this.publish({ ...this.state, team });
    return team;
  }

  async setTeamEnabled(enabled: boolean): Promise<SessionTeamValue> {
    const { active, sessionId, request, check } = this.collaboration("session/team/update");
    const args = { sessionId, enabled, operationId: await this.collaborationId() };
    check();
    if (this.state.team?.sessionId !== sessionId) throw denied();
    if (!isSessionTeamUpdateArgs(args)) throw new PlatformBusinessRpcError("request/invalid");
    const team = await active.rpc.request("session/team/update", args, request);
    check();
    if (!isSessionTeamValue(team) || team.sessionId !== sessionId) throw badFrame();
    this.teamReadGeneration += 1;
    this.publish({ ...this.state, team });
    return team;
  }

  async sendSubagentMessage(childSessionId: string, text: string): Promise<SessionActivitySendValue> {
    const { active, sessionId, request, check } = this.collaboration("session/activity/send");
    const args = { sessionId, childSessionId, text, operationId: await this.collaborationId() };
    check();
    if (!canMessageAgent(this.state, sessionId, childSessionId)) throw denied();
    if (!isSessionActivitySendArgs(args)) throw new PlatformBusinessRpcError("request/invalid");
    const sent = await active.rpc.request("session/activity/send", args, request);
    check();
    if (!isSessionActivitySendValue(sent) || sent.sessionId !== sessionId || sent.childSessionId !== childSessionId) throw badFrame();
    return sent;
  }

  async refreshActivity(): Promise<SessionActivityValue> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("session/activity")) throw denied();
    const guard = this.selection(active, sessionId);
    const generation = ++this.activityReadGeneration;
    const result = await guard.settle(active.rpc.request("session/activity", { sessionId }, guard.request), true);
    guard.check();
    if (!this.state.caps.includes("session/activity")) throw denied();
    const activity = parseActivity(result, sessionId);
    if (generation === this.activityReadGeneration) this.publish({ ...this.state, activity });
    return activity;
  }

  async killJob(jobId: string): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId, activity } = this.state;
    const job = activity?.jobs.find((item) => item.id === jobId);
    if (sessionId === null || job === undefined || activity?.support.jobKill !== true || !this.state.caps.includes("session/job/kill")) throw denied();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/job/kill", { sessionId, jobId, operationId }, guard.request), true);
    guard.check();
    if (businessRecord(result)?.jobId !== jobId) throw badFrame();
  }

  async readJobOutput(jobId: string, options?: { from?: number; maxBytes?: number }): Promise<SessionJobOutputValue> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("session/job/output")) throw denied();
    if (!jobId.trim() || jobId.length > 256) throw unavailable();
    if (options?.from !== undefined && (!Number.isSafeInteger(options.from) || options.from < 0)) throw unavailable();
    if (options?.maxBytes !== undefined && (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1 || options.maxBytes > 65_536)) throw unavailable();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("session/job/output", {
      sessionId,
      jobId,
      ...(options?.from === undefined ? {} : { from: options.from }),
      ...(options?.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    }, guard.request), true);
    guard.check();
    const parsed = parseJobOutput(result, sessionId, jobId);
    const activity = this.state.activity;
    if (activity?.sessionId === sessionId && activity.jobs.some((item) => item.id === parsed.job.id)) {
      this.publish({
        ...this.state,
        activity: {
          ...activity,
          jobs: activity.jobs.map((item) => item.id === parsed.job.id ? parsed.job : item),
        },
      });
    }
    return parsed;
  }

  async loadSubagentHistory(childSessionId: string, options?: {
    throughSeq?: number;
    beforeSeq?: number;
    maxMessages?: number;
  }): Promise<SessionActivityHistoryValue> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("session/activity/history")) throw denied();
    if (!childSessionId.trim() || childSessionId.length > 256) throw unavailable();
    if (options?.beforeSeq !== undefined && options?.throughSeq === undefined) throw unavailable();
    if (options?.throughSeq !== undefined && (!Number.isSafeInteger(options.throughSeq) || options.throughSeq < 0)) throw unavailable();
    if (options?.beforeSeq !== undefined && (!Number.isSafeInteger(options.beforeSeq) || options.beforeSeq < 0)) throw unavailable();
    if (options?.maxMessages !== undefined && (!Number.isSafeInteger(options.maxMessages) || options.maxMessages < 1 || options.maxMessages > 100)) throw unavailable();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("session/activity/history", {
      sessionId,
      childSessionId,
      ...(options?.throughSeq === undefined ? {} : { throughSeq: options.throughSeq }),
      ...(options?.beforeSeq === undefined ? {} : { beforeSeq: options.beforeSeq }),
      ...(options?.maxMessages === undefined ? {} : { maxMessages: options.maxMessages }),
    }, guard.request), true);
    guard.check();
    return parseActivityHistory(result, sessionId, childSessionId);
  }

  private sessionAttachmentScopeKey(active: Active): string {
    return JSON.stringify([active.identity.accountId, active.identity.hostId, active.identity.bindingId, active.identity.connectionGeneration]);
  }

  private storeSessionAttachmentCache(key: string, scopeKey: string, sessionId: string, value: SessionAttachmentData): void {
    if (value.bytes.byteLength > SESSION_ATTACHMENT_CACHE_MAX_BYTES) return;
    this.sessionAttachmentCache.delete(key);
    this.sessionAttachmentCache.set(key, { scopeKey, sessionId, value });
    let totalBytes = 0;
    for (const entry of this.sessionAttachmentCache.values()) totalBytes += entry.value.bytes.byteLength;
    while (this.sessionAttachmentCache.size > SESSION_ATTACHMENT_CACHE_MAX_ENTRIES || totalBytes > SESSION_ATTACHMENT_CACHE_MAX_BYTES) {
      const oldestKey = this.sessionAttachmentCache.keys().next().value;
      if (oldestKey === undefined) break;
      totalBytes -= this.sessionAttachmentCache.get(oldestKey)!.value.bytes.byteLength;
      this.sessionAttachmentCache.delete(oldestKey);
    }
  }

  async readTurnDiffSummary(sessionId: string, seq: number, signal: AbortSignal) {
    return parseTurnDiffSummary(await this.readTurnDiff(sessionId, seq, undefined, signal));
  }

  async readTurnDiffPatch(sessionId: string, seq: number, index: number, signal: AbortSignal) {
    return parseTurnDiffPatch(await this.readTurnDiff(sessionId, seq, index, signal));
  }

  async readWorkspaceGitDiffSummary(sessionId: string, signal: AbortSignal): Promise<WorkspaceGitDiffSummary | null> {
    const active = this.requireSessionRead();
    if (this.state.sessionId !== sessionId || !this.state.caps.includes(CAP_WORKSPACE_GIT_DIFF)) throw denied();
    if (signal.aborted) throw unavailable();
    const guard = this.selection(active, sessionId);
    const options = { sessionId, isCurrent: () => !signal.aborted && guard.request.isCurrent() };
    const result = await guard.settle<unknown>(active.rpc.request("workspace/git-diff/summary", { sessionId }, options), true);
    if (signal.aborted) throw unavailable();
    guard.check();
    return parseWorkspaceGitDiffSummary(result);
  }

  async readWorkspaceGitDiffPatch(sessionId: string, path: string, signal: AbortSignal): Promise<TurnDiffPatch | null> {
    const active = this.requireSessionRead();
    if (this.state.sessionId !== sessionId || !this.state.caps.includes(CAP_WORKSPACE_GIT_DIFF)) throw denied();
    if (signal.aborted) throw unavailable();
    const guard = this.selection(active, sessionId);
    const options = { sessionId, isCurrent: () => !signal.aborted && guard.request.isCurrent() };
    const result = await guard.settle<unknown>(active.rpc.request("workspace/git-diff/patch", { sessionId, path }, options), true);
    if (signal.aborted) throw unavailable();
    guard.check();
    return parseTurnDiffPatch(result);
  }

  async readWorkspaceTree(
    sessionId: string,
    args: { path?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<WorkspaceTreeValue> {
    const active = this.requireSessionRead();
    if (this.state.sessionId !== sessionId || !this.state.caps.includes(CAP_WORKSPACE_TREE)) throw denied();
    if (signal?.aborted) throw unavailable();
    const guard = this.selection(active, sessionId);
    const options = { sessionId, isCurrent: () => signal?.aborted !== true && guard.request.isCurrent() };
    const result = await guard.settle<unknown>(
      active.rpc.request(
        "workspace/tree",
        {
          sessionId,
          ...(args.path === undefined ? {} : { path: args.path }),
          ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
          ...(args.limit === undefined ? {} : { limit: args.limit }),
        },
        options,
      ),
      true,
    );
    if (signal?.aborted) throw unavailable();
    guard.check();
    return parseWorkspaceTreeValue(result);
  }

  async readWorkspaceFile(sessionId: string, path: string, signal?: AbortSignal): Promise<WorkspaceFileReadValue> {
    const active = this.requireSessionRead();
    if (this.state.sessionId !== sessionId || !this.state.caps.includes(CAP_WORKSPACE_TREE)) throw denied();
    if (signal?.aborted) throw unavailable();
    const guard = this.selection(active, sessionId);
    const options = { sessionId, isCurrent: () => signal?.aborted !== true && guard.request.isCurrent() };
    const result = await guard.settle<unknown>(active.rpc.request("workspace/file/read", { sessionId, path }, options), true);
    if (signal?.aborted) throw unavailable();
    guard.check();
    return parseWorkspaceFileReadValue(result);
  }

  private async readTurnDiff(sessionId: string, seq: number, index: number | undefined, signal: AbortSignal) {
    const active = this.requireSessionRead();
    if (this.state.sessionId !== sessionId || !this.state.caps.includes(CAP_SESSION_TURN_DIFF)) throw denied();
    if (signal.aborted) throw unavailable();
    const guard = this.selection(active, sessionId);
    const options = { sessionId, isCurrent: () => !signal.aborted && guard.request.isCurrent() };
    const request = index === undefined
      ? active.rpc.request("session/turn-diff/summary", { sessionId, seq }, options)
      : active.rpc.request("session/turn-diff/patch", { sessionId, seq, index }, options);
    const result = await guard.settle<unknown>(request, true);
    if (signal.aborted) throw unavailable();
    guard.check();
    return result;
  }

  async readSessionAttachment(attachmentId: string, signal?: AbortSignal): Promise<SessionAttachmentData> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (!isDurableAttachmentId(attachmentId)) throw new PlatformBusinessRpcError("protocol/args-invalid");
    if (sessionId === null || !this.state.caps.includes(CAP_SESSION_ATTACHMENT)) throw denied();
    if (signal?.aborted) throw unavailable();
    const guard = this.selection(active, sessionId);
    const scopeKey = this.sessionAttachmentScopeKey(active);
    const cacheKey = JSON.stringify([scopeKey, sessionId, attachmentId]);
    const cached = this.sessionAttachmentCache.get(cacheKey);
    if (cached !== undefined) {
      this.sessionAttachmentCache.delete(cacheKey);
      this.sessionAttachmentCache.set(cacheKey, cached);
      return cached.value;
    }
    let offset = 0;
    let bytes: Uint8Array | null = null;
    let totalBytes = 0;
    let mediaType: ImageMediaType | null = null;
    let width = 0;
    let height = 0;
    while (true) {
      if (signal?.aborted) throw unavailable();
      guard.check();
      const raw = await guard.settle(active.rpc.request("session/attachment", {
        sessionId,
        attachmentId,
        offset,
        length: SESSION_ATTACHMENT_LIMITS.chunkBytes,
      }, {
        sessionId,
        isCurrent: () => signal?.aborted !== true && guard.request.isCurrent(),
      }), true);
      if (signal?.aborted) throw unavailable();
      guard.check();
      let chunk: SessionAttachmentValue;
      try {
        chunk = parseSessionAttachmentValue(raw);
      } catch {
        throw badFrame();
      }
      if (chunk.attachmentId !== attachmentId || chunk.offset !== offset) throw badFrame();
      if (chunk.length === 0 && !chunk.eof) throw badFrame();
      if (bytes === null) {
        totalBytes = chunk.bytes;
        mediaType = chunk.mediaType;
        width = chunk.width;
        height = chunk.height;
        bytes = new Uint8Array(totalBytes);
      } else if (chunk.bytes !== totalBytes || chunk.mediaType !== mediaType || chunk.width !== width || chunk.height !== height) {
        throw badFrame();
      }
      const decoded = base64Decode(chunk.data);
      if (decoded.length !== chunk.length || offset + decoded.length > totalBytes) throw badFrame();
      bytes.set(decoded, offset);
      offset += decoded.length;
      if (chunk.eof) break;
    }
    if (bytes === null || mediaType === null || offset !== totalBytes) throw badFrame();
    if (toHex(sha256(bytes)) !== attachmentId.slice(7)) {
      throw new PlatformBusinessRpcError("session/attachment-invalid");
    }
    const result: SessionAttachmentData = { attachmentId, mediaType, bytes, width, height };
    this.storeSessionAttachmentCache(cacheKey, scopeKey, sessionId, result);
    return result;
  }

  async loadSessionModel(): Promise<{ catalog: ControlCatalog | null; settings: SessionControlSettings }> {
    const active = this.requireSessionRead();
    const { sessionId, caps } = this.state;
    if (sessionId === null || !caps.includes("session/settings/get")) throw denied();
    const guard = this.selection(active, sessionId);
    const [settings, catalog] = await Promise.all([
      guard.settle(active.rpc.request("session/settings/get", { sessionId }, guard.request), true),
      caps.includes("control/catalog") ? active.rpc.request("control/catalog", {}, guard.request) : null,
    ]);
    guard.check();
    return { settings: parseSessionControl(settings, sessionId), catalog: catalog === null ? null : parseControlCatalog(catalog) };
  }

  async updateSessionModel(model: ModelSelection): Promise<SessionControlSettings> {
    const active = this.requireSessionRead();
    const { sessionId, caps } = this.state;
    if (sessionId === null || !caps.includes("session/settings/update")) throw denied();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/settings/update", { sessionId, operationId, model }, guard.request), true);
    guard.check();
    return parseSessionControl(result, sessionId);
  }

  async updateSessionPermission(permission: string): Promise<SessionControlSettings> {
    const active = this.requireSessionRead();
    const { sessionId, caps } = this.state;
    if (sessionId === null || !caps.includes("session/settings/update")) throw denied();
    if (!isValidPermissionId(permission)) throw unavailable();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/settings/update", { sessionId, operationId, permission }, guard.request), true);
    guard.check();
    return parseSessionControl(result, sessionId);
  }

  async updateSessionPreset(preset: string): Promise<SessionControlSettings> {
    const active = this.requireSessionRead();
    const { sessionId, caps } = this.state;
    if (sessionId === null || !caps.includes("session/settings/update")) throw denied();
    if (!isValidPresetId(preset)) throw unavailable();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/settings/update", { sessionId, operationId, preset }, guard.request), true);
    guard.check();
    return parseSessionControl(result, sessionId);
  }

  async executeCommand(name: string, args?: string, options?: { onDispatched?: (operationId: string) => void }): Promise<CommandExecuteValue> {
    const active = this.requireSessionRead();
    const { sessionId, caps, commands } = this.state;
    if (sessionId === null || !caps.includes("command/execute")) throw denied();
    const command = commands?.find((item) => item.name === name);
    if (command === undefined || command.attachments === true) throw denied();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const compactionKey = name === "compact" ? this.compactionAttemptKey(active.connection, sessionId) : undefined;
    if (compactionKey !== undefined && this.compactionAttempts.has(compactionKey)) {
      throw new PlatformBusinessRpcError("operation/unknown");
    }
    options?.onDispatched?.(operationId);
    if (compactionKey !== undefined) {
      const cursor = this.chatReducer?.getState().lastSeq;
      const afterSeq = cursor ?? this.state.history?.records.reduce((seq, record) => Math.max(seq, record.event.seq), -1) ?? null;
      this.compactionAttempts.set(compactionKey, {
        subject: active.connection.subject, operationId, status: "working", afterSeq,
      });
      if (this.compactionAttempts.size > 64) {
        const oldest = this.compactionAttempts.keys().next().value;
        if (oldest !== undefined) this.compactionAttempts.delete(oldest);
      }
    }
    const request = guard.settle(active.rpc.request("command/execute", {
      sessionId, operationId, requestId: operationId.slice(4), name, ...(args?.trim() ? { args: args.trim() } : {}),
    }, guard.request), true);
    if (compactionKey !== undefined) this.publish({ ...this.state });
    try {
      const result = await request;
      guard.check();
      if ((result?.kind !== "success" && result?.kind !== "error") || (result.text !== undefined && typeof result.text !== "string")) throw badFrame();
      this.settleCompactionAttempt(compactionKey, operationId, false);
      return result;
    } catch (error) {
      const unknown = error instanceof PlatformBusinessRpcError && ["operation/unknown", "transport/request-timeout",
        "authority/unavailable", "resource/not-found", "protocol/bad-frame"].includes(error.code);
      this.settleCompactionAttempt(compactionKey, operationId, unknown);
      throw error;
    }
  }

  private compactionAttemptKey(connection: PlatformConnection, sessionId: string): string {
    return JSON.stringify([connection.subject.loginSessionId, connection.subject.registrationEpoch, platformScopeKey(connection.identity), sessionId]);
  }

  getPendingCompaction(): { operationId: string; afterSeq: number | null; status: "working" | "unknown" } | undefined {
    const active = this.active;
    const { sessionId } = this.state;
    if (!active || sessionId === null || !this.hasSession(active, sessionId)) return undefined;
    return this.compactionAttempts.get(this.compactionAttemptKey(active.connection, sessionId));
  }

  clearPendingCompaction(operationId: string): void {
    const active = this.active;
    const { sessionId } = this.state;
    if (!active || sessionId === null || !this.hasSession(active, sessionId)) return;
    this.settleCompactionAttempt(this.compactionAttemptKey(active.connection, sessionId), operationId, false);
  }

  private settleCompactionAttempt(key: string | undefined, operationId: string, unknown: boolean): void {
    if (key === undefined) return;
    const attempt = this.compactionAttempts.get(key);
    if (attempt?.operationId !== operationId) return;
    if (unknown) this.compactionAttempts.set(key, { ...attempt, status: "unknown" });
    else this.compactionAttempts.delete(key);
    const active = this.active;
    const { sessionId } = this.state;
    if (active && sessionId !== null && this.compactionAttemptKey(active.connection, sessionId) === key) this.publish({ ...this.state });
  }

  async readCommandOperation(operationId: string): Promise<"success" | "failed" | "unknown"> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || active.context.mode !== "shared") return "unknown";
    const guard = this.selection(active, sessionId);
    let result: ReturnType<typeof businessRecord>;
    try {
      result = businessRecord(await active.rpc.request("session/operation/get", { operationId }, guard.request));
    } catch (error) {
      // An absent operation does not establish that the session itself was revoked.
      if (error instanceof PlatformBusinessRpcError && ["resource/not-found", "session/not-found"].includes(error.code)) return "unknown";
      throw error;
    }
    guard.check();
    if (result?.operationId !== operationId || result.sessionId !== sessionId) throw badFrame();
    if (result.status === "committed") return "success";
    if (result.status === "failed") return "failed";
    return "unknown";
  }

  async listCommands(): Promise<readonly HostCommandSummary[]> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("command/list")) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("command/list", { sessionId }, guard.request), true);
    guard.check();
    const commands = parseNamedRows(result, "commands");
    this.publish({ ...this.state, commands });
    return commands;
  }

  async listSkills(): Promise<readonly HostSkillSummary[]> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("skill/list")) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("skill/list", { sessionId }, guard.request), true);
    guard.check();
    const skills = parseNamedRows(result, "skills");
    this.publish({ ...this.state, skills });
    return skills;
  }

  async listSessionReferences(query: string, quoted: boolean, signal?: AbortSignal): Promise<SessionReferenceCandidatesResult> {
    const { sessionId } = this.state;
    const active = this.active;
    if (!active || !sessionId) return { available: false };
    const generation = this.historyGeneration;
    const isCurrent = () => this.state.sessionId === sessionId && this.historyGeneration === generation && this.hasSession(active, sessionId);
    return this.requestSessionReferences(active, { sessionId, query, quoted }, isCurrent, signal);
  }

  private async requestSessionReferences(active: Active, args: MethodArgsMap["session/references/list"],
    isCurrent: () => boolean, signal?: AbortSignal): Promise<SessionReferenceCandidatesResult> {
    if (active.context.mode !== "exclusive" || !active.context.actions.includes("session.read")
        || !this.state.caps.includes(CAP_SESSION_REFERENCES) || signal?.aborted || !isCurrent()
        || args.query.length > SESSION_REFERENCE_LIMITS.queryChars) return { available: false };
    try {
      const value = businessRecord(await active.rpc.request(CAP_SESSION_REFERENCES, args, { sessionId: args.sessionId, isCurrent, signal }));
      if (!isCurrent() || signal?.aborted || value?.available !== true || !Array.isArray(value.candidates)
          || value.candidates.length > SESSION_REFERENCE_LIMITS.itemsPerSource * 2) return { available: false };
      const candidates: SessionReferenceCandidate[] = [];
      for (const candidate of value.candidates) {
        const row = businessRecord(candidate);
        if (!row || (row.kind !== "file" && row.kind !== "directory" && row.kind !== "session")
            || (args.quoted && row.kind === "session") || typeof row.label !== "string" || row.label === ""
            || row.label.length > SESSION_REFERENCE_LIMITS.itemChars || typeof row.mention !== "string" || !row.mention.startsWith("@")
            || row.mention.length > SESSION_REFERENCE_LIMITS.itemChars || /[\u0000-\u001f\u007f-\u009f]/u.test(row.mention)) {
          return { available: false };
        }
        candidates.push({ kind: row.kind, label: row.label, mention: row.mention });
      }
      return { available: true, candidates };
    } catch {
      return { available: false };
    }
  }

  async loadSchedules(): Promise<readonly ScheduleCatalogEntry[]> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("schedule/read")) throw denied();
    const result = await active.rpc.request("schedule/catalog", {});
    this.requireActive(active);
    const schedules = parseSchedules(result);
    this.publish({ ...this.state, schedules });
    return schedules;
  }

  async getSchedule(sessionId: string, id: string): Promise<ScheduleCatalogEntry> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("schedule/read")) throw denied();
    if (!id.trim() || id.length > 256) throw unavailable();
    const guard = this.selection(active, sessionId, false);
    const result = await guard.settle(active.rpc.request("schedule/get", { sessionId, id }, guard.request), true);
    guard.check();
    let schedule: ScheduleCatalogEntry;
    try {
      schedule = decodeScheduleValue(result).schedule;
    } catch {
      throw badFrame();
    }
    if (schedule.id !== id || schedule.sessionId !== sessionId) throw badFrame();
    if (this.state.schedules !== null) {
      const exists = this.state.schedules.some((item) => item.id === id && item.sessionId === sessionId);
      const schedules = exists
        ? this.state.schedules.map((item) => item.id === id && item.sessionId === sessionId ? schedule : item)
        : [...this.state.schedules, schedule];
      this.publish({ ...this.state, schedules });
    }
    return schedule;
  }

  async updateSchedule(entry: ScheduleCatalogEntry, patch: {
    title?: string;
    prompt?: string;
    change?: ScheduleTimingChange;
  }): Promise<ScheduleCatalogEntry> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("schedule/update")) throw denied();
    if (patch.title === undefined && patch.prompt === undefined && patch.change === undefined) {
      throw new PlatformBusinessRpcError("schedule/invalid-params");
    }
    if (patch.prompt !== undefined && utf8(patch.prompt).length > SCHEDULE_MAX_PROMPT_BYTES) {
      throw new PlatformBusinessRpcError("schedule/limit-exceeded");
    }
    let validatedArgs: ReturnType<typeof parseScheduleUpdateArgs>;
    try {
      validatedArgs = parseScheduleUpdateArgs({
        ...scheduleCas(entry),
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
        ...(patch.change === undefined ? {} : { change: patch.change }),
      });
    } catch (error) {
      if (error instanceof BridgeError) throw new PlatformBusinessRpcError(error.code);
      throw new PlatformBusinessRpcError("schedule/invalid-params");
    }
    if (validatedArgs.change !== undefined && !(validatedArgs.change.kind === "at" && typeof validatedArgs.change.at === "string")) {
      throw new PlatformBusinessRpcError("schedule/unsupported");
    }
    const guard = this.selection(active, entry.sessionId, false);
    const result = await guard.settle(active.rpc.request("schedule/update", validatedArgs, guard.request), true);
    guard.check();
    let updated: ScheduleCatalogEntry;
    try {
      updated = decodeScheduleValue(result).schedule;
    } catch {
      throw badFrame();
    }
    if (updated.id !== entry.id || updated.sessionId !== entry.sessionId) throw badFrame();
    if (this.state.schedules !== null) {
      this.publish({
        ...this.state,
        schedules: this.state.schedules.map((item) => item.id === entry.id && item.sessionId === entry.sessionId ? updated : item),
      });
    }
    return updated;
  }

  async loadScheduleHistory(sessionId: string, id: string, options?: {
    limit?: number;
    before?: string;
  }): Promise<ScheduleHistoryValue> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("schedule/history")) throw denied();
    if (!id.trim() || id.length > 256) throw unavailable();
    if (options?.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100)) {
      throw new PlatformBusinessRpcError("schedule/invalid-params");
    }
    if (options?.before !== undefined && (!options.before.trim() || options.before.length > 256 || /[\u0000-\u001f\u007f]/.test(options.before))) {
      throw new PlatformBusinessRpcError("schedule/invalid-params");
    }
    const guard = this.selection(active, sessionId, false);
    const result = await guard.settle(active.rpc.request("schedule/history", {
      sessionId,
      id,
      ...(options?.limit === undefined ? {} : { limit: options.limit }),
      ...(options?.before === undefined ? {} : { before: options.before }),
    }, guard.request), true);
    guard.check();
    let history: ScheduleHistoryValue;
    try {
      history = decodeScheduleHistoryValue(result);
    } catch {
      throw badFrame();
    }
    if (history.id !== id) throw badFrame();
    return history;
  }

  async pauseSchedule(entry: ScheduleCatalogEntry): Promise<void> {
    await this.transitionSchedule("schedule/pause", entry);
  }

  async resumeSchedule(entry: ScheduleCatalogEntry): Promise<void> {
    await this.transitionSchedule("schedule/resume", entry);
  }

  async deleteSchedule(entry: ScheduleCatalogEntry): Promise<void> {
    await this.transitionSchedule("schedule/delete", entry);
  }

  async runSchedule(entry: ScheduleCatalogEntry): Promise<"accepted" | "unknown"> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("schedule/run")) throw denied();
    const requestId = await this.operationId();
    const guard = this.selection(active, entry.sessionId, false);
    const result = await guard.settle(active.rpc.request("schedule/run", { ...scheduleCas(entry), requestId }, guard.request), true);
    guard.check();
    const outcome = businessRecord(result)?.outcome;
    if (outcome !== "accepted" && outcome !== "unknown") throw badFrame();
    return outcome;
  }

  async listPluginInteractions(): Promise<readonly PluginInteractionView[]> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("plugin/interactions/v1")) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("plugin/interactions/list", { sessionId }, guard.request), true);
    guard.check();
    const views = parsePluginViews(result);
    this.publish({ ...this.state, pluginViews: views });
    return views;
  }

  async invokePluginInteraction(view: PluginInteractionView, actionId: string): Promise<PluginInteractionsInvokeValue> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("plugin/interactions/v1")) throw denied();
    const requestId = await this.operationId();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("plugin/interactions/invoke", {
      sessionId, viewId: view.viewId, token: view.token, actionId, requestId,
    }, guard.request), true);
    guard.check();
    const value = parsePluginInvoke(result);
    if (value.status === "completed") {
      this.publish({ ...this.state, pluginViews: (this.state.pluginViews ?? []).filter((item) => item.viewId !== view.viewId) });
    }
    return value;
  }

  async cancelPluginInteraction(view: PluginInteractionView): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("plugin/interactions/v1")) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("plugin/interactions/cancel", {
      sessionId, viewId: view.viewId, token: view.token,
    }, guard.request), true);
    guard.check();
    if (businessRecord(result)?.cancelled !== true) throw badFrame();
    this.publish({ ...this.state, pluginViews: (this.state.pluginViews ?? []).filter((item) => item.viewId !== view.viewId) });
  }

  private async transitionSchedule(method: "schedule/pause" | "schedule/resume" | "schedule/delete", entry: ScheduleCatalogEntry): Promise<void> {
    const active = this.requireSessionRead();
    const cap = method === "schedule/pause" ? "schedule/pause" : method === "schedule/resume" ? "schedule/resume" : "schedule/delete";
    if (!this.state.caps.includes(cap)) throw denied();
    const guard = this.selection(active, entry.sessionId, false);
    const result = await guard.settle(active.rpc.request(method, scheduleCas(entry), guard.request), true);
    guard.check();
    if (method === "schedule/delete") {
      if (businessRecord(result)?.deleted !== true || businessRecord(result)?.id !== entry.id) throw badFrame();
      this.publish({ ...this.state, schedules: (this.state.schedules ?? []).filter((item) => item.id !== entry.id) });
      return;
    }
    const status = businessRecord(result)?.status;
    if (businessRecord(result)?.id !== entry.id || (status !== "active" && status !== "paused" && status !== "inactive")) throw badFrame();
    const nextScheduledAt = businessRecord(businessRecord(result)?.record)?.scheduledAt;
    this.publish({
      ...this.state,
      schedules: (this.state.schedules ?? []).map((item) => item.id === entry.id ? {
        ...item,
        status,
        ...(typeof nextScheduledAt === "string" && nextScheduledAt ? { scheduledAt: nextScheduledAt } : {}),
      } : item),
    });
  }

  private resetFile(): void {
    this.currentFile?.abort();
    this.currentFile = null;
    this.resourceAbort?.abort();
    this.resourceAbort = null;
  }

  closeFile(): void {
    this.resetFile();
    if (this.state.preview || this.state.fileBytes) this.publish({ ...this.state, preview: null, fileBytes: null });
  }

  private deliverableHost(): DeliverableHostContext {
    return {
      options: this.options,
      requireSessionRead: () => this.requireSessionRead(),
      getActive: () => this.active,
      getState: () => this.state,
      publish: (next) => this.publish(next),
      selection: (active, sessionId) => this.selection(active, sessionId),
      retireSession: (active, sessionId) => this.retireSession(active, sessionId),
      setCurrentFile: (controller) => { this.currentFile = controller; },
      getCurrentFile: () => this.currentFile,
      setResourceAbort: (controller) => { this.resourceAbort = controller; },
      getResourceAbort: () => this.resourceAbort,
      closeFile: () => this.closeFile(),
    };
  }

  async loadFiles(): Promise<void> {
    return loadDeliverableFiles(this.deliverableHost());
  }

  async previewText(target: DeliverableTarget): Promise<void> {
    return previewDeliverableText(this.deliverableHost(), target);
  }

  async readFile(target: DeliverableTarget, requestedMode: "download" | "pdf" | "view" | "preview" = "preview",
    options?: Parameters<typeof readDeliverableFile>[3]): Promise<void> {
    return readDeliverableFile(this.deliverableHost(), target, requestedMode, options);
  }

  verifyFileVersion(source: Parameters<typeof verifyDeliverableVersion>[1]): Promise<void> {
    return verifyDeliverableVersion(this.deliverableHost(), source);
  }

  /** Read viewer-discovered HTML/Markdown dependencies. The caller remounts the document without a native bridge. */
  async readPreviewResources(paths: readonly string[]): Promise<Record<string, ViewerResource>> {
    return readDeliverablePreviewResources(this.deliverableHost(), paths);
  }

  /** Returns the verified Tailnet Bridge HTTPS origin + SPKI pin for active exclusive dev-preview connections. */
  getDevPreviewEndpoint(): { readonly httpsOrigin: string; readonly expectedSpkiB64: string } | null {
    const active = this.active;
    if (
      active === null ||
      !active.isCurrent() ||
      this.state.mode !== "exclusive" ||
      !this.state.caps.includes(CAP_DEV_PREVIEW)
    ) {
      return null;
    }
    return active.connection.endpoint ?? null;
  }

  async discoverDevPreviewPorts(sessionId: string, signal?: AbortSignal): Promise<DevPreviewPortsValue> {
    const active = this.requireSessionRead();
    if (this.state.mode !== "exclusive" || !this.state.caps.includes(CAP_DEV_PREVIEW)) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(
      active.rpc.request("dev-preview/ports", { sessionId }, { ...guard.request, ...(signal ? { signal } : {}) }),
      true,
    );
    guard.check();
    return parseDevPreviewPortsValue(result);
  }

  async openDevPreview(
    sessionId: string,
    port: number,
    path?: string,
    signal?: AbortSignal,
  ): Promise<DevPreviewOpenValue> {
    const active = this.requireSessionRead();
    if (this.state.mode !== "exclusive" || !this.state.caps.includes(CAP_DEV_PREVIEW)) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(
      active.rpc.request(
        "dev-preview/open",
        { sessionId, port, ...(path === undefined ? {} : { path }) },
        { ...guard.request, ...(signal ? { signal } : {}) },
      ),
      true,
    );
    guard.check();
    return parseDevPreviewOpenValue(result);
  }

  async renewDevPreview(previewId: string): Promise<DevPreviewRenewValue> {
    const active = this.requireSessionRead();
    if (this.state.mode !== "exclusive" || !this.state.caps.includes(CAP_DEV_PREVIEW)) throw denied();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request("dev-preview/renew", { previewId }, { isCurrent });
    this.requireActive(active);
    return parseDevPreviewRenewValue(result);
  }

  async closeDevPreview(previewId: string): Promise<DevPreviewCloseValue> {
    const active = this.active;
    if (active === null || !active.isCurrent() || !this.state.caps.includes(CAP_DEV_PREVIEW)) {
      return { closed: false };
    }
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request("dev-preview/close", { previewId }, { isCurrent });
    return parseDevPreviewCloseValue(result);
  }

  private requireForgeActive() {
    const active = this.requireSessionRead();
    if (this.state.mode !== "exclusive" || !this.state.caps.includes(CAP_FORGE_REVIEW)) throw denied();
    return active;
  }

  async listForgeChangeRequests(args: ForgeListArgs = {}, signal?: AbortSignal): Promise<ForgeListValue> {
    const active = this.requireForgeActive();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request("forge/list", args, { isCurrent, ...(signal ? { signal } : {}) });
    this.requireActive(active);
    return parseForgeListValue(result);
  }

  async getForgeChangeRequestDetail(url: string, options?: { refresh?: boolean }, signal?: AbortSignal): Promise<ForgeChangeRequestDetail> {
    const active = this.requireForgeActive();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request(
      "forge/detail",
      { url, ...(options?.refresh === undefined ? {} : { refresh: options.refresh }) },
      { isCurrent, ...(signal ? { signal } : {}) },
    );
    this.requireActive(active);
    return parseForgeDetailValue(result);
  }

  async listForgeDiffFiles(url: string, headSha?: string, signal?: AbortSignal): Promise<ForgeDiffFilesValue> {
    const active = this.requireForgeActive();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request(
      "forge/diff/files",
      { url, ...(headSha === undefined ? {} : { headSha }) },
      { isCurrent, ...(signal ? { signal } : {}) },
    );
    this.requireActive(active);
    return parseForgeDiffFilesValue(result);
  }

  async readForgeDiffPatch(url: string, path: string, headSha?: string, signal?: AbortSignal): Promise<ForgeDiffPatchValue> {
    const active = this.requireForgeActive();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request(
      "forge/diff/patch",
      { url, path, ...(headSha === undefined ? {} : { headSha }) },
      { isCurrent, ...(signal ? { signal } : {}) },
    );
    this.requireActive(active);
    return parseForgeDiffPatchValue(result);
  }

  async listForgeSessionBindings(sessionId?: string, signal?: AbortSignal): Promise<ForgeSessionBindingsValue> {
    const active = this.requireForgeActive();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request(
      "forge/session/bindings",
      sessionId === undefined ? {} : { sessionId },
      { isCurrent, ...(signal ? { signal } : {}) },
    );
    this.requireActive(active);
    return parseForgeSessionBindingsValue(result);
  }

  async linkForgeSession(sessionId: string, url: string, signal?: AbortSignal): Promise<ForgeSessionLinkValue> {
    const active = this.requireForgeActive();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request("forge/session/link", { sessionId, url }, { isCurrent, ...(signal ? { signal } : {}) });
    this.requireActive(active);
    return parseForgeSessionLinkValue(result);
  }

  async unlinkForgeSession(sessionId: string, url: string, signal?: AbortSignal): Promise<ForgeSessionUnlinkValue> {
    const active = this.requireForgeActive();
    const isCurrent = () => this.active === active && active.isCurrent();
    const result = await active.rpc.request("forge/session/unlink", { sessionId, url }, { isCurrent, ...(signal ? { signal } : {}) });
    this.requireActive(active);
    return parseForgeSessionUnlinkValue(result);
  }

  private requireTerminalActive() {
    const active = this.requireSessionRead();
    if (this.state.mode !== "exclusive" || !this.state.caps.includes(CAP_TERMINAL)) throw denied();
    return active;
  }

  createTerminalTransport(): TerminalTransport {
    const pinnedActive = this.active;
    const scopeKey = pinnedActive
      ? `managed:${pinnedActive.identity.hostId}:${pinnedActive.identity.bindingId}:${pinnedActive.identity.registrationId}`
      : "managed:none";
    const ensurePinned = () => {
      const active = this.requireTerminalActive();
      if (pinnedActive !== null && active !== pinnedActive) throw unavailable();
      const isCurrent = () => this.active === active && active.isCurrent();
      return { active, isCurrent };
    };
    return {
      scopeKey,
      get available() {
        return pinnedActive !== null;
      },
      list: async (sessionId) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/list", { sessionId }, { sessionId, isCurrent });
        this.requireActive(active);
        return parseTerminalListValue(res);
      },
      environment: async (sessionId) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/environment", { sessionId }, { sessionId, isCurrent });
        this.requireActive(active);
        return parseTerminalEnvironmentValue(res);
      },
      shells: async (sessionId) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/shells", { sessionId }, { sessionId, isCurrent });
        this.requireActive(active);
        return parseTerminalShellsValue(res);
      },
      create: async (args) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/create", args, { sessionId: args.sessionId, isCurrent });
        this.requireActive(active);
        return parseTerminalCreateValue(res);
      },
      rename: async (args) => {
        const { active, isCurrent } = ensurePinned();
        await active.rpc.request("terminal/rename", args, { sessionId: args.sessionId, isCurrent });
        this.requireActive(active);
      },
      close: async (args) => {
        const { active, isCurrent } = ensurePinned();
        await active.rpc.request("terminal/close", args, { sessionId: args.sessionId, isCurrent });
        this.requireActive(active);
      },
      handBack: async (args) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/hand-back", args, { sessionId: args.sessionId, isCurrent });
        this.requireActive(active);
        return parseTerminalHandBackValue(res);
      },
      attach: async (args) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/attach", args, { sessionId: args.sessionId, isCurrent });
        this.requireActive(active);
        return parseTerminalAttachValue(res);
      },
      detach: async (args) => {
        const { active, isCurrent } = ensurePinned();
        await active.rpc.request("terminal/detach", args, { isCurrent });
      },
      input: async (args) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/input", args, { isCurrent });
        return { accepted: (res as { accepted?: boolean } | null)?.accepted === true };
      },
      resize: async (args) => {
        const { active, isCurrent } = ensurePinned();
        const res = await active.rpc.request("terminal/resize", args, { isCurrent });
        return { accepted: (res as { accepted?: boolean } | null)?.accepted === true };
      },
      subscribeEvents: (listener) => {
        const wrapped = (frame: TerminalEventFrame) => {
          if (pinnedActive !== null && this.active !== pinnedActive) return;
          listener(frame);
        };
        this.terminalEventListeners.add(wrapped);
        return () => {
          this.terminalEventListeners.delete(wrapped);
        };
      },
      subscribeDisconnect: (listener) => {
        this.terminalDisconnectListeners.add(listener);
        return () => {
          this.terminalDisconnectListeners.delete(listener);
        };
      },
    };
  }
}

const MAX_PENDING_SETTLEMENTS = 128;

function classifyConnectFailure(
  failure: Exclude<PlatformBusinessConnectResult, { ok: true }>,
): { status: "denied" | "offline" } {
  if (failure.error === "not-logged-in" || failure.error === "unauthorized" || hostAccessDenied(failure)) {
    return { status: "denied" };
  }
  return { status: "offline" };
}

function isInFlightSettlement(status: PendingSettlementStatus): boolean {
  return status === "submitting" || status === "submitted" || status === "queued";
}

function filterPendingSettlements(
  settlements: Readonly<Record<string, PendingSettlementRecord>>,
  keep: (entry: PendingSettlementRecord) => boolean,
): Readonly<Record<string, PendingSettlementRecord>> {
  const entries = Object.entries(settlements);
  if (entries.length === 0) return settlements;
  const next: Record<string, PendingSettlementRecord> = {};
  let changed = false;
  for (const [key, value] of entries) {
    if (keep(value)) next[key] = value;
    else changed = true;
  }
  return changed ? next : settlements;
}

function withPendingSettlement(
  settlements: Readonly<Record<string, PendingSettlementRecord>>,
  record: PendingSettlementRecord,
): Readonly<Record<string, PendingSettlementRecord>> {
  const next: Record<string, PendingSettlementRecord> = { ...settlements, [record.key]: record };
  const keys = Object.keys(next);
  if (keys.length > MAX_PENDING_SETTLEMENTS) {
    const evictable = keys
      .map((k) => next[k]!)
      .filter((entry) => entry.key !== record.key && !isInFlightSettlement(entry.status) && entry.status !== "closed-unconfirmed")
      .sort((a, b) => a.updatedAt - b.updatedAt);
    while (Object.keys(next).length > MAX_PENDING_SETTLEMENTS && evictable.length > 0) {
      const oldest = evictable.shift()!;
      delete next[oldest.key];
    }
  }
  return next;
}

function mapInteractionClosedSettlement(
  reason: unknown,
  external: boolean,
): { status: PendingSettlementStatus; detail: string } {
  if (reason === "settled" && external) {
    return { status: "external", detail: "已在其他端（如电脑端）处理" };
  }
  if (reason === "settled") {
    return { status: "settled", detail: "电脑端已确认结算" };
  }
  if (reason === "expired") {
    return { status: "expired", detail: "该待办已过期" };
  }
  if (reason === "revoked") {
    return { status: "revoked", detail: "权限已撤销" };
  }
  if (reason === "failed") {
    return { status: "failed", detail: "处理失败" };
  }
  return { status: "closed-unconfirmed", detail: "状态待核实，请查看原会话" };
}

function mapRespondErrorSettlement(
  code: string | undefined,
  dispatched: boolean,
): { status: PendingSettlementStatus; detail: string; refresh: boolean; disable: boolean } {
  if (code === "interaction/storage") {
    return { status: "failed", detail: "无法核实本机操作记录，未提交，请检查安全存储", refresh: false, disable: false };
  }
  if (code === "interaction/conflict" || code === "operation/conflict") {
    return { status: "conflict", detail: "该请求已被处理或发生冲突，已刷新原会话状态", refresh: true, disable: true };
  }
  if (code === "interaction/expired") {
    return { status: "expired", detail: "请求已过期，请刷新原会话", refresh: true, disable: true };
  }
  if (code === "interaction/unavailable" || code === "interaction/unknown-pending" || code === "interaction/turn-ended") {
    return { status: "closed-unconfirmed", detail: "该请求已失效，请刷新核对原会话", refresh: true, disable: true };
  }
  if (code === "interaction/revoked") {
    return { status: "revoked", detail: "权限已撤销", refresh: true, disable: true };
  }
  if (dispatched || code === "operation/unknown" || code === "transport/request-timeout" || code === "transport/request-cancelled"
    || code === "protocol/bad-frame" || code === "authority/unavailable" || code === "resource/not-found") {
    return { status: "closed-unconfirmed", detail: "结果待核实，未自动重发，请刷新原会话", refresh: false, disable: true };
  }
  return { status: "failed", detail: "提交失败，请核对原会话状态", refresh: false, disable: false };
}

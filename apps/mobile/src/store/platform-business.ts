import { sha256 } from "@noble/hashes/sha2.js";
import {
  BridgeError,
  b64urlDecode,
  b64urlEncode,
  base64Decode,
  base64Encode,
  CAP_ATTACHMENT,
  CAP_NAS,
  CAP_NOTIFICATION_PENDING,
  CAP_PLATFORM_SESSION_ACCESS,
  CAP_SESSION_ATTACHMENT,
  CAP_SESSION_REFERENCES,
  CAP_SESSION_TURN_DIFF,
  CAP_WORKSPACE_LIST,
  DEFAULT_LIMITS,
  SCHEDULE_MAX_PROMPT_BYTES,
  SESSION_ATTACHMENT_LIMITS,
  SESSION_REFERENCE_LIMITS,
  checkPlatformTime,
  decodeScheduleHistoryValue,
  decodeScheduleValue,
  isDurableAttachmentId,
  isPlatformShareTargetList,
  fromUtf8,
  parseNotificationEventFrame,
  parsePendingNotificationFrame,
  parseNotificationSubscribeArgs,
  parseScheduleUpdateArgs,
  parseSessionAccessRevokedFrame,
  parseSessionAccessView,
  parseSessionAttachmentValue,
  parseTurnDiffPatch,
  parseTurnDiffSummary,
  PLATFORM_BUSINESS_PATH,
  platformBindingIdFromDigest,
  platformBindingIdInput,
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
  type FileListItem,
  type FileResourceStatValue,
  type HostNotificationEvent,
  type MethodArgsMap,
  type NotificationCursor,
  type PendingItem,
  type PendingNotificationEvent,
  type PlatformBusinessBinding,
  type PushResolveResponse,
  type QuestionItem,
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
} from "@dsh-mobile/protocol";
import { runAttachmentUpload } from "../attachments/upload.ts";
import { buildSendContent, type AttachmentUploadState, type DraftAttachment } from "../attachments/types.ts";
import { DEFAULT_ATTACHMENT_LIMITS, makeAttachmentLocalId } from "../attachments/limits.ts";
import { NewSessionDrafts, type NewSessionDraft, type NewSessionDraftPending, type NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import { composerPrompt, draftKey, isDraftSkillName, type PersistedDraft, type PersistedDraftAttachment } from "../chat/draft.ts";
import { existingDraftStorage } from "../chat/existing-draft-storage.ts";
import { createChatReducer } from "../chat/index.ts";
import { encodeReadingPosition, parseReadingPosition, readingPositionKey } from "../chat/reading-position.ts";
import type { ChatEventMeta, ChatReducer, ChatViewState } from "../contracts/chat.ts";
import type { PlatformAccountClient, PlatformAccountFailure } from "../agent/platform-account.ts";
import { platformEd25519Verify } from "../agent/platform-verify.ts";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { PlatformNotificationDestination } from "../contracts/notifications.ts";
import { platformElapsedMs, platformExceptionCode, platformMonotonicNow, type PlatformConnectStage, type PlatformFailureDiagnostics } from "../contracts/platform-diagnostics.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import type { PinnedTransport } from "../contracts/transport.ts";
import { assertBusinessRoute } from "../native/business-route.ts";
import type { PlatformNotificationRuntime } from "../native/platform-notification-runtime.ts";
import { readPreviewBytes } from "../preview/derived-reader.ts";
import { deliverablePreviewAction, resourceRelativePath, viewableDeliverableMode } from "../preview/deliverable-view.ts";
import { encodeBase64, previewMode, renderByteLimit, resourceMime } from "../preview/model.ts";
import { downloadDeliverable } from "../preview/reader.ts";
import { normalizeResourcePath, VIEWER_LIMITS, type ViewerMode, type ViewerResource } from "../preview/viewer/model.ts";
import { businessRecord, PlatformBusinessRpcError, type PlatformBusinessRpcView } from "../protocol/platform-client.ts";
import { createPlatformNasClient, type PlatformNasStatus } from "../protocol/platform-nas.ts";
import { PlatformConnections, type PlatformConnection, type PlatformConnectionSubject } from "../transport/platform-connections.ts";
import { connectPlatformBusiness, type PlatformBusinessConnectOptions } from "../transport/platform-business.ts";
import type { PlatformRecentSessions } from "./platform-recent.ts";
import { applyArchivedFilter, applyArchivedSet } from "../ui/codex/session-organization.ts";
import { hostAccessDenied, type ComputerAccessCheck } from "./platform-computers.ts";
import { createPlatformScope, platformFenceMatches, platformScopeKey, platformScopeMatches, type PlatformRuntimeFence, type PlatformScope } from "./platform-scope.ts";

export interface PlatformBindingSubject {
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly accountId: string;
  readonly hostId: string;
  readonly registrationId: string;
  readonly deviceId: string;
  readonly deviceKeyFingerprint: string;
}

/** Only an independently authenticated provider may construct this descriptor. */
export type VerifiedPlatformBinding = Readonly<PlatformBusinessBinding>;

export interface PlatformBusinessSession {
  readonly sessionId: string;
  readonly title?: string;
  readonly workspaceId?: string;
  readonly archived?: boolean;
  readonly pinned?: boolean;
  readonly running?: boolean;
  readonly updatedAt?: number;
}

export interface SessionAttachmentData {
  readonly attachmentId: string;
  readonly mediaType: ImageMediaType;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

const SESSION_ATTACHMENT_CACHE_MAX_ENTRIES = 8;
const SESSION_ATTACHMENT_CACHE_MAX_BYTES = 12 * 1024 * 1024;

export interface PlatformHostOverview {
  readonly checkedAt: number;
  readonly running?: number;
  readonly pending?: number;
}

interface PlatformWorkspace {
  readonly workspaceId: string;
  readonly title: string;
  readonly sessionCount: number;
}

export function visiblePlatformSessions(state: PlatformBusinessState) {
  const byWorkspace = state.workspaceId === null ? state.sessions : state.sessions?.filter((row) => row.workspaceId === state.workspaceId) ?? null;
  return byWorkspace === null ? null : applyArchivedFilter(byWorkspace, state.archivedFilter ?? "hide");
}

export interface PlatformBusinessState {
  readonly active: (PlatformScope & PlatformRuntimeFence) | null;
  readonly hostLabel: string | null;
  readonly onlineReminders: boolean;
  readonly workspaces: readonly PlatformWorkspace[] | null;
  readonly workspaceId: string | null;
  readonly archivedFilter: ArchivedFilter;
  readonly archivedSessionIds?: readonly string[] | undefined;
  readonly sessions: readonly PlatformBusinessSession[] | null;
  readonly sessionId: string | null;
  readonly history: SessionPage | null;
  readonly historyStatus: "loading" | "failed" | null;
  /** Reducer projection for the open subscription. Null when the host has no `session/subscribe`. */
  readonly chat: ChatViewState | null;
  readonly following: boolean;
  readonly mode: AccountContextV2["mode"] | null;
  readonly canCreate: boolean;
  readonly canFork: boolean;
  readonly caps: readonly string[];
  readonly access: SessionAccessView | null;
  readonly pending: readonly PendingItem[];
  readonly recentTurns: readonly HostNotificationEvent[];
  readonly pendingFocus: Pick<PendingItem, "sessionId" | "kind" | "pendingId"> | null;
  readonly goal: SessionGoalValue | null;
  readonly activity: SessionActivityValue | null;
  readonly commands: readonly HostCommandSummary[] | null;
  readonly skills: readonly HostSkillSummary[] | null;
  readonly schedules: readonly ScheduleCatalogEntry[] | null;
  readonly pluginViews: readonly PluginInteractionView[] | null;
  readonly files: readonly FileListItem[] | null;
  readonly filesTruncated: boolean;
  readonly preview: { name: string; text: string } | null;
  readonly fileBytes: {
    name: string;
    bytes: Uint8Array;
    mode: "download" | ViewerMode;
    derived?: boolean;
    missingFonts?: readonly string[];
    sourceVersion?: string;
    target?: DeliverableTarget;
  } | null;
  readonly accessLost: boolean;
}

export type PlatformBusinessConnectResult = { ok: true } | PlatformAccountFailure | (PlatformFailureDiagnostics & {
  ok: false;
  error: "binding-unavailable" | "binding-invalid" | "connection-unavailable";
});

interface Options {
  account: Pick<PlatformAccountClient, "getSession" | "getAuthorizedSession" | "getScope" | "getDeviceId" | "getDeviceKeyFingerprint" | "currentGeneration" |
    "getTrust" | "sampleTrustedTime" | "ensureBusinessTime" | "activate" | "acceptScope" | "getBusinessBinding" | "recordConnectionDiagnostic">;
  platformId: string;
  platformOrigin: string;
  crypto: DeviceCrypto;
  transport: PinnedTransport;
  notifications?: PlatformNotificationRuntime;
  verifiedRegistration?: () => { registrationId: string; epoch: number } | null;
  onPendingReminderClosed?: (hostId: string, eventId: string) => void;
  allowsReminder?: (hostId: string, kind: "turn-result" | "approval" | "question") => boolean;
  /** Optional settings bucket for composer drafts and reading anchors. */
  settings?: KeyValueStore;
  newSessionSettings?: KeyValueStore;
  recent?: PlatformRecentSessions;
  onHostAccessChecked?: (result: ComputerAccessCheck) => void;
}

interface Active {
  readonly controller: AbortController;
  readonly identity: PlatformScope & PlatformRuntimeFence;
  readonly context: AccountContextV2;
  readonly rpc: PlatformBusinessRpcView;
  readonly connection: PlatformConnection;
  readonly isCurrent: () => boolean;
  readonly retiredSessions: Set<string>;
  pendingSync?: Promise<void>;
  pendingChanges?: Map<string, PendingItem | null>;
  follow?: { subId: string; sessionId: string; cursor: number };
  followAttempt?: Promise<void>;
  followOpening?: { sessionId: string; events: Record<string, unknown>[] };
}

interface ConnectionNotifications {
  caps?: readonly string[];
  sync?: Promise<void>;
  subscribed: boolean;
  nativeReady: boolean;
  cursor?: NotificationCursor;
  readonly pending: Map<string, PendingNotificationEvent>;
}

const emptySelection = {
  sessionId: null, pendingFocus: null, history: null, historyStatus: null, chat: null, following: false, access: null,
  files: null, filesTruncated: false, preview: null, fileBytes: null, accessLost: false,
  goal: null, activity: null, commands: null, skills: null, schedules: null, pluginViews: null,
};
/** Coalesce live assistant chunks so a burst does not republish the whole tree per frame. */
const CHAT_PUBLISH_DELAY_MS = 60;

function sendContent(message: string | readonly SendContentPart[]): SendContentPart[] {
  if (typeof message === "string") {
    const text = message.trim();
    if (text.length === 0 || text.length > 4000) throw unavailable();
    return [{ type: "text", text }];
  }
  if (message.length === 0 || message.length > 8) throw unavailable();
  const content: SendContentPart[] = [];
  for (const part of message) {
    if (part?.type === "text") {
      if (typeof part.text !== "string") throw unavailable();
      const text = part.text.trim();
      if (text.length === 0 || text.length > 4000) throw unavailable();
      content.push({ type: "text", text });
    } else if ((part?.type === "image" || part?.type === "file") && typeof part.attachmentId === "string"
      && part.attachmentId.length > 0 && part.attachmentId.length <= 200) {
      content.push({ type: part.type, attachmentId: part.attachmentId });
    } else throw unavailable();
  }
  return content;
}

function queueAction(action: QueueItemAction): QueueItemAction {
  if (action?.kind === "remove" || action?.kind === "steer") return { kind: action.kind };
  if (action?.kind !== "edit" || !Array.isArray(action.content) || action.content.length === 0 || action.content.length > 8) throw unavailable();
  const content: { type: "text"; text: string }[] = [];
  for (const part of action.content) {
    if (part?.type !== "text" || typeof part.text !== "string") throw unavailable();
    const text = part.text.trim();
    if (text.length === 0 || text.length > 4000) throw unavailable();
    content.push({ type: "text", text });
  }
  return { kind: "edit", content };
}

function projectionEnvelope(result: unknown, asOfSeq: number): Record<string, unknown> {
  if (result === null) return { kind: "sequenced", asOfSeq, values: {} };
  if (typeof result !== "object" || result === null || Array.isArray(result)) throw badFrame();
  const record = result as Record<string, unknown>;
  if (record.kind === undefined) return record;
  if ((record.kind === "sequenced" || record.kind === "migration-required")
    && typeof record.values === "object" && record.values !== null && !Array.isArray(record.values)) return record;
  throw badFrame();
}

function sessionSummary(item: Record<string, unknown>): PlatformBusinessSession {
  if (typeof item.sessionId !== "string" || item.sessionId === "" || item.sessionId.length > 512) throw badFrame();
  return {
    sessionId: item.sessionId,
    ...(typeof item.title === "string" && { title: item.title }),
    ...(typeof item.workspaceId === "string" && { workspaceId: item.workspaceId }),
    ...(item.archived === true ? { archived: true } : {}),
    ...(item.pinned === true ? { pinned: true } : {}),
    ...(typeof item.running === "boolean" ? { running: item.running } : {}),
    ...(typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) && item.updatedAt > 0 ? { updatedAt: item.updatedAt } : {}),
  };
}

function parseGoal(value: unknown): SessionGoalValue {
  const row = businessRecord(value);
  const goal = row?.goal;
  if (!row || (goal !== null && !isGoalView(goal))) throw badFrame();
  return { goal: goal as SessionGoalValue["goal"] };
}

function isGoalView(value: unknown): boolean {
  const row = businessRecord(value);
  return row !== undefined && typeof row.id === "string" && row.id.length > 0 && typeof row.revision === "number"
    && typeof row.objective === "string" && (row.phase === "active" || row.phase === "paused" || row.phase === "blocked" || row.phase === "complete");
}

function parseActivity(value: unknown, sessionId: string): SessionActivityValue {
  const row = businessRecord(value);
  const support = businessRecord(row?.support);
  if (!row || row.sessionId !== sessionId || !Array.isArray(row.subagents) || !Array.isArray(row.jobs) || row.truncated !== true && row.truncated !== false
    || support === undefined) throw badFrame();
  return row as unknown as SessionActivityValue;
}

function parseNamedRows<Key extends "commands" | "skills">(value: unknown, key: Key): Key extends "commands" ? HostCommandSummary[] : HostSkillSummary[] {
  const row = businessRecord(value);
  const items = row?.[key];
  if (!Array.isArray(items) || !items.every((item) => {
    const named = businessRecord(item);
    return named !== undefined && typeof named.name === "string" && typeof named.description === "string";
  })) throw badFrame();
  return items as Key extends "commands" ? HostCommandSummary[] : HostSkillSummary[];
}

function isModelSelection(value: unknown): value is ModelSelection {
  const row = businessRecord(value);
  return typeof row?.provider === "string" && row.provider.length > 0 && typeof row.model === "string" && row.model.length > 0
    && (row.reasoningEffort === undefined || typeof row.reasoningEffort === "string");
}

function isControlOption(value: unknown): value is ControlOption {
  const row = businessRecord(value);
  return row !== undefined && typeof row.id === "string" && row.id.length > 0 && typeof row.label === "string"
    && (row.description === undefined || typeof row.description === "string");
}

function isValidPresetId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function isValidPermissionId(value: unknown): value is string {
  return typeof value === "string" && value !== "custom" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
}

function parseControlCatalog(value: unknown): ControlCatalog {
  const row = businessRecord(value);
  if (!row || !Array.isArray(row.models) || !row.models.every((item) => {
    const option = businessRecord(item);
    return option !== undefined && isModelSelection(option) && typeof option.id === "string" && typeof option.label === "string"
      && (option.reasoningEfforts === undefined || Array.isArray(option.reasoningEfforts) && option.reasoningEfforts.every((effort) => typeof effort === "string"));
  }) || typeof row.canSelectModel !== "boolean") throw badFrame();
  if (row.presets !== undefined && (!Array.isArray(row.presets) || !row.presets.every(isControlOption))) throw badFrame();
  if (row.permissions !== undefined && (!Array.isArray(row.permissions) || !row.permissions.every(isControlOption))) throw badFrame();
  if (row.canSelectPreset !== undefined && typeof row.canSelectPreset !== "boolean") throw badFrame();
  if (row.canSelectPermission !== undefined && typeof row.canSelectPermission !== "boolean") throw badFrame();
  if (row.canManageWorkspaces !== undefined && typeof row.canManageWorkspaces !== "boolean") throw badFrame();
  return {
    ...row,
    models: row.models as ControlCatalog["models"],
    presets: (row.presets ?? []) as ControlCatalog["presets"],
    permissions: (row.permissions ?? []) as ControlCatalog["permissions"],
    canSelectModel: row.canSelectModel,
    canSelectPreset: row.canSelectPreset ?? false,
    canSelectPermission: row.canSelectPermission ?? false,
    canManageWorkspaces: row.canManageWorkspaces ?? false,
  };
}

function parseSessionControl(value: unknown, sessionId: string): SessionControlSettings {
  const row = businessRecord(value);
  if (!row || row.sessionId !== sessionId || typeof row.blank !== "boolean" || typeof row.running !== "boolean"
    || (row.model !== undefined && !isModelSelection(row.model))
    || (row.preset !== undefined && (typeof row.preset !== "string" || row.preset.length === 0))
    || (row.permission !== undefined && (typeof row.permission !== "string" || row.permission.length === 0))) throw badFrame();
  return row as unknown as SessionControlSettings;
}

function parseJobRecord(value: unknown, sessionId: string, jobId: string): SessionJob {
  const job = businessRecord(value);
  const output = businessRecord(job?.output);
  if (!job || job.id !== jobId || job.owner !== sessionId || typeof job.kind !== "string" || typeof job.label !== "string"
    || !["running", "stopping", "completed", "killed", "failed"].includes(String(job.status))
    || !Number.isSafeInteger(job.startedAt) || (job.startedAt as number) < 0
    || (job.finishedAt !== undefined && (!Number.isSafeInteger(job.finishedAt) || (job.finishedAt as number) < 0))
    || (job.progress !== undefined && typeof job.progress !== "string")
    || (job.detail !== undefined && typeof job.detail !== "string")
    || !output || !Number.isSafeInteger(output.total) || (output.total as number) < 0
    || !Number.isSafeInteger(output.earliest) || (output.earliest as number) < 0) throw badFrame();
  return job as unknown as SessionJob;
}

function parseJobOutput(value: unknown, sessionId: string, jobId: string): SessionJobOutputValue {
  const row = businessRecord(value);
  if (!row || row.sessionId !== sessionId || !Array.isArray(row.chunks)
    || !Number.isSafeInteger(row.next) || (row.next as number) < 0
    || typeof row.lossy !== "boolean" || typeof row.truncated !== "boolean") throw badFrame();
  const job = parseJobRecord(row.job, sessionId, jobId);
  const chunks: SessionJobChunk[] = row.chunks.map((entry) => {
    const chunk = businessRecord(entry);
    if (!chunk || !Number.isSafeInteger(chunk.at) || (chunk.at as number) < 0 || typeof chunk.text !== "string"
      || (chunk.channel !== undefined && chunk.channel !== "stdout" && chunk.channel !== "stderr" && chunk.channel !== "log")
      || (chunk.gapBefore !== undefined && chunk.gapBefore !== true)) throw badFrame();
    return chunk as unknown as SessionJobChunk;
  });
  return { sessionId, job, chunks, next: row.next as number, lossy: row.lossy, truncated: row.truncated };
}

function parseActivityHistory(value: unknown, sessionId: string, childSessionId: string): SessionActivityHistoryValue {
  const row = businessRecord(value);
  if (!row || row.sessionId !== sessionId || row.childSessionId !== childSessionId
    || !Number.isSafeInteger(row.cursor) || (row.cursor as number) < 0
    || typeof row.hasMore !== "boolean" || typeof row.truncated !== "boolean"
    || !Array.isArray(row.records) || !row.records.every(isSessionRecord)) throw badFrame();
  return {
    sessionId,
    childSessionId,
    cursor: row.cursor as number,
    records: row.records,
    hasMore: row.hasMore,
    truncated: row.truncated,
  };
}

function scheduleCas(entry: ScheduleCatalogEntry) {
  const { sessionId, status, lastDelivery: _last, ...expected } = entry;
  return { sessionId, id: entry.id, expected, expectedStatus: status };
}

function parseSchedules(value: unknown): ScheduleCatalogEntry[] {
  const rows = businessRecord(value)?.schedules;
  if (!Array.isArray(rows)) throw badFrame();
  return rows.map((row) => {
    const record = businessRecord(row);
    if (record === undefined || typeof record.id !== "string" || typeof record.sessionId !== "string"
      || typeof record.title !== "string" || (record.status !== "active" && record.status !== "paused" && record.status !== "inactive")) throw badFrame();
    return row as ScheduleCatalogEntry;
  });
}

function parsePluginViews(value: unknown): PluginInteractionView[] {
  const views = businessRecord(value)?.views;
  if (!Array.isArray(views)) throw badFrame();
  return views.map((row) => {
    const view = businessRecord(row);
    if (view === undefined || typeof view.viewId !== "string" || typeof view.token !== "string" || typeof view.title !== "string" || !Array.isArray(view.actions)) throw badFrame();
    return row as PluginInteractionView;
  });
}

function parsePluginInvoke(value: unknown): PluginInteractionsInvokeValue {
  const row = businessRecord(value);
  if ((row?.status !== "completed" && row?.status !== "unknown") || !Array.isArray(row.effects)) throw badFrame();
  return { status: row.status, effects: row.effects as PluginInteractionsInvokeValue["effects"] };
}

function isAssistantInner(value: unknown): value is AssistantInnerFrame {
  const frame = businessRecord(value);
  return frame?.type === "start" || frame?.type === "chunk" || frame?.type === "end";
}

function isSessionRecord(value: unknown): value is SessionRecord {
  const record = businessRecord(value);
  const event = businessRecord(record?.event);
  return record?.type === "event" && typeof event?.type === "string" && Number.isSafeInteger(event.seq) && Number.isSafeInteger(event.time);
}
const emptyState: PlatformBusinessState = {
  ...emptySelection, active: null, hostLabel: null, onlineReminders: false, workspaces: null, workspaceId: null, archivedFilter: "hide", sessions: null, mode: null, canCreate: false, canFork: false, caps: [], pending: [], recentTurns: [],
};
const unavailable = () => new PlatformBusinessRpcError("authority/unavailable");
const lostSession = () => new PlatformBusinessRpcError("resource/not-found");
const denied = () => new PlatformBusinessRpcError("permission/denied");
const badFrame = () => new PlatformBusinessRpcError("protocol/bad-frame");

const pendingKey = (item: Pick<PendingItem, "kind" | "pendingId">) => `${item.kind}:${item.pendingId}`;

function isQuestion(value: unknown): value is QuestionItem {
  const row = businessRecord(value);
  return !!row && typeof row.id === "string" && row.id.length > 0 && typeof row.question === "string"
    && [row.detail, row.header].every((text) => text === undefined || typeof text === "string")
    && [row.multiSelect, row.allowCustom].every((flag) => flag === undefined || typeof flag === "boolean")
    && (row.options === undefined || (Array.isArray(row.options) && row.options.every((value) => {
      const option = businessRecord(value);
      return !!option && typeof option.label === "string" && (option.description === undefined || typeof option.description === "string");
    })));
}

function parsePending(value: unknown): PendingItem | null {
  const row = businessRecord(value);
  if (!row || typeof row.sessionId !== "string" || !row.sessionId || typeof row.pendingId !== "string" || !row.pendingId
    || typeof row.agentId !== "string" || typeof row.answerable !== "boolean" || !Number.isSafeInteger(row.createdAt)
    || (row.expiresAt !== undefined && !Number.isSafeInteger(row.expiresAt))) return null;
  if (row.kind === "approval" && typeof row.toolName === "string" && [row.callId, row.commandText, row.diffText, row.reason, row.displayReason].every((text) => text === undefined || typeof text === "string")) {
    return row as unknown as PendingItem;
  }
  if (row.kind === "question" && typeof row.callId === "string" && (row.phase === "open" || row.phase === "continued")
    && (row.answerPath === "waterfall" || row.answerPath === "answer") && Array.isArray(row.questions) && row.questions.length > 0
    && row.questions.every(isQuestion)) return row as unknown as PendingItem;
  return null;
}

function validateBinding(value: VerifiedPlatformBinding, subject: PlatformBindingSubject, now: number): VerifiedPlatformBinding {
  const keys = ["platformId", "platformOrigin", "accountId", "hostId", "registrationId", "deviceId", "deviceKeyFingerprint"] satisfies (keyof PlatformBindingSubject)[];
  if (!keys.every((key) => value[key] === subject[key]) || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now) {
    throw unavailable();
  }
  createPlatformScope(value);
  const url = assertBusinessRoute(value.socketUrl, "socket");
  if (url.pathname !== PLATFORM_BUSINESS_PATH) throw unavailable();
  const pin = base64Decode(value.tlsSpkiSha256B64);
  const key = b64urlDecode(value.hostPublicKey);
  if (pin.length !== 32 || base64Encode(pin) !== value.tlsSpkiSha256B64
    || key.length !== 32 || b64urlEncode(key) !== value.hostPublicKey
    || toHex(sha256(key)) !== value.hostKeyFingerprint) throw unavailable();
  // The id is derived from the subject tuple, not chosen by the producer: a binding re-issued for
  // another host/account/device cannot keep a previously trusted id.
  if (value.bindingId !== platformBindingIdFromDigest(toHex(sha256(utf8(platformBindingIdInput(subject)))))) {
    throw unavailable();
  }
  // The platform binding carries the SPKI pin in the standard padded base64 wire form, while the
  // pinned transport (native PinnedTransport.validatePin) takes base64url without padding. Normalize
  // once here: passing the wire form through made the native call reject before it dialed, which the
  // UI could only report as a generic connection failure.
  return { ...subject, bindingId: value.bindingId, socketUrl: url.href, tlsSpkiSha256B64: b64urlEncode(pin),
    hostPublicKey: value.hostPublicKey, hostKeyFingerprint: value.hostKeyFingerprint, expiresAt: value.expiresAt };
}

/** Platform view state belongs to one accepted authority and is discarded on retirement. */
export class PlatformBusinessStore {
  private state = emptyState;
  private active: Active | null = null;
  private attempt: AbortController | null = null;
  private attemptHostId: string | null = null;
  private overview: AbortController | null = null;
  private listeners = new Set<() => void>();
  private listGeneration = 0;
  private historyGeneration = 0;
  private goalReadGeneration = 0;
  private currentFile: AbortController | null = null;
  private resourceAbort: AbortController | null = null;
  private readonly connectionNotifications = new WeakMap<PlatformConnection, ConnectionNotifications>();
  private readonly retiredSessions = new WeakMap<PlatformConnection, Set<string>>();
  private readonly notificationCheckpoints = new Map<string, NotificationCursor>();
  private readonly connections: PlatformConnections<Exclude<PlatformBusinessConnectResult, { ok: true }>>;
  private chatReducer: ChatReducer | null = null;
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

  private readonly options: Options;
  private readonly newSessionDrafts: NewSessionDrafts;
  private readonly deniedDraftHosts = new Map<string, string>();

  constructor(options: Options) {
    this.options = options;
    this.connections = new PlatformConnections<Exclude<PlatformBusinessConnectResult, { ok: true }>>({
      open: (subject, controller, isCurrent, callbacks) => this.openHost(subject, controller, isCurrent, callbacks),
      current: subject => this.currentSubject(subject),
      cancelled: () => ({ ok: false, error: "connection-unavailable", stage: "ws", code: "stale-generation" }),
      bootId: () => options.account.currentGeneration().bootId,
      now: () => options.account.sampleTrustedTime().now,
      onForegroundProbe: (subject, outcome, durationMs) => {
        if (this.currentSubject(subject)) options.account.recordConnectionDiagnostic({ path: "mobile/v3 foreground probe", outcome, durationMs },
          options.account.currentGeneration());
      },
      onFrame: (connection, frame) => this.receiveConnectionNotification(connection, frame),
      onClosed: connection => {
        void options.notifications?.unbindScope(connection.identity, connection.identity).catch(() => {});
      },
    });
    this.newSessionDrafts = new NewSessionDrafts(options.newSessionSettings ?? options.settings);
  }

  readonly getSnapshot = (): PlatformBusinessState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: PlatformBusinessState): void {
    this.state = next;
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

  private bindChat(sessionId: string): ChatReducer {
    this.releaseChat();
    const reducer = createChatReducer(sessionId);
    this.chatReducer = reducer;
    this.stopChat = reducer.subscribe((state) => this.noteChat(state));
    return reducer;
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
    this.overview?.abort();
    this.overview = null;
    for (const stop of this.attachmentStops.values()) stop.abort();
    this.attachmentStops.clear();
    this.sessionAttachmentCache.clear();
    this.releaseChat();
    this.resetFile();
    const attempt = this.attempt;
    const active = this.active;
    this.attempt = null;
    this.attemptHostId = null;
    if (active !== null) {
      this.dropFollow(active);
      active.rpc.close();
    }
    this.active = null;
    attempt?.abort();
    if (active?.controller !== attempt) active?.controller.abort();
    if (this.state !== emptyState) this.publish(emptyState);
  }

  private async openHost(subject: PlatformBindingSubject, controller: AbortController, isCurrent: () => boolean,
    callbacks: Pick<PlatformBusinessConnectOptions, "onText" | "onClosed">): Promise<
    Exclude<PlatformBusinessConnectResult, { ok: true }> | {
      ok: true;
      accepted: Awaited<ReturnType<typeof connectPlatformBusiness>>;
      expiresAt: number;
      authorized: () => boolean;
    }> {
    const options = this.options;
    const { account } = options;
    const generation = account.currentGeneration();
    const started = platformMonotonicNow();
    let stageStarted = started;
    let stage: PlatformConnectStage = "syncTime";
    const stages: Partial<Record<PlatformConnectStage, number>> = {};
    let trust: "reused" | "synced" | undefined;
    let connected = false;
    let failureCode: string | undefined;
    const nextStage = (next: PlatformConnectStage) => {
      stages[stage] = platformElapsedMs(stageStarted);
      stage = next;
      stageStarted = platformMonotonicNow();
    };
    const rejected = <F extends Exclude<PlatformBusinessConnectResult, { ok: true }>>(failure: F) => {
      failureCode = failure.code ?? failure.error;
      return { ...failure, stage };
    };
    const failed = (code: string) => rejected({ ok: false, error: "connection-unavailable", code } as const);
    try {
      if (!isCurrent()) return failed("stale-generation");
      const timeResult = await account.ensureBusinessTime({ signal: controller.signal });
      if (!timeResult.ok) return rejected(timeResult);
      trust = timeResult.value;
      if (!isCurrent()) return failed("stale-generation");
      const time = account.sampleTrustedTime();
      if (!checkPlatformTime(time).ok) return failed("time-untrusted");
      // The device proves its own logged-in account to the center and receives the host enrollment;
      // this is the only producer of a binding the store can trust.
      nextStage("binding");
      const incoming = await account.getBusinessBinding({
        hostId: subject.hostId, registrationId: subject.registrationId, signal: controller.signal,
      });
      if (!isCurrent()) return failed("stale-generation");
      if (!incoming.ok) return rejected(incoming);
      const bindingTime = account.sampleTrustedTime();
      if (!checkPlatformTime(bindingTime).ok) return failed("time-untrusted");
      let binding: VerifiedPlatformBinding;
      try { binding = validateBinding(incoming.value, subject, bindingTime.now); } catch {
        return rejected({ ok: false, error: "binding-invalid" });
      }
      nextStage("activate");
      const activation = await account.activate({ hostId: subject.hostId, registrationId: subject.registrationId, signal: controller.signal });
      if (!activation.ok) return rejected(activation);
      nextStage("ws");
      const nonce = b64urlEncode(await options.crypto.randomBytes(32));
      const bindingCurrent = () => {
        if (!isCurrent()) return false;
        const sample = account.sampleTrustedTime();
        return checkPlatformTime(sample).ok && sample.now < binding.expiresAt;
      };
      if (!bindingCurrent()) return failed("stale-generation");
      const accepted = await connectPlatformBusiness({
        transport: options.transport,
        url: binding.socketUrl,
        expectedSpkiB64: binding.tlsSpkiSha256B64,
        handshake: {
          lease: activation.value.signedLease, bindingId: binding.bindingId, connectionNonce: nonce,
          deviceId: subject.deviceId, deviceKeyFingerprint: subject.deviceKeyFingerprint, hostId: subject.hostId,
          hostKeyFingerprint: binding.hostKeyFingerprint, hostPublicKey: binding.hostPublicKey,
          platformId: subject.platformId, origin: subject.platformOrigin, keyset: () => account.getTrust()?.keyset ?? null,
          sign: (message) => options.crypto.signText(fromUtf8(message)), verify: platformEd25519Verify,
          sha256Hex: (bytes) => toHex(sha256(bytes)), time: () => account.sampleTrustedTime(), isCurrent: bindingCurrent,
        },
        signal: controller.signal,
        onSocketOpen: () => nextStage("handshake"),
        ...callbacks,
      });
      const expiresAt = Math.min(binding.expiresAt, accepted.lease.expiresAt, accepted.context.policyExpiresAt);
      const authorized = () => bindingCurrent() && account.sampleTrustedTime().now < expiresAt;
      if (!authorized()) {
        accepted.socket.close();
        return failed("stale-generation");
      }
      connected = true;
      return { ok: true, accepted, expiresAt, authorized };
    } catch (error) {
      return failed(platformExceptionCode(error) ?? "connection-unavailable");
    } finally {
      stages[stage] = platformElapsedMs(stageStarted);
      account.recordConnectionDiagnostic({ path: "mobile/v3 connect", durationMs: platformElapsedMs(started), stages, trust,
        outcome: connected ? "connected" : controller.signal.aborted ? "cancelled" : "failed", code: failureCode }, generation);
    }
  }

  private subject(hostId: string, registrationId: string): PlatformConnectionSubject | null {
    const { account, platformId, platformOrigin, verifiedRegistration } = this.options;
    const session = account.getAuthorizedSession();
    const registration = verifiedRegistration?.();
    if (!session || (verifiedRegistration && registration?.registrationId !== registrationId)) return null;
    return { platformId, platformOrigin, accountId: session.accountId, loginSessionId: session.loginSessionId,
      registrationId, registrationEpoch: registration?.epoch ?? 0, hostId,
      deviceId: session.deviceId, deviceKeyFingerprint: session.deviceKeyFingerprint };
  }

  private currentSubject(subject: PlatformConnectionSubject): boolean {
    const current = this.subject(subject.hostId, subject.registrationId);
    return current !== null && current.loginSessionId === subject.loginSessionId && current.accountId === subject.accountId
      && current.registrationEpoch === subject.registrationEpoch && current.deviceId === subject.deviceId
      && current.deviceKeyFingerprint === subject.deviceKeyFingerprint
      && this.options.account.getDeviceId() === subject.deviceId && this.options.account.getDeviceKeyFingerprint() === subject.deviceKeyFingerprint;
  }

  private revokeConnections(matches: (subject: PlatformConnectionSubject) => boolean): void {
    for (const [key, attempt] of this.compactionAttempts) {
      if (matches(attempt.subject)) this.compactionAttempts.delete(key);
    }
    this.connections.invalidate(matches, connection => {
      this.notificationCheckpoints.delete(this.notificationKey(connection));
      void this.options.notifications?.retire(connection.identity).catch(() => {});
    });
  }

  setForeground(foreground: boolean): void {
    this.connections.setForeground(foreground);
  }

  invalidateConnections(): void {
    this.compactionAttempts.clear();
    this.disconnect();
    this.connections.invalidate(() => true);
    this.notificationCheckpoints.clear();
  }

  async connect(input: { hostId: string; registrationId: string; displayName?: string; signal?: AbortSignal },
    expected?: { scope?: PlatformScope; isCurrent: () => boolean }): Promise<PlatformBusinessConnectResult> {
    this.disconnect();
    const { account } = this.options;
    const session = account.getAuthorizedSession();
    const subject = this.subject(input.hostId, input.registrationId);
    if (!session || !subject) return { ok: false, error: "not-logged-in", recoverable: true };
    const controller = new AbortController();
    this.attempt = controller;
    this.attemptHostId = input.hostId;
    const cancel = () => controller.abort();
    input.signal?.addEventListener("abort", cancel, { once: true });
    if (input.signal?.aborted) cancel();
    const generation = account.currentGeneration();
    const stillCurrent = () => !controller.signal.aborted && this.currentSubject(subject) && (expected?.isCurrent() ?? true)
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
      if (!stillCurrent() || (expected?.scope && !platformScopeMatches(identity, expected.scope))) return fail("stale-generation");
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
      this.publish({ ...emptyState, active: identity, mode: context.mode, hostLabel: input.displayName?.trim() || null });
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
  }

  noteDraftHostDenied(hostId: string): void {
    const login = this.options.account.getSession()?.loginSessionId;
    if (!login || this.options.account.getScope()?.hostId !== hostId || this.deniedDraftHosts.get(hostId) === login) return;
    this.deniedDraftHosts.set(hostId, login);
    this.publish({ ...this.state });
  }

  /** A short-lived read of another computer's authorized sessions. It never installs a foreground scope. */
  async readHostOverview(input: { hostId: string; registrationId: string; signal: AbortSignal }): Promise<PlatformHostOverview> {
    const { account } = this.options;
    const session = account.getAuthorizedSession();
    const subject = this.subject(input.hostId, input.registrationId);
    if (!session || !subject || this.overview || input.signal.aborted) throw unavailable();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    input.signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 15_000);
    this.overview = controller;
    const retired = new Set<string>();
    let rpc: PlatformBusinessRpcView | undefined;
    try {
      const result = await this.connections.acquire(subject, { onClosed: cancel, onFrame: frame => {
        const revoked = parseSessionAccessRevokedFrame(frame);
        if (revoked) retired.add(revoked.sessionId);
      } }, controller.signal).ready;
      if (!result.ok) {
        if (!controller.signal.aborted && this.currentSubject(subject)) this.retireDeniedHost({ ...input, session, failure: result });
        throw unavailable();
      }
      const connection = result.connection;
      const authorized = () => !controller.signal.aborted && connection.isCurrent();
      if (!authorized() || !connection.context.actions.includes("session.read")) throw unavailable();
      this.options.onHostAccessChecked?.({ hostId: input.hostId, registrationId: input.registrationId, session, failure: null });
      rpc = connection.rpc.view(authorized);
      const guard = { isCurrent: authorized };
      const host = await rpc.request("host/info", {}, guard);
      if (!Array.isArray(host?.caps) || !authorized()) throw unavailable();
      const [sessions, decisions] = await Promise.all([
        host.caps.includes("session/list") ? rpc.request("session/list", {}, guard).catch(() => null) : null,
        host.caps.includes("pending/list") ? rpc.request("pending/list", {}, guard).catch(() => null) : null,
      ]);
      if (!authorized()) throw unavailable();
      const visible = Array.isArray(sessions?.items) ? sessions.items.map((item) => {
        const row = businessRecord(item);
        if (!row) throw badFrame();
        return sessionSummary(row);
      }).filter(item => !retired.has(item.sessionId) && !this.retiredOn(connection).has(item.sessionId)) : null;
      const now = account.sampleTrustedTime().now;
      const ids = visible === null ? null : new Set(visible.map((row) => row.sessionId));
      let pending: number | undefined;
      if (ids && Array.isArray(decisions?.items)) {
        const keys = new Set<string>();
        for (const value of decisions.items) {
          const item = parsePending(value);
          if (item?.answerable && ids.has(item.sessionId) && (item.expiresAt === undefined || item.expiresAt > now)) {
            keys.add(pendingKey(item));
          }
        }
        pending = keys.size;
      }
      const running = visible?.every((item) => item.running !== undefined) ? visible.filter((item) => item.running).length : undefined;
      return { checkedAt: Date.now(), ...(running === undefined ? {} : { running }), ...(pending === undefined ? {} : { pending }) };
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", cancel);
      cancel();
      rpc?.close();
      if (this.overview === controller) this.overview = null;
    }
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
          if (sessionScopedNotFound && error instanceof PlatformBusinessRpcError && error.code === "resource/not-found"
            && isCurrent()) this.retireSession(active, sessionId);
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
    const { identity } = connection;
    this.compactionAttempts.delete(this.compactionAttemptKey(connection, sessionId));
    this.options.recent?.forgetSession(identity, sessionId);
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
        if ((type === "user/message" || type === "assistant/message" || surfaceOp !== undefined)
          && active.follow === follow && this.state.history === history && this.state.sessionId === follow.sessionId
          && this.hasSession(active, follow.sessionId) && this.chatReducer?.getState().lastSeq === seq) {
          this.options.recent?.recordHistory(active.identity, follow.sessionId, history);
        }
      }
      return;
    }
    if (frame.t === "approval/request" || frame.t === "question/request") {
      const pending = parsePending({ ...frame, kind: frame.t === "approval/request" ? "approval" : "question" });
      if (pending !== null && this.hasSession(active, pending.sessionId)) this.updatePending(active, pendingKey(pending), pending);
      return;
    }
    if (frame.t === "interaction/closed" && (frame.kind === "approval" || frame.kind === "question") && typeof frame.pendingId === "string") {
      this.updatePending(active, pendingKey({ kind: frame.kind, pendingId: frame.pendingId }), null);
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
        if (event.state === "closed") this.options.onPendingReminderClosed?.(connection.identity.hostId, event.id);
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
      if (active && this.hasSession(active, event.sessionId)) {
        const recentTurns = previousBoot === event.cursor.hostBootId ? this.state.recentTurns : [];
        this.publish({ ...this.state, recentTurns: [event, ...recentTurns.filter(item => item.sessionId !== event.sessionId)].slice(0, 50) });
      }
      if (state.nativeReady && this.options.notifications) void this.saveNotification(connection, state, event, alert).catch(() => {});
    } catch { /* Ignore malformed notification events. */ }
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
    await this.options.notifications?.record({ recordId: event.id, kind: event.kind, sessionId: event.sessionId, accessRevision,
      pushEventId: event.pushEventId,
      scopeKey: platformScopeKey(identity), actionIds: [], createdAt: now, expiresAt: now + 15 * 60_000,
    }, identity, identity, alert);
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
    if (!notifications) return;
    if (event.state === "closed") {
      state.pending.delete(event.id);
      void notifications.cancel(identity, identity, event.id).catch(() => {});
      return;
    }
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
      if (!Array.isArray(pending?.items) || !pending.items.some(item => {
        const current = parsePending(item);
        return current?.sessionId === event.sessionId && current.kind === event.kind && current.pendingId === event.pendingId
          && current.answerable && (current.expiresAt === undefined || current.expiresAt > this.options.account.sampleTrustedTime().now);
      })) return;
      const accessRevision = connection.context.mode === "shared" ? await this.notificationAccessRevision(connection, state, event.sessionId, isCurrent) : undefined;
      if (!isCurrent() || !allowed() || (connection.context.mode === "shared" && accessRevision === undefined)) return;
      await notifications.record({ recordId: event.id, pushEventId: event.id, kind: event.kind, sessionId: event.sessionId,
        pendingId: event.pendingId, accessRevision, scopeKey: platformScopeKey(identity), actionIds: [], createdAt: Date.now(),
        expiresAt: Date.now() + Math.min(15 * 60_000, event.expiresAt - this.options.account.sampleTrustedTime().now),
      }, identity, identity, true);
      if (!isCurrent() || !allowed()) await notifications.cancel(identity, identity, event.id);
    })().catch(() => {});
  }

  async loadCapabilities(): Promise<void> {
    const active = this.requireActive();
    const info = businessRecord(await active.rpc.request("host/info", {}));
    this.requireActive(active);
    if (!Array.isArray(info?.caps) || !info.caps.every((cap) => typeof cap === "string")) throw badFrame();
    const caps = Array.from(new Set<string>(info.caps));
    this.notificationState(active.connection).caps = caps;
    this.publish({ ...this.state, caps,
      canCreate: active.context.actions.includes("session.create") && caps.includes("session/create"),
      canFork: active.context.actions.includes("session.fork") && caps.includes("session/fork"),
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
        if (response.reset && state.cursor === cursor && this.active?.connection === connection && this.state.recentTurns.length > 0) {
          this.publish({ ...this.state, recentTurns: [] });
        }
        this.advanceNotificationCursor(connection, state, checkpoint);
      }
      state.subscribed = true;
    })().finally(() => { state.sync = undefined; });
    return state.sync;
  }

  holdBackground(hostId: string, registrationId: string, signal: AbortSignal, onClosed: () => void) {
    const subject = this.subject(hostId, registrationId);
    const session = this.options.account.getAuthorizedSession();
    if (!subject || !session) return { ready: Promise.resolve({ ok: false, denied: true } as const), release() {} };
    const hold = this.connections.acquire(subject, { keepInBackground: true, onClosed }, signal);
    return {
      release: hold.release,
      ready: hold.ready.then(async result => {
        if (!result.ok) {
          if (!signal.aborted && this.currentSubject(subject)) this.retireDeniedHost({ hostId, registrationId, session, failure: result });
          return { ok: false, denied: hostAccessDenied(result) } as const;
        }
        const { connection } = result;
        if (signal.aborted || !connection.isCurrent() || !connection.context.actions.includes("session.read")) return { ok: false, denied: true } as const;
        const state = this.notificationState(connection);
        // The service anchor requires a native fence regardless of the host's notification capabilities.
        state.nativeReady = await this.options.notifications?.bindScope(connection.identity, connection.identity, connection.isCurrent).catch(() => false) ?? false;
        await this.subscribeConnectionNotifications(connection).catch(() => {});
        if (signal.aborted || !connection.isCurrent()) {
          if (state.nativeReady && !connection.isCurrent()) await this.options.notifications?.unbindScope(connection.identity, connection.identity).catch(() => {});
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

  async listSessions(): Promise<void> {
    const active = this.requireSessionRead();
    const sequence = ++this.listGeneration;
    const requestedFilter = this.state.archivedFilter;
    const [response, registry] = await Promise.all([
      this.state.caps.includes("session/list")
        ? active.rpc.request("session/list", requestedFilter === "hide" ? {} : { archived: requestedFilter })
        : null,
      this.state.caps.includes(CAP_WORKSPACE_LIST) ? active.rpc.request(CAP_WORKSPACE_LIST, {}) : null,
    ]);
    this.requireActive(active);
    if (sequence !== this.listGeneration) return;
    if ((this.state.caps.includes("session/list") && !Array.isArray(response?.items)) ||
      (this.state.caps.includes(CAP_WORKSPACE_LIST) && !Array.isArray(registry?.items))) throw badFrame();
    const workspaces: PlatformWorkspace[] | null = registry?.items.map((row: unknown) => {
      const item = businessRecord(row);
      if (typeof item?.workspaceId !== "string" || !item.workspaceId || typeof item.title !== "string" ||
        typeof item.sessionCount !== "number" || !Number.isSafeInteger(item.sessionCount) || item.sessionCount < 0) throw badFrame();
      return { workspaceId: item.workspaceId, title: item.title, sessionCount: item.sessionCount };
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

  closeSelection(): void {
    ++this.historyGeneration;
    this.sessionAttachmentCache.clear();
    this.resetFile();
    if (this.active) this.dropFollow(this.active);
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
    ++this.historyGeneration;
    this.resetFile();
    this.dropFollow(active);
    this.publish({ ...this.state, ...emptySelection, workspaceId: nextWorkspaceId, sessionId, pendingFocus, historyStatus: "loading" });
    const guard = this.selection(active, sessionId);
    try {
      if (this.state.caps.includes("session/subscribe")) await this.followSession(isCurrent);
      else await this.refreshHistory(isCurrent);
      if (isCurrent() && guard.request.isCurrent()) {
        const summary = this.state.sessions?.find(row => row.sessionId === sessionId);
        if (summary) this.options.recent?.recordOpened(active.identity, summary);
      }
    } catch (error) {
      if (guard.request.isCurrent() && this.state.history === null) this.publish({ ...this.state, historyStatus: "failed" });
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
    active.followAttempt = (async () => {
      // An obsolete successful subscribe still needs to release its host subscription.
      const response = await guard.settle(active.rpc.request("session/subscribe", { sessionId, assistantStream: true, maxMessages: 40 }), true);
      const subId = typeof response?.subId === "string" && response.subId.length > 0 ? response.subId : undefined;
      try {
        guard.check();
        if (!isCurrent()) throw lostSession();
        const { snapshot } = response;
        if (!subId || !snapshot || !Number.isSafeInteger(snapshot.cursor) || snapshot.cursor < 0
          || typeof snapshot.hasMore !== "boolean" || !Array.isArray(snapshot.records)
          || !snapshot.records.every((record) => isSessionRecord(record) && record.event.seq <= snapshot.cursor)) throw badFrame();
        active.follow = { subId, sessionId, cursor: snapshot.cursor };
        active.followOpening = undefined;
        const reducer = this.bindChat(sessionId);
        this.applyChat((chat) => chat.applySnapshot(snapshot, sessionId), true);
        const history = { records: snapshot.records, hasMore: snapshot.hasMore };
        this.publish({ ...this.state, following: true, historyStatus: null, history, chat: reducer.getState() });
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
    })().finally(() => { active.followOpening = undefined; active.followAttempt = undefined; });
    return active.followAttempt;
  }

  async refreshHistory(isCurrent: () => boolean = () => true): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("session/history", { sessionId, throughSeq: Number.MAX_SAFE_INTEGER, maxMessages: 40 }, guard.request), true);
    guard.check();
    if (!isCurrent()) throw lostSession();
    if (!Array.isArray(result?.records) || typeof result.hasMore !== "boolean" || !result.records.every(isSessionRecord)) throw badFrame();
    this.publish({ ...this.state, history: result, historyStatus: null });
    if (isCurrent() && guard.request.isCurrent() && this.state.history === result) {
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
    this.applyChat((chat) => chat.prependHistory(result), true);
    return result.records.length > 0;
  }

  private async operationId(): Promise<string> {
    const bytes = await this.options.crypto.randomBytes(16);
    if (bytes.length !== 16) throw new PlatformBusinessRpcError("operation/unknown");
    return "bop_" + b64urlEncode(bytes);
  }

  private accessView(active: Active, sessionId: string, value: unknown): SessionAccessView {
    const access = parseSessionAccessView(value);
    const accountId = active.identity.accountId;
    if (access === null || access.sessionId !== sessionId || (access.canManageSharing &&
      (active.context.mode !== "shared" || access.ownerAccountId !== accountId || !active.context.actions.includes("session.share")))) throw badFrame();
    return access;
  }

  async openFromNotification(target: PlatformNotificationDestination, isCurrent: () => boolean): Promise<PlatformBusinessState["active"] | undefined> {
    const { account } = this.options;
    const session = account.getAuthorizedSession();
    const expected = { ...target.scope, ...target.fence };
    const sameProcess = target.fence.bootId === account.currentGeneration().bootId;
    const ready = () => {
      if (sameProcess) return this.connections.hasReady(connection => platformFenceMatches(connection.identity, expected));
      const remembered = account.getScope();
      return remembered !== null && platformScopeMatches(remembered, target.scope);
    };
    const stillCurrent = () => isCurrent() && Date.now() < target.expiresAt && session?.accountId === target.scope.accountId
      && account.getAuthorizedSession()?.loginSessionId === session.loginSessionId && ready();
    try {
      if (!stillCurrent() || this.attempt !== null) return;
      // Only a live, exact source fence can select the host in this process.
      if (!sameProcess && this.active) return;
      if (!this.active || (sameProcess && !platformFenceMatches(this.active.identity, expected))) {
        const connection = await this.connect({ hostId: target.scope.hostId, registrationId: target.scope.registrationId },
          { scope: target.scope, isCurrent: stillCurrent });
        if (!connection.ok || !stillCurrent()) return;
      }
      const active = this.requireSessionRead();
      if (!platformScopeMatches(active.identity, target.scope)) return;
      return this.openReminderSession(active, target.sessionId, stillCurrent, target.pending, { revision: target.accessRevision });
    } catch { /* Denied or unreachable targets cannot open a session. */ }
  }

  async openResolvedPush(target: PushResolveResponse, registrationId: string, isCurrent: () => boolean): Promise<PlatformBusinessState["active"] | undefined> {
    const stillCurrent = () => isCurrent() && Date.now() < target.expiresAt;
    if (!stillCurrent() || this.attempt !== null) return;
    try {
      if (this.active?.identity.hostId !== target.hostId || this.active.identity.registrationId !== registrationId || !this.active.isCurrent()) {
        const result = await this.connect({ hostId: target.hostId, registrationId }, { isCurrent: stillCurrent });
        if (!result.ok || !stillCurrent()) return;
      }
      const active = this.requireSessionRead();
      if (active.identity.hostId !== target.hostId || active.identity.registrationId !== registrationId) return;
      const pending = target.kind === "session/turn-ended" ? undefined : {
        kind: target.kind === "approval/request" ? "approval" as const : "question" as const,
        pendingId: target.pendingId,
      };
      return this.openReminderSession(active, target.sessionId, stillCurrent, pending);
    } catch { /* Denied or unreachable targets cannot open a session. */ }
  }

  private async openReminderSession(active: Active, sessionId: string, isCurrent: () => boolean,
    pending: PlatformNotificationDestination["pending"], exactAccess?: { revision?: number }): Promise<PlatformBusinessState["active"] | undefined> {
    let selectionAttempt: number | undefined;
    const startingSelection = this.historyGeneration;
    const current = () => this.active === active && active.isCurrent() && isCurrent();
    const selected = () => current() && this.historyGeneration === startingSelection;
    try {
      if (!selected() || active.retiredSessions.has(sessionId)) return;
      if (this.state.caps.length === 0) await this.loadCapabilities();
      if (!selected()) return;
      // Read current host authorization even if a previous list was cached in the foreground.
      await this.listSessions();
      if (!selected() || !this.hasSession(active, sessionId)) return;
      if (active.context.mode === "shared") {
        if (exactAccess && exactAccess.revision === undefined) return;
        const guard = this.selection(active, sessionId, false);
        const response = await guard.settle(active.rpc.request("session/access/get", { sessionId }, guard.request), true);
        guard.check();
        const access = this.accessView(active, sessionId, response);
        if (!selected() || (exactAccess && access.accessRevision !== exactAccess.revision)) return;
      }
      if (pending) {
        await this.refreshPending();
        if (!selected() || !this.state.pending.some(item => item.sessionId === sessionId && item.kind === pending.kind
          && item.pendingId === pending.pendingId && item.answerable
          && (item.expiresAt === undefined || item.expiresAt > this.options.account.sampleTrustedTime().now))) return;
      }
      selectionAttempt = this.historyGeneration + 1;
      await this.openSelection(sessionId, current, pending ? { ...pending, sessionId } : null);
      if (current() && this.hasSession(active, sessionId) && this.historyGeneration === selectionAttempt && this.state.sessionId === sessionId) {
        selectionAttempt = undefined;
        return active.identity;
      }
    } catch {
      // A late response or lost grant must leave the conversation closed.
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

  async listNewSessionSkills(target: NewSessionDraftTarget, sessionId?: string): Promise<readonly HostSkillSummary[]> {
    const active = this.requireSessionRead();
    const guard = this.newSessionGuard(target, active, sessionId);
    if (!this.state.caps.includes("skill/list") || (sessionId === undefined && active.context.mode === "shared")) throw denied();
    const result = await active.rpc.request("skill/list", sessionId ? { sessionId } : {
      draft: true, ...(target.workspaceId === null ? {} : { workspaceId: target.workspaceId }),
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
    if (!this.state.canCreate || (this.state.caps.includes(CAP_WORKSPACE_LIST) && this.state.workspaces === null)
      || (target.workspaceId !== null && !this.state.workspaces?.some(row => row.workspaceId === target.workspaceId))) throw denied();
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
    const uploaded: DraftAttachment[] = [];
    for (const item of draft.attachments) {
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
          await options.save(prepared);
          guard.check();
          receipt = await upload(renewed);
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

  async createSession(): Promise<string> {
    const active = this.requireActive();
    const { workspaceId } = this.state;
    const selection = this.historyGeneration;
    const check = () => {
      this.requireActive(active);
      if (!this.state.canCreate || this.historyGeneration !== selection || this.state.workspaceId !== workspaceId ||
        (this.state.caps.includes(CAP_WORKSPACE_LIST) && this.state.workspaces === null)) throw denied();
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

  async sendMessage(message: string | readonly SendContentPart[], mode: "queue" | "steer" = "queue"): Promise<void> {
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
    const send = async () => {
      guard.check();
      const operationId = await this.operationId();
      guard.check();
      await guard.settle(this.submitMessage(active, sessionId, operationId, content, mode, guard.request.isCurrent), true);
      // An acknowledged send clears the preceding draft even if its socket has closed.
      if (authorization?.isCurrent() && !active.retiredSessions.has(sessionId)) await storage?.clear(key).catch(() => {});
      guard.check();
    };
    if (storage) await storage.run(key, send);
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

  async updateQueue(itemId: string, action: QueueItemAction): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (!this.state.caps.includes("session/queue/update") || sessionId === null) throw denied();
    if (itemId.trim().length === 0) throw unavailable();
    const normalized = queueAction(action);
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/queue/update", {
      sessionId, operationId, itemId, action: normalized,
    }, guard.request), true);
    guard.check();
    if (result?.accepted !== true) throw badFrame();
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

  async stopSession(): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("session/stop")) throw denied();
    const guard = this.selection(active, sessionId);
    const operationId = await this.operationId();
    guard.check();
    const result = await guard.settle(active.rpc.request("session/stop", { sessionId, operationId }, guard.request), true);
    guard.check();
    if (result?.accepted !== true) throw badFrame();
    this.applyChat((reducer) => reducer.noteStopAccepted(), true);
  }

  async refreshPending(): Promise<void> {
    const active = this.requireSessionRead();
    if (!this.state.caps.includes("pending/list")) return;
    if (active.pendingSync) return active.pendingSync;
    const changes = new Map<string, PendingItem | null>();
    active.pendingChanges = changes;
    active.pendingSync = active.rpc.request("pending/list", {}).then((result) => {
      this.requireActive(active);
      if (!Array.isArray(result?.items)) throw badFrame();
      const pending = new Map<string, PendingItem>();
      for (const value of result.items) {
        const item = parsePending(value);
        if (item !== null) pending.set(pendingKey(item), item);
      }
      // Frames observed during the round trip take precedence over the older snapshot.
      for (const [key, item] of changes) {
        if (item === null) pending.delete(key);
        else pending.set(key, item);
      }
      this.publish({ ...this.state, pending: [...pending.values()].filter((item) => this.hasSession(active, item.sessionId)) });
    }).finally(() => {
      active.pendingChanges = undefined;
      active.pendingSync = undefined;
    });
    return active.pendingSync;
  }

  async respondPending(sessionId: string, pendingId: string, answer:
    | { kind: "approval"; value: MethodArgsMap["approval/respond"]["value"] }
    | { kind: "question"; answers: MethodArgsMap["question/respond"]["answers"] }): Promise<void> {
    const active = this.requireSessionRead();
    const guard = this.selection(active, sessionId);
    const pending = this.state.pending.find((item) => item.sessionId === sessionId && item.pendingId === pendingId && item.kind === answer.kind);
    const canRespond = () => pending?.answerable === true && this.state.pending.includes(pending)
      && (pending.expiresAt === undefined || pending.expiresAt > this.options.account.sampleTrustedTime().now);
    if (!canRespond()) throw denied();
    const operationId = await this.operationId();
    guard.check();
    if (!canRespond()) throw denied();
    const response = await guard.settle(answer.kind === "approval"
      ? active.rpc.request("approval/respond", { sessionId, pendingId, value: answer.value, operationId }, guard.request)
      : active.rpc.request("question/respond", { sessionId, pendingId, answers: answer.answers, operationId }, guard.request));
    guard.check();
    if (response?.submitted !== true) throw badFrame();
    if (pending !== undefined && this.state.pending.includes(pending)) this.updatePending(active, pendingKey(pending), null);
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

  async refreshActivity(): Promise<SessionActivityValue> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null || !this.state.caps.includes("session/activity")) throw denied();
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("session/activity", { sessionId }, guard.request), true);
    guard.check();
    const activity = parseActivity(result, sessionId);
    this.publish({ ...this.state, activity });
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

  private fileRequest(target: DeliverableTarget) {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    if (!this.state.caps.includes("file")) throw new PlatformBusinessRpcError("protocol/unsupported-capability");
    const { seq, index } = target;
    if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(index) || index < 0) {
      throw new PlatformBusinessRpcError("request/invalid");
    }
    const guard = this.selection(active, sessionId);
    this.closeFile();
    const controller = new AbortController();
    this.currentFile = controller;
    const isCurrent = () => !controller.signal.aborted && this.currentFile === controller && guard.request.isCurrent();
    const check = () => { guard.check(); if (!isCurrent()) throw lostSession(); };
    const args = { sessionId, target: { seq, index } };
    const request = { sessionId, isCurrent };
    const settle = async <T>(result: Promise<T>): Promise<T> => {
      let value: T;
      try {
        value = await result;
      } catch (error) {
        if (isCurrent() && error instanceof PlatformBusinessRpcError && error.code === "resource/not-found") {
          this.retireSession(active, sessionId);
        }
        throw error;
      }
      check();
      return value;
    };
    const stat = async () => {
      const value = await settle(active.rpc.request("file/stat", args, request));
      if (!value || businessRecord(value)?.absent === true) throw new PlatformBusinessRpcError("file/not-found");
      if (value.inWorkspace !== true) throw new PlatformBusinessRpcError("file/workspace-unverified");
      if (typeof value.name !== "string" || !value.name || !["text", "binary", "unknown"].includes(value.kind)) throw badFrame();
      if (typeof value.version !== "string" || !value.version) throw new PlatformBusinessRpcError("file/unavailable");
      if (value.bytes !== undefined && (!Number.isSafeInteger(value.bytes) || value.bytes < 0)) throw badFrame();
      if (value.bytes !== undefined && value.bytes > DEFAULT_LIMITS.fileMaxBytes) throw new PlatformBusinessRpcError("file/too-large");
      return { ...value, version: value.version };
    };
    return { active, args, check, request, settle, stat, signal: controller.signal };
  }

  async loadFiles(): Promise<void> {
    const active = this.requireSessionRead();
    const { sessionId } = this.state;
    if (sessionId === null) throw lostSession();
    if (!this.state.caps.includes("file")) throw new PlatformBusinessRpcError("protocol/unsupported-capability");
    const guard = this.selection(active, sessionId);
    const result = await guard.settle(active.rpc.request("file/list", { sessionId, maxItems: 30 }, guard.request), true);
    guard.check();
    if (result?.sessionId !== sessionId || typeof result.truncated !== "boolean" || !Array.isArray(result.items)
      || !result.items.every((item) => item && typeof item.name === "string"
        && Number.isSafeInteger(item.seq) && item.seq >= 0 && Number.isSafeInteger(item.index) && item.index >= 0)) throw badFrame();
    this.publish({ ...this.state, files: result.items, filesTruncated: result.truncated });
  }

  async previewText(target: DeliverableTarget): Promise<void> {
    const { active, args, check, stat: getStat, request, settle } = this.fileRequest(target);
    const stat = await getStat();
    if (stat.kind !== "text") throw new PlatformBusinessRpcError("file/preview-unsupported");
    if (stat.previewable !== true) throw new PlatformBusinessRpcError("file/preview-too-large");
    // A bounded, in-memory preview. Never persist host bytes or expose resource URLs to this panel.
    const length = 8192;
    const read = await settle(active.rpc.request("file/read", {
      ...args, offset: 0, length, purpose: "preview", expectedVersion: stat.version,
    }, request));
    if (read?.kind !== "text" || read.offset !== 0 || !Number.isSafeInteger(read.length) || read.length < 0 || read.length > length
      || typeof read.data !== "string" || read.data.length > Math.ceil(length / 3) * 4) throw badFrame();
    if (read.version !== stat.version) throw new PlatformBusinessRpcError("file/conflict");
    const bytes = base64Decode(read.data);
    if (bytes.length !== read.length || base64Encode(bytes) !== read.data) throw badFrame();
    check();
    this.publish({ ...this.state, preview: { name: stat.name, text: fromUtf8(bytes) + (read.eof ? "" : "\n…") } });
  }

  async readFile(target: DeliverableTarget, requestedMode: "download" | "pdf" | "view" | "preview" = "preview"): Promise<void> {
    const { active, args, check, request, settle, stat: getStat, signal } = this.fileRequest(target);
    const stat = await getStat();
    if (stat.bytes === undefined) throw new PlatformBusinessRpcError("file/unavailable");
    const kind = previewMode(stat.name, stat.kind);
    const mode = requestedMode === "preview" ? deliverablePreviewAction(stat.name, stat.kind, this.state.caps) : requestedMode;
    const storedMode = mode === "view" ? viewableDeliverableMode(stat.name, stat.kind) : mode;
    const derived = mode === "pdf" && kind === "office";
    if (storedMode === null || (mode === "pdf" && kind !== "pdf" && (!derived || !this.state.caps.includes("file/preview")))) {
      throw new PlatformBusinessRpcError("file/preview-unsupported");
    }
    if (mode !== "download" && !derived && stat.bytes > renderByteLimit(kind)) {
      throw new PlatformBusinessRpcError("file/preview-too-large");
    }
    const pdfArgs = { ...args, format: "pdf" as const, expectedSourceVersion: stat.version };
    const abort = () => {
      if (this.active !== active || !active.isCurrent() || active.retiredSessions.has(args.sessionId)) return;
      const operation = derived ? active.rpc.request("file/preview/abort", { ...args, format: "pdf" })
        : active.rpc.request("file/read/abort", args);
      void operation.catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      let bytes: Uint8Array;
      let missingFonts: string[] | undefined;
      if (derived) {
        const rendered = await settle(active.rpc.request("file/preview/stat", pdfArgs, request));
        if (!rendered || typeof rendered.sourceVersion !== "string" || typeof rendered.version !== "string" || !rendered.version
          || !Number.isSafeInteger(rendered.bytes) || rendered.bytes < 0 || !Array.isArray(rendered.missingFonts)
          || !rendered.missingFonts.every((font) => typeof font === "string")) throw badFrame();
        if (rendered.sourceVersion !== stat.version) throw new PlatformBusinessRpcError("file/conflict");
        const maxBytes = renderByteLimit("pdf");
        if (rendered.bytes > maxBytes) throw new PlatformBusinessRpcError("file/preview-too-large");
        bytes = await readPreviewBytes(async (offset, length) => {
          const value = await settle(active.rpc.request("file/preview/read", { ...pdfArgs, expectedVersion: rendered.version, offset, length }, request));
          if (!value) throw badFrame();
          if (value.sourceVersion !== stat.version || value.version !== rendered.version) throw new PlatformBusinessRpcError("file/conflict");
          return value;
        }, { ...rendered, maxBytes, chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal });
        missingFonts = rendered.missingFonts;
      } else {
        bytes = new Uint8Array(stat.bytes);
        const result = await downloadDeliverable({ stat: async () => stat, read: async (window) => {
          const value = await settle(active.rpc.request("file/read", window, request));
          if (!value) throw badFrame();
          if (value.version !== stat.version) throw new PlatformBusinessRpcError("file/conflict");
          if (value.bytes !== stat.bytes || value.kind !== stat.kind || (value.offset + value.length === stat.bytes && !value.eof)) throw badFrame();
          return value;
        } }, { sessionId: args.sessionId, ...args.target }, {
          purpose: "download", expectedVersion: stat.version, chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal,
        }, async (chunk, offset) => { check(); bytes.set(chunk, offset); });
        if (result.received !== stat.bytes) throw badFrame();
      }
      check();
      this.publish({
        ...this.state,
        fileBytes: {
          name: stat.name, mode: storedMode, bytes, ...(missingFonts === undefined ? {} : { missingFonts }),
          ...(derived ? { derived: true } : {}),
          ...(mode === "download" ? {} : { sourceVersion: stat.version, target: args.target }),
        },
      });
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  /** Read viewer-discovered HTML/Markdown dependencies. The caller remounts the document without a native bridge. */
  async readPreviewResources(paths: readonly string[]): Promise<Record<string, ViewerResource>> {
    const active = this.requireSessionRead();
    const file = this.state.fileBytes;
    const sessionId = this.state.sessionId;
    if (!file?.target || !file.sourceVersion || sessionId === null || (file.mode !== "markdown" && file.mode !== "html")) throw denied();
    if (!this.state.caps.includes("file/resource") || paths.length > VIEWER_LIMITS.resources) throw denied();
    const unique: string[] = [];
    for (const path of paths) {
      if (normalizeResourcePath(path) !== path) throw denied();
      if (!unique.includes(path)) unique.push(path);
    }
    if (unique.length === 0) return {};
    const guard = this.selection(active, sessionId);
    this.resourceAbort?.abort();
    const controller = new AbortController();
    this.resourceAbort = controller;
    const signal = controller.signal;
    const root = { sessionId, target: file.target };
    const abort = () => {
      if (this.active !== active || !active.isCurrent() || active.retiredSessions.has(sessionId)) return;
      void active.rpc.request("file/resource/abort", root).catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const resources: Record<string, ViewerResource> = {};
      let total = file.bytes.byteLength;
      for (const path of unique) {
        const request = {
          sessionId,
          isCurrent: () => !signal.aborted && this.resourceAbort === controller && guard.request.isCurrent() && this.state.fileBytes === file,
        };
        const check = () => { guard.check(); if (!request.isCurrent()) throw lostSession(); };
        const relativePath = resourceRelativePath(path);
        const stat: FileResourceStatValue = await active.rpc.request("file/resource/stat", { ...root, relativePath, expectedSourceVersion: file.sourceVersion }, request);
        check();
        if (!stat || stat.sourceVersion !== file.sourceVersion || typeof stat.version !== "string" || stat.version.length === 0
          || !Number.isSafeInteger(stat.bytes) || stat.bytes < 0 || stat.bytes > VIEWER_LIMITS.resourceBytes) throw badFrame();
        if (total + stat.bytes > VIEWER_LIMITS.totalBytes) throw denied();
        const bytes = await readPreviewBytes(async (offset, length) => {
          check();
          const value = await active.rpc.request("file/resource/read", {
            ...root, relativePath, expectedSourceVersion: file.sourceVersion, expectedVersion: stat.version, offset, length,
          }, request);
          check();
          return value;
        }, {
          bytes: stat.bytes, maxBytes: VIEWER_LIMITS.resourceBytes, version: stat.version, sourceVersion: file.sourceVersion,
          chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal,
        });
        check();
        total += bytes.byteLength;
        const mime = resourceMime(path);
        if (mime === "application/octet-stream") throw denied();
        resources[path] = { base64: encodeBase64(bytes), mime };
      }
      guard.check();
      if (this.state.fileBytes !== file) throw lostSession();
      return resources;
    } finally {
      signal.removeEventListener("abort", abort);
      if (this.resourceAbort === controller) this.resourceAbort = null;
    }
  }
}

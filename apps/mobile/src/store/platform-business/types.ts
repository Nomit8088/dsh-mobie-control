import type {
  AccountContextV2,
  ArchivedFilter,
  FileListItem,
  HostCommandSummary,
  HostNotificationEvent,
  HostSkillSummary,
  ImageMediaType,
  NotificationCursor,
  PendingItem,
  PendingNotificationEvent,
  PlatformBusinessBinding,
  PluginInteractionView,
  ScheduleCatalogEntry,
  SessionAccessView,
  SessionActivityValue,
  SessionGoalValue,
  SessionTeamValue,
  SessionTimelineValue,
  SessionPage,
  DeliverableTarget,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient, PlatformAccountFailure } from "../../agent/platform-account.ts";
import type { ChatViewState } from "../../contracts/chat.ts";
import type { DeviceCrypto } from "../../contracts/crypto.ts";
import type { PlatformNotificationDestination } from "../../contracts/notifications.ts";
import type { PlatformFailureDiagnostics } from "../../contracts/platform-diagnostics.ts";
import type { KeyValueStore } from "../../contracts/storage.ts";
import type { PinnedTransport } from "../../contracts/transport.ts";
import type { IrohTransportAdapter } from "../../transport/iroh-business.ts";
import type { PlatformNotificationRuntime } from "../../native/platform-notification-runtime.ts";
import { PlatformBusinessRpcError, type PlatformBusinessRpcView } from "../../protocol/platform-client.ts";
import type { DownloadTempSink } from "../../preview/reader.ts";
import type { ViewerMode } from "../../preview/viewer/model.ts";
import type { PlatformConnection } from "../../transport/platform-connections.ts";
import { applyArchivedFilter } from "../../ui/codex/session-organization.ts";
import type { ComputerAccessCheck } from "../platform-computers.ts";
import type { PlatformRecentSessions } from "../platform-recent.ts";
import type { PlatformOfflineOutbox } from "../platform-outbox.ts";
import type { PlatformRuntimeFence, PlatformScope } from "../platform-scope.ts";
import type { ApprovalRiskLevel } from "../../chat/approval-risk.ts";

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

export const SESSION_ATTACHMENT_CACHE_MAX_ENTRIES = 8;
export const SESSION_ATTACHMENT_CACHE_MAX_BYTES = 12 * 1024 * 1024;

export interface PlatformHostOverviewPendingItem {
  readonly hostId: string;
  readonly sessionId: string;
  readonly sessionTitle?: string;
  readonly workspaceId?: string;
  readonly kind: "approval" | "question";
  readonly pendingId: string;
  readonly interactionKey?: string;
  readonly status?: "check";
  readonly summary: string;
  readonly toolName?: string;
  readonly risk?: ApprovalRiskLevel;
  readonly createdAt: number;
  readonly expiresAt?: number;
}

export interface PlatformHostOverviewRunningItem {
  readonly hostId: string;
  readonly sessionId: string;
  readonly sessionTitle?: string;
  readonly workspaceId?: string;
  readonly updatedAt?: number;
  readonly treeId?: string;
  readonly status?: "active" | "blocked" | "paused" | "pending";
  readonly step?: string;
  readonly progressBps?: number;
  readonly completed?: number;
  readonly total?: number;
}

export interface PlatformHostOverview {
  readonly bindingId?: string;
  readonly policyRevision?: number;
  readonly checkedAt: number;
  readonly partial?: boolean;
  readonly running?: number;
  readonly pending?: number;
  readonly pendingItems?: readonly PlatformHostOverviewPendingItem[];
  readonly runningSessions?: readonly PlatformHostOverviewRunningItem[];
  readonly waitingSessions?: readonly PlatformHostOverviewRunningItem[];
  readonly pausedSessions?: readonly PlatformHostOverviewRunningItem[];
  readonly recentTurns?: readonly (HostNotificationEvent & { sessionTitle?: string })[];
}

export type PendingSettlementStatus =
  | "submitting"
  | "submitted"
  | "queued"
  | "settled"
  | "external"
  | "conflict"
  | "expired"
  | "revoked"
  | "closed-unconfirmed"
  | "failed";

export interface PendingSettlementRecord {
  readonly key: string;
  readonly operationId?: string;
  readonly pendingId: string;
  readonly sessionId: string;
  readonly kind: "approval" | "question";
  readonly interactionKey?: string;
  readonly status: PendingSettlementStatus;
  readonly detail: string;
  readonly updatedAt: number;
}

/** Everything except a transient local failure must keep a pending card non-answerable. */
export function isNonAnswerableSettlement(status: PendingSettlementStatus): boolean {
  return status !== "failed";
}

export interface PendingReminderClosedMeta {
  readonly interactionKey?: string;
  readonly sessionId?: string;
  readonly pendingId?: string;
}

export interface PlatformWorkspace {
  readonly workspaceId: string;
  readonly title: string;
  readonly sessionCount: number;
  readonly runningCount?: number;
}

export function visiblePlatformSessions(state: PlatformBusinessState) {
  const byWorkspace = state.workspaceId === null ? state.sessions : state.sessions?.filter((row) => row.workspaceId === state.workspaceId) ?? null;
  return byWorkspace === null ? null : applyArchivedFilter(byWorkspace, state.archivedFilter ?? "hide");
}

/** Shared by the composer and the final send check after asynchronous ID generation. */
export function canMessageAgent(state: PlatformBusinessState, sessionId: string, id: string): boolean {
  const agent = state.activity?.subagents.find((entry) => entry.id === id);
  return state.mode === "exclusive" && !state.accessLost && state.active !== null && state.sessionId === sessionId &&
    state.activity?.sessionId === sessionId && state.activity.support.subagents && state.caps.includes("session/activity/send") &&
    state.caps.includes("session/activity/history") && agent?.mode === "continuable" && agent.historyAvailable && !agent.diagnostic;
}

export interface PlatformBusinessState {
  readonly active: (PlatformScope & PlatformRuntimeFence) | null;
  readonly policyRevision?: number;
  readonly hostLabel: string | null;
  readonly hostVersion: string | null;
  readonly onlineReminders: boolean;
  readonly workspaces: readonly PlatformWorkspace[] | null;
  readonly workspaceId: string | null;
  readonly archivedFilter: ArchivedFilter;
  readonly archivedSessionIds?: readonly string[] | undefined;
  readonly sessions: readonly PlatformBusinessSession[] | null;
  readonly sessionId: string | null;
  readonly history: SessionPage | null;
  readonly historyStatus: "loading" | "failed" | null;
  /** Read-only text while the live subscription is being established. */
  readonly previewChat?: ChatViewState | undefined;
  /** Reducer projection for the open subscription. Null when the host has no `session/subscribe`. */
  readonly chat: ChatViewState | null;
  readonly following: boolean;
  readonly mode: AccountContextV2["mode"] | null;
  readonly canCreate: boolean;
  readonly canFork: boolean;
  readonly caps: readonly string[];
  readonly access: SessionAccessView | null;
  readonly pending: readonly PendingItem[];
  readonly pendingSettlements: Readonly<Record<string, PendingSettlementRecord>>;
  readonly recentTurns: readonly HostNotificationEvent[];
  readonly pendingFocus: Pick<PendingItem, "sessionId" | "kind" | "pendingId"> | null;
  readonly goal: SessionGoalValue | null;
  readonly timeline: SessionTimelineValue | null;
  readonly team: SessionTeamValue | null;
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
    byteLength?: number;
    tempFileUri?: string;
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

export interface PlatformBusinessOptions {
  defaultNetwork?: ReturnType<typeof import("../../native/default-network.ts").observeDefaultNetwork>;
  account: Pick<PlatformAccountClient, "getSession" | "getAuthorizedSession" | "getScope" | "getDeviceId" | "getDeviceKeyFingerprint" | "currentGeneration" |
    "getEffectiveKeyset" | "sampleTrustedTime" | "ensureBusinessTime" | "prepareBusinessConnect" | "acceptScope" | "getBusinessBinding" | "recordConnectionDiagnostic"> & {
    canRetryBusinessLease?: PlatformAccountClient["canRetryBusinessLease"];
    registerIrohEndpoint?: PlatformAccountClient["registerIrohEndpoint"];
  };
  platformId: string;
  platformOrigin: string;
  crypto: DeviceCrypto;
  transport: PinnedTransport;
  /** Optional native iroh QUIC transport (preferred over Tailnet WSS when host advertises iroh). */
  iroh?: IrohTransportAdapter | null;
  notifications?: PlatformNotificationRuntime;
  verifiedRegistration?: () => { registrationId: string; epoch: number } | null;
  onPendingReminderClosed?: (hostId: string, reminderId: string, meta?: PendingReminderClosedMeta) => void;
  shouldNotifyPending?: (hostId: string, item: PendingItem, hasInteractionKeyCap: boolean) => boolean;
  allowsReminder?: (hostId: string, kind: "turn-result" | "approval" | "question") => boolean;
  /** Optional settings bucket for composer drafts and reading anchors. */
  settings?: KeyValueStore;
  pendingOperations: import("../pending-operations.ts").PendingOperations;
  workspaceOperations?: import("../workspace-management.ts").WorkspaceOperations;
  newSessionSettings?: KeyValueStore;
  recent?: PlatformRecentSessions;
  outbox?: PlatformOfflineOutbox;
  onHostAccessChecked?: (result: ComputerAccessCheck) => void;
  createDownloadSink?: (rawName: string) => DownloadTempSink;
  deleteDownloadFile?: (uri: string | undefined) => void;
  stopDevPreviews?: () => void;
}

export interface ActiveSessionState {
  readonly controller: AbortController;
  readonly identity: PlatformScope & PlatformRuntimeFence;
  readonly context: AccountContextV2;
  readonly rpc: PlatformBusinessRpcView;
  readonly connection: PlatformConnection;
  readonly isCurrent: () => boolean;
  readonly retiredSessions: Set<string>;
  pendingStorageUnavailable?: boolean;
  pendingSync?: Promise<void>;
  pendingChanges?: Map<string, PendingItem | null>;
  follow?: { subId: string; sessionId: string; cursor: number };
  followAttempt?: Promise<void>;
  followOpening?: { sessionId: string; events: Record<string, unknown>[] };
}

export interface ConnectionNotifications {
  caps?: readonly string[];
  recentTurns?: readonly HostNotificationEvent[];
  sync?: Promise<void>;
  subscribed: boolean;
  nativeReady: boolean;
  cursor?: NotificationCursor;
  readonly pending: Map<string, PendingNotificationEvent>;
}

export const emptySelection = {
  sessionId: null, pendingFocus: null, history: null, historyStatus: null, previewChat: undefined, chat: null, following: false, access: null,
  files: null, filesTruncated: false, preview: null, fileBytes: null, accessLost: false,
  goal: null, timeline: null, team: null, activity: null, commands: null, skills: null, schedules: null, pluginViews: null,
};

export const emptyState: PlatformBusinessState = {
  ...emptySelection, active: null, hostLabel: null, hostVersion: null, onlineReminders: false, workspaces: null, workspaceId: null, archivedFilter: "hide", sessions: null, mode: null, canCreate: false, canFork: false, caps: [], pending: [], pendingSettlements: {}, recentTurns: [],
};

/** Coalesce live assistant chunks so a burst does not republish the whole tree per frame. */
export const CHAT_PUBLISH_DELAY_MS = 60;

export const unavailable = () => new PlatformBusinessRpcError("authority/unavailable");
export const lostSession = () => new PlatformBusinessRpcError("resource/not-found");
export const denied = () => new PlatformBusinessRpcError("permission/denied");
export const badFrame = () => new PlatformBusinessRpcError("protocol/bad-frame");

export const pendingKey = (item: Pick<PendingItem, "sessionId" | "kind" | "pendingId">) =>
  JSON.stringify([item.sessionId, item.kind, item.pendingId]);

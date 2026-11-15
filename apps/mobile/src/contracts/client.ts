/**
 * Public App client contract: the single facade the UI (screens + store) talks
 * to. Implementations: the real mobile/v1 client (apps/mobile/src/protocol) and
 * the fake client used by UI tests. Anyone implementing this interface must
 * follow docs/shared/protocol.md §2.3, §6, §7 and docs/archive/design/native-mobile-remote-design.md §4.9.
 */
import type {
  NotificationCursor,
  NotificationEventFrame,
  NotificationSubscribeValue,
  ApprovalRequestFrame,
  AnswerValue,
  ArchivedFilter,
  AssistantFrame,
  AttachmentKind,
  BindingRevokedFrame,
  ByeFrame,
  EventFrame,
  HelloOkFrame,
  ImageMediaType,
  InteractionClosedFrame,
  Limits,
  MethodArgsMap,
  MethodValueMap,
  PendingItem,
  QuestionAnswerItem,
  QuestionRequestFrame,
  RespondValue,
  SendContentPart,
  SessionPage,
  SessionSnapshot,
  SessionSummary,
  SessionListPageArgs,
  SessionListPageValue,
  SubEndFrame,
  UploadedAttachment,
  WireError,
  WorkspaceListValue,
  ControlCatalog,
  SessionControlSettings,
  SessionSettingsPatch,
  ProjectionValue,
  CommandExecuteValue,
  HostCommandSummary,
  HostSkillSummary,
} from "@dsh-mobile/protocol";
import type { AttachmentLimits } from "../attachments/types.ts";
import type { DeviceCrypto } from "./crypto.ts";
import type { ConnectionDiagnostics, ConnectionPhase, HostBinding } from "./host.ts";
import type { KeyValueStore } from "./storage.ts";
import type { PinnedHttpResponse, PinnedRequestOptions, PinnedTransport, TlsInfo } from "./transport.ts";

// ---------------------------------------------------------------------------
// Pairing (C3)
// ---------------------------------------------------------------------------

/** Fields the QR / manual fallback provides before a device is bound. */
export interface PairingTarget {
  /** dshmobile://pair/v1?... (QR scan or manual paste). */
  uri: string;
}

export interface PairingOutcome {
  host: HostBinding;
  tls?: TlsInfo;
  duplicate?: boolean;
  /** Rendered by the confirm screen before persisting (C3 UX). */
  hostFingerprint: string;
}

export interface PairingApi {
  /** Parse + validate the QR payload without touching the network. */
  parse(uri: string): import("@dsh-mobile/protocol").PairingPayload;
  /** Build a manual-fill URI-equivalent target from host/port/code + optional hostId/fp. */
  manualTarget(input: { wsUrl: string; pairCode: string; hostId?: string; hostPubKey?: string; tlsFp?: string }): PairingTarget;
  /**
   * Pair over pinned TLS: HTTP claim -> verify host certificate -> persist a HostBinding.
   * Must never downgrade TLS: pin mismatch aborts before any device-identifying byte.
   * The implementation returned by bootstrap already binds the platform transport and
   * device crypto; UI code never supplies them (keeps the native module out of screens).
   */
  claim(target: PairingTarget): Promise<PairingOutcome>;
}

// ---------------------------------------------------------------------------
// Connection-level events consumed by the store (N3/G4 surfaces)
// ---------------------------------------------------------------------------

export interface RpcDiagnostic {
  outcome: "success" | "failure";
  stage: "admission" | "queued" | "preparing" | "dispatching" | "awaiting-response";
  dispatchState: "not_started" | "unknown";
  elapsedMs: number;
  queued: number;
  inFlight: number;
  /** Fixed local classification; never a remote message or arbitrary error code. */
  code: "ok" | "timeout" | "cancelled" | "queue_full" | "not_ready" | "closed" | "invalid" | "remote_error";
}

export interface ClientEvents {
  onConnectionDiagnostic?(value: Readonly<ConnectionDiagnostics>): void;
  /** Local metadata only. Observation must never alter RPC settlement. */
  onRpcDiagnostic?(value: RpcDiagnostic): void;
  onPhase(phase: ConnectionPhase): void;
  onNotification?(frame: NotificationEventFrame): void;
  /** Durable session events for a subscribed session. */
  onEvent(frame: EventFrame): void;
  /** Transient assistant stream frames (validated revision/index ordering). */
  onAssistant(frame: AssistantFrame): void;
  onSubEnd(frame: SubEndFrame): void;
  onApproval(frame: ApprovalRequestFrame): void;
  onQuestion(frame: QuestionRequestFrame): void;
  onInteractionClosed(frame: InteractionClosedFrame): void;
  onBindingRevoked(frame: BindingRevokedFrame): void;
  onBye?(frame: ByeFrame): void;
  /**
   * The client detected a gap / revision break for a subscription and dropped it.
   * The owner must call subscribe() again (protocol §6.5/§6.6).
   */
  onResyncRequired(sessionId: string, reason: string): void;
  /** Stream rebaseline needed for a single attempt (protocol §6.5). */
  onAssistantRebaseline(sessionId: string, attemptId: string, reason: string): void;
  /**
   * Authoritative pending/list reconciliation (protocol §7.6). The client fetched
   * the whole list, so the store must merge it (add / replace / invalidate-missing)
   * instead of only appending pushed cards. Emitted on recovery and on any
   * explicit reconciliation, including an empty list.
   *
   * `scopeReset` is true when the host boot id changed: the revision sequence
   * restarted, so the store must drop its own pendingRevision before merging
   * (otherwise a lower revision from the new boot would be rejected forever).
   */
  onPendingReconciled?(list: { revision: number; items: PendingItem[]; scopeReset: boolean }): void;
  /** Legacy recovery list; emitted before ready so the store can reuse it. */
  onSessionsReconciled?(items: SessionSummary[]): void;
}

// ---------------------------------------------------------------------------
// Session creation (workspace-aware, protocol §5.9)
// ---------------------------------------------------------------------------

/** Options for `session/create`. `workspaceId` and `cwd` are mutually exclusive. */
export interface CreateSessionOptions {
  /** Join this Workspace (protocol §5.9.1). Mutually exclusive with `cwd`. */
  workspaceId?: string;
  /** Own this directory instead of joining a Workspace. */
  cwd?: string;
  agentPreset?: string;
  /** Skip the host's configured default Workspace for this call only. */
  allowUngrouped?: boolean;
}

export interface CreateSessionResult {
  sessionId: string;
  agentPreset?: string;
  /** Workspace the session actually joined; absent when it landed Ungrouped. */
  workspaceId?: string;
}

/** Options for the session-list reads (protocol §5.8.2). */
export interface ListSessionsOptions {
  /**
   * Archived-row visibility; absent means `hide`, which keeps the v1 behaviour
   * of archived rows staying invisible.
   */
  archived?: ArchivedFilter;
}

export interface MobileConnection {
  readonly hello: HelloOkFrame | undefined;
  readonly limits: Limits | undefined;
  connect(): Promise<HelloOkFrame>;
  close(): void;
  rpc<K extends keyof MethodValueMap & keyof MethodArgsMap>(method: K, args: MethodArgsMap[K], timeoutMs?: number): Promise<MethodValueMap[K]>;
  listSessions(options?: ListSessionsOptions): Promise<SessionSummary[]>;
  listSessionPage?(options?: SessionListPageArgs): Promise<SessionListPageValue>;
  /**
   * `workspace/list` (protocol §5.8.1). Only call after confirming the host
   * advertises the `workspace/list` capability.
   */
  listWorkspaces(): Promise<WorkspaceListValue>;
  /**
   * Non-idempotent per protocol §4.4: callers must NOT auto-retry.
   * `workspaceId` and `cwd` are mutually exclusive (§5.9.1).
   */
  createSession(options?: CreateSessionOptions): Promise<CreateSessionResult>;
  subscribe(sessionId: string, options?: { maxMessages?: number; assistantStream?: boolean }): Promise<{ subId: string; snapshot: SessionSnapshot }>;
  unsubscribe(subId: string): Promise<void>;
  history(args: { sessionId: string; throughSeq: number; beforeSeq?: number; maxMessages?: number; turnWindow?: number }): Promise<SessionPage>;
  send(sessionId: string, requestId: string, content: SendContentPart[], mode?: "queue" | "steer"): Promise<MethodValueMap["session/send"]>;
  stop(sessionId: string): Promise<MethodValueMap["session/stop"]>;
  pendingList(): Promise<{ revision: number; items: PendingItem[] }>;
  respondApproval(pendingId: string, value: AnswerValue): Promise<RespondValue>;
  respondQuestion(pendingId: string, answers: QuestionAnswerItem[]): Promise<RespondValue>;
  /** Latest applied durable seq per subscription (resync bookkeeping, §6.6). */
  lastSeqFor(subId: string): number | null;
}

/**
 * High-level facade: owns host switching, auto-reconnect (N3) and the §6.6
 * recovery order. UI calls connectHost/subscribeSession/... and receives all
 * server push frames through ClientEvents.
 */
export interface AppClient {
  readonly events: ClientEvents;
  /** Current host binding, or null when nothing is selected. */
  readonly currentHost: HostBinding | null;
  readonly phase: ConnectionPhase;
  readonly connectionDiagnostics?: Readonly<ConnectionDiagnostics>;
  readonly capabilities?: string[];
  /**
   * Attachment limits from `hello_ok.limits` (protocol §5.10.1); local
   * defaults when offline. Safe to read before connecting (picker size caps).
   */
  readonly attachmentLimits: AttachmentLimits;
  controlCatalog?(): Promise<ControlCatalog | null>;
  /** Null when the host did not advertise `command/list`. */
  commandList?(sessionId: string): Promise<{ commands: HostCommandSummary[]; truncated?: boolean } | null>;
  /** Null when the host did not advertise `skill/list`. */
  skillList?(target: string | { draft: true; workspaceId?: string }): Promise<{ skills: HostSkillSummary[]; truncated?: boolean } | null>;
  /** Non-idempotent. Callers must not retry an ambiguous failure with a new requestId. */
  executeCommand?(args: MethodArgsMap["command/execute"]): Promise<CommandExecuteValue>;
  sessionSettings?(sessionId: string): Promise<SessionControlSettings | null>;
  updateSessionSettings?(patch: SessionSettingsPatch): Promise<SessionControlSettings>;
  sessionGoal?(sessionId: string): Promise<MethodValueMap["session/goal/get"]>;
  updateSessionGoal?(args: MethodArgsMap["session/goal/update"]): Promise<MethodValueMap["session/goal/update"]>;
  sessionProjections?(sessionId: string): Promise<ProjectionValue>;
  /**
   * Pending-inbox mutation (protocol §5.13). Requires the host's `session/queue`
   * capability; callers must check `capabilities.includes("session/queue")` first
   * and hide remove/steer instead of calling a dead method.
   *
   * Admitted at most once per call and never auto-retried: the mutation is a
   * durable host state change, and `session/queue-item-not-found` means the item
   * already left the queue (reconcile, do not resend).
   */
  updateSessionQueue?(args: MethodArgsMap["session/queue/update"]): Promise<MethodValueMap["session/queue/update"]>;
  /** Optional, bounded reads of durable images referenced by this session. */
  sessionAttachment?(args: MethodArgsMap["session/attachment"]): Promise<MethodValueMap["session/attachment"]>;
  /** Session activity reads preserve the main subscription and consuming job cursor. */
  sessionActivity?(sessionId: string): Promise<MethodValueMap["session/activity"]>;
  subagentHistory?(args: MethodArgsMap["session/activity/history"]): Promise<MethodValueMap["session/activity/history"]>;
  jobOutput?(args: MethodArgsMap["session/job/output"]): Promise<MethodValueMap["session/job/output"]>;
  killJob?(args: MethodArgsMap["session/job/kill"]): Promise<MethodValueMap["session/job/kill"]>;
  /** Optional host schedule service; each mutation is admitted once and never replayed. */
  scheduleCatalog?(): Promise<MethodValueMap["schedule/catalog"]>;
  scheduleGet?(args: MethodArgsMap["schedule/get"]): Promise<MethodValueMap["schedule/get"]>;
  scheduleHistory?(args: MethodArgsMap["schedule/history"]): Promise<MethodValueMap["schedule/history"]>;
  scheduleUpdate?(args: MethodArgsMap["schedule/update"]): Promise<MethodValueMap["schedule/update"]>;
  scheduleDelete?(args: MethodArgsMap["schedule/delete"]): Promise<MethodValueMap["schedule/delete"]>;
  schedulePause?(args: MethodArgsMap["schedule/pause"]): Promise<MethodValueMap["schedule/pause"]>;
  scheduleResume?(args: MethodArgsMap["schedule/resume"]): Promise<MethodValueMap["schedule/resume"]>;
  scheduleRun?(args: MethodArgsMap["schedule/run"]): Promise<MethodValueMap["schedule/run"]>;
  pluginInteractions?(sessionId: string): Promise<MethodValueMap["plugin/interactions/list"]>;
  invokePluginInteraction?(args: MethodArgsMap["plugin/interactions/invoke"]): Promise<MethodValueMap["plugin/interactions/invoke"]>;
  cancelPluginInteraction?(args: MethodArgsMap["plugin/interactions/cancel"]): Promise<MethodValueMap["plugin/interactions/cancel"]>;
  /**
   * Deliverable file reads (protocol §5.11). All three require the host's
   * `file` capability; callers must check `capabilities.includes("file")`
   * first and hide the preview affordance instead of calling a dead method.
   */
  fileStat?(args: MethodArgsMap["file/stat"]): Promise<MethodValueMap["file/stat"]>;
  fileRead?(args: MethodArgsMap["file/read"]): Promise<MethodValueMap["file/read"]>;
  fileReadAbort?(args: MethodArgsMap["file/read/abort"]): Promise<MethodValueMap["file/read/abort"]>;
  filePreviewStat?(args: MethodArgsMap["file/preview/stat"]): Promise<MethodValueMap["file/preview/stat"]>;
  filePreviewRead?(args: MethodArgsMap["file/preview/read"]): Promise<MethodValueMap["file/preview/read"]>;
  filePreviewAbort?(args: MethodArgsMap["file/preview/abort"]): Promise<MethodValueMap["file/preview/abort"]>;
  fileResourceStat?(args: MethodArgsMap["file/resource/stat"]): Promise<MethodValueMap["file/resource/stat"]>;
  fileResourceRead?(args: MethodArgsMap["file/resource/read"]): Promise<MethodValueMap["file/resource/read"]>;
  fileResourceAbort?(args: MethodArgsMap["file/resource/abort"]): Promise<MethodValueMap["file/resource/abort"]>;
  /**
   * Device tool channel (protocol §5.12). Requires the `device` capability.
   * The executor binding is bootstrap-owned; the report rides every connect.
   */
  deviceCapabilities?(args: MethodArgsMap["device/capabilities"]): Promise<MethodValueMap["device/capabilities"]>;
  deviceGrant?(args: MethodArgsMap["device/grant"]): Promise<MethodValueMap["device/grant"]>;
  deviceRevoke?(args: MethodArgsMap["device/revoke"]): Promise<MethodValueMap["device/revoke"]>;
  /** Route one device-call outcome to the active connection (executor sink). */
  sendDeviceResult?(input: { callId: string; ok: boolean; value?: unknown; error?: { code: string; message?: string; retryable?: boolean }; durationMs?: number }): void;

  /** Select + connect a host (disconnects the previous binding first). */
  connectHost(host: HostBinding): Promise<HelloOkFrame>;
  /** Switch host: disconnect old, connect new, refresh list, resubscribe current session. */
  switchHost(host: HostBinding): Promise<void>;
  disconnect(options?: { reason?: string; stopReconnect?: boolean }): Promise<void>;
  /** Start/stop the automatic reconnect loop (AppState hooks call this). */
  setForeground(foreground: boolean): void;
  /** Native foreground service must be running before enabling background reconnect. */
  setBackgroundEnabled?(enabled: boolean): void;
  subscribeNotifications?(cursor?: NotificationCursor): Promise<NotificationSubscribeValue>;
  unsubscribeNotifications?(): Promise<void>;
  /** Ask for an immediate reconnect attempt (e.g. network regained). */
  retryNow(): void;
  /** True while a reconnect loop owns the socket. */
  readonly reconnecting: boolean;

  // Session operations (all require an authenticated connection unless noted).
  /**
   * `session/list` using the caller's archived-row visibility. `options` is
   * absent only for internal recovery (protocol §6.6), which must behave like
   * the v1 default (`hide`).
   */
  refreshSessions(options?: ListSessionsOptions): Promise<SessionSummary[]>;
  /** Available only when the host advertises session/list/page. */
  refreshSessionPage?(options?: SessionListPageArgs): Promise<SessionListPageValue>;
  /** Invalidate in-flight reads before and after a mutation. */
  invalidateSessionLists?(): void;
  /** `workspace/list` (protocol §5.8.1); null when the host does not advertise it. */
  refreshWorkspaces(): Promise<WorkspaceListValue | null>;
  /** Non-idempotent (protocol §4.4): never auto-retried; UI offers an explicit retry. */
  createSession(options?: CreateSessionOptions): Promise<CreateSessionResult>;
  /**
   * `bufferedEvents` carries durable events the client received after taking the
   * snapshot but before the store rebuilt its reducer (recovery window). The
   * store must apply the snapshot first and then replay these in order, so live
   * increments are never lost to the buffered snapshot (§6.6).
   */
  openSession(sessionId: string): Promise<{ subId: string; snapshot: SessionSnapshot; bufferedEvents?: EventFrame[] }>;
  closeSession(sessionId: string): Promise<void>;
  loadHistory(sessionId: string, beforeSeq: number): Promise<SessionPage>;
  sendMessage(sessionId: string, text: string, mode: "queue" | "steer", requestId?: string): Promise<MethodValueMap["session/send"]>;
  /**
   * `session/send` with an explicit content array (protocol §5.3/§5.10).
   * Shares the sendMessage offline outbox / timeout / requestId idempotency
   * semantics: the same (sessionId, requestId) pair is merged by the bridge.
   */
  sendContent(
    sessionId: string,
    requestId: string,
    content: SendContentPart[],
    mode: "queue" | "steer",
  ): Promise<MethodValueMap["session/send"]>;
  /**
   * Upload one attachment (protocol §5.10): idempotent `begin` (resumes from
   * `nextIndex` after a dropped connection), sequential `attachment/chunk`
   * frames, then `commit`. Non-retryable failures abort the staged upload;
   * transport drops throw a retryable `transport/error` so the caller can retry
   * with the same `localId` and resume. `onProgress(received, total)` is
   * advisory and never makes the upload fail.
   */
  uploadAttachment(
    sessionId: string,
    input: UploadAttachmentInput,
    onProgress?: (received: number, total: number) => void,
  ): Promise<UploadedAttachment>;
  stopSession(sessionId: string): Promise<MethodValueMap["session/stop"]>;
  refreshPending(): Promise<{ revision: number; items: PendingItem[] }>;
  answerApproval(pendingId: string, value: AnswerValue): Promise<RespondValue>;
  answerQuestion(pendingId: string, answers: QuestionAnswerItem[]): Promise<RespondValue>;
  /** The session currently subscribed through the UI (single active window in v1). */
  readonly activeSessionId: string | null;
  /** Rename a session (protocol `session/rename`). */
  renameSession(sessionId: string, title: string): Promise<MethodValueMap["session/rename"]>;
  /**
   * Session organization (protocol §5.8.2/§5.8.4). All five mutate host state
   * and are non-idempotent per protocol §4.4: they are never auto-retried and
   * failures surface as `WireError` so the caller decides.
   *
   * Each returns the host's complete set after the mutation — the phone must
   * replace its cached set with it instead of patching locally.
   */
  archiveSession(sessionId: string, options?: { stopActivity?: boolean }): Promise<string[]>;
  unarchiveSession(sessionId: string): Promise<string[]>;
  pinSession(sessionId: string): Promise<string[]>;
  unpinSession(sessionId: string): Promise<string[]>;
  /**
   * Move one session within its ordering container (protocol `session/reorder`).
   * `beforeSessionId` absent means "move to the end". The bridge derives the
   * container from registry ownership; the sentinel container id it returns
   * (`"__ungrouped__"` for ungrouped sessions) is opaque to the phone.
   */
  reorderSession(sessionId: string, beforeSessionId?: string): Promise<{ workspaceId: string; sessionIds: string[] }>;
  /** Fork a session; the returned id is the new session (protocol `session/fork`). */
  forkSession(sessionId: string): Promise<{ sessionId: string }>;
  /**
   * C5: query Gateway presence for hosts that have `gatewayUrl`+`gatewayPin`.
   * Hosts the gateway does not list are omitted so callers keep last-known.
   */
  refreshGatewayPresence(hosts: HostBinding[]): Promise<GatewayHostPresence[]>;
}

export interface GatewayHostPresence {
  hostId: string;
  online: boolean;
  lastSeenAt?: number;
}

/**
 * One phone-minted attachment upload (protocol §5.10).
 * `localId` doubles as the bridge `uploadId`, so a retry after a dropped
 * connection resumes the staged upload instead of re-sending the bytes.
 */
export interface UploadAttachmentInput {
  /** URL-safe uploadId, stable across retries (8-128 chars). */
  localId: string;
  kind: AttachmentKind;
  /** Display filename; the bridge sanitizes it for durable file parts. */
  name: string;
  /** Required for images, absent for generic files. */
  mediaType?: ImageMediaType;
  /** Exact byte length of `bytes` as measured on the phone. */
  byteLength: number;
  /** Raw file bytes (never base64 — chunk encoding happens inside the client). */
  bytes: Uint8Array;
}

export interface CreateAppClientOptions {
  transport: PinnedTransport;
  crypto: DeviceCrypto;
  store: KeyValueStore;
  events: ClientEvents;
  appVersion: string;
  platform: string;
  logger?: (line: string) => void;
  /** Clock override for tests. */
  now?: () => number;
  /** Reconnect backoff bounds, defaults 500ms..10s (design §5.3). */
  backoff?: { minMs?: number; maxMs?: number };
  /**
   * Optional Gateway HTTPS helper. Defaults to `transport.request` (pinned).
   * Tests may inject a stub; production always pins with `gatewayPin`.
   */
  gatewayHttp?: (url: string, expectedSpkiB64: string, options?: PinnedRequestOptions) => Promise<PinnedHttpResponse>;
}

export type { WireError };

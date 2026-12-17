export { BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT } from './bot-contracts.ts';
export declare const BOT_CAP_TASKS: "bot/v1/tasks";
export declare const BOT_CAP_TASKS_VIEW: "bot/v1/tasks-view";
export declare const BOT_CAP_TASK_INTERACTIONS: "bot/v1/task-interactions";
export declare const BOT_CAP_TASKS_EXECUTE: "bot/v1/tasks-execute";
/** P4-D read-only task deliverable snapshots (`bot/task/file/*`). Requires {@link BOT_CAP_TASKS_VIEW}. */
export declare const BOT_CAP_TASK_FILES: "bot/v1/task-files";
/**
 * P5 fixed-version task file references (`bot/task/file/attach/preview`, `bot/task/file/attach`,
 * `bot/task/send.fileReferenceIds`). Requires {@link BOT_CAP_TASKS_VIEW}, {@link BOT_CAP_TASK_FILES},
 * node `dshDispatch.taskFileRefs` and Bridge `platformTaskInputsEnabled`; every side is default off.
 */
export declare const BOT_CAP_TASK_FILE_REFS: "bot/v1/task-file-refs";
/**
 * P5 node queue (`bot/task/queue/*`) and `queue_item_updated` events. Requires {@link BOT_CAP_TASKS_VIEW}.
 * `bot/task/queue/submit` additionally requires {@link BOT_CAP_TASKS_EXECUTE}. Sessions without this
 * capability never receive queue events or queue fields; their event cursor still advances past them.
 */
export declare const BOT_CAP_TASK_QUEUE: "bot/v1/task-queue";
/** Optional public reason for a verified pre-prompt resource refusal. */
export declare const BOT_CAP_TASK_REFUSAL: "bot/v1/task-refusal";
export type TaskRefusal = 'busy' | 'unverified';
/**
 * Optional `bindRefusal` projection for a verified pre-create bind refusal. Old App parsers reject unknown fields,
 * so a node sends it only after this capability is negotiated; old nodes never send it.
 */
export declare const BOT_CAP_TASK_BIND_REFUSAL: "bot/v1/task-bind-refusal";
/** Read-only proof of the original bind and first message outside the recent window. */
export declare const BOT_CAP_TASK_ANCHORS: "bot/v1/task-anchors";
/** Read one durable command without invoking host reconciliation. */
export declare const BOT_CAP_TASK_COMMAND_READ: "bot/v1/task-command-read";
/** Verified host proof that a bind was refused before any session creation. Not a TaskReceipt phase. */
export interface BotTaskBindRefusal {
    readonly refusal: TaskRefusal;
    /** The host's durable decision sequence; compares equal across views and status receipts. */
    readonly sourceSeq: number;
}
/** Max raw bytes per `bot/task/file/read` window (base64 stays well inside the 224 KiB view budget). */
export declare const BOT_TASK_FILE_CHUNK_BYTES: number;
/** Canonical zero-content notification dedup key shared by workbench pending pushes and Bot task pending hints. */
export declare function pendingInteractionNotificationKey(hostId: string, sessionId: string, interactionKey: string): string;
export declare const BOT_TASK_ACTIONS: readonly ["discuss", "inspect", "test", "writeCode", "publishMR"];
export type BotTaskAction = (typeof BOT_TASK_ACTIONS)[number];
export declare const BOT_TASK_RECORD_STATES: readonly ["confirming", "denied", "authorized", "detached", "created", "review-required"];
export type BotTaskRecordState = (typeof BOT_TASK_RECORD_STATES)[number];
export declare const BOT_TASK_BUSINESS_STATES: readonly ["confirming", "denied", "authorized", "binding", "queued", "running", "waiting_answer", "waiting_approval", "verifying", "completed", "failed", "cancelled", "review_required", "detached", "expired"];
export type BotTaskBusinessState = (typeof BOT_TASK_BUSINESS_STATES)[number];
export declare const BOT_TASK_LIST_FILTERS: readonly ["all", "active", "confirming", "denied", "authorized", "binding", "queued", "running", "waiting_answer", "waiting_approval", "verifying", "completed", "failed", "cancelled", "review_required", "detached", "expired"];
export type BotTaskListFilter = (typeof BOT_TASK_LIST_FILTERS)[number];
export declare const BOT_TASK_COMMAND_PHASES: readonly ["unknown", "bound", "accepted", "queued", "running", "completed", "failed", "cancelled"];
export type BotTaskCommandPhase = (typeof BOT_TASK_COMMAND_PHASES)[number];
export declare const BOT_TASK_VERIFICATION_REASONS: readonly ["receipt_unknown", "missing_coordinates", "in_flight_check", "host_offline", "write_disabled", "execute_unavailable", "context_review_required", "grant_expired"];
export type BotTaskVerificationReason = (typeof BOT_TASK_VERIFICATION_REASONS)[number];
export declare const BOT_TASK_EVENT_KINDS: readonly ["task_prepared", "task_confirmed", "task_denied", "task_context_updated", "task_detached", "command_recorded", "command_bound", "command_receipt", "verification_required", "pending_opened", "pending_closed", "queue_item_updated"];
export type BotTaskEventKind = (typeof BOT_TASK_EVENT_KINDS)[number];
/** Only delivered to sessions that negotiated {@link BOT_CAP_TASK_QUEUE}. Carries no message body or path. */
export declare const BOT_TASK_QUEUE_EVENT_KIND: "queue_item_updated";
/**
 * Durable node queue item state (head revision). `submitted` means the claim was consumed by exactly one
 * task context append and its command is tracked through the task's command view (`commandId`).
 */
export declare const BOT_TASK_QUEUE_STATES: readonly ["staged", "withdrawn", "expired", "claimed", "submitted"];
export type BotTaskQueueState = (typeof BOT_TASK_QUEUE_STATES)[number];
/**
 * Why a `staged`/`claimed` item is not progressing. `revoked`: the task is no longer authorized (detached,
 * denied, expired grant, binding lost); the item can never become runnable again and may only be withdrawn.
 */
export declare const BOT_TASK_QUEUE_REASONS: readonly ["await-host", "confirm", "earlier-item", "host-busy", "context-changed", "verify-original", "stop-undelivered", "revoked"];
export type BotTaskQueueReason = (typeof BOT_TASK_QUEUE_REASONS)[number];
/** Upper bound of queue items (all states) per task; also the `bot/task/queue/list` page size. */
export declare const BOT_TASK_QUEUE_MAX_ITEMS = 100;
declare const fields: {
    readonly 'bot/task/resolve': readonly ["messageIds", "hostId", "projectId", "versionFamily", "workspaceId", "sessionId", "taskId", "cursor", "limit"];
    readonly 'bot/task/context/build': readonly ["operationId", "routeId", "messageIds"];
    readonly 'bot/task/context/read': readonly ["contextId", "taskId", "cursor", "limit"];
    readonly 'bot/task/context/revise': readonly ["operationId", "contextId", "expectedRevision", "messageIds"];
    readonly 'bot/task/prepare': readonly ["operationId", "routeId", "contextId", "actions"];
    readonly 'bot/task/confirm': readonly ["operationId", "taskId", "previewId", "digest", "decision"];
    readonly 'bot/task/message': readonly ["operationId", "taskId", "expectedRevision", "messageIds", "actions"];
    readonly 'bot/task/detach': readonly ["operationId", "taskId", "expectedRevision"];
    readonly 'bot/task/list': readonly ["hostId", "state", "cursor", "limit"];
    readonly 'bot/task/get': readonly ["taskId"];
    readonly 'bot/task/command/get': readonly ["taskId", "commandId", "requestId"];
    readonly 'bot/task/events': readonly ["taskId", "afterSeq", "limit"];
    readonly 'bot/task/send': readonly ["taskId", "fileReferenceIds"];
    readonly 'bot/task/status': readonly ["taskId", "commandId", "requestId"];
    readonly 'bot/task/file/list': readonly ["taskId", "cursor", "limit"];
    readonly 'bot/task/file/exports': readonly ["taskId"];
    readonly 'bot/task/file/snapshot': readonly ["taskId", "exportId"];
    readonly 'bot/task/file/read': readonly ["snapshotId", "digest", "offset", "length"];
    readonly 'bot/task/file/change': readonly ["snapshotId", "action"];
    readonly 'bot/task/file/attach/preview': readonly ["snapshotId", "digest", "destinationTaskId", "destinationBindingRevision"];
    readonly 'bot/task/file/attach': readonly ["snapshotId", "digest", "destinationTaskId", "destinationBindingRevision", "confirmationId"];
    readonly 'bot/task/queue/list': readonly ["taskId"];
    readonly 'bot/task/queue/stage': readonly ["operationId", "taskId", "expectedRevision", "messageId", "expiresAt"];
    readonly 'bot/task/queue/edit': readonly ["operationId", "taskId", "itemId", "expectedRevision", "messageId"];
    readonly 'bot/task/queue/withdraw': readonly ["operationId", "taskId", "itemId", "expectedRevision"];
    readonly 'bot/task/queue/review': readonly ["taskId", "itemId"];
    readonly 'bot/task/queue/submit': readonly ["operationId", "taskId", "itemId", "expectedRevision"];
};
export type TaskRpcMethod = keyof typeof fields;
export declare const TASK_RPC_METHODS: TaskRpcMethod[];
export declare const TASK_VIEW_RPC_METHODS: readonly ["bot/task/list", "bot/task/get", "bot/task/events", "bot/task/command/get"];
export type TaskViewRpcMethod = (typeof TASK_VIEW_RPC_METHODS)[number];
export declare const TASK_EXECUTE_RPC_METHODS: readonly ["bot/task/send", "bot/task/status"];
export type TaskExecuteRpcMethod = (typeof TASK_EXECUTE_RPC_METHODS)[number];
export interface TaskRpcArgs {
    threadId: string;
    [key: string]: unknown;
}
export type TaskRpcArgsMap = Record<TaskRpcMethod, TaskRpcArgs>;
export declare function isTaskRpcMethod(method: string): method is TaskRpcMethod;
export declare function isTaskViewRpcMethod(method: string): method is TaskViewRpcMethod;
export declare function isTaskExecuteRpcMethod(method: string): method is TaskExecuteRpcMethod;
export declare const TASK_FILE_RPC_METHODS: readonly ["bot/task/file/list", "bot/task/file/exports", "bot/task/file/snapshot", "bot/task/file/read", "bot/task/file/change"];
export type TaskFileRpcMethod = (typeof TASK_FILE_RPC_METHODS)[number];
/** `bot/task/file/*` methods; gated by {@link BOT_CAP_TASK_FILES} plus the `taskFiles` context marker. */
export declare function isTaskFileRpcMethod(method: string): method is TaskFileRpcMethod;
/**
 * Fixed-version reference issue methods. They stay separate from {@link TASK_FILE_RPC_METHODS}
 * so an old `taskFiles`-only client never dispatches them; they require {@link BOT_CAP_TASK_FILE_REFS}.
 * Preview is read-only; attach only records an `issued` reference and never writes bytes, quotas,
 * events, task actions or workspaces.
 */
export declare const TASK_FILE_REFERENCE_RPC_METHODS: readonly ["bot/task/file/attach/preview", "bot/task/file/attach"];
export type TaskFileReferenceRpcMethod = (typeof TASK_FILE_REFERENCE_RPC_METHODS)[number];
export declare function isTaskFileReferenceRpcMethod(method: string): method is TaskFileReferenceRpcMethod;
/**
 * `bot/task/queue/*`; gated by {@link BOT_CAP_TASK_QUEUE} plus the `taskQueue` context marker.
 * `stage.expectedRevision` is the task revision; `edit`/`withdraw`/`submit.expectedRevision` is the item `queueRevision`.
 */
export declare const TASK_QUEUE_RPC_METHODS: readonly ["bot/task/queue/list", "bot/task/queue/stage", "bot/task/queue/edit", "bot/task/queue/withdraw", "bot/task/queue/review", "bot/task/queue/submit"];
export type TaskQueueRpcMethod = (typeof TASK_QUEUE_RPC_METHODS)[number];
export declare function isTaskQueueRpcMethod(method: string): method is TaskQueueRpcMethod;
export declare const BOT_TASK_FILE_ACTIONS: readonly ["pin", "unpin", "delete"];
export type BotTaskFileAction = (typeof BOT_TASK_FILE_ACTIONS)[number];
export declare function checkTaskArgs(method: TaskRpcMethod, args: Record<string, unknown>): boolean;
export interface BotTaskTargetView {
    readonly hostId: string;
    readonly hostName?: string;
    readonly projectId: string;
    readonly versionFamily: string;
    readonly workspaceId: string;
    readonly sessionId?: string;
    readonly title: string;
    readonly hostOnline?: boolean;
}
export interface BotTaskCommandView {
    readonly commandId: string;
    readonly requestId: string;
    readonly kind: 'bind' | 'message';
    readonly revision: number;
    readonly phase: BotTaskCommandPhase;
    readonly refusal?: TaskRefusal;
    /** Negotiated `bot/v1/task-bind-refusal`: bind created nothing after a durable pre-create host decision. */
    readonly bindRefusal?: BotTaskBindRefusal;
    readonly sessionId?: string;
    readonly turnId?: string;
    readonly sourceSeq?: number;
    readonly needsVerification: boolean;
    readonly verificationReason?: BotTaskVerificationReason;
}
export declare const BOT_TASK_PENDING_HINT_STATES: readonly ["open", "continued", "settled", "expired", "cancelled", "revoked"];
export type BotTaskPendingHintState = (typeof BOT_TASK_PENDING_HINT_STATES)[number];
export interface BotTaskPendingHintView {
    readonly taskId: string;
    readonly sessionId: string;
    readonly kind: 'question' | 'approval';
    readonly interactionKey: string;
    readonly state: BotTaskPendingHintState;
    readonly expiresAt?: number;
}
export declare const BOT_TASK_FILE_STATES: readonly ["pending", "copying", "ready", "conflict", "failed", "expired", "revoked"];
export type BotTaskFileState = (typeof BOT_TASK_FILE_STATES)[number];
/** Why a snapshot is not (or no longer) readable. Never carries host paths. */
export declare const BOT_TASK_FILE_REASONS: readonly ["source_changed", "digest_mismatch", "quota_exceeded", "too_large", "host_offline", "copy_failed", "revoked", "expired"];
export type BotTaskFileReason = (typeof BOT_TASK_FILE_REASONS)[number];
/**
 * Node-held immutable snapshot of one declared deliverable version (design 07).
 * Only `ready` is readable; `digest` is the full-content SHA-256 and is present only when `ready`.
 * A new source version always yields a new `snapshotId`; older snapshots are never replaced.
 */
export interface BotTaskFileRefView {
    readonly snapshotId: string;
    readonly taskId: string;
    readonly hostId: string;
    readonly name: string;
    readonly bytes: number;
    readonly digest?: string;
    readonly mime?: string;
    readonly state: BotTaskFileState;
    readonly reason?: BotTaskFileReason;
    readonly pinned: boolean;
    readonly storedAt?: number;
    readonly expiresAt?: number;
    readonly updatedAt: number;
}
export type BotTaskFileView = BotTaskFileRefView;
/** Why a declared deliverable cannot be snapshotted. */
export declare const BOT_TASK_EXPORT_INELIGIBLE_REASONS: readonly ["out_of_workspace", "unknown_workspace", "too_large", "type_denied", "absent"];
export type BotTaskExportIneligibleReason = (typeof BOT_TASK_EXPORT_INELIGIBLE_REASONS)[number];
/** One declared deliverable offered by the host. `exportId` is an opaque node token; no coordinates or paths. */
export interface BotTaskFileExportItem {
    readonly exportId: string;
    readonly name: string;
    readonly bytes: number;
    readonly mime?: string;
    readonly eligible: boolean;
    readonly reason?: BotTaskExportIneligibleReason;
    /** Existing snapshot of this exact source version, if any. */
    readonly snapshotId?: string;
}
export interface BotTaskFileListResponse {
    readonly items: readonly BotTaskFileView[];
    readonly nextCursor?: string;
    readonly syncedAt: number;
}
export interface BotTaskFileExportsResponse {
    readonly taskId: string;
    readonly items: readonly BotTaskFileExportItem[];
    readonly truncated: boolean;
    readonly syncedAt: number;
}
export interface BotTaskFileSnapshotResponse {
    readonly file: BotTaskFileView;
}
export interface BotTaskFileReadResponse {
    readonly snapshotId: string;
    readonly digest: string;
    readonly offset: number;
    readonly length: number;
    readonly bytes: number;
    /** Base64 (RFC 4648 §4) of exactly `length` bytes. */
    readonly data: string;
    readonly eof: boolean;
}
export interface BotTaskFileChangeResponse {
    readonly snapshotId: string;
    /** `deleted` only for `action: delete`. */
    readonly state: BotTaskFileState | 'deleted';
    readonly pinned: boolean;
    readonly revision: number;
}
export declare const BOT_TASK_FILE_REFERENCE_STATES: readonly ["issued", "staging", "verified", "consumed", "failed", "revoked", "expired"];
export type BotTaskFileReferenceState = (typeof BOT_TASK_FILE_REFERENCE_STATES)[number];
/** Why a fixed-version reference did not reach or stay usable. Never carries a host path. */
export declare const BOT_TASK_FILE_REFERENCE_REASONS: readonly ["digest_mismatch", "binding_changed", "quota_exceeded", "too_large", "revoked", "expired", "copy_failed"];
export type BotTaskFileReferenceReason = (typeof BOT_TASK_FILE_REFERENCE_REASONS)[number];
/**
 * Fixed-version reference to one target task and its exact bindingRevision.
 *
 * `issued` and `staging` never expose an `attachmentRef`. `verified` means every full-file byte
 * reached the target-side isolated staging area and matched the full SHA-256; it does not prove a
 * target task input used it. Only `consumed` carries the target task command/request that actually
 * admitted the verified attachment; never infer consumption from `verified` or from a snapshot read.
 */
export interface BotTaskFileReferenceView {
    readonly referenceId: string;
    readonly snapshotId: string;
    readonly digest: string;
    readonly bytes: number;
    readonly name: string;
    readonly mime?: string;
    readonly sourceTaskId: string;
    readonly destinationTaskId: string;
    readonly destinationBindingRevision: number;
    readonly state: BotTaskFileReferenceState;
    readonly reason?: BotTaskFileReferenceReason;
    readonly attachmentRef?: string;
    readonly consumedAt?: number;
    readonly consumedCommandId?: string;
    readonly consumedRequestId?: string;
    readonly createdAt: number;
    readonly expiresAt: number;
    readonly updatedAt: number;
    readonly revision: number;
}
/** Preview binds the source snapshot digest, target task and target binding revision before attach. */
export interface BotTaskFileReferencePreview {
    readonly snapshotId: string;
    readonly digest: string;
    readonly bytes: number;
    readonly name: string;
    readonly mime?: string;
    readonly sourceTaskId: string;
    readonly destinationTaskId: string;
    readonly destinationBindingRevision: number;
    readonly spaceId: string;
}
export interface BotTaskFileAttachPreviewResponse {
    readonly confirmationId: string;
    readonly confirmationDigest: string;
    readonly expiresAt: number;
    readonly preview: BotTaskFileReferencePreview;
}
export interface BotTaskFileAttachResponse {
    readonly reference: BotTaskFileReferenceView;
}
/** Why a task cannot currently receive a fixed-version reference; never a success path. */
export declare const BOT_TASK_FILE_REFERENCE_TARGET_REASONS: readonly ["unbound", "unconfirmed", "detached", "denied", "expired"];
export type BotTaskFileReferenceTargetReason = (typeof BOT_TASK_FILE_REFERENCE_TARGET_REASONS)[number];
export type BotTaskFileReferenceTarget = {
    readonly attachable: true;
    readonly destinationTaskId: string;
    readonly destinationBindingRevision: number;
    readonly destinationSessionId: string;
} | {
    readonly attachable: false;
    readonly reason: BotTaskFileReferenceTargetReason;
};
/**
 * Client-side readiness check before calling preview/attach. Prefer an already bound, confirmed
 * target task (`recordState` created/authorized and `target.sessionId` present, e.g. a task
 * prepared against an existing DSH session after `bot/task/confirm`). A fresh task whose session is
 * created by its first bind is explicitly `unbound` here: do not preview/attach into it, send its
 * first message through the existing task flow, then reuse that bound task.
 */
export declare function resolveBotTaskFileReferenceTarget(view: BotTaskView, now: number): BotTaskFileReferenceTarget;
export interface BotTaskView {
    readonly taskId: string;
    readonly originThreadId: string;
    readonly spaceId: string;
    readonly revision: number;
    readonly bindingRevision: number;
    readonly lastSeq: number;
    readonly state: BotTaskBusinessState;
    readonly recordState: BotTaskRecordState;
    readonly title: string;
    readonly target: BotTaskTargetView;
    readonly actions: readonly BotTaskAction[];
    readonly deniedActions: readonly BotTaskAction[];
    readonly contextId: string;
    readonly contextDigest: string;
    readonly contextRevision: number;
    readonly latestCommand?: BotTaskCommandView;
    readonly needsVerification: boolean;
    readonly verificationReason?: BotTaskVerificationReason;
    readonly summary?: string;
    readonly canExecute: boolean;
    readonly canReconcileStatus: boolean;
    readonly updatedAt: number;
    readonly syncedAt: number;
    readonly expiresAt: number;
}
export interface BotTaskListResponse {
    readonly items: readonly BotTaskView[];
    readonly nextCursor?: string;
    readonly syncedAt: number;
}
export interface BotTaskGetResponse {
    readonly task: BotTaskView;
    readonly commands: readonly BotTaskCommandView[];
    readonly commandAnchors?: {
        readonly bind: BotTaskCommandView;
        readonly first: BotTaskCommandView;
        readonly total: number;
    };
    readonly pendingHints: readonly BotTaskPendingHintView[];
    readonly files: readonly BotTaskFileRefView[];
    /** Present only for a session that negotiated {@link BOT_CAP_TASK_FILE_REFS}. */
    readonly fileReferences?: readonly BotTaskFileReferenceView[];
    readonly syncedAt: number;
}
export interface BotTaskEventItem {
    readonly taskId: string;
    readonly seq: number;
    readonly kind: BotTaskEventKind;
    readonly source: 'human' | 'bot' | 'dsh' | 'system';
    readonly revision: number;
    readonly recordedAt: number;
    readonly summary: string;
    readonly commandId?: string;
    readonly requestId?: string;
    readonly phase?: BotTaskCommandPhase;
    readonly sessionId?: string;
    readonly turnId?: string;
    readonly sourceSeq?: number;
    readonly contextId?: string;
    readonly contextRevision?: number;
    readonly state?: BotTaskBusinessState;
    readonly interactionKey?: string;
    readonly pendingKind?: 'question' | 'approval';
    /** Queue fields: present (all four) exactly when `kind === 'queue_item_updated'`. */
    readonly itemId?: string;
    readonly ordinal?: number;
    readonly queueRevision?: number;
    readonly queueState?: BotTaskQueueState;
}
/**
 * One queue item head. Identifiers only: never message text, target path or authorization snapshot.
 * `ordinal` orders items within the task, `queueRevision` versions one item, task `seq` orders events,
 * host `sourceSeq`/`turnId` (via `commandId` → task command view) identify host progress.
 */
export interface BotTaskQueueItemView {
    readonly taskId: string;
    readonly itemId: string;
    readonly ordinal: number;
    readonly queueRevision: number;
    readonly state: BotTaskQueueState;
    /** Present only for `staged` and `claimed`. */
    readonly reason?: BotTaskQueueReason;
    readonly messageId: string;
    /** Task revision / context revision the item was anchored to. */
    readonly taskRevision: number;
    readonly contextRevision: number;
    readonly expiresAt: number;
    readonly recordedAt: number;
    /** Present only for `submitted`: the message command created by the consuming context append. */
    readonly commandId?: string;
    /** Last trusted receipt of the original (predecessor) command, only with reason `verify-original`. */
    readonly original?: BotTaskStatusReceipt;
}
export interface BotTaskQueueListResponse {
    readonly taskId: string;
    readonly items: readonly BotTaskQueueItemView[];
    readonly syncedAt: number;
}
/** `stage` / `edit` / `withdraw` / `review` response. */
export interface BotTaskQueueItemResponse {
    readonly item: BotTaskQueueItemView;
    readonly syncedAt: number;
}
/** `submit` response. `receipt` absent means the item was claimed but no command result is known yet. */
export interface BotTaskQueueSubmitResponse {
    readonly item: BotTaskQueueItemView;
    readonly receipt?: BotTaskStatusReceipt;
    readonly syncedAt: number;
}
export interface BotTaskEventsResponse {
    readonly taskId: string;
    readonly revision: number;
    readonly events: readonly BotTaskEventItem[];
    readonly nextSeq: number;
    readonly hasMore: boolean;
    readonly resetRequired: boolean;
    readonly syncedAt: number;
}
export interface BotTaskEvidenceOption {
    readonly id: string;
    readonly text: string;
}
export interface BotTaskEvidenceMessage {
    readonly messageId: string;
    readonly threadId: string;
    readonly spaceId: string;
    readonly sourceRevision: number;
    readonly source: 'human' | 'bot' | 'dsh' | 'external';
    readonly text: string;
    readonly replyTo?: string;
    readonly options?: readonly BotTaskEvidenceOption[];
    readonly selectedIds?: readonly string[];
    readonly items?: readonly BotTaskEvidenceOption[];
    readonly selectedItemId?: string;
    readonly supersedes?: string;
    readonly nonAnswer?: 'restriction';
    readonly deniedActions?: readonly BotTaskAction[];
    readonly unavailable?: boolean;
}
export interface BotTaskContextReadResponse {
    readonly items: readonly BotTaskEvidenceMessage[];
    readonly nextCursor?: string;
    readonly digest: string;
    readonly revision: number;
    readonly deniedActions: readonly BotTaskAction[];
}
export interface BotTaskStatusReceipt {
    readonly requestId: string;
    readonly phase: BotTaskCommandPhase;
    readonly refusal?: TaskRefusal;
    /** Negotiated `bot/v1/task-bind-refusal`: phase stays `unknown`; no session was created. */
    readonly bindRefusal?: BotTaskBindRefusal;
    readonly sessionId?: string;
    readonly turnId?: string;
    readonly sourceSeq?: number;
}
export declare function parseBotTaskCommandReadResponse(value: unknown, expected: {
    taskId: string;
    commandId: string;
    requestId: string;
}): {
    taskId: string;
    command: BotTaskCommandView;
} | null;
export declare function parseBotTaskPendingHintView(value: unknown): BotTaskPendingHintView | null;
export declare function parseBotTaskFileView(value: unknown): BotTaskFileView | null;
export declare function parseBotTaskFileListResponse(value: unknown): BotTaskFileListResponse | null;
export declare function parseBotTaskFileExportsResponse(value: unknown): BotTaskFileExportsResponse | null;
export declare function parseBotTaskFileSnapshotResponse(value: unknown): BotTaskFileSnapshotResponse | null;
export declare function parseBotTaskFileReadResponse(value: unknown): BotTaskFileReadResponse | null;
export declare function parseBotTaskFileChangeResponse(value: unknown): BotTaskFileChangeResponse | null;
export declare function parseBotTaskFileReferencePreview(value: unknown): BotTaskFileReferencePreview | null;
export declare function parseBotTaskFileAttachPreviewResponse(value: unknown): BotTaskFileAttachPreviewResponse | null;
export declare function parseBotTaskFileReferenceView(value: unknown): BotTaskFileReferenceView | null;
export declare function parseBotTaskFileAttachResponse(value: unknown): BotTaskFileAttachResponse | null;
export declare function parseBotTaskView(value: unknown): BotTaskView | null;
export declare function parseBotTaskListResponse(value: unknown): BotTaskListResponse | null;
export declare function parseBotTaskGetResponse(value: unknown): BotTaskGetResponse | null;
export declare function parseBotTaskEventItem(value: unknown): BotTaskEventItem | null;
export declare function parseBotTaskQueueItemView(value: unknown): BotTaskQueueItemView | null;
export declare function parseBotTaskQueueListResponse(value: unknown): BotTaskQueueListResponse | null;
export declare function parseBotTaskQueueItemResponse(value: unknown): BotTaskQueueItemResponse | null;
export declare function parseBotTaskQueueSubmitResponse(value: unknown): BotTaskQueueSubmitResponse | null;
export declare function parseBotTaskEventsResponse(value: unknown): BotTaskEventsResponse | null;
export declare function parseBotTaskContextReadResponse(value: unknown): BotTaskContextReadResponse | null;
export declare function parseBotTaskStatusReceipt(value: unknown): BotTaskStatusReceipt | null;

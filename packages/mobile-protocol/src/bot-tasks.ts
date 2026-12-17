import { BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT } from './bot-contracts.ts';
import { BOT_TASK_EXPORT_MAX_BYTES } from './task-wire.ts';
export { BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT } from './bot-contracts.ts';

export const BOT_CAP_TASKS = 'bot/v1/tasks' as const;
export const BOT_CAP_TASKS_VIEW = 'bot/v1/tasks-view' as const;
export const BOT_CAP_TASK_INTERACTIONS = 'bot/v1/task-interactions' as const;
export const BOT_CAP_TASKS_EXECUTE = 'bot/v1/tasks-execute' as const;
/** P4-D read-only task deliverable snapshots (`bot/task/file/*`). Requires {@link BOT_CAP_TASKS_VIEW}. */
export const BOT_CAP_TASK_FILES = 'bot/v1/task-files' as const;
/**
 * P5 fixed-version task file references (`bot/task/file/attach/preview`, `bot/task/file/attach`,
 * `bot/task/send.fileReferenceIds`). Requires {@link BOT_CAP_TASKS_VIEW}, {@link BOT_CAP_TASK_FILES},
 * node `dshDispatch.taskFileRefs` and Bridge `platformTaskInputsEnabled`; every side is default off.
 */
export const BOT_CAP_TASK_FILE_REFS = 'bot/v1/task-file-refs' as const;
/**
 * P5 node queue (`bot/task/queue/*`) and `queue_item_updated` events. Requires {@link BOT_CAP_TASKS_VIEW}.
 * `bot/task/queue/submit` additionally requires {@link BOT_CAP_TASKS_EXECUTE}. Sessions without this
 * capability never receive queue events or queue fields; their event cursor still advances past them.
 */
export const BOT_CAP_TASK_QUEUE = 'bot/v1/task-queue' as const;
/** Optional public reason for a verified pre-prompt resource refusal. */
export const BOT_CAP_TASK_REFUSAL = 'bot/v1/task-refusal' as const;
export type TaskRefusal = 'busy' | 'unverified';
/**
 * Optional `bindRefusal` projection for a verified pre-create bind refusal. Old App parsers reject unknown fields,
 * so a node sends it only after this capability is negotiated; old nodes never send it.
 */
export const BOT_CAP_TASK_BIND_REFUSAL = 'bot/v1/task-bind-refusal' as const;
/** Read-only proof of the original bind and first message outside the recent window. */
export const BOT_CAP_TASK_ANCHORS = 'bot/v1/task-anchors' as const;
/** Read one durable command without invoking host reconciliation. */
export const BOT_CAP_TASK_COMMAND_READ = 'bot/v1/task-command-read' as const;
/** Verified host proof that a bind was refused before any session creation. Not a TaskReceipt phase. */
export interface BotTaskBindRefusal {
  readonly refusal: TaskRefusal;
  /** The host's durable decision sequence; compares equal across views and status receipts. */
  readonly sourceSeq: number;
}

/** Max raw bytes per `bot/task/file/read` window (base64 stays well inside the 224 KiB view budget). */
export const BOT_TASK_FILE_CHUNK_BYTES = 128 * 1024;

/** Canonical zero-content notification dedup key shared by workbench pending pushes and Bot task pending hints. */
export function pendingInteractionNotificationKey(hostId: string, sessionId: string, interactionKey: string): string {
  return JSON.stringify(['cetus/pending-interaction/v1', hostId, sessionId, interactionKey]);
}

export const BOT_TASK_ACTIONS = ['discuss', 'inspect', 'test', 'writeCode', 'publishMR'] as const;
export type BotTaskAction = (typeof BOT_TASK_ACTIONS)[number];

export const BOT_TASK_RECORD_STATES = [
  'confirming',
  'denied',
  'authorized',
  'detached',
  'created',
  'review-required',
] as const;
export type BotTaskRecordState = (typeof BOT_TASK_RECORD_STATES)[number];

export const BOT_TASK_BUSINESS_STATES = [
  'confirming',
  'denied',
  'authorized',
  'binding',
  'queued',
  'running',
  'waiting_answer',
  'waiting_approval',
  'verifying',
  'completed',
  'failed',
  'cancelled',
  'review_required',
  'detached',
  'expired',
] as const;
export type BotTaskBusinessState = (typeof BOT_TASK_BUSINESS_STATES)[number];

export const BOT_TASK_LIST_FILTERS = ['all', 'active', ...BOT_TASK_BUSINESS_STATES] as const;
export type BotTaskListFilter = (typeof BOT_TASK_LIST_FILTERS)[number];

export const BOT_TASK_COMMAND_PHASES = [
  'unknown',
  'bound',
  'accepted',
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
export type BotTaskCommandPhase = (typeof BOT_TASK_COMMAND_PHASES)[number];

export const BOT_TASK_VERIFICATION_REASONS = [
  'receipt_unknown',
  'missing_coordinates',
  'in_flight_check',
  'host_offline',
  'write_disabled',
  'execute_unavailable',
  'context_review_required',
  'grant_expired',
] as const;
export type BotTaskVerificationReason = (typeof BOT_TASK_VERIFICATION_REASONS)[number];

export const BOT_TASK_EVENT_KINDS = [
  'task_prepared',
  'task_confirmed',
  'task_denied',
  'task_context_updated',
  'task_detached',
  'command_recorded',
  'command_bound',
  'command_receipt',
  'verification_required',
  'pending_opened',
  'pending_closed',
  'queue_item_updated',
] as const;
export type BotTaskEventKind = (typeof BOT_TASK_EVENT_KINDS)[number];
/** Only delivered to sessions that negotiated {@link BOT_CAP_TASK_QUEUE}. Carries no message body or path. */
export const BOT_TASK_QUEUE_EVENT_KIND = 'queue_item_updated' as const;

/**
 * Durable node queue item state (head revision). `submitted` means the claim was consumed by exactly one
 * task context append and its command is tracked through the task's command view (`commandId`).
 */
export const BOT_TASK_QUEUE_STATES = ['staged', 'withdrawn', 'expired', 'claimed', 'submitted'] as const;
export type BotTaskQueueState = (typeof BOT_TASK_QUEUE_STATES)[number];
/**
 * Why a `staged`/`claimed` item is not progressing. `revoked`: the task is no longer authorized (detached,
 * denied, expired grant, binding lost); the item can never become runnable again and may only be withdrawn.
 */
export const BOT_TASK_QUEUE_REASONS = [
  'await-host',
  'confirm',
  'earlier-item',
  'host-busy',
  'context-changed',
  'verify-original',
  'stop-undelivered',
  'revoked',
] as const;
export type BotTaskQueueReason = (typeof BOT_TASK_QUEUE_REASONS)[number];
/** Upper bound of queue items (all states) per task; also the `bot/task/queue/list` page size. */
export const BOT_TASK_QUEUE_MAX_ITEMS = 100;

const fields = {
  'bot/task/resolve': ['messageIds', 'hostId', 'projectId', 'versionFamily', 'workspaceId', 'sessionId', 'taskId', 'cursor', 'limit'],
  'bot/task/context/build': ['operationId', 'routeId', 'messageIds'],
  'bot/task/context/read': ['contextId', 'taskId', 'cursor', 'limit'],
  'bot/task/context/revise': ['operationId', 'contextId', 'expectedRevision', 'messageIds'],
  'bot/task/prepare': ['operationId', 'routeId', 'contextId', 'actions'],
  'bot/task/confirm': ['operationId', 'taskId', 'previewId', 'digest', 'decision'],
  'bot/task/message': ['operationId', 'taskId', 'expectedRevision', 'messageIds', 'actions'],
  'bot/task/detach': ['operationId', 'taskId', 'expectedRevision'],
  'bot/task/list': ['hostId', 'state', 'cursor', 'limit'],
  'bot/task/get': ['taskId'],
  'bot/task/command/get': ['taskId', 'commandId', 'requestId'],
  'bot/task/events': ['taskId', 'afterSeq', 'limit'],
  'bot/task/send': ['taskId', 'fileReferenceIds'],
  'bot/task/status': ['taskId', 'commandId', 'requestId'],
  'bot/task/file/list': ['taskId', 'cursor', 'limit'],
  'bot/task/file/exports': ['taskId'],
  'bot/task/file/snapshot': ['taskId', 'exportId'],
  'bot/task/file/read': ['snapshotId', 'digest', 'offset', 'length'],
  'bot/task/file/change': ['snapshotId', 'action'],
  'bot/task/file/attach/preview': ['snapshotId', 'digest', 'destinationTaskId', 'destinationBindingRevision'],
  'bot/task/file/attach': ['snapshotId', 'digest', 'destinationTaskId', 'destinationBindingRevision', 'confirmationId'],
  'bot/task/queue/list': ['taskId'],
  'bot/task/queue/stage': ['operationId', 'taskId', 'expectedRevision', 'messageId', 'expiresAt'],
  'bot/task/queue/edit': ['operationId', 'taskId', 'itemId', 'expectedRevision', 'messageId'],
  'bot/task/queue/withdraw': ['operationId', 'taskId', 'itemId', 'expectedRevision'],
  'bot/task/queue/review': ['taskId', 'itemId'],
  'bot/task/queue/submit': ['operationId', 'taskId', 'itemId', 'expectedRevision'],
} as const;

export type TaskRpcMethod = keyof typeof fields;
export const TASK_RPC_METHODS = Object.keys(fields) as TaskRpcMethod[];
export const TASK_VIEW_RPC_METHODS = ['bot/task/list', 'bot/task/get', 'bot/task/events', 'bot/task/command/get'] as const;
export type TaskViewRpcMethod = (typeof TASK_VIEW_RPC_METHODS)[number];
export const TASK_EXECUTE_RPC_METHODS = ['bot/task/send', 'bot/task/status'] as const;
export type TaskExecuteRpcMethod = (typeof TASK_EXECUTE_RPC_METHODS)[number];
export interface TaskRpcArgs { threadId: string; [key: string]: unknown }
export type TaskRpcArgsMap = Record<TaskRpcMethod, TaskRpcArgs>;

export function isTaskRpcMethod(method: string): method is TaskRpcMethod {
  return Object.hasOwn(fields, method);
}

export function isTaskViewRpcMethod(method: string): method is TaskViewRpcMethod {
  return method === 'bot/task/list' || method === 'bot/task/get' || method === 'bot/task/events' || method === 'bot/task/command/get';
}

export function isTaskExecuteRpcMethod(method: string): method is TaskExecuteRpcMethod {
  return method === 'bot/task/send' || method === 'bot/task/status';
}

export const TASK_FILE_RPC_METHODS = [
  'bot/task/file/list',
  'bot/task/file/exports',
  'bot/task/file/snapshot',
  'bot/task/file/read',
  'bot/task/file/change',
] as const;
export type TaskFileRpcMethod = (typeof TASK_FILE_RPC_METHODS)[number];

/** `bot/task/file/*` methods; gated by {@link BOT_CAP_TASK_FILES} plus the `taskFiles` context marker. */
export function isTaskFileRpcMethod(method: string): method is TaskFileRpcMethod {
  return (TASK_FILE_RPC_METHODS as readonly string[]).includes(method);
}

/**
 * Fixed-version reference issue methods. They stay separate from {@link TASK_FILE_RPC_METHODS}
 * so an old `taskFiles`-only client never dispatches them; they require {@link BOT_CAP_TASK_FILE_REFS}.
 * Preview is read-only; attach only records an `issued` reference and never writes bytes, quotas,
 * events, task actions or workspaces.
 */
export const TASK_FILE_REFERENCE_RPC_METHODS = [
  'bot/task/file/attach/preview',
  'bot/task/file/attach',
] as const;
export type TaskFileReferenceRpcMethod = (typeof TASK_FILE_REFERENCE_RPC_METHODS)[number];
export function isTaskFileReferenceRpcMethod(method: string): method is TaskFileReferenceRpcMethod {
  return (TASK_FILE_REFERENCE_RPC_METHODS as readonly string[]).includes(method);
}

/**
 * `bot/task/queue/*`; gated by {@link BOT_CAP_TASK_QUEUE} plus the `taskQueue` context marker.
 * `stage.expectedRevision` is the task revision; `edit`/`withdraw`/`submit.expectedRevision` is the item `queueRevision`.
 */
export const TASK_QUEUE_RPC_METHODS = [
  'bot/task/queue/list',
  'bot/task/queue/stage',
  'bot/task/queue/edit',
  'bot/task/queue/withdraw',
  'bot/task/queue/review',
  'bot/task/queue/submit',
] as const;
export type TaskQueueRpcMethod = (typeof TASK_QUEUE_RPC_METHODS)[number];
export function isTaskQueueRpcMethod(method: string): method is TaskQueueRpcMethod {
  return (TASK_QUEUE_RPC_METHODS as readonly string[]).includes(method);
}

export const BOT_TASK_FILE_ACTIONS = ['pin', 'unpin', 'delete'] as const;
export type BotTaskFileAction = (typeof BOT_TASK_FILE_ACTIONS)[number];

const id = (value: unknown): value is string => typeof value === 'string' && /^[\w.:@+-]{1,256}$/.test(value);
const sha256Hex = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const nonNegInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const posInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const isPlain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const hasOnlyKeys = (obj: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(obj).every(key => allowed.includes(key));
const inList = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);
const shortText = (value: unknown, max = 512): value is string =>
  typeof value === 'string' && value.length <= max;

export function checkTaskArgs(method: TaskRpcMethod, args: Record<string, unknown>) {
  const keys: readonly string[] = fields[method];
  return id(args.threadId) && !String(args.threadId).startsWith('group:')
    && Object.keys(args).every(k => k === 'threadId' || keys.includes(k))
    && keys.every(k => {
      const v = args[k];
      if (v === undefined) {
        return (method === 'bot/task/message' && k === 'actions')
          || (method === 'bot/task/send' && k === 'fileReferenceIds')
          || k === 'cursor'
          || k === 'limit'
          || (method === 'bot/task/context/read' && k === 'taskId')
          || (method === 'bot/task/file/list' && k === 'taskId')
          || (method === 'bot/task/list' && (k === 'hostId' || k === 'state'))
          || (method === 'bot/task/resolve' && k !== 'messageIds');
      }
      if (k === 'cursor') return id(v);
      if (k === 'decision') return v === 'allow' || v === 'deny';
      if (k === 'digest') return sha256Hex(v);
      if (k === 'state') return inList(BOT_TASK_LIST_FILTERS, v);
      if (k === 'afterSeq' || k === 'offset') return nonNegInt(v);
      if (k === 'expiresAt') return posInt(v);
      if (k === 'length') return posInt(v) && v <= BOT_TASK_FILE_CHUNK_BYTES;
      if (k === 'action') return inList(BOT_TASK_FILE_ACTIONS, v);
      if (k === 'expectedRevision' || k === 'limit') {
        return typeof v === 'number' && Number.isSafeInteger(v)
          && (k === 'limit' ? v >= 1 && v <= 50 : v >= 1);
      }
      if (k === 'actions' || k === 'messageIds') {
        return Array.isArray(v) && v.length > 0 && v.length <= 200
          && new Set(v).size === v.length
          && v.every(x => k === 'actions' ? inList(BOT_TASK_ACTIONS, x) : id(x));
      }
      if (k === 'fileReferenceIds') {
        return Array.isArray(v) && v.length > 0 && v.length <= BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT
          && new Set(v).size === v.length && v.every(id);
      }
      if (k === 'destinationBindingRevision') return posInt(v);
      return id(v);
    });
}

// ---------------------------------------------------------------------------
// P4-A Read-Only Task Projection, Events, Evidence & Receipt Wire Contracts
// ---------------------------------------------------------------------------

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

export const BOT_TASK_PENDING_HINT_STATES = [
  'open',
  'continued',
  'settled',
  'expired',
  'cancelled',
  'revoked',
] as const;
export type BotTaskPendingHintState = (typeof BOT_TASK_PENDING_HINT_STATES)[number];

export interface BotTaskPendingHintView {
  readonly taskId: string;
  readonly sessionId: string;
  readonly kind: 'question' | 'approval';
  readonly interactionKey: string;
  readonly state: BotTaskPendingHintState;
  readonly expiresAt?: number;
}

export const BOT_TASK_FILE_STATES = ['pending', 'copying', 'ready', 'conflict', 'failed', 'expired', 'revoked'] as const;
export type BotTaskFileState = (typeof BOT_TASK_FILE_STATES)[number];

/** Why a snapshot is not (or no longer) readable. Never carries host paths. */
export const BOT_TASK_FILE_REASONS = [
  'source_changed',
  'digest_mismatch',
  'quota_exceeded',
  'too_large',
  'host_offline',
  'copy_failed',
  'revoked',
  'expired',
] as const;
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
export const BOT_TASK_EXPORT_INELIGIBLE_REASONS = [
  'out_of_workspace',
  'unknown_workspace',
  'too_large',
  'type_denied',
  'absent',
] as const;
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

export const BOT_TASK_FILE_REFERENCE_STATES = [
  'issued',
  'staging',
  'verified',
  'consumed',
  'failed',
  'revoked',
  'expired',
] as const;
export type BotTaskFileReferenceState = (typeof BOT_TASK_FILE_REFERENCE_STATES)[number];

/** Why a fixed-version reference did not reach or stay usable. Never carries a host path. */
export const BOT_TASK_FILE_REFERENCE_REASONS = [
  'digest_mismatch',
  'binding_changed',
  'quota_exceeded',
  'too_large',
  'revoked',
  'expired',
  'copy_failed',
] as const;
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
export const BOT_TASK_FILE_REFERENCE_TARGET_REASONS = ['unbound', 'unconfirmed', 'detached', 'denied', 'expired'] as const;
export type BotTaskFileReferenceTargetReason = (typeof BOT_TASK_FILE_REFERENCE_TARGET_REASONS)[number];
export type BotTaskFileReferenceTarget =
  | {
    readonly attachable: true;
    readonly destinationTaskId: string;
    readonly destinationBindingRevision: number;
    readonly destinationSessionId: string;
  }
  | { readonly attachable: false; readonly reason: BotTaskFileReferenceTargetReason };

/**
 * Client-side readiness check before calling preview/attach. Prefer an already bound, confirmed
 * target task (`recordState` created/authorized and `target.sessionId` present, e.g. a task
 * prepared against an existing DSH session after `bot/task/confirm`). A fresh task whose session is
 * created by its first bind is explicitly `unbound` here: do not preview/attach into it, send its
 * first message through the existing task flow, then reuse that bound task.
 */
export function resolveBotTaskFileReferenceTarget(view: BotTaskView, now: number): BotTaskFileReferenceTarget {
  if (view.recordState === 'detached' || view.state === 'detached') return { attachable: false, reason: 'detached' };
  if (view.recordState === 'denied') return { attachable: false, reason: 'denied' };
  if (view.state === 'expired' || now >= view.expiresAt) return { attachable: false, reason: 'expired' };
  if (view.recordState !== 'authorized' && view.recordState !== 'created') {
    return { attachable: false, reason: 'unconfirmed' };
  }
  const sessionId = view.target.sessionId;
  if (!sessionId) return { attachable: false, reason: 'unbound' };
  return {
    attachable: true,
    destinationTaskId: view.taskId,
    destinationBindingRevision: view.bindingRevision,
    destinationSessionId: sessionId,
  };
}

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

function parseActionList(value: unknown): BotTaskAction[] | null {
  if (!Array.isArray(value) || value.length > BOT_TASK_ACTIONS.length) return null;
  const seen = new Set<BotTaskAction>();
  const out: BotTaskAction[] = [];
  for (const item of value) {
    if (!inList(BOT_TASK_ACTIONS, item) || seen.has(item)) return null;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function parseTargetView(value: unknown): BotTaskTargetView | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'hostId', 'hostName', 'projectId', 'versionFamily', 'workspaceId', 'sessionId', 'title', 'hostOnline',
  ])) return null;
  if (!id(value.hostId) || !id(value.projectId) || !id(value.versionFamily) || !id(value.workspaceId)
    || !shortText(value.title, 512)
    || (value.hostName !== undefined && !shortText(value.hostName, 256))
    || (value.sessionId !== undefined && !id(value.sessionId))
    || (value.hostOnline !== undefined && typeof value.hostOnline !== 'boolean')) {
    return null;
  }
  return {
    hostId: value.hostId,
    ...(value.hostName !== undefined ? { hostName: value.hostName } : {}),
    projectId: value.projectId,
    versionFamily: value.versionFamily,
    workspaceId: value.workspaceId,
    ...(value.sessionId !== undefined ? { sessionId: value.sessionId } : {}),
    title: value.title,
    ...(value.hostOnline !== undefined ? { hostOnline: value.hostOnline } : {}),
  };
}

function parseBindRefusalValue(value: unknown): BotTaskBindRefusal | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['refusal', 'sourceSeq'])) return null;
  if (value.refusal !== 'busy' && value.refusal !== 'unverified') return null;
  if (!Number.isSafeInteger(value.sourceSeq) || (value.sourceSeq as number) <= 0) return null;
  return { refusal: value.refusal, sourceSeq: value.sourceSeq as number };
}
export function parseBotTaskCommandReadResponse(
  value: unknown,
  expected: { taskId: string; commandId: string; requestId: string },
): { taskId: string; command: BotTaskCommandView } | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['taskId', 'command'])
    || !id(value.taskId) || value.taskId !== expected.taskId) return null;
  const command = parseCommandView(value.command);
  if (!command || command.commandId !== expected.commandId || command.requestId !== expected.requestId) return null;
  return { taskId: value.taskId, command };
}

function parseCommandView(value: unknown): BotTaskCommandView | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'commandId', 'requestId', 'kind', 'revision', 'phase', 'sessionId', 'turnId', 'sourceSeq',
    'needsVerification', 'verificationReason', 'refusal', 'bindRefusal',
  ])) return null;
  const bindRefusal = value.bindRefusal === undefined ? null : parseBindRefusalValue(value.bindRefusal);
  if (!id(value.commandId) || !id(value.requestId)
    || (value.kind !== 'bind' && value.kind !== 'message')
    || !nonNegInt(value.revision)
    || !inList(BOT_TASK_COMMAND_PHASES, value.phase)
    || (value.sessionId !== undefined && !id(value.sessionId))
    || (value.turnId !== undefined && !id(value.turnId))
    || (value.sourceSeq !== undefined && !nonNegInt(value.sourceSeq))
    || (value.refusal !== undefined && (value.kind !== 'message' || value.needsVerification || !parseBotTaskStatusReceipt({
      requestId: value.requestId, phase: value.phase, sessionId: value.sessionId, turnId: value.turnId,
      sourceSeq: value.sourceSeq, refusal: value.refusal,
    })))
    || (value.bindRefusal !== undefined && (!bindRefusal || value.kind !== 'bind' || value.phase !== 'unknown'
      || value.needsVerification || value.refusal !== undefined || value.sessionId !== undefined
      || value.turnId !== undefined || value.sourceSeq !== undefined))
    || typeof value.needsVerification !== 'boolean'
    || (value.verificationReason !== undefined && !inList(BOT_TASK_VERIFICATION_REASONS, value.verificationReason))) {
    return null;
  }
  return {
    commandId: value.commandId,
    requestId: value.requestId,
    kind: value.kind,
    revision: value.revision,
    phase: value.phase,
    ...(value.sessionId !== undefined ? { sessionId: value.sessionId } : {}),
    ...(value.turnId !== undefined ? { turnId: value.turnId } : {}),
    ...(value.sourceSeq !== undefined ? { sourceSeq: value.sourceSeq } : {}),
    ...(value.refusal !== undefined ? { refusal: value.refusal as TaskRefusal } : {}),
    ...(bindRefusal ? { bindRefusal } : {}),
    needsVerification: value.needsVerification,
    ...(value.verificationReason !== undefined ? { verificationReason: value.verificationReason } : {}),
  };
}

export function parseBotTaskPendingHintView(value: unknown): BotTaskPendingHintView | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['taskId', 'sessionId', 'kind', 'interactionKey', 'state', 'expiresAt'])) return null;
  if (!id(value.taskId) || !id(value.sessionId)
    || (value.kind !== 'question' && value.kind !== 'approval')
    || !id(value.interactionKey)
    || !inList(BOT_TASK_PENDING_HINT_STATES, value.state)
    || (value.expiresAt !== undefined && !nonNegInt(value.expiresAt))) {
    return null;
  }
  return {
    taskId: value.taskId,
    sessionId: value.sessionId,
    kind: value.kind,
    interactionKey: value.interactionKey,
    state: value.state,
    ...(value.expiresAt !== undefined ? { expiresAt: value.expiresAt } : {}),
  };
}

const parsePendingHintView = parseBotTaskPendingHintView;

const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;
const mimeText = (value: unknown): value is string => typeof value === 'string' && MIME_RE.test(value);
/** Display name only: no separators, no control chars, never a path. */
const fileName = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= 256
  && !/[\\/\u0000-\u001f\u007f]/.test(value) && value !== '.' && value !== '..';
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export function parseBotTaskFileView(value: unknown): BotTaskFileView | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'snapshotId', 'taskId', 'hostId', 'name', 'bytes', 'digest', 'mime', 'state', 'reason',
    'pinned', 'storedAt', 'expiresAt', 'updatedAt',
  ])) return null;
  if (!id(value.snapshotId) || !id(value.taskId) || !id(value.hostId) || !fileName(value.name)
    || !nonNegInt(value.bytes) || !inList(BOT_TASK_FILE_STATES, value.state)
    || typeof value.pinned !== 'boolean' || !nonNegInt(value.updatedAt)
    || (value.digest !== undefined && !sha256Hex(value.digest))
    || (value.mime !== undefined && !mimeText(value.mime))
    || (value.reason !== undefined && !inList(BOT_TASK_FILE_REASONS, value.reason))
    || (value.storedAt !== undefined && !nonNegInt(value.storedAt))
    || (value.expiresAt !== undefined && !nonNegInt(value.expiresAt))) {
    return null;
  }
  // Only `ready` snapshots expose a content digest; a ready snapshot without one is malformed.
  if ((value.state === 'ready') !== (value.digest !== undefined)) return null;
  if (value.state === 'ready' && value.reason !== undefined) return null;
  return {
    snapshotId: value.snapshotId,
    taskId: value.taskId,
    hostId: value.hostId,
    name: value.name,
    bytes: value.bytes,
    ...(value.digest !== undefined ? { digest: value.digest } : {}),
    ...(value.mime !== undefined ? { mime: value.mime } : {}),
    state: value.state,
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
    pinned: value.pinned,
    ...(value.storedAt !== undefined ? { storedAt: value.storedAt } : {}),
    ...(value.expiresAt !== undefined ? { expiresAt: value.expiresAt } : {}),
    updatedAt: value.updatedAt,
  };
}

const parseFileRefView = parseBotTaskFileView;

export function parseBotTaskFileListResponse(value: unknown): BotTaskFileListResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['items', 'nextCursor', 'syncedAt'])) return null;
  if (!Array.isArray(value.items) || value.items.length > 100
    || (value.nextCursor !== undefined && !id(value.nextCursor)) || !nonNegInt(value.syncedAt)) return null;
  const items: BotTaskFileView[] = [];
  const seen = new Set<string>();
  for (const raw of value.items) {
    const item = parseBotTaskFileView(raw);
    if (!item || seen.has(item.snapshotId)) return null;
    seen.add(item.snapshotId);
    items.push(item);
  }
  return { items, ...(value.nextCursor !== undefined ? { nextCursor: value.nextCursor } : {}), syncedAt: value.syncedAt };
}

export function parseBotTaskFileExportsResponse(value: unknown): BotTaskFileExportsResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['taskId', 'items', 'truncated', 'syncedAt'])) return null;
  if (!id(value.taskId) || !Array.isArray(value.items) || value.items.length > 100
    || typeof value.truncated !== 'boolean' || !nonNegInt(value.syncedAt)) return null;
  const items: BotTaskFileExportItem[] = [];
  const seen = new Set<string>();
  for (const raw of value.items) {
    if (!isPlain(raw) || !hasOnlyKeys(raw, ['exportId', 'name', 'bytes', 'mime', 'eligible', 'reason', 'snapshotId'])) return null;
    if (!id(raw.exportId) || seen.has(raw.exportId) || !fileName(raw.name) || !nonNegInt(raw.bytes)
      || typeof raw.eligible !== 'boolean'
      || (raw.mime !== undefined && !mimeText(raw.mime))
      || (raw.reason !== undefined && !inList(BOT_TASK_EXPORT_INELIGIBLE_REASONS, raw.reason))
      || (raw.eligible === (raw.reason !== undefined))
      || (raw.snapshotId !== undefined && !id(raw.snapshotId))) return null;
    seen.add(raw.exportId);
    items.push({
      exportId: raw.exportId,
      name: raw.name,
      bytes: raw.bytes,
      ...(raw.mime !== undefined ? { mime: raw.mime } : {}),
      eligible: raw.eligible,
      ...(raw.reason !== undefined ? { reason: raw.reason } : {}),
      ...(raw.snapshotId !== undefined ? { snapshotId: raw.snapshotId } : {}),
    });
  }
  return { taskId: value.taskId, items, truncated: value.truncated, syncedAt: value.syncedAt };
}

export function parseBotTaskFileSnapshotResponse(value: unknown): BotTaskFileSnapshotResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['file'])) return null;
  const file = parseBotTaskFileView(value.file);
  return file ? { file } : null;
}

export function parseBotTaskFileReadResponse(value: unknown): BotTaskFileReadResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['snapshotId', 'digest', 'offset', 'length', 'bytes', 'data', 'eof'])) return null;
  if (!id(value.snapshotId) || !sha256Hex(value.digest) || !nonNegInt(value.offset) || !nonNegInt(value.length)
    || value.length > BOT_TASK_FILE_CHUNK_BYTES || !nonNegInt(value.bytes) || typeof value.eof !== 'boolean'
    || typeof value.data !== 'string' || value.data.length % 4 !== 0 || !B64_RE.test(value.data)
    || value.offset + value.length > value.bytes
    || value.eof !== (value.offset + value.length === value.bytes)) return null;
  const pad = value.data.endsWith('==') ? 2 : value.data.endsWith('=') ? 1 : 0;
  if ((value.data.length / 4) * 3 - pad !== value.length) return null;
  return {
    snapshotId: value.snapshotId,
    digest: value.digest,
    offset: value.offset,
    length: value.length,
    bytes: value.bytes,
    data: value.data,
    eof: value.eof,
  };
}

export function parseBotTaskFileChangeResponse(value: unknown): BotTaskFileChangeResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['snapshotId', 'state', 'pinned', 'revision'])) return null;
  if (!id(value.snapshotId) || (value.state !== 'deleted' && !inList(BOT_TASK_FILE_STATES, value.state))
    || typeof value.pinned !== 'boolean' || !posInt(value.revision)) return null;
  return { snapshotId: value.snapshotId, state: value.state as BotTaskFileState | 'deleted', pinned: value.pinned, revision: value.revision };
}

export function parseBotTaskFileReferencePreview(value: unknown): BotTaskFileReferencePreview | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'snapshotId', 'digest', 'bytes', 'name', 'mime', 'sourceTaskId', 'destinationTaskId',
    'destinationBindingRevision', 'spaceId',
  ])) return null;
  if (!id(value.snapshotId) || !sha256Hex(value.digest) || !nonNegInt(value.bytes)
    || value.bytes > BOT_TASK_EXPORT_MAX_BYTES || !fileName(value.name)
    || !id(value.sourceTaskId) || !id(value.destinationTaskId)
    || !posInt(value.destinationBindingRevision) || !id(value.spaceId)
    || (value.mime !== undefined && !mimeText(value.mime))) return null;
  return {
    snapshotId: value.snapshotId,
    digest: value.digest,
    bytes: value.bytes,
    name: value.name,
    ...(value.mime !== undefined ? { mime: value.mime } : {}),
    sourceTaskId: value.sourceTaskId,
    destinationTaskId: value.destinationTaskId,
    destinationBindingRevision: value.destinationBindingRevision,
    spaceId: value.spaceId,
  };
}

export function parseBotTaskFileAttachPreviewResponse(value: unknown): BotTaskFileAttachPreviewResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['confirmationId', 'confirmationDigest', 'expiresAt', 'preview'])) return null;
  const preview = parseBotTaskFileReferencePreview(value.preview);
  if (!id(value.confirmationId) || !sha256Hex(value.confirmationDigest)
    || !nonNegInt(value.expiresAt) || !preview) return null;
  return {
    confirmationId: value.confirmationId,
    confirmationDigest: value.confirmationDigest,
    expiresAt: value.expiresAt,
    preview,
  };
}

export function parseBotTaskFileReferenceView(value: unknown): BotTaskFileReferenceView | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'referenceId', 'snapshotId', 'digest', 'bytes', 'name', 'mime', 'sourceTaskId',
    'destinationTaskId', 'destinationBindingRevision', 'state', 'reason', 'attachmentRef',
    'consumedAt', 'consumedCommandId', 'consumedRequestId', 'createdAt', 'expiresAt', 'updatedAt', 'revision',
  ])) return null;
  if (!id(value.referenceId) || !id(value.snapshotId) || !sha256Hex(value.digest)
    || !nonNegInt(value.bytes) || value.bytes > BOT_TASK_EXPORT_MAX_BYTES || !fileName(value.name)
    || !id(value.sourceTaskId) || !id(value.destinationTaskId) || !posInt(value.destinationBindingRevision)
    || !inList(BOT_TASK_FILE_REFERENCE_STATES, value.state)
    || !nonNegInt(value.createdAt) || !nonNegInt(value.expiresAt) || !nonNegInt(value.updatedAt)
    || !posInt(value.revision)
    || (value.mime !== undefined && !mimeText(value.mime))
    || (value.reason !== undefined && !inList(BOT_TASK_FILE_REFERENCE_REASONS, value.reason))
    || (value.attachmentRef !== undefined && !id(value.attachmentRef))) return null;

  const verified = value.state === 'verified' || value.state === 'consumed';
  // Only a fully verified (or later consumed) reference exposes an attachment reference.
  if (verified !== (value.attachmentRef !== undefined)) return null;
  if (value.state === 'consumed') {
    if (!nonNegInt(value.consumedAt) || !id(value.consumedCommandId) || !id(value.consumedRequestId)) return null;
  } else if (value.consumedAt !== undefined || value.consumedCommandId !== undefined || value.consumedRequestId !== undefined) {
    return null;
  }
  const failure = value.state === 'failed' || value.state === 'revoked' || value.state === 'expired';
  if (!failure && value.reason !== undefined) return null;

  return {
    referenceId: value.referenceId,
    snapshotId: value.snapshotId,
    digest: value.digest,
    bytes: value.bytes,
    name: value.name,
    ...(value.mime !== undefined ? { mime: value.mime } : {}),
    sourceTaskId: value.sourceTaskId,
    destinationTaskId: value.destinationTaskId,
    destinationBindingRevision: value.destinationBindingRevision,
    state: value.state,
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
    ...(value.attachmentRef !== undefined ? { attachmentRef: value.attachmentRef } : {}),
    ...(value.consumedAt !== undefined ? { consumedAt: value.consumedAt } : {}),
    ...(value.consumedCommandId !== undefined ? { consumedCommandId: value.consumedCommandId } : {}),
    ...(value.consumedRequestId !== undefined ? { consumedRequestId: value.consumedRequestId } : {}),
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    updatedAt: value.updatedAt,
    revision: value.revision,
  };
}

export function parseBotTaskFileAttachResponse(value: unknown): BotTaskFileAttachResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['reference'])) return null;
  const reference = parseBotTaskFileReferenceView(value.reference);
  return reference ? { reference } : null;
}

export function parseBotTaskView(value: unknown): BotTaskView | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'taskId', 'originThreadId', 'spaceId', 'revision', 'bindingRevision', 'lastSeq',
    'state', 'recordState', 'title', 'target', 'actions', 'deniedActions',
    'contextId', 'contextDigest', 'contextRevision', 'latestCommand',
    'needsVerification', 'verificationReason', 'summary', 'canExecute', 'canReconcileStatus',
    'updatedAt', 'syncedAt', 'expiresAt',
  ])) return null;
  const target = parseTargetView(value.target);
  const actions = parseActionList(value.actions);
  const deniedActions = parseActionList(value.deniedActions);
  const latestCommand = value.latestCommand === undefined ? undefined : parseCommandView(value.latestCommand);
  if (!target || !actions || !deniedActions || (value.latestCommand !== undefined && !latestCommand)) return null;
  if (!id(value.taskId) || !id(value.originThreadId) || value.originThreadId.startsWith('group:')
    || !id(value.spaceId) || !posInt(value.revision) || !posInt(value.bindingRevision) || !nonNegInt(value.lastSeq)
    || !inList(BOT_TASK_BUSINESS_STATES, value.state) || !inList(BOT_TASK_RECORD_STATES, value.recordState)
    || !shortText(value.title, 512) || !id(value.contextId) || !sha256Hex(value.contextDigest) || !posInt(value.contextRevision)
    || typeof value.needsVerification !== 'boolean'
    || (value.verificationReason !== undefined && !inList(BOT_TASK_VERIFICATION_REASONS, value.verificationReason))
    || (value.summary !== undefined && !shortText(value.summary, 512))
    || typeof value.canExecute !== 'boolean' || typeof value.canReconcileStatus !== 'boolean'
    || !nonNegInt(value.updatedAt) || !nonNegInt(value.syncedAt) || !nonNegInt(value.expiresAt)) {
    return null;
  }
  return {
    taskId: value.taskId,
    originThreadId: value.originThreadId,
    spaceId: value.spaceId,
    revision: value.revision,
    bindingRevision: value.bindingRevision,
    lastSeq: value.lastSeq,
    state: value.state,
    recordState: value.recordState,
    title: value.title,
    target,
    actions,
    deniedActions,
    contextId: value.contextId,
    contextDigest: value.contextDigest,
    contextRevision: value.contextRevision,
    ...(latestCommand ? { latestCommand } : {}),
    needsVerification: value.needsVerification,
    ...(value.verificationReason !== undefined ? { verificationReason: value.verificationReason } : {}),
    ...(value.summary !== undefined ? { summary: value.summary } : {}),
    canExecute: value.canExecute,
    canReconcileStatus: value.canReconcileStatus,
    updatedAt: value.updatedAt,
    syncedAt: value.syncedAt,
    expiresAt: value.expiresAt,
  };
}

export function parseBotTaskListResponse(value: unknown): BotTaskListResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['items', 'nextCursor', 'syncedAt'])) return null;
  if (!Array.isArray(value.items) || value.items.length > 50 || !nonNegInt(value.syncedAt)
    || (value.nextCursor !== undefined && !id(value.nextCursor))) {
    return null;
  }
  const items: BotTaskView[] = [];
  const seen = new Set<string>();
  for (const raw of value.items) {
    const item = parseBotTaskView(raw);
    if (!item || seen.has(item.taskId)) return null;
    seen.add(item.taskId);
    items.push(item);
  }
  return {
    items,
    ...(value.nextCursor !== undefined ? { nextCursor: value.nextCursor } : {}),
    syncedAt: value.syncedAt,
  };
}

export function parseBotTaskGetResponse(value: unknown): BotTaskGetResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'task', 'commands', 'commandAnchors', 'pendingHints', 'files', 'fileReferences', 'syncedAt',
  ])) return null;
  const task = parseBotTaskView(value.task);
  if (!task || !Array.isArray(value.commands) || !Array.isArray(value.pendingHints) || !Array.isArray(value.files)
    || value.commands.length > 200 || value.pendingHints.length > 64 || value.files.length > 100
    || !nonNegInt(value.syncedAt)) {
    return null;
  }
  const commands: BotTaskCommandView[] = [];
  const seenCmds = new Set<string>();
  for (const raw of value.commands) {
    const cmd = parseCommandView(raw);
    if (!cmd || seenCmds.has(cmd.commandId)) return null;
    seenCmds.add(cmd.commandId);
    commands.push(cmd);
  }
  let commandAnchors: BotTaskGetResponse['commandAnchors'];
  const anchors = value.commandAnchors;
  if (anchors !== undefined) {
    if (!isPlain(anchors) || !hasOnlyKeys(anchors, ['bind', 'first', 'total'])
      || !posInt(anchors.total) || anchors.total <= 200 || commands.length !== 200) return null;
    const bind = parseCommandView(anchors.bind);
    const first = parseCommandView(anchors.first);
    if (!bind || bind.kind !== 'bind' || !bind.sessionId || bind.sessionId !== task.target.sessionId
      || bind.phase !== 'bound' || bind.needsVerification || !posInt(bind.revision)
      || bind.revision + 1 !== task.bindingRevision || !first || first.kind !== 'message'
      || JSON.stringify(task.latestCommand) !== JSON.stringify(commands.at(-1))) return null;
    // With exactly 201 commands the first message is also the start of the window.
    if (anchors.total === 201 && JSON.stringify(first) !== JSON.stringify(commands[0])) return null;
    const ids = new Set([bind.commandId]);
    const requests = new Set([bind.requestId]);
    for (const cmd of anchors.total === 201 ? commands : [first, ...commands]) {
      if (cmd.kind !== 'message' || cmd.revision !== task.bindingRevision
        || (cmd.sessionId !== undefined && cmd.sessionId !== bind.sessionId)
        || ids.has(cmd.commandId) || requests.has(cmd.requestId)) return null;
      ids.add(cmd.commandId);
      requests.add(cmd.requestId);
    }
    commandAnchors = { bind, first, total: anchors.total };
  }
  const pendingHints: BotTaskPendingHintView[] = [];
  const seenHints = new Set<string>();
  for (const raw of value.pendingHints) {
    const hint = parsePendingHintView(raw);
    if (!hint || hint.taskId !== task.taskId || seenHints.has(hint.interactionKey)) return null;
    seenHints.add(hint.interactionKey);
    pendingHints.push(hint);
  }
  const files: BotTaskFileRefView[] = [];
  const seenFiles = new Set<string>();
  for (const raw of value.files) {
    const file = parseFileRefView(raw);
    if (!file || seenFiles.has(file.snapshotId)) return null;
    seenFiles.add(file.snapshotId);
    files.push(file);
  }
  let fileReferences: BotTaskFileReferenceView[] | undefined;
  if (value.fileReferences !== undefined) {
    if (!Array.isArray(value.fileReferences) || value.fileReferences.length > 100) return null;
    fileReferences = [];
    const seenRefs = new Set<string>();
    for (const raw of value.fileReferences) {
      const reference = parseBotTaskFileReferenceView(raw);
      if (!reference || reference.destinationTaskId !== task.taskId
        || seenRefs.has(reference.referenceId)) return null;
      seenRefs.add(reference.referenceId);
      fileReferences.push(reference);
    }
  }
  return {
    task,
    commands,
    ...(commandAnchors ? { commandAnchors } : {}),
    pendingHints,
    files,
    ...(fileReferences ? { fileReferences } : {}),
    syncedAt: value.syncedAt,
  };
}

const EVENT_SOURCES = ['human', 'bot', 'dsh', 'system'] as const;

export function parseBotTaskEventItem(value: unknown): BotTaskEventItem | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'taskId', 'seq', 'kind', 'source', 'revision', 'recordedAt', 'summary',
    'commandId', 'requestId', 'phase', 'sessionId', 'turnId', 'sourceSeq',
    'contextId', 'contextRevision', 'state', 'interactionKey', 'pendingKind',
    'itemId', 'ordinal', 'queueRevision', 'queueState',
  ])) return null;
  const queue = value.kind === BOT_TASK_QUEUE_EVENT_KIND;
  if (queue
    ? !id(value.itemId) || !posInt(value.ordinal) || !posInt(value.queueRevision) || !inList(BOT_TASK_QUEUE_STATES, value.queueState)
    : value.itemId !== undefined || value.ordinal !== undefined || value.queueRevision !== undefined || value.queueState !== undefined) {
    return null;
  }
  if (!id(value.taskId) || !posInt(value.seq) || !inList(BOT_TASK_EVENT_KINDS, value.kind)
    || !inList(EVENT_SOURCES, value.source) || !posInt(value.revision) || !nonNegInt(value.recordedAt)
    || !shortText(value.summary, 512)
    || (value.commandId !== undefined && !id(value.commandId))
    || (value.requestId !== undefined && !id(value.requestId))
    || (value.phase !== undefined && !inList(BOT_TASK_COMMAND_PHASES, value.phase))
    || (value.sessionId !== undefined && !id(value.sessionId))
    || (value.turnId !== undefined && !id(value.turnId))
    || (value.sourceSeq !== undefined && !nonNegInt(value.sourceSeq))
    || (value.contextId !== undefined && !id(value.contextId))
    || (value.contextRevision !== undefined && !posInt(value.contextRevision))
    || (value.state !== undefined && !inList(BOT_TASK_BUSINESS_STATES, value.state))
    || (value.interactionKey !== undefined && !id(value.interactionKey))
    || (value.pendingKind !== undefined && value.pendingKind !== 'question' && value.pendingKind !== 'approval')) {
    return null;
  }
  return {
    taskId: value.taskId,
    seq: value.seq,
    kind: value.kind,
    source: value.source,
    revision: value.revision,
    recordedAt: value.recordedAt,
    summary: value.summary,
    ...(value.commandId !== undefined ? { commandId: value.commandId } : {}),
    ...(value.requestId !== undefined ? { requestId: value.requestId } : {}),
    ...(value.phase !== undefined ? { phase: value.phase } : {}),
    ...(value.sessionId !== undefined ? { sessionId: value.sessionId } : {}),
    ...(value.turnId !== undefined ? { turnId: value.turnId } : {}),
    ...(value.sourceSeq !== undefined ? { sourceSeq: value.sourceSeq } : {}),
    ...(value.contextId !== undefined ? { contextId: value.contextId } : {}),
    ...(value.contextRevision !== undefined ? { contextRevision: value.contextRevision } : {}),
    ...(value.state !== undefined ? { state: value.state } : {}),
    ...(value.interactionKey !== undefined ? { interactionKey: value.interactionKey } : {}),
    ...(value.pendingKind !== undefined ? { pendingKind: value.pendingKind } : {}),
    ...(queue ? {
      itemId: value.itemId as string,
      ordinal: value.ordinal as number,
      queueRevision: value.queueRevision as number,
      queueState: value.queueState as BotTaskQueueState,
    } : {}),
  };
}

export function parseBotTaskQueueItemView(value: unknown): BotTaskQueueItemView | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'taskId', 'itemId', 'ordinal', 'queueRevision', 'state', 'reason', 'messageId',
    'taskRevision', 'contextRevision', 'expiresAt', 'recordedAt', 'commandId', 'original',
  ])) return null;
  if (!id(value.taskId) || !id(value.itemId) || !posInt(value.ordinal) || !posInt(value.queueRevision)
    || !inList(BOT_TASK_QUEUE_STATES, value.state) || !id(value.messageId)
    || !posInt(value.taskRevision) || !posInt(value.contextRevision)
    || !nonNegInt(value.expiresAt) || !nonNegInt(value.recordedAt)) return null;
  const live = value.state === 'staged' || value.state === 'claimed';
  if (live ? !inList(BOT_TASK_QUEUE_REASONS, value.reason) : value.reason !== undefined) return null;
  if ((value.state === 'submitted') !== (value.commandId !== undefined)) return null;
  if (value.commandId !== undefined && !id(value.commandId)) return null;
  let original: BotTaskStatusReceipt | null | undefined;
  if (value.original !== undefined) {
    original = value.reason === 'verify-original' ? parseBotTaskStatusReceipt(value.original) : null;
    if (!original) return null;
  }
  return {
    taskId: value.taskId,
    itemId: value.itemId,
    ordinal: value.ordinal,
    queueRevision: value.queueRevision,
    state: value.state,
    ...(value.reason !== undefined ? { reason: value.reason as BotTaskQueueReason } : {}),
    messageId: value.messageId,
    taskRevision: value.taskRevision,
    contextRevision: value.contextRevision,
    expiresAt: value.expiresAt,
    recordedAt: value.recordedAt,
    ...(value.commandId !== undefined ? { commandId: value.commandId } : {}),
    ...(original ? { original } : {}),
  };
}

export function parseBotTaskQueueListResponse(value: unknown): BotTaskQueueListResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['taskId', 'items', 'syncedAt'])) return null;
  if (!id(value.taskId) || !Array.isArray(value.items) || value.items.length > BOT_TASK_QUEUE_MAX_ITEMS
    || !nonNegInt(value.syncedAt)) return null;
  const items: BotTaskQueueItemView[] = [];
  const seen = new Set<string>();
  let last = 0;
  for (const raw of value.items) {
    const item = parseBotTaskQueueItemView(raw);
    if (!item || item.taskId !== value.taskId || seen.has(item.itemId) || item.ordinal <= last) return null;
    seen.add(item.itemId);
    last = item.ordinal;
    items.push(item);
  }
  return { taskId: value.taskId, items, syncedAt: value.syncedAt };
}

export function parseBotTaskQueueItemResponse(value: unknown): BotTaskQueueItemResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['item', 'syncedAt']) || !nonNegInt(value.syncedAt)) return null;
  const item = parseBotTaskQueueItemView(value.item);
  return item ? { item, syncedAt: value.syncedAt } : null;
}

export function parseBotTaskQueueSubmitResponse(value: unknown): BotTaskQueueSubmitResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['item', 'receipt', 'syncedAt']) || !nonNegInt(value.syncedAt)) return null;
  const item = parseBotTaskQueueItemView(value.item);
  const receipt = value.receipt === undefined ? undefined : parseBotTaskStatusReceipt(value.receipt);
  if (!item || receipt === null) return null;
  return { item, ...(receipt ? { receipt } : {}), syncedAt: value.syncedAt };
}

export function parseBotTaskEventsResponse(value: unknown): BotTaskEventsResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'taskId', 'revision', 'events', 'nextSeq', 'hasMore', 'resetRequired', 'syncedAt',
  ])) return null;
  if (!id(value.taskId) || !posInt(value.revision) || !Array.isArray(value.events) || value.events.length > 50
    || !nonNegInt(value.nextSeq) || typeof value.hasMore !== 'boolean' || typeof value.resetRequired !== 'boolean'
    || !nonNegInt(value.syncedAt)) {
    return null;
  }
  const events: BotTaskEventItem[] = [];
  const seenSeq = new Set<number>();
  for (const raw of value.events) {
    const item = parseBotTaskEventItem(raw);
    if (!item || item.taskId !== value.taskId || seenSeq.has(item.seq)) return null;
    seenSeq.add(item.seq);
    events.push(item);
  }
  return {
    taskId: value.taskId,
    revision: value.revision,
    events,
    nextSeq: value.nextSeq,
    hasMore: value.hasMore,
    resetRequired: value.resetRequired,
    syncedAt: value.syncedAt,
  };
}

const EVIDENCE_SOURCES = ['human', 'bot', 'dsh', 'external'] as const;

function parseEvidenceOptions(value: unknown): BotTaskEvidenceOption[] | null {
  if (!Array.isArray(value) || value.length > 200) return null;
  const out: BotTaskEvidenceOption[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isPlain(raw) || !hasOnlyKeys(raw, ['id', 'text']) || !id(raw.id) || typeof raw.text !== 'string' || seen.has(raw.id)) {
      return null;
    }
    seen.add(raw.id);
    out.push({ id: raw.id, text: raw.text });
  }
  return out;
}

function parseEvidenceMessage(value: unknown): BotTaskEvidenceMessage | null {
  if (!isPlain(value) || !hasOnlyKeys(value, [
    'messageId', 'threadId', 'spaceId', 'sourceRevision', 'source', 'text',
    'replyTo', 'options', 'selectedIds', 'items', 'selectedItemId', 'supersedes',
    'nonAnswer', 'deniedActions', 'unavailable',
  ])) return null;
  if (!id(value.messageId) || !id(value.threadId) || !id(value.spaceId) || !nonNegInt(value.sourceRevision)
    || !inList(EVIDENCE_SOURCES, value.source) || typeof value.text !== 'string'
    || (value.replyTo !== undefined && !id(value.replyTo))
    || (value.selectedItemId !== undefined && !id(value.selectedItemId))
    || (value.supersedes !== undefined && !id(value.supersedes))
    || (value.nonAnswer !== undefined && value.nonAnswer !== 'restriction')
    || (value.unavailable !== undefined && typeof value.unavailable !== 'boolean')) {
    return null;
  }
  const options = value.options === undefined ? undefined : parseEvidenceOptions(value.options);
  if (value.options !== undefined && !options) return null;
  const items = value.items === undefined ? undefined : parseEvidenceOptions(value.items);
  if (value.items !== undefined && !items) return null;
  let selectedIds: string[] | undefined;
  if (value.selectedIds !== undefined) {
    if (!Array.isArray(value.selectedIds) || value.selectedIds.length > 200
      || !value.selectedIds.every(id) || new Set(value.selectedIds).size !== value.selectedIds.length) {
      return null;
    }
    selectedIds = [...value.selectedIds];
  }
  const deniedActions = value.deniedActions === undefined ? undefined : parseActionList(value.deniedActions);
  if (value.deniedActions !== undefined && !deniedActions) return null;
  return {
    messageId: value.messageId,
    threadId: value.threadId,
    spaceId: value.spaceId,
    sourceRevision: value.sourceRevision,
    source: value.source,
    text: value.text,
    ...(value.replyTo !== undefined ? { replyTo: value.replyTo } : {}),
    ...(options ? { options } : {}),
    ...(selectedIds ? { selectedIds } : {}),
    ...(items ? { items } : {}),
    ...(value.selectedItemId !== undefined ? { selectedItemId: value.selectedItemId } : {}),
    ...(value.supersedes !== undefined ? { supersedes: value.supersedes } : {}),
    ...(value.nonAnswer !== undefined ? { nonAnswer: value.nonAnswer } : {}),
    ...(deniedActions ? { deniedActions } : {}),
    ...(value.unavailable !== undefined ? { unavailable: value.unavailable } : {}),
  };
}

export function parseBotTaskContextReadResponse(value: unknown): BotTaskContextReadResponse | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['items', 'nextCursor', 'digest', 'revision', 'deniedActions'])) return null;
  const deniedActions = parseActionList(value.deniedActions);
  if (!deniedActions || !Array.isArray(value.items) || value.items.length > 200
    || (value.nextCursor !== undefined && !id(value.nextCursor))
    || !sha256Hex(value.digest) || !posInt(value.revision)) {
    return null;
  }
  const items: BotTaskEvidenceMessage[] = [];
  const seen = new Set<string>();
  for (const raw of value.items) {
    const item = parseEvidenceMessage(raw);
    if (!item || seen.has(item.messageId)) return null;
    seen.add(item.messageId);
    items.push(item);
  }
  return {
    items,
    ...(value.nextCursor !== undefined ? { nextCursor: value.nextCursor } : {}),
    digest: value.digest,
    revision: value.revision,
    deniedActions,
  };
}

export function parseBotTaskStatusReceipt(value: unknown): BotTaskStatusReceipt | null {
  if (!isPlain(value) || !hasOnlyKeys(value, ['requestId', 'phase', 'sessionId', 'turnId', 'sourceSeq', 'refusal', 'bindRefusal'])) return null;
  if (!id(value.requestId) || !inList(BOT_TASK_COMMAND_PHASES, value.phase)) return null;
  if (value.refusal !== undefined && (value.phase !== 'cancelled' || value.turnId !== undefined
    || (value.refusal !== 'busy' && value.refusal !== 'unverified') || !nonNegInt(value.sourceSeq) || value.sourceSeq === 0)) return null;
  const bindRefusal = value.bindRefusal === undefined ? null : parseBindRefusalValue(value.bindRefusal);
  if (value.bindRefusal !== undefined && (!bindRefusal || value.phase !== 'unknown' || value.refusal !== undefined)) return null;
  if (value.phase === 'unknown') {
    if (value.sessionId !== undefined || value.turnId !== undefined || value.sourceSeq !== undefined) return null;
    return { requestId: value.requestId, phase: 'unknown', ...(bindRefusal ? { bindRefusal } : {}) };
  }
  if (value.phase === 'bound') {
    if (!id(value.sessionId) || value.turnId !== undefined || value.sourceSeq !== undefined) return null;
    return { requestId: value.requestId, phase: 'bound', sessionId: value.sessionId };
  }
  if (!id(value.sessionId)
    || (value.turnId !== undefined && !id(value.turnId))
    || (value.sourceSeq !== undefined && !nonNegInt(value.sourceSeq))) {
    return null;
  }
  if ((value.phase === 'running' || value.phase === 'completed' || value.phase === 'failed')
    && (value.turnId === undefined || value.sourceSeq === undefined)) {
    return null;
  }
  if (value.phase === 'cancelled' && value.sourceSeq === undefined) {
    return null;
  }
  return {
    requestId: value.requestId,
    phase: value.phase,
    ...(value.refusal !== undefined ? { refusal: value.refusal } : {}),
    sessionId: value.sessionId,
    ...(value.turnId !== undefined ? { turnId: value.turnId } : {}),
    ...(value.sourceSeq !== undefined ? { sourceSeq: value.sourceSeq } : {}),
  };
}

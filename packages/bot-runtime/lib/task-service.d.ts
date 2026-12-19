import { TaskQueue, type QueueResult, type QueueSources, type TaskQueueRequest } from './task-queue.ts';
export { parseTaskQueueRequest, type TaskQueueRequest } from './task-queue.ts';
import type { DatabaseSync } from "node:sqlite";
import { type BotTaskQueueItemResponse, type BotTaskQueueItemView, type BotTaskQueueListResponse, type BotTaskQueueState, type BotTaskQueueSubmitResponse, type BotTaskBusinessState, type BotTaskCommandPhase, type BotTaskCommandView, type BotTaskContextReadResponse, type BotTaskEventKind, type BotTaskEventsResponse, type BotTaskFileRefView, type BotTaskGetResponse, type BotTaskListResponse, type BotTaskPendingHintView } from "@dsh-mobile/protocol";
import { type BindChannel, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import { type TaskStatusRef, type TaskResult } from './task-command.ts';
import { type TaskAction, type TaskCandidate, type TaskMessage, type TaskScope, type TaskSources } from "./task-context.ts";
export type { TaskAction, TaskCandidate, TaskFilter, TaskMessage, TaskScope, TaskSources } from "./task-context.ts";
export interface TaskViewHostInfo {
    readonly hostName?: string;
    readonly grantEpoch: number;
    readonly switchRevision?: number;
    readonly online?: boolean;
}
export interface TaskViewContext {
    readonly taskAnchors?: boolean;
    readonly tasksViewSupported: boolean;
    readonly canExecute: boolean;
    readonly resolveHost: (hostId: string) => TaskViewHostInfo | null;
    readonly taskInteractionsSupported?: boolean;
    readonly readPendingHints?: (target: {
        readonly taskId: string;
        readonly hostId: string;
        readonly sessionId: string;
        readonly bindingRevision: number;
    }) => Promise<readonly BotTaskPendingHintView[] | null>;
    /** P4-D: node-held snapshot views of this task (bounded); present only with the `taskFiles` marker. */
    readonly readFiles?: (taskId: string) => readonly BotTaskFileRefView[];
    /** P5 queue: session negotiated `bot/v1/task-queue` and the `taskQueue` marker. Without it queue events are stripped. */
    readonly taskQueueSupported?: boolean;
    readonly taskRefusalSupported?: boolean;
    /** Negotiated `bot/v1/task-bind-refusal`: project verified pre-create bind refusals; old Apps get the unknown fallback. */
    readonly bindRefusalSupported?: boolean;
}
/** Coordinates a task-file operation may use. Never exposed on the App wire. */
export interface TaskFileTarget {
    readonly taskId: string;
    readonly hostId: string;
    readonly sessionId?: string;
    readonly bindingRevision: number;
    readonly grantEpoch: number;
    readonly switchRevision: number;
    /** Has a bound host session and is not detached or denied. */
    readonly bound: boolean;
}
export type TaskEventDraft = {
    readonly kind: BotTaskEventKind;
    readonly source: "human" | "bot" | "dsh" | "system";
    readonly summary: string;
    readonly revision?: number;
    readonly recordedAt?: number;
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
    readonly pendingKind?: "question" | "approval";
    readonly itemId?: string;
    readonly ordinal?: number;
    readonly queueRevision?: number;
    readonly queueState?: BotTaskQueueState;
};
export interface TaskAuthority {
    taskId: string;
    grantId: string;
    target: TaskCandidate;
    actions: TaskAction[];
    contextId: string;
    contextDigest: string;
    messages: TaskMessage[];
    bindingRevision: number;
    expiresAt: number;
}
export interface ManagedCommandObservation {
    scope: TaskScope;
    sourceMessageId: string;
    sourceMessageIds: string[];
    taskId: string;
    commandId: string;
    requestId: string;
    hostId: string;
    sessionId: string;
    grantEpoch: number;
    switchRevision: number;
    turnId?: string;
    sourceSeq?: number;
    phase: 'recorded' | 'accepted' | 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
}
/** No dispatch or lease acquisition. Source callbacks are supplied by the authenticated caller on every invocation. */
export declare class TaskService {
    onObservation?: (event: ManagedCommandObservation) => void;
    private readonly db;
    private readonly journal;
    readonly queue: TaskQueue;
    private readonly snapshots;
    private readonly now;
    private readonly maxEventsPerTask;
    constructor(options: {
        db: DatabaseSync;
        now?: () => number;
        maxEventsPerTask?: number;
    });
    private taskBaseUpdatedAt;
    private synthesizeBaselineEvent;
    private appendEvent;
    private readTaskEventWindow;
    private readTaskEventMeta;
    private isBindingProofValid;
    private readReceiptSafe;
    private hasUncorroboratedCommand;
    private commandHead;
    private commandAnchors;
    private projectCommandView;
    private readProjectedPendingHints;
    private isTaskPendingSyncable;
    /**
     * Atomically reconcile zero-content pending interaction hints for a bound task session.
     * Enforces exact taskId/sessionId binding, zero extra fields, monotonic non-reusable
     * interactionKeys, idempotent pending_opened/pending_closed events, and a 64-hint cap.
     */
    syncPendingHints(input: TaskScope, id: string, hints: readonly BotTaskPendingHintView[], sources?: Pick<TaskSources, "assertAccess">): BotTaskPendingHintView[];
    /**
     * P4-D: resolve the owned task and its current host authorization for `bot/task/file/*`.
     * Throws `permission/denied` when the task is not this scope's or its host grant/switch changed.
     * Never dials a host; snapshots of an expired task stay readable.
     */
    fileTarget(input: TaskScope, id: string, resolveHost: (hostId: string) => TaskViewHostInfo | null): TaskFileTarget;
    /**
     * P5 single-writer event idempotency seam.
     * Atomically deduplicates a source-keyed event against `task_records(owner, 'eventSource', ...)`
     * before appending to `task_events`, so pruned old facts never resurrect on replay while
     * keeping the `task_events(owner, task_id, seq, kind, data)` schema unchanged.
     *
     * The `eventSource` dedupe rows are kept on purpose after their events are pruned from
     * `task_events`: deleting them would let a replayed source fact append again. They are only
     * removed together with the task record itself; this runtime has no task-retirement path yet,
     * so today they live as long as the task record.
     *
     * The optional `sources` argument only adds an access fence. Omitting it skips every access
     * check, so callers outside the internal single-writer seam must always pass it.
     */
    appendDedupedEvent(input: TaskScope, id: string, sourceKey: string, draft: TaskEventDraft, sources?: Pick<TaskSources, "assertAccess">): {
        appended: boolean;
        seq: number | null;
    };
    private appendDeduped;
    private queueEventDraft;
    /**
     * Second phase of a queue write: map each committed fact revision to exactly one `queue_item_updated` event,
     * keyed by the fact `sourceKey` through the `eventSource` dedupe rows. A durable per-task watermark (fact rowid
     * plus that fact's sourceKey) bounds the work; legacy facts written before the integration are back-filled the
     * same way. When the fact at the mark is gone or different (queue tables recreated, VACUUM renumbering), the
     * scan restarts from 0 and the dedupe rows keep it exactly-once. At most {@link QUEUE_PROJECTION_PASSES} batches,
     * each in its own transaction, never nested; refused without current access. Returns the number of facts scanned.
     */
    projectQueue(owner: string, id: string, sources: Pick<TaskSources, "assertAccess">): number;
    private projectQueueForRead;
    /**
     * Message already part of any task context, or the head of another live queue item.
     * Callers only ask after their own `readMessage` returned this exact message (account, thread and space
     * verified), so the answer only concerns the caller's own message. The scan is deliberately not limited to the
     * caller's owner digest: device, account, node and grant epochs change that digest for the same person, and the
     * same message must stay used across those changes. The only outcome is a generic refusal.
     */
    private queueReserved;
    /** A stop request only holds while its own turn has not reached a terminal receipt. */
    private stopActive;
    private projectTaskDetail;
    private bindingVerified;
    private observeCommand;
    private project;
    private atomic;
    private get;
    private load;
    private save;
    private current;
    private restrictions;
    private checkRestrictionSource;
    private saveRestrictions;
    private checkSnapshot;
    private checkGrantSnapshot;
    checkCurrentGrant(scope: TaskScope, grant: TaskAuthority, command: TaskCommand): string | undefined;
    private bindResult;
    duringFirstCall(scope: TaskScope, grant: TaskAuthority, command: TaskCommand, token: string, run: () => Promise<TaskReceipt | null>, channel?: () => BindChannel | undefined): Promise<TaskResult>;
    duringStatusCheck(scope: TaskScope, command: TaskCommand, token: string, run: () => Promise<boolean | undefined>): Promise<void>;
    private finishCheck;
    private acceptedCount;
    private authority;
    private history;
    private failedOnSession;
    private verifiedPrefix;
    private bindingVersion;
    private claim;
    private directory;
    private refreshTask;
    private refresh;
    private evidence;
    private paginate;
    handle(input: TaskScope, method: string, args: unknown, sources: TaskSources, viewCtx?: TaskViewContext): Promise<Record<string, unknown> | BotTaskListResponse | BotTaskGetResponse | BotTaskEventsResponse | BotTaskContextReadResponse>;
    /**
     * Shared guard of `bot/task/queue/*`. Same host check as `bot/task/get` for writes, review and submit;
     * `list` and `withdraw` also serve tasks that are no longer authorized (reported as `revoked`).
     */
    queueAccess(input: TaskScope, method: TaskQueueRequest["method"], id: string, viewCtx: TaskViewContext): {
        owner: string;
        revoked: boolean;
        taskRevision: number;
        hostOnline: boolean | undefined;
    };
    /** Wire projection of one queue head. Never message text, target or authorization snapshot. */
    queueItemView(result: QueueResult): BotTaskQueueItemView;
    queueItemResponse(result: QueueResult): BotTaskQueueItemResponse;
    queueSubmitResponse(result: QueueResult, receipt?: TaskReceipt): BotTaskQueueSubmitResponse;
    /** Node-local queue RPCs: `list`, `stage`, `edit`, `withdraw` and the offline `review`. Never dial or send. */
    queueRpc(input: TaskScope, method: string, args: unknown, sources: QueueSources, viewCtx: TaskViewContext): Promise<BotTaskQueueItemResponse | BotTaskQueueListResponse>;
    /** Message command id of the task's current context (the only command `TaskCommands.send` may touch). */
    currentMessageCommandId(input: TaskScope, id: string): string;
    /** Settled submit responses by operation id. Replays return them verbatim without new facts or events. */
    queueSubmitted(input: TaskScope, operationId: string): {
        hash: string;
        response: BotTaskQueueSubmitResponse;
    } | undefined;
    saveQueueSubmitted(input: TaskScope, operationId: string, hash: string, response: BotTaskQueueSubmitResponse, sources: Pick<TaskSources, "assertAccess">): BotTaskQueueSubmitResponse;
    /**
     * Consume exactly one claim with one context append. The `submitted` fact (carrying the new message
     * command id) and the append commit together; nothing is sent here.
     */
    consumeQueued(input: TaskScope, id: string, itemId: string, revision: number, sources: QueueSources): Promise<QueueResult>;
    private applyAppend;
    private queueSnapshot;
    private verifyTask;
    readCommand(input: TaskScope, ref: TaskStatusRef, sources: TaskSources, viewCtx: TaskViewContext): Promise<{
        taskId: string;
        command: BotTaskCommandView;
    }>;
    private withStatus;
    statusCommand(input: TaskScope, ref: TaskStatusRef, sources: TaskSources): Promise<{
        command: TaskCommand;
        receipt: TaskReceipt;
        check: () => void;
        grantEpoch: number;
        token: string | undefined;
    }>;
    recordStatus(input: TaskScope, ref: TaskStatusRef, sources: TaskSources, token: string, reply: TaskReceipt, channel?: BindChannel): Promise<{
        receipt: TaskReceipt;
        verifySnapshot: () => void;
    } | undefined>;
    authorized(input: TaskScope, id: string, sources: TaskSources): Promise<TaskAuthority>;
    /** Persist the host's creation receipt before attempting any further discovery or submission. */
    recordBinding(input: TaskScope, authority: TaskAuthority, sessionId: string, sources: TaskSources): Promise<TaskAuthority>;
}

import type { DatabaseSync } from 'node:sqlite';
import type { TaskCommand, TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import { z } from 'zod';
import { type TaskCandidate, type TaskMessage, type TaskScope, type TaskSources } from './task-context.ts';
export interface QueueSources extends TaskSources {
    matchesLocal(messages: readonly TaskMessage[], target: Readonly<TaskCandidate>): boolean;
}
declare const request: z.ZodDiscriminatedUnion<[z.ZodObject<{
    action: z.ZodLiteral<"stage">;
    taskId: z.ZodString;
    operationId: z.ZodString;
    taskRevision: z.ZodNumber;
    messageId: z.ZodString;
    expiresAt: z.ZodNumber;
}, z.core.$strict>, z.ZodObject<{
    messageId: z.ZodString;
    expectedRevision: z.ZodNumber;
    operationId: z.ZodString;
    taskId: z.ZodString;
    itemId: z.ZodString;
    action: z.ZodLiteral<"edit">;
}, z.core.$strict>, z.ZodObject<{
    expectedRevision: z.ZodNumber;
    operationId: z.ZodString;
    taskId: z.ZodString;
    itemId: z.ZodString;
    action: z.ZodLiteral<"withdraw">;
}, z.core.$strict>, z.ZodObject<{
    expectedRevision: z.ZodNumber;
    operationId: z.ZodOptional<z.ZodString>;
    taskId: z.ZodString;
    itemId: z.ZodString;
    action: z.ZodLiteral<"claim">;
}, z.core.$strict>, z.ZodObject<{
    taskId: z.ZodString;
    itemId: z.ZodString;
    action: z.ZodLiteral<"get">;
}, z.core.$strict>, z.ZodObject<{
    taskId: z.ZodString;
    itemId: z.ZodString;
    action: z.ZodLiteral<"review">;
}, z.core.$strict>], "action">;
type Request = z.infer<typeof request>;
declare const queueRequest: z.ZodDiscriminatedUnion<[z.ZodObject<{
    method: z.ZodLiteral<"bot/task/queue/list">;
    taskId: z.ZodString;
}, z.core.$strict>, z.ZodObject<{
    method: z.ZodLiteral<"bot/task/queue/stage">;
    operationId: z.ZodString;
    taskId: z.ZodString;
    expectedRevision: z.ZodNumber;
    messageId: z.ZodString;
    expiresAt: z.ZodNumber;
}, z.core.$strict>, z.ZodObject<{
    method: z.ZodLiteral<"bot/task/queue/edit">;
    operationId: z.ZodString;
    taskId: z.ZodString;
    itemId: z.ZodString;
    expectedRevision: z.ZodNumber;
    messageId: z.ZodString;
}, z.core.$strict>, z.ZodObject<{
    method: z.ZodLiteral<"bot/task/queue/withdraw">;
    operationId: z.ZodString;
    taskId: z.ZodString;
    itemId: z.ZodString;
    expectedRevision: z.ZodNumber;
}, z.core.$strict>, z.ZodObject<{
    method: z.ZodLiteral<"bot/task/queue/review">;
    taskId: z.ZodString;
    itemId: z.ZodString;
}, z.core.$strict>, z.ZodObject<{
    method: z.ZodLiteral<"bot/task/queue/submit">;
    operationId: z.ZodString;
    taskId: z.ZodString;
    itemId: z.ZodString;
    expectedRevision: z.ZodNumber;
}, z.core.$strict>], "method">;
export type TaskQueueRequest = z.infer<typeof queueRequest>;
export declare function parseTaskQueueRequest(method: string, args: unknown): TaskQueueRequest;
export type QueueAnchor = {
    taskRevision: number;
    bindingRevision: number;
    contextId: string;
    contextRevision: number;
    contextDigest: string;
    targetDigest: string;
    expiresAt: number;
    command: TaskCommand;
};
type Anchor = QueueAnchor;
export type QueueItemState = 'staged' | 'withdrawn' | 'expired' | 'claimed' | 'submitted';
export type QueueItem = {
    taskId: string;
    itemId: string;
    ordinal: number;
    queueRevision: number;
    anchor: Anchor;
    originalRequestId?: string;
    messageId: string;
    contentDigest: string;
    expiresAt: number;
    recordedAt: number;
    state: QueueItemState;
    /** Only on `submitted`: the message command created by the consuming context append. */
    commandId?: string;
};
type Item = QueueItem;
export type QueueFact = ReturnType<TaskQueue['fact']>;
/** Internal reason. Non-live items report their state. */
export type QueueReason = 'await-host' | 'confirm' | 'earlier-item' | 'host-busy' | 'context-changed' | 'verify-original' | 'stop-undelivered' | 'revoked' | Exclude<QueueItemState, 'staged' | 'claimed'>;
export type QueueResult = QueueFact & {
    reason: QueueReason;
    syncedAt: number;
    original?: TaskReceipt;
};
export interface QueueHooks {
    /** Two-phase projection of committed facts. Runs after (never inside) the queue transaction. */
    project?(owner: string, taskId: string, sources: Pick<TaskSources, 'assertAccess'>): void;
    /** True when the message is already part of any task context or another live queue item. */
    reserved?(messageId: string, itemId: string): boolean;
    /** True while the stopped turn is still the latest non-terminal progress of this task. */
    stopActive?(owner: string, taskId: string, turnId: string): boolean;
}
/** Immutable revisions double as replayable queue facts. No task event cursor or host receipt copy. */
export declare class TaskQueue {
    private readonly db;
    private readonly now;
    private readonly snapshot;
    private readonly hooks;
    private consuming;
    constructor(db: DatabaseSync, now: () => number, snapshot: TaskQueue['snapshot'], hooks?: QueueHooks);
    freeze(): void;
    private frozen;
    expireDue(): void;
    /** A stop applies to its own turn only, while that turn has not reached a terminal receipt. */
    stopped(owner: string, id: string): boolean;
    private heads;
    /** Only the claim being consumed by the current transaction may pass. */
    assertNoClaim(owner: string, id: string): void;
    private atomic;
    private project;
    pause(scope: TaskScope, id: string, turn: string, sources: QueueSources): Promise<{
        readonly taskId: string;
        readonly turnId: string;
        readonly state: "stop-undelivered";
    }>;
    private decode;
    private latest;
    /** Current head revision of one item, verified against its checksum. */
    head(owner: string, id: string, itemId: string): QueueItem;
    /** View of a settled (non-live) head without any authorization snapshot. */
    settled(owner: string, id: string, itemId: string): QueueResult;
    /** The fact written under an operation id, if any. */
    operation(owner: string, operationId: string): {
        itemId: string;
        revision: number;
        hash: string;
    } | undefined;
    private save;
    private expire;
    fact(owner: string, item: Item): {
        commandId?: string | undefined;
        taskId: string;
        itemId: string;
        ordinal: number;
        queueRevision: number;
        recordedAt: number;
        state: QueueItemState;
        expiresAt: number;
        taskRevision: number;
        bindingRevision: number;
        contextId: string;
        contextRevision: number;
        messageId: string;
        sourceKey: string;
        originalCommandId: string;
        mode: "notify";
    };
    /** Committed facts of one task after a durable rowid watermark, in commit order. Checksums are verified. */
    pendingFacts(owner: string, id: string, after: number, limit: number): {
        rowid: number;
        fact: {
            commandId?: string | undefined;
            taskId: string;
            itemId: string;
            ordinal: number;
            queueRevision: number;
            recordedAt: number;
            state: QueueItemState;
            expiresAt: number;
            taskRevision: number;
            bindingRevision: number;
            contextId: string;
            contextRevision: number;
            messageId: string;
            sourceKey: string;
            originalCommandId: string;
            mode: "notify";
        };
    }[];
    /** sourceKey of the task's fact stored at `rowid`, if that row still exists and belongs to the task. */
    factKeyAt(owner: string, id: string, rowid: number): string | undefined;
    /** Highest fact rowid of one task (0 when none). Cheap pre-check before opening a projection transaction. */
    lastFact(owner: string, id: string): number;
    facts(input: TaskScope, id: string, sources: QueueSources): Promise<{
        commandId?: string | undefined;
        taskId: string;
        itemId: string;
        ordinal: number;
        queueRevision: number;
        recordedAt: number;
        state: QueueItemState;
        expiresAt: number;
        taskRevision: number;
        bindingRevision: number;
        contextId: string;
        contextRevision: number;
        messageId: string;
        sourceKey: string;
        originalCommandId: string;
        mode: "notify";
    }[]>;
    private reasonFor;
    /**
     * Heads in ordinal order, at most {@link BOT_TASK_QUEUE_MAX_ITEMS}. Works offline and for tasks that are no
     * longer authorized (`revoked`). Expiry is settled lazily in the same transaction.
     */
    list(input: TaskScope, id: string, sources: QueueSources, revoked: boolean): Promise<QueueResult[]>;
    handle(input: TaskScope, args: Request, sources: QueueSources, mode?: {
        revoked?: boolean;
    }): Promise<QueueResult>;
    private handleRevoked;
    /**
     * Consume exactly one claim. `apply` runs inside this transaction (the task context append) and returns
     * the new message command id; the `submitted` fact is written in the same commit.
     */
    consume(owner: string, id: string, itemId: string, revision: number, anchor: Anchor, sources: Pick<TaskSources, 'assertAccess'>, apply: (item: QueueItem) => string): QueueResult;
}
export {};

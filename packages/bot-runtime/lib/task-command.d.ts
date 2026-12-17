import { TaskJournal, type BindChannel, type BindProof, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import type { BotTaskQueueItemResponse, BotTaskQueueSubmitResponse } from '@dsh-mobile/protocol';
import type { TaskAuthority, TaskScope, TaskService, TaskSources, TaskViewContext } from './task-service.ts';
import { type QueueSources } from './task-queue.ts';
export type TaskStatusRef = Pick<TaskCommand, 'taskId' | 'commandId'> & Pick<TaskReceipt, 'requestId'>;
export type TaskResult = TaskReceipt & {
    readonly bindRefusal?: BindProof;
};
type ReportChannel = (channel: BindChannel) => void;
type Channel = {
    /** A pre-negotiated channel (synthetic injection). Real sockets use the invocation-local callback. */
    readonly bindChannel?: BindChannel;
    /** This client negotiates `task.bindRefusal/v1` on the connection it opens for this call. */
    readonly bindRefusal?: boolean;
};
export type TaskLookup = Channel & ((command: Readonly<TaskCommand>, requestId: string, expectedEpoch?: number, report?: ReportChannel) => Promise<TaskReceipt | BindProof | null>);
export type TaskCall = Channel & ((command: TaskCommand, payload: unknown, statusOnly: boolean, report?: ReportChannel) => Promise<TaskReceipt | BindProof | null>);
export declare function encodeTaskCommand(scope: TaskScope, grant: TaskAuthority, kind: TaskCommand['kind']): {
    command: TaskCommand;
    payload: {
        messages?: {
            messageId: string;
            threadId: string;
            spaceId: string;
            sourceRevision: number;
            source: "bot" | "human" | "dsh" | "external";
            text: string;
            replyTo?: string | undefined;
            options?: {
                id: string;
                text: string;
            }[] | undefined;
            selectedIds?: string[] | undefined;
            items?: {
                id: string;
                text: string;
            }[] | undefined;
            selectedItemId?: string | undefined;
            supersedes?: string | undefined;
            nonAnswer?: "restriction" | undefined;
            deniedActions?: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[] | undefined;
            unavailable?: boolean | undefined;
        }[] | undefined;
        scope: {
            platformId: string;
            nodeId: string;
            accountId: string;
            botId: string;
            spaceId: string;
            threadId: string;
            deviceEpoch: number;
            deviceId: string;
            accountEpoch: number;
            nodeEpoch: number;
            botGrantEpoch: number;
        };
        grantId: string;
        actions: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[];
        contextId: string;
        contextDigest: string;
        expiresAt: number;
        target: {
            hostId: string;
            projectId: string;
            versionFamily: string;
            workspaceId: string;
            title: string;
            registered: boolean;
            archived: boolean;
            online: boolean;
            environmentRevision: number;
            catalogRevision: number;
            grantEpoch: number;
            policyRevision: number;
            switchRevision: number;
            enforceableActions: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[];
            skillIds: string[];
            connectorRevisions: Record<string, number>;
            sessionId?: string | undefined;
            skillDigest?: string | undefined;
            running?: boolean | undefined;
            updatedAt?: number | undefined;
            expiresAt?: number | undefined;
        };
    };
};
export declare function preflightMessage(scope: TaskScope, grant: TaskAuthority): void;
/** No background delivery or retries. Re-entering a recorded command can only request status. */
export declare class TaskCommands {
    private readonly journal;
    private readonly tasks;
    constructor(journal: TaskJournal, tasks: TaskService);
    /** Explicit reconnect check. Only a journal-backed predecessor can trigger a lookup. */
    reviewQueued(scope: TaskScope, item: {
        taskId: string;
        itemId: string;
    }, sources: QueueSources, lookup: TaskLookup): Promise<import("./task-queue.ts").QueueResult>;
    /**
     * `bot/task/queue/review`: reconnect check of one item. With a status-only lookup the predecessor is
     * reconciled first; without one (or for settled, stale or revoked items) the check stays node-local. Never sends.
     */
    reviewQueuedRpc(scope: TaskScope, args: unknown, sources: QueueSources, viewCtx: TaskViewContext, lookup?: TaskLookup): Promise<BotTaskQueueItemResponse>;
    /**
     * `bot/task/queue/submit`: review → require `confirm` → claim at `expectedRevision` → one atomic context
     * append consuming exactly that claim → the P3 send path. Resumable from a landed claim or consumed item;
     * a settled response is replayed verbatim for the same operation id.
     */
    submitQueued(scope: TaskScope, args: unknown, sources: QueueSources, viewCtx: TaskViewContext, lookup: TaskLookup, call: TaskCall): Promise<BotTaskQueueSubmitResponse>;
    /** Reconcile exactly one existing intent. Never adopt a binding or submit its first message. */
    status(scope: TaskScope, ref: TaskStatusRef, sources: TaskSources, lookup: TaskLookup): Promise<TaskResult>;
    send(scope: TaskScope, taskId: string, sources: TaskSources, call: TaskCall): Promise<TaskReceipt>;
    private command;
}
export {};

import type { DatabaseSync } from "node:sqlite";
import { type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import { type TaskStatusRef } from './task-command.ts';
import { type TaskAction, type TaskCandidate, type TaskMessage, type TaskScope, type TaskSources } from "./task-context.ts";
export type { TaskAction, TaskCandidate, TaskFilter, TaskMessage, TaskScope, TaskSources } from "./task-context.ts";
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
/** No dispatch or lease acquisition. Source callbacks are supplied by the authenticated caller on every invocation. */
export declare class TaskService {
    private readonly db;
    private readonly journal;
    private readonly snapshots;
    private readonly now;
    constructor(options: {
        db: DatabaseSync;
        now?: () => number;
    });
    private bindingVerified;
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
    duringFirstCall(scope: TaskScope, grant: TaskAuthority, command: TaskCommand, token: string, run: () => Promise<TaskReceipt | null>): Promise<TaskReceipt>;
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
    handle(input: TaskScope, method: string, args: unknown, sources: TaskSources): Promise<Record<string, unknown>>;
    private verifyTask;
    private withStatus;
    statusCommand(input: TaskScope, ref: TaskStatusRef, sources: TaskSources): Promise<{
        command: TaskCommand;
        receipt: TaskReceipt;
        check: () => void;
        token: string | undefined;
    }>;
    recordStatus(input: TaskScope, ref: TaskStatusRef, sources: TaskSources, token: string, reply: TaskReceipt): Promise<TaskReceipt | undefined>;
    authorized(input: TaskScope, id: string, sources: TaskSources): Promise<TaskAuthority>;
    /** Persist the host's creation receipt before attempting any further discovery or submission. */
    recordBinding(input: TaskScope, authority: TaskAuthority, sessionId: string, sources: TaskSources): Promise<TaskAuthority>;
}

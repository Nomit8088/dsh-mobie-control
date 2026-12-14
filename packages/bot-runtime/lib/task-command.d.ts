import { TaskJournal, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import type { TaskAuthority, TaskScope, TaskService, TaskSources } from './task-service.ts';
export type TaskStatusRef = Pick<TaskCommand, 'taskId' | 'commandId'> & Pick<TaskReceipt, 'requestId'>;
export type TaskLookup = (command: Readonly<TaskCommand>, requestId: string) => Promise<TaskReceipt | null>;
export type TaskCall = (command: TaskCommand, payload: unknown, statusOnly: boolean) => Promise<TaskReceipt | null>;
export declare function encodeTaskCommand(scope: TaskScope, grant: TaskAuthority, kind: TaskCommand['kind']): {
    command: TaskCommand;
    payload: {
        messages?: {
            messageId: string;
            threadId: string;
            spaceId: string;
            sourceRevision: number;
            source: "human" | "bot" | "dsh" | "external";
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
    /** Reconcile exactly one existing intent. Never adopt a binding or submit its first message. */
    status(scope: TaskScope, ref: TaskStatusRef, sources: TaskSources, lookup: TaskLookup): Promise<TaskReceipt>;
    send(scope: TaskScope, taskId: string, sources: TaskSources, call: TaskCall): Promise<TaskReceipt>;
    private command;
}

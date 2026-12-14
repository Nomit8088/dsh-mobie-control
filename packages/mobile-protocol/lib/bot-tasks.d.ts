export declare const BOT_CAP_TASKS: "bot/v1/tasks";
export declare const BOT_CAP_TASKS_EXECUTE: "bot/v1/tasks-execute";
declare const fields: {
    readonly 'bot/task/resolve': readonly ["messageIds", "hostId", "projectId", "versionFamily", "workspaceId", "sessionId", "taskId", "cursor", "limit"];
    readonly 'bot/task/context/build': readonly ["operationId", "routeId", "messageIds"];
    readonly 'bot/task/context/read': readonly ["contextId", "cursor", "limit"];
    readonly 'bot/task/context/revise': readonly ["operationId", "contextId", "expectedRevision", "messageIds"];
    readonly 'bot/task/prepare': readonly ["operationId", "routeId", "contextId", "actions"];
    readonly 'bot/task/confirm': readonly ["operationId", "taskId", "previewId", "digest", "decision"];
    readonly 'bot/task/message': readonly ["operationId", "taskId", "expectedRevision", "messageIds", "actions"];
    readonly 'bot/task/detach': readonly ["operationId", "taskId", "expectedRevision"];
    readonly 'bot/task/send': readonly ["taskId"];
    readonly 'bot/task/status': readonly ["taskId", "commandId", "requestId"];
};
export type TaskRpcMethod = keyof typeof fields;
export declare const TASK_RPC_METHODS: TaskRpcMethod[];
export declare const TASK_EXECUTE_RPC_METHODS: readonly ["bot/task/send", "bot/task/status"];
export type TaskExecuteRpcMethod = (typeof TASK_EXECUTE_RPC_METHODS)[number];
export interface TaskRpcArgs {
    threadId: string;
    [key: string]: unknown;
}
export type TaskRpcArgsMap = Record<TaskRpcMethod, TaskRpcArgs>;
export declare function isTaskRpcMethod(method: string): method is TaskRpcMethod;
export declare function isTaskExecuteRpcMethod(method: string): method is TaskExecuteRpcMethod;
export declare function checkTaskArgs(method: TaskRpcMethod, args: Record<string, unknown>): boolean;
export {};

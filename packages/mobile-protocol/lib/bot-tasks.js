export const BOT_CAP_TASKS = 'bot/v1/tasks';
export const BOT_CAP_TASKS_EXECUTE = 'bot/v1/tasks-execute';
const fields = {
    'bot/task/resolve': ['messageIds', 'hostId', 'projectId', 'versionFamily', 'workspaceId', 'sessionId', 'taskId', 'cursor', 'limit'],
    'bot/task/context/build': ['operationId', 'routeId', 'messageIds'],
    'bot/task/context/read': ['contextId', 'cursor', 'limit'],
    'bot/task/context/revise': ['operationId', 'contextId', 'expectedRevision', 'messageIds'],
    'bot/task/prepare': ['operationId', 'routeId', 'contextId', 'actions'],
    'bot/task/confirm': ['operationId', 'taskId', 'previewId', 'digest', 'decision'],
    'bot/task/message': ['operationId', 'taskId', 'expectedRevision', 'messageIds', 'actions'],
    'bot/task/detach': ['operationId', 'taskId', 'expectedRevision'],
    'bot/task/send': ['taskId'],
    'bot/task/status': ['taskId', 'commandId', 'requestId'],
};
export const TASK_RPC_METHODS = Object.keys(fields);
export const TASK_EXECUTE_RPC_METHODS = ['bot/task/send', 'bot/task/status'];
export function isTaskRpcMethod(method) { return Object.hasOwn(fields, method); }
export function isTaskExecuteRpcMethod(method) {
    return method === 'bot/task/send' || method === 'bot/task/status';
}
const id = (value) => typeof value === 'string' && /^[\w.:@+-]{1,256}$/.test(value);
export function checkTaskArgs(method, args) {
    const keys = fields[method];
    return id(args.threadId) && !String(args.threadId).startsWith('group:') && Object.keys(args).every(k => k === 'threadId' || keys.includes(k)) && keys.every(k => {
        const v = args[k];
        if (v === undefined)
            return (method === 'bot/task/message' && k === 'actions') || k === 'cursor' || k === 'limit' || (method === 'bot/task/resolve' && k !== 'messageIds');
        if (k === 'cursor')
            return id(v);
        if (k === 'decision')
            return v === 'allow' || v === 'deny';
        if (k === 'digest')
            return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
        if (k === 'expectedRevision' || k === 'limit')
            return typeof v === 'number' && Number.isSafeInteger(v)
                && (k === 'limit' ? v >= 1 && v <= 50 : v >= 1);
        if (k === 'actions' || k === 'messageIds')
            return Array.isArray(v) && v.length > 0 && v.length <= 200
                && new Set(v).size === v.length && v.every(x => k === 'actions' ? ['discuss', 'inspect', 'test', 'writeCode', 'publishMR'].includes(x) : id(x));
        return id(v);
    });
}

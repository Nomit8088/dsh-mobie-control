import { type BotTaskPendingHintView } from '@dsh-mobile/protocol';
import { type BindChannel } from '@dsh-mobile/protocol/task-journal';
import { type DshTaskRequest } from './dsh-task-client.ts';
import type { TaskCall, TaskLookup } from './task-command.ts';
import type { TaskExportReader } from './task-files.ts';
import type { TaskScope } from './task-service.ts';
type TaskTrackOperation = <T>(authorize: () => void, parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>) => Promise<T>;
type TaskCallOptions = Pick<DshTaskRequest, 'sync' | 'nodeKeyPair' | 'dial' | 'authorize' | 'signal' | 'canDispatch'> & {
    scope: TaskScope;
    /** Legacy hint for epoch checks only. Never authenticates a socket. */
    bindChannel?: BindChannel;
    /** Negotiate `task.bindRefusal/v1` on the connection opened for a bind request (default off). */
    bindRefusal?: boolean;
    /** Canonical payload bytes sent inline. Larger payloads are uploaded with task/context/put first. */
    inlineBytes?: number;
    /** Verify that the target host & grantEpoch are still authorized on this session (P1-5). */
    verifyHostGrant?: (hostId: string, grantEpoch: number) => void;
    /** Register host-bound operations so enforcePolicy() aborts in-flight TLS channels on single-host revocation (P1-5). */
    trackOperation?: TaskTrackOperation;
    /** Waits before re-sending a part the Bridge refused for capacity. Defaults to DSH_TASK_PART_RETRY_DELAYS_MS. */
    partRetryDelaysMs?: readonly number[];
};
type TaskLookupOptions = Pick<DshTaskRequest, 'sync' | 'nodeKeyPair' | 'dial' | 'authorize' | 'signal'> & {
    scope: TaskScope;
    /** Legacy hint for epoch checks only. Never authenticates a socket. */
    bindChannel?: BindChannel;
    /** Negotiate `task.bindRefusal/v1` on the connection opened for a bind status lookup (default off). */
    bindRefusal?: boolean;
    /** Resolve the live authorized host grantEpoch for `hostId`, or undefined when revoked/unavailable. */
    resolveGrantEpoch: (hostId: string) => number | undefined;
    /** Register host-bound status lookups so enforcePolicy() aborts in-flight TLS channels on single-host revocation (P1-5). */
    trackOperation?: TaskTrackOperation;
};
export type TaskPendingTarget = {
    readonly taskId: string;
    readonly hostId: string;
    readonly sessionId: string;
    readonly bindingRevision: number;
};
export type TaskPendingReader = (target: TaskPendingTarget) => Promise<readonly BotTaskPendingHintView[] | null>;
type TaskPendingReaderOptions = Pick<DshTaskRequest, 'sync' | 'nodeKeyPair' | 'dial' | 'authorize' | 'signal'> & {
    scope: TaskScope;
    /** Resolve the live authorized host grantEpoch for `hostId`, or undefined when revoked/unavailable. */
    resolveGrantEpoch: (hostId: string) => number | undefined;
    /** Register host-bound pending reads so enforcePolicy() aborts in-flight TLS channels on single-host revocation. */
    trackOperation?: TaskTrackOperation;
};
/** The direct DSH socket refuses frames above MAX_INBOUND_FRAME_BYTES (256 KiB). Keep 64 KiB for the envelope. */
export declare const DSH_TASK_INLINE_BYTES: number;
/**
 * R11: the only automatic retry in the task path. A part upload the Bridge refused for capacity
 * (`transport/rate-limited`) ran nothing on the host and buffered nothing, so it is sent again after a short wait.
 * Buffers are released within 120 s at most. Writes, binds and status calls are never retried.
 */
export declare const DSH_TASK_PART_RETRY_DELAYS_MS: readonly number[];
export declare function createDshTaskCall({ scope, bindChannel, bindRefusal, inlineBytes, verifyHostGrant, trackOperation, partRetryDelaysMs, ...client }: TaskCallOptions): TaskCall;
/** Independent read-only status lookup using digest-only `task/status { scope, command }` (U3 + U5). */
export declare function createDshTaskLookup({ scope, bindChannel, bindRefusal, resolveGrantEpoch, trackOperation, ...client }: TaskLookupOptions): TaskLookup;
/** Read-only zero-content pending interaction reader over `/mobile/bot-v2` `task/pending`. Works with `taskWrites: false`. */
export declare function createDshTaskPendingReader({ scope, resolveGrantEpoch, trackOperation, ...client }: TaskPendingReaderOptions): TaskPendingReader;
type TaskExportReaderOptions = Pick<DshTaskRequest, 'sync' | 'nodeKeyPair' | 'dial' | 'authorize' | 'signal'> & {
    scope: TaskScope;
    /** Resolve the live authorized host grantEpoch for `hostId`, or undefined when revoked/unavailable. */
    resolveGrantEpoch: (hostId: string) => number | undefined;
    /** Renew the chunk session when fewer than this many ms of lease remain. */
    renewBeforeMs?: number;
    /** Max chunk sessions opened by one reader after the first (renewals). */
    maxRenewals?: number;
};
/** Renew a chunk lease when less than this remains (Bridge rechecks the lease on every frame). */
export declare const DSH_TASK_EXPORT_RENEW_BEFORE_MS = 3000;
/** Renewal budget for one copy; a 16 MiB file needs one session when the host is healthy. */
export declare const DSH_TASK_EXPORT_MAX_RENEWALS = 20;
/**
 * P4-D read-only declared-deliverable reader over `/mobile/bot-v2` (`task/export/list`, `task/export/chunk`).
 * Same lease shape as `task/pending`: purpose `task`, one requested method, no `command`, works with `taskWrites: false`.
 * `list` takes one lease. Consecutive `chunk` calls share one session (one lease, one TLS channel); the session is
 * renewed when it closes, reports `auth/invalid`, or nears lease expiry, at most `maxRenewals` times per reader.
 * The host grant is re-checked before and after every call. Responses are validated with the protocol parsers.
 * Callers register the whole copy with `BotDshDispatch.trackTaskOperation` and call `close()` when done.
 */
export declare function createDshTaskExportReader({ scope, resolveGrantEpoch, renewBeforeMs, maxRenewals, ...client }: TaskExportReaderOptions): TaskExportReader;
export {};

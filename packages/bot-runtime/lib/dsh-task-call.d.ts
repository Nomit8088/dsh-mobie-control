import { type DshTaskRequest } from './dsh-task-client.ts';
import type { TaskCall, TaskLookup } from './task-command.ts';
import type { TaskScope } from './task-service.ts';
type TaskTrackOperation = <T>(authorize: () => void, parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>) => Promise<T>;
type TaskCallOptions = Pick<DshTaskRequest, 'sync' | 'nodeKeyPair' | 'dial' | 'authorize' | 'signal'> & {
    scope: TaskScope;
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
    /** Resolve the live authorized host grantEpoch for `hostId`, or undefined when revoked/unavailable. */
    resolveGrantEpoch: (hostId: string) => number | undefined;
    /** Register host-bound status lookups so enforcePolicy() aborts in-flight TLS channels on single-host revocation (P1-5). */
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
export declare function createDshTaskCall({ scope, inlineBytes, verifyHostGrant, trackOperation, partRetryDelaysMs, ...client }: TaskCallOptions): TaskCall;
/** Independent read-only status lookup using digest-only `task/status { scope, command }` (U3 + U5). */
export declare function createDshTaskLookup({ scope, resolveGrantEpoch, trackOperation, ...client }: TaskLookupOptions): TaskLookup;
export {};

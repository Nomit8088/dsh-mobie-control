import { setTimeout as sleep } from 'node:timers/promises';
import {
  BotError,
  MAX_INBOUND_FRAME_BYTES,
  parseBotTaskExportChunkResponse,
  parseBotTaskExportListResponse,
  parseBotTaskPendingResponse,
  platformCanonicalJson,
  type BotTaskPendingHintView,
} from '@dsh-mobile/protocol';
import { contextParts, isTaskReceipt, isBindCandidate, type BindChannel, taskHash } from '@dsh-mobile/protocol/task-journal';
import { openDshTaskSession, requestDshTask, type DshTaskRequest, type DshTaskSession } from './dsh-task-client.ts';
import type { TaskCall, TaskLookup } from './task-command.ts';
import type { TaskExportReader } from './task-files.ts';
import type { TaskScope } from './task-service.ts';

type TaskTrackOperation = <T>(
  authorize: () => void,
  parent: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
) => Promise<T>;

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
export const DSH_TASK_INLINE_BYTES = MAX_INBOUND_FRAME_BYTES - 64 * 1024;

/**
 * R11: the only automatic retry in the task path. A part upload the Bridge refused for capacity
 * (`transport/rate-limited`) ran nothing on the host and buffered nothing, so it is sent again after a short wait.
 * Buffers are released within 120 s at most. Writes, binds and status calls are never retried.
 */
export const DSH_TASK_PART_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 6_000];

export function createDshTaskCall({scope, bindChannel, bindRefusal, inlineBytes = DSH_TASK_INLINE_BYTES, verifyHostGrant, trackOperation,
  partRetryDelaysMs = DSH_TASK_PART_RETRY_DELAYS_MS, ...client}: TaskCallOptions): TaskCall {
  if (!Number.isSafeInteger(inlineBytes) || inlineBytes < 1 || inlineBytes > DSH_TASK_INLINE_BYTES) throw new BotError('dsh/target-changed');
  if (!Array.isArray(partRetryDelaysMs) || partRetryDelaysMs.length > 5
    || !partRetryDelaysMs.every(ms => Number.isSafeInteger(ms) && ms >= 0 && ms <= 30_000)) throw new BotError('dsh/target-changed');
  const retryDelays = [...partRetryDelaysMs];
  const scopeDigest = taskHash(scope);
  const send: TaskCall = async (command, payload, statusOnly, report) => {
    const grantEpoch = (payload as {target?: {grantEpoch?: unknown}} | null)?.target?.grantEpoch;
    if (typeof grantEpoch !== 'number' || !Number.isSafeInteger(grantEpoch) || grantEpoch <= 0) {
      throw new BotError('dsh/target-changed');
    }
    const original = {...command};
    const {accountId, hostId, taskId} = original;
    const negotiate = bindRefusal === true && original.kind === 'bind';
    let negotiated: BindChannel | undefined;
    const hostAuthorize = () => {
      client.authorize();
      verifyHostGrant?.(hostId, grantEpoch);
    };
    const run = async (signal: AbortSignal) => {
      const call = (method: DshTaskRequest['method'], args: unknown) => requestDshTask({
        ...client,
        signal,
        authorize: hostAuthorize,
        request: {accountId, hostId, grantEpoch, scopeDigest, purpose: 'task', taskId},
        method,
        args,
        ...(negotiate ? {bindRefusal: true, onBindChannel: (c: BindChannel | undefined) => { negotiated = c; }} : {}),
      });
      let body: {payload: unknown} | {manifest: unknown} | Record<string, never> = {payload};
      if (Buffer.byteLength(platformCanonicalJson(payload)) > inlineBytes) {
        if (statusOnly) {
          // Read-only status reconciliation identifies the original command by commandId and payloadDigest; never re-upload chunks.
          body = {};
        } else {
          // Each part is its own lease and channel. Nothing is submitted unless every part was accepted.
          const contextId = (payload as {contextId?: unknown}).contextId;
          let split;
          try { split = contextParts(taskId, contextId as string, payload); } catch { throw new BotError('dsh/target-changed'); }
          const {manifest, parts} = split;
          if (manifest.digest !== original.payloadDigest) throw new BotError('dsh/target-changed');
          const put = async (part: unknown) => {
            for (let attempt = 0; ; attempt++) {
              try {
                return await call('task/context/put', {scope, command: original, manifest, part}) as {received?: unknown; verified?: unknown};
              } catch (error) {
                if (!(error instanceof BotError) || error.code !== 'transport/rate-limited' || attempt >= retryDelays.length) throw error;
                // Same abort semantics as requestDshTask: surface the caller's own abort reason.
                try { await sleep(retryDelays[attempt], undefined, {signal}); } catch (wait) { signal.throwIfAborted(); throw wait; }
                hostAuthorize();
              }
            }
          };
          for (const [index, part] of parts.entries()) {
            const value = await put(part);
            const received = value?.received;
            if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 || typeof received !== 'number'
              || !Number.isSafeInteger(received) || received < index + 1 || received > parts.length
              || value.verified !== (received === parts.length) || (index === parts.length - 1 && value.verified !== true)) {
              throw new BotError('dsh/target-changed');
            }
          }
          body = {manifest};
        }
      }
      const value = await call(statusOnly ? 'task/status' : original.kind === 'bind' ? 'task/bind' : 'task/submit',
        {scope, command: original, ...body});
      hostAuthorize();
      const channel = negotiated;
      if (verifyHostGrant && channel && isBindCandidate(original,value,channel)) { report?.(channel); return value; }
      if (value === null || isTaskReceipt(original,value)) return value;
      throw new BotError('dsh/target-changed');
    };
    return trackOperation ? await trackOperation(hostAuthorize, client.signal, run) : await run(client.signal);
  };
  return Object.assign(send,{bindRefusal: bindRefusal === true || !!bindChannel});
}

/** Independent read-only status lookup using digest-only `task/status { scope, command }` (U3 + U5). */
export function createDshTaskLookup({scope, bindChannel, bindRefusal, resolveGrantEpoch, trackOperation, ...client}: TaskLookupOptions): TaskLookup {
  const scopeDigest = taskHash(scope);
  const lookup: TaskLookup = async (command, requestId, expectedEpoch, report) => {
    const original = {...command};
    const grantEpoch = resolveGrantEpoch(original.hostId);
    if (expectedEpoch !== undefined && grantEpoch !== expectedEpoch) throw new BotError('permission/denied');
    if (typeof grantEpoch !== 'number' || !Number.isSafeInteger(grantEpoch) || grantEpoch <= 0) {
      throw new BotError('permission/denied');
    }
    const negotiate = bindRefusal === true && original.kind === 'bind';
    let negotiated: BindChannel | undefined;
    const hostAuthorize = () => {
      client.authorize();
      if (resolveGrantEpoch(original.hostId) !== grantEpoch) {
        throw new BotError('permission/denied');
      }
    };
    const run = async (signal: AbortSignal) => {
      const value = await requestDshTask({
        ...client,
        signal,
        authorize: hostAuthorize,
        request: {
          accountId: original.accountId,
          hostId: original.hostId,
          grantEpoch,
          scopeDigest,
          purpose: 'task',
          taskId: original.taskId,
        },
        method: 'task/status',
        args: { scope, command: original },
        ...(negotiate ? {bindRefusal: true, onBindChannel: (c: BindChannel | undefined) => { negotiated = c; }} : {}),
      });
      hostAuthorize();
      const channel = negotiated;
      if (channel && isBindCandidate(original,value,channel) && value.requestId === requestId) { report?.(channel); return value; }
      if (value === null || isTaskReceipt(original, value)) return value;
      throw new BotError('dsh/target-changed');
    };
    return trackOperation ? await trackOperation(hostAuthorize, client.signal, run) : await run(client.signal);
  };
  return Object.assign(lookup,{bindRefusal: bindRefusal === true || !!bindChannel});
}

/** Read-only zero-content pending interaction reader over `/mobile/bot-v2` `task/pending`. Works with `taskWrites: false`. */
export function createDshTaskPendingReader({
  scope,
  resolveGrantEpoch,
  trackOperation,
  ...client
}: TaskPendingReaderOptions): TaskPendingReader {
  const scopeDigest = taskHash(scope);
  return async (target) => {
    const grantEpoch = resolveGrantEpoch(target.hostId);
    if (typeof grantEpoch !== 'number' || !Number.isSafeInteger(grantEpoch) || grantEpoch <= 0) {
      throw new BotError('permission/denied');
    }
    const hostAuthorize = () => {
      client.authorize();
      if (resolveGrantEpoch(target.hostId) !== grantEpoch) {
        throw new BotError('permission/denied');
      }
    };
    const run = async (signal: AbortSignal): Promise<readonly BotTaskPendingHintView[] | null> => {
      try {
        const value = await requestDshTask({
          ...client,
          signal,
          authorize: hostAuthorize,
          request: {
            accountId: scope.accountId,
            hostId: target.hostId,
            grantEpoch,
            scopeDigest,
            purpose: 'task',
            taskId: target.taskId,
          },
          method: 'task/pending',
          args: {
            scope,
            taskId: target.taskId,
            sessionId: target.sessionId,
            bindingRevision: target.bindingRevision,
          },
        });
        hostAuthorize();
        const parsed = parseBotTaskPendingResponse(value);
        if (!parsed || parsed.taskId !== target.taskId || parsed.sessionId !== target.sessionId) {
          return null;
        }
        return parsed.hints;
      } catch (error) {
        signal.throwIfAborted();
        hostAuthorize();
        // Local authority still holds (checked above), so a Bridge-side `permission/denied` or binding mismatch
        // (`dsh/target-changed`) is an unknown result: keep the last hints and never cancel task state.
        if (
          error instanceof BotError
          && (error.code === 'capability/unavailable'
            || error.code === 'dsh/host-offline'
            || error.code === 'dsh/unavailable'
            || error.code === 'permission/denied'
            || error.code === 'dsh/target-changed'
            || error.code === 'transport/rate-limited')
        ) {
          return null;
        }
        throw error;
      }
    };
    return trackOperation ? await trackOperation(hostAuthorize, client.signal, run) : await run(client.signal);
  };
}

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
export const DSH_TASK_EXPORT_RENEW_BEFORE_MS = 3_000;
/** Renewal budget for one copy; a 16 MiB file needs one session when the host is healthy. */
export const DSH_TASK_EXPORT_MAX_RENEWALS = 20;

/**
 * P4-D read-only declared-deliverable reader over `/mobile/bot-v2` (`task/export/list`, `task/export/chunk`).
 * Same lease shape as `task/pending`: purpose `task`, one requested method, no `command`, works with `taskWrites: false`.
 * `list` takes one lease. Consecutive `chunk` calls share one session (one lease, one TLS channel); the session is
 * renewed when it closes, reports `auth/invalid`, or nears lease expiry, at most `maxRenewals` times per reader.
 * The host grant is re-checked before and after every call. Responses are validated with the protocol parsers.
 * Callers register the whole copy with `BotDshDispatch.trackTaskOperation` and call `close()` when done.
 */
export function createDshTaskExportReader({
  scope, resolveGrantEpoch, renewBeforeMs = DSH_TASK_EXPORT_RENEW_BEFORE_MS, maxRenewals = DSH_TASK_EXPORT_MAX_RENEWALS, ...client
}: TaskExportReaderOptions): TaskExportReader {
  const scopeDigest = taskHash(scope);
  const grantFor = (hostId: string) => {
    const grantEpoch = resolveGrantEpoch(hostId);
    if (typeof grantEpoch !== 'number' || !Number.isSafeInteger(grantEpoch) || grantEpoch <= 0) throw new BotError('permission/denied');
    const hostAuthorize = () => {
      client.authorize();
      if (resolveGrantEpoch(hostId) !== grantEpoch) throw new BotError('permission/denied');
    };
    return { grantEpoch, hostAuthorize };
  };
  const request = (target: { taskId: string; hostId: string }, grantEpoch: number) =>
    ({ accountId: scope.accountId, hostId: target.hostId, grantEpoch, scopeDigest, purpose: 'task' as const, taskId: target.taskId });

  let session: { key: string; value: DshTaskSession; hostAuthorize: () => void } | undefined;
  let opened = 0;
  const closeSession = () => { session?.value.close(); session = undefined; };
  const chunkSession = async (target: { taskId: string; hostId: string }, renew: boolean) => {
    const { grantEpoch, hostAuthorize } = grantFor(target.hostId);
    const key = JSON.stringify([target.taskId, target.hostId, grantEpoch]);
    const remaining = session ? session.value.expiresAt - client.sync.getTrustedTime().now : 0;
    if (!renew && session && session.key === key && !session.value.closed && remaining > renewBeforeMs) return session;
    closeSession();
    if (opened > maxRenewals) throw new BotError('dsh/unavailable');
    opened++;
    const value = await openDshTaskSession({ ...client, authorize: hostAuthorize, request: request(target, grantEpoch), method: 'task/export/chunk' });
    hostAuthorize();
    session = { key, value, hostAuthorize };
    return session;
  };
  return {
    async list(target) {
      const { grantEpoch, hostAuthorize } = grantFor(target.hostId);
      const value = await requestDshTask({
        ...client, authorize: hostAuthorize, request: request(target, grantEpoch), method: 'task/export/list',
        args: { scope, taskId: target.taskId, sessionId: target.sessionId, bindingRevision: target.bindingRevision },
      });
      hostAuthorize();
      const parsed = parseBotTaskExportListResponse(value);
      if (!parsed || parsed.taskId !== target.taskId || parsed.sessionId !== target.sessionId) throw new BotError('dsh/target-changed');
      return parsed;
    },
    async chunk(target, req) {
      const args = {
        scope, taskId: target.taskId, sessionId: target.sessionId, bindingRevision: target.bindingRevision,
        source: { seq: req.source.seq, index: req.source.index },
        sourceVersion: req.sourceVersion, offset: req.offset, length: req.length,
      };
      let value: unknown;
      for (let attempt = 0; ; attempt++) {
        const current = await chunkSession(target, attempt > 0);
        current.hostAuthorize();
        try {
          value = await current.value.call(args);
          current.hostAuthorize();
          break;
        } catch (error) {
          current.hostAuthorize();
          const transient = error instanceof BotError && (error.code === 'auth/invalid' || error.code === 'dsh/host-offline');
          // A read-only chunk ran nothing on the host; re-request it once on a fresh lease.
          if (!transient || attempt >= 1) { closeSession(); throw error; }
          client.signal.throwIfAborted();
        }
      }
      const parsed = parseBotTaskExportChunkResponse(value);
      if (!parsed || parsed.source.seq !== req.source.seq || parsed.source.index !== req.source.index
        || parsed.offset !== req.offset || parsed.length > req.length) throw new BotError('dsh/target-changed');
      // A different version is reported, never spliced: the store turns it into `conflict`.
      return parsed;
    },
    close: closeSession,
  };
}

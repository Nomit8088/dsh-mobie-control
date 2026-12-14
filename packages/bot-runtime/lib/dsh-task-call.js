import { setTimeout as sleep } from 'node:timers/promises';
import { BotError, MAX_INBOUND_FRAME_BYTES, platformCanonicalJson } from '@dsh-mobile/protocol';
import { contextParts, isTaskReceipt, taskHash } from '@dsh-mobile/protocol/task-journal';
import { requestDshTask } from "./dsh-task-client.js";
/** The direct DSH socket refuses frames above MAX_INBOUND_FRAME_BYTES (256 KiB). Keep 64 KiB for the envelope. */
export const DSH_TASK_INLINE_BYTES = MAX_INBOUND_FRAME_BYTES - 64 * 1024;
/**
 * R11: the only automatic retry in the task path. A part upload the Bridge refused for capacity
 * (`transport/rate-limited`) ran nothing on the host and buffered nothing, so it is sent again after a short wait.
 * Buffers are released within 120 s at most. Writes, binds and status calls are never retried.
 */
export const DSH_TASK_PART_RETRY_DELAYS_MS = [1_000, 3_000, 6_000];
export function createDshTaskCall({ scope, inlineBytes = DSH_TASK_INLINE_BYTES, verifyHostGrant, trackOperation, partRetryDelaysMs = DSH_TASK_PART_RETRY_DELAYS_MS, ...client }) {
    if (!Number.isSafeInteger(inlineBytes) || inlineBytes < 1 || inlineBytes > DSH_TASK_INLINE_BYTES)
        throw new BotError('dsh/target-changed');
    if (!Array.isArray(partRetryDelaysMs) || partRetryDelaysMs.length > 5
        || !partRetryDelaysMs.every(ms => Number.isSafeInteger(ms) && ms >= 0 && ms <= 30_000))
        throw new BotError('dsh/target-changed');
    const retryDelays = [...partRetryDelaysMs];
    const scopeDigest = taskHash(scope);
    return async (command, payload, statusOnly) => {
        const grantEpoch = payload?.target?.grantEpoch;
        if (typeof grantEpoch !== 'number' || !Number.isSafeInteger(grantEpoch) || grantEpoch <= 0) {
            throw new BotError('dsh/target-changed');
        }
        const original = { ...command };
        const { accountId, hostId, taskId } = original;
        const hostAuthorize = () => {
            client.authorize();
            verifyHostGrant?.(hostId, grantEpoch);
        };
        const run = async (signal) => {
            const call = (method, args) => requestDshTask({
                ...client,
                signal,
                authorize: hostAuthorize,
                request: { accountId, hostId, grantEpoch, scopeDigest, purpose: 'task', taskId },
                method,
                args,
            });
            let body = { payload };
            if (Buffer.byteLength(platformCanonicalJson(payload)) > inlineBytes) {
                if (statusOnly) {
                    // Read-only status reconciliation identifies the original command by commandId and payloadDigest; never re-upload chunks.
                    body = {};
                }
                else {
                    // Each part is its own lease and channel. Nothing is submitted unless every part was accepted.
                    const contextId = payload.contextId;
                    let split;
                    try {
                        split = contextParts(taskId, contextId, payload);
                    }
                    catch {
                        throw new BotError('dsh/target-changed');
                    }
                    const { manifest, parts } = split;
                    if (manifest.digest !== original.payloadDigest)
                        throw new BotError('dsh/target-changed');
                    const put = async (part) => {
                        for (let attempt = 0;; attempt++) {
                            try {
                                return await call('task/context/put', { scope, command: original, manifest, part });
                            }
                            catch (error) {
                                if (!(error instanceof BotError) || error.code !== 'transport/rate-limited' || attempt >= retryDelays.length)
                                    throw error;
                                // Same abort semantics as requestDshTask: surface the caller's own abort reason.
                                try {
                                    await sleep(retryDelays[attempt], undefined, { signal });
                                }
                                catch (wait) {
                                    signal.throwIfAborted();
                                    throw wait;
                                }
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
                    body = { manifest };
                }
            }
            const value = await call(statusOnly ? 'task/status' : original.kind === 'bind' ? 'task/bind' : 'task/submit', { scope, command: original, ...body });
            if (value === null || isTaskReceipt(original, value))
                return value;
            throw new BotError('dsh/target-changed');
        };
        return trackOperation ? await trackOperation(hostAuthorize, client.signal, run) : await run(client.signal);
    };
}
/** Independent read-only status lookup using digest-only `task/status { scope, command }` (U3 + U5). */
export function createDshTaskLookup({ scope, resolveGrantEpoch, trackOperation, ...client }) {
    const scopeDigest = taskHash(scope);
    return async (command) => {
        const original = { ...command };
        const grantEpoch = resolveGrantEpoch(original.hostId);
        if (typeof grantEpoch !== 'number' || !Number.isSafeInteger(grantEpoch) || grantEpoch <= 0) {
            throw new BotError('permission/denied');
        }
        const hostAuthorize = () => {
            client.authorize();
            if (resolveGrantEpoch(original.hostId) !== grantEpoch) {
                throw new BotError('permission/denied');
            }
        };
        const run = async (signal) => {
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
            });
            if (value === null || isTaskReceipt(original, value))
                return value;
            throw new BotError('dsh/target-changed');
        };
        return trackOperation ? await trackOperation(hostAuthorize, client.signal, run) : await run(client.signal);
    };
}

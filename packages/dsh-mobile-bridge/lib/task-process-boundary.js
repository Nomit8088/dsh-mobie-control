import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
export function validProcessIdentity(value) {
    return !!value && Number.isSafeInteger(value.pid) && value.pid > 0 && value.pid <= 0xffffffff
        && [value.birth, value.boot, value.boundary].every(id => typeof id === 'string' && /^[\w.:@+-]{1,256}$/.test(id))
        && isDeepStrictEqual(value, { pid: value.pid, birth: value.birth, boot: value.boot, boundary: value.boundary });
}
export function observeProcessTree(observer, claimId, identity) {
    try {
        // A synchronous local snapshot must finish within the ledger's 500 ms contention budget.
        const start = process.hrtime.bigint();
        // Bind the supervisor's fresh measurement to this call, including retries within the same generation.
        const challenge = randomUUID();
        const result = structuredClone(observer?.(claimId, challenge));
        if (!result || result.challenge !== challenge || result.claimId !== claimId || !isDeepStrictEqual(result.identity, identity))
            return 'unknown';
        // A late response cannot authorize release, but a matching breach must survive restart.
        if (result.sealed === false || result.filesContained === false)
            return 'breached';
        if (result.timedOut !== false || process.hrtime.bigint() - start >= 500000000n)
            return 'unknown';
        if (result.complete !== true || result.sealed !== true || result.filesContained !== true
            || ![result.descendants, result.pending].every(n => Number.isSafeInteger(n) && n >= 0))
            return 'unknown';
        if (result.root === 'suspended' && !result.descendants && !result.pending)
            return 'suspended';
        if (result.root === 'alive')
            return 'executing';
        if (result.root !== 'exited')
            return 'unknown';
        return result.descendants || result.pending ? 'residual' : 'releasable';
    }
    catch {
        return 'unknown';
    }
}
export function diagnoseWindowsJob(claimId, identity, snapshot) {
    const unknown = { state: 'unknown', enforceableActions: [] };
    try {
        const job = structuredClone(snapshot);
        // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE is necessary here, but closing a handle is never exit proof.
        const killOnClose = 0x2000;
        const breakaway = 0x0800 | 0x1000;
        if (!validProcessIdentity(identity) || !claimId || job.claimId !== claimId || !isDeepStrictEqual(job.identity, identity)
            || job.creationTime !== identity.birth || !/^[1-9]\d{0,19}$/.test(job.creationTime)
            || BigInt(job.creationTime) > 0xffffffffffffffffn || job.assignedBeforeResume !== true
            || !Number.isInteger(job.limitFlags) || job.limitFlags < 0 || job.limitFlags > 0xffffffff
            || !(job.limitFlags & killOnClose) || (job.limitFlags & breakaway) || job.querySucceeded !== true
            || job.admissionsClosed !== true || job.timedOut !== false || job.waitResult !== 0
            || ![job.activeProcesses, job.pending].every(n => Number.isSafeInteger(n) && n >= 0))
            return unknown;
        return { state: job.activeProcesses || job.pending ? 'residual' : 'empty', enforceableActions: [] };
    }
    catch {
        return unknown;
    }
}

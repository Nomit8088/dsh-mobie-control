import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

/** Local supervisor only. birth identifies the process object, never just its PID or a rounded ps timestamp. */
export interface TaskProcessIdentity {
  pid: number;
  birth: string;
  boot: string;
  boundary: string;
}

export interface TaskProcessObservation {
  challenge: string;
  claimId: string;
  identity: TaskProcessIdentity;
  // Suspended means held before the first instruction, not a running process paused later.
  root: 'suspended' | 'alive' | 'exited' | 'unknown';
  descendants: number;
  pending: number;
  sealed: boolean;
  /** Enforced continuously for the whole domain since creation, including inherited handles. */
  filesContained: boolean;
  complete: boolean;
  timedOut: boolean;
}

/** Must independently read a retained handle and its closed membership domain. No production provider exists. */
export type TaskProcessObserver = (claimId: string, challenge: string) => TaskProcessObservation | undefined;

export function validProcessIdentity(value: TaskProcessIdentity): boolean {
  return !!value && Number.isSafeInteger(value.pid) && value.pid > 0 && value.pid <= 0xffffffff
    && [value.birth, value.boot, value.boundary].every(id => typeof id === 'string' && /^[\w.:@+-]{1,256}$/.test(id))
    && isDeepStrictEqual(value, { pid: value.pid, birth: value.birth, boot: value.boot, boundary: value.boundary });
}

export function observeProcessTree(observer: TaskProcessObserver | undefined, claimId: string, identity: TaskProcessIdentity) {
  try {
    // A synchronous local snapshot must finish within the ledger's 500 ms contention budget.
    const start = process.hrtime.bigint();
    // Bind the supervisor's fresh measurement to this call, including retries within the same generation.
    const challenge = randomUUID();
    const result = structuredClone(observer?.(claimId, challenge));
    if (!result || result.challenge !== challenge || result.claimId !== claimId || !isDeepStrictEqual(result.identity, identity)) return 'unknown';
    // A late response cannot authorize release, but a matching breach must survive restart.
    if (result.sealed === false || result.filesContained === false) return 'breached';
    if (result.timedOut !== false || process.hrtime.bigint() - start >= 500_000_000n) return 'unknown';
    if (result.complete !== true || result.sealed !== true || result.filesContained !== true
      || ![result.descendants, result.pending].every(n => Number.isSafeInteger(n) && n >= 0)) return 'unknown';
    if (result.root === 'suspended' && !result.descendants && !result.pending) return 'suspended';
    if (result.root === 'alive') return 'executing';
    if (result.root !== 'exited') return 'unknown';
    return result.descendants || result.pending ? 'residual' : 'releasable';
  } catch { return 'unknown'; }
}

/** Diagnostic projection only. A Job Object does not enforce filesystem or credential isolation. */
export interface WindowsJobSnapshot {
  claimId: string;
  identity: TaskProcessIdentity;
  creationTime: string; // GetProcessTimes FILETIME, losslessly encoded
  assignedBeforeResume: boolean;
  limitFlags: number;
  waitResult: number;
  activeProcesses: number;
  querySucceeded: boolean;
  admissionsClosed: boolean;
  pending: number;
  timedOut: boolean;
}

export function diagnoseWindowsJob(claimId: string, identity: TaskProcessIdentity, snapshot: WindowsJobSnapshot) {
  const unknown = { state: 'unknown', enforceableActions: [] } as const;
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
      || ![job.activeProcesses, job.pending].every(n => Number.isSafeInteger(n) && n >= 0)) return unknown;
    return { state: job.activeProcesses || job.pending ? 'residual' : 'empty', enforceableActions: [] } as const;
  } catch { return unknown; }
}

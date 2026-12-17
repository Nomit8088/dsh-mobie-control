import { type TaskProcessIdentity, type TaskProcessObserver } from './task-process-boundary.ts';
/** Host-local identities only. Use databaseFile for a local file and database for a logical instance. */
export type TaskResource = {
    kind: 'directory' | 'environment' | 'databaseFile';
    path: string;
} | {
    kind: 'service' | 'database' | 'dependency';
    id: string;
} | {
    kind: 'port';
    port: number;
};
export interface TaskResourceRequest {
    owner: string;
    taskId: string;
    ownerRunId: string;
    resources: readonly TaskResource[];
}
export interface TaskResourceClaim extends TaskResourceRequest {
    hostId: string;
    claimId: string;
}
type Occupancy = 'idle' | 'busy' | 'unknown';
/** Trusted synchronous host observation, never RPC data. Inventory must cover every dependency,
 * including aliases. Check the exact run (including descendants and pending work) before release.
 * If external access cannot be fenced or verified, report unknown. No network waits under the lock. */
export type TaskResourceProbe = (claim: TaskResourceClaim, phase: 'acquire' | 'release') => {
    inventory: 'complete' | 'unknown';
    directDsh: Occupancy;
    externalWriters: Occupancy;
    worktree: 'clean' | 'dirty' | 'unknown';
    residual: Occupancy;
    ownerRun: 'notStarted' | 'stopped' | 'running' | 'unknown';
    resources: readonly Occupancy[];
};
type Blocked = {
    state: 'waiting' | 'paused';
    reason: 'inventory' | 'directDsh' | 'externalWriters' | 'worktree' | 'residual' | 'ownerRun' | 'resource' | 'claim' | 'identity' | 'storage';
    kind?: TaskResource['kind'];
};
/** Read-only answer of {@link TaskResourceClaims.conflicts}. Stale as soon as it returns. */
export type TaskResourceConflict = {
    state: 'clear';
} | {
    state: 'conflict';
    kind: TaskResource['kind'];
} | {
    state: 'unknown';
    reason: 'inventory' | 'storage';
};
/** Canonical host identity of one resource, as stored in the ledger. Throws when the identity is invalid or ambiguous. */
export declare function canonicalTaskResource(resource: TaskResource): TaskResource;
/** One durable file per host across all processes and owners. All claims are exclusive.
 * A single row owns the whole set. Closing the connection or missing heartbeats never releases it. */
export declare class TaskResourceClaims {
    private readonly db;
    private readonly hostId;
    private readonly probe;
    private readonly observe?;
    constructor(dbPath: string, hostId: string, probe: TaskResourceProbe, observe?: TaskProcessObserver);
    close(): void;
    /** For trusted recovery only. An unreadable ledger must not look empty. */
    active(): TaskResourceClaim[];
    private records;
    private transaction;
    private inspect;
    /**
     * Side-effect-free overlap check of `resources` against every active claim of every process on this host, with
     * the same canonical names, file identities (aliases, symlinks, ancestors) and overlap rules as {@link acquire}.
     * It takes no write lock, never calls the probe and writes nothing. For discovery and before creating a session
     * only: the answer can be stale when it returns, so it is never a substitute for {@link acquire}, which alone
     * excludes a concurrent claim. An unreadable inventory or ledger is `unknown`, never `clear`.
     */
    conflicts(resources: readonly TaskResource[]): TaskResourceConflict;
    acquire(request: TaskResourceRequest & {
        intentId?: string;
        trackProcess?: boolean;
    }): {
        state: 'acquired';
        claim: TaskResourceClaim;
    } | Blocked;
    /** Single winner before resume. Losing or uncertain callers must never resume or retry. */
    claimStart(handle: TaskResourceClaim, identity: TaskProcessIdentity): Blocked | {
        state: "claimed";
    };
    registerProcess(handle: TaskResourceClaim, identity: TaskProcessIdentity): Blocked | {
        state: "executing";
    };
    /** Records intent only. Never send a signal to a numeric PID. */
    requestStop(handle: TaskResourceClaim): Blocked | {
        state: "stopRequested";
    };
    private updateProcess;
    private saveTracking;
    private observeTracked;
    private verifyTracked;
    verifyProcess(handle: TaskResourceClaim): {
        readonly state: "unknown" | "executing" | "residual" | "releasable";
    };
    /** A point-in-time check only. The caller still needs continuous OS enforcement until termination. */
    checkStart(handle: TaskResourceClaim): {
        state: 'held';
    } | Blocked;
    release(handle: TaskResourceClaim, proof?: 'terminal' | 'neverStarted'): {
        state: 'released';
    } | Blocked;
}
export {};

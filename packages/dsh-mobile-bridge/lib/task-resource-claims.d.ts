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
/** One durable file per host across all processes and owners. All claims are exclusive.
 * A single row owns the whole set. Closing the connection or missing heartbeats never releases it. */
export declare class TaskResourceClaims {
    private readonly db;
    private readonly hostId;
    private readonly probe;
    constructor(dbPath: string, hostId: string, probe: TaskResourceProbe);
    close(): void;
    /** For trusted recovery only. An unreadable ledger must not look empty. */
    active(): TaskResourceClaim[];
    private records;
    private transaction;
    private inspect;
    acquire(request: TaskResourceRequest & {
        intentId?: string;
    }): {
        state: 'acquired';
        claim: TaskResourceClaim;
    } | Blocked;
    release(handle: TaskResourceClaim, proof?: 'terminal' | 'neverStarted'): {
        state: 'released';
    } | Blocked;
}
export {};

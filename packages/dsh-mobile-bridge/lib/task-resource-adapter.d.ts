import type { CordisTaskResourceClaims, TaskAgentRegistryLike } from "./task-cordis-host.ts";
import { TaskResourceClaims, type TaskResource, type TaskResourceClaim, type TaskResourceConflict, type TaskResourceProbe } from "./task-resource-claims.ts";
import type { WorkspaceRegistryLike } from "./workspaces.ts";
import { type EnvironmentHost } from "./workspace-environment.ts";
type Evidence = ReturnType<TaskResourceProbe>;
export type TaskOccupancy = Evidence["directDsh"];
export type TaskOwnerRun = Evidence["ownerRun"];
export type TaskWorktree = Evidence["worktree"];
type Phase = "acquire" | "release";
/** Platforms on which the built-in observers were exercised. Windows is not verified. */
export declare const TASK_RESOURCE_OBSERVER_PLATFORMS: readonly NodeJS.Platform[];
export interface TaskResourceMapEntry {
    readonly workspaceId: string;
    /** Operator revision of this entry. Recorded for diagnostics; any change is a new inventory. */
    readonly revision: number;
    /** Worktree root. Must be the same directory object (device and inode) as the DSH workspace path. */
    readonly directory: string;
    /** Every other host resource the workspace's tasks may touch, including shared test databases and ports. */
    readonly shared: readonly TaskResource[];
}
/**
 * Parse the host map `{ version: 1, workspaces: { [workspaceId]: { revision, directory, shared } } }`.
 * Throws on any unknown key, relative path, duplicate or malformed value.
 */
export declare function parseTaskResourceMap(raw: unknown): ReadonlyMap<string, TaskResourceMapEntry>;
export interface TaskResourceInventoryOptions {
    host: EnvironmentHost;
    agents(): TaskAgentRegistryLike | undefined;
    /** Raw host map, re-read on every call. A throw or an invalid map means the inventory is unknown. */
    map(): unknown;
    workspaceRegistry(): WorkspaceRegistryLike | undefined;
}
export interface TaskResourceInventory {
    resourcesFor: CordisTaskResourceClaims["resourcesFor"];
    /** Current map entry of a workspace still at the same directory, without any session. `null` when unknown. */
    workspaceResources(workspaceId: string): readonly TaskResource[] | null;
    /** Require the original session and map revision. An alias cannot stand in for a missing workspace. */
    matches(claim: TaskResourceClaim, target: {
        workspaceId: string;
        sessionId: string;
        mapRevision: number;
    }): boolean;
    /** `complete` only when the claim is exactly the current map entry of a workspace still at the same directory. */
    inventory(claim: TaskResourceClaim): "complete" | "unknown";
}
export declare function createTaskResourceInventory(options: TaskResourceInventoryOptions): TaskResourceInventory;
type Observe<T> = (claim: TaskResourceClaim, phase: Phase) => T;
/** Negative evidence only. An observer answer of `idle` is treated as `unknown`. */
export interface TaskResourceObserver {
    directDsh?: Observe<TaskOccupancy>;
    externalWriters?: Observe<TaskOccupancy>;
    residual?: Observe<TaskOccupancy>;
    worktree?: Observe<TaskWorktree>;
    /** DSH-level view of the exact run (`ended` = no longer queued or running in DSH; says nothing about descendants). */
    run?: Observe<"notStarted" | "ended" | "running" | "unknown">;
    resource?: (resource: TaskResource, claim: TaskResourceClaim, phase: Phase) => TaskOccupancy;
}
/**
 * Trusted positive proof, for example an OS-enforced isolation boundary that excludes every other writer and
 * contains every descendant of the executor. None is shipped. Tests supply a synthetic fence.
 */
export interface TaskResourceFence {
    directDsh: Observe<TaskOccupancy>;
    externalWriters: Observe<TaskOccupancy>;
    residual: Observe<TaskOccupancy>;
    /** Executor descendants including orphans and pending work. */
    descendants: Observe<"notStarted" | "stopped" | "running" | "unknown">;
    resource: (resource: TaskResource, claim: TaskResourceClaim, phase: Phase) => TaskOccupancy;
}
export interface TaskResourceProbeOptions {
    inventory: TaskResourceInventory["inventory"];
    /** Omitted: every positive proof is missing and every gate reports unknown. */
    fence?: TaskResourceFence;
    observers?: readonly TaskResourceObserver[];
}
export declare function createTaskResourceProbe(options: TaskResourceProbeOptions): TaskResourceProbe;
export interface InProcessDshObserverOptions {
    host: EnvironmentHost;
    workspaceRegistry(): WorkspaceRegistryLike | undefined;
    agents(): TaskAgentRegistryLike | undefined;
    /**
     * Host record of the exact managed run (`ownerRunId` is the host requestId). `settled` means the host already holds
     * a terminal trace or a confirmed stop for it (CordisTaskHost `releasable`).
     */
    runOf(ownerRunId: string): {
        readonly sessionId: string;
        readonly settled: boolean;
    } | undefined;
}
/**
 * This DSH process only. A running or queued session in any workspace that overlaps a claimed directory is busy.
 * It cannot see other DSH processes, so it never proves idle.
 */
export declare function createInProcessDshObserver(options: InProcessDshObserverOptions): TaskResourceObserver;
export interface GitWorktreeObserverOptions {
    /** Absolute git binary. */
    git: string;
    timeoutMs?: number;
    platform?: NodeJS.Platform;
}
/**
 * `git status` of every claimed directory, which must be a worktree top level. Git runs without optional locks,
 * fsmonitor or global/system config. An in-progress Git operation, a timeout or any error reports unknown.
 * Repository-local config (for example clean filters) is still honoured.
 */
export declare function createGitWorktreeObserver(options: GitWorktreeObserverOptions): TaskResourceObserver;
export interface OpenFileObserverOptions {
    /** Absolute lsof binary. */
    lsof: string;
    timeoutMs?: number;
    platform?: NodeJS.Platform;
}
/**
 * Busy when a visible process listens on or connects through a claimed port, or holds a claimed file open.
 * lsof sees only what the current account may inspect, so "nothing found" stays unknown.
 */
export declare function createOpenFileObserver(options: OpenFileObserverOptions): TaskResourceObserver;
export interface SyntheticTaskResourceAssembly extends TaskResourceInventoryOptions {
    /** Explicit acknowledgement that the fence is synthetic. */
    readonly assembly: "synthetic-test";
    /** Host-wide ledger shared by every DSH process and profile on this machine. Absolute path. */
    readonly ledgerPath: string;
    /** Machine identity of the ledger, the same for every profile on the host (not the Bridge hostId). */
    readonly machineId: string;
    readonly fence: TaskResourceFence;
    readonly observers?: readonly TaskResourceObserver[];
}
/** Read-only conflict view for discovery and before a session is created. Never a mutex: see {@link TaskResourceClaims.conflicts}. */
export interface TaskResourceConflictSource {
    /** Overlap of the workspace's current map entry with any active claim. An unmapped or moved workspace is unknown. */
    conflicts(target: {
        readonly hostId: string;
        readonly workspaceId: string;
    }): TaskResourceConflict;
}
export interface AssembledTaskResourceClaims {
    readonly resourceClaims: CordisTaskResourceClaims & TaskResourceConflictSource;
    readonly ledger: TaskResourceClaims;
    close(): void;
}
/**
 * Compose the ledger, inventory and probe. Refused outside the Node test runner, without the synthetic
 * acknowledgement or without a fence. Throws instead of returning a partially working adapter.
 */
export declare function assembleSyntheticTaskResourceClaims(options: SyntheticTaskResourceAssembly): AssembledTaskResourceClaims;
export {};

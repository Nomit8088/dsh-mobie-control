/**
 * Host-local contracts shared by setup preview, executor and sync. Nothing here leaves the host:
 * the Gateway only receives the named facts in `SetupPreview` and `SetupJournalReport`.
 */
import type { SetupToolName } from '@dsh-mobile/protocol';
import type { TaskResource } from './task-resource-claims.ts';
export interface SetupPinnedFile {
    path: string;
    sha256: string;
    version: string;
}
/**
 * The `setup` section of the owner's environment mapping file, next to P2 `roots` and `projects`.
 * Every executable or artifact is pinned by digest. Remotes carry no credentials.
 */
export interface SetupLocalMapping {
    roots: Record<string, {
        path: string;
        identity: string;
    }>;
    repositories: Record<string, {
        remote: string;
        sizeHintBytes?: number;
    }>;
    interpreters: (SetupPinnedFile & {
        arch: string;
    })[];
    tools: Partial<Record<SetupToolName, SetupPinnedFile | {
        stage: SetupPinnedFile;
    }>>;
}
/**
 * One opaque occupancy key, plus the host-local P5 identity for the same resource when the host could
 * derive one from the verified root path (never wire data). The digest `key` stays the P8-era identity;
 * `task` lets a P5 adapter use the same TaskResource value space as managed development tasks.
 */
export interface SetupOccupancyResource {
    key: string;
    mode: 'read' | 'write';
    task?: TaskResource;
}
export interface SetupOccupancyClaim {
    runId: string;
    resources: SetupOccupancyResource[];
    /** Verified principal digest used as the P5 `owner` field; absent falls back to the adapter option. */
    owner?: string;
    /** Host-configured extra identities for the same claim: test DB, service, port, shared interpreter. */
    shared?: readonly TaskResource[];
}
/**
 * P5 owns production mutual exclusion. P8 only consumes this contract; the default host value
 * answers `unknown`, which blocks execution. Keys are opaque digests of root identity and path.
 */
export interface SetupOccupancy {
    acquire(claim: SetupOccupancyClaim): Promise<{
        state: 'acquired';
        release(): Promise<void>;
    } | {
        state: 'busy';
    } | {
        state: 'unknown';
    }>;
    /** Side-effect free observation for previews. Absent means `unknown`, which blocks approval. */
    peek?(resources: SetupOccupancyResource[], context?: {
        runId?: string;
    }): Promise<'free' | 'busy' | 'unknown'>;
}
export declare const unknownOccupancy: SetupOccupancy;
/** Read view plus optional registration of the DSH workspace registry. */
export interface SetupWorkspaceRegistry {
    pathFor(workspaceId: string): string | undefined;
    /** Absent when the host cannot register workspaces; the step then becomes manual. */
    register?(path: string): Promise<string>;
}
export interface SetupHostContext {
    mapping: SetupLocalMapping;
    /** Host-injected only. Never obtained from a mapping, repository or wire payload. */
    loginBroker?: import('./environment-setup-login.ts').SetupLoginBroker;
    workspaces: SetupWorkspaceRegistry;
    occupancy: SetupOccupancy;
    platform?: NodeJS.Platform;
    arch?: string;
    now?: () => number;
    /** Trusted in-process observation. Tests inject it; never sourced from JSON or a repository. */
    freeBytes?: (path: string) => Promise<bigint | undefined>;
    rosetta?: () => Promise<boolean>;
    /** Whether this host may execute approved runs. Off unless a toolbox is wired in. */
    executor: 'enabled' | 'disabled';
}

/**
 * Workspace classification and default-Workspace resolution for the phone.
 *
 * DSH facts this module is built on (docs/implementation-facts.md §L):
 *  - `ctx.workspaceRegistry.list()` is a SYNCHRONOUS in-memory projection that
 *    performs no persistence reads (§L6), so `workspace/list` needs no
 *    subscription, cache or incremental reconciliation;
 *  - session ownership is fixed at creation and there is no cross-workspace
 *    attach verb (§L1), so this module never moves sessions;
 *  - DSH's own "default Workspace" is a first-use/empty-history concept with no
 *    public id accessor (§L5/§L8), so the phone default comes from bridge config.
 *
 * Everything here degrades gracefully: when the host composes no workspace
 * controller (non-web profiles, §L9) the capability is simply not advertised.
 */
import { BridgeError, type SessionSummary, type WorkspaceListValue } from "@dsh-mobile/protocol";
/** Minimal shape of `ctx.workspaceRegistry` (a Workspace entity accessor). */
interface WorkspaceEntityLike {
    readonly id: string;
    readonly path: string;
    readonly title: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly sessionIds: readonly string[];
}
export interface WorkspaceRegistryLike {
    list(): WorkspaceEntityLike[];
    get(id: string): WorkspaceEntityLike | undefined;
    readonly archivedSessionIds: readonly string[];
}
/** Minimal shape of the `workspaceController` Remote service we consume. */
export interface WorkspaceControllerLike {
    create(request: {
        path: string;
    }): Promise<{
        workspace: {
            workspaceId: string;
            path: string;
            title: string;
        };
    }>;
}
export interface WorkspaceServiceOptions {
    /** Fully qualified path whose Workspace new phone sessions join by default. */
    defaultWorkspacePath?: string;
    /** Create the default Workspace directory (recursively) when it is missing. */
    ensureDefaultWorkspace?: boolean;
}
/** Result of resolving the default Workspace for one create call. */
export interface ResolvedDefault {
    workspaceId?: string;
    /** Set when configuration names a Workspace that cannot be used right now. */
    error?: BridgeError;
}
export declare class WorkspaceService {
    private readonly registry;
    private readonly controller;
    private readonly options;
    /** Canonical path → workspaceId, filled after a successful ensureDefault. */
    private defaultWorkspaceId;
    private ensurePromise;
    constructor(registry: WorkspaceRegistryLike | undefined, controller: WorkspaceControllerLike | undefined, options?: WorkspaceServiceOptions);
    /** True when this host can serve workspace grouping at all (protocol §3.5). */
    get available(): boolean;
    /** True when a default Workspace is configured at all. */
    get configured(): boolean;
    /** Sessions hidden from the phone because they are archived (protocol §5.8.2). */
    archivedSessionIds(): readonly string[];
    /**
     * Project every Workspace plus the archived set and the configured default.
     *
     * `sessionCount` is computed from the SAME filtered session list the phone
     * receives (protocol §5.8.2), so a group header can never claim a count the
     * phone cannot actually see.
     */
    list(visibleSessions: readonly SessionSummary[]): WorkspaceListValue;
    /**
     * Session id → owning Workspace id. Built from the registry's per-Workspace
     * `sessionIds`; unknown sessions (unaccounted) produce no entry, which the
     * phone renders as "Ungrouped".
     */
    ownershipIndex(): Map<string, string>;
    /** Workspace id for one session, when it is accounted. */
    workspaceIdFor(sessionId: string): string | undefined;
    /** Registry lookup of the configured default path (synchronous, no I/O). */
    private resolveFromRegistry;
    /**
     * Resolve (creating if necessary) the Workspace new sessions should join.
     *
     * `workspaceController.create({path})` is idempotent for an existing canonical
     * path (§L6), so resolving on demand is cheap and safe. When the directory is
     * missing and `ensureDefaultWorkspace` is false, this fails loudly with
     * `workspace/default-unavailable` rather than silently dropping the session
     * into "Ungrouped" — a misconfiguration must not look like normal operation.
     */
    resolveDefault(): Promise<string>;
    private ensureDefault;
    private unavailableError;
}
/** Validate the workspace knobs of a bridge config. */
export declare function normalizeWorkspaceOptions(options: WorkspaceServiceOptions): WorkspaceServiceOptions;
export {};

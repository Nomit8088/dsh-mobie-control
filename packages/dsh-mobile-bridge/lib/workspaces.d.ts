import type { CheckedWorkspaceManagementV1 } from "./workspace-management.ts";
import { BridgeError, type SessionSummary, type WorkspaceListValue } from "@dsh-mobile/protocol";
import { type ManualOrderStore } from "./sessions.ts";
import { type EnvironmentHost, type LocalEnvironment } from "./workspace-environment.ts";
/** Minimal shape of `ctx.workspaceRegistry` (a Workspace entity accessor). */
interface WorkspaceEntityLike {
    readonly id: string;
    readonly defaultEnvironmentId: string;
    readonly title: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly sessionIds: readonly string[];
}
export interface WorkspaceRegistryLike {
    list(): WorkspaceEntityLike[];
    get(id: string): WorkspaceEntityLike | undefined;
    resolveBySession(sessionId: string): WorkspaceEntityLike | undefined;
    readonly environments: {
        mainDirectory(id: string): string;
        get(id: string): {
            readonly id: string;
            readonly updatedAt?: string;
            readonly resources: readonly {
                kind: "dir";
                path: string;
            }[];
        } | undefined;
    };
    readonly archivedSessionIds: readonly string[];
    /**
     * Registry-global pin set, most recently pinned first (protocol §5.8.4).
     * Optional because not every host exposes one: `undefined` means "no pin set",
     * which the phone must not confuse with an empty one.
     */
    readonly pinnedSessionIds?: readonly string[];
}
/** Minimal shape of the `workspaceController` Remote service we consume. */
export interface WorkspaceControllerLike {
    readonly checkedManagementV1?: CheckedWorkspaceManagementV1;
    create(request: {
        path: string;
    }): Promise<{
        workspace: {
            workspaceId: string;
            path: string;
            title: string;
        };
    }>;
    rename?(request: {
        workspaceId: string;
        title: string;
    }): Promise<{
        workspace: {
            workspaceId: string;
            path: string;
            title: string;
        };
    }>;
    delete?(request: {
        workspaceId: string;
    }): Promise<{
        deleted: true;
    }>;
    /**
     * Session organization verbs (protocol §5.8.2/§5.8.4). Each is optional so a
     * host that composes a partial controller still serves grouping; the matching
     * capability is advertised only when every one of them is present.
     */
    archiveSession?(request: {
        sessionId: string;
        stopActivity?: boolean;
    }): Promise<{
        archivedSessionIds: readonly string[];
    }>;
    unarchiveSession?(request: {
        sessionId: string;
    }): Promise<{
        archivedSessionIds: readonly string[];
    }>;
    pinSession?(request: {
        sessionId: string;
    }): Promise<{
        pinnedSessionIds: readonly string[];
    }>;
    unpinSession?(request: {
        sessionId: string;
    }): Promise<{
        pinnedSessionIds: readonly string[];
    }>;
    /**
     * Moves one accounted session inside the host registry array. Its receipt is
     * deliberately unused: the host array is membership, not the phone's display
     * order (see {@link WorkspaceService.reorderSession}).
     */
    insertSessionBefore?(request: {
        workspaceId: string;
        sessionId: string;
        beforeSessionId?: string;
    }): Promise<unknown>;
}
export interface WorkspaceServiceOptions {
    host?: EnvironmentHost;
    /** Fully qualified path whose Workspace new phone sessions join by default. */
    defaultWorkspacePath?: string;
    /** Create the default Workspace directory (recursively) when it is missing. */
    ensureDefaultWorkspace?: boolean;
    /** Bridge-owned manual session order (protocol §5.8.4). */
    manualOrder?: ManualOrderStore;
    /** Bridge logger, so a failed registry mirror is visible in the admin log. */
    log?: (level: string, message: string) => void;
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
    private ensurePromise;
    constructor(registry: WorkspaceRegistryLike | undefined, controller: WorkspaceControllerLike | undefined, options?: WorkspaceServiceOptions);
    /** True when this host can serve workspace grouping at all (protocol §3.5). */
    get available(): boolean;
    /** True only when the composed host supports all registration mutations. */
    get managementAvailable(): boolean;
    /**
     * True only when this host can serve session organization end to end
     * (protocol §2.3): the archive and pin sets live in the Workspace registry,
     * and the order mirror needs the registry's session-move verb. A partial
     * controller keeps grouping working while the five capabilities stay hidden.
     */
    get organizationAvailable(): boolean;
    /** The controller reuses the first match, so refuse ambiguity both before and after the write. */
    create(request: {
        path: string;
    }): Promise<{
        workspaceId: string;
    }>;
    private register;
    rename(request: {
        workspaceId: string;
        title: string;
    }): Promise<{
        workspaceId: string;
    }>;
    /** Delete the registration only; never remove directories or Session history. */
    remove(request: {
        workspaceId: string;
    }): Promise<{
        workspaceId: string;
    }>;
    /**
     * Archive one session (protocol §5.8.2). `stopActivity` is passed through
     * verbatim: the host treats only `true` as "stop the running work instead of
     * refusing", so `false` and omission already mean the same thing there and the
     * bridge must not invent a third state.
     */
    archiveSession(request: {
        sessionId: string;
        stopActivity?: boolean;
    }, scope?: OrganizationScope): Promise<{
        archivedSessionIds: string[];
    }>;
    /**
     * Restore one session to the grouping surfaces (protocol §5.8.2). The host
     * treats this as idempotent and skips its existence check, so an already
     * unarchived — or already deleted — id resolves instead of failing.
     */
    unarchiveSession(request: {
        sessionId: string;
    }, scope?: OrganizationScope): Promise<{
        archivedSessionIds: string[];
    }>;
    /**
     * Pin one session ahead of the unpinned block (protocol §5.8.4). The receipt
     * order is "most recently pinned first" and IS the display order of the pinned
     * block — unlike the archive set, whose order carries no meaning.
     */
    pinSession(request: {
        sessionId: string;
    }, scope?: OrganizationScope): Promise<{
        pinnedSessionIds: string[];
    }>;
    unpinSession(request: {
        sessionId: string;
    }, scope?: OrganizationScope): Promise<{
        pinnedSessionIds: string[];
    }>;
    /**
     * Move one session inside its container's saved order (protocol §5.8.4).
     *
     * The DSH registry array is *membership*, not display order: the desktop list
     * is ordered by `updatedAt`, and DSH's own manual-order mode keeps its state in
     * browser storage. The durable order the phone drags therefore lives in the
     * bridge store. `insertSessionBefore` is still called for accounted sessions to
     * keep the host registry in step, but it is best effort — a failure there is
     * logged and never fails the request, because the phone-visible order does not
     * depend on it and the desktop does not render it in its default sort anyway.
     *
     * `containerSessions` is the COMPLETE membership the bridge knows for every
     * container (the `show` view: archived rows included, subagents never), so the
     * saved order is stable regardless of which archive filter the drag happened
     * under. The moved session and its anchor are added if they are missing, which
     * only matters for a row outside that membership (a stale phone row).
     *
     * Ungrouped sessions are reorderable too: the container key is then the
     * `__ungrouped__` sentinel, and no host registry write happens because they
     * have no Workspace to write to.
     */
    reorderSession(request: {
        sessionId: string;
        beforeSessionId?: string;
        workspaceId?: string;
    }, containerSessions: readonly SessionSummary[], scope?: OrganizationScope): Promise<{
        workspaceId: string;
        sessionIds: string[];
    }>;
    private scopedIdList;
    private requireOrganization;
    private requireManualOrder;
    private validateSessionId;
    /** Host receipts are opaque at runtime; a malformed list must not reach the phone. */
    private requireIdList;
    private requireManagement;
    private validateText;
    private requireWorkspace;
    /** True when a default Workspace is configured at all. */
    get configured(): boolean;
    /** Sessions hidden from the phone because they are archived (protocol §5.8.2). */
    archivedSessionIds(): readonly string[];
    /**
     * The registry-global pin set, or `undefined` when this host exposes none
     * (protocol §5.8.4). The distinction is load-bearing: an absent pin set must
     * hide every pin affordance rather than render an empty one.
     */
    pinnedSessionIds(): readonly string[] | undefined;
    localWorkspaceEnvironment(workspaceId: string): LocalEnvironment | undefined;
    localSessionEnvironment(sessionId: string, source: unknown): LocalEnvironment | undefined;
    captureSessionEnvironment(sessionId: string): Promise<LocalEnvironment>;
    environmentCurrent(sessionId: string, expected: LocalEnvironment): boolean;
    /** Single-root consumers cannot use a multi-directory default as an execution boundary. */
    pathFor(workspaceId: string): string | undefined;
    private matches;
    /** Resolve an exact registered path without changing its registration. */
    idForRegisteredPath(path: string): string;
    /**
     * Project every Workspace plus the archived set and the configured default.
     *
     * `sessionCount` is computed from the SAME filtered session list the phone
     * receives (protocol §5.8.2), so a group header can never claim a count the
     * phone cannot actually see.
     *
     * `runningCount` rides on that same scan. It exists because the phone loads
     * only the CURRENT workspace's session page (protocol §5.8.5), so
     * `SessionSummary.running` is available exclusively for the workspace the user
     * happens to be looking at — every other workspace would look idle even while
     * an agent is working in it. Counting here costs one extra pass over rows the
     * caller already materialized, so no second upstream read is introduced.
     */
    list(visibleSessions: readonly SessionSummary[], canRead?: (sessionId: string) => boolean): WorkspaceListValue;
    /**
     * Session id → owning Workspace id. Built from the registry's per-Workspace
     * `sessionIds`; unknown sessions (unaccounted) produce no entry, which the
     * phone renders as "Ungrouped".
     */
    ownershipIndex(): Map<string, string>;
    /** Workspace id for one session, when it is accounted. */
    workspaceIdFor(sessionId: string): string | undefined;
    /** Display only an unambiguous single-root default, without creating or caching a registration. */
    private defaultFromRegistry;
    /** Concurrent callers can share one registration. No ID survives a change to the registry. */
    resolveDefault(): Promise<string>;
    private ensureDefault;
}
/**
 * Map one Workspace-organization failure onto the phone-facing code for the verb
 * that caused it (docs/shared/protocol.md §5.8.2/§5.8.4).
 *
 * Two translations are load-bearing: an unknown session becomes
 * `session/not-found`, and the host's "the session is still running" refusal
 * becomes `session/active` so the phone can tell the user to stop it first
 * (the host's `activity` list rides along in the error details). Everything else
 * — including a pin refused because the session is archived, which the host
 * reports as a generic `gateway/bad-request` — lands on the verb's own
 * `session/*-failed` code.
 */
interface OrganizationScope {
    authorize(): void;
    canRead(sessionId: string): boolean;
}
export declare function mapOrganizationError(error: unknown, fallback: string): BridgeError;
/** Validate the workspace knobs of a bridge config. */
export declare function normalizeWorkspaceOptions(options: WorkspaceServiceOptions): WorkspaceServiceOptions;
export {};

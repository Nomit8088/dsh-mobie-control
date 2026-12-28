/**
 * DSH session adapter: maps mobile/v3 session methods onto
 * ctx.sessionController, owns per-connection follow subscriptions and forwards
 * raw durable events + assistant frames without changing seq/type
 * (docs/shared/protocol.md §5–§6).
 */
import type { SessionAttachmentControllerLike } from "./session-attachment.ts";
import { type ScopedSessionSearch, type SessionSearchController } from "./session-search.ts";
import { type ArchivedFilter, type MethodArgsMap, type MethodValueMap, type OutboundFrame, type RawSessionEvent, type ResFrame, type SessionRecord, type SessionSnapshot, type SessionSummary, type SessionListPageArgs, type SessionListPageValue, type QueueItemAction } from "@dsh-mobile/protocol";
import { RAW_LIST_TTL_MS, MAX_RAW_LIST_CACHE_ROWS, LIST_SNAPSHOT_TTL_MS, MAX_LIST_SNAPSHOTS, UNGROUPED_CONTAINER_KEY, mapUpstreamError, mapCreateError, hostCreationErrorSessionId, mapSessionSummary, containerKeyFor, effectiveContainerOrder, reorderContainer, projectSessionOrder, type ManualOrderStore } from "./sessions-organization.ts";
import { truncateEventLeaves, promptHashMaterial, fitSnapshotToBudget, fitPageToBudget, type DsPromptContentPart } from "./sessions-budget.ts";
export { RAW_LIST_TTL_MS, MAX_RAW_LIST_CACHE_ROWS, LIST_SNAPSHOT_TTL_MS, MAX_LIST_SNAPSHOTS, UNGROUPED_CONTAINER_KEY, mapUpstreamError, mapCreateError, hostCreationErrorSessionId, mapSessionSummary, containerKeyFor, effectiveContainerOrder, reorderContainer, projectSessionOrder, truncateEventLeaves, promptHashMaterial, fitSnapshotToBudget, fitPageToBudget, type ManualOrderStore, type DsPromptContentPart, type ScopedSessionSearch, };
export interface MobileSink {
    readonly id: string;
    readonly signal?: AbortSignal;
    send(frame: OutboundFrame): boolean;
}
export interface SessionControllerLike extends SessionAttachmentControllerLike, SessionSearchController {
    list(request: unknown, signal: AbortSignal): Promise<{
        items: readonly Record<string, unknown>[];
    }>;
    create(request: Record<string, unknown>): Promise<{
        sessionId: string;
        agentPreset?: string;
    }>;
    rename(request: {
        sessionId: string;
        title: string;
    }): Promise<{
        title: string;
        seq: number;
    }>;
    fork(request: {
        sessionId: string;
        atSeq?: number;
        allowMigration?: boolean;
    }): Promise<{
        sessionId: string;
    }>;
    prompt(request: Record<string, unknown>, signal: AbortSignal): Promise<{
        accepted: true;
    }>;
    cancel(request: {
        sessionId: string;
    }): {
        accepted: true;
    };
    follow(request: Record<string, unknown>, signal: AbortSignal): AsyncIterable<Record<string, unknown>>;
    projections(request: {
        sessionId: string;
    }, signal: AbortSignal): Promise<unknown>;
    /**
     * Mutate one still-pending queued prompt (protocol §5.13).
     *
     * OPTIONAL on purpose: this is the gate for the `session/queue` capability. A
     * host whose `sessionController` predates the verb simply lacks the property,
     * the bridge withholds the bit, and the phone hides remove/steer instead of
     * calling a method the host would answer with `protocol/unknown-method`.
     *
     * The upstream signature is `updateQueue(request)`; like `projections` it takes
     * no AbortSignal, so the bridge cannot cancel an in-flight mutation — which is
     * correct for a durable commit, the same way `cancel` is not cancellable.
     */
    updateQueue?(request: {
        sessionId: string;
        itemId: string;
        action: unknown;
    }): Promise<{
        accepted: true;
    }>;
    resolveAgent(sessionId: string): Promise<{
        agent: unknown;
    } | {
        error: {
            code?: string;
            message?: string;
        };
    }>;
}
export interface SessionServiceOptions {
    scopedSearch?: () => ScopedSessionSearch | undefined;
    maxMessages?: number;
    now?: () => number;
    /** Historical title recovery is only requested for a visible page. */
    summaryEnricher?: {
        enrich(items: readonly SessionSummary[]): Promise<{
            items: SessionSummary[];
            pending: boolean;
        }>;
        invalidate?(sessionId: string): void;
    };
    requestTimeoutMs?: number;
    onSessionEvent?: (sessionId: string, event: RawSessionEvent) => void;
    /**
     * Session → Workspace ownership (protocol §5.8). Absent when the host composes
     * no workspace controller; the summary then simply carries no `workspaceId`.
     */
    workspaceOwnership?: () => Map<string, string>;
    /**
     * Archived session ids as the host registry reports them (protocol §5.8.2).
     * Authoritative for both the archived-row filter below and
     * `SessionSummary.archived`. Absent when the host composes no registry: no
     * session is then treated as archived.
     */
    archivedSessionIds?: () => readonly string[];
    /**
     * Registry-global pin set, most recently pinned first (protocol §5.8.4).
     * `undefined` means the host exposes no pin set at all, which the phone must
     * distinguish from an empty one; the summaries then carry no `pinned` flag.
     */
    pinnedSessionIds?: () => readonly string[] | undefined;
    /**
     * Bridge-owned manual session order (protocol §5.8.4). Absent only in hosts
     * with no bridge store; the list then keeps pure upstream order.
     */
    manualOrder?: ManualOrderStore;
    /**
     * Bridge→mobile frame ceiling (`hello_ok.limits.maxFrameBytes`). The subscribe
     * snapshot is fitted under this budget so an oversized session degrades into a
     * shorter window instead of a `4006` connection abort. Defaults to
     * {@link DEFAULT_LIMITS}.
     */
    maxFrameBytes?: number;
    /**
     * Byte budget for the OPENING `session/subscribe` snapshot, independent of the
     * frame ceiling (protocol §5.8.2).
     *
     * Why this is not just `maxFrameBytes`: the ceiling says what the transport can
     * carry, not what a user should wait for. Opening a session is an interactive
     * action, and a ~1 MiB window (the shape `maxMessages: 50` produces for a real
     * conversation — see the bridge log "trimmed to 247/264 records (994836B)")
     * costs a full second or more on a cellular path, which reads as "the
     * app is stuck". The snapshot is already pageable via `session/history`, so a
     * smaller opening window trades depth for a responsive open and the phone
     * fills in the rest as the user scrolls up.
     */
    snapshotMaxBytes?: number;
    /** Bridge logger, so a trimmed snapshot is visible in the admin debug log. */
    log?: (level: string, message: string) => void;
}
export interface SessionListScope {
    /** Trusted recipient and connection generation, supplied by the bridge. */
    key: string;
    authorizationRevision: string | number;
    canRead(sessionId: string): boolean;
    authorize(): void;
    connectionId?: string;
    /** A grant can name an explicitly chosen, durable blank session before its first turn. */
    includeBlank?: boolean;
}
/** RC1 reads a contiguous suffix ending immediately before the exclusive offset. */
export declare function validEventPage(page: {
    cursor: number;
    records: readonly SessionRecord[];
    hasMore: boolean;
}, throughSeq?: number, beforeSeq?: number): boolean;
export declare class SessionService {
    private readonly controller;
    private readonly options;
    private listEpoch;
    private rawCache;
    private rawFlight;
    private readonly listSnapshots;
    private readonly searches;
    private readonly activePages;
    private readonly subscriptions;
    private readonly openingFollows;
    private readonly lifetime;
    private subscriptionCounter;
    private readonly inFlightPrompts;
    private readonly recentPrompts;
    /** Bridge-owned follow streams used only for settlement evidence (§7.5). */
    private readonly internalWatches;
    constructor(controller: SessionControllerLike, options?: SessionServiceOptions);
    get searchAvailable(): boolean;
    get scopedSearchAvailable(): boolean;
    private get maxMessages();
    private get timeoutMs();
    /**
     * Byte budget for any bridge→phone payload that must stay inside one frame.
     *
     * Leave room for the response envelope and request id overhead.
     */
    private get frameBudgetBytes();
    /**
     * Byte budget for the OPENING `session/subscribe` snapshot.
     *
     * Two independent ceilings apply, whichever is smaller:
     *
     *  - {@link frameBudgetBytes}, so the frame is deliverable at all;
     *  - `snapshotMaxBytes`, the interactive-open ceiling. This is what keeps
     *    opening a session responsive on a slow link: a 50-message window reaches
     *    ~1 MiB for a real conversation (see the bridge log "trimmed to 247/264
     *    records (994836B)"), and moving/parsing that on every open is felt as
     *    several seconds of "nothing happened" on cellular.
     *    The erased prefix stays reachable through `session/history`, which the
     *    phone already calls when the user scrolls up.
     */
    private get snapshotBudgetBytes();
    /** Successful mutations retire scans and cursors before their reply is sent. */
    invalidateList(sessionId?: string): void;
    private now;
    /**
     * Share one upstream scan across counts, legacy lists and pages
     * ({@link RAW_LIST_TTL_MS}), so switching workspaces does not rescan.
     */
    private rawList;
    private organization;
    /** Saved manual order for every container present in `items`, when any exists. */
    private savedOrdersFor;
    /**
     * Project one upstream row for the phone (protocol §5.8.2). Subagent and
     * confirmed blank rows are hidden under every archive mode. Missing blank
     * metadata is unknown and stays visible, just like an explicit false; neither
     * an absent title nor page-only cold-title recovery decides visibility.
     * A known session id remains directly subscribable, including after create.
     */
    private mapVisible;
    /**
     * List the sessions the phone may see, in the order it shows them (protocol
     * §5.8.2): the pinned block first, then upstream order with each container's
     * saved manual order applied in place.
     */
    list(args?: {
        archived?: ArchivedFilter;
    }, scope?: SessionListScope): Promise<{
        items: SessionSummary[];
    }>;
    private scopedRows;
    private organizationSignature;
    private validateListPage;
    /** Stable, bounded snapshots; only this page can trigger cold-title recovery. */
    listPage(args?: SessionListPageArgs, scope?: SessionListScope): Promise<SessionListPageValue>;
    /**
     * Visible sessions under the DEFAULT filter — the source for `workspace/list`
     * counts (§5.8.1). `workspace/list` carries no `archived` argument, so its
     * counts describe what a client that never sends the field sees; that keeps
     * them consistent with the list every v1 client gets.
     */
    listVisible(scope?: SessionListScope): Promise<SessionSummary[]>;
    /**
     * Search keeps the upstream relevance order (protocol §5.8.2): visibility and
     * the `archived`/`pinned` flags apply, but neither the pinned block nor a
     * saved manual order is projected onto a relevance ranking.
     */
    search(args: MethodArgsMap["session/search"], scope?: SessionListScope & {
        fullAccess?: boolean;
    }): Promise<MethodValueMap["session/search"]>;
    private searchVisible;
    create(args: {
        workspaceId?: string;
        cwd?: string;
        agentPreset?: string;
    }, preserveCandidate?: boolean, authorize?: () => void): Promise<{
        sessionId: string;
        agentPreset?: string;
        workspaceId?: string;
    }>;
    rename(args: {
        sessionId: string;
        title: string;
    }, authorize?: () => void): Promise<{
        title: string;
        seq: number;
    }>;
    fork(args: {
        sessionId: string;
        atSeq?: number;
        allowMigration?: boolean;
    }, preserveCandidate?: boolean): Promise<{
        sessionId: string;
    }>;
    page(args: {
        sessionId: string;
        throughSeq?: number;
        beforeSeq?: number;
        maxMessages?: number;
        turnWindow?: unknown;
    }): Promise<{
        cursor: number;
        records: SessionRecord[];
        hasMore: boolean;
    }>;
    projections(args: {
        sessionId: string;
    }): Promise<unknown>;
    /**
     * Mutate one still-pending queued prompt (protocol §5.13).
     *
     * Delegates to the host's own `updateQueue`, which is the only authority on
     * whether an item is still pending and whether a steer is still admissible.
     * The bridge adds no optimistic answer of its own: `accepted` is the host's
     * receipt, and the phone's authoritative replacement is the next `inbox`
     * projection. Both refusal codes keep their structured `{itemId}` details so
     * the phone can reconcile exactly one row.
     *
     * The mutation is admitted at most once per request — it is a durable state
     * change, so a transport retry must not silently double-apply it. Note the
     * upstream call takes no AbortSignal, so this cannot be cut short; that is the
     * same shape as `cancel`.
     */
    updateQueue(args: {
        sessionId: string;
        itemId: string;
        action: QueueItemAction;
    }, authorize?: () => void): Promise<{
        accepted: true;
    }>;
    /** Prompt with bridge-side in-flight coalescing keyed by (sessionId, requestId). */
    prompt(args: {
        sessionId: string;
        requestId: string;
        mode: "queue" | "steer";
        content: readonly DsPromptContentPart[];
        /**
         * Stable, payload-free material for the idempotency hash (protocol §5.10.4).
         * The bridge passes the raw `SendContentPart[]` (attachment ids, not base64),
         * so a retry with the same requestId always hashes identically.
         */
        contentHashMaterial?: unknown;
        clientTimeZone?: string;
    }, authorize?: () => void): Promise<{
        accepted: true;
        duplicate?: boolean;
    }>;
    cancel(args: {
        sessionId: string;
    }, authorize?: () => void): Promise<{
        accepted: true;
    }>;
    resolveAgent(sessionId: string): Promise<unknown>;
    /** Open a follow stream; resolves with the opening snapshot and then pumps frames. */
    subscribe(conn: MobileSink, args: MethodArgsMap["session/subscribe"], authorize?: () => void, project?: (opening: SessionSnapshot) => SessionSnapshot): Promise<MethodValueMap["session/subscribe"]>;
    private subscriptionValue;
    private canPublish;
    private pump;
    private sendSubEnd;
    /**
     * Build one live `event` frame under the same byte budget the transport
     * enforces. A single durable event can exceed the whole limit on its own
     * (a large tool result, a big `request/header`); sending it unclipped would
     * abort the connection, so the leaves are tightened until it fits.
     */
    private fitEventFrame;
    unsubscribe(connId: string, subId: string): Record<string, never>;
    /**
     * Forward one session's durable events to the bridge itself, with no phone
     * subscriber attached. Settlement evidence (`approval/decided`, `tool/result`,
     * user-question replies) lives in the session log, so a desktop-side answer is
     * only observable when somebody is following that session (protocol §7.5).
     *
     * Idempotent and self-limiting: at most `MAX_INTERNAL_WATCHES` sessions are
     * followed, each for `INTERNAL_WATCH_TTL_MS`, and the sink drops every frame
     * after feeding `onSessionEvent`.
     */
    watchInternal(sessionId: string): Promise<void>;
    private stopInternalWatch;
    /** Drop expired internal watches (called by the bridge maintenance timer). */
    maintainInternalWatches(): void;
    closeConnection(connId: string): void;
    retireSession(connId: string, sessionId: string): void;
    /** A stop can precede a failed deletion. Cancel reads without retiring subscriptions or pagination. */
    stopSessionWork(sessionId: string): void;
    /** Confirmed deletion retires every recipient, without erasing request-id evidence. */
    retireDeletedSession(sessionId: string): void;
    private retireConnectionSessions;
    /** Abort both phone subscriptions and internal settlement watches on unload. */
    dispose(): void;
    /** Current open subscription ids (diagnostics/tests). */
    activeSubscriptionIds(): string[];
}
export type { ResFrame };

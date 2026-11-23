/**
 * DSH session adapter: maps mobile/v2 session methods onto
 * ctx.sessionController, owns per-connection follow subscriptions and forwards
 * raw durable events + assistant frames without changing seq/type
 * (docs/shared/protocol.md §5–§6).
 */
import type { SessionAttachmentControllerLike } from "./session-attachment.ts";
import { BridgeError, type ArchivedFilter, type OutboundFrame, type RawSessionEvent, type ResFrame, type SessionRecord, type SessionSnapshot, type SessionSummary, type SessionListPageArgs, type SessionListPageValue, type ImageMediaType, type QueueItemAction } from "@dsh-mobile/protocol";
export interface MobileSink {
    readonly id: string;
    readonly signal?: AbortSignal;
    send(frame: OutboundFrame): boolean;
}
/**
 * One already-resolved prompt content part (protocol §5.10.4). These are the
 * exact shapes handed to `sessionController.prompt`: the bridge resolves
 * `attachmentId` references into DSH image base64 / file receipts first, so the
 * DSH API never sees bridge-internal ids.
 */
export type DsPromptContentPart = {
    type: "text";
    text: string;
} | {
    type: "image";
    mediaType: ImageMediaType;
    data: string;
    name?: string;
} | {
    type: "file";
    receiptId: string;
};
export interface SessionControllerLike extends SessionAttachmentControllerLike {
    list(request: unknown, signal: AbortSignal): Promise<{
        items: readonly Record<string, unknown>[];
    }>;
    search(request: {
        query: string;
    }, signal: AbortSignal): Promise<{
        items: readonly Record<string, unknown>[];
        hasMore: boolean;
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
    page(request: Record<string, unknown>, signal: AbortSignal): Promise<{
        records: readonly SessionRecord[];
        hasMore: boolean;
    }>;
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
/** Optional host query service that filters the corpus before ranking and paging. */
export interface ScopedSessionSearch {
    searchSessions(request: {
        query: string;
        sessionFilters: [{
            kind: "id";
            values: string[];
        }];
        cursor?: string;
    }, options: {
        signal: AbortSignal;
    }): Promise<{
        items: readonly {
            header: {
                id: string;
            };
        }[];
        nextCursor?: string;
    }>;
}
export interface SessionServiceOptions {
    scopedSearch?: ScopedSessionSearch | undefined;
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
}
/**
 * How long one upstream session scan may be reused.
 *
 * The dominant cost of a `session/list/page` root request on a real host is the
 * upstream full scan, not the page itself. Measured on the host this was fixed
 * against: 1076 session logs totalling 967.8 MB of `session.v3.jsonl.zstd`
 * across 32 workspaces, where one full scan has a floor of roughly 2.8 s —
 * ~783 ms just to enumerate the session directories before a single file is
 * read, plus ~1985 ms to read a 4 KB header from each log even on a warm
 * cache. That floor is why 1000 ms was the wrong lifetime: a 1 s cache can
 * never bridge a 2.8 s scan, so every workspace switch paid the whole scan
 * again and read as a multi-second stall.
 *
 * The upstream controller returns ALL sessions ordered by activity and cannot
 * filter by workspace, so `workspace/list` counts and every workspace's first
 * page are all derived from this one scan. Any lifetime must stay well under
 * the scan's own cost for the cache to pay for itself, and 30 s comfortably
 * covers a user clicking between workspaces several times.
 *
 * The tradeoff of the longer window: changes made OUTSIDE the bridge (another
 * client, a terminal, a turn finishing on the desktop) can be up to this stale.
 * Changes made THROUGH the bridge are never stale, because every mutating method
 * calls `invalidateList()`, which retires this cache immediately and bumps
 * `listEpoch` so an in-flight pre-mutation scan cannot resurrect the old rows.
 */
export declare const RAW_LIST_TTL_MS = 30000;
/**
 * Count bound on one cached scan.
 *
 * Deliberately a row count, not a byte budget. A byte bound was considered and
 * rejected: measuring the serialized size of ~1000 summary rows on every cache
 * fill would add work to the exact hot path this cache exists to avoid, and the
 * realistic failure shape here is "very many small session directories", which a
 * count already captures. The cap is not a truncation — an over-cap scan is
 * still returned in full, it is simply not cached, so a pathological host falls
 * back to per-call scans instead of pinning an arbitrarily large array for the
 * whole TTL.
 *
 * Concretely: a host with more than 20k sessions degrades to UNCACHED — still
 * correct and complete, just slower (every read rescans). Results are never
 * truncated or dropped by this bound. The measured host has ~1076, i.e. 20x
 * headroom.
 */
export declare const MAX_RAW_LIST_CACHE_ROWS = 20000;
/**
 * Lifetime of one list snapshot — the immutable `items` a cursor pages through.
 *
 * This outlives {@link RAW_LIST_TTL_MS} on purpose and stays correct: the
 * snapshot owns a private copy of the rows, so paging never re-reads the scan
 * cache, and `snapshot.epoch` retires it the moment `invalidateList()` bumps
 * `listEpoch`, so a mutation can never be paged past. The window only bounds how
 * long a user may keep scrolling a list they already opened.
 */
export declare const LIST_SNAPSHOT_TTL_MS = 60000;
/**
 * How many list snapshots to retain.
 *
 * Each distinct (archived, workspaceId, query) triple gets its own snapshot, so
 * a user who opens a workspace, pages it, switches to another and comes back
 * needs one live snapshot per scope touched. The cap must therefore exceed the
 * number of workspaces a user plausibly pages through in one run of clicking —
 * this host has ~32 — or scrolling one workspace evicts another workspace's live
 * cursor and the phone gets a spurious "list changed, reload" restart. Eviction
 * stays FIFO.
 */
export declare const MAX_LIST_SNAPSHOTS = 32;
export declare function mapUpstreamError(error: unknown): BridgeError;
/**
 * Create-specific mapping: the Workspace verbs a create can fail through must
 * stay distinguishable on the phone (protocol §5.9.3), because each one needs a
 * different user action — refresh workspaces, fix host config, or nothing.
 */
export declare function mapCreateError(error: unknown): BridgeError;
/** Internal candidate for reconciliation. A Host failure is never completion evidence. */
export declare function hostCreationErrorSessionId(error: unknown): string | null;
/**
 * Map one host SessionSummary row to the mobile/v2 projection. Only the title
 * is kept from the official projection block: the full projection hints make a
 * 70-session list exceed the 1 MiB bridge->mobile frame budget.
 */
export declare function mapSessionSummary(row: Record<string, unknown>, workspaceId?: string): SessionSummary;
/**
 * Container key for sessions the workspace registry does not account
 * (docs/shared/protocol.md §5.8.4). These render under "Ungrouped"; they have no
 * workspaceId, yet they still get a bridge-owned manual order of their own, so
 * the sentinel is a first-class container id on the wire.
 */
export declare const UNGROUPED_CONTAINER_KEY = "__ungrouped__";
/**
 * Read/write port for the bridge-owned manual session order (protocol §5.8.4).
 * bridge.ts implements it over `BridgeStore.manualOrders`, which keeps the
 * ordering logic below free of storage concerns and directly unit-testable.
 */
export interface ManualOrderStore {
    get(key: string): readonly string[] | undefined;
    set(key: string, sessionIds: readonly string[], authorize?: () => void): Promise<void>;
}
/** The one container a session belongs to: its Workspace, or the ungrouped sentinel. */
export declare function containerKeyFor(workspaceId: string | undefined): string;
/**
 * Effective display order of one container (protocol §5.8.4):
 *
 *   [...members the saved order does not know (upstream relative order), ...saved members still present]
 *
 * A session created after the user last dragged has no saved slot, so it
 * surfaces first instead of being buried under an order that predates it. Ids
 * that left the container are dropped, which is also what keeps a stale store
 * from resurrecting a deleted session. The result holds exactly the same id
 * multiset as `members`, so the caller can map it back onto the slots the
 * container already occupies.
 */
export declare function effectiveContainerOrder(members: readonly string[], saved: readonly string[] | undefined): string[];
/**
 * DOM-insertBefore-like move inside one container. `beforeSessionId` absent means
 * "move to the end"; an anchor equal to the moved session is a no-op rather than
 * an accidental move to the end.
 */
export declare function reorderContainer(members: readonly string[], sessionId: string, beforeSessionId: string | undefined): string[];
/**
 * `session/list` order projection (protocol §5.8.2):
 *
 *  1. pinned sessions first, in `pinnedSessionIds` order (most recently pinned first);
 *  2. every other session keeps its upstream position — the bridge never re-sorts
 *     the host list, because DSH orders sessions by `updatedAt` and a
 *     registry-order projection would flip the phone to "oldest created first";
 *  3. a saved manual order permutes the members of its own container *within the
 *     slots that container already occupies*, so containers without a saved order
 *     — and hosts that never dragged anything — come out in upstream order.
 */
export declare function projectSessionOrder(items: readonly SessionSummary[], pinnedSessionIds: readonly string[] | undefined, savedOrders?: Record<string, readonly string[]> | undefined): SessionSummary[];
/** Recursively cap long string leaves so one event frame stays under the wire limit. */
export declare function truncateEventLeaves(event: RawSessionEvent, maxString?: number): {
    event: RawSessionEvent;
    truncated: boolean;
};
/**
 * Default payload-free hash material for `session/send` idempotency. Attachment
 * image parts are reduced to metadata: hashing a 20 MiB base64 string on every
 * retry would burn CPU and is unnecessary — the same attachment always yields
 * the same media type/name/length.
 */
export declare function promptHashMaterial(content: readonly DsPromptContentPart[]): unknown;
/**
 * Shrink a subscribe snapshot until its `res` frame fits `budget` bytes.
 *
 * The window DSH hands back is budgeted in *messages* (`maxMessages`), but one
 * message drags along every `turn/start`, `step/*`, `tool/call`, `tool/result`
 * and `request/header` event of its turn, so a 50-message window routinely
 * reaches several megabytes. A frame over `maxFrameBytes` is not deliverable at
 * all — the transport aborts the whole connection (`4006`) — so the bridge must
 * degrade the *window* instead of shipping an unsendable frame.
 *
 * Degradation order, most to least valuable:
 *
 *  1. clip long leaves (§6.2) — every record survives, only oversized leaves
 *     lose their tail, and each clipped record reports `truncated`/`originalBytes`;
 *  2. drop the OLDEST records wholesale and set `hasMore: true`, which is the
 *     signal the phone already uses to page backwards through `session/history`.
 *     Recent fidelity beats window depth: a deep window of gutted messages is
 *     worse than a short window of intact ones;
 *  3. only if the newest record alone still does not fit, clip its leaves hard;
 *  4. if even a structure-only record cannot fit, return an empty window with
 *     `hasMore: true` rather than a frame that would kill the connection.
 *
 * `cursor` is never touched: the tail must stay contiguous from `cursor+1`, and
 * the erased prefix is recoverable by paging. Structural fields (`type`, `seq`,
 * `time`, `surfaceOp`, `sourceEventSeqs`) are preserved per §6.2.
 */
export declare function fitSnapshotToBudget(subId: string, snapshot: SessionSnapshot, budget: number, log?: (level: string, message: string) => void): SessionSnapshot;
/**
 * Fit a `session/history` page under the frame budget.
 *
 * Paging walks backwards from `beforeSeq`. Keep the newest contiguous suffix
 * adjacent to that boundary: the phone uses the minimum returned seq as its next
 * `beforeSeq`, so dropping the newer end would permanently skip those records.
 */
export declare function fitPageToBudget(records: SessionRecord[], budget: number): SessionRecord[];
interface SearchPage {
    items: SessionSummary[];
    hasMore: boolean;
    nextCursor?: string;
}
export declare class SessionService {
    private readonly controller;
    private readonly options;
    private listEpoch;
    private rawCache;
    private rawFlight;
    private readonly listSnapshots;
    private readonly searchContinuations;
    private readonly subscriptions;
    private readonly openingFollows;
    private readonly lifetime;
    private subscriptionCounter;
    private readonly inFlightPrompts;
    private readonly recentPrompts;
    /** Bridge-owned follow streams used only for settlement evidence (§7.5). */
    private readonly internalWatches;
    constructor(controller: SessionControllerLike, options?: SessionServiceOptions);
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
    search(args: {
        query: string;
        archived?: ArchivedFilter;
        cursor?: string;
    }, scope?: SessionListScope): Promise<SearchPage>;
    private searchVisible;
    private searchProviderPage;
    private searchScoped;
    create(args: {
        workspaceId?: string;
        cwd?: string;
        agentPreset?: string;
    }, preserveCandidate?: boolean): Promise<{
        sessionId: string;
        agentPreset?: string;
        workspaceId?: string;
    }>;
    rename(args: {
        sessionId: string;
        title: string;
    }): Promise<{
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
    subscribe(conn: MobileSink, args: {
        sessionId: string;
        assistantStream?: boolean;
        maxMessages?: number;
        turnWindow?: unknown;
    }, authorize?: () => void): Promise<{
        subId: string;
        snapshot: SessionSnapshot;
    }>;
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
    private retireConnectionSessions;
    /** Abort both phone subscriptions and internal settlement watches on unload. */
    dispose(): void;
    /** Current open subscription ids (diagnostics/tests). */
    activeSubscriptionIds(): string[];
}
export type { ResFrame };

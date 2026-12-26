/**
 * DSH session adapter: maps mobile/v3 session methods onto
 * ctx.sessionController, owns per-connection follow subscriptions and forwards
 * raw durable events + assistant frames without changing seq/type
 * (docs/shared/protocol.md §5–§6).
 */
import type { SessionAttachmentControllerLike } from "./session-attachment.ts";
import { createHash, randomBytes } from "node:crypto";
import {
  BridgeError,
  toWireError,
  makeAssistantFrame,
  makeEventFrame,
  makeSubEnd,
  encodeFrame,
  sessionResumeInput,
  utf8,
  DEFAULT_LIMITS,
  type ArchivedFilter,
  type AssistantInnerFrame,
  type EventFrame,
  type MethodArgsMap,
  type MethodValueMap,
  type OutboundFrame,
  type RawSessionEvent,
  type ResFrame,
  type SessionRecord,
  type SessionSnapshot,
  type SessionSummary,
  type SessionListPageArgs,
  type SessionListPageValue,
  type QueueItemAction,
} from "@dsh-mobile/protocol";
import {
  RAW_LIST_TTL_MS,
  MAX_RAW_LIST_CACHE_ROWS,
  LIST_SNAPSHOT_TTL_MS,
  MAX_LIST_SNAPSHOTS,
  UNGROUPED_CONTAINER_KEY,
  asDetails,
  mapUpstreamError,
  mapCreateError,
  hostCreationErrorSessionId,
  scopedCreationError,
  boundSummary,
  mapSessionSummary,
  containerKeyFor,
  effectiveContainerOrder,
  reorderContainer,
  projectSessionOrder,
  advanceSearchPosition,
  SessionSearchCursorError,
  SessionListCursorError,
  type ManualOrderStore,
  type ListSnapshot,
  type SearchPage,
  type SearchProviderPosition,
  type SearchContinuation,
} from "./sessions-organization.ts";
import {
  BUDGET_FRAME_ID,
  byteLength,
  requestSignal,
  truncateEventLeaves,
  promptHashMaterial,
  fitSnapshotToBudget,
  fitPageToBudget,
  withTimeout,
  type DsPromptContentPart,
} from "./sessions-budget.ts";

export {
  RAW_LIST_TTL_MS,
  MAX_RAW_LIST_CACHE_ROWS,
  LIST_SNAPSHOT_TTL_MS,
  MAX_LIST_SNAPSHOTS,
  UNGROUPED_CONTAINER_KEY,
  mapUpstreamError,
  mapCreateError,
  hostCreationErrorSessionId,
  mapSessionSummary,
  containerKeyFor,
  effectiveContainerOrder,
  reorderContainer,
  projectSessionOrder,
  truncateEventLeaves,
  promptHashMaterial,
  fitSnapshotToBudget,
  fitPageToBudget,
  type ManualOrderStore,
  type DsPromptContentPart,
};

export interface MobileSink {
  readonly id: string;
  readonly signal?: AbortSignal;
  send(frame: OutboundFrame): boolean;
}

export interface SessionControllerLike extends SessionAttachmentControllerLike {
  list(request: unknown, signal: AbortSignal): Promise<{ items: readonly Record<string, unknown>[] }>;
  search(request: { query: string }, signal: AbortSignal): Promise<{ items: readonly Record<string, unknown>[]; hasMore: boolean }>;
  create(request: Record<string, unknown>): Promise<{ sessionId: string; agentPreset?: string }>;
  rename(request: { sessionId: string; title: string }): Promise<{ title: string; seq: number }>;
  fork(request: { sessionId: string; atSeq?: number; allowMigration?: boolean }): Promise<{ sessionId: string }>;
  prompt(request: Record<string, unknown>, signal: AbortSignal): Promise<{ accepted: true }>;
  cancel(request: { sessionId: string }): { accepted: true };
  page(request: Record<string, unknown>, signal: AbortSignal): Promise<{ records: readonly SessionRecord[]; hasMore: boolean }>;
  follow(request: Record<string, unknown>, signal: AbortSignal): AsyncIterable<Record<string, unknown>>;
  projections(request: { sessionId: string }, signal: AbortSignal): Promise<unknown>;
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
  updateQueue?(request: { sessionId: string; itemId: string; action: unknown }): Promise<{ accepted: true }>;
  resolveAgent(sessionId: string): Promise<{ agent: unknown } | { error: { code?: string; message?: string } }>;
}

/** Optional host query service that filters the corpus before ranking and paging. */
export interface ScopedSessionSearch {
  searchSessions(request: { query: string; sessionFilters: [{ kind: "id"; values: string[] }]; cursor?: string },
    options: { signal: AbortSignal }): Promise<{ items: readonly { header: { id: string } }[]; nextCursor?: string }>;
}

export interface SessionServiceOptions {
  scopedSearch?: ScopedSessionSearch | undefined;
  maxMessages?: number;
  now?: () => number;
  /** Historical title recovery is only requested for a visible page. */
  summaryEnricher?: {
    enrich(items: readonly SessionSummary[]): Promise<{ items: SessionSummary[]; pending: boolean }>;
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

interface Subscription {
  authorize?: () => void;
  subId: string;
  conn: MobileSink;
  sessionId: string;
  abort: AbortController;
  lastSeq: number | null;
  iterator: AsyncIterator<Record<string, unknown>>;
}

const INTERNAL_WATCH_TTL_MS = 10 * 60_000;
const MAX_INTERNAL_WATCHES = 16;

export class SessionService {
  private readonly controller: SessionControllerLike;
  private readonly options: SessionServiceOptions;
  private listEpoch = 0;
  private rawCache: { epoch: number; expiresAt: number; items: readonly Record<string, unknown>[] } | undefined;
  private rawFlight: { epoch: number; promise: Promise<readonly Record<string, unknown>[]> } | undefined;
  private readonly listSnapshots = new Map<string, ListSnapshot>();
  private readonly searchContinuations = new Map<string, SearchContinuation>();
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly openingFollows = new Map<AbortController, { connectionId: string; sessionId: string }>();
  private readonly lifetime = new AbortController();
  private subscriptionCounter = 0;
  private readonly inFlightPrompts = new Map<string, { contentHash: string; promise: Promise<{ accepted: true }> }>();
  private readonly recentPrompts = new Map<string, { contentHash: string; expiresAt: number }>();
  /** Bridge-owned follow streams used only for settlement evidence (§7.5). */
  private readonly internalWatches = new Map<string, { abort: AbortController; expiresAt: number }>();

  constructor(controller: SessionControllerLike, options: SessionServiceOptions = {}) {
    this.controller = controller;
    this.options = options;
  }

  get scopedSearchAvailable(): boolean {
    return typeof this.options.scopedSearch?.searchSessions === "function";
  }

  private get maxMessages(): number | undefined {
    return this.options.maxMessages;
  }

  private get timeoutMs(): number {
    return this.options.requestTimeoutMs ?? 15_000;
  }

  /**
   * Byte budget for any bridge→phone payload that must stay inside one frame.
   *
   * Leave room for the response envelope and request id overhead.
   */
  private get frameBudgetBytes(): number {
    const limit = this.options.maxFrameBytes ?? DEFAULT_LIMITS.maxFrameBytes;
    return Math.floor(limit * 0.95);
  }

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
  private get snapshotBudgetBytes(): number {
    const openBudget = this.options.snapshotMaxBytes;
    if (openBudget === undefined || openBudget <= 0) return this.frameBudgetBytes;
    return Math.max(16 * 1024, Math.min(this.frameBudgetBytes, Math.floor(openBudget)));
  }

  /** Successful mutations retire scans and cursors before their reply is sent. */
  invalidateList(sessionId?: string): void {
    this.listEpoch += 1;
    this.rawCache = undefined;
    this.rawFlight = undefined;
    for (const [key, snapshot] of this.listSnapshots) {
      if (snapshot.scopeKey === undefined || snapshot.items.some((item) => item.sessionId === sessionId)) this.listSnapshots.delete(key);
    }
    if (sessionId !== undefined) this.options.summaryEnricher?.invalidate?.(sessionId);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /**
   * Share one upstream scan across counts, legacy lists and pages
   * ({@link RAW_LIST_TTL_MS}), so switching workspaces does not rescan.
   */
  private rawList(): Promise<readonly Record<string, unknown>[]> {
    const epoch = this.listEpoch;
    if (this.rawCache?.epoch === epoch && this.rawCache.expiresAt > this.now()) return Promise.resolve(this.rawCache.items);
    if (this.rawFlight?.epoch === epoch) return this.rawFlight.promise;
    const promise = this.controller.list({}, requestSignal(this.timeoutMs)).then(async (value) => {
      // An old in-flight result must neither return nor resurrect pre-mutation rows.
      if (epoch !== this.listEpoch) return this.rawList();
      const items = [...(value.items ?? [])];
      // Cache only under the count cap: an absurd scan is still served, just not
      // retained (see MAX_RAW_LIST_CACHE_ROWS for why this is not a byte bound).
      this.rawCache = items.length > MAX_RAW_LIST_CACHE_ROWS
        ? undefined
        : { epoch, expiresAt: this.now() + RAW_LIST_TTL_MS, items };
      return items;
    }).finally(() => {
      if (this.rawFlight?.promise === promise) this.rawFlight = undefined;
    });
    this.rawFlight = { epoch, promise };
    return promise;
  }

  private organization() {
    const archivedIds = this.options.archivedSessionIds?.() ?? [];
    const pinnedIds = this.options.pinnedSessionIds?.();
    const ownership = this.options.workspaceOwnership?.();
    return { archived: new Set(archivedIds), pinned: pinnedIds === undefined ? undefined : new Set(pinnedIds), pinnedIds, ownership };
  }

  /** Saved manual order for every container present in `items`, when any exists. */
  private savedOrdersFor(items: readonly SessionSummary[]): Record<string, readonly string[]> | undefined {
    const store = this.options.manualOrder;
    if (store === undefined) return undefined;
    const keys = new Set<string>();
    for (const item of items) keys.add(containerKeyFor(item.workspaceId));
    const savedOrders: Record<string, readonly string[]> = {};
    let any = false;
    for (const key of keys) {
      const saved = store.get(key);
      if (saved === undefined) continue;
      savedOrders[key] = saved;
      any = true;
    }
    return any ? savedOrders : undefined;
  }

  /**
   * Project one upstream row for the phone (protocol §5.8.2). Subagent and
   * confirmed blank rows are hidden under every archive mode. Missing blank
   * metadata is unknown and stays visible, just like an explicit false; neither
   * an absent title nor page-only cold-title recovery decides visibility.
   * A known session id remains directly subscribable, including after create.
   */
  private mapVisible(
    row: Record<string, unknown>,
    mode: ArchivedFilter,
    archivedSet: ReadonlySet<string>,
    pinnedSet: ReadonlySet<string> | undefined,
    ownership: Map<string, string> | undefined,
    scope?: SessionListScope,
  ): SessionSummary | undefined {
    const summary = mapSessionSummary(row, ownership?.get(String(row.sessionId)));
    if (summary.origin === "subagent" || summary.blank === true) return undefined;
    if (scope && summary.parentSessionId !== undefined && !scope.canRead(summary.parentSessionId)) delete summary.parentSessionId;
    const archived = archivedSet.has(summary.sessionId);
    if (archived && mode === "hide") return undefined;
    if (!archived && mode === "only") return undefined;
    return {
      ...summary,
      ...(archived ? { archived: true } : {}),
      ...(pinnedSet?.has(summary.sessionId) === true ? { pinned: true } : {}),
    };
  }

  /**
   * List the sessions the phone may see, in the order it shows them (protocol
   * §5.8.2): the pinned block first, then upstream order with each container's
   * saved manual order applied in place.
   */
  async list(args: { archived?: ArchivedFilter } = {}, scope?: SessionListScope): Promise<{ items: SessionSummary[] }> {
    try {
      const items = await this.scopedRows({ archived: args.archived ?? "hide" }, scope);
      scope?.authorize();
      return { items };
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

  private async scopedRows(request: { archived: ArchivedFilter; workspaceId?: string; query?: string }, scope?: SessionListScope): Promise<SessionSummary[]> {
    scope?.authorize();
    const rows = await this.rawList();
    scope?.authorize();
    const state = this.organization();
    const visible: SessionSummary[] = [];
    for (const row of rows) {
      if (scope && (typeof row.sessionId !== "string" || !scope.canRead(row.sessionId))) continue;
      const mapped = this.mapVisible(row, request.archived, state.archived, state.pinned, state.ownership, scope);
      if (mapped === undefined) continue;
      if (request.workspaceId !== undefined && containerKeyFor(mapped.workspaceId) !== request.workspaceId) continue;
      if (request.query && ![mapped.title, mapped.sessionId, mapped.cwd].some((value) => value?.toLocaleLowerCase().includes(request.query!))) continue;
      visible.push(mapped);
    }
    scope?.authorize();
    return projectSessionOrder(visible, state.pinnedIds, this.savedOrdersFor(visible));
  }

  private organizationSignature(items: readonly SessionSummary[], scoped = false): string {
    const state = this.organization();
    if (scoped) {
      const updated = items.map((item) => {
        const { pinned: _pinned, archived: _archived, workspaceId: _workspace, ...rest } = item;
        const workspaceId = state.ownership?.get(item.sessionId) ?? item.workspaceId;
        return {
          ...rest,
          ...(workspaceId === undefined ? {} : { workspaceId }),
          ...(state.archived.has(item.sessionId) ? { archived: true } : {}),
          ...(state.pinned?.has(item.sessionId) ? { pinned: true } : {}),
        };
      });
      return JSON.stringify(projectSessionOrder(updated, state.pinnedIds, this.savedOrdersFor(updated)));
    }
    return JSON.stringify({
      archived: [...state.archived].sort(),
      pinned: state.pinnedIds,
      ownership: [...(state.ownership ?? [])].sort(([left], [right]) => left.localeCompare(right)),
      orders: this.savedOrdersFor(items),
    });
  }

  private validateListPage(args: SessionListPageArgs) {
    const archived = args.archived ?? "hide";
    if (archived !== "hide" && archived !== "show" && archived !== "only") throw new BridgeError("protocol/args-invalid", "invalid archived filter");
    const text = (value: unknown, field: string, max: number): string | undefined => {
      if (value === undefined) return undefined;
      if (typeof value !== "string" || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new BridgeError("protocol/args-invalid", "invalid " + field);
      return value;
    };
    const workspaceId = text(args.workspaceId, "workspaceId", 512);
    const query = args.query === "" ? "" : (text(args.query, "query", 512)?.trim().toLocaleLowerCase() ?? "");
    let cursor: string | undefined;
    try { cursor = text(args.cursor, "cursor", 128); } catch { throw new SessionListCursorError(); }
    if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit <= 0)) throw new BridgeError("protocol/args-invalid", "limit must be a positive integer");
    return { archived, workspaceId, query, cursor, limit: Math.min(args.limit ?? 50, 100), key: JSON.stringify([archived, workspaceId ?? null, query]) };
  }

  /** Stable, bounded snapshots; only this page can trigger cold-title recovery. */
  async listPage(args: SessionListPageArgs = {}, scope?: SessionListScope): Promise<SessionListPageValue> {
    scope?.authorize();
    const request = this.validateListPage(args);
    const key = JSON.stringify([request.key, scope?.key, scope?.authorizationRevision]);
    for (const [id, snapshot] of this.listSnapshots) if (snapshot.expiresAt <= this.now()) this.listSnapshots.delete(id);
    let snapshot: ListSnapshot;
    let snapshotId: string;
    let offset = 0;
    if (request.cursor !== undefined) {
      const found = [...this.listSnapshots].find(([, candidate]) => candidate.cursors.has(request.cursor!));
      if (found === undefined) throw new SessionListCursorError();
      [snapshotId, snapshot] = found;
      offset = snapshot.cursors.get(request.cursor)!;
      if (snapshot.key !== key) throw new SessionListCursorError();
    } else {
      const items = await this.scopedRows(request, scope);
      scope?.authorize();
      snapshotId = randomBytes(18).toString("base64url");
      snapshot = { key, scopeKey: scope?.key, connectionId: scope?.connectionId, signature: this.organizationSignature(items, scope !== undefined), epoch: this.listEpoch, expiresAt: this.now() + LIST_SNAPSHOT_TTL_MS, items, cursors: new Map() };
      // Other recipients' paging must not evict this recipient's cursors.
      const recipientSnapshots = [...this.listSnapshots].filter(([, candidate]) => candidate.scopeKey === scope?.key);
      if (recipientSnapshots.length >= MAX_LIST_SNAPSHOTS) this.listSnapshots.delete(recipientSnapshots[0][0]);
      this.listSnapshots.set(snapshotId, snapshot);
    }
    const checkSnapshot = async (): Promise<void> => {
      scope?.authorize();
      const restart = () => {
        this.listSnapshots.delete(snapshotId);
        throw new SessionListCursorError();
      };
      if (scope && snapshot.items.some((item) => !scope.canRead(item.sessionId))) restart();
      if (snapshot.epoch !== this.listEpoch) {
        if (!scope) restart();
        // A host-global mutation may concern an inaccessible session. Recheck
        // the scoped projection without revealing the global invalidation.
        const current = await this.scopedRows(request, scope);
        if (JSON.stringify(current) !== JSON.stringify(snapshot.items)) restart();
        snapshot.epoch = this.listEpoch;
      }
      scope?.authorize();
      if (this.listSnapshots.get(snapshotId) !== snapshot || snapshot.expiresAt <= this.now() || snapshot.signature !== this.organizationSignature(snapshot.items, scope !== undefined)) restart();
    };
    await checkSnapshot();
    scope?.authorize();
    let items = snapshot.items.slice(offset, offset + request.limit);
    let titlesPending = false;
    if (items.length > 0 && this.options.summaryEnricher !== undefined) {
      const enriched = await this.options.summaryEnricher.enrich(items);
      titlesPending = enriched.pending;
      const byId = new Map(enriched.items.map((item) => [item.sessionId, item]));
      // Enrichment may fill a title, but can never replace upstream titles or the
      // authoritative blank, archive, ownership, origin and pin projection. Its
      // page-only log observations must not change membership or totals that
      // legacy lists, search and workspace counts derive without cold-log scans.
      items = items.map((item) => {
        const title = item.title?.trim() ? item.title : byId.get(item.sessionId)?.title;
        return title === undefined ? item : { ...item, title };
      });
    }
    await checkSnapshot();
    scope?.authorize();
    items = items.map(boundSummary);
    let nextCursor = randomBytes(24).toString("base64url");
    const response = (): SessionListPageValue => ({
      items,
      hasMore: offset + items.length < snapshot.items.length,
      total: snapshot.items.length,
      ...(offset + items.length < snapshot.items.length ? { nextCursor } : {}),
      ...(titlesPending ? { titlesPending: true } : {}),
    });
    while (items.length > 1 && byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: response() }) > this.frameBudgetBytes) items = items.slice(0, -1);
    if (byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: response() }) > this.frameBudgetBytes) throw new BridgeError("transport/frame-too-large", "session summary cannot fit the list page budget");
    nextCursor = [...snapshot.cursors].find(([, position]) => position === offset + items.length)?.[0] ?? nextCursor;
    const result = response();
    if (result.nextCursor !== undefined) snapshot.cursors.set(result.nextCursor, offset + items.length);
    return result;
  }

  /**
   * Visible sessions under the DEFAULT filter — the source for `workspace/list`
   * counts (§5.8.1). `workspace/list` carries no `archived` argument, so its
   * counts describe what a client that never sends the field sees; that keeps
   * them consistent with the list every v1 client gets.
   */
  async listVisible(scope?: SessionListScope): Promise<SessionSummary[]> {
    const { items } = await this.list({}, scope);
    scope?.authorize();
    return items;
  }

  /**
   * Search keeps the upstream relevance order (protocol §5.8.2): visibility and
   * the `archived`/`pinned` flags apply, but neither the pinned block nor a
   * saved manual order is projected onto a relevance ranking.
   */
  async search(args: { query: string; archived?: ArchivedFilter; cursor?: string }, scope?: SessionListScope): Promise<SearchPage> {
    const mode = args.archived ?? "hide";
    try {
      if (scope) return await this.searchScoped(args.query, mode, args.cursor, scope);
      const [value, rows] = await Promise.all([
        this.controller.search({ query: args.query }, requestSignal(this.timeoutMs)),
        this.rawList(),
      ]);
      // The legacy search returns {sessionId, snippet}, not full summary rows.
      const summaries = new Map(rows.map((row) => [String(row.sessionId), row]));
      const state = this.organization();
      const items: SessionSummary[] = [];
      for (const match of value.items ?? []) {
        const row = summaries.get(String(match.sessionId));
        if (row === undefined) continue;
        const mapped = this.mapVisible(row, mode, state.archived, state.pinned, state.ownership);
        if (mapped !== undefined) items.push(mapped);
      }
      return { items, hasMore: value.hasMore };
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

  private async searchVisible(mode: ArchivedFilter, scope: SessionListScope): Promise<Map<string, SessionSummary>> {
    const rows = await this.rawList();
    scope.authorize();
    const state = this.organization();
    const visible = new Map<string, SessionSummary>();
    for (const row of rows) {
      if (typeof row.sessionId !== "string" || !scope.canRead(row.sessionId)) continue;
      const item = this.mapVisible(row, mode, state.archived, state.pinned, state.ownership, scope);
      if (item !== undefined) visible.set(item.sessionId, item);
    }
    return visible;
  }

  private async searchProviderPage(search: ScopedSessionSearch, query: string, ids: string[], scope: SessionListScope,
    position: SearchProviderPosition): Promise<{ ids: string[]; position: SearchProviderPosition }> {
    const allowed = new Set(ids);
    const signal = requestSignal(this.timeoutMs);
    const getPage = async (cursor: string | undefined) => {
      scope.authorize();
      const page = await search.searchSessions({ query, sessionFilters: [{ kind: "id", values: ids }], ...(cursor === undefined ? {} : { cursor }) }, { signal });
      scope.authorize();
      const matches = page.items.map(({ header }) => header.id);
      if (matches.some((id) => !allowed.has(id) || !scope.canRead(id)) || (page.nextCursor !== undefined && (matches.length === 0 || page.nextCursor === cursor))) {
        throw new BridgeError("internal/upstream-error", "invalid scoped session search result");
      }
      return { matches, cursor: page.nextCursor };
    };
    try {
      let page;
      try {
        page = await getPage(position.cursor);
      } catch (error) {
        if (position.cursor === undefined || asDetails(error)?.code !== "SESSION_QUERY_STALE_CURSOR") throw error;
        // The host SQLite provider uses a host-wide corpus revision. Recover
        // against the authorized prefix so unrelated writes cannot reset paging.
        let rebuilt: SearchProviderPosition = { cursor: undefined, count: 0, digest: "" };
        do {
          const prefix = await getPage(rebuilt.cursor);
          rebuilt = advanceSearchPosition(rebuilt, prefix.matches, prefix.cursor);
        } while (rebuilt.count < position.count && rebuilt.cursor !== undefined);
        if (rebuilt.count !== position.count || rebuilt.digest !== position.digest) throw new SessionSearchCursorError();
        if (rebuilt.cursor === undefined) return { ids: [], position: rebuilt };
        page = await getPage(rebuilt.cursor);
      }
      return { ids: page.matches, position: advanceSearchPosition(position, page.matches, page.cursor) };
    } catch (error) {
      scope.authorize();
      if (error instanceof BridgeError) throw error;
      const code = asDetails(error)?.code;
      if (code === "SESSION_QUERY_INVALID_QUERY") throw new BridgeError("protocol/args-invalid", "invalid session search query");
      if (code === "SESSION_QUERY_INVALID_CURSOR" || code === "SESSION_QUERY_STALE_CURSOR") throw new SessionSearchCursorError();
      throw new BridgeError("internal/upstream-error", "scoped session search failed");
    }
  }

  private async searchScoped(query: string, mode: ArchivedFilter, cursor: string | undefined, scope: SessionListScope): Promise<SearchPage> {
    scope.authorize();
    if (!query.trim() || query.includes("\0")) throw new BridgeError("protocol/args-invalid", "invalid session search query");
    const search = this.options.scopedSearch;
    if (typeof search?.searchSessions !== "function") throw new BridgeError("protocol/unknown-method");
    const visible = await this.searchVisible(mode, scope);
    const ids = [...visible.keys()].sort();
    const scopeKey = createHash("sha256").update(JSON.stringify([scope.key, scope.authorizationRevision, query, mode, ids])).digest("base64url");
    for (const [token, prior] of this.searchContinuations) if (prior.expiresAt <= this.now()) this.searchContinuations.delete(token);
    const prior = cursor === undefined ? undefined : this.searchContinuations.get(cursor);
    if (cursor !== undefined && prior?.key !== scopeKey) throw new SessionSearchCursorError();
    if (ids.length === 0) return { items: [], hasMore: false };
    let current = visible;
    let resultIds = prior?.remainingIds ?? [];
    let position = prior?.position ?? { cursor: undefined, count: 0, digest: "" };
    if (resultIds.length === 0) {
      const page = await this.searchProviderPage(search, query, ids, scope, position);
      current = await this.searchVisible(mode, scope);
      if (current.size !== visible.size || ids.some((id) => !current.has(id))) throw new SessionSearchCursorError();
      resultIds = page.ids;
      position = page.position;
    }
    scope.authorize();
    const items = resultIds.map((id) => {
      const item = current.get(id);
      if (!item || !scope.canRead(id)) throw new BridgeError("internal/upstream-error", "invalid scoped session search result");
      return boundSummary(item);
    });
    const nextCursor = randomBytes(24).toString("base64url");
    const result = (size: number): SearchPage => {
      const hasMore = size < items.length || position.cursor !== undefined;
      return { items: items.slice(0, size), hasMore, ...(hasMore ? { nextCursor } : {}) };
    };
    let size = items.length;
    let page = result(size);
    while (byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: page }) > this.frameBudgetBytes) {
      if (size <= 1) throw new BridgeError("transport/frame-too-large", "session summary cannot fit the search page budget");
      page = result(--size);
    }
    if (page.nextCursor) {
      const existing = [...this.searchContinuations].filter(([, continuation]) => continuation.scopeKey === scope.key);
      if (existing.length >= MAX_LIST_SNAPSHOTS) this.searchContinuations.delete(existing[0][0]);
      this.searchContinuations.set(nextCursor, {
        key: scopeKey, scopeKey: scope.key, connectionId: scope.connectionId, expiresAt: this.now() + LIST_SNAPSHOT_TTL_MS,
        position, remainingIds: resultIds.slice(size),
      });
    }
    return page;
  }

  async create(args: { workspaceId?: string; cwd?: string; agentPreset?: string }, preserveCandidate = false, authorize?: () => void): Promise<{ sessionId: string; agentPreset?: string; workspaceId?: string }> {
    if (args.workspaceId !== undefined && args.cwd !== undefined) {
      // Official create rejects both (implementation-facts.md §L3); fail locally
      // so the phone gets protocol/args-invalid instead of a gateway/bad-request.
      throw new BridgeError("protocol/args-invalid", "workspaceId and cwd are mutually exclusive");
    }
    try {
      const request: Record<string, unknown> = {};
      if (args.workspaceId !== undefined) request.workspaceId = args.workspaceId;
      if (args.cwd !== undefined) request.cwd = args.cwd;
      if (args.agentPreset !== undefined) request.agentPreset = args.agentPreset;
      authorize?.();
      const value = await this.controller.create(request);
      this.invalidateList(value.sessionId);
      authorize?.();
      return {
        sessionId: value.sessionId,
        ...(value.agentPreset === undefined ? {} : { agentPreset: value.agentPreset }),
        ...(args.workspaceId === undefined ? {} : { workspaceId: args.workspaceId }),
      };
    } catch (error) {
      const mapped = mapCreateError(error);
      throw preserveCandidate ? scopedCreationError(error, mapped) : mapped;
    }
  }

  async rename(args: { sessionId: string; title: string }, authorize?: () => void): Promise<{ title: string; seq: number }> {
    try {
      authorize?.();
      const value = await this.controller.rename({ sessionId: args.sessionId, title: args.title });
      this.invalidateList(args.sessionId);
      authorize?.();
      return value;
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

  async fork(args: { sessionId: string; atSeq?: number; allowMigration?: boolean }, preserveCandidate = false): Promise<{ sessionId: string }> {
    try {
      const request: { sessionId: string; atSeq?: number; allowMigration?: boolean } = { sessionId: args.sessionId };
      if (args.atSeq !== undefined) request.atSeq = args.atSeq;
      if (args.allowMigration !== undefined) request.allowMigration = args.allowMigration;
      const value = await this.controller.fork(request);
      this.invalidateList(value.sessionId);
      return value;
    } catch (error) {
      const mapped = mapUpstreamError(error);
      throw preserveCandidate ? scopedCreationError(error, mapped) : mapped;
    }
  }

  async page(args: { sessionId: string; throughSeq?: number; beforeSeq?: number; maxMessages?: number; turnWindow?: unknown }): Promise<{ records: SessionRecord[]; hasMore: boolean }> {
    try {
      const request: Record<string, unknown> = {
        address: { kind: "session", sessionId: args.sessionId },
      };
      if (args.throughSeq !== undefined) request.throughSeq = args.throughSeq;
      if (args.beforeSeq !== undefined) request.beforeSeq = args.beforeSeq;
      if (args.maxMessages !== undefined) request.maxMessages = args.maxMessages;
      if (args.turnWindow !== undefined) request.turnWindow = args.turnWindow;
      const value = await this.controller.page(request, requestSignal(this.timeoutMs));
      // `session/history` is the path the phone uses to read back a window that
      // was trimmed from the snapshot, so it must obey the frame budget or the
      // recovery itself aborts the connection. It deliberately uses the FRAME
      // ceiling, not the smaller interactive-open budget: paging is an explicit
      // "load more" the user asked for, and shrinking it would just make the
      // same scroll-back need more round trips.
      const records = fitPageToBudget([...value.records], this.frameBudgetBytes);
      return { records, hasMore: value.hasMore || records.length < value.records.length };
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

  async projections(args: { sessionId: string }): Promise<unknown> {
    try {
      return await this.controller.projections({ sessionId: args.sessionId }, requestSignal(this.timeoutMs));
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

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
  async updateQueue(args: { sessionId: string; itemId: string; action: QueueItemAction }, authorize?: () => void): Promise<{ accepted: true }> {
    const controller = this.controller;
    if (typeof controller.updateQueue !== "function") throw new BridgeError("protocol/unknown-method", "this host does not support queue updates");
    try {
      authorize?.();
      const value = await controller.updateQueue({ sessionId: args.sessionId, itemId: args.itemId, action: args.action });
      // A queue mutation changes what the session list should show (a queued
      // turn may have been cancelled), but it does not change chat history, so
      // only the list cache is retired.
      this.invalidateList(args.sessionId);
      authorize?.();
      if (authorize && value?.accepted !== true) throw new BridgeError("operation/unknown");
      return { accepted: true };
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

  /** Prompt with bridge-side in-flight coalescing keyed by (sessionId, requestId). */
  async prompt(args: {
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
  }, authorize?: () => void): Promise<{ accepted: true; duplicate?: boolean }> {
    authorize?.();
    const key = (authorize ? "guarded\u0000" : "") + args.sessionId + "\u0000" + args.requestId;
    const hashMaterial = args.contentHashMaterial === undefined ? promptHashMaterial(args.content) : args.contentHashMaterial;
    const contentHash = JSON.stringify({ mode: args.mode, content: hashMaterial, clientTimeZone: args.clientTimeZone ?? null });
    const recent = this.recentPrompts.get(key);
    if (recent !== undefined) {
      if (recent.expiresAt <= Date.now()) {
        this.recentPrompts.delete(key);
      } else {
        if (recent.contentHash !== contentHash) throw new BridgeError("session/request-id-conflict");
        return { accepted: true, duplicate: true };
      }
    }
    const existing = this.inFlightPrompts.get(key);
    if (existing !== undefined) {
      if (existing.contentHash !== contentHash) throw new BridgeError("session/request-id-conflict");
      const value = await existing.promise;
      authorize?.();
      if (authorize && value?.accepted !== true) throw new BridgeError("operation/unknown");
      return { accepted: true, duplicate: true };
    }
    authorize?.();
    const promise = this.controller.prompt(
      {
        requestId: args.requestId,
        sessionId: args.sessionId,
        mode: args.mode,
        content: args.content,
        ...(args.clientTimeZone === undefined ? {} : { clientTimeZone: args.clientTimeZone }),
      },
      requestSignal(60_000),
    );
    this.inFlightPrompts.set(key, { contentHash, promise });
    try {
      const value = await promise;
      this.invalidateList(args.sessionId);
      authorize?.();
      if (authorize && value?.accepted !== true) throw new BridgeError("operation/unknown");
      // Keep a short accepted-idempotency window so a retry with different
      // content cannot slip past DSH's accepted-message dedupe by requestId.
      this.recentPrompts.set(key, { contentHash, expiresAt: Date.now() + 60_000 });
      if (this.recentPrompts.size > 2000) {
        const first = this.recentPrompts.keys().next().value;
        if (first !== undefined) this.recentPrompts.delete(first);
      }
      return { accepted: true };
    } catch (error) {
      throw mapUpstreamError(error);
    } finally {
      if (this.inFlightPrompts.get(key)?.promise === promise) this.inFlightPrompts.delete(key);
    }
  }

  async cancel(args: { sessionId: string }, authorize?: () => void): Promise<{ accepted: true }> {
    try {
      authorize?.();
      const value = this.controller.cancel({ sessionId: args.sessionId });
      if (authorize && value?.accepted !== true) throw new BridgeError("operation/unknown");
      return { accepted: true };
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

  async resolveAgent(sessionId: string): Promise<unknown> {
    try {
      const result = await this.controller.resolveAgent(sessionId);
      if ("agent" in result) return result.agent;
      throw new BridgeError("session/not-found", result.error.message ?? "agent unavailable");
    } catch (error) {
      throw mapUpstreamError(error);
    }
  }

  /** Open a follow stream; resolves with the opening snapshot and then pumps frames. */
  async subscribe(conn: MobileSink, args: MethodArgsMap["session/subscribe"], authorize?: () => void): Promise<MethodValueMap["session/subscribe"]> {
    authorize?.();
    if (this.lifetime.signal.aborted) throw new BridgeError("interaction/unavailable", "bridge is stopping");
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, this.lifetime.signal, ...(conn.signal ? [conn.signal] : [])]);
    // Connection cleanup must see follows that are still awaiting their opening
    // snapshot, before a public subscription id exists.
    this.openingFollows.set(abort, { connectionId: conn.id, sessionId: args.sessionId });
    const request: Record<string, unknown> = {
      address: { kind: "session", sessionId: args.sessionId },
      assistantStream: args.assistantStream !== false,
    };
    const maxMessages = args.maxMessages ?? this.maxMessages;
    if (maxMessages !== undefined) request.maxMessages = maxMessages;
    if (args.turnWindow !== undefined) request.turnWindow = args.turnWindow;
    let iterator: AsyncIterator<Record<string, unknown>> | undefined;
    let registered = false;
    const closeIterator = () => {
      try { void Promise.resolve(iterator?.return?.()).catch(() => undefined); } catch { /* Best-effort upstream cleanup. */ }
    };
    signal.addEventListener("abort", closeIterator, { once: true });
    try {
      iterator = this.controller.follow(request, signal)[Symbol.asyncIterator]();
      if (signal.aborted) throw new BridgeError("interaction/unavailable", "follow is no longer active");
      const first = await withTimeout(iterator.next(), this.timeoutMs, "session/subscribe snapshot");
      authorize?.();
      if (this.lifetime.signal.aborted) throw new BridgeError("interaction/unavailable", "bridge is stopping");
      if (signal.aborted) throw new BridgeError("interaction/unavailable", "follow is no longer active");
      if (first.done === true || typeof first.value !== "object" || first.value === null) {
        throw new BridgeError("session/history-unavailable", "follow stream ended before its snapshot");
      }
      const frame = first.value as Record<string, unknown>;
      if (frame.type !== "snapshot") throw new BridgeError("internal/upstream-error", "follow stream did not open with a snapshot");
    this.subscriptionCounter += 1;
    const subId = "s" + this.subscriptionCounter + "_" + Math.random().toString(36).slice(2, 8);
    const rawSnapshot: SessionSnapshot = {
      header: frame.header,
      cursor: Number(frame.cursor ?? 0),
      records: (frame.records ?? []) as SessionRecord[],
      hasMore: Boolean(frame.hasMore),
      projections: (frame.projections ?? {}) as Record<string, unknown>,
      ...(frame.assistantStream === undefined ? {} : { assistantStream: frame.assistantStream as SessionSnapshot["assistantStream"] }),
    };
    // A window DSH sizes in *messages* can carry megabytes of durable events;
    // an unfittable `res` frame would abort the connection (4006) instead of
    // failing one call, so degrade the window here (see fitSnapshotToBudget).
    const snapshot = fitSnapshotToBudget(subId, rawSnapshot, this.snapshotBudgetBytes, this.options.log);
    const value = this.subscriptionValue(subId, snapshot, args);
    authorize?.();
    if (signal.aborted) throw new BridgeError("interaction/unavailable", "follow is no longer active");
    const subscription: Subscription = { subId, conn, sessionId: args.sessionId, abort, lastSeq: snapshot.cursor, iterator, authorize };
    this.subscriptions.set(subId, subscription);
    registered = true;
    // The opening res frame must reach the phone before any event/assistant frame.
    setImmediate(() => {
      void this.pump(subscription);
    });
    return value;
    } catch (error) {
      throw mapUpstreamError(error);
    } finally {
      this.openingFollows.delete(abort);
      if (!registered) {
        abort.abort();
        signal.removeEventListener("abort", closeIterator);
      }
    }
  }

  private subscriptionValue(subId: string, snapshot: SessionSnapshot, { sessionId, resume }: MethodArgsMap["session/subscribe"]): MethodValueMap["session/subscribe"] {
    const { records } = snapshot;
    const full = { subId, snapshot };
    if (!resume || resume.count > records.length) return full;
    // Compare only after clipping. Matching cursors alone cannot prove an identical record window.
    const digest = (rows: SessionRecord[]) => createHash("sha256").update(sessionResumeInput(sessionId, rows)).digest("hex");
    if (digest(records.slice(0, resume.count)) !== resume.digest) return full;
    const resumedDigest = resume.count === records.length ? resume.digest : digest(records);
    const value = { subId, resumedDigest, snapshot: { ...snapshot, records: records.slice(resume.count) } };
    return byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value }) <= this.snapshotBudgetBytes ? value : full;
  }

  private canPublish(subscription: Subscription): boolean {
    if (subscription.abort.signal.aborted || subscription.conn.signal?.aborted || this.lifetime.signal.aborted) return false;
    try {
      subscription.authorize?.();
      return true;
    } catch {
      subscription.abort.abort();
      return false;
    }
  }

  private async pump(subscription: Subscription): Promise<void> {
    try {
      while (this.canPublish(subscription)) {
        const next = await subscription.iterator.next();
        if (!this.canPublish(subscription)) break;
        if (next.done === true) {
          this.sendSubEnd(subscription, "unsubscribed");
          break;
        }
        const frame = next.value;
        if (frame.type === "event") {
          const event = frame.event as RawSessionEvent;
          if (typeof event?.seq === "number") {
            if (subscription.lastSeq !== null && event.seq !== subscription.lastSeq + 1) {
              this.sendSubEnd(subscription, "resync-required");
              break;
            }
            subscription.lastSeq = event.seq;
          }
          // Prompt admission can finish before the host starts its first turn.
          // A refresh in between may cache blank:true, so the live transition
          // must retire that scan as well; it never triggers a cold-log read.
          if (event.type === "turn/start") this.invalidateList(subscription.sessionId);
          this.options.onSessionEvent?.(subscription.sessionId, event);
          const eventFrame = this.fitEventFrame(subscription, event);
          if (!this.canPublish(subscription)) break;
          if (!subscription.conn.send(eventFrame)) {
            subscription.abort.abort();
            break;
          }
        } else if (frame.type === "assistant-stream") {
          const assistantFrame = makeAssistantFrame({
            subId: subscription.subId,
            sessionId: subscription.sessionId,
            frame: frame.frame as AssistantInnerFrame,
          });
          if (!this.canPublish(subscription)) break;
          if (!subscription.conn.send(assistantFrame)) {
            subscription.abort.abort();
            break;
          }
        }
      }
    } catch (error) {
      if (this.canPublish(subscription)) {
        const wire = toWireError(mapUpstreamError(error));
        subscription.conn.send(makeSubEnd({ subId: subscription.subId, reason: "error", message: wire.message }));
      }
    } finally {
      this.subscriptions.delete(subscription.subId);
    }
  }

  private sendSubEnd(subscription: Subscription, reason: "unsubscribed" | "resync-required" | "error"): void {
    if (subscription.conn.send(makeSubEnd({ subId: subscription.subId, reason }))) {
      // Keep the pump exiting; the client re-subscribes.
    }
  }

  /**
   * Build one live `event` frame under the same byte budget the transport
   * enforces. A single durable event can exceed the whole limit on its own
   * (a large tool result, a big `request/header`); sending it unclipped would
   * abort the connection, so the leaves are tightened until it fits.
   */
  private fitEventFrame(subscription: Subscription, event: RawSessionEvent): EventFrame {
    const build = (candidate: RawSessionEvent, truncated: boolean): EventFrame =>
      makeEventFrame({
        subId: subscription.subId,
        sessionId: subscription.sessionId,
        seq: typeof event.seq === "number" ? event.seq : -1,
        event: candidate,
        ...(truncated ? { truncated: true } : {}),
      });
    const sizeOf = (frame: OutboundFrame): number => utf8(encodeFrame(frame)).length;
    const budget = this.snapshotBudgetBytes;

    const clipped = truncateEventLeaves(event);
    const frame = build(clipped.event, clipped.truncated);
    if (sizeOf(frame) <= budget) return frame;

    const originalBytes = utf8(JSON.stringify(event)).length;
    let low = 0;
    let high = 128 * 1024;
    let best = build(truncateEventLeaves(event, 0).event, true);
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const probe = build(truncateEventLeaves(event, mid).event, true);
      if (sizeOf(probe) <= budget) {
        best = probe;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    this.options.log?.(
      "warn",
      "session event seq=" + String(event.seq ?? "?") + " (" + originalBytes + "B) clipped to fit the frame budget",
    );
    return { ...best, originalBytes };
  }

  unsubscribe(connId: string, subId: string): Record<string, never> {
    const subscription = this.subscriptions.get(subId);
    if (subscription === undefined || subscription.conn.id !== connId || !this.canPublish(subscription)) throw new BridgeError("stream/unknown-subscription");
    subscription.abort.abort();
    this.subscriptions.delete(subId);
    subscription.conn.send(makeSubEnd({ subId, reason: "unsubscribed" }));
    return {};
  }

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
  async watchInternal(sessionId: string): Promise<void> {
    const existing = this.internalWatches.get(sessionId);
    if (existing !== undefined) {
      existing.expiresAt = Date.now() + INTERNAL_WATCH_TTL_MS;
      return;
    }
    if (this.internalWatches.size >= MAX_INTERNAL_WATCHES) {
      // Evict the watch closest to expiry rather than refusing: the newest
      // pending is the one the user is about to act on.
      let oldestKey: string | undefined;
      let oldest = Number.POSITIVE_INFINITY;
      for (const [key, watch] of this.internalWatches) {
        if (watch.expiresAt < oldest) {
          oldest = watch.expiresAt;
          oldestKey = key;
        }
      }
      if (oldestKey !== undefined) this.stopInternalWatch(oldestKey);
    }
    const abort = new AbortController();
    const sink: MobileSink = {
      id: "internal:" + sessionId,
      send: () => true,
    };
    this.internalWatches.set(sessionId, { abort, expiresAt: Date.now() + INTERNAL_WATCH_TTL_MS });
    try {
      await this.subscribe(sink, { sessionId, assistantStream: false, maxMessages: 1 });
    } catch (error) {
      this.internalWatches.delete(sessionId);
      throw mapUpstreamError(error);
    }
  }

  private stopInternalWatch(sessionId: string): void {
    const watch = this.internalWatches.get(sessionId);
    if (watch === undefined) return;
    watch.abort.abort();
    this.internalWatches.delete(sessionId);
    for (const [subId, subscription] of [...this.subscriptions]) {
      if (subscription.conn.id === "internal:" + sessionId) {
        subscription.abort.abort();
        this.subscriptions.delete(subId);
      }
    }
  }

  /** Drop expired internal watches (called by the bridge maintenance timer). */
  maintainInternalWatches(): void {
    const now = Date.now();
    for (const [sessionId, watch] of [...this.internalWatches]) {
      if (watch.expiresAt <= now) this.stopInternalWatch(sessionId);
    }
  }

  closeConnection(connId: string): void {
    this.retireConnectionSessions(connId);
  }

  retireSession(connId: string, sessionId: string): void {
    this.retireConnectionSessions(connId, sessionId);
  }

  private retireConnectionSessions(connId: string, sessionId?: string): void {
    for (const [abort, opening] of this.openingFollows) {
      if (opening.connectionId !== connId || (sessionId !== undefined && opening.sessionId !== sessionId)) continue;
      abort.abort();
      this.openingFollows.delete(abort);
    }
    for (const subscription of this.subscriptions.values()) {
      if (subscription.conn.id !== connId || (sessionId !== undefined && subscription.sessionId !== sessionId)) continue;
      subscription.abort.abort();
      this.subscriptions.delete(subscription.subId);
    }
    for (const [key, snapshot] of this.listSnapshots) {
      if ((snapshot.connectionId ?? snapshot.scopeKey) !== connId) continue;
      if (sessionId === undefined || snapshot.items.some((item) => item.sessionId === sessionId)) this.listSnapshots.delete(key);
    }
    for (const [cursor, continuation] of this.searchContinuations) {
      if ((continuation.connectionId ?? continuation.scopeKey) === connId) this.searchContinuations.delete(cursor);
    }
  }

  /** Abort both phone subscriptions and internal settlement watches on unload. */
  dispose(): void {
    this.lifetime.abort();
    for (const abort of this.openingFollows.keys()) abort.abort();
    this.openingFollows.clear();
    this.searchContinuations.clear();
    for (const subscription of this.subscriptions.values()) subscription.abort.abort();
    this.subscriptions.clear();
    for (const watch of this.internalWatches.values()) watch.abort.abort();
    this.internalWatches.clear();
  }

  /** Current open subscription ids (diagnostics/tests). */
  activeSubscriptionIds(): string[] {
    return [...this.subscriptions.keys()];
  }
}

export type { ResFrame };

/**
 * DSH session adapter: maps mobile/v2 session methods onto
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
  utf8,
  DEFAULT_LIMITS,
  isPlatformSessionId,
  type ArchivedFilter,
  type AssistantInnerFrame,
  type EventFrame,
  type OutboundFrame,
  type RawSessionEvent,
  type ResFrame,
  type SessionRecord,
  type SessionSnapshot,
  type SessionSummary,
  type SessionListPageArgs,
  type SessionListPageValue,
  type ImageMediaType,
  type QueueItemAction,
} from "@dsh-mobile/protocol";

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
export type DsPromptContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: ImageMediaType; data: string; name?: string }
  | { type: "file"; receiptId: string };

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

function requestSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

/** Bounds for bridge-owned settlement-evidence follows (see watchInternal). */
const INTERNAL_WATCH_TTL_MS = 10 * 60_000;
const MAX_INTERNAL_WATCHES = 16;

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
export const RAW_LIST_TTL_MS = 30_000;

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
export const MAX_RAW_LIST_CACHE_ROWS = 20_000;

/**
 * Lifetime of one list snapshot — the immutable `items` a cursor pages through.
 *
 * This outlives {@link RAW_LIST_TTL_MS} on purpose and stays correct: the
 * snapshot owns a private copy of the rows, so paging never re-reads the scan
 * cache, and `snapshot.epoch` retires it the moment `invalidateList()` bumps
 * `listEpoch`, so a mutation can never be paged past. The window only bounds how
 * long a user may keep scrolling a list they already opened.
 */
export const LIST_SNAPSHOT_TTL_MS = 60_000;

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
export const MAX_LIST_SNAPSHOTS = 32;

const KNOWN_SESSION_CODES = new Set([
  "session/not-found",
  "session/agent-busy",
  "session/attachment-invalid",
  "session/create-failed",
  "session/fork-failed",
  "session/rename-failed",
  "session/stop-failed",
  "session/history-unavailable",
  "session/projection-unsupported",
  /**
   * Pending-inbox mutation (protocol §5.13). Both already exist verbatim on the
   * phone's wire vocabulary (errors.ts), so they pass through unmapped and keep
   * their structured `details` (`{itemId}`) below.
   */
  "session/queue-item-not-found",
  "session/steer-unavailable",
]);

/**
 * Codes whose upstream `details` the phone actually uses.
 *
 * Every other mapped code drops details: the upstream payload is a Host-internal
 * structure and the phone renders a localized string anyway. The queue codes are
 * the exception because `itemId` is what lets the phone reconcile the exact
 * optimistic row instead of flushing the whole queue on one stale item.
 */
const DETAILED_SESSION_CODES = new Set([
  "session/queue-item-not-found",
  "session/steer-unavailable",
]);

export function mapUpstreamError(error: unknown): BridgeError {
  if (error instanceof BridgeError) return error;
  const candidate = error as { code?: unknown; name?: unknown; message?: unknown; details?: unknown };
  const message = typeof candidate?.message === "string" ? candidate.message : String(error);
  if (candidate?.name === "ApiSessionNotFound") return new BridgeError("session/not-found", message);
  if (typeof candidate?.code === "string") {
    if (KNOWN_SESSION_CODES.has(candidate.code)) {
      return DETAILED_SESSION_CODES.has(candidate.code)
        ? new BridgeError(candidate.code, message, asDetails(candidate.details))
        : new BridgeError(candidate.code, message);
    }
    if (candidate.code === "session/writer-held") return new BridgeError("session/agent-busy", message);
    if (candidate.code.startsWith("session/")) return new BridgeError("internal/upstream-error", candidate.code + ": " + message);
  }
  return new BridgeError("internal/upstream-error", message);
}

/**
 * Create-specific mapping: the Workspace verbs a create can fail through must
 * stay distinguishable on the phone (protocol §5.9.3), because each one needs a
 * different user action — refresh workspaces, fix host config, or nothing.
 */
export function mapCreateError(error: unknown): BridgeError {
  const candidate = error as { code?: unknown; details?: unknown; message?: unknown };
  const message = typeof candidate?.message === "string" ? candidate.message : String(error);
  switch (candidate?.code) {
    case "workspace/not-found":
      return new BridgeError("workspace/not-found", message, asDetails(candidate.details));
    case "session/workspace-attach-failed":
      // The session exists but was not accounted: the phone must be able to say
      // "created, but it landed in Ungrouped" instead of "create failed".
      return new BridgeError("workspace/attach-failed", message, asDetails(candidate.details));
    case "gateway/bad-request":
      return new BridgeError("protocol/args-invalid", message);
    default:
      return mapUpstreamError(error);
  }
}

function asDetails(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const hostCreationCandidates = new WeakMap<object, string>();

/** Internal candidate for reconciliation. A Host failure is never completion evidence. */
export function hostCreationErrorSessionId(error: unknown): string | null {
  return error && typeof error === "object" ? hostCreationCandidates.get(error) ?? null : null;
}

function scopedCreationError(error: unknown, mapped: BridgeError): BridgeError {
  const failure = asDetails(error);
  if (failure?.code !== "session/workspace-attach-failed") return mapped;
  const sessionId = asDetails(failure.details)?.sessionId;
  const sanitized = new BridgeError("workspace/attach-failed");
  if (isPlatformSessionId(sessionId)) hostCreationCandidates.set(sanitized, sessionId);
  return sanitized;
}

/** Bound exceptionally long summaries before measuring a page envelope. */
function boundSummary(item: SessionSummary): SessionSummary {
  return {
    ...item,
    ...(item.title === undefined ? {} : { title: item.title.slice(0, 2048) }),
    ...(item.cwd === undefined ? {} : { cwd: item.cwd.slice(0, 4096) }),
    ...(item.projections === undefined ? {} : { projections: { ...item.projections, values: { title: item.title?.slice(0, 2048) } } }),
  };
}

/**
 * Map one host SessionSummary row to the mobile/v2 projection. Only the title
 * is kept from the official projection block: the full projection hints make a
 * 70-session list exceed the 1 MiB bridge->mobile frame budget.
 */
export function mapSessionSummary(row: Record<string, unknown>, workspaceId?: string): SessionSummary {
  const rawProjections = row.projections as { kind?: unknown; asOfSeq?: unknown; values?: Record<string, unknown> } | undefined;
  const title = rawProjections?.values?.title;
  const projections = rawProjections === undefined
    ? undefined
    : {
        kind: rawProjections.kind === "sequenced" ? "sequenced" : "cached",
        asOfSeq: typeof rawProjections.asOfSeq === "number" ? rawProjections.asOfSeq : 0,
        values: typeof title === "string" ? { title } : {},
      };
  return {
    sessionId: String(row.sessionId),
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof row.running === "boolean" ? { running: row.running } : {}),
    ...(typeof row.blank === "boolean" ? { blank: row.blank } : {}),
    ...(typeof row.updatedAt === "number" ? { updatedAt: row.updatedAt } : {}),
    ...(typeof row.parentSessionId === "string" ? { parentSessionId: row.parentSessionId } : {}),
    ...(row.origin === undefined ? {} : { origin: row.origin }),
    ...(typeof row.cwd === "string" ? { cwd: row.cwd } : {}),
    ...(typeof row.agentAvailable === "boolean" ? { agentAvailable: row.agentAvailable } : {}),
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(projections === undefined ? {} : { projections: projections as Record<string, unknown> }),
  };
}

/**
 * Container key for sessions the workspace registry does not account
 * (docs/shared/protocol.md §5.8.4). These render under "Ungrouped"; they have no
 * workspaceId, yet they still get a bridge-owned manual order of their own, so
 * the sentinel is a first-class container id on the wire.
 */
export const UNGROUPED_CONTAINER_KEY = "__ungrouped__";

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
export function containerKeyFor(workspaceId: string | undefined): string {
  return workspaceId ?? UNGROUPED_CONTAINER_KEY;
}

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
export function effectiveContainerOrder(members: readonly string[], saved: readonly string[] | undefined): string[] {
  if (saved === undefined || saved.length === 0) return [...members];
  const savedIds = new Set(saved);
  const remaining = new Map<string, number>();
  for (const id of members) remaining.set(id, (remaining.get(id) ?? 0) + 1);
  const out: string[] = [];
  for (const id of members) if (!savedIds.has(id)) out.push(id);
  for (const id of saved) {
    const left = remaining.get(id) ?? 0;
    if (left <= 0) continue;
    out.push(id);
    remaining.set(id, left - 1);
  }
  return out;
}

/**
 * DOM-insertBefore-like move inside one container. `beforeSessionId` absent means
 * "move to the end"; an anchor equal to the moved session is a no-op rather than
 * an accidental move to the end.
 */
export function reorderContainer(members: readonly string[], sessionId: string, beforeSessionId: string | undefined): string[] {
  if (beforeSessionId === sessionId) return [...members];
  const without = members.filter((id) => id !== sessionId);
  if (beforeSessionId === undefined) return [...without, sessionId];
  const index = without.indexOf(beforeSessionId);
  if (index === -1) return [...without, sessionId];
  return [...without.slice(0, index), sessionId, ...without.slice(index)];
}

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
export function projectSessionOrder(
  items: readonly SessionSummary[],
  pinnedSessionIds: readonly string[] | undefined,
  savedOrders?: Record<string, readonly string[]> | undefined,
): SessionSummary[] {
  const byId = new Map<string, SessionSummary>();
  for (const item of items) if (!byId.has(item.sessionId)) byId.set(item.sessionId, item);
  const pinned: SessionSummary[] = [];
  const placed = new Set<string>();
  for (const sessionId of pinnedSessionIds ?? []) {
    if (placed.has(sessionId)) continue;
    const item = byId.get(sessionId);
    if (item === undefined) continue;
    placed.add(sessionId);
    pinned.push(item);
  }
  const rest = items.filter((item) => !placed.has(item.sessionId));
  if (savedOrders === undefined || Object.keys(savedOrders).length === 0) return [...pinned, ...rest];
  // The slots each container holds in the upstream remainder, in upstream order.
  const slots = new Map<string, number[]>();
  for (let index = 0; index < rest.length; index += 1) {
    const key = containerKeyFor(rest[index].workspaceId);
    const bucket = slots.get(key);
    if (bucket === undefined) slots.set(key, [index]);
    else bucket.push(index);
  }
  const projected = [...rest];
  for (const [key, positions] of slots) {
    const saved = savedOrders[key];
    if (saved === undefined) continue;
    const members = positions.map((position) => rest[position]);
    const ordered = effectiveContainerOrder(members.map((item) => item.sessionId), saved);
    const pool = new Map<string, SessionSummary[]>();
    for (const item of members) {
      const bucket = pool.get(item.sessionId);
      if (bucket === undefined) pool.set(item.sessionId, [item]);
      else bucket.push(item);
    }
    for (let offset = 0; offset < ordered.length; offset += 1) {
      projected[positions[offset]] = pool.get(ordered[offset])!.shift()!;
    }
  }
  return [...pinned, ...projected];
}

/** Recursively cap long string leaves so one event frame stays under the wire limit. */
export function truncateEventLeaves(event: RawSessionEvent, maxString = 128 * 1024): { event: RawSessionEvent; truncated: boolean } {
  let truncated = false;
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (value.length > maxString) {
        truncated = true;
        return value.slice(0, maxString) + "…[truncated]";
      }
      return value;
    }
    if (Array.isArray(value)) return value.map(visit);
    if (typeof value === "object" && value !== null) {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) out[key] = visit(child);
      return out;
    }
    return value;
  };
  return { event: visit(event) as RawSessionEvent, truncated };
}

function byteLength(value: unknown): number {
  return utf8(JSON.stringify(value)).length;
}

/** Frame-id placeholder with a realistic length, so byte accounting is not optimistic. */
const BUDGET_FRAME_ID = "c_1_0123456789ab";

/**
 * Default payload-free hash material for `session/send` idempotency. Attachment
 * image parts are reduced to metadata: hashing a 20 MiB base64 string on every
 * retry would burn CPU and is unnecessary — the same attachment always yields
 * the same media type/name/length.
 */
export function promptHashMaterial(content: readonly DsPromptContentPart[]): unknown {
  return content.map((part) => {
    if (part.type === "text") return { type: "text", text: part.text };
    if (part.type === "file") return { type: "file", receiptId: part.receiptId };
    return {
      type: "image",
      mediaType: part.mediaType,
      ...(part.name === undefined ? {} : { name: part.name }),
      dataLength: part.data.length,
    };
  });
}

/** Serialized size of the `session/subscribe` res frame carrying `records`. */
function subscribeFrameBytes(subId: string, snapshot: SessionSnapshot): number {
  return byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: { subId, snapshot } });
}

/**
 * Clip one record's long leaves until it fits `maxBytes`, preferring the largest
 * leaf cap that fits one (so the newest records keep as much detail as possible).
 */
function clipRecordTo(record: SessionRecord, maxBytes: number, originalBytes: number): SessionRecord {
  if (byteLength(record) <= maxBytes) return record;
  const build = (maxString: number): SessionRecord => {
    const { event, truncated } = truncateEventLeaves(record.event as RawSessionEvent, maxString);
    if (!truncated && byteLength({ ...record, event }) <= maxBytes) return record;
    return { ...record, event, truncated: true, originalBytes };
  };
  let low = 0;
  let high = 128 * 1024;
  let best = build(0);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const probe = build(mid);
    if (byteLength(probe) <= maxBytes) {
      best = probe;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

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
export function fitSnapshotToBudget(
  subId: string,
  snapshot: SessionSnapshot,
  budget: number,
  log?: (level: string, message: string) => void,
): SessionSnapshot {
  const sizeOf = (records: SessionRecord[]): number => subscribeFrameBytes(subId, { ...snapshot, records });
  if (sizeOf(snapshot.records) <= budget) return snapshot;

  const originalBytes = snapshot.records.map((record) => byteLength(record));

  // Step 1: clip long leaves everywhere. Cheap, and keeps every `seq` intact.
  const clipped = snapshot.records.map((record, index) => {
    const { event, truncated } = truncateEventLeaves(record.event as RawSessionEvent);
    if (!truncated) return record;
    return { ...record, event, truncated: true, originalBytes: originalBytes[index] };
  });
  if (sizeOf(clipped) <= budget) {
    log?.("warn", "session snapshot long leaves clipped to fit " + budget + " bytes (all records kept)");
    return { ...snapshot, records: clipped };
  }

  // Step 2: keep the deepest contiguous tail that fits, erase the rest.
  let start = clipped.length - 1;
  let selected = [clipped[start]];
  while (start > 0) {
    const next = [clipped[start - 1], ...selected];
    if (sizeOf(next) > budget) break;
    selected = next;
    start -= 1;
  }

  // Step 3: the newest record may itself be bigger than the budget.
  if (sizeOf(selected) > budget) {
    const envelope = sizeOf([]);
    const room = Math.max(1, Math.floor((budget - envelope) / Math.max(1, selected.length)));
    selected = selected.map((record, index) =>
      clipRecordTo(record, room, originalBytes[start + index] ?? byteLength(record)),
    );
    log?.("warn", "session snapshot newest record(s) clipped hard to fit " + budget + " bytes");
  }

  const dropped = selected.length < snapshot.records.length;

  // Step 4: nothing deliverable fits. An empty, pageable window is a far better
  // outcome than a frame that aborts the connection and traps the phone in a
  // reconnect/re-subscribe loop.
  if (sizeOf(selected) > budget) {
    log?.(
      "error",
      "session snapshot cannot fit " + budget + " bytes even after clipping; serving an empty window so the phone can page via session/history",
    );
    return { ...snapshot, records: [], hasMore: true };
  }

  const result: SessionSnapshot = { ...snapshot, records: selected, hasMore: snapshot.hasMore || dropped };
  if (dropped) {
    log?.(
      "warn",
      "session snapshot window trimmed to " + selected.length + "/" + snapshot.records.length + " records (" + sizeOf(selected) + "B, budget " + budget + "B); the phone pages the rest via session/history",
    );
  }
  return result;
}

/**
 * Fit a `session/history` page under the frame budget.
 *
 * Paging walks backwards from `beforeSeq`. Keep the newest contiguous suffix
 * adjacent to that boundary: the phone uses the minimum returned seq as its next
 * `beforeSeq`, so dropping the newer end would permanently skip those records.
 */
export function fitPageToBudget(records: SessionRecord[], budget: number): SessionRecord[] {
  const sizeOf = (candidate: SessionRecord[]): number =>
    byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: { records: candidate, hasMore: true } });
  if (sizeOf(records) <= budget) return records;

  const clipped = records.map((record) => {
    const { event, truncated } = truncateEventLeaves(record.event as RawSessionEvent);
    if (!truncated) return record;
    return { ...record, event, truncated: true, originalBytes: byteLength(record) };
  });
  if (sizeOf(clipped) <= budget) return clipped;

  // Keep the trailing (newest) run that fits, in ascending sequence order.
  let start = clipped.length - 1;
  while (start > 0 && sizeOf(clipped.slice(start - 1)) <= budget) start -= 1;
  const kept = clipped.slice(start);
  if (sizeOf(kept) <= budget) return kept;

  // Even the newest record alone is too large: clip it hard.
  const room = Math.max(1, budget - sizeOf([]));
  return [clipRecordTo(kept[0], room, byteLength(kept[0]))];
}

interface ListSnapshot {
  key: string;
  scopeKey?: string;
  connectionId?: string;
  signature: string;
  epoch: number;
  expiresAt: number;
  items: SessionSummary[];
  cursors: Map<string, number>;
}

interface SearchPage {
  items: SessionSummary[];
  hasMore: boolean;
  nextCursor?: string;
}

interface SearchProviderPosition {
  cursor: string | undefined;
  count: number;
  digest: string;
}

interface SearchContinuation {
  key: string;
  scopeKey: string;
  connectionId?: string;
  expiresAt: number;
  position: SearchProviderPosition;
  remainingIds: string[];
}

function advanceSearchPosition(position: SearchProviderPosition, ids: readonly string[], cursor: string | undefined): SearchProviderPosition {
  return {
    cursor, count: position.count + ids.length,
    digest: createHash("sha256").update(JSON.stringify([position.digest, ids])).digest("base64url"),
  };
}

class SessionSearchCursorError extends BridgeError {
  override readonly retryable = true;
  constructor() {
    super("protocol/args-invalid", "会话搜索已变化或分页已过期，请从首页重新搜索", { restart: true });
  }
}

class SessionListCursorError extends BridgeError {
  override readonly retryable = true;
  constructor() {
    super("protocol/args-invalid", "会话列表已变化或分页已过期，请从首页重新加载", { restart: true });
  }
}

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

  async create(args: { workspaceId?: string; cwd?: string; agentPreset?: string }, preserveCandidate = false): Promise<{ sessionId: string; agentPreset?: string; workspaceId?: string }> {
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
      const value = await this.controller.create(request);
      this.invalidateList(value.sessionId);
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

  async rename(args: { sessionId: string; title: string }): Promise<{ title: string; seq: number }> {
    try {
      const value = await this.controller.rename({ sessionId: args.sessionId, title: args.title });
      this.invalidateList(args.sessionId);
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
  async subscribe(conn: MobileSink, args: { sessionId: string; assistantStream?: boolean; maxMessages?: number; turnWindow?: unknown }, authorize?: () => void): Promise<{ subId: string; snapshot: SessionSnapshot }> {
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
    authorize?.();
    if (signal.aborted) throw new BridgeError("interaction/unavailable", "follow is no longer active");
    const subscription: Subscription = { subId, conn, sessionId: args.sessionId, abort, lastSeq: snapshot.cursor, iterator, authorize };
    this.subscriptions.set(subId, subscription);
    registered = true;
    // The opening res frame must reach the phone before any event/assistant frame.
    setImmediate(() => {
      void this.pump(subscription);
    });
    return { subId, snapshot };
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

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new BridgeError("internal/upstream-timeout", label)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export type { ResFrame };

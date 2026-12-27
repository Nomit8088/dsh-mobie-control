import { createHash, randomBytes } from "node:crypto";
import { BridgeError, isPlatformSessionId, type ArchivedFilter, type MethodArgsMap, type MethodValueMap, type SessionSummary } from "@dsh-mobile/protocol";
import type { SessionListScope } from "./sessions.ts";
import { BUDGET_FRAME_ID, byteLength, withTimeout } from "./sessions-budget.ts";
import { asDetails, boundSummary, LIST_SNAPSHOT_TTL_MS, MAX_LIST_SNAPSHOTS, SessionSearchCursorError } from "./sessions-organization.ts";

type SearchPage = MethodValueMap["session/search"];
type SearchRequest = MethodArgsMap["session/search"];
type SearchScope = SessionListScope & { fullAccess?: boolean };
type SearchFrame =
  | { type: "matches"; items: readonly { sessionId: string }[] }
  | { type: "done"; hasMore: boolean; complete: boolean; available?: boolean };

const ARCHIVED = { hide: "exclude", show: "include", only: "only" } as const;

export interface SessionSearchController {
  searchStream?(request: {
    query: string; archived: typeof ARCHIVED[ArchivedFilter]; seen?: string[]; continuation?: boolean;
  }, signal: AbortSignal): AsyncIterable<SearchFrame>;
}

export interface ScopedSessionSearch {
  capabilities(): { enabled: boolean };
  stream(request: {
    query: string; includeSessionIds: string[]; excludeSessionIds?: string[]; origins: [null, "rewind"]; requireCwd: true;
  }, options: { signal: AbortSignal; continuation: boolean }): AsyncIterable<SearchFrame>;
}

interface SearchTarget {
  connectionId?: string;
  visibleIds?: ReadonlySet<string>;
}

interface Continuation extends SearchTarget {
  recipient: string;
  revision?: string | number;
  queryKey: string;
  visibleIds: ReadonlySet<string>;
  expiresAt: number;
  seen: ReadonlySet<string>;
  remaining: string[];
  hasMore: boolean;
}

function sameIds(ids: ReadonlySet<string>, rows: ReadonlyMap<string, SessionSummary>): boolean {
  if (ids.size !== rows.size) return false;
  for (const id of ids) if (!rows.has(id)) return false;
  return true;
}

/** Keep only identities until the stream has closed with one complete terminal frame. */
async function collect(stream: AsyncIterable<SearchFrame>, signal: AbortSignal, seen: Set<string>, allowed?: ReadonlySet<string>) {
  const ids: string[] = [];
  let hasMore: boolean | undefined;
  const iterator = stream[Symbol.asyncIterator]();
  const close = () => {
    try { void Promise.resolve(iterator.return?.()).catch(() => undefined); } catch { /* Best effort on cancellation. */ }
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    for (;;) {
      const { value: frame, done } = await iterator.next();
      signal.throwIfAborted();
      if (done) break;
      if (hasMore !== undefined) throw new BridgeError("internal/upstream-error");
      if (frame.type === "done") {
        if (frame.available === false) throw new BridgeError("capability/unavailable");
        if ((!allowed && frame.available !== true) || frame.complete !== true || typeof frame.hasMore !== "boolean") {
          throw new BridgeError("internal/upstream-error");
        }
        hasMore = frame.hasMore;
        continue;
      }
      if (frame.type !== "matches" || !Array.isArray(frame.items)) throw new BridgeError("internal/upstream-error");
      for (const { sessionId } of frame.items) {
        if (!isPlatformSessionId(sessionId) || (allowed && !allowed.has(sessionId))) throw new BridgeError("internal/upstream-error");
        if (seen.has(sessionId)) continue;
        seen.add(sessionId);
        ids.push(sessionId);
      }
    }
  } catch (error) {
    if (!signal.aborted) close();
    throw error;
  } finally {
    signal.removeEventListener("abort", close);
  }
  if (hasMore === undefined || (!ids.length && (hasMore || seen.size > 0))) throw new BridgeError("internal/upstream-error");
  return { ids, hasMore };
}

/** RC1 search is stateless. Only a Bridge token can resume a particular authorized search. */
export class SessionSearch {
  private readonly cursors = new Map<string, Continuation>();
  private readonly pending = new Map<AbortController, SearchTarget>();
  private readonly controller: SessionSearchController;
  private readonly resolveProvider: (() => ScopedSessionSearch | undefined) | undefined;
  private readonly now: () => number;
  private readonly visible: (mode: ArchivedFilter, scope?: SessionListScope) => Promise<Map<string, SessionSummary>>;

  constructor(
    controller: SessionSearchController,
    resolveProvider: (() => ScopedSessionSearch | undefined) | undefined,
    now: () => number,
    visible: (mode: ArchivedFilter, scope?: SessionListScope) => Promise<Map<string, SessionSummary>>,
  ) {
    this.controller = controller;
    this.resolveProvider = resolveProvider;
    this.now = now;
    this.visible = visible;
  }

  private provider(): ScopedSessionSearch | undefined {
    try {
      const service = this.resolveProvider?.();
      if (typeof service?.stream === "function" && service.capabilities().enabled === true) return service;
    } catch { /* A disappearing provider must also drop its capability. */ }
    return undefined;
  }

  get available(): boolean {
    return typeof this.controller.searchStream === "function" && (!this.resolveProvider || this.scopedAvailable);
  }

  get scopedAvailable(): boolean {
    return this.provider() !== undefined;
  }

  retire(connectionId?: string, sessionId?: string, keepCursors = false): void {
    const affected = (target: SearchTarget) => (connectionId === undefined || connectionId === target.connectionId)
      && (sessionId === undefined || target.visibleIds?.has(sessionId));
    if (!keepCursors) {
      for (const [token, state] of this.cursors) if (affected(state)) this.cursors.delete(token);
    }
    for (const [abort, target] of this.pending) if (affected(target)) abort.abort(new BridgeError("session/not-found"));
  }

  async search(args: SearchRequest, scope: SearchScope | undefined, timeoutMs: number, budget: number): Promise<SearchPage> {
    const mode = args.archived ?? "hide";
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query || query.length > 500 || query.includes("\0") || !Object.hasOwn(ARCHIVED, mode)) throw new BridgeError("protocol/args-invalid");
    const restricted = scope !== undefined && scope.fullAccess !== true;
    const connectionId = scope?.connectionId ?? scope?.key;
    const recipient = JSON.stringify([scope?.key, connectionId, restricted]);
    const revision = scope?.authorizationRevision;
    const queryKey = createHash("sha256").update(JSON.stringify([query, mode])).digest("base64url");
    for (const [token, state] of this.cursors) if (state.expiresAt <= this.now()) this.cursors.delete(token);
    const prior = args.cursor === undefined ? undefined : this.cursors.get(args.cursor);
    if (args.cursor !== undefined && (prior?.recipient !== recipient || prior.queryKey !== queryKey)) throw new SessionSearchCursorError();

    const abort = new AbortController();
    const { signal } = abort;
    const target: SearchTarget = { connectionId, visibleIds: prior?.visibleIds };
    this.pending.set(abort, target);
    const check = () => {
      signal.throwIfAborted();
      scope?.authorize();
      if (scope?.authorizationRevision !== revision || (prior && (prior.revision !== revision || prior.expiresAt <= this.now()
        || this.cursors.get(args.cursor!) !== prior))) throw new SessionSearchCursorError();
      if (!(restricted ? this.scopedAvailable : this.available)) throw new BridgeError("capability/unavailable");
    };
    const run = async () => {
      check();
      let visible = await this.visible(mode, scope);
      check();
      if (prior && !sameIds(prior.visibleIds, visible)) throw new SessionSearchCursorError();
      const visibleIds = prior?.visibleIds ?? new Set(visible.keys());
      target.visibleIds = visibleIds;
      const seen = new Set(prior?.seen);
      let remaining = prior?.remaining ?? [];
      let hasMore = prior?.hasMore ?? (!restricted || visibleIds.size > 0);
      while (!remaining.length && hasMore) {
        const continuation = seen.size > 0;
        const stream = restricted
          ? this.provider()?.stream({ query, includeSessionIds: [...visibleIds].sort(), origins: [null, "rewind"], requireCwd: true,
            ...(continuation ? { excludeSessionIds: [...seen] } : {}) }, { signal, continuation })
          : this.controller.searchStream?.({ query, archived: ARCHIVED[mode], ...(continuation ? { seen: [...seen], continuation } : {}) }, signal);
        if (!stream) throw new BridgeError("capability/unavailable");
        const batch = await collect(stream, signal, seen, restricted ? visibleIds : undefined);
        check();
        visible = await this.visible(mode, scope);
        check();
        if (!sameIds(visibleIds, visible)) throw new SessionSearchCursorError();
        remaining = batch.ids.filter((id) => visibleIds.has(id));
        hasMore = batch.hasMore;
      }
      return { visible, visibleIds, seen, remaining, hasMore };
    };

    try {
      const { visible, visibleIds, seen, remaining, hasMore } = await withTimeout(run(), timeoutMs, "session/search", abort);
      check();
      const items = remaining.map((id) => boundSummary(visible.get(id)!));
      const nextCursor = randomBytes(24).toString("base64url");
      const result = (size: number): SearchPage => hasMore || size < items.length
        ? { items: items.slice(0, size), hasMore: true, nextCursor } : { items, hasMore: false };
      let size = items.length;
      while (byteLength({ t: "res", id: BUDGET_FRAME_ID, ok: true, value: result(size) }) > budget) {
        if (size <= 1) throw new BridgeError("transport/frame-too-large");
        size--;
      }
      if (remaining.some((id) => scope && !scope.canRead(id))) throw new SessionSearchCursorError();
      scope?.authorize();
      const page = result(size);
      if (page.hasMore) {
        const existing = [...this.cursors].filter(([, state]) => state.recipient === recipient);
        if (existing.length >= MAX_LIST_SNAPSHOTS) this.cursors.delete(existing[0][0]);
        this.cursors.set(nextCursor, { recipient, connectionId, revision, queryKey, visibleIds, seen, hasMore,
          remaining: remaining.slice(size), expiresAt: this.now() + LIST_SNAPSHOT_TTL_MS });
      }
      return page;
    } catch (error) {
      // A stop can precede a failed deletion. Confirmed deletion and revocation retire their tokens explicitly.
      if (args.cursor !== undefined && signal.reason?.code !== "session/not-found") this.cursors.delete(args.cursor);
      scope?.authorize();
      if (signal.aborted) throw signal.reason;
      if (error instanceof SessionSearchCursorError) throw error;
      const code = asDetails(error)?.code;
      if (code === "transport/frame-too-large" || code === "capability/unavailable" || code === "internal/upstream-timeout") throw new BridgeError(code);
      if (code === "SESSION_SEARCH_INVALID_QUERY" || code === "gateway/bad-request") throw new BridgeError("protocol/args-invalid");
      if (code === "SESSION_SEARCH_DISABLED" || code === "SESSION_SEARCH_CLOSED" || code === "SESSION_SEARCH_SOURCE_UNAVAILABLE") throw new BridgeError("capability/unavailable");
      throw new BridgeError("internal/upstream-error");
    } finally {
      this.pending.delete(abort);
    }
  }
}

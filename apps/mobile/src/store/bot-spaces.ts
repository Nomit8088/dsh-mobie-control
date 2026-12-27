/**
 * P7 spaces in the App store (`bot/space/*`, `bot/turn/send.spaceTarget`, `bot/turn/started.space`) plus owner
 * memory management and cross-space transfer confirmation. Zero React Native imports so `node --test` covers
 * every path directly.
 *
 * Invariants:
 *  - Every RPC requires {@link supportsBotSpaces} (negotiated cap + `spaces: true` marker) through the host's
 *    `liveToken`. Old nodes get zero space RPCs and `spaceTarget` is never added to `bot/turn/send`.
 *  - All state is memory-only and keyed by the connection scope (node, Bot, account, registration, login, binding,
 *    lease, auth epochs, connection serial) and the active topic. A changed scope or topic, a teardown, logout,
 *    reconnect, revoke or a `permission/denied` (`scope/denied`) wipes the space caches and fences every in-flight
 *    response. Memory lists are additionally keyed by the space policy revision.
 *  - A space chosen in the App is the user's own choice (never model output): a new empty topic binds it as its
 *    primary space with its first message, any other choice is a single-message temporary context. The node decides
 *    the actual route and reports it on `bot/turn/started.space`, which is what the App records and shows.
 *  - Classification, promotion to global, undo, delete and transfer decisions are issued only from explicit user
 *    calls. A batch keeps its `batchId` (idempotent on the node) and a global promotion carries the owner action ID of
 *    the preview the user confirmed. A transfer confirmation sends the prepared `transferId` and `digest` verbatim and
 *    is refused locally once the preview expired or was replaced.
 */
import {
  BOT_SPACE_CLASSIFY_MAX_IDS,
  BOT_SPACE_MEMORY_LIST_MAX,
  BotError,
  isBotSpaceId,
  isBotSpaceLabel,
  isBotTurnSpaceRoute,
  parseBotSpaceConfigureResponse,
  parseBotSpaceListResponse,
  parseBotSpaceMemoryClassifyResponse,
  parseBotSpaceMemoryDeleteResponse,
  parseBotSpaceMemoryListResponse,
  parseBotSpaceResolveResponse,
  parseBotSpaceTransferConfirmResponse,
  parseBotSpaceTransferPrepareResponse,
  type BotSpaceItem,
  type BotSpaceMemoryEntry,
  type BotSpaceMemoryListLevel,
  type BotSpaceResolveResponse,
  type BotSpaceRpcMethod,
  type BotSpaceSourceRef,
  type BotSpaceTargetRef,
  type BotSpaceTransferDecision,
  type BotSpaceTransferPreview,
  type BotSpaceTransferState,
  type BotTurnSpaceRoute,
} from "@dsh-mobile/protocol";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export type BotSpaceResult<T = undefined> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Route of one turn as reported by the node. */
export interface BotSpaceRouteRecord extends BotTurnSpaceRoute {
  readonly threadId: string;
  readonly requestId: string;
  readonly turnId: string;
}

/** The user's choice for the next message of one topic. */
export interface BotSpaceSelection {
  readonly threadId: string;
  readonly spaceId: string;
  /** `bind`: empty, unbound topic adopts the space with its first message. `temporary`: only the next message. */
  readonly mode: "bind" | "temporary";
}

export interface BotSpaceMemoryListState {
  readonly key: string;
  readonly level: BotSpaceMemoryListLevel;
  readonly spaceId?: string;
  readonly items: readonly BotSpaceMemoryEntry[];
  readonly total: number;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly error: string | null;
}

export type BotSpaceClassifyTarget =
  | { readonly level: "global" }
  | { readonly level: "space"; readonly spaceId: string };

export interface BotSpaceClassifyPreview {
  /** Idempotency key of this owner batch; a retry of the same preview re-sends it. */
  readonly batchId: string;
  /** Owner action ID used as `explicitSourceId` for a global promotion; absent for a space target. */
  readonly ownerActionId?: string;
  readonly target: BotSpaceClassifyTarget;
  /** Policy revision of the target space when the preview was made. */
  readonly targetRevision?: number;
  /** Exactly the entries that will move, as last read. */
  readonly entries: readonly BotSpaceMemoryEntry[];
  /** Set after a lost response: retrying re-sends the same batch. */
  readonly unknown: boolean;
}

export interface BotSpaceMemoryBatch {
  readonly batchId: string;
  readonly target: BotSpaceClassifyTarget;
  readonly memoryIds: readonly string[];
  readonly changed: number;
  readonly revision: number;
  readonly undone: boolean;
  readonly undoUnknown?: boolean;
}

export interface BotSpaceMemoryState {
  readonly lists: Readonly<Record<string, BotSpaceMemoryListState>>;
  /** Selected unclassified memory IDs (order of selection). */
  readonly selected: readonly string[];
  readonly preview: BotSpaceClassifyPreview | null;
  readonly batches: readonly BotSpaceMemoryBatch[];
  readonly busy: string | null;
  readonly error: string | null;
  readonly notice: string | null;
}

export interface BotSpaceTransferRequest {
  readonly sourceRefs: readonly BotSpaceSourceRef[];
  readonly toSpaceId: string;
  readonly targetRef: BotSpaceTargetRef;
  readonly title?: string;
}

export interface BotSpaceTransferCard {
  readonly request: BotSpaceTransferRequest;
  readonly transferId: string;
  readonly preview: BotSpaceTransferPreview;
  /** Exactly as returned by `transfer/prepare`; sent back verbatim. */
  readonly digest: string;
  readonly expiresAt: number;
  readonly state: BotSpaceTransferState;
  readonly approvedRef?: string;
  readonly busy: boolean;
  readonly unknown: boolean;
  readonly error: string | null;
}

export interface BotSpacesSnapshot {
  /** Connection scope the state was read under; `null` when not attached. */
  readonly connKey: string | null;
  readonly threadId: string | null;
  readonly supported: boolean;
  readonly knowledge: boolean;
  readonly items: readonly BotSpaceItem[];
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly labelBusy: string | null;
  /** Primary space of each topic, as last reported by the node in this scope. */
  readonly threadRoutes: Readonly<Record<string, { readonly spaceId: string; readonly contextId: string }>>;
  readonly turnRoutes: Readonly<Record<string, BotSpaceRouteRecord>>;
  /** requestId → turn route, for the phone's own `local:` echo before history replaces it. */
  readonly requestRoutes: Readonly<Record<string, BotSpaceRouteRecord>>;
  readonly selection: BotSpaceSelection | null;
  readonly memory: BotSpaceMemoryState;
  readonly transfer: BotSpaceTransferCard | null;
}

const EMPTY_MEMORY: BotSpaceMemoryState = {
  lists: {}, selected: [], preview: null, batches: [], busy: null, error: null, notice: null,
};

export const EMPTY_BOT_SPACES: BotSpacesSnapshot = {
  connKey: null, threadId: null, supported: false, knowledge: false, items: [], loaded: false, loading: false,
  error: null, notice: null, labelBusy: null, threadRoutes: {}, turnRoutes: {}, requestRoutes: {}, selection: null,
  memory: EMPTY_MEMORY, transfer: null,
};

export const SPACES_UNSUPPORTED_TEXT = "当前节点未启用空间，聊天按原方式进行。";
export const SPACES_OFFLINE_TEXT = "当前未连接节点，空间操作需在线进行。";
export const SPACES_DENIED_TEXT = "空间授权已变化，已清除本机的空间缓存。请刷新后重试。";
export const SPACES_UNKNOWN_TEXT = "结果未知，未自动重试。再次点同一操作会沿用原批次编号，不会重复执行。";
export const SPACES_TRANSFER_STALE_TEXT = "内容或目标已变化，旧确认已失效，请重新生成预览。";
export const SPACES_TRANSFER_EXPIRED_TEXT = "预览已过期，请重新生成预览。";
export const SPACES_LEGACY_MEMORY_TEXT = "以下为未分类旧记忆：在启用空间的会话中不会注入对话，请在「空间 · 记忆」中归类。";

const MAX_ROUTES = 500;

/** Lookup key of one memory list (space lists also carry the space policy revision). */
export function spaceMemoryListKey(level: BotSpaceMemoryListLevel, spaceId?: string, revision?: number): string {
  return level === "space" ? `space:${spaceId ?? ""}@${revision ?? 0}` : level;
}

/** Plain Chinese text for space errors. Never echoes node text. */
export function humanizeSpaceError(code: string, message?: string): string {
  if (code === "permission/denied") {
    if (message?.startsWith("knowledge/")) return "知识库暂不可用，请稍后重试。";
    return SPACES_DENIED_TEXT;
  }
  if (code === "capability/unavailable") return SPACES_UNSUPPORTED_TEXT;
  if (code === "protocol/args-invalid" && message === "space/label-revision-conflict") return "别名已在其他地方修改，已重新读取，请再试一次。";
  if (code === "protocol/args-invalid") return "请求无效或内容已变化，请刷新后重试。";
  if (code.startsWith("transport/") || code === "turn/cancelled") return "网络中断，结果未知。";
  return "空间操作失败，请重试。";
}

function isUnknownOutcome(error: unknown): boolean {
  if (!(error instanceof BotError)) return true;
  return error.code.startsWith("transport/") || error.code === "turn/cancelled" || error.code === "protocol/bad-frame"
    || error.code === "turn/result-unknown";
}

/** `permission/denied` that means the scope itself was revoked (not a provider-side knowledge failure). */
export function isSpaceScopeDenied(error: unknown): error is BotError {
  return error instanceof BotError && error.code === "permission/denied" && !(error.message ?? "").startsWith("knowledge/");
}

function failure(code: string, message: string) {
  return { ok: false as const, code, message };
}

function capRecord<V>(record: Readonly<Record<string, V>>, key: string, value: V): Readonly<Record<string, V>> {
  const next: Record<string, V> = { ...record, [key]: value };
  const keys = Object.keys(next);
  for (let i = 0; i < keys.length - MAX_ROUTES; i++) delete next[keys[i]!];
  return next;
}

function sameTarget(a: BotSpaceTargetRef, b: BotSpaceTargetRef): boolean {
  return a.libraryId === b.libraryId && a.rootRef === b.rootRef;
}

function transferRequestKey(request: BotSpaceTransferRequest): string {
  return JSON.stringify([request.sourceRefs.map(ref => [ref.messageId, ref.excerpt ?? null]), request.toSpaceId,
    request.targetRef.libraryId, request.targetRef.rootRef, request.title ?? null]);
}

/** Node message IDs: `local:<requestId>` (phone echo) or `user:<turnId>` / `assistant:<turnId>` (history). */
export function spaceRouteForMessage(snapshot: BotSpacesSnapshot, messageId: string): BotSpaceRouteRecord | null {
  if (messageId.startsWith("local:")) return snapshot.requestRoutes[messageId.slice(6)] ?? null;
  const match = /^(?:user|assistant):(.+)$/.exec(messageId);
  return match ? snapshot.turnRoutes[match[1]!] ?? null : null;
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

export interface BotSpaceScopeInfo {
  /** Connection scope key (excludes the topic). */
  readonly connKey: string;
  /** Topic every call is issued for. */
  readonly threadId: string;
  readonly knowledge: boolean;
  readonly knowledgeHub?: boolean;
}

/** Store-provided seams. `liveToken` is non-null only for a connected, authorized, spaces-capable connection. */
export interface BotSpacesHost<Token> {
  liveToken(): Token | null;
  isLive(token: Token): boolean;
  scope(token: Token): BotSpaceScopeInfo;
  request(token: Token, method: BotSpaceRpcMethod, args: Record<string, unknown>): Promise<unknown>;
  newId(prefix: string): Promise<string>;
  now(): number;
  /** Whether the topic has no messages yet (a choice there binds the primary space). */
  threadEmpty(threadId: string): boolean;
  /** The Bot's main topic never binds a space (only temporary choices); defaults to `false`. */
  isMainThread?(threadId: string): boolean;
  /** Every successfully read space list (the host reconciles its offline cache). */
  onItems?(items: readonly BotSpaceItem[], previous: readonly BotSpaceItem[]): void;
  /** A scope-level denial: the host also wipes sibling caches (knowledge). */
  onScopeDenied?(): void;
}

interface Run<Token> {
  readonly token: Token;
  readonly epoch: number;
  readonly threadId: string;
  readonly live: () => boolean;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export class BotSpacesStore<Token> {
  private readonly host: BotSpacesHost<Token>;
  private readonly listeners = new Set<() => void>();
  private snapshot: BotSpacesSnapshot = EMPTY_BOT_SPACES;
  private epoch = 0;
  private listing: Promise<BotSpaceResult<readonly BotSpaceItem[]>> | null = null;
  private choiceRevision = 0;

  constructor(host: BotSpacesHost<Token>) {
    this.host = host;
  }

  readonly getSnapshot = (): BotSpacesSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: BotSpacesSnapshot): void {
    if (next === this.snapshot) return;
    this.snapshot = next;
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  private patch(updater: (state: BotSpacesSnapshot) => BotSpacesSnapshot): void {
    this.publish(updater(this.snapshot));
  }

  private patchMemory(updater: (memory: BotSpaceMemoryState) => BotSpaceMemoryState): void {
    this.patch(state => ({ ...state, memory: updater(state.memory) }));
  }

  /**
   * Re-evaluate the live scope. Called by the Bot store on connect, reconnect, topic select/create/delete, teardown,
   * revoke, logout and registration change. A new connection scope wipes everything; a new topic keeps only the
   * per-topic and per-turn routes already reported by the node in this connection scope. Lists the spaces once
   * attached (read-only).
   */
  syncScope(): void {
    const token = this.host.liveToken();
    const info = token ? this.host.scope(token) : null;
    const prev = this.snapshot;
    if (!info) {
      if (prev.connKey !== null || prev.supported) {
        this.epoch++;
        this.listing = null;
        this.publish(EMPTY_BOT_SPACES);
      }
      return;
    }
    if (prev.connKey === info.connKey && prev.threadId === info.threadId) return;
    this.epoch++;
    this.listing = null;
    const sameConn = prev.connKey === info.connKey;
    this.publish({
      ...EMPTY_BOT_SPACES,
      connKey: info.connKey,
      threadId: info.threadId,
      supported: true,
      knowledge: info.knowledge,
      ...(sameConn ? { threadRoutes: prev.threadRoutes, turnRoutes: prev.turnRoutes, requestRoutes: prev.requestRoutes } : {}),
    });
    void this.list();
  }

  /** Synchronous wipe (logout, account switch, Bot retirement, scope denial). */
  reset(): void {
    this.epoch++;
    this.listing = null;
    this.publish(EMPTY_BOT_SPACES);
  }

  private begin(): Run<Token> | null {
    const token = this.host.liveToken();
    if (!token) return null;
    const info = this.host.scope(token);
    if (info.connKey !== this.snapshot.connKey || info.threadId !== this.snapshot.threadId) {
      this.syncScope();
      if (this.snapshot.connKey !== info.connKey) return null;
    }
    if (!isBotSpaceId(info.threadId) || info.threadId.startsWith("group:")) return null;
    const epoch = this.epoch;
    return {
      token,
      epoch,
      threadId: info.threadId,
      live: () => this.epoch === epoch && this.host.isLive(token)
        && this.host.scope(token).threadId === info.threadId && this.snapshot.connKey === info.connKey,
    };
  }

  private unavailable(): { code: string; message: string } {
    return this.snapshot.supported || this.snapshot.connKey !== null
      ? { code: "offline", message: SPACES_OFFLINE_TEXT }
      : { code: "capability/unavailable", message: SPACES_UNSUPPORTED_TEXT };
  }

  /** A `permission/denied` observed outside this store (e.g. `bot/turn/send` with a `spaceTarget`). */
  markScopeDenied(): void {
    if (this.snapshot.supported) this.denied();
  }

  /** Scope-level denial: wipe every space cache of this connection and fence in-flight calls. */
  private denied(): void {
    const keep = this.snapshot;
    this.epoch++;
    this.listing = null;
    this.publish({
      ...EMPTY_BOT_SPACES,
      connKey: keep.connKey,
      threadId: keep.threadId,
      supported: keep.supported,
      knowledge: keep.knowledge,
      error: SPACES_DENIED_TEXT,
    });
    try { this.host.onScopeDenied?.(); } catch { /* observer */ }
  }

  private fail(error: unknown, fallback: string): { code: string; message: string } {
    if (isSpaceScopeDenied(error)) {
      this.denied();
      return { code: "permission/denied", message: SPACES_DENIED_TEXT };
    }
    if (error instanceof BotError) return { code: error.code, message: humanizeSpaceError(error.code, error.message) };
    return { code: "unknown", message: fallback };
  }

  // ----- Spaces -------------------------------------------------------------

  /** Read-only `bot/space/list`. Concurrent calls share one request. */
  list(): Promise<BotSpaceResult<readonly BotSpaceItem[]>> {
    if (this.listing) return this.listing;
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return Promise.resolve(failure(why.code, why.message));
    }
    const flight = this.doList(run).finally(() => {
      if (this.listing === flight) this.listing = null;
    });
    this.listing = flight;
    return flight;
  }

  private async doList(run: Run<Token>): Promise<BotSpaceResult<readonly BotSpaceItem[]>> {
    this.patch(state => ({ ...state, loading: true, error: null }));
    try {
      const raw = await this.host.request(run.token, "bot/space/list", { threadId: run.threadId });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceListResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "空间列表响应无效");
      const previous = this.snapshot.items;
      this.patch(state => {
        const revisions = new Map(parsed.items.map(item => [item.spaceId, item.revision]));
        // Drop memory lists read under a space revision that changed or disappeared.
        const lists = Object.fromEntries(Object.entries(state.memory.lists).filter(([, list]) =>
          list.level !== "space" || list.key === spaceMemoryListKey("space", list.spaceId, revisions.get(list.spaceId ?? ""))));
        const preview = state.memory.preview;
        const previewOk = !preview || preview.target.level === "global"
          || revisions.get(preview.target.spaceId) === preview.targetRevision;
        const selection = state.selection && revisions.has(state.selection.spaceId) ? state.selection : null;
        return {
          ...state,
          items: parsed.items,
          loaded: true,
          loading: false,
          error: null,
          selection,
          memory: { ...state.memory, lists, preview: previewOk ? preview : null },
        };
      });
      try { this.host.onItems?.(parsed.items, previous); } catch { /* observer */ }
      return { ok: true, value: parsed.items };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "读取空间失败");
      if (why.code !== "permission/denied") this.patch(state => ({ ...state, loading: false, error: why.message }));
      return failure(why.code, why.message);
    }
  }

  /** Owner alias only (`bot/space/configure`), compare-and-set on the label revision. */
  async configureLabel(spaceId: string, label: string): Promise<BotSpaceResult<BotSpaceItem>> {
    const trimmed = label.trim();
    if (!isBotSpaceLabel(trimmed)) return failure("protocol/args-invalid", "别名需为 1～80 个字符，不能包含控制字符。");
    const item = this.snapshot.items.find(entry => entry.spaceId === spaceId);
    if (!item) return failure("not-found", "未找到该空间，请刷新后重试。");
    if (this.snapshot.labelBusy) return failure("busy", "正在保存别名");
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    this.patch(state => ({ ...state, labelBusy: spaceId, error: null }));
    try {
      const raw = await this.host.request(run.token, "bot/space/configure", {
        threadId: run.threadId, spaceId, label: trimmed, expectedRevision: item.labelRevision,
      });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceConfigureResponse(raw);
      if (!parsed || parsed.spaceId !== spaceId || parsed.revision <= item.labelRevision) {
        throw new BotError("protocol/bad-frame", "别名保存响应无效");
      }
      const next: BotSpaceItem = { ...item, label: trimmed, labelRevision: parsed.revision };
      this.patch(state => ({
        ...state,
        labelBusy: null,
        notice: "已保存别名",
        items: state.items.map(entry => (entry.spaceId === spaceId ? next : entry)),
      }));
      return { ok: true, value: next };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "保存别名失败");
      if (why.code !== "permission/denied") {
        this.patch(state => ({ ...state, labelBusy: null, error: why.message }));
        if (why.code === "protocol/args-invalid") void this.list();
      }
      return failure(why.code, why.message);
    }
  }

  // ----- Topic routing -------------------------------------------------------

  /** Whether a choice on this topic binds its primary space (empty, not yet bound and not the main topic). */
  bindable(threadId: string): boolean {
    return this.snapshot.supported && this.snapshot.threadRoutes[threadId] === undefined
      && this.host.isMainThread?.(threadId) !== true && this.host.threadEmpty(threadId);
  }

  /**
   * The user's explicit choice for the next message of the current topic. `null` clears it. On an empty, unbound
   * topic the choice becomes its primary space; otherwise it applies to one message only and does not change the
   * topic's primary space. Zero RPC.
   */
  choose(spaceId: string | null): BotSpaceResult<BotSpaceSelection | null> {
    this.choiceRevision++;
    const state = this.snapshot;
    if (!state.supported || !state.threadId) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    if (spaceId === null) {
      this.patch(current => ({ ...current, selection: null }));
      return { ok: true, value: null };
    }
    if (!state.items.some(item => item.spaceId === spaceId)) return failure("not-found", "该空间当前不可用，请刷新后重试。");
    const primary = state.threadRoutes[state.threadId];
    if (primary?.spaceId === spaceId) {
      this.patch(current => ({ ...current, selection: null }));
      return { ok: true, value: null };
    }
    const selection: BotSpaceSelection = {
      threadId: state.threadId,
      spaceId,
      mode: this.bindable(state.threadId) ? "bind" : "temporary",
    };
    this.patch(current => ({ ...current, selection }));
    return { ok: true, value: selection };
  }

  /** Only the create-thread path may seed the first send. An explicit choice, including clear, always wins. */
  async chooseDefault(threadId: string, lookup: Promise<string | undefined>): Promise<void> {
    const revision = this.choiceRevision;
    const epoch = this.epoch;
    const [id, spaces] = await Promise.all([lookup, this.list()]);
    if (id && spaces.ok && epoch === this.epoch && revision === this.choiceRevision && this.snapshot.threadId === threadId
      && !this.snapshot.selection && this.bindable(threadId)) this.choose(id);
  }

  /** `spaceTarget` for a `bot/turn/send` on `threadId`, or `undefined` (always on old nodes). Zero RPC. */
  sendTarget(threadId: string): string | undefined {
    const state = this.snapshot;
    const selection = state.selection;
    if (!state.supported || !selection || selection.threadId !== threadId || state.threadId !== threadId) return undefined;
    if (!state.items.some(item => item.spaceId === selection.spaceId)) return undefined;
    return selection.spaceId;
  }

  /** The node accepted the send: a single-message (or binding) choice is consumed. */
  onSendAccepted(threadId: string, spaceTarget: string | undefined): void {
    if (spaceTarget === undefined) return;
    this.patch(state => state.selection?.threadId === threadId && state.selection.spaceId === spaceTarget
      ? { ...state, selection: null } : state);
  }

  /** `bot/turn/started` hook: record the route the node reported on messages and topic. */
  onTurnStarted(frame: { readonly turnId: string; readonly requestId: string; readonly threadId: string; readonly space?: unknown }): void {
    if (!this.snapshot.supported || frame.space === undefined || !isBotTurnSpaceRoute(frame.space)) return;
    const route = frame.space;
    const record: BotSpaceRouteRecord = { ...route, threadId: frame.threadId, requestId: frame.requestId, turnId: frame.turnId };
    this.patch(state => ({
      ...state,
      turnRoutes: capRecord(state.turnRoutes, frame.turnId, record),
      requestRoutes: capRecord(state.requestRoutes, frame.requestId, record),
      threadRoutes: route.mode === "primary"
        ? capRecord(state.threadRoutes, frame.threadId, { spaceId: route.spaceId, contextId: route.contextId })
        : state.threadRoutes,
    }));
  }

  /** Primary space of a topic as last reported by the node, with its list item when known. */
  threadSpace(threadId: string | null | undefined): { readonly spaceId: string; readonly item: BotSpaceItem | null } | null {
    if (!threadId) return null;
    const route = this.snapshot.threadRoutes[threadId];
    if (!route) return null;
    return { spaceId: route.spaceId, item: this.snapshot.items.find(item => item.spaceId === route.spaceId) ?? null };
  }

  messageRoute(messageId: string): BotSpaceRouteRecord | null {
    return spaceRouteForMessage(this.snapshot, messageId);
  }

  /**
   * Explicit `bot/space/resolve` for the user's own message `messageId`. With `explicitTarget` on an empty unbound
   * topic the node binds the topic; a `primary` answer is recorded as the topic's space.
   */
  async resolve(messageId: string, explicitTarget?: string): Promise<BotSpaceResult<BotSpaceResolveResponse>> {
    if (!isBotSpaceId(messageId) || messageId.startsWith("local:")) {
      return failure("protocol/args-invalid", "只能针对已送达节点的本人消息解析空间。");
    }
    if (explicitTarget !== undefined && !this.snapshot.items.some(item => item.spaceId === explicitTarget)) {
      return failure("not-found", "该空间当前不可用，请刷新后重试。");
    }
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    try {
      const raw = await this.host.request(run.token, "bot/space/resolve", {
        threadId: run.threadId, messageId, ...(explicitTarget !== undefined ? { explicitTarget } : {}),
      });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceResolveResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "空间解析响应无效");
      if (parsed.mode === "primary") {
        this.patch(state => ({
          ...state,
          threadRoutes: capRecord(state.threadRoutes, run.threadId, { spaceId: parsed.spaceId!, contextId: parsed.contextId! }),
        }));
      }
      return { ok: true, value: parsed };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "解析空间失败");
      return failure(why.code, why.message);
    }
  }

  // ----- Owner memory management --------------------------------------------

  memoryList(level: BotSpaceMemoryListLevel, spaceId?: string): BotSpaceMemoryListState | null {
    const revision = level === "space" ? this.snapshot.items.find(item => item.spaceId === spaceId)?.revision : undefined;
    if (level === "space" && revision === undefined) return null;
    return this.snapshot.memory.lists[spaceMemoryListKey(level, spaceId, revision)] ?? null;
  }

  /** Read-only `bot/space/memory/list` of one level (`space` needs a listed `spaceId`). `more` appends the next page. */
  async loadMemory(level: BotSpaceMemoryListLevel, spaceId?: string, options?: { readonly more?: boolean }): Promise<BotSpaceResult<BotSpaceMemoryListState>> {
    if ((level === "space") !== (spaceId !== undefined)) return failure("protocol/args-invalid", "记忆层级与空间不匹配");
    const item = spaceId !== undefined ? this.snapshot.items.find(entry => entry.spaceId === spaceId) : undefined;
    if (level === "space" && !item) return failure("not-found", "该空间当前不可用，请刷新后重试。");
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const key = spaceMemoryListKey(level, spaceId, item?.revision);
    const prev = this.snapshot.memory.lists[key];
    const offset = options?.more && prev?.loaded ? prev.items.length : 0;
    const base: BotSpaceMemoryListState = prev && offset > 0 ? prev : {
      key, level, ...(spaceId !== undefined ? { spaceId } : {}), items: [], total: 0, loaded: false, loading: false, error: null,
    };
    const put = (list: BotSpaceMemoryListState) => this.patchMemory(memory => ({ ...memory, lists: { ...memory.lists, [key]: list } }));
    put({ ...base, loading: true, error: null });
    try {
      const raw = await this.host.request(run.token, "bot/space/memory/list", {
        threadId: run.threadId, level, ...(spaceId !== undefined ? { spaceId } : {}),
        limit: BOT_SPACE_MEMORY_LIST_MAX, ...(offset > 0 ? { offset } : {}),
      });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceMemoryListResponse(raw);
      if (!parsed || parsed.items.some(entry => entry.level !== level || (level === "space" && entry.spaceId !== spaceId))) {
        throw new BotError("protocol/bad-frame", "记忆列表响应无效或层级不匹配");
      }
      const seen = new Set(base.items.map(entry => entry.memoryId));
      const items = offset > 0 ? [...base.items, ...parsed.items.filter(entry => !seen.has(entry.memoryId))] : parsed.items;
      const list: BotSpaceMemoryListState = { ...base, items, total: parsed.total, loaded: true, loading: false, error: null };
      put(list);
      if (level === "unclassified") {
        const ids = new Set(items.map(entry => entry.memoryId));
        this.patchMemory(memory => ({ ...memory, selected: memory.selected.filter(id => ids.has(id)) }));
      }
      return { ok: true, value: list };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "读取记忆失败");
      if (why.code !== "permission/denied") put({ ...base, loading: false, error: why.message });
      return failure(why.code, why.message);
    }
  }

  private unclassifiedEntries(): readonly BotSpaceMemoryEntry[] {
    return this.snapshot.memory.lists.unclassified?.items ?? [];
  }

  /** Toggle one unclassified entry in the batch selection. Zero RPC. */
  toggleMemory(memoryId: string): void {
    if (!this.unclassifiedEntries().some(entry => entry.memoryId === memoryId)) return;
    this.patchMemory(memory => ({
      ...memory,
      preview: null,
      selected: memory.selected.includes(memoryId)
        ? memory.selected.filter(id => id !== memoryId)
        : [...memory.selected, memoryId].slice(0, BOT_SPACE_CLASSIFY_MAX_IDS),
    }));
  }

  /** Replace the selection (e.g. 「全选本页」). Unknown IDs are dropped. Zero RPC. */
  selectMemories(memoryIds: readonly string[]): void {
    const known = new Set(this.unclassifiedEntries().map(entry => entry.memoryId));
    const selected = [...new Set(memoryIds)].filter(id => known.has(id)).slice(0, BOT_SPACE_CLASSIFY_MAX_IDS);
    this.patchMemory(memory => ({ ...memory, preview: null, selected }));
  }

  /**
   * Local preview of a classification (zero RPC): the exact entries and the target. A fresh `batchId` is assigned;
   * a global target also gets a fresh owner action ID used as `explicitSourceId` when the user confirms.
   */
  async previewClassify(target: BotSpaceClassifyTarget, memoryIds?: readonly string[]): Promise<BotSpaceResult<BotSpaceClassifyPreview>> {
    const ids = memoryIds ? [...new Set(memoryIds)] : [...this.snapshot.memory.selected];
    if (ids.length === 0) return failure("protocol/args-invalid", "请先选择要归类的记忆。");
    if (ids.length > BOT_SPACE_CLASSIFY_MAX_IDS) return failure("protocol/args-invalid", `一次最多归类 ${BOT_SPACE_CLASSIFY_MAX_IDS} 条。`);
    const byId = new Map(this.unclassifiedEntries().map(entry => [entry.memoryId, entry]));
    const entries = ids.map(id => byId.get(id));
    if (entries.some(entry => entry === undefined)) return failure("dsh/target-changed", "所选记忆已变化，请刷新未分类列表。");
    let targetRevision: number | undefined;
    if (target.level === "space") {
      const item = this.snapshot.items.find(entry => entry.spaceId === target.spaceId);
      if (!item) return failure("not-found", "目标空间当前不可用，请刷新后重试。");
      targetRevision = item.revision;
    }
    if (!this.snapshot.supported) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const connKey = this.snapshot.connKey;
    const batchId = await this.host.newId("mb");
    const ownerActionId = target.level === "global" ? await this.host.newId("own") : undefined;
    if (this.snapshot.connKey !== connKey) return failure("turn/cancelled", "视图已变化");
    const preview: BotSpaceClassifyPreview = {
      batchId,
      ...(ownerActionId ? { ownerActionId } : {}),
      target: target.level === "space" ? { level: "space", spaceId: target.spaceId } : { level: "global" },
      ...(targetRevision !== undefined ? { targetRevision } : {}),
      entries: entries as BotSpaceMemoryEntry[],
      unknown: false,
    };
    this.patchMemory(memory => ({ ...memory, preview, error: null, notice: null }));
    return { ok: true, value: preview };
  }

  cancelClassify(): void {
    this.patchMemory(memory => (memory.preview?.unknown ? memory : { ...memory, preview: null }));
  }

  /**
   * Explicit confirmation of the current preview (`bot/space/memory/classify`). Requires `{ confirmed: true }` and
   * the `batchId` the user saw. A lost response keeps the preview so the same batch is re-sent.
   */
  async confirmClassify(batchId: string, options?: { readonly confirmed?: boolean }): Promise<BotSpaceResult<BotSpaceMemoryBatch>> {
    if (options?.confirmed !== true) return failure("confirmation/required", "归类前需要先确认预览。");
    const preview = this.snapshot.memory.preview;
    if (!preview || preview.batchId !== batchId) return failure("dsh/target-changed", "预览已变化，请重新预览。");
    if (preview.target.level === "space") {
      const spaceId = preview.target.spaceId;
      const item = this.snapshot.items.find(entry => entry.spaceId === spaceId);
      if (!item || item.revision !== preview.targetRevision) {
        this.patchMemory(memory => ({ ...memory, preview: null }));
        return failure("dsh/target-changed", "目标空间已变化，请重新预览。");
      }
    }
    if (this.snapshot.memory.busy) return failure("busy", "操作进行中，请稍候");
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const memoryIds = preview.entries.map(entry => entry.memoryId);
    const args = {
      threadId: run.threadId,
      batchId: preview.batchId,
      memoryIds,
      targetLevel: preview.target.level,
      ...(preview.target.level === "space" ? { spaceId: preview.target.spaceId } : { explicitSourceId: preview.ownerActionId }),
    };
    this.patchMemory(memory => ({ ...memory, busy: `classify:${batchId}`, error: null }));
    try {
      const raw = await this.host.request(run.token, "bot/space/memory/classify", args);
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceMemoryClassifyResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "归类响应无效");
      const batch: BotSpaceMemoryBatch = {
        batchId: preview.batchId, target: preview.target, memoryIds, changed: parsed.changed, revision: parsed.revision, undone: false,
      };
      const moved = new Set(memoryIds);
      this.patchMemory(memory => ({
        ...memory,
        busy: null,
        preview: null,
        selected: memory.selected.filter(id => !moved.has(id)),
        batches: [batch, ...memory.batches.filter(entry => entry.batchId !== batch.batchId)].slice(0, 20),
        notice: `已归类 ${parsed.changed} 条`,
      }));
      void this.loadMemory("unclassified");
      if (preview.target.level === "space") void this.loadMemory("space", preview.target.spaceId);
      else void this.loadMemory("global");
      return { ok: true, value: batch };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      if (isUnknownOutcome(error)) {
        this.patchMemory(memory => ({
          ...memory, busy: null, error: SPACES_UNKNOWN_TEXT,
          preview: memory.preview?.batchId === batchId ? { ...memory.preview, unknown: true } : memory.preview,
        }));
        return failure(error instanceof BotError ? error.code : "unknown", SPACES_UNKNOWN_TEXT);
      }
      const why = this.fail(error, "归类失败");
      if (why.code !== "permission/denied") this.patchMemory(memory => ({ ...memory, busy: null, error: why.message, preview: null }));
      return failure(why.code, why.message);
    }
  }

  /** Explicit undo of one batch (`bot/space/memory/undo`); idempotent on the node for the same `batchId`. */
  async undoBatch(batchId: string): Promise<BotSpaceResult<BotSpaceMemoryBatch>> {
    const batch = this.snapshot.memory.batches.find(entry => entry.batchId === batchId);
    if (!batch) return failure("not-found", "未找到该批次");
    if (batch.undone) return { ok: true, value: batch };
    if (this.snapshot.memory.busy) return failure("busy", "操作进行中，请稍候");
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const put = (next: BotSpaceMemoryBatch, extra: Partial<BotSpaceMemoryState>) => this.patchMemory(memory => ({
      ...memory, ...extra, batches: memory.batches.map(entry => (entry.batchId === batchId ? next : entry)),
    }));
    this.patchMemory(memory => ({ ...memory, busy: `undo:${batchId}`, error: null }));
    try {
      const raw = await this.host.request(run.token, "bot/space/memory/undo", { threadId: run.threadId, batchId });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceMemoryClassifyResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "撤回响应无效");
      const next: BotSpaceMemoryBatch = { ...batch, undone: true, undoUnknown: false, revision: parsed.revision };
      put(next, { busy: null, notice: parsed.changed > 0 ? `已撤回 ${parsed.changed} 条` : "该批次已撤回" });
      void this.loadMemory("unclassified");
      if (batch.target.level === "space") void this.loadMemory("space", batch.target.spaceId);
      else void this.loadMemory("global");
      return { ok: true, value: next };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      if (isUnknownOutcome(error)) {
        put({ ...batch, undoUnknown: true }, { busy: null, error: SPACES_UNKNOWN_TEXT });
        return failure(error instanceof BotError ? error.code : "unknown", SPACES_UNKNOWN_TEXT);
      }
      const why = this.fail(error, "撤回失败");
      if (why.code !== "permission/denied") this.patchMemory(memory => ({ ...memory, busy: null, error: why.message }));
      return failure(why.code, why.message);
    }
  }

  /** Explicit delete of one global or space entry (`bot/space/memory/delete`). Requires `{ confirmed: true }`. */
  async deleteMemory(entry: Pick<BotSpaceMemoryEntry, "memoryId" | "level" | "spaceId">, options?: { readonly confirmed?: boolean }): Promise<BotSpaceResult<boolean>> {
    if (options?.confirmed !== true) return failure("confirmation/required", "删除前需要先确认。");
    if (entry.level === "unclassified") return failure("protocol/args-invalid", "未分类旧记忆请先归类，或在旧记忆入口中删除。");
    if ((entry.level === "space") !== (entry.spaceId !== undefined)) return failure("protocol/args-invalid", "记忆层级与空间不匹配");
    if (this.snapshot.memory.busy) return failure("busy", "操作进行中，请稍候");
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    this.patchMemory(memory => ({ ...memory, busy: `delete:${entry.memoryId}`, error: null }));
    try {
      const raw = await this.host.request(run.token, "bot/space/memory/delete", {
        threadId: run.threadId, level: entry.level, memoryId: entry.memoryId,
        ...(entry.level === "space" ? { spaceId: entry.spaceId } : {}),
      });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceMemoryDeleteResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "删除响应无效");
      this.patchMemory(memory => ({
        ...memory,
        busy: null,
        notice: parsed.deleted ? "已删除" : "该条记忆已不存在",
        lists: Object.fromEntries(Object.entries(memory.lists).map(([key, list]) => {
          if (list.level !== entry.level || list.spaceId !== entry.spaceId) return [key, list];
          const items = list.items.filter(item => item.memoryId !== entry.memoryId);
          return [key, { ...list, items, total: Math.max(0, list.total - (list.items.length - items.length)) }];
        })),
      }));
      return { ok: true, value: parsed.deleted };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "删除失败");
      if (why.code !== "permission/denied") this.patchMemory(memory => ({ ...memory, busy: null, error: why.message }));
      return failure(why.code, why.message);
    }
  }

  clearMemoryNotice(): void {
    this.patchMemory(memory => (memory.notice || memory.error ? { ...memory, notice: null, error: null } : memory));
  }

  // ----- Cross-space transfer -----------------------------------------------

  /**
   * Explicit `bot/space/transfer/prepare`. Any earlier card is replaced (its confirmation becomes unusable). The
   * response must echo the requested target space and target page.
   */
  async prepareTransfer(request: BotSpaceTransferRequest): Promise<BotSpaceResult<BotSpaceTransferCard>> {
    if (request.sourceRefs.length === 0 || request.sourceRefs.some(ref => ref.messageId.startsWith("local:") || !isBotSpaceId(ref.messageId))) {
      return failure("protocol/args-invalid", "只能转移已送达节点的消息。");
    }
    if (!this.snapshot.items.some(item => item.spaceId === request.toSpaceId)) return failure("not-found", "目标空间当前不可用，请刷新后重试。");
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const key = transferRequestKey(request);
    // Replacing the card invalidates any earlier confirmation immediately.
    this.patch(state => ({ ...state, transfer: null }));
    try {
      const raw = await this.host.request(run.token, "bot/space/transfer/prepare", {
        threadId: run.threadId,
        sourceRefs: request.sourceRefs.map(ref => (ref.excerpt !== undefined ? { messageId: ref.messageId, excerpt: ref.excerpt } : { messageId: ref.messageId })),
        toSpaceId: request.toSpaceId,
        targetRef: { libraryId: request.targetRef.libraryId, rootRef: request.targetRef.rootRef },
        ...(request.title !== undefined ? { title: request.title } : {}),
      });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceTransferPrepareResponse(raw);
      if (!parsed || parsed.preview.toSpaceId !== request.toSpaceId || !sameTarget(parsed.preview.targetRef, request.targetRef)) {
        throw new BotError("protocol/bad-frame", "转移预览响应无效或目标不匹配");
      }
      if (transferRequestKey(request) !== key) return failure("dsh/target-changed", SPACES_TRANSFER_STALE_TEXT);
      const card: BotSpaceTransferCard = {
        request, transferId: parsed.transferId, preview: parsed.preview, digest: parsed.digest, expiresAt: parsed.expiresAt,
        state: "pending", busy: false, unknown: false, error: null,
      };
      this.patch(state => ({ ...state, transfer: card }));
      return { ok: true, value: card };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "生成转移预览失败");
      return failure(why.code, why.message);
    }
  }

  /** Whether the current card may still be decided (pending, not expired, not busy). */
  transferUsable(now = this.host.now()): boolean {
    const card = this.snapshot.transfer;
    return !!card && !card.busy && (card.state === "pending" || card.unknown) && now < card.expiresAt;
  }

  /**
   * One explicit decision on the card the user saw (`transferId` must match the current card). `approve` needs
   * `{ confirmed: true }`. The `digest` is sent back exactly as prepared. Expired or replaced cards are refused
   * locally; the node's `expired` / `invalidated` also retire the card (prepare again).
   */
  async confirmTransfer(transferId: string, decision: BotSpaceTransferDecision, options?: { readonly confirmed?: boolean }): Promise<BotSpaceResult<BotSpaceTransferCard>> {
    if (decision === "approve" && options?.confirmed !== true) return failure("confirmation/required", "转移前需要先确认预览。");
    const card = this.snapshot.transfer;
    if (!card || card.transferId !== transferId) return failure("dsh/target-changed", SPACES_TRANSFER_STALE_TEXT);
    if (card.busy) return failure("busy", "操作进行中，请稍候");
    if (card.state !== "pending" && !card.unknown) return failure("dsh/target-changed", "该转移已处理，如需再次转移请重新生成预览。");
    if (this.host.now() >= card.expiresAt) {
      this.patch(state => (state.transfer === card ? { ...state, transfer: { ...card, state: "expired", error: SPACES_TRANSFER_EXPIRED_TEXT } } : state));
      return failure("expired", SPACES_TRANSFER_EXPIRED_TEXT);
    }
    const run = this.begin();
    if (!run) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const update = (next: Partial<BotSpaceTransferCard>) => this.patch(state => (state.transfer?.transferId === transferId
      ? { ...state, transfer: { ...state.transfer, ...next } } : state));
    update({ busy: true, error: null });
    try {
      const raw = await this.host.request(run.token, "bot/space/transfer/confirm", {
        threadId: run.threadId, transferId: card.transferId, digest: card.digest, decision,
      });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotSpaceTransferConfirmResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "转移确认响应无效");
      update({
        busy: false, unknown: false, state: parsed.state,
        ...(parsed.approvedRef ? { approvedRef: parsed.approvedRef } : {}),
        error: parsed.state === "invalidated" ? SPACES_TRANSFER_STALE_TEXT : parsed.state === "expired" ? SPACES_TRANSFER_EXPIRED_TEXT : null,
      });
      return { ok: true, value: this.snapshot.transfer! };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      if (isUnknownOutcome(error)) {
        update({ busy: false, unknown: true, error: "结果未知，未自动重试。可再次点同一决定核对，不会重复写入。" });
        return failure(error instanceof BotError ? error.code : "unknown", "结果未知");
      }
      const why = this.fail(error, "转移确认失败");
      if (why.code !== "permission/denied") update({ busy: false, error: why.message });
      return failure(why.code, why.message);
    }
  }

  /** Close the card. A pending card is simply dropped locally; the node lets it expire. */
  clearTransfer(): void {
    this.patch(state => (state.transfer && !state.transfer.busy ? { ...state, transfer: null } : state));
  }

  clearNotice(): void {
    this.patch(state => (state.notice || state.error ? { ...state, notice: null, error: null } : state));
  }
}

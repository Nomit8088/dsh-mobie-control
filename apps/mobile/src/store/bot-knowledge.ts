/**
 * P6 knowledge libraries per space in the App store (`bot/knowledge/*`). Zero React Native imports.
 *
 * Invariants:
 *  - Every RPC requires {@link supportsBotKnowledge} through the host's `liveToken`; old nodes get zero calls.
 *  - `spaceId` only selects a space the live policy already lists; the App never widens a grant. Library views are
 *    cached per space together with the space policy revision they were read under, and wiped with the connection
 *    scope, the topic, a reconnect, logout, revoke or a scope-level `permission/denied`.
 *  - Provider failures arrive as `permission/denied` with message `knowledge/<reason>`; they are shown as reasons and
 *    do not wipe the space caches.
 *  - Notion `connect` only returns the one-time `authUrl`; the UI opens it with the existing external opener and the
 *    store re-reads the library (`view`) when the App returns to the foreground.
 *  - The negotiated hub may register an owner library before it belongs to a space. Chat citations and writes
 *    still require a routed topic and an effective library grant. Unknown writes may only be looked up by ID.
 */
import {
  BOT_KNOWLEDGE_REASONS,
  BotError,
  isBotKnowledgeHubRpcMethod,
  isBotKnowledgeRef,
  isBotSpaceId,
  parseBotKnowledgeBrowseResponse,
  parseBotKnowledgeCatalogResponse,
  parseBotKnowledgeConfirmResponse,
  parseBotKnowledgeConnectionResponse,
  parseBotKnowledgeDefaultResponse,
  parseBotKnowledgeForgetResponse,
  parseBotKnowledgeListResponse,
  parseBotKnowledgePreviewResponse,
  parseBotKnowledgePullResponse,
  parseBotKnowledgeQueryResponse,
  parseBotKnowledgeReceiptResponse,
  parseBotKnowledgeRegisterResponse,
  parseBotKnowledgeRootsResponse,
  parseBotKnowledgeSelectRootsResponse,
  parseBotKnowledgeSettingsResponse,
  parseBotKnowledgeStatusResponse,
  parseBotKnowledgeSyncResponse,
  parseBotKnowledgeTemplateConfirmResponse,
  parseBotKnowledgeTemplatePreviewResponse,
  type BotKnowledgeCatalogItem,
  type BotKnowledgeCatalogResponse,
  type BotKnowledgeConfirmResponse,
  type BotKnowledgeLibraryView,
  type BotKnowledgePreviewArgs,
  type BotKnowledgePreviewResponse,
  type BotKnowledgeQueryResponse,
  type BotKnowledgeReason,
  type BotKnowledgeRegisterArgs,
  type BotKnowledgeRoot,
  type BotKnowledgeRpcMethod,
  type BotKnowledgeSettingsArgs,
  type BotKnowledgeTemplate,
  type BotKnowledgeTemplatePreviewResponse,
} from "@dsh-mobile/protocol";
import { isSpaceScopeDenied, type BotSpaceResult, type BotSpaceScopeInfo } from "./bot-spaces.ts";
import type { PrivateRequests, RequestOwner } from "./private-requests.ts";

export interface BotKnowledgeSpaceState {
  readonly spaceId: string;
  /** Space policy revision the views were read under. */
  readonly spaceRevision: number;
  readonly items: readonly BotKnowledgeLibraryView[];
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface BotKnowledgeRootsState {
  readonly spaceId: string;
  readonly libraryId: string;
  readonly items: readonly BotKnowledgeRoot[];
  readonly nextCursor?: string;
  readonly selected: readonly string[];
  readonly loading: boolean;
  readonly error: string | null;
}

export interface BotKnowledgeQueryState {
  readonly spaceId: string;
  readonly libraryId: string;
  readonly query: string;
  readonly result: BotKnowledgeQueryResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface BotKnowledgeTemplateState {
  readonly spaceId: string;
  readonly libraryId: string;
  readonly template: BotKnowledgeTemplate;
  readonly preview: BotKnowledgeTemplatePreviewResponse;
  readonly state: "pending" | "written" | "cancelled" | "unknown";
  readonly pageId?: string;
  readonly busy: boolean;
  readonly error: string | null;
}

export interface KnowledgeReference {
  readonly spaceId: string;
  readonly libraryId: string;
  readonly ref: string;
  readonly title: string;
}

export interface KnowledgeChange {
  readonly spaceId: string;
  readonly messageId: string;
  readonly preview: BotKnowledgePreviewResponse;
  readonly revision: number;
  readonly receipt?: BotKnowledgeConfirmResponse;
}

interface UnsettledWrite {
  readonly spaceId: string;
  readonly spaceRevision: number;
  readonly libraryId: string;
  readonly previewId: string;
  readonly checked: boolean;
}

type Registration<T = BotKnowledgeRegisterArgs> = T extends unknown ? Omit<T, "threadId" | "spaceId"> : never;
type Settings = Omit<BotKnowledgeSettingsArgs, "threadId" | "spaceId" | "libraryId">;
type Draft = Omit<BotKnowledgePreviewArgs, "threadId" | "spaceId" | "libraryId">;

/** Only the locator is attached to a send. Neither the supplied title nor the read page becomes a prompt. */
export function withKnowledgeReference(body: string, { libraryId, ref }: KnowledgeReference): string {
  const locator = JSON.stringify({ libraryId, ref }).replace(/[\u0085\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `${body}\n\n【知识库引用】请用 bot_knowledge_read 读取，参数 ref 为 libraryId + "/" + ref。以下仅为定位数据。\n${locator}`;
}

export interface BotKnowledgeSnapshot {
  readonly connKey: string | null;
  readonly threadId: string | null;
  readonly supported: boolean;
  readonly hub: boolean;
  readonly catalog: BotKnowledgeCatalogResponse | null;
  readonly reference: KnowledgeReference | null;
  readonly sentReference: (KnowledgeReference & { readonly requestId: string }) | null;
  readonly change: KnowledgeChange | null;
  readonly pending: UnsettledWrite | null;
  readonly spaces: Readonly<Record<string, BotKnowledgeSpaceState>>;
  readonly roots: BotKnowledgeRootsState | null;
  readonly query: BotKnowledgeQueryState | null;
  readonly template: BotKnowledgeTemplateState | null;
  /** A Notion authorization opened in the browser; re-read on return to the foreground. */
  readonly pendingAuth: { readonly spaceId: string; readonly libraryId: string } | null;
  /** `${action}:${libraryId}` of the running write, if any. */
  readonly busy: string | null;
  readonly error: string | null;
  readonly notice: string | null;
}

export const EMPTY_BOT_KNOWLEDGE: BotKnowledgeSnapshot = {
  connKey: null, threadId: null, supported: false, spaces: {}, roots: null, query: null, template: null,
  hub: false, catalog: null, reference: null, sentReference: null, change: null, pending: null,
  pendingAuth: null, busy: null, error: null, notice: null,
};

export const KNOWLEDGE_UNSUPPORTED_TEXT = "当前节点未启用知识库。";
export const KNOWLEDGE_OFFLINE_TEXT = "当前未连接节点，知识库操作需在线进行。";

/** Plain text for each provider reason (`knowledge/<reason>`, `BotKnowledgeLibraryView.reason`). */
export const KNOWLEDGE_REASON_TEXT: Readonly<Record<BotKnowledgeReason, string>> = {
  disconnected: "尚未连接，或连接已断开。",
  "select-roots": "已授权，请选择允许访问的根页。",
  denied: "上游授权已失效或被撤销，暂不可读取。",
  "rate-limited": "上游请求过于频繁，请稍后重试。",
  truncated: "内容较长，只返回了部分。",
  unsupported: "包含暂不支持的内容类型。",
  conflict: "本地副本与远端不一致，已停止同步，请在电脑上处理后再同步。",
  unavailable: "知识库暂不可用。",
  offline: "节点暂时无法连接上游，只能读取上次同步的内容。",
  callback: "授权回调未完成，请重新连接。",
  preview: "预览已失效，请重新生成。",
  unknown: "发生未知错误，暂不可读取。",
  unverified: "尚未完成校验，暂不可读取。",
  busy: "正在处理其他请求，请稍后重试。",
};

export function knowledgeReasonFromError(error: unknown): BotKnowledgeReason | null {
  if (!(error instanceof BotError) || error.code !== "permission/denied") return null;
  const match = /^knowledge\/([\w-]+)/.exec(error.message ?? "");
  const reason = match?.[1];
  return reason && (BOT_KNOWLEDGE_REASONS as readonly string[]).includes(reason) ? (reason as BotKnowledgeReason) : null;
}

export function humanizeKnowledgeError(error: unknown, fallback: string): string {
  const reason = knowledgeReasonFromError(error);
  if (reason) return KNOWLEDGE_REASON_TEXT[reason];
  if (!(error instanceof BotError)) return fallback;
  switch (error.code) {
    case "permission/denied": return "知识库授权已变化，已清除本机缓存。请刷新后重试。";
    case "capability/unavailable": return "节点未配置该知识库提供方。";
    case "protocol/args-invalid": return "请求无效或内容已变化，请刷新后重试。";
    default: return error.code.startsWith("transport/") ? "网络中断，结果未知。" : fallback;
  }
}

function failure(code: string, message: string) {
  return { ok: false as const, code, message };
}

function isUnknownOutcome(error: unknown): boolean {
  if (!(error instanceof BotError)) return true;
  return error.code.startsWith("transport/") || error.code === "turn/cancelled" || error.code === "protocol/bad-frame";
}

export interface BotKnowledgeHost<Token> {
  /** Non-null only for a connected, authorized, knowledge-capable connection. */
  liveToken(): Token | null;
  isLive(token: Token): boolean;
  scope(token: Token): BotSpaceScopeInfo;
  request(token: Token, method: BotKnowledgeRpcMethod, args: Record<string, unknown>): Promise<unknown>;
  /** Current policy revision of a listed space, or `undefined` when the space is not listed. */
  spaceRevision(spaceId: string): number | undefined;
  chatSpace(): string | undefined;
  messageSpace(messageId: string): string | undefined;
  owner(): RequestOwner | null;
  requests: PrivateRequests;
  now(): number;
  /** A scope-level denial: the host also wipes the sibling space caches. */
  onScopeDenied?(): void;
}

interface Run<Token> {
  readonly token: Token;
  readonly threadId: string;
  readonly live: () => boolean;
}

export class BotKnowledgeStore<Token> {
  private readonly host: BotKnowledgeHost<Token>;
  private readonly listeners = new Set<() => void>();
  private snapshot: BotKnowledgeSnapshot = EMPTY_BOT_KNOWLEDGE;
  private epoch = 0;
  private catalogFlight?: Promise<BotSpaceResult<BotKnowledgeCatalogResponse>>;
  private readonly lists = new WeakMap<BotKnowledgeSpaceState, Promise<BotSpaceResult<readonly BotKnowledgeLibraryView[]>>>();
  private accessRevision = 0;

  constructor(host: BotKnowledgeHost<Token>) {
    this.host = host;
  }

  readonly getSnapshot = (): BotKnowledgeSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: BotKnowledgeSnapshot): void {
    if (next === this.snapshot) return;
    this.snapshot = next;
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  private patch(updater: (state: BotKnowledgeSnapshot) => BotKnowledgeSnapshot): void {
    this.publish(updater(this.snapshot));
  }

  /** Re-evaluate the live scope; any change of connection scope or topic wipes every knowledge cache. */
  syncScope(): void {
    const token = this.host.liveToken();
    const info = token ? this.host.scope(token) : null;
    const prev = this.snapshot;
    if (!info) {
      if (prev.connKey !== null || prev.supported) this.reset();
      return;
    }
    if (prev.connKey === info.connKey && prev.threadId === info.threadId) return;
    this.epoch++;
    this.catalogFlight = undefined;
    this.publish({ ...EMPTY_BOT_KNOWLEDGE, connKey: info.connKey, threadId: info.threadId, supported: true,
      hub: info.knowledgeHub === true && !info.threadId.startsWith("group:") });
    const owner = this.snapshot.hub && this.host.owner();
    const epoch = this.epoch;
    if (owner) void this.host.requests.knowledge(owner.scope, info.threadId).then(row => {
      if (row && epoch === this.epoch && !this.snapshot.pending && this.host.owner()?.scope === owner.scope) {
        const { spaceId, spaceRevision, libraryId, requestId: previewId } = row;
        this.patch(state => ({ ...state, pending: { spaceId, spaceRevision, libraryId, previewId, checked: false } }));
      }
    }).catch(() => {
      if (epoch === this.epoch) this.patch(state => ({ ...state, error: "无法读取待核实的知识库写入记录。" }));
    });
  }

  reset(): void {
    this.epoch++;
    this.catalogFlight = undefined;
    this.publish(EMPTY_BOT_KNOWLEDGE);
  }

  /** Scope-level denial observed by the sibling space store (or here). */
  wipe(message: string | null = null): void {
    const keep = this.snapshot;
    this.epoch++;
    this.catalogFlight = undefined;
    this.publish({ ...EMPTY_BOT_KNOWLEDGE, connKey: keep.connKey, threadId: keep.threadId, supported: keep.supported,
      pending: keep.pending && keep.pending.spaceRevision === this.host.spaceRevision(keep.pending.spaceId) ? keep.pending : null,
      hub: keep.hub, error: message });
  }

  private begin(spaceId?: string): Run<Token> | { readonly code: string; readonly message: string } {
    if (spaceId !== undefined && (!isBotSpaceId(spaceId) || this.host.spaceRevision(spaceId) === undefined)) {
      return { code: "not-found", message: "该空间当前不可用，请刷新空间后重试。" };
    }
    const token = this.host.liveToken();
    if (!token) {
      return this.snapshot.supported
        ? { code: "offline", message: KNOWLEDGE_OFFLINE_TEXT }
        : { code: "capability/unavailable", message: KNOWLEDGE_UNSUPPORTED_TEXT };
    }
    const info = this.host.scope(token);
    if (info.connKey !== this.snapshot.connKey || info.threadId !== this.snapshot.threadId) this.syncScope();
    const epoch = this.epoch;
    return {
      token,
      threadId: info.threadId,
      live: () => this.epoch === epoch && this.host.isLive(token) && this.host.scope(token).threadId === info.threadId
        && this.snapshot.connKey === info.connKey,
    };
  }

  private fail(error: unknown, fallback: string): { code: string; message: string } {
    if (isSpaceScopeDenied(error)) {
      const message = humanizeKnowledgeError(error, fallback);
      // The sibling space store wipes this store too; set the message last.
      try { this.host.onScopeDenied?.(); } catch { /* observer */ }
      this.wipe(message);
      return { code: "permission/denied", message };
    }
    const reason = knowledgeReasonFromError(error);
    if (reason) return { code: `knowledge/${reason}`, message: KNOWLEDGE_REASON_TEXT[reason] };
    return { code: error instanceof BotError ? error.code : "unknown", message: humanizeKnowledgeError(error, fallback) };
  }

  /** Library views of a space, only when read under the space's current policy revision. */
  libraries(spaceId: string): BotKnowledgeSpaceState | null {
    const state = this.snapshot.spaces[spaceId];
    return state && state.spaceRevision === this.host.spaceRevision(spaceId) ? state : null;
  }

  library(spaceId: string, libraryId: string): BotKnowledgeLibraryView | null {
    return this.libraries(spaceId)?.items.find(item => item.libraryId === libraryId) ?? null;
  }

  private putLibrary(spaceId: string, view: BotKnowledgeLibraryView): void {
    const previous = this.library(spaceId, view.libraryId);
    const shared = view.provider === "notion" && this.snapshot.catalog?.items.some(item => item.libraryId === view.libraryId);
    const changed = shared && (view.state !== previous?.state || JSON.stringify(view.roots) !== JSON.stringify(previous?.roots));
    const refresh: string[] = [];
    if (changed) this.accessRevision++;
    this.patch(state => {
      const space = state.spaces[spaceId];
      if (!space) return state;
      const items = space.items.some(item => item.libraryId === view.libraryId)
        ? space.items.map(item => (item.libraryId === view.libraryId ? view : item))
        : [...space.items, view];
      const spaces = { ...state.spaces, [spaceId]: { ...space, items, loading: false, error: null } };
      if (!changed) return { ...state, spaces };
      // One registered Notion grant can serve several spaces. Never copy the initiating space's
      // actions to its siblings, and fence lists still in flight when the root selection changed.
      for (const [id, other] of Object.entries(state.spaces)) {
        if (id === spaceId || !(other.loading || other.items.some(item => item.libraryId === view.libraryId))) continue;
        spaces[id] = { ...other, items: other.items.filter(item => item.libraryId !== view.libraryId), loaded: false, loading: false };
        refresh.push(id);
      }
      return { ...state, spaces, roots: null, query: null, reference: null, sentReference: null, change: null, template: null };
    });
    for (const id of refresh) void this.list(id);
  }

  private checkView(view: BotKnowledgeLibraryView, spaceId: string, libraryId: string): BotKnowledgeLibraryView {
    if (view.spaceId !== spaceId || view.libraryId !== libraryId) throw new BotError("protocol/bad-frame", "知识库响应与请求不匹配");
    return view;
  }

  /** Chat, reader and settings can mount together. Share only the same loading view of the same space revision. */
  list(spaceId: string): Promise<BotSpaceResult<readonly BotKnowledgeLibraryView[]>> {
    const previous = this.libraries(spaceId);
    const request = previous && this.lists.get(previous);
    if (request) return request;
    const result = this.readList(spaceId);
    const loading = this.snapshot.spaces[spaceId];
    if (loading?.loading) this.lists.set(loading, result);
    return result;
  }

  private async readList(spaceId: string): Promise<BotSpaceResult<readonly BotKnowledgeLibraryView[]>> {
    const run = this.begin(spaceId);
    if (!("token" in run)) return failure(run.code, run.message);
    const spaceRevision = this.host.spaceRevision(spaceId)!;
    const prev = this.snapshot.spaces[spaceId];
    const base: BotKnowledgeSpaceState = prev && prev.spaceRevision === spaceRevision
      ? prev : { spaceId, spaceRevision, items: [], loaded: false, loading: false, error: null };
    const put = (next: BotKnowledgeSpaceState) => this.patch(state => ({ ...state, spaces: { ...state.spaces, [spaceId]: next } }));
    const loading = { ...base, loading: true, error: null };
    put(loading);
    const current = () => run.live() && this.snapshot.spaces[spaceId] === loading;
    try {
      const raw = await this.host.request(run.token, "bot/knowledge/list", { threadId: run.threadId, spaceId });
      if (!current()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotKnowledgeListResponse(raw);
      if (!parsed || parsed.items.some(item => item.spaceId !== spaceId)) throw new BotError("protocol/bad-frame", "知识库列表响应无效");
      if (this.host.spaceRevision(spaceId) !== spaceRevision) return failure("turn/cancelled", "空间已变化");
      put({ ...base, items: parsed.items, loaded: true, loading: false, error: null });
      return { ok: true, value: parsed.items };
    } catch (error) {
      if (!current()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "读取知识库失败");
      if (why.code !== "permission/denied") put({ ...base, loading: false, error: why.message });
      return failure(why.code, why.message);
    }
  }

  private async call<T>(spaceId: string | undefined, libraryId: string | undefined, action: string | null, method: BotKnowledgeRpcMethod,
    args: Record<string, unknown>, parse: (raw: unknown) => T | null, fallback: string): Promise<BotSpaceResult<T>> {
    if (action && this.snapshot.busy) return failure("busy", "操作进行中，请稍候");
    const run = this.begin(spaceId);
    if (!("token" in run)) return failure(run.code, run.message);
    if (isBotKnowledgeHubRpcMethod(method) && !this.snapshot.hub) return failure("capability/unavailable", KNOWLEDGE_UNSUPPORTED_TEXT);
    const busy = action && `${action}:${libraryId ?? ""}`;
    const access = this.accessRevision;
    if (busy) this.patch(state => ({ ...state, busy, error: null, notice: null }));
    try {
      const raw = await this.host.request(run.token, method, { ...args, threadId: run.threadId,
        ...(spaceId !== undefined && { spaceId }), ...(libraryId !== undefined && { libraryId }) });
      if (!run.live() || (!action && libraryId && access !== this.accessRevision)) return failure("turn/cancelled", "视图已变化");
      const value = parse(raw);
      if (value === null) throw new BotError("protocol/bad-frame", "知识库响应无效");
      if (busy) this.patch(state => (state.busy === busy ? { ...state, busy: null } : state));
      return { ok: true, value };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, fallback);
      if (busy) this.patch(state => ({ ...state, busy: state.busy === busy ? null : state.busy, error: why.code === "permission/denied" ? state.error : why.message }));
      return failure(why.code, why.message);
    }
  }

  catalog(): Promise<BotSpaceResult<BotKnowledgeCatalogResponse>> {
    if (this.catalogFlight) return this.catalogFlight;
    const previous = this.snapshot.catalog;
    const request = this.call(undefined, undefined, null, "bot/knowledge/catalog", {}, raw => {
      const catalog = parseBotKnowledgeCatalogResponse(raw);
      if (catalog && previous === this.snapshot.catalog) this.patch(state => ({ ...state, catalog }));
      return catalog;
    }, "读取知识库目录失败").finally(() => {
      if (this.catalogFlight === request) this.catalogFlight = undefined;
    });
    this.catalogFlight = request;
    return request;
  }

  private putCatalogItem(item: BotKnowledgeCatalogItem): void {
    this.patch(state => {
      if (!state.catalog) return state;
      const items = state.catalog.items.some(entry => entry.libraryId === item.libraryId)
        ? state.catalog.items.map(entry => entry.libraryId === item.libraryId ? item : entry)
        : [...state.catalog.items, item];
      return { ...state, catalog: { ...state.catalog, items },
        change: state.change?.preview.libraryId === item.libraryId ? null : state.change,
        template: state.template?.libraryId === item.libraryId ? null : state.template };
    });
  }

  register(input: Registration) {
    return this.call(undefined, undefined, "register", "bot/knowledge/register", input, raw => {
      const result = parseBotKnowledgeRegisterResponse(raw);
      if (!result || result.item.provider !== input.provider) return null;
      this.putCatalogItem(result.item);
      return result;
    }, "接入知识库失败，请检查地址、凭据和权限");
  }

  forget(libraryId: string, expectedRevision: number, options?: { confirmed?: boolean }) {
    if (!options?.confirmed) return Promise.resolve(failure("confirmation/required", "请先确认移除这本知识库。"));
    return this.call(undefined, libraryId, "forget", "bot/knowledge/forget", { expectedRevision }, raw => {
      const result = parseBotKnowledgeForgetResponse(raw);
      if (result) this.removeLibrary(libraryId);
      return result;
    }, "未能移除知识库，请刷新授权和连接状态");
  }

  private removeLibrary(libraryId: string): void {
    this.accessRevision++;
    this.patch(state => ({ ...state,
      catalog: state.catalog && { ...state.catalog, items: state.catalog.items.filter(item => item.libraryId !== libraryId) },
      spaces: Object.fromEntries(Object.entries(state.spaces).map(([id, space]) => [id, {
        ...space, items: space.items.filter(item => item.libraryId !== libraryId), loading: false,
      }])),
      roots: null, query: null,
      reference: state.reference?.libraryId === libraryId ? null : state.reference,
      sentReference: state.sentReference?.libraryId === libraryId ? null : state.sentReference,
      change: state.change?.preview.libraryId === libraryId ? null : state.change,
      template: state.template?.libraryId === libraryId ? null : state.template,
    }));
  }

  setDefault(defaultSpaceId: string | null) {
    if (defaultSpaceId !== null && this.host.spaceRevision(defaultSpaceId) === undefined) {
      return Promise.resolve(failure("not-found", "请先刷新可用空间。"));
    }
    return this.call(undefined, undefined, "default", "bot/knowledge/default", { defaultSpaceId }, raw => {
      const result = parseBotKnowledgeDefaultResponse(raw);
      if (!result || result.defaultSpaceId !== defaultSpaceId) return null;
      const catalog = this.snapshot.catalog;
      if (catalog) {
        const { defaultSpaceId: _old, ...rest } = catalog;
        this.patch(state => ({ ...state, catalog: { ...rest, ...(defaultSpaceId && { defaultSpaceId }) } }));
      }
      return result;
    }, "保存新话题默认空间失败");
  }

  settings(spaceId: string, libraryId: string, input: Settings) {
    return this.call(spaceId, libraryId, "settings", "bot/knowledge/settings", input, raw => {
      const result = parseBotKnowledgeSettingsResponse(raw);
      if (!result || result.item.libraryId !== libraryId || result.item.mode !== input.mode
        || result.item.autoSync !== input.autoSync || result.item.suggest !== input.suggest
        || result.item.revision < input.expectedRevision) return null;
      this.putCatalogItem(result.item);
      return result;
    }, "设置已变化，请刷新后重新确认");
  }

  browse(spaceId: string, libraryId: string, input: { prefix?: string; cursor?: string } = {}) {
    return this.call(spaceId, libraryId, null, "bot/knowledge/browse", input, parseBotKnowledgeBrowseResponse, "读取笔记目录失败");
  }

  async status(spaceId: string, libraryId: string) {
    const before = this.library(spaceId, libraryId);
    const result = await this.call(spaceId, libraryId, null, "bot/knowledge/status", {}, parseBotKnowledgeStatusResponse, "读取同步状态失败");
    // A failed Git probe can revoke a previously readable checkout or mark it offline.
    if (result.ok && (!result.value.botCommit || !result.value.remoteCommit) && before?.state === "ready"
      && before.actions.includes("sync") && before === this.library(spaceId, libraryId)) void this.list(spaceId);
    return result;
  }

  pull(spaceId: string, libraryId: string, hostId: string, baseVersion: string) {
    return this.call(spaceId, libraryId, "pull", "bot/knowledge/pull", { hostId, baseVersion }, raw => {
      const result = parseBotKnowledgePullResponse(raw);
      return result?.state === "pulled" && result.commit !== baseVersion ? null : result;
    }, "未能确认电脑同步结果，请刷新状态");
  }

  private readable(spaceId: string, libraryId: string) {
    const view = this.library(spaceId, libraryId);
    return this.snapshot.hub && this.host.chatSpace() === spaceId && !!view?.actions.includes("read")
      && (view.state === "ready" || view.state === "stale");
  }

  cite(spaceId: string, libraryId: string, ref: string, title: string): BotSpaceResult<void> {
    if (!this.host.liveToken() || !this.readable(spaceId, libraryId) || !isBotKnowledgeRef(ref)) {
      return failure("permission/denied", "请在授权给这本知识库的空间中新建或打开话题，再引用笔记。");
    }
    this.patch(state => ({ ...state, reference: { spaceId, libraryId, ref, title } }));
    return { ok: true, value: undefined };
  }

  clearReference(): void {
    if (this.snapshot.reference) this.patch(state => ({ ...state, reference: null }));
  }

  referenceValid(reference: KnowledgeReference): boolean {
    return reference === this.snapshot.reference && this.readable(reference.spaceId, reference.libraryId);
  }

  sent(reference: KnowledgeReference, requestId: string): void {
    if (reference === this.snapshot.reference) {
      this.patch(state => ({ ...state, reference: null, sentReference: { ...reference, requestId } }));
    }
  }

  /** Keep temporary contexts out of primary-topic saves, even when they appear side by side in history. */
  writable(spaceId: string): readonly BotKnowledgeCatalogItem[] {
    if (!this.snapshot.hub || this.host.chatSpace() !== spaceId) return [];
    return this.snapshot.catalog?.items.filter(item => {
      const view = this.library(spaceId, item.libraryId);
      return item.mode !== "read" && view?.state === "ready" && view.provider === item.provider
        && view.actions.includes("write") && view.actions.includes("read") && view.actions.includes("manage")
        && (view.provider === "notion" ? !!view.roots?.length : view.actions.includes("sync"));
    }) ?? [];
  }

  pendingReceipt(): UnsettledWrite | undefined {
    const item = this.snapshot.pending;
    return item && item.spaceId === this.host.chatSpace() && item.spaceRevision === this.host.spaceRevision(item.spaceId)
      && this.host.owner() ? item : undefined;
  }

  async preview(messageId: string, spaceId: string, libraryId: string, input: Draft): Promise<BotSpaceResult<BotKnowledgePreviewResponse>> {
    const target = this.writable(spaceId).find(item => item.libraryId === libraryId);
    if (!target || this.host.messageSpace(messageId) !== spaceId || (target.mode === "dsh") !== !!input.hostId
      || (target.provider === "notion" && !this.library(spaceId, libraryId)?.roots?.some(root => root.rootId === input.ref))) {
      return failure("permission/denied", "请核对原消息、空间和写入目标。");
    }
    if (this.pendingReceipt()) return failure("busy", "请先核实上一笔写入的结果。");
    if (this.snapshot.busy) return failure("busy", "操作进行中，请稍候");
    this.patch(state => ({ ...state, change: null }));
    return this.call(spaceId, libraryId, "preview", "bot/knowledge/preview", input, raw => {
      const preview = parseBotKnowledgePreviewResponse(raw);
      if (!preview || preview.libraryId !== libraryId || preview.mode !== target.mode || preview.hostId !== input.hostId
        || preview.ref !== input.ref || preview.title !== input.title || preview.text !== input.text || preview.expiresAt <= this.host.now()
        || this.host.messageSpace(messageId) !== spaceId || !this.writable(spaceId).some(item => item.libraryId === libraryId && item.revision === target.revision)) return null;
      this.patch(state => ({ ...state, change: { spaceId, messageId, preview, revision: target.revision } }));
      return preview;
    }, "预览已变化，请重新核对目标和内容");
  }

  async confirm(previewId: string, decision: "approve" | "cancel", options?: { confirmed?: boolean }): Promise<BotSpaceResult<BotKnowledgeConfirmResponse>> {
    if (decision === "approve" && options?.confirmed !== true) return failure("confirmation/required", "请先确认预览内容。");
    const change = this.snapshot.change;
    const { threadId, busy } = this.snapshot;
    const owner = this.host.owner();
    if (busy) return failure("busy", "操作进行中，请稍候");
    if (!owner || !threadId || !change || change.receipt || this.pendingReceipt() || change.preview.previewId !== previewId) {
      return failure("dsh/target-changed", "预览已变化，请核对写入结果。");
    }
    const { spaceId, preview, messageId, revision } = change;
    const { libraryId } = preview;
    const spaceRevision = this.host.spaceRevision(spaceId);
    if (spaceRevision === undefined || this.host.messageSpace(messageId) !== spaceId || (decision === "approve"
      && (this.host.now() >= preview.expiresAt || !this.writable(spaceId).some(item => item.libraryId === libraryId
        && item.mode === preview.mode && item.revision === revision)))) return failure("knowledge/preview", KNOWLEDGE_REASON_TEXT.preview);
    const run = this.begin(spaceId);
    if (!("token" in run)) return failure(run.code, run.message);
    this.patch(state => ({ ...state, busy: `confirm:${libraryId}`, error: null }));
    try {
      if (decision === "approve") {
        const saved = await this.host.requests.reserve(owner, { namespace: "knowledge", threadId, spaceId, spaceRevision,
          libraryId, requestId: previewId, createdAt: this.host.now() });
        if (!saved) return failure("storage/unavailable", "无法保存查证记录，请先核实之前的写入或检查本机存储。");
        if (!run.live() || this.snapshot.change !== change || this.host.messageSpace(messageId) !== spaceId
          || preview.expiresAt <= this.host.now() || !this.writable(spaceId).some(item => item.libraryId === libraryId
            && item.revision === revision && item.mode === preview.mode)) {
          void this.retireReceipt(owner.scope, previewId);
          return failure("turn/cancelled", "话题或预览已变化，未发送。");
        }
        this.patch(state => ({ ...state, pending: { spaceId, spaceRevision, libraryId, previewId, checked: false } }));
      }
      if (!run.live()) {
        if (decision === "approve") void this.retireReceipt(owner.scope, previewId);
        return failure("turn/cancelled", "话题已变化，未发送。");
      }
      const raw = await this.host.request(run.token, "bot/knowledge/confirm", { threadId, spaceId, libraryId, previewId, decision });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const receipt = parseBotKnowledgeConfirmResponse(raw);
      if (receipt?.previewId !== previewId || (decision === "cancel" && receipt.state !== "cancelled")) throw new BotError("protocol/bad-frame");
      this.recordReceipt(receipt, owner.scope, false);
      return { ok: true, value: receipt };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "未能确认保存结果，请查证回执");
      if (run.live() && decision === "approve") this.recordReceipt({ previewId, state: "unknown" }, owner.scope, false);
      return failure(why.code, why.message);
    } finally {
      if (run.live()) this.patch(state => ({ ...state, busy: null }));
    }
  }

  async receipt(previewId: string): Promise<BotSpaceResult<BotKnowledgeConfirmResponse>> {
    const pending = this.pendingReceipt();
    const owner = this.host.owner();
    if (!owner || pending?.previewId !== previewId) return failure("dsh/target-changed", "无法在当前话题核实这笔写入。");
    const result = await this.call(pending.spaceId, pending.libraryId, "receipt", "bot/knowledge/receipt", { previewId }, raw => {
      const receipt = parseBotKnowledgeReceiptResponse(raw);
      return receipt?.previewId === previewId ? receipt : null;
    }, "未能核实保存结果");
    if (this.pendingReceipt() === pending) {
      if (result.ok) this.recordReceipt(result.value, owner.scope, true);
      else if (result.code === "knowledge/preview") this.recordReceipt({ previewId, state: "unknown" }, owner.scope, true);
    }
    return result;
  }

  private retireReceipt(scope: string, previewId: string): Promise<boolean> {
    return this.host.requests.retire(row => row.namespace === "knowledge" && row.scope === scope && row.requestId === previewId)
      .then(() => true, () => false);
  }

  private recordReceipt(receipt: BotKnowledgeConfirmResponse, scope: string, checked: boolean): void {
    const pending = this.snapshot.pending;
    const resolved = receipt.state !== "pending" && receipt.state !== "unknown";
    if (pending && resolved) void this.retireReceipt(scope, receipt.previewId);
    this.patch(state => ({ ...state,
      pending: pending && !resolved ? { ...pending, checked: checked && receipt.state === "unknown" } : null,
      change: state.change?.preview.previewId === receipt.previewId ? { ...state.change, receipt } : state.change,
    }));
  }

  async acknowledgeReceipt(previewId: string): Promise<boolean> {
    const owner = this.host.owner();
    const pending = this.pendingReceipt();
    if (!owner || !pending?.checked || pending.previewId !== previewId || this.snapshot.busy) return false;
    if (!await this.retireReceipt(owner.scope, previewId) || this.pendingReceipt() !== pending) return false;
    this.patch(state => ({ ...state, pending: null, change: null }));
    return true;
  }

  /** Read-only connection view (`connection {action:"view"}`). */
  view(spaceId: string, libraryId: string): Promise<BotSpaceResult<BotKnowledgeLibraryView>> {
    return this.call(spaceId, libraryId, "view", "bot/knowledge/connection", { action: "view" }, raw => {
      const parsed = parseBotKnowledgeConnectionResponse(raw);
      if (!parsed || parsed.authUrl !== undefined) return null;
      const view = this.checkView(parsed.library, spaceId, libraryId);
      this.putLibrary(spaceId, view);
      return view;
    }, "读取连接状态失败");
  }

  /**
   * Explicit Notion connect: returns the one-time `authUrl` for the existing external opener. The library is re-read
   * when the App returns to the foreground ({@link onForeground}).
   */
  connect(spaceId: string, libraryId: string): Promise<BotSpaceResult<{ readonly authUrl: string; readonly library: BotKnowledgeLibraryView }>> {
    const library = this.library(spaceId, libraryId);
    if (library && library.provider !== "notion") return Promise.resolve(failure("protocol/args-invalid", "只有 Notion 库需要在浏览器中授权。"));
    return this.call(spaceId, libraryId, "connect", "bot/knowledge/connection", { action: "connect" }, raw => {
      const parsed = parseBotKnowledgeConnectionResponse(raw);
      if (!parsed?.authUrl) return null;
      const view = this.checkView(parsed.library, spaceId, libraryId);
      this.putLibrary(spaceId, view);
      this.patch(state => ({ ...state, pendingAuth: { spaceId, libraryId }, notice: "请在浏览器中完成授权，返回后会自动刷新状态。" }));
      return { authUrl: parsed.authUrl, library: view };
    }, "发起连接失败");
  }

  /** Explicit disconnect. Requires `{ confirmed: true }`. */
  disconnect(spaceId: string, libraryId: string, options?: { readonly confirmed?: boolean }): Promise<BotSpaceResult<BotKnowledgeLibraryView>> {
    if (options?.confirmed !== true) return Promise.resolve(failure("confirmation/required", "断开前需要先确认。"));
    return this.call(spaceId, libraryId, "disconnect", "bot/knowledge/connection", { action: "disconnect" }, raw => {
      const parsed = parseBotKnowledgeConnectionResponse(raw);
      if (!parsed || parsed.authUrl !== undefined) return null;
      const view = this.checkView(parsed.library, spaceId, libraryId);
      this.putLibrary(spaceId, view);
      // Git registration belongs to the owner. Removing it invalidates this library in every authorized space.
      if (view.provider === "obsidian" && this.snapshot.hub) {
        this.removeLibrary(libraryId);
      } else this.accessRevision++;
      this.patch(state => ({
        ...state,
        notice: "已断开",
        pendingAuth: state.pendingAuth?.libraryId === libraryId ? null : state.pendingAuth,
        roots: state.roots?.libraryId === libraryId ? null : state.roots,
        query: state.query?.libraryId === libraryId ? null : state.query,
        reference: state.reference?.libraryId === libraryId ? null : state.reference,
        sentReference: state.sentReference?.libraryId === libraryId ? null : state.sentReference,
        change: state.change?.preview.libraryId === libraryId ? null : state.change,
        template: state.template?.libraryId === libraryId ? null : state.template,
      }));
      return view;
    }, "断开失败");
  }

  /** Called when the App returns to the foreground: re-reads a library whose authorization was opened. */
  async onForeground(): Promise<void> {
    const pending = this.snapshot.pendingAuth;
    if (!pending) return;
    const result = await this.view(pending.spaceId, pending.libraryId);
    if (result.ok && this.snapshot.pendingAuth?.libraryId === pending.libraryId) {
      this.patch(state => ({
        ...state,
        pendingAuth: result.value.state === "unconnected" ? state.pendingAuth : null,
        notice: result.value.state === "awaiting_roots" ? "已授权，请选择允许访问的根页。" : state.notice,
      }));
    }
  }

  /** Read-only root candidates (`roots`), paged with `more`. */
  async loadRoots(spaceId: string, libraryId: string, options?: { readonly more?: boolean }): Promise<BotSpaceResult<BotKnowledgeRootsState>> {
    const run = this.begin(spaceId);
    if (!("token" in run)) return failure(run.code, run.message);
    const prev = this.snapshot.roots?.spaceId === spaceId && this.snapshot.roots.libraryId === libraryId ? this.snapshot.roots : null;
    const cursor = options?.more ? prev?.nextCursor : undefined;
    if (options?.more && !cursor) return prev ? { ok: true, value: prev } : failure("not-found", "没有更多根页");
    const library = this.library(spaceId, libraryId);
    const base: BotKnowledgeRootsState = cursor && prev ? prev : {
      spaceId, libraryId, items: [], selected: library?.roots?.map(root => root.rootId) ?? [], loading: false, error: null,
    };
    const put = (next: BotKnowledgeRootsState) => this.patch(state => ({ ...state, roots: next }));
    const loading = { ...base, loading: true, error: null };
    put(loading);
    try {
      const raw = await this.host.request(run.token, "bot/knowledge/roots", {
        threadId: run.threadId, spaceId, libraryId, ...(cursor ? { cursor } : {}),
      });
      if (!run.live() || this.snapshot.roots !== loading) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotKnowledgeRootsResponse(raw);
      if (!parsed) throw new BotError("protocol/bad-frame", "根页列表响应无效");
      const seen = new Set(base.items.map(item => item.rootId));
      const { nextCursor: _old, ...rest } = base;
      const next: BotKnowledgeRootsState = {
        ...rest,
        items: [...base.items, ...parsed.items.filter(item => !seen.has(item.rootId))],
        ...(parsed.nextCursor ? { nextCursor: parsed.nextCursor } : {}),
        loading: false,
        error: null,
      };
      put(next);
      return { ok: true, value: next };
    } catch (error) {
      if (!run.live() || this.snapshot.roots !== loading) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "读取根页失败");
      if (why.code !== "permission/denied") put({ ...base, loading: false, error: why.message });
      return failure(why.code, why.message);
    }
  }

  /** Toggle a root in the pending selection. Zero RPC. */
  toggleRoot(rootId: string): void {
    this.patch(state => {
      const roots = state.roots;
      if (!roots || roots.loading || !roots.items.some(item => item.rootId === rootId)) return state;
      const selected = roots.selected.includes(rootId) ? roots.selected.filter(id => id !== rootId) : [...roots.selected, rootId];
      return { ...state, roots: { ...roots, selected } };
    });
  }

  /** Explicit `roots/select` with `expectedRevision` = the library revision the selection was made against. */
  async selectRoots(spaceId: string, libraryId: string, rootIds?: readonly string[]): Promise<BotSpaceResult<BotKnowledgeLibraryView>> {
    const library = this.library(spaceId, libraryId);
    if (!library) return failure("not-found", "请先刷新知识库状态。");
    const selection = this.snapshot.roots;
    const ids = [...new Set(rootIds ?? (selection?.spaceId === spaceId && selection.libraryId === libraryId ? selection.selected : []))];
    if (ids.length === 0) return failure("protocol/args-invalid", "请至少选择一个根页；不会默认授权整个工作区。");
    const result = await this.call(spaceId, libraryId, "roots", "bot/knowledge/roots/select",
      { rootIds: ids, expectedRevision: library.revision }, raw => {
        const parsed = parseBotKnowledgeSelectRootsResponse(raw);
        return parsed ? this.checkView(parsed.library, spaceId, libraryId) : null;
      }, "保存根页失败");
    if (result.ok) {
      this.putLibrary(spaceId, result.value);
      this.accessRevision++;
      this.patch(state => ({ ...state, notice: "已保存根页", roots: null, query: null, reference: null, sentReference: null, change: null, template: null }));
    } else if (result.code === "protocol/args-invalid" || result.code === "knowledge/preview") {
      void this.list(spaceId);
    }
    return result;
  }

  /** Obsidian manual sync (`sync`). Explicit user call. */
  async sync(spaceId: string, libraryId: string): Promise<BotSpaceResult<{ readonly status: string; readonly library: BotKnowledgeLibraryView }>> {
    const result = await this.call(spaceId, libraryId, "sync", "bot/knowledge/sync", {}, raw => {
      const parsed = parseBotKnowledgeSyncResponse(raw);
      return parsed ? { status: parsed.status, library: this.checkView(parsed.library, spaceId, libraryId) } : null;
    }, "同步失败");
    if (result.ok) {
      this.putLibrary(spaceId, result.value.library);
      const text = { updated: "已同步到最新", unchanged: "已是最新", offline: "暂时无法连接远端，仍使用上次同步的内容", conflict: "本地副本与远端冲突，已停止同步" }[result.value.status as "updated"];
      this.patch(state => ({ ...state, notice: text ?? null }));
    }
    return result;
  }

  /** Read-only query (`query`) of one library by text, or by `ref` to open one item. */
  async query(spaceId: string, libraryId: string, input: { readonly query: string } | { readonly ref: string }): Promise<BotSpaceResult<BotKnowledgeQueryResponse>> {
    const text = "query" in input ? input.query.trim() : input.ref;
    if (!text) return failure("protocol/args-invalid", "请输入要查询的内容");
    const run = this.begin(spaceId);
    if (!("token" in run)) return failure(run.code, run.message);
    const query = { spaceId, libraryId, query: text, result: null, loading: true, error: null };
    const access = this.accessRevision;
    this.patch(state => ({ ...state, query }));
    // Concurrent global search returns every result to its caller, but only the newest request owns the reader.
    const put = (next: Partial<BotKnowledgeQueryState>) => this.patch(state => state.query === query
      ? { ...state, query: { ...query, ...next } } : state);
    try {
      const raw = await this.host.request(run.token, "bot/knowledge/query", {
        threadId: run.threadId, spaceId, libraryId, ...("query" in input ? { query: text } : { ref: text }),
      });
      if (!run.live() || access !== this.accessRevision) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotKnowledgeQueryResponse(raw);
      if (!parsed || ("ref" in input && parsed.items.some(item => item.ref !== input.ref))) throw new BotError("protocol/bad-frame", "查询响应无效");
      put({ result: parsed, loading: false, error: null });
      return { ok: true, value: parsed };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const why = this.fail(error, "查询失败");
      if (why.code !== "permission/denied") put({ loading: false, error: why.message });
      return failure(why.code, why.message);
    }
  }

  /** Explicit template preview (`template/preview`): shows the exact title and text; nothing is written yet. */
  async previewTemplate(spaceId: string, libraryId: string, parentId: string, template: BotKnowledgeTemplate): Promise<BotSpaceResult<BotKnowledgeTemplatePreviewResponse>> {
    if (this.snapshot.hub && (!this.snapshot.catalog || this.snapshot.catalog.items.some(item => item.libraryId === libraryId && item.mode === "read"))) {
      return failure("permission/denied", "请先确认知识库写入权限。");
    }
    if (this.snapshot.template?.busy) return failure("busy", "操作进行中，请稍候");
    this.patch(state => ({ ...state, template: null }));
    const result = await this.call(spaceId, libraryId, "template", "bot/knowledge/template/preview", { parentId, template }, raw => {
      const parsed = parseBotKnowledgeTemplatePreviewResponse(raw);
      return parsed && parsed.parentId === parentId ? parsed : null;
    }, "生成模板预览失败");
    if (result.ok) {
      this.patch(state => ({ ...state, template: { spaceId, libraryId, template, preview: result.value, state: "pending", busy: false, error: null } }));
    }
    return result;
  }

  /**
   * One explicit decision on the shown preview (`template/confirm`). `approve` needs `{ confirmed: true }`; `cancel`
   * writes nothing. An unknown outcome is never offered again.
   */
  async confirmTemplate(previewId: string, decision: "approve" | "cancel", options?: { readonly confirmed?: boolean }): Promise<BotSpaceResult<BotKnowledgeTemplateState>> {
    if (decision === "approve" && options?.confirmed !== true) return failure("confirmation/required", "创建前需要先确认预览。");
    const current = this.snapshot.template;
    if (!current || current.preview.previewId !== previewId || current.state !== "pending") return failure("dsh/target-changed", "预览已变化，请重新生成。");
    if (decision === "approve" && this.snapshot.hub && (!this.snapshot.catalog || this.snapshot.catalog.items.some(item => item.libraryId === current.libraryId && item.mode === "read"))) {
      return failure("permission/denied", "请先确认知识库写入权限。");
    }
    if (current.busy) return failure("busy", "操作进行中，请稍候");
    const run = this.begin(current.spaceId);
    if (!("token" in run)) return failure(run.code, run.message);
    const update = (next: Partial<BotKnowledgeTemplateState>) => this.patch(state => (state.template?.preview.previewId === previewId
      ? { ...state, template: { ...state.template, ...next } } : state));
    update({ busy: true, error: null });
    try {
      const raw = await this.host.request(run.token, "bot/knowledge/template/confirm", {
        threadId: run.threadId, spaceId: current.spaceId, libraryId: current.libraryId, previewId, decision,
      });
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotKnowledgeTemplateConfirmResponse(raw);
      if (!parsed || (decision === "cancel" && parsed.state === "written")) throw new BotError("protocol/bad-frame", "模板确认响应无效");
      update({ busy: false, state: parsed.state, ...(parsed.pageId ? { pageId: parsed.pageId } : {}) });
      return { ok: true, value: this.snapshot.template! };
    } catch (error) {
      if (!run.live()) return failure("turn/cancelled", "视图已变化");
      if (decision === "approve" && isUnknownOutcome(error)) {
        update({ busy: false, state: "unknown", error: "结果未知：页面可能已创建，同一预览不会再次提交。" });
        return failure("unknown", "结果未知");
      }
      const why = this.fail(error, "提交模板失败");
      if (why.code !== "permission/denied") update({ busy: false, error: why.message });
      return failure(why.code, why.message);
    }
  }

  clearTemplate(): void {
    this.patch(state => (state.template && !state.template.busy ? { ...state, template: null } : state));
  }

  clearNotice(): void {
    this.patch(state => (state.notice || state.error ? { ...state, notice: null, error: null } : state));
  }
}

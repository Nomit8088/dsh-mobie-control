/**
 * Pure Forge code review view-model, filtering, status classification, and
 * connection-scoped state controller (CET-086 Phase 1).
 *
 * Deliberately free of React Native imports so all logic is directly unit-testable
 * in `node --test`.
 */
import {
  CAP_FORGE_REVIEW,
  forgeChangeRequestCanonicalId,
  isForgeChangeRequestUrl,
  type ForgeChangeRequestDetail,
  type ForgeChangeRequestKey,
  type ForgeChangeRequestState,
  type ForgeChangeRequestSummary,
  type ForgeChecksRollup,
  type ForgeDiffFilesValue,
  type ForgeDiffPatchValue,
  type ForgeHostStatus,
  type ForgeListArgs,
  type ForgeListCounts,
  type ForgeListFilter,
  type ForgeListValue,
  type ForgeMergeability,
  type ForgeReviewDecision,
  type ForgeSessionBindingItem,
  type ForgeSessionBindingsValue,
  type ForgeSessionLinkValue,
  type ForgeSessionUnlinkValue,
} from "@dsh-mobile/protocol";

export type ForgeSemanticKind = "mergeable" | "failed" | "review" | "draft" | "merged" | "closed";
export type ForgeCiMicroState = "passed" | "failed" | "running" | "none";
export type ForgeQuickStatusFilter = "mergeable" | "failed" | null;
export type ForgeQuickPlatformFilter = "github" | "gitlab" | null;
export type ForgeLoadState = "idle" | "loading" | "refreshing" | "ready" | "error";

export interface ForgeEligibilitySnapshot {
  readonly active: { readonly hostId: string; readonly bindingId: string; readonly connectionGeneration: number } | null;
  readonly mode?: "exclusive" | "shared" | null;
  readonly caps: readonly string[];
}

export interface ForgeReviewTransport {
  getSnapshot(): ForgeEligibilitySnapshot;
  subscribe(listener: () => void): () => void;
  listForgeChangeRequests(args?: ForgeListArgs, signal?: AbortSignal): Promise<ForgeListValue>;
  getForgeChangeRequestDetail(url: string, options?: { refresh?: boolean }, signal?: AbortSignal): Promise<ForgeChangeRequestDetail>;
  listForgeDiffFiles(url: string, headSha?: string, signal?: AbortSignal): Promise<ForgeDiffFilesValue>;
  readForgeDiffPatch(url: string, path: string, headSha?: string, signal?: AbortSignal): Promise<ForgeDiffPatchValue>;
  listForgeSessionBindings(sessionId?: string, signal?: AbortSignal): Promise<ForgeSessionBindingsValue>;
  linkForgeSession(sessionId: string, url: string, signal?: AbortSignal): Promise<ForgeSessionLinkValue>;
  unlinkForgeSession(sessionId: string, url: string, signal?: AbortSignal): Promise<ForgeSessionUnlinkValue>;
}

/**
 * Forge is strictly available ONLY on an active exclusive-owner connection
 * whose host advertised `forge/review/v1`. Shared instances or hosts without
 * DSH Forge return `false` so the right dashboard screen and dots stay hidden.
 */
export function isForgeEligible(snapshot: ForgeEligibilitySnapshot | null | undefined): boolean {
  return Boolean(
    snapshot?.active
    && snapshot.mode === "exclusive"
    && snapshot.caps.includes(CAP_FORGE_REVIEW),
  );
}

export function forgeScopeKey(snapshot: ForgeEligibilitySnapshot | null | undefined): string | null {
  if (!isForgeEligible(snapshot) || !snapshot?.active) return null;
  const { hostId, bindingId, connectionGeneration } = snapshot.active;
  return `${hostId}:${bindingId}:${connectionGeneration}`;
}

export interface ForgeStatusPresentation {
  readonly kind: ForgeSemanticKind;
  readonly label: string;
  readonly ci: ForgeCiMicroState;
}

export function classifyForgeStatus(item: {
  readonly state?: ForgeChangeRequestState;
  readonly draft?: boolean;
  readonly checksRollup?: ForgeChecksRollup;
  readonly reviewDecision?: ForgeReviewDecision;
  readonly mergeability?: ForgeMergeability;
  readonly mergeReady?: boolean;
}): ForgeStatusPresentation {
  const ci: ForgeCiMicroState = item.checksRollup === "success"
    ? "passed"
    : item.checksRollup === "failure"
      ? "failed"
      : item.checksRollup === "pending"
        ? "running"
        : "none";

  if (item.state === "merged") return { kind: "merged", label: "已合入", ci };
  if (item.state === "closed") return { kind: "closed", label: "已关闭", ci };
  if (item.draft) return { kind: "draft", label: "草稿", ci };
  if (item.checksRollup === "failure") return { kind: "failed", label: "CI 失败", ci };
  if (item.mergeability === "conflicting") return { kind: "failed", label: "存在冲突", ci };
  if (item.reviewDecision === "changes-requested") return { kind: "failed", label: "要求修改", ci };
  if (
    item.mergeReady === true
    || (item.reviewDecision === "approved" && item.checksRollup !== "pending")
  ) {
    return { kind: "mergeable", label: "可合入", ci };
  }
  return { kind: "review", label: "待评审", ci };
}

const FORGE_STATUS_PRIORITY: Readonly<Record<ForgeSemanticKind, number>> = {
  failed: 5,
  review: 4,
  mergeable: 3,
  merged: 2,
  draft: 1,
  closed: 0,
};

/**
 * Picks the highest-priority PR/MR binding for a session so both the
 * home session row and the chat top-bar icon display a synchronized status color.
 */
export function pickPrimaryForgeBinding<
  T extends Parameters<typeof classifyForgeStatus>[0],
>(bindings: readonly T[] | undefined): { readonly item: T; readonly status: ForgeStatusPresentation } | null {
  if (!bindings || bindings.length === 0) return null;
  let best = bindings[0]!;
  let bestStatus = classifyForgeStatus(best);
  let bestRank = FORGE_STATUS_PRIORITY[bestStatus.kind];
  for (let i = 1; i < bindings.length; i += 1) {
    const candidate = bindings[i]!;
    const status = classifyForgeStatus(candidate);
    const rank = FORGE_STATUS_PRIORITY[status.kind];
    if (rank > bestRank) {
      best = candidate;
      bestStatus = status;
      bestRank = rank;
    }
  }
  return { item: best, status: bestStatus };
}

export function formatForgeRelativeTime(isoOrMs: string | number | undefined, nowMs = Date.now()): string {
  if (isoOrMs === undefined) return "";
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return `${Math.floor(diffDay / 30)}mo`;
}

export function formatForgeDuration(startedAt: string | null | undefined, completedAt: string | null | undefined, state: string): string {
  if (state === "pending") return "进行中";
  if (!startedAt || !completedAt) return state === "skipped" ? "已跳过" : state === "cancelled" ? "已取消" : "";
  const s = Date.parse(startedAt);
  const e = Date.parse(completedAt);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return "";
  const secs = Math.max(1, Math.round((e - s) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

export function formatForgeApprovals(item: Pick<ForgeChangeRequestSummary, "approvalsApproved" | "approvalsTotal" | "reviewDecision">): string {
  if (item.approvalsTotal !== undefined && item.approvalsTotal > 0) {
    return `${item.approvalsApproved ?? 0}/${item.approvalsTotal}`;
  }
  if (item.reviewDecision === "approved") return "1/1";
  return "0/1";
}

export function isForgeUrlQuery(query: string): boolean {
  return isForgeChangeRequestUrl(query.trim());
}

export interface ForgeFilterOptions {
  readonly tab: ForgeListFilter;
  readonly quickStatus?: ForgeQuickStatusFilter;
  readonly quickPlatform?: ForgeQuickPlatformFilter;
  readonly query?: string;
}

export function filterForgeItems(
  items: readonly ForgeChangeRequestSummary[],
  options: ForgeFilterOptions,
): ForgeChangeRequestSummary[] {
  const q = options.query?.trim().toLowerCase() ?? "";
  return items.filter((item) => {
    if (options.tab !== "all" && !item.categories.includes(options.tab)) return false;
    const status = classifyForgeStatus(item);
    if (options.quickStatus === "mergeable" && status.kind !== "mergeable") return false;
    if (options.quickStatus === "failed" && status.kind !== "failed") return false;
    if (options.quickPlatform && item.key.forge !== options.quickPlatform) return false;
    if (q) {
      const hay = [
        item.title,
        item.key.repository,
        item.shortRepo,
        `${item.prefix}${item.key.number}`,
        String(item.key.number),
        item.headBranch ?? "",
        item.baseBranch ?? "",
        item.author ?? "",
        item.key.host,
        item.key.url,
      ].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export interface ForgeReviewState {
  readonly scopeKey: string | null;
  readonly eligible: boolean;
  readonly loadState: ForgeLoadState;
  readonly items: readonly ForgeChangeRequestSummary[];
  readonly counts: ForgeListCounts;
  readonly hosts: readonly ForgeHostStatus[];
  readonly fetchedAt: number | null;
  readonly partial: boolean;
  readonly error: string | null;
  readonly bindingsBySession: ReadonlyMap<string, readonly ForgeSessionBindingItem[]>;
}

const EMPTY_COUNTS: ForgeListCounts = { all: 0, mergeable: 0, authored: 0, involved: 0 };
const EMPTY_BINDINGS: ReadonlyMap<string, readonly ForgeSessionBindingItem[]> = new Map();

export function emptyForgeReviewState(scopeKey: string | null = null, eligible = false): ForgeReviewState {
  return {
    scopeKey,
    eligible,
    loadState: "idle",
    items: [],
    counts: EMPTY_COUNTS,
    hosts: [],
    fetchedAt: null,
    partial: false,
    error: null,
    bindingsBySession: EMPTY_BINDINGS,
  };
}

export interface ForgeReviewController {
  getSnapshot(): ForgeReviewState;
  subscribe(listener: () => void): () => void;
  ensureLoaded(): void;
  refresh(): Promise<void>;
  refreshBindings(sessionId?: string): Promise<void>;
  linkSession(sessionId: string, url: string): Promise<ForgeSessionLinkValue>;
  unlinkSession(sessionId: string, url: string): Promise<ForgeSessionUnlinkValue>;
  dispose(): void;
}

/**
 * Connection-scoped Forge state holder. Resets immediately whenever the active
 * host, binding, or connection generation changes so data from one computer
 * never leaks to another.
 */
export function createForgeReviewController(transport: ForgeReviewTransport): ForgeReviewController {
  let state: ForgeReviewState = emptyForgeReviewState(
    forgeScopeKey(transport.getSnapshot()),
    isForgeEligible(transport.getSnapshot()),
  );
  const listeners = new Set<() => void>();
  let inflight: AbortController | null = null;
  let disposed = false;

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const setState = (next: ForgeReviewState) => {
    state = next;
    emit();
  };

  const syncScope = () => {
    const snap = transport.getSnapshot();
    const nextScope = forgeScopeKey(snap);
    const nextEligible = isForgeEligible(snap);
    if (nextScope === state.scopeKey && nextEligible === state.eligible) return;
    inflight?.abort();
    inflight = null;
    setState(emptyForgeReviewState(nextScope, nextEligible));
  };

  const unsubscribeTransport = transport.subscribe(syncScope);

  async function runFetch(forceRefresh: boolean): Promise<void> {
    if (disposed) return;
    syncScope();
    if (!state.eligible || !state.scopeKey) return;
    const scope = state.scopeKey;
    inflight?.abort();
    const controller = new AbortController();
    inflight = controller;

    const hasExisting = state.fetchedAt !== null;
    setState({
      ...state,
      loadState: hasExisting ? "refreshing" : "loading",
      error: null,
    });

    try {
      const [listRes, bindingsRes] = await Promise.all([
        transport.listForgeChangeRequests({ filter: "all", refresh: forceRefresh }, controller.signal),
        transport.listForgeSessionBindings(undefined, controller.signal).catch(() => null),
      ]);
      if (disposed || controller.signal.aborted || state.scopeKey !== scope) return;

      const bindingsMap = new Map<string, readonly ForgeSessionBindingItem[]>(state.bindingsBySession);
      if (bindingsRes) {
        bindingsMap.clear();
        for (const entry of bindingsRes.sessions) {
          if (entry.items.length > 0) bindingsMap.set(entry.sessionId, entry.items);
        }
      }

      setState({
        ...state,
        loadState: "ready",
        items: listRes.items,
        counts: listRes.counts,
        hosts: listRes.hosts,
        fetchedAt: listRes.fetchedAt,
        partial: listRes.partial === true,
        error: null,
        bindingsBySession: bindingsMap,
      });
    } catch (error) {
      if (disposed || controller.signal.aborted || state.scopeKey !== scope) return;
      const message = error instanceof Error && error.message ? error.message : "暂时无法拉取代码评审";
      setState({
        ...state,
        loadState: "error",
        error: message,
      });
    } finally {
      if (inflight === controller) inflight = null;
    }
  }

  async function refreshBindings(sessionId?: string): Promise<void> {
    if (disposed) return;
    syncScope();
    if (!state.eligible || !state.scopeKey) return;
    const scope = state.scopeKey;
    try {
      const res = await transport.listForgeSessionBindings(sessionId);
      if (disposed || state.scopeKey !== scope) return;
      const nextMap = new Map<string, readonly ForgeSessionBindingItem[]>(state.bindingsBySession);
      if (sessionId === undefined) {
        nextMap.clear();
        for (const entry of res.sessions) {
          if (entry.items.length > 0) nextMap.set(entry.sessionId, entry.items);
        }
      } else {
        const entry = res.sessions.find((s) => s.sessionId === sessionId);
        if (entry && entry.items.length > 0) nextMap.set(sessionId, entry.items);
        else nextMap.delete(sessionId);
      }
      setState({ ...state, bindingsBySession: nextMap });
    } catch {
      // Keep existing bindings snapshot on transient refresh failure.
    }
  }

  function applyLinkedSessionsUpdate(key: ForgeChangeRequestKey, linkedSessionIds: string[]) {
    const cid = forgeChangeRequestCanonicalId(key);
    const nextItems = state.items.map((item) =>
      forgeChangeRequestCanonicalId(item.key) === cid
        ? { ...item, linkedSessionIds }
        : item,
    );
    setState({ ...state, items: nextItems });
  }

  return {
    getSnapshot() {
      syncScope();
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    ensureLoaded() {
      syncScope();
      if (!state.eligible || state.loadState !== "idle") return;
      void runFetch(false);
    },
    refresh() {
      return runFetch(true);
    },
    refreshBindings,
    async linkSession(sessionId, url) {
      syncScope();
      const result = await transport.linkForgeSession(sessionId, url);
      applyLinkedSessionsUpdate(result.key, result.linkedSessions.map((s) => s.sessionId));
      void refreshBindings(sessionId);
      return result;
    },
    async unlinkSession(sessionId, url) {
      syncScope();
      const result = await transport.unlinkForgeSession(sessionId, url);
      applyLinkedSessionsUpdate(result.key, result.linkedSessions.map((s) => s.sessionId));
      void refreshBindings(sessionId);
      return result;
    },
    dispose() {
      disposed = true;
      inflight?.abort();
      inflight = null;
      unsubscribeTransport();
      listeners.clear();
    },
  };
}

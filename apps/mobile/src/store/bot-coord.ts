import {
  BOT_CAP_CHAT_FOLLOW, BOT_CHAT_FOLLOW_CHANGED, type BotFollowMode, type BotFollowSnapshot,
  BOT_CAP_COORD_PLAN, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH, BOT_COORD_MAX_LIMIT, BOT_COORD_TOPICS_RESET, BotError, botAuthEpochsEqual,
  isBotCoordChanged, parseBotCoordResult, parseBotCoordRpcArgs,
  type BotContextV1, type BotCoordChanged, type BotCoordEvent, type BotCoordGoal, type BotCoordMethod,
  type BotCoordResults, type BotRpcArgsMap, type BotDispatchPending, type BotDispatchState, type BotWorkEntry,
} from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { BotConnectionHandle } from "../transport/bot-connection.ts";
import type { ActiveBotSessionSnapshot } from "./bot-store.ts";

export type BotCoordTimeline = BotCoordResults["bot/coord/get"] & { events: BotCoordEvent[]; truncated: boolean };
type TimelineRead = <M extends "bot/coord/get" | "bot/coord/events">(method: M, args: BotRpcArgsMap[M]) => Promise<BotCoordResults[M]>;
export interface BotCoordSnapshot {
  chatFollow?: BotFollowSnapshot;
  nodeId: string; botId: string; threadId: string;
  online: boolean; busy: boolean; error?: string; watching: boolean;
  pending: BotDispatchPending[]; pendingCursor?: string;
  goals: BotCoordTimeline[]; goalCursor?: string;
  decision?: { confirmId: string; state: BotDispatchState | "submitting" | "check" };
  plan?: BotCoordResults["bot/coord/plan"];
  focusItemId?: string;
  focusPending?: Pick<BotDispatchPending, "confirmId" | "revision">;
}
interface Options {
  now(): number;
  current(conn: BotConnectionHandle, threadId: string): boolean;
  denied?(conn: BotConnectionHandle): void;
  operationId(): Promise<string>;
}
interface Binding {
  savingFollow?: boolean;
  conn: BotConnectionHandle; threadId: string; controller: AbortController;
  pending: boolean; view: boolean; dirty: boolean;
  work?: Promise<void>;
  resume?: BotCoordTimeline[];
  hosts?: ReadonlySet<string>;
  planRead?: BotCoordResults["bot/coord/plan"];
  displayed?: BotCoordResults["bot/coord/plan"];
}

function sameScope(a: BotContextV1, b: BotContextV1) {
  return a.nodeId === b.nodeId && a.botId === b.botId && a.accountId === b.accountId && a.deviceId === b.deviceId
    && a.registrationId === b.registrationId && a.bindingId === b.bindingId && a.policyRevision === b.policyRevision
    && botAuthEpochsEqual(a.authEpoch, b.authEpoch);
}

/** Memory only. Coordination reads and decisions never enter chat/turn recovery. */
export class BotCoordStore {
  private readonly options: Options;
  private readonly listeners = new Set<() => void>();
  private state: BotCoordSnapshot | null = null;
  private binding?: Binding;
  private context?: BotContextV1;
  private expiry?: ReturnType<typeof setTimeout>;

  constructor(options: Options) { this.options = options; }
  readonly getSnapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: BotCoordSnapshot | null) {
    this.state = state;
    for (const listener of this.listeners) {
      try { listener(); } catch { /* A UI observer must not interrupt session cleanup. */ }
    }
  }
  private detach() {
    const old = this.binding;
    this.binding = undefined;
    old?.controller.abort();
    if (old?.view && old.conn.isOpen() && Math.min(old.conn.context.leaseExpiresAt, old.conn.context.policyExpiresAt) > this.options.now()) {
      void old.conn.rpc("bot/coord/watch", { threadId: old.threadId, enabled: false }).catch(() => {});
    }
  }
  clear() {
    this.detach();
    clearTimeout(this.expiry);
    this.context = undefined;
    if (this.state) this.publish(null);
  }

  bind(active: ActiveBotSessionSnapshot | null, conn: BotConnectionHandle | null) {
    const ctx = active?.context;
    const threadId = active?.activeThreadId ?? ctx?.threadId;
    if (!active || !ctx || !threadId || threadId.startsWith("group:") || active.connectionState === "revoked"
      || active.revokedReason || ctx.nodeId !== active.nodeId || ctx.botId !== active.botId
      || active.dshAccess?.hosts.size === 0 || Math.min(ctx.leaseExpiresAt, ctx.policyExpiresAt) <= this.options.now()) return this.clear();
    if (this.context && (!sameScope(this.context, ctx) || this.state?.threadId !== threadId)) this.clear();
    if (active.connectionState !== "connected" || active.offlineReadOnly) {
      this.detach();
      if (this.state?.online) this.publish({ ...this.state, online: false, busy: false, watching: false, decision: undefined,
        plan: undefined, focusItemId: undefined, focusPending: undefined });
      return;
    }
    if (!conn || conn.context !== ctx || !this.options.current(conn, threadId)) return this.clear();
    const hosts = active.dshAccess?.context === ctx ? active.dshAccess.hosts : undefined;
    if (this.binding?.conn === conn && this.binding.threadId === threadId) {
      const old = this.binding.hosts;
      this.binding.hosts = hosts;
      if (!old || [...old].every(host => hosts?.has(host))) return;
      this.clear();
    }
    const pending = ctx.pendingDispatch === true && ctx.negotiatedCaps.includes(BOT_CAP_PENDING_DISPATCH);
    const view = ctx.coordView === true && ctx.negotiatedCaps.includes(BOT_CAP_COORD_VIEW);
    if (!pending && !view) return this.clear();
    this.detach();
    this.context = ctx;
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.clear(), Math.min(ctx.leaseExpiresAt, ctx.policyExpiresAt) - this.options.now());
    this.expiry.unref?.();
    this.binding = { conn, threadId, pending, view, controller: new AbortController(), dirty: false, hosts,
      resume: view ? this.state?.goals : undefined };
    this.publish({ nodeId: ctx.nodeId, botId: ctx.botId, threadId, online: true, busy: false, watching: false,
      pending: [], goals: [] });
    void this.refresh();
  }

  private current(b: Binding) {
    if (this.binding !== b) return false;
    if (this.options.current(b.conn, b.threadId)
      && Math.min(b.conn.context.leaseExpiresAt, b.conn.context.policyExpiresAt) > this.options.now()) return true;
    this.clear();
    return false;
  }
  private async request<M extends BotCoordMethod>(b: Binding, method: M, args: BotRpcArgsMap[M]): Promise<BotCoordResults[M]> {
    if (!this.current(b) || !parseBotCoordRpcArgs(method, args)) throw new Error("Invalid coordination request");
    const raw = await b.conn.rpc(method, args, { signal: b.controller.signal }).catch(error => {
      if (this.binding === b && error instanceof BotError && (error.code.startsWith("auth/")
        || error.code === "permission/denied" || error.code === "capability/forbidden")) {
        this.options.denied?.(b.conn);
        this.clear();
      }
      throw error;
    });
    const result = parseBotCoordResult(method, raw);
    if (!this.current(b) || !result) throw new Error("Invalid coordination reply");
    return result;
  }

  /** P6 read-only plan projection. It never changes the current thread or claims a target. */
  async plan(goalId: string): Promise<BotCoordResults["bot/coord/plan"] | undefined> {
    const b = this.binding, state = this.state;
    if (!b || !state || !b.view || b.conn.context.coordPlan !== true
      || !b.conn.context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN)) return;
    const goal = state.goals.find(item => item.goal.goalId === goalId)?.goal;
    if (!goal || goal.originThreadId !== b.threadId || !this.current(b)) return;
    b.planRead = b.displayed = undefined;
    const plan = await this.request(b, "bot/coord/plan", { threadId: b.threadId, goalId });
    if (plan.goalId !== goalId || plan.revision < goal.revision) return;
    return b.planRead = plan;
  }

  /** A read alone cannot establish what the user saw. The sheet acknowledges its rendered order. */
  shownPlan(plan: BotCoordResults["bot/coord/plan"]) {
    const b = this.binding;
    if (b && b.planRead === plan && this.current(b)) b.displayed = plan;
  }

  planSelection(ordinal: number) {
    const b = this.binding, plan = b?.displayed;
    if (!b || !plan || !plan.items[ordinal - 1] || !this.current(b) || !b.conn.context.coordPlan
      || !b.conn.offeredCaps?.includes(BOT_CAP_COORD_PLAN)
      || !b.conn.context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN)
      || !this.state?.goals.some(g => g.goal.goalId === plan.goalId && g.goal.revision === plan.revision)) return;
    return { viewRef: plan.goalId, ordinal };
  }

  async openOriginal(entry: Extract<BotWorkEntry, { kind: "dispatch" | "plan" }>, current: () => boolean, ordinal?: number) {
    const b = this.binding;
    if (!b || b.threadId !== entry.threadId || !current() || !this.current(b)) return false;
    if (entry.kind === "plan") {
      const shown = b.displayed;
      if (!ordinal || shown?.items[ordinal - 1]?.itemId !== entry.itemId || this.planSelection(ordinal)?.viewRef !== entry.goalId) return false;
      const plan = await this.request(b, "bot/coord/plan", { threadId: b.threadId, goalId: entry.goalId });
      const item = plan.items[ordinal - 1];
      if (!current() || !this.state || b.displayed !== shown || this.planSelection(ordinal)?.viewRef !== entry.goalId
        || plan.goalId !== shown.goalId || plan.revision !== shown.revision
        || plan.items.length !== shown.items.length || plan.items.some((row, i) => row.itemId !== shown.items[i]?.itemId
          || row.revision !== shown.items[i]?.revision) || !item || item.revision !== entry.revision || !item.ready
        || item.delivery !== "prepared" || item.execution !== "unknown" || item.freshness !== "current"
        || item.pending !== "none" || item.reason) return false;
      this.publish({ ...this.state, plan, focusItemId: item.itemId, focusPending: undefined });
      return true;
    }
    if (!b.pending) return false;
    await this.refresh();
    const seen = new Set<string>();
    while (this.current(b) && current()) {
      const page = this.state;
      if (!page?.online || page.busy || page.error) break;
      const row = page.pending.find(p => p.confirmId === entry.confirmId);
      if (row) {
        if (row.revision !== entry.revision || row.expiresAt <= this.options.now() || !b.hosts?.has(row.preview.hostId)) break;
        this.publish({ ...page, focusPending: { confirmId: row.confirmId, revision: row.revision }, plan: undefined, focusItemId: undefined });
        return true;
      }
      if (!page.pendingCursor || seen.has(page.pendingCursor) || seen.size >= 40) break;
      seen.add(page.pendingCursor);
      await this.refresh("pending");
    }
    return false;
  }

  closeOriginal() {
    if (this.state?.plan || this.state?.focusPending) {
      this.publish({ ...this.state, plan: undefined, focusItemId: undefined, focusPending: undefined });
    }
  }

  /** Cancel one unsubmitted plan item with the original revision and an idempotent operation id. */
  async cancelPlanItem(goalId: string, itemId: string, expectedRevision: number): Promise<BotCoordResults["bot/coord/cancel"] | undefined> {
    const b = this.binding, state = this.state;
    if (!b || !state || !b.view || b.conn.context.coordPlan !== true
      || !b.conn.context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN)) return;
    const goal = state.goals.find(item => item.goal.goalId === goalId)?.goal;
    if (!goal || !this.current(b)) return;
    const operationId = await this.options.operationId();
    const result = await this.request(b, "bot/coord/cancel", { threadId: goal.originThreadId, goalId, itemId, operationId, expectedRevision });
    if (this.current(b)) void this.refresh();
    return result;
  }

  async holdPlan(goalId: string, expectedRevision: number, held: boolean): Promise<BotCoordResults["bot/coord/hold"] | undefined> {
    const b = this.binding, state = this.state;
    if (!b || !state || !b.view || b.conn.context.coordPlan !== true
      || !b.conn.context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN)) return;
    const goal = state.goals.find(item => item.goal.goalId === goalId)?.goal;
    if (!goal || !this.current(b)) return;
    const operationId = await this.options.operationId();
    const result = await this.request(b, "bot/coord/hold", { threadId: goal.originThreadId, goalId, operationId, expectedRevision, held });
    if (this.current(b)) void this.refresh();
    return result;
  }

  private async readChatFollow(b: Binding) {
    if (!b.view || !b.conn.context.chatFollow || !b.conn.offeredCaps?.includes(BOT_CAP_CHAT_FOLLOW)
      || !b.conn.context.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW)) return;
    try {
      const chatFollow = await this.request(b, "bot/coord/follow", { action: "get", threadId: b.threadId });
      if (this.current(b) && this.state && chatFollow.threadId === b.threadId
        && chatFollow.revision >= (this.state.chatFollow?.revision ?? 0)) this.publish({ ...this.state, chatFollow });
    } catch { /* Re-read on the next watch. Never re-send a preference write. */ }
  }

  async changeChatFollow(snapshot: BotFollowSnapshot, target: string, mode: BotFollowMode): Promise<boolean> {
    const b = this.binding;
    if (!b || b.savingFollow || !this.current(b) || this.state?.chatFollow !== snapshot || snapshot.threadId !== b.threadId
      || !b.conn.context.chatFollow || !b.conn.offeredCaps?.includes(BOT_CAP_CHAT_FOLLOW)
      || !b.conn.context.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW)) return false;
    b.savingFollow = true;
    try {
      const chatFollow = await this.request(b, "bot/coord/follow", { threadId: b.threadId, action: "set", target, mode,
        expectedRevision: snapshot.revision });
      if (!this.current(b) || !this.state || chatFollow.threadId !== b.threadId || chatFollow.revision < snapshot.revision) return false;
      if (chatFollow.revision >= (this.state.chatFollow?.revision ?? 0)) this.publish({ ...this.state, chatFollow });
    } catch {
      if (this.current(b)) await this.readChatFollow(b);
    } finally { b.savingFollow = false; }
    return this.current(b) && this.state?.chatFollow?.changes.findLast(c => c.target === target)?.mode === mode;
  }

  changed(frame: BotCoordChanged): boolean {
    const b = this.binding, prior = this.state;
    if (!b?.view || !prior || !isBotCoordChanged(frame) || !this.current(b)) return false;
    if (frame.goalId === BOT_CHAT_FOLLOW_CHANGED) {
      if (frame.revision > (prior.chatFollow?.revision ?? -1)) void this.readChatFollow(b);
      return false;
    }
    if (frame.revision === 0 && frame.lastSeq === 0) {
      // A P4 reset belongs only to its original watch. P5 also invalidates the authorized topic list.
      const allTopics = frame.goalId === BOT_COORD_TOPICS_RESET && b.conn.context.coordTopics === true
        && b.conn.context.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS);
      if (!allTopics && frame.goalId !== bytesToHex(sha256(utf8ToBytes(b.threadId)))) return false;
      // Keep the watch on this socket, but fence off all old reads and pending decisions.
      this.binding = { conn: b.conn, threadId: b.threadId, hosts: b.hosts, view: b.view,
        pending: b.pending, controller: new AbortController(), dirty: false };
      b.controller.abort();
      this.publish({ nodeId: prior.nodeId, botId: prior.botId, threadId: b.threadId, online: true,
        watching: prior.watching, busy: false, pending: [], goals: [] });
    }
    void this.refresh();
    return true;
  }

  /** The caller verifies the origin, the reader only fetches that goal's original snapshot and events. */
  static async timeline(read: TimelineRead, entry: Pick<BotCoordGoal, "goalId" | "originThreadId" | "revision">,
    previous?: BotCoordTimeline, onNewEvents?: () => void): Promise<BotCoordTimeline> {
    const { goalId, originThreadId: threadId } = entry;
    const snapshot = async () => {
      const value = await read("bot/coord/get", { threadId, goalId });
      if (value.goal.goalId !== goalId || value.goal.originThreadId !== threadId || value.goal.revision < entry.revision) throw new Error("Wrong goal");
      return value;
    };
    let detail = await snapshot();
    const target = detail.lastSeq;
    let afterSeq = previous?.lastSeq ?? 0;
    let events = previous?.events ?? [];
    let truncated = previous?.truncated ?? false;
    // Bound catch-up to the newest two pages. A gap replaces history with a verified snapshot.
    const retained = 2 * BOT_COORD_MAX_LIMIT;
    if (afterSeq > detail.lastSeq || detail.lastSeq - afterSeq > retained) {
      afterSeq = Math.max(0, detail.lastSeq - retained);
      events = [];
      truncated = afterSeq > 0;
    }
    while (afterSeq < target) {
      const limit = Math.min(BOT_COORD_MAX_LIMIT, target - afterSeq);
      const page = await read("bot/coord/events", { threadId, goalId, afterSeq, limit });
      if (page.goalId !== goalId) throw new Error("Wrong event scope");
      if (page.resetRequired || page.events[0]?.seq !== afterSeq + 1
        || (!page.hasMore && page.nextSeq < target) || page.events.some(e => events.some(old => old.eventId === e.eventId))) {
        return { ...await snapshot(), events: [], truncated: true };
      }
      events = events.concat(page.events);
      afterSeq = page.nextSeq;
      if (afterSeq > target || (afterSeq === target && page.hasMore)) {
        // An event committed between get and events. Keep the contiguous prefix and resume from what we read.
        detail = await snapshot();
        if (detail.lastSeq < afterSeq) throw new Error("Event ahead of verified snapshot");
        if (detail.lastSeq > afterSeq) onNewEvents?.();
      }
    }
    return { ...detail, lastSeq: afterSeq, events: events.slice(-retained), truncated: truncated || events.length > retained };
  }

  async refresh(more?: "pending" | "goals") {
    const b = this.binding, prior = this.state;
    if (!b || !prior || !this.current(b)) return;
    if (prior.busy) { if (!more) b.dirty = true; return b.work; }
    if ((more === "pending" && !prior.pendingCursor) || (more === "goals" && !prior.goalCursor)) return;
    b.work = this.read(b, prior, more);
    return b.work;
  }

  private async read(b: Binding, prior: BotCoordSnapshot, more?: "pending" | "goals") {
    const { threadId } = b;
    const next: BotCoordSnapshot = { ...prior, error: undefined };
    this.publish({ ...prior, busy: true, chatFollow: this.state?.chatFollow });
    if (b.view && !prior.watching) {
      try { next.watching = (await this.request(b, "bot/coord/watch", { threadId, enabled: true })).enabled; }
      catch { next.watching = false; }
    }
    if (next.watching && (!prior.watching || !prior.chatFollow)) void this.readChatFollow(b);
    try {
      if (b.pending && more !== "goals") {
        const page = await this.request(b, "bot/dispatch/pending", { threadId, ...(more && { cursor: prior.pendingCursor }) });
        next.pending = more ? prior.pending.concat(page.items) : page.items;
        if (new Set(next.pending.map(p => p.confirmId)).size !== next.pending.length) throw new Error("Duplicate approval");
        next.pendingCursor = page.nextCursor;
      }
    } catch {
      next.pending = []; next.pendingCursor = undefined;
      next.error = "暂时无法核实待办，点刷新重试。";
      if (more) b.dirty = true;
    }
    try {
      if (b.view && more !== "pending") {
        const page = await this.request(b, "bot/coord/list", { threadId, ...(more && { cursor: prior.goalCursor }) });
        next.goals = more ? [...prior.goals] : [];
        if (page.goals.some(goal => goal.originThreadId !== threadId || next.goals.some(g => g.goal.goalId === goal.goalId))) {
          throw new Error("Invalid goal scope");
        }
        // A detail read can wait on a host. Limit concurrent reads on this Bot socket.
        for (let i = 0; i < page.goals.length; i += 3) {
          const details = await Promise.all(page.goals.slice(i, i + 3).map(goal =>
            BotCoordStore.timeline((method, args) => this.request(b, method, args), goal,
              (b.resume ?? prior.goals).find(g => g.goal.goalId === goal.goalId), () => { b.dirty = true; })));
          next.goals.push(...details);
        }
        next.goalCursor = page.nextCursor;
      }
    } catch {
      // An unreadable page can mean that visibility changed. Never keep stale previews or counts.
      next.goals = []; next.goalCursor = undefined;
      next.error = "暂时无法核实本话题，点刷新重试。";
      if (more) b.dirty = true;
    }
    if (!this.current(b)) return;
    b.resume = undefined;
    if (b.dirty) {
      // A peer may have cleared the thread during this read. Keep actions disabled until the new read finishes.
      b.dirty = false;
      await this.read(b, { ...prior, watching: next.watching });
      return;
    }
    if (b.view && !more && !next.error) {
      // A claim confirms receipt of a decision only. No item-to-confirmation mapping is on the wire.
      if (next.decision?.state === "claimed" || (!next.goals.length && !next.pending.length)) next.decision = undefined;
    }
    // The user may have opened or closed the original item while this list was in flight.
    const plan = this.state?.plan;
    next.plan = plan && !next.error && next.goals.some(g => g.goal.goalId === plan.goalId && g.goal.revision === plan.revision)
      ? plan : undefined;
    next.focusItemId = next.plan ? this.state?.focusItemId : undefined;
    if (next.focusPending !== this.state?.focusPending) next.focusPending = undefined;
    // A preference ACK or peer update can arrive during this read. A new binding starts empty.
    next.chatFollow = this.state?.chatFollow;
    this.publish(next);
  }

  async decide(row: BotDispatchPending, approved: boolean) {
    const b = this.binding, prior = this.state;
    if (!b?.pending || !prior || prior.busy || !prior.pending.includes(row) || !this.current(b) || !b.hosts?.has(row.preview.hostId)) return;
    if (row.expiresAt <= this.options.now()) return this.refresh();
    b.work = this.submit(b, prior, row, approved);
    return b.work;
  }

  private async submit(b: Binding, prior: BotCoordSnapshot, row: BotDispatchPending, approved: boolean) {
    const { confirmId, turnId, toolCallId, argsDigest, revision } = row;
    this.publish({ ...prior, busy: true, decision: { confirmId, state: "submitting" } });
    let state: BotDispatchState | "check" = "check";
    try {
      const operationId = await this.options.operationId();
      if (row.expiresAt > this.options.now()) {
        const result = await this.request(b, "bot/dispatch/decide", {
          threadId: b.threadId, confirmId, turnId, toolCallId, argsDigest, operationId, approved, expectedRevision: revision,
        });
        if (result.confirmId === confirmId && result.revision >= revision) state = result.state;
      } else state = "expired";
    } catch { /* Conflict or missing receipt: only read back, never resubmit. */ }
    if (!this.current(b)) return;
    b.dirty = false;
    await this.read(b, { ...prior, pending: prior.pending.filter(p => p !== row), decision: { confirmId, state } });
  }
}

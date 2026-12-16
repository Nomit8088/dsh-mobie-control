/**
 * P5 node-held follow-up queue (`bot/task/queue/*`, `queue_item_updated` events): store logic.
 * Zero React Native imports so `node --test` exercises every path directly.
 *
 * Invariants:
 *  - Every RPC requires {@link supportsBotTaskQueue} (negotiated cap + `taskQueue` marker + tasks view) and a
 *    current task scope; `submit` additionally requires the execute path. Old nodes get zero queue RPCs.
 *  - Queue state is keyed by task scope (node, Bot, account, registration, device, binding, space, thread, auth
 *    epochs), computer, task and task binding revision. Late responses are fenced by controller epoch and the exact
 *    connection/context/thread they were issued on.
 *  - `stage`, `edit`, `withdraw` and `submit` are issued ONLY from explicit user calls. Opening, refreshing,
 *    reconnecting and event handling only ever `list`; `review` is an explicit 复核.
 *  - Each user action gets a fresh `operationId`; an action whose outcome is unknown keeps its exact arguments so a
 *    retry of a non-submit edit reuses the operation. Unknown submissions are read-only.
 *  - Every response is checked with the protocol parsers plus `taskId` / `itemId` / `messageId` matching.
 *  - Node responses carry no message text; the UI only shows text the phone already holds for the `messageId`.
 */
import {
  BOT_TASK_QUEUE_EVENT_KIND,
  BotError,
  parseBotTaskQueueItemResponse,
  parseBotTaskQueueListResponse,
  parseBotTaskQueueSubmitResponse,
  type BotTaskEventItem,
  type BotTaskEvidenceMessage,
  type BotTaskQueueItemView,
  type BotTaskQueueReason,
  type BotTaskStatusReceipt,
  type BotTaskView,
  type TaskQueueRpcMethod,
} from "@dsh-mobile/protocol";
import { describeTaskRefusal, type BotTaskDetailState, type BotTasksSessionState } from "./bot-tasks.ts";

// ---------------------------------------------------------------------------
// View state
// ---------------------------------------------------------------------------

export type BotTaskQueueAction = "list" | "stage" | "edit" | "withdraw" | "review" | "submit";
export type BotTaskQueueWriteAction = "stage" | "edit" | "withdraw" | "submit";

export interface BotTaskQueueViewState {
  readonly taskId: string;
  /** {@link taskQueueStateKey} of the scope and task the items were read under. */
  readonly key: string;
  readonly items: readonly BotTaskQueueItemView[];
  readonly syncedAt: number | null;
  readonly loaded: boolean;
  readonly loading: boolean;
  /** Items were read on an earlier connection: only 复核 / refresh are offered until re-read. */
  readonly stale: boolean;
  /** Items re-checked with `review` on the current connection. */
  readonly reviewed: Readonly<Record<string, true>>;
  /** Keyed by `itemId`, or `stage` for a new item. */
  readonly busy: Readonly<Record<string, BotTaskQueueAction>>;
  /** Writes whose result is unknown; only non-submit operations may be retried. Keyed like `busy`. */
  readonly unknown: Readonly<Record<string, BotTaskQueueWriteAction>>;
  readonly error: string | null;
  readonly notice: string | null;
  /** Highest `queue_item_updated` task event seq already accounted for. */
  readonly lastEventSeq: number;
}

export type BotTaskQueueResult<T = undefined> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly message: string };

export const TASK_QUEUE_UNSUPPORTED_TEXT = "当前节点不支持节点暂存。跟进内容请在线发送，或先保存为手机草稿。";
export const TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT = "当前节点未开启受管执行，暂存项不能从手机提交。";
export const TASK_QUEUE_OFFLINE_TEXT = "当前未连接节点，暂存操作需在线进行。";
export const TASK_QUEUE_UNKNOWN_TEXT = "结果未知，请刷新核对。提交结果未知时只核对原命令，不再提交。";
/** Default lifetime of a staged follow-up (bounded by the task grant expiry). */
export const TASK_QUEUE_STAGE_TTL_MS = 24 * 60 * 60 * 1000;
export const TASK_QUEUE_STAGE_CANDIDATES = 5;

const ID_RE = /^[\w.:@+-]{1,256}$/;
const MAX_PENDING_OPS = 64;

/** Isolation key: task scope (see `botTaskScopeKey`), computer, task and its binding revision. */
export function taskQueueStateKey(scopeKey: string, task: Pick<BotTaskView, "taskId" | "bindingRevision" | "target">): string {
  return JSON.stringify([scopeKey, task.target.hostId, task.taskId, task.bindingRevision]);
}

export function createEmptyTaskQueueState(taskId: string, key: string): BotTaskQueueViewState {
  return {
    taskId, key, items: [], syncedAt: null, loaded: false, loading: false, stale: false,
    reviewed: {}, busy: {}, unknown: {}, error: null, notice: null, lastEventSeq: 0,
  };
}

/** Queue view of the open detail, only when it belongs to the same scope, computer, task and binding. */
export function currentTaskQueueState(tasks: BotTasksSessionState): BotTaskQueueViewState | null {
  const detail = tasks.detail;
  const queue = tasks.queue;
  if (!detail || !queue || !tasks.scopeKey || queue.taskId !== detail.taskId) return null;
  return queue.key === taskQueueStateKey(tasks.scopeKey, detail.task) ? queue : null;
}

/** Plain Chinese messages for queue errors. Never echoes node text. */
export function humanizeTaskQueueError(code: string): string | null {
  switch (code) {
    case "dsh/target-changed": return "任务或暂存项已变化，本次操作未执行；请刷新后重新核对。";
    case "dsh/host-offline": return "目标电脑离线，暂不能复核或提交；暂存项仍保留在节点。";
    case "turn/request-id-conflict": return "同一操作编号对应的内容不一致，节点已拒绝；请刷新后重新操作。";
    case "capability/unavailable": return TASK_QUEUE_UNSUPPORTED_TEXT;
    case "permission/denied": return "当前账号没有该任务的暂存权限。";
    case "protocol/args-invalid": return "这条消息已被其他任务或暂存项使用，或本任务暂存项已达 100 条上限。";
    default: return null;
  }
}

/** `stage` / `edit` rejections of the chosen message itself (node answers `permission/denied`). */
export const TASK_QUEUE_MESSAGE_REJECTED_TEXT = "这条消息不能暂存：问题回答、审批回复、引用回复、纠正消息或非本人消息不能进入暂存。";

/** Plain reason texts shared by the store (declined submits) and the queue view. */
export const TASK_QUEUE_REASON_TEXT: Readonly<Record<BotTaskQueueReason, string>> = {
  "await-host": "等待目标电脑上线；上线后点「复核」核对能否提交。",
  confirm: "前一条已确认完成，目标会话空闲，可以由你确认后提交。",
  "earlier-item": "排在更早的暂存项之后，前面的处理完才会轮到这一项。",
  "host-busy": "目标会话仍在运行，空闲后再复核。",
  "context-changed": "任务上下文已变化，这一项不能编辑或提交，只能撤回。如仍需跟进，请重新确认内容。",
  "verify-original": "前一条命令的结果待核实，核实前不会提交。",
  "stop-undelivered": "停止请求尚未送达目标电脑，这一项保留在节点，不会提交。",
  revoked: "任务已失去授权，这一项不能再提交，只能撤回。",
};

/** Result text of a submit, chosen from the item state the node returned (a decline is not a submit). */
export function taskQueueSubmitOutcome(item: BotTaskQueueItemView): { readonly text: string; readonly submitted: boolean } {
  switch (item.state) {
    case "submitted": return { text: "已提交，正在等待宿主回执", submitted: true };
    case "claimed": return { text: "节点已领取，尚未提交到目标电脑；可再次提交，不会重复执行。", submitted: false };
    case "staged": return { text: `未提交：${item.reason ? TASK_QUEUE_REASON_TEXT[item.reason] : "节点暂不能提交这一项。"}`, submitted: false };
    case "withdrawn": return { text: "未提交：这一项已撤回。", submitted: false };
    case "expired": return { text: "未提交：这一项已过期。", submitted: false };
  }
}

/** Staged items and unconsumed claims can be withdrawn (an open claim blocks task changes on the node). */
export function taskQueueItemWithdrawable(item: BotTaskQueueItemView): boolean {
  return item.state === "staged" || item.state === "claimed";
}

function isUnknownOutcome(error: unknown): boolean {
  if (!(error instanceof BotError)) return true;
  return error.code.startsWith("transport/")
    || error.code === "turn/cancelled"
    || error.code === "turn/result-unknown"
    || error.code === "dsh/result-unknown"
    || error.code === "protocol/bad-frame";
}

// ---------------------------------------------------------------------------
// Stage source
// ---------------------------------------------------------------------------

export interface BotTaskQueueLocalMessage {
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly truncated?: boolean;
  readonly text: string;
  readonly createdAt: number;
}

export interface BotTaskQueueCandidate {
  readonly messageId: string;
  readonly text: string;
  readonly createdAt: number;
}

/**
 * Follow-up messages the phone may offer for staging: the user's own already-sent messages in the task's origin
 * thread with a node-assigned `messageId` (never a pending `local:` echo), not yet part of the task context
 * (evidence) and not used by any queue item the phone has seen. Formal question answers and approval replies are
 * never Bot-thread chat messages in this App (they settle on the workbench or via `bot/confirm/respond`); the node
 * still validates the source and rejects anything else.
 */
export function taskQueueStageCandidates(input: {
  readonly task: BotTaskView;
  readonly activeThreadId: string | null;
  readonly messages: readonly BotTaskQueueLocalMessage[];
  readonly items: readonly BotTaskQueueItemView[];
  readonly evidence: readonly BotTaskEvidenceMessage[];
  readonly usedElsewhere?: ReadonlySet<string>;
  readonly exclude?: string | null;
  readonly limit?: number;
}): readonly BotTaskQueueCandidate[] {
  if (!input.activeThreadId || input.activeThreadId !== input.task.originThreadId) return [];
  const used = new Set<string>([
    ...input.items.map(item => item.messageId),
    ...input.evidence.map(message => message.messageId),
    ...(input.usedElsewhere ?? []),
  ]);
  if (input.exclude) used.add(input.exclude);
  const out: BotTaskQueueCandidate[] = [];
  for (let i = input.messages.length - 1; i >= 0 && out.length < (input.limit ?? TASK_QUEUE_STAGE_CANDIDATES); i--) {
    const message = input.messages[i]!;
    if (message.truncated || message.role !== "user" || message.messageId.startsWith("local:") || !ID_RE.test(message.messageId)) continue;
    if (used.has(message.messageId)) continue;
    used.add(message.messageId);
    out.push({ messageId: message.messageId, text: message.text, createdAt: message.createdAt });
  }
  return out;
}

/** The phone's own text for a queued `messageId`, or null when this phone does not hold it. */
export function taskQueueLocalText(messageId: string, messages: readonly BotTaskQueueLocalMessage[]): string | null {
  const found = messages.find(message => message.messageId === messageId && !message.truncated && message.role === "user");
  return found ? found.text : null;
}

/** Revoked and context-changed items can only be withdrawn (the node refuses edits on a stale anchor). */
export function taskQueueItemEditable(item: BotTaskQueueItemView): boolean {
  return item.state === "staged" && item.reason !== "revoked" && item.reason !== "context-changed";
}

export function taskQueueItemSubmittable(item: BotTaskQueueItemView): boolean {
  return (item.state === "staged" || item.state === "claimed") && item.reason === ("confirm" satisfies BotTaskQueueReason);
}

function taskAllowsStaging(task: BotTaskView, now: number): boolean {
  return task.state !== "denied" && task.state !== "detached" && task.state !== "expired"
    && task.recordState !== "denied" && task.recordState !== "detached"
    && task.expiresAt > now;
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export interface BotTaskQueueSessionView {
  readonly tasks: BotTasksSessionState;
  readonly activeThreadId: string | null;
  readonly messages: readonly BotTaskQueueLocalMessage[];
}

/** Store-provided seams. `liveToken` is non-null only for a connected, queue-capable, current task scope. */
export interface BotTaskQueueHost<Token> {
  session(): BotTaskQueueSessionView | null;
  updateTasks(updater: (tasks: BotTasksSessionState) => BotTasksSessionState): void;
  liveToken(): Token | null;
  isLive(token: Token): boolean;
  /** Whether the connected node supports the queue at all (honest unsupported text). */
  supported(): boolean;
  submitSupported(token: Token): boolean;
  request(token: Token, method: TaskQueueRpcMethod, args: Record<string, unknown>): Promise<unknown>;
  newOperationId(): Promise<string>;
  now(): number;
  humanize(code: string, fallback: string): string;
  permissionDenied(taskId: string, error: BotError): void;
  /** Read-only `bot/task/get` refresh so a submitted item's command view (`commandId`) is shown. */
  refreshDetail(taskId: string): Promise<void>;
}

interface PendingOp {
  readonly action: BotTaskQueueWriteAction;
  readonly busyKey: string;
  readonly args: Readonly<Record<string, unknown>>;
}

function failure(code: string, message: string) {
  return { ok: false as const, code, message };
}

function upsertItem(items: readonly BotTaskQueueItemView[], item: BotTaskQueueItemView): readonly BotTaskQueueItemView[] {
  const idx = items.findIndex(entry => entry.itemId === item.itemId);
  if (idx >= 0) {
    // Never regress to an older revision of the same item.
    if (items[idx]!.queueRevision > item.queueRevision) return items;
    return items.map((entry, i) => (i === idx ? item : entry));
  }
  return [...items, item].sort((a, b) => a.ordinal - b.ordinal);
}

function maxQueueSeq(detail: BotTaskDetailState | null): number {
  let max = 0;
  for (const event of detail?.events?.events ?? []) {
    if (event.kind === BOT_TASK_QUEUE_EVENT_KIND && event.seq > max) max = event.seq;
  }
  return max;
}

export class BotTaskQueueController<Token> {
  private epoch = 0;
  private readonly host: BotTaskQueueHost<Token>;
  /** Unknown-outcome writes, keyed by queue state key + action identity. Survives reconnects within one scope. */
  private readonly pending = new Map<string, PendingOp>();
  private readonly listing = new Map<string, { dirty: boolean }>();
  /** messageId → taskId for queue items seen in this session (offered for staging only by their own task). */
  private readonly seenMessages = new Map<string, string>();

  constructor(host: BotTaskQueueHost<Token>) {
    this.host = host;
  }

  /** Fence every in-flight queue RPC (scope change, detail switch, teardown, revoke, permission denial). */
  reset(): void {
    this.epoch++;
    this.listing.clear();
  }

  /** Drop every remembered unknown write and seen message (logout, Bot retirement, permission denial). */
  forget(): void {
    this.reset();
    this.pending.clear();
    this.seenMessages.clear();
  }

  /** After a reconnect the preserved items are an earlier reading: only 复核 / refresh until re-read. */
  markStale(): void {
    this.host.updateTasks(tasks => {
      const queue = tasks.queue;
      if (!queue) return tasks;
      return { ...tasks, queue: { ...queue, stale: queue.loaded || queue.stale, loading: false, busy: {}, reviewed: {} } };
    });
  }

  /** Messages already used by queue items of other tasks (never offered for this task). */
  usedElsewhere(taskId: string): ReadonlySet<string> {
    const out = new Set<string>();
    for (const [messageId, owner] of this.seenMessages) if (owner !== taskId) out.add(messageId);
    return out;
  }

  private context(taskId: string): { detail: BotTaskDetailState; key: string; tasks: BotTasksSessionState } | null {
    const tasks = this.host.session()?.tasks;
    const detail = tasks?.detail ?? null;
    if (!tasks || !detail || detail.taskId !== taskId || !tasks.scopeKey) return null;
    return { detail, key: taskQueueStateKey(tasks.scopeKey, detail.task), tasks };
  }

  private queue(taskId: string): BotTaskQueueViewState | null {
    const tasks = this.host.session()?.tasks;
    const queue = tasks ? currentTaskQueueState(tasks) : null;
    return queue?.taskId === taskId ? queue : null;
  }

  private patch(taskId: string, key: string, updater: (state: BotTaskQueueViewState) => BotTaskQueueViewState): void {
    this.host.updateTasks(tasks => {
      const detail = tasks.detail;
      if (!detail || detail.taskId !== taskId || !tasks.scopeKey || taskQueueStateKey(tasks.scopeKey, detail.task) !== key) {
        return tasks;
      }
      const prev = tasks.queue && tasks.queue.taskId === taskId && tasks.queue.key === key
        ? tasks.queue
        : createEmptyTaskQueueState(taskId, key);
      return { ...tasks, queue: updater(prev) };
    });
  }

  private setBusy(taskId: string, key: string, busyKey: string, action: BotTaskQueueAction | null): void {
    this.patch(taskId, key, state => {
      const busy = { ...state.busy };
      if (action) busy[busyKey] = action;
      else delete busy[busyKey];
      return { ...state, busy };
    });
  }

  private remember(items: readonly BotTaskQueueItemView[]): void {
    for (const item of items) this.seenMessages.set(item.messageId, item.taskId);
    while (this.seenMessages.size > 1_000) {
      const first = this.seenMessages.keys().next().value;
      if (first === undefined) break;
      this.seenMessages.delete(first);
    }
  }

  private unavailable(): { code: string; message: string } {
    const session = this.host.session();
    const offline = !session || session.tasks.degradedReason === "offline" || session.tasks.degradedReason === "revoked";
    if (offline) return { code: "offline", message: TASK_QUEUE_OFFLINE_TEXT };
    return {
      code: "capability/unavailable",
      message: this.host.supported() ? "任务视图已变化，请重新打开任务后重试" : TASK_QUEUE_UNSUPPORTED_TEXT,
    };
  }

  private errorMessage(error: unknown, fallback: string): { code: string; message: string } {
    if (error instanceof BotError) {
      return { code: error.code, message: humanizeTaskQueueError(error.code) ?? this.host.humanize(error.code, fallback) };
    }
    return { code: "unknown", message: fallback };
  }

  /** Drop remembered unknown writes that a fresh reading shows as resolved. */
  private prune(key: string, items: readonly BotTaskQueueItemView[]): Readonly<Record<string, BotTaskQueueWriteAction>> {
    const unknown: Record<string, BotTaskQueueWriteAction> = {};
    for (const [pendingKey, op] of [...this.pending]) {
      if (!pendingKey.startsWith(`${key}|`)) continue;
      let resolved: boolean;
      if (op.action === "stage") {
        resolved = items.some(item => item.messageId === op.args.messageId);
      } else {
        const item = items.find(entry => entry.itemId === op.args.itemId);
        const expected = op.args.expectedRevision as number;
        if (!item) resolved = false;
        else if (op.action === "submit") resolved = item.state !== "staged" && item.state !== "claimed";
        else resolved = (item.state !== "staged" && item.state !== "claimed") || item.queueRevision > expected;
      }
      if (resolved) this.pending.delete(pendingKey);
      else unknown[op.busyKey] = op.action;
    }
    return unknown;
  }

  /** Read-only `bot/task/queue/list`. Called on detail open, explicit refresh and newer queue events. */
  async list(taskId: string): Promise<BotTaskQueueResult<readonly BotTaskQueueItemView[]>> {
    const ctx = this.context(taskId);
    if (!ctx) return failure("not-found", "未找到对应任务");
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    const flight = this.listing.get(ctx.key);
    if (flight) {
      flight.dirty = true;
      return failure("busy", "正在读取暂存项");
    }
    const marker = { dirty: false };
    this.listing.set(ctx.key, marker);
    const epoch = this.epoch;
    const live = () => this.epoch === epoch && this.host.isLive(token);
    this.patch(taskId, ctx.key, state => ({ ...state, loading: true, error: null }));
    try {
      const raw = await this.host.request(token, "bot/task/queue/list", { taskId });
      if (!live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotTaskQueueListResponse(raw);
      if (!parsed || parsed.taskId !== taskId) throw new BotError("protocol/bad-frame", "暂存项列表响应无效或任务不匹配");
      this.remember(parsed.items);
      const unknown = this.prune(ctx.key, parsed.items);
      const seen = maxQueueSeq(this.host.session()?.tasks.detail ?? null);
      this.patch(taskId, ctx.key, state => ({
        ...state,
        items: parsed.items,
        syncedAt: parsed.syncedAt,
        loaded: true,
        loading: false,
        stale: false,
        reviewed: {},
        unknown,
        error: null,
        lastEventSeq: Math.max(state.lastEventSeq, seen),
      }));
      return { ok: true, value: parsed.items };
    } catch (error) {
      if (!live()) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, humanizeTaskQueueError(error.code)!);
      }
      const why = this.errorMessage(error, "读取暂存项失败");
      this.patch(taskId, ctx.key, state => ({ ...state, loading: false, error: why.message }));
      return failure(why.code, why.message);
    } finally {
      if (this.listing.get(ctx.key) === marker) {
        this.listing.delete(ctx.key);
        if (marker.dirty && live()) void this.list(taskId);
      }
    }
  }

  /**
   * Task event hook (`bot/task/events` pages). A `queue_item_updated` event is accounted for once (by `seq`);
   * it re-reads the list only when it names an unknown item or a newer `queueRevision`. Never writes.
   */
  onEvents(taskId: string, events: readonly BotTaskEventItem[]): void {
    if (!this.host.supported()) return;
    const queue = this.queue(taskId);
    if (!queue || !queue.loaded) return;
    const fresh = events.filter(event => event.kind === BOT_TASK_QUEUE_EVENT_KIND && event.taskId === taskId && event.seq > queue.lastEventSeq);
    if (fresh.length === 0) return;
    const maxSeq = Math.max(...fresh.map(event => event.seq));
    const newer = fresh.some(event => {
      const item = queue.items.find(entry => entry.itemId === event.itemId);
      return !item || (event.queueRevision ?? 0) > item.queueRevision;
    });
    this.patch(taskId, queue.key, state => ({ ...state, lastEventSeq: Math.max(state.lastEventSeq, maxSeq) }));
    if (newer) void this.list(taskId);
  }

  /** Explicit user action: stage one of the user's own sent messages as a follow-up held by the node. */
  async stage(taskId: string, messageId: string): Promise<BotTaskQueueResult<BotTaskQueueItemView>> {
    const ctx = this.context(taskId);
    if (!ctx) return failure("not-found", "未找到对应任务");
    const pendingKey = `${ctx.key}|stage|${messageId}`;
    const prior = this.pending.get(pendingKey);
    if (!prior) {
      const session = this.host.session();
      const queue = this.queue(taskId);
      const candidates = session ? taskQueueStageCandidates({
        task: ctx.detail.task,
        activeThreadId: session.activeThreadId,
        messages: session.messages,
        items: queue?.items ?? [],
        evidence: ctx.detail.evidence?.items ?? [],
        usedElsewhere: this.usedElsewhere(taskId),
        limit: Number.MAX_SAFE_INTEGER,
      }) : [];
      if (!candidates.some(candidate => candidate.messageId === messageId)) {
        return failure("protocol/args-invalid", "这条消息不能暂存：只能选择本话题里自己已发送、尚未用于任务的消息。");
      }
      if (!taskAllowsStaging(ctx.detail.task, this.host.now())) {
        return failure("dsh/target-changed", "任务已结束授权或已过期，不能再暂存跟进。");
      }
    }
    return this.write(taskId, ctx.key, "stage", "stage", pendingKey, async () => prior?.args ?? {
      operationId: await this.host.newOperationId(),
      taskId,
      expectedRevision: ctx.detail.task.revision,
      messageId,
      expiresAt: Math.min(ctx.detail.task.expiresAt, this.host.now() + TASK_QUEUE_STAGE_TTL_MS),
    }, raw => {
      const parsed = parseBotTaskQueueItemResponse(raw);
      // A replay returns the item's current head, whose message may have been edited since.
      return parsed && parsed.item.taskId === taskId && (prior !== undefined || parsed.item.messageId === messageId)
        ? parsed.item : null;
    }, "已暂存到节点，等待复核后再提交");
  }

  /** Explicit user action: replace the message of a staged item. */
  async edit(taskId: string, itemId: string, messageId: string): Promise<BotTaskQueueResult<BotTaskQueueItemView>> {
    const ctx = this.context(taskId);
    if (!ctx) return failure("not-found", "未找到对应任务");
    const pendingKey = `${ctx.key}|edit|${itemId}|${messageId}`;
    const prior = this.pending.get(pendingKey);
    const item = this.queue(taskId)?.items.find(entry => entry.itemId === itemId);
    if (!prior) {
      if (!item || !taskQueueItemEditable(item)) return failure("dsh/target-changed", "该暂存项当前不能编辑");
      const session = this.host.session();
      const candidates = session ? taskQueueStageCandidates({
        task: ctx.detail.task,
        activeThreadId: session.activeThreadId,
        messages: session.messages,
        items: this.queue(taskId)?.items ?? [],
        evidence: ctx.detail.evidence?.items ?? [],
        usedElsewhere: this.usedElsewhere(taskId),
        limit: Number.MAX_SAFE_INTEGER,
      }) : [];
      if (!candidates.some(candidate => candidate.messageId === messageId)) {
        return failure("protocol/args-invalid", "这条消息不能用于暂存项：只能选择本话题里自己已发送、尚未用于任务的消息。");
      }
    }
    return this.write(taskId, ctx.key, "edit", itemId, pendingKey, async () => prior?.args ?? {
      operationId: await this.host.newOperationId(),
      taskId,
      itemId,
      expectedRevision: item!.queueRevision,
      messageId,
    }, raw => {
      const parsed = parseBotTaskQueueItemResponse(raw);
      return parsed && parsed.item.taskId === taskId && parsed.item.itemId === itemId
        && (prior !== undefined || parsed.item.state !== "staged" || parsed.item.messageId === messageId) ? parsed.item : null;
    }, "已更新暂存内容");
  }

  /** Explicit user action: withdraw a staged item or an unconsumed claim (the only action left once revoked). */
  async withdraw(taskId: string, itemId: string): Promise<BotTaskQueueResult<BotTaskQueueItemView>> {
    const ctx = this.context(taskId);
    if (!ctx) return failure("not-found", "未找到对应任务");
    const pendingKey = `${ctx.key}|withdraw|${itemId}`;
    const prior = this.pending.get(pendingKey);
    const item = this.queue(taskId)?.items.find(entry => entry.itemId === itemId);
    if (!prior && (!item || !taskQueueItemWithdrawable(item))) return failure("dsh/target-changed", "该暂存项当前不能撤回");
    return this.write(taskId, ctx.key, "withdraw", itemId, pendingKey, async () => prior?.args ?? {
      operationId: await this.host.newOperationId(),
      taskId,
      itemId,
      expectedRevision: item!.queueRevision,
    }, raw => {
      const parsed = parseBotTaskQueueItemResponse(raw);
      return parsed && parsed.item.taskId === taskId && parsed.item.itemId === itemId ? parsed.item : null;
    }, "已撤回暂存项");
  }

  /** Explicit 复核: status-only re-check after reconnect. Never sends anything to the host. */
  async review(taskId: string, itemId: string): Promise<BotTaskQueueResult<BotTaskQueueItemView>> {
    const ctx = this.context(taskId);
    if (!ctx) return failure("not-found", "未找到对应任务");
    const item = this.queue(taskId)?.items.find(entry => entry.itemId === itemId);
    if (!item || (item.state !== "staged" && item.state !== "claimed")) return failure("dsh/target-changed", "该暂存项无需复核");
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    if (this.queue(taskId)?.busy[itemId]) return failure("busy", "操作进行中，请稍候");
    const epoch = this.epoch;
    const live = () => this.epoch === epoch && this.host.isLive(token);
    this.setBusy(taskId, ctx.key, itemId, "review");
    try {
      const raw = await this.host.request(token, "bot/task/queue/review", { taskId, itemId });
      if (!live()) return failure("turn/cancelled", "视图已变化");
      const parsed = parseBotTaskQueueItemResponse(raw);
      if (!parsed || parsed.item.taskId !== taskId || parsed.item.itemId !== itemId) {
        throw new BotError("protocol/bad-frame", "复核响应无效或暂存项不匹配");
      }
      this.remember([parsed.item]);
      this.patch(taskId, ctx.key, state => {
        const items = upsertItem(state.items, parsed.item);
        return {
          ...state,
          items,
          syncedAt: Math.max(state.syncedAt ?? 0, parsed.syncedAt),
          reviewed: { ...state.reviewed, [itemId]: true },
          unknown: this.prune(ctx.key, items),
          error: null,
          notice: "已复核暂存项",
        };
      });
      // A status-only review may have settled the prior command on the node.
      if (parsed.item.reason === "confirm" && ctx.detail.task.needsVerification) {
        await this.host.refreshDetail(taskId);
        if (!live()) return failure("turn/cancelled", "视图已变化");
      }
      return { ok: true, value: parsed.item };
    } catch (error) {
      if (!live()) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, humanizeTaskQueueError(error.code)!);
      }
      const why = this.errorMessage(error, "复核暂存项失败");
      this.patch(taskId, ctx.key, state => ({ ...state, error: why.message }));
      return failure(why.code, why.message);
    } finally {
      this.setBusy(taskId, ctx.key, itemId, null);
    }
  }

  /** Explicit user action after a separate confirmation: submit a `confirm` item to the host. */
  async submit(
    taskId: string,
    itemId: string,
    options?: { readonly confirmed?: boolean },
  ): Promise<BotTaskQueueResult<BotTaskQueueItemView>> {
    if (options?.confirmed !== true) return failure("confirmation/required", "提交暂存项需要先确认");
    const ctx = this.context(taskId);
    if (!ctx) return failure("not-found", "未找到对应任务");
    const token = this.host.liveToken();
    if (token && !this.host.submitSupported(token)) {
      return failure("capability/unavailable", TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT);
    }
    const pendingKey = `${ctx.key}|submit|${itemId}`;
    const prior = this.pending.get(pendingKey);
    const item = this.queue(taskId)?.items.find(entry => entry.itemId === itemId);
    if (prior || ctx.detail.task.needsVerification || ctx.detail.task.latestCommand?.refusal) {
      return failure("dsh/result-unknown", TASK_QUEUE_UNKNOWN_TEXT);
    }
    if (ctx.detail.task.state === "waiting_answer" || ctx.detail.task.state === "waiting_approval"
      || ctx.detail.pendingHints.some(h => h.state === "open" || h.state === "continued")) {
      return failure("dsh/target-changed", "请先在工作台处理原提问或审批");
    }
    if (!item || !taskQueueItemSubmittable(item) || item.expiresAt <= this.host.now() || ctx.detail.task.expiresAt <= this.host.now()
      || !taskQueueLocalText(item.messageId, this.host.session()?.messages ?? [])?.trim()) {
      return failure("dsh/target-changed", "该暂存项当前不能提交，请先复核");
    }
    const epoch = this.epoch;
    let receipt: BotTaskStatusReceipt | undefined;
    const result = await this.write(taskId, ctx.key, "submit", itemId, pendingKey, async () => ({
      operationId: await this.host.newOperationId(),
      taskId,
      itemId,
      expectedRevision: item.queueRevision,
    }), raw => {
      const parsed = parseBotTaskQueueSubmitResponse(raw);
      receipt = parsed?.receipt;
      return parsed && parsed.item.taskId === taskId && parsed.item.itemId === itemId ? parsed.item : null;
    }, returned => {
      if (returned.state === "submitted" && (receipt?.refusal || !receipt || receipt.phase === "unknown")) {
        return { text: "提交结果待核实，未自动重发。请核对原命令。", ok: false };
      }
      const outcome = taskQueueSubmitOutcome(returned);
      return { text: outcome.text, ok: outcome.submitted };
    });
    if (result.ok && result.value.state === "submitted") {
      // Sibling reasons depend on the task context and can change without a queue revision or event.
      if (this.queue(taskId)?.items.some(taskQueueItemWithdrawable)) void this.list(taskId);
      await this.host.refreshDetail(taskId);
      const detail = this.context(taskId)?.detail;
      const command = detail?.commands.find(entry => entry.commandId === result.value.commandId);
      const refusal = describeTaskRefusal(command);
      if (refusal && epoch === this.epoch && token && this.host.isLive(token)
        && (!receipt || receipt.requestId === command?.requestId)) {
        this.patch(taskId, ctx.key, state => ({ ...state, notice: null, error: refusal }));
      }
    }
    return result;
  }

  private async write(
    taskId: string,
    key: string,
    action: BotTaskQueueWriteAction,
    busyKey: string,
    pendingKey: string,
    buildArgs: () => Promise<Readonly<Record<string, unknown>>>,
    parse: (raw: unknown) => BotTaskQueueItemView | null,
    outcome: string | ((item: BotTaskQueueItemView) => { readonly text: string; readonly ok: boolean }),
  ): Promise<BotTaskQueueResult<BotTaskQueueItemView>> {
    const token = this.host.liveToken();
    if (!token) {
      const why = this.unavailable();
      return failure(why.code, why.message);
    }
    if (action === "submit" && !this.host.submitSupported(token)) {
      return failure("capability/unavailable", TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT);
    }
    const state = this.queue(taskId);
    if (state?.stale && (action === "stage" || state.reviewed[busyKey] !== true)) {
      return failure("stale", "已重新连接，请先复核或刷新暂存项");
    }
    if (state?.unknown[busyKey] === "submit") return failure("dsh/result-unknown", TASK_QUEUE_UNKNOWN_TEXT);
    if (state?.busy[busyKey]) return failure("busy", "操作进行中，请稍候");
    const epoch = this.epoch;
    const live = () => this.epoch === epoch && this.host.isLive(token);
    this.setBusy(taskId, key, busyKey, action);
    const detail = this.context(taskId)?.detail;
    const args = await buildArgs();
    if (!live() || (action === "submit" && (!this.host.submitSupported(token) || detail !== this.context(taskId)?.detail))) {
      this.setBusy(taskId, key, busyKey, null);
      return failure("turn/cancelled", "视图已变化");
    }
    // Remember before sending: a lost submit response blocks another submit until a terminal read.
    this.pending.delete(pendingKey);
    this.pending.set(pendingKey, { action, busyKey, args });
    while (this.pending.size > MAX_PENDING_OPS) {
      const first = this.pending.keys().next().value;
      if (first === undefined) break;
      this.pending.delete(first);
    }
    try {
      const raw = await this.host.request(token, `bot/task/queue/${action}` as TaskQueueRpcMethod, { ...args });
      if (!live()) return failure("turn/cancelled", "视图已变化");
      const item = parse(raw);
      if (!item) throw new BotError("protocol/bad-frame", "暂存操作响应无效或暂存项不匹配");
      this.pending.delete(pendingKey);
      this.remember([item]);
      const result = typeof outcome === "string" ? { text: outcome, ok: true } : outcome(item);
      this.patch(taskId, key, current => {
        const items = upsertItem(current.items, item);
        const unknown = { ...this.prune(key, items) };
        return result.ok
          ? { ...current, items, unknown, error: null, notice: result.text }
          : { ...current, items, unknown, error: result.text, notice: null };
      });
      return { ok: true, value: item };
    } catch (error) {
      if (!live()) return failure("turn/cancelled", "视图已变化");
      if (error instanceof BotError && error.code === "permission/denied" && (action === "stage" || action === "edit")) {
        // The node refuses the chosen message (formal answer, approval, reply/correction, non-human). Not destructive:
        // a real loss of task access shows up on the read-only re-list, which then retires the task.
        this.pending.delete(pendingKey);
        this.patch(taskId, key, current => {
          const unknown = { ...current.unknown };
          delete unknown[busyKey];
          return { ...current, unknown, error: TASK_QUEUE_MESSAGE_REJECTED_TEXT };
        });
        void this.list(taskId);
        return failure(error.code, TASK_QUEUE_MESSAGE_REJECTED_TEXT);
      }
      if (error instanceof BotError && error.code === "permission/denied") {
        this.onPermissionDenied(taskId, error);
        return failure(error.code, humanizeTaskQueueError(error.code)!);
      }
      if (isUnknownOutcome(error)) {
        this.patch(taskId, key, current => ({
          ...current,
          unknown: { ...current.unknown, [busyKey]: action },
          error: TASK_QUEUE_UNKNOWN_TEXT,
        }));
        return failure(error instanceof BotError ? error.code : "unknown", TASK_QUEUE_UNKNOWN_TEXT);
      }
      // The node answered: the operation is settled; a later attempt uses a fresh operation.
      this.pending.delete(pendingKey);
      const why = this.errorMessage(error, "暂存操作失败");
      this.patch(taskId, key, current => {
        const unknown = { ...current.unknown };
        delete unknown[busyKey];
        return { ...current, unknown, error: why.message };
      });
      // e.g. a claim landed under another operation: re-read so the user acts on the current revision.
      if (why.code === "dsh/target-changed") void this.list(taskId);
      return failure(why.code, why.message);
    } finally {
      this.setBusy(taskId, key, busyKey, null);
    }
  }

  private onPermissionDenied(taskId: string, error: BotError): void {
    this.forget();
    this.host.permissionDenied(taskId, error);
  }

  clearNotice(taskId: string): void {
    const queue = this.queue(taskId);
    if (!queue || (!queue.notice && !queue.error)) return;
    this.patch(taskId, queue.key, state => ({ ...state, notice: null, error: null }));
  }
}

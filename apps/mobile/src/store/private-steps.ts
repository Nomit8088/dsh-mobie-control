import { botComputerStepLabel, type BotPrivateCard, type BotPrivateOperation, type BotPrivateStep, type BotPushFrame } from "@dsh-mobile/protocol";

type Progress = Extract<BotPushFrame, { t: "bot/tool/progress" }>;
type State = BotPrivateStep["state"];
const states: Record<Progress["phase"], State> = {
  started: "preparing", progress: "running", completed: "succeeded", failed: "failed", awaiting_confirmation: "waiting",
};

export const STOP_REQUEST_STEP = "提交会话停止请求";
export const DISPATCH_PREVIEW_STEP = "已准备派发配置，等待确认";

function label(name: string, summary?: string) {
  if (name === "bot_work_read") return "工作查询";
  if (name === "bot_service_read") return "服务查询";
  if (name === "bot_dsh_stop") return STOP_REQUEST_STEP;
  if (name === "bot_dsh_dispatch" && summary === DISPATCH_PREVIEW_STEP) return DISPATCH_PREVIEW_STEP;
  if (name === "bot_web_search") return "搜索公开资料";
  if (name === "bot_read_public_url") return "阅读网页";
  if (name.startsWith("bot_computer_")) return botComputerStepLabel(name);
  if (name.startsWith("bot_gitlab_")) return "处理 GitLab 请求";
  if (name.startsWith("bot_knowledge_")) return "查询知识库";
  return "处理工具请求";
}

type Group = { threadId: string; steps: readonly BotPrivateStep[]; total: number; expanded?: boolean; folded?: boolean; operation?: BotPrivateOperation };
type Listener = () => void;
const pending = (s: BotPrivateStep) => s.state === "preparing" || s.state === "running" || s.state === "waiting";

function dispatched(operation: BotPrivateOperation, call: string, cards: readonly BotPrivateCard[]) {
  const { threadId, spaceId, contextId, turnId } = operation.source;
  return cards.some(c => c.turnId === turnId && c.toolCallId === call && c.source.threadId === threadId
    && c.source.spaceId === spaceId && c.source.contextId === contextId && c.decision === "approved" && c.execution === "running")
    && operation.steps.some(s => s.toolCallId === call && s.state === "running");
}

/** The full transcript never subscribes here. Rows retain identity across sibling changes. */
export class PrivateStepStore {
  private readonly turns = new Map<string, Group>();
  private readonly expanded = new Set<string>();
  private scope?: string;
  // Push sequence numbers and ledger revisions are independent clocks.
  private readonly live = new WeakSet<BotPrivateStep>();
  private readonly listeners = new Map<string, Set<Listener>>();
  get(turnId: string) { return this.turns.get(turnId); }
  subscribe(turnId: string, listener: Listener) {
    const group = this.listeners.get(turnId) ?? new Set();
    group.add(listener);
    this.listeners.set(turnId, group);
    return () => {
      group.delete(listener);
      if (!group.size) this.listeners.delete(turnId);
    };
  }
  private put(id: string, group: Group) {
    group.expanded ??= this.expanded.has(JSON.stringify([group.threadId, id]));
    this.turns.set(id, group);
    this.listeners.get(id)?.forEach(listener => listener());
  }
  reset(scope?: string | null) {
    // A permission denial clears the preference even if the connection stays open.
    if (!scope || this.scope !== scope) this.expanded.clear();
    if (scope !== undefined) this.scope = scope ?? undefined;
    this.turns.clear();
    this.listeners.forEach(group => group.forEach(listener => listener()));
  }
  fold(id: string) {
    const group = this.get(id);
    if (group) this.put(id, { ...group, folded: !group.folded });
  }
  toggle(id: string) {
    const group = this.get(id);
    if (!group) return;
    const key = JSON.stringify([group.threadId, id]);
    if (group.expanded) this.expanded.delete(key);
    else this.expanded.add(key);
    this.put(id, { ...group, expanded: !group.expanded });
  }
  progress(frame: Progress, cards: readonly BotPrivateCard[] = []) {
    const { turnId, toolCallId, toolName, phase, seq } = frame;
    const old = this.get(turnId);
    if (old && old.threadId !== frame.threadId) return;
    const steps = [...(old?.steps ?? [])];
    const index = steps.findIndex(s => s.toolCallId === toolCallId);
    const current = steps[index];
    if (current && this.live.has(current) && current.revision >= seq) return;
    const state = states[phase];
    if (state === "waiting" && old?.operation && dispatched(old.operation, toolCallId, cards)) return;
    if (current && (current.state === state || state === "preparing" || (!pending(current)
      && !(current.state === "unknown" && state === "succeeded")))) return;
    const step = { toolCallId, label: label(toolName, frame.summary), order: current?.order ?? seq, state, revision: seq };
    this.live.add(step);
    steps[index < 0 ? steps.length : index] = step;
    this.put(turnId, { ...old, threadId: frame.threadId, steps, total: Math.max(steps.length, old?.total ?? 0) });
  }
  finish(turnId: string, cancelled: boolean) {
    const old = this.get(turnId);
    if (!old) return;
    const steps = old.steps.map(s => {
      if (!pending(s) || (s.state === "waiting" && !cancelled)) return s;
      const step: BotPrivateStep = { ...s, state: cancelled ? "stopped" : "unknown" };
      this.live.add(step);
      return step;
    });
    this.put(turnId, { ...old, steps });
  }
  restore(operation: BotPrivateOperation, cards: readonly BotPrivateCard[] = []) {
    const id = operation.source.turnId;
    const old = this.get(id);
    if (old && old.threadId !== operation.source.threadId) return;
    if (old?.operation && old.operation.revision > operation.revision) return;
    // A newly visible card can prove dispatch even when the operation revision is unchanged.
    const resumed = old?.steps.filter(s => s.state === "waiting" && dispatched(operation, s.toolCallId, cards));
    if (old?.operation === operation && !resumed?.length) return;
    const remaining = new Map(old?.steps.map(s => [s.toolCallId, s]));
    const steps = operation.steps.map(raw => {
      const s = raw.label === "停止电脑任务" ? { ...raw, label: STOP_REQUEST_STEP } : raw;
      const before = remaining.get(s.toolCallId);
      remaining.delete(s.toolCallId);
      if (before && pending(s) && (this.live.has(before) || !pending(before)) && !resumed?.includes(before)) return before;
      return before && !this.live.has(before) && before.revision === s.revision && before.state === s.state
        && before.label === s.label && before.retryable === s.retryable ? before : s;
    });
    for (const step of remaining.values()) if (this.live.has(step)) steps.push(step);
    this.put(id, { threadId: operation.source.threadId, steps, folded: old?.folded, expanded: old?.expanded, total: Math.max(operation.total, steps.length), operation });
  }
}

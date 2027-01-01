import {
  BOT_COORD_MAX_LIMIT, isBotCoordTopicId, isOwnedBotThreadId, parseBotCoordResult, parseBotCoordRpcArgs,
  type BotCoordGoal, type BotCoordResults, type BotCoordTopic, type BotRpcArgsMap,
} from "@dsh-mobile/protocol";
import type { BotConnectionHandle } from "../transport/bot-connection.ts";
import { BotCoordStore, type BotCoordTimeline } from "./bot-coord.ts";

export interface BotCoordCenterSnapshot {
  busy: boolean;
  error?: string;
  answer?: string;
  goals: BotCoordGoal[];
  detail?: BotCoordTimeline;
  link?: BotCoordTopic;
}

type Query = { kind: "pending" | "yesterday" } | { kind: "progress"; title?: string };
export type CoordLookup = Query | { kind: "center" }
  | { kind: "topic"; threadId: string; goalId?: string; minRevision?: number; refresh?: boolean };
type Method = "bot/coord/list" | "bot/coord/topic" | "bot/coord/get" | "bot/coord/events";
interface Scope {
  conn: BotConnectionHandle;
  threadId: string;
  hosts: ReadonlySet<string>;
  allowedOrigin(threadId: string): boolean;
  current(): boolean;
  discardSummaries(): void;
  now: number;
}

/** Only complete read-only questions with an explicit task reference belong here. */
export function parseCoordQuestion(text: string): Query | undefined {
  if (text.length > 128 || /[\r\n]/.test(text)) return;
  const line = text.trim().replace(/[？?。！!]$/, "").replace(/[啊呀呢]$/, "").replace(/\s/g, "");
  if (/^(?:还)?有哪些任务(?:需要|等)(?:我|本人)(?:确认|审批|处理)$/.test(line)) return { kind: "pending" };
  if (/^昨天(?:安排|派发|交代)的(?:几个|这些)?任务(?:完成|做完)了几(?:个|项)$/.test(line)) return { kind: "yesterday" };
  const progress = /(?:现在|目前)?(?:(?:进展|进度|做得)?(?:怎么样|怎样|咋样)了?|(?:进展|进度)如何|(?:进展|进度|做)到哪(?:里|儿|一步)?了)$/;
  const completion = /(?:现在|目前)?(?:(?:还没|还没有|已经|已)?(?:做完|完成|结束|做好|修好|搞定)(?:了?吗|了?没(?:有)?)|(?:有没有|是否(?:已经|已)?)(?:做完|完成|结束|做好|修好|搞定)了?)$/;
  const ending = progress.exec(line) ?? completion.exec(line);
  if (!ending) return;
  const subject = line.slice(0, ending.index).replace(/[，,]$/, "");
  if (/^(?:刚刚|刚才|之前|上次)?(?:那个|这个|那项|这项)?(?:项目|任务)$/.test(subject)) return { kind: "progress" };
  if (/并|然后|顺便|帮我|给我|再|批准|审批|同意|提交|发送|继续|取消|停止|重试|重跑|重发|删除|发布|创建|翻译|解释|新增|做个/.test(subject)) return;
  if (/不要|不是问|别(?:问|查|看|追)|不(?:用|必|查|问|要|想)|无需|定时任务|计划任务|邮件|日历|提醒事项|待办清单|工作台|定时简报|闹钟/.test(subject)) return;
  const title = subject.replace(/^(?:刚刚|刚才|之前|上次)?(?:我)?(?:让你|请你)?(?:安排|派发|交代)的/, "")
    .replace(/^(?:刚刚|刚才|之前|上次)(?:我)?(?:让你|请你)/, "")
    .replace(/^(?:请|麻烦)?(?:用|让|通过)?(?:普通派发|个人队列|受管任务|电脑|DSH)(?=.+任务$)/i, "")
    .replace(/(?:这个|那个|的)任务$/, "");
  if ((subject === title && !title.endsWith("任务")) || !/^[\p{L}\p{N}._-]{1,80}$/u.test(title)) return;
  if (title === "任务") return { kind: "progress" };
  return { kind: "progress", title };
}

function matchingGoals(goals: BotCoordGoal[], title: string) {
  // The node may have removed the request verb when producing the task title.
  const target = title.replace(/^(?:完成|修复|执行|优化|改进|开发|实现|验证|重构|处理|排查|修改|适配|推进)(?=..)/u, "");
  for (const name of new Set([title, title.replace(/任务$/, ""), target, target.replace(/任务$/, "")])) {
    const matches = goals.filter(g => g.title.replace(/\s/g, "") === name);
    if (matches.length) return matches;
  }
  return [];
}

function status({ goal, items }: BotCoordTimeline): string {
  if (items.some(i => i.freshness === "offline")) return "原电脑暂时离线，当前进展待核实。";
  if (items.some(i => i.freshness !== "current")) return "上次记录可能已过期，当前进展待核实。";
  if (items.some(i => i.pending !== "none")) return "有待处理事项，请回原入口确认或回答。";
  if (items.some(i => i.execution === "running")) return "任务运行中，尚未确认整体完成。";
  if (items.some(i => i.execution === "failed" || i.delivery === "failed")) return "有事项失败，请回原入口核实。";
  if (goal.completedAt !== undefined) return "已确认任务整体完成。";
  return "任务结果待核实，请查看原始记录。";
}

/** One ephemeral read, independent of the origin thread's watch, approvals, turns and history. */
export class BotCoordCenter {
  private state: BotCoordCenterSnapshot | null = null;
  private lookup?: CoordLookup;
  private readonly listeners = new Set<() => void>();
  private controller?: AbortController;
  readonly getSnapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: BotCoordCenterSnapshot | null) {
    this.state = state;
    for (const listener of this.listeners) {
      try { listener(); } catch { /* A view must not interrupt cleanup. */ }
    }
  }
  close() {
    this.controller?.abort();
    this.controller = undefined;
    this.lookup = undefined;
    if (this.state) this.publish(null);
  }

  checkingAccess(reload: boolean) {
    this.controller?.abort();
    this.lookup = undefined;
    const state = { goals: [], busy: reload, error: reload ? undefined : "正在核实连接权限，请稍后重试。" };
    this.publish(state);
    return state;
  }

  refreshTarget(): CoordLookup | undefined {
    const { detail, link, error } = this.state ?? {};
    if (error) return;
    if (!detail || !link) return this.lookup;
    return { kind: "topic", threadId: link.originThreadId, goalId: link.goalId, minRevision: detail.goal.revision };
  }

  async open(scope: Scope, lookup: CoordLookup, background: boolean) {
    this.lookup = lookup;
    this.controller?.abort();
    const controller = this.controller = new AbortController();
    const { signal } = controller;
    const { conn, threadId } = scope;
    const ownsTopic = (id: string) => isBotCoordTopicId(id) && isOwnedBotThreadId(id, conn.context.botId, conn.context.accountId);
    const current = () => {
      if (signal.aborted) return false;
      if (scope.current()) return true;
      this.close();
      scope.discardSummaries();
      return false;
    };
    const read = async <M extends Method>(method: M, args: BotRpcArgsMap[M]): Promise<BotCoordResults[M]> => {
      if (!current() || !parseBotCoordRpcArgs(method, args)) throw new Error("Invalid read");
      const result = parseBotCoordResult(method, await conn.rpc(method, args, { signal }));
      if (!current() || !result) throw new Error("Invalid reply");
      return result;
    };
    if (!background) this.publish({ busy: true, goals: [] });
    try {
      const topicThreadId = lookup.kind === "topic" && !lookup.goalId ? lookup.threadId : undefined;
      const direct = lookup.kind === "topic" && lookup.goalId
        ? { goalId: lookup.goalId, originThreadId: lookup.threadId, revision: lookup.minRevision ?? 0 } : undefined;
      if ((topicThreadId !== undefined && !ownsTopic(topicThreadId)) || (direct && !scope.allowedOrigin(direct.originThreadId))) throw new Error("Wrong scope");
      let goals: BotCoordGoal[] = [];
      if (!direct) {
        const args: BotRpcArgsMap["bot/coord/list"] = { threadId, across: true, limit: BOT_COORD_MAX_LIMIT };
        if (topicThreadId) args.topicThreadId = topicThreadId;
        if (lookup.kind === "pending") args.filter = "pending";
        if (lookup.kind === "yesterday") {
          const day = new Date(scope.now);
          args.until = day.setHours(0, 0, 0, 0);
          args.since = day.setDate(day.getDate() - 1);
        }
        const cursors = new Set<string>(), ids = new Set<string>();
        do {
          const page = await read("bot/coord/list", args);
          for (const goal of page.goals) {
            if (ids.has(goal.goalId) || !scope.allowedOrigin(goal.originThreadId)) throw new Error("Wrong goal");
            ids.add(goal.goalId);
            goals.push(goal);
          }
          if (!page.nextCursor) break;
          if (cursors.has(page.nextCursor)) throw new Error("Repeated cursor");
          cursors.add(page.nextCursor);
          args.cursor = page.nextCursor;
        } while (current());
        if (!current()) return;
        if (lookup.kind === "progress" && lookup.title) goals = matchingGoals(goals, lookup.title);
        if (topicThreadId && goals.length !== 1) throw new Error("Missing topic");
        if (lookup.kind === "center") return this.publish({ busy: false, goals });
        if (lookup.kind === "pending") return this.publish({ busy: false, goals,
          answer: goals.length ? "这些任务有待处理事项，请回原入口核实和处理。" : "协调任务列表未查到待办，其他来源的审批请回原入口核实。" });
        if (lookup.kind === "yesterday") {
          const completed = goals.filter(g => g.completedAt !== undefined).length;
          this.publish({ busy: false, goals, answer: goals.length
            ? `昨天安排的可见任务共 ${goals.length} 个，已确认整体完成 ${completed} 个。${completed === goals.length ? "" : "其余任务的整体结果待核实。"}`
            : "暂无可核实的昨日任务记录，无法确认完成数量。" });
          return;
        }
        if (goals.length !== 1) return this.publish({ busy: false, goals,
          answer: goals.length ? "你指的是哪一个任务？请选择。" : "暂无匹配的可见任务，请回发起话题核实。" });
      }
      const entry = direct ?? goals[0]!;
      const link = await read("bot/coord/topic", { threadId, goalId: entry.goalId });
      if (link.goalId !== entry.goalId || link.originThreadId !== entry.originThreadId || (link.topicThreadId && !ownsTopic(link.topicThreadId))
        || (topicThreadId && link.topicThreadId !== topicThreadId)) throw new Error("Wrong link");
      let advanced = false;
      const detail = await BotCoordStore.timeline(read, entry, undefined, () => { advanced = true; });
      if (!current()) return;
      if (detail.items.some(i => i.receipt && !scope.hosts.has(i.receipt.hostId))) throw new Error("Wrong host");
      if (advanced) detail.truncated = true;
      this.publish({ busy: false, goals: [], link, detail, answer: status(detail) });
    } catch {
      if (!current()) return;
      if (lookup.kind === "topic" && lookup.refresh) return this.close();
      scope.discardSummaries();
      this.publish({ busy: false, goals: [], error: "暂时无法核实任务，请刷新或回发起话题查看。" });
    }
  }
}

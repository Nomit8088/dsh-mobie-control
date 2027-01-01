import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { BotCoordEvent, BotFollowMode, BotFollowSnapshot, BotTaskPushKind, DispatchPlan, DispatchWireTask } from "@dsh-mobile/protocol";
import type { BotCoordTimeline } from "../store/bot-coord.ts";
import type { BotChatMessage } from "../store/bot-store.ts";

export type FollowTarget = { task: DispatchWireTask } | { threadId: string; turnId: string; previewId?: string }
  | { threadId: string; itemId: string };
export type FollowPlans = Readonly<Record<string, DispatchPlan>>;
export const phoneLevels = [
  [], ["bot/task-attention"], ["bot/task-attention", "bot/task-result"],
  ["bot/task-attention", "bot/task-result", "bot/task-milestone"],
] as const satisfies readonly (readonly BotTaskPushKind[])[];

/** Keep partial legacy subscriptions unchanged until a level is explicitly chosen. */
export function phoneLevel(kinds: readonly BotTaskPushKind[]): number {
  return phoneLevels.findIndex(level => level.length === kinds.length && level.every(kind => kinds.includes(kind)));
}

const key = (...parts: string[]) => bytesToHex(sha256(utf8ToBytes(JSON.stringify(parts))));

/** The node partitions by Bot and thread. Never send a task identifier as a preference. */
export function followTargets(target?: FollowTarget, plans?: FollowPlans): string[] {
  if (!target) return ["bot"];
  if ("itemId" in target) return [key("coord", target.threadId, target.itemId), "bot"];
  const source = "task" in target ? target.task.source : target;
  const { threadId, turnId } = source;
  const group = key("turn", threadId, turnId);
  const plan = plans?.[turnId];
  const preview = "task" in target ? plan?.turnId === turnId && plan.items.find(item => item.attemptId === target.task.attemptId
    && item.dispatchId === target.task.dispatchId)?.previewId : target.previewId;
  const result = [group, "bot"];
  if (preview) result.unshift(key("preview", threadId, turnId, preview));
  if ("task" in target) result.unshift(key("attempt", threadId, turnId, target.task.target.hostId, target.task.attemptId));
  return result;
}

export function followChoice(snapshot: BotFollowSnapshot, targets: readonly string[], at = Infinity): BotFollowMode {
  for (const target of targets) {
    if (target === "bot" && targets.length > 1) return "inherit";
    const rule = snapshot.changes.findLast(change => change.target === target && change.at <= at);
    if (rule) return rule.mode;
  }
  return "key";
}

export function followMode(snapshot: BotFollowSnapshot, targets: readonly string[], at = Infinity): Exclude<BotFollowMode, "inherit"> {
  const choice = followChoice(snapshot, targets, at);
  if (choice !== "inherit") return choice;
  const bot = followChoice(snapshot, ["bot"], at);
  return bot === "inherit" ? "key" : bot;
}

/** A preference affects additional chat updates only. Keep the original cards, decisions and audit history intact. */
export function chatFollowProjection(threadId: string | undefined, prefs: BotFollowSnapshot | undefined,
  tasks: readonly DispatchWireTask[], goals: readonly BotCoordTimeline[] = [], plans?: FollowPlans, waiting = false) {
  const byAttempt = new Map(tasks.filter(task => task.source.threadId === threadId).map(task => [task.attemptId, task]));
  const reports: BotCoordEvent[] = [];
  const seen = new Set<string>();
  const ready = prefs && prefs.threadId === threadId ? prefs : undefined;
  const level = (target: FollowTarget, at: number) => ready ? followMode(ready, followTargets(target, plans), at) : waiting ? "off" : "detail";
  for (const { goal, events, items, lastSeq } of goals) {
    if (goal.originThreadId !== threadId) continue;
    const complete = goal.completedAt !== undefined && items.length > 0 && items.every(item => item.freshness === "current"
      && item.delivery === "accepted" && item.execution === "succeeded" && item.pending === "none");
    for (const event of events) {
      if (event.seq > lastSeq || seen.has(event.eventId)) continue;
      const item = items.find(i => i.itemId === event.itemId);
      if (!item || event.revision > item.revision) continue;
      const mode = level({ threadId, itemId: item.itemId }, event.occurredAt);
      if (mode === "off") continue;
      if (event.kind === "final") {
        // Only the final acknowledged event of a complete goal can describe overall completion.
        if (mode === "quiet" || !complete || event.seq !== lastSeq) continue;
      } else if (event.kind === "milestone") {
        if (mode !== "detail" || !event.stageId) continue;
      } else if (event.kind !== "failure") continue;
      seen.add(event.eventId);
      reports.push(event);
    }
  }
  for (const task of byAttempt.values()) {
    const p = task.progress;
    if (!ready || !p?.stage || task.delivery !== "accepted" || task.result !== "running" || task.freshness !== "current"
      || !task.runId || !task.boundSessionId || level({ task }, p.observedAt) !== "detail") continue;
    // Replace this attempt's current stage in place. Progress-only updates must not append messages.
    const id = key("stage", task.target.hostId, task.attemptId, task.runId, p.treeId);
    reports.push({ eventId: id, itemId: task.attemptId, kind: "milestone", occurredAt: p.observedAt,
      revision: task.revision, seq: p.sourceRevision, summary: `${task.hostName} · ${p.stage}` });
  }
  const visible = (message: BotChatMessage) => {
    const receipt = message.dispatchReceipt;
    if (message.role !== "assistant" || !receipt) return true;
    const task = byAttempt.get(receipt.attemptId);
    if (!task) return !waiting && !ready;
    if (task.dispatchId !== receipt.dispatchId || task.target.hostId !== receipt.hostId
      || (receipt.sessionId && task.boundSessionId !== receipt.sessionId)) return false;
    const mode = level({ task }, message.createdAt);
    return mode !== "off" && (mode === "detail" || receipt.milestone !== "succeeded" && receipt.milestone !== "turn_end");
  };
  return { visible, reports };
}

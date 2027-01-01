import type { DispatchModelChoice, DispatchPlan, DispatchPlanItem, DispatchPreview, DispatchWireTask } from "@dsh-mobile/protocol";
import { dispatchProgressBps, dispatchTaskStatus, type DispatchControllerState } from "../store/private-dispatch.ts";
import { taskPercent } from "../store/home-tasks.ts";
import { visibleDispatch, visiblePlan, type DispatchVisibility } from "./bot-task-anchors.ts";

const labels = { draft: "待派发", waiting: "等待中", accepted: "已受理", running: "执行中", paused: "已暂停",
  approval: "待确认", check: "待核实", failed: "执行失败", done: "本轮成功", cancelled: "已取消", expired: "已过期" };
export type DispatchRow = {
  id: string; index: number; title: string; task?: DispatchWireTask; preview?: DispatchPreview; item?: DispatchPlanItem;
  state: keyof typeof labels; label: string; stage: string; percent?: number;
};

export function dispatchChoice(choice?: DispatchModelChoice) {
  if (!choice) return "待选择模型";
  const effort = choice.effortMode === "explicit" ? choice.reasoningEffort : choice.effortMode === "default" ? choice.effectiveDefault : undefined;
  const levels: Record<string, string> = { none: "关闭", off: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最高" };
  return effort ? `${choice.model} · ${levels[effort] ?? effort}` : choice.model;
}

function stateOf(task: DispatchWireTask): DispatchRow["state"] {
  if (task.freshness !== "current" || task.delivery === "unknown") return "check";
  if (task.delivery === "denied" || task.result === "failed") return "failed";
  switch (task.result) {
    case "running": return task.delivery === "accepted" ? "running" : "check";
    case "succeeded": return "done";
    case "pending": return task.delivery === "accepted" ? "accepted" : "waiting";
    case "needs_user": return "approval";
    case "cancelled": case "paused": return task.result;
    default: return "check";
  }
}

/** Reuse the node's order and dependencies, never order rows by latest push time. */
export function dispatchRows(turnId: string, tasks: readonly DispatchWireTask[], snapshot: DispatchControllerState, scope: DispatchVisibility) {
  const plan = snapshot.plans[turnId];
  if (plan && !visiblePlan(plan, snapshot, scope)) return [];
  const byAttempt = new Map(tasks.filter(t => t.source.turnId === turnId && visibleDispatch(t, scope)).map(t => [t.attemptId, t]));
  for (const task of byAttempt.values()) {
    if (task.planMember && !plan?.items.some(item => item.dispatchId === task.dispatchId && item.attemptId === task.attemptId)) return [];
  }
  const rows: DispatchRow[] = [];
  const add = (item?: DispatchPlanItem, task?: DispatchWireTask, preview?: DispatchPreview) => {
    if (task) byAttempt.delete(task.attemptId);
    const pending = item?.state;
    const needsGoal = task?.planMember && task.result === "succeeded" && !task.goalVerified;
    const state = task ? needsGoal ? "check" : stateOf(task) : pending === "waiting" || pending === "expired" || pending === "cancelled" ? pending
      : preview && pending !== "submitted" ? "draft" : "check";
    const index = rows.length + 1;
    const needs = rows.filter(r => r.item && item?.dependsOn.includes(r.item.previewId) && r.state !== "done").map(r => r.index);
    const dep = needs.length ? `等待第 ${needs.join("、")} 项完成` : "";
    const stage = task ? dispatchTaskStatus(task).liveLabel : state === "draft" ? (dep ? `待授权 · ${dep}` : "待核对配置")
      : state === "waiting" ? (plan?.paused ? "后续派发已暂停" : `已授权 · ${dep || "等待派发"}`) : labels[state];
    const title = item?.title || task?.title || preview?.instruction.trim().split(/\r?\n/u)[0] || "电脑任务";
    rows.push({ id: item?.previewId ?? task?.attemptId ?? preview!.previewId, index, title, item, preview, task,
      state, label: labels[state], stage, percent: task && taskPercent({ bucket: state === "paused" ? "paused" : "running", progressBps: dispatchProgressBps(task) }) });
  };
  for (const item of plan?.items ?? []) {
    const task = item.attemptId ? byAttempt.get(item.attemptId) ?? snapshot.tasks[item.attemptId] : undefined;
    if (task && task.dispatchId !== item.dispatchId) return [];
    add(item, task, snapshot.previews[item.previewId]);
  }
  for (const task of byAttempt.values()) {
    const original = snapshot.originalByAttempt?.[task.attemptId];
    add(undefined, task, original && original.source.turnId === turnId && original.source.requestId === task.source.requestId
      && original.target.hostId === task.target.hostId && visibleDispatch(original, scope) ? original : undefined);
  }
  const preview = snapshot.sheet.preview;
  if (!plan && preview?.source.turnId === turnId && visibleDispatch(preview, scope)) add(undefined, undefined, preview);
  return rows;
}

export function dispatchSummary(rows: DispatchRow[], plan?: DispatchPlan) {
  const actionable = rows.filter(r => r.state !== "done" && r.state !== "cancelled");
  const shown = (actionable.length ? actionable : rows).slice(0, 3);
  const issue = rows.find(r => r.state === "approval");
  if (issue && !shown.includes(issue)) shown[shown.length - 1] = issue;
  const draft = rows.filter(r => r.state === "draft");
  const check = rows.find(r => r.state === "check");
  const tally = (Object.keys(labels) as (keyof typeof labels)[]).flatMap(state => {
    const count = rows.filter(r => r.state === state).length;
    return count ? [`${count} 项${labels[state]}`] : [];
  }).join(" · ");
  const badge = issue?.label ?? check?.label ?? (rows.some(r => r.state === "failed") ? "有失败项" : draft.length ? `待派发 ${draft.length}`
    : plan?.paused ? "暂停后续" : rows.some(r => r.state === "running") ? "执行中" : actionable[0]?.label ?? rows[0]?.label);
  return { shown, tally, badge, check, draft, issue };
}

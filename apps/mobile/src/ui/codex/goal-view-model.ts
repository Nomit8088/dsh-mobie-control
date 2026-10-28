/** Goal UI decisions; activation is independent from the durable phase. */
import { GOAL_MAX_OBJECTIVE_CHARS, type GoalRef } from "@dsh-mobile/protocol";
import type { GoalProgressView } from "../../contracts/chat.ts";

export type GoalActionKind = "edit" | "pause" | "resume" | "clear";
export type GoalRefView = GoalRef;
export interface GoalActionInput {
  action: GoalActionKind;
  ref: GoalRefView;
  objective?: string;
  maxGoalRounds?: number;
}
export function goalRef(goal: GoalProgressView | null): GoalRefView | null {
  return goal && typeof goal.id === "string" && goal.id.length > 0 && Number.isSafeInteger(goal.revision) && (goal.revision ?? 0) > 0
    ? { id: goal.id, revision: goal.revision! } : null;
}
export function goalPhaseLabel(goal: GoalProgressView): string {
  if (goal.phase === "active") return goal.activation === "disarmed" ? "待恢复" : goal.activation === "armed" ? "进行中" : "进行中 · 执行状态未知";
  return goal.phase === "paused" ? "已暂停" : goal.phase === "blocked" ? "受阻" : goal.phase === "complete" ? "已完成" : "状态未知";
}
export function goalToggleAction(goal: GoalProgressView): "pause" | "resume" | null {
  if (goal.phase === "paused" || goal.phase === "blocked" || goal.phase === "active" && goal.activation === "disarmed") return "resume";
  return goal.phase === "active" && goal.activation === "armed" ? "pause" : null;
}
export function goalCanManage(goal: GoalProgressView | null, online: boolean, capability: boolean): boolean {
  return !!goal && online && capability && goal.readOnly !== true && goalRef(goal) !== null && ["active", "paused", "blocked", "complete"].includes(goal.phase ?? "");
}
export function goalRoundsLabel(goal: GoalProgressView): string {
  const started = goal.roundsStarted;
  const cap = goal.maxGoalRounds;
  return `${Number.isSafeInteger(started) && started! >= 0 ? started : "—"} / ${Number.isSafeInteger(cap) && cap! > 0 ? cap : "—"} 轮`;
}
export function goalDraftProblem(objective: string, capText: string): string | undefined {
  if (!objective.trim()) return "请输入目标内容";
  if (objective.length > GOAL_MAX_OBJECTIVE_CHARS) return "目标不能超过 32000 个字符";
  const cap = Number(capText);
  if (!/^\d+$/.test(capText.trim()) || !Number.isSafeInteger(cap) || cap < 1) return "请输入正整数轮数上限";
  return undefined;
}

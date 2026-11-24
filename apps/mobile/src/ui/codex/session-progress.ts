/** Pure summary helpers for session todo/goal progress strips and deliverable byte labels. */
import type { GoalProgressView, TodoItemView } from "../../contracts/chat.ts";

export type ProgressGoalTone = "running" | "idle" | "warn" | "success";

export interface SessionProgressSummary {
  readonly todoTotal: number;
  readonly todoCompleted: number;
  readonly todoPercent: number;
  readonly activeTodo?: string;
  readonly allTodosDone: boolean;
  readonly goalObjective?: string;
  readonly goalPhaseLabel?: string;
  readonly goalTone: ProgressGoalTone;
  readonly goalRoundsLabel?: string;
  readonly goalBlockedMessage?: string;
  readonly headline: string;
}

const GOAL_PHASE_LABELS: Record<string, string> = {
  active: "进行中",
  paused: "已暂停",
  blocked: "已阻塞",
  complete: "已完成",
};

const GOAL_PHASE_TONES: Record<string, ProgressGoalTone> = {
  active: "running",
  paused: "idle",
  blocked: "warn",
  complete: "success",
};

/** Compact human-readable byte size for deliverable files and downloads. */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Combine `todos` and `goal` projections into a single header summary, or null when both are absent/empty. */
export function summarizeSessionProgress(
  todos: readonly TodoItemView[] | null | undefined,
  goal: GoalProgressView | null | undefined,
): SessionProgressSummary | null {
  const todoList = Array.isArray(todos) ? todos.filter((item) => item.content.trim().length > 0) : [];
  const goalObjective = goal?.objective?.trim() || undefined;
  const rawPhase = goal?.phase?.trim() || undefined;
  const goalPhaseLabel = rawPhase ? (GOAL_PHASE_LABELS[rawPhase] ?? rawPhase) : undefined;
  if (todoList.length === 0 && !goalObjective && !goalPhaseLabel) return null;

  const todoTotal = todoList.length;
  const todoCompleted = todoList.filter((item) => item.status === "completed").length;
  const todoPercent = todoTotal > 0 ? Math.min(100, Math.round((todoCompleted / todoTotal) * 100)) : 0;
  const inProgress = todoList.find((item) => item.status === "in_progress")?.content.trim();
  const nextPending = todoList.find((item) => item.status !== "completed")?.content.trim();
  const activeTodo = inProgress || nextPending;
  const allTodosDone = todoTotal > 0 && todoCompleted === todoTotal;

  const goalTone: ProgressGoalTone = rawPhase ? (GOAL_PHASE_TONES[rawPhase] ?? "idle") : "idle";
  const goalRoundsLabel =
    goal?.roundsStarted !== undefined && goal?.maxGoalRounds !== undefined
      ? `${goal.roundsStarted}/${goal.maxGoalRounds} 轮`
      : undefined;
  const goalBlockedMessage = goal?.blockedReason?.message?.trim() || undefined;

  const headline =
    activeTodo ||
    (allTodosDone ? "全部任务已完成" : undefined) ||
    goalObjective ||
    goalPhaseLabel ||
    "任务进度";

  return {
    todoTotal,
    todoCompleted,
    todoPercent,
    ...(activeTodo ? { activeTodo } : {}),
    allTodosDone,
    ...(goalObjective ? { goalObjective } : {}),
    ...(goalPhaseLabel ? { goalPhaseLabel } : {}),
    goalTone,
    ...(goalRoundsLabel ? { goalRoundsLabel } : {}),
    ...(goalBlockedMessage ? { goalBlockedMessage } : {}),
    headline,
  };
}

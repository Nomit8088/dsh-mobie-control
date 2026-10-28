/** Defensive goal projection and durable event decoding; legacy flat values remain read-only. */
import type { GoalProgressView } from "../contracts/chat.ts";
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const phases = new Set(["active", "paused", "blocked", "complete"]);
export function parseGoalProjection(value: unknown): GoalProgressView | null {
  const outer = record(value);
  if (!outer) return null;
  const nested = record(outer.goal);
  if (nested) {
    if (typeof nested.id !== "string" || !nested.id || !count(nested.revision) || nested.revision < 1 ||
      typeof nested.objective !== "string" || !nested.objective.trim() || typeof nested.phase !== "string" || !phases.has(nested.phase) ||
      !count(nested.maxGoalRounds) || nested.maxGoalRounds < 1 || !count(outer.roundsStarted)) {
      return typeof nested.objective === "string" && nested.objective.trim() ? { objective: nested.objective,
        ...(typeof nested.phase === "string" ? { phase: nested.phase } : {}), readOnly: true } : null;
    }
    const reason = record(nested.blockedReason);
    return { id: nested.id, revision: nested.revision, objective: nested.objective, phase: nested.phase,
      maxGoalRounds: nested.maxGoalRounds, roundsStarted: outer.roundsStarted,
      ...(reason && typeof reason.code === "string" && typeof reason.message === "string" ? { blockedReason: { code: reason.code, message: reason.message } } : {}) };
  }
  // Older hosts exposed only these display fields, with no CAS identity.
  if (typeof outer.objective !== "string" && typeof outer.phase !== "string") return null;
  return { ...(typeof outer.objective === "string" ? { objective: outer.objective } : {}),
    ...(typeof outer.phase === "string" ? { phase: outer.phase } : {}) };
}
export function goalHasRef(goal: GoalProgressView | null | undefined): goal is GoalProgressView & { id: string; revision: number } {
  return typeof goal?.id === "string" && goal.id.length > 0 && count(goal.revision) && goal.revision > 0;
}
/** undefined means malformed/unrelated, null is an authoritative clear tombstone. */
export function parseGoalChange(value: unknown): GoalProgressView | null | undefined {
  const change = record(value);
  if (change?.kind !== "goal/change" || change.version !== 1) return undefined;
  if (change.operation === "clear") {
    const ref = record(change.cleared);
    return typeof ref?.id === "string" && ref.id && count(ref.revision) && ref.revision > 0 ? null : undefined;
  }
  if (!["create", "edit", "pause", "resume", "complete", "block"].includes(String(change.operation))) return undefined;
  return parseGoalProjection(change) ?? undefined;
}

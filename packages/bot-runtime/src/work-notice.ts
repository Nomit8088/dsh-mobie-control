import { isDeepStrictEqual } from "node:util";
import { evaluateWork, natural, type WorkBinding, type WorkRecord } from "./work-evidence.ts";

export type WorkNoticePreference = "important" | "milestones" | "finish";
export interface WorkNoticeHint {
  binding: WorkBinding;
  sequence: number;
  eventId: string;
  /** Only the source can designate a check as a stage. */
  stageId?: string;
  nativeApproval?: boolean;
  historical?: boolean;
}
export interface WorkNotice {
  kind: "pending" | "failure" | "milestone" | "final";
  eventId: string;
  at: number;
  stageId?: string;
  expiresAt?: number;
}

const id = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= 256;

/** Caller supplies the latest authorized original. The hint identifies evidence, never a result. */
export function decideWorkNotice(row: WorkRecord, hint: WorkNoticeHint, preference: WorkNoticePreference,
  now: number): WorkNotice | undefined {
  const b = row.binding;
  if (hint.historical || hint.nativeApproval || row.canonical !== true || row.freshness !== "current"
    || !natural(now) || !natural(row.assignedAt) || !natural(row.observedAt) || row.observedAt > now
    || !natural(row.sequence) || row.sequence !== hint.sequence || !isDeepStrictEqual(b, hint.binding)
    || !natural(b.grantEpoch) || ![b.nodeId, b.accountId, b.botId, b.threadId, b.authority, b.originalId,
      b.hostId, b.sessionId, b.requestId, b.runId].every(id) || b.dispatchId !== undefined && !id(b.dispatchId)) return;

  const event = row.events.find(e => e.id === hint.eventId);
  if (!event) return;
  // The ordinary coordination projection can prove a failed run, but has no requirement or attempt.
  const coordRun = b.authority === "coord" && b.requirement === undefined && b.attemptId === undefined;
  if (!coordRun && (!natural(b.requirement) || !id(b.attemptId))) return;
  const { item, pending, stale, conflict } = evaluateWork(row, [], now, false);
  if (conflict || stale || item.observedAt > row.observedAt) return;

  const stage = typeof hint.stageId === "string" && /^[\w.:@+-]{1,64}$/.test(hint.stageId)
    && (event.kind === "check" || event.kind === "checklist");
  if (row.pending === true) {
    if (pending && (pending.id === event.id || stage)) {
      return { kind: "pending", eventId: pending.id, at: pending.at, expiresAt: pending.expiresAt };
    }
    return;
  }

  const eventId = event.id, at = event.at;
  // Later reads and the run result are not a new work step. Other activity supersedes this hint.
  if (row.events.some(e => e.at > at && e.kind !== "opened" && e.kind !== "content" && e.kind !== "result")) return;
  if (event.kind === "run" && event.state === "failed" && item.run === "failed") return { kind: "failure", eventId, at };
  if (coordRun || row.pending !== false) return;
  if (event.kind === "result" && event.success === false && item.run === "ended"
    && row.events.some(e => e.kind === "run" && e.state === "ended" && e.at <= at)) return { kind: "failure", eventId, at };
  if (event.kind === "final" && item.goal === "complete") return { kind: "final", eventId, at };
  if (preference !== "milestones" || !stage || item.run !== "running"
    || row.events.some(e => e.kind === "result" || e.kind === "final")) return;
  if (event.kind === "check" && event.passed === true || event.kind === "checklist" && event.truncated === false
    && natural(event.total) && event.total > 0 && event.passed === event.total
    && !row.events.some(e => e.kind === "checklist" && e.at === at
      && (e.total !== event.total || e.passed !== event.total || e.truncated !== false))) {
    return { kind: "milestone", eventId, at, stageId: hint.stageId };
  }
}

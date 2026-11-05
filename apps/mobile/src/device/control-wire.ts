/** Strict wire projections; persistent/native internals never cross the model boundary. */
import { CAP_DEVICE_CONTROL_V2, makeDeviceControlEvent, type DeviceControlEventFrame } from "@dsh-mobile/protocol";
import type { ControlEvent } from "./control-types.ts";
export function iso(value: unknown): string { return new Date(Number(value)).toISOString(); }
export function operationSummary(value: Record<string, unknown> | object): { operationId: string; phase: "accepted" | "waiting" | "ready" | "dispatched" | "settled"; effect: "not_started" | "executed" | "unknown"; verification: "passed" | "failed" | "not_checked"; error?: { code: string; message: string; retryable: false } } {
  const v = value as Record<string, unknown>; const error = v.error as Record<string, unknown> | undefined;
  return { operationId: String(v.operationId), phase: v.phase as "settled", effect: v.effect as "unknown", verification: v.verification as "not_checked", ...(error ? { error: { code: String(error.code), message: typeof error.message === "string" ? error.message : String(error.code), retryable: false as const } } : {}) };
}
export function taskValue(v: Record<string, unknown>): Record<string, unknown> {
  return { taskId: v.taskId, generation: v.generation, state: v.state, deadlineAt: iso(v.deadlineAt), ...(v.reason || v.taskReason ? { reason: v.reason ?? v.taskReason } : {}), ...(v.alreadyConsumed === undefined ? {} : { duplicate: v.alreadyConsumed }), ...(v.resources ? { resources: v.resources } : {}), ...(v.requests ? { requests: v.requests } : {}), ...(v.continuation ? { continuation: continuationValue(v.continuation as Record<string, unknown>) } : {}) };
}
function continuationValue(v: Record<string, unknown>): Record<string, unknown> { return { continuationId: v.continuationId, taskId: v.taskId, ownerId: v.ownerId, decisionId: v.decisionId, expectedGeneration: v.expectedGeneration, ownerEpoch: v.ownerEpoch, expiresAt: iso(v.expiresAt) }; }
/** Local and remote observers share contiguous task-scoped event sequences. */
export function projectControlEvent(value: ControlEvent): DeviceControlEventFrame | null {
  let event: Record<string, unknown>;
  if (value.kind === "task") event = { type: "task", state: value.state };
  else if (value.kind === "operation") { if (!value.operation) return null; event = { type: "operation", operation: operationSummary(value.operation) }; }
  else {
    event = { type: "permission", requestId: value.requestId, ...(value.reason ? { reason: value.reason } : {}), ...(value.continuation?.decisionId ?? value.decisionId ? { decisionId: value.continuation?.decisionId ?? value.decisionId } : {}), ...(value.continuation ? { continuation: continuationValue(value.continuation as unknown as Record<string, unknown>) } : {}) };
  }
  return makeDeviceControlEvent({ taskId: value.taskId, generation: value.generation, seq: value.seq, event: event as DeviceControlEventFrame["event"] }, [CAP_DEVICE_CONTROL_V2]);
}

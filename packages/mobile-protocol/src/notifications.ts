/** Optional host-wide live notifications, independent of session/follow. */
import { BridgeError } from "./errors.ts";
import { isPushEventId } from "./push.ts";

export interface NotificationCursor { hostBootId: string; seq: number }
export type NotificationOutcome = "succeeded" | "failed" | "error" | "cancelled" | "interrupted" | "unknown";
export interface HostNotificationEvent {
  id: string;
  cursor: NotificationCursor;
  kind: "session/turn-ended";
  sessionId: string;
  /** Host turn number; a completed turn does not imply that a Goal is complete. */
  turn: number;
  /** Durable source event seq, distinct from cursor.seq. */
  seq: number;
  at: number;
  outcome: NotificationOutcome;
  /** Original host turn/end reason.kind, including future unknown variants. */
  reason: string;
  workspaceId?: string;
  /** Stable source identity for deduplication with independent push. */
  pushEventId?: string;
}
export interface NotificationEventFrame { t: "notification/event"; event: HostNotificationEvent }
/** Live-only reminder lifecycle. The existing pending RPCs remain authoritative for cards and answers. */
export interface PendingNotificationEvent {
  id: string;
  kind: "approval" | "question";
  state: "opened" | "closed";
  sessionId: string;
  pendingId: string;
  at: number;
  expiresAt: number;
}
export interface PendingNotificationFrame { t: "notification/pending"; event: PendingNotificationEvent }
export interface NotificationSubscribeArgs { cursor?: NotificationCursor }
export interface NotificationSubscribeValue {
  cursor: NotificationCursor;
  /** Recovery only: reconcile silently; do not alert for these historical items. */
  events: HostNotificationEvent[];
  /** First subscription, changed boot, or cursor outside the bounded ring. */
  reset: boolean;
}
function row(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function text(value: unknown, max = 256): value is string { return typeof value === "string" && value.length > 0 && value.length <= max; }
function nonnegative(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function cursor(value: unknown): NotificationCursor | undefined {
  const item = row(value);
  return item && text(item.hostBootId, 128) && nonnegative(item.seq) ? { hostBootId: item.hostBootId, seq: item.seq } : undefined;
}
export function parseNotificationSubscribeArgs(value: unknown): NotificationSubscribeArgs {
  const args = row(value);
  if (!args) throw new BridgeError("protocol/args-invalid", "notification subscription must be an object");
  if (args.cursor === undefined) return {};
  const parsed = cursor(args.cursor);
  if (!parsed) throw new BridgeError("protocol/args-invalid", "invalid notification cursor");
  return { cursor: parsed };
}
export function parseNotificationEventFrame(value: unknown): NotificationEventFrame {
  const frame = row(value), event = row(frame?.event), parsed = cursor(event?.cursor);
  const outcomes: readonly unknown[] = ["succeeded", "failed", "error", "cancelled", "interrupted", "unknown"];
  if (frame?.t !== "notification/event" || !event || !parsed || !text(event.id, 512) || event.kind !== "session/turn-ended" || !text(event.sessionId) || !nonnegative(event.turn) || !nonnegative(event.seq) || !nonnegative(event.at) || !outcomes.includes(event.outcome) || !text(event.reason, 128) || (event.workspaceId !== undefined && !text(event.workspaceId)) || (event.pushEventId !== undefined && !isPushEventId(event.pushEventId))) {
    throw new BridgeError("protocol/bad-frame", "invalid notification event");
  }
  return { t: "notification/event", event: { id: event.id, cursor: parsed, kind: "session/turn-ended", sessionId: event.sessionId, turn: event.turn, seq: event.seq, at: event.at, outcome: event.outcome as NotificationOutcome, reason: event.reason, ...(event.workspaceId === undefined ? {} : { workspaceId: event.workspaceId as string }), ...(event.pushEventId === undefined ? {} : { pushEventId: event.pushEventId as string }) } };
}

export function parsePendingNotificationFrame(value: unknown): PendingNotificationFrame {
  const frame = row(value), event = row(frame?.event);
  if (frame?.t !== "notification/pending" || !event || !isPushEventId(event.id)
    || (event.kind !== "approval" && event.kind !== "question") || (event.state !== "opened" && event.state !== "closed")
    || !text(event.sessionId) || !text(event.pendingId) || !nonnegative(event.at) || !nonnegative(event.expiresAt)
    || (event.state === "opened" && event.expiresAt <= event.at)) {
    throw new BridgeError("protocol/bad-frame", "invalid pending notification event");
  }
  return { t: "notification/pending", event: { id: event.id, kind: event.kind, state: event.state,
    sessionId: event.sessionId, pendingId: event.pendingId, at: event.at, expiresAt: event.expiresAt } };
}

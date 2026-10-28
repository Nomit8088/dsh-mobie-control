/**
 * Host-wide live append observer. Source contract verified against current
 * dsh-session/lib/types/index.d.ts (`session/event`) and types.d.ts (header,
 * TurnEndReasonMap): restored seeds do not publish; only committed live appends
 * enter here. No session scan/follow or Agent activation is needed.
 */
import { CAP_NOTIFICATION_SUBSCRIBE, type HostNotificationEvent, type NotificationCursor, type NotificationOutcome, type NotificationSubscribeArgs, type NotificationSubscribeValue } from "@dsh-mobile/protocol";
import type { MobileSink } from "./sessions.ts";

interface NotificationSink extends MobileSink { readonly negotiatedCapabilities?: readonly string[] }
interface Options {
  hostBootId: string;
  authorize(connection: NotificationSink): boolean;
  workspaceIdForSession?(id: string): string | undefined;
  capacity?: number;
}
function row(value: unknown): Record<string, unknown> | undefined { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
function integer(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function outcome(reason: Record<string, unknown>): NotificationOutcome {
  switch (reason.kind) {
    case "completed": return "succeeded";
    case "blocked": case "max-tokens": return "failed";
    case "error": return "error";
    case "aborted": return row(reason.reason)?.kind === "user" ? "cancelled" : "interrupted";
    default: return "unknown";
  }
}
export class NotificationService {
  private sequence = 0;
  private readonly ring: HostNotificationEvent[] = [];
  private readonly subscribers = new Map<string, NotificationSink>();
  private readonly seen = new WeakMap<object, number>();
  private stopped = false;
  private readonly capacity: number;
  private readonly options: Options;
  constructor(options: Options) {
    this.options = options;
    this.capacity = Math.max(1, Math.min(256, options.capacity ?? 256));
  }
  private cursor(): NotificationCursor { return { hostBootId: this.options.hostBootId, seq: this.sequence }; }
  subscribe(connection: NotificationSink, args: NotificationSubscribeArgs): NotificationSubscribeValue {
    const current = this.cursor(), prior = args.cursor;
    const earliest = this.ring[0]?.cursor.seq ?? current.seq + 1;
    const reset = prior === undefined || prior.hostBootId !== current.hostBootId || prior.seq > current.seq || prior.seq < earliest - 1;
    const events = reset ? [] : this.ring.filter(event => event.cursor.seq > prior!.seq);
    this.subscribers.set(connection.id, connection);
    return { cursor: current, events, reset };
  }
  unsubscribe(id: string): void { this.subscribers.delete(id); }
  dispose(): void { this.stopped = true; this.subscribers.clear(); this.ring.length = 0; }
  onSessionEvent(input: unknown, raw: unknown): void {
    if (this.stopped) return;
    const session = row(input), event = row(raw), header = row(session?.header);
    if (!session || !header || typeof session.id !== "string" || !session.id || header.id !== session.id || header.origin === "subagent" || (typeof header.delegationDepth === "number" && header.delegationDepth > 0)) return;
    if (event?.type !== "turn/end" || !integer(event.seq) || !integer(event.time)) return;
    // firstLiveSeq is an explicit in-process restore cut, not a guessed time.
    if (integer(session.firstLiveSeq) && event.seq < session.firstLiveSeq) return;
    if ((this.seen.get(session) ?? -1) >= event.seq) return;
    const data = row(event.data), reason = row(data?.reason);
    if (!data || !integer(data.turn) || !reason || typeof reason.kind !== "string" || !reason.kind || reason.kind.length > 128) return;
    // These are synthetic repair/fork closers, never live loop completion.
    if (reason.kind === "interrupted" || reason.kind === "forked") return;
    this.seen.set(session, event.seq);
    const cursor = { hostBootId: this.options.hostBootId, seq: ++this.sequence };
    const workspaceId = this.options.workspaceIdForSession?.(session.id);
    const notification: HostNotificationEvent = {
      id: this.options.hostBootId + ":" + cursor.seq, cursor, kind: "session/turn-ended", sessionId: session.id,
      turn: data.turn, seq: event.seq, at: event.time, outcome: outcome(reason), reason: reason.kind,
      ...(workspaceId === undefined ? {} : { workspaceId }),
    };
    this.ring.push(notification);
    if (this.ring.length > this.capacity) this.ring.shift();
    for (const connection of this.subscribers.values()) {
      if (!connection.negotiatedCapabilities?.includes(CAP_NOTIFICATION_SUBSCRIBE) || !this.options.authorize(connection)) {
        this.subscribers.delete(connection.id);
        continue;
      }
      if (!connection.send({ t: "notification/event", event: notification })) this.subscribers.delete(connection.id);
    }
  }
}

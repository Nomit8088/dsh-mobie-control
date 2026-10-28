export interface NotificationCursor {
    hostBootId: string;
    seq: number;
}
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
}
export interface NotificationEventFrame {
    t: "notification/event";
    event: HostNotificationEvent;
}
export interface NotificationSubscribeArgs {
    cursor?: NotificationCursor;
}
export interface NotificationSubscribeValue {
    cursor: NotificationCursor;
    /** Recovery only: reconcile silently; do not alert for these historical items. */
    events: HostNotificationEvent[];
    /** First subscription, changed boot, or cursor outside the bounded ring. */
    reset: boolean;
}
export declare function parseNotificationSubscribeArgs(value: unknown): NotificationSubscribeArgs;
export declare function parseNotificationEventFrame(value: unknown): NotificationEventFrame;

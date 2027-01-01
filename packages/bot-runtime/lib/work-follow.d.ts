import { type BotDispatchReceiptMilestone, type BotTaskPushKind } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession } from "./admission.ts";
import type { CoordLedger, CoordRow } from "./coord-ledger.ts";
import type { BotNotificationPublisher } from "./notifications.ts";
import type { WorkRecord } from "./work-evidence.ts";
import { type WorkNoticeHint, type WorkNoticePreference } from "./work-notice.ts";
/** A dispatch receipt proves a single run. Only a verified goal may use task-result. */
export declare function dispatchNotificationKind(milestone: BotDispatchReceiptMilestone): BotTaskPushKind;
export declare function acceptsFollow(s: BotAuthenticatedSession): boolean;
/** Only the owner's original dispatch can opt into an existing event stream. */
export declare function followPreference(text?: string, standalone?: boolean): WorkNoticePreference | undefined;
/** Do not treat a clause in the dispatch itself, a mentioned target or a quoted sentence as withdrawal. */
export declare function followCommand(text?: string): WorkNoticePreference | "quiet" | undefined;
/** The source reopens the authorized original, including its current requirement and attempt.
 * Neither a wake-up nor the notification journal can supply missing execution evidence. */
export declare function workReport(row: CoordRow, record: WorkRecord, hint: WorkNoticeHint, now: number): {
    eventId: string;
    itemId: string;
    kind: "bot/task-milestone" | "bot/task-attention" | "bot/task-result";
    occurredAt: number;
    expiresAt: number;
} | undefined;
/** A single account-wide claim covers both phones, replays and competing event transports. */
export declare function deliverWorkNotice(db: CoordLedger, publisher: BotNotificationPublisher, hint: WorkNoticeHint, current: () => {
    row: CoordRow;
    record: WorkRecord;
    policyRevision: number;
} | undefined, now: () => number, signal: AbortSignal): Promise<void>;

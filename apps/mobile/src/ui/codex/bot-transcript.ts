import type { ScrubRow } from "./turn-scrubber-model.ts";
import type { ReplyPart } from "../../chat/bot-reply-plan.ts";
import { decodeQuotes } from "../../chat/quote-cards.ts";
import type { BotCoordEvent, BotPrivateCard } from "@dsh-mobile/protocol";

/**
 * Rows for the inverted bot transcript. Index 0 is the visual bottom, so the
 * list opens on the latest message the same way the workbench session does.
 */
export interface BotTranscriptRow {
  readonly key: string;
  readonly kind: "message" | "streaming" | "reconnecting" | "recovery" | "history" | "confirmation" | "report" | "operation" | "date";
  readonly turnId?: string;
  readonly date?: string;
  readonly report?: BotCoordEvent;
  readonly messageId?: string;
  readonly confirmId?: string;
  readonly approvals?: readonly BotPrivateCard[];
  /** The adjacent approval row owns this turn's steps and computer preview. */
  readonly groupedSteps?: boolean;
  readonly splitHosts?: boolean;
  readonly pending?: boolean;
  readonly groupKey?: string;
  readonly start?: number;
  readonly section?: { first: boolean; last: boolean; parts: ReplyPart[] };
}

export function buildBotTranscriptRows(input: {
  messageIds: readonly string[];
  reports?: readonly BotCoordEvent[];
  messageTimes?: ReadonlyMap<string,number>;
  confirmationIds: readonly string[];
  streaming: boolean;
  reconnecting: boolean;
  showRecovery: boolean;
  /** History control that sits after the newest message (legacy append order). */
  showTailHistory: boolean;
}): BotTranscriptRow[] {
  const rows: BotTranscriptRow[] = [];
  for (let index = input.confirmationIds.length - 1; index >= 0; index -= 1) {
    const confirmId = input.confirmationIds[index];
    if (!confirmId) continue;
    rows.push({ key: `confirm:${confirmId}`, kind: "confirmation", confirmId });
  }
  if (input.reconnecting) rows.push({ key: "reconnecting", kind: "reconnecting" });
  if (input.streaming) rows.push({ key: "streaming", kind: "streaming" });
  if (input.showRecovery) rows.push({ key: "recovery", kind: "recovery" });
  if (input.showTailHistory) rows.push({ key: "history", kind: "history" });
  const reports = input.reports?.filter(e => e.kind === "milestone" || e.kind === "failure" || e.kind === "final")
    .sort((a,b) => b.occurredAt - a.occurredAt || b.seq - a.seq) ?? [];
  let next = 0;
  const insertReports = (since: number) => {
    while (next < reports.length && reports[next]!.occurredAt >= since) {
      const report = reports[next++]!;
      rows.push({key:`report:${report.eventId}`,kind:"report",report});
    }
  };
  for (let index = input.messageIds.length - 1; index >= 0; index -= 1) {
    const messageId = input.messageIds[index];
    if (!messageId) continue;
    insertReports(input.messageTimes?.get(messageId) ?? Infinity);
    rows.push({ key: messageId, kind: "message", messageId });
  }
  insertReports(0);
  return rows;
}

/** Same inverted order as the bot list, so {@link extractTurnAnchors} indexes match `scrollToIndex`. */
export function botScrubTranscript(
  rows: readonly BotTranscriptRow[],
  messages: readonly { messageId: string; role: "user" | "assistant"; text: string; createdAt: number; deliverables?: readonly unknown[] | undefined }[],
  streamingText: string,
): ScrubRow[] {
  const byId = new Map(messages.map(message => [message.messageId, message]));
  return rows.map((row, index): ScrubRow => {
    if (row.section && !row.section.first) return { kind: "date", key: row.key, label: "" };
    if (row.kind === "message" && row.messageId) {
      const message = byId.get(row.messageId);
      if (message) {
        return {
          key: row.key,
          ...(message.deliverables?.length && { deliveredFiles: message.deliverables.length }),
          kind: "item",
          item: {
            kind: message.role,
            id: message.messageId,
            seq: index + 1,
            time: message.createdAt,
            text: (message.role === "user" ? decodeQuotes(message.text).text : message.text).slice(0, 512),
          },
        };
      }
    }
    if (row.kind === "confirmation") return { kind: "date", key: row.key, label: "", awaitingConfirmation: row.pending ?? true };
    if (row.kind === "streaming") return { key: row.key, kind: "streaming", text: streamingText };
    return { kind: "date", key: row.key, label: "" };
  });
}

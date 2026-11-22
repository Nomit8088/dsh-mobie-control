import type { PendingItem, SessionPage } from "@dsh-mobile/protocol";
import type { ChatRowModel } from "./reducer.ts";

export type TranscriptRow = ChatRowModel | { kind: "date"; key: string; label: string };

export function messageDate(time: number): Date | undefined {
  const date = new Date(time);
  return time > 0 && Number.isFinite(date.getTime()) ? date : undefined;
}

/** Render local-day boundaries oldest first, then return rows for the inverted list. */
export function transcriptRows(rows: readonly ChatRowModel[]): TranscriptRow[] {
  const timeline: TranscriptRow[] = [];
  let previousDay: string | undefined;
  for (const row of [...rows].reverse()) {
    if (row.kind === "item" && (row.item.kind === "user" || row.item.kind === "assistant")) {
      const date = messageDate(row.item.time);
      if (date) {
        const day = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
        if (day !== previousDay) {
          timeline.push({ kind: "date", key: `date:${row.key}`, label: day });
          previousDay = day;
        }
      }
    }
    timeline.push(row);
  }
  return timeline.reverse();
}

export function pendingMatches(item: PendingItem, focus: Pick<PendingItem, "sessionId" | "kind" | "pendingId"> | null): boolean {
  return focus !== null && item.sessionId === focus.sessionId && item.kind === focus.kind && item.pendingId === focus.pendingId;
}

/** The focused card is at the newest edge of the inverted transcript. */
export function orderPendingCards(items: readonly PendingItem[], focus: Pick<PendingItem, "sessionId" | "kind" | "pendingId"> | null): readonly PendingItem[] {
  const index = items.findIndex((item) => pendingMatches(item, focus));
  if (index < 0 || index === items.length - 1) return items;
  return [...items.slice(0, index), ...items.slice(index + 1), items[index]!];
}

/** Undefined means the loaded window carries no durable turn boundary. */
export function latestTurnRunning(history: SessionPage | null): boolean | undefined {
  const boundary = history?.records.findLast(({ event }) => event.type === "turn/start" || event.type === "turn/end");
  return boundary === undefined ? undefined : boundary.event.type === "turn/start";
}

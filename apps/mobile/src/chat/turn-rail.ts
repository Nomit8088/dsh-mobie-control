import type { ChatRowModel, ChatRowPendingCard } from "./reducer.ts";

/** One jump target on the conversation rail. `index` is the inverted-list row. */
export interface ChatTurnMark {
  key: string;
  index: number;
  label: string;
}

function preview(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > 24 ? `${compact.slice(0, 24)}…` : compact;
}

/**
 * User messages are turn starts. Rows are newest-first, and so is the result.
 * A synthetic “最新” mark covers the live bottom when it is not itself a user row.
 */
export function chatTurnMarks<Card extends ChatRowPendingCard>(rows: readonly ChatRowModel<Card>[]): ChatTurnMark[] {
  const marks: ChatTurnMark[] = [];
  rows.forEach((row, index) => {
    if (row.kind !== "item" || row.item.kind !== "user") return;
    marks.push({ key: row.key, index, label: preview(row.item.text) || "用户消息" });
  });
  if (marks[0]?.index !== 0) marks.unshift({ key: "latest", index: 0, label: "最新消息" });
  return marks;
}

/** The turn that contains the newest visible row, or the newest turn while following. */
export function activeChatTurn(marks: readonly ChatTurnMark[], visibleIndex: number | null, following: boolean): ChatTurnMark | null {
  if (marks.length === 0) return null;
  if (following || visibleIndex === null) return marks[0] ?? null;
  return marks.find((mark) => mark.index >= visibleIndex) ?? marks[marks.length - 1] ?? null;
}


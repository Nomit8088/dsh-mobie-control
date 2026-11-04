import type { ChatItem, ChatViewState } from "../contracts/chat.ts";
import { buildChatHistoryRows, buildChatTransientRows, type ChatRowModel, type ChatRowPendingCard } from "./reducer.ts";

const EMPTY_ITEMS: readonly ChatItem[] = [];

/**
 * One screen's latest projection, bounded to its current scope/session/window.
 * The reducer replaces items on every durable edit. Streaming/metadata updates
 * keep that array, so they only rebuild the transient prefix. Structural edits
 * reproject history and reuse rows whose complete render inputs are unchanged.
 * The final FlatList array is still copied when its transient prefix changes.
 */
export class ChatRowsCache<Card extends ChatRowPendingCard = ChatRowPendingCard> {
  private scope: unknown;
  private sessionId: string | undefined;
  private items: readonly ChatItem[] | undefined;
  private history: ChatRowModel<Card>[] = [];
  private transient: ChatRowModel<Card>[] = [];
  private rows: ChatRowModel<Card>[] = [];

  getRows(
    state: ChatViewState | null | undefined,
    pendingCards: readonly Card[],
    scope: unknown,
  ): ChatRowModel<Card>[] {
    if (scope !== this.scope || state?.sessionId !== this.sessionId) {
      this.scope = scope;
      this.sessionId = state?.sessionId;
      this.items = undefined;
      this.history = [];
      this.transient = [];
      this.rows = [];
    }
    const items = state?.items ?? EMPTY_ITEMS;
    const history = items === this.items ? this.history : reuseRows(buildChatHistoryRows<Card>(items), this.history);
    const transient = reuseRows(buildChatTransientRows(state, pendingCards), this.transient);
    if (history !== this.history || transient !== this.transient) this.rows = transient.concat(history);
    this.items = items;
    this.history = history;
    this.transient = transient;
    return this.rows;
  }
}

function reuseRows<Card extends ChatRowPendingCard>(
  next: ChatRowModel<Card>[],
  previous: ChatRowModel<Card>[],
): ChatRowModel<Card>[] {
  const byKey = new Map(previous.map((row) => [row.key, row]));
  let unchanged = next.length === previous.length;
  for (let index = 0; index < next.length; index += 1) {
    const row = next[index]!;
    const cached = byKey.get(row.key);
    if (cached !== undefined && sameRow(row, cached)) next[index] = cached;
    if (next[index] !== previous[index]) unchanged = false;
  }
  return unchanged ? previous : next;
}

function sameRow<Card extends ChatRowPendingCard>(next: ChatRowModel<Card>, previous: ChatRowModel<Card>): boolean {
  switch (next.kind) {
    case "streaming":
      return previous.kind === "streaming" && next.text === previous.text && next.reasoningText === previous.reasoningText;
    case "pending":
      return previous.kind === "pending" && next.card === previous.card;
    case "item":
      return previous.kind === "item" && next.item === previous.item;
    case "tool-group":
      return previous.kind === "tool-group" && next.items.length === previous.items.length &&
        next.items.every((item, index) => item === previous.items[index]);
  }
}

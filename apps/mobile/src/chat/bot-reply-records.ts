import type { BotPrivateCard, BotPrivateOperation } from "@dsh-mobile/protocol";
import type { BotChatMessage } from "../store/bot-store.ts";
import type { BotTranscriptRow } from "../ui/codex/bot-transcript.ts";

/** Insert records next to their authenticated source, in inverted list order. An unloaded
 * message never gets a substitute row. Its card stays reachable through the header. */
export function privateRecordRows(rows: BotTranscriptRow[], messages: ReadonlyMap<string, BotChatMessage>,
  threadId: string | null, streamId: string | undefined, operations: readonly BotPrivateOperation[] = [],
  cards: readonly BotPrivateCard[] = [], turnFor: (message: BotChatMessage) => string | undefined) {
  const sourceRows = new Map<string, string>();
  const turns = new Map<string, string>();
  if (streamId) sourceRows.set(streamId, "streaming");
  for (const message of messages.values()) {
    const turn = message.role === "assistant" && turnFor(message);
    if (turn) sourceRows.set(turn, message.messageId);
  }
  const extra = new Map<string, BotTranscriptRow[]>();
  const add = (key: string, row: BotTranscriptRow) => {
    const list = extra.get(key);
    if (list) list.push(row);
    else extra.set(key, [row]);
  };
  const standalone: { at: number; row: BotTranscriptRow }[] = [];
  for (const { source, steps, at } of operations) {
    if (source.threadId !== threadId) continue;
    const { sourceMessageId: id, turnId } = source;
    if (source.sourceKind === "assistant" && messages.get(id)?.role === "assistant") {
      sourceRows.set(turnId, id);
      turns.set(id, turnId);
    } else if (steps.length && !sourceRows.has(turnId)) {
      const row = { key: `operation:${turnId}`, kind: "operation", turnId } as const;
      if (source.sourceKind !== "operation" && messages.has(id)) add(id, row);
      else standalone.push({ at, row });
      sourceRows.set(turnId, row.key);
    }
  }
  const cardRows = new Set<string>();
  for (const { source, confirmId, turnId, decision } of cards) {
    if (source.threadId !== threadId || turnId !== source.turnId || cardRows.has(confirmId)) continue;
    const mapped = sourceRows.get(turnId);
    if (mapped === `operation:${turnId}` && source.sourceKind !== "operation" && !messages.has(source.sourceMessageId)) continue;
    const key = mapped ?? (messages.has(source.sourceMessageId) ? source.sourceMessageId : null);
    if (!key) continue;
    add(key, { key: `confirm:${confirmId}`, kind: "confirmation", confirmId, pending: decision === "pending" });
    cardRows.add(confirmId);
  }
  standalone.sort((a,b) => b.at - a.at);
  const result: BotTranscriptRow[] = [];
  const emit = (row: BotTranscriptRow) => {
    const attached = extra.get(row.key);
    if (attached) for (const child of attached) {
      if (child.kind === "operation") result.push(...(extra.get(child.key) ?? []));
      result.push(child);
    }
    result.push(row);
  };
  let next = 0, previous = "";
  function dateBreak(label: string) {
    if (previous && label !== previous) result.push({ key: `date:${previous}:${result.at(-1)?.key}`, kind: "date", date: previous });
    previous = label;
  }
  for (const row of rows) {
    if (row.confirmId && cardRows.has(row.confirmId)) continue;
    const message = row.messageId && messages.get(row.messageId);
    if (message) {
      dateBreak(new Date(message.createdAt).toLocaleDateString());
      while (next < standalone.length && standalone[next]!.at >= message.createdAt) emit(standalone[next++]!.row);
    }
    const turnId = turns.get(row.key);
    emit(turnId ? { ...row, turnId } : row);
  }
  while (next < standalone.length) emit(standalone[next++]!.row);
  dateBreak("");
  return result;
}

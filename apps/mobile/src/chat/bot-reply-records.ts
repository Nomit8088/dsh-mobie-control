import type { BotPrivateCard, BotPrivateOperation, BotPrivateSource } from "@dsh-mobile/protocol";
import type { BotChatMessage } from "../store/bot-store.ts";
import type { BotTranscriptRow } from "../ui/codex/bot-transcript.ts";

function turnKey({ threadId, spaceId, contextId, turnId, requestId }: BotPrivateSource) {
  return JSON.stringify([threadId, spaceId, contextId, turnId, requestId]);
}

export function latestApprovals(cards: readonly BotPrivateCard[], threadId: string | null) {
  const latest = new Map<string, BotPrivateCard>();
  for (const card of cards) {
    if (card.source.threadId !== threadId || (card.source.turnId !== undefined && card.source.turnId !== card.turnId)) continue;
    const old = latest.get(card.confirmId);
    if (!old || card.revision > old.revision) latest.set(card.confirmId, card);
  }
  return latest;
}

/** Insert records next to their authenticated source, in inverted list order. An unloaded
 * message never gets a substitute row. Its card stays reachable through the header. */
export function privateRecordRows(rows: BotTranscriptRow[], messages: ReadonlyMap<string, BotChatMessage>,
  threadId: string | null, streamId: string | undefined, operations: readonly BotPrivateOperation[] = [],
  cards: readonly BotPrivateCard[] = [], turnFor: (message: BotChatMessage) => string | undefined) {
  const sourceRows = new Map<string, string>();
  const sources = new Map<string, string>();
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
    sources.set(turnId, turnKey(source));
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
  const cardRows = latestApprovals(cards, threadId);
  const groups = new Map<string, { anchor: string; cards: BotPrivateCard[]; hosts: Set<string> }>();
  for (const card of cardRows.values()) {
    const { source, turnId } = card;
    if (source.turnId !== turnId) continue;
    const identity = turnKey(source);
    const mapped = !sources.has(turnId) || sources.get(turnId) === identity ? sourceRows.get(turnId) : undefined;
    if (mapped === `operation:${turnId}` && source.sourceKind !== "operation" && !messages.has(source.sourceMessageId)) continue;
    const anchor = mapped ?? (messages.has(source.sourceMessageId) ? source.sourceMessageId : null);
    if (!anchor) continue;
    const group = groups.get(identity) ?? { anchor, cards: [], hosts: new Set<string>() };
    group.cards.push(card);
    if (card.review?.hostId) group.hosts.add(card.review.hostId);
    groups.set(identity, group);
  }
  const grouped = new Set<string>();
  for (const [identity, { anchor, cards, hosts }] of groups) {
    // A turn can include a non-computer write. Never attribute it to either of two distinct hosts.
    const splitHosts = hosts.size > 1;
    const buckets = new Map<string, BotPrivateCard[]>();
    for (const card of cards) {
      const host = splitHosts ? card.review?.hostId ?? "" : "";
      const bucket = buckets.get(host) ?? [];
      bucket.push(card);
      buckets.set(host, bucket);
    }
    for (const [host, approvals] of buckets) {
      // Decision/preview updates move updatedAt. A request must retain its original slot.
      const steps = operations.find(op => turnKey(op.source) === identity)?.steps;
      const order = new Map(steps?.map(step => [step.toolCallId, step.order]));
      approvals.sort((a, b) => (order.get(a.toolCallId) ?? Infinity) - (order.get(b.toolCallId) ?? Infinity)
        || a.expiresAt - b.expiresAt || a.confirmId.localeCompare(b.confirmId));
      const pending = approvals.find(c => c.decision === "pending");
      const { turnId, confirmId } = pending ?? approvals.at(-1)!;
      const key = approvals.length === 1 && !approvals[0]!.review ? `confirm:${confirmId}` : `approvals:${identity}:${host}`;
      add(anchor, { key, kind: "confirmation", turnId, confirmId, approvals, pending: !!pending, splitHosts });
      if (sourceRows.get(turnId) === anchor && !splitHosts) grouped.add(anchor);
    }
  }
  standalone.sort((a,b) => b.at - a.at);
  const result: BotTranscriptRow[] = [];
  const emit = (row: BotTranscriptRow) => {
    const attached = extra.get(row.key);
    const summary = row.kind === "message" && messages.get(row.key)?.role === "assistant"
      && attached?.some(child => !child.pending && child.approvals?.some(card => card.review));
    const content = grouped.has(row.key) ? { ...row, groupedSteps: true } : row;
    if (summary) result.push(content);
    if (attached) for (const child of attached) {
      if (child.kind !== "operation") result.push(child);
      else {
        result.push(...(extra.get(child.key) ?? []).filter(item => item.kind === "confirmation"));
        result.push(grouped.has(child.key) ? { ...child, groupedSteps: true } : child);
      }
    }
    if (!summary) result.push(content);
  };
  let next = 0, previous = "", firstTime = "";
  const today = new Date().toLocaleDateString();
  function dateBreak(date?: Date) {
    const label = date?.toLocaleDateString() ?? "";
    if (previous && label !== previous) result.push({ key: `date:${previous}:${result.at(-1)?.key}`, kind: "date",
      date: `${previous === today ? "今天" : previous} ${firstTime}` });
    previous = label;
    if (date) firstTime = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  for (const row of rows) {
    if (row.confirmId && cardRows.has(row.confirmId)) continue;
    const message = row.messageId && messages.get(row.messageId);
    if (message) {
      dateBreak(new Date(message.createdAt));
      while (next < standalone.length && standalone[next]!.at >= message.createdAt) emit(standalone[next++]!.row);
    }
    const turnId = turns.get(row.key);
    emit(turnId ? { ...row, turnId } : row);
  }
  while (next < standalone.length) emit(standalone[next++]!.row);
  dateBreak();
  return result;
}

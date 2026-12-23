import { BOT_PRIVATE_MAX_LIMIT, BotError, type BotPrivateCard, type BotPrivateOperation, type BotPrivateRecordsResult, type BotPrivateTopic } from "@dsh-mobile/protocol";
import type { BotConnectionHandle } from "../transport/bot-connection.ts";

export function privateTopic({ threadId, spaceId, contextId }: BotPrivateTopic): BotPrivateTopic {
  return { threadId, ...(spaceId && { spaceId }), ...(contextId && { contextId }) };
}

export function newer<T extends { revision: number }>(current: T | undefined, incoming: T): T {
  return current && current.revision >= incoming.revision ? current : incoming;
}

/** Keep the pending list independent of transcript depth. Never splice pages from two snapshots. */
export async function readPrivateRecords(conn: BotConnectionHandle, threadId: string, includeCards: boolean,
  depth: number, current: () => boolean) {
  for (let attempt = 0; ; ++attempt) {
    try { return await readSnapshot(conn, threadId, includeCards, depth, current); }
    catch (error) {
      if (attempt >= 2 || !(error instanceof BotError) || error.code !== "private/stale") throw error;
    }
  }
}

async function readSnapshot(conn: BotConnectionHandle, threadId: string, includeCards: boolean,
  depth: number, current: () => boolean) {
  const cards = new Map<string, BotPrivateCard>();
  const operations = new Map<string, BotPrivateOperation>();
  let revision: number | undefined;
  let serverTime = 0;
  const filters: ("pending" | "all")[] = includeCards ? ["pending", "all"] : ["all"];
  for (const filter of filters) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      if (!current()) return null;
      const page = await conn.rpc("bot/private/records", { schemaVersion: 1, threadId, filter, limit: BOT_PRIVATE_MAX_LIMIT,
        ...(cursor && { cursor }) }) as BotPrivateRecordsResult;
      if (!current()) return null;
      if (revision !== undefined && revision !== page.snapshotRevision) throw new BotError("private/stale");
      revision = page.snapshotRevision;
      serverTime = page.serverTime;
      for (const card of page.cards) cards.set(card.confirmId, newer(cards.get(card.confirmId), card));
      for (const op of page.operations) operations.set(op.operationId, newer(operations.get(op.operationId), op));
      cursor = page.nextCursor;
      if (cursor) {
        if (seen.has(cursor) || seen.size >= 64) throw new Error("记录游标无效");
        seen.add(cursor);
      }
    } while (cursor && (filter === "pending" || operations.size < depth));
  }
  return { cards: [...cards.values()], operations: [...operations.values()], serverTime };
}

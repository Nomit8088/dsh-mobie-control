import type { TranscriptRow } from "./transcript.ts";

/** Newest first. Use durable boundaries even when no user message separates two turns. */
export function fullAnswers(rows: readonly TranscriptRow[]): Map<string, string> {
  const result = new Map<string, string>();
  let last: string | undefined, turn: number | undefined;
  const parts: string[] = [];
  function finish() {
    if (last !== undefined) result.set(last, parts.reverse().join("\n\n"));
    parts.length = 0;
    last = turn = undefined;
  }
  for (const row of rows) {
    if (row.kind !== "item") continue;
    const { item } = row;
    if (item.kind === "user") finish();
    if (item.kind !== "assistant" || !item.text.trim()) continue;
    if (row.forkPoint || (turn !== undefined && item.turn !== undefined && item.turn !== turn)) finish();
    last ??= item.id;
    turn ??= item.turn;
    parts.push(item.text);
  }
  finish();
  return result;
}

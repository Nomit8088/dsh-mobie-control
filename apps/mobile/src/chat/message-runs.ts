/**
 * Consecutive messages from the same side (tool calls, commands, files or cards
 * between them do not break it) render as one run: the sender line or bubble
 * tail appears on the first message and the copy / time row on the last one.
 * Pure so every transcript list can share it.
 */
import type { TranscriptRow } from "./transcript.ts";

export type MessageRunRole = "assistant" | "user" | "break" | "inside";

export interface MessageRunEdges {
  /** No earlier message from the same side in this run, so the sender line is shown. */
  first: boolean;
  /** No later message from the same side in this run, so the action row is shown. */
  last: boolean;
}

/**
 * `roles` follows the list data order. Inverted chat lists hold the newest row at
 * index 0, so `newestFirst` tells which direction is "earlier".
 */
export function messageRunEdges(roles: readonly MessageRunRole[], index: number, newestFirst: boolean): MessageRunEdges {
  return senderRunEdges(roles.map((role) => role === "inside" ? undefined : role === "break" ? null : role), index, newestFirst);
}

/**
 * Same grouping keyed by sender, for chats with several speakers (group chats).
 * A string names the sender, `null` breaks every run and `undefined` is skipped.
 */
export function senderRunEdges(keys: readonly (string | null | undefined)[], index: number, newestFirst: boolean): MessageRunEdges {
  const key = keys[index];
  if (typeof key !== "string") return { first: true, last: true };
  const older = newestFirst ? 1 : -1;
  return {
    first: neighbourKey(keys, index, older) !== key,
    last: neighbourKey(keys, index, -older) !== key,
  };
}

function neighbourKey(keys: readonly (string | null | undefined)[], index: number, step: number): string | null | undefined {
  for (let cursor = index + step; cursor >= 0 && cursor < keys.length; cursor += step) {
    const key = keys[cursor];
    if (key !== undefined) return key;
  }
  return undefined;
}

/** Run role of a session transcript row. Tools, files, notices and hidden rows stay neutral. */
export function transcriptRunRole(row: TranscriptRow): MessageRunRole {
  if (row.kind === "streaming") return "assistant";
  if (row.kind === "date") return "break";
  if (row.kind === "item" && row.item.kind === "assistant") return "assistant";
  if (row.kind === "item" && row.item.kind === "user") return "user";
  return "inside";
}

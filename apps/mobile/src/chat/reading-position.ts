import type { KeyValueStore } from "../contracts/storage.ts";
import type { ChatRowModel, ChatRowPendingCard } from "./reducer.ts";

export interface ChatReadingScope { hostId: string; bindingId: string; sessionId: string }
export interface ChatReadingAnchor { rowKey: string; itemId: string; seq: number }
export interface ChatReadingState {
  following: boolean;
  anchor: ChatReadingAnchor | null;
  expandedRows: string[];
  latestSeq: number | null;
}

export const CHAT_READING_LIMITS = { sessions: 64, bytes: 128 * 1024, expandedRows: 64, idLength: 512, autoPages: 3 } as const;
const DOCUMENT_KEY = "positions";
interface Entry { scope: ChatReadingScope; state: ChatReadingState }

export function chatReadingScopeKey(scope: ChatReadingScope): string {
  return JSON.stringify([scope.hostId, scope.bindingId, scope.sessionId]);
}
export function emptyChatReadingState(): ChatReadingState {
  return { following: true, anchor: null, expandedRows: [], latestSeq: null };
}
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= CHAT_READING_LIMITS.idLength;
}
function validSeq(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) >= 0; }
function normalizeScope(value: unknown): ChatReadingScope | null {
  const scope = record(value);
  return scope && validId(scope.hostId) && validId(scope.bindingId) && validId(scope.sessionId)
    ? { hostId: scope.hostId, bindingId: scope.bindingId, sessionId: scope.sessionId } : null;
}
/** Explicit whitelist: message text, tool arguments and unknown fields never reach storage. */
export function normalizeChatReadingState(value: unknown): ChatReadingState {
  const state = record(value);
  const anchor = record(state?.anchor);
  return {
    following: state?.following !== false,
    anchor: anchor && validId(anchor.rowKey) && validId(anchor.itemId) && validSeq(anchor.seq)
      ? { rowKey: anchor.rowKey, itemId: anchor.itemId, seq: anchor.seq } : null,
    expandedRows: Array.isArray(state?.expandedRows)
      ? [...new Set(state.expandedRows.filter(validId))].slice(-CHAT_READING_LIMITS.expandedRows) : [],
    latestSeq: validSeq(state?.latestSeq) ? state.latestSeq : null,
  };
}
function utf8Bytes(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}
function encode(entries: Entry[]): string { return JSON.stringify({ version: 1, entries }); }
function bounded(entries: Entry[]): Entry[] {
  const result = entries.slice(-CHAT_READING_LIMITS.sessions);
  while (result.length > 0 && utf8Bytes(encode(result)) > CHAT_READING_LIMITS.bytes) result.shift();
  return result;
}
function decode(value: string | null): Entry[] {
  if (value === null || utf8Bytes(value) > CHAT_READING_LIMITS.bytes) return [];
  try {
    const doc = record(JSON.parse(value));
    if (doc?.version !== 1 || !Array.isArray(doc.entries)) return [];
    const entries = new Map<string, Entry>();
    for (const raw of doc.entries.slice(-CHAT_READING_LIMITS.sessions)) {
      const entry = record(raw);
      const scope = normalizeScope(entry?.scope);
      if (scope) entries.set(chatReadingScopeKey(scope), { scope, state: normalizeChatReadingState(entry?.state) });
    }
    return bounded([...entries.values()]);
  } catch { return []; }
}

export interface ChatReadingRepository {
  get(scope: ChatReadingScope): Promise<ChatReadingState | null>;
  save(scope: ChatReadingScope, state: ChatReadingState): Promise<void>;
  removeBinding(hostId: string, bindingId: string): Promise<void>;
}
const repositories = new WeakMap<KeyValueStore, ChatReadingRepository>();
/** One serialized queue per injected store, shared by screen flush and binding removal. */
export function getChatReadingRepository(store: KeyValueStore): ChatReadingRepository {
  const existing = repositories.get(store);
  if (existing) return existing;
  let queue: Promise<unknown> = Promise.resolve();
  const removedBindings = new Set<string>();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }
  const bindingKey = (scope: Pick<ChatReadingScope, "hostId" | "bindingId">) => JSON.stringify([scope.hostId, scope.bindingId]);
  const repository: ChatReadingRepository = {
    get: (scope) => serial(async () => {
      if (removedBindings.has(bindingKey(scope))) return null;
      return decode(await store.get(DOCUMENT_KEY)).find((entry) => chatReadingScopeKey(entry.scope) === chatReadingScopeKey(scope))?.state ?? null;
    }),
    save: (scope, state) => {
      const safeScope = normalizeScope(scope);
      const safeState = normalizeChatReadingState(state);
      const removedAtSubmission = safeScope === null || removedBindings.has(bindingKey(safeScope));
      return serial(async () => {
        if (!safeScope || removedAtSubmission) return;
        const entries = decode(await store.get(DOCUMENT_KEY)).filter((entry) => chatReadingScopeKey(entry.scope) !== chatReadingScopeKey(safeScope));
        entries.push({ scope: safeScope, state: safeState });
        await store.set(DOCUMENT_KEY, encode(bounded(entries)));
      });
    },
    removeBinding: (hostId, bindingId) => {
      // Mark synchronously: an unmount flush queued after forgetting cannot resurrect it.
      removedBindings.add(bindingKey({ hostId, bindingId }));
      return serial(async () => {
        const entries = decode(await store.get(DOCUMENT_KEY)).filter((entry) => entry.scope.hostId !== hostId || entry.scope.bindingId !== bindingId);
        if (entries.length === 0) await store.delete(DOCUMENT_KEY);
        else await store.set(DOCUMENT_KEY, encode(entries));
      });
    },
  };
  repositories.set(store, repository);
  return repository;
}

export function chatRowAnchor<Card extends ChatRowPendingCard>(row: ChatRowModel<Card>): ChatReadingAnchor | null {
  const item = row.kind === "item" ? row.item : row.kind === "tool-group" ? row.items[0] : undefined;
  return item ? { rowKey: row.key, itemId: item.id, seq: item.seq } : null;
}
export function findChatReadingAnchor<Card extends ChatRowPendingCard>(rows: readonly ChatRowModel<Card>[], anchor: ChatReadingAnchor): number {
  return rows.findIndex((row) => row.key === anchor.rowKey ||
    (row.kind === "item" && row.item.id === anchor.itemId && row.item.seq === anchor.seq) ||
    (row.kind === "tool-group" && row.items.some((item) => item.id === anchor.itemId && item.seq === anchor.seq)));
}
export function isChatReadingRowExpanded<Card extends ChatRowPendingCard>(row: ChatRowModel<Card>, expanded: ReadonlySet<string>): boolean {
  return expanded.has(row.key) || (row.kind === "tool-group" && row.items.some((item) => expanded.has("tool-group:" + item.id)));
}
export type ChatReadingRestorePlan = { kind: "bottom" } | { kind: "row"; index: number } |
  { kind: "load" } | { kind: "paused" } | { kind: "unavailable" };
/** Never page indefinitely when a compaction/replacement has removed the anchor. */
export function planChatReadingRestore<Card extends ChatRowPendingCard>(
  state: ChatReadingState, rows: readonly ChatRowModel<Card>[], hasMore: boolean, pages: number,
): ChatReadingRestorePlan {
  if (state.following || state.anchor === null) return { kind: "bottom" };
  const index = findChatReadingAnchor(rows, state.anchor);
  if (index >= 0) return { kind: "row", index };
  const oldestSeq = rows.reduce((oldest, row) => Math.min(oldest, chatRowAnchor(row)?.seq ?? Infinity), Infinity);
  if (!hasMore || oldestSeq <= state.anchor.seq) return { kind: "unavailable" };
  return { kind: pages < CHAT_READING_LIMITS.autoPages ? "load" : "paused" };
}
export function chatReadingHasNewContent(state: ChatReadingState, latestSeq: number | null, streamChanged = false): boolean {
  return !state.following && (streamChanged || (latestSeq !== null && state.latestSeq !== null && latestSeq > state.latestSeq));
}

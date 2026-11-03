import type { KeyValueStore } from "../contracts/storage.ts";

export interface ChatDraftScope {
  hostId: string;
  bindingId: string;
  kind: "new" | "session";
  workspaceId?: string;
  sessionId?: string;
  allowUngrouped?: boolean;
}
export interface SavedChatDraft {
  text: string;
  hasAttachments: boolean;
  /** A durable guard, never an instruction to create or resend. */
  createBlocked: boolean;
}
interface Entry extends SavedChatDraft { scope: ChatDraftScope; updatedAt: number }
export const MAX_CHAT_DRAFTS = 30;
export const MAX_CHAT_DRAFT_TEXT = 32_768;
const MAX_BYTES = 256 * 1024;
const KEY = "drafts";
export function chatDraftKey(scope: ChatDraftScope): string {
  return JSON.stringify([scope.hostId, scope.bindingId, scope.kind, scope.workspaceId ?? null,
    scope.kind === "session" ? scope.sessionId : scope.allowUngrouped === true]);
}
function validScope(value: unknown): value is ChatDraftScope {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.hostId === "string" && v.hostId.length > 0 && v.hostId.length <= 512 &&
    typeof v.bindingId === "string" && v.bindingId.length > 0 && v.bindingId.length <= 512 &&
    (v.workspaceId === undefined || typeof v.workspaceId === "string" && v.workspaceId.length <= 512) &&
    (v.kind === "new" || v.kind === "session" && typeof v.sessionId === "string" && v.sessionId.length > 0 && v.sessionId.length <= 512);
}
function byteLength(value: string): number {
  let length = 0;
  for (const char of value) { const code = char.codePointAt(0)!; length += code <= 127 ? 1 : code <= 2047 ? 2 : code <= 65535 ? 3 : 4; }
  return length;
}
const empty = (): SavedChatDraft => ({ text: "", hasAttachments: false, createBlocked: false });
function cleanScope(scope: ChatDraftScope): ChatDraftScope {
  return { hostId: scope.hostId, bindingId: scope.bindingId, kind: scope.kind,
    ...(scope.workspaceId === undefined ? {} : { workspaceId: scope.workspaceId }),
    ...(scope.kind === "session" ? { sessionId: scope.sessionId } : { allowUngrouped: scope.allowUngrouped === true }) };
}

/** Serialized, atomic snapshots over Keystore-backed KV. No URIs, attachment IDs or send intents. */
export function createChatDraftStore(kv: KeyValueStore, now = Date.now) {
  let queue: Promise<unknown> = Promise.resolve();
  const removedBindings = new Set<string>();
  const bindingKey = (hostId: string, bindingId: string) => JSON.stringify([hostId, bindingId]);
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation); queue = result.catch(() => undefined); return result;
  }
  async function read(): Promise<Entry[]> {
    const raw = await kv.get(KEY);
    if (raw === null) return [];
    if (byteLength(raw) > MAX_BYTES) throw new Error("本机草稿数据超过读取限额");
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error("本机草稿无法读取，请勿覆盖原内容"); }
    if (typeof value !== "object" || value === null || !("version" in value) || value.version !== 1 || !("entries" in value) || !Array.isArray(value.entries) || value.entries.length > MAX_CHAT_DRAFTS) throw new Error("本机草稿格式不受支持");
    const entries: Entry[] = [];
    for (const item of value.entries) {
      if (typeof item !== "object" || item === null || !validScope(item.scope) || typeof item.text !== "string" || item.text.length > MAX_CHAT_DRAFT_TEXT || typeof item.hasAttachments !== "boolean" || typeof item.createBlocked !== "boolean" || !Number.isSafeInteger(item.updatedAt) || item.updatedAt < 0) throw new Error("本机草稿数据损坏");
      if (entries.some((entry) => chatDraftKey(entry.scope) === chatDraftKey(item.scope))) throw new Error("本机草稿含重复作用域");
      entries.push({ scope: cleanScope(item.scope), text: item.text, hasAttachments: item.hasAttachments,
        createBlocked: item.createBlocked, updatedAt: item.updatedAt });
    }
    return entries;
  }
  async function write(entries: Entry[], protectedKey?: string): Promise<void> {
    entries.sort((a, b) => b.updatedAt - a.updatedAt);
    let raw = JSON.stringify({ version: 1, entries });
    while (entries.length > MAX_CHAT_DRAFTS || byteLength(raw) > MAX_BYTES) {
      // Never evict an uncertain creation: forgetting it could enable duplicate side effects.
      const index = entries.findLastIndex((entry) => !entry.createBlocked && chatDraftKey(entry.scope) !== protectedKey);
      if (index < 0) throw new Error("草稿存储已满，请先处理结果未知的新会话");
      entries.splice(index, 1);
      raw = JSON.stringify({ version: 1, entries });
    }
    await kv.set(KEY, raw);
  }
  function update(scope: ChatDraftScope, change: (previous: SavedChatDraft) => SavedChatDraft | null): Promise<void> {
    const captured = cleanScope(scope);
    return serial(async () => {
      if (!validScope(captured)) throw new Error("草稿作用域无效");
      if (removedBindings.has(bindingKey(captured.hostId, captured.bindingId))) throw new Error("配对已移除，无法保存旧草稿");
      const entries = await read(); const key = chatDraftKey(captured);
      const previous = entries.find((entry) => chatDraftKey(entry.scope) === key);
      const next = change(previous ?? empty());
      const retained = entries.filter((entry) => chatDraftKey(entry.scope) !== key);
      if (next !== null && (next.text.length > 0 || next.hasAttachments || next.createBlocked)) {
        if (next.text.length > MAX_CHAT_DRAFT_TEXT) throw new Error("草稿超过 32768 字符，当前内容仅保留在页面中");
        retained.unshift({ scope: captured, ...next, updatedAt: Math.floor(now()) });
      }
      await write(retained, next === null ? undefined : key);
    });
  }
  return {
    load(scope: ChatDraftScope): Promise<SavedChatDraft> {
      return serial(async () => { const entry = (await read()).find((item) => chatDraftKey(item.scope) === chatDraftKey(scope)); return entry ? { text: entry.text, hasAttachments: entry.hasAttachments, createBlocked: entry.createBlocked } : empty(); });
    },
    saveContent(scope: ChatDraftScope, text: string, hasAttachments = false): Promise<void> {
      return update(scope, (previous) => ({ ...previous, text, hasAttachments }));
    },
    setCreateBlocked(scope: ChatDraftScope, blocked: boolean): Promise<void> {
      return update(scope, (previous) => ({ ...previous, createBlocked: blocked }));
    },
    clear(scope: ChatDraftScope, expectedText?: string): Promise<void> {
      return update(scope, (previous) => expectedText === undefined || previous.text.trim() === expectedText.trim() ? null : previous);
    },
    removeBinding(hostId: string, bindingId: string): Promise<void> {
      removedBindings.add(bindingKey(hostId, bindingId));
      return serial(async () => write((await read()).filter((entry) => entry.scope.hostId !== hostId || entry.scope.bindingId !== bindingId)));
    },
  };
}
export type ChatDraftStore = ReturnType<typeof createChatDraftStore>;

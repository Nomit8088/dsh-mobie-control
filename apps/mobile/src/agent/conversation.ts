import type { KeyValueStore } from "../contracts/storage.ts";
import { prepareHistory, type AgentEvent, type ModelTurnRequest } from "./loop.ts";
import { cloneContent, validContent } from "./content.ts";

export type ActionStatus = "waiting" | "running" | "opened" | "succeeded" | "failed" | "cancelled" | "unknown";
export interface AssistantEntry {
  id: string;
  role: "user" | "assistant" | "info" | "error" | "action";
  text: string;
  name?: string;
  status?: ActionStatus;
  detail?: string;
}
export interface AssistantConversation {
  entries: AssistantEntry[];
  history: ModelTurnRequest["messages"];
}
const LEGACY_KEY = "dsh-mobile/assistant/conversation-v1";
const KEY = "dsh-mobile/assistant/conversation-v2";
const LIMIT = 80;
const MAX_CHARS = 64_000;
export const emptyConversation = (): AssistantConversation => ({ entries: [], history: [] });

/** Keep whole user turns so persisted tool results never lose their call IDs. */
export function boundHistory(history: ModelTurnRequest["messages"]): ModelTurnRequest["messages"] {
  let checked: ModelTurnRequest["messages"];
  try { checked = prepareHistory(history); } catch { return []; }
  const turns: ModelTurnRequest["messages"][] = [];
  for (const message of checked) {
    if (message.role === "system") continue;
    if (message.role === "user") turns.push([]);
    if (turns.length === 0) continue;
    turns[turns.length - 1]!.push(message);
  }
  const kept: typeof turns = [];
  let chars = 0;
  for (let index = turns.length - 1; index >= 0 && kept.length < 8; index -= 1) {
    const turn = turns[index]!;
    const size = JSON.stringify(turn).length;
    if (size + chars > MAX_CHARS) break;
    kept.unshift(turn); chars += size;
  }
  return kept.flat();
}

function normalize(value: unknown, restore: boolean): AssistantConversation {
  if (typeof value !== "object" || value === null) return emptyConversation();
  const data = value as AssistantConversation;
  const roles = ["user", "assistant", "info", "error", "action"];
  const entries = Array.isArray(data.entries) ? data.entries.filter((entry) => entry && typeof entry.id === "string" && roles.includes(entry.role) && typeof entry.text === "string").slice(-LIMIT).map((entry) => ({
    id: entry.id, role: entry.role, text: entry.text.slice(0, 8_000),
    ...(typeof entry.name === "string" ? { name: entry.name.slice(0, 100) } : {}),
    ...(entry.status ? { status: restore && entry.status === "running" ? "unknown" as const : restore && entry.status === "waiting" ? "cancelled" as const : entry.status } : {}),
    ...(restore && entry.status === "running" ? { detail: "任务中断，结果未确认，请检查目标应用或文件后再重试" } : typeof entry.detail === "string" ? { detail: entry.detail.slice(0, 4_000) } : {}),
  })) : [];
  const history = Array.isArray(data.history) ? data.history.map((message) => {
    if (!message || !validContent(message.content)) return message;
    // Task artifacts do not survive process restart. Keep every tool pairing,
    // replacing only expired image evidence with an honest text marker.
    const content = restore && Array.isArray(message.content) ? message.content.map((part) => part.type === "image"
      ? { type: "text" as const, text: "[旧手机任务的图片已过期，需要重新观察]" } : { ...part }) : cloneContent(message.content);
    return { ...message, content };
  }) : [];
  return { entries, history: boundHistory(history) };
}

export function createConversationStore(store: KeyValueStore) {
  let writing = Promise.resolve();
  let live: AssistantConversation | undefined;
  const copy = (value: AssistantConversation): AssistantConversation => JSON.parse(JSON.stringify(value)) as AssistantConversation;
  return {
    async load(): Promise<AssistantConversation> {
      await writing;
      if (live !== undefined) return copy(live);
      const raw = await store.get(KEY) ?? await store.get(LEGACY_KEY);
      if (raw === null) { live = emptyConversation(); return copy(live); }
      try { live = normalize(JSON.parse(raw), true); } catch { live = emptyConversation(); }
      return copy(live);
    },
    save(value: AssistantConversation): Promise<void> {
      const snapshot = normalize(value, false);
      const serialized = JSON.stringify({ schemaVersion: 2, ...snapshot });
      const next = writing.then(async () => { await store.set(KEY, serialized); live = copy(snapshot); });
      writing = next.catch(() => undefined);
      return next;
    },
    clear(): Promise<void> {
      const next = writing.then(async () => { await store.delete(KEY); await store.delete(LEGACY_KEY); live = emptyConversation(); });
      writing = next.catch(() => undefined);
      return next;
    },
  };
}

const TITLES: Record<string, string> = {
  "calendar.insert": "准备日程", "calendar.upcoming": "读取日程", "sms.draft": "准备短信",
  "app.open": "打开目标页面", "photos.recent": "查找最近照片", "files.roots": "查看授权文件夹",
  "files.list": "列出文件", "files.read": "读取文件", "files.write": "写入文件",
};
export function skillTitle(name: string): string { return TITLES[name] ?? name; }

/** Result summaries describe observed effects instead of claiming external saves. */
export function summarizeSkillResult(name: string, value: unknown): { status: ActionStatus; text: string } {
  const data = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (data.phase === "waiting" || typeof data.state === "string" && data.state.startsWith("waiting_")) return { status: "waiting", text: "等待手机授权或用户操作；当前任务仍有效" };
  if (data.effect === "unknown") return { status: "unknown", text: "操作结果未确认，请先核验目标状态，不要直接重试" };
  if (data.ok === false) return { status: data.error === "device/result-unknown" ? "unknown" : "failed", text: data.error === "device/result-unknown" ? "写入结果未确认，请检查目标文件，勿直接重试" : typeof data.error === "string" ? data.error : "操作未完成，请检查权限或目标应用" };
  if (data.opened === true) return { status: "opened", text: name === "calendar.insert" ? "已打开日历编辑页，请在日历中确认保存" : name === "sms.draft" ? "已打开短信草稿，请在短信应用中确认发送" : "已打开目标页面" };
  if (data.opened === false) return { status: "failed", text: "无法打开目标应用，请检查是否已安装" };
  const items = Array.isArray(value) ? value : Array.isArray(data.items) ? data.items : Array.isArray(data.entries) ? data.entries : Array.isArray(data.events) ? data.events : Array.isArray(data.roots) ? data.roots : undefined;
  if (items) {
    const lines = items.slice(0, 10).map((item) => {
      if (typeof item !== "object" || item === null) return String(item);
      const row = item as Record<string, unknown>;
      return String(row.displayName ?? row.name ?? row.title ?? row.path ?? "项目");
    });
    return { status: "succeeded", text: `找到 ${items.length} 项` + (lines.length ? "\n" + lines.join("\n") : "") };
  }
  if (typeof data.written === "number") return { status: "succeeded", text: `已写入 ${data.written} 字节` };
  if (typeof data.data === "string") return { status: "succeeded", text: "已读取文件片段" + (data.eof ? "，已到文件末尾" : "，可继续读取") };
  return { status: "succeeded", text: "操作完成" };
}

export function applyAssistantEvent(entries: AssistantEntry[], event: AgentEvent, turnId: string): AssistantEntry[] {
  if (event.kind === "done") return entries;
  const record = event as AgentEvent & { callId?: string; value?: unknown; argsSummary?: string };
  const id = record.callId ? turnId + ":" + record.callId : undefined;
  const index = id ? entries.findIndex((entry) => entry.id === id) : entries.findLastIndex((entry) => entry.role === "action" && entry.name === event.name && (entry.status === "running" || entry.status === "waiting"));
  const previous = index >= 0 ? entries[index] : undefined;
  const base: AssistantEntry = previous ?? { id: id ?? turnId + ":" + String(entries.length), role: "action", name: event.name, text: skillTitle(event.name) };
  let next: AssistantEntry;
  if (event.kind === "tool-result") {
    const summary = record.value === undefined ? { status: event.ok ? "succeeded" as const : "failed" as const, text: event.detail } : summarizeSkillResult(event.name, record.value);
    next = { ...base, status: event.ok ? summary.status : /结果未确认|result-unknown/.test(summary.text) ? "unknown" : "failed", detail: summary.text };
  } else if (event.kind === "tool-rejected") {
    const reason = event.reason === "user-rejected" ? "已拒绝本次操作" : event.reason === "tool-budget-exceeded" || event.reason === "budget-exhausted" ? "已达到本次操作上限" : event.reason === "unknown-tool" ? "当前版本不支持该操作" : event.reason === "invalid-json" ? "操作参数无效，未执行" : event.reason;
    next = { ...base, status: event.reason === "user-rejected" || event.reason.includes("budget") ? "cancelled" : "failed", detail: reason };
  } else {
    next = { ...base, status: event.kind === "tool-call" ? "running" : "waiting", detail: record.argsSummary ?? base.detail };
  }
  return index < 0 ? [...entries, next] : entries.map((entry, at) => at === index ? next : entry);
}

/** Three-tier Personal Agent memory contracts (`/bot/v1/memory`). Pure portable TS. */
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_MEMORY = "bot/v1/memory" as const;

export const BOT_MEMORY_SCOPES = ["account", "bot"] as const;
export type BotMemoryScope = (typeof BOT_MEMORY_SCOPES)[number];

export const BOT_MEMORY_CATEGORIES = [
  "profile",
  "preference",
  "fact",
  "project",
  "workflow",
  "rule",
  "other",
] as const;
export type BotMemoryCategory = (typeof BOT_MEMORY_CATEGORIES)[number];

export const BOT_MEMORY_SOURCES = ["explicit", "tool", "auto"] as const;
export type BotMemorySource = (typeof BOT_MEMORY_SOURCES)[number];

export const BOT_MEMORY_EVENT_ACTIONS = ["created", "updated", "deleted"] as const;
export type BotMemoryEventAction = (typeof BOT_MEMORY_EVENT_ACTIONS)[number];

export const BOT_MEMORY_MAX_CONTENT = 500;
export const BOT_MEMORY_MAX_KEY = 120;
export const BOT_MEMORY_MAX_TAGS = 8;
export const BOT_MEMORY_MAX_TAG_LEN = 32;
export const BOT_MEMORY_DEFAULT_LIMIT = 500;
export const BOT_MEMORY_MAX_LIST_LIMIT = 200;
export const BOT_MEMORY_MAX_SEARCH_LIMIT = 50;
export const BOT_MEMORY_MAX_QUERY = 256;
export const BOT_MEMORY_MAX_EVENTS_PER_TURN = 16;

export interface BotMemoryContext {
  readonly enabled: true;
  readonly maxPerScope: number;
}

export interface BotMemoryItem {
  readonly memoryId: string;
  readonly scope: BotMemoryScope;
  readonly botId?: string;
  readonly category: BotMemoryCategory;
  readonly key?: string;
  readonly content: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly locked: boolean;
  readonly source: BotMemorySource;
  readonly confidence: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BotMemoryChangeEvent {
  readonly eventId: string;
  readonly action: BotMemoryEventAction;
  readonly scope: BotMemoryScope;
  readonly memoryId: string;
  readonly summary: string;
  readonly previousContent?: string;
  readonly previousCategory?: BotMemoryCategory;
  readonly previousPinned?: boolean;
  readonly previousLocked?: boolean;
  readonly at: number;
}

export interface BotMemoryListArgs {
  readonly scope: BotMemoryScope;
  readonly category?: BotMemoryCategory;
  readonly pinnedOnly?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export interface BotMemoryListResponse {
  readonly scope: BotMemoryScope;
  readonly items: readonly BotMemoryItem[];
  readonly total: number;
  readonly limit: number;
}

export interface BotMemorySearchArgs {
  readonly scope?: BotMemoryScope | "all";
  readonly query: string;
  readonly category?: BotMemoryCategory;
  readonly limit?: number;
}

export interface BotMemorySearchResponse {
  readonly items: readonly BotMemoryItem[];
}

export interface BotMemoryUpsertArgs {
  readonly scope: BotMemoryScope;
  readonly memoryId?: string;
  readonly category?: BotMemoryCategory;
  readonly key?: string | null;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly pinned?: boolean;
  readonly locked?: boolean;
}

export interface BotMemoryUpsertResponse {
  readonly item: BotMemoryItem;
  readonly created: boolean;
}

export interface BotMemoryDeleteArgs {
  readonly scope: BotMemoryScope;
  readonly memoryId: string;
}

export interface BotMemoryDeleteResponse {
  readonly scope: BotMemoryScope;
  readonly memoryId: string;
  readonly deleted: boolean;
}

export interface BotMemoryClearArgs {
  readonly scope: BotMemoryScope;
  readonly includeLocked?: boolean;
}

export interface BotMemoryClearResponse {
  readonly scope: BotMemoryScope;
  readonly deletedCount: number;
}

const MEMORY_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MEMORY_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,119}$/;
const BOT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u;
const SINGLE_LINE_CONTROL_RE = /[\p{Cc}\p{Cs}]/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const isPositiveInt = (v: unknown): v is number => platformInteger(v) && (v as number) > 0;
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

export function isBotMemoryScope(value: unknown): value is BotMemoryScope {
  return value === "account" || value === "bot";
}

export function isBotMemoryCategory(value: unknown): value is BotMemoryCategory {
  return typeof value === "string" && (BOT_MEMORY_CATEGORIES as readonly string[]).includes(value);
}

export function isBotMemorySource(value: unknown): value is BotMemorySource {
  return typeof value === "string" && (BOT_MEMORY_SOURCES as readonly string[]).includes(value);
}

export function isBotMemoryId(value: unknown): value is string {
  return typeof value === "string" && MEMORY_ID_RE.test(value);
}

export function isBotMemoryKey(value: unknown): value is string {
  return typeof value === "string" && value.length <= BOT_MEMORY_MAX_KEY && MEMORY_KEY_RE.test(value);
}

export function isBotMemoryContent(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= BOT_MEMORY_MAX_CONTENT && !CONTROL_CHAR_RE.test(value);
}

export function isBotMemoryTags(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > BOT_MEMORY_MAX_TAGS) return false;
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const tag: unknown = Object.getOwnPropertyDescriptor(value, i)?.value;
    if (
      typeof tag !== "string" ||
      tag.length === 0 ||
      tag.length > BOT_MEMORY_MAX_TAG_LEN ||
      tag.trim() !== tag ||
      SINGLE_LINE_CONTROL_RE.test(tag) ||
      seen.has(tag)
    ) {
      return false;
    }
    seen.add(tag);
  }
  return true;
}

export function isBotMemoryContext(value: unknown): value is BotMemoryContext {
  return platformExact(value, {
    enabled: v => v === true,
    maxPerScope: v => isPositiveInt(v) && (v as number) <= 5_000,
  });
}

export function isBotMemoryItem(value: unknown): value is BotMemoryItem {
  if (!isPlainRecord(value)) return false;
  const fields: Record<string, (v: unknown) => boolean> = {
    memoryId: isBotMemoryId,
    scope: isBotMemoryScope,
    ...(Object.hasOwn(value, "botId")
      ? { botId: (v: unknown) => typeof v === "string" && BOT_ID_RE.test(v) }
      : {}),
    category: isBotMemoryCategory,
    ...(Object.hasOwn(value, "key") ? { key: isBotMemoryKey } : {}),
    content: isBotMemoryContent,
    tags: isBotMemoryTags,
    pinned: isBool,
    locked: isBool,
    source: isBotMemorySource,
    confidence: v => platformInteger(v) && (v as number) >= 0 && (v as number) <= 100,
    createdAt: platformInteger,
    updatedAt: platformInteger,
  };
  if (!platformExact(value, fields)) return false;
  if (value.scope === "bot" && !Object.hasOwn(value, "botId")) return false;
  if (value.scope === "account" && Object.hasOwn(value, "botId")) return false;
  return true;
}

export function isBotMemoryChangeEvent(value: unknown): value is BotMemoryChangeEvent {
  if (!isPlainRecord(value)) return false;
  return platformExact(value, {
    eventId: isBotMemoryId,
    action: v => typeof v === "string" && (BOT_MEMORY_EVENT_ACTIONS as readonly string[]).includes(v),
    scope: isBotMemoryScope,
    memoryId: isBotMemoryId,
    summary: v => typeof v === "string" && v.length > 0 && v.length <= 200 && !SINGLE_LINE_CONTROL_RE.test(v),
    ...(Object.hasOwn(value, "previousContent") ? { previousContent: isBotMemoryContent } : {}),
    ...(Object.hasOwn(value, "previousCategory") ? { previousCategory: isBotMemoryCategory } : {}),
    ...(Object.hasOwn(value, "previousPinned") ? { previousPinned: isBool } : {}),
    ...(Object.hasOwn(value, "previousLocked") ? { previousLocked: isBool } : {}),
    at: platformInteger,
  });
}

export function isBotMemoryChangeEvents(value: unknown): value is readonly BotMemoryChangeEvent[] {
  if (!Array.isArray(value) || value.length > BOT_MEMORY_MAX_EVENTS_PER_TURN) return false;
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item: unknown = Object.getOwnPropertyDescriptor(value, i)?.value;
    if (!isBotMemoryChangeEvent(item) || seen.has(item.eventId)) return false;
    seen.add(item.eventId);
  }
  return true;
}

export function parseBotMemoryListArgs(value: unknown): BotMemoryListArgs | null {
  return platformParseData<BotMemoryListArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      scope: isBotMemoryScope,
      ...(Object.hasOwn(v, "category") ? { category: isBotMemoryCategory } : {}),
      ...(Object.hasOwn(v, "pinnedOnly") ? { pinnedOnly: isBool } : {}),
      ...(Object.hasOwn(v, "limit")
        ? { limit: (x: unknown) => isPositiveInt(x) && (x as number) <= BOT_MEMORY_MAX_LIST_LIMIT }
        : {}),
      ...(Object.hasOwn(v, "offset")
        ? { offset: (x: unknown) => platformInteger(x) && (x as number) <= 10_000 }
        : {}),
    });
  });
}

export function parseBotMemorySearchArgs(value: unknown): BotMemorySearchArgs | null {
  return platformParseData<BotMemorySearchArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      ...(Object.hasOwn(v, "scope")
        ? { scope: (x: unknown) => x === "all" || isBotMemoryScope(x) }
        : {}),
      query: x =>
        typeof x === "string" &&
        x.trim().length > 0 &&
        x.length <= BOT_MEMORY_MAX_QUERY &&
        !SINGLE_LINE_CONTROL_RE.test(x),
      ...(Object.hasOwn(v, "category") ? { category: isBotMemoryCategory } : {}),
      ...(Object.hasOwn(v, "limit")
        ? { limit: (x: unknown) => isPositiveInt(x) && (x as number) <= BOT_MEMORY_MAX_SEARCH_LIMIT }
        : {}),
    });
  });
}

export function parseBotMemoryUpsertArgs(value: unknown): BotMemoryUpsertArgs | null {
  return platformParseData<BotMemoryUpsertArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      scope: isBotMemoryScope,
      ...(Object.hasOwn(v, "memoryId") ? { memoryId: isBotMemoryId } : {}),
      ...(Object.hasOwn(v, "category") ? { category: isBotMemoryCategory } : {}),
      ...(Object.hasOwn(v, "key") ? { key: (x: unknown) => x === null || isBotMemoryKey(x) } : {}),
      content: isBotMemoryContent,
      ...(Object.hasOwn(v, "tags") ? { tags: isBotMemoryTags } : {}),
      ...(Object.hasOwn(v, "pinned") ? { pinned: isBool } : {}),
      ...(Object.hasOwn(v, "locked") ? { locked: isBool } : {}),
    });
  });
}

export function parseBotMemoryDeleteArgs(value: unknown): BotMemoryDeleteArgs | null {
  return platformParseData<BotMemoryDeleteArgs>(value, v =>
    platformExact(v, {
      scope: isBotMemoryScope,
      memoryId: isBotMemoryId,
    }),
  );
}

export function parseBotMemoryClearArgs(value: unknown): BotMemoryClearArgs | null {
  return platformParseData<BotMemoryClearArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      scope: isBotMemoryScope,
      ...(Object.hasOwn(v, "includeLocked") ? { includeLocked: isBool } : {}),
    });
  });
}

export function parseBotMemoryListResponse(value: unknown): BotMemoryListResponse | null {
  return platformParseData<BotMemoryListResponse>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      scope: isBotMemoryScope,
      items: list =>
        Array.isArray(list) &&
        list.length <= BOT_MEMORY_MAX_LIST_LIMIT &&
        list.every(isBotMemoryItem),
      total: platformInteger,
      limit: isPositiveInt,
    });
  });
}

export function parseBotMemorySearchResponse(value: unknown): BotMemorySearchResponse | null {
  return platformParseData<BotMemorySearchResponse>(value, v =>
    platformExact(v, {
      items: list =>
        Array.isArray(list) &&
        list.length <= BOT_MEMORY_MAX_SEARCH_LIMIT &&
        list.every(isBotMemoryItem),
    }),
  );
}

export function parseBotMemoryUpsertResponse(value: unknown): BotMemoryUpsertResponse | null {
  return platformParseData<BotMemoryUpsertResponse>(value, v =>
    platformExact(v, {
      item: isBotMemoryItem,
      created: isBool,
    }),
  );
}

export function parseBotMemoryDeleteResponse(value: unknown): BotMemoryDeleteResponse | null {
  return platformParseData<BotMemoryDeleteResponse>(value, v =>
    platformExact(v, {
      scope: isBotMemoryScope,
      memoryId: isBotMemoryId,
      deleted: isBool,
    }),
  );
}

export function parseBotMemoryClearResponse(value: unknown): BotMemoryClearResponse | null {
  return platformParseData<BotMemoryClearResponse>(value, v =>
    platformExact(v, {
      scope: isBotMemoryScope,
      deletedCount: platformInteger,
    }),
  );
}

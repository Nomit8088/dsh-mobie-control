/** Multi-thread conversations and context reset contracts (`/bot/v1/threads`). Pure portable TS. */
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_THREADS = "bot/v1/threads" as const;

/**
 * Optional Bot topic-switch suggestion. Requires {@link BOT_CAP_THREADS}. Only when negotiated may the node
 * attach `threadSuggestion` to `bot/turn/terminal` and `bot/history` items; strict older Apps reject the key.
 */
export const BOT_CAP_THREAD_SUGGEST = "bot/v1/thread-suggest" as const;

export const BOT_THREAD_MAX_TITLE = 120;
export const BOT_THREAD_MAX_SUMMARY = 500;
export const BOT_THREAD_MAX_PER_BOT = 100;

export interface BotThreadsContext {
  readonly activeThreadId: string;
  readonly totalCount: number;
}

export interface BotThreadSummary {
  readonly threadId: string;
  readonly title: string;
  readonly summary?: string;
  readonly isMain: boolean;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly messageCount: number;
  readonly lastMessageAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** A Bot suggestion to continue the triggering request in a new thread with this title. */
export interface BotThreadSuggestion {
  readonly title: string;
}

export interface BotThreadListArgs {
  readonly includeArchived?: boolean;
  readonly limit?: number;
}

export interface BotThreadListResponse {
  readonly threads: readonly BotThreadSummary[];
}

export interface BotThreadCreateArgs {
  readonly title?: string;
}

export interface BotThreadCreateResponse {
  readonly thread: BotThreadSummary;
}

export interface BotThreadUpdateArgs {
  readonly threadId: string;
  readonly title?: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
}

export interface BotThreadUpdateResponse {
  readonly thread: BotThreadSummary;
}

export interface BotThreadClearArgs {
  readonly threadId: string;
}

export interface BotThreadClearResponse {
  readonly thread: BotThreadSummary;
  readonly clearedMessages: number;
}

export interface BotThreadDeleteArgs {
  readonly threadId: string;
}

export interface BotThreadDeleteResponse {
  readonly threadId: string;
  readonly deleted: true;
}

const THREAD_SUFFIX_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SINGLE_LINE_CONTROL_RE = /[\p{Cc}\p{Cs}]/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isPositiveInt = (v: unknown): v is number => platformInteger(v) && (v as number) > 0;

export function botCustomThreadId(botId: string, accountId: string, token: string): string {
  return `t:${botId}:${accountId}:${token}`;
}

/** Reserved projection IDs route to the read-only task view, never to a chat turn. */
export function isBotCoordTopicId(value: unknown): boolean {
  return typeof value === "string" && value.length <= 256 && /^t:[\w.@+-]+:[\w.@+-]+:ct_[a-f0-9]{32}$/.test(value);
}

/**
 * Checks whether a threadId strictly belongs to `(botId, accountId)`:
 * either the deterministic main thread `main:${botId}:${accountId}`
 * or a custom thread `t:${botId}:${accountId}:${token}`.
 */
export function isOwnedBotThreadId(threadId: unknown, botId: string, accountId: string): threadId is string {
  if (typeof threadId !== "string" || threadId.length === 0 || threadId.length > 256) return false;
  if (threadId === `main:${botId}:${accountId}`) return true;
  const prefix = `t:${botId}:${accountId}:`;
  if (!threadId.startsWith(prefix)) return false;
  return THREAD_SUFFIX_RE.test(threadId.slice(prefix.length));
}

export function isBotThreadId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !SINGLE_LINE_CONTROL_RE.test(value);
}

export function isBotThreadTitle(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && [...trimmed].length <= BOT_THREAD_MAX_TITLE && !SINGLE_LINE_CONTROL_RE.test(value);
}

export function isBotThreadsContext(value: unknown): value is BotThreadsContext {
  return platformExact(value, {
    activeThreadId: isBotThreadId,
    totalCount: v => platformInteger(v) && (v as number) >= 0 && (v as number) <= 1_000,
  });
}

export function isBotThreadSuggestion(value: unknown): value is BotThreadSuggestion {
  return platformExact(value, { title: isBotThreadTitle });
}

export function isBotThreadSummary(value: unknown): value is BotThreadSummary {
  if (!isPlainRecord(value)) return false;
  return platformExact(value, {
    threadId: isBotThreadId,
    title: isBotThreadTitle,
    ...(Object.hasOwn(value, "summary")
      ? {
          summary: (v: unknown) =>
            typeof v === "string" && v.length <= BOT_THREAD_MAX_SUMMARY && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(v),
        }
      : {}),
    isMain: isBool,
    pinned: isBool,
    archived: isBool,
    messageCount: platformInteger,
    lastMessageAt: v => v === null || platformInteger(v),
    createdAt: platformInteger,
    updatedAt: platformInteger,
  });
}

export function parseBotThreadListArgs(value: unknown): BotThreadListArgs | null {
  return platformParseData<BotThreadListArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      ...(Object.hasOwn(v, "includeArchived") ? { includeArchived: isBool } : {}),
      ...(Object.hasOwn(v, "limit")
        ? { limit: (x: unknown) => isPositiveInt(x) && (x as number) <= BOT_THREAD_MAX_PER_BOT }
        : {}),
    });
  });
}

export function parseBotThreadCreateArgs(value: unknown): BotThreadCreateArgs | null {
  return platformParseData<BotThreadCreateArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    return platformExact(v, {
      ...(Object.hasOwn(v, "title") ? { title: isBotThreadTitle } : {}),
    });
  });
}

export function parseBotThreadUpdateArgs(value: unknown): BotThreadUpdateArgs | null {
  return platformParseData<BotThreadUpdateArgs>(value, v => {
    if (!isPlainRecord(v)) return false;
    if (!Object.hasOwn(v, "title") && !Object.hasOwn(v, "pinned") && !Object.hasOwn(v, "archived")) {
      return false;
    }
    return platformExact(v, {
      threadId: isBotThreadId,
      ...(Object.hasOwn(v, "title") ? { title: isBotThreadTitle } : {}),
      ...(Object.hasOwn(v, "pinned") ? { pinned: isBool } : {}),
      ...(Object.hasOwn(v, "archived") ? { archived: isBool } : {}),
    });
  });
}

export function parseBotThreadClearArgs(value: unknown): BotThreadClearArgs | null {
  return platformParseData<BotThreadClearArgs>(value, v =>
    platformExact(v, {
      threadId: isBotThreadId,
    }),
  );
}

export function parseBotThreadDeleteArgs(value: unknown): BotThreadDeleteArgs | null {
  return platformParseData<BotThreadDeleteArgs>(value, v =>
    platformExact(v, {
      threadId: isBotThreadId,
    }),
  );
}

export function parseBotThreadListResponse(value: unknown): BotThreadListResponse | null {
  return platformParseData<BotThreadListResponse>(value, v =>
    platformExact(v, {
      threads: list =>
        Array.isArray(list) &&
        list.length <= BOT_THREAD_MAX_PER_BOT &&
        list.every(isBotThreadSummary),
    }),
  );
}

export function parseBotThreadCreateResponse(value: unknown): BotThreadCreateResponse | null {
  return platformParseData<BotThreadCreateResponse>(value, v =>
    platformExact(v, { thread: isBotThreadSummary }),
  );
}

export function parseBotThreadUpdateResponse(value: unknown): BotThreadUpdateResponse | null {
  return platformParseData<BotThreadUpdateResponse>(value, v =>
    platformExact(v, { thread: isBotThreadSummary }),
  );
}

export function parseBotThreadClearResponse(value: unknown): BotThreadClearResponse | null {
  return platformParseData<BotThreadClearResponse>(value, v =>
    platformExact(v, {
      thread: isBotThreadSummary,
      clearedMessages: platformInteger,
    }),
  );
}

export function parseBotThreadDeleteResponse(value: unknown): BotThreadDeleteResponse | null {
  return platformParseData<BotThreadDeleteResponse>(value, v =>
    platformExact(v, {
      threadId: isBotThreadId,
      deleted: d => d === true,
    }),
  );
}

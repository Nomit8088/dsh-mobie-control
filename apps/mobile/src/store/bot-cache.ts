/**
 * Keystore-encrypted offline read-only cache for remote Bots (M4).
 *
 * Security & isolation invariants:
 *  - Every cached entry is strictly keyed by the full isolation tuple:
 *    `platformId × platformOrigin × accountId × loginSessionId × deviceId × deviceKeyFingerprint
 *     × registrationId × registrationEpoch × nodeId × botId × botGrantEpoch`.
 *  - Stores ONLY bounded Bot directory summaries and persisted plain-text conversation messages
 *    (`role: "user" | "assistant"`), plus an unresolved request ID and timestamp. NEVER caches attachment raw bytes, tool large payloads,
 *    deliverable bytes, unpersisted streaming deltas, or credentials/leases/tokens.
 *  - Never exported to local diagnostics or logs.
 *  - Immediately retired on logout, account switch, registrationEpoch change, directory removal,
 *    grantEpoch change, or `bot/access/revoked`.
 *  - Zero React Native imports so `node --test` exercises every path directly.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  BOT_CAPABILITY_PACKS,
  BOT_GROUP_MAX_GROUPS_PER_ACCOUNT,
  isBotChatModelId,
  isBotId,
  isBotNodeId,
  utf8,
  type AppBotDirectoryItem,
  type BotCapabilityPack,
  type BotGrantRole,
  type BotGroupMessage,
  type BotGroupSummary,
  type BotHistoryItem,
  type BotThreadSummary,
} from "@dsh-mobile/protocol";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { dispatchReceiptText } from "./dispatch-receipt-text.ts";
import { PrivateRequests } from "./private-requests.ts";
import {
  groupHistoryForCache, groupMemberGrants, groupSummaryForCache, parseCachedGroup, sameGroupGrants,
  type CachedBotGroup, type StoredBotGroup,
} from "./bot-group-cache.ts";

export const BOT_CACHE_STORAGE_KEY = "dsh-mobile.bot.cache.v1";

export const BOT_CACHE_LIMITS = {
  maxRecordBytes: 96 * 1024,
  maxBots: 32,
  maxMessagesPerBot: 40,
  maxMessageChars: 8_192,
  maxMessageBytes: 12 * 1024,
  maxHistoryBytesPerBot: 24 * 1024,
  maxGroupMessageChars: 4_096,
  maxThreadsPerBot: 16,
  maxTitleChars: 120,
  maxDescriptionChars: 300,
} as const;

export type BotCacheSessionOwner = Pick<
  PlatformSessionRecord,
  "platformId" | "platformOrigin" | "accountId" | "deviceId" | "deviceKeyFingerprint" | "loginSessionId"
>;

export interface BotCacheRegistration {
  readonly registrationId: string;
  readonly epoch: number;
}

export interface BotCacheScopeTuple {
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly accountId: string;
  readonly loginSessionId: string;
  readonly deviceId: string;
  readonly deviceKeyFingerprint: string;
  readonly registrationId: string;
  readonly registrationEpoch: number;
  readonly nodeId: string;
  readonly botId: string;
  readonly botGrantEpoch: number;
}

export interface CachedBotMessage {
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: number;
  readonly truncated?: true;
}

export interface CachedBotHistory {
  readonly savedAt: number;
  readonly partial: boolean;
  readonly messages: readonly CachedBotMessage[];
}

export interface CachedBotPendingTurn {
  readonly requestId: string;
  readonly createdAt: number;
}

export interface CachedBotThreadSummary {
  readonly threadId: string;
  readonly title: string;
  readonly isMain: boolean;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly messageCount: number;
  readonly lastMessageAt: number | null;
}

export interface CachedBotThreadsState {
  readonly savedAt: number;
  readonly activeThreadId?: string;
  readonly threads: readonly CachedBotThreadSummary[];
}

export interface CachedBotSummary {
  readonly nodeId: string;
  readonly nodeDisplayName: string;
  readonly botId: string;
  readonly displayName: string;
  readonly description: string;
  readonly avatar: string | null;
  readonly role: BotGrantRole;
  readonly grantEpoch: number;
  readonly capabilityPacks: readonly BotCapabilityPack[];
  readonly allowedModels: readonly string[];
  readonly updatedAt: number;
  readonly lastMessagePreview?: string;
  readonly lastMessageAt?: number;
}

/** P7: a space whose content a cached topic holds, with the space policy revision it was seen under (`0` = unknown). */
export interface CachedBotThreadSpace {
  readonly spaceId: string;
  readonly revision: number;
}

interface StoredBotEntry extends CachedBotSummary {
  readonly scopeKey: string;
  readonly registrationId: string;
  readonly registrationEpoch: number;
  readonly history: CachedBotHistory | null;
  /** Topic the cached `history` belongs to (the main topic), when known. */
  readonly historyThreadId?: string;
  readonly pendingTurn?: CachedBotPendingTurn;
  readonly threads?: CachedBotThreadsState;
  /** P7: spaces (primary and temporary) whose content each cached topic holds; retired with the space. */
  readonly threadSpaces?: Readonly<Record<string, readonly CachedBotThreadSpace[]>>;
}

export interface BotCacheSnapshot {
  readonly bots: readonly CachedBotSummary[];
}

interface StoredBotCacheRecord {
  readonly version: 1;
  readonly ownerKey: string;
  readonly bots: readonly StoredBotEntry[];
  readonly groups?: readonly StoredBotGroup[];
}

const EMPTY_GROUPS: readonly StoredBotGroup[] = [];
const EMPTY_STORED: readonly StoredBotEntry[] = [];
const EMPTY_SNAPSHOT: BotCacheSnapshot = { bots: [] };

export function botCacheOwnerKey(owner: BotCacheSessionOwner): string {
  return bytesToHex(
    sha256(
      utf8(
        JSON.stringify([
          "cetus-bot-cache-owner/v1",
          owner.platformId,
          owner.platformOrigin,
          owner.accountId,
          owner.loginSessionId,
          owner.deviceId,
          owner.deviceKeyFingerprint,
        ]),
      ),
    ),
  );
}

/** Deterministic SHA-256 scope key binding every isolation dimension of a cached Bot. */
export function botCacheScopeKey(scope: BotCacheScopeTuple): string {
  return bytesToHex(
    sha256(
      utf8(
        JSON.stringify([
          "cetus-bot-cache-scope/v1",
          scope.platformId,
          scope.platformOrigin,
          scope.accountId,
          scope.loginSessionId,
          scope.deviceId,
          scope.deviceKeyFingerprint,
          scope.registrationId,
          scope.registrationEpoch,
          scope.nodeId,
          scope.botId,
          scope.botGrantEpoch,
        ]),
      ),
    ),
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function clip(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const last = value.charCodeAt(maxChars - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars);
}

const DEFAULT_PREVIEW_MAX_CHARS = 72;

function cleanMarkdownLine(raw: string): string {
  let line = raw.trim();
  if (!line) return "";
  // Drop horizontal rules like --- or ***
  if (/^[-*_]{3,}$/.test(line)) return "";
  // Strip leading blockquotes, headings, list bullets, and task checkboxes
  line = line.replace(/^(?:>\s*)+/, "");
  line = line.replace(/^#{1,6}\s+/, "");
  line = line.replace(/^(?:[-*+•]\s+|\d+[.)]\s+)/, "");
  line = line.replace(/^\[(?: |x|X)\]\s+/, "");
  // Convert markdown images ![alt](url) and links [label](url)
  line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => alt.trim() || "[图片]");
  line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Unwrap inline code, bold/italic, strikethrough
  line = line.replace(/`([^`]+)`/g, "$1");
  line = line.replace(/~~([^~]+)~~/g, "$1");
  line = line.replace(/\*\*([^*]+)\*\*/g, "$1");
  line = line.replace(/__([^_]+)__/g, "$1");
  line = line.replace(/(^|[\s(（【"'`])\*([^*]+)\*(?=$|[\s)）】"'`，。！？.,;:!?])/g, "$1$2");
  line = line.replace(/(^|[\s(（【"'`])_([^_]+)_(?=$|[\s)）】"'`，。！？.,;:!?])/g, "$1$2");
  line = line.replace(/\s+/g, " ").trim();
  return line;
}

/**
 * Extracts a clean, single-line plain-text preview from the first non-empty
 * paragraph/line of a chat message (stripping Markdown syntax and truncating cleanly).
 */
export function extractBotPreviewText(text: string, maxChars = DEFAULT_PREVIEW_MAX_CHARS): string {
  if (typeof text !== "string" || !text.trim()) return "";
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let insideFence = false;
  let firstCodeLine = "";
  let firstTextLine = "";

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence) {
      if (!firstCodeLine && trimmed) {
        firstCodeLine = trimmed.replace(/\s+/g, " ");
      }
      continue;
    }
    const cleaned = cleanMarkdownLine(rawLine);
    if (cleaned) {
      firstTextLine = cleaned;
      break;
    }
  }

  const chosen = firstTextLine || firstCodeLine;
  if (!chosen) return "";
  const limit = Math.max(8, Math.trunc(maxChars));
  if (chosen.length <= limit) return chosen;
  return `${clip(chosen, limit - 1).trimEnd()}…`;
}

// These replies only have proof on the live connection. Neither previews nor offline history inherit it.
export function recheckBotReply<T extends { role: string; messageId: string; text: string }>(message: T): T {
  if (message.role !== 'assistant' || !/^(?:read|work):/.test(message.messageId)) return message;
  const text = '此查询结果需要重新核实，请再次查询。';
  return message.text === text ? message : { ...message, text };
}

// Project the bounded read only. Rewriting stored entries during init would trigger a cache migration.
function visibleHistory(history: CachedBotHistory): CachedBotHistory {
  return { ...history, messages: history.messages.map(message => {
    const text = dispatchReceiptText(message);
    return text === message.text ? message : { ...message, text };
  }) };
}

export function projectLatestMessagePreview(
  messages: readonly CachedBotMessage[] | undefined,
): { readonly lastMessagePreview?: string; readonly lastMessageAt?: number } {
  if (!messages || messages.length === 0) return {};
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const preview = extractBotPreviewText(dispatchReceiptText(recheckBotReply(msg)));
    if (preview) {
      return {
        lastMessagePreview: preview,
        lastMessageAt: msg.createdAt,
      };
    }
  }
  return {};
}

function jsonBytes(value: unknown): number {
  return utf8(JSON.stringify(value)).length;
}

function clipMessageText(text: string): { text: string; truncated: boolean } {
  const charClipped = clip(text, BOT_CACHE_LIMITS.maxMessageChars);
  if (jsonBytes(charClipped) <= BOT_CACHE_LIMITS.maxMessageBytes) {
    return { text: charClipped, truncated: charClipped !== text };
  }
  let low = 0;
  let high = charClipped.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (jsonBytes(clip(charClipped, mid)) <= BOT_CACHE_LIMITS.maxMessageBytes) low = mid;
    else high = mid;
  }
  return { text: clip(charClipped, low), truncated: true };
}

function projectMessages(
  rawMessages: readonly { messageId: string; role: string; text: string; createdAt: number; truncated?: boolean }[],
  savedAt: number,
  initialPartial: boolean,
  mode: "read" | "write",
): CachedBotHistory | null {
  const accepted: CachedBotMessage[] = [];
  let partial = initialPartial || rawMessages.length > BOT_CACHE_LIMITS.maxMessagesPerBot;
  // Walk from newest to oldest so budget trimming always preserves the latest messages.
  for (const entry of rawMessages.slice(-BOT_CACHE_LIMITS.maxMessagesPerBot).reverse()) {
    if (entry.role !== "user" && entry.role !== "assistant") continue;
    if (typeof entry.messageId !== "string" || entry.messageId.length === 0 || entry.messageId.length > 256) continue;
    if (typeof entry.text !== "string" || !entry.text.trim() || !isTimestamp(entry.createdAt)) continue;
    const safe = recheckBotReply(entry);
    const clipped = clipMessageText(mode === "write" ? dispatchReceiptText(safe) : safe.text);
    const truncated = entry.truncated === true || clipped.truncated;
    if (!clipped.text.trim()) continue;
    partial ||= truncated;
    accepted.push({
      messageId: entry.messageId,
      role: entry.role,
      text: clipped.text,
      createdAt: entry.createdAt,
      ...(truncated ? { truncated: true } : {}),
    });
  }
  const kept: CachedBotMessage[] = [];
  let bytes = 2;
  for (const msg of accepted) {
    const nextBytes = bytes + jsonBytes(msg) + (kept.length > 0 ? 1 : 0);
    if (nextBytes > BOT_CACHE_LIMITS.maxHistoryBytesPerBot) {
      partial = true;
      break;
    }
    bytes = nextBytes;
    kept.push(msg);
  }
  return {
    savedAt,
    partial,
    messages: kept.reverse(),
  };
}

function projectThreads(
  rawThreads: readonly Pick<BotThreadSummary, "threadId" | "title" | "isMain" | "pinned" | "archived" | "messageCount" | "lastMessageAt">[],
  savedAt: number,
  activeThreadId?: string,
): CachedBotThreadsState | null {
  const kept: CachedBotThreadSummary[] = [];
  const seen = new Set<string>();
  for (const raw of rawThreads) {
    if (kept.length >= BOT_CACHE_LIMITS.maxThreadsPerBot) break;
    if (typeof raw.threadId !== "string" || raw.threadId.length === 0 || raw.threadId.length > 256 || seen.has(raw.threadId)) {
      continue;
    }
    if (typeof raw.title !== "string" || !raw.title.trim()) continue;
    if (typeof raw.isMain !== "boolean" || typeof raw.pinned !== "boolean" || typeof raw.archived !== "boolean") continue;
    if (typeof raw.messageCount !== "number" || !Number.isSafeInteger(raw.messageCount) || raw.messageCount < 0) continue;
    if (raw.lastMessageAt !== null && !isTimestamp(raw.lastMessageAt)) continue;
    seen.add(raw.threadId);
    kept.push({
      threadId: raw.threadId,
      title: clip(raw.title.trim(), BOT_CACHE_LIMITS.maxTitleChars),
      isMain: raw.isMain,
      pinned: raw.pinned,
      archived: raw.archived,
      messageCount: raw.messageCount,
      lastMessageAt: raw.lastMessageAt,
    });
  }
  if (kept.length === 0) return null;
  const resolvedActive =
    typeof activeThreadId === "string" && activeThreadId.length > 0 && activeThreadId.length <= 256 && seen.has(activeThreadId)
      ? activeThreadId
      : undefined;
  return {
    savedAt,
    ...(resolvedActive ? { activeThreadId: resolvedActive } : {}),
    threads: kept,
  };
}

const MAX_SPACES_PER_THREAD = 8;
const CACHE_ID_RE = /^[\w.:@+-]{1,256}$/;

function parseThreadSpaces(value: unknown): Readonly<Record<string, readonly CachedBotThreadSpace[]>> | null {
  const rec = record(value);
  if (!rec) return null;
  const out: Record<string, CachedBotThreadSpace[]> = {};
  for (const [threadId, list] of Object.entries(rec).slice(0, BOT_CACHE_LIMITS.maxThreadsPerBot + 1)) {
    if (!CACHE_ID_RE.test(threadId) || !Array.isArray(list)) return null;
    const spaces: CachedBotThreadSpace[] = [];
    for (const item of list.slice(0, MAX_SPACES_PER_THREAD)) {
      const row = record(item);
      if (!row || typeof row.spaceId !== "string" || !CACHE_ID_RE.test(row.spaceId)
        || typeof row.revision !== "number" || !Number.isSafeInteger(row.revision) || row.revision < 0) return null;
      spaces.push({ spaceId: row.spaceId, revision: row.revision });
    }
    if (spaces.length > 0) out[threadId] = spaces;
  }
  return out;
}

function parseStoredEntry(value: unknown, owner: BotCacheSessionOwner): StoredBotEntry | null {
  const row = record(value);
  if (!row || owner.platformId === null) return null;
  if (!isBotNodeId(row.nodeId) || !isBotId(row.botId)) return null;
  if (typeof row.registrationId !== "string" || row.registrationId.length === 0 || row.registrationId.length > 128) return null;
  if (!isPositiveInt(row.registrationEpoch) || !isPositiveInt(row.grantEpoch)) return null;
  if (typeof row.displayName !== "string" || typeof row.nodeDisplayName !== "string" || typeof row.description !== "string") return null;
  if (row.avatar !== null && typeof row.avatar !== "string") return null;
  if (row.role !== "user" && row.role !== "manager") return null;
  if (!isTimestamp(row.updatedAt)) return null;
  if (!Array.isArray(row.capabilityPacks) || !Array.isArray(row.allowedModels)) return null;

  const expectedScopeKey = botCacheScopeKey({
    platformId: owner.platformId,
    platformOrigin: owner.platformOrigin,
    accountId: owner.accountId,
    loginSessionId: owner.loginSessionId,
    deviceId: owner.deviceId,
    deviceKeyFingerprint: owner.deviceKeyFingerprint,
    registrationId: row.registrationId,
    registrationEpoch: row.registrationEpoch,
    nodeId: row.nodeId,
    botId: row.botId,
    botGrantEpoch: row.grantEpoch,
  });
  if (row.scopeKey !== expectedScopeKey) return null;

  const capabilityPacks = row.capabilityPacks.filter(
    (p): p is BotCapabilityPack => typeof p === "string" && (BOT_CAPABILITY_PACKS as readonly string[]).includes(p),
  );
  const allowedModels = row.allowedModels
    .filter((m): m is string => isBotChatModelId(m))
    .slice(0, 64);

  let history: CachedBotHistory | null = null;
  if (row.history !== null && row.history !== undefined) {
    const h = record(row.history);
    if (!h || !isTimestamp(h.savedAt) || typeof h.partial !== "boolean" || !Array.isArray(h.messages)) {
      return null;
    }
    history = projectMessages(
      h.messages.filter((m): m is { messageId: string; role: string; text: string; createdAt: number; truncated?: boolean } => {
        const rec = record(m);
        return Boolean(rec && typeof rec.messageId === "string" && typeof rec.role === "string" && typeof rec.text === "string" && isTimestamp(rec.createdAt));
      }),
      h.savedAt,
      h.partial,
      "read",
    );
  }

  const pending = record(row.pendingTurn);
  const pendingTurn = pending && typeof pending.requestId === "string" &&
    /^req_[A-Za-z0-9_-]{16}$/.test(pending.requestId) && isTimestamp(pending.createdAt)
    ? { requestId: pending.requestId, createdAt: pending.createdAt }
    : null;

  let threads: CachedBotThreadsState | null = null;
  if (row.threads !== undefined && row.threads !== null) {
    const rawThreadsObj = record(row.threads);
    if (rawThreadsObj && isTimestamp(rawThreadsObj.savedAt) && Array.isArray(rawThreadsObj.threads)) {
      threads = projectThreads(
        rawThreadsObj.threads.filter((item): item is CachedBotThreadSummary => {
          const rec = record(item);
          return Boolean(
            rec &&
              typeof rec.threadId === "string" &&
              typeof rec.title === "string" &&
              typeof rec.isMain === "boolean" &&
              typeof rec.pinned === "boolean" &&
              typeof rec.archived === "boolean" &&
              typeof rec.messageCount === "number" &&
              (rec.lastMessageAt === null || typeof rec.lastMessageAt === "number"),
          );
        }),
        rawThreadsObj.savedAt,
        typeof rawThreadsObj.activeThreadId === "string" ? rawThreadsObj.activeThreadId : undefined,
      );
    }
  }

  // A space record that cannot be read fails closed: drop the space-scoped content it guarded.
  let threadSpaces: Readonly<Record<string, readonly CachedBotThreadSpace[]>> | null = null;
  if (row.threadSpaces !== undefined) {
    threadSpaces = parseThreadSpaces(row.threadSpaces);
    if (!threadSpaces) {
      history = null;
      threads = null;
    }
  }
  const historyThreadId = typeof row.historyThreadId === "string" && CACHE_ID_RE.test(row.historyThreadId) ? row.historyThreadId : undefined;

  return {
    scopeKey: expectedScopeKey,
    registrationId: row.registrationId,
    registrationEpoch: row.registrationEpoch,
    nodeId: row.nodeId,
    nodeDisplayName: clip(row.nodeDisplayName.trim(), BOT_CACHE_LIMITS.maxTitleChars) || row.nodeId,
    botId: row.botId,
    displayName: clip(row.displayName.trim(), BOT_CACHE_LIMITS.maxTitleChars) || row.botId,
    description: clip(row.description.trim(), BOT_CACHE_LIMITS.maxDescriptionChars),
    avatar: row.avatar === null ? null : clip(row.avatar, 256),
    role: row.role,
    grantEpoch: row.grantEpoch,
    capabilityPacks,
    allowedModels,
    updatedAt: row.updatedAt,
    history,
    ...(historyThreadId && history ? { historyThreadId } : {}),
    ...(pendingTurn ? { pendingTurn } : {}),
    ...(threads ? { threads } : {}),
    ...(threadSpaces && Object.keys(threadSpaces).length > 0 ? { threadSpaces } : {}),
  };
}

function fitEntries(
  initial: readonly StoredBotEntry[],
  initialGroups: readonly StoredBotGroup[],
  owner: BotCacheSessionOwner | null,
): { entries: readonly StoredBotEntry[]; groups: readonly StoredBotGroup[]; serialized: string | null } {
  if (!owner || owner.platformId === null) {
    return { entries: EMPTY_STORED, groups: EMPTY_GROUPS, serialized: null };
  }
  const ownerKey = botCacheOwnerKey(owner);
  let entries = initial.slice(0, BOT_CACHE_LIMITS.maxBots);
  let groups = initialGroups.slice(0, BOT_GROUP_MAX_GROUPS_PER_ACCOUNT);
  while (entries.length > 0 || groups.length > 0) {
    const payload: StoredBotCacheRecord = { version: 1, ownerKey, bots: entries, ...(groups.length ? { groups } : {}) };
    const serialized = JSON.stringify(payload);
    if (utf8(serialized).length <= BOT_CACHE_LIMITS.maxRecordBytes) {
      return { entries, groups, serialized };
    }
    // First evict optional thread metadata, preserving main history and directory summaries.
    let oldestThreadsIdx = -1;
    let oldestThreadsSavedAt = Number.POSITIVE_INFINITY;
    for (let i = 0; i < entries.length; i++) {
      const t = entries[i]!.threads;
      if (t && t.savedAt < oldestThreadsSavedAt) {
        oldestThreadsSavedAt = t.savedAt;
        oldestThreadsIdx = i;
      }
    }
    if (oldestThreadsIdx >= 0) {
      entries = entries.map((entry, idx) => {
        if (idx !== oldestThreadsIdx) return entry;
        const { threads: _dropThreads, ...rest } = entry;
        return rest;
      });
      continue;
    }
    // Next evict oldest bot history, preserving directory summaries.
    let oldestHistoryIdx = -1;
    let oldestSavedAt = Number.POSITIVE_INFINITY;
    for (let i = 0; i < entries.length; i++) {
      const h = entries[i]!.history;
      if (h && h.savedAt < oldestSavedAt) {
        oldestSavedAt = h.savedAt;
        oldestHistoryIdx = i;
      }
    }
    let oldestGroupHistoryIdx = -1;
    for (let i = 0; i < groups.length; i++) {
      const history = groups[i]!.history;
      if (history && history.savedAt < oldestSavedAt) {
        oldestSavedAt = history.savedAt;
        oldestGroupHistoryIdx = i;
      }
    }
    if (oldestGroupHistoryIdx >= 0) {
      groups = groups.map((entry, idx) => idx === oldestGroupHistoryIdx ? { ...entry, history: null } : entry);
      continue;
    }
    if (oldestHistoryIdx >= 0) {
      entries = entries.map((entry, idx) => idx === oldestHistoryIdx ? { ...entry, history: null } : entry);
      continue;
    }
    // Still over budget: evict the oldest summary across both kinds.
    const oldestBot = entries.reduce<StoredBotEntry | undefined>((oldest, entry) =>
      !oldest || entry.updatedAt < oldest.updatedAt ? entry : oldest, undefined);
    const oldestGroup = groups.reduce<StoredBotGroup | undefined>((oldest, entry) =>
      !oldest || entry.summary.group.updatedAt < oldest.summary.group.updatedAt ? entry : oldest, undefined);
    if (oldestGroup && (!oldestBot || oldestGroup.summary.group.updatedAt < oldestBot.updatedAt)) {
      groups = groups.filter(entry => entry !== oldestGroup);
    } else {
      entries = entries.filter(entry => entry !== oldestBot);
    }
  }
  return { entries: EMPTY_STORED, groups: EMPTY_GROUPS, serialized: null };
}

export class BotCache {
  readonly requests: PrivateRequests;
  private entries: readonly StoredBotEntry[] = EMPTY_STORED;
  private groups: readonly StoredBotGroup[] = EMPTY_GROUPS;
  private snapshot: BotCacheSnapshot = EMPTY_SNAPSHOT;
  private owner: BotCacheSessionOwner | null = null;
  private registration: BotCacheRegistration | null | undefined;
  private pending: Promise<void> = Promise.resolve();
  private revision = 0;
  private readonly listeners = new Set<() => void>();
  private readonly storage: KeyValueStore;
  private readonly now: () => number;

  constructor(storage: KeyValueStore, now = Date.now) {
    this.requests = new PrivateRequests(storage);
    this.storage = storage;
    this.now = now;
  }

  readonly getSnapshot = (): BotCacheSnapshot => this.snapshot;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Wait for any pending storage commit (useful in deterministic unit tests). */
  flush(): Promise<void> {
    return this.pending;
  }

  async init(session: BotCacheSessionOwner | null): Promise<void> {
    this.owner = session;
    const login = session && botCacheOwnerKey(session);
    if (!login) void this.requests.clear().catch(() => {});
    else void this.requests.retire(row => row.login !== login).catch(() => {});
    this.registration = undefined;
    const rev = ++this.revision;
    if (this.entries.length > 0 || this.groups.length > 0) this.publish(EMPTY_STORED, EMPTY_GROUPS);
    try {
      const raw = await this.storage.get(BOT_CACHE_STORAGE_KEY).catch(() => undefined);
      if (this.revision !== rev || raw === null || raw === undefined) return;
      if (!session || session.platformId === null || raw.length > BOT_CACHE_LIMITS.maxRecordBytes * 2) {
        await this.storage.delete(BOT_CACHE_STORAGE_KEY).catch(() => {});
        return;
      }
      const parsed = record(JSON.parse(raw));
      if (
        !parsed ||
        parsed.version !== 1 ||
        parsed.ownerKey !== botCacheOwnerKey(session) ||
        !Array.isArray(parsed.bots)
      ) {
        // Foreign owner or corrupt record: never hydrate; clear safely.
        await this.storage.delete(BOT_CACHE_STORAGE_KEY).catch(() => {});
        return;
      }
      const loaded: StoredBotEntry[] = [];
      const seenKeys = new Set<string>();
      for (const rawEntry of parsed.bots.slice(0, BOT_CACHE_LIMITS.maxBots)) {
        const entry = parseStoredEntry(rawEntry, session);
        if (!entry) continue;
        const pairKey = `${entry.nodeId}:${entry.botId}`;
        if (seenKeys.has(pairKey)) continue;
        seenKeys.add(pairKey);
        loaded.push(entry);
      }
      const reg = this.registration as BotCacheRegistration | null | undefined;
      const filtered =
        reg === undefined
          ? loaded
          : reg === null
            ? EMPTY_STORED
            : loaded.filter(e => e.registrationId === reg.registrationId && e.registrationEpoch === reg.epoch);
      const loadedGroups: StoredBotGroup[] = [];
      if (Array.isArray(parsed.groups) && reg !== null) {
        for (const rawGroup of parsed.groups.slice(0, BOT_GROUP_MAX_GROUPS_PER_ACCOUNT)) {
          const entry = parseCachedGroup(rawGroup, session.accountId, BOT_CACHE_LIMITS);
          if (!entry || (reg && (entry.registrationId !== reg.registrationId || entry.registrationEpoch !== reg.epoch))) continue;
          const key = `${entry.summary.group.nodeId}:${entry.summary.group.groupId}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          loadedGroups.push(entry);
        }
      }
      const fitted = fitEntries(filtered, loadedGroups, session);
      if (fitted.serialized !== raw) {
        this.commit(fitted.entries, fitted.groups);
        await this.pending;
      } else {
        this.publish(fitted.entries, fitted.groups);
      }
    } catch {
      /* Unreadable optional cache must not block startup. */
    }
  }

  setSession(session: BotCacheSessionOwner | null): void {
    if (
      session === this.owner ||
      (session !== null && this.owner !== null && botCacheOwnerKey(session) === botCacheOwnerKey(this.owner))
    ) {
      return;
    }
    if (this.owner || !session) void this.requests.clear().catch(() => {});
    this.owner = session;
    this.registration = undefined;
    this.commit(EMPTY_STORED, EMPTY_GROUPS);
  }

  /** Durably delete all cached Bot data on logout or account switch. */
  async retireLogin(): Promise<void> {
    this.owner = null;
    this.registration = null;
    ++this.revision;
    const job = this.pending.then(() => this.storage.delete(BOT_CACHE_STORAGE_KEY));
    this.pending = job.catch(() => {});
    if (this.entries.length > 0 || this.groups.length > 0) this.publish(EMPTY_STORED, EMPTY_GROUPS);
    await Promise.all([job, this.requests.clear()]);
  }

  /**
   * Reconcile cached entries against the verified phone registration.
   * Any entry from a different `registrationId` or `registrationEpoch` is immediately evicted.
   */
  confirmRegistration(registration: BotCacheRegistration | null): void {
    void this.requests.retire(row => !registration || row.registrationId !== registration.registrationId
      || row.registrationEpoch !== registration.epoch).catch(() => {});
    this.registration = registration;
    const filtered =
      registration === null
        ? EMPTY_STORED
        : this.entries.filter(
            e => e.registrationId === registration.registrationId && e.registrationEpoch === registration.epoch,
          );
    const groups = registration === null ? EMPTY_GROUPS : this.groups.filter(entry =>
      entry.registrationId === registration.registrationId && entry.registrationEpoch === registration.epoch);
    if (filtered.length !== this.entries.length || groups.length !== this.groups.length) {
      this.commit(filtered, groups);
    }
  }

  /**
   * Reconcile cached Bot directory against a verified `GET /api/v1/app/bots` response.
   * Removes any Bot no longer present in the directory OR whose `grantEpoch` changed,
   * and updates summaries for authorized Bots.
   */
  reconcileDirectory(items: readonly AppBotDirectoryItem[]): void {
    const owner = this.owner;
    const reg = this.registration;
    if (!owner || owner.platformId === null || !reg) return;
    void this.requests.retire(row => !items.some(item => item.nodeId === row.nodeId && item.bot.botId === row.botId
      && item.grantEpoch === row.grant)).catch(() => {});
    const now = this.now();
    const existingByPair = new Map(this.entries.map(e => [`${e.nodeId}:${e.botId}`, e] as const));
    const next: StoredBotEntry[] = [];
    for (const item of items.slice(0, BOT_CACHE_LIMITS.maxBots)) {
      const scopeKey = botCacheScopeKey({
        platformId: owner.platformId,
        platformOrigin: owner.platformOrigin,
        accountId: owner.accountId,
        loginSessionId: owner.loginSessionId,
        deviceId: owner.deviceId,
        deviceKeyFingerprint: owner.deviceKeyFingerprint,
        registrationId: reg.registrationId,
        registrationEpoch: reg.epoch,
        nodeId: item.nodeId,
        botId: item.bot.botId,
        botGrantEpoch: item.grantEpoch,
      });
      const prev = existingByPair.get(`${item.nodeId}:${item.bot.botId}`);
      // Preserve cached history ONLY when the exact full scopeKey (including grantEpoch & registrationEpoch) matches!
      const history = prev && prev.scopeKey === scopeKey ? prev.history : null;
      next.push({
        scopeKey,
        registrationId: reg.registrationId,
        registrationEpoch: reg.epoch,
        nodeId: item.nodeId,
        nodeDisplayName: clip(item.nodeDisplayName.trim(), BOT_CACHE_LIMITS.maxTitleChars) || item.nodeId,
        botId: item.bot.botId,
        displayName: clip(item.bot.displayName.trim(), BOT_CACHE_LIMITS.maxTitleChars) || item.bot.botId,
        description: clip(item.bot.description.trim(), BOT_CACHE_LIMITS.maxDescriptionChars),
        avatar: item.bot.avatar === null ? null : clip(item.bot.avatar, 256),
        role: item.role,
        grantEpoch: item.grantEpoch,
        capabilityPacks: [...item.bot.capabilityPacks],
        allowedModels: item.bot.allowedModels.filter(isBotChatModelId),
        updatedAt: now,
        history,
        ...(prev?.scopeKey === scopeKey && prev.historyThreadId && history ? { historyThreadId: prev.historyThreadId } : {}),
        ...(prev?.scopeKey === scopeKey && prev.pendingTurn ? { pendingTurn: prev.pendingTurn } : {}),
        ...(prev?.scopeKey === scopeKey && prev.threadSpaces ? { threadSpaces: prev.threadSpaces } : {}),
      });
    }
    const groups = this.groups.filter(entry => sameGroupGrants(entry.memberGrants, groupMemberGrants(entry.summary, items)));
    this.commit(next, groups);
  }

  getGroups(): readonly CachedBotGroup[] {
    return this.registration ? this.groups : EMPTY_GROUPS;
  }

  reconcileGroupGrants(directory: readonly AppBotDirectoryItem[]): void {
    const groups = this.groups.filter(entry => sameGroupGrants(entry.memberGrants, groupMemberGrants(entry.summary, directory)));
    if (groups.length !== this.groups.length) this.commit(this.entries, groups);
  }

  recordGroup(summary: BotGroupSummary, directory: readonly AppBotDirectoryItem[], history?: {
    readonly items: readonly BotGroupMessage[]; readonly partial: boolean;
  }): void {
    const reg = this.registration;
    const { nodeId, groupId, ownerAccountId, status } = summary.group;
    const memberGrants = groupMemberGrants(summary, directory);
    if (!reg || this.owner?.accountId !== ownerAccountId || status !== "active" || summary.group.visibilityMode !== "single_account" || !memberGrants) return;
    const previous = this.groups.find(entry => entry.summary.group.nodeId === nodeId && entry.summary.group.groupId === groupId);
    const next: StoredBotGroup = {
      summary: groupSummaryForCache(summary), registrationId: reg.registrationId, registrationEpoch: reg.epoch, memberGrants,
      history: history ? groupHistoryForCache(history.items, this.now(), history.partial, BOT_CACHE_LIMITS)
        : previous && summary.latestMessage && previous.summary.group.revision === summary.group.revision
          && sameGroupGrants(previous.memberGrants, memberGrants) ? previous.history : null,
    };
    this.commit(this.entries, [next, ...this.groups.filter(entry => entry !== previous)]);
  }

  reconcileNodeGroups(nodeId: string, groupIds: ReadonlySet<string>): void {
    const groups = this.groups.filter(entry => entry.summary.group.nodeId !== nodeId || groupIds.has(entry.summary.group.groupId));
    if (groups.length !== this.groups.length) this.commit(this.entries, groups);
  }

  retireGroup(nodeId: string, groupId: string): void {
    const groups = this.groups.filter(entry => entry.summary.group.nodeId !== nodeId || entry.summary.group.groupId !== groupId);
    if (groups.length !== this.groups.length) this.commit(this.entries, groups);
  }

  /** Persist plain-text conversation history for one exact Bot scope tuple. */
  recordHistory(
    scope: BotCacheScopeTuple,
    items: readonly BotHistoryItem[],
    partial: boolean,
    summaryFallback?: {
      readonly nodeDisplayName?: string;
      readonly displayName?: string;
      readonly description?: string;
      readonly avatar?: string | null;
      readonly role?: BotGrantRole;
      readonly capabilityPacks?: readonly BotCapabilityPack[];
      readonly allowedModels?: readonly string[];
    },
    threadId?: string,
  ): void {
    const owner = this.owner;
    const reg = this.registration;
    if (!owner || owner.platformId === null || !reg) return;
    if (
      scope.platformId !== owner.platformId ||
      scope.platformOrigin !== owner.platformOrigin ||
      scope.accountId !== owner.accountId ||
      scope.loginSessionId !== owner.loginSessionId ||
      scope.deviceId !== owner.deviceId ||
      scope.deviceKeyFingerprint !== owner.deviceKeyFingerprint ||
      scope.registrationId !== reg.registrationId ||
      scope.registrationEpoch !== reg.epoch
    ) {
      return;
    }
    const expectedKey = botCacheScopeKey(scope);
    const now = this.now();
    const history = projectMessages(items, now, partial, "write");
    const idx = this.entries.findIndex(e => e.nodeId === scope.nodeId && e.botId === scope.botId);
    const existing = idx >= 0 ? this.entries[idx]! : null;
    const historyThread = threadId && CACHE_ID_RE.test(threadId) ? { historyThreadId: threadId } : {};
    const entry: StoredBotEntry =
      existing && existing.scopeKey === expectedKey
        ? { ...existing, updatedAt: now, history, ...historyThread }
        : {
            scopeKey: expectedKey,
            registrationId: scope.registrationId,
            registrationEpoch: scope.registrationEpoch,
            nodeId: scope.nodeId,
            nodeDisplayName: clip(summaryFallback?.nodeDisplayName?.trim() || existing?.nodeDisplayName || scope.nodeId, BOT_CACHE_LIMITS.maxTitleChars),
            botId: scope.botId,
            displayName: clip(summaryFallback?.displayName?.trim() || existing?.displayName || scope.botId, BOT_CACHE_LIMITS.maxTitleChars),
            description: clip(summaryFallback?.description?.trim() || existing?.description || "", BOT_CACHE_LIMITS.maxDescriptionChars),
            avatar: summaryFallback?.avatar ?? existing?.avatar ?? null,
            role: summaryFallback?.role ?? existing?.role ?? "user",
            grantEpoch: scope.botGrantEpoch,
            capabilityPacks: summaryFallback?.capabilityPacks ? [...summaryFallback.capabilityPacks] : existing?.capabilityPacks ?? ["core"],
            allowedModels: summaryFallback?.allowedModels?.filter(isBotChatModelId) ?? existing?.allowedModels ?? [],
            updatedAt: now,
            history,
            ...historyThread,
          };
    const next = idx >= 0
      ? this.entries.map((row, i) => (i === idx ? entry : row))
      : [entry, ...this.entries];
    this.commit(next);
  }

  /**
   * Read offline plain-text history ONLY when the caller proves the exact full isolation tuple
   * (platformId, platformOrigin, accountId, loginSessionId, deviceId, deviceKeyFingerprint,
   * registrationId, registrationEpoch, nodeId, botId, botGrantEpoch).
   */
  getHistory(scope: BotCacheScopeTuple): CachedBotHistory | null {
    const key = botCacheScopeKey(scope);
    const found = this.entries.find(e => e.scopeKey === key);
    return found?.history ? visibleHistory(found.history) : null;
  }

  /** Read offline history for `(nodeId, botId)` under the active owner + confirmed registration + optional grantEpoch. */
  getActiveHistory(nodeId: string, botId: string, expectedGrantEpoch?: number): CachedBotHistory | null {
    const owner = this.owner;
    const reg = this.registration;
    if (!owner || owner.platformId === null) return null;
    const entry = this.entries.find(e => e.nodeId === nodeId && e.botId === botId);
    if (!entry || !entry.history) return null;
    if (reg !== undefined && (reg === null || entry.registrationId !== reg.registrationId || entry.registrationEpoch !== reg.epoch)) {
      return null;
    }
    if (expectedGrantEpoch !== undefined && entry.grantEpoch !== expectedGrantEpoch) {
      return null;
    }
    const expectedKey = botCacheScopeKey({
      platformId: owner.platformId,
      platformOrigin: owner.platformOrigin,
      accountId: owner.accountId,
      loginSessionId: owner.loginSessionId,
      deviceId: owner.deviceId,
      deviceKeyFingerprint: owner.deviceKeyFingerprint,
      registrationId: entry.registrationId,
      registrationEpoch: entry.registrationEpoch,
      nodeId: entry.nodeId,
      botId: entry.botId,
      botGrantEpoch: entry.grantEpoch,
    });
    if (entry.scopeKey !== expectedKey) return null;
    return visibleHistory(entry.history);
  }

  getPendingTurn(scope: BotCacheScopeTuple): CachedBotPendingTurn | null {
    return this.entries.find(e => e.scopeKey === botCacheScopeKey(scope))?.pendingTurn ?? null;
  }

  recordPendingTurn(scope: BotCacheScopeTuple, turn: CachedBotPendingTurn): void {
    const key = botCacheScopeKey(scope);
    if (!this.entries.some(e => e.scopeKey === key)) return;
    this.commit(this.entries.map(e => e.scopeKey === key ? { ...e, pendingTurn: turn } : e));
  }

  clearPendingTurn(scope: BotCacheScopeTuple, requestId: string): void {
    const key = botCacheScopeKey(scope);
    const entry = this.entries.find(e => e.scopeKey === key);
    if (entry?.pendingTurn?.requestId !== requestId) return;
    const { pendingTurn: _pending, ...rest } = entry;
    this.commit(this.entries.map(e => e === entry ? rest : e));
  }

  /** Store bounded thread summaries for offline inspection under the exact 11-tuple isolation scope. */
  recordThreads(
    scope: BotCacheScopeTuple,
    threads: readonly BotThreadSummary[],
    activeThreadId?: string,
  ): void {
    const key = botCacheScopeKey(scope);
    const entry = this.entries.find(e => e.scopeKey === key);
    if (!entry) return;
    const projected = projectThreads(threads, this.now(), activeThreadId);
    const nextEntry: StoredBotEntry = projected
      ? { ...entry, threads: projected }
      : (() => {
          const { threads: _drop, ...rest } = entry;
          return rest;
        })();
    this.commit(this.entries.map(e => (e === entry ? nextEntry : e)));
  }

  /** Read bounded thread summaries for `(nodeId, botId)` under the active owner + confirmed registration + optional grantEpoch. */
  getActiveThreads(nodeId: string, botId: string, expectedGrantEpoch?: number): CachedBotThreadsState | null {
    const owner = this.owner;
    const reg = this.registration;
    if (!owner || owner.platformId === null) return null;
    const entry = this.entries.find(e => e.nodeId === nodeId && e.botId === botId);
    if (!entry || !entry.threads) return null;
    if (reg !== undefined && (reg === null || entry.registrationId !== reg.registrationId || entry.registrationEpoch !== reg.epoch)) {
      return null;
    }
    if (expectedGrantEpoch !== undefined && entry.grantEpoch !== expectedGrantEpoch) {
      return null;
    }
    const expectedKey = botCacheScopeKey({
      platformId: owner.platformId,
      platformOrigin: owner.platformOrigin,
      accountId: owner.accountId,
      loginSessionId: owner.loginSessionId,
      deviceId: owner.deviceId,
      deviceKeyFingerprint: owner.deviceKeyFingerprint,
      registrationId: entry.registrationId,
      registrationEpoch: entry.registrationEpoch,
      nodeId: entry.nodeId,
      botId: entry.botId,
      botGrantEpoch: entry.grantEpoch,
    });
    if (entry.scopeKey !== expectedKey) return null;
    return entry.threads;
  }

  /**
   * P7: remember that a cached topic holds content of `spaceId` (primary or temporary route reported by the node).
   * Only for the exact scope tuple of an existing entry.
   */
  recordThreadSpace(scope: BotCacheScopeTuple, threadId: string, spaceId: string, revision: number): void {
    if (!CACHE_ID_RE.test(threadId) || !CACHE_ID_RE.test(spaceId) || !Number.isSafeInteger(revision) || revision < 0) return;
    const key = botCacheScopeKey(scope);
    const entry = this.entries.find(e => e.scopeKey === key);
    if (!entry) return;
    const current = entry.threadSpaces?.[threadId] ?? [];
    const prior = current.find(item => item.spaceId === spaceId);
    if (prior && prior.revision === revision) return;
    const list = [{ spaceId, revision: Math.max(revision, prior?.revision ?? 0) }, ...current.filter(item => item.spaceId !== spaceId)]
      .slice(0, MAX_SPACES_PER_THREAD);
    const all = { ...(entry.threadSpaces ?? {}), [threadId]: list };
    const keys = Object.keys(all);
    for (const extra of keys.slice(0, Math.max(0, keys.length - (BOT_CACHE_LIMITS.maxThreadsPerBot + 1)))) delete all[extra];
    this.commit(this.entries.map(e => (e === entry ? { ...entry, threadSpaces: all } : e)));
  }

  /** P7: per-topic space records of one Bot (empty when none). */
  getThreadSpaces(nodeId: string, botId: string): Readonly<Record<string, readonly CachedBotThreadSpace[]>> {
    return this.entries.find(e => e.nodeId === nodeId && e.botId === botId)?.threadSpaces ?? {};
  }

  /**
   * P7: retire the cached content of the given topics (history of that topic, its title in the topic list and its
   * space records), e.g. after `permission/denied` on the topic or when one of its spaces was revoked.
   */
  retireThreads(nodeId: string, botId: string, threadIds: readonly string[]): void {
    if (threadIds.length === 0) return;
    const retired = new Set(threadIds);
    void this.requests.retire(row => row.nodeId === nodeId && row.botId === botId && retired.has(row.threadId)).catch(() => {});
    const entry = this.entries.find(e => e.nodeId === nodeId && e.botId === botId);
    if (!entry) return;
    const mainId = entry.historyThreadId ?? entry.threads?.threads.find(thread => thread.isMain)?.threadId;
    const dropHistory = entry.history !== null && (mainId === undefined || retired.has(mainId));
    const threadSpaces = Object.fromEntries(Object.entries(entry.threadSpaces ?? {}).filter(([id]) => !retired.has(id)));
    const keptThreads = entry.threads?.threads.filter(thread => !retired.has(thread.threadId)) ?? [];
    const { threads: _threads, threadSpaces: _spaces, historyThreadId: _main, pendingTurn: _pending, ...rest } = entry;
    const next: StoredBotEntry = {
      ...rest,
      history: dropHistory ? null : entry.history,
      ...(!dropHistory && entry.historyThreadId ? { historyThreadId: entry.historyThreadId } : {}),
      ...(!dropHistory && entry.pendingTurn ? { pendingTurn: entry.pendingTurn } : {}),
      ...(entry.threads && keptThreads.length > 0 ? {
        threads: {
          savedAt: entry.threads.savedAt,
          ...(entry.threads.activeThreadId && !retired.has(entry.threads.activeThreadId) ? { activeThreadId: entry.threads.activeThreadId } : {}),
          threads: keptThreads,
        },
      } : {}),
      ...(Object.keys(threadSpaces).length > 0 ? { threadSpaces } : {}),
    };
    const changed = dropHistory || keptThreads.length !== (entry.threads?.threads.length ?? 0)
      || Object.keys(threadSpaces).length !== Object.keys(entry.threadSpaces ?? {}).length;
    if (changed) this.commit(this.entries.map(e => (e === entry ? next : e)));
  }

  /**
   * P7: reconcile the space records with a live space list. A topic whose recorded space disappeared or changed its
   * policy revision is retired; unknown revisions (`0`) adopt the listed revision. Returns the retired topic IDs.
   */
  reconcileThreadSpaces(nodeId: string, botId: string, items: readonly { readonly spaceId: string; readonly revision: number }[]): readonly string[] {
    const entry = this.entries.find(e => e.nodeId === nodeId && e.botId === botId);
    if (!entry?.threadSpaces) return [];
    const revisions = new Map(items.map(item => [item.spaceId, item.revision]));
    const retired: string[] = [];
    const adopted: Record<string, CachedBotThreadSpace[]> = {};
    let adoptedAny = false;
    for (const [threadId, list] of Object.entries(entry.threadSpaces)) {
      if (list.some(item => !revisions.has(item.spaceId) || (item.revision !== 0 && item.revision !== revisions.get(item.spaceId)))) {
        retired.push(threadId);
        continue;
      }
      adopted[threadId] = list.map(item => {
        if (item.revision !== 0) return item;
        adoptedAny = true;
        return { spaceId: item.spaceId, revision: revisions.get(item.spaceId)! };
      });
    }
    if (retired.length > 0) {
      this.retireThreads(nodeId, botId, retired);
    } else if (adoptedAny) {
      this.commit(this.entries.map(e => (e === entry ? { ...entry, threadSpaces: adopted } : e)));
    }
    return retired;
  }

  /** Immediately retire one Bot's cached summary & history (e.g. on `bot/access/revoked` or `permission/denied`). */
  retireBot(nodeId: string, botId: string, retireGroups = true): void {
    void this.requests.retire(row => row.nodeId === nodeId && row.botId === botId).catch(() => {});
    const filtered = this.entries.filter(e => !(e.nodeId === nodeId && e.botId === botId));
    const groups = retireGroups
      ? this.groups.filter(entry => entry.summary.group.nodeId !== nodeId || !entry.memberGrants.some(([id]) => id === botId))
      : this.groups;
    if (filtered.length !== this.entries.length || groups.length !== this.groups.length) {
      this.commit(filtered, groups);
    }
  }

  private publish(entries: readonly StoredBotEntry[], groups: readonly StoredBotGroup[]): void {
    this.entries = entries;
    this.groups = groups;
    this.snapshot = {
      bots: entries.map(({ scopeKey: _k, registrationId: _r, registrationEpoch: _e, history, pendingTurn: _p, threads: _t,
        threadSpaces: _s, historyThreadId: _h, ...summary }) => ({
        ...summary,
        ...projectLatestMessagePreview(history?.messages),
      })),
    };
    for (const listener of this.listeners) {
      try { listener(); } catch { /* UI observer */ }
    }
  }

  private commit(initial: readonly StoredBotEntry[], initialGroups = this.groups): void {
    const { entries, groups, serialized } = fitEntries(initial, initialGroups, this.owner);
    const rev = ++this.revision;
    this.pending = this.pending
      .then(async () => {
        if (this.revision !== rev) return;
        if (serialized === null) await this.storage.delete(BOT_CACHE_STORAGE_KEY);
        else await this.storage.set(BOT_CACHE_STORAGE_KEY, serialized);
      })
      .catch(async () => {
        await this.storage.delete(BOT_CACHE_STORAGE_KEY).catch(() => {});
      });
    this.publish(entries, groups);
  }
}

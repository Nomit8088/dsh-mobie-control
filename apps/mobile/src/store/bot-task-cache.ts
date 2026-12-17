import { BIND_CONFLICT, cachedCommand, cachedTask } from "./bot-tasks.ts";
/**
 * Keystore-encrypted offline read-only task snapshot & local ordinary draft cache (P4-C).
 *
 * Security & isolation invariants:
 *  - Persisted under a dedicated Keystore record (`dsh-mobile.bot.task-snapshots.v1`),
 *    strictly separate from `BotCache`'s 96 KiB chat history record.
 *  - Every cached scope is strictly keyed by the full 13-tuple:
 *    `platformId × platformOrigin × accountId × loginSessionId × deviceId × deviceKeyFingerprint
 *     × registrationId × registrationEpoch × nodeId × botId × botGrantEpoch × spaceId × threadId`.
 *  - Validates every persisted task, command, pending hint, and file ref via `@dsh-mobile/protocol`
 *    parsers on load; drops corrupted, tampered, wrong-owner, or wrong-registration records fail-closed.
 *  - NEVER stores credentials, leases, tokens, or sensitive approval bodies (`commandText`, `diffText`).
 *  - Local drafts are strictly phone-local ordinary supplementary drafts — NEVER node-queued or auto-sent.
 *  - Immediately wiped on logout (`retireLogin`), account switch (`setSession`), registration epoch change
 *    (`confirmRegistration`), bot revocation (`retireBot`), host revocation (`retireHost`), or task eviction (`evictTask`).
 *  - Zero React Native imports so `node --test` exercises every path directly.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  isBotId,
  isBotNodeId,
  parseBotTaskGetResponse,
  parseBotTaskView,
  utf8,
  type BotTaskCommandView,
  type BotTaskFileRefView,
  type BotTaskPendingHintView,
  type BotTaskView,
} from "@dsh-mobile/protocol";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { BotCacheRegistration, BotCacheSessionOwner } from "./bot-cache.ts";

export const BOT_TASK_CACHE_STORAGE_KEY = "dsh-mobile.bot.task-snapshots.v1";

export const BOT_TASK_CACHE_LIMITS = {
  maxRecordBytes: 96 * 1024,
  maxScopes: 16,
  maxTasksPerScope: 30,
  maxCommandsPerTask: 10,
  maxDraftsPerScope: 10,
  maxDraftChars: 4_000,
} as const;

export interface BotTaskCacheScope {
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
  readonly spaceId: string;
  readonly threadId: string;
}

export type BotTaskLocalDraftStatus = "local_draft" | "reverify_required" | "stale_target";

export interface BotTaskLocalDraft {
  readonly taskId: string;
  readonly hostId: string;
  readonly sessionId?: string;
  readonly expectedRevision: number;
  readonly contextId: string;
  readonly contextDigest: string;
  readonly text: string;
  readonly savedAt: number;
  readonly verifiedAt?: number;
  readonly status: BotTaskLocalDraftStatus;
  readonly statusDetail?: string;
}

export interface CachedBotTaskDetailSnapshot {
  readonly task: BotTaskView;
  readonly commands: readonly BotTaskCommandView[];
  readonly pendingHints: readonly BotTaskPendingHintView[];
  readonly files: readonly BotTaskFileRefView[];
  readonly syncedAt: number;
}

export interface CachedBotTaskScopeSnapshot {
  readonly syncedAt: number;
  readonly items: readonly BotTaskView[];
  readonly details: Readonly<Record<string, CachedBotTaskDetailSnapshot>>;
  readonly drafts: Readonly<Record<string, BotTaskLocalDraft>>;
}

export interface LatestBotTaskScopeSnapshot extends CachedBotTaskScopeSnapshot {
  readonly spaceId: string;
  readonly threadId: string;
  readonly botGrantEpoch: number;
}

interface StoredBotTaskScopeEntry {
  readonly scopeKey: string;
  readonly registrationId: string;
  readonly registrationEpoch: number;
  readonly nodeId: string;
  readonly botId: string;
  readonly botGrantEpoch: number;
  readonly spaceId: string;
  readonly threadId: string;
  readonly syncedAt: number;
  readonly updatedAt: number;
  readonly items: readonly BotTaskView[];
  readonly details: Readonly<Record<string, CachedBotTaskDetailSnapshot>>;
  readonly drafts: Readonly<Record<string, BotTaskLocalDraft>>;
}

interface StoredBotTaskCacheRecord {
  readonly version: 1;
  readonly ownerKey: string;
  readonly scopes: readonly StoredBotTaskScopeEntry[];
}

const EMPTY_SCOPES: readonly StoredBotTaskScopeEntry[] = [];
const DRAFT_STATUSES: readonly BotTaskLocalDraftStatus[] = ["local_draft", "reverify_required", "stale_target"];
const TASK_ID_RE = /^[\w.:@+-]{1,256}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const RECORD_KEYS = ["version", "ownerKey", "scopes"] as const;
const SCOPE_ENTRY_KEYS = [
  "scopeKey",
  "registrationId",
  "registrationEpoch",
  "nodeId",
  "botId",
  "botGrantEpoch",
  "spaceId",
  "threadId",
  "syncedAt",
  "updatedAt",
  "items",
  "details",
  "drafts",
] as const;
const DRAFT_KEYS = [
  "taskId",
  "hostId",
  "sessionId",
  "expectedRevision",
  "contextId",
  "contextDigest",
  "text",
  "savedAt",
  "verifiedAt",
  "status",
  "statusDetail",
] as const;

/** Deterministic SHA-256 owner key binding the 6 login-session identity fields. */
export function botTaskCacheOwnerKey(owner: BotCacheSessionOwner): string {
  return bytesToHex(
    sha256(
      utf8(
        JSON.stringify([
          "cetus-bot-task-cache-owner/v1",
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

/** Deterministic SHA-256 scope key binding every dimension of the 13-tuple task isolation scope. */
export function botTaskCacheScopeKey(scope: BotTaskCacheScope): string {
  return bytesToHex(
    sha256(
      utf8(
        JSON.stringify([
          "cetus-bot-task-cache-scope/v1",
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
          scope.spaceId,
          scope.threadId,
        ]),
      ),
    ),
  );
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null ? (value as Record<string, unknown>) : null;
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every(key => allowed.includes(key));
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Keys that would alias `Object.prototype` members when used as plain-object map keys. */
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isTaskId(value: unknown): value is string {
  return typeof value === "string" && TASK_ID_RE.test(value) && !RESERVED_KEYS.has(value);
}

function isNonGroupThreadId(value: unknown): value is string {
  return isTaskId(value) && !value.startsWith("group:");
}

function isValidScope(scope: BotTaskCacheScope): boolean {
  return (
    typeof scope.platformId === "string"
    && scope.platformId.length > 0
    && typeof scope.platformOrigin === "string"
    && scope.platformOrigin.length > 0
    && typeof scope.accountId === "string"
    && scope.accountId.length > 0
    && typeof scope.loginSessionId === "string"
    && scope.loginSessionId.length > 0
    && typeof scope.deviceId === "string"
    && scope.deviceId.length > 0
    && typeof scope.deviceKeyFingerprint === "string"
    && scope.deviceKeyFingerprint.length > 0
    && typeof scope.registrationId === "string"
    && scope.registrationId.length > 0
    && scope.registrationId.length <= 128
    && isPositiveInt(scope.registrationEpoch)
    && isBotNodeId(scope.nodeId)
    && isBotId(scope.botId)
    && isPositiveInt(scope.botGrantEpoch)
    && isTaskId(scope.spaceId)
    && isNonGroupThreadId(scope.threadId)
  );
}

function parseLocalDraft(value: unknown): BotTaskLocalDraft | null {
  const row = asPlainObject(value);
  if (!row || !hasOnlyKeys(row, DRAFT_KEYS)) return null;
  if (
    !isTaskId(row.taskId)
    || !isTaskId(row.hostId)
    || (row.sessionId !== undefined && !isTaskId(row.sessionId))
    || !isPositiveInt(row.expectedRevision)
    || !isTaskId(row.contextId)
    || typeof row.contextDigest !== "string"
    || !SHA256_HEX_RE.test(row.contextDigest)
    || typeof row.text !== "string"
    || row.text.trim().length === 0
    || row.text.length > BOT_TASK_CACHE_LIMITS.maxDraftChars
    || !isTimestamp(row.savedAt)
    || (row.verifiedAt !== undefined && !isTimestamp(row.verifiedAt))
    || typeof row.status !== "string"
    || !(DRAFT_STATUSES as readonly string[]).includes(row.status)
    || (row.statusDetail !== undefined && (typeof row.statusDetail !== "string" || row.statusDetail.length > 256))
  ) {
    return null;
  }
  return {
    taskId: row.taskId,
    hostId: row.hostId,
    ...(row.sessionId !== undefined ? { sessionId: row.sessionId } : {}),
    expectedRevision: row.expectedRevision,
    contextId: row.contextId,
    contextDigest: row.contextDigest,
    text: row.text,
    savedAt: row.savedAt,
    ...(row.verifiedAt !== undefined ? { verifiedAt: row.verifiedAt } : {}),
    status: row.status as BotTaskLocalDraftStatus,
    ...(row.statusDetail !== undefined ? { statusDetail: row.statusDetail } : {}),
  };
}

function boundCommands(
  task: BotTaskView,
  commands: readonly BotTaskCommandView[],
): readonly BotTaskCommandView[] {
  const limit = BOT_TASK_CACHE_LIMITS.maxCommandsPerTask;
  if (commands.length <= limit) return commands;
  const tail = commands.slice(-limit);
  if (task.latestCommand && !tail.some(cmd => cmd.commandId === task.latestCommand!.commandId)) {
    return [...tail.slice(1), task.latestCommand];
  }
  return tail;
}

// A later list or detail refresh must not replace a local conflict with a stale refusal.
function keepConflict(previous: BotTaskView | undefined, next: BotTaskView): BotTaskView {
  return previous?.summary === BIND_CONFLICT && previous.latestCommand?.kind === "bind"
    && previous.latestCommand.commandId === next.latestCommand?.commandId
    && previous.latestCommand.requestId === next.latestCommand.requestId ? previous : next;
}

function sanitizeDetailSnapshot(
  raw: unknown,
  spaceId: string,
  threadId: string,
): CachedBotTaskDetailSnapshot | null {
  const parsed = parseBotTaskGetResponse(raw);
  if (!parsed) return null;
  if (parsed.task.spaceId !== spaceId || parsed.task.originThreadId !== threadId) return null;
  return {
    task: cachedTask(parsed.task),
    commands: boundCommands(parsed.task, parsed.commands).map(cachedCommand),
    pendingHints: parsed.pendingHints,
    files: parsed.files,
    syncedAt: parsed.syncedAt,
  };
}

function boundDraftsRecord(
  drafts: Readonly<Record<string, BotTaskLocalDraft>>,
): Record<string, BotTaskLocalDraft> {
  const entries = Object.entries(drafts)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, BOT_TASK_CACHE_LIMITS.maxDraftsPerScope);
  return Object.fromEntries(entries);
}

function parseStoredScopeEntry(value: unknown, owner: BotCacheSessionOwner): StoredBotTaskScopeEntry | null {
  const row = asPlainObject(value);
  if (!row || !hasOnlyKeys(row, SCOPE_ENTRY_KEYS) || owner.platformId === null) return null;
  if (
    typeof row.scopeKey !== "string"
    || typeof row.registrationId !== "string"
    || row.registrationId.length === 0
    || row.registrationId.length > 128
    || !isPositiveInt(row.registrationEpoch)
    || !isBotNodeId(row.nodeId)
    || !isBotId(row.botId)
    || !isPositiveInt(row.botGrantEpoch)
    || !isTaskId(row.spaceId)
    || !isNonGroupThreadId(row.threadId)
    || !isTimestamp(row.syncedAt)
    || !isTimestamp(row.updatedAt)
    || !Array.isArray(row.items)
  ) {
    return null;
  }

  const expectedScopeKey = botTaskCacheScopeKey({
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
    botGrantEpoch: row.botGrantEpoch,
    spaceId: row.spaceId,
    threadId: row.threadId,
  });
  if (row.scopeKey !== expectedScopeKey) return null;

  // Fail closed on any malformed/tampered task item in the scope.
  if (row.items.length > BOT_TASK_CACHE_LIMITS.maxTasksPerScope) return null;
  const items: BotTaskView[] = [];
  const seenItemIds = new Set<string>();
  for (const rawItem of row.items) {
    const parsedItem = parseBotTaskView(rawItem);
    if (
      !parsedItem
      || parsedItem.spaceId !== row.spaceId
      || parsedItem.originThreadId !== row.threadId
      || RESERVED_KEYS.has(parsedItem.taskId)
      || seenItemIds.has(parsedItem.taskId)
    ) {
      return null;
    }
    seenItemIds.add(parsedItem.taskId);
    items.push(cachedTask(parsedItem));
  }

  const rawDetails = asPlainObject(row.details);
  if (!rawDetails) return null;
  const details: Record<string, CachedBotTaskDetailSnapshot> = {};
  for (const [key, rawDetail] of Object.entries(rawDetails)) {
    const detail = sanitizeDetailSnapshot(rawDetail, row.spaceId, row.threadId);
    if (!detail || detail.task.taskId !== key || RESERVED_KEYS.has(key)) return null;
    details[key] = detail;
  }

  const rawDrafts = asPlainObject(row.drafts);
  if (!rawDrafts) return null;
  const parsedDrafts: Record<string, BotTaskLocalDraft> = {};
  const draftEntries = Object.entries(rawDrafts);
  if (draftEntries.length > BOT_TASK_CACHE_LIMITS.maxDraftsPerScope) return null;
  for (const [key, rawDraft] of draftEntries) {
    const draft = parseLocalDraft(rawDraft);
    if (!draft || draft.taskId !== key) return null;
    parsedDrafts[key] = draft;
  }

  return {
    scopeKey: expectedScopeKey,
    registrationId: row.registrationId,
    registrationEpoch: row.registrationEpoch,
    nodeId: row.nodeId,
    botId: row.botId,
    botGrantEpoch: row.botGrantEpoch,
    spaceId: row.spaceId,
    threadId: row.threadId,
    syncedAt: row.syncedAt,
    updatedAt: row.updatedAt,
    items,
    details,
    drafts: parsedDrafts,
  };
}

function isScopeEmpty(scope: StoredBotTaskScopeEntry): boolean {
  return (
    scope.items.length === 0
    && Object.keys(scope.details).length === 0
    && Object.keys(scope.drafts).length === 0
  );
}

function fitScopes(
  initial: readonly StoredBotTaskScopeEntry[],
  owner: BotCacheSessionOwner | null,
): { scopes: readonly StoredBotTaskScopeEntry[]; serialized: string | null } {
  if (!owner || owner.platformId === null) {
    return { scopes: EMPTY_SCOPES, serialized: null };
  }
  const ownerKey = botTaskCacheOwnerKey(owner);
  let scopes = [...initial]
    .filter(scope => !isScopeEmpty(scope))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, BOT_TASK_CACHE_LIMITS.maxScopes);

  while (scopes.length > 0) {
    const payload: StoredBotTaskCacheRecord = { version: 1, ownerKey, scopes };
    const serialized = JSON.stringify(payload);
    if (utf8(serialized).length <= BOT_TASK_CACHE_LIMITS.maxRecordBytes) {
      return { scopes, serialized };
    }

    // 1. Evict the oldest cached detail snapshot first, keeping task list summaries and local drafts.
    let oldestDetailScopeIdx = -1;
    let oldestDetailTaskId: string | null = null;
    let oldestDetailSyncedAt = Number.POSITIVE_INFINITY;
    for (let i = 0; i < scopes.length; i++) {
      const details = scopes[i]!.details;
      for (const [taskId, detail] of Object.entries(details)) {
        if (detail.syncedAt < oldestDetailSyncedAt) {
          oldestDetailSyncedAt = detail.syncedAt;
          oldestDetailScopeIdx = i;
          oldestDetailTaskId = taskId;
        }
      }
    }
    if (oldestDetailScopeIdx >= 0 && oldestDetailTaskId !== null) {
      scopes = scopes
        .map((scope, idx) => {
          if (idx !== oldestDetailScopeIdx) return scope;
          const nextDetails = { ...scope.details };
          delete nextDetails[oldestDetailTaskId!];
          return { ...scope, details: nextDetails };
        })
        .filter(scope => !isScopeEmpty(scope));
      continue;
    }

    // 2. Evict the oldest scope without local drafts.
    let oldestDraftlessIdx = -1;
    let oldestDraftlessAt = Number.POSITIVE_INFINITY;
    for (let i = 0; i < scopes.length; i++) {
      const scope = scopes[i]!;
      if (Object.keys(scope.drafts).length === 0 && scope.updatedAt < oldestDraftlessAt) {
        oldestDraftlessAt = scope.updatedAt;
        oldestDraftlessIdx = i;
      }
    }
    if (oldestDraftlessIdx >= 0) {
      scopes = scopes.filter((_, idx) => idx !== oldestDraftlessIdx);
      continue;
    }

    // 3. Evict list items from the oldest scope that still holds list items (preserving drafts).
    let oldestItemsIdx = -1;
    let oldestItemsAt = Number.POSITIVE_INFINITY;
    for (let i = 0; i < scopes.length; i++) {
      const scope = scopes[i]!;
      if (scope.items.length > 0 && scope.updatedAt < oldestItemsAt) {
        oldestItemsAt = scope.updatedAt;
        oldestItemsIdx = i;
      }
    }
    if (oldestItemsIdx >= 0) {
      scopes = scopes
        .map((scope, idx) => (idx === oldestItemsIdx ? { ...scope, items: [] } : scope))
        .filter(scope => !isScopeEmpty(scope));
      continue;
    }

    // 4. Last resort: evict the oldest local draft across remaining scopes.
    let oldestDraftScopeIdx = -1;
    let oldestDraftTaskId: string | null = null;
    let oldestDraftSavedAt = Number.POSITIVE_INFINITY;
    for (let i = 0; i < scopes.length; i++) {
      for (const [taskId, draft] of Object.entries(scopes[i]!.drafts)) {
        if (draft.savedAt < oldestDraftSavedAt) {
          oldestDraftSavedAt = draft.savedAt;
          oldestDraftScopeIdx = i;
          oldestDraftTaskId = taskId;
        }
      }
    }
    if (oldestDraftScopeIdx >= 0 && oldestDraftTaskId !== null) {
      scopes = scopes
        .map((scope, idx) => {
          if (idx !== oldestDraftScopeIdx) return scope;
          const nextDrafts = { ...scope.drafts };
          delete nextDrafts[oldestDraftTaskId!];
          return { ...scope, drafts: nextDrafts };
        })
        .filter(scope => !isScopeEmpty(scope));
      continue;
    }

    scopes = scopes.slice(0, -1);
  }

  return { scopes: EMPTY_SCOPES, serialized: null };
}

const LOCK_KEY = "bot.dispatch.locks.v1";
const LOCK_GUARD = "bot.dispatch.locks.guard.v1";
// Stop before another delivery. Evicting by age could make an old source reusable.
export const MAX_LOCKS = 8192;
// Different storage wrappers can address the same native key. Compare only after earlier writes settle.
let lockWriter = Promise.resolve();

export class BotTaskSnapshotCache {
  private scopes: readonly StoredBotTaskScopeEntry[] = EMPTY_SCOPES;
  private owner: BotCacheSessionOwner | null = null;
  private registration: BotCacheRegistration | null | undefined;
  private pending: Promise<void> = Promise.resolve();
  private revision = 0;
  private readonly storage: KeyValueStore;
  private readonly now: () => number;

  constructor(storage: KeyValueStore, now = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  /** Wait for any pending storage commit (useful in deterministic unit tests). */
  flush(): Promise<void> {
    return this.pending;
  }

  // Independent of display eviction. No raw source text, IDs or proof values on disk.
  readonly dispatchLocks = new Map<string,string>();
  private parseLocks(locks: string) {
    const pairs = JSON.parse(locks);
    if (!Array.isArray(pairs) || pairs.length > MAX_LOCKS) throw Error();
    const restored = new Map<string,string>();
    const referenced = new Set<string>();
    const state = (value?: string) => value === "pending" || value === "verified" || value === "conflict";
    const hash = /^[a-f0-9]{64}$/;
    const pin = /^[a-f0-9]{64}\/(request|command|proof|session|untypedRequest|messageRequest|messageCommand|creating|resuming|review|audit\/\d+\/\d+\/(matched|unknown|conflict))$/;
    for (const pair of pairs) {
      if (!Array.isArray(pair) || pair.length !== 2 || pair.some(v => typeof v !== "string") || restored.has(pair[0])) throw Error();
      const [key,value] = pair;
      if (key === "failed") {
        if (value !== "1") throw Error();
      } else if (hash.test(key)) {
        if (hash.test(value)) referenced.add(value);
        else if (!state(value)) throw Error();
      } else if (!pin.test(key) || !hash.test(value)) throw Error();
      restored.set(key,value);
    }
    for (const intent of referenced) if (!state(restored.get(intent))) throw Error();
    for (const [key,value] of restored) {
      if (key.includes("/") && !state(restored.get(key.slice(0,64)))) throw Error();
      // Reuse after a confirmed refusal can leave the prior decision without a source.
      if (state(value) && !referenced.has(key)
        && !(value === "verified" && restored.has(`${key}/proof`) && restored.has(`${key}/request`))) throw Error();
    }
    return restored;
  }
  private committedLocks: string | null = null;
  private committedGuard: string | null = null;
  private async writeLocks(raw: string) {
    this.parseLocks(raw);
    if ((await this.storage.get(LOCK_KEY) ?? null) !== this.committedLocks
      || (await this.storage.get(LOCK_GUARD) ?? null) !== this.committedGuard) throw Error("stale lock snapshot");
    // Keep the old array readable on downgrade. Interrupted writes and stale sidecars
    // (including writes by an older client) fail closed on the next open.
    const digest = bytesToHex(sha256(utf8(raw)));
    const marker = `writing:${digest}`;
    await this.storage.set(LOCK_GUARD,marker);
    if (await this.storage.get(LOCK_GUARD) !== marker) throw Error("lock guard unavailable");
    // A later explicit flush may persist the failure only over our own interrupted write.
    this.committedGuard = marker;
    await this.storage.set(LOCK_KEY,raw);
    if (await this.storage.get(LOCK_KEY) !== raw) throw Error("lock verification failed");
    await this.storage.set(LOCK_GUARD,digest);
    if (await this.storage.get(LOCK_GUARD) !== digest || await this.storage.get(LOCK_KEY) !== raw) throw Error("lock commit failed");
    this.committedLocks = raw;
    this.committedGuard = digest;
  }
  saveDispatchLocks(): Promise<void> {
    const job = Promise.all([this.pending,lockWriter]).then(async () => {
      if ((this.dispatchLocks.has("failed") && !this.committedGuard?.startsWith("writing:"))
        || this.dispatchLocks.size > MAX_LOCKS) throw Error("lock storage unavailable");
      await this.writeLocks(JSON.stringify([...this.dispatchLocks]));
    });
    // Never overwrite a newer or damaged snapshot in an error handler.
    this.pending = job.catch(() => { this.dispatchLocks.set("failed","1"); });
    lockWriter = this.pending;
    return job;
  }
  async init(session: BotCacheSessionOwner | null): Promise<void> {
    await this.pending;
    try {
      const locks = await this.storage.get(LOCK_KEY);
      const guard = await this.storage.get(LOCK_GUARD);
      if (locks != null && locks.length > MAX_LOCKS * 192) throw Error();
      if (guard != null && (!locks || guard !== bytesToHex(sha256(utf8(locks))))) throw Error();
      const restored = this.parseLocks(locks ?? "[]");
      if (this.committedLocks !== null && this.committedLocks !== locks) throw Error("changed lock snapshot");
      this.committedLocks = locks ?? null;
      this.committedGuard = guard ?? null;
      for (const [key,value] of restored) this.dispatchLocks.set(key,value);
    } catch { this.dispatchLocks.set("failed","1"); }
    this.owner = session;
    this.registration = undefined;
    const rev = ++this.revision;
    this.scopes = EMPTY_SCOPES;
    try {
      const raw = await this.storage.get(BOT_TASK_CACHE_STORAGE_KEY).catch(() => undefined);
      if (this.revision !== rev || raw === null || raw === undefined) return;
      if (!session || session.platformId === null || raw.length > BOT_TASK_CACHE_LIMITS.maxRecordBytes * 2) {
        await this.storage.delete(BOT_TASK_CACHE_STORAGE_KEY).catch(() => {});
        return;
      }
      const parsed = asPlainObject(JSON.parse(raw));
      if (
        !parsed
        || !hasOnlyKeys(parsed, RECORD_KEYS)
        || parsed.version !== 1
        || parsed.ownerKey !== botTaskCacheOwnerKey(session)
        || !Array.isArray(parsed.scopes)
      ) {
        await this.storage.delete(BOT_TASK_CACHE_STORAGE_KEY).catch(() => {});
        return;
      }

      const loaded: StoredBotTaskScopeEntry[] = [];
      const seenKeys = new Set<string>();
      for (const rawScope of parsed.scopes.slice(0, BOT_TASK_CACHE_LIMITS.maxScopes)) {
        const entry = parseStoredScopeEntry(rawScope, session);
        if (!entry || seenKeys.has(entry.scopeKey)) continue;
        seenKeys.add(entry.scopeKey);
        loaded.push(entry);
      }

      const reg = this.registration as BotCacheRegistration | null | undefined;
      const filtered =
        reg === undefined
          ? loaded
          : reg === null
            ? EMPTY_SCOPES
            : loaded.filter(e => e.registrationId === reg.registrationId && e.registrationEpoch === reg.epoch);

      const fitted = fitScopes(filtered, session);
      if (fitted.serialized !== raw) {
        this.commit(fitted.scopes);
        await this.pending;
      } else {
        this.scopes = fitted.scopes;
      }
    } catch {
      await this.storage.delete(BOT_TASK_CACHE_STORAGE_KEY).catch(() => {});
      this.scopes = EMPTY_SCOPES;
    }
  }

  setSession(session: BotCacheSessionOwner | null): void {
    if (
      session === this.owner
      || (session !== null && this.owner !== null && botTaskCacheOwnerKey(session) === botTaskCacheOwnerKey(this.owner))
    ) {
      return;
    }
    this.owner = session;
    this.registration = undefined;
    this.commit(EMPTY_SCOPES);
  }

  confirmRegistration(registration: BotCacheRegistration | null): void {
    this.registration = registration;
    const filtered =
      registration === null
        ? EMPTY_SCOPES
        : this.scopes.filter(
            e => e.registrationId === registration.registrationId && e.registrationEpoch === registration.epoch,
          );
    if (filtered.length !== this.scopes.length) {
      this.commit(filtered);
    }
  }

  recordListSnapshot(
    scope: BotTaskCacheScope,
    items: readonly BotTaskView[],
    syncedAt: number,
    options?: { readonly completeUnfiltered?: boolean },
  ): void {
    if (!this.matchesLiveOwnerAndReg(scope) || !isValidScope(scope) || !isTimestamp(syncedAt)) return;

    const prior = this.scopes.find(e => e.scopeKey === botTaskCacheScopeKey(scope));
    const sanitized: BotTaskView[] = [];
    const seenIds = new Set<string>();
    for (const rawItem of items) {
      if (sanitized.length >= BOT_TASK_CACHE_LIMITS.maxTasksPerScope) break;
      const parsed = parseBotTaskView(rawItem);
      if (!parsed || parsed.spaceId !== scope.spaceId || parsed.originThreadId !== scope.threadId) continue;
      if (RESERVED_KEYS.has(parsed.taskId)) continue;
      if (seenIds.has(parsed.taskId)) continue;
      seenIds.add(parsed.taskId);
      sanitized.push(keepConflict(prior?.details[parsed.taskId]?.task, cachedTask(parsed)));
    }

    const key = botTaskCacheScopeKey(scope);
    const existing = this.scopes.find(e => e.scopeKey === key) ?? null;
    const now = this.now();

    let nextDetails: Record<string, CachedBotTaskDetailSnapshot> = existing ? { ...existing.details } : {};
    let nextDrafts: Record<string, BotTaskLocalDraft> = existing ? { ...existing.drafts } : {};

    if (options?.completeUnfiltered) {
      for (const taskId of Object.keys(nextDetails)) {
        if (!seenIds.has(taskId)) delete nextDetails[taskId];
      }
      for (const taskId of Object.keys(nextDrafts)) {
        if (!seenIds.has(taskId)) delete nextDrafts[taskId];
      }
    }

    // Keep cached detail task views in sync with newer list snapshots.
    for (const item of sanitized) {
      const prevDetail = nextDetails[item.taskId];
      if (prevDetail && (item.revision > prevDetail.task.revision || (item.revision === prevDetail.task.revision && item.syncedAt >= prevDetail.task.syncedAt))) {
        nextDetails[item.taskId] = {
          ...prevDetail,
          task: item,
          syncedAt: Math.max(prevDetail.syncedAt, item.syncedAt, syncedAt),
        };
      }
    }

    const nextEntry: StoredBotTaskScopeEntry = {
      scopeKey: key,
      registrationId: scope.registrationId,
      registrationEpoch: scope.registrationEpoch,
      nodeId: scope.nodeId,
      botId: scope.botId,
      botGrantEpoch: scope.botGrantEpoch,
      spaceId: scope.spaceId,
      threadId: scope.threadId,
      syncedAt,
      updatedAt: now,
      items: sanitized,
      details: nextDetails,
      drafts: boundDraftsRecord(nextDrafts),
    };

    const nextScopes = isScopeEmpty(nextEntry)
      ? this.scopes.filter(e => e.scopeKey !== key)
      : [nextEntry, ...this.scopes.filter(e => e.scopeKey !== key)];
    this.commit(nextScopes);
  }

  recordDetailSnapshot(scope: BotTaskCacheScope, detail: CachedBotTaskDetailSnapshot): void {
    if (!this.matchesLiveOwnerAndReg(scope) || !isValidScope(scope)) return;
    const boundedInput: CachedBotTaskDetailSnapshot = {
      task: detail.task,
      commands: boundCommands(detail.task, detail.commands),
      pendingHints: detail.pendingHints,
      files: detail.files,
      syncedAt: detail.syncedAt,
    };
    const sanitized = sanitizeDetailSnapshot(boundedInput, scope.spaceId, scope.threadId);
    if (!sanitized || RESERVED_KEYS.has(sanitized.task.taskId)) return;

    const key = botTaskCacheScopeKey(scope);
    const existing = this.scopes.find(e => e.scopeKey === key) ?? null;
    const now = this.now();
    const task = keepConflict(existing?.details[sanitized.task.taskId]?.task, sanitized.task);
    if (task !== sanitized.task) return;

    const existingItems = existing?.items ?? [];
    const idx = existingItems.findIndex(item => item.taskId === task.taskId);
    const mergedItems = (idx >= 0
      ? existingItems.map((item, i) => (i === idx ? task : item))
      : [task, ...existingItems]
    ).slice(0, BOT_TASK_CACHE_LIMITS.maxTasksPerScope);
    const keptIds = new Set(mergedItems.map(item => item.taskId));

    // Details and drafts never outlive their list item.
    const nextDetails: Record<string, CachedBotTaskDetailSnapshot> = {};
    for (const [taskId, prev] of Object.entries(existing?.details ?? {})) {
      if (keptIds.has(taskId)) nextDetails[taskId] = prev;
    }
    nextDetails[task.taskId] = sanitized;
    const nextDrafts: Record<string, BotTaskLocalDraft> = {};
    for (const [taskId, prev] of Object.entries(existing?.drafts ?? {})) {
      if (keptIds.has(taskId)) nextDrafts[taskId] = prev;
    }

    const nextEntry: StoredBotTaskScopeEntry = {
      scopeKey: key,
      registrationId: scope.registrationId,
      registrationEpoch: scope.registrationEpoch,
      nodeId: scope.nodeId,
      botId: scope.botId,
      botGrantEpoch: scope.botGrantEpoch,
      spaceId: scope.spaceId,
      threadId: scope.threadId,
      syncedAt: Math.max(existing?.syncedAt ?? 0, sanitized.syncedAt),
      updatedAt: now,
      items: mergedItems,
      details: nextDetails,
      drafts: nextDrafts,
    };

    this.commit([nextEntry, ...this.scopes.filter(e => e.scopeKey !== key)]);
  }

  saveLocalDraft(scope: BotTaskCacheScope, draft: BotTaskLocalDraft): boolean {
    if (!this.matchesLiveOwnerAndReg(scope) || !isValidScope(scope)) return false;
    const parsed = parseLocalDraft(draft);
    if (!parsed) return false;

    const key = botTaskCacheScopeKey(scope);
    const existing = this.scopes.find(e => e.scopeKey === key) ?? null;
    const now = this.now();

    const nextDrafts = boundDraftsRecord({
      ...(existing?.drafts ?? {}),
      [parsed.taskId]: parsed,
    });

    const nextEntry: StoredBotTaskScopeEntry = {
      scopeKey: key,
      registrationId: scope.registrationId,
      registrationEpoch: scope.registrationEpoch,
      nodeId: scope.nodeId,
      botId: scope.botId,
      botGrantEpoch: scope.botGrantEpoch,
      spaceId: scope.spaceId,
      threadId: scope.threadId,
      syncedAt: existing?.syncedAt ?? parsed.savedAt,
      updatedAt: now,
      items: existing?.items ?? [],
      details: existing?.details ?? {},
      drafts: nextDrafts,
    };

    this.commit([nextEntry, ...this.scopes.filter(e => e.scopeKey !== key)]);
    return true;
  }

  removeLocalDraft(scope: BotTaskCacheScope, taskId: string): void {
    if (!this.matchesLiveOwnerAndReg(scope) || !isValidScope(scope)) return;
    const key = botTaskCacheScopeKey(scope);
    const existing = this.scopes.find(e => e.scopeKey === key);
    if (!existing || !Object.hasOwn(existing.drafts, taskId)) return;

    const nextDrafts = { ...existing.drafts };
    delete nextDrafts[taskId];
    const nextEntry: StoredBotTaskScopeEntry = {
      ...existing,
      updatedAt: this.now(),
      drafts: nextDrafts,
    };
    const nextScopes = isScopeEmpty(nextEntry)
      ? this.scopes.filter(e => e.scopeKey !== key)
      : this.scopes.map(e => (e.scopeKey === key ? nextEntry : e));
    this.commit(nextScopes);
  }

  markDraftsReverifyRequired(
    scope: BotTaskCacheScope,
    statusDetail = "重连后需先核验原任务状态，未自动发送",
  ): void {
    if (!this.matchesLiveOwnerAndReg(scope) || !isValidScope(scope)) return;
    const key = botTaskCacheScopeKey(scope);
    const existing = this.scopes.find(e => e.scopeKey === key);
    if (!existing) return;
    const entries = Object.entries(existing.drafts);
    if (entries.length === 0) return;

    let changed = false;
    const nextDrafts: Record<string, BotTaskLocalDraft> = {};
    for (const [taskId, draft] of entries) {
      if (draft.status !== "reverify_required" || draft.statusDetail !== statusDetail) {
        changed = true;
        nextDrafts[taskId] = {
          ...draft,
          status: "reverify_required",
          statusDetail,
        };
      } else {
        nextDrafts[taskId] = draft;
      }
    }
    if (!changed) return;

    const nextEntry: StoredBotTaskScopeEntry = {
      ...existing,
      updatedAt: this.now(),
      drafts: nextDrafts,
    };
    this.commit(this.scopes.map(e => (e.scopeKey === key ? nextEntry : e)));
  }

  getScopeSnapshot(scope: BotTaskCacheScope): CachedBotTaskScopeSnapshot | null {
    if (!this.matchesLiveOwnerAndReg(scope) || !isValidScope(scope)) return null;
    const key = botTaskCacheScopeKey(scope);
    const entry = this.scopes.find(e => e.scopeKey === key);
    if (!entry) return null;
    if (
      entry.registrationId !== scope.registrationId
      || entry.registrationEpoch !== scope.registrationEpoch
      || entry.nodeId !== scope.nodeId
      || entry.botId !== scope.botId
      || entry.botGrantEpoch !== scope.botGrantEpoch
      || entry.spaceId !== scope.spaceId
      || entry.threadId !== scope.threadId
    ) {
      return null;
    }
    return {
      syncedAt: entry.syncedAt,
      items: entry.items,
      details: entry.details,
      drafts: entry.drafts,
    };
  }

  getLatestBotSnapshot(
    nodeId: string,
    botId: string,
    expectedGrantEpoch?: number,
    threadId?: string,
  ): LatestBotTaskScopeSnapshot | null {
    const owner = this.owner;
    const reg = this.registration;
    if (!owner || owner.platformId === null || !reg) return null;
    if (!isBotNodeId(nodeId) || !isBotId(botId)) return null;
    // Without a known current grant epoch we cannot prove the snapshot is still authorized.
    if (expectedGrantEpoch === undefined) return null;

    let best: StoredBotTaskScopeEntry | null = null;
    for (const entry of this.scopes) {
      if (
        entry.registrationId !== reg.registrationId
        || entry.registrationEpoch !== reg.epoch
        || entry.nodeId !== nodeId
        || entry.botId !== botId
      ) {
        continue;
      }
      if (expectedGrantEpoch !== undefined && entry.botGrantEpoch !== expectedGrantEpoch) {
        continue;
      }
      if (threadId !== undefined && entry.threadId !== threadId) {
        continue;
      }
      const expectedKey = botTaskCacheScopeKey({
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
        botGrantEpoch: entry.botGrantEpoch,
        spaceId: entry.spaceId,
        threadId: entry.threadId,
      });
      if (entry.scopeKey !== expectedKey) continue;
      if (
        !best
        || entry.syncedAt > best.syncedAt
        || (entry.syncedAt === best.syncedAt && entry.updatedAt > best.updatedAt)
      ) {
        best = entry;
      }
    }

    if (!best) return null;
    return {
      syncedAt: best.syncedAt,
      items: best.items,
      details: best.details,
      drafts: best.drafts,
      spaceId: best.spaceId,
      threadId: best.threadId,
      botGrantEpoch: best.botGrantEpoch,
    };
  }

  evictTask(scope: BotTaskCacheScope, taskId: string): void {
    if (!this.matchesLiveOwnerAndReg(scope) || !isValidScope(scope)) return;
    const key = botTaskCacheScopeKey(scope);
    const existing = this.scopes.find(e => e.scopeKey === key);
    if (!existing) return;

    const nextItems = existing.items.filter(item => item.taskId !== taskId);
    const hasDetail = Object.hasOwn(existing.details, taskId);
    const hasDraft = Object.hasOwn(existing.drafts, taskId);
    if (nextItems.length === existing.items.length && !hasDetail && !hasDraft) return;

    const nextDetails = { ...existing.details };
    delete nextDetails[taskId];
    const nextDrafts = { ...existing.drafts };
    delete nextDrafts[taskId];

    const nextEntry: StoredBotTaskScopeEntry = {
      ...existing,
      updatedAt: this.now(),
      items: nextItems,
      details: nextDetails,
      drafts: nextDrafts,
    };
    const nextScopes = isScopeEmpty(nextEntry)
      ? this.scopes.filter(e => e.scopeKey !== key)
      : this.scopes.map(e => (e.scopeKey === key ? nextEntry : e));
    this.commit(nextScopes);
  }

  retireBot(nodeId: string, botId: string): void {
    const filtered = this.scopes.filter(e => !(e.nodeId === nodeId && e.botId === botId));
    if (filtered.length !== this.scopes.length) {
      this.commit(filtered);
    }
  }

  /**
   * Retire every cached bot that is absent from the live directory or whose grant epoch changed.
   * `live` maps `${nodeId}:${botId}` to the current grant epoch.
   */
  reconcileDirectory(live: ReadonlyMap<string, number>): void {
    const filtered = this.scopes.filter(e => live.get(`${e.nodeId}:${e.botId}`) === e.botGrantEpoch);
    if (filtered.length !== this.scopes.length) {
      this.commit(filtered);
    }
  }

  /** Drop this bot's scopes cached under any grant epoch other than `grantEpoch`. */
  retireOtherGrants(nodeId: string, botId: string, grantEpoch: number): void {
    const filtered = this.scopes.filter(e => !(e.nodeId === nodeId && e.botId === botId && e.botGrantEpoch !== grantEpoch));
    if (filtered.length !== this.scopes.length) {
      this.commit(filtered);
    }
  }

  /** Drop cached tasks and drafts of every host of this bot that is no longer in `authorizedHostIds`. */
  retireHostsExcept(nodeId: string, botId: string, authorizedHostIds: ReadonlySet<string>): void {
    const hosts = new Set<string>();
    for (const scope of this.scopes) {
      if (scope.nodeId !== nodeId || scope.botId !== botId) continue;
      for (const item of scope.items) hosts.add(item.target.hostId);
      for (const detail of Object.values(scope.details)) hosts.add(detail.task.target.hostId);
      for (const draft of Object.values(scope.drafts)) hosts.add(draft.hostId);
    }
    for (const hostId of hosts) {
      if (!authorizedHostIds.has(hostId)) this.retireHost(hostId, nodeId, botId);
    }
  }

  retireHost(hostId: string, nodeId?: string, botId?: string): void {
    let changed = false;
    const nextScopes: StoredBotTaskScopeEntry[] = [];
    for (const scope of this.scopes) {
      if ((nodeId !== undefined && scope.nodeId !== nodeId) || (botId !== undefined && scope.botId !== botId)) {
        nextScopes.push(scope);
        continue;
      }
      const nextItems = scope.items.filter(item => item.target.hostId !== hostId);
      const nextDetails: Record<string, CachedBotTaskDetailSnapshot> = {};
      for (const [taskId, detail] of Object.entries(scope.details)) {
        if (detail.task.target.hostId !== hostId) nextDetails[taskId] = detail;
        else changed = true;
      }
      const nextDrafts: Record<string, BotTaskLocalDraft> = {};
      for (const [taskId, draft] of Object.entries(scope.drafts)) {
        if (draft.hostId !== hostId) nextDrafts[taskId] = draft;
        else changed = true;
      }
      if (nextItems.length !== scope.items.length) changed = true;
      const updated: StoredBotTaskScopeEntry = {
        ...scope,
        items: nextItems,
        details: nextDetails,
        drafts: nextDrafts,
      };
      if (!isScopeEmpty(updated)) nextScopes.push(updated);
    }
    if (changed) {
      this.commit(nextScopes);
    }
  }

  /** Durably delete all cached task snapshots & local drafts on logout or account switch. */
  async retireLogin(): Promise<void> {
    this.owner = null;
    this.registration = null;
    ++this.revision;
    this.scopes = EMPTY_SCOPES;
    const job = this.pending.then(() => this.storage.delete(BOT_TASK_CACHE_STORAGE_KEY));
    this.pending = job.catch(() => {});
    await job;
  }

  private matchesLiveOwnerAndReg(scope: BotTaskCacheScope): boolean {
    const owner = this.owner;
    const reg = this.registration;
    if (!owner || owner.platformId === null || !reg) return false;
    return (
      scope.platformId === owner.platformId
      && scope.platformOrigin === owner.platformOrigin
      && scope.accountId === owner.accountId
      && scope.loginSessionId === owner.loginSessionId
      && scope.deviceId === owner.deviceId
      && scope.deviceKeyFingerprint === owner.deviceKeyFingerprint
      && scope.registrationId === reg.registrationId
      && scope.registrationEpoch === reg.epoch
    );
  }

  private commit(initial: readonly StoredBotTaskScopeEntry[]): void {
    const { scopes, serialized } = fitScopes(initial, this.owner);
    const rev = ++this.revision;
    this.scopes = scopes;
    this.pending = this.pending
      .then(async () => {
        if (this.revision !== rev) return;
        if (serialized === null) await this.storage.delete(BOT_TASK_CACHE_STORAGE_KEY);
        else await this.storage.set(BOT_TASK_CACHE_STORAGE_KEY, serialized);
      })
      .catch(async () => {
        await this.storage.delete(BOT_TASK_CACHE_STORAGE_KEY).catch(() => {});
      });
  }
}

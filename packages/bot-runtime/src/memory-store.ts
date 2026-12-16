import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_MEMORY_DEFAULT_LIMIT,
  BOT_MEMORY_MAX_CONTENT,
  BOT_MEMORY_MAX_LIST_LIMIT,
  BOT_MEMORY_MAX_SEARCH_LIMIT,
  BotError,
  isBotMemoryCategory,
  isBotMemoryContent,
  isBotMemoryId,
  isBotMemoryKey,
  isBotMemoryTags,
  type BotMemoryCategory,
  type BotMemoryItem,
  type BotMemoryScope,
  type BotMemorySource,
} from "@dsh-mobile/protocol";
import {
  buildFts5OrQuery,
  detectMemoryInjection,
  detectMemorySecret,
  escapeSqlLike,
  estimateTextTokens,
  extractSearchTerms,
  sanitizeMemoryContent,
} from "./memory-guard.ts";

export interface MemoryUpsertInput {
  readonly scope: BotMemoryScope;
  readonly accountId: string;
  readonly botId?: string;
  readonly memoryId?: string;
  readonly category?: BotMemoryCategory;
  readonly key?: string | null;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly pinned?: boolean;
  readonly locked?: boolean;
  readonly source?: BotMemorySource;
  readonly confidence?: number;
  readonly actor: "user" | "ai";
  readonly maxPerScope?: number;
  readonly now?: number;
}

export interface MemoryUpsertResult {
  readonly item: BotMemoryItem;
  readonly created: boolean;
  readonly previous?: BotMemoryItem;
}

export interface MemoryDeleteResult {
  readonly deleted: boolean;
  readonly previous?: BotMemoryItem;
}

export interface MemoryPromptSelection {
  readonly accountPinned: readonly BotMemoryItem[];
  readonly accountRecalled: readonly BotMemoryItem[];
  readonly botPinned: readonly BotMemoryItem[];
  readonly botRecalled: readonly BotMemoryItem[];
}

interface RawAccountMemoryRow {
  memory_id: string;
  account_id: string;
  category: BotMemoryCategory;
  slot_key: string | null;
  content: string;
  tags_json: string;
  pinned: number;
  locked: number;
  source: BotMemorySource;
  confidence: number;
  created_at: number;
  updated_at: number;
}

interface RawBotMemoryRow extends RawAccountMemoryRow {
  bot_id: string;
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((t): t is string => typeof t === "string");
    }
  } catch {
    // fallback empty
  }
  return [];
}

function mapAccountRow(row: RawAccountMemoryRow): BotMemoryItem {
  return {
    memoryId: row.memory_id,
    scope: "account",
    category: row.category,
    ...(row.slot_key ? { key: row.slot_key } : {}),
    content: row.content,
    tags: parseTags(row.tags_json),
    pinned: row.pinned === 1,
    locked: row.locked === 1,
    source: row.source,
    confidence: row.confidence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBotRow(row: RawBotMemoryRow): BotMemoryItem {
  return {
    memoryId: row.memory_id,
    scope: "bot",
    botId: publicBotId(row.bot_id),
    category: row.category,
    ...(row.slot_key ? { key: row.slot_key } : {}),
    content: row.content,
    tags: parseTags(row.tags_json),
    pinned: row.pinned === 1,
    locked: row.locked === 1,
    source: row.source,
    confidence: row.confidence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeForDedup(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * SQLite + FTS5 (`trigram`) store for L1 account memories (`account_memories`)
 * and L2 bot working memories (`bot_memories`), strictly isolated by `accountId`
 * and `(botId, accountId)`.
 */
export interface BotMemoryStoreTables {
  /** Account-wide table (L1). Default `account_memories`. */
  readonly account: string;
  /** Per-Bot table (L2). Default `bot_memories`. */
  readonly bot: string;
}

const MEMORY_TABLE_RE = /^[a-z][a-z0-9_]{0,47}$/;

/** Separates the Bot ID from a space ID in partitioned (P7 space) memory tables. */
export const SPACE_MEMORY_PARTITION_SEPARATOR = "\u001f";

/** Partition key used as `botId` for space-scoped memory tables. */
export function spaceMemoryPartition(botId: string, spaceId: string): string {
  if (!botId || !spaceId || botId.includes(SPACE_MEMORY_PARTITION_SEPARATOR) || spaceId.includes(SPACE_MEMORY_PARTITION_SEPARATOR)) {
    throw new BotError("protocol/args-invalid", "invalid space memory partition");
  }
  return `${botId}${SPACE_MEMORY_PARTITION_SEPARATOR}${spaceId}`;
}

function publicBotId(partition: string): string {
  const at = partition.indexOf(SPACE_MEMORY_PARTITION_SEPARATOR);
  return at === -1 ? partition : partition.slice(0, at);
}

export class BotMemoryStore {
  readonly #db: DatabaseSync;
  readonly #ta: string;
  readonly #tb: string;

  constructor(db: DatabaseSync, options: { readonly tables?: BotMemoryStoreTables } = {}) {
    this.#db = db;
    const tables = options.tables ?? { account: "account_memories", bot: "bot_memories" };
    if (!MEMORY_TABLE_RE.test(tables.account) || !MEMORY_TABLE_RE.test(tables.bot) || tables.account === tables.bot) {
      throw new Error("invalid memory table names");
    }
    this.#ta = tables.account;
    this.#tb = tables.bot;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS ${this.#ta} (
        memory_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        category TEXT NOT NULL CHECK (
          category IN ('profile', 'preference', 'fact', 'project', 'workflow', 'rule', 'other')
        ),
        slot_key TEXT,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
        source TEXT NOT NULL DEFAULT 'explicit' CHECK (source IN ('explicit', 'tool', 'auto')),
        confidence INTEGER NOT NULL DEFAULT 100,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_${this.#ta}_owner
        ON ${this.#ta} (account_id, pinned DESC, updated_at DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_${this.#ta}_slot
        ON ${this.#ta} (account_id, slot_key)
        WHERE slot_key IS NOT NULL;

      CREATE VIRTUAL TABLE IF NOT EXISTS ${this.#ta}_fts USING fts5(
        memory_id UNINDEXED,
        account_id UNINDEXED,
        slot_key,
        content,
        tags,
        tokenize='trigram'
      );

      CREATE TABLE IF NOT EXISTS ${this.#tb} (
        memory_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        category TEXT NOT NULL CHECK (
          category IN ('profile', 'preference', 'fact', 'project', 'workflow', 'rule', 'other')
        ),
        slot_key TEXT,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
        source TEXT NOT NULL DEFAULT 'explicit' CHECK (source IN ('explicit', 'tool', 'auto')),
        confidence INTEGER NOT NULL DEFAULT 100,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_${this.#tb}_owner
        ON ${this.#tb} (bot_id, account_id, pinned DESC, updated_at DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_${this.#tb}_slot
        ON ${this.#tb} (bot_id, account_id, slot_key)
        WHERE slot_key IS NOT NULL;

      CREATE VIRTUAL TABLE IF NOT EXISTS ${this.#tb}_fts USING fts5(
        memory_id UNINDEXED,
        bot_id UNINDEXED,
        account_id UNINDEXED,
        slot_key,
        content,
        tags,
        tokenize='trigram'
      );
    `);
  }

  private runTransaction<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.#db.exec("COMMIT;");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK;");
      throw error;
    }
  }

  private syncAccountFts(memoryId: string, accountId: string, slotKey: string | null, content: string, tags: readonly string[]): void {
    this.#db.prepare(`DELETE FROM ${this.#ta}_fts WHERE memory_id = ?`).run(memoryId);
    this.#db
      .prepare(
        `INSERT INTO ${this.#ta}_fts (memory_id, account_id, slot_key, content, tags) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(memoryId, accountId, slotKey ?? "", content, tags.join(" "));
  }

  private syncBotFts(
    memoryId: string,
    botId: string,
    accountId: string,
    slotKey: string | null,
    content: string,
    tags: readonly string[],
  ): void {
    this.#db.prepare(`DELETE FROM ${this.#tb}_fts WHERE memory_id = ?`).run(memoryId);
    this.#db
      .prepare(
        `INSERT INTO ${this.#tb}_fts (memory_id, bot_id, account_id, slot_key, content, tags) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(memoryId, botId, accountId, slotKey ?? "", content, tags.join(" "));
  }

  countScope(scope: BotMemoryScope, accountId: string, botId?: string): number {
    if (scope === "account") {
      const row = this.#db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${this.#ta} WHERE account_id = ?`)
        .get(accountId) as { cnt: number };
      return Number(row?.cnt ?? 0);
    }
    if (!botId) throw new BotError("protocol/args-invalid", "botId required for bot memory scope");
    const row = this.#db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${this.#tb} WHERE bot_id = ? AND account_id = ?`)
      .get(botId, accountId) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  getById(scope: BotMemoryScope, accountId: string, memoryId: string, botId?: string): BotMemoryItem | null {
    if (scope === "account") {
      const row = this.#db
        .prepare(`SELECT * FROM ${this.#ta} WHERE memory_id = ? AND account_id = ?`)
        .get(memoryId, accountId) as RawAccountMemoryRow | undefined;
      return row ? mapAccountRow(row) : null;
    }
    if (!botId) throw new BotError("protocol/args-invalid", "botId required for bot memory scope");
    const row = this.#db
      .prepare(`SELECT * FROM ${this.#tb} WHERE memory_id = ? AND bot_id = ? AND account_id = ?`)
      .get(memoryId, botId, accountId) as RawBotMemoryRow | undefined;
    return row ? mapBotRow(row) : null;
  }

  list(params: {
    readonly scope: BotMemoryScope;
    readonly accountId: string;
    readonly botId?: string;
    readonly category?: BotMemoryCategory;
    readonly pinnedOnly?: boolean;
    readonly limit?: number;
    readonly offset?: number;
  }): { readonly items: BotMemoryItem[]; readonly total: number; readonly limit: number } {
    const limit = Math.min(Math.max(1, params.limit ?? 100), BOT_MEMORY_MAX_LIST_LIMIT);
    const offset = Math.max(0, params.offset ?? 0);

    const conditions: string[] = ["account_id = ?"];
    const args: Array<string | number> = [params.accountId];
    if (params.scope === "bot") {
      if (!params.botId) throw new BotError("protocol/args-invalid", "botId required for bot memory scope");
      conditions.push("bot_id = ?");
      args.push(params.botId);
    }
    if (params.category) {
      conditions.push("category = ?");
      args.push(params.category);
    }
    if (params.pinnedOnly) {
      conditions.push("pinned = 1");
    }
    const where = conditions.join(" AND ");
    const table = params.scope === "account" ? `${this.#ta}` : `${this.#tb}`;

    const countRow = this.#db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE ${where}`)
      .get(...args) as { cnt: number };
    const rows = this.#db
      .prepare(
        `SELECT * FROM ${table} WHERE ${where} ORDER BY pinned DESC, locked DESC, updated_at DESC, memory_id ASC LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as unknown as Array<RawAccountMemoryRow & { bot_id?: string }>;

    const items = rows.map(row =>
      params.scope === "account" ? mapAccountRow(row) : mapBotRow(row as RawBotMemoryRow),
    );
    return { items, total: Number(countRow?.cnt ?? 0), limit };
  }

  upsert(input: MemoryUpsertInput): MemoryUpsertResult {
    const cleanedContent = sanitizeMemoryContent(input.content);
    if (!isBotMemoryContent(cleanedContent) || cleanedContent.length > BOT_MEMORY_MAX_CONTENT) {
      throw new BotError("protocol/args-invalid", "invalid memory content (1..500 chars required)");
    }

    const secretCheck = detectMemorySecret(cleanedContent);
    if (secretCheck.rejected) {
      throw new BotError("memory/secret-rejected", `suspected secret rejected (${secretCheck.reason})`);
    }
    if (input.actor === "ai" && detectMemoryInjection(cleanedContent)) {
      throw new BotError("memory/secret-rejected", "disallowed instruction pattern rejected from memory");
    }

    if (input.category !== undefined && !isBotMemoryCategory(input.category)) {
      throw new BotError("protocol/args-invalid", "invalid memory category");
    }
    if (input.key !== undefined && input.key !== null && !isBotMemoryKey(input.key)) {
      throw new BotError("protocol/args-invalid", "invalid memory key");
    }
    if (input.tags !== undefined && !isBotMemoryTags(input.tags)) {
      throw new BotError("protocol/args-invalid", "invalid memory tags");
    }
    if (input.memoryId !== undefined && !isBotMemoryId(input.memoryId)) {
      throw new BotError("protocol/args-invalid", "invalid memoryId");
    }
    if (input.scope === "bot" && !input.botId) {
      throw new BotError("protocol/args-invalid", "botId required for bot memory scope");
    }

    const maxPerScope = input.maxPerScope ?? BOT_MEMORY_DEFAULT_LIMIT;
    const now = input.now ?? Date.now();
    const confidence =
      typeof input.confidence === "number" && Number.isFinite(input.confidence)
        ? Math.min(100, Math.max(0, Math.round(input.confidence)))
        : input.actor === "user"
          ? 100
          : 85;
    const defaultSource: BotMemorySource = input.source ?? (input.actor === "user" ? "explicit" : "tool");

    return this.runTransaction(() => {
      let existing: BotMemoryItem | null = null;
      if (input.memoryId) {
        existing = this.getById(input.scope, input.accountId, input.memoryId, input.botId);
      }
      if (!existing && input.key) {
        if (input.scope === "account") {
          const row = this.#db
            .prepare(`SELECT * FROM ${this.#ta} WHERE account_id = ? AND slot_key = ?`)
            .get(input.accountId, input.key) as RawAccountMemoryRow | undefined;
          existing = row ? mapAccountRow(row) : null;
        } else {
          const row = this.#db
            .prepare(`SELECT * FROM ${this.#tb} WHERE bot_id = ? AND account_id = ? AND slot_key = ?`)
            .get(input.botId!, input.accountId, input.key) as RawBotMemoryRow | undefined;
          existing = row ? mapBotRow(row) : null;
        }
      }
      if (!existing && input.actor === "ai") {
        // Content-level deduplication for AI writes in same scope
        const normalized = normalizeForDedup(cleanedContent);
        const candidates =
          input.scope === "account"
            ? (this.#db
                .prepare(`SELECT * FROM ${this.#ta} WHERE account_id = ? ORDER BY updated_at DESC LIMIT 200`)
                .all(input.accountId) as unknown as RawAccountMemoryRow[]).map(mapAccountRow)
            : (this.#db
                .prepare(`SELECT * FROM ${this.#tb} WHERE bot_id = ? AND account_id = ? ORDER BY updated_at DESC LIMIT 200`)
                .all(input.botId!, input.accountId) as unknown as RawBotMemoryRow[]).map(mapBotRow);
        existing = candidates.find(c => normalizeForDedup(c.content) === normalized) ?? null;
      }

      if (existing) {
        if (input.actor === "ai" && existing.locked) {
          throw new BotError("memory/locked", "cannot automatically modify a locked memory item");
        }
        const nextCategory = input.category ?? existing.category;
        const nextKey = input.key === undefined ? (existing.key ?? null) : input.key;
        const nextTags = input.tags ?? existing.tags;
        const nextPinned = input.pinned ?? existing.pinned;
        const nextLocked = input.actor === "user" ? (input.locked ?? existing.locked) : existing.locked;
        const nextSource = input.source ?? (input.actor === "user" ? "explicit" : existing.source);

        // If key changed and collides with another item in the same scope, reject if locked for AI or overwrite cleanly.
        if (nextKey && nextKey !== existing.key) {
          const conflict =
            input.scope === "account"
              ? (this.#db
                  .prepare(`SELECT * FROM ${this.#ta} WHERE account_id = ? AND slot_key = ? AND memory_id != ?`)
                  .get(input.accountId, nextKey, existing.memoryId) as RawAccountMemoryRow | undefined)
              : (this.#db
                  .prepare(`SELECT * FROM ${this.#tb} WHERE bot_id = ? AND account_id = ? AND slot_key = ? AND memory_id != ?`)
                  .get(input.botId!, input.accountId, nextKey, existing.memoryId) as RawBotMemoryRow | undefined);
          if (conflict) {
            if (input.actor === "ai" && conflict.locked === 1) {
              throw new BotError("memory/locked", "target slot key belongs to a locked memory item");
            }
            if (input.scope === "account") {
              this.#db.prepare(`DELETE FROM ${this.#ta} WHERE memory_id = ?`).run(conflict.memory_id);
              this.#db.prepare(`DELETE FROM ${this.#ta}_fts WHERE memory_id = ?`).run(conflict.memory_id);
            } else {
              this.#db.prepare(`DELETE FROM ${this.#tb} WHERE memory_id = ?`).run(conflict.memory_id);
              this.#db.prepare(`DELETE FROM ${this.#tb}_fts WHERE memory_id = ?`).run(conflict.memory_id);
            }
          }
        }

        if (input.scope === "account") {
          this.#db
            .prepare(`
              UPDATE ${this.#ta}
              SET category = ?, slot_key = ?, content = ?, tags_json = ?, pinned = ?, locked = ?, source = ?, confidence = ?, updated_at = ?
              WHERE memory_id = ? AND account_id = ?
            `)
            .run(
              nextCategory,
              nextKey,
              cleanedContent,
              JSON.stringify(nextTags),
              nextPinned ? 1 : 0,
              nextLocked ? 1 : 0,
              nextSource,
              confidence,
              now,
              existing.memoryId,
              input.accountId,
            );
          this.syncAccountFts(existing.memoryId, input.accountId, nextKey, cleanedContent, nextTags);
        } else {
          this.#db
            .prepare(`
              UPDATE ${this.#tb}
              SET category = ?, slot_key = ?, content = ?, tags_json = ?, pinned = ?, locked = ?, source = ?, confidence = ?, updated_at = ?
              WHERE memory_id = ? AND bot_id = ? AND account_id = ?
            `)
            .run(
              nextCategory,
              nextKey,
              cleanedContent,
              JSON.stringify(nextTags),
              nextPinned ? 1 : 0,
              nextLocked ? 1 : 0,
              nextSource,
              confidence,
              now,
              existing.memoryId,
              input.botId!,
              input.accountId,
            );
          this.syncBotFts(existing.memoryId, input.botId!, input.accountId, nextKey, cleanedContent, nextTags);
        }

        const updated = this.getById(input.scope, input.accountId, existing.memoryId, input.botId)!;
        return { item: updated, created: false, previous: existing };
      }

      // Enforce scope limit before inserting
      const currentCount = this.countScope(input.scope, input.accountId, input.botId);
      if (currentCount >= maxPerScope) {
        throw new BotError("memory/limit-exceeded", `memory limit (${maxPerScope}) reached for ${input.scope} scope`);
      }

      const memoryId = input.memoryId ?? `mem_${randomBytes(10).toString("base64url")}`;
      // Ensure requested memoryId doesn't belong to another account/bot!
      const idCollision =
        input.scope === "account"
          ? this.#db.prepare(`SELECT account_id FROM ${this.#ta} WHERE memory_id = ?`).get(memoryId)
          : this.#db.prepare(`SELECT account_id FROM ${this.#tb} WHERE memory_id = ?`).get(memoryId);
      if (idCollision) {
        throw new BotError("permission/denied", "memoryId belongs to another scope");
      }

      const category: BotMemoryCategory = input.category ?? "fact";
      const slotKey = input.key ?? null;
      const tags = input.tags ?? [];
      const pinned = Boolean(input.pinned);
      const locked = input.actor === "user" ? Boolean(input.locked) : false;

      if (input.scope === "account") {
        this.#db
          .prepare(`
            INSERT INTO ${this.#ta} (
              memory_id, account_id, category, slot_key, content, tags_json, pinned, locked, source, confidence, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            memoryId,
            input.accountId,
            category,
            slotKey,
            cleanedContent,
            JSON.stringify(tags),
            pinned ? 1 : 0,
            locked ? 1 : 0,
            defaultSource,
            confidence,
            now,
            now,
          );
        this.syncAccountFts(memoryId, input.accountId, slotKey, cleanedContent, tags);
      } else {
        this.#db
          .prepare(`
            INSERT INTO ${this.#tb} (
              memory_id, bot_id, account_id, category, slot_key, content, tags_json, pinned, locked, source, confidence, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            memoryId,
            input.botId!,
            input.accountId,
            category,
            slotKey,
            cleanedContent,
            JSON.stringify(tags),
            pinned ? 1 : 0,
            locked ? 1 : 0,
            defaultSource,
            confidence,
            now,
            now,
          );
        this.syncBotFts(memoryId, input.botId!, input.accountId, slotKey, cleanedContent, tags);
      }

      const created = this.getById(input.scope, input.accountId, memoryId, input.botId)!;
      return { item: created, created: true };
    });
  }

  delete(params: {
    readonly scope: BotMemoryScope;
    readonly accountId: string;
    readonly botId?: string;
    readonly memoryId: string;
    readonly actor: "user" | "ai";
  }): MemoryDeleteResult {
    return this.runTransaction(() => {
      const existing = this.getById(params.scope, params.accountId, params.memoryId, params.botId);
      if (!existing) {
        return { deleted: false };
      }
      if (params.actor === "ai" && existing.locked) {
        throw new BotError("memory/locked", "cannot automatically delete a locked memory item");
      }
      if (params.scope === "account") {
        this.#db
          .prepare(`DELETE FROM ${this.#ta} WHERE memory_id = ? AND account_id = ?`)
          .run(params.memoryId, params.accountId);
        this.#db.prepare(`DELETE FROM ${this.#ta}_fts WHERE memory_id = ?`).run(params.memoryId);
      } else {
        this.#db
          .prepare(`DELETE FROM ${this.#tb} WHERE memory_id = ? AND bot_id = ? AND account_id = ?`)
          .run(params.memoryId, params.botId!, params.accountId);
        this.#db.prepare(`DELETE FROM ${this.#tb}_fts WHERE memory_id = ?`).run(params.memoryId);
      }
      return { deleted: true, previous: existing };
    });
  }

  clear(params: {
    readonly scope: BotMemoryScope;
    readonly accountId: string;
    readonly botId?: string;
    readonly includeLocked?: boolean;
  }): number {
    return this.runTransaction(() => {
      const includeLocked = params.includeLocked === true;
      if (params.scope === "account") {
        const ids = this.#db
          .prepare(
            `SELECT memory_id FROM ${this.#ta} WHERE account_id = ?${includeLocked ? "" : " AND locked = 0"}`,
          )
          .all(params.accountId) as Array<{ memory_id: string }>;
        if (ids.length === 0) return 0;
        this.#db
          .prepare(`DELETE FROM ${this.#ta} WHERE account_id = ?${includeLocked ? "" : " AND locked = 0"}`)
          .run(params.accountId);
        const delFts = this.#db.prepare(`DELETE FROM ${this.#ta}_fts WHERE memory_id = ?`);
        for (const row of ids) delFts.run(row.memory_id);
        return ids.length;
      }
      if (!params.botId) throw new BotError("protocol/args-invalid", "botId required for bot memory scope");
      const ids = this.#db
        .prepare(
          `SELECT memory_id FROM ${this.#tb} WHERE bot_id = ? AND account_id = ?${includeLocked ? "" : " AND locked = 0"}`,
        )
        .all(params.botId, params.accountId) as Array<{ memory_id: string }>;
      if (ids.length === 0) return 0;
      this.#db
        .prepare(
          `DELETE FROM ${this.#tb} WHERE bot_id = ? AND account_id = ?${includeLocked ? "" : " AND locked = 0"}`,
        )
        .run(params.botId, params.accountId);
      const delFts = this.#db.prepare(`DELETE FROM ${this.#tb}_fts WHERE memory_id = ?`);
      for (const row of ids) delFts.run(row.memory_id);
      return ids.length;
    });
  }

  private searchSingleScope(params: {
    readonly scope: BotMemoryScope;
    readonly accountId: string;
    readonly botId?: string;
    readonly query: string;
    readonly category?: BotMemoryCategory;
    readonly limit: number;
  }): BotMemoryItem[] {
    const { ftsTerms, likeTerms } = extractSearchTerms(params.query);
    const out: BotMemoryItem[] = [];
    const seen = new Set<string>();
    const add = (item: BotMemoryItem) => {
      if (seen.has(item.memoryId) || out.length >= params.limit) return;
      seen.add(item.memoryId);
      out.push(item);
    };

    const isAccount = params.scope === "account";
    const table = isAccount ? `${this.#ta}` : `${this.#tb}`;
    const ftsTable = isAccount ? `${this.#ta}_fts` : `${this.#tb}_fts`;

    // 1. Primary FTS5 trigram match for >=3 char tokens (handles English & Chinese substrings)
    const ftsQuery = buildFts5OrQuery(ftsTerms);
    if (ftsQuery) {
      const conds = ["m.account_id = ?"];
      const args: Array<string | number> = [ftsQuery, params.accountId];
      if (!isAccount) {
        conds.push("m.bot_id = ?");
        args.push(params.botId!);
      }
      if (params.category) {
        conds.push("m.category = ?");
        args.push(params.category);
      }
      const rows = this.#db
        .prepare(`
          SELECT m.*
          FROM ${ftsTable} f
          JOIN ${table} m ON m.memory_id = f.memory_id
          WHERE ${ftsTable} MATCH ? AND ${conds.join(" AND ")}
          ORDER BY bm25(${ftsTable}), m.pinned DESC, m.updated_at DESC
          LIMIT ?
        `)
        .all(...args, params.limit) as unknown as Array<RawAccountMemoryRow & { bot_id?: string }>;
      for (const row of rows) {
        add(isAccount ? mapAccountRow(row) : mapBotRow(row as RawBotMemoryRow));
      }
    }

    // 2. Parameterized LIKE fallback for 1–2 char short CJK/Latin words (where FTS5 trigram cannot index)
    if (out.length < params.limit && likeTerms.length > 0) {
      const likeClauses: string[] = [];
      const likeArgs: string[] = [];
      for (const term of likeTerms) {
        const pattern = `%${escapeSqlLike(term)}%`;
        likeClauses.push(
          "(content LIKE ? ESCAPE '\\' OR COALESCE(slot_key, '') LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')",
        );
        likeArgs.push(pattern, pattern, pattern);
      }
      const conds = ["account_id = ?"];
      const args: Array<string | number> = [params.accountId];
      if (!isAccount) {
        conds.push("bot_id = ?");
        args.push(params.botId!);
      }
      if (params.category) {
        conds.push("category = ?");
        args.push(params.category);
      }
      conds.push(`(${likeClauses.join(" OR ")})`);
      const rows = this.#db
        .prepare(`
          SELECT * FROM ${table}
          WHERE ${conds.join(" AND ")}
          ORDER BY pinned DESC, updated_at DESC
          LIMIT ?
        `)
        .all(...args, ...likeArgs, params.limit) as unknown as Array<RawAccountMemoryRow & { bot_id?: string }>;
      for (const row of rows) {
        add(isAccount ? mapAccountRow(row) : mapBotRow(row as RawBotMemoryRow));
      }
    }

    return out;
  }

  search(params: {
    readonly scope?: BotMemoryScope | "all";
    readonly accountId: string;
    readonly botId?: string;
    readonly query: string;
    readonly category?: BotMemoryCategory;
    readonly limit?: number;
    readonly includeAccountScope?: boolean;
  }): BotMemoryItem[] {
    const limit = Math.min(Math.max(1, params.limit ?? 20), BOT_MEMORY_MAX_SEARCH_LIMIT);
    const scope = params.scope ?? "all";
    const includeAccount = params.includeAccountScope ?? true;

    if (scope === "account") {
      return includeAccount
        ? this.searchSingleScope({
            scope: "account",
            accountId: params.accountId,
            query: params.query,
            category: params.category,
            limit,
          })
        : [];
    }
    if (scope === "bot") {
      if (!params.botId) throw new BotError("protocol/args-invalid", "botId required for bot memory scope");
      return this.searchSingleScope({
        scope: "bot",
        accountId: params.accountId,
        botId: params.botId,
        query: params.query,
        category: params.category,
        limit,
      });
    }

    const botHits = params.botId
      ? this.searchSingleScope({
          scope: "bot",
          accountId: params.accountId,
          botId: params.botId,
          query: params.query,
          category: params.category,
          limit,
        })
      : [];
    const accountHits = includeAccount
      ? this.searchSingleScope({
          scope: "account",
          accountId: params.accountId,
          query: params.query,
          category: params.category,
          limit,
        })
      : [];

    // Interleave / sort prioritizing bot-specific hits and pinned entries, then recency
    const merged = [...botHits, ...accountHits];
    merged.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.scope !== b.scope) return a.scope === "bot" ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return merged.slice(0, limit);
  }

  /**
   * Selects bounded core/pinned memories + FTS5-recalled long-tail memories
   * for injection into the System Prompt.
   */
  selectForPrompt(params: {
    readonly botId: string;
    readonly accountId: string;
    readonly queryText: string;
    readonly inheritAccountMemory: boolean;
    readonly pinnedBudgetTokens?: number;
    readonly recallTopK?: number;
    readonly recallBudgetTokens?: number;
  }): MemoryPromptSelection {
    const pinnedBudget = Math.max(256, params.pinnedBudgetTokens ?? 1_800);
    const recallTopK = Math.max(0, params.recallTopK ?? 8);
    const recallBudget = Math.max(256, params.recallBudgetTokens ?? 1_200);

    const accountCoreCandidates = params.inheritAccountMemory
      ? (this.#db
          .prepare(`
            SELECT * FROM ${this.#ta}
            WHERE account_id = ? AND (pinned = 1 OR locked = 1 OR category IN ('profile', 'preference', 'rule'))
            ORDER BY pinned DESC, locked DESC, CASE category WHEN 'rule' THEN 0 WHEN 'profile' THEN 1 WHEN 'preference' THEN 2 ELSE 3 END, updated_at DESC
            LIMIT 40
          `)
          .all(params.accountId) as unknown as RawAccountMemoryRow[]).map(mapAccountRow)
      : [];

    const botCoreCandidates = (this.#db
      .prepare(`
        SELECT * FROM ${this.#tb}
        WHERE bot_id = ? AND account_id = ? AND (pinned = 1 OR locked = 1 OR category IN ('rule', 'profile', 'preference', 'workflow'))
        ORDER BY pinned DESC, locked DESC, CASE category WHEN 'rule' THEN 0 WHEN 'workflow' THEN 1 WHEN 'profile' THEN 2 ELSE 3 END, updated_at DESC
        LIMIT 40
      `)
      .all(params.botId, params.accountId) as unknown as RawBotMemoryRow[]).map(mapBotRow);

    // Allocate pinned/core budget: split fairly across L1 & L2 with rollover
    const accountTarget = params.inheritAccountMemory ? Math.floor(pinnedBudget * 0.5) : 0;
    const accountPinned: BotMemoryItem[] = [];
    const botPinned: BotMemoryItem[] = [];
    const chosenIds = new Set<string>();

    let accountUsed = 0;
    for (const item of accountCoreCandidates) {
      const cost = estimateTextTokens(item.content) + 12;
      if (accountUsed + cost > accountTarget && accountPinned.length > 0) continue;
      if (accountUsed + cost > pinnedBudget) break;
      accountPinned.push(item);
      chosenIds.add(item.memoryId);
      accountUsed += cost;
    }

    let botUsed = 0;
    const botBudget = Math.max(200, pinnedBudget - accountUsed);
    for (const item of botCoreCandidates) {
      const cost = estimateTextTokens(item.content) + 12;
      if (botUsed + cost > botBudget) continue;
      botPinned.push(item);
      chosenIds.add(item.memoryId);
      botUsed += cost;
    }

    const accountRecalled: BotMemoryItem[] = [];
    const botRecalled: BotMemoryItem[] = [];
    if (recallTopK > 0 && params.queryText.trim().length > 0) {
      const hits = this.search({
        scope: "all",
        accountId: params.accountId,
        botId: params.botId,
        query: params.queryText,
        limit: recallTopK * 2,
        includeAccountScope: params.inheritAccountMemory,
      });
      let recallUsed = 0;
      let count = 0;
      for (const hit of hits) {
        if (chosenIds.has(hit.memoryId)) continue;
        if (count >= recallTopK) break;
        const cost = estimateTextTokens(hit.content) + 12;
        if (recallUsed + cost > recallBudget) continue;
        chosenIds.add(hit.memoryId);
        recallUsed += cost;
        count++;
        if (hit.scope === "account") accountRecalled.push(hit);
        else botRecalled.push(hit);
      }
    }

    return { accountPinned, accountRecalled, botPinned, botRecalled };
  }

  /** Physically deletes all L2 memories owned by a specific `(botId, accountId)`. Preserves L1 account memories. */
  purgeBotMemories(botId: string, accountId: string): number {
    return this.runTransaction(() => {
      const rows = this.#db
        .prepare(`SELECT memory_id FROM ${this.#tb} WHERE bot_id = ? AND account_id = ?`)
        .all(botId, accountId) as Array<{ memory_id: string }>;
      if (rows.length === 0) return 0;
      this.#db.prepare(`DELETE FROM ${this.#tb} WHERE bot_id = ? AND account_id = ?`).run(botId, accountId);
      const delFts = this.#db.prepare(`DELETE FROM ${this.#tb}_fts WHERE memory_id = ?`);
      for (const row of rows) delFts.run(row.memory_id);
      return rows.length;
    });
  }

  /** Physically deletes both L1 account memories and all L2 bot memories for `accountId`. */
  purgeAccountMemories(accountId: string): number {
    return this.runTransaction(() => {
      const accRows = this.#db
        .prepare(`SELECT memory_id FROM ${this.#ta} WHERE account_id = ?`)
        .all(accountId) as Array<{ memory_id: string }>;
      const botRows = this.#db
        .prepare(`SELECT memory_id FROM ${this.#tb} WHERE account_id = ?`)
        .all(accountId) as Array<{ memory_id: string }>;
      this.#db.prepare(`DELETE FROM ${this.#ta} WHERE account_id = ?`).run(accountId);
      this.#db.prepare(`DELETE FROM ${this.#tb} WHERE account_id = ?`).run(accountId);
      const delAccFts = this.#db.prepare(`DELETE FROM ${this.#ta}_fts WHERE memory_id = ?`);
      const delBotFts = this.#db.prepare(`DELETE FROM ${this.#tb}_fts WHERE memory_id = ?`);
      for (const r of accRows) delAccFts.run(r.memory_id);
      for (const r of botRows) delBotFts.run(r.memory_id);
      return accRows.length + botRows.length;
    });
  }
}

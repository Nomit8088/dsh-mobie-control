import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_THREAD_MAX_PER_BOT,
  BOT_THREAD_MAX_SUMMARY,
  BOT_THREAD_MAX_TITLE,
  BotError,
  botCustomThreadId,
  botMainThreadId,
  isBotThreadTitle,
  isOwnedBotThreadId,
  type BotThreadSummary,
} from "@dsh-mobile/protocol";
import {
  buildFts5OrQuery,
  escapeSqlLike,
  estimateTextTokens,
  extractSearchTerms,
} from "./memory-guard.ts";
import { deriveThreadTitle } from "./thread-titles.ts";

export const DEFAULT_MAIN_THREAD_TITLE = "默认对话";
export const DEFAULT_NEW_THREAD_TITLE = "新话题";

export interface ThreadSummaryRecord {
  readonly threadId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly summaryText: string;
  readonly coveredMessageIds: readonly string[];
  readonly coveredUntilTs: number;
  readonly coveredCount: number;
  readonly estimatedTokens: number;
  readonly updatedAt: number;
}

/**
 * P7 space filter for history and summaries. `spaceId: null` limits a search to legacy, unclassified
 * rows of one topic. Space rows always carry both IDs; legacy rows have neither.
 */
export interface ThreadSpaceFilter {
  readonly spaceId: string | null;
  /** Restrict to one context (a topic or a temporary context). Required when `spaceId` is null. */
  readonly contextId?: string;
}

export interface ThreadHistorySearchHit {
  readonly messageId: string;
  readonly threadId: string;
  readonly role: string;
  readonly content: string;
  readonly createdAt: number;
}

interface RawThreadRow {
  thread_id: string;
  bot_id: string;
  account_id: string;
  title: string;
  is_main: number;
  pinned: number;
  archived: number;
  message_count: number;
  last_message_at: number | null;
  created_at: number;
  updated_at: number;
  title_auto?: number;
  suggested_at_count?: number | null;
  summary_text?: string | null;
}

interface RawThreadSummaryRow {
  thread_id: string;
  bot_id: string;
  account_id: string;
  summary_text: string;
  covered_message_ids_json: string;
  covered_until_ts: number;
  covered_count: number;
  estimated_tokens: number;
  updated_at: number;
}

function summarizeSnippet(summaryText: string | null | undefined): string | undefined {
  if (!summaryText) return undefined;
  const compact = summaryText.replace(/\s+/g, " ").trim();
  if (!compact) return undefined;
  return compact.length > BOT_THREAD_MAX_SUMMARY
    ? `${compact.slice(0, BOT_THREAD_MAX_SUMMARY - 1)}…`
    : compact;
}

function mapThreadRow(row: RawThreadRow): BotThreadSummary {
  const snippet = summarizeSnippet(row.summary_text);
  return {
    threadId: row.thread_id,
    title: row.title,
    ...(snippet ? { summary: snippet } : {}),
    isMain: row.is_main === 1,
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    messageCount: row.message_count,
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** User messages scanned (oldest first) for a usable auto-title. */
const AUTO_TITLE_CANDIDATES = 5;

/**
 * SQLite store for multi-thread conversation metadata (`bot_threads`),
 * L3 rolling summaries (`thread_summaries`), and verbatim history FTS5 index
 * (`thread_history_index` / `thread_history_fts`), strictly isolated by `(botId, accountId)`.
 */
export class BotThreadStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync, private readonly onClear?: (botId: string, accountId: string, threadId: string) => void,
    private readonly erasing?: (botId: string, accountId: string) => string[]) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS bot_threads (
        thread_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        title TEXT NOT NULL,
        is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1)),
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
        message_count INTEGER NOT NULL DEFAULT 0,
        last_message_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_bot_threads_owner
        ON bot_threads (bot_id, account_id, archived, pinned DESC, updated_at DESC);

      CREATE TABLE IF NOT EXISTS thread_summaries (
        thread_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        summary_text TEXT NOT NULL,
        covered_message_ids_json TEXT NOT NULL DEFAULT '[]',
        covered_until_ts INTEGER NOT NULL DEFAULT 0,
        covered_count INTEGER NOT NULL DEFAULT 0,
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_thread_summaries_owner
        ON thread_summaries (bot_id, account_id);

      CREATE TABLE IF NOT EXISTS thread_history_index (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_thread_history_scope
        ON thread_history_index (bot_id, account_id, thread_id, created_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS thread_history_fts USING fts5(
        message_id UNINDEXED,
        thread_id UNINDEXED,
        bot_id UNINDEXED,
        account_id UNINDEXED,
        content,
        tokenize='trigram'
      );
    `);
    this.migrate();
  }

  /**
   * Additive, idempotent columns on `bot_threads`:
   * - `title_auto`: 1 while the title is the runtime default or derived by auto-titling, 0 once a user set it.
   *   Existing custom threads still titled with the default are backfilled to 1 in the same transaction.
   * - `suggested_at_count`: thread message count when the last topic-switch suggestion was shown.
   */
  private migrate(): void {
    const columns = new Set(
      (this.#db.prepare("PRAGMA table_info(bot_threads)").all() as Array<{ name: string }>).map(c => c.name),
    );
    if (!columns.has("title_auto")) {
      this.runTransaction(() => {
        this.#db.exec("ALTER TABLE bot_threads ADD COLUMN title_auto INTEGER NOT NULL DEFAULT 0 CHECK (title_auto IN (0, 1));");
        this.#db
          .prepare("UPDATE bot_threads SET title_auto = 1 WHERE is_main = 0 AND title = ?")
          .run(DEFAULT_NEW_THREAD_TITLE);
      });
    }
    if (!columns.has("suggested_at_count")) {
      this.#db.exec("ALTER TABLE bot_threads ADD COLUMN suggested_at_count INTEGER;");
    }
    // P7: additive space columns. Existing rows stay NULL, i.e. unclassified legacy history.
    const historyColumns = new Set(
      (this.#db.prepare("PRAGMA table_info(thread_history_index)").all() as Array<{ name: string }>).map(c => c.name),
    );
    if (!historyColumns.has("space_id")) {
      this.runTransaction(() => {
        this.#db.exec("ALTER TABLE thread_history_index ADD COLUMN space_id TEXT;");
        this.#db.exec("ALTER TABLE thread_history_index ADD COLUMN context_id TEXT;");
      });
    }
    this.#db.exec(`CREATE INDEX IF NOT EXISTS idx_thread_history_space
      ON thread_history_index (bot_id, account_id, space_id, context_id, created_at DESC) WHERE space_id IS NOT NULL;`);
    const summaryColumns = new Set(
      (this.#db.prepare("PRAGMA table_info(thread_summaries)").all() as Array<{ name: string }>).map(c => c.name),
    );
    if (!summaryColumns.has("space_id")) {
      this.#db.exec("ALTER TABLE thread_summaries ADD COLUMN space_id TEXT;");
    }
  }

  private runTransaction<T>(fn: () => T): T {
    if (this.#db.isTransaction) return fn();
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

  ensureMainThread(botId: string, accountId: string, now = Date.now()): BotThreadSummary {
    const mainId = botMainThreadId(botId, accountId);
    this.#db
      .prepare(`
        INSERT OR IGNORE INTO bot_threads (
          thread_id, bot_id, account_id, title, is_main, pinned, archived, message_count, last_message_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 1, 1, 0, 0, NULL, ?, ?)
      `)
      .run(mainId, botId, accountId, DEFAULT_MAIN_THREAD_TITLE, now, now);
    return this.getThread(botId, accountId, mainId)!;
  }

  getThread(botId: string, accountId: string, threadId: string): BotThreadSummary | null {
    const row = this.#db
      .prepare(`
        SELECT t.*, s.summary_text
        FROM bot_threads t
        LEFT JOIN thread_summaries s ON s.thread_id = t.thread_id
        WHERE t.thread_id = ? AND t.bot_id = ? AND t.account_id = ?
      `)
      .get(threadId, botId, accountId) as RawThreadRow | undefined;
    return row ? this.visibleThread(row, this.erasing?.(botId, accountId)) : null;
  }

  private visibleThread(row: RawThreadRow, hidden?: string[]) {
    if (hidden?.includes(row.thread_id)) {
      return mapThreadRow({ ...row, summary_text: null, message_count: 0, last_message_at: null });
    }
    return mapThreadRow(row);
  }

  /**
   * Validates that `requestedThreadId` strictly belongs to `(botId, accountId)`.
   * When omitted or equal to main thread ID, ensures main thread exists and returns it.
   * Throws `thread/forbidden` on cross-bot/cross-account tampering and `thread/not-found`
   * when a custom thread ID does not exist.
   */
  resolveOwnedThread(
    botId: string,
    accountId: string,
    requestedThreadId?: string,
    now = Date.now(),
  ): BotThreadSummary {
    const mainId = botMainThreadId(botId, accountId);
    if (!requestedThreadId || requestedThreadId === mainId) {
      return this.ensureMainThread(botId, accountId, now);
    }
    if (!isOwnedBotThreadId(requestedThreadId, botId, accountId)) {
      throw new BotError("thread/forbidden", "thread does not belong to current bot and account scope");
    }
    const thread = this.getThread(botId, accountId, requestedThreadId);
    if (!thread) {
      throw new BotError("thread/not-found", "thread not found");
    }
    return thread;
  }

  listThreads(
    botId: string,
    accountId: string,
    options: { readonly includeArchived?: boolean; readonly limit?: number; readonly now?: number } = {},
  ): BotThreadSummary[] {
    this.ensureMainThread(botId, accountId, options.now ?? Date.now());
    const limit = Math.min(Math.max(1, options.limit ?? BOT_THREAD_MAX_PER_BOT), BOT_THREAD_MAX_PER_BOT);
    const includeArchived = options.includeArchived === true;
    const rows = this.#db
      .prepare(`
        SELECT t.*, s.summary_text
        FROM bot_threads t
        LEFT JOIN thread_summaries s ON s.thread_id = t.thread_id
        WHERE t.bot_id = ? AND t.account_id = ?${includeArchived ? "" : " AND t.archived = 0"}
        ORDER BY t.is_main DESC, t.pinned DESC, COALESCE(t.last_message_at, t.updated_at) DESC, t.created_at DESC
        LIMIT ?
      `)
      .all(botId, accountId, limit) as unknown as RawThreadRow[];
    const hidden = this.erasing?.(botId, accountId);
    return rows.map(row => this.visibleThread(row, hidden));
  }

  countThreads(botId: string, accountId: string): number {
    const row = this.#db
      .prepare("SELECT COUNT(*) AS cnt FROM bot_threads WHERE bot_id = ? AND account_id = ?")
      .get(botId, accountId) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  createThread(
    botId: string,
    accountId: string,
    title?: string,
    maxPerBot = BOT_THREAD_MAX_PER_BOT,
    now = Date.now(),
  ): BotThreadSummary {
    const resolvedTitle = title !== undefined ? title.trim() : DEFAULT_NEW_THREAD_TITLE;
    // An explicit default title is treated like an omitted one, so the thread can still be auto-titled.
    const titleAuto = resolvedTitle === DEFAULT_NEW_THREAD_TITLE ? 1 : 0;
    if (!isBotThreadTitle(resolvedTitle)) {
      throw new BotError("protocol/args-invalid", `invalid thread title (1..${BOT_THREAD_MAX_TITLE} chars)`);
    }
    return this.runTransaction(() => {
      this.ensureMainThread(botId, accountId, now);
      const count = this.countThreads(botId, accountId);
      if (count >= maxPerBot) {
        throw new BotError("thread/limit-exceeded", `maximum ${maxPerBot} threads reached for this bot`);
      }
      const token = randomBytes(12).toString("base64url");
      const threadId = botCustomThreadId(botId, accountId, token);
      this.#db
        .prepare(`
          INSERT INTO bot_threads (
            thread_id, bot_id, account_id, title, is_main, pinned, archived, message_count, last_message_at, created_at, updated_at,
            title_auto
          ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, NULL, ?, ?, ?)
        `)
        .run(threadId, botId, accountId, resolvedTitle, now, now, titleAuto);
      return this.getThread(botId, accountId, threadId)!;
    });
  }

  updateThread(
    botId: string,
    accountId: string,
    threadId: string,
    patch: { readonly title?: string; readonly pinned?: boolean; readonly archived?: boolean },
    now = Date.now(),
  ): BotThreadSummary {
    const current = this.resolveOwnedThread(botId, accountId, threadId, now);
    if (patch.title !== undefined && !isBotThreadTitle(patch.title)) {
      throw new BotError("protocol/args-invalid", "invalid thread title");
    }
    if (current.isMain && patch.archived === true) {
      throw new BotError("thread/cannot-delete-main", "main thread cannot be archived");
    }
    const nextTitle = patch.title !== undefined ? patch.title.trim() : current.title;
    const nextPinned = patch.pinned !== undefined ? patch.pinned : current.pinned;
    const nextArchived = patch.archived !== undefined ? patch.archived : current.archived;

    this.#db
      .prepare(`
        UPDATE bot_threads
        SET title = ?, pinned = ?, archived = ?, updated_at = ?,
          title_auto = CASE WHEN ? THEN 0 ELSE title_auto END
        WHERE thread_id = ? AND bot_id = ? AND account_id = ?
      `)
      .run(
        nextTitle,
        nextPinned ? 1 : 0,
        nextArchived ? 1 : 0,
        now,
        patch.title !== undefined ? 1 : 0,
        threadId,
        botId,
        accountId,
      );
    return this.getThread(botId, accountId, threadId)!;
  }

  /**
   * Titles a custom thread from its earliest usable user message after a completed turn. Applies only while
   * the title is still the default and was never set by the user; returns the updated thread or `null`.
   */
  applyAutoTitle(botId: string, accountId: string, threadId: string, now = Date.now()): BotThreadSummary | null {
    return this.runTransaction(() => {
      const row = this.#db
        .prepare("SELECT is_main, title, title_auto FROM bot_threads WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .get(threadId, botId, accountId) as Pick<RawThreadRow, "is_main" | "title" | "title_auto"> | undefined;
      if (!row || row.is_main === 1 || row.title_auto !== 1 || row.title !== DEFAULT_NEW_THREAD_TITLE) return null;
      const candidates = this.#db
        .prepare(`
          SELECT content FROM thread_history_index
          WHERE thread_id = ? AND bot_id = ? AND account_id = ? AND role = 'user'
          ORDER BY created_at ASC, message_id ASC
          LIMIT ?
        `)
        .all(threadId, botId, accountId, AUTO_TITLE_CANDIDATES) as Array<{ content: string }>;
      let title: string | null = null;
      for (const candidate of candidates) {
        title = deriveThreadTitle(candidate.content);
        if (title) break;
      }
      if (!title || title === DEFAULT_NEW_THREAD_TITLE) return null;
      this.#db
        .prepare("UPDATE bot_threads SET title = ?, updated_at = ? WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .run(title, now, threadId, botId, accountId);
      return this.getThread(botId, accountId, threadId);
    });
  }

  /** Thread message count at the last topic-switch suggestion, or `null` when none since creation or clear. */
  getSuggestionMark(botId: string, accountId: string, threadId: string): number | null {
    const row = this.#db
      .prepare("SELECT suggested_at_count FROM bot_threads WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
      .get(threadId, botId, accountId) as { suggested_at_count: number | null } | undefined;
    return row?.suggested_at_count ?? null;
  }

  markSuggestion(botId: string, accountId: string, threadId: string, messageCount: number): void {
    this.#db
      .prepare("UPDATE bot_threads SET suggested_at_count = ? WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
      .run(messageCount, threadId, botId, accountId);
  }

  // -------------------------------------------------------------------------
  // L3 stage summaries & verbatim history FTS5 index
  // -------------------------------------------------------------------------

  /**
   * Returns the topic's L3 summary. With `space`, only a summary written for exactly that space
   * (or, for `spaceId: null`, an unclassified legacy summary) is returned; without it, only a legacy one.
   */
  getSummary(botId: string, accountId: string, threadId: string, space?: ThreadSpaceFilter): ThreadSummaryRecord | null {
    if (this.erasing?.(botId, accountId).includes(threadId)) return null;
    // Without a space filter only an unclassified legacy summary is returned, so a node that does not
    // route spaces never injects a space summary.
    const row = (space === undefined
      ? this.#db
        .prepare("SELECT * FROM thread_summaries WHERE thread_id = ? AND bot_id = ? AND account_id = ? AND space_id IS NULL")
        .get(threadId, botId, accountId)
      : this.#db
        .prepare("SELECT * FROM thread_summaries WHERE thread_id = ? AND bot_id = ? AND account_id = ? AND space_id IS ?")
        .get(threadId, botId, accountId, space.spaceId)) as RawThreadSummaryRow | undefined;
    if (!row) return null;
    let coveredIds: string[] = [];
    try {
      const parsed = JSON.parse(row.covered_message_ids_json);
      if (Array.isArray(parsed)) coveredIds = parsed.filter((id): id is string => typeof id === "string");
    } catch {
      coveredIds = [];
    }
    return {
      threadId: row.thread_id,
      botId: row.bot_id,
      accountId: row.account_id,
      summaryText: row.summary_text,
      coveredMessageIds: coveredIds,
      coveredUntilTs: row.covered_until_ts,
      coveredCount: row.covered_count,
      estimatedTokens: row.estimated_tokens,
      updatedAt: row.updated_at,
    };
  }

  upsertSummary(record: {
    readonly threadId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly summaryText: string;
    readonly coveredMessageIds: readonly string[];
    readonly coveredUntilTs: number;
    readonly now?: number;
    /** P7 owning space. Omit for legacy topics. */
    readonly spaceId?: string;
  }): ThreadSummaryRecord {
    const now = record.now ?? Date.now();
    const spaceId = record.spaceId ?? null;
    const dedupIds = [...new Set(record.coveredMessageIds)];
    const estimatedTokens = estimateTextTokens(record.summaryText);
    this.#db
      .prepare(`
        INSERT INTO thread_summaries (
          thread_id, bot_id, account_id, summary_text, covered_message_ids_json, covered_until_ts, covered_count, estimated_tokens, updated_at,
          space_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(thread_id) DO UPDATE SET
          space_id = excluded.space_id,
          summary_text = excluded.summary_text,
          covered_message_ids_json = excluded.covered_message_ids_json,
          covered_until_ts = excluded.covered_until_ts,
          covered_count = excluded.covered_count,
          estimated_tokens = excluded.estimated_tokens,
          updated_at = excluded.updated_at
      `)
      .run(
        record.threadId,
        record.botId,
        record.accountId,
        record.summaryText,
        JSON.stringify(dedupIds),
        record.coveredUntilTs,
        dedupIds.length,
        estimatedTokens,
        now,
        spaceId,
      );
    return this.getSummary(record.botId, record.accountId, record.threadId, { spaceId })!;
  }

  indexHistoryMessages(
    botId: string,
    accountId: string,
    threadId: string,
    messages: ReadonlyArray<{
      readonly messageId: string;
      readonly role: string;
      readonly content: string;
      readonly createdAt: number;
    }>,
    now = Date.now(),
    space?: { readonly spaceId: string; readonly contextId: string },
  ): void {
    if (messages.length === 0) return;
    if (space && (!space.spaceId || !space.contextId)) {
      throw new BotError("protocol/args-invalid", "space history requires spaceId and contextId");
    }
    this.runTransaction(() => {
      // A message ID keeps its first owner; a later write from another space or context cannot relabel it.
      const owner = this.#db.prepare("SELECT bot_id, account_id, thread_id, space_id, context_id FROM thread_history_index WHERE message_id = ?");
      const insertIdx = this.#db.prepare(`
        INSERT INTO thread_history_index (message_id, thread_id, bot_id, account_id, role, content, created_at, space_id, context_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(message_id) DO UPDATE SET content = excluded.content
      `);
      const delFts = this.#db.prepare("DELETE FROM thread_history_fts WHERE message_id = ?");
      const insFts = this.#db.prepare(`
        INSERT INTO thread_history_fts (message_id, thread_id, bot_id, account_id, content)
        VALUES (?, ?, ?, ?, ?)
      `);

      let latestTs = 0;
      for (const msg of messages) {
        const text = msg.content.trim();
        if (!text) continue;
        const prior = owner.get(msg.messageId) as
          | { bot_id: string; account_id: string; thread_id: string; space_id: string | null; context_id: string | null }
          | undefined;
        if (prior && (prior.bot_id !== botId || prior.account_id !== accountId || prior.thread_id !== threadId ||
            prior.space_id !== (space?.spaceId ?? null) || prior.context_id !== (space?.contextId ?? null))) {
          throw new BotError("permission/denied", "history message belongs to another scope");
        }
        insertIdx.run(msg.messageId, threadId, botId, accountId, msg.role, text, msg.createdAt,
          space?.spaceId ?? null, space?.contextId ?? null);
        delFts.run(msg.messageId);
        insFts.run(msg.messageId, threadId, botId, accountId, text);
        if (msg.createdAt > latestTs) latestTs = msg.createdAt;
      }

      const countRow = this.#db
        .prepare("SELECT COUNT(*) AS cnt, MAX(created_at) AS last_ts FROM thread_history_index WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .get(threadId, botId, accountId) as { cnt: number; last_ts: number | null };
      const current = this.getThread(botId, accountId, threadId);
      if (current) {
        this.#db
          .prepare(`
            UPDATE bot_threads
            SET message_count = ?, last_message_at = ?, updated_at = ?
            WHERE thread_id = ? AND bot_id = ? AND account_id = ?
          `)
          .run(
            Number(countRow?.cnt ?? current.messageCount),
            countRow?.last_ts ?? (latestTs || current.lastMessageAt),
            now,
            threadId,
            botId,
            accountId,
          );
      }
    });
  }

  /**
   * Read-only full-text search over earlier verbatim messages stored in `thread_history_index`,
   * strictly isolated by `(botId, accountId)` and optionally narrowed to a single `threadId`.
   */
  searchHistory(params: {
    readonly botId: string;
    readonly accountId: string;
    readonly query: string;
    readonly threadId?: string;
    readonly limit?: number;
    /**
     * P7 space filter. Without it only legacy rows are searched, so a node that does not route
     * spaces never reads space-owned history.
     */
    readonly space?: ThreadSpaceFilter;
  }): ThreadHistorySearchHit[] {
    const space = params.space;
    if (space && space.spaceId === null && !space.contextId) {
      throw new BotError("protocol/args-invalid", "legacy history search requires one context");
    }
    const limit = Math.min(Math.max(1, params.limit ?? 8), 25);
    const { ftsTerms, likeTerms } = extractSearchTerms(params.query);
    const out: ThreadHistorySearchHit[] = [];
    const seen = new Set<string>();
    const add = (row: {
      message_id: string;
      thread_id: string;
      role: string;
      content: string;
      created_at: number;
    }) => {
      if (seen.has(row.message_id) || out.length >= limit) return;
      seen.add(row.message_id);
      out.push({
        messageId: row.message_id,
        threadId: row.thread_id,
        role: row.role,
        content: row.content,
        createdAt: row.created_at,
      });
    };

    // Filter before LIMIT so a fenced hit cannot displace unrelated topics.
    const hidden = this.erasing?.(params.botId, params.accountId);
    const excludeHidden = (conds: string[], args: Array<string | number>) => {
      if (!hidden?.length) return;
      conds.push('h.thread_id NOT IN (SELECT value FROM json_each(?))');
      args.push(JSON.stringify(hidden));
    };
    const ftsQuery = buildFts5OrQuery(ftsTerms);
    if (ftsQuery) {
      const conds = ["h.bot_id = ?", "h.account_id = ?"];
      const args: Array<string | number> = [ftsQuery, params.botId, params.accountId];
      if (params.threadId) {
        conds.push("h.thread_id = ?");
        args.push(params.threadId);
      }
      this.#spaceConditions("h.", space, conds, args);
      excludeHidden(conds, args);
      const rows = this.#db
        .prepare(`
          SELECT h.message_id, h.thread_id, h.role, h.content, h.created_at
          FROM thread_history_fts f
          JOIN thread_history_index h ON h.message_id = f.message_id
          WHERE thread_history_fts MATCH ? AND ${conds.join(" AND ")}
          ORDER BY bm25(thread_history_fts), h.created_at DESC
          LIMIT ?
        `)
        .all(...args, limit) as Array<{
        message_id: string;
        thread_id: string;
        role: string;
        content: string;
        created_at: number;
      }>;
      for (const r of rows) add(r);
    }

    if (out.length < limit && likeTerms.length > 0) {
      const likeClauses = likeTerms.map(() => "content LIKE ? ESCAPE '\\'");
      const likeArgs = likeTerms.map(t => `%${escapeSqlLike(t)}%`);
      const conds = ["bot_id = ?", "account_id = ?"];
      const args: Array<string | number> = [params.botId, params.accountId];
      if (params.threadId) {
        conds.push("thread_id = ?");
        args.push(params.threadId);
      }
      this.#spaceConditions("", space, conds, args);
      excludeHidden(conds, args);
      conds.push(`(${likeClauses.join(" OR ")})`);
      const rows = this.#db
        .prepare(`
          SELECT message_id, thread_id, role, content, created_at
          FROM thread_history_index h
          WHERE ${conds.join(" AND ")}
          ORDER BY created_at DESC
          LIMIT ?
        `)
        .all(...args, ...likeArgs, limit) as Array<{
        message_id: string;
        thread_id: string;
        role: string;
        content: string;
        created_at: number;
      }>;
      for (const r of rows) add(r);
    }

    return out;
  }

  #spaceConditions(prefix: string, space: ThreadSpaceFilter | undefined, conds: string[], args: Array<string | number>): void {
    if (!space || space.spaceId === null) {
      conds.push(`${prefix}space_id IS NULL`);
      if (space?.contextId) {
        conds.push(`${prefix}thread_id = ?`);
        args.push(space.contextId);
      }
      return;
    }
    conds.push(`${prefix}space_id = ?`, `${prefix}context_id IS NOT NULL`);
    args.push(space.spaceId);
    if (space.contextId) {
      conds.push(`${prefix}context_id = ?`);
      args.push(space.contextId);
    }
  }

  /**
   * Clears L3 summary and verbatim search index for a single thread while keeping
   * the thread record itself and ALL L1/L2 memories intact.
   */
  clearThreadData(botId: string, accountId: string, threadId: string, now = Date.now()): {
    readonly thread: BotThreadSummary;
    readonly clearedIndexCount: number;
  } {
    return this.runTransaction(() => {
      this.resolveOwnedThread(botId, accountId, threadId, now);
      const indexed = this.#db
        .prepare("SELECT message_id FROM thread_history_index WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .all(threadId, botId, accountId) as Array<{ message_id: string }>;
      this.#db
        .prepare("DELETE FROM thread_summaries WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .run(threadId, botId, accountId);
      this.#db
        .prepare("DELETE FROM thread_history_index WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .run(threadId, botId, accountId);
      const delFts = this.#db.prepare("DELETE FROM thread_history_fts WHERE message_id = ?");
      for (const row of indexed) delFts.run(row.message_id);
      this.#db
        .prepare(`
          UPDATE bot_threads
          SET message_count = 0, last_message_at = NULL, suggested_at_count = NULL, updated_at = ?
          WHERE thread_id = ? AND bot_id = ? AND account_id = ?
        `)
        .run(now, threadId, botId, accountId);
      this.onClear?.(botId, accountId, threadId);
      return {
        thread: this.getThread(botId, accountId, threadId)!,
        clearedIndexCount: indexed.length,
      };
    });
  }

  deleteThreadRecord(botId: string, accountId: string, threadId: string, now = Date.now()): void {
    this.runTransaction(() => {
      const current = this.resolveOwnedThread(botId, accountId, threadId, now);
      if (current.isMain) {
        throw new BotError("thread/cannot-delete-main", "main thread cannot be deleted; clear its context instead");
      }
      const indexed = this.#db
        .prepare("SELECT message_id FROM thread_history_index WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .all(threadId, botId, accountId) as Array<{ message_id: string }>;
      this.#db
        .prepare("DELETE FROM thread_summaries WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .run(threadId, botId, accountId);
      this.#db
        .prepare("DELETE FROM thread_history_index WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .run(threadId, botId, accountId);
      const delFts = this.#db.prepare("DELETE FROM thread_history_fts WHERE message_id = ?");
      for (const row of indexed) delFts.run(row.message_id);
      this.#db
        .prepare("DELETE FROM bot_threads WHERE thread_id = ? AND bot_id = ? AND account_id = ?")
        .run(threadId, botId, accountId);
      this.onClear?.(botId, accountId, threadId);
    });
  }

  /** Exact owner lookup of one indexed message, e.g. to verify the source space of a transfer. */
  getIndexedMessage(botId: string, accountId: string, messageId: string): {
    readonly messageId: string;
    readonly threadId: string;
    readonly role: string;
    readonly content: string;
    readonly createdAt: number;
    readonly spaceId: string | null;
    readonly contextId: string | null;
  } | null {
    const row = this.#db
      .prepare(`SELECT message_id, thread_id, role, content, created_at, space_id, context_id
        FROM thread_history_index WHERE message_id = ? AND bot_id = ? AND account_id = ?`)
      .get(messageId, botId, accountId) as {
        message_id: string; thread_id: string; role: string; content: string; created_at: number;
        space_id: string | null; context_id: string | null;
      } | undefined;
    return row && !this.erasing?.(botId, accountId).includes(row.thread_id) ? {
      messageId: row.message_id, threadId: row.thread_id, role: row.role, content: row.content,
      createdAt: row.created_at, spaceId: row.space_id, contextId: row.context_id,
    } : null;
  }

  /**
   * Removes the verbatim index of one P7 temporary context. Temporary contexts index their messages
   * under `thread_id = context_id`, so they never count toward or title the display topic.
   */
  clearContextHistory(botId: string, accountId: string, contextId: string): number {
    return this.runTransaction(() => {
      const indexed = this.#db
        .prepare("SELECT message_id FROM thread_history_index WHERE thread_id = ? AND context_id = ? AND bot_id = ? AND account_id = ?")
        .all(contextId, contextId, botId, accountId) as Array<{ message_id: string }>;
      this.#db
        .prepare("DELETE FROM thread_history_index WHERE thread_id = ? AND context_id = ? AND bot_id = ? AND account_id = ?")
        .run(contextId, contextId, botId, accountId);
      const delFts = this.#db.prepare("DELETE FROM thread_history_fts WHERE message_id = ?");
      for (const row of indexed) delFts.run(row.message_id);
      return indexed.length;
    });
  }

  listAllThreadIdsForBot(botId: string, accountId: string): string[] {
    const rows = this.#db
      .prepare("SELECT thread_id FROM bot_threads WHERE bot_id = ? AND account_id = ?")
      .all(botId, accountId) as Array<{ thread_id: string }>;
    return rows.map(r => r.thread_id);
  }

  purgeBotThreads(botId: string, accountId: string): void {
    this.runTransaction(() => {
      const indexed = this.#db
        .prepare("SELECT message_id FROM thread_history_index WHERE bot_id = ? AND account_id = ?")
        .all(botId, accountId) as Array<{ message_id: string }>;
      this.#db.prepare("DELETE FROM thread_summaries WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      this.#db.prepare("DELETE FROM thread_history_index WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
      const delFts = this.#db.prepare("DELETE FROM thread_history_fts WHERE message_id = ?");
      for (const row of indexed) delFts.run(row.message_id);
      this.#db.prepare("DELETE FROM bot_threads WHERE bot_id = ? AND account_id = ?").run(botId, accountId);
    });
  }

  purgeAccountThreads(accountId: string): void {
    this.runTransaction(() => {
      const indexed = this.#db
        .prepare("SELECT message_id FROM thread_history_index WHERE account_id = ?")
        .all(accountId) as Array<{ message_id: string }>;
      this.#db.prepare("DELETE FROM thread_summaries WHERE account_id = ?").run(accountId);
      this.#db.prepare("DELETE FROM thread_history_index WHERE account_id = ?").run(accountId);
      const delFts = this.#db.prepare("DELETE FROM thread_history_fts WHERE message_id = ?");
      for (const row of indexed) delFts.run(row.message_id);
      this.#db.prepare("DELETE FROM bot_threads WHERE account_id = ?").run(accountId);
    });
  }
}

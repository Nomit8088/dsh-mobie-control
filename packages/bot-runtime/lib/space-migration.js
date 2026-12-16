import { createHash } from "node:crypto";
import { BOT_MEMORY_DEFAULT_LIMIT, BOT_MEMORY_MAX_LIST_LIMIT, BotError, isBotMemoryId, } from "@dsh-mobile/protocol";
import { spaceMemoryPartition } from "./memory-store.js";
import { BotSpaceMemory, GLOBAL_MEMORY_CATEGORIES, SPACE_MEMORY_TABLES } from "./space-memory.js";
import { scopeDenied } from "./space-scope.js";
/**
 * P7 owner-initiated classification of legacy L1/L2 memories (`account_memories`, `bot_memories`).
 *
 * Nothing is classified automatically. A batch moves the selected legacy rows into the space tables
 * of {@link BotSpaceMemory} in one transaction, so they are never visible twice, and keeps the exact
 * legacy rows in a journal (`space_memory_batches`, `space_memory_batch_items`) for undo.
 *
 * - All-or-nothing: any missing, foreign, slot-conflicting or over-limit item aborts the whole batch.
 * - Idempotent by `batchId` within one account + Bot: the same canonical arguments return the stored
 *   result without re-applying; different arguments are rejected.
 * - `global` needs the owner's explicit action (`explicitSourceId`), stored as `owner_classify` evidence,
 *   and accepts only preference and rule items.
 * - Bot and account purges must call {@link purgeSpaceMigrationJournal}: the journal holds legacy text.
 * - Undo restores the legacy rows byte-for-byte and is refused once a moved copy changed.
 */
export const LEGACY_MEMORY_TABLES = { account: "account_memories", bot: "bot_memories" };
/** Upper bound of memory IDs in one classification batch. */
export const SPACE_MIGRATION_MAX_BATCH = 100;
const BATCH_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MEMORY_COLUMNS = ["memory_id", "account_id", "category", "slot_key", "content", "tags_json", "pinned", "locked", "source",
    "confidence", "created_at", "updated_at"];
function id(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value;
}
function invalid(detail) {
    return new BotError("protocol/args-invalid", detail);
}
/** No dedicated conflict code exists for memories; `memory/locked` is the closest refusal. */
function conflict(detail) {
    return new BotError("memory/locked", `memory/conflict: ${detail}`);
}
function digest(value) {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function parseTags(tagsJson) {
    try {
        const parsed = JSON.parse(tagsJson);
        return Array.isArray(parsed) ? parsed.filter((tag) => typeof tag === "string") : [];
    }
    catch {
        return [];
    }
}
/** FTS `tags` column, written the same way as {@link BotMemoryStore}. */
function tagsText(tagsJson) {
    return parseTags(tagsJson).join(" ");
}
function rowValues(row, withBot) {
    const values = MEMORY_COLUMNS.map(column => row[column]);
    if (withBot)
        values.splice(1, 0, row.bot_id);
    return values;
}
/** Canonical comparable form of a row, independent of SQLite column order. */
function canonicalRow(row) {
    return [row.bot_id ?? null, ...MEMORY_COLUMNS.map(column => row[column] ?? null)];
}
const JOURNAL_TABLES = ["space_memory_batches", "space_memory_batch_items"];
/** Batch journal, keyed by owner. Items hold the exact legacy rows needed for undo. */
const JOURNAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS space_memory_batches (
    account_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    batch_id TEXT NOT NULL,
    args_digest TEXT NOT NULL,
    target_level TEXT NOT NULL CHECK (target_level IN ('global', 'space')),
    space_id TEXT,
    explicit_source_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('applied', 'undone')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    changed INTEGER NOT NULL,
    undo_revision INTEGER,
    created_at INTEGER NOT NULL,
    undone_at INTEGER,
    PRIMARY KEY (account_id, bot_id, batch_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS space_memory_batch_items (
    account_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    batch_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    source_level TEXT NOT NULL CHECK (source_level IN ('account', 'bot')),
    legacy_row_json TEXT NOT NULL,
    moved_digest TEXT NOT NULL,
    PRIMARY KEY (account_id, bot_id, batch_id, memory_id)
  ) STRICT;
`;
/**
 * Deletes the classification journal of one Bot (`botId`) or of every Bot (`null`) for an account,
 * including the legacy text kept for undo. Creates nothing when the journal was never used.
 * Returns the number of deleted batches.
 */
export function purgeSpaceMigrationJournal(db, botId, accountId) {
    const present = db.prepare(`SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name IN (${JOURNAL_TABLES.map(() => "?").join(", ")})`)
        .get(...JOURNAL_TABLES);
    if (Number(present.cnt) !== JOURNAL_TABLES.length)
        return 0;
    const where = botId === null ? "account_id = ?" : "account_id = ? AND bot_id = ?";
    const args = botId === null ? [accountId] : [accountId, botId];
    db.prepare(`DELETE FROM space_memory_batch_items WHERE ${where}`).run(...args);
    return Number(db.prepare(`DELETE FROM space_memory_batches WHERE ${where}`).run(...args).changes);
}
export class BotSpaceMigration {
    #db;
    #router;
    #policy;
    #maxPerScope;
    #now;
    constructor(db, deps) {
        this.#db = db;
        this.#router = deps.router;
        this.#policy = deps.policy;
        this.#maxPerScope = deps.maxPerScope ?? BOT_MEMORY_DEFAULT_LIMIT;
        this.#now = deps.now ?? Date.now;
        // Ensures the space tables and evidence table exist on this connection.
        new BotSpaceMemory(db);
        this.#migrateJournal();
        this.#db.exec(JOURNAL_SCHEMA);
    }
    /**
     * Early P7 builds keyed batches by `batch_id` alone. Rebuild those journal tables keyed by owner,
     * so one account can neither probe nor squat another account's batch IDs. Rows are kept.
     */
    #migrateJournal() {
        const columns = this.#db.prepare("PRAGMA table_info(space_memory_batches)").all();
        if (columns.length === 0 || columns.some(column => column.name === "account_id" && column.pk > 0))
            return;
        this.#transaction(() => {
            this.#db.exec(`
        ALTER TABLE space_memory_batches RENAME TO space_memory_batches_v1;
        ALTER TABLE space_memory_batch_items RENAME TO space_memory_batch_items_v1;
        DROP INDEX IF EXISTS idx_space_memory_batches_owner;
        ${JOURNAL_SCHEMA}
        INSERT INTO space_memory_batches (account_id, bot_id, batch_id, args_digest, target_level, space_id, explicit_source_id, state,
          revision, changed, undo_revision, created_at, undone_at)
        SELECT account_id, bot_id, batch_id, args_digest, target_level, space_id, explicit_source_id, state,
          revision, changed, undo_revision, created_at, undone_at FROM space_memory_batches_v1;
        INSERT INTO space_memory_batch_items (account_id, bot_id, batch_id, memory_id, source_level, legacy_row_json, moved_digest)
        SELECT b.account_id, b.bot_id, i.batch_id, i.memory_id, i.source_level, i.legacy_row_json, i.moved_digest
        FROM space_memory_batch_items_v1 i JOIN space_memory_batches_v1 b ON b.batch_id = i.batch_id;
        DROP TABLE space_memory_batch_items_v1;
        DROP TABLE space_memory_batches_v1;
      `);
        });
    }
    /**
     * Unclassified legacy items of the owner for the App's classification screen. Display only:
     * the result must never be added to a prompt or tool output.
     */
    preview(current, options = {}) {
        const actor = this.#owner(current);
        const limit = Math.min(Math.max(1, options.limit ?? 100), BOT_MEMORY_MAX_LIST_LIMIT);
        const offset = Math.max(0, options.offset ?? 0);
        const union = `
      SELECT 'account' AS level, memory_id, category, slot_key, content, tags_json, pinned, locked, created_at, updated_at
        FROM ${LEGACY_MEMORY_TABLES.account} WHERE account_id = ?
      UNION ALL
      SELECT 'bot' AS level, memory_id, category, slot_key, content, tags_json, pinned, locked, created_at, updated_at
        FROM ${LEGACY_MEMORY_TABLES.bot} WHERE account_id = ? AND bot_id = ?`;
        const args = [actor.accountId, actor.accountId, actor.botId];
        const total = Number(this.#db.prepare(`SELECT COUNT(*) AS cnt FROM (${union})`).get(...args).cnt);
        const rows = this.#db.prepare(`${union} ORDER BY updated_at DESC, memory_id ASC LIMIT ? OFFSET ?`)
            .all(...args, limit, offset);
        return {
            total,
            items: rows.map(row => ({
                memoryId: row.memory_id,
                level: row.level,
                category: row.category,
                ...(row.slot_key ? { key: row.slot_key } : {}),
                content: row.content,
                tags: parseTags(row.tags_json),
                pinned: row.pinned === 1,
                locked: row.locked === 1,
                createdAt: row.created_at,
                updatedAt: row.updated_at,
            })),
        };
    }
    /** Moves legacy items to one space or to the global preferences, all or nothing. */
    classify(current, input) {
        const actor = this.#owner(current);
        const args = this.#canonical(actor, input);
        if (args.targetLevel === "space" && !this.#router.allowedSpace(actor, args.spaceId))
            throw scopeDenied();
        const argsDigest = digest(args);
        return this.#transaction(() => {
            const prior = this.#batch(actor, input.batchId);
            if (prior) {
                if (prior.args_digest !== argsDigest) {
                    throw invalid("batchId already bound to different arguments");
                }
                if (prior.state !== "applied")
                    throw conflict("batch was undone");
                return { revision: prior.revision, changed: prior.changed };
            }
            const global = args.targetLevel === "global";
            const table = global ? SPACE_MEMORY_TABLES.account : SPACE_MEMORY_TABLES.bot;
            const partition = global ? null : spaceMemoryPartition(actor.botId, args.spaceId);
            const sources = args.memoryIds.map(memoryId => this.#legacyRow(actor, memoryId));
            if (global && !sources.every(({ row }) => GLOBAL_MEMORY_CATEGORIES.includes(row.category))) {
                throw scopeDenied("scope/denied: global items are preferences or rules");
            }
            // Validate everything before the first write.
            const keys = new Set();
            for (const { row } of sources) {
                if (this.#exists(SPACE_MEMORY_TABLES.account, row.memory_id) || this.#exists(SPACE_MEMORY_TABLES.bot, row.memory_id)) {
                    throw conflict("memoryId already classified");
                }
                if (row.slot_key === null)
                    continue;
                if (keys.has(row.slot_key))
                    throw conflict("batch contains the same slot key twice");
                keys.add(row.slot_key);
                const taken = global
                    ? this.#db.prepare(`SELECT 1 FROM ${table} WHERE account_id = ? AND slot_key = ?`).get(actor.accountId, row.slot_key)
                    : this.#db.prepare(`SELECT 1 FROM ${table} WHERE account_id = ? AND bot_id = ? AND slot_key = ?`)
                        .get(actor.accountId, partition, row.slot_key);
                if (taken)
                    throw conflict("target already has this slot key");
            }
            const count = global
                ? this.#db.prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE account_id = ?`).get(actor.accountId)
                : this.#db.prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE account_id = ? AND bot_id = ?`)
                    .get(actor.accountId, partition);
            if (Number(count.cnt) + sources.length > this.#maxPerScope) {
                throw new BotError("memory/limit-exceeded", `memory limit (${this.#maxPerScope}) reached for ${args.targetLevel} scope`);
            }
            const now = this.#now();
            const revision = this.#nextRevision(actor);
            this.#db.prepare(`
        INSERT INTO space_memory_batches (batch_id, account_id, bot_id, args_digest, target_level, space_id, explicit_source_id,
          state, revision, changed, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?, ?)
      `).run(input.batchId, actor.accountId, actor.botId, argsDigest, args.targetLevel, args.spaceId, args.explicitSourceId, revision, sources.length, now);
            const journal = this.#db.prepare(`
        INSERT INTO space_memory_batch_items (account_id, bot_id, batch_id, memory_id, source_level, legacy_row_json, moved_digest)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
            for (const { level, row } of sources) {
                const moved = { ...row };
                if (global)
                    delete moved.bot_id;
                else
                    moved.bot_id = partition;
                this.#insert(table, moved);
                this.#delete(LEGACY_MEMORY_TABLES[level], row.memory_id);
                if (global) {
                    this.#db.prepare(`
            INSERT INTO space_global_evidence (memory_id, account_id, kind, source_id, created_at) VALUES (?, ?, 'owner_classify', ?, ?)
          `).run(row.memory_id, actor.accountId, args.explicitSourceId, now);
                }
                journal.run(actor.accountId, actor.botId, input.batchId, row.memory_id, level, JSON.stringify(row), digest(canonicalRow(moved)));
            }
            return { revision, changed: sources.length };
        });
    }
    /** Restores the exact legacy rows of an applied batch and removes the moved copies. */
    undo(current, input) {
        const actor = this.#owner(current);
        if (typeof input?.batchId !== "string" || !BATCH_ID_RE.test(input.batchId))
            throw invalid("invalid batchId");
        return this.#transaction(() => {
            const batch = this.#batch(actor, input.batchId);
            if (!batch) {
                throw new BotError("memory/not-found", "classification batch not found");
            }
            if (batch.state === "undone")
                return { revision: batch.undo_revision, changed: batch.changed };
            if (batch.target_level === "space" && !this.#router.allowedSpace(actor, batch.space_id))
                throw scopeDenied();
            const global = batch.target_level === "global";
            const table = global ? SPACE_MEMORY_TABLES.account : SPACE_MEMORY_TABLES.bot;
            const items = this.#db.prepare("SELECT * FROM space_memory_batch_items WHERE account_id = ? AND bot_id = ? AND batch_id = ? ORDER BY memory_id").all(actor.accountId, actor.botId, input.batchId);
            const restores = items.map(item => ({ item, legacy: JSON.parse(item.legacy_row_json) }));
            for (const { item, legacy } of restores) {
                const moved = this.#db.prepare(`SELECT * FROM ${table} WHERE memory_id = ? AND account_id = ?`)
                    .get(item.memory_id, actor.accountId);
                if (!moved || digest(canonicalRow(moved)) !== item.moved_digest)
                    throw conflict("classified item changed since the batch");
                if (global) {
                    const evidence = this.#db.prepare("SELECT kind, source_id FROM space_global_evidence WHERE memory_id = ? AND account_id = ?")
                        .get(item.memory_id, actor.accountId);
                    if (evidence?.kind !== "owner_classify" || evidence.source_id !== batch.explicit_source_id) {
                        throw conflict("classified item changed since the batch");
                    }
                }
                const legacyTable = LEGACY_MEMORY_TABLES[item.source_level];
                if (this.#exists(legacyTable, item.memory_id))
                    throw conflict("legacy memoryId is in use again");
                if (legacy.slot_key !== null) {
                    const taken = item.source_level === "account"
                        ? this.#db.prepare(`SELECT 1 FROM ${legacyTable} WHERE account_id = ? AND slot_key = ?`).get(legacy.account_id, legacy.slot_key)
                        : this.#db.prepare(`SELECT 1 FROM ${legacyTable} WHERE account_id = ? AND bot_id = ? AND slot_key = ?`)
                            .get(legacy.account_id, legacy.bot_id, legacy.slot_key);
                    if (taken)
                        throw conflict("legacy slot key is in use again");
                }
            }
            for (const { item, legacy } of restores) {
                this.#delete(table, item.memory_id);
                if (global)
                    this.#db.prepare("DELETE FROM space_global_evidence WHERE memory_id = ? AND account_id = ?").run(item.memory_id, actor.accountId);
                this.#insert(LEGACY_MEMORY_TABLES[item.source_level], legacy);
            }
            const revision = this.#nextRevision(actor);
            this.#db.prepare(`UPDATE space_memory_batches SET state = 'undone', undo_revision = ?, undone_at = ?
        WHERE account_id = ? AND bot_id = ? AND batch_id = ?`).run(revision, this.#now(), actor.accountId, actor.botId, input.batchId);
            return { revision, changed: batch.changed };
        });
    }
    /** The live actor must be the Bot owner in a private, non-group topic under a matching policy. */
    #owner(current) {
        const actor = current();
        if (!actor || ![actor.platformId, actor.nodeId, actor.accountId, actor.botId, actor.threadId, actor.sessionId].every(id) ||
            actor.threadId.startsWith("group:") || actor.private !== true)
            throw scopeDenied();
        const policy = this.#policy(actor.accountId, actor.botId);
        if (!policy || policy.platformId !== actor.platformId || policy.nodeId !== actor.nodeId || policy.accountId !== actor.accountId ||
            policy.botId !== actor.botId || policy.ownerAccountId !== actor.accountId)
            throw scopeDenied();
        return actor;
    }
    #canonical(actor, input) {
        if (!input || typeof input.batchId !== "string" || !BATCH_ID_RE.test(input.batchId))
            throw invalid("invalid batchId");
        if (!Array.isArray(input.memoryIds) || input.memoryIds.length === 0 || input.memoryIds.length > SPACE_MIGRATION_MAX_BATCH ||
            !input.memoryIds.every(isBotMemoryId))
            throw invalid("invalid memoryIds");
        const memoryIds = [...new Set(input.memoryIds)].sort();
        if (memoryIds.length !== input.memoryIds.length)
            throw invalid("duplicate memoryIds");
        if (input.targetLevel !== "global" && input.targetLevel !== "space")
            throw invalid("invalid targetLevel");
        if (input.explicitSourceId !== undefined && !id(input.explicitSourceId))
            throw invalid("invalid explicitSourceId");
        if (input.targetLevel === "space" && !id(input.spaceId))
            throw invalid("space classification requires spaceId");
        if (input.targetLevel === "global") {
            if (input.spaceId !== undefined)
                throw invalid("global classification takes no spaceId");
            // Only an explicit owner action can create global preferences.
            if (input.explicitSourceId === undefined)
                throw scopeDenied("scope/denied: global preference requires an explicit owner action");
        }
        return {
            accountId: actor.accountId,
            botId: actor.botId,
            targetLevel: input.targetLevel,
            spaceId: input.targetLevel === "space" ? input.spaceId : null,
            explicitSourceId: input.explicitSourceId ?? null,
            memoryIds,
        };
    }
    /** Legacy L1 of the account, or L2 of this exact Bot. Anything else is reported as not found. */
    #legacyRow(actor, memoryId) {
        const account = this.#db.prepare(`SELECT * FROM ${LEGACY_MEMORY_TABLES.account} WHERE memory_id = ? AND account_id = ?`)
            .get(memoryId, actor.accountId);
        if (account)
            return { level: "account", row: { ...account } };
        const bot = this.#db.prepare(`SELECT * FROM ${LEGACY_MEMORY_TABLES.bot} WHERE memory_id = ? AND account_id = ? AND bot_id = ?`)
            .get(memoryId, actor.accountId, actor.botId);
        if (bot)
            return { level: "bot", row: { ...bot } };
        throw new BotError("memory/not-found", "memory item not found");
    }
    #exists(table, memoryId) {
        return this.#db.prepare(`SELECT 1 FROM ${table} WHERE memory_id = ?`).get(memoryId) !== undefined;
    }
    #insert(table, row) {
        const withBot = row.bot_id !== undefined && row.bot_id !== null;
        const columns = withBot ? ["memory_id", "bot_id", ...MEMORY_COLUMNS.slice(1)] : [...MEMORY_COLUMNS];
        this.#db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
            .run(...rowValues(row, withBot));
        this.#db.prepare(`DELETE FROM ${table}_fts WHERE memory_id = ?`).run(row.memory_id);
        if (withBot) {
            this.#db.prepare(`INSERT INTO ${table}_fts (memory_id, bot_id, account_id, slot_key, content, tags) VALUES (?, ?, ?, ?, ?, ?)`)
                .run(row.memory_id, row.bot_id, row.account_id, row.slot_key ?? "", row.content, tagsText(row.tags_json));
        }
        else {
            this.#db.prepare(`INSERT INTO ${table}_fts (memory_id, account_id, slot_key, content, tags) VALUES (?, ?, ?, ?, ?)`)
                .run(row.memory_id, row.account_id, row.slot_key ?? "", row.content, tagsText(row.tags_json));
        }
    }
    #delete(table, memoryId) {
        this.#db.prepare(`DELETE FROM ${table} WHERE memory_id = ?`).run(memoryId);
        this.#db.prepare(`DELETE FROM ${table}_fts WHERE memory_id = ?`).run(memoryId);
    }
    #batch(actor, batchId) {
        return this.#db.prepare("SELECT * FROM space_memory_batches WHERE account_id = ? AND bot_id = ? AND batch_id = ?")
            .get(actor.accountId, actor.botId, batchId);
    }
    /** Monotonic classification revision per account + Bot; undo also takes a new revision. */
    #nextRevision(actor) {
        const row = this.#db.prepare(`
      SELECT MAX(MAX(revision), COALESCE(MAX(undo_revision), 0)) AS rev FROM space_memory_batches WHERE account_id = ? AND bot_id = ?
    `).get(actor.accountId, actor.botId);
        return Number(row?.rev ?? 0) + 1;
    }
    #transaction(fn) {
        this.#db.exec("BEGIN IMMEDIATE;");
        try {
            const result = fn();
            this.#db.exec("COMMIT;");
            return result;
        }
        catch (error) {
            this.#db.exec("ROLLBACK;");
            throw error;
        }
    }
}

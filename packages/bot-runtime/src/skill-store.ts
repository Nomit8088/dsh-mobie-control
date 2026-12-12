import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_SKILL_DEFAULT_MAX_PER_ACCOUNT,
  BotError,
  type BotPrivateSkillSource,
} from "@dsh-mobile/protocol";

import type { BotManagedSpace } from "./config.ts";

export interface ManagedChoice {
  slug: string;
  skillId: string;
  enabled: boolean;
  revision: number;
}

export interface StoredAccountSkill {
  readonly skillId: string;
  readonly accountId: string;
  readonly slug: string;
  readonly source: BotPrivateSkillSource;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly requiredConnectors: readonly string[];
  readonly version?: string;
  readonly content: string;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AccountSkillUpsertRecord {
  readonly slug: string;
  readonly source: BotPrivateSkillSource;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly requiredConnectors: readonly string[];
  readonly version?: string;
  readonly content: string;
  readonly expectedRevision?: number;
}

interface RawSkillRow {
  skill_id: string;
  account_id: string;
  slug: string;
  source: BotPrivateSkillSource;
  name: string;
  description: string;
  tags_json: string;
  required_connectors_json: string;
  version: string | null;
  content: string;
  revision: number;
  created_at: number;
  updated_at: number;
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function mapSkillRow(row: RawSkillRow): StoredAccountSkill {
  return {
    skillId: row.skill_id,
    accountId: row.account_id,
    slug: row.slug,
    source: row.source,
    name: row.name,
    description: row.description,
    tags: parseJsonStringArray(row.tags_json),
    requiredConnectors: parseJsonStringArray(row.required_connectors_json),
    ...(row.version ? { version: row.version } : {}),
    content: row.content,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * SQLite store for per-account private read-only Skills (`account_skills`),
 * strictly isolated by `accountId`. Includes `source: 'manual' | 'obsidian'`
 * and `syncObsidianSkills` contract reserved for Phase 2 Obsidian Vault sync.
 */
export class BotSkillStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS managed_skill_choices (
        account_id TEXT NOT NULL, bot_id TEXT NOT NULL, space_id TEXT NOT NULL,
        slug TEXT NOT NULL, skill_id TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY (account_id, bot_id, space_id, skill_id),
        UNIQUE (account_id, bot_id, space_id, slug)
      );
      CREATE TABLE IF NOT EXISTS account_skills (
        skill_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'obsidian')),
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        required_connectors_json TEXT NOT NULL DEFAULT '[]',
        version TEXT,
        content TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (account_id, slug)
      );

      CREATE INDEX IF NOT EXISTS idx_account_skills_owner
        ON account_skills (account_id, updated_at DESC);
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

  managedChoices(space: BotManagedSpace): Map<string, ManagedChoice> {
    const rows = this.#db.prepare(`SELECT slug, skill_id, enabled, revision FROM managed_skill_choices
      WHERE account_id=? AND bot_id=? AND space_id=?`).all(space.accountId, space.botId, space.spaceId);
    return new Map(rows.map(row => {
      const slug = String(row.slug);
      return [slug, { slug, skillId: String(row.skill_id), enabled: !!row.enabled, revision: Number(row.revision) }];
    }));
  }

  setManagedChoice(space: BotManagedSpace, choice: ManagedChoice): void {
    this.runTransaction(() => {
      const previous = this.managedChoices(space).get(choice.slug);
      if ((previous?.revision ?? 0) !== choice.revision) throw new BotError("skill/conflict");
      this.#db.prepare(`INSERT OR REPLACE INTO managed_skill_choices
        (account_id,bot_id,space_id,slug,skill_id,enabled,revision) VALUES (?,?,?,?,?,?,?)`)
        .run(space.accountId, space.botId, space.spaceId, choice.slug, choice.skillId, Number(choice.enabled), choice.revision + 1);
    });
  }

  listByAccount(accountId: string): StoredAccountSkill[] {
    const rows = this.#db
      .prepare("SELECT * FROM account_skills WHERE account_id = ? ORDER BY updated_at DESC, slug ASC")
      .all(accountId) as unknown as RawSkillRow[];
    return rows.map(mapSkillRow);
  }

  countByAccount(accountId: string): number {
    const row = this.#db
      .prepare("SELECT COUNT(*) AS cnt FROM account_skills WHERE account_id = ?")
      .get(accountId) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  getBySlug(accountId: string, slug: string): StoredAccountSkill | null {
    const row = this.#db
      .prepare("SELECT * FROM account_skills WHERE account_id = ? AND slug = ?")
      .get(accountId, slug) as RawSkillRow | undefined;
    return row ? mapSkillRow(row) : null;
  }

  upsert(
    accountId: string,
    record: AccountSkillUpsertRecord,
    maxPerAccount = BOT_SKILL_DEFAULT_MAX_PER_ACCOUNT,
    now = Date.now(),
  ): { readonly skill: StoredAccountSkill; readonly created: boolean } {
    return this.runTransaction(() => {
      const existing = this.getBySlug(accountId, record.slug);
      if (existing) {
        if (record.expectedRevision !== undefined && existing.revision !== record.expectedRevision) {
          throw new BotError("personal/settings-conflict", "skill changed since it was loaded");
        }
        const nextRevision = existing.revision + 1;
        this.#db
          .prepare(`
            UPDATE account_skills
            SET source = ?, name = ?, description = ?, tags_json = ?, required_connectors_json = ?,
                version = ?, content = ?, revision = ?, updated_at = ?
            WHERE skill_id = ? AND account_id = ?
          `)
          .run(
            record.source,
            record.name,
            record.description,
            JSON.stringify(record.tags),
            JSON.stringify(record.requiredConnectors),
            record.version ?? null,
            record.content,
            nextRevision,
            now,
            existing.skillId,
            accountId,
          );
        return { skill: this.getBySlug(accountId, record.slug)!, created: false };
      }

      const count = this.countByAccount(accountId);
      if (count >= maxPerAccount) {
        throw new BotError("skill/limit-exceeded", `maximum ${maxPerAccount} private skills reached for this account`);
      }

      const skillId = `skill_${randomBytes(10).toString("base64url")}`;
      this.#db
        .prepare(`
          INSERT INTO account_skills (
            skill_id, account_id, slug, source, name, description, tags_json, required_connectors_json,
            version, content, revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `)
        .run(
          skillId,
          accountId,
          record.slug,
          record.source,
          record.name,
          record.description,
          JSON.stringify(record.tags),
          JSON.stringify(record.requiredConnectors),
          record.version ?? null,
          record.content,
          now,
          now,
        );
      return { skill: this.getBySlug(accountId, record.slug)!, created: true };
    });
  }

  deleteBySlug(accountId: string, slug: string): boolean {
    const res = this.#db
      .prepare("DELETE FROM account_skills WHERE account_id = ? AND slug = ?")
      .run(accountId, slug);
    return Number(res.changes) > 0;
  }

  /**
   * Reserved Phase 2 synchronization contract for Obsidian Vault skills (`source = 'obsidian'`).
   * Upserts synced vault skills without overwriting user `manual` skills of the same slug,
   * and removes stale `obsidian` entries no longer present in the vault.
   */
  syncObsidianSkills(
    accountId: string,
    incoming: readonly Omit<AccountSkillUpsertRecord, "source">[],
    maxPerAccount = BOT_SKILL_DEFAULT_MAX_PER_ACCOUNT,
    now = Date.now(),
  ): { readonly upserted: number; readonly removed: number; readonly skippedManualConflicts: readonly string[] } {
    return this.runTransaction(() => {
      const existing = this.listByAccount(accountId);
      const existingBySlug = new Map(existing.map(s => [s.slug, s]));
      const incomingSlugs = new Set(incoming.map(s => s.slug));
      const skippedManualConflicts: string[] = [];
      let removed = 0;

      for (const cur of existing) {
        if (cur.source === "obsidian" && !incomingSlugs.has(cur.slug)) {
          this.#db
            .prepare("DELETE FROM account_skills WHERE skill_id = ? AND account_id = ?")
            .run(cur.skillId, accountId);
          removed++;
        }
      }

      let currentCount = this.countByAccount(accountId);
      let upserted = 0;
      for (const item of incoming) {
        const prev = existingBySlug.get(item.slug);
        if (prev && prev.source === "manual") {
          skippedManualConflicts.push(item.slug);
          continue;
        }
        if (prev) {
          if (prev.content === item.content && prev.name === item.name && prev.description === item.description &&
              prev.version === item.version && JSON.stringify(prev.tags) === JSON.stringify(item.tags) &&
              JSON.stringify(prev.requiredConnectors) === JSON.stringify(item.requiredConnectors)) continue;
          this.#db
            .prepare(`
              UPDATE account_skills
              SET name = ?, description = ?, tags_json = ?, required_connectors_json = ?,
                  version = ?, content = ?, revision = revision + 1, updated_at = ?
              WHERE skill_id = ? AND account_id = ?
            `)
            .run(
              item.name,
              item.description,
              JSON.stringify(item.tags),
              JSON.stringify(item.requiredConnectors),
              item.version ?? null,
              item.content,
              now,
              prev.skillId,
              accountId,
            );
          upserted++;
        } else {
          if (currentCount >= maxPerAccount) continue;
          const skillId = `skill_${randomBytes(10).toString("base64url")}`;
          this.#db
            .prepare(`
              INSERT INTO account_skills (
                skill_id, account_id, slug, source, name, description, tags_json, required_connectors_json,
                version, content, revision, created_at, updated_at
              ) VALUES (?, ?, ?, 'obsidian', ?, ?, ?, ?, ?, ?, 1, ?, ?)
            `)
            .run(
              skillId,
              accountId,
              item.slug,
              item.name,
              item.description,
              JSON.stringify(item.tags),
              JSON.stringify(item.requiredConnectors),
              item.version ?? null,
              item.content,
              now,
              now,
            );
          currentCount++;
          upserted++;
        }
      }

      return { upserted, removed, skippedManualConflicts };
    });
  }

  purgeAccountSkills(accountId: string): number {
    const res = this.#db.prepare("DELETE FROM account_skills WHERE account_id = ?").run(accountId);
    return Number(res.changes);
  }
}

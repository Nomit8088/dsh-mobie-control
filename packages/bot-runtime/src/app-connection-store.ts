import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { BotError } from "@dsh-mobile/protocol";

const tables = {
  gitlab: "gitlab_connections",
  cteam: "cteam_connections",
  obsidian: "obsidian_connections",
} as const;

export type BotAppConnector = keyof typeof tables;
export type ConnectorCleanupTarget = "all" | "enterprise" | "intranet" | "vault";
interface ConnectorCleanup {
  readonly account_id: string;
  readonly target: ConnectorCleanupTarget;
}

interface Row {
  readonly revision: number;
  readonly sealed: string | null;
}

export interface ConnectionRecord<T> {
  readonly revision: number;
  readonly value: T | null;
}

export class BotAppConnectionStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS app_connector_cleanup (
      account_id TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (account_id, target)
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS knowledge_git_protection (repository TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS knowledge_git_legacy (
        account_id TEXT NOT NULL, revision INTEGER NOT NULL, sealed TEXT NOT NULL, PRIMARY KEY (account_id, revision)
      ) STRICT`);
    for (const table of Object.values(tables)) {
      db.exec(`CREATE TABLE IF NOT EXISTS ${table} (account_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, sealed TEXT) STRICT`);
    }
  }

  protectRepository(repository: string): void {
    this.db.prepare("INSERT OR IGNORE INTO knowledge_git_protection VALUES (?)").run(repository);
  }

  protectedRepository(repository: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM knowledge_git_protection WHERE repository = ?").get(repository));
  }

  hasProtectedRepositories(): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM knowledge_git_protection LIMIT 1").get());
  }

  isArchivedObsidian(accountId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM knowledge_git_legacy a JOIN obsidian_connections c
      ON c.account_id = a.account_id AND c.revision = a.revision + 1 WHERE c.account_id = ? AND c.sealed IS NULL`).get(accountId));
  }

  obsidianAccounts(): string[] {
    return this.db.prepare("SELECT account_id FROM obsidian_connections WHERE sealed IS NOT NULL").all()
      .map(row => String(row.account_id));
  }

  archiveObsidian(accountId: string, scope: string, key: Uint8Array, revision: number, metadata: object): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Keep the previous policy and source encrypted, without retaining a working legacy credential.
      this.write("obsidian", accountId, scope, key, revision, metadata);
      this.db.prepare(`INSERT INTO knowledge_git_legacy SELECT account_id, revision, sealed FROM obsidian_connections
        WHERE account_id = ?`).run(accountId);
      this.clear("obsidian", accountId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  queueCleanup(accountId: string, target: ConnectorCleanupTarget): void {
    this.db.prepare("INSERT OR IGNORE INTO app_connector_cleanup (account_id, target) VALUES (?, ?)").run(accountId, target);
  }

  pendingCleanups(accountId?: string): readonly ConnectorCleanup[] {
    return (accountId
      ? this.db.prepare("SELECT account_id, target FROM app_connector_cleanup WHERE account_id = ?").all(accountId)
      : this.db.prepare("SELECT account_id, target FROM app_connector_cleanup").all()) as unknown as ConnectorCleanup[];
  }

  finishCleanup(accountId: string, target: ConnectorCleanupTarget): void {
    this.db.prepare("DELETE FROM app_connector_cleanup WHERE account_id = ? AND target = ?").run(accountId, target);
  }

  disconnectObsidian(accountId: string, expected: number): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db.prepare("UPDATE obsidian_connections SET sealed = NULL, revision = revision + 1 WHERE account_id = ? AND revision = ?")
        .run(accountId, expected);
      if (result.changes !== 1) throw new BotError("connector/conflict");
      this.queueCleanup(accountId, "vault");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private row(kind: BotAppConnector, accountId: string): Row {
    return this.db.prepare(`SELECT revision, sealed FROM ${tables[kind]} WHERE account_id = ?`).get(accountId) as Row | undefined
      ?? { revision: 0, sealed: null };
  }

  private aad(kind: BotAppConnector, accountId: string, scope: string, revision: number): Buffer {
    return Buffer.from(JSON.stringify(["cetus-app-connector-v1", scope, kind, accountId, revision]));
  }

  read<T>(kind: BotAppConnector, accountId: string, scope: string, key: Uint8Array): ConnectionRecord<T> {
    const { revision, sealed } = this.row(kind, accountId);
    if (sealed === null) return { revision, value: null };
    let value: T;
    try {
      const bytes = Buffer.from(sealed, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAAD(this.aad(kind, accountId, scope, revision));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      try {
        value = JSON.parse(plaintext.toString("utf8")) as T;
      } finally {
        plaintext.fill(0);
      }
    } catch {
      throw new BotError("connector/not-connected");
    }
    // Only a successful, owner-bound decrypt may migrate encrypted exceptions. Fence old approvals by CAS.
    let changed = false;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item?.disabledBots?.length || item?.botGenerations) {
        delete item.disabledBots;
        delete item.botGenerations;
        item.generation = randomBytes(16).toString("hex");
        changed = true;
      }
    }
    return { revision: changed ? this.write(kind, accountId, scope, key, revision, value) : revision, value };
  }

  write<T>(kind: BotAppConnector, accountId: string, scope: string, key: Uint8Array, expected: number, value: T | null): number {
    const revision = expected + 1;
    let sealed: string | null = null;
    if (value !== null) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(this.aad(kind, accountId, scope, revision));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
      sealed = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
    }
    const table = tables[kind];
    const result = expected === 0
      ? this.db.prepare(`INSERT OR IGNORE INTO ${table} (account_id, revision, sealed) VALUES (?, ?, ?)`).run(accountId, revision, sealed)
      : this.db.prepare(`UPDATE ${table} SET revision = ?, sealed = ? WHERE account_id = ? AND revision = ?`).run(revision, sealed, accountId, expected);
    if (result.changes !== 1) throw new BotError("connector/conflict");
    return revision;
  }

  clear(kind: BotAppConnector, accountId: string): void {
    this.db.prepare(`UPDATE ${tables[kind]} SET sealed = NULL, revision = revision + 1 WHERE account_id = ? AND sealed IS NOT NULL`).run(accountId);
  }
}

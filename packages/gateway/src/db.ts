import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { AuditRecord, UpdateReleaseRecord } from "./types.ts";
import { inspectSqlite, immutableSqlitePath } from './sqlite-inspect.ts';

const distributionAudit = `kind IN ('update-staged','update-activated','update-deactivated','update-removed','update-rejected','updates/rate-limit')`;

function hasTable(db: DatabaseSync, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
}

function checkDistributionSchema(db: DatabaseSync): void {
  const app = db.prepare('PRAGMA application_id').get()?.application_id;
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  const marker = hasTable(db, 'gateway_meta') ? db.prepare("SELECT value FROM gateway_meta WHERE key='distribution_schema'").get() : undefined;
  if (app !== 0 || version !== 0 || (marker && marker.value !== '1')) throw new Error('unsupported distribution SQLite schema');
}

export class GatewayDb {
  readonly db: DatabaseSync;
  private readonly readOnly: boolean;

  constructor(dbPath: string, readOnly = false) {
    this.readOnly = readOnly;
    if (!readOnly && dbPath !== ':memory:') {
      if (existsSync(dbPath)) {
        inspectSqlite(dbPath, 'unsupported distribution SQLite schema', checkDistributionSchema);
      } else mkdirSync(dirname(dbPath), { recursive: true });
    }
    if (readOnly) inspectSqlite(dbPath, 'unsupported distribution SQLite schema', checkDistributionSchema);
    this.db = new DatabaseSync(readOnly ? immutableSqlitePath(dbPath) : dbPath, { readOnly, timeout: 5000 });
    try {
      checkDistributionSchema(this.db);
      if (!readOnly) this.init();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private init(): void {
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA secure_delete = ON;");
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      checkDistributionSchema(this.db);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS gateway_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          kind TEXT NOT NULL,
          actor TEXT,
          subject TEXT,
          detail TEXT
        );
        CREATE INDEX IF NOT EXISTS audit_by_at ON audit(at);
        CREATE INDEX IF NOT EXISTS audit_by_kind ON audit(kind, at);
        CREATE TABLE IF NOT EXISTS update_releases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          version_code INTEGER NOT NULL,
          version_name TEXT NOT NULL,
          artifact TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          manifest_sha256 TEXT NOT NULL,
          manifest_text TEXT NOT NULL,
          file_url TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          activated_at INTEGER NOT NULL,
          deactivated_at INTEGER,
          actor TEXT
        );
        CREATE INDEX IF NOT EXISTS update_releases_by_activated ON update_releases(activated_at DESC);

        -- Child tables first, also valid when foreign keys are enabled.
        DROP TABLE IF EXISTS device_sessions;
        DROP TABLE IF EXISTS bindings;
        DROP TABLE IF EXISTS join_codes;
        DROP TABLE IF EXISTS devices;
        DROP TABLE IF EXISTS hosts;
      `);
      const migrated = this.db.prepare(
        "SELECT value FROM gateway_meta WHERE key = 'distribution_schema'"
      ).get();
      if (!migrated) {
        // Relay audit entries also contain retired identities and credentials.
        // Keep the existing distribution audit trail and exact release ledger.
        this.db.exec(`
          DELETE FROM audit WHERE kind NOT IN (
            'update-staged', 'update-activated', 'update-deactivated',
            'update-removed', 'update-rejected', 'updates/rate-limit'
          );
          DELETE FROM gateway_meta WHERE key != 'gateway_id';
          INSERT INTO gateway_meta (key, value) VALUES ('distribution_schema', '1');
        `);
      }
      this.db.exec("COMMIT;");
    } catch (error) {
      this.db.exec("ROLLBACK;");
      throw error;
    }
  }

  findGatewayId(): string | null {
    if (!hasTable(this.db, 'gateway_meta')) return null;
    const row = this.db.prepare("SELECT value FROM gateway_meta WHERE key='gateway_id'").get();
    return typeof row?.value === 'string' ? row.value : null;
  }

  getGatewayId(): string {
    const row = this.db.prepare("SELECT value FROM gateway_meta WHERE key = 'gateway_id'").get() as { value: string } | undefined;
    if (row) return row.value;
    const id = "gw_" + randomBytes(8).toString("hex");
    this.db.prepare("INSERT INTO gateway_meta (key, value) VALUES ('gateway_id', ?)").run(id);
    return id;
  }

  recordAudit(kind: string, actor: string | null = null, subject: string | null = null, detail: string | null = null): void {
    this.db.prepare(
      "INSERT INTO audit (at, kind, actor, subject, detail) VALUES (?, ?, ?, ?, ?)"
    ).run(Date.now(), kind, actor, subject, detail);
  }

  listAudit(input: { since?: number; kind?: string; limit?: number } = {}): AuditRecord[] {
    const since = input.since ?? 0;
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
    if (!hasTable(this.db, 'audit')) return [];
    const legacy = this.readOnly && (!hasTable(this.db, 'gateway_meta') || !this.db.prepare("SELECT 1 FROM gateway_meta WHERE key='distribution_schema'").get());
    const filters = `at >= ?${legacy ? ` AND ${distributionAudit}` : ''}${input.kind ? ' AND kind = ?' : ''}`;
    return this.db.prepare(`SELECT id, at, kind, actor, subject, detail FROM audit WHERE ${filters} ORDER BY at DESC LIMIT ?`)
      .all(...(input.kind ? [since, input.kind, limit] : [since, limit])) as unknown as AuditRecord[];
  }

  pruneAudit(olderThanMs: number): number {
    const res = this.db.prepare("DELETE FROM audit WHERE at < ?").run(Date.now() - olderThanMs);
    return Number(res.changes ?? 0);
  }

  /** Append an activation, closing the previously live release first. */
  recordUpdateRelease(input: {
    versionCode: number;
    versionName: string;
    artifact: string;
    sha256: string;
    sizeBytes: number;
    manifestSha256: string;
    manifestText: string;
    fileUrl: string;
    expiresAt: number;
    actor?: string | null;
  }): number {
    const now = Date.now();
    this.markLatestUpdateReleaseDeactivated(now);
    const res = this.db.prepare(`
      INSERT INTO update_releases (
        version_code, version_name, artifact, sha256, size_bytes,
        manifest_sha256, manifest_text, file_url, expires_at, activated_at, deactivated_at, actor
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(
      input.versionCode, input.versionName, input.artifact, input.sha256, input.sizeBytes,
      input.manifestSha256, input.manifestText, input.fileUrl, input.expiresAt, now,
      input.actor ?? "admin",
    );
    return Number(res.lastInsertRowid ?? 0);
  }

  listUpdateReleases(limit = 20): UpdateReleaseRecord[] {
    if (this.readOnly && !hasTable(this.db, 'update_releases')) return [];
    const capped = Math.min(Math.max(Math.trunc(limit), 1), 200);
    return this.db.prepare(`
      SELECT id, version_code AS versionCode, version_name AS versionName,
        artifact, sha256, size_bytes AS sizeBytes, manifest_sha256 AS manifestSha256,
        manifest_text AS manifestText, file_url AS fileUrl, expires_at AS expiresAt,
        activated_at AS activatedAt, deactivated_at AS deactivatedAt, actor
      FROM update_releases ORDER BY activated_at DESC, id DESC LIMIT ?
    `).all(capped) as unknown as UpdateReleaseRecord[];
  }

  markLatestUpdateReleaseDeactivated(at = Date.now()): boolean {
    const row = this.db.prepare(
      "SELECT id FROM update_releases WHERE deactivated_at IS NULL ORDER BY activated_at DESC, id DESC LIMIT 1"
    ).get() as { id: number } | undefined;
    if (!row) return false;
    this.db.prepare("UPDATE update_releases SET deactivated_at = ? WHERE id = ?").run(at, row.id);
    return true;
  }

  close(): void {
    this.db.close();
  }
}

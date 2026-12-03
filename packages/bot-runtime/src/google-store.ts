import type { DatabaseSync } from "node:sqlite";
import { BotError } from "@dsh-mobile/protocol";

export interface GoogleConnectionRow {
  readonly revision: number;
  readonly sealed: string | null;
}

/** A disconnected row keeps its revision so stale requests cannot affect a replacement account. */
export class BotGoogleStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS google_connections (
      account_key TEXT PRIMARY KEY, revision INTEGER NOT NULL, sealed TEXT
    ) STRICT`);
  }

  get(accountKey: string): GoogleConnectionRow {
    return this.db.prepare("SELECT revision, sealed FROM google_connections WHERE account_key = ?")
      .get(accountKey) as GoogleConnectionRow | undefined ?? { revision: 0, sealed: null };
  }

  write(accountKey: string, expected: GoogleConnectionRow, next: GoogleConnectionRow): void {
    const result = expected.revision === 0
      ? this.db.prepare("INSERT OR IGNORE INTO google_connections (account_key, revision, sealed) VALUES (?, ?, ?)")
        .run(accountKey, next.revision, next.sealed)
      : this.db.prepare("UPDATE google_connections SET revision = ?, sealed = ? WHERE account_key = ? AND revision = ? AND sealed IS ?")
        .run(next.revision, next.sealed, accountKey, expected.revision, expected.sealed);
    if (result.changes !== 1) throw new BotError("google/connection-conflict");
  }
}

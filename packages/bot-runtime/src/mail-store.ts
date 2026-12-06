import type { DatabaseSync } from "node:sqlite";
import { BotError } from "@dsh-mobile/protocol";

export interface MailConnectionRow {
  readonly revision: number;
  readonly sealed: string | null;
}

/** A disconnected row keeps its revision so stale requests cannot affect a replacement mailbox. */
export class BotMailStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS mail_connections (
      account_key TEXT PRIMARY KEY, revision INTEGER NOT NULL, sealed TEXT
    ) STRICT`);
  }

  get(accountKey: string): MailConnectionRow {
    return this.db.prepare("SELECT revision, sealed FROM mail_connections WHERE account_key = ?")
      .get(accountKey) as MailConnectionRow | undefined ?? { revision: 0, sealed: null };
  }

  write(accountKey: string, expected: MailConnectionRow, next: MailConnectionRow): void {
    const result = expected.revision === 0
      ? this.db.prepare("INSERT OR IGNORE INTO mail_connections (account_key, revision, sealed) VALUES (?, ?, ?)")
        .run(accountKey, next.revision, next.sealed)
      : this.db.prepare("UPDATE mail_connections SET revision = ?, sealed = ? WHERE account_key = ? AND revision = ? AND sealed IS ?")
        .run(next.revision, next.sealed, accountKey, expected.revision, expected.sealed);
    if (result.changes !== 1) throw new BotError("mail/connection-conflict");
  }
}

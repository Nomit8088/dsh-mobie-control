import { BotError } from "@dsh-mobile/protocol";
export class BotMcpStore {
    db;
    constructor(db) {
        this.db = db;
        db.exec(`CREATE TABLE IF NOT EXISTS mcp_connections (
      account_key TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      sealed TEXT
    ) STRICT`);
    }
    get(accountKey) {
        return this.db.prepare("SELECT revision, sealed FROM mcp_connections WHERE account_key = ?")
            .get(accountKey) ?? { revision: 0, sealed: null };
    }
    write(accountKey, expected, next) {
        const result = expected.revision === 0
            ? this.db.prepare("INSERT OR IGNORE INTO mcp_connections (account_key, revision, sealed) VALUES (?, ?, ?)")
                .run(accountKey, next.revision, next.sealed)
            : this.db.prepare("UPDATE mcp_connections SET revision = ?, sealed = ? WHERE account_key = ? AND revision = ? AND sealed IS ?")
                .run(next.revision, next.sealed, accountKey, expected.revision, expected.sealed);
        if (result.changes !== 1)
            throw new BotError("mcp/connection-conflict");
    }
}

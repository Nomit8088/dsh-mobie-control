import { BotError } from "@dsh-mobile/protocol";
const EMPTY = {
    revision: 0, label: "", accountEpoch: 0, botGrantEpoch: 0, available: [], granted: [], connected: false,
};
export class BotOfficeCliStore {
    db;
    constructor(db) {
        this.db = db;
        db.exec(`CREATE TABLE IF NOT EXISTS office_cli_connections (
      scope_key TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      label TEXT NOT NULL,
      account_epoch INTEGER NOT NULL,
      bot_grant_epoch INTEGER NOT NULL,
      available_json TEXT NOT NULL,
      granted_json TEXT NOT NULL,
      connected INTEGER NOT NULL CHECK (connected IN (0, 1))
    ) STRICT`);
    }
    get(scopeKey) {
        const row = this.db.prepare(`SELECT revision, label, account_epoch, bot_grant_epoch, available_json, granted_json, connected
      FROM office_cli_connections WHERE scope_key = ?`).get(scopeKey);
        if (!row)
            return EMPTY;
        return {
            revision: row.revision,
            label: row.label,
            accountEpoch: row.account_epoch,
            botGrantEpoch: row.bot_grant_epoch,
            available: JSON.parse(row.available_json),
            granted: JSON.parse(row.granted_json),
            connected: row.connected === 1,
        };
    }
    write(scopeKey, expected, next) {
        const available = JSON.stringify(next.available);
        const granted = JSON.stringify(next.granted);
        const connected = Number(next.connected);
        const result = expected.revision === 0
            ? this.db.prepare(`INSERT OR IGNORE INTO office_cli_connections
          (scope_key, revision, label, account_epoch, bot_grant_epoch, available_json, granted_json, connected)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(scopeKey, next.revision, next.label, next.accountEpoch, next.botGrantEpoch, available, granted, connected)
            : this.db.prepare(`UPDATE office_cli_connections
          SET revision = ?, label = ?, account_epoch = ?, bot_grant_epoch = ?, available_json = ?, granted_json = ?, connected = ?
          WHERE scope_key = ? AND revision = ?`).run(next.revision, next.label, next.accountEpoch, next.botGrantEpoch, available, granted, connected, scopeKey, expected.revision);
        if (result.changes !== 1)
            throw new BotError("office-cli/connection-conflict");
    }
}

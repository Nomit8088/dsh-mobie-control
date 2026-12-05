import { BotError } from "@dsh-mobile/protocol";
const EMPTY = {
    revision: 0,
    label: "",
    accountEpoch: 0,
    connected: false,
    disabledBots: [],
};
export class BotCliStore {
    db;
    constructor(db) {
        this.db = db;
        db.exec(`CREATE TABLE IF NOT EXISTS cli_connections (
      account_key TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      label TEXT NOT NULL,
      account_epoch INTEGER NOT NULL,
      connected INTEGER NOT NULL CHECK (connected IN (0, 1)),
      disabled_bots_json TEXT NOT NULL
    ) STRICT`);
    }
    get(accountKey) {
        const row = this.db.prepare(`SELECT revision, label, account_epoch, connected, disabled_bots_json
      FROM cli_connections WHERE account_key = ?`).get(accountKey);
        if (!row)
            return EMPTY;
        return {
            revision: row.revision,
            label: row.label,
            accountEpoch: row.account_epoch,
            connected: row.connected === 1,
            disabledBots: JSON.parse(row.disabled_bots_json),
        };
    }
    write(accountKey, expected, next) {
        const disabled = JSON.stringify(next.disabledBots);
        const connected = Number(next.connected);
        const result = expected.revision === 0
            ? this.db.prepare(`INSERT OR IGNORE INTO cli_connections
          (account_key, revision, label, account_epoch, connected, disabled_bots_json)
          VALUES (?, ?, ?, ?, ?, ?)`).run(accountKey, next.revision, next.label, next.accountEpoch, connected, disabled)
            : this.db.prepare(`UPDATE cli_connections
          SET revision = ?, label = ?, account_epoch = ?, connected = ?, disabled_bots_json = ?
          WHERE account_key = ? AND revision = ?`).run(next.revision, next.label, next.accountEpoch, connected, disabled, accountKey, expected.revision);
        if (result.changes !== 1)
            throw new BotError("cli/connection-conflict");
    }
}

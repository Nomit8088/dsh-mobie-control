import type { DatabaseSync } from "node:sqlite";
import { BotError } from "@dsh-mobile/protocol";

export interface OfficeCliConnectionRow {
  readonly revision: number;
  readonly label: string;
  readonly accountEpoch: number;
  readonly botGrantEpoch: number;
  readonly available: readonly string[];
  readonly granted: readonly string[];
  readonly connected: boolean;
}

const EMPTY: OfficeCliConnectionRow = {
  revision: 0, label: "", accountEpoch: 0, botGrantEpoch: 0, available: [], granted: [], connected: false,
};

export class BotOfficeCliStore {
  constructor(private readonly db: DatabaseSync) {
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

  get(scopeKey: string): OfficeCliConnectionRow {
    const row = this.db.prepare(`SELECT revision, label, account_epoch, bot_grant_epoch, available_json, granted_json, connected
      FROM office_cli_connections WHERE scope_key = ?`).get(scopeKey) as {
      revision: number; label: string; account_epoch: number; bot_grant_epoch: number;
      available_json: string; granted_json: string; connected: number;
    } | undefined;
    if (!row) return EMPTY;
    return {
      revision: row.revision,
      label: row.label,
      accountEpoch: row.account_epoch,
      botGrantEpoch: row.bot_grant_epoch,
      available: JSON.parse(row.available_json) as string[],
      granted: JSON.parse(row.granted_json) as string[],
      connected: row.connected === 1,
    };
  }

  write(scopeKey: string, expected: OfficeCliConnectionRow, next: OfficeCliConnectionRow): void {
    const available = JSON.stringify(next.available);
    const granted = JSON.stringify(next.granted);
    const connected = Number(next.connected);
    const result = expected.revision === 0
      ? this.db.prepare(`INSERT OR IGNORE INTO office_cli_connections
          (scope_key, revision, label, account_epoch, bot_grant_epoch, available_json, granted_json, connected)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(scopeKey, next.revision, next.label, next.accountEpoch, next.botGrantEpoch, available, granted, connected)
      : this.db.prepare(`UPDATE office_cli_connections
          SET revision = ?, label = ?, account_epoch = ?, bot_grant_epoch = ?, available_json = ?, granted_json = ?, connected = ?
          WHERE scope_key = ? AND revision = ?`).run(
        next.revision, next.label, next.accountEpoch, next.botGrantEpoch, available, granted, connected, scopeKey, expected.revision);
    if (result.changes !== 1) throw new BotError("office-cli/connection-conflict");
  }
}

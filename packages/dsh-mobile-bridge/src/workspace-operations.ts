import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  BridgeError, WORKSPACE_RECEIPT_PAGE_LIMIT, type WorkspaceArchiveItem, type WorkspaceArchiveReceipt,
  type WorkspaceManagementMethodArgsMap, type WorkspaceOperationStatus,
} from "@dsh-mobile/protocol";
import { sha256Hex } from "./platform-http.ts";

export type WorkspaceAction = WorkspaceOperationStatus["action"] | "archive";
export interface WorkspaceOperation {
  key: string;
  workspaceId: string;
  action: WorkspaceAction;
  digest: string;
  expected: string;
  outcome: string | null;
}

/** The key already contains the full authenticated scope. Never persist a title, path, grant or confirmation body. */
export class WorkspaceOperations {
  private readonly db: DatabaseSync;
  private readonly running = new Map<string, string>();

  constructor(dir: string) {
    this.db = new DatabaseSync(join(dir, "workspace-operations.sqlite"), { timeout: 500 });
    try {
      this.db.exec(`PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS workspace_ops_v1 (
          key TEXT PRIMARY KEY, workspaceId TEXT NOT NULL, action TEXT NOT NULL, digest TEXT NOT NULL,
          expected TEXT NOT NULL, outcome TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS workspace_archive_v1 (
          key TEXT NOT NULL, position INTEGER NOT NULL, sessionId TEXT NOT NULL, result TEXT NOT NULL, reason TEXT,
          PRIMARY KEY(key,position), UNIQUE(key,sessionId)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS workspace_ops_target ON workspace_ops_v1(workspaceId);
        CREATE INDEX IF NOT EXISTS workspace_archive_result ON workspace_archive_v1(key,result)`);
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  lookup(key: string): WorkspaceOperation | undefined {
    return this.db.prepare("SELECT * FROM workspace_ops_v1 WHERE key=?").get(key) as WorkspaceOperation | undefined;
  }

  pending(workspaceId: string): boolean {
    return [...this.running.values()].includes(workspaceId) || !!this.db.prepare(`
      SELECT 1 FROM workspace_ops_v1 o WHERE workspaceId=? AND (
        (action!='archive' AND outcome IS NULL) OR EXISTS (
          SELECT 1 FROM workspace_archive_v1 i WHERE i.key=o.key AND result='unknown'
        )) LIMIT 1`).get(workspaceId);
  }

  /** Commit the complete original plan before touching the host. An interrupted batch is never resumed. */
  begin(op: WorkspaceOperation, items: WorkspaceArchiveItem[] = []) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.pending(op.workspaceId)) throw new BridgeError("revision/conflict");
      const { key, workspaceId, action, digest, expected } = op;
      this.db.prepare("INSERT INTO workspace_ops_v1 VALUES(?,?,?,?,?,NULL)").run(key, workspaceId, action, digest, expected);
      const insert = this.db.prepare("INSERT INTO workspace_archive_v1 VALUES(?,?,?,?,?)");
      items.forEach((item, i) => insert.run(key, i, item.sessionId, item.result, item.reason ?? null));
      this.db.exec("COMMIT");
      this.running.set(key, workspaceId);
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  finish(key: string) { this.running.delete(key); }
  isRunning(key: string) { return this.running.has(key); }

  record(key: string, status: WorkspaceOperationStatus) {
    this.db.prepare("UPDATE workspace_ops_v1 SET outcome=? WHERE key=? AND outcome IS NULL").run(JSON.stringify(status), key);
  }

  recordItem(key: string, item: WorkspaceArchiveItem, from: "unknown" | "remaining") {
    const saved = this.db.prepare(`UPDATE workspace_archive_v1 SET result=?,reason=?
      WHERE key=? AND sessionId=? AND result=?`).run(item.result, item.reason ?? null, key, item.sessionId, from);
    if (!saved.changes && from === "remaining") throw new BridgeError("operation/unknown");
  }

  authorizedItems(key: string, canRead: (id: string) => boolean): string[] {
    const uncertain: string[] = [];
    for (const row of this.db.prepare("SELECT sessionId,result FROM workspace_archive_v1 WHERE key=?").iterate(key)) {
      const id = String(row.sessionId);
      if (!canRead(id)) throw new BridgeError("permission/denied");
      if (row.result === "unknown") uncertain.push(id);
    }
    return uncertain;
  }

  page(key: string, args: WorkspaceManagementMethodArgsMap["workspace/archive/status"], budget: number): WorkspaceArchiveReceipt {
    const { workspaceId, operationId, cursor, limit = 20 } = args;
    const token = (offset: number) => `${offset}.${sha256Hex(JSON.stringify([key, offset]))}`;
    const offset = cursor ? Number(cursor.split(".")[0]) : 0;
    const counts: WorkspaceArchiveReceipt["counts"] = { archived: 0, skipped: 0, failed: 0, unknown: 0, remaining: 0 };
    let changed = false;
    for (const row of this.db.prepare(`SELECT result, reason, COUNT(*) AS n FROM workspace_archive_v1
      WHERE key=? GROUP BY result, reason`).all(key)) {
      counts[row.result as WorkspaceArchiveItem["result"]] += Number(row.n);
      if (row.reason === "changed") changed = true;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= total || (cursor && cursor !== token(offset))) {
      throw new BridgeError("protocol/args-invalid");
    }
    const items = this.db.prepare(`SELECT sessionId,result,reason FROM workspace_archive_v1
      WHERE key=? AND position>=? ORDER BY position LIMIT ?`).all(key, offset, Math.min(limit, WORKSPACE_RECEIPT_PAGE_LIMIT))
      .map(({ sessionId, result, reason }) => ({ sessionId, result, ...(reason ? { reason } : {}) } as WorkspaceArchiveItem));
    const state = this.isRunning(key) && (counts.unknown || counts.remaining) ? "running" : counts.unknown ? "needs_check"
      : counts.failed || counts.remaining || changed ? "partial" : "completed";
    while (items.length) {
      const end = offset + items.length;
      const page: WorkspaceArchiveReceipt = { workspaceId, operationId, state, counts, unarchivedAtPreview: total, items,
        ...(end < total ? { nextCursor: token(end) } : {}) };
      if (Buffer.byteLength(JSON.stringify(page)) <= budget) return page;
      items.pop();
    }
    throw new BridgeError("transport/frame-too-large");
  }
}

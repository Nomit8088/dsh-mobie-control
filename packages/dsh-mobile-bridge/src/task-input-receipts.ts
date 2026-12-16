import { createHash, randomUUID } from "node:crypto";
import { chmodSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BridgeError, type BotTaskInputAttachmentWire } from "@dsh-mobile/protocol";
import type { TaskInputCommandAssociation, TaskInputStagingBinding } from "./task-input-staging.js";

type Query = Pick<TaskInputCommandAssociation, "taskId" | "commandId" | "requestId" | "bindingRevision">;
export const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Explicit projection: never serialize arbitrary authority properties, names, paths or credentials.
export function scopeKey(b: TaskInputStagingBinding): string {
  return fingerprint([b.platformId, b.accountId, b.nodeId, b.botId, b.spaceId, b.threadId, b.deviceId,
    b.deviceEpoch, b.accountEpoch, b.nodeEpoch, b.botGrantEpoch, b.hostId, b.workspaceId, b.taskId,
    b.sessionId, b.bindingRevision, b.grantEpoch, b.switchRevision]);
}

export function durableScope(b: TaskInputStagingBinding): boolean {
  return [b.platformId, b.accountId, b.nodeId, b.botId, b.spaceId, b.threadId, b.deviceId, b.hostId, b.workspaceId, b.taskId, b.sessionId]
    .every(v => typeof v === "string" && v.trim().length > 0 && v.length <= 256)
    && [b.deviceEpoch, b.accountEpoch, b.nodeEpoch, b.botGrantEpoch, b.bindingRevision, b.grantEpoch, b.switchRevision]
      .every(v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
}

export interface InputEvidence {
  readonly evidence: "pending" | "associated";
  readonly recordedAt: number;
  readonly associatedAt: number | null;
  readonly cleanup: "held" | "blocked" | "released";
  readonly referenceId: string;
  readonly attachmentRef: string;
  readonly bytes: number;
  readonly digest: string;
}

export const attachmentKey = (a: BotTaskInputAttachmentWire) => fingerprint([
  a.referenceId, a.attachmentRef, a.bytes, a.digest, a.name, a.mime,
]);

/** One exclusive directory owner. No hot receipt cache. Released final rows form the immutable archive. */
export class InputReceipts {
  private readonly db: DatabaseSync;
  private readonly instance = randomUUID();
  constructor(directory: string, private readonly pending: number, private readonly completed: number) {
    const path = join(directory, ".receipts.sqlite");
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const info = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (info && (!info.isFile() || info.nlink !== 1)) throw new BridgeError("permission/denied");
    }
    this.db = new DatabaseSync(path);
    try {
      chmodSync(path, 0o600);
      this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA cache_size=-1024;
        CREATE TABLE IF NOT EXISTS input_v1 (
          scope TEXT NOT NULL, subject TEXT NOT NULL, account TEXT NOT NULL, command TEXT NOT NULL, request TEXT NOT NULL,
          instance TEXT NOT NULL, part TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, metadata TEXT NOT NULL,
          referenceId TEXT NOT NULL, attachmentRef TEXT NOT NULL, bytes INTEGER NOT NULL, digest TEXT NOT NULL,
          recordedAt INTEGER NOT NULL, associatedAt INTEGER, cleanup TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
          UNIQUE(subject,command,ordinal), UNIQUE(subject,request,ordinal)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS input_lookup ON input_v1(scope,command,request,ordinal);
        CREATE INDEX IF NOT EXISTS input_capacity ON input_v1(associatedAt);`);
    } catch (error) { this.db.close(); throw error; }
  }

  close(): void { this.db.close(); }

  // Count attachment slots, reserving room to complete every pending command even at capacity.
  checkCapacity(slots: number): void {
    const row = this.db.prepare("SELECT count(*) AS total, count(*)-count(associatedAt) AS pending FROM input_v1").get()!;
    if (Number(row.total) + slots > this.completed || Number(row.pending) + slots > this.pending) {
      throw new BridgeError("transport/rate-limited");
    }
  }

  occupied(part: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM input_v1 WHERE part=?").get(part);
  }

  lookup(b: TaskInputStagingBinding, q: Query): (InputEvidence & { metadata: string })[] {
    return this.db.prepare(`SELECT referenceId,attachmentRef,bytes,digest,metadata,recordedAt,associatedAt,cleanup,
      CASE WHEN associatedAt IS NULL THEN 'pending' ELSE 'associated' END AS evidence FROM input_v1
      WHERE scope=? AND command=? AND request=? AND instance=? AND revoked=0 ORDER BY ordinal`)
      .all(scopeKey(b), fingerprint(q.commandId), fingerprint(q.requestId), durableScope(b) ? "" : this.instance) as unknown as (InputEvidence & { metadata: string })[];
  }

  reserve(b: TaskInputStagingBinding, q: Query, attachments: readonly BotTaskInputAttachmentWire[], parts: string[], now: number): void {
    this.checkCapacity(parts.length);
    const scope = scopeKey(b), command = fingerprint(q.commandId), request = fingerprint(q.requestId);
    // A new grant cannot make the original command dispatchable again.
    const subject = fingerprint([b.platformId, b.accountId, b.nodeId, b.botId, b.spaceId, b.taskId]);
    if (this.db.prepare("SELECT 1 FROM input_v1 WHERE subject=? AND (command=? OR request=?)").get(subject, command, request)) {
      throw new BridgeError("operation/conflict");
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const insert = this.db.prepare(`INSERT INTO input_v1 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,'held',0)`);
      attachments.forEach((a, i) => insert.run(scope, subject, fingerprint(b.accountId), command, request,
        durableScope(b) ? "" : this.instance, parts[i]!, i, attachmentKey(a), a.referenceId, a.attachmentRef, a.bytes, a.digest, now));
      this.db.exec("COMMIT");
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  associate(b: TaskInputStagingBinding, q: Query, now: number): void {
    const result = this.db.prepare(`UPDATE input_v1 SET associatedAt=? WHERE scope=? AND command=? AND request=?
      AND revoked=0 AND associatedAt IS NULL`).run(now, scopeKey(b), fingerprint(q.commandId), fingerprint(q.requestId));
    if (!result.changes) throw new BridgeError("operation/conflict");
  }

  cleanup(part: string, success: boolean): void {
    this.db.prepare("UPDATE input_v1 SET cleanup=? WHERE part=?").run(success ? "released" : "blocked", part);
  }

  recovered(): void {
    this.db.exec("UPDATE input_v1 SET cleanup='released' WHERE cleanup!='released'");
  }

  revoke(accountId?: string): void {
    if (accountId === undefined) this.db.exec("UPDATE input_v1 SET revoked=1");
    else this.db.prepare("UPDATE input_v1 SET revoked=1 WHERE account=?").run(fingerprint(accountId));
  }
}

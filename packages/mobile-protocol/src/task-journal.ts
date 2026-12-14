// Node-only subpath. Both sides persist the same command identity, never a lease or message body.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { platformCanonicalJson } from './platform-sign.ts';

export interface CommandKey {
  platformId: string; accountId: string; nodeId: string; botId: string; spaceId: string;
  hostId: string; taskId: string; commandId: string;
}
export interface TaskCommand extends CommandKey {
  kind: 'bind' | 'message'; revision: number; payloadDigest: string;
}
export interface TaskReceipt {
  requestId: string; phase: 'unknown' | 'bound' | 'accepted' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  sessionId?: string; turnId?: string; sourceSeq?: number;
}
export const taskHash = (value: unknown) => createHash('sha256').update(platformCanonicalJson(value)).digest('hex');
const token = (v: unknown): v is string => typeof v === 'string' && /^[\w.:@+-]{1,256}$/.test(v);
function identity(c: CommandKey) {
  const fields = [c.platformId,c.accountId,c.nodeId,c.botId,c.spaceId,c.hostId,c.taskId,c.commandId];
  if (!fields.every(token)) throw new Error('invalid command identity');
  return taskHash(fields);
}
const rank = { unknown: 0, bound: 1, accepted: 1, queued: 2, running: 3, completed: 4, failed: 4, cancelled: 4 };

/** A newly inserted intent is the only token to attempt an external effect. A crash consumes it too. */
export class TaskJournal {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS task_commands (
      command_id TEXT PRIMARY KEY, principal TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL,
      digest TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, receipt TEXT NOT NULL
    ) STRICT`);
  }

  private lookup(c: TaskCommand) {
    const row = this.db.prepare('SELECT * FROM task_commands WHERE command_id=?').get(c.commandId);
    if (!row) return;
    if (row.principal !== identity(c) || row.kind !== c.kind || row.revision !== c.revision || row.digest !== c.payloadDigest)
      throw new Error('command conflict');
    return JSON.parse(String(row.receipt)) as TaskReceipt;
  }

  status(c: TaskCommand): TaskReceipt | undefined { return this.lookup(c); }

  begin(c: TaskCommand, check?: () => void) {
    if (this.db.isTransaction || !Number.isSafeInteger(c.revision) || c.revision < 0 || !['bind','message'].includes(c.kind)
      || !/^[0-9a-f]{64}$/.test(c.payloadDigest)) throw new Error('invalid command');
    const principal = identity(c);
    const requestId = `task_${principal}`;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      check?.();
      const result = this.db.prepare(`INSERT INTO task_commands VALUES (?,?,?,?,?,?,?) ON CONFLICT(command_id) DO NOTHING`)
        .run(c.commandId,principal,c.kind,c.revision,c.payloadDigest,requestId,JSON.stringify({requestId,phase:'unknown'}));
      const receipt = this.lookup(c)!;
      this.db.exec('COMMIT');
      return { fresh: result.changes === 1, receipt };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  record(c: TaskCommand, next: TaskReceipt): TaskReceipt {
    if (this.db.isTransaction) throw new Error('uncommitted receipt');
    const prior = this.lookup(c);
    if (!prior || prior.requestId !== next.requestId || !Object.hasOwn(rank,next.phase) || next.phase === 'unknown'
      || !token(next.sessionId) || (next.turnId !== undefined && !token(next.turnId))
      || (next.sourceSeq !== undefined && (!Number.isSafeInteger(next.sourceSeq) || next.sourceSeq < 0))
      || (c.kind === 'bind') !== (next.phase === 'bound') || (rank[next.phase] >= 3 && (!next.turnId || next.sourceSeq === undefined))
      || (prior.sessionId && prior.sessionId !== next.sessionId) || (prior.turnId && prior.turnId !== next.turnId))
      throw new Error('invalid receipt');
    const clean: TaskReceipt = {requestId:prior.requestId,phase:next.phase,sessionId:next.sessionId,
      ...(next.turnId ? {turnId:next.turnId} : {}), ...(next.sourceSeq === undefined ? {} : {sourceSeq:next.sourceSeq})};
    if (rank[prior.phase] > rank[next.phase] || (prior.sourceSeq !== undefined && (next.sourceSeq ?? -1) < prior.sourceSeq)) return prior;
    if ((rank[prior.phase] === 4 || (prior.sourceSeq !== undefined && prior.sourceSeq === next.sourceSeq)) && prior.phase !== next.phase)
      throw new Error('conflicting receipt');
    const result = this.db.prepare('UPDATE task_commands SET receipt=? WHERE command_id=? AND receipt=?')
      .run(JSON.stringify(clean),c.commandId,JSON.stringify(prior));
    return result.changes === 1 ? clean : this.lookup(c)!;
  }
}

const partBytes = 48 * 1024;
const maxParts = 256;
const bytesDigest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export interface ContextManifest {
  taskId: string; contextId: string; digest: string; partCount: number;
}
export interface ContextPart extends ContextManifest {
  partIndex: number; partDigest: string; data: string;
}

/** The digest covers the exact canonical payload (including scope and evidence digest). */
export function contextParts(taskId: string, contextId: string, payload: unknown) {
  const bytes = Buffer.from(platformCanonicalJson(payload));
  const partCount = Math.ceil(bytes.length / partBytes);
  if (!token(taskId) || !token(contextId) || partCount > maxParts) throw new Error('invalid context');
  const manifest = {taskId, contextId, digest: bytesDigest(bytes), partCount};
  const parts = Array.from({length: partCount}, (_, partIndex) => {
    const chunk = bytes.subarray(partIndex * partBytes, (partIndex + 1) * partBytes);
    return {...manifest, partIndex, partDigest: bytesDigest(chunk), data: chunk.toString('base64url')};
  });
  return {manifest, parts};
}

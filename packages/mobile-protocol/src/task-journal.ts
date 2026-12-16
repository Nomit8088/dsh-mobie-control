// Node-only subpath. Both sides persist the same command identity, never a lease or message body.
import type { TaskRefusal } from './bot-tasks.ts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { platformCanonicalJson } from './platform-sign.ts';
import { PLATFORM_MAX_SIGNED_BYTES } from './platform.ts';

export interface CommandKey {
  platformId: string; accountId: string; nodeId: string; botId: string; spaceId: string;
  hostId: string; taskId: string; commandId: string;
}
export interface TaskCommand extends CommandKey {
  kind: 'bind' | 'message'; revision: number; payloadDigest: string;
}
export interface TaskReceipt {
  requestId: string; phase: 'unknown' | 'bound' | 'accepted' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  refusal?: TaskRefusal; refusalDigest?: string;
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

const receiptKeys = new Set(['requestId','phase','sessionId','turnId','sourceSeq','refusal','refusalDigest']);
// Integrity binding only. Authenticity comes from the authorized host channel.
export function taskRefusal(c: TaskCommand, requestId: string, sessionId: string, sourceSeq: number, refusal: TaskRefusal) {
  const receipt = { requestId, sessionId, phase: 'cancelled' as const, sourceSeq, refusal };
  return { ...receipt, refusalDigest: taskHash(['task-refusal/v1', c, receipt]) };
}
function validReceipt(c: TaskCommand, value: TaskReceipt) {
  if (!value || typeof value.phase !== 'string' || !Object.hasOwn(rank,value.phase)
    || Object.keys(value).some(key => !receiptKeys.has(key))) return false;
  if (value.refusal !== undefined || value.refusalDigest !== undefined) {
    return c.kind === 'message' && value.phase === 'cancelled' && value.turnId === undefined && token(value.sessionId)
      && (value.refusal === 'busy' || value.refusal === 'unverified') && value.sourceSeq !== undefined
      && Number.isSafeInteger(value.sourceSeq) && value.sourceSeq > 0 && token(value.requestId)
      && value.refusalDigest === taskRefusal(c,value.requestId,value.sessionId,value.sourceSeq,value.refusal).refusalDigest;
  }
  if (value.phase === 'unknown') return value.sessionId === undefined && value.turnId === undefined && value.sourceSeq === undefined;
  return token(value.sessionId) && (value.turnId === undefined || token(value.turnId))
    && (value.sourceSeq === undefined || (Number.isSafeInteger(value.sourceSeq) && value.sourceSeq >= 0))
    && (c.kind === 'bind') === (value.phase === 'bound')
    && (rank[value.phase] < 3 || (value.sourceSeq !== undefined && (!!value.turnId || value.phase === 'cancelled')));
}

export function isTaskCommand(value: unknown): value is TaskCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as TaskCommand;
  const fields = ['platformId','accountId','nodeId','botId','spaceId','hostId','taskId','commandId'] as const;
  return Object.keys(c).length === fields.length + 3 && fields.every(key => Object.hasOwn(c,key) && token(c[key]))
    && Object.hasOwn(c,'kind') && (c.kind === 'bind' || c.kind === 'message')
    && Object.hasOwn(c,'revision') && Number.isSafeInteger(c.revision) && c.revision >= 0
    && Object.hasOwn(c,'payloadDigest') && typeof c.payloadDigest === 'string' && /^[0-9a-f]{64}$/.test(c.payloadDigest);
}

export function isTaskReceipt(command: TaskCommand, value: unknown): value is TaskReceipt {
  return !!value && typeof value === 'object' && !Array.isArray(value) && isTaskCommand(command)
    && (value as TaskReceipt).requestId === `task_${identity(command)}` && validReceipt(command,value as TaskReceipt);
}

// Detached from TaskReceipt: old journals must never accept a cancelled bind.
export interface BindRefusalContext {
  command: TaskCommand;
  original: Pick<TaskCommand, 'taskId' | 'commandId'> & { requestId: string };
  targetDigest: string;
  payload: { scope: Partial<CommandKey>; target: Record<string, unknown>; actions: readonly string[];
    grantId: string; contextId: string; contextDigest: string; expiresAt: number };
  // Negotiated on the authenticated channel, never read from the reply.
  hostVersion?: 'task.bindRefusal/v1';
  nodeVersion?: 'task.bindRefusal/v1';
}

/** Host only, from a durable pending -> refused decision mutually exclusive with entering create. */
export function bindRefusalProof(ctx: BindRefusalContext, decision: {
  taskId: string; commandId: string; requestId: string; payloadDigest: string; targetDigest: string;
  stage: 'refused-before-create'; sourceSeq: number; refusal: TaskRefusal;
}) {
  try {
    const { command: c, original, payload, targetDigest } = ctx;
    const { target, scope } = payload;
    const { requestId } = original;
    const { stage, sourceSeq, refusal } = decision;
    if (ctx.hostVersion !== 'task.bindRefusal/v1' || ctx.nodeVersion !== ctx.hostVersion
      || !isTaskCommand(c) || c.kind !== 'bind' || c.taskId !== original.taskId || c.commandId !== original.commandId
      || requestId !== `task_${identity(c)}` || taskHash(payload) !== c.payloadDigest || taskHash(target) !== targetDigest
      || decision.taskId !== c.taskId || decision.commandId !== c.commandId || decision.requestId !== requestId
      || decision.payloadDigest !== c.payloadDigest || decision.targetDigest !== targetDigest
      || !(['platformId','accountId','nodeId','botId','spaceId'] as const).every(k => scope[k] === c[k])
      || target.hostId !== c.hostId || !token(target.workspaceId) || !token(target.projectId) || !token(target.versionFamily)
      || !Number.isSafeInteger(target.grantEpoch) || Number(target.grantEpoch) < 0 || 'sessionId' in target || 'messages' in payload
      || !token(payload.grantId) || !token(payload.contextId) || typeof payload.contextDigest !== 'string'
      || !/^[a-f0-9]{64}$/.test(payload.contextDigest) || !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= 0
      || !Array.isArray(payload.actions) || !payload.actions.length || !payload.actions.every(token)
      || stage !== 'refused-before-create' || !Number.isSafeInteger(sourceSeq) || sourceSeq <= 0
      || (refusal !== 'busy' && refusal !== 'unverified')) return null;
    const sessionId = `s_${createHash('sha256').update(`${c.commandId}\0${requestId}`).digest('hex').slice(0,32)}`;
    const proof = { taskId:c.taskId, commandId:c.commandId, requestId, sessionId, targetDigest, payloadDigest:c.payloadDigest,
      phase:'cancelled' as const, stage, sourceSeq, refusal };
    return { ...proof, refusalDigest:taskHash(['task.bindRefusal/v1', c, proof]) };
  } catch { return null; }
}

/** Compare authenticated replies with the original intent and all prior terminal observations.
 * The digest binds fields, it cannot attest to host behavior or authorize a retry. */
export function verifyBindRefusal(ctx: BindRefusalContext, reply: unknown, prior: readonly unknown[]) {
  if (!reply || typeof reply !== 'object' || !Array.isArray(prior)) return 'unknown';
  const proof = bindRefusalProof(ctx, reply as NonNullable<ReturnType<typeof bindRefusalProof>>);
  if (!proof || !isDeepStrictEqual(reply,proof)) return 'unknown';
  for (const observed of prior) if (!isDeepStrictEqual(observed,proof)) return 'unknown';
  return 'refused';
}

function receiptDigest(c: TaskCommand, receipt: TaskReceipt) {
  if (rank[receipt.phase] < 2 && receipt.turnId === undefined && receipt.sourceSeq === undefined) return undefined;
  return taskHash([identity(c),c.kind,c.revision,c.payloadDigest,receipt]);
}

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

  private readRow(c: TaskCommand) {
    const row = this.db.prepare('SELECT * FROM task_commands WHERE command_id=?').get(c.commandId);
    if (!row) return;
    if (row.principal !== identity(c) || row.kind !== c.kind || row.revision !== c.revision || row.digest !== c.payloadDigest)
      throw new Error('command conflict');
    const raw = String(row.receipt);
    const stored = JSON.parse(raw);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('invalid persisted receipt');
    // Local corruption check only. Never expose this field or accept it on the wire.
    const {progressDigest, ...receipt} = stored;
    if (row.request_id !== `task_${row.principal}` || !validReceipt(c,receipt) || receipt.requestId !== row.request_id)
      throw new Error('invalid persisted receipt');
    if (progressDigest !== receiptDigest(c,receipt)) throw new Error('invalid persisted receipt');
    return {receipt:receipt as TaskReceipt,raw};
  }

  status(c: TaskCommand): TaskReceipt | undefined { return this.readRow(c)?.receipt; }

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
      const receipt = this.status(c);
      if (!receipt || (result.changes === 1 && receipt.phase !== 'unknown')) throw new Error('invalid intent');
      this.db.exec('COMMIT');
      return { fresh: result.changes === 1, receipt };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  record(c: TaskCommand, next: TaskReceipt): TaskReceipt {
    if (this.db.isTransaction) throw new Error('uncommitted receipt');
    // Re-evaluate the winning receipt on contention, including terminal/turn conflicts.
    // Retry only this local projection. No external command is reissued.
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = this.readRow(c);
      const prior = row?.receipt;
      if (!prior || prior.requestId !== next.requestId || next.phase === 'unknown' || !validReceipt(c,next)
        || (prior.sessionId && prior.sessionId !== next.sessionId) || (prior.turnId && prior.turnId !== next.turnId))
        throw new Error('invalid receipt');
      if ((prior.refusal || next.refusal) && prior.phase !== 'unknown' && prior.refusalDigest !== next.refusalDigest)
        throw new Error('conflicting refusal');
      const clean: TaskReceipt = {requestId:prior.requestId,phase:next.phase,sessionId:next.sessionId,
        ...(next.refusal ? {refusal:next.refusal,refusalDigest:next.refusalDigest} : {}),
        ...(next.turnId ? {turnId:next.turnId} : {}), ...(next.sourceSeq === undefined ? {} : {sourceSeq:next.sourceSeq})};
      if (rank[prior.phase] === 4 && prior.phase === next.phase) {
        if (prior.sourceSeq !== next.sourceSeq || prior.turnId !== next.turnId) throw new Error('conflicting receipt');
        return prior;
      }
      if (rank[prior.phase] > rank[next.phase] || (prior.sourceSeq !== undefined && (next.sourceSeq ?? -1) < prior.sourceSeq)) return prior;
      if ((rank[prior.phase] === 4 || (prior.sourceSeq !== undefined && prior.sourceSeq === next.sourceSeq)) && prior.phase !== next.phase)
        throw new Error('conflicting receipt');
      const result = this.db.prepare('UPDATE task_commands SET receipt=? WHERE command_id=? AND receipt=?')
        .run(JSON.stringify({...clean,progressDigest:receiptDigest(c,clean)}),c.commandId,row.raw);
      if (result.changes === 1) return clean;
    }
    throw new Error('receipt update not committed');
  }
}

/** Bytes in one context part before base64url encoding. */
export const TASK_CONTEXT_PART_BYTES = 48 * 1024;
/** platformCanonicalJson refuses values above PLATFORM_MAX_SIGNED_BYTES, so no task payload can be larger.
 * Node splitting, host buffers and Bridge quotas all derive from this one limit. */
export const TASK_CONTEXT_MAX_BYTES = PLATFORM_MAX_SIGNED_BYTES;
export const TASK_CONTEXT_MAX_PARTS = Math.ceil(TASK_CONTEXT_MAX_BYTES / TASK_CONTEXT_PART_BYTES);
const partBytes = TASK_CONTEXT_PART_BYTES;
const maxParts = TASK_CONTEXT_MAX_PARTS;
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

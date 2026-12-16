import { isMainThread } from 'node:worker_threads';
import type { DatabaseSync } from 'node:sqlite';
import { BOT_TASK_QUEUE_MAX_ITEMS, BotError } from '@dsh-mobile/protocol';
import type { TaskCommand, TaskReceipt } from '@dsh-mobile/protocol/task-journal';
import { z } from 'zod';
import { digest, readEvidence, requireTask, scopeSchema, taskId, type TaskCandidate, type TaskMessage, type TaskScope, type TaskSources } from './task-context.ts';

// Local policy + durable inputs must be verifiable even without a live directory.
export interface QueueSources extends TaskSources {
  matchesLocal(messages: readonly TaskMessage[], target: Readonly<TaskCandidate>): boolean;
}
const rev = z.number().int().positive();
const key = { taskId, itemId: taskId };
const change = { ...key, expectedRevision: rev, operationId: taskId };
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('stage'), taskId, operationId: taskId, taskRevision: rev, messageId: taskId, expiresAt: rev }),
  z.strictObject({ action: z.literal('edit'), ...change, messageId: taskId }),
  z.strictObject({ action: z.literal('withdraw'), ...change }),
  z.strictObject({ action: z.literal('claim'), ...key, expectedRevision: rev, operationId: taskId.optional() }),
  z.strictObject({ action: z.literal('get'), ...key }),
  z.strictObject({ action: z.literal('review'), ...key }),
]);
type Request = z.infer<typeof request>;

/** Wire arguments of `bot/task/queue/*` (without `threadId`). */
const queueRev = z.number().int().positive();
const queueRequest = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("bot/task/queue/list"), taskId }),
  z.strictObject({ method: z.literal("bot/task/queue/stage"), operationId: taskId, taskId, expectedRevision: queueRev, messageId: taskId, expiresAt: queueRev }),
  z.strictObject({ method: z.literal("bot/task/queue/edit"), operationId: taskId, taskId, itemId: taskId, expectedRevision: queueRev, messageId: taskId }),
  z.strictObject({ method: z.literal("bot/task/queue/withdraw"), operationId: taskId, taskId, itemId: taskId, expectedRevision: queueRev }),
  z.strictObject({ method: z.literal("bot/task/queue/review"), taskId, itemId: taskId }),
  z.strictObject({ method: z.literal("bot/task/queue/submit"), operationId: taskId, taskId, itemId: taskId, expectedRevision: queueRev }),
]);
export type TaskQueueRequest = z.infer<typeof queueRequest>;
export function parseTaskQueueRequest(method: string, args: unknown): TaskQueueRequest {
  requireTask(args && typeof args === "object" && !Array.isArray(args) && !("method" in args), "protocol/args-invalid");
  const parsed = queueRequest.safeParse({ ...args, method });
  requireTask(parsed.success, "protocol/args-invalid");
  return parsed.data;
}

export type QueueAnchor = {
  taskRevision: number; bindingRevision: number; contextId: string; contextRevision: number; contextDigest: string;
  targetDigest: string; expiresAt: number; command: TaskCommand;
};
type Anchor = QueueAnchor;
type Snapshot = {
  anchor: Anchor; check(extra?: TaskMessage[]): { receipt?: TaskReceipt; blocked: boolean; idle: boolean };
};
export type QueueItemState = 'staged' | 'withdrawn' | 'expired' | 'claimed' | 'submitted';
export type QueueItem = {
  taskId: string; itemId: string; ordinal: number; queueRevision: number; anchor: Anchor;
  originalRequestId?: string; messageId: string; contentDigest: string; expiresAt: number; recordedAt: number;
  state: QueueItemState;
  /** Only on `submitted`: the message command created by the consuming context append. */
  commandId?: string;
};
type Item = QueueItem;
export type QueueFact = ReturnType<TaskQueue['fact']>;
/** Internal reason. Non-live items report their state. */
export type QueueReason = 'await-host' | 'confirm' | 'earlier-item' | 'host-busy' | 'context-changed' | 'verify-original'
  | 'stop-undelivered' | 'revoked' | Exclude<QueueItemState, 'staged' | 'claimed'>;
export type QueueResult = QueueFact & { reason: QueueReason; syncedAt: number; original?: TaskReceipt };
export interface QueueHooks {
  /** Two-phase projection of committed facts. Runs after (never inside) the queue transaction. */
  project?(owner: string, taskId: string, sources: Pick<TaskSources, 'assertAccess'>): void;
  /** True when the message is already part of any task context or another live queue item. */
  reserved?(messageId: string, itemId: string): boolean;
  /** True while the stopped turn is still the latest non-terminal progress of this task. */
  stopActive?(owner: string, taskId: string, turnId: string): boolean;
}
const live = (state: QueueItemState) => state === 'staged' || state === 'claimed';

/** Immutable revisions double as replayable queue facts. No task event cursor or host receipt copy. */
export class TaskQueue {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly snapshot: (scope: TaskScope, id: string, sources: QueueSources, online: boolean) => Promise<Snapshot>;
  private readonly hooks: QueueHooks;
  // Set only inside the consuming transaction: the one claim the context append may pass.
  private consuming: { owner: string; taskId: string; itemId: string; revision: number } | undefined;
  constructor(db: DatabaseSync, now: () => number, snapshot: TaskQueue['snapshot'], hooks: QueueHooks = {}) {
    this.db = db;
    this.now = now;
    this.snapshot = snapshot;
    this.hooks = hooks;
    db.exec(`CREATE TABLE IF NOT EXISTS task_queue_items (
      owner TEXT NOT NULL, task_id TEXT NOT NULL, item_id TEXT NOT NULL, ordinal INTEGER NOT NULL, head INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner,item_id), UNIQUE(owner,task_id,ordinal)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS task_queue_facts (
      owner TEXT NOT NULL, item_id TEXT NOT NULL, revision INTEGER NOT NULL, operation_id TEXT,
      input_hash TEXT NOT NULL, data TEXT NOT NULL, checksum TEXT NOT NULL, PRIMARY KEY(owner,item_id,revision), UNIQUE(owner,operation_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS task_queue_freeze (id INTEGER PRIMARY KEY CHECK(id=1)) STRICT;
    CREATE TABLE IF NOT EXISTS task_queue_stops (
      owner TEXT NOT NULL, task_id TEXT NOT NULL, turn_id TEXT NOT NULL, PRIMARY KEY(owner,task_id)
    ) STRICT`);
  }

  freeze() {
    requireTask(isMainThread && !this.db.isTransaction);
    this.atomic(() => {
      this.db.exec('INSERT OR IGNORE INTO task_queue_freeze VALUES(1)');
      requireTask(this.db.prepare('SELECT 1 FROM task_queue_freeze WHERE id=1').get());
    });
  }
  private frozen() {
    return !!this.db.prepare('SELECT 1 FROM task_queue_freeze').get();
  }
  // Maintenance can expire abandoned items even after the reader's grant has lapsed.
  // No projection here: the next authorized read back-fills the events.
  expireDue() {
    requireTask(isMainThread);
    this.atomic(() => {
      const now = this.now();
      const due = this.db.prepare(`SELECT i.owner,i.task_id,i.item_id FROM task_queue_items i
        JOIN task_queue_facts f USING(owner,item_id) WHERE i.head=f.revision
        AND json_extract(f.data,'$.state')='staged' AND json_extract(f.data,'$.expiresAt')<=?`).all(now);
      for (const row of due) {
        const owner = String(row.owner);
        this.expire(owner,this.latest(owner,String(row.task_id),String(row.item_id)),now);
      }
    });
  }
  /** A stop applies to its own turn only, while that turn has not reached a terminal receipt. */
  stopped(owner: string, id: string) {
    const row = this.db.prepare('SELECT turn_id FROM task_queue_stops WHERE owner=? AND task_id=?').get(owner, id);
    if (!row) return false;
    return this.hooks.stopActive ? this.hooks.stopActive(owner, id, String(row.turn_id)) : true;
  }
  // A missing head or orphaned fact must never look like a free dispatch slot.
  private heads(owner: string, id: string) {
    const orphan = this.db.prepare(`SELECT 1 FROM task_queue_facts f LEFT JOIN task_queue_items i USING(owner,item_id)
      WHERE f.owner=? AND i.item_id IS NULL LIMIT 1`).get(owner);
    requireTask(!orphan, 'dsh/target-changed');
    const rows = this.db.prepare(`SELECT i.item_id,i.ordinal,i.head,COUNT(f.revision) AS n,MAX(f.revision) AS last,
      MIN(f.revision) AS first FROM task_queue_items i LEFT JOIN task_queue_facts f USING(owner,item_id)
      WHERE i.owner=? AND i.task_id=? GROUP BY i.item_id ORDER BY i.ordinal`).all(owner,id);
    return rows.map((row,index) => {
      requireTask(row.ordinal === index + 1 && row.head === row.n && row.last === row.head && row.first === 1,'dsh/target-changed');
      return this.latest(owner,id,String(row.item_id));
    });
  }
  /** Only the claim being consumed by the current transaction may pass. */
  assertNoClaim(owner: string,id: string) {
    const exempt = this.consuming;
    requireTask(!this.heads(owner,id).some(item => item.state === 'claimed' && !(exempt && this.db.isTransaction
      && exempt.owner === owner && exempt.taskId === id && exempt.itemId === item.itemId
      && exempt.revision === item.queueRevision)),'dsh/target-changed');
  }
  private atomic<T>(run: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = run(); this.db.exec('COMMIT'); return result; }
    catch (error) { if (this.db.isTransaction) this.db.exec('ROLLBACK'); throw error; }
  }
  // Facts are already durable. A refused or failed projection is re-run by the next authorized read.
  private project(owner: string, id: string, sources: Pick<TaskSources, 'assertAccess'>) {
    try { this.hooks.project?.(owner, id, sources); }
    catch (error) { if (!(error instanceof BotError)) throw error; }
  }
  async pause(scope: TaskScope, id: string, turn: string, sources: QueueSources) {
    requireTask(isMainThread);
    scope = scopeSchema.parse(scope);
    const snapshot = await this.snapshot(scope, taskId.parse(id), sources, false);
    return this.atomic(() => {
      const { receipt } = snapshot.check();
      requireTask(receipt?.phase === 'running' && receipt.turnId === taskId.parse(turn), 'dsh/target-changed');
      const owner = digest(scope);
      const prior = this.db.prepare('SELECT turn_id FROM task_queue_stops WHERE owner=? AND task_id=?').get(owner, id);
      // An old turn's settled stop does not block pausing a newer turn.
      if (prior && prior.turn_id !== turn && !this.stopped(owner, id)) {
        this.db.prepare('UPDATE task_queue_stops SET turn_id=? WHERE owner=? AND task_id=?').run(turn, owner, id);
      }
      this.db.prepare('INSERT OR IGNORE INTO task_queue_stops VALUES(?,?,?)').run(owner, id, turn);
      requireTask(this.db.prepare('SELECT turn_id FROM task_queue_stops WHERE owner=? AND task_id=?').get(owner, id)?.turn_id === turn);
      return { taskId: id, turnId: turn, state: 'stop-undelivered' } as const;
    });
  }
  private decode(owner: string, row: Record<string, unknown>) {
    const item = JSON.parse(String(row.data)) as Item;
    requireTask(item.itemId === row.item_id && item.taskId === row.task_id && item.ordinal === row.ordinal
      && item.queueRevision === row.revision && digest([owner, item]) === row.checksum, 'dsh/target-changed');
    return item;
  }
  private latest(owner: string, id: string, itemId: string) {
    const row = this.db.prepare(`SELECT i.*, f.revision,f.data,f.checksum FROM task_queue_items i JOIN task_queue_facts f USING(owner,item_id)
      WHERE i.owner=? AND i.task_id=? AND i.item_id=? AND f.revision=i.head`).get(owner, id, itemId);
    requireTask(row);
    return this.decode(owner, row);
  }
  /** Current head revision of one item, verified against its checksum. */
  head(owner: string, id: string, itemId: string): QueueItem {
    return this.latest(owner, id, itemId);
  }
  /** View of a settled (non-live) head without any authorization snapshot. */
  settled(owner: string, id: string, itemId: string): QueueResult {
    const item = this.latest(owner, id, itemId);
    requireTask(!live(item.state), 'dsh/target-changed');
    return { ...this.fact(owner, item), reason: item.state as QueueReason, syncedAt: this.now() } as QueueResult;
  }
  /** The fact written under an operation id, if any. */
  operation(owner: string, operationId: string) {
    const row = this.db.prepare('SELECT item_id,revision,input_hash FROM task_queue_facts WHERE owner=? AND operation_id=?')
      .get(owner, operationId);
    return row ? { itemId: String(row.item_id), revision: Number(row.revision), hash: String(row.input_hash) } : undefined;
  }
  private save(owner: string, item: Item, operation: string | null, hash: string) {
    const result = this.db.prepare('INSERT INTO task_queue_facts VALUES(?,?,?,?,?,?,?)')
      .run(owner, item.itemId, item.queueRevision, operation, hash, JSON.stringify(item), digest([owner, item]));
    requireTask(result.changes === 1 && this.db.prepare(`UPDATE task_queue_items SET head=?
      WHERE owner=? AND item_id=? AND head=?`).run(item.queueRevision, owner, item.itemId, item.queueRevision - 1).changes === 1);
    requireTask(digest(this.latest(owner, item.taskId, item.itemId)) === digest(item));
    return item;
  }
  private expire(owner: string, item: Item, now: number) {
    if (item.state !== 'staged' || now < item.expiresAt) return item;
    return this.save(owner, { ...item, state: 'expired', queueRevision: item.queueRevision + 1, recordedAt: now }, null, '');
  }
  fact(owner: string, item: Item) {
    const { taskId, itemId, ordinal, queueRevision, recordedAt, state, expiresAt, anchor, messageId } = item;
    const { taskRevision, bindingRevision, contextId, contextRevision, command } = anchor;
    return {
      taskId, itemId, ordinal, queueRevision, recordedAt, state, expiresAt, taskRevision, bindingRevision, contextId, contextRevision,
      messageId, sourceKey: digest(['queue', owner, taskId, itemId, queueRevision]), originalCommandId: command.commandId,
      mode: 'notify' as const, ...(item.commandId ? { commandId: item.commandId } : {}),
    };
  }
  /** Committed facts of one task after a durable rowid watermark, in commit order. Checksums are verified. */
  pendingFacts(owner: string, id: string, after: number, limit: number) {
    return this.db.prepare(`SELECT f.rowid AS rid, i.*, f.revision,f.data,f.checksum FROM task_queue_facts f
      JOIN task_queue_items i USING(owner,item_id) WHERE f.owner=? AND i.task_id=? AND f.rowid>? ORDER BY f.rowid LIMIT ?`)
      .all(owner, id, after, limit).map(row => ({ rowid: Number(row.rid), fact: this.fact(owner, this.decode(owner, row)) }));
  }
  /** sourceKey of the task's fact stored at `rowid`, if that row still exists and belongs to the task. */
  factKeyAt(owner: string, id: string, rowid: number) {
    const row = this.db.prepare(`SELECT i.*, f.revision,f.data,f.checksum FROM task_queue_facts f
      JOIN task_queue_items i USING(owner,item_id) WHERE f.owner=? AND i.task_id=? AND f.rowid=?`).get(owner, id, rowid);
    if (!row) return undefined;
    try { return this.fact(owner, this.decode(owner, row)).sourceKey; } catch { return undefined; }
  }
  /** Highest fact rowid of one task (0 when none). Cheap pre-check before opening a projection transaction. */
  lastFact(owner: string, id: string) {
    const row = this.db.prepare(`SELECT MAX(f.rowid) AS rid FROM task_queue_facts f JOIN task_queue_items i USING(owner,item_id)
      WHERE f.owner=? AND i.task_id=?`).get(owner, id);
    return typeof row?.rid === 'number' ? row.rid : 0;
  }
  async facts(input: TaskScope, id: string, sources: QueueSources) {
    requireTask(isMainThread);
    const scope = scopeSchema.parse(input), owner = digest(scope);
    const snapshot = await this.snapshot(scope, taskId.parse(id), sources, false);
    const result = this.atomic(() => {
      snapshot.check();
      const now = this.now();
      for (const item of this.heads(owner,id)) this.expire(owner,item,now);
      return this.db.prepare(`SELECT i.*, f.revision,f.data,f.checksum FROM task_queue_items i JOIN task_queue_facts f USING(owner,item_id)
        WHERE i.owner=? AND i.task_id=? ORDER BY i.ordinal,f.revision`).all(owner, id)
        .map(row => this.fact(owner, this.decode(owner, row)));
    });
    this.project(owner, id, sources);
    return result;
  }
  private reasonFor(owner: string, item: Item, heads: Item[], now: number,
    ctx: { stale: boolean; blocked: boolean; idle: boolean; online: boolean }): QueueReason {
    const waiting = heads.some(head => head.ordinal < item.ordinal && live(this.expire(owner,head,now).state));
    // A message another context or item started using after staging can only be withdrawn.
    const reused = live(item.state) && !!this.hooks.reserved?.(item.messageId, item.itemId);
    const reason: QueueReason = ctx.stale || reused ? 'context-changed' : this.stopped(owner, item.taskId) ? 'stop-undelivered'
      : ctx.blocked ? 'verify-original' : waiting ? 'earlier-item'
      : !live(item.state) ? item.state as QueueReason : !ctx.online ? 'await-host' : ctx.idle ? 'confirm' : 'host-busy';
    return live(item.state) ? reason : item.state as QueueReason;
  }
  /**
   * Heads in ordinal order, at most {@link BOT_TASK_QUEUE_MAX_ITEMS}. Works offline and for tasks that are no
   * longer authorized (`revoked`). Expiry is settled lazily in the same transaction.
   */
  async list(input: TaskScope, id: string, sources: QueueSources, revoked: boolean) {
    requireTask(isMainThread);
    const scope = scopeSchema.parse(input), owner = digest(scope);
    let snapshot: Snapshot | undefined;
    if (!revoked) {
      try { snapshot = await this.snapshot(scope, taskId.parse(id), sources, false); }
      catch (error) { if (!(error instanceof BotError)) throw error; }
    }
    const result = this.atomic(() => {
      sources.assertAccess();
      const now = this.now();
      let check: ReturnType<Snapshot['check']> | undefined;
      if (snapshot) {
        try { check = snapshot.check(); } catch (error) { if (!(error instanceof BotError)) throw error; }
        sources.assertAccess();
      }
      const heads = this.heads(owner, id).map(item => this.expire(owner, item, now));
      return heads.slice(0, BOT_TASK_QUEUE_MAX_ITEMS).map(item => {
        let reason: QueueReason = 'revoked';
        let stale = false;
        if (check && snapshot) {
          const anchor = snapshot.anchor;
          stale = digest(item.anchor) !== digest(anchor);
          const comparable = !stale || (item.anchor.taskRevision < anchor.taskRevision
            && item.anchor.bindingRevision === anchor.bindingRevision && item.anchor.targetDigest === anchor.targetDigest);
          const sameOriginal = stale || !item.originalRequestId || item.originalRequestId === check.receipt?.requestId;
          if (comparable && sameOriginal) reason = this.reasonFor(owner, item, heads, now, { ...check, stale: stale || !!check.receipt?.refusal, online: false });
        }
        if (!live(item.state)) reason = item.state as QueueReason;
        return {
          ...this.fact(owner, item), reason, syncedAt: now,
          ...(!stale && check?.receipt && reason === 'verify-original' ? { original: check.receipt } : {}),
        } as QueueResult;
      });
    });
    this.project(owner, id, sources);
    return result;
  }
  async handle(input: TaskScope, args: Request, sources: QueueSources, mode: { revoked?: boolean } = {}): Promise<QueueResult> {
    requireTask(isMainThread);
    const scope = scopeSchema.parse(input), owner = digest(scope), req = request.parse(args);
    if (mode.revoked) return this.handleRevoked(owner, req, sources);
    const online = req.action === 'review' || req.action === 'claim';
    const snapshot = await this.snapshot(scope, req.taskId, sources, online);
    const { anchor } = snapshot;
    const itemId = req.action === 'stage' ? digest([owner, req.operationId]) : req.itemId;
    const before = req.action === 'stage' ? undefined : this.latest(owner, req.taskId, itemId);
    const messageId = 'messageId' in req ? req.messageId : online ? before?.messageId : undefined;
    const evidence = messageId ? await readEvidence(scope, [messageId], sources) : undefined;
    const hash = digest([req, 'messageId' in req ? evidence!.digest : null]);
    const result = this.atomic(() => {
      const { receipt, blocked, idle } = snapshot.check(evidence?.messages);
      const heads = this.heads(owner,req.taskId);
      const now = this.now();
      if (evidence) {
        const m = evidence.messages[0]!;
        // Formal answers, approvals, replies and corrections stay with P4; only a plain human note may wait here.
        requireTask(m.source === 'human' && !m.options && !m.items && !m.deniedActions && !m.nonAnswer
          && !m.replyTo && !m.supersedes && !m.selectedIds && !m.selectedItemId);
      }
      sources.assertAccess();
      const operation = 'operationId' in req && req.operationId ? req.operationId : null;
      const prior = operation && this.db.prepare('SELECT input_hash FROM task_queue_facts WHERE owner=? AND operation_id=?').get(owner, operation);
      if (prior) requireTask(prior.input_hash === hash, 'turn/request-id-conflict');
      // A message used by any context or another live item can never be queued twice.
      if (!prior && 'messageId' in req) requireTask(!this.hooks.reserved?.(req.messageId, itemId), 'protocol/args-invalid');
      let stale = false;
      let item: Item;
      if (req.action === 'stage' && !prior) {
        requireTask(req.taskRevision === anchor.taskRevision && req.expiresAt > now && req.expiresAt <= anchor.expiresAt, 'dsh/target-changed');
        requireTask(heads.length < BOT_TASK_QUEUE_MAX_ITEMS, 'protocol/args-invalid');
        const row = this.db.prepare(`INSERT INTO task_queue_items(owner,task_id,item_id,ordinal) SELECT ?,?,?,COALESCE(MAX(ordinal),0)+1
          FROM task_queue_items WHERE owner=? AND task_id=? RETURNING ordinal`).get(owner, req.taskId, itemId, owner, req.taskId);
        requireTask(row);
        item = this.save(owner, {
          taskId: req.taskId, itemId, ordinal: Number(row.ordinal), queueRevision: 1, anchor,
          ...(receipt ? { originalRequestId: receipt.requestId } : {}),
          messageId: req.messageId, contentDigest: evidence!.digest, expiresAt: req.expiresAt, recordedAt: now, state: 'staged'
        }, operation, hash);
      } else {
        item = this.expire(owner, this.latest(owner, req.taskId, itemId), now);
        stale = digest(item.anchor) !== digest(anchor);
        if (stale) requireTask((req.action === 'get' || req.action === 'withdraw')
          && item.anchor.taskRevision < anchor.taskRevision && item.anchor.bindingRevision === anchor.bindingRevision
          && item.anchor.targetDigest === anchor.targetDigest, 'dsh/target-changed');
        else requireTask(!item.originalRequestId || item.originalRequestId === receipt?.requestId, 'dsh/target-changed');
      }
      if (online && item.state === 'staged') requireTask(item.contentDigest === evidence?.digest
        && before?.queueRevision === item.queueRevision, 'dsh/target-changed');
      if (receipt?.refusal) {
        requireTask(prior || !('messageId' in req), 'dsh/target-changed');
        stale = true; // Only a new preview and confirmation can include the refused text.
      }
      const reason = this.reasonFor(owner, item, heads, now, { stale, blocked, idle, online });
      if (!prior && 'expectedRevision' in req) {
        // An unconsumed claim may still be withdrawn. Every other change needs a staged head.
        requireTask((item.state === 'staged' || (req.action === 'withdraw' && item.state === 'claimed'))
          && item.queueRevision === req.expectedRevision, 'dsh/target-changed');
        if (req.action === 'claim') requireTask(reason === 'confirm' && !this.frozen());
        item = this.save(owner, {
          ...item, queueRevision: item.queueRevision + 1, recordedAt: now,
          ...(req.action === 'edit' ? { messageId: req.messageId, contentDigest: evidence!.digest, state: 'staged' }
            : { state: req.action === 'withdraw' ? 'withdrawn' : 'claimed' })
        }, operation, hash);
      }
      return {
        ...this.fact(owner, item), reason: live(item.state) ? reason : item.state as QueueReason, syncedAt: now,
        ...(!stale && receipt ? { original: receipt } : {})
      } as QueueResult;
    });
    this.project(owner, req.taskId, sources);
    return result;
  }
  // No authorization snapshot exists any more: only read and withdraw, never report a runnable reason.
  private handleRevoked(owner: string, req: Request, sources: QueueSources): QueueResult {
    requireTask(req.action === 'get' || req.action === 'review' || req.action === 'withdraw');
    const hash = digest([req, null]);
    const result = this.atomic(() => {
      sources.assertAccess();
      const now = this.now();
      this.heads(owner, req.taskId);
      const operation = req.action === 'withdraw' ? req.operationId : null;
      const prior = operation && this.db.prepare('SELECT input_hash FROM task_queue_facts WHERE owner=? AND operation_id=?').get(owner, operation);
      if (prior) requireTask(prior.input_hash === hash, 'turn/request-id-conflict');
      let item = this.expire(owner, this.latest(owner, req.taskId, req.itemId), now);
      if (!prior && req.action === 'withdraw') {
        requireTask(live(item.state) && item.queueRevision === req.expectedRevision, 'dsh/target-changed');
        item = this.save(owner, { ...item, queueRevision: item.queueRevision + 1, recordedAt: now, state: 'withdrawn' }, operation, hash);
      }
      return { ...this.fact(owner, item), reason: live(item.state) ? 'revoked' : item.state as QueueReason, syncedAt: now } as QueueResult;
    });
    this.project(owner, req.taskId, sources);
    return result;
  }
  /**
   * Consume exactly one claim. `apply` runs inside this transaction (the task context append) and returns
   * the new message command id; the `submitted` fact is written in the same commit.
   */
  consume(owner: string, id: string, itemId: string, revision: number, anchor: Anchor, sources: Pick<TaskSources, 'assertAccess'>,
    apply: (item: QueueItem) => string) {
    requireTask(isMainThread && !this.db.isTransaction);
    const result = this.atomic(() => {
      sources.assertAccess();
      const now = this.now();
      const heads = this.heads(owner, id);
      const item = this.latest(owner, id, itemId);
      requireTask(item.state === 'claimed' && item.queueRevision === revision && digest(item.anchor) === digest(anchor)
        && !this.frozen() && !this.stopped(owner, id)
        && !heads.some(head => head.ordinal < item.ordinal && live(this.expire(owner, head, now).state)), 'dsh/target-changed');
      this.consuming = { owner, taskId: id, itemId, revision };
      let commandId: string;
      try { commandId = apply(item); } finally { this.consuming = undefined; }
      requireTask(taskId.safeParse(commandId).success, 'dsh/target-changed');
      sources.assertAccess();
      const next = this.save(owner, { ...item, state: 'submitted', commandId, queueRevision: item.queueRevision + 1, recordedAt: now }, null, '');
      return { ...this.fact(owner, next), reason: 'submitted' as QueueReason, syncedAt: now } as QueueResult;
    });
    this.project(owner, id, sources);
    return result;
  }
}

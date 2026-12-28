import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BOT_THREAD_MAX_PER_BOT, isOwnedBotThreadId, parseBotThreadListResponse,
  type BotHistoryItem, type BotThreadListArgs, type BotTurnTerminalStatus,
} from '@dsh-mobile/protocol';
import { BotThreadStore } from './thread-store.ts';
import type { PersonalNode } from './personal-node.ts';
import { failPersonal as deny } from './personal-model.ts';

type Grant = { bindingId: string; grantRev: number };
interface Intent extends Grant {
  operationId: string; hostRequestId: string; threadId: string; model: string;
  policyRev: number; definitionRev: number; inputTokens: number;
}
export interface PersonalTurn extends Intent { turnId: string; maxOutputTokens: number; day: string }
type Evidence = Grant & { operationId: string; turnId: string; threadId: string; definitionRev: number; policyRev: number;
  status: 'reserved' | 'running' | 'not_dispatched' | BotTurnTerminalStatus };
export type MessageRef = { turnId: string; messageId: string; role: 'user' | 'assistant'; digest: string; createdAt: number };
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

/** The node's exclusive recovery lock and owner marker cover both personal databases. Only a
 * committed pair of references makes Mastra messages readable. A crash cannot publish half a reply. */
export class PersonalLedger {
  private readonly db: DatabaseSync;
  private readonly topics: BotThreadStore;
  private readonly node: PersonalNode;

  constructor(node: PersonalNode) {
    node.recheck();
    this.node = node;
    const db = this.db = new DatabaseSync(join(node.dataDir, 'ledger.sqlite'));
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=EXTRA; PRAGMA fullfsync=ON');
      this.topics = new BotThreadStore(db);
      this.transaction(() => {
        db.exec(`
          CREATE TABLE IF NOT EXISTS personal_preference (id INTEGER PRIMARY KEY CHECK(id=1), model TEXT NOT NULL) STRICT;
          CREATE TABLE IF NOT EXISTS personal_turn (
            turnId TEXT PRIMARY KEY, bindingId TEXT NOT NULL, grantRev INTEGER NOT NULL, operationId TEXT NOT NULL,
            hostRequestId TEXT NOT NULL UNIQUE, threadId TEXT NOT NULL REFERENCES bot_threads(thread_id),
            definitionRev INTEGER NOT NULL, policyRev INTEGER NOT NULL, model TEXT NOT NULL, day TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('reserved','running','completed','failed','cancelled','incomplete','unknown','not_dispatched')),
            charged INTEGER NOT NULL CHECK(charged>=0), estimated INTEGER NOT NULL DEFAULT 1,
            UNIQUE(bindingId,operationId)
          ) STRICT;
          CREATE INDEX IF NOT EXISTS personal_by_day ON personal_turn(day);
          CREATE INDEX IF NOT EXISTS personal_by_operation ON personal_turn(operationId);
          CREATE UNIQUE INDEX IF NOT EXISTS personal_active ON personal_turn((1)) WHERE status IN ('reserved','running');
          CREATE TABLE IF NOT EXISTS personal_message (
            seq INTEGER PRIMARY KEY, messageId TEXT NOT NULL UNIQUE, threadId TEXT NOT NULL, turnId TEXT NOT NULL REFERENCES personal_turn(turnId),
            role TEXT NOT NULL CHECK(role IN ('user','assistant')), digest TEXT NOT NULL, createdAt INTEGER NOT NULL,
            UNIQUE(turnId, role)
          ) STRICT;
          CREATE INDEX IF NOT EXISTS personal_history ON personal_message(threadId,seq);
          UPDATE personal_turn SET status='not_dispatched', charged=0 WHERE status='reserved';
          UPDATE personal_turn SET status='unknown' WHERE status='running';
        `);
        this.topics.ensureMainThread(node.botId, node.ownerId);
      });
    } catch (cause) { db.close(); throw cause; }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (cause) { this.db.exec('ROLLBACK'); throw cause; }
  }

  close() { this.db.close(); }

  thread(id?: string) {
    const { botId, ownerId } = this.node;
    if (!id || !isOwnedBotThreadId(id, botId, ownerId)) deny('permission/denied');
    const row = this.topics.getThread(botId, ownerId, id);
    if (!row || row.archived) deny('permission/denied');
    return row;
  }

  threads(args: BotThreadListArgs) {
    const { botId, ownerId } = this.node;
    const threads = this.topics.listThreads(botId, ownerId, args);
    if (!parseBotThreadListResponse({ threads }) || threads.some(t => !isOwnedBotThreadId(t.threadId, botId, ownerId))) deny('storage/unavailable');
    return threads;
  }

  checkCreate() {
    if (this.topics.countThreads(this.node.botId, this.node.ownerId) >= BOT_THREAD_MAX_PER_BOT) deny('quota/exceeded');
  }

  createThread(title?: string) {
    this.checkCreate();
    return this.topics.createThread(this.node.botId, this.node.ownerId, title);
  }

  model() {
    const row = this.db.prepare('SELECT model FROM personal_preference WHERE id=1').get();
    return row ? String(row.model) : this.node.config.defaultModel;
  }

  select(model: string) { this.db.prepare('INSERT OR REPLACE INTO personal_preference VALUES(1,?)').run(model); }

  // Reservations and settlements use a single row. Uncertain dispatch keeps its entire reservation.
  available(now = Date.now()) {
    if (this.db.prepare("SELECT 1 FROM personal_turn WHERE status IN ('reserved','running')").get()) deny('rate/limited');
    const { maxDailyTokens, maxDailyTurns } = this.node.config;
    const usage = this.db.prepare(`SELECT count(*) AS turns, coalesce(sum(charged),0) AS tokens
      FROM personal_turn WHERE day=? AND status!='not_dispatched'`).get(utcDay(now))!;
    if (Number(usage.turns) >= maxDailyTurns || Number(usage.tokens) >= maxDailyTokens) deny('quota/exceeded');
    return maxDailyTokens - Number(usage.tokens);
  }

  reserve(intent: Intent, now = Date.now()): PersonalTurn {
    return this.transaction(() => {
      this.thread(intent.threadId);
      const { bindingId, grantRev, operationId, hostRequestId, threadId, definitionRev, policyRev, model, inputTokens } = intent;
      if (this.db.prepare('SELECT 1 FROM personal_turn WHERE (bindingId=? AND operationId=?) OR hostRequestId=?')
        .get(bindingId, operationId, hostRequestId)) deny('operation/conflict');
      const maxOutputTokens = Math.min(4096, this.available(now) - inputTokens);
      if (!Number.isSafeInteger(inputTokens) || inputTokens < 1 || maxOutputTokens < 1) deny('quota/exceeded');
      const turnId = randomBytes(16).toString('hex'), day = utcDay(now);
      this.db.prepare(`INSERT INTO personal_turn(turnId,bindingId,grantRev,operationId,hostRequestId,threadId,
        definitionRev,policyRev,model,day,status,charged) VALUES(?,?,?,?,?,?,?,?,?,?,'reserved',?)`)
        .run(turnId, bindingId, grantRev, operationId, hostRequestId, threadId, definitionRev, policyRev, model, day, inputTokens + maxOutputTokens);
      return { ...intent, turnId, maxOutputTokens, day };
    });
  }

  dispatch(turn: PersonalTurn, now = Date.now()) {
    this.thread(turn.threadId);
    const { maxDailyTokens, maxDailyTurns } = this.node.config;
    if (turn.day !== utcDay(now) || this.model() !== turn.model) deny('operation/conflict');
    const result = this.db.prepare(`UPDATE personal_turn SET status='running' WHERE turnId=? AND status='reserved'
      AND bindingId=? AND grantRev=? AND operationId=? AND threadId=? AND policyRev=? AND definitionRev=? AND day=? AND model=? AND charged=?
      AND (SELECT count(*) <= ? AND sum(charged) <= ? FROM personal_turn WHERE day=? AND status!='not_dispatched')`)
      .run(turn.turnId, turn.bindingId, turn.grantRev, turn.operationId, turn.threadId, turn.policyRev, turn.definitionRev, turn.day,
        turn.model, turn.inputTokens + turn.maxOutputTokens, maxDailyTurns, maxDailyTokens, turn.day);
    if (result.changes !== 1) deny('operation/conflict');
  }

  checkReservation(turn: PersonalTurn, dispatched: boolean) {
    if (!this.db.prepare(`SELECT 1 FROM personal_turn WHERE turnId=? AND bindingId=? AND grantRev=? AND operationId=?
      AND threadId=? AND model=? AND policyRev=? AND definitionRev=? AND day=? AND charged=? AND status=?`)
      .get(turn.turnId, turn.bindingId, turn.grantRev, turn.operationId, turn.threadId, turn.model, turn.policyRev,
        turn.definitionRev, turn.day, turn.inputTokens + turn.maxOutputTokens, dispatched ? 'running' : 'reserved')) deny('storage/unavailable');
  }

  settle(turn: PersonalTurn, status: BotTurnTerminalStatus | 'not_dispatched', charged: number, estimated: boolean,
    messages?: [BotHistoryItem, BotHistoryItem]) {
    this.transaction(() => {
      const result = this.db.prepare(`UPDATE personal_turn SET status=?, charged=?, estimated=? WHERE turnId=?
        AND bindingId=? AND grantRev=? AND threadId=? AND operationId=? AND status=?`)
        .run(status, status === 'not_dispatched' ? 0 : charged, Number(estimated), turn.turnId, turn.bindingId, turn.grantRev,
          turn.threadId, turn.operationId, status === 'not_dispatched' ? 'reserved' : 'running');
      if (result.changes !== 1) deny('operation/conflict');
      if (status !== 'completed') return;
      if (!messages || messages[0].role !== 'user' || messages[1].role !== 'assistant') deny('storage/unavailable');
      const save = this.db.prepare('INSERT INTO personal_message(messageId,threadId,turnId,role,digest,createdAt) VALUES(?,?,?,?,?,?)');
      for (const message of messages) {
        if (message.turnId !== turn.turnId || message.messageId !== `${message.role}:${turn.turnId}`) deny('storage/unavailable');
        save.run(message.messageId, turn.threadId, turn.turnId, message.role, digest(message.text), message.createdAt);
      }
      const { botId, ownerId } = this.node;
      const at = messages[1].createdAt;
      if (this.db.prepare(`UPDATE bot_threads SET message_count=message_count+2,last_message_at=?,updated_at=?
        WHERE thread_id=? AND bot_id=? AND account_id=? AND archived=0`).run(at, at, turn.threadId, botId, ownerId).changes !== 1) deny('storage/unavailable');
    });
  }

  private verify(peer: Grant, threadId: string, row?: Evidence) {
    this.thread(threadId);
    if (row && (row.bindingId !== peer.bindingId || row.grantRev !== peer.grantRev || row.threadId !== threadId)) deny('permission/denied');
    return row;
  }

  lookup(peer: Grant, operationId: string, threadId: string) {
    const row = this.db.prepare('SELECT * FROM personal_turn WHERE operationId=? ORDER BY bindingId=? DESC LIMIT 1')
      .get(operationId, peer.bindingId) as Evidence | undefined;
    return this.verify(peer, threadId, row);
  }

  byTurn(peer: Grant, turnId: string, threadId: string) {
    return this.verify(peer, threadId, this.db.prepare('SELECT * FROM personal_turn WHERE turnId=?').get(turnId) as Evidence | undefined);
  }

  committed(turnId: string, threadId: string): MessageRef[] {
    const refs = this.db.prepare(`SELECT messageId,turnId,role,digest,createdAt FROM personal_message
      WHERE turnId=? AND threadId=? ORDER BY seq`).all(turnId, threadId) as MessageRef[];
    if (refs.length !== 2 || refs[0].role !== 'user' || refs[1].role !== 'assistant') deny('storage/unavailable');
    return refs;
  }

  page(threadId: string, recent: boolean, limit: number, cursor?: string): MessageRef[] {
    this.thread(threadId);
    const prefix = recent ? 'before:' : 'after:';
    const anchor = cursor?.startsWith(prefix) ? this.db.prepare('SELECT seq FROM personal_message WHERE threadId=? AND messageId=?')
      .get(threadId, cursor.slice(prefix.length)) : undefined;
    if (cursor !== undefined && !anchor) deny('protocol/args-invalid');
    return this.db.prepare(`SELECT m.messageId,m.turnId,m.role,m.digest,m.createdAt FROM personal_message m JOIN personal_turn t
      ON t.turnId=m.turnId AND t.threadId=m.threadId AND t.status='completed' WHERE m.threadId=?
      AND m.seq ${recent ? '<' : '>'} ? ORDER BY m.seq ${recent ? 'DESC' : 'ASC'} LIMIT ?`)
      .all(threadId, anchor?.seq ?? (recent ? Number.MAX_SAFE_INTEGER : 0), limit) as MessageRef[];
  }
}

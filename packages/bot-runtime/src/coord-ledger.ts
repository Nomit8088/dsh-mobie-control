import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { BotError, BOT_COORD_DEFAULT_LIMIT, BOT_COORD_PAGE_BYTES, BOT_PUSH_EVENT_LIFETIME_MS, botValueCanonicalJson,
  makeBotPushEventId, parseBotCoordResult, type BotCoordEvent, type BotCoordGoal, type BotCoordItem,
  type BotCoordRpcArgsMap, type BotDispatchDecision, type BotDispatchPending, type BotDispatchState, type BotTaskPushKind } from "@dsh-mobile/protocol";
import type { PendingAction } from "./pending-action.ts";

const uid = (prefix: string) => prefix + randomBytes(16).toString("hex");
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const digest = (data: unknown) => sha(botValueCanonicalJson(data));
const denied = () => new BotError("permission/denied");
const conflict = () => new BotError("dsh/target-changed");
export interface CoordScope { nodeId: string; botId: string; accountId: string; spaceId: string; threadId: string }
export interface CoordBinding {
  hostId: string; grantEpoch: number; switchRevision: number; accountEpoch: number; nodeEpoch: number; botGrantEpoch: number;
  personalEpoch?: string; sessionId?: string; loginSessionId?: string; loginExpiresAt?: number;
}
export interface CoordSource extends CoordScope {
  route: BotCoordItem["route"]; requestId: string; sourceMessageId: string; auth: CoordBinding; sourceRef?: string;
}
export interface CoordRow extends CoordSource, BotCoordItem {
  goalId: string; sourceRevision: number; runId?: string; ended?: boolean;
  observation?: { sourceId: string; revision: number; kind: string; verifiedAt: number };
}
// The private lookup has no message, goal, receipt, presentation fields or executable material.
export type CoordProbe = Pick<CoordRow, keyof CoordScope | 'itemId' | 'requestId' | 'auth' | 'route' | 'delivery' |
  'revision' | 'sourceRevision' | 'runId' | 'observation' | 'ended'>;
export type CoordView = CoordScope & { visible: (row: CoordProbe) => boolean };
export interface CoordFact {
  observation?: CoordRow['observation'];
  receipt?: BotCoordItem["receipt"];
  revision: number; kind: BotCoordEvent["kind"]; summary: string; at: number;
  delivery?: BotCoordItem["delivery"]; execution?: BotCoordItem["execution"]; pending?: BotCoordItem["pending"];
  runId?: string; stageId?: string; evidenceRef?: string; ended?: boolean; sessionId?: string;
  historical?: boolean; nativeApproval?: boolean; snapshot?: boolean; expiresAt?: number;
}
const owner = (s: CoordScope) => JSON.stringify([s.nodeId, s.accountId, s.botId, s.spaceId]);
const ref = (s: CoordSource) => digest([s.route, s.auth.hostId, s.sourceRef ?? s.requestId]);
const material = (action: PendingAction): BotDispatchPending => ({ confirmId: action.confirmId, turnId: action.turnId,
  toolCallId: action.toolCallId, argsDigest: action.argsDigest, revision: 1, expiresAt: action.expiresAt, preview: action.preview });
interface PendingRow { confirmId: string; itemId: string; state: BotDispatchState; revision: number; expiresAt: number; body: string | null; checksum: string }
export interface Report { eventId: string; itemId: string; kind: BotTaskPushKind; occurredAt: number; expiresAt: number; attempts: number; status: string }

/** Shares the turn journal connection. Nested source writes participate in the caller's commit. */
export class CoordLedger {
  private batch?: { goalId: string; stage?: string }[];
  onChange?: (row: CoordRow, lastSeq: number) => void;
  constructor(private readonly db: DatabaseSync) {
    this.atomic(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS coord_version(version INTEGER PRIMARY KEY) STRICT;
        INSERT OR IGNORE INTO coord_version VALUES(1);
        CREATE TABLE IF NOT EXISTS coord_goal(scope TEXT NOT NULL, goalId TEXT PRIMARY KEY, accountId TEXT NOT NULL, botId TEXT NOT NULL,
          originThreadId TEXT NOT NULL, sourceMessageId TEXT NOT NULL, title TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
          createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, completedAt INTEGER, hold INTEGER NOT NULL DEFAULT 0,
          UNIQUE(scope,originThreadId,sourceMessageId)) STRICT;
        CREATE INDEX IF NOT EXISTS coord_recent ON coord_goal(scope,originThreadId,updatedAt DESC,goalId);
        CREATE TABLE IF NOT EXISTS coord_item(itemId TEXT PRIMARY KEY,scope TEXT NOT NULL,goalId TEXT NOT NULL REFERENCES coord_goal ON DELETE CASCADE,
          ordinal INTEGER NOT NULL,source TEXT NOT NULL,record TEXT NOT NULL,UNIQUE(scope,source),UNIQUE(goalId,ordinal)) STRICT;
        CREATE TABLE IF NOT EXISTS coord_event(eventId TEXT PRIMARY KEY,goalId TEXT NOT NULL REFERENCES coord_goal ON DELETE CASCADE,
          itemId TEXT NOT NULL REFERENCES coord_item ON DELETE CASCADE,seq INTEGER NOT NULL,sourceKey TEXT NOT NULL,record TEXT NOT NULL,
          UNIQUE(goalId,seq),UNIQUE(itemId,sourceKey)) STRICT;
        CREATE TABLE IF NOT EXISTS pending_dispatch(confirmId TEXT PRIMARY KEY,itemId TEXT NOT NULL UNIQUE REFERENCES coord_item ON DELETE CASCADE,
          scope TEXT NOT NULL,turnId TEXT NOT NULL,toolCallId TEXT NOT NULL,requestId TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL,
          expiresAt INTEGER NOT NULL,checksum TEXT NOT NULL,body TEXT,UNIQUE(scope,turnId,toolCallId),UNIQUE(scope,requestId)) STRICT;
        CREATE INDEX IF NOT EXISTS coord_expiry ON pending_dispatch(state,expiresAt);
        CREATE TABLE IF NOT EXISTS coord_operation(scope TEXT NOT NULL,operationId TEXT NOT NULL,argsDigest TEXT NOT NULL,result TEXT NOT NULL,
          expiresAt INTEGER NOT NULL,PRIMARY KEY(scope,operationId)) STRICT;
        CREATE TABLE IF NOT EXISTS report_outbox(eventId TEXT PRIMARY KEY,itemId TEXT NOT NULL REFERENCES coord_item ON DELETE CASCADE,
          kind TEXT NOT NULL,occurredAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
          nextAt INTEGER NOT NULL,status TEXT NOT NULL) STRICT;
        CREATE INDEX IF NOT EXISTS coord_due ON report_outbox(status,nextAt);
        CREATE TABLE IF NOT EXISTS coord_erasing(botId TEXT NOT NULL,accountId TEXT NOT NULL,threadId TEXT NOT NULL,
          PRIMARY KEY(botId,accountId,threadId)) STRICT;
        CREATE TABLE IF NOT EXISTS coord_probe(itemId TEXT PRIMARY KEY,scope TEXT NOT NULL,source TEXT NOT NULL,
          expiresAt INTEGER,record TEXT NOT NULL,UNIQUE(scope,source)) STRICT;
        CREATE TABLE IF NOT EXISTS coord_revoke(eventId TEXT PRIMARY KEY,expiresAt INTEGER NOT NULL,
          nextAt INTEGER NOT NULL,attempts INTEGER NOT NULL) STRICT;`);
      if (db.prepare("SELECT 1 FROM coord_version WHERE version<>1").get()) throw new Error("Unsupported coordination schema");
    });
  }
  atomic<T>(write: () => T): T {
    const nested = this.db.isTransaction;
    this.db.exec(nested ? "SAVEPOINT coord_write" : "BEGIN IMMEDIATE");
    const outer = !this.batch;
    const batch = this.batch ??= [];
    const start = batch.length;
    try {
      const result = write();
      if (outer && batch.length > 1) {
        const approvals = new Set(batch.filter(e => !e.stage).map(e => e.goalId));
        for (const {stage, goalId} of batch) if (stage && approvals.has(goalId)) {
          this.db.prepare("UPDATE report_outbox SET status='suppressed' WHERE eventId=? AND status='pending' AND attempts=0").run(stage);
        }
      }
      this.db.exec(nested ? "RELEASE coord_write" : "COMMIT");
      return result;
    } catch (error) {
      batch.length = start;
      this.db.exec(nested ? "ROLLBACK TO coord_write; RELEASE coord_write" : "ROLLBACK");
      throw error;
    } finally {
      if (outer) delete this.batch;
    }
  }
  // Mastra and the turn journal are separate databases. Fence writes before deleting messages.
  beginErase(bot: string, account: string, thread: string) {
    if (!this.db.prepare('INSERT OR IGNORE INTO coord_erasing VALUES(?,?,?)').run(bot,account,thread).changes) throw new BotError('turn/busy');
  }
  cancelErase(bot: string, account: string, thread: string) {
    this.db.prepare('DELETE FROM coord_erasing WHERE botId=? AND accountId=? AND threadId=?').run(bot,account,thread);
  }
  erasing(bot: string, account: string, thread: string) {
    return !!this.db.prepare('SELECT 1 FROM coord_erasing WHERE botId=? AND accountId=? AND threadId=?').get(bot,account,thread);
  }
  purge(bot: string | null, account: string, thread?: string) {
    this.atomic(() => {
      const goals = `SELECT goalId FROM coord_goal WHERE accountId=? AND (? IS NULL OR botId=?) AND (? IS NULL OR originThreadId=?)`;
      const args = [account, bot, bot, thread ?? null, thread ?? null];
      // A publish lease is committed before the network call. It may have reached the gateway even without an ACK.
      this.db.prepare(`INSERT OR IGNORE INTO coord_revoke SELECT eventId,expiresAt,0,0 FROM report_outbox
        WHERE (status IN ('sent','revoke') OR (status='pending' AND attempts>0))
        AND itemId IN (SELECT itemId FROM coord_item WHERE goalId IN (${goals}))`).run(...args);
      if (thread) {
        const items = this.db.prepare(`SELECT record,source FROM coord_item WHERE goalId IN (${goals})
          AND json_extract(record,'$.route')='ordinary' AND json_extract(record,'$.delivery') IN ('unknown','sending')`).all(...args);
        for (const item of items) {
          const {nodeId, accountId, botId, spaceId, threadId, itemId, requestId, auth, revision, sourceRevision, runId, observation} = JSON.parse(String(item.record)) as CoordRow;
          const probe: CoordProbe = {nodeId, accountId, botId, spaceId, threadId, itemId, requestId, auth, revision, sourceRevision,
            route:'ordinary', delivery:'unknown', ...(runId && {runId}), ...(observation && {observation})};
          this.db.prepare('INSERT INTO coord_probe VALUES(?,?,?,?,?)').run(itemId,owner(probe),String(item.source),auth.loginExpiresAt ?? null,JSON.stringify(probe));
        }
      } else {
        for (const table of ['coord_operation','coord_probe']) this.db.prepare(`DELETE FROM ${table} WHERE json_extract(scope,'$[1]')=?
          AND (? IS NULL OR json_extract(scope,'$[2]')=?)`).run(account, bot, bot);
      }
      this.db.prepare(`DELETE FROM coord_goal WHERE goalId IN (${goals})`).run(...args);
      this.db.prepare(`DELETE FROM coord_erasing WHERE accountId=? AND (? IS NULL OR botId=?) AND (? IS NULL OR threadId=?)`).run(...args);
    });
  }
  row(itemId: string): CoordRow | undefined {
    const row = this.db.prepare("SELECT record FROM coord_item WHERE itemId=?").get(itemId);
    return row && JSON.parse(String(row.record));
  }
  // Contact state must not create progress, advance the event cursor or reissue an alert.
  contact(itemId: string, revision: number, freshness: BotCoordItem['freshness'], observation?: CoordRow['observation']) {
    const row = this.row(itemId);
    if (!row || row.revision !== revision) return;
    if (observation) row.observation = observation;
    else if (row.freshness === freshness) return;
    row.freshness = freshness;
    this.db.prepare("UPDATE coord_item SET record=? WHERE itemId=? AND json_extract(record,'$.revision')=?")
      .run(JSON.stringify(row),itemId,revision);
  }
  claimed(confirmId: string, requestId: string) {
    return !!this.db.prepare(`SELECT 1 FROM pending_dispatch JOIN coord_item USING(itemId) JOIN coord_goal g USING(goalId)
      WHERE confirmId=? AND requestId=? AND state='claimed' AND NOT EXISTS (
        SELECT 1 FROM coord_erasing WHERE botId=g.botId AND accountId=g.accountId AND threadId=g.originThreadId)`).get(confirmId,requestId);
  }
  detached(turnId: string) {
    return !!this.db.prepare("SELECT 1 FROM pending_dispatch WHERE turnId=?").get(turnId);
  }
  isPendingReport(eventId: string) {
    return !!this.db.prepare("SELECT 1 FROM report_outbox WHERE eventId=? AND status='pending'").get(eventId);
  }
  private readonly cursors = new Map<string,string>();
  following(s: Pick<CoordScope,'accountId'|'botId'>): CoordProbe[] {
    const key = JSON.stringify([s.accountId,s.botId]);
    const rows = this.db.prepare(`SELECT record FROM (
      SELECT itemId,record FROM coord_item JOIN coord_goal USING(goalId) WHERE accountId=? AND botId=?
      AND json_extract(record,'$.route')='ordinary' AND json_extract(record,'$.ended') IS NULL
      AND json_extract(record,'$.delivery') IN ('accepted','unknown')
      UNION ALL SELECT itemId,record FROM coord_probe WHERE json_extract(scope,'$[1]')=? AND json_extract(scope,'$[2]')=?
      AND json_extract(record,'$.ended') IS NULL) WHERE itemId>? ORDER BY itemId LIMIT 4`)
      .all(s.accountId,s.botId,s.accountId,s.botId,this.cursors.get(key) ?? '').map(r => JSON.parse(String(r.record)) as CoordProbe);
    if (rows.length < 4) this.cursors.delete(key);
    else this.cursors.set(key,rows[3]!.itemId);
    return rows;
  }
  find(source: CoordSource): CoordRow | undefined {
    const row = this.db.prepare("SELECT record FROM coord_item WHERE scope=? AND source=?").get(owner(source), ref(source));
    return row && JSON.parse(String(row.record));
  }
  /** Only a pre-write intent may establish provenance. Never infer a new association from a later receipt. */
  start(source: CoordSource, fact: CoordFact) {
    return this.atomic(() => {
      if (this.find(source) || this.db.prepare('SELECT 1 FROM coord_probe WHERE scope=? AND source=?').get(owner(source),ref(source))) throw conflict();
      const scope = owner(source);
      this.db.prepare(`INSERT INTO coord_goal(scope,goalId,accountId,botId,originThreadId,sourceMessageId,title,createdAt,updatedAt)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,originThreadId,sourceMessageId) DO NOTHING`)
        .run(scope, uid("g_"), source.accountId, source.botId, source.threadId, source.sourceMessageId, "电脑任务", fact.at, fact.at);
      const goalId = String(this.db.prepare("SELECT goalId FROM coord_goal WHERE scope=? AND originThreadId=? AND sourceMessageId=?")
        .get(scope, source.threadId, source.sourceMessageId)!.goalId);
      const itemId = uid("i_");
      const row: CoordRow = { ...source, goalId, itemId, delivery: "prepared", execution: "unknown", pending: "none", freshness: "current",
        revision: 0, sourceRevision: -1, updatedAt: fact.at };
      this.db.prepare(`INSERT INTO coord_item SELECT ?,?,?,count(*),?,? FROM coord_item WHERE goalId=?`)
        .run(itemId, scope, goalId, ref(source), JSON.stringify(row), goalId);
      if (!this.append(itemId, fact)) throw conflict();
      return itemId;
    });
  }
  private settleProbe(itemId: string, fact: CoordFact): boolean {
    const raw = this.db.prepare('SELECT record FROM coord_probe WHERE itemId=?').get(itemId);
    if (!raw) return false;
    const probe: CoordProbe = JSON.parse(String(raw.record));
    if (probe.ended || probe.sourceRevision >= fact.revision || (probe.runId && fact.runId && probe.runId !== fact.runId)
      || (fact.sessionId && probe.auth.sessionId && probe.auth.sessionId !== fact.sessionId)) return false;
    if (fact.sessionId) probe.auth.sessionId = fact.sessionId;
    if (fact.runId) probe.runId = fact.runId;
    if (fact.observation) probe.observation = fact.observation;
    if (fact.delivery === 'accepted') probe.delivery = 'accepted';
    if (fact.ended) probe.ended = true;
    probe.sourceRevision = fact.revision;
    probe.revision++;
    this.db.prepare('UPDATE coord_probe SET record=? WHERE itemId=?').run(JSON.stringify(probe),itemId);
    return true;
  }
  append(itemId: string, fact: CoordFact): boolean {
    return this.atomic(() => {
      const row = this.row(itemId);
      if (!row) return this.settleProbe(itemId,fact);
      if (row.execution === "succeeded" || fact.revision <= row.sourceRevision || (row.runId && fact.runId && row.runId !== fact.runId)
        || (fact.execution === "succeeded" && fact.kind !== "final")
        || (fact.kind === "final" && (row.delivery !== "accepted" || row.pending !== "none" || row.execution === "failed" || row.execution === "cancelled"))
        || (row.ended && fact.kind !== "final") || (fact.kind === "final" && (!fact.evidenceRef || !fact.runId || fact.execution !== "succeeded"))
        || (fact.kind === "milestone" && (!fact.stageId || !fact.evidenceRef || !fact.runId))) return false;
      if (row.revision && !fact.snapshot && fact.revision !== row.sourceRevision + 1) return false;
      const sourceKey = digest([row.requestId, fact.runId ?? null, fact.kind, fact.stageId ?? fact.revision]);
      if (this.db.prepare("SELECT 1 FROM coord_event WHERE itemId=? AND sourceKey=?").get(itemId, sourceKey)) return false;
      const at = Math.max(fact.at, row.updatedAt);
      row.updatedAt = at;
      row.revision++;
      row.sourceRevision = fact.revision;
      if (fact.observation) { row.observation = fact.observation; row.freshness = "current"; }
      row.delivery = fact.delivery ?? row.delivery;
      row.execution = fact.execution ?? row.execution;
      row.pending = fact.pending ?? row.pending;
      if (fact.sessionId) {
        if (row.auth.sessionId && fact.sessionId !== row.auth.sessionId) return false;
        row.auth.sessionId = fact.sessionId;
      }
      if (fact.runId) row.runId = fact.runId;
      if (fact.receipt) {
        if (row.route !== "ordinary" || fact.receipt.hostId !== row.auth.hostId || fact.receipt.sessionId !== row.auth.sessionId) throw conflict();
        row.receipt = fact.receipt;
      }
      if (fact.ended || fact.kind === "final") row.ended = true;
      const complete = fact.kind === "final" && !this.db.prepare(`SELECT 1 FROM coord_item WHERE goalId=? AND itemId<>?
        AND json_extract(record,'$.execution')<>'succeeded'`).get(row.goalId,itemId);
      const seq = Number(this.db.prepare(`UPDATE coord_goal SET revision=revision+1,updatedAt=max(updatedAt,?),completedAt=? WHERE goalId=? RETURNING revision`)
        .get(at, complete ? at : null, row.goalId)!.revision);
      const event: BotCoordEvent = { eventId: uid("e_"), itemId, seq, kind: fact.kind, occurredAt: fact.at, revision: row.revision,
        ...(fact.stageId && { stageId: fact.stageId }), summary: fact.summary };
      if (!parseBotCoordResult("bot/coord/events", { goalId: row.goalId, events: [event], nextSeq: seq, hasMore: false, resetRequired: false })) throw conflict();
      this.db.prepare("UPDATE coord_item SET record=? WHERE itemId=?").run(JSON.stringify(row), itemId);
      this.db.prepare("INSERT INTO coord_event VALUES(?,?,?,?,?,?)").run(event.eventId, row.goalId, itemId, seq, sourceKey, JSON.stringify(event));
      this.schedule(row, event, fact.kind === "final" && !complete ? {...fact,historical:true} : fact);
      queueMicrotask(() => {
        if (this.onChange && this.db.isOpen && this.db.prepare("SELECT 1 FROM coord_event WHERE eventId=?").get(event.eventId)) this.onChange(row, seq);
      });
      return true;
    });
  }
  private schedule(row: CoordRow, event: BotCoordEvent, fact: CoordFact) {
    const { kind, occurredAt } = event;
    if (kind === "pending" || kind === "final" || kind === "failure" || kind === "closed" || (fact.delivery === "accepted" && row.pending === "none")) {
      this.db.prepare(`UPDATE report_outbox SET status=CASE WHEN attempts=0 THEN 'suppressed' ELSE 'revoke' END,nextAt=?
        WHERE itemId=? AND status IN ('pending','sent') AND (kind='bot/task-milestone' AND status='pending' OR kind='bot/task-attention')`)
        .run(occurredAt, row.itemId);
    }
    if (!fact.historical && kind === 'pending' && row.pending === 'approval') this.batch!.push({goalId:row.goalId});
    if (fact.historical || fact.nativeApproval || kind === "progress" || kind === "closed" || (kind === "milestone" && row.pending !== "none")) return;
    const push: BotTaskPushKind = kind === "milestone" ? "bot/task-milestone" : kind === "final" ? "bot/task-result" : "bot/task-attention";
    const eventId = makeBotPushEventId(row.nodeId, row.botId, push, row.threadId, event.eventId, sha);
    if (kind === 'milestone') this.batch!.push({goalId:row.goalId,stage:eventId});
    const expiresAt = Math.min(occurredAt + BOT_PUSH_EVENT_LIFETIME_MS, fact.expiresAt ?? Infinity);
    this.db.prepare(`INSERT INTO report_outbox(eventId,itemId,kind,occurredAt,expiresAt,nextAt,status) VALUES(?,?,?,?,?,?,'pending')`)
      .run(eventId, row.itemId, push, occurredAt, expiresAt, occurredAt + (kind === "milestone" ? 1500 : 0));
  }
  due(now: number): Report[] {
    this.db.prepare("UPDATE report_outbox SET status='expired' WHERE expiresAt<=? AND status IN ('pending','sent','revoke')").run(now);
    this.db.prepare('DELETE FROM coord_revoke WHERE expiresAt<=?').run(now);
    return this.db.prepare(`SELECT * FROM report_outbox WHERE status IN ('revoke','pending') AND nextAt<=?
      UNION ALL SELECT eventId,NULL,NULL,NULL,expiresAt,attempts,nextAt,'revoke' FROM coord_revoke WHERE nextAt<=?
      ORDER BY nextAt LIMIT 50`).all(now,now) as unknown as Report[];
  }
  report(r: Report, status: string, nextAt: number) {
    if (r.status === 'revoke' && !r.itemId) {
      if (status === 'revoke') return this.db.prepare('UPDATE coord_revoke SET nextAt=?,attempts=attempts+1 WHERE eventId=? AND attempts=?')
        .run(nextAt,r.eventId,r.attempts).changes === 1;
      return this.db.prepare('DELETE FROM coord_revoke WHERE eventId=? AND attempts=?').run(r.eventId,r.attempts).changes === 1;
    }
    return this.db.prepare("UPDATE report_outbox SET status=?,nextAt=?,attempts=attempts+? WHERE eventId=? AND status=? AND attempts=?")
      .run(status, nextAt, Number(status === r.status), r.eventId, r.status, r.attempts).changes === 1;
  }
  revalidate(now: number, allowed: (row: CoordRow) => boolean) {
    const live = this.db.prepare(`SELECT record FROM coord_item WHERE itemId IN (
      SELECT itemId FROM pending_dispatch WHERE state='pending' UNION SELECT itemId FROM report_outbox WHERE status='sent' AND expiresAt>?)`).all(now);
    for (const {record} of live) {
      const row: CoordRow = JSON.parse(String(record));
      if (allowed(row)) continue;
      this.invalidate(row.itemId,now);
      this.db.prepare("UPDATE report_outbox SET status='revoke',nextAt=? WHERE itemId=? AND status='sent'").run(now,row.itemId);
    }
  }
  detach(scope: CoordScope, auth: CoordBinding, action: PendingAction, settle: () => void) {
    return this.atomic(() => {
      if (!parseBotCoordResult("bot/dispatch/pending", { items: [material(action)] })) throw conflict();
      const requestId = uid("bot_");
      const source: CoordSource = { nodeId: scope.nodeId, botId: scope.botId, accountId: scope.accountId, threadId: scope.threadId,
        spaceId: scope.spaceId, route: "ordinary", auth, sourceMessageId: action.sourceMessageId, requestId };
      const {hostId,hostName,workspaceName,sessionId} = action.preview;
      const itemId = this.start(source, { revision: 0, kind: "pending", pending: "approval", summary: "等待本人确认普通派发", at: action.createdAt, expiresAt: action.expiresAt,
        ...(sessionId && {receipt:{hostId,hostName,workspaceName,sessionId}}) });
      const body = JSON.stringify(action);
      this.db.prepare(`INSERT INTO pending_dispatch VALUES(?,?,?,?,?,?,'pending',1,?,?,?)`)
        .run(action.confirmId, itemId, owner(scope), action.turnId, action.toolCallId, requestId, action.expiresAt, sha(body), body);
      settle();
    });
  }
  private pending(confirmId: string) {
    return this.db.prepare("SELECT * FROM pending_dispatch WHERE confirmId=?").get(confirmId) as unknown as PendingRow | undefined;
  }
  private change(p: PendingRow, state: BotDispatchState, now: number) {
    const changed = this.db.prepare(`UPDATE pending_dispatch SET state=?,revision=revision+1,body=NULL WHERE confirmId=? AND state=? AND revision=?`)
      .run(state, p.confirmId, p.state, p.revision);
    if (!changed.changes) throw conflict();
    const row = this.row(p.itemId)!;
    const message = { claimed: "已认领，等待投递结果", denied: "已拒绝，未派发", invalidated: "绑定已失效，请重新预览", expired: "确认已过期，未派发",
      settled: "电脑已受理，任务结果待核实", unknown: "投递结果待核实，请在原电脑查证", pending: "等待确认" }[state];
    this.append(p.itemId, { revision: row.sourceRevision + 1, at: now, kind: state === "unknown" ? "failure" : "closed", summary: message,
      pending: "none", delivery: state === "claimed" ? "sending" : state === "settled" ? "accepted" : state === "unknown" ? "unknown" : "denied",
      ended: ["denied", "expired", "invalidated"].includes(state) });
  }
  sweep(now: number, restart = false) {
    this.atomic(() => {
      if (restart) {
        for (const r of this.db.prepare('SELECT * FROM coord_erasing').all()) this.purge(String(r.botId),String(r.accountId),String(r.threadId));
      }
      this.db.prepare('DELETE FROM coord_probe WHERE expiresAt<=?').run(now);
      this.db.prepare('DELETE FROM coord_operation WHERE expiresAt<=?').run(now);
      const rows = this.db.prepare(`SELECT * FROM pending_dispatch WHERE (state='pending' AND expiresAt<=?) OR (state='claimed' AND ?=1)`)
        .all(now, Number(restart)) as unknown as PendingRow[];
      for (const p of rows) this.change(p, p.state === "claimed" ? "unknown" : "expired", now);
      if (restart) {
        for (const raw of this.db.prepare(`SELECT record FROM coord_item WHERE json_extract(record,'$.delivery')='sending'
          AND json_extract(record,'$.route')='ordinary'`).all()) {
          const row: CoordRow = JSON.parse(String(raw.record));
          this.append(row.itemId,{ at:now, revision:row.sourceRevision+1, kind:"failure", historical:true,
            delivery:"unknown",summary:"投递结果待核实，请在原电脑查证" });
        }
      }
    });
  }
  invalidate(itemId: string, now: number) {
    this.atomic(() => {
      const p = this.db.prepare("SELECT * FROM pending_dispatch WHERE state='pending' AND itemId=?").get(itemId) as unknown as PendingRow | undefined;
      if (p) this.change(p, "invalidated", now);
    });
  }
  invalidateOwner(botId: string, accountId: string, now: number) {
    this.atomic(() => {
      const rows = this.db.prepare(`SELECT p.* FROM pending_dispatch p JOIN coord_item i USING(itemId) JOIN coord_goal g USING(goalId)
        WHERE g.botId=? AND g.accountId=? AND p.state='pending'`).all(botId,accountId) as unknown as PendingRow[];
      for (const p of rows) this.change(p,"invalidated",now);
    });
  }
  decide(view: CoordView, args: BotDispatchDecision, now: number, verify: (a: PendingAction, r: CoordRow) => boolean) {
    this.sweep(now);
    const result = this.atomic(() => {
      if (this.erasing(view.botId,view.accountId,view.threadId)) throw denied();
      const p = this.pending(args.confirmId);
      const row = p && this.row(p.itemId);
      if (!p || !row || owner(row) !== owner(view) || row.threadId !== view.threadId || args.threadId !== view.threadId || !view.visible(row)) throw denied();
      const prior = this.db.prepare("SELECT * FROM coord_operation WHERE scope=? AND operationId=?").get(owner(view), args.operationId);
      const argsDigest = digest(args);
      if (prior) {
        if (prior.argsDigest !== argsDigest || Number(prior.expiresAt) <= now) throw conflict();
        return { value: JSON.parse(String(prior.result)) };
      }
      if (p.state !== "pending" || p.revision !== args.expectedRevision) throw conflict();
      if (!p.body || p.checksum !== sha(p.body)) { this.change(p, "invalidated", now); return null; }
      const action: PendingAction = JSON.parse(p.body);
      if (action.turnId !== args.turnId || action.toolCallId !== args.toolCallId || action.argsDigest !== args.argsDigest) throw conflict();
      if (!verify(action, row)) { this.change(p, "invalidated", now); return null; }
      const value = { confirmId: p.confirmId, revision: p.revision + 1, state: args.approved ? "claimed" as const : "denied" as const };
      this.change(p, value.state, now);
      this.db.prepare("INSERT INTO coord_operation VALUES(?,?,?,?,?)").run(owner(view), args.operationId, argsDigest, JSON.stringify(value), p.expiresAt);
      return { value, ...(args.approved ? { action, row } : {}) };
    });
    if (!result) throw conflict();
    return result;
  }
  finish(confirmId: string, state: "unknown" | "settled" | "invalidated", now: number, itemId?: string) {
    this.atomic(() => {
      const p = this.pending(confirmId);
      if (p?.state === "claimed") this.change(p, state, now);
      else if (!p && itemId) {
        if (state === 'invalidated') this.db.prepare('DELETE FROM coord_probe WHERE itemId=?').run(itemId);
        if (state === 'settled') this.db.prepare(`UPDATE coord_probe SET record=json_set(record,'$.delivery','accepted') WHERE itemId=?`).run(itemId);
      }
    });
  }
  items(view: CoordView, goalId: string): CoordRow[] {
    const rows = this.db.prepare(`SELECT record FROM coord_item WHERE scope=? AND goalId=? ORDER BY ordinal`).all(owner(view), goalId)
      .map(r => JSON.parse(String(r.record)) as CoordRow);
    if (!rows.length || !rows.every(row => row.threadId === view.threadId && view.visible(row))) throw denied();
    return rows;
  }
  private goal(raw: Record<string, unknown>): BotCoordGoal {
    return { goalId: String(raw.goalId), title: String(raw.title), originThreadId: String(raw.originThreadId), revision: Number(raw.revision),
      updatedAt: Number(raw.updatedAt), ...(raw.completedAt != null && { completedAt: Number(raw.completedAt) }), hold: false };
  }
  get(view: CoordView, goalId: string, now: number) {
    const items = this.items(view, goalId).map(({ itemId, route, receipt, delivery, execution, pending, freshness, revision, updatedAt, observation }) =>
      ({ itemId, route, delivery, execution, pending, ...(receipt && delivery !== "denied" && {receipt}),
        freshness: freshness === "current" && now - Math.max(updatedAt,observation?.verifiedAt ?? 0) > 60000 ? "stale" as const : freshness, revision, updatedAt }));
    const goal = this.goal(this.db.prepare("SELECT * FROM coord_goal WHERE goalId=?").get(goalId)!);
    return { goal, items, lastSeq: goal.revision, syncedAt: now };
  }
  events(view: CoordView, args: BotCoordRpcArgsMap["bot/coord/events"], now: number) {
    const { goalId, afterSeq, limit = BOT_COORD_DEFAULT_LIMIT } = args;
    const { lastSeq } = this.get(view, goalId, now);
    const events: BotCoordEvent[] = this.db.prepare("SELECT record FROM coord_event WHERE goalId=? AND seq>? ORDER BY seq LIMIT ?")
      .all(goalId, afterSeq, limit).map(r => JSON.parse(String(r.record)));
    const nextSeq = events.at(-1)?.seq ?? afterSeq;
    if (afterSeq > lastSeq || events.some((e,i) => e.seq !== afterSeq + i + 1) || events.length < limit && nextSeq < lastSeq)
      return { goalId, events: [], nextSeq: lastSeq, hasMore: false, resetRequired: true };
    return { goalId, events, nextSeq, hasMore: nextSeq < lastSeq, resetRequired: false };
  }
  list(view: CoordView, args: BotCoordRpcArgsMap["bot/coord/list"], now: number, dispatch = false) {
    const rows = this.db.prepare(`SELECT * FROM coord_goal WHERE scope=? AND originThreadId=? ORDER BY updatedAt DESC,goalId`)
      .all(owner(view), view.threadId);
    const goals: BotCoordGoal[] = [], items: BotDispatchPending[] = [];
    for (const raw of rows) {
      const goal = this.goal(raw);
      let visible: CoordRow[];
      try { visible = this.items(view, goal.goalId); } catch { continue; }
      if (dispatch) {
        for (const row of visible) {
          const p = this.db.prepare("SELECT * FROM pending_dispatch WHERE itemId=? AND state='pending' AND expiresAt>?").get(row.itemId, now);
          if (p?.body && sha(String(p.body)) === p.checksum) items.push(material(JSON.parse(String(p.body))));
        }
      } else if (!args.filter || args.filter === "pending" && visible.some(r => r.pending !== "none")
        || args.filter === "completed" && goal.completedAt || args.filter === "active" && !goal.completedAt && visible.some(r => !r.ended)) goals.push(goal);
    }
    const all = dispatch ? items : goals;
    const limit = args.limit ?? BOT_COORD_DEFAULT_LIMIT;
    const snapshot = digest([owner(view), view.threadId, dispatch, args.filter ?? null, limit, all]);
    const cursor = (i: number) => `${i}.${digest([snapshot, i])}`;
    const start = args.cursor ? Number(args.cursor.split(".")[0]) : 0;
    if (args.cursor && (!Number.isSafeInteger(start) || start <= 0 || start >= all.length || args.cursor !== cursor(start))) throw conflict();
    let end = Math.min(start + limit, all.length);
    while (end > start && Buffer.byteLength(JSON.stringify(all.slice(start, end))) > BOT_COORD_PAGE_BYTES - 512) end--;
    const more = end < all.length ? { nextCursor: cursor(end) } : {};
    return dispatch ? { items: items.slice(start, end), ...more } : { goals: goals.slice(start, end), syncedAt: now, ...more };
  }
}

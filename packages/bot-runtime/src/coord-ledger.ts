import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { BotError, BOT_COORD_DEFAULT_LIMIT, BOT_COORD_PAGE_BYTES, BOT_PUSH_EVENT_LIFETIME_MS, botValueCanonicalJson, isBotThreadTitle,
  BOT_CHAT_FOLLOW_LIMIT, type BotFollowChange, type BotFollowSnapshot,
  makeBotPushEventId, parseBotCoordResult, type BotCoordEvent, type BotCoordGoal, type BotCoordItem,
  type BotCoordPlanItem, type BotCoordRpcArgsMap, type BotDispatchDecision, type BotDispatchPending, type BotDispatchState, type BotTaskPushKind } from "@dsh-mobile/protocol";
import type { PendingAction } from "./pending-action.ts";
import type { WorkNoticePreference } from "./work-notice.ts";
import { CoordTopics, coordOwner as owner, type TopicIntent } from "./coord-topics.ts";

const uid = (prefix: string) => prefix + randomBytes(16).toString("hex");
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const digest = (data: unknown) => sha(botValueCanonicalJson(data));
const denied = () => new BotError("permission/denied");
const conflict = () => new BotError("dsh/target-changed");
export interface CoordScope { nodeId: string; botId: string; accountId: string; spaceId: string; threadId: string }
export interface CoordBinding {
  hostId: string; grantEpoch: number; switchRevision: number; accountEpoch: number; nodeEpoch: number; botGrantEpoch: number;
  workspaceId?: string;
  personalEpoch?: string; sessionId?: string; loginSessionId?: string; loginExpiresAt?: number;
}
export interface CoordSource extends CoordScope {
  route: BotCoordItem["route"]; requestId: string; sourceMessageId: string; auth: CoordBinding; sourceRef?: string;
  settlement?: import('./work-settlement.ts').OrdinaryRequirement;
  workFollow?: WorkNoticePreference | 'quiet';
  workSince?: number;
  followRevision?: number;
}
export interface CoordRow extends CoordSource, BotCoordItem {
  goalId: string; sourceRevision: number; runId?: string; ended?: boolean;
  configAttempt?: string;
  recovered?: boolean;
  observation?: { sourceId: string; revision: number; kind: string; verifiedAt: number };
}
// The private lookup has no message, goal, receipt, presentation fields or executable material.
export type CoordProbe = Pick<CoordRow, keyof CoordScope | 'itemId' | 'requestId' | 'auth' | 'route' | 'delivery' |
  'revision' | 'sourceRevision' | 'runId' | 'observation' | 'ended' | 'configAttempt' | 'recovered'>;
export type CoordView = CoordScope & { visible: (row: CoordProbe) => boolean };
export interface CoordFact {
  observation?: CoordRow['observation'];
  settlement?: CoordRow['settlement'];
  receipt?: BotCoordItem["receipt"];
  revision: number; kind: BotCoordEvent["kind"]; summary: string; at: number;
  delivery?: BotCoordItem["delivery"]; execution?: BotCoordItem["execution"]; pending?: BotCoordItem["pending"];
  runId?: string; stageId?: string; evidenceRef?: string; ended?: boolean; sessionId?: string;
  historical?: boolean; nativeApproval?: boolean; snapshot?: boolean; expiresAt?: number;
}
export interface CoordPlanEntry {
  source: CoordSource;
  fact: CoordFact;
  label?: string;
  dependsOn?: readonly (number | string)[];
  resourceKey?: string;
}
interface PlanMeta { label: string; dependsOn: string[]; resourceKey?: string }
const entryLabel = (entry: CoordPlanEntry, index: number) => {
  const label = entry.label?.trim();
  return label && [...label].length <= 80 && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(label) ? label : `事项 ${index + 1}`;
};
const ref = (s: CoordSource) => digest([s.route, s.auth.hostId, s.sourceRef ?? s.requestId]);
const material = (action: PendingAction): BotDispatchPending => ({ confirmId: action.confirmId, turnId: action.turnId,
  toolCallId: action.toolCallId, argsDigest: action.argsDigest, revision: 1, expiresAt: action.expiresAt, preview: action.preview });
interface PendingRow { confirmId: string; itemId: string; state: BotDispatchState; revision: number; expiresAt: number; body: string | null; checksum: string }
export interface Report { eventId: string; itemId: string; kind: BotTaskPushKind; occurredAt: number; expiresAt: number; attempts: number; status: string }

/** Shares the turn journal connection. Nested source writes participate in the caller's commit. */
export class CoordLedger {
  readonly topics: CoordTopics;
  private batch?: { goalId: string; stage?: string }[];
  onChange?: (row: CoordRow, lastSeq: number) => void;
  constructor(private readonly db: DatabaseSync) {
    this.topics = this.atomic(() => {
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
        CREATE TABLE IF NOT EXISTS chat_follow(scope TEXT NOT NULL,threadId TEXT NOT NULL,target TEXT NOT NULL,
          revision INTEGER NOT NULL,changes TEXT NOT NULL,PRIMARY KEY(scope,threadId,target)) STRICT;
        CREATE TABLE IF NOT EXISTS report_outbox(eventId TEXT PRIMARY KEY,itemId TEXT NOT NULL REFERENCES coord_item ON DELETE CASCADE,
          kind TEXT NOT NULL,occurredAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
          nextAt INTEGER NOT NULL,status TEXT NOT NULL) STRICT;
        CREATE INDEX IF NOT EXISTS coord_due ON report_outbox(status,nextAt);
        CREATE TABLE IF NOT EXISTS coord_erasing(botId TEXT NOT NULL,accountId TEXT NOT NULL,threadId TEXT NOT NULL,
          PRIMARY KEY(botId,accountId,threadId)) STRICT;
        CREATE TABLE IF NOT EXISTS thread_erase_intent(botId TEXT NOT NULL,accountId TEXT NOT NULL,threadId TEXT NOT NULL,
          mode TEXT NOT NULL,store TEXT NOT NULL,beforeHash TEXT NOT NULL,PRIMARY KEY(botId,accountId,threadId),
          FOREIGN KEY(botId,accountId,threadId) REFERENCES coord_erasing ON DELETE CASCADE) STRICT;
        CREATE TABLE IF NOT EXISTS coord_erased(botId TEXT NOT NULL,accountId TEXT NOT NULL,sourceHash TEXT NOT NULL,
          PRIMARY KEY(botId,accountId,sourceHash)) STRICT;
        CREATE TABLE IF NOT EXISTS coord_probe(itemId TEXT PRIMARY KEY,scope TEXT NOT NULL,source TEXT NOT NULL,
          expiresAt INTEGER,record TEXT NOT NULL,UNIQUE(scope,source)) STRICT;
         CREATE TABLE IF NOT EXISTS coord_revoke(eventId TEXT PRIMARY KEY,expiresAt INTEGER NOT NULL,
           nextAt INTEGER NOT NULL,attempts INTEGER NOT NULL) STRICT;`);
       db.exec(`CREATE TABLE IF NOT EXISTS coord_plan_item(itemId TEXT PRIMARY KEY REFERENCES coord_item ON DELETE CASCADE,
         goalId TEXT NOT NULL REFERENCES coord_goal ON DELETE CASCADE, label TEXT NOT NULL DEFAULT '', dependsOn TEXT NOT NULL DEFAULT '[]', resourceKey TEXT,
         frozen INTEGER NOT NULL DEFAULT 0, UNIQUE(goalId,itemId)) STRICT;
         CREATE INDEX IF NOT EXISTS coord_plan_resource ON coord_plan_item(goalId,resourceKey);
         CREATE TABLE IF NOT EXISTS coord_resource_claim(scope TEXT NOT NULL,resourceKey TEXT NOT NULL,itemId TEXT NOT NULL
           REFERENCES coord_item ON DELETE CASCADE,claimedAt INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY(scope,resourceKey), UNIQUE(itemId)) STRICT;`);
      if (db.prepare("SELECT 1 FROM coord_version WHERE version<>1").get()) throw new Error("Unsupported coordination schema");
      return new CoordTopics(db, this);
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
  beginErase(bot: string, account: string, thread: string, intent?: { mode: 'clear' | 'delete'; store: string; beforeHash: string }) {
    this.atomic(() => {
      if (!this.db.prepare('INSERT OR IGNORE INTO coord_erasing VALUES(?,?,?)').run(bot,account,thread).changes) throw new BotError('turn/busy');
      if (intent) this.db.prepare('INSERT INTO thread_erase_intent VALUES(?,?,?,?,?,?)')
        .run(bot,account,thread,intent.mode,intent.store,intent.beforeHash);
    });
  }
  pendingErasures() {
    return this.db.prepare(`SELECT * FROM coord_erasing LEFT JOIN thread_erase_intent USING(botId,accountId,threadId)`).all() as Array<{
      botId: string; accountId: string; threadId: string; mode: 'clear' | 'delete' | null; store: string | null; beforeHash: string | null;
    }>;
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
        WHERE (status IN ('sent','revoke','work-claimed','work-sent') OR (status='pending' AND attempts>0))
        AND itemId IN (SELECT itemId FROM coord_item WHERE goalId IN (${goals}))`).run(...args);
      if (thread) {
        // Late source callbacks must not recreate an erased goal, even after its private probe expires.
        const retired = this.db.prepare('INSERT OR IGNORE INTO coord_erased VALUES(?,?,?)');
        for (const g of this.db.prepare(`SELECT botId,scope,sourceMessageId FROM coord_goal WHERE goalId IN (${goals})`).all(...args)) {
          retired.run(g.botId,account,digest([g.scope,thread,g.sourceMessageId]));
        }
        const items = this.db.prepare(`SELECT record,source FROM coord_item WHERE goalId IN (${goals})
          AND json_extract(record,'$.route')='ordinary' AND json_extract(record,'$.delivery') IN ('unknown','sending')`).all(...args);
        for (const item of items) {
          const {nodeId, accountId, botId, spaceId, threadId, itemId, requestId, auth, revision, sourceRevision, runId, observation, configAttempt} = JSON.parse(String(item.record)) as CoordRow;
          const probe: CoordProbe = {nodeId, accountId, botId, spaceId, threadId, itemId, requestId, auth, revision, sourceRevision,
            route:'ordinary', delivery:'unknown', ...(runId && {runId}), ...(observation && {observation}), ...(configAttempt && {configAttempt})};
          this.db.prepare('INSERT INTO coord_probe VALUES(?,?,?,?,?)').run(itemId,owner(probe),String(item.source),auth.loginExpiresAt ?? null,JSON.stringify(probe));
        }
      } else {
        this.db.prepare('DELETE FROM coord_erased WHERE accountId=? AND (? IS NULL OR botId=?)').run(account,bot,bot);
        for (const table of ['coord_operation','coord_probe']) this.db.prepare(`DELETE FROM ${table} WHERE json_extract(scope,'$[1]')=?
          AND (? IS NULL OR json_extract(scope,'$[2]')=?)`).run(account, bot, bot);
      }
      this.db.prepare(`DELETE FROM coord_goal WHERE goalId IN (${goals})`).run(...args);
      const filter = `json_extract(scope,'$[1]')=? AND (? IS NULL OR json_extract(scope,'$[2]')=?)`;
      if (thread) this.db.prepare(`UPDATE chat_follow SET revision=revision+1 WHERE ${filter} AND target='bot'`).run(account,bot,bot);
      this.db.prepare(`DELETE FROM chat_follow WHERE ${filter} AND (? IS NULL OR threadId=?)`).run(...args);
      if (bot && thread) this.cancelErase(bot, account, thread);
    });
  }
  row(itemId: string): CoordRow | undefined {
    const row = this.db.prepare("SELECT record FROM coord_item WHERE itemId=?").get(itemId);
    return row && JSON.parse(String(row.record));
  }
  /** One CAS revision per Bot, shared by its devices. Preferences never mutate execution or push authority. */
  chatFollow(view: CoordScope, request: BotCoordRpcArgsMap["bot/coord/follow"], now: number, overrides: readonly string[] = []): BotFollowSnapshot {
    const scope = owner(view), thread = view.threadId;
    if (request.threadId !== thread || !thread || this.erasing(view.botId, view.accountId, thread)) throw denied();
    return this.atomic(() => {
      const rows = this.db.prepare("SELECT * FROM chat_follow WHERE scope=? AND threadId IN ('',?)").all(scope, thread);
      const bot = rows.find(row => row.target === "bot");
      let revision = Number(bot?.revision ?? 0);
      const rules = new Map(rows.map(row => [String(row.target), JSON.parse(String(row.changes)) as BotFollowChange[]]));
      if (request.action === "set") {
        if (request.expectedRevision !== revision) throw conflict();
        const { target, mode } = request;
        // Commit the group and its existing per-item overrides together, even on a repeated stop.
        const changed = [target, ...overrides.filter(key => rules.has(key))].filter(key => rules.get(key)?.at(-1)?.mode !== mode);
        if (changed.length) {
          if (target !== "bot" && !rules.has(target) && rows.length - Number(!!bot) >= BOT_CHAT_FOLLOW_LIMIT) {
            const retired = rows.filter(r => rules.get(String(r.target))?.at(-1)?.mode === "inherit")
              .sort((a,b) => Number(a.revision) - Number(b.revision))[0];
            if (!retired) throw new BotError("turn/busy");
            this.db.prepare("DELETE FROM chat_follow WHERE scope=? AND threadId=? AND target=?").run(scope,thread,retired.target);
            rules.delete(String(retired.target));
          }
          revision++;
          const save = this.db.prepare("INSERT OR REPLACE INTO chat_follow VALUES(?,?,?,?,?)");
          for (const key of changed) {
            if (key !== target && !rules.has(key)) continue;
            const history = rules.get(key) ?? [];
            rules.set(key, [...history.slice(-7), { target: key, mode, at: Math.max(now,history.at(-1)?.at ?? 0) }]);
            if (key !== "bot") save.run(scope,thread,key,revision,JSON.stringify(rules.get(key)));
          }
          save.run(scope,"","bot",revision,JSON.stringify(rules.get("bot") ?? []));
        }
      }
      const snapshot = { threadId:thread, revision, changes:Array.from(rules.values()).flat() };
      if (!parseBotCoordResult("bot/coord/follow", snapshot)) throw new BotError("internal/error");
      return snapshot;
    });
  }
  // Contact state must not create progress, advance the event cursor or reissue an alert.
  contact(itemId: string, revision: number, freshness: BotCoordItem['freshness'], observation?: CoordRow['observation']) {
    const row = this.row(itemId);
    if (!row) {
      // Inline requests have no public item. Refresh the proof on an equal-revision read too.
      if (observation) this.db.prepare(`UPDATE coord_probe SET record=json_set(record,'$.observation',json(?))
        WHERE itemId=? AND json_extract(record,'$.revision')=?`).run(JSON.stringify(observation),itemId,revision);
      return;
    }
    if (row.revision !== revision) return;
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
  claimWorkReport(report: Omit<Report, 'attempts' | 'status'>, silent = false) {
    return this.db.prepare(`INSERT OR IGNORE INTO report_outbox(eventId,itemId,kind,occurredAt,expiresAt,nextAt,status)
      VALUES(?,?,?,?,?,0,?)`).run(report.eventId, report.itemId, report.kind, report.occurredAt, report.expiresAt,
        silent ? 'suppressed' : 'work-claimed').changes === 1;
  }
  workReportCurrent(eventId: string) {
    return !!this.db.prepare("SELECT 1 FROM report_outbox WHERE eventId=? AND status='work-claimed'").get(eventId);
  }
  settleWorkReport(eventId: string, status: 'work-sent' | 'suppressed' | 'revoke') {
    this.db.prepare("UPDATE report_outbox SET status=? WHERE eventId=? AND status='work-claimed'").run(status,eventId);
  }
  stopFollowing(botId: string, now: number) {
    this.atomic(() => {
      this.db.prepare(`UPDATE report_outbox SET status='revoke', nextAt=0 WHERE status IN ('work-claimed','work-sent')
        AND itemId IN (SELECT itemId FROM coord_item JOIN coord_goal USING(goalId) WHERE botId=?)`).run(botId);
      this.db.prepare(`UPDATE coord_item SET record=json_set(record,'$.workFollow','quiet','$.workSince',?,
        '$.followRevision',coalesce(json_extract(record,'$.followRevision'),0)+1) WHERE json_extract(record,'$.workFollow')<>'quiet'
        AND goalId IN (SELECT goalId FROM coord_goal WHERE botId=?)`).run(now,botId);
    });
  }
  followedBots() {
    return this.db.prepare(`SELECT DISTINCT botId FROM coord_goal JOIN coord_item USING(goalId)
      WHERE json_extract(record,'$.workFollow')<>'quiet'`).all().map(r => String(r.botId));
  }
  setFollowPreference(row: CoordRow, preference: NonNullable<CoordRow['workFollow']>, now: number) {
    return this.atomic(() => {
      const live = this.row(row.itemId);
      if (!live || live.requestId !== row.requestId || live.goalId !== row.goalId || live.revision !== row.revision
        || live.followRevision !== row.followRevision) return false;
      if (preference === 'quiet' && (!live.workFollow || live.workFollow === 'quiet')) return false;
      if (live.workFollow === preference) return true;
      // Only a prior withdrawal or shutdown makes the reactivation millisecond ambiguous.
      // A second preference change at that instant must preserve the stricter boundary.
      const reactivating = live.workFollow === 'quiet' && live.workSince !== undefined;
      live.workSince = Math.max(live.workSince ?? 0, now + (reactivating ? 1 : 0));
      live.workFollow = preference;
      live.followRevision = (live.followRevision ?? 0) + 1;
      this.db.prepare('UPDATE coord_item SET record=? WHERE itemId=?').run(JSON.stringify(live),row.itemId);
      if (preference === 'quiet') this.db.prepare(`UPDATE report_outbox SET status='revoke',nextAt=0
        WHERE itemId=? AND status IN ('work-claimed','work-sent')`).run(row.itemId);
      return true;
    });
  }
  private readonly cursors = new Map<string,string>();
  following(s: Pick<CoordScope,'accountId'|'botId'>): CoordProbe[] {
    const key = JSON.stringify([s.accountId,s.botId]);
    const rows = this.db.prepare(`SELECT record FROM (
      SELECT itemId,record FROM coord_item JOIN coord_goal USING(goalId) WHERE accountId=? AND botId=?
      AND json_extract(record,'$.route')='ordinary' AND json_extract(record,'$.ended') IS NULL
      AND json_extract(record,'$.workFollow') IS NULL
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
  // Legacy inline confirmations have no coordination card. Store only the private
  // recovery coordinates, in the same transaction domain as detached decisions.
  trackInline(scope: CoordScope, auth: CoordBinding, requestId: string, phase: "sending" | "created" | "accepted" | "unknown", sessionId?: string) {
    const source = ref({ ...scope, auth, requestId, route: "ordinary", sourceMessageId: "" });
    const key = owner(scope);
    if (phase === "sending") {
      const probe: CoordProbe = { ...scope, itemId: uid("i_"), requestId, auth, route: "ordinary", delivery: "sending", revision: 1, sourceRevision: 0 };
      this.db.prepare("INSERT INTO coord_probe VALUES(?,?,?,?,?)").run(probe.itemId,key,source,null,JSON.stringify(probe));
    } else if (phase === "accepted") {
      this.db.prepare("DELETE FROM coord_probe WHERE scope=? AND source=?").run(key,source);
    } else if (phase === "created" && sessionId) {
      this.db.prepare(`UPDATE coord_probe SET record=json_set(record,'$.auth.sessionId',?) WHERE scope=? AND source=?`).run(sessionId,key,source);
    } else if (phase === "unknown") {
      this.db.prepare(`UPDATE coord_probe SET record=json_set(record,'$.delivery','unknown') WHERE scope=? AND source=?`).run(key,source);
    }
  }
  unsettled(scope: Omit<CoordScope,"spaceId">, target?: { hostId: string; workspaceId?: string; sessionId?: string }): CoordProbe | undefined {
    return this.unsettledForTopic(scope, target)[0];
  }
  /** Two matches are sufficient to require the user to disambiguate. */
  unsettledForTopic(scope: Omit<CoordScope,"spaceId">, target?: { hostId: string; workspaceId?: string; sessionId?: string }, includeRecovered = false): CoordProbe[] {
    const raw = this.db.prepare(`SELECT record FROM (
      SELECT record FROM coord_item i JOIN coord_goal g USING(goalId) WHERE g.accountId=? AND g.botId=? AND g.originThreadId=?
      UNION ALL SELECT record FROM coord_probe WHERE json_extract(scope,'$[1]')=? AND json_extract(scope,'$[2]')=?)
      WHERE json_extract(record,'$.nodeId')=? AND json_extract(record,'$.threadId')=?
      AND json_extract(record,'$.route')='ordinary' AND json_extract(record,'$.configAttempt') IS NULL
      AND ((json_extract(record,'$.delivery') IN ('sending','unknown') AND json_extract(record,'$.ended') IS NULL)
        OR (? AND json_extract(record,'$.recovered')=1 AND json_extract(record,'$.delivery')='accepted' AND json_extract(record,'$.ended') IS NULL))
      AND (? IS NULL OR json_extract(record,'$.auth.hostId')=?)
      AND (? IS NULL OR json_extract(record,'$.auth.workspaceId') IS NULL OR json_extract(record,'$.auth.workspaceId')=?)
      AND (? IS NULL OR json_extract(record,'$.auth.sessionId')=?) LIMIT 2`)
      .all(scope.accountId,scope.botId,scope.threadId,scope.accountId,scope.botId,scope.nodeId,scope.threadId,Number(includeRecovered),
        target?.hostId ?? null,target?.hostId ?? null,target?.workspaceId ?? null,target?.workspaceId ?? null,
        target?.sessionId ?? null,target?.sessionId ?? null);
    return raw.map(entry => JSON.parse(String(entry.record)) as CoordProbe);
  }
  // The pending card's request number was reserved for the legacy send. The
  // confirmed configuration now owns recovery and uses its actual send number.
  bindConfigAttempt(confirmId: string, attemptId: string, requestId: string) {
    const p = this.pending(confirmId);
    if (!p || p.state !== "claimed") return;
    this.db.prepare(`UPDATE coord_item SET record=json_set(record,'$.configAttempt',?,'$.requestId',?) WHERE itemId=?`)
      .run(attemptId,requestId,p.itemId);
  }
  /** Only a pre-write intent may establish provenance. Never infer a new association from a later receipt. */
  start(source: CoordSource, fact: CoordFact, longTerm?: TopicIntent) {
    return this.atomic(() => {
      if (this.find(source) || this.db.prepare('SELECT 1 FROM coord_probe WHERE scope=? AND source=?').get(owner(source),ref(source))) throw conflict();
      const scope = owner(source);
      if (this.erasing(source.botId,source.accountId,source.threadId) || this.db.prepare(
        'SELECT 1 FROM coord_erased WHERE botId=? AND accountId=? AND sourceHash=?')
        .get(source.botId,source.accountId,digest([scope,source.threadId,source.sourceMessageId]))) throw conflict();
      const title = longTerm && isBotThreadTitle(longTerm.title) && [...longTerm.title].length <= 80 ? longTerm.title : '电脑任务';
      const created = this.db.prepare(`INSERT INTO coord_goal(scope,goalId,accountId,botId,originThreadId,sourceMessageId,title,createdAt,updatedAt)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,originThreadId,sourceMessageId) DO NOTHING`)
        .run(scope, uid("g_"), source.accountId, source.botId, source.threadId, source.sourceMessageId, title, fact.at, fact.at);
      const goalId = String(this.db.prepare("SELECT goalId FROM coord_goal WHERE scope=? AND originThreadId=? AND sourceMessageId=?")
        .get(scope, source.threadId, source.sourceMessageId)!.goalId);
      const itemId = uid("i_");
      const row: CoordRow = { ...source, goalId, itemId, delivery: "prepared", execution: "unknown", pending: "none", freshness: "current",
        revision: 0, sourceRevision: -1, updatedAt: fact.at };
      this.db.prepare(`INSERT INTO coord_item SELECT ?,?,?,count(*),?,? FROM coord_item WHERE goalId=?`)
        .run(itemId, scope, goalId, ref(source), JSON.stringify(row), goalId);
      if (!this.append(itemId, fact)) throw conflict();
      if (created.changes && longTerm) this.topics.bind(source,goalId,longTerm);
      return itemId;
    });
  }
  /** Create one goal with several independent source requests. A cycle or duplicate dependency is rejected atomically. */
  createPlan(entries: readonly CoordPlanEntry[], longTerm?: TopicIntent) {
    if (!entries.length || entries.length > 32) throw new BotError("protocol/args-invalid");
    return this.atomic(() => {
      const ids: string[] = [];
      for (const [index, entry] of entries.entries()) {
        if (!entry?.source || !entry.fact || !entry.source.sourceMessageId) throw new BotError("protocol/args-invalid");
        if (index === 0) ids.push(this.start(entry.source, entry.fact, longTerm));
        else {
          const first = this.row(ids[0]!);
          if (!first) throw denied();
          if (owner(entry.source) !== owner(first) || entry.source.threadId !== first.threadId) throw new BotError("protocol/args-invalid");
          ids.push(this.startPlanItem(first.goalId, entry.source, entry.fact));
        }
      }
      const first = this.row(ids[0]!);
      if (!first) throw denied();
      const dependencies = entries.map((entry, index) => {
        const values = [...(entry.dependsOn ?? [])].map(value => typeof value === "number" ? ids[value] : value);
        if (values.some(value => !value || !ids.includes(value) || value === ids[index] || new Set(values).size !== values.length)) {
          throw new BotError("protocol/args-invalid");
        }
        return values as string[];
      });
      // Kahn's algorithm keeps dependency validation deterministic and avoids recursive stack growth.
      const remaining = dependencies.map((values, index) => ({ index, values: new Set(values) }));
      const processed = new Set<string>();
      while (processed.size < remaining.length) {
        const done = new Set(remaining.filter(row => !processed.has(ids[row.index]!) && row.values.size === 0).map(row => ids[row.index]!));
        if (!done.size) throw new BotError("protocol/args-invalid");
        for (const value of done) processed.add(value);
        for (const row of remaining) for (const value of done) row.values.delete(value);
      }
      const insert = this.db.prepare("INSERT OR REPLACE INTO coord_plan_item(itemId,goalId,label,dependsOn,resourceKey,frozen) VALUES(?,?,?,?,?,0)");
      for (const [index, itemId] of ids.entries()) {
        const resourceKey = entries[index]!.resourceKey;
        if (resourceKey !== undefined && (!/^[A-Za-z0-9._:-]{1,128}$/.test(resourceKey))) throw new BotError("protocol/args-invalid");
        insert.run(itemId, first.goalId, entryLabel(entries[index]!, index), JSON.stringify(dependencies[index]), resourceKey ?? null);
      }
      return { goalId: first.goalId, itemIds: ids };
    });
  }
  private startPlanItem(goalId: string, source: CoordSource, fact: CoordFact) {
    if (this.find(source) || this.db.prepare('SELECT 1 FROM coord_probe WHERE scope=? AND source=?').get(owner(source),ref(source))) throw conflict();
    if (this.erasing(source.botId,source.accountId,source.threadId)) throw conflict();
    const itemId = uid("i_");
    const row: CoordRow = { ...source, goalId, itemId, delivery: "prepared", execution: "unknown", pending: "none", freshness: "current",
      revision: 0, sourceRevision: -1, updatedAt: fact.at };
    this.db.prepare(`INSERT INTO coord_item SELECT ?,?,?,count(*),?,? FROM coord_item WHERE goalId=?`)
      .run(itemId, owner(source), goalId, ref(source), JSON.stringify(row), goalId);
    if (!this.append(itemId, fact)) throw conflict();
    return itemId;
  }
  planMeta(itemId: string): PlanMeta | undefined {
    const raw = this.db.prepare("SELECT label,dependsOn,resourceKey FROM coord_plan_item WHERE itemId=?").get(itemId) as { label?: string; dependsOn?: string; resourceKey?: string | null } | undefined;
    if (!raw) return;
    let dependsOn: unknown;
    try { dependsOn = JSON.parse(String(raw.dependsOn)); } catch { throw denied(); }
    if (!Array.isArray(dependsOn) || !dependsOn.every(value => typeof value === "string")) throw denied();
    return { label: raw.label || "事项", dependsOn: dependsOn as string[], ...(raw.resourceKey ? { resourceKey: raw.resourceKey } : {}) };
  }
  private activeClaim(scope: string, resourceKey: string, exceptItem?: string) {
    const row = this.db.prepare("SELECT itemId FROM coord_resource_claim WHERE scope=? AND resourceKey=?").get(scope,resourceKey) as { itemId?: string } | undefined;
    return row?.itemId && row.itemId !== exceptItem ? String(row.itemId) : undefined;
  }
  /** Read-only plan projection. It never claims a target or starts a source request. */
  plan(view: CoordView, goalId: string, now: number) {
    const rows = this.items(view, goalId);
    const goalRaw = this.db.prepare("SELECT * FROM coord_goal WHERE goalId=? AND scope=?").get(goalId,owner(view)) as Record<string,unknown> | undefined;
    if (!goalRaw) throw denied();
    const frozen = Number(goalRaw.hold) === 1;
    const byId = new Map(rows.map(row => [row.itemId,row]));
    let ready = 0, received = 0, successful = 0, failed = 0, blocked = 0;
    const items = rows.map(row => {
      const meta = this.planMeta(row.itemId);
      const deps = meta?.dependsOn ?? [];
      const unmet = deps.some(id => byId.get(id)?.execution !== "succeeded");
      const resourceConflict = !!meta?.resourceKey && !!this.activeClaim(owner(view),meta.resourceKey,row.itemId);
      const authorized = view.visible(row);
      const complete = row.execution === "succeeded";
      const receivedItem = row.delivery === "accepted" || row.delivery === "unknown" || row.execution !== "unknown";
      received += Number(receivedItem); successful += Number(complete); failed += Number(row.execution === "failed" || row.execution === "cancelled" || row.execution === "interrupted");
      let reason: BotCoordPlanItem["reason"] | undefined;
      if (complete) reason = "completed";
      else if (frozen || row.ended || row.delivery === "denied") reason = "frozen";
      else if (!authorized) reason = "authorization";
      else if (unmet) reason = "dependency";
      else if (resourceConflict) reason = "resource-conflict";
      else if (row.freshness === "offline") reason = "offline";
      const canRun = !reason;
      ready += Number(canRun); blocked += Number(!canRun && !complete);
      const item: BotCoordPlanItem = { itemId: row.itemId, label: meta?.label ?? "事项", route: row.route, delivery: row.delivery, execution: row.execution,
        pending: row.pending, freshness: row.freshness, revision: row.revision, updatedAt: Math.max(row.updatedAt,now), dependsOn: deps,
        ready: canRun, ...(reason && {reason}), ...(meta?.resourceKey && {resourceKey:meta.resourceKey}) };
      return item;
    });
    return { goalId, revision: this.goal(goalRaw).revision,
      items, summary:{total:rows.length,ready,received,successful,failed,blocked}, syncedAt:now };
  }
  /** Claim a ready item and its resource. The claim is the only concurrency gate. */
  claimPlanItem(view: CoordView, goalId: string, itemId: string, expectedRevision: number, now: number, maxConcurrent = 2) {
    return this.atomic(() => {
      if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 8) throw new BotError("protocol/args-invalid");
      const [row] = this.items(view,goalId).filter(item => item.itemId === itemId);
      if (!row || row.revision !== expectedRevision) throw conflict();
      const goal = this.db.prepare("SELECT hold FROM coord_goal WHERE goalId=? AND scope=?").get(goalId,owner(view)) as { hold?: number } | undefined;
      if (!goal || Number(goal.hold) === 1) throw conflict();
      const meta = this.planMeta(itemId);
      if (!meta) throw new BotError("capability/unavailable");
      if (meta.dependsOn.some(id => this.row(id)?.execution !== "succeeded")) throw conflict();
      const claimKey = meta.resourceKey ?? `host:${row.auth.hostId}`;
      if (this.activeClaim(owner(view),claimKey,itemId)) throw new BotError("dsh/target-changed");
      const active = Number((this.db.prepare(`SELECT count(*) count FROM coord_resource_claim c JOIN coord_item i ON i.itemId=c.itemId
        WHERE c.scope=? AND json_extract(i.record,'$.delivery') IN ('prepared','queued','sending','accepted')
        AND json_extract(i.record,'$.execution') IN ('unknown','running')`).get(owner(view)) as { count?: number } | undefined)?.count ?? 0);
      if (active >= maxConcurrent) throw new BotError("transport/rate-limited");
      this.db.prepare("INSERT INTO coord_resource_claim(scope,resourceKey,itemId,claimedAt,revision) VALUES(?,?,?,?,?)").run(owner(view),claimKey,itemId,now,row.revision);
      return { ...row, ready:true };
    });
  }
  /** Optional CET-055 persistent dispatch occupancy check wired by BotLedger. */
  hasDispatchOccupancy?: (planItemId: string) => boolean;

  /** Cancel only work that has not been accepted. Accepted work remains auditable and is checked on the original host. */
  cancelPlanItem(view: CoordView, goalId: string, itemId: string, operationId: string, expectedRevision: number, now: number) {
    return this.atomic(() => {
      const requestDigest = digest({goalId,itemId,expectedRevision});
      const prior = this.db.prepare("SELECT argsDigest,result,expiresAt FROM coord_operation WHERE scope=? AND operationId=?")
        .get(owner(view),operationId) as { argsDigest?: string; result?: string; expiresAt?: number } | undefined;
      if (prior) {
        if (prior.argsDigest !== requestDigest || Number(prior.expiresAt) <= now) throw conflict();
        return JSON.parse(String(prior.result));
      }
      const [row] = this.items(view,goalId).filter(item => item.itemId === itemId);
      if (!row || row.revision !== expectedRevision) throw conflict();
      if (row.delivery === "sending" || this.hasDispatchOccupancy?.(itemId)) {
        const result = { goalId, itemId, revision: row.revision, state: "unknown" as const };
        this.db.prepare("INSERT INTO coord_operation VALUES(?,?,?,?,?)").run(owner(view),operationId,requestDigest,JSON.stringify(result),now+24*60*60*1000);
        return result;
      }
      if (row.execution === "succeeded" || row.ended || row.delivery === "accepted" || row.delivery === "unknown") {
        const result = { goalId, itemId, revision:row.revision, state: row.delivery === "unknown" ? "unknown" as const : "already-finished" as const };
        this.db.prepare("INSERT INTO coord_operation VALUES(?,?,?,?,?)").run(owner(view),operationId,requestDigest,JSON.stringify(result),now+24*60*60*1000);
        return result;
      }
      const changed = this.append(itemId,{at:now,revision:row.sourceRevision+1,kind:"closed",delivery:"denied",execution:"cancelled",ended:true,summary:"已取消，未派发"});
      if (!changed) throw conflict();
      this.db.prepare("DELETE FROM coord_resource_claim WHERE itemId=?").run(itemId);
      const next = this.row(itemId)!;
      const result = { goalId, itemId, revision:next.revision, state:"cancelled" as const };
      this.db.prepare("INSERT INTO coord_operation VALUES(?,?,?,?,?)").run(owner(view),operationId,requestDigest,JSON.stringify(result),now+24*60*60*1000);
      return result;
    });
  }
  holdPlan(view: CoordView, goalId: string, operationId: string, expectedRevision: number, held: boolean, now: number) {
    return this.atomic(() => {
      const requestDigest = digest({goalId,expectedRevision,held});
      const prior = this.db.prepare("SELECT argsDigest,result,expiresAt FROM coord_operation WHERE scope=? AND operationId=?")
        .get(owner(view),operationId) as { argsDigest?: string; result?: string; expiresAt?: number } | undefined;
      if (prior) {
        if (prior.argsDigest !== requestDigest || Number(prior.expiresAt) <= now) throw conflict();
        return JSON.parse(String(prior.result));
      }
      const goal = this.db.prepare("SELECT revision FROM coord_goal WHERE goalId=? AND scope=?").get(goalId,owner(view)) as { revision?: number } | undefined;
      if (!goal || Number(goal.revision) !== expectedRevision) throw conflict();
      this.items(view,goalId);
      const revision = expectedRevision + 1;
      this.db.prepare("UPDATE coord_goal SET hold=?,revision=?,updatedAt=max(updatedAt,?) WHERE goalId=? AND scope=?")
        .run(Number(held),revision,now,goalId,owner(view));
      this.db.prepare("UPDATE coord_plan_item SET frozen=? WHERE goalId=?").run(Number(held),goalId);
      const result = { goalId, revision, held };
      this.db.prepare("INSERT INTO coord_operation VALUES(?,?,?,?,?)").run(owner(view),operationId,requestDigest,JSON.stringify(result),now+24*60*60*1000);
      return result;
    });
  }
  freezePlan(view: CoordView, goalId: string, now: number) {
    return this.atomic(() => {
      this.items(view,goalId);
      const changed = this.db.prepare("UPDATE coord_goal SET hold=1,revision=revision+1,updatedAt=max(updatedAt,?) WHERE goalId=? AND scope=?").run(now,goalId,owner(view));
      if (!changed.changes) throw conflict();
      this.db.prepare("UPDATE coord_plan_item SET frozen=1 WHERE goalId=?").run(goalId);
      return this.plan(view,goalId,now);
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
    if (fact.delivery === 'accepted') {
      if (probe.delivery === 'unknown' && fact.observation) probe.recovered = true;
      probe.delivery = 'accepted';
    }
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
        || (fact.kind === "final" && (row.delivery !== "accepted" || row.pending !== "none" || row.execution === "failed" || row.execution === "cancelled" || row.execution === 'interrupted'
          || fact.delivery && fact.delivery !== 'accepted' || fact.pending && fact.pending !== 'none'))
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
      if (fact.settlement) row.settlement = fact.settlement;
      if (row.delivery === 'unknown' && fact.delivery === 'accepted' && fact.observation) row.recovered = true;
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
      const seq = Number(this.db.prepare(`UPDATE coord_goal SET revision=revision+1,updatedAt=max(updatedAt,?),completedAt=max(updatedAt,?) WHERE goalId=? RETURNING revision`)
        .get(at, complete ? at : null, row.goalId)!.revision);
      const event: BotCoordEvent = { eventId: uid("e_"), itemId, seq, kind: fact.kind, occurredAt: fact.at, revision: row.revision,
        ...(fact.stageId && { stageId: fact.stageId }), summary: fact.summary };
      if (!parseBotCoordResult("bot/coord/events", { goalId: row.goalId, events: [event], nextSeq: seq, hasMore: false, resetRequired: false })) throw conflict();
      this.db.prepare("UPDATE coord_item SET record=? WHERE itemId=?").run(JSON.stringify(row), itemId);
      this.db.prepare("INSERT INTO coord_event VALUES(?,?,?,?,?,?)").run(event.eventId, row.goalId, itemId, seq, sourceKey, JSON.stringify(event));
      if (row.ended || row.execution === "succeeded" || row.execution === "failed" || row.execution === "cancelled" || row.execution === "interrupted") {
        this.db.prepare("DELETE FROM coord_resource_claim WHERE itemId=?").run(itemId);
      }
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
    // Original detached approvals keep their own notification. Follow-up signals are verified separately.
    if (row.workFollow && !(row.revision === 1 && kind === 'pending' && row.pending === 'approval')) return;
    if (fact.historical || fact.nativeApproval || kind === "progress" || kind === "closed" || (kind === "milestone" && row.pending !== "none")) return;
    const push: BotTaskPushKind = kind === "milestone" ? "bot/task-milestone" : kind === "final" ? "bot/task-result" : "bot/task-attention";
    const eventId = makeBotPushEventId(row.nodeId, row.botId, push, row.threadId, event.eventId, sha);
    if (kind === 'milestone') this.batch!.push({goalId:row.goalId,stage:eventId});
    const expiresAt = Math.min(occurredAt + BOT_PUSH_EVENT_LIFETIME_MS, fact.expiresAt ?? Infinity);
    this.db.prepare(`INSERT INTO report_outbox(eventId,itemId,kind,occurredAt,expiresAt,nextAt,status) VALUES(?,?,?,?,?,?,'pending')`)
      .run(eventId, row.itemId, push, occurredAt, expiresAt, occurredAt + (kind === "milestone" ? 1500 : 0));
  }
  due(now: number): Report[] {
    this.db.prepare("UPDATE report_outbox SET status='expired' WHERE expiresAt<=? AND status IN ('pending','sent','revoke','work-claimed','work-sent')").run(now);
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
      SELECT itemId FROM pending_dispatch WHERE state='pending' UNION SELECT itemId FROM report_outbox WHERE status IN ('sent','work-claimed','work-sent') AND expiresAt>?)`).all(now);
    for (const {record} of live) {
      const row: CoordRow = JSON.parse(String(record));
      if (allowed(row)) continue;
      this.invalidate(row.itemId,now);
      this.db.prepare("UPDATE report_outbox SET status='revoke',nextAt=? WHERE itemId=? AND status IN ('sent','work-claimed','work-sent')").run(now,row.itemId);
    }
  }
  detach(scope: CoordScope, auth: CoordBinding, action: PendingAction, settle: () => void, longTerm?: TopicIntent, workFollow?: CoordSource['workFollow']) {
    return this.atomic(() => {
      if (!parseBotCoordResult("bot/dispatch/pending", { items: [material(action)] })) throw conflict();
      const requestId = uid("bot_");
      const source: CoordSource = { nodeId: scope.nodeId, botId: scope.botId, accountId: scope.accountId, threadId: scope.threadId,
        spaceId: scope.spaceId, route: "ordinary", auth: { ...auth, workspaceId: action.target?.workspaceId ?? auth.workspaceId }, sourceMessageId: action.sourceMessageId, requestId, workFollow };
      const {hostId,hostName,workspaceName,sessionId} = action.preview;
      const itemId = this.start(source, { revision: 0, kind: "pending", pending: "approval", summary: "等待本人确认普通派发", at: action.createdAt, expiresAt: action.expiresAt,
        ...(sessionId && {receipt:{hostId,hostName,workspaceName,sessionId}}) },longTerm);
      const body = JSON.stringify(action);
      this.db.prepare(`INSERT INTO pending_dispatch VALUES(?,?,?,?,?,?,'pending',1,?,?,?)`)
        .run(action.confirmId, itemId, owner(scope), action.turnId, action.toolCallId, requestId, action.expiresAt, sha(body), body);
      settle();
    });
  }
  private pending(confirmId: string) {
    return this.db.prepare("SELECT * FROM pending_dispatch WHERE confirmId=?").get(confirmId) as unknown as PendingRow | undefined;
  }
  /** Read only the original, unclaimed dispatch. Never sweep, claim or project the stored instructions. */
  workPending(row: CoordRow, now: number, verify: (action: PendingAction) => boolean) {
    if (row.route !== 'ordinary' || row.delivery !== 'prepared' || row.pending !== 'approval' || row.ended
      || row.execution !== 'unknown' || row.runId || row.configAttempt || row.sourceRevision !== 0 || row.revision !== 1
      || this.erasing(row.botId, row.accountId, row.threadId)) return;
    const p = this.db.prepare(`SELECT p.* FROM pending_dispatch p JOIN coord_item i ON i.itemId=p.itemId
      JOIN coord_goal g ON g.goalId=i.goalId WHERE p.itemId=? AND p.scope=? AND p.scope=i.scope AND i.scope=g.scope
      AND g.goalId=? AND g.originThreadId=? AND g.sourceMessageId=? AND g.hold=0 AND p.requestId=?
      AND p.state='pending' AND p.revision=1 AND p.expiresAt>?`).get(row.itemId, owner(row), row.goalId, row.threadId,
        row.sourceMessageId, row.requestId, now);
    if (!p || typeof p.body !== 'string' || sha(p.body) !== p.checksum || this.unsettled(row, row.auth)) return;
    try {
      const action = JSON.parse(p.body) as PendingAction;
      if (action.confirmId !== p.confirmId || action.turnId !== p.turnId || action.toolCallId !== p.toolCallId
        || action.expiresAt !== p.expiresAt || action.createdAt !== row.updatedAt || action.sourceMessageId !== row.sourceMessageId
        || !parseBotCoordResult('bot/dispatch/pending', { items: [material(action)] }) || !verify(action)) return;
      return { confirmId: action.confirmId, revision: Number(p.revision), expiresAt: action.expiresAt };
    } catch { return; }
  }
  private change(p: PendingRow, state: BotDispatchState, now: number, settlement?: CoordRow['settlement']) {
    const changed = this.db.prepare(`UPDATE pending_dispatch SET state=?,revision=revision+1,body=NULL WHERE confirmId=? AND state=? AND revision=?`)
      .run(state, p.confirmId, p.state, p.revision);
    if (!changed.changes) throw conflict();
    const row = this.row(p.itemId)!;
    const message = { claimed: "已认领，等待投递结果", denied: "已拒绝，未派发", invalidated: "绑定已失效，请重新预览", expired: "确认已过期，未派发",
      settled: "电脑已受理，任务结果待核实", unknown: "投递结果待核实，请在原电脑查证", pending: "等待确认" }[state];
    this.append(p.itemId, { revision: row.sourceRevision + 1, at: now, kind: state === "unknown" ? "failure" : "closed", summary: message,
      ...(state === 'settled' && settlement && { settlement }),
      pending: "none", delivery: state === "claimed" ? "sending" : state === "settled" ? "accepted" : state === "unknown" ? "unknown" : "denied",
      ended: ["denied", "expired", "invalidated"].includes(state) });
  }
  sweep(now: number, restart = false) {
    this.atomic(() => {
      if (restart) {
        this.db.prepare("UPDATE report_outbox SET status='revoke',nextAt=0 WHERE status='work-claimed'").run();
        // Claims are process-local safety fences. A restart never assumes a resource is still held.
        this.db.prepare("DELETE FROM coord_resource_claim").run();
        this.db.prepare(`UPDATE coord_probe SET record=json_set(record,'$.delivery','unknown') WHERE json_extract(record,'$.delivery')='sending'`).run();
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
      if (args.approved && this.unsettled(view,row.auth)) throw new BotError("turn/busy");
      const value = { confirmId: p.confirmId, revision: p.revision + 1, state: args.approved ? "claimed" as const : "denied" as const };
      this.change(p, value.state, now);
      this.db.prepare("INSERT INTO coord_operation VALUES(?,?,?,?,?)").run(owner(view), args.operationId, argsDigest, JSON.stringify(value), p.expiresAt);
      return { value, ...(args.approved ? { action, row } : {}) };
    });
    if (!result) throw conflict();
    return result;
  }
  finish(confirmId: string, state: "unknown" | "settled" | "invalidated", now: number, itemId?: string,
    settlement?: CoordRow['settlement'], plan?: readonly [string, string]) {
    this.atomic(() => {
      const p = this.pending(confirmId);
      if (p?.state === "claimed") {
        this.change(p, state, now, settlement);
        if (state === 'settled' && plan && p.itemId === itemId) this.registerIndependentItem(itemId, plan, now);
      }
      else if (!p && itemId) {
        if (state === 'invalidated') this.db.prepare('DELETE FROM coord_probe WHERE itemId=?').run(itemId);
        if (state === 'settled') this.db.prepare(`UPDATE coord_probe SET record=json_set(record,'$.delivery','accepted') WHERE itemId=?`).run(itemId);
      }
    });
  }

  private registerIndependentItem(itemId: string, labels: readonly [string, string], now: number) {
    const first = this.row(itemId);
    if (!first || first.delivery !== 'accepted' || first.ended || first.configAttempt || first.route !== 'ordinary'
      || this.planMeta(itemId) || this.erasing(first.botId, first.accountId, first.threadId)
      || !this.db.prepare(`SELECT 1 FROM coord_goal g WHERE g.goalId=? AND g.hold=0
        AND NOT EXISTS (SELECT 1 FROM coord_item i WHERE i.goalId=g.goalId AND itemId<>?)`).get(first.goalId, itemId)) return;
    const { nodeId, accountId, botId, spaceId, threadId, goalId, sourceMessageId } = first;
    const { sessionId: _session, ...auth } = first.auth;
    // A local plan reference cannot be used as an ordinary host request or an approval.
    const second = this.startPlanItem(goalId, { nodeId, accountId, botId, spaceId, threadId, sourceMessageId,
      auth, requestId: uid('plan_'), route: 'ordinary' }, { revision: 0, kind: 'progress', at: now, summary: '独立计划项尚未派发' });
    this.db.prepare('INSERT INTO coord_plan_item(itemId,goalId,label) VALUES(?,?,?),(?,?,?)')
      .run(itemId, goalId, labels[0], second, goalId, labels[1]);
  }

  /**
   * Read an active pending coord dispatch (ordinary or plan item) for CET-055 preview creation.
   * Strictly checks scope ownership, checksum integrity, pending state, and expiry.
   */
  getPendingDispatchForConfig(scope: { nodeId: string; botId: string; accountId: string; threadId: string }, confirmId: string, now: number): {
    confirmId: string;
    auth: CoordBinding;
    source: { threadId: string; requestId: string; turnId: string; sourceMessageId: string; sourceKind: "user"; sourceRevision: number };
    target: { hostId: string; workspaceId: string; route: "ordinary"; mode: "create" } | { hostId: string; workspaceId: string; route: "ordinary"; mode: "continue"; sessionId: string };
    hostName: string;
    workspaceName: string;
    sessionName?: string;
    instruction: string;
    expiresAt: number;
    planGoalId?: string;
    planItemId?: string;
  } | null {
    const p = this.pending(confirmId);
    if (!p || p.state !== "pending" || p.expiresAt <= now || !p.body || sha(p.body) !== p.checksum) return null;
    const row = this.row(p.itemId);
    if (!row || row.nodeId !== scope.nodeId || row.botId !== scope.botId || row.accountId !== scope.accountId || row.threadId !== scope.threadId) return null;
    if (this.erasing(scope.botId, scope.accountId, scope.threadId)) return null;
    const action = JSON.parse(p.body) as PendingAction;
    const target = action.preview.sessionId
      ? { hostId: action.preview.hostId, workspaceId: action.target.workspaceId ?? action.preview.workspaceName, route: "ordinary" as const, mode: "continue" as const, sessionId: action.preview.sessionId }
      : { hostId: action.preview.hostId, workspaceId: action.target.workspaceId ?? action.preview.workspaceName, route: "ordinary" as const, mode: "create" as const };
    if (!target.workspaceId) return null;
    const plan = this.planMeta(row.itemId);
    return {
      confirmId: p.confirmId,
      auth: row.auth,
      source: {
        threadId: row.threadId,
        requestId: row.requestId,
        turnId: action.turnId,
        sourceMessageId: row.sourceMessageId,
        sourceKind: "user",
        sourceRevision: Math.max(1, row.sourceRevision + 1),
      },
      target,
      hostName: action.preview.hostName,
      workspaceName: action.preview.workspaceName,
      ...(action.preview.sessionName ? { sessionName: action.preview.sessionName } : {}),
      instruction: action.request.instruction,
      expiresAt: p.expiresAt,
      ...(plan ? { planGoalId: row.goalId, planItemId: row.itemId } : {}),
    };
  }

  /** Settle a pending coord dispatch claimed/denied/completed via the shared CET-055 atomic flow. */
  settlePendingDispatchForConfig(confirmId: string, outcome: "claimed" | "denied" | "settled" | "unknown", now: number): void {
    this.atomic(() => {
      const p = this.pending(confirmId);
      if (!p) return;
      if (outcome === "claimed") {
        if (p.state !== "pending") throw new BotError("confirm/already-consumed");
        this.change(p, "claimed", now);
      } else if (outcome === "denied" && p.state === "pending") this.change(p, "denied", now);
      else if ((outcome === "settled" || outcome === "unknown") && p.state === "claimed") this.change(p, outcome, now);
    });
  }
  items(view: CoordView, goalId: string): CoordRow[] {
    const rows = this.db.prepare(`SELECT i.itemId,i.scope,i.record FROM coord_item i JOIN coord_goal g USING(goalId)
      WHERE g.scope=? AND g.goalId=? AND g.originThreadId=? ORDER BY i.ordinal`).all(owner(view),goalId,view.threadId)
      .map(r => {
        const row = JSON.parse(String(r.record)) as CoordRow;
        if (r.itemId !== row.itemId || r.scope !== owner(view) || typeof row.sourceMessageId !== "string") throw denied();
        return row;
      });
    if (!rows.length || this.erasing(view.botId,view.accountId,view.threadId)
      || !rows.every(row => row.threadId === view.threadId && owner(row) === owner(view) && row.goalId === goalId && view.visible(row))) throw denied();
    return rows;
  }
  private goal(raw: Record<string, unknown>): BotCoordGoal {
    return { goalId: String(raw.goalId), title: String(raw.title), originThreadId: String(raw.originThreadId), revision: Number(raw.revision),
      updatedAt: Number(raw.updatedAt), ...(raw.completedAt != null && { completedAt: Number(raw.completedAt) }), hold: false };
  }
  get(view: CoordView, goalId: string, now: number) {
    const items = this.items(view, goalId).map(({ itemId, route, receipt, delivery, execution, pending, freshness, revision, updatedAt, observation }) =>
      ({ itemId, route, delivery, execution, pending, ...(receipt && delivery !== "denied" && {receipt}),
        freshness: freshness === "current" && execution !== 'succeeded' && now - Math.max(updatedAt,observation?.verifiedAt ?? 0) > 60000 ? "stale" as const : freshness, revision, updatedAt }));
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
    const across = !dispatch && args.across === true;
    const {topicThreadId, since, until} = args;
    if ((topicThreadId !== undefined || since !== undefined || until !== undefined) && !across) throw denied();
    const rows = this.db.prepare(`SELECT g.*, t.archived FROM coord_goal g LEFT JOIN coord_topic t USING(goalId)
      WHERE g.scope=? AND (? IS NULL OR g.originThreadId=?) AND (? IS NULL OR t.threadId=?)
      AND (? IS NULL OR (g.createdAt>=? AND g.createdAt<?)) ORDER BY g.updatedAt DESC,g.goalId`)
      .all(owner(view),across ? null : view.threadId,view.threadId,topicThreadId ?? null,topicThreadId ?? null,
        since ?? null,since ?? null,until ?? null);
    const goals: BotCoordGoal[] = [], items: BotDispatchPending[] = [];
    for (const raw of rows) {
      const goal = this.goal(raw);
      let visible: CoordRow[];
      try { visible = this.items(across ? {...view,threadId:goal.originThreadId} : view, goal.goalId); } catch { continue; }
      if (dispatch) {
        for (const row of visible) {
          const p = this.db.prepare("SELECT * FROM pending_dispatch WHERE itemId=? AND state='pending' AND expiresAt>?").get(row.itemId, now);
          if (p?.body && sha(String(p.body)) === p.checksum) items.push(material(JSON.parse(String(p.body))));
        }
      } else if (!args.filter || args.filter === 'archived' && raw.archived === 1 || args.filter === "pending" && visible.some(r => r.pending !== "none")
        || args.filter === "completed" && goal.completedAt || args.filter === "active" && !goal.completedAt && visible.some(r => !r.ended)) goals.push(goal);
    }
    const all = dispatch ? items : goals;
    const limit = args.limit ?? BOT_COORD_DEFAULT_LIMIT;
    const snapshot = digest([owner(view), view.threadId, dispatch, across, topicThreadId ?? null, since ?? null, until ?? null, args.filter ?? null, limit, all]);
    const cursor = (i: number) => `${i}.${digest([snapshot, i])}`;
    const start = args.cursor ? Number(args.cursor.split(".")[0]) : 0;
    if (args.cursor && (!Number.isSafeInteger(start) || start <= 0 || start >= all.length || args.cursor !== cursor(start))) throw conflict();
    let end = Math.min(start + limit, all.length);
    while (end > start && Buffer.byteLength(JSON.stringify(all.slice(start, end))) > BOT_COORD_PAGE_BYTES - 512) end--;
    const more = end < all.length ? { nextCursor: cursor(end) } : {};
    return dispatch ? { items: items.slice(start, end), ...more } : { goals: goals.slice(start, end), syncedAt: now, ...more };
  }
}

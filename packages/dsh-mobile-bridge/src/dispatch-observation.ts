import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { BridgeError, parseDshObserveRequest, type DshObserveReply, type DshObserveRequest, type DshWorkObserveRecord } from '@dsh-mobile/protocol';
import type { BotDshRequestScope } from './bot-dsh-transport.ts';
import { sha256Hex } from './platform-http.ts';
import type { CordisEventTrace, CordisSessionEventLike, TaskAgentLike, TaskSessionLike } from './task-cordis-host.ts';
import { snapshotTaskSession, traceTaskInput } from './task-host-trace.ts';
import { checkedTextCreation, completedChecklist, type WorkTimeline } from './work-observation.ts';
import type { LocalEnvironment } from './workspace-environment.ts';

function known(ok: unknown): asserts ok {
  if (!ok) throw new BridgeError('operation/unknown');
}

export function dispatchRpcId(scope: Pick<BotDshRequestScope, 'accountId' | 'nodeId'>, requestId: string) {
  return 'bot_dsh_' + sha256Hex(JSON.stringify([scope.accountId, scope.nodeId, requestId]));
}

function owner(scope: BotDshRequestScope) {
  scope.authorize();
  if (!scope.observeScope || !scope.hostId || !scope.grantEpoch || scope.taskLease) throw new BridgeError('permission/denied');
  return sha256Hex(JSON.stringify([scope.accountId, scope.nodeId, scope.hostId, scope.grantEpoch, scope.observeScope]));
}

interface Host {
  resolve(id: string): Promise<unknown>;
  agent(id: string): TaskAgentLike | undefined;
  flush(session: TaskSessionLike): Promise<boolean | void> | undefined;
}

/** Only the signed origin can read a send. An absent row never authorizes searching by session. */
export class DispatchObservation {
  private readonly db: DatabaseSync;
  constructor(dir: string) {
    this.db = new DatabaseSync(join(dir, 'dispatch-observation.sqlite'), {timeout:500});
    this.db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS dispatch_intents (
        rpc TEXT PRIMARY KEY, owner TEXT NOT NULL, session_id TEXT NOT NULL, digest TEXT NOT NULL, first_seq INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dispatch_work_scopes (
        rpc TEXT PRIMARY KEY, workspace TEXT NOT NULL, environment TEXT NOT NULL
      ) STRICT`);
  }
  close() { this.db.close(); }

  async reserve(scope: BotDshRequestScope, request: DshObserveRequest, text: string, host: Host, environment?: LocalEnvironment) {
    const identity = owner(scope);
    const args = parseDshObserveRequest(request);
    if (!args) throw new BridgeError('protocol/args-invalid');
    const rpc = dispatchRpcId(scope, args.requestId);
    const digest = sha256Hex(text);
    // Some v1 hosts expose agents and flush but lack a complete per-session snapshot. Preserve
    // the original send path and permanently withhold observation of that request on such hosts.
    let firstSeq = -1;
    let duplicate = false;
    const agent = await host.resolve(args.sessionId).catch(() => undefined) as TaskAgentLike | undefined;
    scope.authorize();
    try {
      const events = agent && host.agent(args.sessionId) === agent && snapshotTaskSession(agent.session, args.sessionId);
      if (events) {
        const prior = traceTaskInput(events, rpc, digest, agent.session.inheritedEventCount);
        if (prior.status === 'missing') firstSeq = events.length;
        else duplicate = prior.status !== 'corrupted';
      }
    } catch { /* No stable snapshot. */ }
    scope.authorize();
    known(!duplicate);
    known(this.db.prepare('INSERT OR IGNORE INTO dispatch_intents VALUES(?,?,?,?,?)')
      .run(rpc, identity, args.sessionId, digest, firstSeq).changes === 1);
    if (environment?.workspaceId && firstSeq >= 0) this.db.prepare('INSERT INTO dispatch_work_scopes VALUES(?,?,?)')
      .run(rpc, environment.workspaceId, environment.identity);
  }

  async read(scope: BotDshRequestScope, request: unknown, host: Host,
    work?: { workspaceId: string; detail?: true; verifyVisible(): Promise<void>; authorize(session: TaskSessionLike, identity: string): WorkTimeline;
      pending?(session: TaskSessionLike, events: readonly CordisSessionEventLike[], trace: CordisEventTrace): DshWorkObserveRecord['pending'];
      settlementRoot?(session: TaskSessionLike): string | undefined }): Promise<DshObserveReply> {
    const identity = owner(scope);
    const args = parseDshObserveRequest(request);
    if (!args) throw new BridgeError('protocol/args-invalid');
    const {sessionId, requestId} = args;
    const rpc = dispatchRpcId(scope, requestId);
    const row = this.db.prepare('SELECT digest,first_seq FROM dispatch_intents WHERE rpc=? AND owner=? AND session_id=?')
      .get(rpc, identity, sessionId);
    known(row && typeof row.digest === 'string' && typeof row.first_seq === 'number' && row.first_seq >= 0);
    const saved = work && this.db.prepare('SELECT workspace,environment FROM dispatch_work_scopes WHERE rpc=?').get(rpc);
    if (work) {
      if (saved && saved.workspace !== work.workspaceId) throw new BridgeError('permission/denied');
      await work.verifyVisible();
    }
    const agent = await host.resolve(sessionId) as TaskAgentLike;
    scope.authorize();
    known(agent && host.agent(sessionId) === agent);
    const session = agent.session;
    const events = snapshotTaskSession(session, sessionId);
    known(events);
    const trace = traceTaskInput(events, rpc, row.digest, session.inheritedEventCount);
    known(trace.status !== 'missing' && trace.status !== 'corrupted' && trace.sourceSeq !== undefined
      && trace.insertSeq !== undefined && trace.insertSeq >= row.first_seq && trace.messageId);
    const at = events[trace.sourceSeq]?.time;
    known(at && Number.isSafeInteger(at) && at > 0);
    if (trace.status === 'queued') {
      known(trace.inboxIndex !== undefined && agent.inbox.nextTurn[trace.inboxIndex]?.id === trace.messageId);
    } else if (trace.status === 'running') {
      known(agent.status === 'running' && String(trace.openTurn) === trace.turnId);
    } else {
      known(await host.flush(session) === true);
    }
    scope.authorize();
    known(host.agent(sessionId) === agent && agent.session === session && session.id === sessionId && session.seq === events.length);
    const sourceId = sha256Hex(JSON.stringify([identity, sessionId, rpc]));
    const runId = sha256Hex(JSON.stringify([sourceId, trace.messageId, trace.insertSeq]));
    const record: DshWorkObserveRecord = { sourceId, requestId, runId, revision: trace.sourceSeq + 1, at,
      kind: trace.status === 'completed' ? 'turn_end' : trace.status === 'queued' ? 'bound' : trace.status };
    // Earlier versions recorded no workspace. Their original read stays available without a checklist.
    if (work && saved && (trace.status === 'completed' || work.detail && trace.status === 'running')) {
      if (typeof saved.environment !== 'string') throw new BridgeError('permission/denied');
      const timeline = work.authorize(session, saved.environment);
      if (trace.status === 'completed') {
        const checklist = completedChecklist(session, events, trace, timeline);
        if (checklist) record.checklist = checklist;
        if (work.detail && !checklist && trace.insertSeq === row.first_seq && agent.status === 'idle'
          && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0
          && !this.db.prepare('SELECT 1 FROM dispatch_intents WHERE session_id=? AND rowid>(SELECT rowid FROM dispatch_intents WHERE rpc=?) LIMIT 1').get(sessionId, rpc)) {
          const root = work.settlementRoot?.(session);
          const settlement = root && checkedTextCreation(events, trace, record, root, row.digest);
          if (settlement) record.settlement = settlement;
        }
      } else {
        const pending = work.pending?.(session, events, trace);
        if (pending) record.pending = pending;
      }
      known(host.agent(sessionId) === agent && agent.session === session && session.seq === events.length);
      work.authorize(session, saved.environment);
    }
    return { records: [record], resetRequired: false };
  }
}

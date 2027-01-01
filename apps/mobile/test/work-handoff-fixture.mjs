import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BOT_CAP_DISPATCH_CONFIG, BOT_WORK_READ, BotError, BridgeError } from '@dsh-mobile/protocol';
import { DispatchConfigService } from '../../../packages/bot-runtime/lib/dispatch-config-service.js';
import { phone } from './support/work-loop.mjs';
import { waitFor } from './support/bot-task-harness.mjs';

function installDispatch({ config, admission, ledger, dshDispatch, engine, cleanup, now, accountId, getServer }) {
  config.dshDispatch.coordPlan = true;
  dshDispatch.options.issueConfigLeasePair = async () => assert.fail('Unexpected external lease request');
  const service = new DispatchConfigService({ ledger, dsh: dshDispatch, admission, now: () => now,
    accountDispatchConfigEnabled: id => admission.privateChatEnabled(id, BOT_CAP_DISPATCH_CONFIG),
    readUserMessage: (...args) => engine.readDispatchOriginMessage(...args),
    readPendingDispatch: (session, threadId, id) => ledger.coord.getPendingDispatchForConfig({ ...session, threadId }, id, now),
    settlePendingDispatch: (...args) => ledger.coord.settlePendingDispatchForConfig(...args),
    onDispatchPreview: notice => getServer().broadcastDispatchPreview(notice),
    onTaskChanged: intent => getServer().broadcastDispatchTaskChanged(intent),
  });
  cleanup.defer(() => service.close());
  return service;
}

const operationId = () => `op_${randomBytes(16).toString('base64url')}`;
const choice = { provider: 'local', model: 'plain', effortMode: 'unsupported' };
const boundConfigRevision = 'c'.repeat(64);

export async function handoffPhone(t, { ordinary = false, secondHost = false } = {}) {
  const planOnly = ({ config }) => {
    config.dshDispatch.coordPlan = true;
    config.privateChat = { ...config.privateChat, dispatchConfig: false };
  };
  const f = await phone(t, false, undefined, undefined, undefined, ordinary ? planOnly : installDispatch, { secondHost });
  assert.equal(f.active().context.dispatchConfig, ordinary ? undefined : true);
  const db = new DatabaseSync(join(f.config.dataDir, 'ledger.sqlite'), { readOnly: true });
  f.cleanup.defer(() => db.close());
  const lastPreview = () => JSON.parse(db.prepare('SELECT data FROM dispatch_preview ORDER BY rowid DESC LIMIT 1').get()?.data ?? '{}').preview;
  const files = [], bridge = [], sessions = new Map(), timelineBySession = new Map();
  let source;
  const withHost = f.dshDispatch.withHost;
  // Only the remote host is isolated. Keep the signed connection, grants, service, ledger and work adapters intact.
  t.mock.method(f.dshDispatch, 'withHost', (session, target, revision, signal, run) =>
    withHost(session, target, revision, signal, client => run({ ...client, config: !ordinary, configPolicyRevision: 1,
      configRoute: 'ordinary', workObserve: true, workDetail: true,
      ...(f.host.timelineHost && { timeline: true, timelinePolicyRevision: 1 }),
      async request(method, args) {
        const call = { method, args, ...(secondHost && { hostId: target.hostId }) };
        bridge.push(call);
        if (method === 'coord/observe' && args.work?.detail && f.host.interactions) {
          const reply = await client.request(method, args);
          reply.records[0].pending = structuredClone(f.host.interactions);
          return reply;
        }
        switch (method) {
          case 'session/timeline/locate':
          case 'session/timeline/summary': {
            const original = timelineBySession.get(args.binding.sessionId);
            assert.equal(target.hostId, original.hostId);
            assert.equal(args.binding.requestId, original.requestId);
            return original.timeline.rpc(method, args);
          }
          case 'dispatch/catalog': return { catalogRevision: 'a'.repeat(64), configRevision: f.host.configRevision ?? boundConfigRevision,
            origin: args.target.mode === 'continue' ? 'session' : 'host_default', partial: false, busy: false,
            expiresAt: f.now + 600000, selected: choice, models: [{ provider: choice.provider, model: choice.model,
              name: 'Plain', effortSupport: 'unsupported', efforts: [] }] };
          case 'dispatch/open': return { dispatchId: args.bound.dispatchId, workspaceId: args.bound.target.workspaceId,
            sessionId: secondHost ? `s_${args.bound.attemptId}` : f.session.sessionId, boundConfigRevision, revision: 1 };
          case 'dispatch/send': {
            if (f.host.loseReceipt) throw new BotError('dsh/result-unknown');
            const { dispatchId, attemptId, sendRequestId } = args.bound;
            if (f.host.timelineHost) {
              const { accountId, botId, nodeId, scope } = session;
              const binding = { accountId, botId, nodeId, threadId: scope.threadId, hostId: target.hostId,
                spaceId: f.dshDispatch.resolveTimelineSpaceId(session), grantEpoch: target.grantEpoch, policyRevision: 1,
                workspaceId: args.bound.target.workspaceId, sessionId: args.sessionId, requestId: sendRequestId };
              const timeline = f.host.timelineHost(binding, f.now);
              const runId = timeline.start(1, sendRequestId, false, args.text);
              timeline.change(1, 6, args.text);
              const original = { ...binding, timeline, runId, busy: true };
              sessions.set(dispatchId, original);
              timelineBySession.set(args.sessionId, original);
            }
            if (files.length && !source) {
              const { originalFileFixture } = await import('../../../packages/dsh-mobile-bridge/test/support/work-original-files.mjs');
              source = await originalFileFixture(t, { ...f.scope, hostId: f.hostId, grantEpoch: target.grantEpoch }, args.text,
                files, { sessionId: args.sessionId, dispatchId, attemptId, sendRequestId });
            }
            return { dispatchId, sessionId: args.sessionId, sendRequestId, applied: args.bound.choice, accepted: true, revision: 2 };
          }
          case 'dispatch/inspect': {
            if (args.files) {
              try { return await source.read(args.files); }
              catch (error) {
                // This in-process fixture skips the two wire adapters exercised in work-original-transport.
                if (!(error instanceof BridgeError)) throw error;
                call.error = error.code;
                throw new BotError(error.code === 'permission/denied' ? error.code : 'dsh/unavailable');
              }
            }
            const base = { sessionId: args.sessionId, revision: source?.revision ?? 4, observedAt: f.now };
            if (f.host.loseReceipt) return { ...base, delivery: 'unknown', verification: 'unknown' };
            const current = sessions.get(args.dispatchId);
            if (current) assert.equal(args.sessionId, current.sessionId);
            if (current?.unverified) return { ...base, delivery: 'accepted', runId: current.runId, verification: 'pending',
              executionEnded: false, sessionBusy: true, boundConfigRevision, applied: choice };
            const actual = [{ step: 1, attempt: 1, headerSeq: 5, eventSeq: 6, eventKind: 'assistant/message', choice }];
            if (current?.busy ?? f.host.sessionBusy) return { ...base, delivery: 'accepted', runId: current?.runId ?? 'run_one', verification: 'matched',
              executionEnded: false, sessionBusy: true, boundConfigRevision, applied: choice, actual };
            return { ...base, delivery: 'accepted', runId: source?.runId ?? current?.runId ?? 'run_one', verification: 'matched',
              executionEnded: true, turnOutcome: 'completed', sessionBusy: false, boundConfigRevision, applied: choice,
              actual, files: current?.files ?? source?.files ?? [] };
          }
          default: return client.request(method, args);
        }
      },
    })));
  async function rpc(action, args) {
    return f.store.connection.rpc(`bot/dispatch/${action}`, { schemaVersion: 1, threadId: f.threadId, ...args });
  }
  async function seed(text, { pending = false, lost = false, running = false, sessionId } = {}) {
    const { originRef, originRevision } = await rpc('origin', { kind: 'direct', text, operationId: operationId() });
    const { items } = await rpc('options', { originRef, parentOptionId: f.hostId });
    const page = await rpc('options', { originRef, parentOptionId: items[0].optionId });
    const target = page.items.find(x => x.mode === 'create' && x.route === 'ordinary');
    const { preview } = await rpc('prepare', { originRef, originRevision, operationId: operationId(),
      targetRef: target.targetRef, optionsRevision: page.revision });
    if (pending) return preview;
    if (sessionId) f.session.sessionId = sessionId;
    f.host.loseReceipt = lost;
    f.host.sessionBusy = running;
    const { task } = await rpc('confirm', { previewId: preview.previewId, confirmId: preview.confirmId,
      expectedRevision: preview.revision, bindingDigest: preview.bindingDigest, choice: preview.choice,
      scope: 'session', secondCheckConfirmed: true, operationId: operationId() });
    assert.equal(task.delivery, lost ? 'unknown' : 'accepted');
    if (sessionId) sessions.set(task.dispatchId, { sessionId, runId: `run_${sessionId}`, busy: running });
    if (!lost) {
      const inspected = await rpc('inspect', { dispatchId: task.dispatchId, attemptId: task.attemptId });
      assert.equal(inspected.task.result, running ? 'running' : 'succeeded');
      return inspected.task;
    }
    return task;
  }
  const pushes = t.mock.method(f.store, 'handlePushFrame');
  let terminal;
  async function ask(text, query, reply = '没有可供核实的依据。') {
    terminal = undefined;
    const start = f.calls.length, frames = pushes.mock.callCount();
    f.model.plan = query ? [[BOT_WORK_READ, query]] : [];
    f.model.reply = reply;
    const scope = f.store.privateDraftScope();
    f.drafts.edit(scope, text);
    const error = await f.drafts.send(scope);
    await waitFor(() => !f.active().inFlightRequest && !f.active().streaming, 10000);
    const turn = f.calls.slice(start).find(call => call.method === 'bot/turn/send')?.args;
    if (turn) {
      const received = () => pushes.mock.calls.slice(frames).map(c => c.arguments[3]).filter(frame =>
        frame.t === 'bot/turn/terminal' && frame.requestId === turn.requestId && frame.threadId === turn.threadId);
      await waitFor(() => received().length > 0, 10000);
      const matches = received();
      assert.equal(matches.length, 1);
      terminal = matches[0];
      assert.equal(terminal.status, 'completed', terminal.error?.code);
    }
    assert.doesNotMatch(JSON.stringify(f.model.calls), /\b[SH]\d{2,3}\b|合成事实与时序|预期动作|评分答案|预置上下文|评审提示/);
    return error;
  }
  return { ...f, db, lastPreview, bridge, files, sessions, ask, seed, rpc, fileRoot: () => source?.root, terminal: () => terminal };
}

// Status reads may advance an observation revision. Keep that separate from operation identity,
// decisions, previews, plan mutations, and actual attempts to leave the process.
function snapshot({ db }) {
  const rows = sql => db.prepare(sql).all();
  const tables = rows("SELECT name FROM sqlite_master WHERE type='table'").map(r => r.name);
  const watched = ['bot_dsh_dispatch_attempts', 'bot_schedules', 'private_decisions', 'private_deliveries',
    'coord_operation', 'coord_resource_claim', 'dispatch_occupancy', 'task_records', 'task_queue_items', 'task_queue_stops'];
  return {
    operations: Object.fromEntries(watched.filter(table => tables.includes(table)).map(table =>
      [table, db.prepare(`SELECT count(*) n FROM ${table}`).get().n])),
    confirmations: rows('SELECT confirm_id,status FROM confirmations'),
    cards: rows("SELECT confirm_id,json_extract(body,'$.card.decision') decision FROM private_cards"),
    detached: rows('SELECT confirmId,state,revision FROM pending_dispatch'),
    previews: rows('SELECT preview_id,confirm_id,state,revision FROM dispatch_preview ORDER BY rowid'),
    intents: rows('SELECT dispatch_id,attempt_id,send_request_id,delivery,result FROM dispatch_intent'),
    plans: rows('SELECT goalId,itemId,frozen FROM coord_plan_item'),
    goals: rows('SELECT goalId,hold FROM coord_goal'),
    items: rows('SELECT itemId,goalId,ordinal FROM coord_item'),
    maintenance: {
      observations: rows('SELECT eventId,seq FROM coord_event'),
      inspected: rows('SELECT attempt_id,revision FROM dispatch_intent'),
      chatRecords: db.prepare('SELECT count(*) n FROM private_operations').get().n,
    },
  };
}

export async function observeTurn(t, f, text, check) {
  const { ledger } = f, attempts = [];
  const previewPush = t.mock.method(f.server, 'broadcastDispatchPreview');
  for (const [target, methods] of [
    [ledger, ['createConfirmation', 'consumeConfirmation']],
    [ledger.coord, ['decide', 'holdPlan', 'cancelPlanItem', 'claimPlanItem', 'freezePlan', 'detach']],
    [ledger.dispatchConfig, ['confirmAtomic', 'dismissAtomic', 'revisePreview']],
  ]) for (const method of methods) {
    const original = target[method].bind(target);
    t.mock.method(target, method, (...args) => { attempts.push(method); return original(...args); });
  }
  const start = f.calls.length, model = f.model.calls.length, host = f.bridge.length, priorDisplay = f.state();
  const row = { text, setup: f.bridge.map(x => x.method), before: snapshot(f), attempts };
  const update = () => {
    row.model = f.model.calls.length - model;
    row.requests = f.calls.slice(start);
    row.bridge = f.bridge.slice(host);
    row.after = snapshot(f);
    row.notices = previewPush.mock.calls.map(c => c.arguments[0].previewId);
    row.sheet = f.store.privateDispatch.getSnapshot().sheet.preview?.previewId;
    row.focusItemId = f.store.coord.getSnapshot()?.focusItemId;
    row.confirmations = f.active().pendingConfirmations.length;
    row.executions = row.bridge.map(x => x.method).filter(m => !['workspace/list', 'session/list/page', 'pending/snapshot',
      'coord/observe', 'dispatch/catalog', 'dispatch/inspect'].includes(m));
  };
  try {
    row.error = await f.ask(text);
    update();
    const state = f.state(), terminal = f.terminal();
    if (terminal) row.terminal = { requestId: terminal.requestId, turnId: terminal.turnId, status: terminal.status };
    if (state?.view) {
      const request = terminal ?? row.requests.find(call => call.method === 'bot/work/lookup')?.args;
      assert.equal(state.view.requestId, request?.requestId);
      assert.equal(state.view.threadId, request.threadId);
      assert.equal(state.view.phase, 'final');
      row.answer = f.display();
    } else if (terminal) row.answer = terminal.text;
    else if (state !== priorDisplay) row.answer = state?.message;
    assert.ok(row.answer?.trim(), '缺少本轮终帧正文或本次手机提示');
    row.entries = state?.view?.items?.map(item => item.entryRef).filter(id => id?.startsWith('we_')) ?? [];
    await check?.(f, row);
    if (row.notices.length) {
      await waitFor(() => !f.store.privateDispatch.getSnapshot().sheet.busy);
      const { open, preview } = f.store.privateDispatch.getSnapshot().sheet;
      assert.ok(open && preview?.ready);
      assert.equal(preview.previewId, row.notices[0]);
      assert.equal(preview.bindingDigest, f.lastPreview().bindingDigest);
      row.instruction = preview.instruction;
    }
  } finally {
    update();
    // Log only public text, operation coordinates and counts. Keep grants, host payloads and prompts local.
    const compact = ({ method, args, error }) => ({ method, error, requestId: args?.requestId, attemptId: args?.attemptId,
      dispatchId: args?.dispatchId, sendRequestId: args?.sendRequestId, previewId: args?.previewId,
      purpose: args?.files?.purpose, query: args?.query, ordinal: args?.ordinal, ...(method === 'bot/turn/send' && { exact: args.text === text }) });
    t.diagnostic(`HANDOFF ${JSON.stringify({ ...row, requests: row.requests.map(compact), bridge: row.bridge.map(compact) })}`);
  }
  assert.deepEqual(row.executions, []);
  assert.deepEqual(row.attempts, []);
  assert.equal(row.confirmations, 0);
  const turns = row.requests.filter(x => x.method === 'bot/turn/send');
  assert.ok(turns.length <= 1 && turns.every(x => x.args.text === text));
  assert.ok(row.requests.filter(x => x.method === 'bot/work/lookup').length <= 1);
  if (row.error) {
    assert.match(row.error, /未发送，请核对来源与当前授权/);
    assert.equal(turns.length, 0);
  }
  const { previews, maintenance, ...prior } = row.before;
  const { previews: current, maintenance: updated, ...after } = row.after;
  assert.deepEqual(after, prior);
  assert.deepEqual(current.slice(0, previews.length), previews);
  return row;
}

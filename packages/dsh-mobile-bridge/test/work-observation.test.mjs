import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { botDshTimelineConnectionScopeDigest, botDshTimelineScopeDigest, parseDshObserveReply, parseDshWorkObserveReply } from '@dsh-mobile/protocol';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { Bridge } from '../src/bridge.ts';
import { sha256Hex } from '../src/platform-http.ts';
import { SessionService } from '../src/sessions.ts';
import { WorkspaceService } from '../src/workspaces.ts';
import { taskContext, taskRegistry, taskSession, taskWorkspace } from './fixtures/task-environment.mjs';

const args = { sessionId: 's1', requestId: 'bot_' + '3'.repeat(32) };
const work = { workspaceId: 'ws', threadId: 'thread', spaceId: 'space', botId: 'bot', switchRevision: 2, botGrantEpoch: 3 };
const authEpoch = { account: 1, host: 1, membership: 1, node: 1 };
const timeline = { accountId: 'owner', nodeId: 'node', botId: work.botId, spaceId: work.spaceId, threadId: work.threadId,
  hostId: 'host', grantEpoch: 8, policyRevision: 9, leaseId: 'lease', authEpoch };
const observe = taskHash(['node', 'owner', 'bot', 'thread', 3, 'host', 8, 2]);
const scope = { taskWrites: false, accountId: 'owner', nodeId: 'node', hostId: 'host', grantEpoch: 8, authorize() {},
  observeScope: taskHash([authEpoch, observe]), timelineScope: botDshTimelineConnectionScopeDigest(authEpoch, botDshTimelineScopeDigest(timeline, sha256Hex), sha256Hex),
  timelineLeaseId: 'lease', timelineAuthEpoch: authEpoch, timelinePolicyRevision: 9, workObserveClient: true };

async function fixture(t, time) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'work-observe-'));
  const events = [];
  const add = (type, data, extra) => events.push({ type, data, seq: events.length, time: time ?? events.length + 10, ...extra });
  const session = { ...taskSession('s1'), id: 's1', get seq() { return events.length; }, snapshotEvents: () => events.slice() };
  const agent = { id: 's1', status: 'idle', session, inbox: { nextTurn: [], nextStep: [] } };
  const task = { id: 'first', parent: null, title: 'private title', description: '', status: 'done', done: [1, 1], timeShare: 1,
    note: '', details: '', priority: null, createdAt: 1, updatedAt: 2 };
  const tree = { id: 'tree', title: 'private plan', description: '', createdAt: 1, tasks: [
    { ...task, id: 'group', status: 'active' }, { ...task, parent: 'group' }, { ...task, id: 'second' }, { ...task, id: 'old', status: 'retired' }] };
  const view = { activeTreeId: 'tree', trees: [tree], error: null };
  const receipt = { version: 1, tree: 'tree', before: 0.5, after: 1, total: 1, at: 2, previousAt: 1, title: tree.title, branch: null,
    tasks: [{ id: 'first', title: task.title, note: '', status: 'done', before: 0, after: 1 }] };
  const state = { allowed: true, available: true, visible: true, lists: 0, prompts: 0, flush: async () => true };
  const controller = {
    list: async () => { state.lists++; return { items: state.visible ? [{ sessionId: 's1', origin: 'user' }] : [] }; },
    resolveAgent: async () => ({ agent }),
    prompt: async req => {
      state.prompts++;
      const msg = { id: 'msg', role: 'user', source: { kind: 'user', rpcId: req.requestId }, content: req.content };
      add('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [msg] });
      add('turn/start', { turn: 1 });
      add('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [], removedCount: 1 });
      add('user/message', msg);
      add('step/start', { turn: 1, step: 1 });
      add('tool/call', { turn: 1, step: 1, name: 'timeline_tasks', callId: 'call', arguments: '{}' });
      add('plugin:timeline/tree', { version: 1, callId: 'call', sessionId: 's1', tree: structuredClone(tree), receipt: structuredClone(receipt) }, { ignorable: true });
      add('tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'call', source: { kind: 'tool', callId: 'call' } } }, { sourceEventSeqs: [5] });
      add('step/end', { turn: 1, step: 1 });
      add('turn/end', { turn: 1, reason: { kind: 'completed' } });
      return { accepted: true };
    },
  };
  const sessions = { get: () => session, flush: () => state.flush() };
  const registry = taskRegistry([taskWorkspace('ws', ['s1'])]);
  const services = { agents: { get: () => agent }, sessions, workspaceRegistry: registry,
    timeline: { available: () => state.available, stateOf: () => ({ view, calls: [{ id: 'call', tree: 'tree', receipt }] }) },
    sessionQuery: { async observeSession() { return { source: 'live', header: session.header, cursor: session.seq - 1,
      data: session.readonlyView(), [Symbol.dispose]() {} }; } } };
  const host = { sessionController: controller, get: name => services[name] ?? taskContext(sessions).get(name) };
  const bridge = new Bridge(host, { dataDir: dir.path }, { timelineBindingVerifier: b => state.allowed && b.workspaceId === 'ws' });
  bridge.workspaces = new WorkspaceService(registry, {}, { host });
  bridge.sessions = new SessionService(controller, {});
  t.after(() => { bridge.sessions.dispose(); bridge.observations?.close(); dir.remove(); });
  if (time !== undefined) return { bridge, state, add };
  await bridge.handleBotDshRequest({ ...scope, workObserveClient: false, timelineScope: undefined }, { t: 'req', id: 'send', method: 'session/send',
    args: { ...args, mode: 'queue', content: [{ type: 'text', text: 'private prompt' }] } });
  const read = async (params = { ...args, work }, overrides) => (await bridge.handleBotDshRequest({ ...scope, ...overrides },
    { t: 'req', id: 'read', method: 'coord/observe', args: params })).value;
  return { bridge, events, add, state, read, view, session };
}

test('签名手机经普通派发和 Bridge 原号观察验证本轮清单，后续开轮不沿用', async t => {
  const { phone } = await import('../../../apps/mobile/test/support/work-loop.mjs');
  const { waitFor } = await import('../../../apps/mobile/test/support/bot-task-harness.mjs');
  const { coord, decision } = await import('../../bot-runtime/test/p4-fixture.mjs');
  const f = await phone(t, false), peer = await f.connect();
  const { bridge, state, add } = await fixture(t, f.now);
  const transport = f.dshDispatch.withHost;
  const requests = [];
  // The host edge is in-process. Bridge still verifies both scope digests and persists the actual send.
  f.dshDispatch.withHost = (actor, target, revision, signal, run) => transport(actor, target, revision, signal, client => {
    const { accountId, nodeId, botId } = actor, { hostId, grantEpoch } = target;
    const { threadId, botGrantEpoch } = actor.scope;
    const spaceId = f.dshDispatch.resolveTimelineSpaceId(actor);
    const signed = { ...timeline, accountId, nodeId, botId, threadId, hostId, grantEpoch, spaceId };
    const current = { ...scope, accountId, nodeId, hostId, grantEpoch,
      observeScope: taskHash([authEpoch, taskHash([nodeId, accountId, botId, threadId, botGrantEpoch, hostId, grantEpoch, revision])]),
      timelineScope: botDshTimelineConnectionScopeDigest(authEpoch, botDshTimelineScopeDigest(signed, sha256Hex), sha256Hex) };
    return run({ ...client, workObserve: true, async request(method, args) {
      if (!['session/send', 'coord/observe'].includes(method)) return client.request(method, args);
      requests.push({ method, args });
      return (await bridge.handleBotDshRequest(current, { t: 'req', id: `req_${requests.length}`, method, args })).value;
    } });
  });
  const card = await f.detach(peer);
  assert.equal((await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, true))).state, 'claimed');
  const db = f.ledger.coord, view = { ...f.scope, spaceId: '', visible: () => true };
  const goal = db.list(view, { threadId: f.threadId }, f.now).goals[0];
  await waitFor(() => db.items(view, goal.goalId)[0].observation?.kind === 'turn_end');
  await f.send('那个任务做完了吗？');
  assert.match(f.display(), /本次清单已全部通过/);
  assert.equal(f.state().view.items[0].goal, 'unverified');
  assert.doesNotMatch(f.display(), /private title|private plan|目标已完成/);
  add('turn/start', { turn: 2 });
  await f.send('那个任务做完了吗？');
  assert.doesNotMatch(f.display(), /本次清单已全部通过|目标已完成/);
  assert.equal(f.state().view.items[0].run, 'ended');
  assert.equal(state.prompts, 1);
  assert.equal(requests.filter(r => r.method === 'session/send').length, 1);
  assert.equal(requests.filter(r => r.args.work).length, 2);
  assert.ok(requests.every(r => r.args.requestId === requests[0].args.requestId));
});

test('exact ordinary request survives restart and returns only completed leaves with both scopes', async t => {
  const { bridge, read, state } = await fixture(t);
  bridge.observations.close(); bridge.observations = undefined;
  const old = parseDshObserveReply(await read(args));
  assert.equal(old.records[0].kind, 'turn_end');
  const value = await read();
  assert.deepEqual(parseDshWorkObserveReply(value), { ...old, records: [{ ...old.records[0], checklist: { passed: 2, total: 2, truncated: false } }] });
  assert.equal(JSON.stringify(value).includes('private'), false);
  assert.equal(parseDshObserveReply(value), null);
  assert.equal(state.prompts, 1);
});

test('query cannot join unrelated grants, switch topics, change workspace or return after revocation', async t => {
  const { state, read } = await fixture(t);
  const before = state.lists;
  await assert.rejects(read({ ...args, requestId: 'bot_' + '1'.repeat(32), work }), { code: 'operation/unknown' });
  assert.equal(state.lists, before);
  for (const change of [{ workObserveClient: false }, { observeScope: undefined }, { timelineScope: undefined },
    { timelineScope: 'b'.repeat(64) }, { observeScope: 'c'.repeat(64) }, { timelineLeaseId: 'other' }]) {
    await assert.rejects(read(undefined, change), e => ['permission/denied', 'capability/unavailable'].includes(e.code));
  }
  for (const change of [{ threadId: 'other' }, { workspaceId: 'other' }, { switchRevision: 5 }, { spaceId: 'other' }]) {
    await assert.rejects(read({ ...args, work: { ...work, ...change } }), { code: 'permission/denied' });
  }
  state.visible = false;
  await assert.rejects(read(), { code: 'session/not-found' });
  state.visible = true;
  state.flush = async () => false;
  await assert.rejects(read(), { code: 'operation/unknown' });
  state.flush = async () => { state.allowed = false; return true; };
  await assert.rejects(read(), { code: 'permission/denied' });
  assert.equal(state.prompts, 1);
});

test('wrong turn, stale projection, missing, failed, ambiguous or reopened events withhold the checklist', async t => {
  const { events, add, state, read, view } = await fixture(t);
  const original = structuredClone(events);
  const baseline = await read(args);
  for (const change of [() => { events[5].data.turn = 2; }, () => { events[6].data.sessionId = 'other'; },
    () => { events[6].data.callId = 'other'; }, () => { events[6].ignorable = undefined; },
    () => { events[7].data.message.isError = true; }, () => { events[7].data.message.toolCallId = 'other'; },
    () => { events[7].sourceEventSeqs = [2]; }, () => { events[6].data.tree.tasks[1].status = 'active'; },
    () => { events[6].data.receipt = null; }, () => { events[6].data.receipt.before = 1; },
    () => add('tool/result', events[7].data), () => add('plugin:timeline/remove', {}),
    () => add('plugin:timeline/tree', events[6].data, { ignorable: true }), () => add('turn/start', { turn: 2 })]) {
    events.splice(0, events.length, ...structuredClone(original));
    change();
    assert.deepEqual(await read(), baseline);
  }
  events.splice(0, events.length, ...structuredClone(original));
  state.available = false;
  assert.deepEqual(await read(), baseline);
  state.available = true;
  view.trees[0].tasks[1].status = 'active';
  assert.deepEqual(await read(), baseline);
  events[9].data.reason.kind = 'error';
  assert.equal((await read()).records[0].kind, 'failed');
  events[3].data = { ...events[3].data, id: 'changed' };
  await assert.rejects(read(), { code: 'operation/unknown' });
  assert.equal(state.prompts, 1);
});

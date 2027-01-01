import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { botDshTimelineConnectionScopeDigest, botDshTimelineScopeDigest, parseDshWorkObserveReply } from '@dsh-mobile/protocol';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { Bridge } from '../src/bridge.ts';
import { sha256Hex } from '../src/platform-http.ts';
import { SessionService } from '../src/sessions.ts';
import { WorkspaceService } from '../src/workspaces.ts';
import { taskContext, taskRegistry, taskSession, taskWorkspace } from './fixtures/task-environment.mjs';

const instruction = '新建「notice.txt」，内容为「春季回访」，并读回核对。';
const text = `用普通派发，请在「Cetus」项目执行任务：${instruction}`;

// The isolated host actually creates and reads the file. Only the RC1 event emitter and grant verifier are stand-ins.
function host(t, time) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'settlement-'));
  const root = realpathSync(dir.path), path = join(root, 'notice.txt');
  const events = [], pending = [], requests = [];
  const add = (type, data, extra) => events.push({ type, data, seq: events.length, time, ...extra });
  const session = { ...taskSession('s1', root), id: 's1', get seq() { return events.length; }, snapshotEvents: () => events.slice() };
  const agent = { session, id: 's1', status: 'idle', inbox: { nextStep: [], nextTurn: [] } };
  const controller = {
    list: async () => ({ items: [{ sessionId: session.id, origin: 'user' }] }),
    resolveAgent: async () => ({ agent }),
    prompt: async req => {
      assert.equal(req.content[0].text, instruction);
      const msg = { id: 'original', role: 'user', source: { kind: 'user', rpcId: req.requestId }, content: req.content };
      add('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [msg] });
      add('turn/start', { turn: 1 });
      add('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
      add('user/message', msg);
      const execute = (step, name, args, run) => {
        const callId = `tool-${step}`;
        add('step/start', { turn: 1, step });
        const callSeq = events.length;
        add('tool/call', { turn: 1, step, name, arguments: JSON.stringify(args), callId });
        const { meta, body } = run(args);
        const content = [{ type: 'text', text: `<path>${path}</path>\n<type>file</type>\n<content>\n${body}\n</content>` }];
        add('tool/result', { turn: 1, step, meta, message: { content, role: 'tool', toolCallId: callId,
          source: { kind: 'tool', callId }, isError: false } }, { sourceEventSeqs: [callSeq], surfaceOp: 'append' });
        add('step/end', { turn: 1, step });
      };
      execute(1, 'write', { file_path: 'notice.txt', content: '春季回访' }, args => {
        writeFileSync(path, args.content, { flag: 'wx' });
        return { meta: { path, operation: 'create', diffs: [] }, body: 'Created file' };
      });
      execute(2, 'read', { file_path: 'notice.txt' }, () => {
        const line = readFileSync(path, 'utf8');
        return { meta: { path, offset: 1, totalLines: 1, lines: [{ number: 1, text: line }] }, body: `1: ${line}\n\n(End of file - total 1 lines)` };
      });
      add('turn/end', { turn: 1, reason: { kind: 'completed' } });
      return { accepted: true };
    },
  };
  const sessions = { get: () => session, flush: async () => true };
  const registry = taskRegistry([taskWorkspace('ws', ['s1'], root)]);
  const services = { agents: { get: () => agent }, sessions, workspaceRegistry: registry,
    timeline: { available: () => true, stateOf: () => ({ view: { trees: [], activeTreeId: null, error: null }, calls: [] }) },
    sessionQuery: { async observeSession() { return { source: 'live', header: session.header, cursor: session.seq - 1,
      data: session.readonlyView(), [Symbol.dispose]() {} }; } } };
  const ctx = { sessionController: controller, get: name => services[name] ?? taskContext(sessions).get(name) };
  const bridge = new Bridge(ctx, { dataDir: root }, { timelineBindingVerifier: b => b.workspaceId === 'ws' });
  bridge.workspaces = new WorkspaceService(registry, {}, { host: ctx });
  bridge.sessions = new SessionService(controller, {});
  bridge.owner = { ready: true };
  bridge.pendingFreshness = { available: true };
  bridge.pending = { botSnapshot: () => ({ items: pending }) };
  t.after(() => { bridge.sessions.dispose(); bridge.observations?.close(); dir.remove(); });
  const request = async (identity, method, args) => {
    const { accountId, nodeId, botId, hostId, grantEpoch, threadId, spaceId, botGrantEpoch, switchRevision } = identity;
    const authEpoch = { account: 1, host: 1, membership: 1, node: 1 };
    const signed = { accountId, nodeId, botId, threadId, spaceId, hostId, grantEpoch, policyRevision: 9, leaseId: 'lease', authEpoch };
    const observe = taskHash([nodeId, accountId, botId, threadId, botGrantEpoch, hostId, grantEpoch, switchRevision]);
    const scope = { taskWrites: false, accountId, nodeId, hostId, grantEpoch, authorize() {}, workObserveClient: true, workDetailClient: true,
      trustedNow: () => time, observeScope: taskHash([authEpoch, observe]), timelineLeaseId: 'lease', timelineAuthEpoch: authEpoch,
      timelinePolicyRevision: 9, timelineScope: botDshTimelineConnectionScopeDigest(authEpoch, botDshTimelineScopeDigest(signed, sha256Hex), sha256Hex) };
    requests.push({ method, args });
    return (await bridge.handleBotDshRequest(scope, { t: 'req', id: `req_${requests.length}`, method, args })).value;
  };
  return { events, pending, requests, request, add, bridge };
}

test('签名手机批准普通原卡后，核实指定文本的创建和读回；缺件、未决和后续轮不沿用，查证不结账', async t => {
  const { phone } = await import('../../../apps/mobile/test/support/work-loop.mjs');
  const { waitFor } = await import('../../../apps/mobile/test/support/bot-task-harness.mjs');
  const { coord, decision } = await import('../../bot-runtime/test/p4-fixture.mjs');
  const f = await phone(t, false, undefined, false, undefined, ({ config }) => {
    config.privateChat = { ...config.privateChat, dispatchConfig: false };
  }), peer = await f.connect();
  const h = host(t, f.now), transport = f.dshDispatch.withHost;
  f.dshDispatch.withHost = (actor, target, revision, signal, run) => transport(actor, target, revision, signal, client => {
    const { accountId, nodeId, botId } = actor, { hostId, grantEpoch } = target, { threadId, botGrantEpoch } = actor.scope;
    const identity = { accountId, nodeId, botId, threadId, botGrantEpoch, hostId, grantEpoch,
      spaceId: f.dshDispatch.resolveTimelineSpaceId(actor), switchRevision: revision };
    return run({ ...client, workObserve: true, workDetail: true, request: (method, args) => ['coord/observe', 'session/send'].includes(method)
      ? h.request(identity, method, args) : client.request(method, args) });
  });
  f.model.plan = [['bot_dsh_dispatch', { action: 'send_to_session', sessionId: f.session.sessionId, hostId: f.hostId, instruction }]];
  const draft = f.store.privateDraftScope();
  f.drafts.edit(draft, text);
  assert.equal(await f.drafts.send(draft), undefined);
  await waitFor(() => !f.active().inFlightRequest && !f.active().streaming);
  assert.ok(f.calls.find(c => c.method === 'bot/turn/send').args.workContext);
  const [card] = await f.pending(peer);
  assert.ok(card, JSON.stringify([f.active().lastError, f.active().messages.at(-1)?.text, f.model.calls.map(c => c.tools), f.calls.map(c => c.method)]));
  assert.equal(card.preview.instruction, instruction);
  assert.equal(h.events.length, 0);
  assert.equal((await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, true))).state, 'claimed');
  const db = f.ledger.coord, view = { ...f.scope, spaceId: '', visible: () => true };
  const goal = db.list(view, { threadId: f.threadId }, f.now).goals[0];
  const row = () => db.items(view, goal.goalId)[0];
  await waitFor(() => row().observation?.kind === 'turn_end');
  const before = row();
  assert.ok(before.settlement);
  const lookup = async expected => {
    await f.send('那个任务做完了吗？');
    assert.equal(f.state().view.items[0].goal, expected, f.display());
    assert.equal(f.state().view.items[0].artifact, 'unverified');
    assert.deepEqual(row(), before);
    assert.deepEqual(await f.pending(peer), []);
  };
  await lookup('complete');
  h.pending.push({ sessionId: 's1', kind: 'question' });
  await lookup('unverified');
  h.pending.pop();
  h.events[10].data.meta.lines[0].text = '旧版';
  await lookup('unverified');
  h.events[10].data.meta.lines[0].text = '春季回访';
  h.add('turn/start', { turn: 2 });
  await lookup('unverified');
  assert.equal(h.requests.filter(r => r.method === 'session/send').length, 1);
  assert.ok(h.requests.every(r => r.args.requestId === before.requestId));
  assert.equal(h.requests.filter(r => r.args.work?.detail).length, 4);
});

test('普通原号仅在确认详细协商、两次原生工具回执无冲突时返回无正文核验', async t => {
  const h = host(t, Date.now());
  const work = { botId: 'bot', spaceId: 'space', threadId: 'thread', botGrantEpoch: 3, switchRevision: 2, workspaceId: 'ws' };
  const identity = { ...work, accountId: 'owner', nodeId: 'node', hostId: 'host', grantEpoch: 8 };
  const args = { sessionId: 's1', requestId: 'bot_' + '1'.repeat(32) };
  await h.request(identity, 'session/send', { ...args, mode: 'queue', content: [{ type: 'text', text: instruction }] });
  const read = (detail = true) => h.request(identity, 'coord/observe', { ...args, work: { ...work, ...(detail && { detail }) } });
  const baseline = await read(false);
  assert.equal(baseline.records[0].settlement, undefined);
  const detailed = await read();
  assert.equal(parseDshWorkObserveReply(detailed), null);
  assert.equal(parseDshWorkObserveReply(detailed, true).records[0].settlement.kind, 'text-created-and-checked');
  assert.doesNotMatch(JSON.stringify(detailed), /春季回访|notice|tool-1|settlement-/);
  const saved = structuredClone(h.events);
  for (const change of [e => { e[5].data.arguments = '{}'; }, e => { e[5].data.name = 'edit'; },
    e => { e[6].data.meta.operation = 'update'; }, e => { e[6].data.message.isError = true; }, e => { e[9].data.turn = 2; },
    e => { e[10].data.error = {}; }, e => { e[10].sourceEventSeqs = [5]; }, e => { e[10].data.meta.path += '.bak'; },
    e => { e[10].data.meta.totalLines = 2; }, e => { e[10].data.message.content[0].text = '任务完成'; },
    e => { e[10].type = 'assistant/message'; }, e => { e[11].type = 'goal/change'; }, e => { e[11].type = 'job/registered'; }]) {
    h.events.splice(0, h.events.length, ...structuredClone(saved));
    change(h.events);
    assert.deepEqual(await read(), baseline, String(change));
  }
});

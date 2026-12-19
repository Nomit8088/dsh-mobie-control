import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { test } from 'node:test';
import { BotError, parseBotCoordResult } from '@dsh-mobile/protocol';
import { executePendingAction } from '../lib/pending-action.js';
import { setup, toolOutputs } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const hostId = `h_${'a'.repeat(32)}`, workspaceId = 'Cetus', sessionId = 'session_one';
const requestId = `bot_${'a'.repeat(32)}`;
const text = '帮我把 Cetus 首页改好';
const send = { action: 'send_to_session', hostId, sessionId, instruction: '修改首页' };
const create = { action: 'create_and_send', hostId, workspaceId, instruction: '新建并修改首页' };
const dispatch = args => ['bot_dsh_dispatch', args];
const permissions = { dshDispatch: true };

async function fixture(t, { detach = true, aggregate = false, digest = true, selectCreate = false, coordStatus } = {}) {
  const state = { sends: [], tracks: [], epoch: 1, digest, sessions: [{ sessionId, workspaceId, title: '首页' }], reads: 0 };
  const session = { nodeId: 'bn_0123456789abcdef0123456789abcdef', accountId: IDS.accountId, botId: IDS.botId,
    context: { dshDispatch: true }, scope: { threadId: 'main', botGrantEpoch: 1, permissions, personalDefinitionRevision: 1 },
    authEpoch: { account: 1, node: 1, botGrant: 1, registration: 1 } };
  const service = {
    turnGrant: () => ({ revision: 1, hosts: [{ hostId, grantEpoch: state.epoch }] }),
    async read(_, args, signal, allowed) {
      state.reads++;
      assert.deepEqual([...allowed], [hostId]);
      if (args.action === 'list_hosts') return { hosts: [{ hostId, displayName: 'Office', online: true }] };
      if (args.action === 'list_workspaces') return { workspaces: [{ workspaceId, title: 'Cetus', directoryDigest: 'private' }] };
      if (args.action === 'list_sessions') return { sessions: state.sessions, hasMore: false };
      assert.fail(args.action);
    },
    async prepare(_, args) {
      return { host: { hostId, displayName: 'Office', grantEpoch: 1 }, switchRevision: 1,
        workspaceId, workspaceName: 'Cetus', sessionId: args.sessionId ?? null, sessionName: state.sessions.find(s => s.sessionId === args.sessionId)?.title ?? null,
        ...(state.digest && { targetDigest: 'b'.repeat(64) }) };
    },
    async execute(actor, args, target, signal, consume, allowed, onCreated, id) {
      assert.equal(actor.scope.threadId, state.thread);
      state.beforeConsume?.();
      consume();
      const receipt = { hostId, hostName: 'Office', workspaceName: 'Cetus', sessionId: target.sessionId ?? 'new' };
      if (!target.sessionId) onCreated(receipt);
      state.sends.push({ id, args });
      if (state.unknown) throw new BotError('dsh/result-unknown');
      return receipt;
    },
  };
  const api = await setup(t, { spaces: false, p2: { dynamic: true }, engineOptions: { dshDispatch: service, executionTargets: aggregate },
    scopeOptions: { permissions }, turnOptions: { dshSession: session, assertAccess() {}, coordStatus,
      ...(selectCreate && { routeChoice: async targets => ({ targetRef: targets.options().find(o => !o.sessionId).targetRef,
        selectionRef: 'selected', assertCurrent() {}, claim() {} }) }),
      trackDispatch: (...args) => state.tracks.push(args),
      ...(detach && { detachDispatch(action) {
        assert.equal(api.f.ledger.getTurnById(action.turnId).status, 'dispatched');
        assert.equal(api.engine.readTaskText(api.scope(action.threadId), action.sourceMessageId), action.text);
        state.action = JSON.parse(JSON.stringify(action));
        api.f.ledger.coord.detach({ ...session, threadId: action.threadId, spaceId: '' },
          { hostId, ...(action.target.sessionId && {sessionId:action.target.sessionId}), switchRevision: 1, grantEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 }, action,
          () => api.f.ledger.settleTurn(action.turnId, 'completed', action.settlement));
      } }),
    } });
  const topic = () => api.f.ledger.threads.createThread(IDS.botId, IDS.accountId, '测试').threadId;
  if (selectCreate) state.sessions.push({ workspaceId, sessionId: 'other', title: '其他' });
  if (aggregate) {
    const stream = api.model.doStream;
    api.model.doStream = async options => {
      const targetRef = toolOutputs(options.prompt).at(-1)?.candidates?.[0]?.targetRef;
      const request = selectCreate ? create : send;
      if (targetRef) api.model.steps = [[dispatch({ action: request.action, instruction: request.instruction, targetRef })]];
      return stream(options);
    };
  }
  return Object.assign(state, api, { topic, thread: topic(), session, service,
    execute: (action = state.action, actor = session, check = () => {}, created = () => {}) =>
      executePendingAction(action, actor, service, requestId, check, created) });
}

for (const aggregate of [false, true]) test(`T29/T30 release chat and recheck the original dispatch without a model, aggregate=${aggregate}`, async t => {
  const f = await fixture(t, { aggregate });
  const plan = aggregate ? [['bot_resolve_execution_target', { project: 'Cetus', intent: '修改首页' }]] : [dispatch(send)];
  const result = await f.turn(f.thread, text, { plan });
  assert.equal(result.terminal.status, 'completed', JSON.stringify(result.terminal.error));
  assert.equal(result.confirmations.length, 0);
  assert.equal(result.calls.length, aggregate ? 2 : 1);
  assert.deepEqual(f.sends, []);
  const a = f.action;
  assert.equal(a.text, text);
  assert.equal(a.settlement.usage.totalTokens, result.calls.length * 10);
  assert.deepEqual(f.f.ledger.listPendingConfirmations(a.botId, a.accountId), []);
  assert.equal(f.f.ledger.getActiveTurn(a.botId, a.accountId), null);
  assert.equal(f.engine.getActiveTurnSnapshot(a.botId, a.accountId), null);
  const db = new DatabaseSync(join(f.f.dir, 'mastra.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mastra_workflow_snapshot').get().n, 0);
    const messages = db.prepare('SELECT role, content FROM mastra_messages WHERE thread_id = ?').all(f.thread);
    assert.equal(messages.filter(m => m.role === 'user').length, 1);
    for (const m of messages) assert.doesNotMatch(m.content, /pendingToolApprovals|bot_dsh_dispatch/);
  } finally { db.close(); }
  const { confirmId, toolCallId, turnId, argsDigest, preview, expiresAt } = a;
  assert.ok(parseBotCoordResult('bot/dispatch/pending', { items: [{ confirmId, toolCallId, turnId, argsDigest, preview, expiresAt, revision: 1 }] }));
  await assert.rejects(f.engine.respondConfirmation({ scope: f.scope(f.thread), confirmId, toolCallId, turnId, argsDigest,
    decision: { approved: true } }), { code: 'confirm/not-found' });
  for (const topic of [f.thread, f.topic()]) {
    const chat = await f.turn(topic, '今天怎么样');
    assert.equal(chat.terminal.status, 'completed');
    assert.equal(chat.calls.length, 1);
  }
  const count = f.model.calls.length;
  await f.execute(a, { ...f.session, authEpoch: { ...f.session.authEpoch, registration: 2 }, deviceId: 'other' });
  assert.deepEqual(f.sends, [{ id: requestId, args: send }]);
  assert.equal(f.model.calls.length, count);
  assert.equal(f.engine.readTaskText(f.scope(f.thread), a.sourceMessageId), text);
  assert.deepEqual(f.tracks, []);
});

test('T14/T29 changed credentials, approval, target catalog or permission at consume prevent writes', async t => {
  const f = await fixture(t);
  await f.turn(f.thread, text, { plan: [dispatch(send)] });
  const a = f.action, reads = f.reads;
  await assert.rejects(f.execute(a, { ...f.session, accountId: 'other' }), { code: 'permission/denied' });
  await assert.rejects(f.execute({ ...a, expiresAt: Date.now() - 1 }), { code: 'confirm/expired' });
  await assert.rejects(f.execute({ ...a, argsDigest: 'f'.repeat(64) }), { code: 'confirm/mismatch' });
  await assert.rejects(f.execute({ ...a, request: { ...send, instruction: 'replacement' } }), { code: 'confirm/mismatch' });
  f.epoch++;
  await assert.rejects(f.execute(), { code: 'permission/denied' });
  assert.equal(f.reads, reads);
  f.epoch--;
  f.sessions.push({ sessionId: 'second', workspaceId, title: '新会话' });
  await assert.rejects(f.execute(), { code: 'dsh/target-changed' });
  f.sessions.pop();
  f.beforeConsume = () => f.epoch++;
  await assert.rejects(f.execute(), { code: 'permission/denied' });
  assert.deepEqual(f.sends, []);
});

test('T05 detached creation keeps coordinates before the only send despite lost response', async t => {
  const f = await fixture(t, { aggregate: true, selectCreate: true });
  await f.turn(f.thread, text, { plan: [['bot_resolve_execution_target', { project: 'Cetus', intent: '修改首页' }]] });
  f.unknown = true;
  const created = [];
  await assert.rejects(f.execute(f.action, f.session, undefined, receipt => {
    assert.equal(f.sends.length, 0);
    created.push(receipt.sessionId);
  }), { code: 'dsh/result-unknown' });
  assert.deepEqual(created, ['new']);
  assert.deepEqual(f.sends, [{ id: requestId, args: create }]);
});

for (const detach of [false, true]) test(`T05 synchronous fallback tracks the same request, detach=${detach}`, async t => {
  const f = await fixture(t, { detach, digest: !detach, aggregate: true, selectCreate: true });
  f.unknown = detach;
  const result = await f.turn(f.thread, text, { plan: [['bot_resolve_execution_target', { project: 'Cetus', intent: '修改首页' }]] });
  assert.equal(result.confirmations.length, 1);
  assert.equal(f.action, undefined);
  assert.equal(f.sends.length, 1);
  assert.match(f.sends[0].id, /^bot_[0-9a-f]{32}$/);
  assert.deepEqual(f.tracks.map(v => v[0]), ['sending', 'created', detach ? 'unknown' : 'accepted']);
  assert.ok(f.tracks.every(v => v[1] === f.sends[0].id));
});

test('T07 pure task questions use only the topic snapshot and persist both messages without token charges', async t => {
  const answer = '电脑已受理，任务结果待核实。';
  let snapshots = 0;
  const f = await fixture(t, { coordStatus: async () => { snapshots++; return answer; } });
  const questions = ['那个任务进度怎么样了？', '刚才那个任务怎么样了？', '请帮我查一下这项任务的状态', '任务完成了吗？'];
  for (const question of questions) {
    const r = await f.turn(f.thread, question, { plan: [dispatch(send)] });
    assert.equal(r.terminal.status, 'completed');
    assert.equal(r.terminal.text, answer);
    assert.equal(r.terminal.usage.totalTokens, 0);
    assert.equal(f.f.ledger.getTurnById(r.terminal.turnId).status, 'completed');
    assert.equal(f.engine.readTaskText(f.scope(f.thread), `user:${r.terminal.turnId}`), question);
    assert.deepEqual(r.events.map(e => e.type), ['started', 'terminal']);
  }
  assert.equal(snapshots, questions.length);
  assert.equal(f.model.calls.length, 0);
  assert.equal(f.reads, 0);
  assert.equal(f.sends.length, 0);
  assert.equal(f.f.ledger.getAccountDailyUsage(IDS.accountId).tokensUsed, 0);
  const history = await f.engine.listHistory(f.scope(f.thread));
  assert.deepEqual(history.items.map(m => [m.role, m.text]), questions.flatMap(q => [['user', q], ['assistant', answer]]));
  assert.deepEqual((await f.engine.listHistory(f.scope(f.topic()))).items, []);
});

test('T07 absent snapshots fall back, quoted, mixed and named requests bypass the status shortcut', async t => {
  let snapshots = 0;
  const f = await fixture(t, { coordStatus: async () => { snapshots++; } });
  for (const question of ['那个任务进度怎么样了？', '那个任务进度怎么样了？继续修改首页', '翻译“刚才那个任务怎么样了？”',
    '不要查任务进度', '定时任务进度怎么样了？', '请看看 GitLab 上的任务状态', '今天怎么样了？']) {
    const r = await f.turn(f.thread, question);
    assert.equal(r.calls.length, 1);
    assert.equal(r.terminal.status, 'completed');
  }
  assert.equal(snapshots, 1);
});

for (const detached of [false, true]) test(`T29 a newer detached dispatch blocks continuation of the older receipt, detached=${detached}`, async t => {
  const f = await fixture(t, { digest: false });
  const a = await f.turn(f.thread, text, { plan: [dispatch(send)] });
  assert.equal(a.terminal.dshDispatches[0].sessionId, sessionId);
  f.sessions.push({ sessionId: 'session_two', workspaceId, title: '设置' });
  if (detached) {
    f.digest = true;
    const b = await f.turn(f.thread, '帮我修复 Cetus 设置页面，使用会话「设置」',
      { plan: [dispatch({ ...send, sessionId: 'session_two', instruction: '修改设置' })] });
    assert.equal(f.f.ledger.coord.detached(b.terminal.turnId), true);
    assert.equal(f.action.request.sessionId, 'session_two');
    f.digest = false;
  } else {
    await f.turn(f.thread, '你好');
  }
  const follow = await f.turn(f.thread, '继续会话，修改首页', { plan: [dispatch(send)] });
  assert.equal(follow.confirmations.length, detached ? 0 : 1);
  assert.equal(f.sends.length, detached ? 1 : 2);
});

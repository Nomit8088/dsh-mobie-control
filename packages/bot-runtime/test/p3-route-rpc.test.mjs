import test from 'node:test';
import assert from 'node:assert/strict';
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH } from '@dsh-mobile/protocol';
import { createTaskServerFixture, appClientFor, connectWs } from './p456-transport-fixture.mjs';
import { MastraEngine } from '../lib/index.js';
import { RouteOptions } from '../lib/route-options.js';
import { scriptedModel, toolOutputs } from './p2-engine-fixture.mjs';

const cap = 'bot/v1/route-options';
test('T04 同名电脑和工作区显示可信尾号，仍无法区分时不提供选择', () => {
  const rows = ['aaa', 'bbb', 'bbb'].map((hostId, i) => ({ hostId, workspaceId: `work-${i}`,
    hostName: '同名', workspaceName: '同名', targetRef: `private-${i}` }));
  const build = () => new RouteOptions('topic', 'user:turn', { options: () => rows, expiresAt: Date.now() + 10000,
    assertCurrent() {} }, () => {}, new AbortController().signal);
  const page = build().list({});
  assert.notEqual(page.options[0].hostLabel, page.options[1].hostLabel);
  assert.notEqual(page.options[1].workspaceLabel, page.options[2].workspaceLabel);
  rows.push({ ...rows[1], targetRef: 'other' });
  assert.throws(build, { code: 'dsh/target-changed' });
});
async function connect(t, f, modern = true) {
  const client = connectWs(f.url);
  t.after(() => client.close());
  await client.waitOpen();
  const accepted = await client.handshake(appClientFor(f), [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, ...(modern ? [cap] : [])]);
  assert.equal(accepted.t, 'bot/accepted');
  assert.equal(accepted.context.routeOptions, modern ? true : undefined);
  assert.deepEqual(accepted.context.pendingConfirmations ?? [], []);
  return client;
}

test('T12 旧客户端不收候选标志，构造请求也不触发发现', async t => {
  const f = await createTaskServerFixture(t, { executionTargets: true });
  const client = await connect(t, f, false);
  const result = await client.rpc('bot/route/current', { threadId: f.threadId, sourceMessageId: 'user:missing' });
  assert.equal(result.error?.code, 'capability/unavailable');
});

test('T04/T05 当前委托只在原连接可选，重放和并发改选不重复消费', async t => {
  const f = await createTaskServerFixture(t, { executionTargets: true });
  const { threadId } = f;
  const client = await connect(t, f);
  const read = sourceMessageId => client.rpc('bot/route/current', { threadId, sourceMessageId });
  assert.deepEqual((await read('user:missing')).value, {});
  const gate = Promise.withResolvers();
  const selected = Promise.withResolvers();
  let reads = 0;
  const options = Array.from({length: 51}, (_, i) => ({ hostId: f.hostId, hostName: 'Mac', workspaceName: 'Cetus',
    workspaceId: 'ws', version: 'v1', targetRef: `private_${i}`, ...(i ? { sessionId: `session_${100000+i}`, sessionName: '修复' } : {}) }));
  f.engine.sendTurnStream = async function* (input) {
    yield { ...input, type: 'started', model: 'mock/a', startedAt: f.now };
    const choice = await input.routeChoice({ options: () => options, expiresAt: f.now + 60_000,
      assertCurrent: () => {}, verify: async ref => { reads++; return options.find(o => o.targetRef === ref); } }, input.signal, () => {});
    selected.resolve(choice);
    await gate.promise;
    yield { ...input, type: 'terminal', status: 'completed', finishedAt: f.now };
  };
  const sent = await client.rpc('bot/turn/send', { requestId: 'req_routes', text: '帮我修复 Cetus 首页代码', threadId });
  const notice = await client.waitForFrame(x => x.t === 'bot/tool/progress' && x.phase === 'progress');
  assert.equal(notice.toolName, 'bot_resolve_execution_target');
  const sourceMessageId = `user:${sent.value.turnId}`;
  const { intentId, revision } = (await read(sourceMessageId)).value;
  assert.equal(intentId, notice.toolCallId);
  assert.deepEqual((await read('user:other')).value, {});
  const list = args => client.rpc('bot/route/list', { threadId, intentId, ...args });
  const page = (await list()).value;
  assert.equal(page.options.length, 20);
  assert.equal(page.options[0].mode, 'new');
  assert.equal(page.options[1].mode, 'continue');
  assert.match(page.options[1].sessionLabel, /100001/);
  assert.doesNotMatch(JSON.stringify(page), /private_|session_|h_012345/);
  assert.equal((await list({ cursor: page.nextCursor })).value.options.length, 20);
  assert.equal((await list({ cursor: 'bogus' })).error.code, 'dsh/target-changed');
  assert.equal(reads, 0);
  const select = (i, expectedRevision, operationId) => client.rpc('bot/route/select', {
    threadId, intentId, expectedRevision, operationId, optionId: page.options[i].optionId });
  const [first, replay] = await Promise.all([select(1, revision, 'op_00000001'), select(1, revision, 'op_00000001')]);
  assert.equal(first.value.revision, revision + 1);
  assert.deepEqual(first.value, replay.value);
  const choice = await selected.promise;
  assert.equal(choice.targetRef, 'private_1');
  assert.equal(choice.selectionRef, first.value.selectionRef);
  choice.assertCurrent();
  assert.equal((await select(2, revision, 'op_00000001')).error.code, 'dsh/target-changed');
  assert.equal((await list({ cursor: page.nextCursor })).error.code, 'dsh/target-changed');
  const results = await Promise.all([select(2, revision + 1, 'op_00000002'), select(3, revision + 1, 'op_00000003')]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.throws(() => choice.claim(), { code: 'dsh/target-changed' });
  assert.equal(choice.changed.aborted, true);
  const replacement = choice.newest();
  assert.equal(replacement.selectionRef, results.find(r => r.ok).value.selectionRef);
  replacement.claim();
  assert.throws(() => replacement.claim(), { code: 'dsh/target-changed' });
  assert.deepEqual((await read(sourceMessageId)).value, {});
  gate.resolve();
  await client.waitForFrame(x => x.t === 'bot/turn/terminal');
  assert.deepEqual((await read(sourceMessageId)).value, {});
});

for (const scenario of ['改选', '拒绝', '撤权', '断线']) test(`T04/T14 签名回环和实际引擎 ${scenario}`, async t => {
  const f = await createTaskServerFixture(t, { executionTargets: true });
  const { threadId, hostId, ledger, dshDispatch, config } = f;
  const calls = [];
  const sessions = ['first', 'second'].map(sessionId => ({ sessionId, title: sessionId, workspaceId: 'ws', status: 'idle' }));
  dshDispatch.read = async (_, args) => {
    if (args.action === 'list_hosts') return { hosts: [{ hostId, online: true, displayName: 'Dev Mac' }] };
    if (args.action === 'list_workspaces') return { workspaces: [{ workspaceId: 'ws', title: 'Cetus' }] };
    assert.equal(args.action, 'list_sessions');
    return { sessions, hasMore: false };
  };
  dshDispatch.prepare = async (_, args) => ({ host: { hostId, displayName: 'Dev Mac', grantEpoch: 5 },
    switchRevision: 1, workspaceId: 'ws', workspaceName: 'Cetus', sessionId: args.sessionId, sessionName: args.sessionId });
  dshDispatch.execute = async (_, args, target, signal, consume) => {
    consume();
    calls.push(args.sessionId);
    return { hostId, hostName: 'Dev Mac', sessionId: args.sessionId, workspaceName: 'Cetus' };
  };
  const model = scriptedModel();
  model.plan = [['bot_resolve_execution_target', { intent: '修复首页', project: 'Cetus' }]];
  const stream = model.doStream;
  model.doStream = async options => {
    const last = toolOutputs(options.prompt).at(-1);
    const targetRef = last?.candidates?.[0]?.targetRef ?? /targetRef=([\w-]+)/.exec(JSON.stringify(last))?.[1];
    if (targetRef) model.steps = [[['bot_dsh_dispatch', { action: 'send_to_session', targetRef, instruction: '修复首页' }]]];
    return stream(options);
  };
  const engine = new MastraEngine({ config, ledger, dshDispatch, modelResolver: () => model });
  await engine.start();
  for (const method of ['sendTurnStream', 'respondConfirmation']) f.engine[method] = engine[method].bind(engine);
  const client = await connect(t, f);
  try {
    const result = await client.rpc('bot/turn/send', { threadId, requestId: 'req_choice', text: '帮我修复 Cetus 首页代码' });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    const { turnId } = result.value;
    const event = await client.waitForFrame(x => (x.t === 'bot/tool/progress' && x.phase === 'progress') || x.t === 'bot/turn/terminal');
    assert.equal(event.t, 'bot/tool/progress', JSON.stringify(event.error));
    const { intentId, revision } = (await client.rpc('bot/route/current', { threadId, sourceMessageId: `user:${turnId}` })).value;
    const { options } = (await client.rpc('bot/route/list', { threadId, intentId })).value;
    const choose = (i, expectedRevision) => client.rpc('bot/route/select', { threadId, intentId,
      expectedRevision, optionId: options[i].optionId, operationId: `op_choose_${i}` });
    const confirm = async () => (await client.waitForFrame(x => x.t === 'bot/confirm/request' || x.t === 'bot/turn/terminal')).confirmation;
    const decide = ({ confirmId, toolCallId, argsDigest }, approved) => client.rpc('bot/confirm/respond', {
      turnId, confirmId, toolCallId, argsDigest, decision: { approved } });
    const first = await choose(0, revision);
    assert.equal(first.ok, true);
    const old = await confirm();
    assert.equal(old.argsPreview.sessionId, 'first');
    assert.deepEqual(calls, []);
    if (scenario === '改选') {
      const observer = await connect(t, f, false);
      const replay = await observer.rpc('bot/turn/subscribe', { threadId, turnId, afterSeq: 0 });
      assert.equal(replay.ok, true, JSON.stringify(replay.error));
      assert.deepEqual(replay.value.pendingConfirmations ?? [], []);
      assert.equal((await observer.rpc('bot/confirm/respond', { turnId, confirmId: old.confirmId, toolCallId: old.toolCallId,
        argsDigest: old.argsDigest, decision: { approved: true } })).error.code, 'permission/denied');
      assert.equal((await choose(1, first.value.revision)).ok, true);
      const fresh = await confirm();
      assert.notEqual(fresh.argsDigest, old.argsDigest);
      assert.equal(fresh.argsPreview.sessionId, 'second');
      assert.equal((await decide(old, true)).ok, false);
      assert.deepEqual(calls, []);
      assert.equal((await decide(fresh, true)).ok, true);
      assert.equal((await decide(fresh, true)).ok, false);
    } else if (scenario === '撤权') {
      f.toggleOff();
      engine.enforceSpaceGrants();
      assert.equal((await decide(old, true)).ok, false);
    } else if (scenario === '断线') {
      client.close();
      const next = await connect(t, f);
      assert.deepEqual((await next.rpc('bot/route/current', { threadId, sourceMessageId: `user:${turnId}` })).value, {});
      assert.equal((await next.rpc('bot/route/list', { threadId, intentId })).ok, false);
      assert.equal((await next.rpc('bot/confirm/respond', { turnId, confirmId: old.confirmId, toolCallId: old.toolCallId,
        argsDigest: old.argsDigest, decision: { approved: true } })).ok, false);
    } else assert.equal((await decide(old, false)).ok, true);
    if (scenario !== '断线') await client.waitForFrame(x => x.t === 'bot/turn/terminal');
    assert.deepEqual(calls, scenario === '改选' ? ['second'] : []);
  } finally {
    client.close();
    await engine.stop();
  }
});

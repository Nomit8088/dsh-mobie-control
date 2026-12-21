import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BotError } from '@dsh-mobile/protocol';
import { IDS } from './p7-fixture.mjs';
import { setup, toolOutputs } from './p2-engine-fixture.mjs';

const hostId = `h_${'a'.repeat(32)}`;
const workspaceId = 'Cetus', sessionId = 'synthetic';
const nodeId = 'bn_0123456789abcdef0123456789abcdef';
const resolver = 'bot_resolve_execution_target';
const text = '帮我把 Cetus 首页改好';
const resolve = [resolver, { project: 'Cetus', intent: '修改首页' }];

async function fixture(t, { personal = false, enabled = true, dynamic = true, connected = true, routeChoice } = {}) {
  const state = { writes: [], reads: [], sessions: [{ workspaceId, sessionId, title: '首页', status: 'idle' }] };
  const service = {
    turnGrant: () => connected ? { revision: 1, hosts: [{ hostId, grantEpoch: 1 }] } : undefined,
    personalEpoch: () => 'epoch',
    async read(_, args, signal, hosts) {
      state.reads.push(args.action);
      if (args.action === 'list_hosts') return { hosts: [{ hostId, online: hosts.has(hostId), displayName: 'Office' }] };
      if (args.action === 'list_workspaces') return { workspaces: [{ workspaceId, title: 'Cetus' }] };
      if (args.action === 'list_sessions') return { sessions: structuredClone(state.sessions), hasMore: false };
      if (args.action === 'get_session_summary') return { session: state.sessions.find(s => s.sessionId === args.sessionId), excerpts: state.excerpts ?? [] };
      throw new Error('unexpected read');
    },
    async personal(_, id, args) {
      if (args.action === 'discover') return { personal: true };
      state.writes.push(args);
      return { workspaceId, sessionId };
    },
    async prepare(_, args) {
      return { host: { hostId, grantEpoch: 1, displayName: 'Office' }, switchRevision: 1,
        workspaceId, workspaceName: 'Cetus', sessionId: args.sessionId ?? null,
        sessionName: state.sessions.find(s => s.sessionId === args.sessionId)?.title ?? null };
    },
    async execute(_, args, target, signal, consume, allowed, onCreated) {
      consume();
      state.writes.push(args);
      if (args.action === 'create_and_send') onCreated({ hostId, hostName: 'Office', workspaceName: 'Cetus', sessionId: 'created' });
      if (state.unknown) throw new BotError('dsh/result-unknown');
      return { hostId, hostName: 'Office', workspaceName: 'Cetus', sessionId: target.sessionId };
    },
  };
  const dshSession = { accountId: IDS.accountId, botId: IDS.botId, nodeId, context: { dshDispatch: true, personal }, scope: { personalDefinitionRevision: 1 } };
  const { f, model, turn, scope } = await setup(t, { spaces: false, p2: { dynamic }, engineOptions: { executionTargets: enabled, dshDispatch: service },
    scopeOptions: { permissions: { dshDispatch: true } }, turnOptions: { dshSession, assertAccess() {}, routeChoice } });
  f.ledger.personal.request = async (_, args) => {
    state.writes.push(args);
    return { paused: false, items: [{ id: args.id, state: 'queued' }] };
  };
  const thread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, '测试').threadId;
  const stream = model.doStream;
  model.doStream = async options => {
    const output = toolOutputs(options.prompt).at(-1);
    if (output?.candidates && state.next) {
      state.result = output;
      model.steps = [[state.next(output.candidates[0]?.targetRef)]];
      state.next = undefined;
    } else if (output && state.afterChange) {
      model.steps = [[state.afterChange(JSON.stringify(output))]];
      state.afterChange = undefined;
    }
    return stream(options);
  };
  return Object.assign(state, { scope: scope(thread), run: (message, options) => turn(thread, message, options) });
}

for (const dynamic of [true, false]) test(`T06 指定通道和停止对象不被其他路径替代 dynamic=${dynamic}`, async t => {
  const f = await fixture(t, { personal: true, dynamic });
  const tools = async text => (await f.run(text)).calls[0].tools.filter(id => id.startsWith('bot_dsh_') || id === resolver);
  for (const path of ['走受管任务', '用受管通道', '走普通派发或个人队列']) {
    assert.deepEqual(await tools(`帮我修复 Cetus 首页，${path}`), []);
  }
  assert.deepEqual(await tools('帮我修复 Cetus 首页，用普通调度'), ['bot_dsh_dispatch', resolver]);
  const other = await fixture(t, { dynamic });
  assert.ok(!(await other.run('帮我修复 Cetus 首页，用个人队列')).calls[0].tools.includes('bot_dsh_dispatch'));
  const result = await f.run('请停止会话「支付」', { plan: [['bot_dsh_stop', { action: 'stop', hostId, sessionId }]] });
  assert.deepEqual(result.confirmations, []);
  assert.deepEqual(f.writes, []);
});

for (const dynamic of [true, false]) test(`T13/20/25 只对有效委托和明确核查挂载聚合 dynamic=${dynamic}`, async t => {
  const f = await fixture(t, { dynamic });
  for (const message of [text, '核查 Cetus 项目在哪台电脑', '按刚才确认的方案开发吧']) {
    assert.ok((await f.run(message)).calls[0].tools.includes(resolver), message);
  }
  for (const message of ['有几个工作区', '今天好累', '帮我修复首页代码，先征得我的同意', '请解释这句话：“帮我修复首页代码”']) {
    assert.ok(!(await f.run(message)).calls[0].tools.includes(resolver), message);
  }
  assert.deepEqual(f.reads, []);
  const offline = await fixture(t, { dynamic, connected: false });
  assert.ok(!(await offline.run(text, { plan: [resolve] })).calls[0].tools.includes(resolver));
  assert.deepEqual(offline.reads, []);
});

test('T09 已有任务名称含命令动词，进度问句不产生本人队列写入', async t => {
  const f = await fixture(t, { personal: true });
  for (const suffix of ['做到哪一步了', '进展怎样了', '做得咋样了', '做好了没', '修好了没', '搞定了没', '完成了没有呀', '，完成了没']) {
    const question = '修复 Cetus 首页的任务' + suffix;
    f.next = targetRef => ['bot_dsh_personal', { action: 'route', targetRef }];
    const result = await f.run(question, { plan: [resolve] });
    assert.equal(result.confirmations.length, 0);
    assert.deepEqual(f.writes, [], question);
    assert.ok(result.calls.every(call => !call.tools.includes(resolver) && !call.tools.includes('bot_dsh_personal')));
  }
});

for (const personal of [true, false]) test(`T04/06 聚合引用回原路 personal=${personal}`, async t => {
  const f = await fixture(t, { personal });
  f.next = targetRef => personal ? ['bot_dsh_personal', { action: 'route', targetRef }]
    : ['bot_dsh_dispatch', { action: 'send_to_session', targetRef, instruction: '修改首页' }];
  const result = await f.run(text, { plan: [resolve], onApproval: () => assert.deepEqual(f.writes, []) });
  assert.equal(result.calls.length, 3);
  assert.equal(f.result.requiresClarification, false);
  assert.equal(result.confirmations.length, personal ? 0 : 1);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].sessionId, sessionId);
  assert.equal(f.writes[0].action, personal ? 'enqueue' : 'send_to_session');
  if (personal) assert.equal(f.writes[0].text, text);
  assert.equal(result.terminal.dshDispatches[0].sessionId, sessionId);
});

for (const personal of [true, false]) for (const decision of ['confirm', 'changed', 'rename']) {
  test(`T04/14 本人明选不替代原确认 personal=${personal} ${decision}`, async t => {
    const change = new AbortController();
    let claims = 0;
    const f = await fixture(t, { personal, routeChoice: async (targets, signal, checkTurn) => {
      checkTurn();
      signal.throwIfAborted();
      const target = targets.options().find(o => o.sessionId === sessionId);
      return { targetRef: target.targetRef, selectionRef: 'selection', changed: change.signal,
        assertCurrent: () => change.signal.throwIfAborted(), claim: () => { change.signal.throwIfAborted(); claims++; } };
    } });
    f.sessions.push({ workspaceId, sessionId: 'other', title: '其他', status: 'idle' });
    f.next = targetRef => personal ? ['bot_dsh_personal', { action: 'route', targetRef }]
      : ['bot_dsh_dispatch', { action: 'send_to_session', targetRef, instruction: '修改首页' }];
    const result = await f.run(text, { plan: [resolve], onApproval: ({ confirmation }) => {
      assert.deepEqual(f.writes, []);
      assert.equal(confirmation.argsPreview.hostId, hostId);
      assert.equal(confirmation.argsPreview.sessionId, sessionId);
      assert.equal(confirmation.argsPreview.instruction, personal ? text : '修改首页');
      if (decision === 'rename') f.sessions[0].title = '已变更';
      if (decision === 'changed') { change.abort(); return true; }
    } });
    assert.equal(result.confirmations.length, 1);
    assert.equal(f.result.candidates.length, 1);
    assert.equal(claims, decision === 'confirm' ? 1 : 0);
    assert.equal(f.writes.length, claims);
    if (claims) assert.equal(f.writes[0].action, personal ? 'enqueue' : 'send_to_session');
    if (decision === 'changed') {
      assert.ok(result.events.some(e => e.type === 'confirm_closed' && e.reason === 'cancelled'));
      assert.equal(result.terminal.error.code, 'dsh/target-changed');
    }
  });
}

test('T04/05 逐步路径经确认卡审批且未知结果不再次审批或重投', async t => {
  const f = await fixture(t, { enabled: false });
  const write = ['bot_dsh_dispatch', { action: 'send_to_session', hostId, sessionId, instruction: '修改首页' }];
  f.sessions.push({ ...f.sessions[0], sessionId: 'other' });
  const denied = await f.run(text, {
    plan: [write],
    async onApproval({ confirmation }, engine) {
      const { turnId, confirmId, toolCallId, argsDigest } = confirmation;
      await engine.respondConfirmation({ scope: f.scope, turnId, confirmId, toolCallId, argsDigest, decision: { approved: false } });
      return true;
    },
  });
  assert.ok(!denied.calls[0].tools.includes(resolver));
  assert.equal(denied.confirmations.length, 1);
  assert.deepEqual(f.writes, []);
  f.sessions.pop();
  f.unknown = true;
  const result = await f.run(text, { steps: [[write], [write]] });
  assert.equal(result.confirmations.length, 1);
  assert.equal(f.writes.length, 1);
});

for (const personal of [false, true]) test(`T14 改选废止旧确认，模型必须重新提出新目标 personal=${personal}`, async t => {
  const change = new AbortController();
  let newRef;
  const f = await fixture(t, { personal, routeChoice: async targets => {
    const first = targets.options().find(o => o.sessionId === sessionId);
    newRef = targets.options().find(o => o.sessionId === 'other').targetRef;
    return { targetRef: first.targetRef, selectionRef: 'old', changed: change.signal,
      assertCurrent: () => change.signal.throwIfAborted(), claim: () => assert.fail('旧审批不可用'),
      newest: () => ({ targetRef: newRef, selectionRef: 'new', assertCurrent() {}, claim() {} }) };
  } });
  f.sessions.push({ workspaceId, sessionId: 'other', title: '其他', status: 'idle' });
  const write = targetRef => personal ? ['bot_dsh_personal', { action: 'route', targetRef }]
    : ['bot_dsh_dispatch', { action: 'send_to_session', targetRef, instruction: '修改首页' }];
  f.next = write;
  f.afterChange = output => {
    assert.ok(output.includes(newRef), output);
    return write(newRef);
  };
  const result = await f.run(text, { plan: [resolve], onApproval: ({ confirmation }) => {
    assert.deepEqual(f.writes, []);
    if (confirmation.argsPreview.sessionId === sessionId) { change.abort(); return true; }
  } });
  assert.deepEqual(result.confirmations.map(c => c.argsPreview.sessionId), [sessionId, 'other']);
  assert.notEqual(result.confirmations[0].argsDigest, result.confirmations[1].argsDigest);
  assert.deepEqual(f.writes.map(w => w.sessionId), ['other']);
});

test('T04/05 明选新建使用原确认，创建后结果不明只留原机回执', async t => {
  const f = await fixture(t, { routeChoice: async targets => ({
    targetRef: targets.options().find(o => !o.sessionId).targetRef, selectionRef: 'new', assertCurrent() {}, claim() {},
  }) });
  f.sessions.push({ workspaceId, sessionId: 'other', title: '其他', status: 'idle' });
  f.unknown = true;
  f.next = targetRef => ['bot_dsh_dispatch', { action: 'create_and_send', targetRef, instruction: '修改首页' }];
  const result = await f.run(text, { plan: [resolve] });
  assert.equal(result.confirmations.length, 1);
  assert.equal(result.confirmations[0].argsPreview.action, 'create_and_send');
  assert.deepEqual(f.writes, [{ action: 'create_and_send', hostId, workspaceId, instruction: '修改首页' }]);
  assert.deepEqual(result.terminal.dshDispatches, [{ hostId, hostName: 'Office', workspaceName: 'Cetus', sessionId: 'created' }]);
});

test('T28 只续接当前话题已关联且仍有材料的会话', async t => {
  const f = await fixture(t, { personal: true });
  const write = targetRef => ['bot_dsh_personal', { action: 'route', targetRef }];
  f.next = write;
  await f.run(text, { plan: [resolve] });
  const follow = '按刚才确认的方案开发吧';
  f.next = write;
  await f.run(follow, { plan: [resolve] });
  assert.deepEqual(f.result.candidates, []);
  assert.equal(f.writes.length, 1);
  f.excerpts = [{ role: 'user', text: '已确认方案：优化首页导航与空白页面' }];
  f.next = write;
  await f.run(follow, { plan: [resolve] });
  assert.equal(f.result.requiresClarification, false);
  assert.deepEqual(f.writes.map(w => [w.sessionId, w.text]), [[sessionId, text], [sessionId, follow]]);
});

for (const personal of [false, true]) test(`T14 拒绝后不重投，引用和裸参均不能越过当轮限制 personal=${personal}`, async t => {
  const f = await fixture(t, { personal, routeChoice: async targets => ({
    targetRef: targets.options()[0].targetRef, selectionRef: 'one', assertCurrent() {}, claim: () => assert.fail(),
    newest: () => assert.fail('拒绝不能触发改选'),
  }) });
  f.sessions.push({ workspaceId, sessionId: 'other', title: '其他', status: 'idle' });
  const write = targetRef => personal ? ['bot_dsh_personal', { action: 'route', targetRef }]
    : ['bot_dsh_dispatch', { action: 'send_to_session', targetRef, instruction: '修改首页' }];
  f.next = write;
  f.afterChange = () => write(f.result.candidates[0].targetRef);
  const declined = await f.run(text, { plan: [resolve], onApproval: async ({ confirmation }, engine) => {
    const { confirmId, turnId, toolCallId, argsDigest } = confirmation;
    await engine.respondConfirmation({ scope: f.scope, confirmId, turnId, toolCallId, argsDigest, decision: { approved: false } });
    return true;
  } });
  assert.equal(declined.confirmations.length, 1);
  const stale = await f.run(text, { plan: [write(f.result.candidates[0].targetRef)] });
  assert.equal(stale.confirmations.length, 0);
  const raw = personal ? ['bot_dsh_personal', { action: 'route', hostId, workspaceId, sessionId, choice: 'explicit_session' }]
    : ['bot_dsh_dispatch', { action: 'send_to_session', hostId, sessionId, instruction: '修改首页' }];
  const forged = await f.run(text, { plan: [raw] });
  assert.equal(forged.confirmations.length, 0);
  assert.deepEqual(f.writes, []);
});

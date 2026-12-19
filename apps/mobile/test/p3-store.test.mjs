import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_THREADS, BOT_CAP_PERSONAL, BOT_CAP_ROUTE_OPTIONS, encodeBotFrame } from '@dsh-mobile/protocol';
import { BOT_CLIENT_CAPS } from '../src/transport/bot-connection.ts';
import { isBotDshTool } from '../src/store/bot-dsh-view.ts';
import { createTaskHarness, HOST_1, waitFor } from './support/bot-task-harness.mjs';

const toolName = 'bot_resolve_execution_target';
const turnId = 'turn_choice';
const intentId = 'intent_abc';
const text = '请开发甲项目';
const first = { optionId: 'opt_a', mode: 'new', hostLabel: '甲', workspaceLabel: '项目', available: true };
const second = { ...first, optionId: 'opt_b', mode: 'continue', sessionLabel: '开发 · 0771' };

async function open(t, { modern = true, override, expiresAt = Date.now() + 60_000 } = {}) {
  const h = await createTaskHarness(t, {
    caps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_ROUTE_OPTIONS],
    markers: { dshDispatch: true, personal: true, ...(modern && { routeOptions: true }) },
  });
  const { store } = h;
  await store.openBot(h.nodeId, h.botId);
  const active = () => store.getSnapshot().active;
  assert.equal(active().connectionState, 'connected');
  const choice = () => active().routeChoice;
  const routes = () => h.rpcCalls.filter(call => call.method.startsWith('bot/route/'));
  const push = frame => [...h.activeSockets][0].send(encodeBotFrame({ turnId, threadId: active().activeThreadId ?? 'thr_main', ...frame }));
  const progress = (seq = 2) => push({ t: 'bot/tool/progress', toolName, phase: 'progress', toolCallId: intentId, seq, at: Date.now() });
  let revision = 1;
  h.setHandler((frame, reply, fail) => {
    if (override?.(frame, reply, fail)) return true;
    switch (frame.method) {
      case 'bot/turn/send':
        reply({ turnId, status: 'started' });
        push({ t: 'bot/turn/started', seq: 1, model: 'deepseek-chat', startedAt: Date.now(), requestId: frame.args.requestId });
        break;
      case 'bot/route/current': reply({ intentId, revision, expiresAt }); break;
      case 'bot/route/list': reply({ revision, expiresAt, complete: true, ...(frame.args.cursor ? { options: [second] }
        : { options: [first, { ...first, optionId: 'opt_offline', available: false }], nextCursor: 'cursor_next' }) }); break;
      case 'bot/route/select':
        expiresAt += 1_000;
        reply({ intentId, revision: ++revision, selectionRef: 'selected_a', expiresAt });
        break;
      case 'bot/dsh/connection': reply({ botEnabled: frame.args.botEnabled ?? true,
        hosts: [{ hostId: HOST_1, displayName: '甲', displayAlias: null, online: true }] }); break;
      case 'bot/confirm/respond': reply({}); break;
      default: return false;
    }
    return true;
  });
  const start = async () => {
    assert.equal((await store.sendMessage(text)).ok, true);
    await waitFor(() => active().streaming?.turnId === turnId);
    assert.deepEqual(routes(), []);
    progress();
    await waitFor(() => active().streaming?.lastSeq === 2);
  };
  return { ...h, active, choice, routes, push, progress, start };
}

test('P3 协商选择能力并将解析进度纳入 DSH 权限过滤', () => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_ROUTE_OPTIONS));
  assert.ok(isBotDshTool(toolName));
});

test('旧节点仅回显能力时原聊天继续，零候选请求', async t => {
  const h = await open(t, { modern: false });
  await h.start();
  await h.store.refreshThreads();
  assert.deepEqual(h.routes(), []);
  assert.ok(!h.choice());
});

test('活动委托使用当前话题真实原文 ID，分页与改选绑定修订，双击只选一次', async t => {
  const h = await open(t);
  await h.store.selectThread('thr_second');
  await h.start();
  await waitFor(() => h.choice()?.nextCursor);
  const initial = h.choice();
  assert.equal(initial.text, text);
  h.progress();
  await h.store.loadMoreRoutes(initial);
  assert.deepEqual(h.routes(), [
    { method: 'bot/route/current', args: { threadId: 'thr_second', sourceMessageId: `user:${turnId}` } },
    { method: 'bot/route/list', args: { threadId: 'thr_second', intentId } },
    { method: 'bot/route/list', args: { threadId: 'thr_second', intentId, cursor: 'cursor_next' } },
  ]);
  const page = h.choice();
  assert.equal(page.options.length, 3);
  await h.store.selectRoute(page, 'opt_offline');
  await h.store.selectRoute(initial, first.optionId);
  assert.equal(h.routes().length, 3);
  await Promise.all([h.store.selectRoute(page, first.optionId), h.store.selectRoute(page, second.optionId)]);
  assert.equal(h.choice().selectedOptionId, first.optionId);
  assert.equal(h.routes().length, 4);
  await h.store.selectRoute(h.choice(), second.optionId);
  assert.equal(h.routes().length, 4);
  h.push({ t: 'bot/confirm/request', seq: 3, confirmation: {
    confirmId: 'confirm_a', toolName: 'bot_dsh_dispatch', toolCallId: 'call_a', turnId, title: '确认', summary: '甲', argsDigest: 'a'.repeat(64),
    argsPreview: { action: 'create_and_send', hostId: HOST_1, hostName: '甲', workspaceName: '项目', instruction: text },
    createdAt: Date.now(), expiresAt: Date.now() + 60_000,
  } });
  await waitFor(() => h.active().pendingConfirmations.length === 1);
  assert.equal(h.choice().canReselect, false);
  await h.store.dshConnection(h.active().context, { action: 'list' });
  await waitFor(() => h.choice().canReselect);
  await h.store.selectRoute(h.choice(), second.optionId);
  const writes = h.routes().slice(3).map(call => call.args);
  assert.deepEqual(writes.map(({ operationId, ...args }) => args), [first, second].map(({ optionId }, i) =>
    ({ threadId: 'thr_second', intentId, optionId, expectedRevision: i + 1 })));
  assert.ok(writes[0].operationId && writes[0].operationId !== writes[1].operationId);
  assert.equal(h.rpcCalls.filter(call => /send|respond|personal/u.test(call.method)).length, 1);
  assert.equal(h.choice().selectedOptionId, second.optionId);
});

test('空意图与过期意图不触发 list，未确认的回合不展示候选', async t => {
  for (const current of [{}, { intentId, revision: 1, expiresAt: Date.now() - 1 },
    { intentId: 'other', revision: 1, expiresAt: Date.now() + 60_000 }]) {
    const h = await open(t, { override: (frame, reply) => {
      if (frame.method !== 'bot/route/current') return false;
      reply(current);
      return true;
    } });
    await h.start();
    await h.store.refreshThreads();
    assert.deepEqual(h.routes().map(x => x.method), ['bot/route/current']);
    assert.ok(!h.choice());
  }
});

test('列表迟到时不跨前后台、话题、账号、连接代次或终帧回写', async t => {
  for (const retire of [h => h.store.setForeground(false), h => h.store.selectThread('thr_second'),
    h => { h.replaceLogin(); h.store.syncSession(); }, h => h.bumpGeneration(),
    h => h.push({ t: 'bot/turn/terminal', requestId: h.active().streaming.requestId, seq: 3, status: 'cancelled', finishedAt: Date.now() })]) {
    let late;
    const expiresAt = Date.now() + 60_000;
    const h = await open(t, { expiresAt, override: (frame, reply) => {
      if (frame.method !== 'bot/route/list') return false;
      late = () => reply({ revision: 1, expiresAt, complete: true, options: [first] });
      return true;
    } });
    await h.start();
    await waitFor(() => late);
    await retire(h);
    late();
    await h.store.refreshThreads();
    assert.ok(!h.active()?.routeChoice);
    assert.equal(h.routes().length, 2);
  }
});

test('选择遇拒绝、变更或未知清空预览，旧按钮不能重投或触发其他写入', async t => {
  for (const code of ['permission/denied', 'dsh/target-changed', 'dsh/result-unknown', 'capability/unavailable']) {
    const h = await open(t, { override: (frame, _, fail) => {
      if (frame.method !== 'bot/route/select') return false;
      fail(code, '不展示 RPC 原始详情');
      return true;
    } });
    await h.start();
    await waitFor(h.choice);
    const choice = h.choice();
    await h.store.selectRoute(choice, first.optionId);
    assert.ok(!h.choice());
    assert.doesNotMatch(h.active().lastError ?? '', /RPC 原始详情/u);
    await h.store.selectRoute(choice, first.optionId);
    h.store.setForeground(false);
    h.store.setForeground(true);
    await h.store.refreshThreads();
    assert.ok(!h.choice());
    assert.equal(h.routes().filter(call => call.method === 'bot/route/select').length, 1);
    assert.equal(h.rpcCalls.filter(call => /send|respond|personal/u.test(call.method)).length, 1);
  }
});

test('断线与过期丢弃候选，离线缓存无短期引用', async t => {
  for (const disconnect of [true, false]) {
    const h = await open(t, { expiresAt: Date.now() + (disconnect ? 60_000 : 500) });
    await h.start();
    await waitFor(h.choice);
    const choice = h.choice();
    if (disconnect) h.dropSockets();
    await waitFor(() => !h.choice());
    await h.store.selectRoute(choice, first.optionId);
    assert.equal(h.routes().length, 2);
    await h.cache.flush();
    assert.doesNotMatch(JSON.stringify([...h.storage.map.values()]), /intent_abc|opt_a|cursor_next/u);
  }
});

test('普通和个人原审批须单独确认，改选作废旧卡及迟到卡，只许拒绝', async t => {
  for (const toolName of ['bot_dsh_dispatch', 'bot_dsh_personal']) {
    const h = await open(t);
    await h.start();
    await waitFor(h.choice);
    await h.store.dshConnection(h.active().context, { action: 'list' });
    await h.store.selectRoute(h.choice(), first.optionId);
    assert.equal(h.routes().at(-1).method, 'bot/route/list');
    assert.equal(h.routes().at(-1).args.cursor, undefined);
    await h.store.loadMoreRoutes(h.choice());
    const card = seq => h.push({ t: 'bot/confirm/request', seq, confirmation: {
      confirmId: `confirm_${seq}`, toolName, toolCallId: 'call_1', turnId, title: '确认', summary: '甲', argsDigest: 'a'.repeat(64),
      argsPreview: { action: toolName === 'bot_dsh_personal' ? 'enqueue' : 'create_and_send', hostId: HOST_1,
        hostName: '甲', workspaceName: '项目', instruction: text }, createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    } });
    card(3);
    await waitFor(() => h.active().pendingConfirmations.length === 1);
    assert.ok(!h.active().pendingConfirmations[0].routeChanged);
    await h.store.selectRoute(h.choice(), second.optionId);
    card(4);
    await waitFor(() => h.active().pendingConfirmations.length === 2);
    assert.ok(h.active().pendingConfirmations.every(entry => entry.routeChanged));
    assert.equal(await h.store.respondConfirmation('confirm_3', { approved: true }), false);
    assert.equal(await h.store.respondConfirmation('confirm_4', { approved: true }), false);
    assert.equal(await h.store.respondConfirmation('confirm_3', { approved: false }), true);
    assert.deepEqual(h.rpcCalls.filter(call => call.method === 'bot/confirm/respond').map(call => call.args.decision), [{ approved: false }]);
  }
});

test('目录不全禁选，关闭授权清除候选且拒绝旧按钮', async t => {
  const expiresAt = Date.now() + 60_000;
  const h = await open(t, { expiresAt, override: (frame, reply) => {
    if (frame.method !== 'bot/route/list') return false;
    reply({ revision: 1, expiresAt, complete: false, options: [first] });
    return true;
  } });
  await h.start();
  await waitFor(h.choice);
  const stale = h.choice();
  await h.store.selectRoute(stale, first.optionId);
  await h.store.dshConnection(h.active().context, { action: 'toggle', botEnabled: false });
  assert.ok(!h.choice());
  h.progress(3);
  await h.store.refreshThreads();
  await h.store.selectRoute(stale, first.optionId);
  assert.equal(h.routes().length, 2);
});

test('前台仅恢复未派发意图，终帧后下一条仍只发给 Bot', async t => {
  const h = await open(t);
  await h.start();
  await waitFor(h.choice);
  const stale = h.choice();
  h.store.setForeground(false);
  assert.ok(!h.choice());
  await h.store.selectRoute(stale, first.optionId);
  h.store.setForeground(true);
  await waitFor(h.choice);
  await h.store.selectRoute(stale, first.optionId);
  assert.deepEqual(h.routes().map(call => call.method), ['bot/route/current', 'bot/route/list', 'bot/route/current', 'bot/route/list']);
  await h.store.loadMoreRoutes(h.choice());
  await h.store.selectRoute(h.choice(), first.optionId);
  h.push({ t: 'bot/turn/terminal', seq: 3, requestId: h.active().streaming.requestId, status: 'completed',
    assistantMessageId: 'msg_reply', text: '已受理', finishedAt: Date.now() });
  await waitFor(() => !h.choice() && !h.active().streaming);
  h.setHandler((frame, reply) => {
    if (frame.method !== 'bot/turn/send') return false;
    reply({ turnId: 'turn_next', status: 'started' });
    return true;
  });
  assert.ok((await h.store.sendMessage('今天好吗')).ok);
  const { requestId, ...body } = h.rpcCalls.filter(call => call.method === 'bot/turn/send').at(-1).args;
  assert.ok(requestId);
  assert.deepEqual(body, { threadId: 'thr_main', text: '今天好吗' });
  assert.equal(h.routes().filter(call => call.method === 'bot/route/select').length, 1);
});

test('旧审批先关闭，改选响应迟到，只有新 ID 的预览可按原路径确认一次', async t => {
  for (const name of ['bot_dsh_dispatch', 'bot_dsh_personal']) {
    let late;
    const h = await open(t, { override: (frame, reply) => {
      if (frame.method !== 'bot/route/select' || frame.args.optionId !== second.optionId) return false;
      late = () => reply({ intentId, revision: 3, expiresAt: Date.now() + 90_000, selectionRef: 'changed' });
      return true;
    } });
    await h.start();
    await waitFor(h.choice);
    await h.store.dshConnection(h.active().context, { action: 'list' });
    await h.store.loadMoreRoutes(h.choice());
    await h.store.selectRoute(h.choice(), first.optionId);
    const card = (seq, confirmId) => h.push({ t: 'bot/confirm/request', seq, confirmation: {
      confirmId, turnId, toolCallId: `call_${seq}`, toolName: name, title: '确认', summary: '项目',
      argsDigest: (confirmId === 'old' ? 'a' : 'b').repeat(64), createdAt: Date.now(), expiresAt: Date.now() + 60_000,
      argsPreview: { action: name === 'bot_dsh_personal' ? 'enqueue' : 'send_to_session',
        hostId: HOST_1, hostName: '甲', workspaceName: '项目', sessionId: 's_0771', instruction: text },
    } });
    card(3, 'old');
    await waitFor(() => h.choice().canReselect);
    const changing = h.store.selectRoute(h.choice(), second.optionId);
    await waitFor(() => late);
    assert.equal(await h.store.respondConfirmation('old', { approved: true }), false);
    h.push({ t: 'bot/confirm/closed', seq: 4, confirmId: 'old', reason: 'declined', at: Date.now() });
    card(5, 'old');
    card(6, 'fresh');
    await waitFor(() => h.active().pendingConfirmations[0]?.confirmation.confirmId === 'fresh');
    late();
    await changing;
    assert.equal(h.choice().selectedOptionId, second.optionId);
    assert.equal(h.choice().canReselect, true);
    assert.equal(h.choice().error, undefined);
    assert.equal(await h.store.respondConfirmation('fresh', { approved: true, grantScope: 'turn' }), false);
    assert.equal(await h.store.respondConfirmation('fresh', { approved: true }), true);
    assert.equal(await h.store.respondConfirmation('fresh', { approved: true }), false);
    assert.deepEqual(h.rpcCalls.filter(c => c.method === 'bot/confirm/respond').map(c => c.args.confirmId), ['fresh']);
  }
});

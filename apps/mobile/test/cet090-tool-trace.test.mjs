import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_CAP_CORE, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_THREADS, BOT_CAP_TOOL_TRACE,
  BOT_TOOL_TRACE_TTL_MS, encodeBotFrame } from '@dsh-mobile/protocol';
import { createTaskHarness, waitFor } from './support/bot-task-harness.mjs';
import { mount } from './p5-loop-ui.mjs';
import { phone as workPhone } from './support/work-loop.mjs';

const method = 'bot/private/toolTrace', turnId = 'turn_1';
const unavailable = { schemaVersion: 1, state: 'unavailable' };
const available = { schemaVersion: 1, state: 'available', modelRequests: 3, discoveries: 1, businessCalls: 1,
  elapsedMs: 13279, inputTokens: 80, cachedInputTokens: 0, events: [
    { seq: 1, step: 1, kind: 'add', label: '日历查询' },
    { seq: 2, step: 2, kind: 'read', label: '日历查询', status: 'unknown', elapsedMs: 0 },
    { seq: 3, step: 3, kind: 'remove', label: '日历查询' },
  ], truncated: true };

async function phone(t, mode = 'enabled', accountId) {
  const diagnostics = [], calls = [];
  const h = await createTaskHarness(t, {
    accountId,
    storeOptions: { ...(mode === 'disabled' && { toolTrace: false }), onConnectionEvent: e => diagnostics.push(e),
      onNotificationSignal: e => diagnostics.push(e) },
    caps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, ...(mode === 'old' ? [] : [BOT_CAP_TOOL_TRACE])],
    history: () => [{ role: 'assistant', messageId: 'turn:made_up', text: '无回合关联', createdAt: Date.now() },
      { role: 'assistant', messageId: 'reply', text: '原题回答', createdAt: Date.now() }],
  });
  const threadId = `main:${h.botId}:${h.accountId}`, other = `t:${h.botId}:${h.accountId}:additional`;
  const args = { schemaVersion: 1, threadId, turnId };
  const thread = { threadId, isMain: true, pinned: true, archived: false, title: '主话题', messageCount: 2,
    createdAt: 1000, updatedAt: 1000, lastMessageAt: 1000 };
  h.setMarkers({ threadId, threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true,
    ...(mode === 'enabled' && { toolTrace: true }) });
  h.setHandler((req, reply, fail) => {
    if (req.method === method) calls.push({ args: req.args, reply, fail });
    else if (req.method === 'bot/private/records') {
      if (h.denied) fail('permission/denied', 'denied');
      else reply({ schemaVersion: 1, serverTime: Date.now(), snapshotRevision: 1, tasks: [], cards: [], operations: [{
        operationId: 'op_AAECAwQFBgcICQoLDA0ODw', revision: 1, at: Date.now(), label: '记录', total: 1, truncated: false,
        source: { threadId: req.args.threadId, requestId: 'req_1', turnId, sourceMessageId: 'reply', sourceKind: 'assistant', sourceRevision: 1 },
        steps: [{ toolCallId: 'call_1', state: 'succeeded', label: '查询 Google 应用', order: 1, revision: 1 }],
      }] });
    } else if (req.method === 'bot/thread/list') reply({ threads: [thread, { ...thread, threadId: other, isMain: false }] });
    else if (req.method === 'bot/thread/clear') reply({ thread: { ...thread, messageCount: 0 }, clearedMessages: 2 });
    else return false;
    return true;
  });
  const { store } = h, active = () => store.getSnapshot().active;
  await store.openBot(h.nodeId, h.botId);
  assert.equal(active()?.connectionState, 'connected', active()?.lastError);
  await waitFor(() => active().privateOperations?.length === 1 && active().threads.length === 2);
  const message = () => active().messages.find(m => m.messageId === 'reply');
  const outside = () => JSON.stringify([store.getSnapshot(), [...h.storage.map], diagnostics, h.rpcCalls]);
  return Object.assign(h, { args, other, active, message, calls, outside });
}

// Exercise the production list, reply action, menu, steps and detail view with native views as leaves.
function menu(h) {
  const ui = mount({ ...h, variant: true });
  const { data, renderItem } = ui.get('FlatList').props;
  const index = data.findIndex(row => row.messageId === h.message().messageId);
  const reply = renderItem({ item: data[index], index });
  assert.equal(reply.type, 'BotReplyGroup');
  reply.props.onMore();
  const props = ui.get('PrivateReplyMenu').props;
  const slots = [];
  let cursor, unmount, previous;
  function useState(value) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = value;
    return [slots[i], next => { slots[i] = next; }];
  }
  const components = mount({ ...h, variant: true, renderer: {
    configure(m) {
      const { jsx } = m['react/jsx-runtime'];
      const render = (type, p) => typeof type === 'function' ? type(p) : jsx(type, p);
      m['react/jsx-runtime'] = { jsx: render, jsxs: render, Fragment: 'Fragment' };
    },
    react: () => ({ memo: fn => fn, useCallback: fn => fn, useMemo: fn => fn(), useSyncExternalStore: (_, read) => read(),
      useState, useRef: value => useState({ current: value })[0], useLayoutEffect(fn, deps) {
        if (previous && deps.every((v, i) => v === previous[i])) return;
        unmount?.(); previous = deps; unmount = fn();
      } }),
    load(component, m) {
      const steps = m['PrivateSteps.tsx'] = component('ui/codex/PrivateSteps');
      return { ...steps, ...component('ui/codex/PrivateReplyMenu') };
    },
  } });
  assert.equal(components.PrivateSteps(reply.props.steps.props), null);
  const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
  const draw = () => { cursor = 0; return nodes(components.PrivateReplyMenu({ ...props, message: h.message() })); };
  const text = () => ui.text(draw());
  const press = label => ui.press(draw(), label);
  return { draw, press, text, close: () => { props.onClose(); unmount(); } };
}

test('原回复菜单到签名节点只读原轮快照，跨题临时展示不进入详情、缓存或重放', async t => {
  const f = await workPhone(t);
  assert.equal(f.active().context.toolTrace, true);
  const row = f.record('原题核对');
  row.events.push(f.event(row, 'run', { state: 'running' }));
  await f.send('我刚才交代的进展怎么样了？', { need: 'status', hint: '原题核对' });
  const message = () => f.active().messages.findLast(m => m.role === 'assistant');
  await waitFor(() => f.store.canViewToolTrace(message()) && f.active().privateOperations?.length === 1);
  const turnId = f.store.replyRecordTurn(message());
  assert.equal(f.active().privateOperations[0].source.turnId, turnId);
  const view = menu({ ...f, message });
  const counts = () => [f.model.calls.length, f.inspections.length, f.creates.length, f.sends.length];
  const before = counts();
  assert.equal(f.calls.filter(c => c.method === method).length, 0);
  view.press(/^技术详情$/);
  await waitFor(() => view.text().includes('业务调用 1 次'));
  assert.match(view.text(), /读取 · 工作查询 · 成功/);
  assert.deepEqual(f.calls.at(-1), { method, args: { schemaVersion: 1, turnId, threadId: f.threadId } });
  view.close();
  assert.deepEqual(counts(), before);
  const other = f.ledger.threads.createThread(f.scope.botId, f.scope.accountId, '另一题');
  const remote = f.record('跨题 DEVICE_ONLY', 0, other.threadId);
  remote.events.push(f.event(remote, 'run', { state: 'running' }));
  await f.send('其他聊天的进展呢？', { need: 'status', scope: 'visible', hint: '跨题' });
  assert.match(f.display(), /DEVICE_ONLY/);
  const detail = await f.store.connection.rpc(method, { schemaVersion: 1, turnId, threadId: f.threadId });
  assert.equal(detail.businessCalls, 1);
  assert.doesNotMatch(JSON.stringify([detail, f.model.calls, f.active(), [...f.storage.map]]), /DEVICE_ONLY/);
  assert.doesNotMatch(JSON.stringify([f.model.calls, f.active(), [...f.storage.map]]), /businessCalls|discoveries|cachedInputTokens/);
  f.store.setForeground(false);
  assert.equal(f.state(), null);
});

test('回复菜单只在点按时发一次原题读取，计数、零值和截断按回包展示，收起后不缓存', async t => {
  const h = await phone(t);
  assert.ok(h.observedOffers[0].caps.includes(BOT_CAP_TOOL_TRACE));
  const view = menu(h);
  assert.doesNotMatch(view.text(), /Google|日历查询/);
  view.press(/^操作记录$/);
  assert.match(view.text(), /查询 Google 应用/);
  assert.equal(h.calls.length, 0);
  const start = h.rpcCalls.length;
  view.press(/^技术详情$/);
  assert.match(view.text(), /正在读取详情/);
  await waitFor(() => h.calls.length === 1);
  assert.deepEqual(h.calls[0].args, h.args);
  h.calls[0].reply(available);
  await waitFor(() => view.text().includes('13279'));
  assert.match(view.text(), /模型请求 3 次 · 能力发现 1 次.*业务调用 1 次.*缓存输入 0.*加载.*读取.*待核实 · 0 毫秒.*释放.*仅显示部分事件/s);
  assert.doesNotMatch(view.text(), /输出|重新查询/);
  view.press(/^收起技术详情$/);
  assert.doesNotMatch(view.text(), /13279|日历查询/);
  view.press(/^技术详情$/);
  await waitFor(() => h.calls.length === 2);
  h.calls[1].reply(unavailable);
  await waitFor(() => view.text().includes('本次详情已不可用'));
  assert.deepEqual(h.rpcCalls.slice(start), [1, 2].map(() => ({ method, args: h.args })));
  assert.doesNotMatch(h.outside(), /日历查询|cachedInputTokens|businessCalls/);
  view.close();
});

for (const mode of ['disabled', 'old', 'echo']) test(`缺少双向协商 ${mode} 仍可核实原操作，禁止发送详情`, async t => {
  const h = await phone(t, mode);
  assert.equal(h.observedOffers[0].caps.includes(BOT_CAP_TOOL_TRACE), mode !== 'disabled');
  const view = menu(h);
  assert.equal(view.draw().some(n => n.props.title === '技术详情'), false);
  view.press(/^操作记录$/);
  assert.match(view.text(), /查询 Google 应用/);
  await assert.rejects(h.store.connection.rpc(method, h.args), { code: 'capability/unavailable' });
  assert.equal(h.calls.length, 0);
  view.close();
});

test('同账号另一手机仅从历史恢复原记录，节点返回不可用时不复用第一台手机的详情', async t => {
  const first = await phone(t), second = await phone(t, 'enabled', first.accountId);
  assert.notEqual(first.session.deviceId, second.session.deviceId);
  assert.deepEqual(first.args, second.args);
  const a = menu(first), b = menu(second);
  a.press(/^技术详情$/);
  await waitFor(() => first.calls.length === 1);
  first.calls[0].reply(available);
  await waitFor(() => a.text().includes('日历查询'));
  b.press(/^操作记录$/);
  assert.match(b.text(), /查询 Google 应用/);
  assert.equal(second.calls.length, 0);
  b.press(/^技术详情$/);
  await waitFor(() => second.calls.length === 1);
  second.calls[0].reply(unavailable);
  await waitFor(() => b.text().includes('本次详情已不可用'));
  assert.doesNotMatch(b.text() + second.outside(), /日历查询|businessCalls/);
  a.close(); b.close();
});

test('同键历史更新替换消息后，旧详情失效，重新展开才请求', async t => {
  const h = await phone(t);
  const view = menu(h), original = h.message();
  view.press(/^技术详情$/);
  await waitFor(() => h.calls.length === 1);
  h.calls[0].reply(available);
  await waitFor(() => view.text().includes('日历查询'));
  await h.store.refreshPushThread(h.args.threadId, () => true);
  assert.notEqual(h.message(), original);
  assert.doesNotMatch(view.text(), /日历查询/);
  assert.equal(h.calls.length, 1);
  view.press(/^技术详情$/);
  await waitFor(() => h.calls.length === 2);
  view.close();
  h.calls[1].reply(available);
  await h.store.refreshThreads();
  assert.doesNotMatch(h.outside(), /日历查询|businessCalls/);
});

test('无回合关联、伪造消息、其他账号、任务话题、额外参数和受限响应都不可用', async t => {
  const h = await phone(t);
  const conn = h.store.connection;
  assert.equal(h.store.canViewToolTrace(h.active().messages[0]), false);
  assert.equal(h.store.canViewToolTrace({ ...h.message() }), false);
  for (const patch of [{ threadId: `main:other:${h.accountId}` }, { threadId: `t:${h.botId}:${h.accountId}:ct_${'a'.repeat(32)}` },
    { threadId: 'group:blocked' }, { draft: 'PRIVATE_DRAFT' }]) await assert.rejects(conn.rpc(method, { ...h.args, ...patch }));
  assert.equal(h.calls.length, 0);
  const view = menu(h);
  view.press(/^技术详情$/);
  await waitFor(() => h.calls.length === 1);
  h.calls[0].reply({ ...available, context: 'OTHER_BOT_MARKER' });
  await waitFor(() => view.text().includes('本次详情已不可用'));
  assert.doesNotMatch(view.text() + h.outside(), /OTHER_BOT_MARKER|PRIVATE_DRAFT|日历查询/);
  assert.equal(h.calls.length, 1);
  view.close();
});

test('同号切题、关闭、退后台、撤权和清空后丢弃晚到结果，恢复只读原记录', async t => {
  const h = await phone(t);
  const seen = [];
  const open = async () => {
    const n = h.calls.length;
    const close = h.store.openToolTrace(h.message(), value => seen.push(value));
    await waitFor(() => h.calls.length > n);
    return close;
  };
  (await open())();
  h.calls[0].reply(available);
  await open();
  await h.store.selectThread(h.other);
  h.calls[1].reply(available);
  await h.store.selectThread(h.args.threadId);
  await h.store.refreshPrivateRecords();
  await open();
  h.store.setForeground(false);
  h.calls[2].reply(available);
  h.store.setForeground(true);
  await h.store.refreshPrivateRecords();
  await open();
  h.denied = true;
  await h.store.refreshPrivateRecords();
  h.calls[3].reply(available);
  h.denied = false;
  await h.store.refreshPrivateRecords();
  await open();
  await h.store.clearThread();
  h.calls[4].reply(available);
  await h.store.refreshThreads();
  assert.deepEqual(seen, Array(4).fill(unavailable));
  assert.equal(h.calls.length, 5);
  assert.equal(h.active().messages.length, 0);
});

test('已展开的详情断开、重连、换登录立即失效，普通记录按原机制恢复', async t => {
  const h = await phone(t);
  const seen = [];
  h.store.openToolTrace(h.message(), value => seen.push(value));
  await waitFor(() => h.calls.length === 1);
  h.calls[0].reply(available);
  await waitFor(() => seen[0]?.state === 'available');
  h.dropSockets();
  await waitFor(() => h.active().connectionState === 'offline');
  assert.deepEqual(seen.at(-1), unavailable);
  await h.store.reconnectActive();
  await h.store.refreshPrivateRecords();
  assert.equal(h.store.privateSteps.get(turnId).steps[0].label, '查询 Google 应用');
  assert.equal(h.calls.length, 1);
  assert.doesNotMatch(h.outside(), /日历查询|businessCalls/);
  h.store.openToolTrace(h.message(), value => seen.push(value));
  await waitFor(() => h.calls.length === 2);
  h.replaceLogin();
  h.store.syncSession();
  assert.deepEqual(seen, [available, unavailable, unavailable]);
});

test('已展开时按回复剩余寿命清理，节点撤权不保留在途数据', async t => {
  const h = await phone(t);
  const ws = [...h.activeSockets][0];
  const push = frame => ws.send(encodeBotFrame({ threadId: h.args.threadId, ...frame }));
  push({ t: 'bot/turn/terminal', requestId: 'older', turnId: 'older', seq: 1, status: 'completed', text: '另一轮',
    finishedAt: Date.now() - BOT_TOOL_TRACE_TTL_MS + 1200 });
  await waitFor(() => h.active().messages.some(m => m.text === '另一轮'));
  const seen = [];
  h.store.openToolTrace(h.active().messages.find(m => m.text === '另一轮'), value => seen.push(value));
  await waitFor(() => h.calls.length === 1);
  const short = { ...available, elapsedMs: 10 };
  h.calls[0].reply(short);
  await waitFor(() => seen.length === 2);
  assert.deepEqual(seen, [short, unavailable]);
  h.store.openToolTrace(h.message(), value => seen.push(value));
  await waitFor(() => h.calls.length === 2);
  ws.send(encodeBotFrame({ t: 'bot/access/revoked', nodeId: h.nodeId, botId: h.botId,
    accountId: h.accountId, reason: 'grant_revoked', at: Date.now() }));
  await waitFor(() => h.active().connectionState === 'revoked');
  assert.deepEqual(seen, [short, unavailable, unavailable]);
});

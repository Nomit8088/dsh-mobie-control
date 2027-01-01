import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_CAP_CORE, BotError, encodeBotFrame } from '@dsh-mobile/protocol';
import { mount } from './p5-loop-ui.mjs';
import { createTaskHarness, waitFor } from './support/bot-task-harness.mjs';

const modelError = '模型服务鉴权失败（HTTP 403），请联系管理员核对配置';
const cases = [
  [new BotError('permission/denied'), /原入口.*权限/],
  [new BotError('turn/failed'), /无法核实.*任务中心.*原记录/],
  [new BotError('turn/failed', 'provider failure: private-detail'), /无法核实/],
  [new BotError('turn/quota-exceeded'), /额度已用完/],
  [new BotError('turn/failed', modelError), modelError],
];

function checkMessage(h, active, message, live) {
  const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
  for (const variant of [false, true]) {
    const ui = mount({ ...h, active, variant });
    if (live) assert.ok(ui.text(ui.render()).split('\n').includes(message));
    const { data, renderItem } = ui.get('FlatList').props;
    const index = data.findIndex(item => item.messageId === active().messages[0].messageId);
    assert.notEqual(index, -1);
    const text = ui.text(nodes(renderItem({ item: data[index], index })));
    assert.ok(text.split('\n').includes(message), text);
  }
}

for (const [error, expected] of cases) {
  test(`私聊回合错误在终帧、历史和直接拒绝中一致显示 · ${error.message}`, async t => {
    const history = [];
    const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE], markers: {}, history: () => history });
    const { store } = h;
    const active = () => store.getSnapshot().active;
    const turnId = 'turn_check';
    h.setHandler(({ method, args }, reply, fail, ws) => {
      if (method !== 'bot/turn/send') return false;
      if (history.length) fail(error.code, error.message);
      else {
        reply({ turnId, status: 'started' });
        ws.send(encodeBotFrame({ t: 'bot/turn/terminal', turnId, requestId: args.requestId, threadId: args.threadId,
          seq: 1, status: 'failed', error: error.toWire(), finishedAt: Date.now() }));
      }
      return true;
    });
    await store.openBot(h.nodeId, h.botId);
    const text = '核对进度';
    assert.equal((await store.sendMessage(text)).status, 'started');
    await waitFor(() => active().lastError);
    const message = active().lastError;
    if (typeof expected === 'string') assert.equal(message, expected);
    else assert.match(message, expected);
    assert.doesNotMatch(message, /执行失败|工作失败|任务失败|重试|重新发送|重投|private-detail|turn execution|authorization denied/i);
    assert.deepEqual(active().messages[0].turnError, { code: error.code, message });
    assert.equal(active().inFlightRequest, null);
    checkMessage(h, active, message, true);

    history.push({ role: 'user', messageId: `user:${turnId}`, text, createdAt: Date.now(),
      turnError: { code: error.code, message: error.message } });
    await store.reconnectActive();
    assert.equal(active().messages[0].messageId, `user:${turnId}`);
    assert.deepEqual(active().messages[0].turnError, { code: error.code, message });
    checkMessage(h, active, message, false);
    assert.equal(h.rpcCalls.filter(call => call.method === 'bot/turn/send').length, 1);
    assert.deepEqual(await store.sendMessage('另一条消息'), { ok: false, code: error.code, message });
  });
}

test('历史分页读取失败不显示英文详情，撤权后保留原因码并清理原记录', async t => {
  const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE], markers: {}, handle({ method, args }, reply, fail) {
    if (method !== 'bot/history') return false;
    if (args.cursor) fail('internal/error', 'history backend error');
    else reply({ threadId: args.threadId, items: [{ role: 'user', messageId: 'user:prior', text: '旧消息', createdAt: 1000 }],
      nextCursor: 'older', hasMore: true });
    return true;
  } });
  const { store, nodeId, botId, accountId } = h;
  const active = () => store.getSnapshot().active;
  await store.refreshDirectory();
  await store.openBot(nodeId, botId);
  await store.loadMoreHistory();
  assert.equal(active().lastError, '加载历史记录失败');
  assert.ok(h.cache.getActiveHistory(nodeId, botId));
  for (const ws of h.activeSockets) ws.send(encodeBotFrame({ t: 'bot/access/revoked', nodeId, botId, accountId,
    reason: 'grant_revoked', at: Date.now() }));
  await waitFor(() => active().connectionState === 'revoked');
  assert.equal(active().revokedReason, 'grant_revoked');
  assert.match(active().lastError, /原入口.*权限/);
  assert.doesNotMatch(active().lastError, /grant_revoked/);
  assert.deepEqual(active().messages, []);
  assert.equal(h.cache.getActiveHistory(nodeId, botId), null);
});

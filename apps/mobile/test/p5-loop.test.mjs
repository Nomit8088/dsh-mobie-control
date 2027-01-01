import assert from 'node:assert/strict';
import { randomBytes, sign } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { BOT_CAP_COORD_TOPICS, BOT_THREAD_MAX_PER_BOT, BotError, isBotCoordTopicId } from '@dsh-mobile/protocol';
import { BotCache } from '../src/store/bot-cache.ts';
import { BotStore } from '../src/store/bot-store.ts';
import { createNodePublicWssTransport } from '../src/transport/public-wss-node.ts';
import { createMemoryStore, sampleTrustedTime, waitFor } from './support/bot-task-harness.mjs';
import { setup, coord } from '../../../packages/bot-runtime/test/p4-fixture.mjs';
import { mount } from './p5-loop-ui.mjs';
import { initPrivateChatSettings } from '../src/chat/private-chat-variant.ts';

// These cases exercise the legacy chat screen; opt it out explicitly now that
// the production default is the new private chat.
await initPrivateChatSettings({
  get: async () => JSON.stringify({ chat: false, actions: false, dispatch: false }),
  set: async () => {},
});

async function fixture(t, options) {
  const f = await setup(t, options);
  Object.assign(f.config.dshDispatch, { coordTopics: true, autoCreateTopics: true, autoArchiveTopics: true });
  f.config.dshDispatch.personalQueue = false;
  f.host.create = true;
  return f;
}

// Reuse the node fixture's signed lease and test device. The mobile handshake and RPCs run over loopback.
async function phone(t, f, Store = BotStore) {
  const { binding, signedLease: lease, deviceKey } = f;
  const { nodeId, botId, registrationId, grantEpoch } = binding;
  const session = { ...binding, loginSessionId: lease.payload.loginSessionId, role: 'user',
    accessExpiresAt: binding.expiresAt, absoluteExpiresAt: lease.payload.loginAbsoluteExpiresAt };
  const account = {
    getAuthorizedSession: () => session,
    currentGeneration: () => ({ bootId: 'boot', connectionGeneration: 1, taskGeneration: 1 }),
    sampleTrustedTime, ensureBusinessTime: async () => ({ ok: true, value: sampleTrustedTime() }),
    connectBot: async () => ({ ok: true, value: { schemaVersion: 1, binding, lease } }),
    listBots: async () => ({ ok: true, value: { supported: true, bots: [{ nodeId, nodeDisplayName: '节点', grantEpoch,
      role: 'user', presence: 'online', presenceValidForMs: 30_000, bot: { botId, displayName: '助手',
        description: '', avatar: null, capabilityPacks: ['core'], allowedModels: ['mock/a'] } }] } }),
  };
  const crypto = { randomBytes, signText: async text => sign(null, Buffer.from(text), deviceKey.privateKey).toString('base64url') };
  const storage = createMemoryStore();
  const cache = new BotCache(storage);
  await cache.init(session);
  const publicTransport = createNodePublicWssTransport({ resolveTestUrl: () => f.url });
  const store = new Store({ account, crypto, publicTransport, cache, now: () => f.now });
  t.after(() => { store.setForeground(false); store.closeBot(); });
  store.syncSession();
  store.confirmRegistration({ registrationId, epoch: 1 });
  store.setForeground(true);
  await store.openBot(nodeId, botId);
  const active = () => store.getSnapshot().active;
  assert.equal(active().connectionState, 'connected', active().lastError);
  assert.equal(active().context.coordView, true);
  await store.dshConnection(active().context, { action: 'list' });
  const snapshot = store.coord.getSnapshot;
  const idle = () => waitFor(() => snapshot()?.busy === false && !active().threadsLoading);
  await idle();
  const calls = [], lost = [];
  const conn = store.connection;
  const rpc = conn.rpc.bind(conn);
  let drop;
  t.mock.method(conn, 'rpc', async (method, args, options) => {
    calls.push({ method, args: structuredClone(args) });
    const result = await rpc(method, args, options);
    if (drop === method) {
      drop = undefined;
      lost.push(result);
      throw new BotError('transport/internal');
    }
    return result;
  });
  const center = () => store.coordCenter.getSnapshot();
  const loaded = () => waitFor(() => center()?.busy === false);
  return { store, active, account, cache, storage, snapshot, idle, center, loaded, calls, lost,
    rpc, drop: method => { drop = method; }, topics: () => active().threads.filter(th => isBotCoordTopicId(th.threadId)) };
}

const long = '请用普通派发新建会话，请长期跟进表格适配，分阶段汇报';
async function dispatch(f, p, text = long) {
  const before = f.model.calls.length;
  const prior = p.snapshot().goals.map(g => g.goal.goalId);
  f.model.plan = [['bot_dsh_dispatch', { action: 'create_and_send', hostId: f.hostId, workspaceId: 'ws', instruction: '修复表格适配' }]];
  mount(p).send(text);
  await waitFor(() => f.model.calls.length > before && !p.active().streaming && !p.active().inFlightRequest);
  await p.store.coord.refresh();
  assert.equal(p.snapshot()?.pending.length, prior.length + 1);
  assert.equal(p.snapshot().goals.length, prior.length + 1);
  assert.equal(f.model.calls.length, before + 1);
  assert.deepEqual([f.creates.length, f.sends.length], [0, 0]);
  const { goal } = p.snapshot().goals.find(g => !prior.includes(g.goal.goalId));
  return { threadId: goal.originThreadId, goalId: goal.goalId };
}

const nonReads = p => p.calls.filter(c => !['bot/coord/get', 'bot/coord/list', 'bot/coord/events', 'bot/coord/topic',
  'bot/thread/list', 'bot/dispatch/pending', 'bot/task/list'].includes(c.method)).map(c => c.method);

async function approve(p, ui) {
  ui.press(ui.card(), /^普通派发待确认/);
  await p.idle();
  ui.press(ui.card(), /^允许本次派发$/);
  ui.press(ui.card(), /^再次点击/);
  await p.idle();
  await p.store.coord.refresh();
  assert.equal(p.snapshot().pending.length, 0);
  const [timeline] = p.snapshot().goals;
  assert.equal(timeline.items[0].execution, 'running');
  assert.equal(timeline.items[0].delivery, 'accepted');
  assert.equal(timeline.goal.completedAt, undefined);
  assert.deepEqual(timeline.events.map(e => e.seq), [1, 2, 3, 4, 5]);
  assert.ok(timeline.events.every(e => e.itemId === timeline.items[0].itemId));
  return timeline;
}

test('T09 后台绑定不改另一端的聊天草稿和焦点', async t => {
  const f = await fixture(t);
  const a = await phone(t, f), b = await phone(t, f);
  assert.ok((await b.store.sendMessage('这条私聊只留在原处')).ok);
  await waitFor(() => !b.active().streaming && !b.active().inFlightRequest);
  const ui = mount(b);
  ui.composer().onFocusChange(true);
  ui.composer().onChange('正在编辑的草稿');
  const focus = ui.focus();
  assert.equal(focus.draft, '正在编辑的草稿');
  assert.equal(focus.composing, true);
  const messages = b.active().messages;
  b.calls.length = 0;
  const key = await dispatch(f, a);
  await waitFor(() => b.snapshot()?.pending.length);
  await b.idle();
  assert.deepEqual(ui.focus(), focus);
  assert.equal(b.active().messages, messages);
  assert.equal(b.snapshot().watching, true);
  assert.deepEqual(nonReads(b), []);
  await waitFor(() => b.topics().length === 1);
  assert.equal(b.active().threads.length, 2);
  const [topic] = b.topics();
  assert.equal(topic.messageCount, 0);
  assert.doesNotMatch(JSON.stringify(topic), /这条私聊|修复表格适配|正在编辑的草稿/);
  assert.deepEqual(ui.focus(), focus);
  assert.equal(b.snapshot().goals[0].goal.goalId, key.goalId);
  const origin = mount(a);
  a.drop('bot/dispatch/decide');
  const timeline = await approve(a, origin);
  assert.equal(a.lost[0].state, 'claimed');
  assert.equal(f.ledger.coord.row(timeline.items[0].itemId).requestId, f.sends[0].requestId);
  assert.equal(origin.card().filter(n => n.type === 'Card' && n.key === key.goalId).length, 1);
  origin.press(origin.card(), /^查看任务话题$/);
  ui.openCenter();
  await Promise.all([a.loaded(), b.loaded()]);
  assert.deepEqual(b.center().goals.map(g => g.goalId), [key.goalId]);
  ui.press(ui.panel(), /^查看进度/);
  await b.loaded();
  for (const p of [a, b]) {
    assert.equal(p.center().link.topicThreadId, topic.threadId);
    assert.equal(p.center().link.originThreadId, f.threadId);
    assert.deepEqual(p.center().detail.events, timeline.events);
    assert.equal(p.active().activeThreadId, f.threadId);
  }
  assert.match(ui.text(ui.panel()), /已受理 · 运行中/);
  assert.equal(ui.focus().draft, focus.draft);
  origin.press(origin.panel(), /^回到发起话题$/);
  ui.press(ui.panel(), /^回到发起话题$/);
  assert.equal(a.center(), null);
  assert.equal(b.center(), null);
  const query = '刚刚让你安排的表格适配做完了吗？';
  assert.equal(a.store.tryCoordQuery(query), true);
  assert.equal(b.store.tryCoordQuery(query), true);
  await Promise.all([a.loaded(), b.loaded()]);
  for (const p of [a, b]) {
    assert.match(p.center().answer, /运行中/);
    assert.equal(p.center().link.topicThreadId, topic.threadId);
    assert.deepEqual(p.center().detail.events, timeline.events);
    assert.deepEqual(p.topics().map(t => t.threadId), [topic.threadId]);
  }
  assert.equal(ui.focus().draft, focus.draft);
  assert.deepEqual(nonReads(a), ['bot/turn/send', 'bot/dispatch/decide']);
  assert.deepEqual(nonReads(b), []);
  assert.equal(b.calls.filter(c => c.method === 'bot/task/list').length, 1);
  assert.deepEqual([f.creates.length, f.sends.length, f.reads.length, f.model.calls.length], [1, 1, 1, 2]);
});

test('T09 对端正在另一普通话题输入，主话题新建跟进仅更新摘要且保留原订阅', async t => {
  const f = await fixture(t);
  const a = await phone(t, f), b = await phone(t, f);
  const other = await b.store.createThread('日常');
  await b.idle();
  assert.equal(b.snapshot().threadId, other.threadId);
  assert.equal(b.snapshot().watching, true);
  assert.ok((await b.store.sendMessage('这条消息留在日常话题')).ok);
  await waitFor(() => !b.active().streaming && !b.active().inFlightRequest);
  await b.idle();
  const ui = mount(b);
  ui.composer().onFocusChange(true);
  ui.composer().onChange('日常话题的草稿');
  const focus = ui.focus(), messages = b.active().messages;
  b.calls.length = 0;
  const key = await dispatch(f, a);
  const { topicThreadId } = await a.rpc('bot/coord/topic', key);
  await waitFor(() => b.topics().some(th => th.threadId === topicThreadId));
  await b.idle();
  assert.deepEqual(ui.focus(), focus);
  assert.equal(b.active().messages, messages);
  assert.equal(b.snapshot().threadId, other.threadId);
  assert.equal(b.snapshot().watching, true);
  assert.deepEqual(b.snapshot().goals, []);
  assert.deepEqual(b.snapshot().pending, []);
  assert.equal(b.center(), null);
  assert.deepEqual(b.topics().map(t => t.threadId), [topicThreadId]);
  assert.ok(b.calls.some(c => c.method === 'bot/thread/list'));
  assert.ok(b.calls.every(c => c.method === 'bot/thread/list'));
  assert.deepEqual([f.creates.length, f.sends.length, f.model.calls.length], [0, 0, 2]);
});

test('T09 另一端接近话题上限时，置顶任务不挤占手动话题，满额仍可从原卡读详情', async t => {
  const f = await fixture(t);
  const { botId, accountId } = f.binding;
  const limit = BOT_THREAD_MAX_PER_BOT;
  const ids = [f.threadId];
  for (let i = 2; i < limit; i++) {
    ids.push(f.ledger.threads.createThread(botId, accountId, `日常${i}`, limit, f.now - i).threadId);
  }
  const a = await phone(t, f), b = await phone(t, f);
  await b.store.refreshThreads();
  assert.equal(b.active().threads.length, limit - 1);
  const key = await dispatch(f, a);
  await a.store.openCoordTopic(key.threadId, key.goalId);
  const { topicThreadId } = a.center().link;
  await a.store.updateThread({ threadId: topicThreadId, pinned: true });
  await waitFor(() => b.topics()[0]?.pinned === true);
  assert.equal(b.active().threads.length, limit);
  const small = await b.rpc('bot/thread/list', { limit: 3 });
  assert.deepEqual(small.threads.map(t => t.threadId), ids.slice(0, 3));
  const manual = await b.store.createThread('最后一个手动话题');
  ids.push(manual.threadId);
  await b.idle();
  await b.store.refreshThreads();
  assert.deepEqual(b.active().threads.map(t => t.threadId).sort(), ids.sort());
  await b.store.openCoordTopic(key.threadId, key.goalId);
  assert.equal(b.center().link.topicThreadId, topicThreadId);
  assert.deepEqual(b.center().detail.events, a.snapshot().goals[0].events);
  assert.equal(b.active().activeThreadId, manual.threadId);
  assert.deepEqual([f.creates.length, f.sends.length, f.model.calls.length], [0, 0, 1]);
});

if (process.env.CETUS_P5_BASE) test('T09 BASE 手机连新版节点、新手机连 BASE 节点，均只用原卡', async t => {
  const previous = path => import(pathToFileURL(join(process.env.CETUS_P5_BASE, path)));
  const { BotStore: OldStore } = await previous('apps/mobile/src/store/bot-store.ts');
  const { setup: previousNode } = await previous('packages/bot-runtime/test/p4-fixture.mjs');
  assert.notEqual(OldStore, BotStore);
  const f = await fixture(t);
  const current = await phone(t, f);
  const key = await dispatch(f, current);
  await waitFor(() => current.topics().length === 1);
  const old = await phone(t, f, OldStore);
  assert.equal(old.active().context.coordTopics, undefined);
  await old.store.refreshThreads({ includeArchived: true });
  assert.deepEqual(old.active().threads.map(t => t.threadId), [f.threadId]);
  assert.equal(old.snapshot().goals[0].goal.goalId, key.goalId);
  const base = await previousNode(t);
  base.host.create = true;
  assert.equal(base.ledger.coord.topics, undefined);
  const newer = await phone(t, base);
  assert.equal(newer.active().context.coordTopics, undefined);
  await dispatch(base, newer);
  assert.equal(newer.snapshot().goals.length, 1);
  assert.deepEqual(newer.topics(), []);
  for (const peer of [old, newer]) assert.ok(!peer.calls.some(c => c.method === 'bot/coord/topic' || c.args.across));
});

test('T09 手机与节点双向签名后协商话题，P4 客户端继续只读发起处', async t => {
  const f = await fixture(t);
  const p = await phone(t, f);
  assert.equal(p.active().context.coordTopics, true);
  assert.ok(p.active().context.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS));
  const key = await dispatch(f, p);
  const { topicThreadId } = await p.rpc('bot/coord/topic', key);
  assert.ok(isBotCoordTopicId(topicThreadId));
  const old = await f.connect();
  assert.equal(old.context.coordTopics, undefined);
  assert.equal(old.context.threadsSummary.totalCount, 1);
  const list = await old.rpc('bot/thread/list', { includeArchived: true });
  assert.deepEqual(list.value.threads.map(th => th.threadId), [f.threadId]);
  assert.deepEqual((await coord(old, 'bot/coord/get', key)).goal, p.snapshot().goals[0].goal);
  assert.equal((await old.rpc('bot/coord/topic', key)).ok, false);
  assert.equal((await old.rpc('bot/coord/list', { threadId: f.threadId, across: true })).ok, false);
  assert.equal(JSON.stringify(old.frames).includes(topicThreadId), false);
});

test('T09 关闭话题能力保留原卡和本人确认，查看和补读不调用新方法', async t => {
  const f = await fixture(t);
  f.config.dshDispatch.coordTopics = false;
  const p = await phone(t, f);
  assert.equal(p.active().context.coordTopics, undefined);
  await dispatch(f, p);
  const ui = mount(p);
  await approve(p, ui);
  assert.equal(ui.card().some(n => /查看任务话题/.test(n.props.label)), false);
  assert.equal(p.calls.some(c => c.method === 'bot/coord/topic' || c.args.across), false);
  assert.deepEqual([p.topics().length, f.creates.length, f.sends.length, f.reads.length, f.model.calls.length], [0, 1, 1, 1, 1]);
});

for (const dynamic of [false, true]) test(`T09 单有长期跟进措辞而无派发委托，不登记也不建话题（${dynamic ? '动态' : '静态'}）`, async t => {
  const f = await fixture(t, dynamic ? { p2: { dynamic: true } } : undefined);
  const p = await phone(t, f);
  f.model.plan = [['bot_dsh_dispatch', { action: 'create_and_send', hostId: f.hostId, workspaceId: 'ws', instruction: '修复表格适配' }]];
  mount(p).send('请长期跟进表格适配，分阶段汇报');
  await waitFor(() => f.model.calls.length > 0 && !p.active().streaming && !p.active().inFlightRequest);
  await p.store.coord.refresh();
  assert.equal(f.model.calls.some(call => call.tools.includes('bot_dsh_dispatch')), false);
  assert.deepEqual(p.active().pendingConfirmations, []);
  assert.equal(p.calls.filter(c => c.method === 'bot/confirm/respond').length, 0);
  assert.deepEqual(p.snapshot().goals, []);
  assert.deepEqual(p.snapshot().pending, []);
  assert.deepEqual((await p.store.refreshThreads()).map(t => t.threadId), [f.threadId]);
  assert.deepEqual([f.creates.length, f.sends.length, f.reads.length], [0, 0, 0]);
});

for (const mode of ['短任务', '停用自动创建', '话题满额']) test(`T09 ${mode}留在原处，多次读取不补建`, async t => {
  const f = await fixture(t);
  if (mode === '停用自动创建') f.config.dshDispatch.autoCreateTopics = false;
  if (mode === '话题满额') f.config.threads = { maxPerBot: 1 };
  const p = await phone(t, f);
  const key = await dispatch(f, p, mode === '短任务' ? '请用普通派发新建会话，修复表格适配' : long);
  f.config.dshDispatch.autoCreateTopics = true;
  f.config.threads = { maxPerBot: 10 };
  for (let i = 0; i < 2; i++) {
    await p.store.openCoordTopic(key.threadId, key.goalId);
    assert.equal(p.center().link.originThreadId, f.threadId);
    assert.equal(p.center().link.topicThreadId, undefined);
    assert.deepEqual(p.center().detail.events, p.snapshot().goals[0].events);
  }
  const ui = mount(p);
  assert.match(ui.text(ui.panel()), /在发起话题跟进 · 只读/);
  assert.deepEqual((await p.store.refreshThreads({ includeArchived: true })).map(t => t.threadId), [f.threadId]);
  assert.deepEqual(nonReads(p), ['bot/turn/send']);
  assert.deepEqual([f.creates.length, f.sends.length, f.model.calls.length], [0, 0, 1]);
});

test('T09/T12 任务话题不继承聊天写权限，切空间和撤权后原 ID 与不存在 ID 不可区分', async t => {
  const f = await fixture(t);
  const p = await phone(t, f);
  const key = await dispatch(f, p);
  await p.store.openCoordTopic(key.threadId, key.goalId);
  const { topicThreadId: threadId } = p.center().link;
  assert.ok(isBotCoordTopicId(threadId));
  await p.store.refreshThreads();
  await p.cache.flush();
  assert.equal(JSON.stringify([...p.storage.map]).includes(threadId), false);
  assert.equal(await p.store.selectThread(threadId), false);
  assert.equal(await p.store.refreshPushThread(threadId, () => true), false);
  assert.equal(p.active().activeThreadId, f.threadId);
  const denied = { code: 'permission/denied' };
  await assert.rejects(p.rpc('bot/turn/send', { threadId, requestId: 'req_forbidden', text: '重复发送' }), denied);
  await assert.rejects(p.rpc('bot/history', { threadId }), denied);
  await assert.rejects(p.rpc('bot/thread/clear', { threadId }), denied);
  const checkHidden = async () => {
    const missing = { ...key, goalId: `g_${'0'.repeat(32)}` };
    for (const method of ['bot/coord/topic', 'bot/coord/get']) {
      const error = await p.rpc(method, key).catch(e => e);
      assert.equal(error.code, 'permission/denied');
      await assert.rejects(p.rpc(method, missing), { code: error.code, message: error.message });
    }
    await p.store.openCoordCenter();
    assert.deepEqual(p.center().goals, []);
    assert.equal(p.center().error, undefined);
    await p.store.refreshThreads({ includeArchived: true });
    assert.deepEqual(p.topics(), []);
    await assert.rejects(p.rpc('bot/thread/update', { threadId, pinned: true }), denied);
  };
  const space = f.config.skills.managedSpaces[0];
  space.spaceId = `space_${'b'.repeat(32)}`;
  await checkHidden();
  space.spaceId = f.spaceId;
  await p.store.openCoordTopic(threadId);
  assert.equal(p.center().link.topicThreadId, threadId);
  await p.store.dshConnection(p.active().context, { action: 'toggle', botEnabled: false });
  assert.equal(p.center(), null);
  assert.equal(p.snapshot(), null);
  assert.deepEqual(p.topics(), []);
  assert.equal(p.store.supportsCoordTopics(), false);
  await p.store.dshConnection(p.active().context, { action: 'toggle', botEnabled: true });
  await checkHidden();
  assert.deepEqual([f.creates.length, f.sends.length, f.model.calls.length], [0, 0, 1]);
});

test('T12 原卡先因撤权清空，后到的节点失效通知仍须清除任务话题和详情', async t => {
  const f = await fixture(t);
  const p = await phone(t, f);
  const key = await dispatch(f, p);
  await p.store.refreshThreads();
  await p.store.openCoordTopic(key.threadId, key.goalId);
  assert.equal(p.center().link.topicThreadId, p.topics()[0].threadId);
  assert.ok(p.center().detail);
  f.toggleOff();
  await p.store.coord.refresh();
  assert.equal(p.snapshot(), null);
  await f.server.enforcePolicyNow();
  // Complete two round trips behind the invalidation without updating the store ourselves.
  for (let i = 0; i < 2; i++) {
    const state = await p.rpc('bot/dsh/connection', { action: 'list' });
    assert.equal(state.botEnabled, false);
  }
  assert.equal(p.store.supportsCoordTopics(), false);
  assert.equal(p.center(), null);
  assert.deepEqual(p.topics(), []);
  assert.equal(p.active().activeThreadId, f.threadId);
  assert.deepEqual([f.creates.length, f.sends.length, f.model.calls.length], [0, 0, 1]);
});

async function archived(t) {
  const f = await fixture(t);
  const p = await phone(t, f);
  const key = await dispatch(f, p);
  const ui = mount(p);
  const timeline = await approve(p, ui);
  const { coord: ledger } = f.ledger;
  const row = ledger.row(timeline.items[0].itemId);
  const view = { ...f.scope, visible: item => item.itemId === row.itemId };
  const completedAt = Math.max(row.updatedAt, f.now) + 1;
  const due = completedAt + 7 * 86_400_000;
  assert.deepEqual(ledger.topics.preview(view, due), []);
  // This test alone supplies an overall result. A production turn ending carries no such proof.
  assert.ok(ledger.append(row.itemId, { revision: row.sourceRevision + 1, runId: row.runId, kind: 'final',
    at: completedAt, evidenceRef: 'fixture-proof', execution: 'succeeded', summary: '隔离验证已完成' }));
  await p.store.coord.refresh();
  const events = p.snapshot().goals[0].events;
  assert.equal(events.at(-1).kind, 'final');
  assert.deepEqual(ledger.topics.preview(view, due - 1), []);
  const candidates = ledger.topics.preview(view, due);
  assert.equal(candidates.length, 1);
  assert.ok(ledger.topics.archive(view, candidates[0], due));
  await p.store.refreshThreads({ includeArchived: true });
  const [topic] = p.topics();
  assert.equal(topic.archived, true);
  p.calls.length = 0;
  await p.store.openCoordTopic(topic.threadId);
  assert.equal(p.center().link.archived, true);
  assert.equal(p.center().link.goalId, key.goalId);
  assert.match(ui.text(ui.panel()), /已归档 · 只读/);
  assert.match(ui.text(ui.panel()), /隔离验证已完成/);
  assert.deepEqual(p.center().detail.events, events);
  assert.deepEqual(nonReads(p), []);
  return { f, p, ui, topic, key, events };
}

test('T10 继续跟进回执丢失，本连接只读核实原话题，不重派', async t => {
  const { f, p, ui, topic, key, events } = await archived(t);
  const context = p.active().context;
  p.calls.length = 0;
  p.drop('bot/thread/update');
  await ui.press(ui.panel(), /^继续跟进$/);
  assert.equal(p.lost.length, 1);
  assert.equal(p.lost[0].thread.threadId, topic.threadId);
  assert.equal(p.lost[0].thread.archived, false);
  assert.equal(p.active().context, context);
  assert.equal(p.center().link.archived, false);
  assert.equal(p.center().link.topicThreadId, topic.threadId);
  assert.equal(p.center().link.goalId, key.goalId);
  assert.deepEqual(p.center().detail.events, events);
  assert.equal(p.topics().find(t => t.threadId === topic.threadId).archived, false);
  assert.doesNotMatch(ui.text(ui.panel()), /已归档/);
  assert.deepEqual(p.calls.map(c => c.method), ['bot/thread/update', 'bot/thread/list', 'bot/coord/topic',
    'bot/coord/get', 'bot/coord/events']);
  assert.deepEqual(p.calls[0].args, { threadId: topic.threadId, archived: false });
  assert.deepEqual([f.creates.length, f.sends.length, f.reads.length, f.model.calls.length], [1, 1, 1, 1]);
  t.diagnostic('回执丢失后写入 1 次，列表、关联、详情、事件各读 1 次。全程创建、发送、主机观察、模型各 1 次。');
});

test('T10 运行中无到期项，合成终态归档后面板只读，继续跟进复用原话题和原事件', async t => {
  const { f, p, ui, topic, key, events } = await archived(t);
  const peer = await phone(t, f);
  await peer.store.openCoordTopic(topic.threadId);
  assert.equal(peer.center().link.archived, true);
  ui.press(ui.panel(), /^继续跟进$/);
  await waitFor(() => p.center()?.link?.archived === false);
  await waitFor(() => peer.center()?.link?.archived === false);
  assert.deepEqual(peer.center().detail.events, events);
  assert.deepEqual(nonReads(p), ['bot/thread/update']);
  assert.equal(p.center().link.topicThreadId, topic.threadId);
  assert.deepEqual(p.center().detail.events, events);
  assert.equal(p.active().activeThreadId, f.threadId);
  await p.store.deleteThread(topic.threadId);
  await waitFor(() => !peer.center() && !peer.topics().length);
  await p.store.openCoordTopic(key.threadId, key.goalId);
  assert.equal(p.center().link.topicThreadId, undefined);
  assert.deepEqual(p.center().detail.events, events);
  assert.deepEqual(p.topics(), []);
  assert.deepEqual([f.creates.length, f.sends.length, f.model.calls.length], [1, 1, 1]);
});

test('T09/T31 新话题摘要及关联响应丢失，切换普通话题后用聊天输入框补读同一目标', async t => {
  const f = await fixture(t);
  const p = await phone(t, f);
  await p.store.refreshThreads();
  p.drop('bot/thread/list');
  const key = await dispatch(f, p);
  await waitFor(() => p.lost.length === 1);
  const [topic] = p.lost[0].threads.filter(th => isBotCoordTopicId(th.threadId));
  assert.ok(topic);
  assert.equal(p.snapshot().goals[0].goal.goalId, key.goalId);
  const another = await dispatch(f, p, long.replace('表格适配', '首页回归'));
  const other = await p.store.createThread('日常');
  assert.equal(p.active().activeThreadId, other.threadId);
  await p.idle();
  await p.store.refreshThreads();
  assert.equal(p.topics().length, 2);
  assert.deepEqual(p.topics().find(t => t.threadId === topic.threadId), topic);
  const ui = mount(p);
  const ask = async text => {
    p.store.closeCoordCenter();
    ui.send(text);
    await p.loaded();
    return ui.text(ui.panel());
  };
  p.calls.length = 0;
  const named = '刚刚让你安排的表格适配做完了吗？';
  p.drop('bot/coord/topic');
  assert.match(await ask(named), /暂时无法核实/);
  assert.equal(p.lost[1].topicThreadId, topic.threadId);
  assert.match(await ask(named), /待处理事项/);
  assert.equal(p.center().link.topicThreadId, topic.threadId);
  const originalReturn = ui.panel().find(n => n.props.label === '回到发起话题');
  assert.equal(originalReturn.props.disabled, false);
  ui.composer().onChange('另一话题的草稿');
  assert.equal(ui.panel().find(n => n.props.label === '回到发起话题').props.disabled, true);
  await originalReturn.props.onPress();
  assert.equal(p.active().activeThreadId, other.threadId);
  assert.equal(ui.composer().value, '另一话题的草稿');
  ui.composer().onChange('');
  const ids = [key.goalId, another.goalId].sort();
  assert.match(await ask('之前那个项目现在进展怎么样？'), /请选择/);
  assert.equal(p.center().detail, undefined);
  assert.deepEqual(p.center().goals.map(g => g.goalId).sort(), ids);
  assert.match(await ask('还有哪些任务需要我确认？'), /回原入口/);
  assert.deepEqual(p.center().goals.map(g => g.goalId).sort(), ids);
  assert.match(await ask('昨天安排的几个任务完成了几个？'), /暂无可核实/);
  assert.deepEqual(p.center().goals, []);
  assert.equal(p.active().activeThreadId, other.threadId);
  assert.equal(p.snapshot().threadId, other.threadId);
  assert.deepEqual(p.snapshot().pending, []);
  assert.deepEqual(p.active().messages, []);
  assert.equal(p.calls.filter(c => c.method === 'bot/coord/list' && c.args.across).length, 5);
  for (const c of p.calls) {
    if (c.method === 'bot/coord/get' || c.method === 'bot/coord/events') assert.equal(c.args.threadId, f.threadId);
    if (c.method === 'bot/coord/topic') assert.deepEqual(c.args, { threadId: other.threadId, goalId: key.goalId });
  }
  assert.deepEqual(nonReads(p), []);
  await p.store.openCoordTopic(f.threadId, key.goalId);
  ui.press(ui.panel(), /^回到发起话题$/);
  await waitFor(() => p.snapshot()?.threadId === f.threadId && !p.snapshot().busy);
  assert.equal(p.center(), null);
  assert.equal(p.active().activeThreadId, f.threadId);
  assert.deepEqual(p.snapshot().goals.map(g => g.goal.goalId).sort(), ids);
  assert.equal(p.snapshot().pending.length, 2);
  assert.deepEqual([f.creates.length, f.sends.length, f.model.calls.length], [0, 0, 2]);
});

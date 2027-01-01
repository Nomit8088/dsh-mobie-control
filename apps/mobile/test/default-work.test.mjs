import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { initPrivateChatSettings } from '../src/chat/private-chat-variant.ts';
import { PrivateDrafts } from '../src/chat/private-draft.ts';
import { connectBotSession } from '../src/transport/bot-connection.ts';
import { createTaskHarness, sampleTrustedTime, waitFor } from './support/bot-task-harness.mjs';
import { mount } from './p5-loop-ui.mjs';

const workCaps = [p.BOT_CAP_WORK_LOOKUP, p.BOT_CAP_WORK_ENTRY, p.BOT_CAP_GITLAB_PROJECT_READ];
const base = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS];
const prefs = chat => initPrivateChatSettings({ get: async () => chat === undefined ? null
  : JSON.stringify({ chat, actions: false, dispatch: false }), set: async () => {} });

async function open(t, caps, markers, storeOptions) {
  const h = await createTaskHarness(t, { caps, storeOptions, history: () => [] });
  const threadId = p.botMainThreadId(h.botId, h.accountId);
  h.setMarkers({ threadId, threadsSummary: { activeThreadId: threadId, totalCount: 1 }, ...markers });
  h.setHandler(({ method }, ok) => {
    if (method !== 'bot/turn/send') return false;
    ok({ status: 'started', turnId: 'turn_1' });
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  assert.equal(active().connectionState, 'connected', active().lastError);
  return { ...h, active, threadId, offered: h.observedOffers[0].caps };
}

test('默认安装在实际签名连接提议工作查证和技术详情，构造选项可独立关闭', async t => {
  await prefs();
  for (const options of [undefined, { workLookup: false }, { toolTrace: false }]) {
    const { offered } = await open(t, base, {}, options);
    assert.deepEqual(offered.filter(c => workCaps.includes(c)), options?.workLookup === false ? [] : workCaps);
    assert.equal(offered.includes(p.BOT_CAP_TOOL_TRACE), options?.toolTrace !== false);
  }
});

test('构建开关分别接受缺省或 1，0 和无效值关闭', async t => {
  const work = 'EXPO_PUBLIC_CETUS_WORK_LOOKUP', trace = 'EXPO_PUBLIC_CETUS_TOOL_TRACE';
  const set = (key, value) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
  for (const key of [work, trace]) {
    const saved = process.env[key];
    t.after(() => set(key, saved));
  }
  for (const [a, b, expected] of [[undefined, undefined, [true, true]], ['0', '1', [false, true]],
    ['1', '0', [true, false]], ['true', '', [false, false]]]) {
    set(work, a); set(trace, b);
    const flags = await import(`../src/chat/private-chat-variant.ts?work=${a}&trace=${b}`);
    assert.deepEqual([flags.WORK_LOOKUP, flags.TOOL_TRACE], expected);
  }
});

for (const chat of [true, false]) test(`仅服务的私聊发送本机时区，读取本轮临时正文，不请求电脑或跨题，V2=${chat}`, async t => {
  await prefs(chat);
  t.after(() => prefs());
  const h = await open(t, [...base, p.BOT_CAP_WORK_LOOKUP], { workLookup: true });
  const { store, active, threadId, offered } = h;
  const text = '今天有哪些会议？';
  if (chat) {
    const drafts = new PrivateDrafts(store, {});
    t.after(drafts.mount());
    const scope = store.privateDraftScope();
    drafts.edit(scope, text);
    assert.equal(await drafts.send(scope), undefined);
  } else {
    const ui = mount(h);
    ui.composer().onChange(text);
    ui.composer().onSend();
    await waitFor(() => !store.preparingTurn);
  }
  const { requestId, turnId } = active().inFlightRequest;
  assert.deepEqual(h.rpcCalls.filter(r => /^bot\/(turn|work|dsh|coord)\//.test(r.method)), [
    { method: 'bot/turn/send', args: { requestId, text, threadId, workContext: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } } },
  ]);
  assert.ok(offered.includes(p.BOT_CAP_WORK_LOOKUP));
  assert.equal(offered.includes(p.BOT_CAP_TOOL_TRACE), chat);
  assert.equal(store.supportsCoordTopics(), false);
  const [socket] = h.activeSockets;
  socket.send(p.encodeBotFrame({ t: 'bot/turn/terminal', threadId, turnId, requestId, seq: 1, status: 'completed',
    assistantMessageId: `read:${turnId}`, text: 'CALENDAR_LIVE_ONLY', finishedAt: Date.now() }));
  await waitFor(() => !active().inFlightRequest);
  assert.equal(active().messages.at(-1).text, 'CALENDAR_LIVE_ONLY');
  assert.equal(store.work.getSnapshot(), null);
  store.setForeground(false);
  assert.doesNotMatch(JSON.stringify([store.getSnapshot(), [...h.storage.map]]), /CALENDAR_LIVE_ONLY/);
});

test('仅服务连接不允许电脑快查、原序追问或跨题取数', async t => {
  const h = await open(t, [...base, p.BOT_CAP_WORK_LOOKUP], { workLookup: true });
  const { connection } = h.store;
  await assert.rejects(h.store.dshConnection(connection.context, { action: 'list' }), { code: 'capability/unavailable' });
  assert.equal(h.store.personalContext(), null);
  for (const scope of ['current', 'visible']) {
    await assert.rejects(connection.rpc('bot/work/lookup', { schemaVersion: 1, requestId: 'Q', threadId: h.threadId,
      timeZone: 'UTC', query: { need: 'status', scope } }), { code: 'capability/unavailable' });
  }
  await assert.rejects(connection.rpc('bot/turn/send', { requestId: 'R', text: '第二个呢', threadId: h.threadId,
    workContext: { timeZone: 'UTC', viewRef: 'V', ordinal: 2 } }), { code: 'capability/unavailable' });
  assert.ok(!h.rpcCalls.some(r => /^bot\/(work|turn|dsh)\//.test(r.method)));
});

test('仍有协调视图但无授权主机时，保留本题时区，不发电脑快查', async t => {
  const h = await open(t, [...base, p.BOT_CAP_WORK_LOOKUP, p.BOT_CAP_COORD_VIEW, p.BOT_CAP_DSH_DISPATCH],
    { workLookup: true, coordView: true, dshDispatch: true });
  h.store.updateActive(a => ({ ...a, dshAccess: { context: a.context, hosts: new Set() } }));
  const text = '刚才那个任务怎么样了？';
  assert.equal(h.store.tryCoordQuery(text), false);
  assert.ok((await h.store.sendMessage(text)).ok);
  assert.ok(!h.rpcCalls.some(r => r.method === 'bot/work/lookup'));
  assert.deepEqual(h.rpcCalls.find(r => r.method === 'bot/turn/send').args.workContext,
    { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
});

test('工作能力不能改变受管空间、另选模型或显式关闭后的普通发送', async t => {
  for (const mode of ['managed', 'override', 'disabled']) {
    const h = await open(t, [...base, p.BOT_CAP_WORK_LOOKUP, p.BOT_CAP_MANAGED_SKILLS],
      { workLookup: true, ...(mode === 'managed' && { managedSkillSpaceId: `space_${'a'.repeat(32)}` }) },
      mode === 'disabled' ? { workLookup: false } : undefined);
    const result = await h.store.sendMessage('今天有哪些会议？', mode === 'override' ? { modelOverride: 'deepseek-chat' } : {});
    assert.equal(result.ok, true, result.message);
    assert.ok(!('workContext' in h.rpcCalls.find(r => r.method === 'bot/turn/send').args));
  }
});

test('旧节点和能力名回显保留原发送参数，不能请求查证、项目范围或技术详情', async t => {
  for (const caps of [base, [...base, ...workCaps, p.BOT_CAP_TOOL_TRACE, p.BOT_CAP_GITLAB_CONNECTION]]) {
    const h = await open(t, caps, {});
    const { connection } = h.store;
    assert.ok((await h.store.sendMessage('今天有哪些会议？')).ok);
    const sent = h.rpcCalls.filter(r => r.method === 'bot/turn/send');
    assert.equal(sent.length, 1);
    assert.equal('workContext' in sent[0].args, false);
    for (const [method, args] of [['bot/work/lookup', { schemaVersion: 1, requestId: 'Q', threadId: h.threadId,
      timeZone: 'UTC', query: { need: 'status' } }], ['bot/gitlab/connection', { action: 'get_project_scope', instanceId: 'a'.repeat(32) }],
    ['bot/private/toolTrace', { schemaVersion: 1, threadId: h.threadId, turnId: 'turn_1' }]]) {
      await assert.rejects(connection.rpc(method, args), { code: 'capability/unavailable' });
      assert.ok(!h.rpcCalls.some(r => r.method === method));
    }
  }
});

test('群聊连接即使传入私聊接收器也不提议工作查证或技术详情', async t => {
  const h = await createTaskHarness(t, { caps: base, markers: {} });
  const { value } = await h.account.connectBot(h);
  const conn = await connectBotSession({ ...value, generation: h.account.currentGeneration(), isCurrent: () => true,
    publicTransport: h.publicTransport, crypto: h.crypto, time: sampleTrustedTime, groups: true, toolTrace: true,
    onPush: assert.fail, onWorkView: assert.fail, onClosed() {} });
  t.after(() => conn.close());
  assert.deepEqual(conn.offeredCaps.filter(c => [...workCaps, p.BOT_CAP_TOOL_TRACE].includes(c)), []);
});

import assert from 'node:assert/strict';
import { randomBytes, sign } from 'node:crypto';
import test from 'node:test';
import { setup } from '../../../packages/bot-runtime/test/p4-fixture.mjs';
import { PrivateDrafts } from '../src/chat/private-draft.ts';
import { BotCache } from '../src/store/bot-cache.ts';
import { BotStore } from '../src/store/bot-store.ts';
import { createNodePublicWssTransport } from '../src/transport/public-wss-node.ts';
import { mount } from './p5-loop-ui.mjs';
import { createMemoryStore, waitFor } from './support/bot-task-harness.mjs';
import { handoffPhone } from './work-handoff-fixture.mjs';

const first = '昨晚让小研打的包好了没？', next = '刚才小研那个包发我看一下。';
const missing = '小财昨天那个分析做完没？', count = '小研手上还有几件事？';
const file = '研究版安装包-J.apk';

// Same phone, Gateway and login. Separate signed policies, node keys, Bot ledgers, leases and sockets.
async function pair(t, { legacy = false, twin = false, previous = false } = {}) {
  const wall = Date.now, midnight = new Date();
  midnight.setHours(23, 59, 45, 0);
  let offset = midnight.getTime() - wall();
  t.mock.method(Date, 'now', () => wall() + offset);
  const source = await handoffPhone(t);
  source.files.push({ name: file, text: 'isolated package bytes' });
  const task = await source.seed('制作研究版安装包');
  assert.equal(task.result, 'succeeded');
  source.store.closeBot();
  source.advanceServerTime(20_000);
  offset += 20_000;
  if (legacy) source.config.readToolTrial = { enabled: false };
  const current = await setup(t, { p2: { dynamic: true }, identity: { ...source.identity, nodeId: `bn_${'c'.repeat(32)}`, botId: 'whale' } });
  current.config.skills.managedSpaces = [];
  current.config.dshDispatch.coordTopics = true;
  if (previous) {
    const peer = await current.connect();
    current.model.reply = '知道了。';
    await current.terminal(peer, await current.send(peer, '这边的配色我选湖蓝色。'));
    peer.close();
  }
  const baseline = current.model.calls.length;
  const nodes = [current, source], leases = [], traffic = [], accepted = [], gate = {};
  const address = n => `wss://${n.binding.botId.replaceAll('_','-')}.example.com/bot/v1`;
  const bots = nodes.map(({ binding, capabilityPacks }, i) => ({ nodeId: binding.nodeId, nodeDisplayName: i ? '乙节点' : '甲节点',
    grantEpoch: binding.grantEpoch, role: 'user', presence: 'online', presenceValidForMs: 30_000,
    bot: { botId: binding.botId, displayName: i || twin ? '小研' : '小鲸', description: '', avatar: null, capabilityPacks, allowedModels: ['mock/a'] } }));
  const account = { ...source.account, listBots: async () => ({ ok: true, value: { supported: true, bots } }),
    connectBot: async ({ nodeId, botId }) => {
      leases.push(botId);
      const row = nodes.find(n => n.binding.nodeId === nodeId && n.binding.botId === botId);
      assert.ok(row);
      return { ok: true, value: { schemaVersion: 1, binding: { ...row.binding, socketUrl: address(row) }, lease: row.signedLease } };
    } };
  const crypto = { randomBytes, signText: async text => sign(null, Buffer.from(text), source.deviceKey.privateKey).toString('base64url') };
  const storage = createMemoryStore(), cache = new BotCache(storage);
  await cache.init(account.getAuthorizedSession());
  const transport = createNodePublicWssTransport({ resolveTestUrl: url => nodes.find(n => url === address(n)).url });
  const publicTransport = { ...transport, openSocket(url, options, handlers) {
    const socket = transport.openSocket(url, options, { ...handlers, onText(text) {
      const frame = JSON.parse(text);
      if (frame.t === 'bot/accepted') accepted.push(frame.context);
      if (gate.hold && url === address(source) && frame.t === 'res' && frame.value?.viewRef) {
        gate.release = () => handlers.onText(text);
        return;
      }
      handlers.onText(text);
    } });
    return { ...socket, send(text) {
      const frame = JSON.parse(text);
      if (frame.t === 'req') traffic.push({ url, method: frame.method, args: frame.args });
      socket.send(text);
    } };
  } };
  const store = new BotStore({ account, crypto, publicTransport, cache });
  t.after(() => { store.setForeground(false); store.closeBot(); });
  store.syncSession(); store.confirmRegistration({ registrationId: current.binding.registrationId, epoch: 1 }); store.setForeground(true);
  await store.refreshDirectory();
  await store.openBot(current.binding.nodeId, current.binding.botId);
  const active = () => store.getSnapshot().active;
  assert.equal(active().connectionState, 'connected', active().lastError);
  await store.dshConnection(active().context, { action:'list' });
  await waitFor(() => store.coord.getSnapshot()?.busy === false && !active().threadsLoading);
  const drafts = new PrivateDrafts(store, {});
  t.after(drafts.mount());
  const opened = [];
  const screen = { store, active: () => ({ ...active(), onOpenWorkBot: (...args) => opened.push(args) }), account };
  const ui = mount({ ...screen, variant: true }), old = mount(screen);
  const state = store.work.getSnapshot;
  async function send(text, legacyComposer = false) {
    if (legacyComposer) {
      old.composer().onChange(text);
      old.composer().onSend();
      await waitFor(() => !store.preparingTurn);
    } else {
      const scope = store.privateDraftScope();
      drafts.edit(scope, text);
      return drafts.send(scope);
    }
  }
  const show = () => ui.text(ui.view('WorkView'));
  const reads = () => traffic.filter(r => r.method === 'bot/work/lookup');
  const isolated = async () => {
    const history = await store.connection.rpc('bot/history', { threadId: current.threadId });
    if (previous) assert.match(JSON.stringify(history), /湖蓝色/);
    assert.equal(current.model.calls.length + source.model.calls.length, baseline);
    assert.equal(traffic.filter(r => r.method === 'bot/turn/send').length, 0);
    assert.ok(reads().every(r => r.url === address(source) && r.args.threadId === source.threadId));
    assert.doesNotMatch(JSON.stringify([active().messages, history, traffic.map(r=>r.args)]), /研究版|小研|小财|那个包|几件事|isolated package/);
    // The pre-existing local directory stores Bot names, never a query or its response.
    assert.doesNotMatch(JSON.stringify([...storage.map]), /研究版|小财|那个包|几件事|isolated package|昨晚让|现在呢/);
    assert.deepEqual(traffic.filter(r => r.url === address(source)), reads());
    assert.doesNotMatch(JSON.stringify(reads()), /whale|湖蓝色/);
    assert.equal(source.bridge.filter(r => r.method === 'dispatch/send').length, 1);
  };
  return { source, current, task, bots, store, send, ui, old, opened, show, state, isolated, reads, leases, accepted, traffic, gate };
}

for (const legacy of [false, true]) test(`两台签名 Runtime，${legacy ? '旧版' : '新版'}输入只把结构化条件交给原节点，续问重验原交付`, async t => {
  const f = await pair(t, { previous:true });
  const result = await f.send(first, legacy);
  assert.equal(result, undefined);
  assert.match(f.show(), /小研.*研究版安装包-J.apk/s);
  const initial = f.state().view;
  assert.equal(initial.items[0].artifact, 'declared');
  assert.notEqual(f.accepted[0].bindingId, f.accepted[1].bindingId);
  assert.notEqual(f.accepted[0].leaseId, f.accepted[1].leaseId);
  assert.deepEqual(f.reads()[0].args.query, {need:'status', period:{day:'yesterday',basis:'assigned'}, hint:'包'});
  await f.send(next, legacy);
  assert.match(f.show(), /研究版安装包-J.apk/);
  assert.equal(f.reads()[1].args.viewRef, initial.viewRef);
  assert.equal(f.reads()[1].args.ordinal, 1);
  assert.equal(f.reads()[1].args.query.need, 'artifact');
  // A fresh successful inspection is sufficient for the declaration, never for permission to open the file.
  const checks = f.source.bridge.filter(r => r.method === 'dispatch/inspect');
  assert.ok(checks.length);
  assert.ok(checks.every(r => r.args.dispatchId === f.task.dispatchId && r.args.attemptId === f.task.attemptId));
  const screen = legacy ? f.old : f.ui;
  screen.press(screen.view('WorkView'), /^回原 Bot 查看$/);
  assert.deepEqual(f.opened, [[f.source.binding.nodeId, f.source.binding.botId]]);
  await f.send('现在呢？', legacy);
  assert.match(f.show(), /研究版安装包-J.apk/);
  assert.equal(f.accepted.length, 2);
  await f.isolated();
  const [nodeId, botId] = f.opened[0];
  await f.store.openBot(nodeId, botId);
  assert.equal(f.store.getSnapshot().active?.context?.botId, f.source.binding.botId);
  assert.equal(f.state(), null);
});

test('未授权的来源和其后续不投给当前 Bot，重名先选，失权立即清卡', async t => {
  const f = await pair(t, { twin:true });
  assert.ok(await f.send(missing));
  assert.ok(await f.send('现在呢？'));
  assert.equal(await f.send(count), undefined);
  assert.equal(f.state().options.length, 2);
  assert.deepEqual(f.leases, ['whale']);
  assert.equal(f.reads().length, 0);
  f.ui.press(f.ui.view('WorkView'), /乙节点/);
  await waitFor(() => f.state()?.view);
  assert.match(f.show(), /小研.*研究版安装包-J.apk/s);
  const old = f.state();
  f.bots.pop();
  await f.store.refreshDirectory();
  assert.equal(f.state(), null);
  await f.store.openWorkEntry(old, 0, assert.fail);
  assert.ok(await f.send('发我看看'));
  assert.equal(f.reads().length, 1);
  await f.isolated();
});

test('旧来源无能力时不查、不改投，保留本人回原 Bot 入口', async t => {
  const f = await pair(t, {legacy:true});
  assert.equal(await f.send(first), undefined);
  assert.match(f.show(), /原 Bot/);
  const opened = [];
  await f.store.openWorkEntry(f.state(), 0, (...args) => opened.push(args));
  assert.deepEqual(opened, [[f.source.binding.nodeId, f.source.binding.botId]]);
  assert.ok(await f.send('现在呢？'));
  assert.equal(f.reads().length, 0);
  await f.isolated();
});

for (const change of ['切题','换号','换登记','撤权','退后台']) test(`原来源签名查证已回包，${change}后迟到的首帧不能恢复卡片`, async t => {
  const f = await pair(t);
  await f.send(first);
  assert.match(f.show(), /研究版安装包/);
  const card = f.state();
  f.gate.hold = true;
  const pending = f.send(next);
  await waitFor(() => f.gate.release);
  const {store, current} = f;
  if (change === '切题') {
    const {botId,accountId} = current.scope;
    const {threadId} = current.ledger.threads.createThread(botId,accountId,'other123456789');
    assert.ok(await store.selectThread(threadId));
  } else if (change === '换号') store.invalidate();
  else if (change === '换登记') store.confirmRegistration({registrationId:current.binding.registrationId, epoch:2});
  else if (change === '退后台') store.setForeground(false);
  else { f.bots.pop(); await store.refreshDirectory(); }
  assert.equal(f.state(),null);
  f.gate.release();
  await pending;
  await store.openWorkEntry(card,0,assert.fail);
  assert.equal(f.state(),null);
  assert.ok(!JSON.stringify(store.getSnapshot()).includes(file));
  assert.equal(f.reads().length,2);
  assert.equal(current.model.calls.length + f.source.model.calls.length,0);
});

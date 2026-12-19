import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { BotCoordStore } from '../src/store/bot-coord.ts';
import { metrics } from '../src/ui/codex/palette.ts';
import { setup, coord } from '../../../packages/bot-runtime/test/p4-fixture.mjs';
import { CoordService } from '../../../packages/bot-runtime/lib/coord-service.js';

const decide = 'bot/dispatch/decide';
const source = readFileSync(new URL('../src/ui/codex/BotCoordCard.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} });

// Exercise the component's actual button handlers. Only native rendering and React hooks are substituted.
function mount(store) {
  const state = [], exports = {};
  let cursor;
  const jsx = (type, props, key) => ({ type, props, key });
  const modules = {
    react: { useEffect() {}, useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial;
      return [state[i], next => { state[i] = next; }];
    } },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', View: 'View', Keyboard: { dismiss() {} } },
    './tokens.ts': { metrics, useCodexColors: () => ({}), useCodexFonts: () => metrics.font },
    './Primitives.tsx': { ActionButton: 'Button', Card: 'Card', Hint: 'Hint', text() {} },
    './Sheet.tsx': { CodexSheet: 'Sheet' },
  };
  compileFunction(outputText, ['require', 'exports'])(name => modules[name], exports);
  const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
  function render() {
    cursor = 0;
    const snapshot = store.getSnapshot();
    return nodes(exports.BotCoordCard({ store, snapshot, pending: snapshot.pending, bottomInset: 0 }));
  }
  const text = rows => rows.filter(n => n.type === 'Hint' || n.type === 'Text').map(n => [n.props.children].flat().join('')).join('\n');
  const press = (label, key) => {
    const tree = render();
    const target = key ? nodes(tree.find(n => n.type === 'Card' && n.key === key)) : tree;
    const button = target.find(n => n.type === 'Button' && label.test(n.props.label));
    assert.ok(button && !button.props.disabled, `找不到可用按钮 ${label}`);
    button.props.onPress();
  };
  const entry = () => {
    const tree = render();
    assert.equal(tree.find(n => n.type === 'Sheet').props.visible, false);
    const { label, accessibilityLabel } = tree.find(n => n.type === 'Button').props;
    return { label, accessibilityLabel };
  };
  const close = () => render().find(n => n.type === 'Sheet').props.onClose();
  return { press, close, entry, text: () => text(render()), banner: () => text(render().filter(n => n.props.accessibilityLiveRegion)),
    goal: key => text(nodes(render().find(n => n.type === 'Card' && n.key === key))) };
}

async function fixture(t, { create = false, lostReply = false, multiple = false } = {}) {
  const f = await setup(t);
  f.host.create = create;
  const client = await f.connect();
  const first = await f.detach(client);
  if (multiple) assert.equal((await f.dispatch(client)).t, 'bot/turn/terminal');
  const decisions = [];
  let operations = 0;
  const store = new BotCoordStore({ now: () => f.now, current: () => true, operationId: async () => `op_card_${++operations}` });
  const connection = peer => ({ context: peer.context, isOpen: () => peer.ws.readyState === 1, async rpc(method, args) {
    const reply = await coord(peer, method, args);
    if (method === decide) {
      decisions.push({ args, reply });
      if (lostReply) throw Error('drop the reply after commit');
    }
    return reply;
  } });
  t.after(() => store.clear());
  const snapshot = store.getSnapshot;
  const idle = () => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { stop(); reject(Error('卡片未完成刷新')); }, 5000);
    const check = () => {
      if (snapshot()?.busy !== false) return;
      stop();
      clearTimeout(timeout);
      resolve();
    };
    const stop = store.subscribe(check);
    check();
  });
  const active = context => ({ context, nodeId: context.nodeId, botId: context.botId, activeThreadId: f.threadId,
    dshAccess: { context, hosts: new Set([f.hostId]) }, connectionState: 'connected' });
  const bind = async peer => {
    store.bind(active(peer.context), connection(peer));
    await idle();
  };
  await bind(client);
  const ui = mount(store);
  ui.press(/^普通派发待确认/);
  await idle();
  assert.equal(snapshot().pending.length, multiple ? 2 : 1);
  const calls = f.model.calls.length;
  const terminals = () => client.frames.filter(x => x.t === 'bot/turn/terminal').length;
  const turns = terminals();
  async function submit(card, approved) {
    const before = decisions.length;
    if (approved) ui.press(/^允许本次派发$/, card.confirmId);
    ui.press(approved ? /再次点击/ : /^拒绝派发$/, card.confirmId);
    await idle();
    assert.equal(decisions.length, before + 1);
    assert.equal(decisions.at(-1).args.confirmId, card.confirmId);
    assert.equal(decisions.at(-1).reply.state, approved ? 'claimed' : 'denied');
  }
  async function refresh() {
    await store.refresh();
    await store.refresh();
    assert.equal(snapshot().error, undefined);
    assert.equal(f.model.calls.length, calls);
    assert.equal(terminals(), turns);
  }
  const items = () => snapshot().goals.flatMap(g => g.items);
  // Only the node knows the original item binding. This lookup never supplies data to the App.
  const original = card => items().find(item => f.ledger.coord.row(item.itemId).sourceMessageId === `user:${card.turnId}`);
  const goalText = card => ui.goal(f.ledger.coord.row(original(card).itemId).goalId);
  async function reconnect() {
    store.bind({ ...active(client.context), connectionState: 'offline', offlineReadOnly: true }, null);
    client.close();
    assert.match(ui.entry().accessibilityLabel, /离线只读/);
    await bind(await f.connect());
  }
  return { f, client, first, ui, decisions, submit, refresh, original, snapshot, goalText, reconnect, idle };
}

for (const create of [false, true]) for (const [scenario, kind, offline, expected, detail] of [
  ['立即核实', 'running', false, /本话题跟进|运行中|原请求执行中|已受理/, '已受理 · 运行中'],
  ['离线恢复', 'running', true, /本话题跟进|运行中|原请求执行中|已受理/, '已受理 · 运行中'],
  ['持续离线', 'running', true, /异常 · 投递结果待核实/, '投递待核实 · 结果待核实'],
  ['执行失败', 'failed', false, /异常 · 本轮执行失败/, '已受理 · 执行失败'],
  ['单轮结束', 'turn_end', false, /本轮已结束，任务结果待核实/, '已受理 · 结果待核实'],
]) test(`T31 收起摘要 · ${create ? '新建' : '续发'}丢回执 · ${scenario}`, async t => {
  // Advance only the signed fixture's coordinator. Keep the original observe RPC and its cooldown.
  let service, peer, offset = 0;
  const rpc = CoordService.prototype.rpc;
  t.mock.method(CoordService.prototype, 'rpc', function (conn, ...args) {
    if (!service) {
      service = this;
      const clock = this.now;
      this.now = () => clock() + offset;
    }
    peer = conn;
    return rpc.call(this, conn, ...args);
  });
  const { f, ui, first, submit, refresh, reconnect, snapshot, original, decisions, idle } = await fixture(t, { create });
  const { itemId } = original(first);
  const { requestId, goalId } = f.ledger.coord.row(itemId);
  const calls = f.model.calls.length;
  assert.equal(calls, 1);
  Object.assign(f.host, { loseReceipt: true, offline, kind });
  await submit(first, true);
  if (offline) {
    assert.equal(original(first).delivery, 'unknown');
    assert.equal(original(first).freshness, 'offline');
    assert.equal(f.reads.length, 1);
    f.host.offline = scenario === '持续离线';
    offset += 21_000;
    service.tick([peer]);
    await new Promise(resolve => setImmediate(resolve));
  }
  const unresolved = f.host.offline;
  const seq = create ? 4 : 3;
  const outputs = [];
  let history;
  for (let pass = 0; pass < 2; pass++) {
    if (pass) {
      await reconnect();
      ui.press(/./);
      await idle();
    }
    await refresh();
    const item = original(first);
    assert.equal(item.itemId, itemId);
    assert.equal(item.delivery, unresolved ? 'unknown' : 'accepted');
    assert.equal(item.execution, unresolved || kind === 'turn_end' ? 'unknown' : kind);
    assert.equal(item.freshness, unresolved ? 'offline' : 'current');
    const { goal, events } = snapshot().goals.find(x => x.goal.goalId === goalId);
    assert.equal(goal.completedAt, undefined);
    assert.deepEqual(events.filter(e => e.seq >= seq).map(e => [e.itemId, e.seq, e.kind]), [
      [itemId, seq, 'failure'],
      ...(unresolved ? [] : [[itemId, seq + 1, { running: 'progress', failed: 'failure', turn_end: 'closed' }[kind]]]),
    ]);
    if (pass) assert.deepEqual(events, history);
    else history = structuredClone(events);
    assert.equal(events.at(-1).revision, item.revision);
    assert.ok(ui.goal(goalId).includes(detail));
    assert.match(ui.goal(goalId), /投递结果待核实，请在原电脑查证/);
    if (!unresolved && kind === 'running') {
      assert.equal(events.at(-1).summary, '原请求执行中');
      assert.match(ui.goal(goalId), /原请求执行中/);
    }
    ui.close();
    outputs.push(ui.entry());
  }
  assert.deepEqual(outputs[0], outputs[1]);
  assert.equal(outputs[0].label, outputs[0].accessibilityLabel);
  assert.equal(f.model.calls.length, calls);
  assert.equal(decisions.length, 1);
  assert.equal(f.creates.length, Number(create));
  assert.equal(f.sends.length, 1);
  const sessionId = create ? 'created' : 's1';
  assert.equal(f.sends[0].requestId, requestId);
  assert.equal(f.sends[0].sessionId, sessionId);
  assert.deepEqual(f.reads, Array(offline ? 2 : 1).fill({ requestId, sessionId }));
  const { label, accessibilityLabel } = outputs[0];
  t.diagnostic(`详情 ${detail}，入口 ${label}，读屏 ${accessibilityLabel}，查证/创建/发送/决定/模型 ${[f.reads.length,f.creates.length,f.sends.length,decisions.length,calls].join('/')}`);
  for (const text of [label, accessibilityLabel]) {
    assert.match(text, expected);
    assert.doesNotMatch(text, /执行成功|整体完成|最终结果|任务已完成/);
    if (!unresolved) assert.doesNotMatch(text, /投递.*待核实/);
  }
});

for (const [scenario, expected, writes, display] of [
  ['正常受理运行', 'accepted', 1, /已受理.*运行中/],
  ['目标失效', 'denied', 0, /失效|重新预览/],
  ['新建后发送未知', 'unknown', 1, /投递.*待核实/],
  ['本人拒绝', 'denied', 0, /已拒绝/],
  ['决定回包丢失', 'accepted', 1, /已受理.*运行中/],
]) test(`T29/T30 C 签名回环与真实卡片 · ${scenario}`, async t => {
  const create = expected === 'unknown';
  const { f, client, ui, first, decisions, submit, refresh, original, snapshot } = await fixture(t, {
    create, lostReply: scenario === '决定回包丢失',
  });
  if (scenario === '目标失效') f.session.title = '别的项目';
  if (create) Object.assign(f.host, { loseReceipt: true, offline: true });
  await submit(first, scenario !== '本人拒绝');
  await refresh();
  const item = original(first);
  assert.equal(item.delivery, expected);
  if (expected === 'accepted') assert.equal(item.execution, 'running');
  if (create) assert.equal(item.receipt.sessionId, 'created');
  assert.equal(decisions.length, 1);
  assert.deepEqual(snapshot().pending, []);
  const initial = ui.text();
  // A separate protocol probe can replay the first response. The App only performed one decision.
  assert.deepEqual(await coord(client, decide, decisions[0].args), decisions[0].reply);
  await refresh();
  assert.equal(f.creates.length, Number(create));
  assert.equal(f.sends.length, writes);
  assert.equal(decisions.length, 1);
  t.diagnostic(`${scenario} 创建 ${f.creates.length} 发送 ${f.sends.length} 投递 ${item.delivery} 执行 ${item.execution} 顶部 ${ui.banner() || '无'}`);
  for (const text of [initial, ui.text()]) {
    assert.match(text, display);
    assert.doesNotMatch(text, /等待投递回执/);
    if (scenario === '目标失效') assert.doesNotMatch(text, /已拒绝|本人拒绝/);
  }
});

for (const multiple of [false, true]) test(`T30 C 签名回环 · ${multiple ? '同名同会话多卡交错' : '服务端仍在认领'}`, async t => {
  const { f, first, ui, decisions, submit, refresh, original, snapshot, goalText } = await fixture(t, { multiple });
  const second = snapshot().pending.find(card => card.confirmId !== first.confirmId);
  const gate = Promise.withResolvers();
  f.host.holdSend = () => gate.promise;
  try {
    await submit(first, true);
    await refresh();
    assert.equal(original(first).delivery, 'sending');
    assert.match(goalText(first), /发送中/);
    assert.doesNotMatch(ui.banner(), /已受理|已拒绝|已完成/);
    if (multiple) {
      assert.equal(second.preview.sessionId, first.preview.sessionId);
      assert.equal(second.preview.title, first.preview.title);
      assert.equal(original(second).delivery, 'prepared');
      await submit(second, false);
      await refresh();
      assert.equal(original(first).delivery, 'sending');
      assert.equal(original(second).delivery, 'denied');
      assert.match(goalText(first), /发送中/);
      assert.doesNotMatch(goalText(first), /已拒绝/);
      assert.match(goalText(second), /已拒绝/);
      assert.doesNotMatch(goalText(second), /发送中|已受理/);
      assert.doesNotMatch(ui.banner(), /已受理|等待投递回执/);
    }
  } finally { gate.resolve(); }
  await refresh();
  assert.equal(original(first).delivery, 'accepted');
  assert.equal(original(first).execution, 'running');
  assert.match(goalText(first), /已受理.*运行中/);
  if (multiple) {
    assert.equal(original(second).delivery, 'denied');
    assert.doesNotMatch(goalText(second), /已受理|运行中/);
  }
  assert.equal(decisions.length, multiple ? 2 : 1);
  assert.equal(f.sends.length, 1);
  assert.doesNotMatch(ui.text(), /等待投递回执/);
});

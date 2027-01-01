import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { BOT_CAP_CORE, BOT_CAP_THREADS } from '@dsh-mobile/protocol';
import { privateRecordRows } from '../src/chat/bot-reply-records.ts';
import { PrivateStepStore } from '../src/store/private-steps.ts';
import { botScrubTranscript, buildBotTranscriptRows } from '../src/ui/codex/bot-transcript.ts';
import { sourceSelection } from '../src/ui/codex/paragraph-selection.ts';
import { createTaskHarness } from './support/bot-task-harness.mjs';
import { mount } from './p5-loop-ui.mjs';

const compile = path => ts.transpileModule(readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8'), { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;
const jsx = (type, props) => ({ type, props });
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
const render = (name, react, native, modules = {}) => {
  const exports = {};
  const runtime = { react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    'react-native': { Pressable: 'Pressable', View: 'View', Text: 'Text', StyleSheet: { create: x => x }, ...native },
    './tokens.ts': { useCodexColors: () => ({}), useCodexFonts: () => ({}) }, './Primitives.tsx': { text() {} }, ...modules };
  compileFunction(compile(`ui/codex/${name}.tsx`), ['require', 'exports'])(id => runtime[id] ?? {}, exports);
  return exports[name];
};

test('开关默认开启，明确的 0 或无效参数回到原屏，输入、话题与更多的入口均能挂载', async t => {
  const flag = compileFunction(compile('chat/private-chat-variant.ts'), ['process', 'exports']);
  for (const value of ['1', '0', undefined, 'true', '']) {
    const exports = {};
    flag({ env: { EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2: value } }, exports);
    assert.equal(exports.PRIVATE_CHAT_V2, value === undefined || value === '1');
  }
  const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE, BOT_CAP_THREADS],
    markers: { threadsSummary: { activeThreadId: 'thr_main', totalCount: 1 } } });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  assert.equal(active().connectionState, 'connected');
  const old = mount({ ...h, active, variant: false });
  const modern = mount({ ...h, active, variant: true });
  assert.ok(old.get('CodexComposer').props.threadControl.onPress);
  assert.ok(!old.render().some(n => n.type === 'PrivateChatHeader'));
  assert.equal(modern.get('PrivateComposer').props.canSend, true);
  const header = modern.get('PrivateChatHeader').props;
  assert.equal(header.onTasks, undefined);
  assert.equal(header.online, true);
  header.onMore();
  assert.ok(modern.render().some(n => n.props.title === '切换话题'));
  assert.ok(!modern.render().some(n => n.type === 'CodexComposer'));
  const original = h.store.getSnapshot().active;
  h.store.updateActive(a => ({ ...a, streaming: { turnId: 'T', threadId: 'thr_main', text: '消息', tools: [], reasoning: '' } }));
  const editor = modern.get('PrivateComposer').props;
  assert.equal(editor.canSend, false);
  assert.equal(editor.canEdit, true);
  assert.equal(typeof editor.onStop, 'function');
  h.store.updateActive(() => original);
  const scope = t.mock.method(h.store, 'isApprovalInThread', (turnId, threadId) => turnId === 'own' && threadId === 'thr_main');
  h.store.updateActive(a => ({ ...a, pendingConfirmations: ['foreign', 'own'].map(turnId => ({
    confirmation: { turnId, confirmId: turnId, toolName: 'calendar' } })) }));
  const approvals = modern.get('FlatList').props.data.filter(row => row.kind === 'confirmation');
  assert.deepEqual(approvals.map(r => r.confirmId), ['own']);
  scope.mock.restore();
  h.store.updateActive(() => original);
  const secret = '不能显示在此话题';
  const request = { requestId: 'R', threadId: 'other', text: secret, outcome: 'unknown' };
  h.store.updateActive(a => ({ ...a, inFlightRequest: request, turnRecovery: { request, status: 'unknown' },
    messages: [{ role: 'user', messageId: 'local:R', createdAt: 1, text: secret }] }));
  const list = modern.get('FlatList').props;
  assert.deepEqual(list.data.map(row => row.kind), ['recovery']);
  assert.doesNotMatch(JSON.stringify(list.renderItem({ item: list.data[0], index: 0 })), /不能显示在此话题/);
});

test('V3 顶栏固定 Bot 和话题，唯一任务胶囊优先定位待处理，读屏保留动态状态', () => {
  const Header = render('PrivateChatHeader', { useCallback: fn => fn, useSyncExternalStore: (_, read) => read() }, {useWindowDimensions: () => ({ width:320,height:720 })});
  const steps = new PrivateStepStore();
  const clicks = [];
  const props = { steps, online: true, name: '较长的名称'.repeat(40), topic: '原话题', status: '回复中', turnId: 'turn',
    onPending: () => clicks.push('pending'), onThreads: () => clicks.push('threads') };
  const draw = changes => nodes(Header({ ...props, ...changes }));
  const title = options => draw(options).find(n => n.type === 'Pressable').props;
  assert.equal(draw({}).filter(n => n.type === 'Pressable').length, 3);
  assert.equal(draw({}).find(n => n.props.accessibilityLabel === '任务').props.disabled, true);
  assert.equal(title({}).accessibilityLabel, `${props.name}，原话题，在线，切换话题`);
  title({}).onPress();
  const busy = { pending: 3, busy: true, tasks: '电脑运行中', uncertain: true, onTasks() {} };
  assert.equal(draw(busy).filter(n => n.type === 'Pressable').length, 3);
  assert.deepEqual(draw(busy).filter(n => n.type === 'Text').map(n => n.props.children), [props.name, props.topic, '待处理 3']);
  assert.ok(draw({...busy, pending:0, taskCount:4}).some(n => n.props.accessibilityLabel === '任务 4'));
  assert.match(title(busy).accessibilityLabel, /3 项待确认，切换话题/);
  title(busy).onPress();
  draw(busy).find(n => n.props.accessibilityLabel === '待处理 3').props.onPress();
  draw({ ...busy, pending: 1 }).find(n => n.props.accessibilityLabel === '待处理 1').props.onPress();
  assert.deepEqual(clicks, ['threads', 'threads', 'pending', 'pending']);
  assert.equal(draw({ ...busy, online: false }).some(n => n.props.onPress === props.onPending), false);
  assert.match(title({ ...busy, pending: 0 }).accessibilityLabel, /回复中/);
  steps.progress({ turnId: 'turn', toolCallId: 'call', seq: 1, phase: 'started', toolName: 'bot_web_search' });
  assert.match(title({ ...busy, pending: 0 }).accessibilityLabel, /回复中/);
  assert.doesNotMatch(title({ ...busy, pending: 0 }).accessibilityLabel, /搜索公开资料/);
  assert.match(title({ ...busy, pending: 0, busy: false }).accessibilityLabel, /电脑运行中/);
  assert.match(title({ uncertain: true }).accessibilityLabel, /待核实/);
  assert.doesNotMatch(title({ ...busy, online: false, status: '离线只读' }).accessibilityLabel, /在线|待确认|查询|电脑/);
});

test('多轮同文、三卡乱序、跨题同号、空操作、独立停止和缺源均按真实关联去重', () => {
  const messages = new Map(['user1','reply1','user2','reply2','user3'].map((id, i) => [id,
    { role: id.startsWith('user') ? 'user' : 'assistant', messageId: id, text: '相同', createdAt: i * 1000 }]));
  const source = (turnId, sourceMessageId, sourceKind = 'user', threadId = 'A') => ({ threadId, turnId, sourceMessageId, sourceKind });
  const card = (id, n, topic, decision = 'pending') => ({ source: source(`t${n}`, `user${n}`, 'user', topic), turnId: `t${n}`, confirmId: id, decision });
  const operations = [ { source: source('t1', 'reply1', 'assistant'), steps: [], at: 1100 },
    { source: source('t2', 'reply2', 'assistant'), steps: [{}], at: 3000 },
    { source: source('stopped', 'retry', 'operation'), steps: [{}], at: 3500 },
    { source: source('t3', 'user3'), steps: [{}], at: 4000 }, { source: source('secret', 'user3', 'user', 'B'), steps: [{}] } ];
  const cards = [card('two',2), card('three',3), card('one',1, 'A', 'approved'), card('two',2), card('secret',1,'B'), card('unloaded',4)];
  const rows = buildBotTranscriptRows({ messageIds: [...messages.keys()], streaming: true, confirmationIds: ['one', 'legacy'] });
  const result = privateRecordRows(rows, messages, 'A', 't3', operations, cards, () => undefined);
  assert.deepEqual(result.filter(r => r.kind !== 'date').map(r => r.key), ['confirm:legacy','confirm:three','streaming','user3',
    'operation:stopped','confirm:two','reply2','user2','confirm:one','reply1','user1']);
  assert.equal(result.find(row => row.key === 'reply2').turnId, 't2');
  assert.equal(result.filter(r => r.kind === 'date').length, 1);
  const scrub = botScrubTranscript(result, [...messages.values()], '');
  assert.deepEqual(scrub.filter(row => row.awaitingConfirmation).map(row => row.key), ['confirm:legacy','confirm:three','confirm:two']);
  const standalone = privateRecordRows([], new Map(), 'A', undefined, [operations[2]], [], () => undefined);
  assert.deepEqual(standalone.map(r => r.key), ['operation:stopped']);
});

test('选词使用原始 UTF-16 半开区间，保留换行且不切开组合字和表情', () => {
  const source = '前\r\n**e\u0301**\r\n鲸🐋';
  assert.deepEqual(sourceSelection(source, '4,5'), { start: 5, value: 'e\u0301' });
  assert.deepEqual(sourceSelection(source, '12,8'), { start: 9, value: '\r\n鲸🐋' });
  assert.equal(sourceSelection(source, '11,12'), null);
  assert.equal(sourceSelection(source, '0,65535'), null);
  assert.equal(sourceSelection(source, '伪造正文'), null);
});

test('无剪贴板时单独阅读按正序分章，手动分享与选段引用只取公开原文', async () => {
  const shared = [], quotes = [];
  let reading = false, closed = false;
  const Menu = render('PrivateReplyMenu', { useMemo: fn => fn(), useState: () => [reading, next => { reading = next; }] },
    { FlatList: 'List', Share: { share: async payload => shared.push(payload.message) } }, menuImports);
  const text = '## 标题\r\n第一行\r\n\r\n'.repeat(70);
  const draw = () => nodes(Menu({ message: { text, truncated: true, messageId: 'A', reasoning: '不展示' },
    scope: 'S', onClose: () => { closed = true; }, onQuote: (...args) => quotes.push(args) }));
  const actions = draw().filter(n => n.type === 'Action').map(n => n.props);
  assert.deepEqual(actions.map(a => a.title), ['单独阅读','分享回复','引用回复']);
  assert.deepEqual(shared, []);
  actions[1].onPress();
  assert.deepEqual(shared, [text]);
  actions[0].onPress();
  const list = draw().find(n => n.type === 'List').props;
  assert.ok(list.data.length > 1);
  assert.ok(list.data[0].section.first && list.data.at(-1).section.last);
  const row = list.data[1];
  const part = nodes(list.renderItem({ item: row })).find(n => n.type === 'Paragraph').props;
  assert.equal(part.onCopy, undefined);
  part.onQuote(part.text.slice(0, 1), 0);
  assert.deepEqual(quotes, [[part.text.slice(0, 1), row.section.parts[0].start]]);
  assert.equal(closed, true);
});

const menuImports = { '../../chat/bot-reply-plan.ts': await import('../src/chat/bot-reply-plan.ts'),
  '../../chat/bot-reply-view.ts': await import('../src/chat/bot-reply-view.ts'),
  './Sheet.tsx': { SheetRow: 'Action' }, './ParagraphActions.tsx': { ParagraphActions: 'Paragraph' } };

function locator(t, hasCard = true) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const queue = new Map(), slots = [], results = [], indices = [];
  let cursor, gesture = 0, pages = 0;
  function useState(value) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = value;
    return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
  }
  const exports = {};
  const react = { useState, useCallback: fn => fn, useRef: current => useState({ current })[0],
    useLayoutEffect(fn, deps) {
      const key = cursor++, prev = queue.get(key);
      if (prev && deps.every((dep, idx) => dep === prev.deps[idx])) return;
      prev?.cancel?.();
      queue.set(key, { cancel: fn(), deps });
    } };
  const native = { AppState: { currentState: 'active' }, Keyboard: { dismiss() {} } };
  compileFunction(compile('ui/codex/PrivateApprovalLocation.tsx'), ['require', 'exports'])(name => name === 'react' ? react : native, exports);
  const card = { confirmId: 'third', source: { threadId: 'A' } };
  const active = { connectionState: 'connected', activeThreadId: 'A', pendingConfirmations: [],
    privateCards: hasCard ? [card] : [], historyCursor: 'c0', hasMoreHistory: true };
  const store = { getSnapshot: () => ({ active }), loadPrivateCard: async () => null,
    loadMoreHistory: async () => { active.historyCursor = `c${++pages}`; } };
  const options = { store, scope: 'S', foreground: true, threadId: 'A', allowLookup: true, rows: [], unavailable() {},
    navigation: { sequence: 1, threadId: 'A', confirmId: 'third', isCurrent: () => true, finish: result => results.push(result) },
    reading: { gesture: () => gesture, capture: () => ({ following: false }), scrollToIndex: index => { gesture++; indices.push(index); },
      alignCard: () => true } };
  const draw = changes => { cursor = 0; return exports.usePrivateApprovalLocation({ ...Object.assign(options, changes) }); };
  const row = id => ({ kind: 'confirmation', confirmId: id, key: `confirm:${id}` });
  const tick = async () => { t.mock.timers.tick(100); await Promise.resolve(); };
  return { draw, row, tick, indices, results, active, pages: () => pages, drag: () => gesture++ };
}

test('补页后按指定 ID 进入原卡，手势取消未完成的定位，迟到测量不清读', async t => {
  const f = locator(t);
  const first = f.draw({ blocked: true });
  await f.tick();
  assert.equal(f.pages(), 0);
  f.draw({ blocked: false });
  await f.tick();
  assert.equal(f.pages(), 1);
  let late;
  first.viewport.current = { measureInWindow: fn => fn(0, 0, 360, 500) };
  first.bind('third', { measureInWindow: fn => { late = fn; } });
  f.draw({ rows: ['first', 'second', 'third'].map(f.row) });
  await f.tick(); await f.tick(); await f.tick();
  assert.deepEqual(f.indices, [2]);
  f.drag();
  late(10, 100, 320, 120);
  await f.tick();
  assert.deepEqual(f.results, ['cancelled']);
});

test('三次补页仍缺原行时仅在本题授权详情实际展示后清读', async t => {
  const f = locator(t);
  f.draw({ rows: [f.row('other')] });
  for (let i = 0; i < 7; i++) await f.tick();
  assert.equal(f.pages(), 3);
  assert.deepEqual(f.indices, []);
  assert.deepEqual(f.results, []);
  const { detail } = f.draw();
  assert.equal(detail.confirmId, 'third');
  detail.onShown();
  detail.onShown();
  assert.deepEqual(f.results, ['visible']);
});

test('无权读单项时终止，无历史扫描、无邻卡替代、无清读', async t => {
  const f = locator(t, false);
  f.draw({ rows: [f.row('other')] });
  await f.tick(); await f.tick();
  assert.equal(f.pages(), 0);
  assert.deepEqual(f.indices, []);
  assert.deepEqual(f.results, ['unavailable']);
  assert.equal(f.draw().detail, null);
});

test('切题或撤权后详情的迟到可见事件不能清读', async t => {
  const f = locator(t);
  f.active.hasMoreHistory = false;
  f.draw();
  await f.tick();
  const { detail } = f.draw();
  f.active.privateCards = [];
  detail.onShown();
  assert.deepEqual(f.results, ['cancelled']);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { assistantMessage, record, userMessage } from '../../../tools/reducer-fixtures/build.mjs';
import { decodeQuotes } from '../src/chat/quote-cards.ts';
import { codexColors, metrics } from '../src/ui/codex/palette.ts';
import { mergeAgentHistory, recordedUserMessages } from '../src/ui/codex/activity-helpers.ts';
import { canMessageAgent } from '../src/store/platform-business/types.ts';

const composerUrl = new URL('../src/ui/codex/Composer.tsx', import.meta.url).href;
const jobUrl = new URL('../src/ui/codex/ActivityDetailViews.tsx', import.meta.url).href;
const activityUrl = new URL('../src/ui/codex/SessionActivityScreen.tsx', import.meta.url).href;
const listUrl = new URL('../src/ui/codex/SessionActivityList.tsx', import.meta.url).href;
const modules = new Set([composerUrl, jobUrl, activityUrl, listUrl]);
const stubs = {
  '../../theme/ThemeProvider.tsx': 'export const useTheme = () => ({ reduceMotion: true });',
  react: 'export const useMemo = fn => fn(), useState = value => globalThis.__sessionUi.useState(value), useRef = value => globalThis.__sessionUi.useRef(value), useEffect = (fn, deps) => globalThis.__sessionUi.useEffect(fn, deps);',
  'react/jsx-runtime': 'export const Fragment = Symbol(); export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;',
  'react-native': 'export const Modal = "Modal", View = "View", Text = "Text", Pressable = "Pressable", ScrollView = "ScrollView", TextInput = "TextInput", ActivityIndicator = "ActivityIndicator"; export const useWindowDimensions = () => globalThis.__sessionUi.dimensions; export const AppState = { addEventListener: () => ({ remove() {} }) };',
  './icons.tsx': 'export const RefreshIcon = "RefreshIcon", ChevronRightIcon = "ChevronRightIcon", ArrowUpIcon = "ArrowUpIcon", ChatBubbleIcon = "ChatBubbleIcon", ChevronDownIcon = "ChevronDownIcon", MicIcon = "MicIcon", PlusIcon = "PlusIcon", SlidersIcon = "SlidersIcon", StopIcon = "StopIcon", DraftIcon="DraftIcon", QueueIcon="QueueIcon", InterveneIcon="InterveneIcon", SparkIcon="SparkIcon", WaveIcon="WaveIcon", CheckIcon="CheckIcon", CloseIcon="CloseIcon";',
  './ChatEffects.tsx': 'export const ChatReveal = "ChatReveal", ComposerInput = "TextInput", useComposerHeight = height => height;',
  './Motion.tsx': 'export const useHaptics = () => () => {}, ScalePressable = "Pressable", BusyIndicator = "BusyIndicator";',
  './tokens.ts': 'export const { metrics, colors } = globalThis.__sessionUiPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;',
  './Primitives.tsx': 'export const text = (fontSize, style) => ({ fontSize, ...style }); export const ListRow = "ListRow", ActionButton = "ActionButton", Badge = "Badge", Card = "Card", Pill = "Pill";',
  './TopBar.tsx': 'export const TopBar="TopBar", TopBarBackButton="TopBarBackButton", TopBarTitle="TopBarTitle";',
  './SessionActionIcon.tsx': 'export const SessionActionIcon="SessionActionIcon";',
  '../hooks/useScreenInsets.ts': 'export const useScreenInsets=()=>({bottom:0}), screenEdges=()=>({});',
  '../hooks/KeyboardViewport.tsx': 'export const KeyboardViewport="KeyboardViewport";',
  '../../screens/platform-chat/helpers.ts': 'export const failureLabel=(_,fallback)=>fallback;',
  '../../protocol/platform-client.ts': 'export const PlatformBusinessRpcError=Error;',
  '@dsh-mobile/protocol': 'export const MAX_SUBAGENT_TEXT=16000;',
  './SessionPermissionPicker.tsx': 'export const PermissionPresetIcon = "PermissionPresetIcon";',
  './ChatRows.tsx': 'export const ChatRow = "ChatRow";',
  './QuoteCards.tsx': 'export const QuoteCards = "QuoteCards";',
  './ChatZoom.tsx': 'export const ChatZoom = "ChatZoom";',
  './ToolCallViews.tsx': 'export const ToolCallDetail = "ToolCallDetail";',
};
globalThis.__sessionUiPalette = { colors: codexColors('light'), metrics };
const prefix = 'cetus-session-ui-test:';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return modules.has(context.parentURL) && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: 'module', shortCircuit: true, source: stubs[url.slice(prefix.length)] };
    if (!modules.has(url)) return next(url, context);
    const source = readFileSync(new URL(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText };
  },
});
const { CodexComposer, ComposerIconButton } = await import(composerUrl);
const { JobStopButton, JobOutputView, SubagentHistoryView } = await import(jobUrl);
const { SessionActivityScreen } = await import(activityUrl);
const { SessionActivityList } = await import(listUrl);
hooks.deregister();

function fixture(width = 390, height = 800, fontScale = 1) {
  let cursor = 0;
  const slots = [];
  const runtime = {
    dimensions: { width, height, fontScale },
    useState(value) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof value === 'function' ? value() : value;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef(value) { return slots[cursor++] ??= { current: value }; },
    useEffect() {},
  };
  return (component, props) => {
    cursor = 0;
    globalThis.__sessionUi = runtime;
    return component(props);
  };
}

function children(node) { return [node?.props?.children].flat(Infinity).filter(Boolean); }
function allNodes(node) { return [node, ...children(node).flatMap(allNodes)]; }

const noop = () => {};
const child = { id: 'A', depth: 2, mode: 'continuable', historyAvailable: true, activity: 'inactive' };
const state = { sessionId: 'S', active: {}, mode: 'exclusive', caps: ['session/activity', 'session/activity/send', 'session/activity/history'],
  activity: { sessionId: 'S', support: { subagents: true }, subagents: [child], jobs: [] } };

test('direct messages require a live exclusive session and a readable continuable child', () => {
  assert.equal(canMessageAgent(state, 'S', 'A'), true);
  for (const patch of [{ accessLost: true }, { active: null }, { mode: 'shared' }, { sessionId: 'T' }, { caps: ['session/activity/history'] }]) {
    assert.equal(canMessageAgent({ ...state, ...patch }, 'S', 'A'), false);
  }
  for (const patch of [{ mode: 'one-shot' }, { diagnostic: 'corrupt' }, { historyAvailable: false }, { id: 'B' }]) {
    assert.equal(canMessageAgent({ ...state, activity: { ...state.activity, subagents: [{ ...child, ...patch }] } }, 'S', 'A'), false);
  }
});

function childChat(business) {
  const route = SessionActivityScreen({ business, state, sessionId: 'S', tab: 'agents', onClose: noop });
  const session = fixture(), pages = fixture(), detail = fixture();
  const render = () => {
    const page = session(route.type, route.props);
    const modal = pages(page.type, page.props);
    assert.equal(modal.type, 'Modal');
    return allNodes(modal).find(node => node.type === SessionActivityList || node.props?.agent);
  };
  const list = render();
  const row = allNodes(fixture()(list.type, list.props)).find(node => node.type === 'ListRow');
  row.props.onPress();
  const nodes = () => {
    const chat = render();
    return allNodes(detail(chat.type, chat.props));
  };
  const input = () => nodes().find(node => node.type === CodexComposer)?.props;
  const history = () => nodes().find(node => node.type === SubagentHistoryView).props;
  return { input, history, nodes };
}

test('activity list opens an independent child conversation and sends only to that child', async () => {
  let snapshot = state;
  const calls = [];
  const business = { getSnapshot: () => snapshot, refreshActivity: async () => {},
    sendSubagentMessage: async (...args) => { calls.push(args); return { messageId: 'm1' }; } };
  const { input } = childChat(business);
  input().onChange('继续检查');
  snapshot = { ...state, active: {} };
  await input().onSend();
  assert.deepEqual(calls, []);
  snapshot = state;
  const editor = input();
  await Promise.all([editor.onSend(), editor.onSend()]);
  assert.deepEqual(calls, [['A', '继续检查']]);
  assert.equal(input().value, '');
  business.sendSubagentMessage = async () => { throw Object.assign(new Error(), { code: 'operation/unknown' }); };
  input().onChange('结果待核对');
  await input().onSend();
  assert.equal(input().value, '结果待核对');
  assert.equal(input().disabled, true);
});

test('child transcript exposes complete answers on the last paragraph and only quotes into writable chats', () => {
  const records = [userMessage(1, 1000, '问题'), assistantMessage(2, 2000, '第一段'), assistantMessage(3, 3000, '第二段', { step: 2 })].map(record);
  const rows = onQuote => allNodes(fixture()(SubagentHistoryView, { subagent: child, records, cursor: 3, onQuote }))
    .filter(node => node.type === 'ChatRow' && node.props.row.kind === 'item').map(node => node.props);
  const quotes = [];
  const [user, first, last] = rows(value => quotes.push(value));
  assert.equal(first.fullAnswer, undefined);
  assert.equal(last.fullAnswer, '第一段\n\n第二段');
  user.onQuoteMessage(user.row.item);
  first.onQuoteText('一段', 'assistant');
  assert.deepEqual(quotes, [{ kind: 'user', text: '问题' }, { kind: 'assistant', text: '一段' }]);
  assert.ok(rows().every(row => !row.onQuoteMessage && !row.onQuoteText));
});

test('child quotes are removable, separate from the draft, length checked, retained on failure and sent once', async () => {
  const calls = [];
  const { input, history, nodes } = childChat({ getSnapshot: () => state, refreshActivity: async () => {},
    sendSubagentMessage: async (id, value) => {
      calls.push([id, value]);
      if (calls.length === 1) throw Object.assign(new Error(), { code: 'operation/unknown' });
      return { messageId: 'm2' };
    } });
  const cards = () => allNodes(input().accessory).find(node => node?.type === 'QuoteCards')?.props;
  const quote = { kind: 'assistant', text: '只引用本段' };
  history().onQuote(quote);
  history().onQuote(quote);
  history().onQuote({ kind: 'user', text: '另一条' });
  assert.equal(cards().quotes.length, 2);
  cards().onRemove(1);
  assert.deepEqual(cards().quotes, [quote]);
  assert.equal(input().value, '');
  assert.equal(input().canSend, true);
  input().onChange('x'.repeat(15999));
  assert.equal(input().canSend, false);
  await input().onSend();
  assert.equal(calls.length, 0);
  input().onChange('请解释');
  await input().onSend();
  assert.equal(input().disabled, true);
  assert.equal(cards().onRemove, undefined);
  assert.deepEqual(cards().quotes, [quote]);
  assert.equal(history().onQuote, undefined);
  allNodes(input().accessory).find(node => node.props?.label === '已核对，恢复编辑').props.onPress();
  await input().onSend();
  assert.equal(input().value, '');
  assert.equal(cards(), undefined);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], 'A');
  assert.deepEqual(decodeQuotes(calls[1][1]), { text: '请解释', quotes: [quote] });
  assert.deepEqual(nodes().find(node => node.type === 'QuoteCards').props.quotes, [quote]);
});

test('child scroll pauses six pixels from latest, preserves disjoint pages and resumes at the edge or by button', async () => {
  let seq = 1;
  const { history, nodes, input } = childChat({ getSnapshot: () => state, refreshActivity: async () => {},
    sendSubagentMessage: async () => ({ messageId: 'm' }),
    loadSubagentHistory: async () => ({ sessionId: 'S', childSessionId: 'A', cursor: seq, hasMore: true,
      records: [{ event: { seq, type: 'user/message', data: { id: 'm' + seq } } }] }) });
  const refresh = async () => {
    nodes().find(node => node.props?.label === '刷新子代理记录').props.onPress();
    await Promise.resolve();
  };
  const scroll = () => nodes().find(node => node.type === 'ScrollView').props;
  const move = y => scroll().onScroll({ nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 400 }, contentSize: { height: 1000 } } });
  let jumps = 0;
  scroll().ref.current = { scrollToEnd: () => jumps++ };
  await refresh();
  scroll().onContentSizeChange();
  assert.equal(jumps, 1);
  move(594);
  assert.ok(nodes().some(node => node.props?.label === '回到最新'));
  seq = 9;
  await refresh();
  assert.equal(history().cursor, 1);
  input().onChange('测试');
  await input().onSend();
  scroll().onContentSizeChange();
  assert.equal(jumps, 1);
  // A late older-page reply must not replace the disjoint cut selected by the user.
  history().onLoadOlder();
  nodes().find(node => node.props?.label === '有新内容 ↓').props.onPress();
  await Promise.resolve();
  assert.equal(history().cursor, 9);
  assert.equal(jumps, 2);
  move(590);
  move(600);
  scroll().onContentSizeChange();
  assert.equal(jumps, 3);
});

test('history pagination keeps the latest cut and only durable user messages settle inbox receipts', () => {
  const page = (...seqs) => ({ sessionId: 'S', childSessionId: 'A', cursor: seqs.at(-1), hasMore: true,
    records: seqs.map(seq => ({ event: { seq, type: 'user/message', data: { id: 'm' + seq } } })) });
  const older = mergeAgentHistory(page(3, 4), { ...page(1, 2, 3), hasMore: false }, true);
  const latest = mergeAgentHistory(older, page(4, 5), false);
  assert.equal(latest.cursor, 5);
  assert.equal(latest.hasMore, false);
  assert.deepEqual([...recordedUserMessages([...latest.records, { event: { type: 'agent/inbox/spliced', data: { id: 'm6' } } }])],
    ['m1', 'm2', 'm3', 'm4', 'm5']);
  assert.deepEqual(mergeAgentHistory(latest, page(9), false), page(9));
});

test('background task route keeps stop independent of output support and rechecks status before stopping', async () => {
  const job = { id: 'j', status: 'running', label: 'test', kind: 'shell', output: { total: 8 } };
  const activity = { ...state.activity, jobs: [job], support: { jobKill: true, jobOutput: false } };
  const source = { ...state, activity, caps: [...state.caps, 'session/job/kill'] };
  const stopped = [];
  let live = source;
  const business = { getSnapshot: () => live, killJob: async id => stopped.push(id), refreshActivity: async () => {} };
  const root = SessionActivityScreen({ business, state: source, sessionId: 'S', tab: 'jobs', onClose: noop });
  const session = fixture()(root.type, root.props);
  const pages = fixture();
  const route = () => allNodes(pages(session.type, session.props));
  const list = route().find(node => node.type === SessionActivityList);
  const buttons = allNodes(fixture()(list.type, list.props));
  assert.ok(buttons.find(node => node.type === JobStopButton));
  buttons.find(node => node.type === 'ListRow').props.onPress();
  const details = route().find(node => node.props?.job);
  const view = allNodes(fixture()(details.type, details.props)).find(node => node.type === JobOutputView);
  assert.equal(view.props.canReadOutput, false);
  assert.equal(view.props.canKill, true);
  live = { ...source, activity: { ...activity, jobs: [{ ...job, status: 'completed' }] } };
  view.props.onKill();
  assert.deepEqual(stopped, []);
  live = source;
  view.props.onKill();
  assert.deepEqual(stopped, ['j']);
});

test('model and send stay in one toolbar with or without the turn-only action', () => {
  const compose = (width, options) => fixture(width)(CodexComposer, {
    value: '', onChange: noop, onSend: noop, onSendOptions: options, onAttachments: noop, onVoice: noop,
    modelControl: { label: 'DeepSeek V4.1 Flash 1017 · routing group', effort: '高', onPress: noop },
    permissionControl: { label: '权限预设', onPress: noop }, sendLabel: '发送消息', bottomInset: 0,
  });
  for (const options of [noop, undefined]) {
    const tree = allNodes(compose(390, options));
    const row = tree.find((node) => children(node).some((child) => child.props?.accessibilityLabel?.startsWith('模型设置')));
    const controls = children(row);
    // The send button is always the last control, so it stays in the bottom-right corner.
    assert.equal(controls.length, options ? 6 : 5);
    const send = controls.at(-1);
    assert.equal(send.type, ComposerIconButton);
    assert.equal(send.props.label, '发送消息');
    assert.equal(controls[1].props.children.props.children[0].props.children, 'Flash 1017');
    if (options) assert.equal(controls[4].props.label, '发送选项');
  }
  const narrow = allNodes(compose(320, noop)).find((node) => node.props?.accessibilityLabel?.startsWith('模型设置'));
  assert.equal(narrow.props.style({}).minWidth, 44);
  assert.equal(children(children(narrow)[0])[0].type, 'SlidersIcon');
});

test('narrow model button keeps the effort in its spoken label without two ellipses', () => {
  const compose = width => allNodes(fixture(width)(CodexComposer, {
    value: '正文', onChange: noop, onSend: noop, onAttachments: noop, onVoice: noop,
    sendKind: 'send', canSend: true, bottomInset: 0,
    modelControl: { label: 'DeepSeek Chat', effort: '超高', onPress: noop },
    permissionControl: { label: '工作区写入', onPress: noop },
  })).find(node => node.props?.accessibilityLabel === '模型设置，DeepSeek Chat，思考强度 超高');
  const modelTexts = width => allNodes(compose(width)).filter(node => node.type === 'Text');
  assert.equal(modelTexts(390).length, 1);
  assert.equal(modelTexts(460).length, 2);
});

test('large text keeps stop next to queue and moves model and permission to a separate row', () => {
  const tree = allNodes(fixture(320, 700, 1.25)(CodexComposer, {
    value: '草稿', onChange: noop, onSend: noop, onAttachments: noop, onVoice: noop,
    sendKind: 'queue', sendLabel: '排队', canSend: true, bottomInset: 0,
    onStop: noop, stopLabel: '停止本轮', onSendOptions: noop,
    modelControl: { label: '模型', onPress: noop },
    permissionControl: { label: '工作区写入', onPress: noop },
  }));
  const actions = tree.find(node => children(node).some(child => child.props?.label === '排队'));
  assert.deepEqual(children(actions).map(child => child.props.label ?? child.props.accessibilityLabel), ['发送选项', '停止本轮', '排队']);
  assert.ok(tree.some(node => node.props?.children === '工作区写入'));
});

test('landscape puts the chat input alongside controls when the measured column has room', () => {
  const render = fixture(844, 390);
  const props = {
    value: '', onChange: noop, onSend: noop, onSendOptions: noop, onAttachments: noop, onVoice: noop,
    modelControl: { label: 'DeepSeek V4.1 Flash', onPress: noop },
    permissionControl: { label: '权限预设', onPress: noop }, sendLabel: '发送消息', bottomInset: 0,
  };
  const compose = () => render(CodexComposer, props);
  const capsule = (root) => allNodes(root).find((node) => children(node).some((child) => child.type === 'TextInput'));
  const initial = compose();
  const input = children(capsule(initial)).find((child) => child.type === 'TextInput');
  assert.equal(input.props.disableFullscreenUI, true);
  assert.equal(capsule(initial).props.style.flexDirection, 'row');
  assert.equal(allNodes(initial).some((node) => node.props?.label === '发送选项'), true);
  assert.equal(allNodes(initial).some((node) => node.props?.label === '发送消息'), true);

  initial.props.onLayout({ nativeEvent: { layout: { width: 360 } } });
  const narrower = compose();
  assert.equal(capsule(narrower).props.style.flexDirection, undefined);
  assert.equal(allNodes(narrower).some((node) => node.props?.label === '发送消息'), true);
});

test('workbench action labels survive narrow and landscape layouts and stop stays separate from queue', () => {
  for (const [width, height] of [[320, 660], [390, 800], [740, 360]]) {
    const events = [];
    const render = fixture(width, height);
    const compose = (sendKind, extra = {}) => allNodes(render(CodexComposer, {
      value: '草稿', onChange: noop, onSend: () => events.push(sendKind), sendKind, sendLabel: sendKind,
      canSend: true, bottomInset: 0, onAttachments: noop, onVoice: noop,
      modelControl: { label: 'DeepSeek V4.1 Flash', onPress: noop },
      permissionControl: { label: '完全访问', highRisk: true, onPress: noop }, ...extra,
    }));
    const queue = compose('queue', { onStop: () => events.push('stop'), stopLabel: '停止本轮', onSendOptions: () => events.push('options') });
    assert.ok(queue.some(n => n.type === 'QueueIcon'));
    assert.ok(queue.some(n => n.type === 'InterveneIcon'));
    assert.ok(queue.some(n => n.type === 'Text' && n.props.children === '排队'));
    assert.ok(queue.some(n => n.type === 'Text' && n.props.children === '完全访问'));
    queue.find(n => n.props?.accessibilityLabel === '停止本轮').props.onPress();
    queue.find(n => n.props?.label === '发送选项').props.onPress();
    queue.find(n => n.props?.label === 'queue').props.onPress();
    assert.deepEqual(events, ['stop', 'options', 'queue']);
    for (const [kind, icon, label] of [['draft', 'DraftIcon', '加入待发'], ['send', 'ArrowUpIcon', '发送'], ['compact', 'SparkIcon', '压缩']]) {
      const nodes = compose(kind);
      assert.ok(nodes.some(node => node.type === icon));
      assert.ok(nodes.some(node => node.type === 'Text' && node.props.children === label));
    }
    assert.ok(!compose('editing').some(n => n.type === 'ArrowUpIcon'));
    for (const [voicePhase, icon] of [['starting', 'CloseIcon'], ['listening', 'CheckIcon'], ['transcribing', 'WaveIcon'], ['idle', 'MicIcon']]) {
      assert.ok(compose('send', { voicePhase }).some(node => node.type === icon));
    }
  }
});

test('stop sends only on a second press within three seconds', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const render = fixture();
  let calls = 0;
  const props = { label: '后台任务一', disabled: false, onStop: () => { calls++; } };
  const button = () => render(JobStopButton, props).props;
  button().onPress();
  assert.equal(calls, 0);
  assert.equal(button().accessibilityLabel, '确认停止任务，后台任务一');
  context.mock.timers.tick(3001);
  button().onPress();
  assert.equal(calls, 0);
  button().onPress();
  assert.equal(calls, 1);
  assert.equal(button().accessibilityLabel, '停止任务，后台任务一');
});


test('composer focus feedback preserves editor callbacks and operation semantics', () => {
  const render = fixture();
  const events = [];
  const props = { value: '草稿', onChange: noop, onSend: () => events.push('send'), sendLabel: '发送',
    onFocusChange: value => events.push(value), onAttachments: () => events.push('pick'), canSend: true, bottomInset: 0 };
  const compose = () => allNodes(render(CodexComposer, props));
  const input = compose().find(node => node.type === 'TextInput');
  input.props.onFocus();
  const focused = compose();
  assert.equal(focused.find(node => children(node).some(child => child.type === 'TextInput')).props.style.borderColor,
    globalThis.__sessionUiPalette.colors.borderStrong);
  input.props.onBlur();
  focused.find(node => node.props?.label === '添加附件').props.onPress();
  focused.find(node => node.props?.label === '发送').props.onPress();
  assert.deepEqual(events, [true, false, 'pick', 'send']);
});

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { codexColors, scaledCodexFonts } from '../src/ui/codex/palette.ts';
import { mount } from './p5-loop-ui.mjs';

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = '1';
process.env.EXPO_PUBLIC_CETUS_REPLY_ACTIONS = '1';
const { createTaskHarness, waitFor } = await import('./support/bot-task-harness.mjs');
const threadId = 'thr_main';
const source = { threadId, requestId: 'r1', turnId: 't1', sourceMessageId: 'm1', sourceRevision: 1, sourceKind: 'assistant' };
const action = kind => ({ actionId: `act_${kind}`, kind, labelKey: kind, iconKey: kind, source, setRevision: 3, expiresAt: Date.now() + 60000 });

let renderer;
try { renderer = createRequire(import.meta.url).resolve('react-test-renderer'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

function fixture({ width = 360, scale = 1, scheme = 'light', reduceMotion = true, harness, React, require } = {}) {
  const animations = [], speech = { phase: 'idle', availability: 'unavailable' };
  const hooks = { memo: fn => fn, useEffect: fn => fn(), useLayoutEffect: fn => fn(), useMemo: fn => fn(), useCallback: fn => fn,
    useRef: current => ({ current }), useState: value => [typeof value === 'function' ? value() : value, () => {}] };
  return mount({ ...harness, variant: true, renderer: {
    configure(m) {
      if (React) m['react/jsx-runtime'] = require('react/jsx-runtime');
      delete m['private-chat-variant.ts'];
      Object.assign(m['react-native'], { useWindowDimensions: () => ({ width, height: 800, fontScale: 1 }),
        FlatList: ({ data, renderItem }) => data.map((item, index) => React.createElement(React.Fragment,
          { key: item.key }, renderItem({ item, index }))), ScrollView: 'ScrollView',
        Animated: { View: 'AnimatedView', Value: class { setValue() {} stopAnimation() {} },
          timing: (_, opts) => ({ start: () => animations.push(opts), stop() {} }) } });
      m['react-native'].AppState.addEventListener = () => ({ remove() {} });
      m['react-native-svg'] = { __esModule: true, default: 'Svg', Path: 'Path' };
      m['ThemeProvider.tsx'].useTheme = () => ({ settings: {}, reduceMotion });
      Object.assign(m['tokens.ts'], { useCodexColors: () => codexColors(scheme), useCodexFonts: () => scaledCodexFonts(scale), useCodexFontScale: () => scale });
      m['ChatEffects.tsx'] = { useLiveEdge: () => ({}), ChatReveal: 'Reveal', useComposerHeight: v => v, ComposerInput: 'TextInput' };
      m['expo-file-system'] = {};
      m['index.ts'] = m['../../modules/dsh-mobile-native/index.ts'];
      m['picker.ts'] = {};
      m['useLayoutFrame.ts'] = { useKeyboardOpen: () => false };
      m['../../speech/native.ts'] = m['../speech/native.ts'] = { createNativeSpeechInput: () => ({ createSession: () => ({
        subscribe: () => () => {}, getSnapshot: () => speech, sync() {}, cancel() {}, refresh() {}, dispose() {}, setForeground() {},
      }) }) };
    },
    react: path => !React ? hooks : path === 'screens/BotChatScreen' ? { ...React, useEffect() {} } : React,
    load(component, m) {
      for (const name of ['icons', 'Motion', 'Primitives', 'ChatRows', 'BotReplyGroup', 'ReplyActionStrip']) {
        m[name + '.tsx'] = component('ui/codex/' + name);
      }
      if (harness) {
        for (const name of ['Composer', 'PrivateComposer']) m[name + '.tsx'] = component('ui/codex/' + name);
        return component('screens/BotChatScreen').BotChatScreen;
      }
      return { ...m['BotReplyGroup.tsx'], ...m['ReplyActionStrip.tsx'], animations };
    },
  } });
}

// Traverse the production TSX with native leaves, even without the optional React renderer.
function nodes(n) {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (!n?.props) return [];
  if (typeof n.type === 'function') return [n, ...nodes(n.type(n.props))];
  return [n, ...nodes(n.props.children)];
}
const buttons = rows => rows.filter(n => n.type === 'Pressable' && n.props.accessibilityRole === 'button');
const label = n => n.props.accessibilityLabel;

test('快捷操作只用本地映射，过滤未知、错配、未开放派发和重复项，与换题合计最多三项', () => {
  const { ReplyActionStrip, animations } = fixture();
  const invoked = [], onInvoke = item => invoked.push(item);
  const thread = { label: '另开话题「测试」继续', onPress: () => invoked.push('switch'), onDismiss: () => invoked.push('dismiss') };
  const invalid = [action('dispatch'), action('constructor'), action('unknown'), { ...action('save'), iconKey: 'https://example.com' }];
  assert.equal(ReplyActionStrip({ items: invalid, onInvoke }), null);
  const brief = action('brief');
  const items = [...invalid, brief, action('brief'), action('plan')];
  const render = items => buttons(nodes(ReplyActionStrip({ items, onInvoke, thread })));
  const list = render(items);
  assert.deepEqual(list.map(label), ['查看简报', '制定计划', thread.label, '不用另开话题']);
  list.forEach(button => button.props.onPress());
  assert.deepEqual(invoked, [brief, items.at(-1), 'switch', 'dismiss']);
  assert.deepEqual(render([...items, action('save'), action('query')]).map(label), ['查看简报', '制定计划', '保存到目标']);
  assert.deepEqual(render(['locateApproval', 'locateTask', 'refreshTask'].map(action)).map(label), ['定位审批', '定位任务', '重新核实']);
  assert.deepEqual(animations, []);
});

test('实际回复组按末段对齐，窄屏大字可折行。快捷操作在业务内容后、复制和引用前且不改变原文', () => {
  for (const [width, scale, scheme, content, indent] of [[360, 2, 'dark', '可以', 41], [400, 1, 'light', '可以', 41],
    [360, 2, 'light', '好的。\n\n' + '长正文'.repeat(60), 0]]) {
    const { BotReplyGroup, ReplyActionStrip } = fixture({ width, scale, scheme });
    const copied = [], quoted = [];
    const props = { scope: { key: 'scope' }, spaceKey: '', messageId: 'm1', content, time: 1000, renderAvatar: () => null,
      clipboard: { copy: value => copied.push(value) }, notify() {}, onQuote: value => quoted.push(value),
      children: { type: 'BusinessCard', props: {} },
      actions: { type: ReplyActionStrip, props: { items: [action('query'), action('retryRead')], onInvoke() {} } } };
    const rows = nodes(BotReplyGroup(props));
    const toolbar = rows.find(n => n.props.style?.paddingLeft === indent && n.props.style.flexWrap === 'wrap');
    assert.ok(toolbar && rows.indexOf(toolbar) > rows.indexOf(props.children));
    const strip = rows.find(n => n.props.style?.columnGap && n.props.style.flexWrap === 'wrap');
    assert.equal(strip.props.style.width, '100%');
    const list = buttons(rows);
    assert.deepEqual(list.map(label), indent ? ['查询需求', '重新查询'] : ['查询需求', '重新查询', '复制本轮完整回答', '引用本轮回答']);
    for (const button of list.slice(0, 2)) {
      assert.ok(button.props.style.minWidth >= 44 && button.props.style.minHeight >= 44 && button.props.accessibilityHint);
      const children = nodes(button.props.children);
      assert.ok(children.some(n => n.props.size === 16 && n.props.color === codexColors(scheme).replyActionInk));
      const title = children.find(n => n.type === 'Text').props;
      assert.equal(title.style.fontSize, scaledCodexFonts(scale).small);
      assert.equal(title.numberOfLines, undefined);
      assert.equal(title.style.flexShrink, 1);
    }
    if (!indent) {
      list[2].props.onPress(); list[3].props.onPress();
      assert.deepEqual([copied, quoted], [[content], [content]]);
    }
    for (const extra of [{ streaming: true }, { section: { parts: [], first: true, last: false } }]) {
      assert.ok(!nodes(BotReplyGroup({ ...props, ...extra })).some(n => n.type === ReplyActionStrip));
    }
  }
});

function reactTest(title, run) {
  test(title, { skip: !renderer && 'requires react-test-renderer' }, async t => {
    const require = createRequire(renderer), React = require('react'), Test = require(renderer);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    await run({ t, React, require, Test, act: React.act, el: React.createElement });
  });
}

reactTest('React 失效时立即撤下点按和读屏焦点，淡出结束无占位，减少动画立即移除', async ({ React, require, Test, act, el }) => {
  for (const reduceMotion of [false, true]) {
    const { ReplyActionStrip, animations } = fixture({ reduceMotion, React, require });
    const render = items => el(ReplyActionStrip, { items, onInvoke() {} });
    let tree;
    await act(async () => { tree = Test.create(render([action('brief'), action('plan')])); });
    assert.deepEqual(animations.map(a => a.delay), reduceMotion ? [] : [0, 40]);
    await act(async () => tree.update(render([])));
    assert.equal(tree.root.findAllByType('Pressable').length, 0);
    if (!reduceMotion) {
      const exiting = tree.root.findAllByType('AnimatedView');
      assert.equal(exiting.length, 2);
      for (const chip of exiting) {
        assert.equal(chip.props.pointerEvents, 'none');
        assert.equal(chip.props.importantForAccessibility, 'no-hide-descendants');
      }
      assert.deepEqual(animations.slice(2).map(a => a.toValue), [0, 0]);
      await act(async () => new Promise(resolve => setTimeout(resolve, 180)));
    }
    assert.equal(tree.toJSON(), null);
    await act(async () => tree.unmount());
  }
});

reactTest('真实聊天屏、回复组和输入区经签名回环双击一次，查询不读写草稿、不重挂输入框', async ({ t, React, require, Test, act, el }) => {
  const h = await createTaskHarness(t, {
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_REPLY_ACTIONS],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, replyActions: true },
    history: () => [{ messageId: 'm0', role: 'assistant', text: '查询需求，保存到目标。先确认你要查询的项目和相关负责人，再把项目里尚未完成的需求整理成一份摘要。', createdAt: 500 },
      { messageId: 'm1', role: 'assistant', text: '已就绪', createdAt: 1000 }],
  });
  const invokes = () => h.rpcCalls.filter(c => c.method === 'bot/action/invoke');
  h.setHandler(({ method, args }, reply) => {
    if (method === 'bot/private/records') reply({ schemaVersion: 1, snapshotRevision: 1, serverTime: Date.now(),
      cards: [], operations: [], tasks: [] });
    else if (method === 'bot/action/list') reply({ schemaVersion: 1, serverTime: Date.now(), setRevision: 3,
      items: invokes().length ? [] : [action('query')] });
    else if (method === 'bot/action/invoke') reply({ schemaVersion: 1, kind: 'read', requestId: args.requestId,
      operationId: 'op_AAECAwQFBgcICQoLDA0ODw', turnId: 't2' });
    else return false;
    return true;
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.replyActions.get().length);
  const generation = h.account.currentGeneration();
  const Chat = fixture({ React, require, harness: { ...h, account: { ...h.account, currentGeneration: () => generation } } });
  let tree;
  await act(async () => { tree = Test.create(el(Chat, { nodeId: h.nodeId, botId: h.botId })); });
  try {
    const input = () => tree.root.findByType('TextInput');
    const initial = input();
    await act(async () => { initial.props.onFocus(); initial.props.onChangeText('保留我的草稿'); });
    const group = id => tree.root.find(n => n.type.name === 'BotReplyGroup' && n.props.messageId === id);
    const quote = group('m0').findAllByType('Pressable').find(n => label(n) === '引用本轮回答');
    await act(async () => quote.props.onPress());
    const quotes = () => tree.root.findByType('QuoteCards').props.quotes;
    const original = quotes();
    assert.equal(original[0].messageId, 'm0');
    assert.equal(tree.root.findAllByType('Pressable').filter(n => label(n) === '查询需求').length, 1);
    const button = () => group('m1').findAllByType('Pressable').find(n => label(n) === '查询需求');
    const press = button().props.onPress;
    await act(async () => { press(); press(); await waitFor(() => invokes().length); });
    assert.equal(invokes().length, 1);
    const { requestId, ...args } = invokes()[0].args;
    assert.ok(requestId);
    assert.deepEqual(args, { schemaVersion: 1, threadId, actionId: 'act_query', sourceMessageId: 'm1', setRevision: 3 });
    assert.equal(button(), undefined);
    assert.equal(input(), initial);
    assert.equal(input().props.value, '保留我的草稿');
    assert.deepEqual(quotes(), original);
    assert.equal(tree.root.findByType('PrivateChatHeader').props.signals.composing, true);
    assert.equal(h.rpcCalls.some(c => c.method === 'bot/turn/send'), false);
  } finally { await act(async () => tree.unmount()); }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { metrics } from '../src/ui/codex/palette.ts';
import { DEFAULT_BOT_HOME_PREFS } from '../src/store/bot-home-prefs.ts';
import { chatFollowProjection } from '../src/chat/chat-follow.ts';

const compiled = new Map();
const jsx = (type, props, key) => ({ type, props, key });
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];

// Render the production screen, card and overlays. Unmounted native components are named leaves.
export function mount({ store, active, account, variant, renderer }) {
  let dismissals = 0;
  const showToast = () => {};
  const colors = {};
  const reading = { capture: () => ({}), restore() {} };
  const modules = {
    'private-chat-variant.ts': { PRIVATE_CHAT_V2: variant === true },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', View: 'View', FlatList: 'FlatList', Pressable: 'Pressable',
      Keyboard: { dismiss() { dismissals++; } }, StyleSheet: { create: s => s },
      useWindowDimensions: () => ({ width: 360 }), AppState: { currentState: 'active' } },
    'tokens.ts': { metrics, useCodexColors: () => colors, useCodexFonts: () => metrics.font },
    'Primitives.tsx': { ActionButton: 'Button', Card: 'Card', Hint: 'Hint', text() {} },
    'useScreenInsets.ts': { useScreenInsets: () => ({ top: 0, bottom: 0 }), screenEdges: () => ({}) },
    'useBotHomePrefs.ts': { useBotHomePrefs: () => ({ prefs: DEFAULT_BOT_HOME_PREFS }) },
    'ThemeProvider.tsx': { useTheme: () => ({ settings: {} }) },
    'AppStoreProvider.tsx': { useAppStore: select => select({ showToast, deps: { botStore: store, platformAccount: account } }) },
    'ChatEffects.tsx': { useLiveEdge: () => ({}) }, 'Motion.tsx': { useHaptics: () => () => {}, BusyIndicator: 'ActivityIndicator' },
    'BotReading.tsx': { useBotReading: () => reading },
    'DispatchOutcome.tsx': { useOutcomeDraft() {} },
    'BotTaskPushSettings.tsx': { BotTaskPushSettings: 'BotTaskPushSettings', useChatFollow: (a, tasks, goals, plans) =>
      chatFollowProjection(a?.activeThreadId ?? a?.context?.threadId, undefined, tasks, goals, plans) },
    'PrivateComposer.tsx': { PrivateComposer: 'PrivateComposer', usePrivateDrafts: () => ({ subscribe() {}, hasContent: () => false, cancel() {} }) },
    'PrivateApproval.tsx': { usePendingApprovalIds: () => [] },
    'PrivateApprovalLocation.tsx': { usePrivateApprovalLocation: () => ({ focus: {} }) },
    '../../modules/dsh-mobile-native/index.ts': { getNativeModule() {} },
    '../attachments/picker.ts': {}, '../preview/save-to-phone.ts': {},
    '../computer/native.ts': { getNativeBotComputerSupport: () => ({ supported: false }) },
    '../speech/native.ts': { createNativeSpeechInput: () => ({ createSession: () => ({
      getSnapshot: () => ({ availability: 'unavailable' }), cancel() {},
    }) }) },
  };
  renderer?.configure(modules);
  function component(path, name) {
    const file = new URL(`../src/${path}.tsx`, import.meta.url);
    if (!compiled.has(path)) {
      const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      } });
      compiled.set(path, compileFunction(outputText, ['require', 'exports']));
    }
    const state = [], exports = {};
    let index;
    function useState(initial) {
      const key = index++;
      if (!(key in state)) state[key] = typeof initial === 'function' ? initial() : initial;
      return [state[key], next => { state[key] = typeof next === 'function' ? next(state[key]) : next; }];
    }
    const react = { useState, useRef: current => useState({ current })[0], useMemo: f => f(), useCallback: f => f,
      useSyncExternalStore: (_, read) => read(), useEffect() {}, useLayoutEffect(fn, deps) {
        const before = useState({})[0];
        if (!before.deps || deps.some((d, i) => d !== before.deps[i])) { before.deps = deps; fn(); }
      } };
    const require = createRequire(file);
    compiled.get(path)(id => id === 'react' ? renderer?.react(path) ?? react : modules[id] ?? modules[id.split('/').at(-1)] ??
      (id.endsWith('.tsx') ? new Proxy({}, { get: (_, key) => key }) : require(id)), exports);
    if (renderer) return exports;
    if (name === 'BotCoordCard') modules['./BotCoordCard.tsx'] = exports;
    return props => { index = 0; return nodes(exports[name](props)); };
  }
  if (renderer) return renderer.load(component, modules);
  const screen = component('screens/BotChatScreen', 'BotChatScreen');
  const render = () => screen(active());
  const get = type => {
    const node = render().find(n => n.type === type);
    assert.ok(node, `聊天屏未显示 ${type}`);
    return node;
  };
  const views = new Map([['BotCoordCard', component('ui/codex/BotCoordCard', 'BotCoordCard')]]);
  const view = (name, file = name) => {
    if (!views.has(name)) views.set(name, component(`ui/codex/${file}`, name));
    return views.get(name)(get(name).props);
  };
  const card = () => view('BotCoordCard');
  const panel = () => view('BotCoordTopics');
  const center = () => view('BotTaskCenterOverlay', 'BotTaskCenterModal');
  const press = (rows, label) => {
    const buttons = rows.filter(n => typeof n.props.onPress === 'function' && !n.props.disabled);
    const labels = buttons.map(n => n.props.label ?? n.props.title ?? n.props.accessibilityLabel);
    const targets = buttons.filter((_, i) => label.test(labels[i] ?? ''));
    assert.equal(targets.length, 1, `${label}，可选按钮 ${labels.join('、')}`);
    return targets[0].props.onPress();
  };
  const composer = () => get('CodexComposer').props;
  const send = text => {
    composer().onChange(text);
    const input = composer();
    assert.equal(input.canSend, true);
    input.onSend();
    assert.equal(composer().value, '');
  };
  const openCenter = () => {
    for (const label of [/^Bot 更多操作$/, /^Bot 设置$/, /^更多设置$/, /^任务中心$/]) press(render(), label);
    press(center(), /^跨话题跟进$/);
  };
  const focus = () => ({ draft: composer().value, composing: get('ChatAvatar').props.signals.composing,
    listKey: get('FlatList').key, thread: active().activeThreadId, dismissals });
  const text = rows => rows.filter(n => n.type === 'Text' || n.type === 'Hint')
    .map(n => [n.props.children].flat().join('')).join('\n');
  return { composer, send, focus, card, panel, openCenter, text, press, render, get, view };
}

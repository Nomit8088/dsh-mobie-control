import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { codexColors, metrics } from '../src/ui/codex/palette.ts';

const composerUrl = new URL('../src/ui/codex/Composer.tsx', import.meta.url).href;
const jobUrl = new URL('../src/ui/codex/ActivityDetailViews.tsx', import.meta.url).href;
const modules = new Set([composerUrl, jobUrl]);
const stubs = {
  react: 'export const useState = value => globalThis.__sessionUi.useState(value), useRef = value => globalThis.__sessionUi.useRef(value), useEffect = (fn, deps) => globalThis.__sessionUi.useEffect(fn, deps);',
  'react/jsx-runtime': 'export const Fragment = Symbol(); export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;',
  'react-native': 'export const View = "View", Text = "Text", Pressable = "Pressable", ScrollView = "ScrollView", TextInput = "TextInput", ActivityIndicator = "ActivityIndicator"; export const useWindowDimensions = () => globalThis.__sessionUi.dimensions; export const AppState = { addEventListener: () => ({ remove() {} }) };',
  './icons.tsx': 'export const ArrowUpIcon = "ArrowUpIcon", ChatBubbleIcon = "ChatBubbleIcon", ChevronDownIcon = "ChevronDownIcon", MicIcon = "MicIcon", PlusIcon = "PlusIcon", SlidersIcon = "SlidersIcon", StopIcon = "StopIcon";',
  './ChatEffects.tsx': 'export const ChatReveal = "ChatReveal", ComposerInput = "TextInput", useComposerHeight = height => height;',
  './Motion.tsx': 'export const useHaptics = () => () => {}, ScalePressable = "Pressable";',
  './tokens.ts': 'export const { metrics, colors } = globalThis.__sessionUiPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;',
  './Primitives.tsx': 'export const text = (fontSize, style) => ({ fontSize, ...style }); export const ActionButton = "ActionButton", Badge = "Badge", Card = "Card", Pill = "Pill";',
  './SessionPermissionPicker.tsx': 'export const PermissionPresetIcon = "PermissionPresetIcon";',
  './ChatRows.tsx': 'export const ChatRow = "ChatRow";',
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
const { JobStopButton } = await import(jobUrl);
hooks.deregister();

function fixture(width = 390, height = 800) {
  let cursor = 0;
  const slots = [];
  const runtime = {
    dimensions: { width, height, fontScale: 1 },
    useState(value) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = value;
      return [slots[index], (next) => { slots[index] = next; }];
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

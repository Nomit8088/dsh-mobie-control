import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { codexColors, metrics } from '../src/ui/codex/palette.ts';
import { encodeQuotes } from '../src/chat/quote-cards.ts';

const dockUrl = new URL('../src/ui/codex/SessionQueueDock.tsx', import.meta.url).href;
const stubs = {
  react: 'export const useState = value => globalThis.__queueUi.useState(value);',
  'react/jsx-runtime': 'export const Fragment = Symbol(); export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;',
  'react-native': 'export const View = "View", Text = "Text", Pressable = "Pressable", TextInput = "TextInput", ScrollView = "ScrollView", Keyboard = { dismiss() {} };',
  './icons.tsx': 'export const ChevronRightIcon="ChevronRightIcon", InterveneIcon="InterveneIcon", QueueIcon="QueueIcon";',
  './Motion.tsx': 'export const RotatingChevron = "RotatingChevron";',
  './Primitives.tsx': 'export const text = (fontSize, style) => ({ fontSize, ...style }); export const ActionButton = "ActionButton";',
  './Sheet.tsx': 'export const CodexSheet = "CodexSheet";',
  './QuoteCards.tsx': 'export const QuoteCards = "QuoteCards";',
  './tokens.ts': 'export const { metrics, colors } = globalThis.__queuePalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;',
};
globalThis.__queuePalette = { colors: codexColors('light'), metrics };
const prefix = 'cetus-queue-ui-test:';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return context.parentURL === dockUrl && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: 'module', shortCircuit: true, source: stubs[url.slice(prefix.length)] };
    if (url !== dockUrl) return next(url, context);
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText };
  },
});
const { SessionQueueDock } = await import(dockUrl);
hooks.deregister();

function harness(initial) {
  const slots = [];
  let cursor = 0;
  let props = initial;
  globalThis.__queueUi = { useState(value) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = value;
    return [slots[index], (next) => { slots[index] = next; }];
  } };
  return {
    render() { cursor = 0; return SessionQueueDock(props); },
    set(next) { props = { ...props, ...next }; },
  };
}
const kids = (node) => [node?.props?.children].flat(Infinity).filter((child) => child && typeof child === 'object');
const all = (node) => [node, ...kids(node).flatMap(all)];
const byLabel = (tree, label) => all(tree).find((node) => node.props?.accessibilityLabel === label || node.props?.label === label);
const rowOf = tree => all(tree).find(node => node.props?.accessibilityActions);
const rowAction = (tree, actionName) => rowOf(tree).props.onAccessibilityAction({ nativeEvent: { actionName } });
const actions = tree => rowOf(tree).props.accessibilityActions.map(action => action.name);
const noop = () => {};
const long = '一二三四五六七八九十'.repeat(60);
const item = (extra = {}) => ({ id: 'm1', text: long, textOnly: true, target: 'next-turn', ...extra });
const base = (extra = {}) => ({ items: [item()], busy: false, canUpdate: true, canSteer: true, onSave: noop, onDelete: noop, onSendNow: noop, ...extra });

test('a queued message offers accessible edit and deletion, a distinct intervention and a two-line summary', () => {
  const calls = [];
  const tree = harness(base({ onDelete: item => calls.push(item.id), onSendNow: id => calls.push(`steer:${id}`) })).render();
  assert.deepEqual(actions(tree), ['edit', 'delete']);
  rowAction(tree, 'delete');
  byLabel(tree, '立即介入，第 1 条').props.onPress();
  assert.deepEqual(calls, ['m1', 'steer:m1']);
  assert.ok(all(tree).some(n => n.type === 'InterveneIcon'));
  assert.ok(all(tree).some(n => n.type === 'QueueIcon'));
  const text = all(tree).find((node) => node.type === 'Text' && node.props.children === long);
  assert.equal(text.props.numberOfLines, 2);
});

test('controls follow capabilities, target and content type', () => {
  const none = harness(base({ canUpdate: false })).render();
  assert.deepEqual(actions(none), []);
  assert.equal(byLabel(none, '立即介入，第 1 条'), undefined);
  const noSteer = harness(base({ canSteer: false })).render();
  assert.equal(byLabel(noSteer, '立即介入，第 1 条'), undefined);
  assert.deepEqual(actions(noSteer), ['edit', 'delete']);
  const nextStep = harness(base({ items: [item({ target: 'next-step' })] })).render();
  assert.equal(byLabel(nextStep, '立即介入，第 1 条'), undefined);
  assert.ok(all(nextStep).some(n => n.props.children === '下一步'));
  const attachment = harness(base({ items: [item({ textOnly: undefined })] })).render();
  assert.deepEqual(actions(attachment), ['delete']);
  const busy = harness(base({ busy: true })).render();
  assert.deepEqual(actions(busy), []);
  assert.ok(byLabel(busy, '立即介入，第 1 条').props.disabled);
});

test('multiple queued messages retain host order and only next-turn messages offer intervention', () => {
  const h = harness(base({ items: [item({ text: '先处理', target: 'next-step' }), item({ text: '后处理', id: 'm2' })] }));
  const toggle = byLabel(h.render(), '电脑发送队列，排队中 · 2');
  assert.equal(toggle.props.accessibilityState.expanded, false);
  toggle.props.onPress();
  const tree = h.render();
  assert.deepEqual(all(tree).filter(n => n.props.accessibilityActions).map(n => n.props.accessibilityLabel),
    ['第 1 条，当前步骤结束后发送，先处理', '第 2 条，当前回合结束后发送，后处理']);
  assert.equal(byLabel(tree, '立即介入，第 1 条'), undefined);
  assert.ok(byLabel(tree, '立即介入，第 2 条'));
});

test('tapping the row opens a card with the full text', () => {
  const h = harness(base());
  const row = rowOf(h.render());
  assert.equal(all(h.render()).find((node) => node.type === 'CodexSheet').props.visible, false);
  row.props.onPress();
  const tree = h.render();
  const sheet = all(tree).find((node) => node.type === 'CodexSheet');
  assert.equal(sheet.props.visible, true);
  const full = all(sheet).find((node) => node.type === 'Text' && node.props.selectable);
  assert.equal(full.props.children, long);
  assert.equal(full.props.numberOfLines, undefined);
  assert.ok(byLabel(sheet, '编辑'));
  assert.ok(byLabel(sheet, '删除'));
});

test('a keyboard temporarily collapses an expanded queue without losing its open state', () => {
  const h = harness(base());
  assert.ok(rowOf(h.render()));
  h.set({ keyboardOpen: true });
  assert.equal(rowOf(h.render()), undefined);
  h.set({ keyboardOpen: false });
  assert.ok(rowOf(h.render()));
});

test('the card edits and saves, then closes through the done callback', () => {
  const saves = [];
  const h = harness(base({ onSave: (id, value, done) => { saves.push([id, value]); done(); } }));
  rowAction(h.render(), 'edit');
  let sheet = all(h.render()).find((node) => node.type === 'CodexSheet');
  assert.equal(sheet.props.visible, true);
  const input = all(sheet).find((node) => node.type === 'TextInput');
  assert.equal(input.props.value, long);
  input.props.onChangeText('改后的内容');
  sheet = all(h.render()).find((node) => node.type === 'CodexSheet');
  const save = all(sheet).find((node) => node.type === 'ActionButton' && node.props.label === '保存');
  save.props.onPress();
  assert.deepEqual(saves, [['m1', '改后的内容']]);
  assert.equal(all(h.render()).find((node) => node.type === 'CodexSheet').props.visible, false);
});

test('queued quote cards stay out of the input and editing preserves the skill and remaining quote', () => {
  const quotes = [{ kind: 'user', text: '问题' }, { kind: 'assistant', text: '分析' }];
  const saved = [];
  const h = harness(base({items: [item({text: '/review\n' + encodeQuotes('继续', quotes)})], onSave: (_, text) => saved.push(text)}));
  rowAction(h.render(), 'edit');
  const input = all(h.render()).find(n => n.type === 'TextInput');
  assert.equal(input.props.value, '继续');
  input.props.onChangeText('检查');
  all(h.render()).find(n => n.type === 'QuoteCards').props.onRemove(0);
  byLabel(h.render(), '保存').props.onPress();
  assert.deepEqual(saved, ['/review\n' + encodeQuotes('检查', quotes.slice(1))]);
});

test('a concurrent desktop edit or attachment prevents overwriting the updated message', () => {
  const h = harness(base());
  rowAction(h.render(), 'edit');
  for (const updated of [item({ text: '电脑修改' }), item({ textOnly: undefined })]) {
    h.set({ items: [updated] });
    assert.equal(byLabel(h.render(), '保存').props.disabled, true);
    assert.equal(byLabel(h.render(), '编辑待发送消息').props.disabled ?? false, false);
  }
});

test('the card closes once the message leaves the queue and send-now closes it first', () => {
  const sent = [];
  const h = harness(base({ onSendNow: (id) => sent.push(id) }));
  rowOf(h.render()).props.onPress();
  const sheet = all(h.render()).find((node) => node.type === 'CodexSheet');
  all(sheet).find((node) => node.type === 'ActionButton' && node.props.label === '立即介入').props.onPress();
  assert.deepEqual(sent, ['m1']);
  assert.equal(all(h.render()).find((node) => node.type === 'CodexSheet').props.visible, false);
  rowOf(h.render()).props.onPress();
  h.set({ items: [] });
  assert.equal(all(h.render()).find((node) => node.type === 'CodexSheet').props.visible, false);
});

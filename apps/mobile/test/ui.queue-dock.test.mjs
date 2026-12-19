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
  'react-native': 'export const View = "View", Text = "Text", Pressable = "Pressable", TextInput = "TextInput";',
  './icons.tsx': 'export const ArrowUpIcon = "ArrowUpIcon", PencilIcon = "PencilIcon", TrashIcon = "TrashIcon";',
  './Motion.tsx': 'export const RotatingChevron = "RotatingChevron";',
  './Primitives.tsx': 'export const text = (fontSize, style) => ({ fontSize, ...style }); export const ActionButton = "ActionButton";',
  './SessionActionIcon.tsx': 'export const SessionActionIcon = "SessionActionIcon";',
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
const noop = () => {};
const long = '一二三四五六七八九十'.repeat(60);
const item = (extra = {}) => ({ id: 'm1', text: long, textOnly: true, target: 'next-turn', ...extra });
const base = (extra = {}) => ({ items: [item()], busy: false, canUpdate: true, canSteer: true, onSave: noop, onDelete: noop, onSendNow: noop, ...extra });

test('a queued message shows edit, delete and send-now controls and clamps long text to two lines', () => {
  const tree = harness(base()).render();
  assert.ok(byLabel(tree, '编辑待发送消息'));
  assert.ok(byLabel(tree, '删除待发送消息'));
  assert.ok(byLabel(tree, '立即发送'));
  const text = all(tree).find((node) => node.type === 'Text' && node.props.children === long);
  assert.equal(text.props.numberOfLines, 2);
});

test('controls follow capabilities, target and content type', () => {
  const none = harness(base({ canUpdate: false })).render();
  for (const label of ['编辑待发送消息', '删除待发送消息', '立即发送']) assert.equal(byLabel(none, label), undefined);
  const noSteer = harness(base({ canSteer: false })).render();
  assert.equal(byLabel(noSteer, '立即发送'), undefined);
  assert.ok(byLabel(noSteer, '删除待发送消息'));
  const nextStep = harness(base({ items: [item({ target: 'next-step' })] })).render();
  assert.equal(byLabel(nextStep, '立即发送'), undefined);
  const attachment = harness(base({ items: [item({ textOnly: undefined })] })).render();
  assert.equal(byLabel(attachment, '编辑待发送消息'), undefined);
  assert.ok(byLabel(attachment, '删除待发送消息'));
});

test('tapping the row opens a card with the full text', () => {
  const h = harness(base());
  const row = all(h.render()).find((node) => node.type === 'Pressable' && node.props.accessibilityHint === '查看完整内容');
  assert.equal(all(h.render()).find((node) => node.type === 'CodexSheet').props.visible, false);
  row.props.onPress();
  const tree = h.render();
  const sheet = all(tree).find((node) => node.type === 'CodexSheet');
  assert.equal(sheet.props.visible, true);
  const full = all(sheet).find((node) => node.type === 'Text' && node.props.selectable);
  assert.equal(full.props.children, long);
  assert.equal(full.props.numberOfLines, undefined);
});

test('the card edits and saves, then closes through the done callback', () => {
  const saves = [];
  const h = harness(base({ onSave: (id, value, done) => { saves.push([id, value]); done(); } }));
  byLabel(h.render(), '编辑待发送消息').props.onPress();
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
  byLabel(h.render(), '编辑待发送消息').props.onPress();
  const input = all(h.render()).find(n => n.type === 'TextInput');
  assert.equal(input.props.value, '继续');
  input.props.onChangeText('检查');
  all(h.render()).find(n => n.type === 'QuoteCards').props.onRemove(0);
  byLabel(h.render(), '保存').props.onPress();
  assert.deepEqual(saved, ['/review\n' + encodeQuotes('检查', quotes.slice(1))]);
});

test('a concurrent desktop edit or attachment prevents overwriting the updated message', () => {
  const h = harness(base());
  byLabel(h.render(), '编辑待发送消息').props.onPress();
  for (const updated of [item({ text: '电脑修改' }), item({ textOnly: undefined })]) {
    h.set({ items: [updated] });
    assert.equal(byLabel(h.render(), '保存').props.disabled, true);
    assert.equal(byLabel(h.render(), '编辑待发送消息').props.disabled ?? false, false);
  }
});

test('the card closes once the message leaves the queue and send-now closes it first', () => {
  const sent = [];
  const h = harness(base({ onSendNow: (id) => sent.push(id) }));
  all(h.render()).find((node) => node.props?.accessibilityHint === '查看完整内容').props.onPress();
  const sheet = all(h.render()).find((node) => node.type === 'CodexSheet');
  all(sheet).find((node) => node.type === 'ActionButton' && node.props.label === '立即发送').props.onPress();
  assert.deepEqual(sent, ['m1']);
  assert.equal(all(h.render()).find((node) => node.type === 'CodexSheet').props.visible, false);
  all(h.render()).find((node) => node.props?.accessibilityHint === '查看完整内容').props.onPress();
  h.set({ items: [] });
  assert.equal(all(h.render()).find((node) => node.type === 'CodexSheet').props.visible, false);
});

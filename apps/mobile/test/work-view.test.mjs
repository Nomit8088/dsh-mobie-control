import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { WorkProgress, workDraftGuard } from '../src/chat/work-progress.ts';
import { mount } from './p5-loop-ui.mjs';

const item = (id, label, patch) => ({ label, observedAt: 1000, ref: `ref-${id}`, evidence: ['proof-hidden'], ...patch });
const partial = { schemaVersion: 1, threadId: 'main:demo:user', requestId: 'request-hidden', viewRef: 'view-hidden',
  phase: 'partial', seq: 1, outcome: 'found', coverage: 'partial', items: [item(1, '核对进度', { run: 'running' })] };
const final = { ...partial, phase: 'final', seq: 2, items: [item(1, '核对进度', { run: 'ended', goal: 'unverified', artifact: 'unverified' }),
  item(2, '导出周报', { artifact: 'declared', entryRef: 'entry-hidden' }), item(3, '项目摘要', { artifact: 'readable',
    facts: [{ kind: 'recap', text: '已生成摘要', evidence: ['proof-hidden'] }] })] };
const { items, ...envelope } = final;

test('慢查在 2.5 秒轻提示、5 秒展示已有事实，终帧整份替换，清除后不复活', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const states = [];
  const progress = new WorkProgress(s => states.push(s), () => true, '资料助手');
  t.mock.timers.tick(1000);
  progress.update(partial);
  t.mock.timers.tick(1499);
  assert.deepEqual(states, []);
  t.mock.timers.tick(1);
  assert.match(states[0].message, /正在核对/);
  assert.equal(states[0].view, undefined);
  t.mock.timers.tick(2499);
  assert.equal(states.length, 1);
  t.mock.timers.tick(1);
  assert.equal(states[1].source, '资料助手');
  assert.equal(states[1].view, partial);
  assert.match(states[1].message, /还在核对/);
  t.mock.timers.tick(3000);
  progress.update(final);
  progress.update(partial);
  progress.fail('timeout');
  assert.equal(states.length, 3);
  assert.deepEqual(states[2], { source: '资料助手', view: final });
  progress.clear(); progress.clear(); progress.update(final);
  assert.deepEqual(states.slice(3), [null]);
});

test('早完不闪提示，慢查无事实不报空，过 5 秒首个事实到达立即显示', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const states = [];
  const start = () => new WorkProgress(s => states.push(s), () => true);
  const early = start();
  early.update(final);
  t.mock.timers.tick(6000);
  assert.deepEqual(states.map(s => s.view), [final]);
  const slow = start();
  t.mock.timers.tick(6000);
  assert.equal(states.length, 2);
  assert.equal(states.at(-1).view, undefined);
  slow.update(partial);
  assert.equal(states.at(-1).view, partial);
  slow.update({ ...envelope, outcome: 'unavailable', phase: 'partial' });
  assert.equal(states.at(-1).view, undefined);
  slow.clear();
});

test('超时仅保留仍可看的结果，离线或不可用移除来源、原入口和事实，切题后迟到无效', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const reason of ['offline', 'timeout', 'unavailable']) {
    const states = [];
    const progress = new WorkProgress(s => states.push(s), () => true, '其他助手');
    progress.update(partial);
    t.mock.timers.tick(5000);
    progress.fail(reason);
    progress.update(final);
    const last = states.at(-1);
    assert.match(last.message, { offline: /离线/, timeout: /超时/, unavailable: /无法核实/ }[reason]);
    if (reason === 'timeout') assert.equal(last.view, partial);
    else assert.deepEqual(Object.keys(last), ['message']);
  }
  for (const clear of [true, false]) {
    const states = [];
    let live = true;
    const progress = new WorkProgress(s => states.push(s), () => live);
    progress.update(partial);
    if (clear) progress.clear();
    live = false;
    t.mock.timers.tick(6000);
    live = true;
    progress.update(final); progress.fail('timeout');
    assert.deepEqual(states, clear ? [null] : []);
  }
});

test('草稿仅交接一次原文，编辑后改回同文、切题、断开或明确清除均不交接', () => {
  let revision = 1, page = 1, connected = true;
  const text = '  这项进度呢？  ';
  const make = () => workDraftGuard(text, () => revision === 1 && page === 1 && connected);
  const guard = make();
  assert.equal(guard.pending(), true);
  assert.equal(guard.take(), text);
  assert.equal(guard.pending(), false);
  assert.equal(guard.take(), undefined);
  for (const invalidate of [() => { revision += 2; }, () => { page++; }, () => { connected = false; }, g => g.clear()]) {
    const next = make();
    invalidate(next);
    assert.equal(next.pending(), false);
    revision = page = 1; connected = true;
    assert.equal(next.take(), undefined);
  }
});

function component(require) {
  return mount({ renderer: {
    configure(modules) {
      modules['react-native'].ScrollView = 'ScrollView';
      if (require) modules['react/jsx-runtime'] = require('react/jsx-runtime');
    },
    react: () => require ? require('react') : { useRef: current => ({ current }), useState: value => [value, () => {}], useLayoutEffect: fn => fn() },
    load: load => load('ui/codex/WorkView').WorkView,
  } });
}

const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
test('临时卡的来源下标从零开始，选择和原入口从一开始，文件单独编号，只按实际游标翻页', () => {
  const WorkView = component();
  const calls = [];
  const render = state => nodes(WorkView({ state, onSource: i => calls.push(['source', i]), onOpen: i => calls.push(['open', i]),
    onChoose: i => calls.push(['choose', i]), onDismiss: () => calls.push('close'), onNext: () => calls.push('next') }));
  const buttons = state => render(state).filter(n => n.type === 'Button' || n.type === 'Pressable').map(({props}) => ({ ...props,
    label: props.label ?? (props.accessibilityLabel?.startsWith('查看原记录 ') ? '查看原记录' : props.accessibilityLabel) }));
  const press = (state, label) => buttons(state).find(b => b.label === label).onPress();
  assert.deepEqual(render(null), []);
  press({ options: ['资料助手甲', '资料助手乙'] }, '资料助手乙');
  press({ view: { ...envelope, outcome: 'choose', items } }, '2. 第1份 · 导出周报');
  press({ view: final }, '查看原记录');
  assert.deepEqual(buttons({ view: final }).map(b => b.label), ['查询结果', '关闭', '追问 1. 核对进度 本轮已结束 · 目标完成情况待核实 · 文件待核实',
    '查看原记录', '追问 3. 项目摘要 第2份 · 文件可打开', '查看全部查询结果']);
  const state = { source: '资料助手', view: { ...final, nextCursor: 'cursor-hidden' } };
  press(state, '下一页'); press(state, '关闭');
  assert.deepEqual(calls, [['source', 1], ['choose', 2], ['open', 2], 'next', 'close']);
  const ui = JSON.stringify(render(state));
  assert.match(ui, /资料助手.*范围未查全.*1\. 核对进度.*本轮已结束.*目标完成情况待核实.*2\. 导出周报.*第1份.*已声明文件.*3\. 项目摘要.*第2份.*文件可打开.*已生成摘要/);
  assert.doesNotMatch(ui, /hidden|ref-|main:demo|共 \d+ 项|已读|读过|已完成|复制|引用|重新发送/);
  assert.match(JSON.stringify(render({ view: { ...final, coverage: 'complete', count: 0, items: [] } })), /没有符合条件/);
  assert.match(JSON.stringify(render({ view: { ...envelope, outcome: 'choose', prompt: '请说明哪台电脑' } })), /请说明哪台电脑/);
  assert.deepEqual(buttons({ view: { ...envelope, outcome: 'unavailable' } }).map(b => b.label), ['关闭']);
});

let renderer;
try { renderer = createRequire(import.meta.url).resolve('react-test-renderer'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
test('React 只上报已展示的快照，原位补齐不改输入，换页和卸载后旧按钮失效',
  { skip: !renderer && 'requires react-test-renderer' }, async t => {
    const require = createRequire(renderer), React = require('react'), Test = require(renderer);
    const { act, createElement: el } = React;
    const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    t.after(() => {
      if (previous === undefined) delete globalThis.IS_REACT_ACT_ENVIRONMENT;
      else globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
    });
    const WorkView = component(require), shown = [], calls = [];
    const render = state => el('Page', null, el(WorkView, { state, onShown: view => shown.push(view),
      onDismiss: () => calls.push('close'), onOpen: i => calls.push(i) }), el('TextInput', { value: '新草稿' }));
    let tree;
    await act(async () => { tree = Test.create(render({ message: '正在核对' })); });
    const input = tree.root.findByType('TextInput'), card = tree.root.findByType('Card');
    const button = label => tree.root.findAllByType('Pressable').find(b => b.props.accessibilityLabel?.startsWith(label)).props.onPress;
    assert.deepEqual(shown, []);
    await act(async () => tree.update(render({ view: partial })));
    const old = button('关闭');
    await act(async () => tree.update(render({ view: final })));
    await act(async () => tree.update(render({ view: final })));
    assert.deepEqual(shown, [partial, final]);
    assert.equal(tree.root.findByType('Card'), card);
    assert.equal(tree.root.findByType('TextInput'), input);
    assert.equal(input.props.value, '新草稿');
    assert.doesNotMatch(JSON.stringify(tree.toJSON()), /运行中|hidden/);
    const open = button('查看原记录');
    old(); open();
    await act(async () => tree.update(render(null)));
    open();
    assert.deepEqual(tree.root.findAllByType('Card'), []);
    await act(async () => tree.update(render({ view: final })));
    const close = button('关闭');
    await act(async () => tree.unmount());
    close();
    assert.deepEqual(calls, [2]);
  });

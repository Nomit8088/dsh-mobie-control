import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as model from '../src/chat/bot-reading.ts';

const source = readFileSync(new URL('../src/ui/codex/BotReading.tsx', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const chapter = start => ({ kind: 'message', key: `chapter:${start}`, groupKey: 'reply', start });
const approval = { kind: 'confirmation', key: 'confirm:a' };
const rows = [approval, chapter(200), chapter(100), chapter(0)];
const scroll = y => ({ nativeEvent: { contentOffset: { y } } });
const layout = (y, height) => ({ nativeEvent: { layout: { y, height } } });

// Render the real hook with deterministic layout, animation frame and timer delivery.
function fixture(positions = new Map()) {
  let cursor = 0, next = 0;
  const slots = [], calls = [], queue = new Map(), exports = {};
  const schedule = fn => { queue.set(++next, fn); return next; };
  const cancel = id => queue.delete(id);
  const flush = () => { for (const [id, fn] of [...queue]) if (queue.delete(id)) fn(); };
  function useMemo(factory, deps) {
    const i = cursor++;
    if (!deps || !slots[i] || deps.some((v, j) => v !== slots[i].deps[j])) slots[i] = { deps, value: factory(slots[i]?.value) };
    return slots[i].value;
  }
  const react = { useMemo, useLayoutEffect: (fn, deps) => useMemo(cleanup => { cleanup?.(); return fn(); }, deps),
    useReducer: () => [0, () => {}] };
  const jsx = (type, props) => ({ type, props });
  const modules = { react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-native': { View: 'View', Pressable: 'Pressable' },
    '../../chat/bot-reading.ts': model, './tokens.ts': { useCodexColors: () => ({}), useCodexFonts: () => ({tiny:12}) },
    './ChatEffects.tsx': { ChatReveal: 'Reveal' }, './icons.tsx': { ArrowUpIcon: 'Arrow' } };
  runInNewContext(js, { exports, require: id => modules[id], requestAnimationFrame: schedule, cancelAnimationFrame: cancel,
    setTimeout: schedule, clearTimeout: cancel });
  const record = opts => calls.push({ ...opts });
  const input = { rows, scope: 'A', enabled: true, bodyRevision: 1, reduceMotion: true, positions,
    listRef: { current: { scrollToIndex: record, scrollToOffset: record } } };
  const render = changes => { cursor = 0; return exports.useBotReading(Object.assign(input, changes)); };
  const props = render().listProps;
  const cell = (item, y, height) => props.CellRendererComponent({ item, index: input.rows.indexOf(item) }).props.onLayout(layout(y, height));
  props.onLayout(layout(0, 300));
  cell(rows[1], 100, 140);
  cell(rows[2], 240, 120);
  cell(rows[3], 360, 220);
  flush();
  return { render, calls, props, cell, flush, exports };
}

test('T02 拖动与惯性暂停，仅偏移归零恢复跟随，回放与新增正文分离', () => {
  const { props, render, calls, flush, cell } = fixture();
  props.onScrollBeginDrag(scroll(0));
  props.onScroll(scroll(0));
  assert.equal(render().showLatest, false);
  props.onScroll(scroll(64));
  assert.equal(render().showLatest, false);
  props.onScroll(scroll(65));
  assert.equal(render().showLatest, true);
  props.onScrollEndDrag(scroll(80));
  props.onMomentumScrollBegin(scroll(80));
  cell(rows[2], 280, 120);
  flush();
  assert.deepEqual(calls, []);
  props.onMomentumScrollEnd(scroll(90));
  assert.equal(render({ rows: [...rows] }).hasNewBody, false);
  render({ bodyRevision: 2 });
  assert.equal(render().hasNewBody, true);
  props.onScrollBeginDrag(scroll(90));
  props.onScrollEndDrag(scroll(0));
  flush();
  assert.equal(render().hasNewBody, false);
  assert.equal(render().showLatest, false);
});

test('T02 分页、表格展开和键盘按首个完整可见章节顶部合并一次校正，旋转按源位置重找', () => {
  const { props, render, calls, flush, cell } = fixture();
  props.onScrollBeginDrag(scroll(0));
  props.onScrollEndDrag(scroll(100));
  flush();
  render({ rows: [chapter(300), ...rows, { key: 'old' }] });
  cell(rows[2], 310, 130);
  props.onLayout(layout(0, 220));
  props.onContentSizeChange(360, 1000);
  flush();
  // 初始章节顶部 100 + 300 - (240 + 120) = 40。
  assert.deepEqual(calls, [{ offset: 260, animated: false }]);
  props.onScroll(scroll(260));
  props.onContentSizeChange(360, 1000);
  flush();
  assert.equal(calls.length, 1);
  const changed = [approval, chapter(140), chapter(80), chapter(0)];
  render({ rows: changed });
  cell(changed[2], 290, 180);
  props.onLayout(layout(0, 280));
  flush();
  assert.deepEqual(calls[1], { offset: 230, animated: false });
  assert.equal(render().hasNewBody, false);
});

test('T02 审批定位保留新正文标识，失败重试重查键，回底不触发审批且减少动画', () => {
  const { render, props, calls, flush } = fixture();
  props.onScrollBeginDrag(scroll(0));
  props.onScrollEndDrag(scroll(90));
  flush();
  render({ bodyRevision: 2 });
  render().scrollToIndex(0, 1);
  props.onScrollToIndexFailed({ index: 0, averageItemLength: 80 });
  render({ rows: [{ key: 'other' }, ...rows] });
  flush();
  assert.equal(calls.at(-1).index, 1);
  assert.equal(calls.at(-1).viewPosition, 1);
  assert.equal(render().hasNewBody, true);
  render().scrollToLatest(true);
  assert.deepEqual(calls.at(-1), { offset: 0, animated: false });
  assert.equal(render().hasNewBody, false);
});

test('T02 旧话题布局、重试和按钮回调无效，关闭后不注入事件', () => {
  const { render, props, calls, flush } = fixture();
  const old = render();
  old.scrollToIndex(3);
  props.onScrollToIndexFailed({ index: 3, averageItemLength: 80 });
  const count = calls.length;
  render({ scope: 'B', bodyRevision: 80 });
  props.onScroll(scroll(200));
  old.scrollToLatest(true);
  flush();
  assert.equal(calls.length, count);
  assert.equal(render().showLatest, false);
  assert.equal(render().hasNewBody, false);
  assert.deepEqual(Object.keys(render({ enabled: false }).listProps), []);
});

test('T02 手动回底动画的中间帧不重现按钮或新内容点，近底释放后保留历史位置', () => {
  const { render, props, calls, flush } = fixture();
  props.onScrollBeginDrag(scroll(0));
  props.onScrollEndDrag(scroll(180));
  flush();
  render({ reduceMotion: false }).scrollToLatest(true);
  props.onMomentumScrollBegin(scroll(180));
  props.onScroll(scroll(80));
  render({ bodyRevision: 2 });
  assert.equal(render().showLatest, false);
  assert.equal(render().hasNewBody, false);
  props.onMomentumScrollEnd(scroll(0));
  props.onScrollBeginDrag(scroll(0));
  props.onScrollEndDrag(scroll(6));
  flush();
  render({ bodyRevision: 3 });
  props.onContentSizeChange(390, 1000);
  flush();
  assert.deepEqual(calls, [{ offset: 0, animated: true }]);
  assert.equal(render().hasNewBody, false);
  assert.equal(render().showLatest, false);
  props.onScroll(scroll(0));
  assert.equal(render({ bodyRevision: 4 }).hasNewBody, false);
});

test('T02 超屏章节可见时支持负屏内位置，拖动开始取消待执行的布局校正', () => {
  const { props, calls, flush, cell } = fixture();
  cell(rows[3], 360, 800);
  props.onScrollBeginDrag(scroll(0));
  props.onScrollEndDrag(scroll(400));
  flush();
  cell(rows[3], 415, 800);
  flush();
  assert.deepEqual(calls, [{ offset: 455, animated: false }]);
  cell(rows[3], 480, 800);
  props.onScrollBeginDrag(scroll(455));
  flush();
  assert.equal(calls.length, 1);
});

test('回底按钮热区、图标和读屏文案独立于审批', () => {
  const { exports } = fixture();
  for (const hasNewBody of [false, true]) {
    const button = exports.BotLatestButton({ hasNewBody, onPress() {} });
    assert.equal(button.props.style?.position, undefined, 'the centered reading controls own placement, away from right-hand timestamps');
    const press = button.props.children.props;
    assert.equal(press.accessibilityLabel, hasNewBody ? '有新内容，回到最新' : '回到最新');
    assert.equal(press.style.minWidth, 48);
    assert.equal(press.style.minHeight, 48);
    const circle = press.children.props;
    assert.equal(circle.style.minWidth, 38);
    assert.equal(circle.children[1].props.children.props.size, 18);
    assert.equal(circle.children[0]?.props?.children, hasNewBody ? '新消息' : undefined);
  }
});

test('回题后等待真实章节重新布局，保留 IME 改变前的位置与未读圆点', () => {
  const positions = new Map();
  const { render, props, flush, calls } = fixture(positions);
  props.onScrollBeginDrag(scroll(0));
  props.onScrollEndDrag(scroll(100));
  flush();
  render({ bodyRevision: 2 });
  const saved = render().capture();
  assert.equal(saved.anchors[0].top, 40);
  render({ scope: 'B', rows: [] });
  assert.deepEqual(positions.get('A'), saved);
  const back = render({ scope: 'A', rows: [approval] }).listProps;
  back.onLayout(layout(0, 220));
  assert.deepEqual(calls, []);
  render({ rows });
  assert.deepEqual(calls, [{ index: 2, animated: false, viewPosition: 0.5 }]);
  back.onScroll(scroll(70));
  back.CellRendererComponent({ item: rows[2], index: 2 }).props.onLayout(layout(310, 130));
  flush();
  assert.deepEqual(calls.at(-1), { offset: 260, animated: false });
  assert.equal(render().hasNewBody, true);
  assert.equal(render().capture().anchors[0].top, 40);
});

test('V3 重连后只按原授权话题的消息和章节起点恢复阅读位置', () => {
  const positions = new Map();
  const { render, calls, flush } = fixture(positions);
  const old = [{ messageId:'m',key:'old',groupKey:'A',start:100 }];
  const first = render({scope:'conn-1',positionScope:'bot-topic',rows:old}).listProps;
  first.onLayout(layout(0,300));
  first.CellRendererComponent({item:old[0]}).props.onLayout(layout(240,120));
  first.onScrollBeginDrag(scroll(0)); first.onScrollEndDrag(scroll(100)); flush();
  const nextRows = [ {messageId:'other',key:'other',groupKey:'B',start:100},
    {messageId:'m',key:'new2',groupKey:'C',start:160}, {messageId:'m',key:'new1',groupKey:'C',start:90} ];
  render({scope:'conn-2',positionScope:'other-topic',rows:nextRows}).listProps.onLayout(layout(0,300));
  assert.deepEqual(calls,[]);
  render({scope:'conn-3',positionScope:'bot-topic',rows:nextRows}).listProps.onLayout(layout(0,300));
  assert.deepEqual(calls,[{index:2,viewPosition:0.5,animated:false}]);
});

test('普通审批居中，超屏审批留顶部 12 dp，折叠删除后用相邻可见章恢复', () => {
  assert.equal(model.cardOffset({ y: 400, height: 100 }, 300), 300);
  assert.equal(model.cardOffset({ y: 400, height: 420 }, 300), 532);
  const { props, render, calls, flush, cell } = fixture();
  props.onScrollBeginDrag(scroll(0));
  props.onScrollEndDrag(scroll(100));
  flush();
  const old = render().capture();
  const replacement = { kind: 'message', key: 'new' };
  cell(replacement, 100, 100);
  const adjacent = { row: replacement, top: 200 };
  render({ rows: [approval, replacement] }).restore({ ...old, anchors: [...old.anchors, adjacent] });
  flush();
  assert.equal(render().capture().following, false);
  render().scrollToIndex(0);
  cell(approval, 400, 420);
  assert.equal(render().alignCard(approval.key), true);
  assert.deepEqual(calls.at(-1), { offset: 532, animated: false });
});

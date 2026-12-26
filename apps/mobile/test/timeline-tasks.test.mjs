import assert from 'node:assert/strict';
import test from 'node:test';
import { targetKey, taskControl, taskModel, timelineSummary, visibleTasks } from '../src/ui/codex/TimelineModel.ts';

const task = (id, parent = null, options = {}) => ({
  id, parent, title: id, status: 'pending', done: [0, 1], timeShare: 1, priority: null, ...options,
});
const tree = { id: 'tree', title: '手机会话', tasks: [
  task('A', null, { status: 'done', timeShare: 3 }),
  task('B1', 'B', { status: 'active', done: [1, 2], timeShare: 2 }),
  task('B', null, { priority: 'P1', status: 'done' }),
  task('B2', 'B', { priority: 'P0', status: 'blocked' }),
  task('B3', 'B', { timeShare: 100, status: 'retired' }),
] };

test('groups divide their share without counting retired or parent records as leaves', () => {
  const model = taskModel(tree);
  assert.equal(model.status, 'active');
  assert.equal(model.byId.get('B').progress, 1 / 3);
  assert.equal(model.byId.get('B1').priority, 'P1');
  assert.equal(model.byId.get('B2').priority, 'P0');
  assert.deepEqual(model.counts.map(item => item.count), [1, 1, 1]);
  assert.deepEqual([model.completed, model.total], [1, 3]);
  assert.deepEqual(model.rows.map(row => row.task.id), ['A', 'B', 'B1', 'B2']);
  assert.deepEqual(visibleTasks(model.rows, new Set(['B'])).map(row => row.task.id), ['A', 'B']);
  const summary = timelineSummary({ activeTreeId: 'tree', trees: [tree, { id: 'other', tasks: [] }] });
  assert.equal(summary.title, 'B1');
  assert.ok(Math.abs(summary.progress - 5 / 6) < 1e-10);
});

test('unfinished tasks never read as completed and blocked work remains visible', () => {
  assert.equal(taskModel({ tasks: [task('a', null, { done: [1, 1] })] }).progress, 0.9999);
  assert.equal(taskModel({ tasks: [task('a', null, { status: 'done' })] }).progress, 1);
  const mixed = { tasks: [task('a', null, { status: 'paused' }), task('b', null, { status: 'blocked' })] };
  assert.equal(timelineSummary({ trees: [mixed] }).title, '已阻塞 · b');
});

test('an empty or retired active tree has no percentage, while real pending work starts at zero', () => {
  const empty = { id: 'empty', title: '有标题但没有任务', tasks: [] };
  const retired = { ...empty, tasks: [task('old', null, { status: 'retired' }), task('hidden', 'old')] };
  for (const trees of [[], [empty], [retired], [retired, tree]]) {
    const view = { trees, activeTreeId: 'empty' };
    assert.deepEqual(timelineSummary(view), { progress: null, title: '等待创建任务' });
    assert.deepEqual(timelineSummary({ ...view, error: '读取失败' }), { progress: null, title: '时间线暂不可用' });
  }
  assert.deepEqual(timelineSummary({ trees: [{ ...empty, tasks: [task('新任务')] }] }), { progress: 0, title: '待开始 · 新任务' });
  assert.equal(timelineSummary({ trees: [{ ...empty, tasks: [task('完成', null, { status: 'done' })] }] }).progress, 1);
});

test('parallel work counts active leaves across branches and excludes retired subtrees', () => {
  const parallel = { title: '发布', tasks: [...tree.tasks,
    task('C'), task('C1', 'C', { status: 'active' }), task('C2', 'C', { status: 'paused' }),
    task('B4', 'B3', { status: 'active' }),
  ] };
  const model = taskModel(parallel);
  assert.deepEqual([model.completed, model.total], [1, 5]);
  assert.equal(model.counts.find(c => c.status === 'active').count, 2);
  assert.equal(timelineSummary({ trees: [parallel] }).title, 'B1 等 2 项');
  assert.equal(taskModel({ tasks: [task('gone', null, { status: 'retired' })] }).total, 0);
});

test('deeply nested work stays iterative and collapses at the chosen branch', () => {
  const tasks = Array.from({ length: 6000 }, (_, i) => task(String(i), i ? String(i - 1) : null));
  const { rows } = taskModel({ tasks });
  assert.equal(rows.at(-1).depth, 5999);
  assert.equal(visibleTasks(rows, new Set(['1'])).length, 2);
});

test('discussion drafts and receipts distinguish tree, task and report coordinates', () => {
  const keys = [
    { kind: 'tree', tree: 'same' }, { kind: 'report', report: 'same' },
    { kind: 'task', tree: 'same', task: 'same' }, { kind: 'task', tree: 'other', task: 'same' },
    { kind: 'task', tree: 'a:b', task: 'c' }, { kind: 'task', tree: 'a', task: 'b:c' },
  ].map(targetKey);
  assert.equal(new Set(keys).size, keys.length);
});

test('pause stays unconfirmed until host state changes, explicit retry only after waiting', () => {
  const row = taskModel(tree).byId.get('B1');
  const target = { kind: 'task', tree: tree.id, task: 'B1' };
  const control = { action: 'pause', delivery: 'accepted', outcome: null };
  const receipt = { target, createdAt: 1000, control };
  assert.equal(taskControl(row, tree, [], 2000).label, '请求暂停');
  assert.equal(taskControl(row, tree, [receipt], 2000).label, '暂停请求待确认');
  assert.equal(taskControl(row, tree, [receipt], 121000).label, '重新请求暂停');
  const applied = { ...receipt, control: { ...control, outcome: { status: 'applied' } } };
  assert.equal(taskControl({ ...row, status: 'paused' }, tree, [applied], 3000).label, '请求继续');
  const pending = task => taskControl(row, tree, [{ ...receipt, target: { ...target, task } }], 2000);
  assert.equal(pending('B').waiting, true);
  assert.equal(pending('B2').waiting, false);
  assert.equal(taskControl(row, tree, [{ ...receipt, target: { ...target, tree: 'other' } }], 2000).waiting, false);
});

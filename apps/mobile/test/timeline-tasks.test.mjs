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
  assert.deepEqual(model.rows.map(row => row.task.id), ['A', 'B', 'B1', 'B2']);
  assert.deepEqual(visibleTasks(model.rows, new Set(['B'])).map(row => row.task.id), ['A', 'B']);
  const summary = timelineSummary({ activeTreeId: 'tree', trees: [tree, { id: 'other', tasks: [] }] });
  assert.equal(summary.title, 'B1');
  assert.ok(Math.abs(summary.progress - 5 / 6) < 1e-10);
});

test('unfinished tasks never read as completed and empty timelines do not invent work', () => {
  assert.equal(taskModel({ tasks: [task('a', null, { done: [1, 1] })] }).progress, 0.9999);
  assert.equal(taskModel({ tasks: [task('a', null, { status: 'done' })] }).progress, 1);
  assert.deepEqual(timelineSummary({ trees: [] }), { progress: 0, title: '等待创建任务' });
  const mixed = { tasks: [task('a', null, { status: 'paused' }), task('b', null, { status: 'blocked' })] };
  assert.equal(timelineSummary({ trees: [mixed] }).title, '已阻塞 · b');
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

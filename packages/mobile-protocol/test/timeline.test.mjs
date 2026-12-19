import assert from 'node:assert/strict';
import test from 'node:test';
import { isSessionActivitySendArgs, isSessionTimelineUpdateArgs, isSessionTimelineValue, isSessionTeamUpdateArgs } from '../lib/index.js';

const base = { sessionId: 'root', operationId: '2414a925-c28e-489a-8222-b6031f1cf863' };
test('collaboration writes reject cross-target controls and invalid payloads', () => {
  const note = { ...base, action: 'annotate', target: { kind: 'report', report: 'r1' }, text: 'check' };
  assert.ok(isSessionTimelineUpdateArgs(note));
  const pause = { ...note, action: 'control', intent: 'pause' };
  assert.ok(!isSessionTimelineUpdateArgs(pause));
  assert.ok(isSessionTimelineUpdateArgs({ ...pause, target: { kind: 'task', tree: 'A', task: 'a' } }));
  for (const override of [{ action: 'remove' }, { text: ' ' }, { text: 'x'.repeat(4001) }, { operationId: 'abc' }, { delivery: 'accepted' }]) {
    assert.ok(!isSessionTimelineUpdateArgs({ ...note, ...override }));
  }
  assert.ok(isSessionTeamUpdateArgs({ ...base, enabled: false }));
  assert.ok(!isSessionTeamUpdateArgs({ ...base, enabled: 'false' }));
  const send = { ...base, childSessionId: 'worker', text: 'continue' };
  assert.ok(isSessionActivitySendArgs(send));
  assert.ok(!isSessionActivitySendArgs({ ...send, childSessionId: 'root' }));
  assert.ok(!isSessionActivitySendArgs({ ...send, text: 'a'.repeat(16001) }));
});

test('timeline snapshots reject cyclic, ambiguous and malformed data before rendering', () => {
  const task = { id: 'a', parent: null, status: 'active', done: [0, 1], priority: null, timeShare: 1, note: '', details: '', title: 'Task', description: '', createdAt: 1, updatedAt: 2 };
  const tree = { id: 'tree', title: 'mobile', description: '', createdAt: 1, tasks: [task] };
  const view = { sessionId: 'root', enabled: true, activeTreeId: 'tree', trees: [tree], reports: [], annotations: [], error: null };
  assert.ok(isSessionTimelineValue(view));
  for (const tasks of [[task, task], [{ ...task, parent: 'missing' }], [{ ...task, parent: 'b' }, { ...task, id: 'b', parent: 'a' }], [{ ...task, timeShare: Infinity }]]) {
    assert.ok(!isSessionTimelineValue({ ...view, trees: [{ ...tree, tasks }] }));
  }
  assert.ok(!isSessionTimelineValue({ ...view, periodsMs: [0] }));
  assert.ok(!isSessionTimelineValue({ ...view, reports: [{ id: 'r1', start: 5, end: 1 }] }));
});

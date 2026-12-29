import assert from 'node:assert/strict';
import test from 'node:test';
import { isSessionTimelineOverviewArgs, isSessionTimelineOverviewValue } from '../lib/index.js';

test('workspace timeline overview is bounded and cannot return unrelated sessions, payloads or fabricated completion', () => {
  const sessionIds = ['session-a', 'session-b'];
  const first = { sessionId: sessionIds[0], treeId: 'tree', status: 'active', step: '核对授权', progressBps: 6400, completed: 3, total: 5 };
  assert.ok(isSessionTimelineOverviewArgs({ sessionIds }));
  for (const args of [{}, { sessionIds, account: 'other' }, { sessionIds: [] }, { sessionIds: ['a', 'a'] }, { sessionIds: Array(1) },
    { sessionIds: [' a'] }, { sessionIds: ['a\nb'] }, { sessionIds: Array.from({ length: 21 }, (_, i) => `s-${i}`) }]) {
    assert.equal(isSessionTimelineOverviewArgs(args), false);
  }
  assert.ok(isSessionTimelineOverviewValue({ items: [] }, sessionIds));
  assert.ok(isSessionTimelineOverviewValue({ items: [first] }, sessionIds));
  assert.equal(isSessionTimelineOverviewValue({ items: [first, first] }, sessionIds), false);
  assert.equal(isSessionTimelineOverviewValue({ items: Array(1) }, sessionIds), false);
  for (const patch of [{ sessionId: 'other' }, { status: 'done' }, { progressBps: 10000 }, { progressBps: 1.1 },
    { completed: -1 }, { total: 3 }, { treeId: '' }, { treeId: 't\nx' }, { details: 'private' }, { step: ' ' }, { step: 'x\u0000' }]) {
    assert.equal(isSessionTimelineOverviewValue({ items: [{ ...first, ...patch }] }, sessionIds), false);
  }
});

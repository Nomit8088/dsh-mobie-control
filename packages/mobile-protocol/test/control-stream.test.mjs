import test from 'node:test';
import assert from 'node:assert/strict';
import { isControlStreamRead, isControlStreamReply } from '../src/control-stream.ts';

test('control stream limits reads to sequential bounded cursor and reconciliation requests', () => {
  const op = 'op_' + Buffer.alloc(16).toString('base64url');
  const read = { seq: 1, afterCursor: 0, reconcileOperationIds: [op], waitMs: 12000 };
  assert.ok(isControlStreamRead(read, 1));
  for (const extra of [{ seq: 2 }, { afterCursor: -1 }, { waitMs: 12001 }, { ack: true },
    { reconcileOperationIds: [op, op] }, { reconcileOperationIds: ['wrong'] }]) {
    assert.equal(isControlStreamRead({ ...read, ...extra }, 1), false);
  }
  const reply = { seq: 1, poll: { controlCursor: 0, desiredRevision: 1, appliedRevision: 1, deliveries: [], reconciliation: [] } };
  assert.ok(isControlStreamReply(reply, 1));
  assert.equal(isControlStreamReply(reply, 2), false);
  assert.equal(isControlStreamReply({ seq: 1, poll: {} }, 1), false);
});

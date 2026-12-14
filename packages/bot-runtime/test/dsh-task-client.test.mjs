import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { fixture } from './dsh-task-fixture.mjs';

test('one verified v2 transcript submits once and retains exact command bytes', async () => {
  const { metrics, run } = fixture();
  assert.deepEqual(await run(), { status: 'queued' });
  assert.deepEqual(metrics, { http: 2, dial: 1, sent: 1, closed: 1 });
});

test('tampering, scope substitution, directory drift, v1 proofs, revocation and expiry cannot submit', async () => {
  for (const fault of ['tamper', 'scope', 'changed', 'v1', 'revoked', 'expired']) {
    const { metrics, run } = fixture(fault);
    await assert.rejects(run, error => error instanceof p.BotError);
    assert.equal(metrics.sent, 0, fault);
    assert.equal(metrics.dial, ['tamper', 'scope', 'changed'].includes(fault) ? 0 : 1, fault);
    assert.equal(metrics.closed, metrics.dial);
  }
});

test('lost write receipt reports unknown without reissuing a lease or reconnecting', async () => {
  const { metrics, run } = fixture('lost');
  await assert.rejects(run, error => error.code === 'dsh/result-unknown');
  assert.deepEqual(metrics, { http: 2, dial: 1, sent: 1, closed: 1 });
});

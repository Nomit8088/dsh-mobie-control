import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkTaskExecution } from '../lib/task-execution-isolation.js';
import { isolationFixture } from './fixtures/s6-execution-isolation.mjs';

/** Set the synthetic evidence to a complete termination proof (the fixture has no real process). */
function terminal(f) {
  f.context.run = 'ended';
  f.fence.descendants.set('request', 'stopped');
  f.context.worktree = 'clean';
  f.fence.directDsh = 'idle';
  f.fence.externalWriters = 'idle';
  f.fence.residual = 'idle';
  for (const key of [...f.fence.resources.keys()]) f.fence.resources.delete(key);
}

test('X7 lifecycle V1 host reopen keeps the original claim and a complete proof releases exactly once', t => {
  const f = isolationFixture(t);
  const claim = f.request.target.claim;
  const ledger = f.reopen();
  assert.deepEqual(ledger.active(), [claim]);
  terminal(f);
  assert.deepEqual(ledger.release(claim, 'terminal'), { state: 'released' });
  assert.equal(ledger.release(claim, 'terminal').reason, 'identity');
  assert.deepEqual(ledger.active(), []);
});

test('X7 lifecycle V2 process ended but descendants unknown holds the claim', t => {
  const f = isolationFixture(t);
  terminal(f);
  f.fence.descendants.set('request', 'unknown');
  const result = f.ledger.release(f.request.target.claim, 'terminal');
  assert.equal(result.state, 'paused');
  assert.equal(result.reason, 'ownerRun');
  assert.equal(f.ledger.active().length, 1);
});

test('X7 lifecycle V3 unclear residue or dirty worktree without a proof holds the claim', t => {
  const f = isolationFixture(t);
  terminal(f);
  f.fence.residual = 'busy';
  let result = f.ledger.release(f.request.target.claim, 'terminal');
  assert.equal(result.state, 'waiting');
  assert.equal(result.reason, 'residual');
  f.fence.residual = 'idle';
  f.context.worktree = 'dirty';
  result = f.ledger.release(f.request.target.claim);
  assert.equal(result.reason, 'worktree');
  // An explicit terminal proof may retain the modification (never delete it).
  assert.deepEqual(f.ledger.release(f.request.target.claim, 'terminal'), { state: 'released' });
});

test('X7 lifecycle V4 changed runtime identity evidence cannot release the old claim', t => {
  const f = isolationFixture(t);
  terminal(f);
  f.context.original = { ...f.context.original, sessionId: 'other-session' };
  const result = f.ledger.release(f.request.target.claim, 'terminal');
  assert.equal(result.reason, 'inventory');
  assert.equal(f.ledger.active().length, 1);
});

test('X7 lifecycle V5 an expired observation is re-read at release and never reused', t => {
  const f = isolationFixture(t);
  terminal(f);
  f.fence.descendants.set('request', 'unknown');
  const before = f.fence.calls;
  const first = f.ledger.release(f.request.target.claim, 'terminal');
  assert.equal(first.reason, 'ownerRun');
  assert.ok(f.fence.calls > before, 'release must read the probe again, not reuse a cached answer');
  f.fence.descendants.set('request', 'stopped');
  assert.deepEqual(f.ledger.release(f.request.target.claim, 'terminal'), { state: 'released' });
});

test('X7 lifecycle V6 missing original evidence keeps the claim unknown', t => {
  const f = isolationFixture(t);
  terminal(f);
  f.context.original = undefined;
  const result = f.ledger.release(f.request.target.claim, 'terminal');
  assert.equal(result.reason, 'inventory');
  assert.equal(f.ledger.active().length, 1);
});

test('X7 lifecycle V7 complete proof after reopen: exactly one release, no second effect', t => {
  const f = isolationFixture(t);
  const claim = f.request.target.claim;
  const ledger = f.reopen();
  terminal(f);
  let released = 0;
  for (let i = 0; i < 3; i++) if (ledger.release(claim, 'terminal').state === 'released') released++;
  assert.equal(released, 1);
  assert.deepEqual(ledger.active(), []);
});

test('X7 lifecycle defaults, legacy switch, pseudo-native and synthetic adapters never grant an action', async t => {
  const f = isolationFixture(t);
  f.request.platformTaskWritesEnabled = true;
  const denied = process.platform === 'darwin'
    ? { state: 'unavailable', reason: 'adapter', enforceableActions: [] }
    : { state: 'unsupported', reason: 'platform', enforceableActions: [] };
  const plain = await checkTaskExecution(f.request);
  assert.deepEqual(plain, denied);
  const pseudo = await checkTaskExecution(f.request, { ...f.adapter, mode: 'native' });
  assert.deepEqual(pseudo, denied);
  const synthetic = await f.preflight();
  assert.deepEqual(synthetic, { state: 'simulated', reason: 'simulation', enforceableActions: [] });
  assert.equal(f.context.establishments, 1);
  assert.deepEqual(f.dsh.counts, { created: 0, prompts: 0, actions: 0 });
});

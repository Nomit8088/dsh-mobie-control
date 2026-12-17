import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isMainThread, Worker, workerData, parentPort } from 'node:worker_threads';
import { TaskResourceClaims } from '../lib/task-resource-claims.js';

const identity = { pid: 50, birth: 'a', boot: 'b', boundary: 'c' };
const reserve = path => ({ owner: 'owner', ownerRunId: 'run', taskId: 'task', resources: [{ kind: 'directory', path }, { kind: 'service', id: 'shared' }], trackProcess: true });
function open(db, root) {
  return new TaskResourceClaims(db, 'machine', (claim, phase) => ({ inventory: 'complete', directDsh: 'idle',
    externalWriters: 'idle', residual: 'idle', worktree: 'clean', ownerRun: phase === 'release' ? 'stopped' : 'notStarted',
    resources: claim.resources.map(() => 'idle') }), (claimId, challenge) => ({ claimId, challenge, identity,
    root: typeof root === 'function' ? root() : root, filesContained: true, descendants: 0, pending: 0, sealed: true, complete: true, timedOut: false }));
}
if (!isMainThread) {
  const { db, request, claim, index, barrier } = workerData;
  const ledger = open(db, 'exited');
  parentPort.postMessage('ready');
  Atomics.wait(barrier, 0, 0, 10000);
  const result = index === 2 ? ledger.acquire(request) : ledger.release(claim, 'terminal');
  ledger.close();
  parentPort.postMessage(result);
} else test('two releases race a new reservation without releasing its generation', { timeout: 20000 }, async t => {
  const path = mkdtempSync(join(tmpdir(), 'claim-race-'));
  const db = join(path, 'ledger');
  const request = reserve(path);
  let root = 'suspended';
  const ledger = open(db, () => root);
  t.after(() => ledger.close());
  const { claim } = ledger.acquire(request);
  assert.equal(ledger.claimStart(claim, identity).state, 'claimed');
  root = 'alive';
  assert.equal(ledger.registerProcess(claim, identity).state, 'executing');
  const barrier = new Int32Array(new SharedArrayBuffer(4));
  const workers = [0, 1, 2].map(index => new Worker(new URL(import.meta.url), { workerData: { db, request, claim, index, barrier } }));
  await Promise.all(workers.map(worker => once(worker, 'message')));
  const results = workers.map(worker => once(worker, 'message').then(([result]) => result));
  Atomics.store(barrier, 0, 1);
  Atomics.notify(barrier, 0);
  const observed = await Promise.all(results);
  t.diagnostic(JSON.stringify(observed.map(r => r.state)));
  assert.equal(observed.filter(r => r.state === 'released').length, 1);
  const next = observed[2].claim ?? ledger.acquire(request).claim;
  assert.ok(next && next.claimId !== claim.claimId);
  assert.equal(ledger.requestStop(claim).state, 'paused');
  assert.equal(ledger.release(claim, 'terminal').state, 'paused');
  assert.deepEqual(ledger.active(), [next]);
});

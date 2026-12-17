import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TaskResourceClaims } from '../lib/task-resource-claims.js';

const identity = { pid: 99, birth: 'object', boot: 'boot', boundary: 'job' };
function setup(t) {
  const path = mkdtempSync(join(tmpdir(), 'x9-'));
  const db = join(path, 'ledger');
  const snapshot = { identity, root: 'alive', descendants: 0, pending: 0, complete: true, sealed: true, timedOut: false };
  const probe = (claim, phase) => ({ inventory: 'complete', directDsh: 'idle', externalWriters: 'idle', residual: 'idle',
    worktree: 'clean', ownerRun: phase === 'release' ? 'stopped' : 'notStarted', resources: claim.resources.map(() => 'idle') });
  const open = () => {
    const ledger = new TaskResourceClaims(db, 'host', probe, (claimId, challenge) => ({ claimId, challenge, ...snapshot }));
    t.after(() => ledger.close());
    return ledger;
  };
  const ledger = open();
  const { claim } = ledger.acquire({ owner: 'owner', ownerRunId: 'run', taskId: 'task', resources: [{ kind: 'directory', path }], trackProcess: true });
  return { ledger, claim, open, snapshot, db };
}

test('X9 two independent start checks cannot authorize tracked execution', t => {
  const { ledger, claim, open } = setup(t);
  assert.deepEqual([ledger, open()].map(l => l.checkStart(claim).state), ['paused', 'paused']);
});

test('X9 a running tree without a suspended claim or continuous file evidence cannot register', t => {
  const { ledger, claim } = setup(t);
  assert.equal(ledger.registerProcess(claim, identity).state, 'paused');
});

test('X9 separate processes race, winner dies before registration, restart cannot reclaim or guess exit', async t => {
  const { fork } = await import('node:child_process');
  const { once } = await import('node:events');
  const { claim, open, snapshot, db } = setup(t);
  const children = [1, 2].map(() => fork(new URL('./fixtures/x9-claim.mjs', import.meta.url), [], { execArgv: [] }));
  const exits = children.map(child => once(child, 'exit'));
  await Promise.all(children.map(child => once(child, 'message')));
  for (const child of children) child.send({ db, claim, identity });
  assert.deepEqual((await Promise.all(exits)).sort(), [[42, null], [43, null]]);
  const recovered = open();
  Object.assign(snapshot, { root: 'suspended', filesContained: true });
  assert.equal(recovered.claimStart(claim, identity).state, 'paused');
  snapshot.root = 'exited';
  assert.equal(recovered.release(claim, 'neverStarted').state, 'paused');
  assert.equal(recovered.release(claim, 'terminal').state, 'paused');
  snapshot.root = 'alive';
  snapshot.identity = { ...identity, birth: 'reused' };
  assert.equal(recovered.registerProcess(claim, snapshot.identity).state, 'paused');
  assert.equal(recovered.registerProcess(claim, identity).state, 'paused');
  snapshot.identity = identity;
  assert.equal(recovered.registerProcess(claim, identity).state, 'executing');
  assert.deepEqual(recovered.active(), [claim]);
});

test('X9 only a held first instruction with no descendants and continuous file containment qualifies', t => {
  const { ledger, claim, snapshot, open } = setup(t);
  snapshot.filesContained = true;
  assert.equal(ledger.claimStart(claim, identity).state, 'paused');
  snapshot.root = 'suspended';
  for (const patch of [{ descendants: 1 }, { pending: 1 }, { filesContained: undefined }, { sealed: undefined }, { complete: false }, { timedOut: true, sealed: false }]) {
    Object.assign(snapshot, patch);
    assert.equal(ledger.claimStart(claim, identity).state, 'paused');
    Object.assign(snapshot, { descendants: 0, pending: 0, filesContained: true, sealed: true, complete: true, timedOut: false });
  }
  assert.equal(ledger.claimStart(claim, identity).state, 'claimed');
  snapshot.root = 'alive';
  delete snapshot.filesContained;
  assert.equal(ledger.registerProcess(claim, identity).state, 'paused');
  snapshot.filesContained = true;
  assert.equal(ledger.registerProcess(claim, identity).state, 'executing');
  snapshot.filesContained = false;
  assert.equal(ledger.requestStop(claim).state, 'paused');
  snapshot.root = 'exited';
  assert.equal(open().release(claim, 'terminal').state, 'paused');
  assert.deepEqual(ledger.active(), [claim]);
});

test('X9 a process object or containment domain cannot be claimed by another disjoint run', t => {
  const { ledger, claim, snapshot } = setup(t);
  Object.assign(snapshot, { root: 'suspended', filesContained: true });
  assert.equal(ledger.claimStart(claim, identity).state, 'claimed');
  const path = mkdtempSync(join(tmpdir(), 'x9-other-'));
  const next = ledger.acquire({ owner: 'owner', ownerRunId: 'other', taskId: 'other', resources: [{ kind: 'directory', path }], trackProcess: true }).claim;
  assert.ok(next);
  for (const patch of [{ pid: 100 }, { boundary: 'another' }]) {
    snapshot.identity = { ...identity, ...patch };
    assert.equal(ledger.claimStart(next, snapshot.identity).state, 'paused');
  }
  snapshot.identity = { ...identity, pid: 100, boundary: 'another' };
  assert.equal(ledger.claimStart(next, snapshot.identity).state, 'claimed');
});

test('X9 an X8 reservation with a valid digest cannot become a fresh launch', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createHash } = await import('node:crypto');
  const { ledger, claim, snapshot, db } = setup(t);
  const raw = new DatabaseSync(db);
  const row = JSON.parse(raw.prepare('SELECT body FROM task_resource_claims').get().body);
  row.tracking = { state: 'reserved' };
  row.tracked.claim.claimId = claim.claimId.replace('.v2.tree', '.tree');
  const body = JSON.stringify(row);
  raw.prepare('UPDATE task_resource_claims SET claim_id=?,body=?,digest=?')
    .run(row.tracked.claim.claimId, body, createHash('sha256').update(body).digest('hex'));
  raw.close();
  Object.assign(snapshot, { root: 'suspended', filesContained: true });
  assert.throws(() => ledger.active(), /unverified process registration/);
  assert.equal(ledger.claimStart(row.tracked.claim, identity).state, 'paused');
  assert.equal(ledger.release(row.tracked.claim, 'neverStarted').state, 'paused');
});

test('X9 resource probe and tree observation share the tracked decision deadline', t => {
  const { ledger, claim, db, snapshot } = setup(t);
  Object.assign(snapshot, { root: 'suspended', filesContained: true });
  assert.equal(ledger.claimStart(claim, identity).state, 'claimed');
  snapshot.root = 'alive';
  assert.equal(ledger.registerProcess(claim, identity).state, 'executing');
  const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 265);
  const slow = new TaskResourceClaims(db, 'host', () => {
    wait();
    return { inventory: 'complete', directDsh: 'idle', externalWriters: 'idle', residual: 'idle', worktree: 'clean',
      ownerRun: 'stopped', resources: ['idle'] };
  }, (claimId, challenge) => {
    wait();
    return { claimId, challenge, ...snapshot, root: 'exited' };
  });
  t.after(() => slow.close());
  assert.equal(slow.release(claim, 'terminal').state, 'paused');
  assert.deepEqual(ledger.active(), [claim]);
});

for (const method of ['claimStart', 'registerProcess', 'requestStop', 'verifyProcess', 'release']) {
  test(`X9 ${method} durably freezes confirmed containment loss across reopen`, t => {
    for (const field of ['filesContained', 'sealed']) {
      const { ledger, claim, snapshot, open } = setup(t);
      Object.assign(snapshot, { root: 'suspended', filesContained: true });
      if (method !== 'claimStart') {
        assert.equal(ledger.claimStart(claim, identity).state, 'claimed');
        snapshot.root = 'alive';
        if (method !== 'registerProcess') assert.equal(ledger.registerProcess(claim, identity).state, 'executing');
      }
      snapshot[field] = false;
      if (method === 'release') snapshot.root = 'exited';
      assert.equal(ledger[method](claim, ...(method === 'claimStart' || method === 'registerProcess' ? [identity] : [])).state,
        method === 'verifyProcess' ? 'unknown' : 'paused');
      snapshot[field] = true;
      const recovered = open();
      if (method === 'claimStart') assert.equal(recovered.claimStart(claim, identity).state, 'paused');
      snapshot.root = 'alive';
      assert.equal(recovered.registerProcess(claim, identity).state, 'paused');
      assert.equal(recovered.requestStop(claim).state, 'paused');
      snapshot.root = 'exited';
      assert.equal(recovered.verifyProcess(claim).state, 'unknown');
      assert.equal(recovered.release(claim, 'terminal').state, 'paused');
      assert.deepEqual(recovered.active(), [claim]);
    }
  });
}

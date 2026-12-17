import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TaskResourceClaims } from '../src/task-resource-claims.ts';

for (const fault of ['timeout', 'slow', 'replay', 'lost']) {
  test(`X10 stopping, residual writer and ${fault} across restart`, () => {
    const path = mkdtempSync(join(tmpdir(), 'x10-'));
    const identity = { pid: 42, birth: '123456', boot: 'generation', boundary: 'domain' };
    const snapshot = { identity, root: 'suspended', descendants: 0, pending: 0, complete: true,
      sealed: true, filesContained: true, timedOut: false };
    let last, mode;
    const open = () => new TaskResourceClaims(join(path, 'db'), 'host', (claim, phase) => ({
      inventory: 'complete', directDsh: 'idle', externalWriters: 'idle', residual: 'idle', worktree: 'clean',
      ownerRun: phase === 'release' ? 'stopped' : 'notStarted', resources: claim.resources.map(() => 'idle'),
    }), (claimId, challenge) => {
      if (mode === 'lost') throw Error('observer offline');
      if (mode === 'replay') return last;
      if (mode === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 520);
      return last = { claimId, challenge, ...snapshot };
    });
    const ledger = open();
    const { claim } = ledger.acquire({ owner: 'owner', ownerRunId: 'run', taskId: 'task',
      resources: [{ kind: 'directory', path }], trackProcess: true });
    assert.equal(ledger.claimStart(claim, identity).state, 'claimed');
    snapshot.root = 'alive';
    assert.equal(ledger.registerProcess(claim, identity).state, 'executing');
    assert.equal(ledger.requestStop(claim).state, 'stopRequested');
    snapshot.root = 'exited';
    snapshot.descendants = 1;
    assert.equal(ledger.release(claim, 'terminal').state, 'paused');
    snapshot.descendants = 0;
    snapshot.identity = { ...identity, birth: 'reused' };
    assert.equal(ledger.verifyProcess(claim).state, 'unknown');
    snapshot.identity = identity;
    assert.equal(ledger.verifyProcess(claim).state, 'releasable');
    mode = fault;
    snapshot.timedOut = fault === 'timeout';
    snapshot.filesContained = false;
    assert.equal(ledger.release(claim, 'terminal').state, 'paused');
    ledger.close();
    mode = undefined;
    snapshot.timedOut = false;
    snapshot.filesContained = true;
    const recovered = open();
    try {
      if (['timeout', 'slow'].includes(fault)) assert.equal(recovered.release(claim, 'terminal').state, 'paused');
      assert.deepEqual(recovered.active(), [claim]);
    } finally { recovered.close(); }
  });
}

// Run from the repository root with the path to the locally built darwin.c fixture.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TaskResourceClaims } from '../../packages/dsh-mobile-bridge/src/task-resource-claims.ts';

assert.equal(process.platform, 'darwin');
for (const fault of ['FIXTURE_FAIL_WATCH', 'FIXTURE_FAIL_SYNC']) {
  const result = spawnSync(resolve(process.argv[2]), [], { cwd: mkdtempSync(join(process.env.DATA, 'failure-')),
    env: { ...process.env, [fault]: '1' }, encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /fixture reaped on failure/);
  console.log(fault, result.stderr);
}
const path = mkdtempSync(join(process.env.DATA, 'native-'));
const probe = claim => ({ inventory: 'complete', directDsh: 'idle', externalWriters: 'idle', residual: 'idle',
  worktree: 'clean', ownerRun: 'notStarted', resources: claim.resources.map(() => 'idle') });
const db = join(path, 'db');
let identity;
const ledger = new TaskResourceClaims(db, 'fixture', probe, (claimId, challenge) => ({
  claimId, challenge, identity, root: 'exited', sealed: false, filesContained: false, complete: false, timedOut: false,
}));
const { claim } = ledger.acquire({ owner: 'fixture', ownerRunId: 'run', taskId: 'task',
  resources: [{ kind: 'directory', path }], trackProcess: true });
assert.ok(claim);
// Only feed observed counterexamples. Never project a fixture run into a successful launch.
execFileSync(resolve(process.argv[2]), [], { cwd: path, stdio: 'inherit' });
const journal = readFileSync(join(path, 'claimed'), 'utf8');
const [, boot, pid, birth] = /^boot=([\w-]+)\npid=(\d+) birth=([\d.]+)\n/.exec(journal);
identity = { pid: Number(pid), boot, birth, boundary: claim.claimId };
assert.equal(readFileSync(join(path, 'outside/moved'), 'utf8'), 'X');
assert.equal(readFileSync(join(path, 'inside/data'), 'utf8'), '');
assert.equal(ledger.claimStart(claim, identity).state, 'paused');
ledger.close();
const recovered = new TaskResourceClaims(db, 'fixture', probe, (claimId, challenge) => ({
  claimId, challenge, identity, root: 'suspended', sealed: true, filesContained: true,
  descendants: 0, pending: 0, complete: true, timedOut: false,
}));
assert.equal(recovered.claimStart(claim, identity).state, 'paused');
assert.equal(recovered.release(claim, 'neverStarted').state, 'paused');
assert.deepEqual(recovered.active(), [claim]);
recovered.close();
console.log(path, 'breach retained across ledger reopen', journal);

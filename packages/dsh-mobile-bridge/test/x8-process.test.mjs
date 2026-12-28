import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { TaskResourceClaims } from '../lib/task-resource-claims.js';

const root = { pid: 312, birth: 'creation-1', boot: 'boot-1', boundary: 'job-1' };
function fixture(t, preclaim = true) {
  const path = mkdtempSync(join(tmpdir(), 'x8-'));
  const db = join(path, 'ledger');
  const request = { owner: 'owner', ownerRunId: 'run', taskId: 'task', resources: [
    { kind: 'directory', path }, { kind: 'service', id: 'shared' }] };
  const state = { filesContained: true, root: 'suspended', descendants: 0, pending: 0, sealed: true, complete: true, timedOut: false };
  const probe = (claim, phase) => ({ inventory: 'complete', directDsh: 'idle', externalWriters: 'idle', residual: 'idle',
    worktree: 'clean', ownerRun: phase === 'release' ? 'stopped' : 'notStarted', resources: claim.resources.map(() => 'idle') });
  const observe = (_, challenge) => ({ challenge, claimId: claim.claimId, identity: root, ...state });
  const open = (observer = observe) => {
    const ledger = new TaskResourceClaims(db, 'machine', probe, observer);
    t.after(() => ledger.close());
    return ledger;
  };
  const ledger = open();
  const { claim } = ledger.acquire({ ...request, trackProcess: true });
  if (preclaim) assert.equal(ledger.claimStart(claim, root).state, 'claimed');
  state.root = 'alive';
  return { state, ledger, request, claim, open, db };
}

test('X8 reserved before launch, stop is only intent, restart needs independent proof, release once', t => {
  const { state, ledger, request, claim, open } = fixture(t);
  assert.equal(ledger.release(claim, 'neverStarted').state, 'paused');
  assert.equal(ledger.registerProcess(claim, root).state, 'executing');
  assert.equal(ledger.checkStart(claim).state, 'paused');
  assert.equal(ledger.registerProcess(claim, root).state, 'paused');
  assert.equal(ledger.requestStop(claim).state, 'stopRequested');
  assert.equal(open(null).release(claim, 'terminal').state, 'paused');
  const recovered = open();
  state.root = 'exited'; state.descendants = 1;
  assert.equal(recovered.verifyProcess(claim).state, 'residual');
  assert.equal(recovered.release(claim).state, 'paused');
  assert.equal(recovered.acquire({ ...request, ownerRunId: 'other' }).state, 'waiting');
  state.descendants = 0;
  assert.equal(recovered.verifyProcess(claim).state, 'releasable');
  state.pending = 1;
  assert.equal(recovered.release(claim).state, 'paused');
  state.pending = 0;
  assert.equal(recovered.release(claim, 'neverStarted').state, 'paused');
  assert.equal(recovered.release(claim).state, 'released');
  assert.equal(ledger.release(claim).state, 'paused');
  const next = ledger.acquire({ ...request, trackProcess: true }).claim;
  assert.notEqual(next.claimId, claim.claimId);
  assert.equal(ledger.requestStop(claim).state, 'paused');
  assert.equal(ledger.release(claim).state, 'paused');
  state.root = 'suspended';
  assert.equal(ledger.claimStart(next, root).state, 'paused');
  assert.equal(ledger.registerProcess(next, root).state, 'paused', 'old evidence cannot bind new generation');
});

test('X8 PID reuse, boot change, missing descendants, timeout, crash and stale journal freeze', t => {
  const { state, ledger, claim, open } = fixture(t);
  assert.equal(ledger.registerProcess(claim, root).state, 'executing');
  state.root = 'exited';
  for (const patch of [{ identity: { ...root, birth: 'reuse' } }, { identity: { ...root, boot: 'restart' } },
    { identity: { ...root, boundary: 'other' } }, { claimId: 'old' }, { timedOut: true }, { complete: false },
    { sealed: false }, { descendants: undefined }, { root: 'missing' }, { pending: -1 }]) {
    const peer = open((_, challenge) => ({ challenge, claimId: claim.claimId, identity: root, ...state, ...patch }));
    assert.equal(peer.verifyProcess(claim).state, 'unknown');
    assert.equal(peer.release(claim).state, 'paused');
  }
  assert.equal(open(() => { throw Error('crash'); }).release(claim).state, 'paused');
  assert.deepEqual(ledger.active(), [claim]);
});

test('X8 deleted registration cannot downgrade a tracked row to legacy', t => {
  const { db, ledger, claim } = fixture(t);
  const raw = new DatabaseSync(db);
  const row = JSON.parse(raw.prepare('SELECT body FROM task_resource_claims').get().body);
  const body = JSON.stringify(row.tracked ?? row);
  raw.prepare('UPDATE task_resource_claims SET body=?,digest=?').run(body, createHash('sha256').update(body).digest('hex'));
  raw.close();
  assert.equal(ledger.release(claim).state, 'paused');
  assert.throws(() => ledger.active());
});

test('X8 own private child survives parent failure, pipe closure and exit never establish containment', { timeout: 10000 }, async t => {
  const { spawn } = await import('node:child_process');
  const { mkdirSync, realpathSync, readFileSync, writeFileSync } = await import('node:fs');
  const { createInterface } = await import('node:readline');
  const { fileURLToPath } = await import('node:url');
  const { once } = await import('node:events');
  const { open, claim, db } = fixture(t, false);
  const cwd = join(db, '..', 'work');
  const temp = join(db, '..', 'temp');
  mkdirSync(cwd); mkdirSync(temp);
  const dirs = [cwd, temp, join(cwd, '..')];
  for (const dir of dirs) writeFileSync(join(dir, 'marker'), claim.claimId, { flag: 'wx', mode: 0o600 });
  const env = { TMPDIR: temp, TEMP: temp, TMP: temp, HOME: temp };
  if (process.platform === 'darwin') env.__CF_USER_TEXT_ENCODING = '0x0:0x0:0x0';
  if (process.platform === 'win32') {
    // Supply the keys that libuv would otherwise copy from the parent environment.
    Object.assign(env, { SystemRoot: process.env.SystemRoot, WINDIR: process.env.SystemRoot, PATH: process.env.SystemRoot,
      SYSTEMDRIVE: process.env.SystemDrive, HOMEDRIVE: temp.slice(0, 2), HOMEPATH: temp.slice(2), USERPROFILE: temp,
      USERDOMAIN: 'fixture', USERNAME: 'fixture', LOGONSERVER: 'fixture' });
  }
  const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/x8-child.mjs', import.meta.url)), 'parent', claim.claimId],
    { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const parent = await next();
  assert.equal(parent.pid, child.pid);
  assert.equal(parent.claimId, claim.claimId);
  const identity = { pid: child.pid, birth: parent.birth, boot: 'fixture', boundary: claim.claimId };
  // The private pipe is not a sealed OS boundary. Never promote the handshake into a trusted registration.
  const ledger = open((_, challenge) => ({ challenge, claimId: claim.claimId, identity, root: 'alive', sealed: false,
    complete: false, timedOut: false, pending: 0, descendants: 0 }));
  assert.equal(ledger.claimStart(claim, identity).state, 'paused');
  assert.equal(ledger.registerProcess(claim, identity).state, 'paused');
  child.stdin.end(parent.birth);
  assert.deepEqual(await exit, [42, null]);
  const descendant = await next();
  const after = await next();
  assert.equal(descendant.role, 'child');
  assert.notEqual(descendant.birth, parent.birth);
  assert.equal(after.role, 'after-close');
  assert.equal(after.birth, descendant.birth);
  assert.equal(after.pid, descendant.pid);
  for (const record of [parent, descendant]) {
    for (const dir of dirs) assert.equal(readFileSync(join(dir, `${record.role}.control`), 'utf8'), record.birth);
    assert.equal(record.claimId, claim.claimId);
    assert.equal(record.cwd, realpathSync(cwd));
    assert.equal(record.temp, realpathSync(temp));
    assert.deepEqual(record.keys.sort(), Object.keys(env).sort());
  }
  assert.equal((await lines.next()).done, true);
  assert.equal(ledger.release(claim, 'terminal').state, 'paused');
  t.diagnostic(`${process.platform} parent exit=42, descendant observed after pipe EOF, registration refused, claim retained`);
});

test('X8 Windows job snapshots reject breakaway, wait timeout, PID reuse and partial information', async () => {
  const { diagnoseWindowsJob } = await import('../lib/task-process-boundary.js');
  const identity = { ...root, birth: '133900000000000001' };
  const job = { claimId: 'generation', identity, creationTime: identity.birth, assignedBeforeResume: true,
    limitFlags: 0x2000, waitResult: 0, activeProcesses: 0, querySucceeded: true, admissionsClosed: true, pending: 0, timedOut: false };
  const diagnose = patch => diagnoseWindowsJob('generation', identity, { ...job, ...patch });
  assert.deepEqual(diagnose({}), { state: 'empty', enforceableActions: [] });
  assert.equal(diagnose({ activeProcesses: 1 }).state, 'residual');
  for (const patch of [{ limitFlags: 0x2800 }, { limitFlags: 0x3000 }, { limitFlags: 0 }, { waitResult: 258 },
    { waitResult: 0xffffffff }, { creationTime: '133900000000000002' }, { timedOut: true }, { admissionsClosed: false },
    { assignedBeforeResume: false }, { querySucceeded: false }, { activeProcesses: null }, { claimId: 'stale' }]) {
    assert.deepEqual(diagnose(patch), { state: 'unknown', enforceableActions: [] });
  }
});

test('X8 a late positive observation cannot release a tracked generation', t => {
  const { state, ledger, claim, open } = fixture(t);
  assert.equal(ledger.registerProcess(claim, root).state, 'executing');
  state.root = 'exited';
  const late = open((_, challenge) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 510);
    return { challenge, claimId: claim.claimId, identity: root, ...state };
  });
  assert.equal(late.release(claim).state, 'paused');
  assert.deepEqual(ledger.active(), [claim]);
});

test('X8 same-generation replay cannot reuse an earlier successful tree observation', t => {
  const { state, ledger, claim, open } = fixture(t);
  assert.equal(ledger.registerProcess(claim, root).state, 'executing');
  state.root = 'exited';
  let previous;
  const replay = open((claimId, challenge) => {
    previous ??= { claimId, challenge, identity: root, ...state };
    return previous;
  });
  assert.equal(replay.verifyProcess(claim).state, 'releasable');
  state.descendants = 1;
  assert.equal(replay.release(claim).state, 'paused');
  assert.deepEqual(ledger.active(), [claim]);
  state.descendants = 0;
  assert.equal(ledger.release(claim).state, 'released');
});

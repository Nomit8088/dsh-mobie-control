// Decisive public-lifecycle experiments; independent temp roots, no model turns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fork } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDependencyRecoveryFixture } from './phase-a-dependency-recovery-fixture.mjs';
import { loadControllerRuntime } from './phase-a-controller-fixture.mjs';
import { assertTemporaryDataRoot, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';

const runtime = await loadControllerRuntime(runtimeRootArgument());
const self = fileURLToPath(import.meta.url);
const workerAt = process.argv.indexOf('--dependency-worker');
if (workerAt >= 0) {
  const mode = process.argv[workerAt + 1], root = process.argv[workerAt + 2];
  let failMark = false;
  let f = await createDependencyRecoveryFixture({ runtime, dataRoot: root, checkpoint(point) {
    if (failMark && point === 'before-mark') throw new Error('DEPENDENCY_TEST_MARK_INTERRUPTED');
  } });
  const id = (await f.execute('original', 'create', {})).call.result.sessionId;
  assert.equal(f.dependency.ready(), true);
  assert.equal(f.dependency.consumerActive(), true);
  const session = f.sessions.get(id);
  runtime.session.appendPluginRecord(session, 'plugin:phasea/dependency', { marker: mode });
  assert.equal(f.journal.pendingEvents(id).length, 1);
  let cleanupError;
  if (mode === 'row' || mode === 'boot') {
    failMark = true;
    await assert.rejects(f.control.flush(id), /DEPENDENCY_TEST_MARK_INTERRUPTED/);
  }
  if (mode === 'row') {
    await f.dependency.disable();
    assert.equal(f.dependency.ready(), false);
    assert.equal(f.dependency.consumerActive(), false);
    assert.equal(f.journal.state().recoveryRequired, true);
    assert.equal(f.journal.pendingEvents(id).length, 1);
    failMark = false;
    await f.dependency.enable();
    assert.equal(f.dependency.generations.length, 2);
    assert.equal(f.dependency.ready(), false);
    assert.equal(f.dependency.consumerActive(), false);
    assert.equal(f.dependency.persistenceEntry.fiber.state, 2, 'real public row is active after remount');
    assert.notEqual(f.dependency.current.backend.identity, f.backend.identity);
    assert.equal(f.dependency.loaded.ctx.get('sessionPersistence').identity, f.dependency.current.backend.identity);
    assert.throws(() => f.backend.list(), /RETIRED/);
    const reused = await f.execute('original', 'create', {});
    assert.equal(reused.reused, true);
    assert.equal(reused.call.result.sessionId, id);
    const reconciled = await f.reconcileEvents(id);
    assert.equal(reconciled.marked, 1);
    assert.equal(f.journal.pendingEvents(id).length, 0);
    assert.equal(f.journal.state().recoveryRequired, true);
    await assert.rejects(f.execute('new-after-remount', 'create', {}), /RECOVERY_REQUIRED/);
  } else if (mode === 'raw') {
    await f.dependency.disposeRaw();
    assert.equal(f.dependency.ready(), false);
    assert.equal(f.dependency.consumerActive(), false);
    assert.equal(f.journal.state().recoveryRequired, true);
    await assert.rejects(f.execute('new-after-raw-dispose', 'create', {}), /RECOVERY_REQUIRED/);
    assert.throws(() => session.append('turn/start', { turn: 1 }), /cannot append outside a SessionStore/);
    assert.equal(f.journal.events(id).length, 1);
    assert.equal(f.journal.pendingEvents(id).length, 1, 'accepted evidence survives raw lifecycle loss');
    await f.dependency.disable(); await f.dependency.enable();
    assert.equal(f.dependency.generations.length, 2);
    const reconciled = await f.reconcileEvents(id);
    assert.equal(reconciled.appended, 1);
    assert.equal(reconciled.marked, 1);
    assert.equal(f.dependency.ready(), false);
    assert.equal(f.journal.state().recoveryRequired, true);
  } else if (mode === 'bypass') {
    await f.sessions.flush(session);
    await f.dependency.disable();
    assert.equal(f.dependency.ready(), false);
    assert.equal(f.journal.state().recoveryRequired, true);
    // A separately mounted stock provider has no required coordinator service.
    // This models an uncoordinated home/embed, NOT a controlled-home impossibility.
    const peer = new runtime.Context();
    const peerFiber = peer.plugin({ name: runtime.jsonl.name, Config: runtime.jsonl.Config, apply: runtime.jsonl.apply },
      { root: path.join(root, 'jsonl'), compression: 'none', listConcurrency: 3 });
    await peerFiber.await();
    const writer = await peer.get('sessionPersistence').open(id, 'write');
    try {
      const event = { ...session.snapshotEvents()[0], seq: 1, data: { marker: 'uncoordinated-peer' } };
      await writer.append([event]); await writer.flush();
    } finally { await writer.close(); await peerFiber.dispose(); }
    assert.equal(f.journal.events(id).length, 1);
  } else if (mode === 'boot') {
    try { await f.dispose(); } catch (error) { cleanupError = error.message; }
    f = await createDependencyRecoveryFixture({ runtime, dataRoot: root, boot: true });
    assert.equal(f.dependency.ready(), false);
    assert.equal(f.dependency.consumerActive(), false);
    assert.equal(f.journal.state().recoveryRequired, true);
    const prior = await f.execute('original', 'create', {});
    assert.equal(prior.reused, true);
    assert.equal(prior.call.result.sessionId, id);
    assert.equal(f.sessions.list().length, 0);
    await assert.rejects(f.execute('new-after-boot', 'create', {}), /RECOVERY_REQUIRED/);
    const reconciled = await f.reconcileEvents(id);
    assert.equal(reconciled.marked, 1);
    assert.equal(f.journal.pendingEvents(id).length, 0);
    assert.equal(f.journal.state().recoveryRequired, true);
    assert.equal(f.dependency.consumerActive(), false);
  } else throw new Error('unknown dependency worker');
  const reader = await f.dependency.current.rawBackend.open(id, 'read');
  let stored;
  try { stored = (await reader.read()).events; } finally { await reader.close(); }
  assert.equal(stored.length, mode === 'bypass' ? 2 : 1);
  assert.equal(stored[0].data.marker, mode);
  if (mode === 'bypass') assert.equal(stored[1].data.marker, 'uncoordinated-peer');
  const report = { mode, ready: f.dependency.ready(), consumerActive: f.dependency.consumerActive(),
    generations: f.dependency.generations.length, state: f.journal.state(),
    admission: f.journal.operation('original').status, call: f.result('original').status,
    journalEvents: f.journal.events(id).length, pending: f.journal.pendingEvents(id).length,
    storedEvents: stored.length, cleanupError, coverage: f.dependency.coverage };
  await writeFile(path.join(root, 'dependency-report.json'), JSON.stringify(report));
  // Leave actual blocked lifecycle state intact. Parent waits for this process exit.
  process.exit(0);
} else {
  for (const mode of ['row', 'raw', 'boot', 'bypass']) {
    test(`formal loaded dependency recovery: ${mode}`, { timeout: 35000 }, async t => {
      const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-dependency-'));
      let child;
      t.after(async () => {
        if (child && child.exitCode === null && child.signalCode === null) {
          child.kill(); await new Promise(resolve => child.once('exit', resolve));
        }
        await assertTemporaryDataRoot(root); await rm(root, { recursive: true, force: true });
      });
      child = fork(self, ['--runtime-root', runtime.root, '--dependency-worker', mode, root], { stdio: 'inherit' });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 25000);
      const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
      clearTimeout(timer);
      assert.equal(timedOut, false, 'public lifecycle/recovery did not settle');
      assert.equal(code, 0);
      const report = JSON.parse(await readFile(path.join(root, 'dependency-report.json'), 'utf8'));
      assert.equal(report.ready, false);
      assert.equal(report.consumerActive, false);
      assert.equal(report.state.recoveryRequired, true);
      assert.equal(report.admission, 'admission_committed');
      assert.equal(report.call, 'completed');
      assert.equal(report.journalEvents, 1);
      assert.equal(report.storedEvents, mode === 'bypass' ? 2 : 1);
      assert.equal(report.coverage.fullHost, false);
      assert.equal(report.coverage.globalParticipantsVerified, false);
      t.diagnostic(JSON.stringify(report));
    });
  }
}

// Actual Cordis scope.dispose(), never a replacement of it with explicit shutdown.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadControllerRuntime } from './phase-a-controller-fixture.mjs';
import { createControllerOperationFixture } from './phase-a-controller-operation.mjs';
import { runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';
import { createLoadedCoordinatorFixture } from './phase-a-loaded-coordinator.mjs';
import { loadInventoryRuntime } from './phase-a-inventory.mjs';
import { scanInventoryUnion } from './phase-a-inventory-union.mjs';

const runtime = await loadControllerRuntime(runtimeRootArgument());
const self = fileURLToPath(import.meta.url);
const workerAt = process.argv.indexOf('--scope-worker');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
if (workerAt >= 0) {
  const kind = process.argv[workerAt + 1], root = process.argv[workerAt + 2];
  const entered = deferred(), release = deferred();
  let armed = false;
  const f = await createControllerOperationFixture({ runtime, dataRoot: root,
    onSetup: kind === 'setup' ? async () => { entered.resolve(); await release.promise; } : undefined,
    checkpoint: (point) => {
      if (kind === 'flush' && armed && point === 'after-rawappend') { entered.resolve(); return release.promise; }
    },
  });
  let report;
  try {
    if (kind === 'setup') {
      const work = f.execute('inflight', 'create', {}).then(value => ({ value }), error => ({ error: error.code ?? error.message }));
      await entered.promise;
      const id = f.journal.operation('inflight').sessionId;
      const pending = f.mounted.ctx.fiber.dispose();
      release.resolve();
      const settled = await work;
      await pending;
      report = { kind, id, settled, call: f.result('inflight'), admission: f.journal.operation('inflight').status,
        scopeState: f.mounted.ctx.fiber.state, sessionStillLive: Boolean(f.sessions.get(id)) };
      assert.equal(report.scopeState, 4); // installed public FiberState.DISPOSED
      assert.equal(report.call.status === 'completed', false, 'an unloaded in-flight consumer must not report completed');
    } else {
      const created = await f.execute('source', 'create', {});
      const id = created.call.result.sessionId, session = f.sessions.get(id);
      runtime.session.appendPluginRecord(session, 'plugin:phasea/lifecycle', { marker: 'accepted-before-dispose' });
      const accepted = f.journal.events(id).length;
      assert.ok(accepted > 0, JSON.stringify({ diagnostics: f.control.diagnostics, binding: f.journal.binding(id), rows: session.snapshotEvents(), recovery: f.journal.state() }));
      if (kind === 'retained') {
        await f.ctx.fiber.dispose();
        const memoryBefore = session.snapshotEvents().length;
        let appendError = null;
        try { runtime.session.appendPluginRecord(session, 'plugin:phasea/lifecycle', { marker: 'retained-after-dispose' }); }
        catch (error) { appendError = error.code ?? error.message; }
        report = { kind, scopeState: f.ctx.fiber.state, accepted, rowsAfter: f.journal.events(id).length,
          memoryBefore, memoryAfter: session.snapshotEvents().length, appendError,
          recoveryRequired: f.journal.state().recoveryRequired, pending: f.journal.pendingEvents(id).length };
        assert.equal(report.scopeState, 4);
        assert.equal(report.rowsAfter, accepted, 'removed observer cannot journal a later retained-session event');
        assert.equal(report.pending, accepted, 'already committed journal evidence survives disposal');
      } else if (kind === 'flush') {
        armed = true;
        const flush = f.sessions.flush(session).then(() => null, error => error.code ?? error.message);
        await entered.promise;
        let disposed = false;
        const unload = f.ctx.fiber.dispose().then(() => { disposed = true; });
        // Yield so actual teardown can reach its awaited in-flight operation.
        await new Promise(resolve => setImmediate(resolve));
        const disposedBeforeRelease = disposed;
        release.resolve();
        const flushError = await flush;
        await unload;
        report = { kind, disposedBeforeRelease, flushError, scopeState: f.ctx.fiber.state,
          accepted, pending: f.journal.pendingEvents(id).length, rows: f.journal.events(id).length };
        assert.equal(report.scopeState, 4);
        assert.equal(report.rows, accepted);
        assert.equal(report.pending, 0);
        assert.equal(report.flushError, null);
      } else throw new Error('unknown worker');
    }
  } finally {
    release.resolve();
    try { await f.dispose(); } catch (error) { if (report) report.cleanupError = String(error); else throw error; }
  }
  process.send?.(report);
  process.disconnect?.();
} else {
  test('one formally loaded coordinator supplies the same journal, gate and real services to inventory union', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-scope-'));
    let f;
    t.after(async () => {
      try { await f?.dispose(); }
      finally {
        assert.equal(path.dirname(root), path.resolve(tmpdir()));
        assert.ok(path.basename(root).startsWith('dsh-phase-a-scope-'));
        await rm(root, { recursive: true, force: true });
      }
    });
    f = await createLoadedCoordinatorFixture({ runtime, dataRoot: root });
    const inventoryRuntime = await loadInventoryRuntime(runtime.root);
    const id = (await f.execute('loaded-inventory', 'create', {})).call.result.sessionId;
    const session = f.sessions.get(id);
    session.append('turn/start', { turn: 1 }); session.append('turn/end', { turn: 1 });
    assert.equal(f.journal.pendingEvents(id).length, 2);
    let gateCalls = 0;
    const scan = () => scanInventoryUnion({ runtime: { ...runtime, ...inventoryRuntime },
      dataRoot: path.join(root, 'jsonl'), sessions: f.sessions, backend: f.backend,
      rawBackend: f.rawBackend, query: f.mounted.query, journal: f.journal,
      operationIds: ['loaded-inventory'], participants: ['loaded fixture only'],
      withGate: (kind, key, action) => { gateCalls++; return f.withGate(kind, key, action); } });
    const before = await scan();
    const row = before.records.find(entry => entry.id === id);
    assert.equal(gateCalls, 1);
    assert.equal(row.journal.binding.id, 'loaded-inventory');
    assert.equal(row.live.eventCount, 2);
    assert.equal(row.physicalArtifacts[0].eventCount, 0);
    assert.equal(row.unaccountedLiveEventCount, 0);
    assert.equal(before.journalPending.length, 2);
    assert.equal(before.coverage.gateRequested, true);
    assert.equal(f.loaded.state.consumer.sessions.get(id).id, id);
    await f.sessions.flush(session);
    const after = await scan();
    assert.equal(after.journalPending.length, 0);
    assert.equal(after.records.find(entry => entry.id === id).physicalArtifacts[0].eventCount, 2);
    for (const result of [before, after]) for (const field of ['complete', 'atomic', 'modeEligible', 'globalParticipantsVerified']) assert.equal(result[field], false);
    assert.deepEqual(f.mounted.forbiddenCalls, []);
  });
  for (const kind of ['retained', 'setup', 'flush']) {
    test(`actual framework scope disposal: ${kind}`, { timeout: 15000 }, async t => {
      const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-scope-'));
      let child;
      t.after(async () => {
        if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
        assert.equal(path.dirname(root), path.resolve(tmpdir()));
        assert.ok(path.basename(root).startsWith('dsh-phase-a-scope-'));
        await rm(root, { recursive: true, force: true });
      });
      child = fork(self, ['--runtime-root', runtime.root, '--scope-worker', kind, root], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      let report, timedOut = false;
      child.on('message', value => { report = value; });
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 10000);
      const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
      clearTimeout(timer);
      assert.equal(timedOut, false, 'supervised child did not settle');
      assert.equal(code, 0);
      assert.equal(report?.kind, kind);
      t.diagnostic(JSON.stringify(report));
    });
  }
}

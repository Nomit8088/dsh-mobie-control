// Real installed boot/Include + one original operation journal/gate/result store.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fork } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadControllerRuntime } from './phase-a-controller-fixture.mjs';
import { runtimeRootArgument, assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';
import { createLoadedCoordinatorFixture } from './phase-a-loaded-coordinator.mjs';

const runtime = await loadControllerRuntime(runtimeRootArgument());
const self = fileURLToPath(import.meta.url);
const worker = process.argv.indexOf('--worker');
if (worker >= 0) {
  const mode = process.argv[worker + 1], root = process.argv[worker + 2];
  const report = value => writeFile(path.join(root, 'scope-report.json'), JSON.stringify(value));
  const reached = Promise.withResolvers(), release = Promise.withResolvers();
  let armed = false;
  const f = await createLoadedCoordinatorFixture({ runtime, dataRoot: root, checkpoint(name) {
    if (armed && name === 'after-rawappend') { reached.resolve(); return release.promise; }
  } });
  const id = (await f.execute('created', 'create', {})).call.result.sessionId;
  const session = f.sessions.get(id);
  if (mode === 'inflight') {
    session.append('turn/start', { turn: 1 });
    armed = true;
    const flush = f.control.flush(id);
    await reached.promise;
    let settled = false;
    const disposal = f.scopeDispose().then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    session.append('turn/end', { turn: 1 });
    const acceptedBeforeRelease = f.journal.events(id).length;
    const settledBeforeRelease = settled;
    release.resolve();
    await flush.catch(() => {});
    await disposal;
    let staleAppendError;
    try { session.append('turn/start', { turn: 2 }); } catch (error) { staleAppendError = error.message; }
    await report({ mode, settledBeforeRelease, acceptedBeforeRelease, staleAppendError,
      memoryEvents: session.snapshotEvents().length, journalEvents: f.journal.events(id).length,
      pending: f.journal.pendingEvents(id).length, recoveryRequired: f.journal.state().recoveryRequired,
      diagnostics: f.control.diagnostics });
  } else if (mode === 'rawclosed') {
    await f.rawScopeDispose();
    session.append('turn/start', { turn: 1 });
    const acceptedAfterRawClose = f.journal.events(id).length;
    let flushError;
    try { await f.control.flush(id); } catch (error) { flushError = error.message; }
    let storedEvents;
    try {
      const reader = await f.rawBackend.open(id, 'read');
      try { storedEvents = (await reader.read()).events.length; } finally { await reader.close(); }
    } catch (error) { storedEvents = error.message; }
    await report({ mode, acceptedAfterRawClose, storedEvents, flushError,
      memoryEvents: session.snapshotEvents().length, journalEvents: f.journal.events(id).length,
      pending: f.journal.pendingEvents(id).length, recoveryRequired: f.journal.state().recoveryRequired,
      diagnostics: f.control.diagnostics });
  } else {
    await f.scopeDispose();
    let staleAppendError;
    try { session.append('turn/start', { turn: 1 }); } catch (error) { staleAppendError = error.message; }
    await report({ mode, staleAppendError, memoryEvents: session.snapshotEvents().length,
      journalEvents: f.journal.events(id).length, pending: f.journal.pendingEvents(id).length,
      recoveryRequired: f.journal.state().recoveryRequired });
  }
  // Do not invoke explicit control.shutdown or original fixture cleanup here.
  // Process exit closes only this child's local SQLite connections.
  process.exit(0);
} else {
  async function temporary(t, options = {}) {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-loaded-'));
    let f;
    t.after(async () => {
      try { await f?.dispose(); }
      finally { await assertTemporaryDataRoot(root); await rm(root, { recursive: true, force: true }); }
    });
    f = await createLoadedCoordinatorFixture({ runtime, dataRoot: root, ...options });
    return { f, root };
  }
  async function disposalChild(t, mode) {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-loaded-'));
    t.after(async () => { await assertTemporaryDataRoot(root); await rm(root, { recursive: true, force: true }); });
    const child = fork(self, ['--runtime-root', runtime.root, '--worker', mode, root], { stdio: 'inherit' });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 9000);
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    clearTimeout(timer);
    assert.equal(timedOut, false, `actual scope.dispose did not settle: ${mode}`);
    assert.equal(code, 0);
    return JSON.parse(await readFile(path.join(root, 'scope-report.json'), 'utf8'));
  }

  test('loaded rows construct coordinated real providers before consumer; original operation ID does not replay', async t => {
    const { f } = await temporary(t);
    const result = await f.execute('one', 'create', {});
    const id = result.call.result.sessionId;
    assert.equal(result.call.status, 'completed');
    assert.equal(f.journal.binding(id).id, 'one');
    assert.equal(f.journal.operation('one').status, 'admission_committed');
    assert.equal((await f.execute('one', 'create', {})).reused, true);
    assert.equal(f.sessions.list().length, 1);
    assert.equal(f.loaded.coverage.safe, true);
    assert.equal(f.coverage.fullHost, false);
    assert.equal(f.coverage.complete, false);
    assert.equal(f.loaded.state.coordination.sessionStore.name, 'CoordinatedSessions');
    const trace = f.loaded.state.trace;
    assert.ok(trace.indexOf('coordinated.sessions.ready') < trace.indexOf('consumer.start'));
    assert.ok(trace.indexOf('coordinated.persistence.ready') < trace.indexOf('consumer.start'));
    assert.ok(trace.indexOf('coordinated.controller.ready') < trace.indexOf('consumer.start'));
    for (const name of ['session', 'agent', 'session-persistence-jsonl']) assert.equal(f.loaded.rows.find(row => row.id === name).disabled, true);
    assert.deepEqual(f.mounted.forbiddenCalls, []);
    t.diagnostic(JSON.stringify({ runtime: runtime.version, coverage: f.coverage,
      artifacts: f.loaded.runtime.artifacts, basePatchSha256: f.loaded.runtime.basePatchSha256 }));
  });
  test('normal controller-owned plugin event is synchronously accepted then flushed to actual JSONL', async t => {
    const { f } = await temporary(t);
    const id = (await f.execute('normal-event', 'create', {})).call.result.sessionId;
    const session = f.sessions.get(id);
    runtime.session.appendPluginRecord(session, 'plugin:phasea/loaded', { marker: 'normal-live' });
    assert.equal(f.journal.events(id).length, 1, 'capture completes before appendPluginRecord returns');
    assert.equal(f.journal.pendingEvents(id).length, 1);
    await f.sessions.flush(session);
    assert.equal(f.journal.pendingEvents(id).length, 0);
    const reader = await f.rawBackend.open(id, 'read');
    try { assert.equal((await reader.read()).events[0].data.marker, 'normal-live'); }
    finally { await reader.close(); }
    assert.deepEqual(f.control.diagnostics, []);
    assert.deepEqual(f.mounted.forbiddenCalls, []);
  });
  test('loaded actual fork preserves accepted live prefix and binds fresh final ID to original fork operation', async t => {
    const { f } = await temporary(t);
    const source = (await f.execute('source', 'create', {})).call.result.sessionId;
    const session = f.sessions.get(source);
    session.append('turn/start', { turn: 1 }); session.append('turn/end', { turn: 1 });
    assert.equal(f.journal.pendingEvents(source).length, 2);
    await f.control.flush(source);
    const forked = await f.execute('fork', 'fork', { sessionId: source });
    const id = forked.call.result.sessionId;
    assert.notEqual(id, source);
    assert.equal(f.journal.binding(id).id, 'fork');
    const reader = await f.rawBackend.open(id, 'read');
    try { assert.equal(reader.header.isSeeded, true); assert.ok((await reader.read()).events.length >= 2); }
    finally { await reader.close(); }
    assert.equal((await f.execute('fork', 'fork', { sessionId: source })).call.result.sessionId, id);
    assert.deepEqual(f.mounted.forbiddenCalls, []);
  });
  test('loaded provider chain applies current-login revoke without erasing account ACL for L2', async t => {
    const { f } = await temporary(t);
    const id = (await f.execute('L1', 'create', {})).call.result.sessionId;
    f.journal.revoke('L1');
    await assert.rejects(f.execute('L1', 'create', {}), /LOGIN_REVOKED/);
    const next = await f.execute('L2', 'create', { sessionId: id }, { loginId: 'L2' });
    assert.equal(next.call.result.sessionId, id);
    assert.equal(f.journal.binding(id).id, 'L1');
    await assert.rejects(f.execute('other', 'create', { sessionId: id }, { owner: 'mallory', loginId: 'LM' }), /EXISTING_ACL_DENIED/);
  });
  for (const [bundleOptions, diagnostic] of [
    [{ omitProviders: ['session-persistence-jsonl'] }, { code: 'PROVIDER_COUNT', id: 'session-persistence-jsonl', count: 0 }],
    [{ duplicateProvider: true }, { code: 'PROVIDER_COUNT', id: 'session', count: 2 }],
    [{ missingBundle: true }, { code: 'SKIPPED_BUNDLE' }],
  ]) {
    test(`loaded formal-row diagnostics reject ${JSON.stringify(bundleOptions)}`, async t => {
      await assert.rejects(temporary(t, { bundleOptions }), error => {
        assert.match(error.message, /PHASE_A_BUNDLE_UNSAFE/);
        assert.ok(error.diagnostics.some(item => Object.entries(diagnostic).every(([key, value]) => item[key] === value)));
        return true;
      });
    });
  }
  test('actual loaded scope.dispose detaches Session and rejects post-disposal append', { timeout: 15000 }, async t => {
    const report = await disposalChild(t, 'closed');
    assert.match(report.staleAppendError, /cannot append outside a SessionStore/);
    assert.equal(report.memoryEvents, 0);
    assert.equal(report.journalEvents, 0);
    assert.equal(report.pending, 0);
    assert.equal(report.recoveryRequired, false);
    t.diagnostic(JSON.stringify(report));
  });
  test('actual raw scope.dispose followed by live event is an explicit lifecycle boundary', { timeout: 15000 }, async t => {
    const report = await disposalChild(t, 'rawclosed');
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.acceptedAfterRawClose, 1);
    assert.equal(report.memoryEvents, 1);
    assert.equal(report.journalEvents, 1);
    assert.equal(report.storedEvents, 0);
    assert.match(report.flushError, /append on a closed handle/);
    assert.equal(report.pending, 1);
    assert.equal(report.recoveryRequired, true);
    assert.equal(report.diagnostics.length, 1);
  });
  test('actual loaded scope.dispose waits for in-flight flush and preserves its live suffix', { timeout: 15000 }, async t => {
    const report = await disposalChild(t, 'inflight');
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.settledBeforeRelease, false);
    assert.match(report.staleAppendError, /cannot append outside a SessionStore/);
    assert.equal(report.memoryEvents, 2);
    assert.equal(report.acceptedBeforeRelease, 2);
    assert.equal(report.journalEvents, 2);
    assert.equal(report.pending, 0);
    assert.deepEqual(report.diagnostics, []);
  });
}

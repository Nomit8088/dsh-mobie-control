// Real installed Cordis/SessionStore/JSONL; only journal and probe sources live
// here. OS-temp data only. No turns, model, tools, approval, or real profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openAdmissionJournal } from './phase-a-admission-journal.mjs';
import { createDurableProviderFixture } from './phase-a-durable-provider.mjs';
import { assertTemporaryDataRoot, loadJsonlRuntime, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';

const runtime = await loadJsonlRuntime(runtimeRootArgument());
const publish = (session, marker) => runtime.session.appendPluginRecord(session, 'plugin:phasea/probe', { marker });
function dispatch(journal, id) {
  const operationId = `op-${id}`;
  journal.beginOperation(operationId, { owner: 'U1', loginId: 'L1', expectedRevision: journal.state().revision, input: { kind: 'create', id } });
  journal.dispatch(operationId, id);
  return operationId;
}
async function live(f, journal, id) {
  const operationId = dispatch(journal, id);
  const session = f.sessions.prepare(id);
  const handle = await f.backend.create(session.header);
  await handle.flush();
  // JSONL create.header may omit delegationDepth; its persisted public read
  // header includes that default. Record the actual durable catalog receipt.
  journal.recordHost(operationId, await receipt(f, id));
  journal.commitPublication(operationId);
  const detach = f.sessions.enter(session);
  f.sessions.announce(session);
  return { session, handle, detach, operationId };
}
async function receipt(f, id) {
  const reader = await f.rawBackend.open(id, 'read');
  try { return reader.header; }
  finally { await reader.close(); }
}
async function disk(f, id) {
  const reader = await f.rawBackend.open(id, 'read');
  try { return (await reader.read()).events; }
  finally { await reader.close(); }
}
async function setup(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-durable-'));
  const dataRoot = path.join(root, 'sessions');
  const file = path.join(root, 'admission.sqlite');
  const journals = new Set();
  const fixtures = [];
  async function openJournal(boot = false) {
    const journal = await openAdmissionJournal(file, { boot });
    journals.add(journal);
    return journal;
  }
  const journal = await openJournal();
  async function open(current = journal, extra = {}) {
    const fixture = await createDurableProviderFixture({ runtime, dataRoot, journal: current, ...options, ...extra });
    fixtures.push(fixture);
    return fixture;
  }
  t.after(async () => {
    for (const fixture of [...fixtures].reverse()) await fixture.dispose();
    for (const current of journals) current.close();
    const checked = await assertTemporaryDataRoot(root);
    assert.equal(checked, root);
    await rm(checked, { recursive: true, force: true });
  });
  return { root, dataRoot, file, journal, openJournal, open, fixture: await open() };
}

if (process.argv.includes('--durable-crash-child')) {
  const point = process.env.DSH_PHASE_A_DURABLE_POINT;
  const root = await assertTemporaryDataRoot(process.env.DSH_PHASE_A_DURABLE_ROOT);
  const journal = await openAdmissionJournal(path.join(root, 'admission.sqlite'));
  let armed = false;
  const f = await createDurableProviderFixture({ runtime, dataRoot: path.join(root, 'sessions'), journal,
    checkpoint(kind) { if (armed && kind === point) process.exit(42); },
  });
  const { session } = await live(f, journal, 'crash-window');
  armed = true;
  publish(session, point);
  await f.control.flush(session.id);
  throw new Error(`checkpoint not reached: ${point}`);
} else {
  test('formal independent Context providers synchronously journal normal live events and reload exact JSONL', { timeout: 10000 }, async t => {
    const calls = [];
    const { fixture: f, journal, open } = await setup(t, { gate: async (kind, id, fn) => { calls.push([kind, id]); return fn(); } });
    assert.notEqual(f.rawContext, f.outerContext);
    assert.equal(f.ctx.get('sessionPersistence'), f.backend);
    let rawEvents = 0;
    const off = f.rawContext.on('session/event', () => { rawEvents++; });
    const { session, handle, detach, operationId } = await live(f, journal, 'normal');
    assert.equal(handle.header.delegationDepth, undefined, 'create returns the original header');
    assert.equal(journal.operation(operationId).hostHeader.delegationDepth, 0, 'receipt records the persisted public read header');
    publish(session, 'one'); publish(session, 'two');
    assert.equal(journal.pendingEvents(session.id).length, 2, 'acceptEvent completes before publish returns');
    assert.equal(rawEvents, 0, 'raw JSONL live subscriptions remain isolated by Context');
    assert.equal(await f.sessions.flush(session), true);
    assert.equal(f.control.pending, 0);
    assert.deepEqual((await disk(f, session.id)).map(event => event.data.marker), ['one', 'two']);
    publish(session, 'three');
    await handle.close(); detach();
    await f.dispose();
    const remount = await open();
    assert.deepEqual((await disk(remount, session.id)).map(event => event.data.marker), ['one', 'two', 'three']);
    assert.equal(journal.operation(operationId).status, 'admission_committed');
    assert.ok(journal.access(session.id));
    for (const name of ['create', 'append', 'flush', 'close']) assert.ok(calls.some(([kind]) => kind === name), name);
    assert.deepEqual(f.control.diagnostics, []);
    off();
    t.diagnostic(JSON.stringify({ runtimeVersion: runtime.version, artifacts: runtime.artifacts }));
  });

  test('events after final raw close survive durable unload and controlled boot reconciliation without publication', { timeout: 10000 }, async t => {
    const { fixture: f, journal, open, openJournal } = await setup(t);
    const { session, handle, operationId } = await live(f, journal, 'closed-writer');
    await handle.close();
    publish(session, 'after-writer-closed');
    assert.equal(journal.pendingEvents(session.id).length, 1);
    assert.deepEqual(await disk(f, session.id), []);
    await f.dispose(); journal.close();
    const boot = await openJournal(true);
    const restored = await open(boot);
    assert.equal(boot.state().recoveryRequired, true);
    const before = boot.access(session.id);
    assert.deepEqual(await restored.control.reconcileEvents(session.id), { verified: 1, appended: 1, marked: 1 });
    assert.deepEqual((await disk(restored, session.id)).map(event => event.data.marker), ['after-writer-closed']);
    assert.equal(boot.pendingEvents(session.id).length, 0);
    assert.equal(boot.state().recoveryRequired, true, 'event recovery never clears boot block');
    assert.deepEqual(boot.access(session.id), before, 'recovery does not change ACL');
    assert.equal(boot.operation(operationId).status, 'admission_committed');
    assert.throws(() => dispatch(boot, 'new-forbidden'), /RECOVERY_REQUIRED/);
    assert.deepEqual(restored.sessions.list(), [], 'recovery publishes no Session');
    assert.deepEqual(await restored.control.reconcileEvents(session.id), { verified: 1, appended: 0, marked: 0 });
  });

  test('same seq with different full event content blocks without overwrite or markFlushed', { timeout: 10000 }, async t => {
    const { fixture: f, journal } = await setup(t);
    const id = 'content-conflict';
    const operationId = dispatch(journal, id);
    const session = f.sessions.prepare(id);
    const raw = await f.rawBackend.create(session.header);
    const conflict = { seq: 0, time: 1, type: 'plugin:phasea/probe', ignorable: true, data: { marker: 'conflicting-existing' } };
    await raw.append([conflict]); await raw.flush(); await raw.close();
    journal.recordHost(operationId, await receipt(f, id)); journal.commitPublication(operationId);
    f.sessions.enter(session); f.sessions.announce(session);
    publish(session, 'intended-live');
    await assert.rejects(f.control.reconcileEvents(id), /CONTENT_CONFLICT/);
    assert.deepEqual(await disk(f, id), [conflict]);
    assert.equal(journal.pendingEvents(id).length, 1);
    assert.equal(journal.state().recoveryRequired, true);
    assert.throws(() => dispatch(journal, 'conflict-new'), /RECOVERY_REQUIRED/);
  });

  test('capture failure blocks journal while already-mutated live memory remains observable', { timeout: 10000 }, async t => {
    const { fixture: base, journal, open } = await setup(t);
    await base.dispose();
    const failedJournal = { ...journal, acceptEvent() { throw new Error('injected-journal-capture'); } };
    const f = await open(failedJournal);
    const { session } = await live(f, journal, 'capture-fail');
    publish(session, 'mutated-before-observer');
    assert.equal(session.snapshotEvents().length, 1);
    assert.equal(journal.events(session.id).length, 0, 'failed journal capture has not durably retained the event');
    assert.equal(journal.state().recoveryRequired, true);
    assert.ok(f.control.diagnostics.some(error => error.includes('injected-journal-capture')));
    assert.throws(() => dispatch(journal, 'capture-new'), /RECOVERY_REQUIRED/);
    assert.deepEqual(await disk(f, session.id), []);
  });

  test('raw flush failure retains pending durable rows and blocks fresh authorization', { timeout: 10000 }, async t => {
    let fail = false;
    const { fixture: f, journal, openJournal, open } = await setup(t, { gate: async (kind, _id, fn) => {
      if (fail && kind === 'flush') throw new Error('injected-raw-flush');
      return fn();
    } });
    const { session } = await live(f, journal, 'flush-fail');
    publish(session, 'durable-despite-raw-failure');
    fail = true;
    await assert.rejects(f.control.flush(session.id), /injected-raw-flush/);
    assert.equal(journal.pendingEvents(session.id).length, 1);
    assert.equal((await disk(f, session.id)).length, 1, 'append can be readable after the flush failure');
    await assert.rejects(f.control.reconcileEvents(session.id), /injected-raw-flush/);
    assert.equal(journal.pendingEvents(session.id).length, 1, 'equal existing bytes still require successful flush before CAS');
    assert.equal(journal.state().recoveryRequired, true);
    assert.throws(() => dispatch(journal, 'flush-new'), /RECOVERY_REQUIRED/);
    fail = false;
    await f.dispose(); journal.close();
    const boot = await openJournal(true);
    const restored = await open(boot);
    await restored.control.reconcileEvents(session.id);
    assert.equal(boot.pendingEvents(session.id).length, 0);
    assert.equal(boot.state().recoveryRequired, true);
    assert.deepEqual((await disk(restored, session.id)).map(event => event.data.marker), ['durable-despite-raw-failure']);
  });

  test('reconciliation never creates a missing candidate or invents its receipt', { timeout: 10000 }, async t => {
    const { fixture: f, journal } = await setup(t);
    const operationId = dispatch(journal, 'missing-session');
    journal.acceptEvent(operationId, 'missing-session', { seq: 0, time: 1, type: 'plugin:phasea/probe', data: { marker: 'journal-only' } });
    await assert.rejects(f.control.reconcileEvents('missing-session'));
    assert.equal(await f.rawBackend.stat('missing-session'), undefined);
    assert.equal(journal.operation(operationId).status, 'dispatched');
    assert.equal(journal.pendingEvents('missing-session').length, 1);
  });

  test('ordinary public read of an absent session does not permanently block admission', { timeout: 10000 }, async t => {
    const { fixture: f, journal } = await setup(t);
    await assert.rejects(f.backend.open('ordinary-absent', 'read'), { name: 'SessionPersistenceNotFoundError' });
    assert.equal(journal.state().recoveryRequired, false);
    const { session } = await live(f, journal, 'after-read-miss');
    publish(session, 'still-admitted');
    await f.control.flush(session.id);
    assert.equal(journal.pendingEvents(session.id).length, 0);
  });

  test('public session flush writer-busy refusal keeps durable pending and retries without permanent block', { timeout: 10000 }, async t => {
    let busy = false;
    let actions = 0;
    const { fixture: f, journal } = await setup(t, { gate: async (_kind, _id, action) => {
      if (busy) throw Object.assign(new Error('deterministic cooperative lease busy'), { code: 'PHASE_A_WRITER_BUSY' });
      actions++;
      return action();
    } });
    const { session } = await live(f, journal, 'retry-busy');
    publish(session, 'retained-while-busy');
    const before = actions;
    busy = true;
    await assert.rejects(f.sessions.flush(session), { code: 'PHASE_A_WRITER_BUSY' });
    assert.equal(actions, before, 'busy gate never entered a raw mutation');
    assert.equal(journal.pendingEvents(session.id).length, 1);
    assert.equal(journal.state().recoveryRequired, false);
    busy = false;
    assert.equal(await f.sessions.flush(session), true);
    assert.equal(journal.pendingEvents(session.id).length, 0);
    assert.equal(journal.state().recoveryRequired, false);
    assert.deepEqual((await disk(f, session.id)).map(event => event.data.marker), ['retained-while-busy']);
    await live(f, journal, 'after-busy');
  });

  test('temporary reconcile writer retained after busy close is closed by explicit shutdown retry', { timeout: 10000 }, async t => {
    let busy = false;
    let arm = false;
    const { fixture: f, journal } = await setup(t, {
      gate: async (kind, _id, action) => {
        if (busy && kind === 'close') throw Object.assign(new Error('temporary writer close lease busy'), { code: 'PHASE_A_WRITER_BUSY' });
        return action();
      },
      checkpoint(kind) { if (arm && kind === 'before-mark') busy = true; },
    });
    const { session, handle } = await live(f, journal, 'temporary-close');
    await handle.close();
    publish(session, 'requires-temporary-writer');
    arm = true;
    await assert.rejects(f.control.reconcileEvents(session.id), { code: 'PHASE_A_WRITER_BUSY' });
    assert.equal(journal.pendingEvents(session.id).length, 0, 'data was flushed and CAS marked before close refused');
    assert.equal(journal.state().recoveryRequired, false);
    await assert.rejects(f.rawBackend.open(session.id, 'write'), { name: 'SessionAlreadyOwnedError' });
    await assert.rejects(f.control.shutdown(), { code: 'PHASE_A_WRITER_BUSY' });
    assert.equal(journal.state().recoveryRequired, false);
    busy = false;
    await f.control.shutdown();
    const replacement = await f.rawBackend.open(session.id, 'write');
    await replacement.close();
    assert.deepEqual((await disk(f, session.id)).map(event => event.data.marker), ['requires-temporary-writer']);
  });

  test('matching session id cannot replace the full recorded Host header', { timeout: 10000 }, async t => {
    const { fixture: f, journal } = await setup(t);
    const id = 'header-conflict';
    const operationId = dispatch(journal, id);
    const header = f.header(id);
    const raw = await f.rawBackend.create(header);
    await raw.flush(); await raw.close();
    journal.recordHost(operationId, { ...await receipt(f, id), createdAt: header.createdAt + 1 });
    journal.commitPublication(operationId);
    journal.acceptEvent(operationId, id, { seq: 0, time: 1, type: 'plugin:phasea/probe', ignorable: true, data: { marker: 'blocked' } });
    await assert.rejects(f.control.reconcileEvents(id), /HOST_HEADER_CONFLICT/);
    assert.deepEqual(await disk(f, id), []);
    assert.equal(journal.pendingEvents(id).length, 1);
    assert.equal(journal.state().recoveryRequired, true);
  });

  test('reconciliation refuses a missing event prefix without synthesizing events', { timeout: 10000 }, async t => {
    const { fixture: f, journal } = await setup(t);
    const { session } = await live(f, journal, 'prefix-gap');
    journal.acceptEvent(journal.binding(session.id).id, session.id, { seq: 1, time: 1, type: 'plugin:phasea/probe', ignorable: true, data: { marker: 'missing-zero' } });
    await assert.rejects(f.control.reconcileEvents(session.id), /MISSING_PREFIX/);
    assert.deepEqual(await disk(f, session.id), []);
    assert.equal(journal.pendingEvents(session.id).length, 1);
  });

  for (const point of ['after-journal', 'after-rawappend', 'before-mark']) {
    test(`real child exit ${point} recovers exactly once while boot publication stays blocked`, { timeout: 15000 }, async t => {
      const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-durable-crash-'));
      t.after(async () => {
        const checked = await assertTemporaryDataRoot(root);
        assert.equal(checked, root);
        await rm(checked, { recursive: true, force: true });
      });
      const exit = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--durable-crash-child'], {
          stdio: 'inherit', env: { ...process.env, DSH_PHASE_A_DURABLE_ROOT: root, DSH_PHASE_A_DURABLE_POINT: point },
        });
        let timedOut = false;
        const watchdog = setTimeout(() => { timedOut = true; child.kill(); }, 8000);
        child.on('error', error => { clearTimeout(watchdog); reject(error); });
        child.on('exit', code => {
          clearTimeout(watchdog);
          if (timedOut) reject(new Error('durable child exceeded 8s watchdog and has exited'));
          else resolve(code);
        });
      });
      assert.equal(exit, 42);
      const journal = await openAdmissionJournal(path.join(root, 'admission.sqlite'), { boot: true });
      let restored;
      try {
        assert.equal(journal.pendingEvents('crash-window').length, 1);
        const rows = journal.events('crash-window');
        restored = await createDurableProviderFixture({ runtime, dataRoot: path.join(root, 'sessions'), journal });
        const result = await restored.control.reconcileEvents('crash-window');
        assert.equal(result.marked, 1);
        assert.deepEqual(await disk(restored, 'crash-window'), rows.map(row => row.event));
        assert.deepEqual(await restored.control.reconcileEvents('crash-window'), { verified: 1, appended: 0, marked: 0 });
        assert.equal(journal.state().recoveryRequired, true);
        assert.throws(() => dispatch(journal, 'boot-new'), /RECOVERY_REQUIRED/);
        assert.deepEqual(restored.sessions.list(), []);
      } finally { if (restored) await restored.dispose(); journal.close(); }
    });
  }
}

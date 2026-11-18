#!/usr/bin/env node
// Same isolated chain: durable journal + separate process gate + real JSONL /
// SessionStore + strict physical scanner. No Agent/model/tool/profile/network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createIntegratedFixture } from './phase-a-integrated.mjs';
import { loadInventoryRuntime } from './phase-a-inventory.mjs';
import { runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';
import { openAdmissionJournal } from './phase-a-admission-journal.mjs';
import { openWriterGate } from './phase-a-writer-gate.mjs';

const runtimeRoot = runtimeRootArgument();
const runtime = await loadInventoryRuntime(runtimeRoot);
const self = fileURLToPath(import.meta.url);
const emit = session => runtime.session.appendPluginRecord(session, 'plugin:phasea/integrated', { marker: 'fixture-only' });
const crashAt = process.argv.indexOf('--crash');
const holdAt = process.argv.indexOf('--hold-gate');
if (crashAt >= 0) {
  const [root, point] = process.argv.slice(crashAt + 1);
  const f = await createIntegratedFixture({ runtime, dataRoot: root, checkpoint(current) { if (current === point) process.exit(86); } });
  const created = await f.createCandidate('crash-op', 'crash-session');
  emit(created.session);
  await f.flush('crash-session');
  throw new Error(`Checkpoint not reached: ${point}`);
} else if (holdAt >= 0) {
  const gate = await openWriterGate(path.join(process.argv[holdAt + 1], 'writer.sqlite'));
  const lease = gate.tryAcquire('child-inventory-fence');
  assert.equal(lease.acquired, true);
  const resume = new Promise(resolve => process.once('message', resolve));
  process.send({ held: true });
  try { await resume; } finally { lease.release(); gate.close(); }
} else {
  console.log(JSON.stringify({ runtime: runtime.version, node: process.version, artifacts: [...runtime.artifacts, runtime.catalogArtifact], scope: 'integrated temporary provider + journal + cooperative gate; complete host inventory remains false' }));
  async function fixture(t, options = {}) {
    const root = options.root ?? await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-integrated-'));
    const resources = [];
    const children = new Set();
    t.after(async () => {
      const errors = [];
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited;
        }
      }
      for (const resource of resources.reverse()) try { await resource(); } catch (error) { errors.push(error); }
      const resolved = path.resolve(root);
      assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
      assert.ok(path.basename(resolved).startsWith('dsh-phase-a-integrated-'));
      if (errors.length === 0) await rm(resolved, { recursive: true, force: true });
      if (errors.length) throw new AggregateError(errors, 'Integrated test cleanup failed');
    });
    const f = await createIntegratedFixture({ runtime, dataRoot: root, ...options });
    resources.push(() => f.disposeAll());
    return { ...f, root, resources, children };
  }
  function child(args, { ipc = false, children } = {}) {
    const process_ = spawn(process.execPath, [self, '--runtime-root', runtimeRoot, ...args], { stdio: ipc ? ['ignore', 'inherit', 'inherit', 'ipc'] : ['ignore', 'inherit', 'inherit'] });
    children?.add(process_);
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; process_.kill(); }, 10000);
    const exited = new Promise((resolve, reject) => {
      process_.once('error', error => { clearTimeout(deadline); reject(error); });
      process_.once('exit', (code, signal) => { clearTimeout(deadline); timedOut ? reject(new Error('Integrated child exceeded 10s and was terminated')) : resolve({ code, signal }); });
    });
    return { process: process_, exited };
  }

  test('one chain commits private admission before publication and persists a real live event', async t => {
    const f = await fixture(t);
    const observed = [];
    f.ctx.on('session/created', session => observed.push({ access: f.journal.access(session.id), op: f.journal.binding(session.id) }));
    const result = await f.createCandidate('one', 'one-session');
    assert.equal(observed.length, 1);
    assert.equal(observed[0].access.owner, 'alice');
    assert.equal(observed[0].access.visibility, 'private');
    assert.equal(observed[0].op.status, 'admission_committed');
    emit(result.session);
    assert.equal(f.journal.pendingEvents('one-session').length, 1, 'listener commits acceptance synchronously');
    await f.flush('one-session');
    assert.equal(f.journal.pendingEvents('one-session').length, 0);
    const h = await f.rawBackend.open('one-session', 'read');
    try { assert.equal((await h.read()).events.length, 1); } finally { await h.close(); }
    const reuse = await f.createCandidate('one', 'one-session');
    assert.equal(reuse.reused, true); assert.equal(observed.length, 1);
    await assert.rejects(f.createCandidate('one', 'other-session'), /CONFLICT/);
    await assert.rejects(f.createCandidate('steal', 'one-session', { owner: 'bob', loginId: 'L2' }), /already exists|ACL|RESERVED/);
    assert.equal(f.journal.access('one-session').owner, 'alice');
  });

  test('revocation between receipt and publication preserves the candidate but publishes no ACL/session', async t => {
    let second;
    let revoked = false;
    const f = await fixture(t, { checkpoint(point) { if (point === 'after-receipt' && !revoked) { revoked = true; second.revoke('L1'); } } });
    second = await openAdmissionJournal(path.join(f.root, 'admission.sqlite')); f.resources.push(() => second.close());
    await assert.rejects(f.createCandidate('revoked', 'revoked-session'), /REVIS|REVOK|CONFLICT/);
    assert.equal(f.sessions.list().length, 0); assert.equal(f.journal.access('revoked-session'), null);
    assert.equal((await f.rawBackend.stat('revoked-session')).header.id, 'revoked-session');
    assert.equal((await f.createCandidate('revoked', 'revoked-session', { expectedRevision: 7 })).reused, true);
    const next = await f.createCandidate('l2', 'l2-session', { loginId: 'L2' });
    assert.equal(next.operation.status, 'admission_committed');
    assert.equal(f.journal.access('l2-session').owner, 'alice');
  });

  test('failed private commit leaves no publication and the original ID is reconciled without replay', async t => {
    const f = await fixture(t);
    await assert.rejects(f.createCandidate('failed', 'failed-session', { failCommit: true }), /FAIL|INJECT/);
    assert.equal(f.sessions.list().length, 0); assert.equal(f.journal.access('failed-session'), null);
    const before = (await f.rawBackend.stat('failed-session')).header;
    const reused = await f.createCandidate('failed', 'failed-session');
    assert.equal(reused.reused, true);
    assert.deepEqual((await f.rawBackend.stat('failed-session')).header, before);
    assert.equal(f.journal.operation('failed').status, 'unknown');
  });

  test('a separate process gate blocks raw apply while acceptance and revocation continue', async t => {
    const f = await fixture(t);
    const l1 = await f.createCandidate('l1', 'l1-session');
    await f.createCandidate('l2', 'l2-session', { loginId: 'L2' });
    const worker = child(['--hold-gate', f.root], { ipc: true, children: f.children });
    const ready = new Promise((resolve, reject) => {
      worker.process.once('message', resolve); worker.exited.then(() => reject(new Error('Gate child exited before readiness')), reject);
    });
    assert.deepEqual(await ready, { held: true });
    try {
      emit(l1.session);
      assert.equal(f.journal.pendingEvents('l1-session').length, 1);
      await assert.rejects(f.flush('l1-session'), error => error.code === 'PHASE_A_WRITER_BUSY');
      await assert.rejects(f.sessions.flush(l1.session), error => error.code === 'PHASE_A_WRITER_BUSY');
      assert.equal(f.journal.pendingEvents('l1-session').length, 1);
      assert.equal(f.journal.state().recoveryRequired, false, 'known busy must not permanently block authority');
      f.journal.revoke('L1');
      assert.equal(f.journal.access('l1-session'), null);
      assert.equal(f.journal.access('l2-session').owner, 'alice');
    } finally { worker.process.send('release'); await worker.exited; }
    // Trusted host output can be durably reconciled after revocation; that does
    // not restore the revoked login's access or publish new business authority.
    await f.reconcileEvents('l1-session');
    assert.equal(f.journal.pendingEvents('l1-session').length, 0);
    assert.equal(f.journal.access('l1-session'), null);
    assert.equal(f.journal.state().recoveryRequired, false);
    await f.createCandidate('fresh-l2', 'fresh-l2-session', { loginId: 'L2' });
  });

  test('ordinary missing read is a clean refusal and does not block a later candidate', async t => {
    const f = await fixture(t);
    await assert.rejects(f.backend.open('absent', 'read'), error => error.name === 'SessionPersistenceNotFoundError');
    assert.equal(f.journal.state().recoveryRequired, false);
    assert.equal((await f.createCandidate('after-missing', 'after-missing-session')).operation.status, 'admission_committed');
  });

  test('integrated inventory reports live/pending evidence but never upgrades complete or enables mode', async t => {
    const f = await fixture(t);
    const created = await f.createCandidate('inventory-op', 'inventory-session');
    emit(created.session);
    const report = await f.inspectModeEligibility();
    assert.equal(report.complete, false); assert.equal(report.atomic, false); assert.equal(report.modeEligible, false);
    assert.deepEqual(report.liveSessionIds, ['inventory-session']); assert.equal(report.pendingEventCount, 1);
    assert.equal(report.artifacts.filter(item => item.valid).length, 1);
    await f.flush('inventory-session');
    const clean = await f.inspectModeEligibility();
    assert.equal(clean.pendingEventCount, 0); assert.equal(clean.modeEligible, false);
    assert.equal(clean.complete, false);
  });

  for (const point of ['after-intent', 'after-dispatch', 'after-create', 'after-receipt', 'after-admission-commit', 'after-journal', 'after-rawappend', 'before-mark']) {
    test(`process death at ${point}: original-ID lookup, durable events, no automatic host replay/publication`, async t => {
      const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-integrated-'));
      let composed = false;
      t.after(async () => {
        if (composed) return;
        const resolved = path.resolve(root);
        assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
        assert.ok(path.basename(resolved).startsWith('dsh-phase-a-integrated-'));
        await rm(resolved, { recursive: true, force: true });
      });
      const worker = child(['--crash', root, point]);
      const exit = await worker.exited;
      assert.equal(exit.code, 86);
      const f = await fixture(t, { root, boot: true });
      composed = true;
      assert.equal(f.journal.state().recoveryRequired, true);
      assert.equal(f.sessions.list().length, 0);
      const op = f.journal.operation('crash-op'); assert.ok(op);
      const reuse = await f.createCandidate('crash-op', 'crash-session', { expectedRevision: 7 });
      assert.equal(reuse.reused, true);
      await assert.rejects(f.createCandidate('new', 'new-session'), /RECOVERY|BLOCK/);
      if (['after-journal', 'after-rawappend', 'before-mark'].includes(point)) {
        assert.equal(f.journal.events('crash-session').length, 1);
        await f.reconcileEvents('crash-session');
        await f.reconcileEvents('crash-session');
        const h = await f.rawBackend.open('crash-session', 'read');
        try { assert.equal((await h.read()).events.length, 1, 'recovery must neither lose nor duplicate the accepted event'); }
        finally { await h.close(); }
        assert.equal(f.journal.pendingEvents('crash-session').length, 0);
        assert.equal(f.journal.state().recoveryRequired, true, 'event reconciliation cannot open platform authority');
        assert.equal(f.sessions.list().length, 0);
      }
    });
  }
}

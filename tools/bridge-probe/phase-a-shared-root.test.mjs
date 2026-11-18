import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadControllerRuntime } from './phase-a-controller-fixture.mjs';
import { runtimeRootArgument, assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';
import { openWriterGate } from './phase-a-writer-gate.mjs';
import { createSharedRootFixture, normalHostWrite, inspectProfileOptionality, createHomeGateProfiles } from './phase-a-shared-root-fixture.mjs';

const runtime = await loadControllerRuntime(runtimeRootArgument());
async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-shared-root-'));
  let f;
  t.after(async () => { try { await f?.dispose(); } finally {
    await assertTemporaryDataRoot(root); await rm(root, { recursive: true, force: true });
  } });
  f = await createSharedRootFixture({ runtime, dataRoot: root });
  return f;
}
function sameRoot(root, stored) {
  assert.equal(stored.jsonlRoot, root);
  const relative = path.relative(root, stored.path);
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  assert.equal(stored.header.id, stored.finalId);
  assert.equal(stored.coordinationLoaded, false);
  assert.deepEqual(stored.forbiddenCalls, []);
}

test('held loaded coordinator gate blocks a cooperating connection but not another normal Context controller create/fork on the same physical root', async t => {
  const f = await setup(t);
  const c = f.coordinator;
  const host = await f.createUncoordinatedHost();
  const gate = await openWriterGate(f.writerGateFile);
  f.addCleanup(() => gate.close());
  const observed = await c.withGate('inventory', 'context-counterexample', async () => {
    const before = await c.rawBackend.list();
    const busy = gate.tryAcquire('cooperating-positive-control');
    assert.deepEqual({ acquired: busy.acquired, reason: busy.reason }, { acquired: false, reason: 'busy' });
    const created = await normalHostWrite(host, 'create');
    // A completed synthetic turn enables the actual normal fork API; no model call.
    const source = host.sessions.get(created.finalId);
    source.append('turn/start', { turn: 1 }); source.append('turn/end', { turn: 1 });
    await host.sessions.flush(source);
    const forked = await normalHostWrite(host, 'fork', { sessionId: created.finalId });
    for (const value of [created, forked]) {
      sameRoot(f.jsonlRoot, value);
      assert.equal(before.some(row => row.header.id === value.finalId), false);
      assert.equal(c.journal.binding(value.finalId), null);
      const stored = await c.rawBackend.stat(value.finalId);
      assert.equal(await realpath(stored.location.path), value.path);
    }
    assert.notEqual(created.finalId, forked.finalId);
    assert.equal(forked.header.isSeeded, true);
    assert.ok(forked.events.length >= 2);
    const stillBusy = gate.tryAcquire('held-through-host-final-results');
    assert.equal(stillBusy.acquired, false);
    return { samePhysicalRoot: f.jsonlRoot, gateFile: f.writerGateFile, initialIds: before.map(row => row.header.id),
      created, forked, gateHeldAcrossFinalResults: true, journalBindingForBoth: null };
  });
  const released = gate.tryAcquire('after-coordinator-release');
  assert.equal(released.acquired, true); released.release();
  gate.close();
  assert.deepEqual(c.mounted.forbiddenCalls, []);
  t.diagnostic(JSON.stringify(observed));
});

test('normal controller/AgentLoop in another process creates new same-root files while the loaded coordinator holds its gate', async t => {
  const f = await setup(t);
  const c = f.coordinator;
  const report = await c.withGate('inventory', 'process-counterexample', async () => {
    const initial = await c.rawBackend.list();
    const child = await f.runHostChild([{ method: 'create', completedTurn: true }, { method: 'fork', sourcePrevious: true }]);
    assert.notEqual(child.pid, process.pid);
    assert.equal(child.gateFile, f.writerGateFile);
    assert.deepEqual(child.gateAttempt, { acquired: false, reason: 'busy' });
    for (const value of child.writes) {
      sameRoot(f.jsonlRoot, value);
      assert.equal(initial.some(row => row.header.id === value.finalId), false);
      assert.equal(c.journal.binding(value.finalId), null);
      const actual = await c.rawBackend.stat(value.finalId);
      assert.equal(await realpath(actual.location.path), value.path);
    }
    return child;
  });
  t.diagnostic(JSON.stringify({ ...report, sameRoot: f.jsonlRoot, fullHost: false,
    conclusion: 'normal unparticipating Host APIs bypass this cooperative gate, without arbitrary file writes' }));
});

test('formal home layer loads a shared gate guard into two independent profiles; normal create/fork are busy while the same gate is held', async t => {
  const f = await setup(t);
  const home = await createHomeGateProfiles({ runtime, dataRoot: path.join(f.root, 'home-positive'),
    jsonlRoot: f.jsonlRoot, gateFile: f.writerGateFile });
  f.addCleanup(() => home.dispose());
  const [a, b] = home.profiles;
  assert.notEqual(a.ctx, b.ctx);
  assert.equal(a.home, b.home);
  assert.equal(a.gate.file, f.writerGateFile);
  assert.equal(b.gate.file, f.writerGateFile);
  for (const profile of home.profiles) {
    assert.deepEqual(profile.profile.layers, []);
    const row = profile.rows.find(item => item.id === 'phase-a-home-root-gate');
    assert.equal(row.disabled, false);
    assert.equal(row.config.jsonlRoot, f.jsonlRoot);
    assert.equal(profile.host.coordinationLoaded, true);
  }
  await f.coordinator.withGate('home-positive', 'two-profile-busy', async () => {
    const before = await f.coordinator.rawBackend.list();
    await assert.rejects(a.host.controller.create({}), { code: 'PHASE_A_HOME_ROOT_BUSY' });
    await assert.rejects(b.host.controller.create({}), { code: 'PHASE_A_HOME_ROOT_BUSY' });
    assert.equal((await f.coordinator.rawBackend.list()).length, before.length);
  });
  const created = await normalHostWrite(a.host, 'create');
  const session = a.host.sessions.get(created.finalId);
  session.append('turn/start', { turn: 1 }); session.append('turn/end', { turn: 1 });
  await a.host.sessions.flush(session);
  await f.coordinator.withGate('home-positive', 'fork-busy', async () => {
    await assert.rejects(b.host.controller.fork({ sessionId: created.finalId }), { code: 'PHASE_A_HOME_ROOT_BUSY' });
  });
  const forked = await normalHostWrite(b.host, 'fork', { sessionId: created.finalId });
  assert.notEqual(created.finalId, forked.finalId);
  assert.equal(forked.header.isSeeded, true);
  assert.equal(created.jsonlRoot, f.jsonlRoot);
  assert.equal(forked.jsonlRoot, f.jsonlRoot);
  assert.equal(home.coverage.allHostWriters, false);
  assert.equal(home.coverage.fullHost, false);
  t.diagnostic(JSON.stringify({ home: home.home, loadedProfiles: home.profiles.map(p => ({ name: p.name, rows: p.rows })),
    gateFile: home.gateFile, created, forked, coverage: home.coverage }));
});

test('formal empty profile can boot without session providers; installed source audit is per composition, not a claim that home overlays do not exist', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-empty-profile-'));
  t.after(async () => { await assertTemporaryDataRoot(root); await rm(root, { recursive: true, force: true }); });
  const audit = await inspectProfileOptionality({ runtime, dataRoot: root });
  assert.deepEqual(audit.profileLayers, []);
  assert.deepEqual(audit.skippedBundles, []);
  assert.equal(audit.bootReturned, true);
  assert.equal(audit.sessionsMounted, false);
  assert.equal(audit.persistenceMounted, false);
  assert.equal(audit.fullHost, false);
  t.diagnostic(JSON.stringify(audit));
});

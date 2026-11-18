#!/usr/bin/env node
// Real JSONL/Cordis + experimental SQLite sidecar. Not a production fence.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { ProbeCoordinator, coordinatedPersistence, coordinatedStore } from './phase-a-coordinator.mjs';
import { createJsonlFixture, loadJsonlRuntime, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';

const runtimeRoot = runtimeRootArgument();
const runtime = await loadJsonlRuntime(runtimeRoot);
const complete = { complete: true, diagnostics: [] }; // Only caller-owned, known-clean fixture roots.
const params = sessionId => ({ kind: 'create', sessionId });
const cleanupRoots = [];
async function temporary(_t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-coordination-'));
  cleanupRoots.push(dir);
  return dir;
}
async function compose(dir, options = {}) {
  const coordinator = new ProbeCoordinator(path.join(dir, 'ledger.sqlite'), { boot: options.boot ?? true });
  if (options.reconcile !== false) coordinator.reconcile(complete);
  const fixture = await createJsonlFixture({
    runtime, dataRoot: path.join(dir, 'jsonl'), sessionStore: coordinatedStore(runtime.SessionStore, coordinator),
    persistenceFacade: raw => coordinatedPersistence(raw, coordinator, options),
  });
  return { ...fixture, coordinator, async disposeAll() { await fixture.dispose(); coordinator.close(); } };
}
async function create(f, operationId, sessionId, { owner = 'alice', enter = true } = {}) {
  return f.coordinator.run(operationId, params(sessionId), owner, async () => {
    const session = f.sessions.prepare(sessionId);
    const handle = await f.backend.create(session.header);
    try {
      if (enter) f.ctx.effect(function* () { yield f.sessions.enter(session); f.sessions.announce(session); });
      return session.id;
    } finally { await handle.close(); }
  });
}
function child(arguments_) {
  return new Promise((resolve, reject) => {
    const process_ = spawn(process.execPath, [fileURLToPath(import.meta.url), '--runtime-root', runtimeRoot, ...arguments_], { stdio: ['ignore', 'inherit', 'inherit'] });
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; process_.kill(); }, 10000);
    process_.on('error', error => { clearTimeout(deadline); reject(error); });
    process_.on('exit', (code, signal) => { clearTimeout(deadline); timedOut ? reject(new Error('Phase A child exceeded 10s and was terminated')) : resolve({ code, signal }); });
  });
}

const workerAt = process.argv.indexOf('--worker');
if (workerAt >= 0) {
  const [dir, point] = process.argv.slice(workerAt + 1);
  const f = await compose(dir, { checkpoint: async current => { if (current === point) process.exit(86); } });
  await f.coordinator.run('crash-operation', params('crash-session'), 'alice', async () => {
    if (point === 'after-intent') process.exit(86);
    const session = f.sessions.prepare('crash-session');
    await f.backend.create(session.header);
  });
  throw new Error(`Checkpoint not reached: ${point}`);
} else {
  after(async () => {
    for (const dir of cleanupRoots) {
      const resolved = path.resolve(dir);
      assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
      assert.ok(path.basename(resolved).startsWith('dsh-phase-a-coordination-'));
      await rm(resolved, { recursive: true, force: true });
    }
  });
  console.log(JSON.stringify({ runtime: runtime.version, node: process.version, artifacts: runtime.artifacts, scope: 'temporary JSONL + experimental SQLite sidecar; no model/tool/profile' }));

  test('formal isolated JSONL facade publishes only after durable receipt and atomic private ACL', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    const observations = [];
    f.ctx.on('session/created', session => observations.push({ id: session.id, access: f.coordinator.access(session.id), operation: f.coordinator.operation('first') }));
    await create(f, 'first', 'first-session');
    assert.equal(observations.length, 1);
    assert.equal(observations[0].access.owner, 'alice');
    assert.equal(observations[0].access.visibility, 'private');
    assert.equal(observations[0].operation.status, 'committed');
    assert.ok(observations[0].operation.receipt);
    assert.ok((await f.rawBackend.stat('first-session')).location, 'real JSONL was materialized before publication');
    assert.equal(f.backend, f.ctx.get('sessionPersistence'));
    assert.notEqual(f.backend, f.rawBackend, 'raw provider remains in its isolated service domain');
  });

  test('same operation reuses committed result; changed parameters conflict; unrelated empty ACL survives', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    await create(f, 'first', 'occupied', { owner: 'bob' });
    let calls = 0;
    const result = await f.coordinator.run('first', params('occupied'), 'bob', () => { calls++; });
    assert.equal(result.reused, true); assert.equal(result.operation.status, 'committed'); assert.equal(calls, 0);
    await assert.rejects(f.coordinator.run('first', params('different'), 'bob', () => { calls++; }), /OPERATION_CONFLICT/);
    await assert.rejects(f.coordinator.run('other', params('occupied'), 'alice', () => f.backend.create(f.header('occupied'))), /EXISTING_ACL/);
    await assert.rejects(create(f, 'live-collision', 'occupied'), /already exists/);
    assert.equal(f.coordinator.access('occupied').owner, 'bob'); assert.equal(calls, 0);
  });

  test('ACL transaction failure leaves no publication or partial ACL and original operation stays queryable', async t => {
    const f = await compose(await temporary(t), { failCommit: true }); t.after(() => f.disposeAll());
    let publications = 0; f.ctx.on('session/created', () => publications++);
    await assert.rejects(create(f, 'fail', 'failed-session'), /INJECTED_COMMIT_FAILURE/);
    assert.equal(publications, 0); assert.equal(f.sessions.get('failed-session'), undefined);
    assert.equal(f.coordinator.access('failed-session'), undefined);
    assert.equal(f.coordinator.operation('fail').status, 'host_recorded');
    assert.ok(await f.rawBackend.stat('failed-session'));
    const retry = await f.coordinator.run('fail', params('failed-session'), 'alice', () => assert.fail('must not replay'));
    assert.equal(retry.operation.status, 'host_recorded');
  });

  test('write open and direct store create without operation permit reject before publication', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    let publications = 0; f.ctx.on('session/created', () => publications++);
    assert.throws(() => f.sessions.create('direct'), /UNCORRELATED/);
    await assert.rejects(f.backend.open('missing', 'write'), /UNCORRELATED/);
    assert.equal(publications, 0); assert.equal(f.sessions.list().length, 0);
  });

  test('persisted fence drains admitted IO, blocks a second coordinator and does not block revocation', { timeout: 10000 }, async t => {
    const dir = await temporary(t);
    let signalStarted, release;
    const started = new Promise(resolve => { signalStarted = resolve; });
    const wait = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    const f = await compose(dir, { checkpoint: async point => { if (point === 'after-dispatch') { signalStarted(); await wait; } } });
    t.after(() => f.disposeAll());
    const other = new ProbeCoordinator(path.join(dir, 'ledger.sqlite'), { boot: false }); t.after(() => other.close());
    const creating = create(f, 'racing', 'racing-session');
    await started;
    const fence = f.coordinator.fence('mode-operation');
    assert.equal(fence.drained, false); assert.equal(fence.active, 1);
    await assert.rejects(other.run('other', params('other'), 'bob', () => assert.fail()), /FENCED/);
    assert.throws(() => f.coordinator.commitMode(fence.token, 0, 'exclusive', 'alice', complete), /NOT_DRAINED/);
    other.revoke('L1');
    assert.equal(other.db.prepare('SELECT loginId FROM revocations WHERE loginId=?').get('L1').loginId, 'L1');
    release(); await assert.rejects(creating, /FENCED/);
    assert.equal(f.coordinator.operation('racing').status, 'host_recorded');
    assert.equal(f.coordinator.access('racing-session'), undefined);
    assert.equal(f.coordinator.fence(fence.token).drained, true);
    assert.throws(() => f.coordinator.commitMode(fence.token, 0, 'exclusive', 'alice', { complete: false, diagnostics: ['unreadable artifact'] }), /INVENTORY_BLOCKED/);
    assert.throws(() => f.coordinator.commitMode(fence.token, 0, 'exclusive', 'alice', complete), /UNRESOLVED_OPERATION/);
    assert.equal(f.coordinator.state().mode, null); assert.equal(f.coordinator.state().revision, 0);
  });

  test('mode commit failure rolls back; exact CAS and selected owner are preserved on a clean fixture', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    const fence = f.coordinator.fence('clean-mode');
    assert.throws(() => f.coordinator.commitMode(fence.token, 0, 'exclusive', 'alice', complete, { fail: true }), /INJECTED_COMMIT_FAILURE/);
    assert.equal(f.coordinator.state().mode, null); assert.equal(f.coordinator.state().revision, 0);
    f.coordinator.commitMode(fence.token, 0, 'exclusive', 'alice', complete);
    assert.equal(f.coordinator.state().owner, 'alice');
    await assert.rejects(create(f, 'wrong-owner', 'wrong-owner', { owner: 'bob' }), /EXCLUSIVE_OWNER_REQUIRED/);
    assert.equal(f.coordinator.operation('wrong-owner'), undefined);
    await create(f, 'right-owner', 'right-owner', { owner: 'alice' });
    const next = f.coordinator.fence('next-mode');
    assert.throws(() => f.coordinator.commitMode(next.token, 0, 'shared', null, complete), /REVISION_CONFLICT/);
    assert.equal(f.coordinator.state().owner, 'alice');
  });

  test('a retained write handle cannot be used inside another admitted operation', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    const alice = await f.coordinator.run('alice-op', params('alice-session'), 'alice', () => f.backend.create(f.header('alice-session')));
    try {
      await f.coordinator.run('bob-op', params('bob-session'), 'bob', async () => {
        const bob = await f.backend.create(f.header('bob-session'));
        try {
          await assert.rejects(alice.append([{ type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }]), /WRONG_HANDLE/);
          await assert.rejects(alice.flush(), /WRONG_HANDLE/);
          await bob.flush();
        } finally { await bob.close(); }
      });
      assert.equal((await alice.read()).events.length, 0);
      assert.equal(f.coordinator.operation('bob-op').inflight, 0);
    } finally { await alice.close(); }
  });

  test('raw isolated backend can bypass a facade fence: formal placement alone is not a full host guarantee', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    f.coordinator.fence('fenced');
    const raw = await f.rawBackend.create(f.header('bypassed'));
    await raw.flush(); await raw.close();
    assert.ok(await f.rawBackend.stat('bypassed'));
    assert.equal(f.coordinator.access('bypassed'), undefined);
    assert.throws(() => f.sessions.create('unpermitted'), /UNCORRELATED/);
    assert.equal(f.sessions.list().length, 0);
  });

  test('announce rechecks the fence after a previously permitted enter', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    let publications = 0; f.ctx.on('session/created', () => publications++);
    await f.coordinator.run('split', params('split'), 'alice', async () => {
      const session = f.sessions.prepare('split');
      const handle = await f.backend.create(session.header);
      try {
        f.ctx.effect(function* () { yield f.sessions.enter(session); });
        assert.equal(f.coordinator.fence('between-enter-and-announce').drained, true);
        assert.throws(() => f.sessions.announce(session), /NO_PUBLICATION_PERMIT/);
        assert.equal(publications, 0);
      } finally { await handle.close(); }
    });
  });

  test('ordinary live session events bypass a service-isolated facade fence through real JSONL listeners', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    await f.coordinator.run('live', params('live'), 'alice', async () => {
      const session = f.sessions.prepare('live');
      const handle = await f.backend.create(session.header);
      try {
        f.ctx.effect(function* () { yield f.sessions.enter(session); f.sessions.announce(session); });
        assert.equal((await handle.read()).events.length, 0);
        assert.equal(f.coordinator.fence('live-event-gap').drained, true);
        f.runtime.session.appendPluginRecord(session, 'plugin:phasea/probe', { marker: 'fixture-only' });
        await f.sessions.flush(session);
        assert.equal((await handle.read()).events.length, 1, 'raw provider listener wrote without facade.startIO');
        assert.equal(f.coordinator.operation('live').inflight, 0);
        assert.equal(f.coordinator.state().phase, 'fenced');
      } finally { await handle.close(); }
    });
  });

  test('a backend create failure settles inflight but retains unknown original operation', async t => {
    const f = await compose(await temporary(t)); t.after(() => f.disposeAll());
    const raw = await f.rawBackend.create(f.header('already-on-disk')); await raw.flush(); await raw.close();
    await assert.rejects(f.coordinator.run('collision', params('already-on-disk'), 'alice', () => f.backend.create(f.header('already-on-disk'))));
    assert.equal(f.coordinator.operation('collision').status, 'unknown');
    assert.equal(f.coordinator.operation('collision').inflight, 0);
    assert.equal(f.coordinator.fence('after-error').drained, true);
    assert.equal(f.coordinator.access('already-on-disk'), undefined);
    assert.throws(() => f.coordinator.reconcile(complete), /FENCE_RECOVERY_REQUIRED/);
  });

  test('restart stays closed until explicit reconciliation and invalidates stale publication permits', async t => {
    const dir = await temporary(t); const f = await compose(dir); t.after(() => f.disposeAll());
    await create(f, 'before-boot', 'before-boot', { enter: false });
    const restarted = new ProbeCoordinator(path.join(dir, 'ledger.sqlite')); t.after(() => restarted.close());
    assert.equal(restarted.state().phase, 'boot_blocked');
    assert.throws(() => restarted.reconcile({ complete: true, diagnostics: ['bad header'] }), /INVENTORY_BLOCKED/);
    restarted.reconcile(complete);
    await f.coordinator.scope.run({ id: 'before-boot', owner: 'alice' }, async () => {
      assert.throws(() => f.coordinator.assertEnter('before-boot'), /NO_PUBLICATION_PERMIT/);
    });
  });

  test('reconciliation is boot-only and a stale IO completion cannot decrement a restarted counter', async t => {
    const dir = await temporary(t); const f = await compose(dir); t.after(() => f.disposeAll());
    assert.throws(() => f.coordinator.reconcile(complete), /RECONCILE_REQUIRES_BOOT/);
    await f.coordinator.run('old-io', params('old-io'), 'alice', async () => {
      const handle = await f.backend.create(f.header('old-io'));
      try {
        f.coordinator.startIO('old-io');
        const restarted = new ProbeCoordinator(path.join(dir, 'ledger.sqlite')); t.after(() => restarted.close());
        restarted.reconcile(complete);
        f.coordinator.finishIO();
        assert.equal(restarted.operation('old-io').status, 'unknown');
        assert.equal(restarted.operation('old-io').inflight, 0);
        assert.equal(restarted.fence('counter-check').active, 0);
      } finally { await handle.close(); }
    });
  });

  for (const point of ['after-intent', 'after-dispatch', 'after-create', 'after-flush', 'after-receipt', 'after-commit']) {
    test(`abrupt child exit at ${point}: reconcile original ID without replay`, { timeout: 20000 }, async t => {
      const dir = await temporary(t);
      assert.deepEqual(await child(['--worker', dir, point]), { code: 86, signal: null });
      const f = await compose(dir, { reconcile: false }); t.after(() => f.disposeAll());
      assert.equal(f.coordinator.state().phase, 'boot_blocked');
      const before = f.coordinator.operation('crash-operation');
      const exists = !!(await f.rawBackend.stat('crash-session'));
      assert.equal(exists, ['after-flush', 'after-receipt', 'after-commit'].includes(point));
      assert.equal(!!before.receipt, ['after-receipt', 'after-commit'].includes(point));
      assert.equal(!!f.coordinator.access('crash-session'), point === 'after-commit');
      f.coordinator.reconcile(complete);
      const retry = await f.coordinator.run('crash-operation', params('crash-session'), 'alice', () => assert.fail('unknown must not dispatch again'));
      assert.equal(retry.reused, true);
      assert.equal(retry.operation.status, point === 'after-commit' ? 'committed' : point === 'after-receipt' ? 'host_recorded' : 'unknown');
    });
  }
}

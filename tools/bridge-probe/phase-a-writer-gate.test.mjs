// Cooperative process gate + real temporary JSONL. No actual host/profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createJsonlFixture, loadJsonlRuntime, runtimeRootArgument } from './phase-a-jsonl-fixture.mjs';
import { openWriterGate } from './phase-a-writer-gate.mjs';

const self = fileURLToPath(import.meta.url);
const runtimeRoot = runtimeRootArgument();
const workerAt = process.argv.indexOf('--gate-worker');
const send = value => new Promise((resolve, reject) => process.send(value, error => error ? reject(error) : resolve()));
function authority(file, initialize = false) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=0;');
  if (initialize) db.exec(`CREATE TABLE authority(revision INTEGER,mode TEXT,owner TEXT);
    INSERT INTO authority VALUES(7,'shared',NULL);
    CREATE TABLE revocations(loginId TEXT PRIMARY KEY);`);
  return db;
}

if (workerAt >= 0) {
  const args = JSON.parse(process.argv[workerAt + 1]);
  if (args.kind === 'revoke') {
    const db = authority(args.authority);
    try {
      db.exec("BEGIN IMMEDIATE; INSERT INTO revocations VALUES('L1'); UPDATE authority SET revision=9; COMMIT;");
      await send({ status: 'revoked' });
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      if (error.errcode !== 5 && error.errcode !== 6) throw error;
      await send({ status: 'busy' });
    } finally { db.close(); }
  } else {
    const gate = args.kind === 'raw' ? null : await openWriterGate(args.gate);
    const lease = gate?.tryAcquire('writer');
    if (gate && !lease.acquired) {
      await send({ status: 'busy' });
      gate.close();
    } else {
      let fixture;
      let handle;
      try {
        if (gate) {
          const db = authority(args.authority);
          const current = db.prepare('SELECT revision FROM authority').get().revision;
          db.close();
          if (current !== args.expectedRevision) {
            await send({ status: 'revision-conflict' });
          } else {
            fixture = await createJsonlFixture({ runtimeRoot, dataRoot: args.dataRoot, withQuery: false });
          }
        } else fixture = await createJsonlFixture({ runtimeRoot, dataRoot: args.dataRoot, withQuery: false });
        if (fixture) {
          handle = await fixture.backend.create(fixture.header(args.id));
          if (args.hold === 'pending') {
            await send({ status: 'pending' });
            await once(process, 'message');
          }
          await handle.flush();
          if (args.hold === 'flushed') {
            await send({ status: 'flushed' });
            await once(process, 'message');
            process.exit(86); // Abrupt process exit, no close/release/finally.
          }
          await send({ status: 'written' });
        }
      } finally {
        try { await handle?.close(); }
        finally {
          try { await fixture?.dispose(); }
          finally {
            try { lease?.release(); }
            finally { gate?.close(); }
          }
        }
      }
    }
  }
  process.disconnect();
} else {
  const runtime = await loadJsonlRuntime(runtimeRoot);
  console.log(JSON.stringify({ runtime: runtime.version, node: process.version, artifacts: runtime.artifacts,
    scope: 'separate SQLite gate + authority + real JSONL; cooperative writers only' }));

  async function fixture(t) {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-writer-gate-'));
    const gateFile = path.join(root, 'admission.sqlite');
    const authorityFile = path.join(root, 'authority.sqlite');
    let gate, db, backend;
    const children = [];
    const closers = [];
    t.after(async () => {
      const failures = [];
      const attempt = async action => { try { await action(); } catch (error) { failures.push(error); } };
      for (const { child, exited, timer } of children) {
        await attempt(async () => {
          if (child.exitCode === null && child.signalCode === null) child.kill();
          try { await exited; } finally { clearTimeout(timer); }
        });
      }
      for (const close of closers) await attempt(close);
      await attempt(() => gate?.close());
      await attempt(() => db?.close());
      await attempt(() => backend?.dispose());
      const target = path.resolve(root);
      assert.equal(path.dirname(target), path.resolve(tmpdir()));
      assert.ok(path.basename(target).startsWith('dsh-phase-a-writer-gate-'));
      await attempt(() => rm(target, { recursive: true, force: true }));
      if (failures.length) throw new AggregateError(failures, 'writer-gate fixture cleanup failed');
    });
    gate = await openWriterGate(gateFile, { initialize: true });
    db = authority(authorityFile, true);
    backend = await createJsonlFixture({ runtime, dataRoot: path.join(root, 'sessions'), withQuery: false });
    return { root, gate, db, backend, children, closers, args: { gate: gateFile, authority: authorityFile,
      dataRoot: path.join(root, 'sessions'), expectedRevision: 7 } };
  }

  async function worker(t, f, options) {
    const child = spawn(process.execPath, [self, '--runtime-root', runtimeRoot, '--gate-worker', JSON.stringify({ ...f.args, ...options })],
      { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const exited = once(child, 'exit');
    const timer = setTimeout(() => child.kill(), 10000);
    timer.unref();
    f.children.push({ child, exited, timer });
    const first = await Promise.race([
      once(child, 'message').then(([message]) => message),
      exited.then(([code, signal]) => { throw new Error(`worker exited before result: ${code}/${signal}`); }),
    ]);
    return { child, first, exited, async finish(code = 0) {
      const [actual, signal] = await exited;
      assert.equal(signal, null); assert.equal(actual, code);
      clearTimeout(timer);
    } };
  }

  test('a failed contended initialization closes its unreturned connection', async t => {
    const f = await fixture(t);
    const file = path.join(f.root, 'open-failure.sqlite');
    const holder = new DatabaseSync(file);
    let closed = false;
    f.closers.push(() => { if (!closed) { holder.close(); closed = true; } });
    try {
      holder.exec('CREATE TABLE blocker(x INTEGER); BEGIN EXCLUSIVE;');
      await assert.rejects(openWriterGate(file, { initialize: true }), error => error.errcode === 5 || error.errcode === 6);
    } finally {
      if (holder.isTransaction) holder.exec('ROLLBACK');
      holder.close(); closed = true;
    }
    // On Windows an unreturned leaked connection makes this unlink fail EBUSY.
    assert.equal(path.dirname(path.resolve(file)), path.resolve(f.root));
    assert.equal(path.basename(file), 'open-failure.sqlite');
    await rm(file);
  });

  test('gate capabilities reject reentrancy/stale release and another file is a different gate', async t => {
    const f = await fixture(t);
    const held = f.gate.tryAcquire('inventory'); assert.equal(held.acquired, true);
    assert.throws(() => f.gate.tryAcquire('nested'), /REENTRANT/);
    const other = await openWriterGate(f.args.gate); f.closers.push(() => other.close());
    assert.deepEqual(other.tryAcquire('writer'), { acquired: false, reason: 'busy' });
    const different = await openWriterGate(path.join(f.root, 'different.sqlite'), { initialize: true });
    const unrelated = different.tryAcquire('unrelated'); assert.equal(unrelated.acquired, true);
    unrelated.release(); different.close();
    held.release(); assert.throws(() => held.release(), /STALE_GATE_CAPABILITY/);
    const next = other.tryAcquire('next'); assert.equal(next.acquired, true); next.release();
  });

  test('a different process holds admission across pending create and durable flush', async t => {
    const f = await fixture(t);
    const w = await worker(t, f, { kind: 'writer', id: 'held-create', hold: 'pending' });
    assert.equal(w.first.status, 'pending');
    assert.deepEqual(f.gate.tryAcquire('inventory'), { acquired: false, reason: 'busy' });
    assert.equal(await f.backend.backend.stat('held-create'), undefined);
    w.child.send('continue'); await w.finish();
    const fence = f.gate.tryAcquire('inventory'); assert.equal(fence.acquired, true);
    assert.equal((await f.backend.backend.stat('held-create')).header.id, 'held-create');
    fence.release();
  });

  test('a cooperating writer is blocked by a process fence; raw JSONL remains an explicit bypass', async t => {
    const f = await fixture(t);
    const fence = f.gate.tryAcquire('inventory'); assert.equal(fence.acquired, true);
    const blocked = await worker(t, f, { kind: 'writer', id: 'blocked' });
    assert.equal(blocked.first.status, 'busy'); await blocked.finish();
    assert.equal(await f.backend.backend.stat('blocked'), undefined);
    const bypass = await worker(t, f, { kind: 'raw', id: 'raw-bypass' });
    assert.equal(bypass.first.status, 'written'); await bypass.finish();
    assert.equal((await f.backend.backend.stat('raw-bypass')).header.id, 'raw-bypass');
    fence.release();
  });

  test('process death releases OS/SQLite gate but does not establish an operation result', async t => {
    const f = await fixture(t);
    const w = await worker(t, f, { kind: 'writer', id: 'flushed-before-crash', hold: 'flushed' });
    assert.equal(w.first.status, 'flushed');
    assert.deepEqual(f.gate.tryAcquire('inventory'), { acquired: false, reason: 'busy' });
    w.child.send('crash'); await w.finish(86);
    const recovered = f.gate.tryAcquire('inventory'); assert.equal(recovered.acquired, true);
    assert.equal((await f.backend.backend.stat('flushed-before-crash')).header.id, 'flushed-before-crash');
    // No BusinessOperation ledger or success receipt exists in this experiment.
    recovered.release();
  });

  test('separate authority permits L1 revocation during a fence and invalidates the old mode CAS', async t => {
    const f = await fixture(t);
    const fence = f.gate.tryAcquire('mode-r8'); assert.equal(fence.acquired, true);
    const before = f.db.prepare('SELECT * FROM authority').get(); assert.equal(before.revision, 7);
    const revoker = await worker(t, f, { kind: 'revoke' });
    assert.equal(revoker.first.status, 'revoked'); await revoker.finish();
    const update = f.db.prepare("UPDATE authority SET revision=8,mode='exclusive',owner='target-owner' WHERE revision=7").run();
    assert.equal(update.changes, 0);
    assert.deepEqual({ ...f.db.prepare('SELECT * FROM authority').get() }, { revision: 9, mode: 'shared', owner: null });
    assert.ok(f.db.prepare("SELECT * FROM revocations WHERE loginId='L1'").get());
    assert.equal(f.db.prepare("SELECT * FROM revocations WHERE loginId='L2'").get(), undefined);
    fence.release();
    const oldWriter = await worker(t, f, { kind: 'writer', id: 'stale-revision' });
    assert.equal(oldWriter.first.status, 'revision-conflict'); await oldWriter.finish();
    assert.equal(await f.backend.backend.stat('stale-revision'), undefined);
  });

  test('revocation after admission does not cancel an inflight raw create: publication must revalidate', async t => {
    const f = await fixture(t);
    const w = await worker(t, f, { kind: 'writer', id: 'revoked-inflight', hold: 'pending' });
    assert.equal(w.first.status, 'pending');
    const revoker = await worker(t, f, { kind: 'revoke' });
    assert.equal(revoker.first.status, 'revoked'); await revoker.finish();
    assert.equal(f.db.prepare('SELECT revision FROM authority').get().revision, 9);
    assert.deepEqual(f.gate.tryAcquire('inventory'), { acquired: false, reason: 'busy' });
    w.child.send('continue'); await w.finish();
    assert.equal((await f.backend.backend.stat('revoked-inflight')).header.id, 'revoked-inflight');
    // The candidate exists despite newer revocation. No ACL/publication/result
    // commit exists here; admission-time revision alone cannot authorize one.
    assert.equal(f.db.prepare('SELECT mode FROM authority').get().mode, 'shared');
  });

  test('holding the authority write lock itself blocks revocation: reject the coarse-lock design', async t => {
    const f = await fixture(t);
    f.db.exec('BEGIN IMMEDIATE');
    try {
      const revoker = await worker(t, f, { kind: 'revoke' });
      assert.equal(revoker.first.status, 'busy'); await revoker.finish();
      assert.equal(f.db.prepare('SELECT revision FROM authority').get().revision, 7);
    } finally { f.db.exec('ROLLBACK'); }
  });
}

import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { TaskResourceClaims } from '../lib/task-resource-claims.js';
import { idle } from './task-resource-claims.fixture.mjs';

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'task-claims-')));
  const db = join(root, 'claims.sqlite');
  const stores = [];
  const open = (probe = idle, host = 'host') => {
    const store = new TaskResourceClaims(db, host, probe);
    stores.push(store);
    return store;
  };
  t.after(() => {
    for (const store of stores) store.close();
    assert.equal(dirname(root), realpathSync(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  });
  const a = join(root, 'tree'), b = join(root, 'tree-two'), env = join(root, '.env');
  mkdirSync(a);
  mkdirSync(b);
  writeFileSync(env, 'synthetic');
  return { root, a, b, env, db, open };
}

const request = (run, path, ...more) => ({
  owner: `owner-${run}`, taskId: `task-${run}`, ownerRunId: run,
  resources: [{ kind: 'directory', path }, ...more],
});
const database = { kind: 'database', id: 'test-db' };
const port = { kind: 'port', port: 23456 };
function acquire(store, value) {
  const result = store.acquire(value);
  assert.equal(result.state, 'acquired', JSON.stringify(result));
  return result.claim;
}

test('two connections serialize overlapping worktrees, aliases and files inside a directory', t => {
  const { root, a, b, open } = setup(t);
  const first = open(), second = open();
  const alias = join(root, 'alias'), sub = join(a, 'sub'), file = join(a, '.env');
  symlinkSync(a, alias, 'junction');
  mkdirSync(sub);
  writeFileSync(file, 'sample');
  const claim = acquire(first, request('one', alias));
  for (const path of [a, alias, sub, root]) {
    assert.deepEqual(second.acquire(request('two', path)), { state: 'waiting', reason: 'claim', kind: 'directory' });
  }
  assert.equal(second.acquire(request('two', b, { kind: 'environment', path: file })).kind, 'environment');
  assert.equal(second.acquire(request('one', b)).reason, 'ownerRun');
  acquire(second, request('two', b));
  assert.equal(first.release(claim).state, 'released');
  assert.equal(second.active().length, 1);
});

test('case aliases and symlinks cannot bypass a directory ancestor or a file with a different role', t => {
  const { root, a, b, env, open } = setup(t);
  const first = open(), second = open();
  const casePath = join(root, 'TREE', 'sub');
  mkdirSync(casePath, { recursive: true });
  const fileAlias = join(b, 'db-link');
  symlinkSync(env, fileAlias, 'file');
  const held = acquire(first, request('one', a, { kind: 'environment', path: env }));
  assert.equal(second.acquire(request('two', casePath)).state, 'waiting');
  for (const path of [fileAlias, env]) {
    assert.deepEqual(second.acquire(request('two', b, { kind: 'databaseFile', path })),
      { state: 'waiting', reason: 'claim', kind: 'databaseFile' });
  }
  assert.equal(first.release(held).state, 'released');
  acquire(second, request('two', casePath));
  assert.equal(first.acquire(request('one', a)).state, 'waiting');
});

test('a symlink retargeted during the last host check leaves no partial claim', t => {
  const { root, a, b, open } = setup(t);
  const alias = join(root, 'link');
  symlinkSync(a, alias, 'junction');
  const store = open((claim, phase) => {
    renameSync(alias, join(root, 'old-link'));
    symlinkSync(b, alias, 'junction');
    return idle(claim, phase);
  });
  assert.equal(store.acquire(request('one', alias, database, port)).state, 'paused');
  assert.deepEqual(open().active(), []);
});

test('independent trees still conflict on each shared resource and reserve nothing on failure', t => {
  const { a, b, env, open } = setup(t);
  const first = open(), second = open();
  for (const item of [database, port, { kind: 'service', id: 'search' }, { kind: 'dependency', id: 'python' },
    { kind: 'environment', path: env }, { kind: 'databaseFile', path: env }]) {
    const claim = acquire(first, request('one', a, item));
    const other = { ...item };
    if (item.id) other.id = item.id.toUpperCase();
    const independent = { kind: 'service', id: 'independent' };
    const attempt = request('two', b, independent, other);
    attempt.resources.reverse();
    assert.deepEqual(second.acquire(attempt), { state: 'waiting', reason: 'claim', kind: item.kind });
    assert.deepEqual(first.active(), [claim]);
    const available = acquire(first, request('three', b, independent));
    assert.equal(second.release(available).state, 'released');
    assert.equal(first.release(claim).state, 'released');
  }
});

test('host inventory, direct sessions, external writers, dirty trees and each dependency gate both operations', t => {
  const { a, open } = setup(t);
  let override;
  const store = open((claim, phase) => ({ ...idle(claim, phase), ...override }));
  const input = request('one', a, port, database);
  for (const [reason, value, state] of [
    ['ownerRun', 'unknown', 'paused'], ['ownerRun', 'running', 'paused'],
    ['inventory', 'unknown', 'paused'], ['directDsh', 'busy', 'waiting'], ['externalWriters', 'busy', 'waiting'],
    ['residual', 'busy', 'waiting'], ['directDsh', undefined, 'paused'], ['externalWriters', 'unknown', 'paused'],
    ['residual', 'unknown', 'paused'], ['worktree', 'dirty', 'paused'], ['worktree', 'unknown', 'paused'],
    ['resources', ['idle'], 'paused'], ['resources', Array(3), 'paused'], ['resources', ['idle','idle','busy'], 'waiting'],
  ]) {
    override = { [reason]: value };
    const blocked = store.acquire(input);
    assert.equal(blocked.state, state);
    assert.equal(blocked.reason, reason === 'resources' ? (value.length === 3 ? 'resource' : 'inventory') : reason);
    assert.deepEqual(store.active(), []);
    override = {};
    const held = acquire(store, input);
    override = { [reason]: value };
    assert.deepEqual(store.release(held), blocked);
    assert.deepEqual(store.active(), [held]);
    override = {};
    assert.equal(store.release(held).state, 'released');
  }
  for (const probe of [() => { throw new Error('private path'); }, async () => ({}), () => undefined]) {
    assert.deepEqual(open(probe).acquire(input), { state: 'paused', reason: 'inventory' });
  }
});

test('invalid, ambiguous or missing host identities cannot reserve resources', t => {
  const { a, env, open } = setup(t);
  const store = open();
  linkSync(env, join(a, 'alias'));
  for (const item of [port, { kind: 'unknown' }, { kind: 'database', id: '' }, { kind: 'port', port: 65536 },
    { kind: 'directory', path: 'relative' }, { kind: 'environment', path: env }, { kind: 'directory', path: env },
    { kind: 'databaseFile', path: join(a, 'missing') }]) {
    assert.equal(store.acquire(request('one', a, port, item)).state, 'paused');
  }
  assert.equal(store.acquire({ ...request('one', a), resources: [port] }).state, 'paused');
  assert.deepEqual(store.active(), []);
});

test('a stale handle, changed identity, resource subset or replaced file cannot release a claim', t => {
  const { a, env, open } = setup(t);
  const input = request('one', a, { kind: 'environment', path: env });
  const store = open();
  const old = acquire(store, input);
  assert.equal(store.release(old).state, 'released');
  const held = acquire(store, input);
  for (const change of [old, { owner: 'other' }, { taskId: 'other' }, { hostId: 'other' }, { ownerRunId: 'other' },
    { resources: [held.resources[0]] }]) {
    assert.equal(store.release({ ...held, ...change }).reason, 'identity');
  }
  assert.equal(open(idle, 'other').release(held).state, 'paused');
  const original = `${env}.original`;
  const drift = open((claim, phase) => {
    renameSync(env, original);
    writeFileSync(env, 'replacement');
    return idle(claim, phase);
  });
  assert.equal(drift.release(held).state, 'paused');
  assert.equal(store.acquire(request('two', a)).state, 'paused');
  renameSync(env, `${env}.replacement`);
  renameSync(original, env);
  assert.deepEqual(store.active(), [held]);
  assert.equal(store.release(held).state, 'released');
});

test('SQLite writer contention, ignored insert, failed delete and damaged record all fail closed', t => {
  const { a, b, db, open } = setup(t);
  const store = open();
  const sql = new DatabaseSync(db);
  const input = request('one', a, database, port);
  try {
    sql.exec('BEGIN IMMEDIATE');
    assert.deepEqual(store.acquire(input), { state: 'paused', reason: 'storage' });
    sql.exec(`ROLLBACK; CREATE TRIGGER skip BEFORE INSERT ON task_resource_claims BEGIN SELECT RAISE(IGNORE); END`);
    assert.equal(store.acquire(input).state, 'paused');
    assert.deepEqual(store.active(), []);
    sql.exec('DROP TRIGGER skip');
    const held = acquire(store, input);
    sql.exec(`CREATE TRIGGER fail AFTER DELETE ON task_resource_claims BEGIN SELECT RAISE(ROLLBACK, 'fault'); END`);
    assert.equal(store.release(held).state, 'paused');
    assert.deepEqual(open().active(), [held]);
    sql.exec(`DROP TRIGGER fail; UPDATE task_resource_claims SET body='{}'`);
    assert.throws(() => store.active(), /damaged/);
    assert.equal(store.acquire(request('two', b)).state, 'paused');
    assert.equal(store.release(held).state, 'paused');
  } finally { sql.close(); }
});

test('two processes race, then a killed winner leaves a durable claim until its exact run is proven stopped', async t => {
  const { db, a, b, open } = setup(t);
  const children = [a, b].map(() => fork(new URL('./task-resource-claims.fixture.mjs', import.meta.url), [db]));
  const receive = child => once(child, 'message', { signal: AbortSignal.timeout(15000) }).then(([message]) => message);
  let results;
  try {
    assert.deepEqual(await Promise.all(children.map(receive)), ['ready', 'ready']);
    results = await Promise.all(children.map((child, i) => {
      const result = receive(child);
      child.send(request(`child-${i}`, [a, b][i], database, port));
      return result;
    }));
  } finally {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const stopped = once(child, 'exit');
      child.kill('SIGKILL');
      await stopped;
    }));
  }
  assert.deepEqual(results.map(r => r.state).sort(), ['acquired', 'waiting']);
  const winner = results.find(r => r.state === 'acquired').claim;
  let ownerRun = 'unknown';
  const store = open((claim, phase) => phase === 'release' ? { ...idle(claim, phase), ownerRun } : idle(claim, phase));
  assert.deepEqual(store.active(), [winner]);
  const next = request('next', b, database, port);
  for (ownerRun of ['unknown', 'running', undefined]) {
    assert.equal(store.release(winner).reason, 'ownerRun');
    assert.equal(store.acquire(next).state, 'waiting');
  }
  ownerRun = 'stopped';
  assert.equal(store.release(winner).state, 'released');
  assert.deepEqual(open().active(), []);
  acquire(store, next);
});

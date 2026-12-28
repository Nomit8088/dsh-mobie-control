import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { inputFixture } from './fixtures/task-input.mjs';
import { assertAbruptExit } from './fixtures/abrupt-exit.mjs';

function root(t) {
  const path = fs.mkdtempSync(join(tmpdir(), 'i6-'));
  t.after(() => fs.rmSync(path, { recursive: true, force: true }));
  return path;
}
const parts = dir => fs.readdirSync(dir).filter(name => name.endsWith('.part'));

if (process.argv[2] === 'crash') {
  const [, , , directory, point] = process.argv;
  const writeMarker = fs.writeSync;
  const stop = () => { writeMarker(1, point); process.kill(process.pid, 'SIGKILL'); };
  const f = inputFixture(directory);
  const { store, authority } = f;
  if (point === 'write') {
    const write = fs.writeSync;
    fs.writeSync = (...args) => { write(...args); stop(); };
    syncBuiltinESMExports();
  }
  const input = f.stage();
  if (point === 'digest') stop();
  if (point === 'commit') {
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'COMMIT') stop();
      return exec.call(this, sql);
    };
  }
  store.prepareCommand(authority, input);
  if (point === 'dispatch') stop();
  if (point === 'associated') {
    const prepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function (sql) {
      const stmt = prepare.call(this, sql);
      if (sql.includes('SET associatedAt=')) {
        const run = stmt.run.bind(stmt);
        stmt.run = (...params) => { run(...params); stop(); };
      }
      return stmt;
    };
  }
  store.associateCommand(authority, input);
  if (point === 'cleanup') {
    const unlink = fs.unlinkSync;
    fs.unlinkSync = path => { unlink(path); stop(); };
    syncBuiltinESMExports();
    store.expire(1000);
  }
  throw Error('missed crash window');
} else {
  for (const [point, expected] of Object.entries({ write: [], digest: [], commit: [], dispatch: ['pending'],
    associated: ['associated'], cleanup: ['associated'] })) {
    test(`I6 SIGKILL at ${point} leaves only committed evidence`, t => {
      const directory = root(t);
      const result = spawnSync(process.execPath, [import.meta.filename, 'crash', directory, point], { timeout: 10000 });
      assertAbruptExit(result, point);
      assert.equal(parts(directory).length, point === 'cleanup' ? 0 : 1);
      const { store, authority, query, chunk } = inputFixture(directory);
      assert.deepEqual(parts(directory), []);
      for (let i = 0; i < 10; i++) {
        const rows = store.receiptEvidence(authority, query);
        assert.deepEqual(rows.map(r => r.evidence), expected);
        assert.ok(rows.every(r => r.cleanup === 'released'));
        assert.equal(store.commandReceipts(authority, query).length, Number(expected[0] === 'associated'));
      }
      assert.equal(store.inspect(authority, 'ref'), null);
      if (expected.length) assert.throws(() => store.chunk(authority, chunk));
      store.dispose();
    });
  }

  test('I6 exact authority, command IDs, replay, revocation, regrant and sensitive data minimization', t => {
    const directory = root(t);
    const f = inputFixture(directory);
    const input = f.associate();
    const competing = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { inputFixture } from '${new URL('./fixtures/task-input.mjs', import.meta.url).href}';
      assert.throws(() => inputFixture(process.argv[1]), { code: 'operation/conflict' });
    `, directory], { timeout: 10000 });
    assert.equal(competing.status, 0, competing.stderr.toString());
    assert.equal(f.store.receiptEvidence(f.authority, f.query).length, 1);
    f.store.dispose();
    const { store, binding, authority, query } = inputFixture(directory);
    const before = store.commandReceipts(authority, query);
    assert.equal(before.length, 1);
    assert.deepEqual(store.associateCommand(authority, input), before);
    assert.throws(() => store.prepareCommand(authority, input));
    assert.throws(() => store.associateCommand(authority, { ...input, attachments: [{ ...input.attachments[0], name: 'other' }] }));
    for (const [key, value] of Object.entries(binding)) {
      const other = { ...binding, [key]: typeof value === 'number' ? value + 1 : 'other' };
      assert.deepEqual(store.receiptEvidence({ ...authority, recheck: () => other }, { ...query, taskId: other.taskId,
        bindingRevision: other.bindingRevision }), [], key);
    }
    for (const key of ['commandId', 'requestId']) assert.deepEqual(store.commandReceipts(authority, { ...query, [key]: 'new' }), []);
    assert.throws(() => store.receiptEvidence({ ...authority, recheck() { throw Error('expired'); } }, query));
    const db = fs.readFileSync(join(directory, '.receipts.sqlite'));
    for (const text of ['private-name.bin', 'synthetic-input', 'workspace', 'session']) assert.equal(db.includes(text), false);
    store.revokeAccount(binding.accountId);
    assert.deepEqual(store.receiptEvidence(authority, query), []);
    store.dispose();
    const next = inputFixture(directory);
    assert.deepEqual(next.store.receiptEvidence(next.authority, query), []);
    next.binding.grantEpoch++;
    assert.deepEqual(next.store.receiptEvidence(next.authority, query), []);
    assert.throws(() => next.store.prepareCommand(next.authority, next.stage()), { code: 'operation/conflict' });
    next.store.dispose();
  });

  test('I6 eight ordered references survive reopen and exact three-ID queries without bytes', t => {
    const directory = root(t);
    const { store, authority, ref, chunk, query } = inputFixture(directory);
    const attachments = Array.from({ length: 8 }, (_, i) => {
      const referenceId = `ref${i}`;
      const { attachmentRef } = store.chunk(authority, { ...chunk, referenceId });
      return { ...ref, referenceId, attachmentRef };
    }).reverse();
    assert.throws(() => store.chunk(authority, chunk), { code: 'transport/rate-limited' });
    const cmd = { ...query, attachments };
    store.prepareCommand(authority, cmd);
    assert.throws(() => store.associateCommand(authority, { ...cmd, attachments: attachments.slice(1) }));
    assert.throws(() => store.associateCommand(authority, { ...cmd, attachments: [...attachments].reverse() }));
    assert.equal(store.receiptEvidence(authority, query).filter(r => r.evidence === 'pending').length, 8);
    store.associateCommand(authority, cmd);
    store.dispose();
    const next = inputFixture(directory);
    next.authority.reference = () => null;
    assert.deepEqual(next.store.commandReceipts(next.authority, query).map(r => r.referenceId), attachments.map(a => a.referenceId));
    assert.throws(() => next.store.associateCommand(next.authority, { ...cmd, attachments: attachments.slice(1) }));
    next.store.dispose();
  });

  test('I6 failed durable revocation refuses lookup until the owner is replaced and authority checked again', t => {
    const directory = root(t);
    const f = inputFixture(directory);
    f.associate();
    const db = new DatabaseSync(join(directory, '.receipts.sqlite'));
    db.exec("CREATE TRIGGER deny BEFORE UPDATE OF revoked ON input_v1 BEGIN SELECT RAISE(ABORT,'write failed'); END");
    assert.throws(() => f.store.revokeAccount(f.binding.accountId), { code: 'internal/bridge-error' });
    assert.throws(() => f.store.receiptEvidence(f.authority, f.query), { code: 'permission/denied' });
    db.exec('DROP TRIGGER deny');
    db.close();
    f.store.dispose();
    const next = inputFixture(directory);
    next.binding.grantEpoch++;
    assert.deepEqual(next.store.receiptEvidence(next.authority, next.query), []);
    next.store.dispose();
  });

  test('I6 cleanup blocked after association counts against quota until released', t => {
    const directory = root(t);
    const f = inputFixture(directory, { maxActiveGroups: 1 });
    f.associate();
    const path = join(directory, parts(directory)[0]);
    fs.unlinkSync(path);
    fs.mkdirSync(path);
    f.store.expire(1000);
    assert.equal(f.store.receiptEvidence(f.authority, f.query)[0].cleanup, 'blocked');
    assert.throws(() => f.store.chunk(f.authority, { ...f.chunk, referenceId: 'other' }), { code: 'transport/rate-limited' });
    fs.rmdirSync(path);
    f.store.expire(1001);
    assert.equal(f.store.receiptEvidence(f.authority, f.query)[0].cleanup, 'released');
    assert.equal(f.store.chunk(f.authority, { ...f.chunk, referenceId: 'other' }).verified, true);
    f.store.dispose();
  });

  test('I6 pending and completed caps deny new groups while allowing lookup and completion', t => {
    const directory = root(t);
    const opts = { maxPendingReceipts: 1, maxArchivedReceipts: 2 };
    const { store, authority, query, stage, chunk, ref } = inputFixture(directory, opts);
    const input = stage();
    store.prepareCommand(authority, input);
    assert.throws(() => store.prepareCommand(authority, input));
    assert.throws(() => store.chunk(authority, { ...chunk, referenceId: 'two' }), { code: 'transport/rate-limited' });
    assert.equal(store.receiptEvidence(authority, query)[0].evidence, 'pending');
    store.associateCommand(authority, input);
    const { attachmentRef } = store.chunk(authority, { ...chunk, referenceId: 'two' });
    const second = { ...query, commandId: 'second', requestId: 'second', attachments: [{ ...ref, referenceId: 'two', attachmentRef }] };
    store.prepareCommand(authority, second);
    store.expire(1000);
    store.dispose();
    const next = inputFixture(directory, opts);
    assert.throws(() => next.store.chunk(authority, { ...chunk, referenceId: 'three' }), { code: 'transport/rate-limited' });
    assert.equal(next.store.receiptEvidence(authority, query)[0].evidence, 'associated');
    assert.equal(next.store.receiptEvidence(authority, second)[0].evidence, 'pending');
    assert.throws(() => next.store.associateCommand(authority, second));
    next.store.dispose();
  });

  test('I6 SQLite page exhaustion refuses new reservations but retains exact historical lookup', t => {
    const directory = root(t);
    const proto = DatabaseSync.prototype;
    const exec = proto.exec;
    let db;
    t.mock.method(proto, 'exec', function (sql) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS input_v1')) db = this;
      return exec.call(this, sql);
    });
    const f = inputFixture(directory);
    f.associate();
    const pages = db.prepare('PRAGMA page_count').get().page_count;
    db.exec(`PRAGMA max_page_count=${pages}`);
    let failed = false;
    for (let i = 0; i < 30; i++) {
      f.store.expire(1000);
      const referenceId = `next${i}`;
      const { attachmentRef } = f.store.chunk(f.authority, { ...f.chunk, referenceId });
      try {
        f.store.prepareCommand(f.authority, { ...f.query, commandId: `cmd${i}`, requestId: `req${i}`,
          attachments: [{ ...f.ref, referenceId, attachmentRef }] });
      } catch (error) {
        assert.equal(error.code, 'internal/bridge-error');
        failed = true;
        break;
      }
    }
    assert.equal(failed, true);
    assert.equal(f.store.receiptEvidence(f.authority, f.query)[0].evidence, 'associated');
    db.exec('PRAGMA max_page_count=1000');
    f.store.dispose();
  });

  test('I6 missing bytes and failed transactional write do not fabricate successful association', t => {
    const directory = root(t);
    const f = inputFixture(directory);
    const { store, authority, query } = f;
    const input = f.stage();
    const db = new DatabaseSync(join(directory, '.receipts.sqlite'));
    db.exec("CREATE TRIGGER full BEFORE INSERT ON input_v1 BEGIN SELECT RAISE(ABORT,'disk full'); END");
    assert.throws(() => store.prepareCommand(authority, input), { code: 'internal/bridge-error' });
    assert.deepEqual(store.receiptEvidence(authority, query), []);
    db.exec('DROP TRIGGER full');
    store.prepareCommand(authority, input);
    db.exec("CREATE TRIGGER full BEFORE UPDATE ON input_v1 BEGIN SELECT RAISE(ABORT,'disk full'); END");
    assert.throws(() => store.associateCommand(authority, input), { code: 'internal/bridge-error' });
    assert.equal(store.receiptEvidence(authority, query)[0].evidence, 'pending');
    db.exec('DROP TRIGGER full');
    db.close();
    fs.unlinkSync(join(directory, parts(directory)[0]));
    assert.throws(() => store.associateCommand(authority, input));
    assert.deepEqual(store.commandReceipts(authority, query), []);
    store.dispose();
  });

  test('I6 128 KiB chunk, exact 16 MiB file, duplicate and combined byte boundary', t => {
    const { store, authority, ref, chunk, query } = inputFixture(root(t));
    const small = store.chunk(authority, chunk);
    const data = Buffer.alloc(128 * 1024, 42);
    const bytes = 16 * 1024 * 1024;
    const digest = createHash('sha256').update(Buffer.alloc(bytes, 42)).digest('hex');
    const big = { ...ref, referenceId: 'big', digest, bytes };
    const original = authority.reference;
    authority.reference = id => id === 'big' ? { ...original(id), ...big } : original(id);
    let result;
    for (let offset = 0; offset < bytes; offset += data.length) {
      const request = { ...chunk, referenceId: 'big', offset, digest, bytes, data: data.toString('base64') };
      result = store.chunk(authority, request);
      assert.equal(result.nextOffset, offset + data.length);
      if (offset === 0) assert.deepEqual(store.chunk(authority, request), result);
    }
    assert.equal(result.verified, true);
    const attachments = [{ ...big, attachmentRef: result.attachmentRef }, { ...ref, attachmentRef: small.attachmentRef }];
    assert.throws(() => store.prepareCommand(authority, { ...query, attachments }));
    store.prepareCommand(authority, { ...query, attachments: attachments.slice(0, 1) });
    store.dispose();
  });
}

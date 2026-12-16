import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TaskInputStagingStore } from '../lib/task-input-staging.js';

const query = { taskId: 'task', bindingRevision: 1, commandId: 'cmd', requestId: 'req' };
const body = Buffer.from('abc');
const ref = { referenceId: 'ref', digest: createHash('sha256').update(body).digest('hex'), bytes: 3, name: 'a.txt' };
const chunk = { taskId: 'task', bindingRevision: 1, referenceId: 'ref', digest: ref.digest, bytes: 3, offset: 0, data: body.toString('base64') };
function authority(accountId) {
  return {
    recheck: () => ({ platformId: 'p', accountId, nodeId: 'n', botId: 'b', spaceId: 's', taskId: 'task', sessionId: 'sess', bindingRevision: 1 }),
    reference: () => ({ ...ref, destinationTaskId: 'task', destinationBindingRevision: 1, spaceId: 's', expiresAt: 1000 }),
    now: () => 1,
  };
}
const a = authority('a'), b = authority('b');
function associate(store, auth) {
  const { attachmentRef } = store.chunk(auth, chunk);
  const input = { ...query, attachments: [{ ...ref, attachmentRef }] };
  store.associateCommand(auth, input);
  return input;
}
function directoryFor(t) {
  const directory = mkdtempSync(join(tmpdir(), 'i5-'));
  t.after(() => { chmodSync(directory, 0o700); rmSync(directory, { recursive: true }); });
  return directory;
}
const parts = dir => readdirSync(dir).filter(n => n.endsWith('.part'));

if (process.send && process.argv[2] === 'owner') {
  const directory = process.argv[3];
  const store = new TaskInputStagingStore({ directory });
  const input = associate(store, a);
  process.on('message', () => {
    assert.deepEqual(readFileSync(join(directory, parts(directory)[0])), body);
    process.send(store.commandReceipts(a, query).length);
  });
  process.send(input);
} else {
  test('I5 owner holds directory across competitor recover, crash releases lock but proves no receipt', { timeout: 10000 }, async t => {
    const directory = directoryFor(t);
    const owner = spawn(process.execPath, [import.meta.filename, 'owner', directory], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    t.after(() => owner.kill());
    const [input] = await once(owner, 'message');
    assert.throws(() => new TaskInputStagingStore({ directory }), { code: 'operation/conflict' });
    const checked = once(owner, 'message');
    owner.send('check');
    assert.equal((await checked)[0], 1);
    const exit = once(owner, 'exit');
    owner.kill('SIGKILL');
    await exit;
    assert.equal(parts(directory).length, 1);
    const reopened = new TaskInputStagingStore({ directory });
    assert.deepEqual(reopened.commandReceipts(a, query), []);
    assert.throws(() => reopened.associateCommand(a, input), { code: 'permission/denied' });
    assert.deepEqual(parts(directory), []);
    reopened.dispose();
  });

  for (const limits of [{ maxActiveGroups: 1 }, { maxStagedBytes: 3 }]) {
    test(`I5 unlink denied retains consumed quota ${JSON.stringify(limits)} and original receipt`, t => {
      const directory = directoryFor(t);
      const store = new TaskInputStagingStore({ directory, ...limits, ttlMs: 5 });
      const input = associate(store, a);
      const original = store.commandReceipts(a, query);
      assert.throws(() => store.chunk(b, chunk), { code: 'transport/rate-limited' });
      const path = join(directory, parts(directory)[0]);
      const privileged = process.getuid?.() === 0 || process.platform === 'win32';
      if (privileged) {
        unlinkSync(path);
        mkdirSync(path);
      } else chmodSync(directory, 0o500);
      try {
        store.expire(6);
        assert.equal(parts(directory).length, 1);
        assert.throws(() => store.chunk(b, chunk), { code: 'transport/rate-limited' });
        assert.throws(() => store.chunk(a, chunk), { code: 'resource/not-found' });
        assert.deepEqual(store.associateCommand(a, input), original);
      } finally {
        if (privileged) rmdirSync(path);
        else chmodSync(directory, 0o700);
      }
      store.expire(7);
      assert.deepEqual(parts(directory), []);
      assert.deepEqual(store.commandReceipts(a, query), original);
      assert.equal(store.chunk(b, chunk).verified, true);
      store.dispose();
    });
  }

  test('I5 expired verified bytes cannot be associated or resumed while cleanup is blocked', t => {
    const directory = directoryFor(t);
    const store = new TaskInputStagingStore({ directory, maxActiveGroups: 1, ttlMs: 5 });
    const { attachmentRef } = store.chunk(a, chunk);
    const path = join(directory, parts(directory)[0]);
    unlinkSync(path);
    mkdirSync(path);
    assert.equal(store.expire(6), 0);
    assert.equal(store.inspect(a, 'ref'), null);
    assert.throws(() => store.associateCommand(a, { ...query, attachments: [{ ...ref, attachmentRef }] }), { code: 'permission/denied' });
    assert.throws(() => store.chunk(a, chunk), { code: 'resource/not-found' });
    assert.throws(() => store.chunk(b, chunk), { code: 'transport/rate-limited' });
    rmdirSync(path);
    assert.equal(store.expire(7), 1);
    assert.equal(store.chunk(b, chunk).verified, true);
    store.dispose();
  });

  test('I5 failed revocation quarantines only A, retains reservation, retries before reuse', t => {
    const directory = directoryFor(t);
    const store = new TaskInputStagingStore({ directory, maxStagedBytes: 6 });
    store.chunk(a, chunk);
    const path = join(directory, parts(directory)[0]);
    associate(store, b);
    unlinkSync(path);
    mkdirSync(path);
    assert.equal(store.revokeAccount('a'), 0);
    assert.equal(store.inspect(a, 'ref'), null);
    assert.throws(() => store.chunk(authority('c'), chunk), { code: 'transport/rate-limited' });
    assert.equal(store.commandReceipts(b, query).length, 1);
    assert.equal(store.chunk(b, chunk).verified, true);
    rmdirSync(path);
    assert.equal(store.revokeAccount('a'), 1);
    assert.equal(store.chunk(authority('c'), chunk).verified, true);
    store.dispose();
  });

  test('I5 failed disposal blocks reopen until orphan can be cleaned, stale owner cannot delete successor', t => {
    const directory = directoryFor(t);
    const store = new TaskInputStagingStore({ directory });
    store.chunk(a, chunk);
    const path = join(directory, parts(directory)[0]);
    unlinkSync(path);
    mkdirSync(path);
    assert.throws(() => store.dispose(), { code: 'internal/bridge-error' });
    assert.throws(() => new TaskInputStagingStore({ directory }), /unexpected task input/);
    rmdirSync(path);
    writeFileSync(path, body);
    const next = new TaskInputStagingStore({ directory });
    assert.deepEqual(parts(directory), []);
    next.chunk(a, chunk);
    assert.throws(() => store.recover(), { code: 'operation/conflict' });
    store.dispose();
    assert.deepEqual(readFileSync(path), body);
    next.dispose();
  });
}

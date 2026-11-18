import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AuthorityStore } from '../src/platform-authority.ts';

const hostId = 'h_' + 'a'.repeat(32);
const result = {
  operationId: 'original', type: 'instance.mode.set', status: 'blocked', resultRevision: null,
  desiredRevision: 1, controlCursor: 1, resultDigest: 'b'.repeat(64), error: 'host/unavailable', at: 10,
};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-authority-w4-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'authority.json');
  const store = new AuthorityStore({ filePath, hostId });
  store.load();
  return { filePath, store };
}

function crashWorker(filePath, point) {
  let filesSynced = 0;
  const store = new AuthorityStore({ filePath, hostId, fault: {
    afterFileFsync() {
      filesSynced++;
      if (point === `synced-${filesSynced}`) process.exit(86);
    },
    afterRename() {
      if (point === `renamed-${filesSynced}`) process.exit(86);
    },
  } });
  store.load({ freshOk: false });
  store.mutate(draft => {
    draft.operationResults[result.operationId] = result;
    draft.audit.push({ at: result.at, event: 'control-result', operationId: result.operationId });
    // Consumer advances the cursor only after the remote ACK succeeds.
  });
  if (point === 'before-ack') process.exit(86);
  throw new Error('worker missed the requested crash window');
}

if (process.argv[2] === '--w4-worker') {
  crashWorker(process.argv[3], process.argv[4]);
} else if (process.argv[2] === '--w4-recover') {
  const [, , , filePath, generation, scenario] = process.argv;
  const store = new AuthorityStore({ filePath, hostId, minimumGeneration: { hostId, generation: Number(generation) } });
  const expected = { rollback: /below observed generation/, cleared: /missing on an initialized host/, future: /unsupported schema/ };
  if (scenario === 'current') {
    store.load();
    assert.equal(store.current.controlCursor, 9);
  } else {
    assert.throws(() => store.load(), expected[scenario]);
    assert.ok(store.unavailable);
    assert.throws(() => store.current, /not loaded/);
  }
} else {
  for (const [point, outcome] of [
    ['synced-1', 'previous'], ['renamed-1', 'torn'], ['synced-2', 'torn'],
    ['renamed-2', 'committed'], ['before-ack', 'committed'],
  ]) {
    test(`process exit at ${point} recovers ${outcome} across repeated loads`, t => {
      const { filePath } = fixture(t);
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--w4-worker', filePath, point],
        { stdio: 'inherit', timeout: 10000 });
      if (child.error) throw child.error;
      assert.equal(child.status, 86);
      for (let boot = 0; boot < 2; boot++) {
        const restored = new AuthorityStore({ filePath, hostId });
        if (outcome === 'torn') {
          assert.throws(() => restored.load(), /witness digest mismatch/);
          assert.ok(restored.unavailable);
        } else {
          restored.load({ freshOk: false });
          assert.equal(restored.current.controlCursor, 0);
          assert.deepEqual(restored.operationResult(result.operationId), outcome === 'previous' ? undefined : result);
          assert.equal(restored.current.audit.length, outcome === 'previous' ? 0 : 1);
        }
      }
    });
  }

  test('directory persistence error leaves the writer fenced until a verified reload', t => {
    const { filePath } = fixture(t);
    const writer = new AuthorityStore({ filePath, hostId, fault: {
      beforeDirFsync() { throw Object.assign(new Error('directory flush fault'), { code: 'EIO' }); },
    } });
    writer.load();
    assert.throws(() => writer.mutate(draft => { draft.controlCursor++; }), /durable commit failed/);
    assert.equal(writer.current.controlCursor, 0);
    assert.ok(writer.unavailable);
    assert.throws(() => writer.mutate(() => {}), /reload required/);
    assert.throws(() => writer.reload(), /witness digest mismatch/);
    assert.throws(() => writer.current, /not loaded/);
  });

  test('a future schema refuses reinitialization and preserves both files', t => {
    const { filePath, store } = fixture(t);
    const future = JSON.stringify({ ...store.current, schemaVersion: 99 });
    const witness = readFileSync(store.witnessPath);
    writeFileSync(filePath, future);
    assert.throws(() => store.initializeFresh(), /unsupported schema/);
    assert.ok(store.unavailable);
    assert.throws(() => store.current, /not loaded/);
    assert.equal(readFileSync(filePath, 'utf8'), future);
    assert.deepEqual(readFileSync(store.witnessPath), witness);
  });

  for (const scenario of ['current', 'rollback', 'cleared', 'future']) {
    test(`fresh process with independent host generation floor: ${scenario}`, t => {
      const { filePath, store } = fixture(t);
      const files = [filePath, store.witnessPath];
      const old = files.map(path => readFileSync(path));
      store.mutate(draft => { draft.controlCursor = 9; });
      const floor = JSON.parse(readFileSync(store.witnessPath, 'utf8')).generation;
      if (scenario === 'rollback') files.forEach((path, i) => writeFileSync(path, old[i]));
      if (scenario === 'cleared') files.forEach(path => rmSync(path));
      if (scenario === 'future') writeFileSync(filePath, JSON.stringify({ ...store.current, schemaVersion: 99 }));
      const before = scenario === 'cleared' ? [] : files.map(path => readFileSync(path));
      const child = spawnSync(process.execPath,
        [fileURLToPath(import.meta.url), '--w4-recover', filePath, String(floor), scenario],
        { stdio: 'inherit', timeout: 10000 });
      if (child.error) throw child.error;
      assert.equal(child.status, 0);
      for (const [i, path] of files.entries()) {
        if (scenario === 'cleared') assert.throws(() => readFileSync(path), { code: 'ENOENT' });
        else assert.deepEqual(readFileSync(path), before[i]);
      }
    });
  }

  test('a generation floor belongs to one host and uses a safe nonnegative integer', t => {
    const { filePath } = fixture(t);
    for (const minimumGeneration of [{ hostId: 'different', generation: 2 }, { hostId, generation: -1 }, { hostId, generation: Infinity }]) {
      assert.throws(() => new AuthorityStore({ hostId, filePath, minimumGeneration }), /invalid host-scoped/);
    }
  });

  test('backup restore checks the witness and the running generation; cold boot has no external anchor', t => {
    const { filePath, store } = fixture(t);
    const oldSnapshot = readFileSync(filePath);
    const oldWitness = readFileSync(store.witnessPath);
    store.mutate(draft => { draft.controlCursor = 9; });
    writeFileSync(filePath, oldSnapshot);
    assert.throws(() => store.reload(), /digest mismatch/);
    writeFileSync(store.witnessPath, oldWitness);
    assert.throws(() => store.reload(), /below observed generation/);
    assert.ok(store.unavailable);
    const cold = new AuthorityStore({ filePath, hostId });
    cold.load({ freshOk: false });
    assert.equal(cold.current.controlCursor, 0);
  });
}

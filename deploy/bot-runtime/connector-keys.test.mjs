import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { connectorKeyFiles, DEFAULT_CONNECTOR_KEY } from './connector-keys.mjs';
import { createBotRestorePoint, restoreBotRestorePoint, RESTORE_JOURNAL, verifyBotRestorePoint } from './restore-point.mjs';

const key = () => randomBytes(32).toString('base64url');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bot-keys-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dataDir = join(root, 'data'), configPath = join(root, 'bots.json'), point = join(root, 'point');
  mkdirSync(dataDir);
  writeFileSync(configPath, JSON.stringify({ nodeId: 'fixture' }));
  const db = new DatabaseSync(join(dataDir, 'ledger.sqlite'));
  db.exec('CREATE TABLE items(id INTEGER)');
  db.close();
  const main = join(root, 'external.fixture'), google = join(root, 'legacy.fixture');
  writeFileSync(main, key());
  writeFileSync(google, key());
  const env = { BOT_CONNECTOR_ENCRYPTION_KEY_FILE: main, BOT_GOOGLE_ENCRYPTION_KEY_FILE: google };
  const options = { dataDir, configPath, runtimeVersion: 'fixture', env,
    allowAbsent: ['mastra.sqlite', 'knowledge.sqlite', 'task-files', 'managed-skills', 'knowledge-git'] };
  return { dataDir, point, main, google, env,
    create: extra => createBotRestorePoint({ ...options, outputDir: point, ...extra }),
    restore: extra => restoreBotRestorePoint({ ...options, restorePoint: point, ...extra }) };
}

test('default-only schema 1 points retain their raw digest and restore without external keys', async t => {
  const f = fixture(t);
  const raw = `${key()}\n`;
  writeFileSync(join(f.dataDir, DEFAULT_CONNECTOR_KEY), raw);
  const { manifest } = await f.create({ env: {} });
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(manifest.credentials, [{ name: DEFAULT_CONNECTOR_KEY, present: true, sha256: digest(raw) }]);
  await assert.rejects(f.restore(), { code: 'restore/credential-mismatch' });
  assert.equal((await f.restore({ env: {} })).journal.state, 'complete');
});

for (const mode of ['general', 'legacy', 'both']) {
  test(`external connector credentials (${mode}) are verified by role, never copied`, async t => {
    const f = fixture(t);
    if (mode === 'legacy') delete f.env.BOT_CONNECTOR_ENCRYPTION_KEY_FILE;
    if (mode === 'general') delete f.env.BOT_GOOGLE_ENCRYPTION_KEY_FILE;
    const keys = connectorKeyFiles(f.env);
    assert.equal(keys[0].path, mode === 'legacy' ? f.google : f.main);
    await f.create();
    const { manifest } = verifyBotRestorePoint(f.point);
    assert.deepEqual(manifest.credentials.slice(1).map(c => c.name), Object.keys(f.env));
    const text = JSON.stringify(manifest);
    for (const { path } of keys) {
      const raw = readFileSync(path, 'utf8');
      assert(!text.includes(raw) && !text.includes('.fixture'));
      writeFileSync(path, key());
      await assert.rejects(f.restore({ restoreConfig: true }), { code: 'restore/credential-mismatch' });
      writeFileSync(path, raw);
    }
    await assert.rejects(f.restore({ env: {} }), { code: 'restore/credential-mismatch' });
    assert(!existsSync(join(f.dataDir, RESTORE_JOURNAL)));
    assert.equal((await f.restore()).journal.state, 'complete');
  });
}

test('a rotated key aborts capture and prevents finalizing an interrupted restore until corrected', async t => {
  const f = fixture(t);
  await assert.rejects(f.create({ onStep(step) { if (step === 'manifest') writeFileSync(f.google, key()); } }),
    { code: 'restore-point/source-changed' });
  assert(!existsSync(f.point));
  await f.create();
  const previous = readFileSync(f.main);
  await assert.rejects(f.restore({ onStep(step) { if (step === 'stage-ready') writeFileSync(f.main, key()); } }),
    { code: 'restore/credential-mismatch' });
  await assert.rejects(f.restore(), { code: 'restore/credential-mismatch' });
  writeFileSync(f.main, previous);
  assert.equal((await f.restore()).journal.state, 'complete');
});

test('malformed, missing, aliased and in-tree connector keys are refused before any data is copied', async t => {
  const f = fixture(t);
  const inside = join(f.dataDir, '..custom.key');
  writeFileSync(inside, key());
  for (const path of [inside, `${f.main}.absent`, f.google, f.main]) {
    if (path === f.google) writeFileSync(path, 'invalid');
    if (path === f.main) linkSync(path, join(f.dataDir, 'alias'));
    await assert.rejects(f.create({ env: { BOT_CONNECTOR_ENCRYPTION_KEY_FILE: path } }), error => {
      assert.equal(error.code, 'restore-point/credential-invalid');
      assert(!error.message.includes(path));
      return true;
    });
    assert(!existsSync(f.point));
  }
});

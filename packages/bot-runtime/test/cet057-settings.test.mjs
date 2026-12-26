import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { autoReviewRollout, validateBotRuntimeConfig } from '../lib/config.js';
import { BotLedger } from '../lib/ledger.js';

const account = `acc_${Buffer.alloc(16, 3).toString('base64url')}`;
const smart = { mode: 'smart', reviewModelId: 'mock/reviewer' };
const base = { nodeId: 'bn_0123456789abcdef0123456789abcdef', platformId: 'plat_1',
  platformOrigin: 'https://example.test', dataDir: tmpdir() };

test('browser review rollout never turns on enforcement implicitly or outside the private approval cohort', () => {
  const stage = privateChat => autoReviewRollout(validateBotRuntimeConfig({ ...base, privateChat }).privateChat, account);
  assert.equal(stage(undefined), 'shadow');
  assert.equal(stage({ records: false }), false);
  assert.equal(stage({ approval: false }), false);
  assert.equal(stage({ autoReview: false }), false);
  assert.equal(stage({ autoReview: 'shadow' }), 'shadow');
  assert.equal(stage({ autoReview: 'enforce', accountIds: [] }), false);
  assert.equal(stage({ autoReview: 'enforce', accountIds: [account] }), 'enforce');
  for (const config of [{ autoReview: 'enforce', approval: false }, { autoReview: true }, { autoReview: 'auto' }]) {
    assert.throws(() => stage(config), { code: 'protocol/args-invalid' });
  }
});

test('upgrade a legacy ledger, preserve command preferences, fence stale writers and fail closed on corruption', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-review-prefs-'));
  const db = join(dir, 'ledger.sqlite');
  const legacy = new DatabaseSync(db);
  legacy.exec(`CREATE TABLE bot_computer_settings (bot_id TEXT, account_id TEXT, enabled INTEGER, exec_policy TEXT,
    revision INTEGER, updated_at INTEGER, PRIMARY KEY (bot_id, account_id))`);
  legacy.prepare('INSERT INTO bot_computer_settings VALUES (?, ?, 0, ?, 8, 0)').run('bot', account, 'always_ask');
  legacy.close();
  let ledger = new BotLedger(db);
  t.after(() => {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const get = () => ledger.getBotComputerSettings('bot', account);
  const set = patch => ledger.setBotComputerSettings('bot', account, patch);
  assert.deepEqual(get(), { enabled: false, execPolicy: 'always_ask', revision: 8 });
  assert.throws(() => set({ autoReview: smart }), { code: 'protocol/args-invalid' });
  assert.throws(() => set({ autoReview: { mode: 'trust' }, expectedRevision: 8 }), { code: 'protocol/args-invalid' });
  set({ enabled: true, autoReview: smart, expectedRevision: 8 });
  assert.throws(() => set({ autoReview: { mode: 'manual' }, expectedRevision: 8 }), { code: 'personal/settings-conflict' });
  assert.equal(ledger.getBotComputerSettings('another', account).autoReview, undefined);
  assert.equal(ledger.getBotComputerSettings('bot', 'other').autoReview, undefined);
  set({ enabled: false });
  ledger.close();
  ledger = new BotLedger(db);
  assert.deepEqual(get(), { enabled: false, execPolicy: 'always_ask', revision: 10, autoReview: smart });
  const writer = new DatabaseSync(db);
  try {
    for (const illegal of ['{', '{"mode":"trust"}', '{"mode":"smart","reviewModelId":null}',
      '{"mode":"manual","mode":"smart"}', '{"mode":"smart","route":"node","route":"current"}']) {
      writer.prepare('UPDATE bot_computer_settings SET auto_review_json=?').run(illegal);
      assert.deepEqual(get(), { enabled: false, execPolicy: 'always_ask', revision: 10 });
    }
  } finally { writer.close(); }
});

test('grant rotation or revocation clears only the affected opt-in and bumps its revision once', t => {
  const ledger = new BotLedger(':memory:');
  t.after(() => ledger.close());
  for (const id of ['a', 'b']) {
    ledger.setGrantStatus(id, account, 'enabled', 1);
    ledger.setBotComputerSettings(id, account, { execPolicy: 'always_ask', expectedRevision: 1, autoReview: smart });
  }
  ledger.setGrantStatus('a', account, 'enabled', 1);
  assert.deepEqual(ledger.getBotComputerSettings('a', account).autoReview, smart);
  ledger.setGrantStatus('a', account, 'enabled', 2);
  assert.deepEqual(ledger.getBotComputerSettings('a', account), { enabled: true, execPolicy: 'always_ask', revision: 3 });
  assert.deepEqual(ledger.getBotComputerSettings('b', account).autoReview, smart);
  ledger.revokeUserGrant('b', account, 2);
  ledger.setGrantStatus('b', account, 'enabled', 3);
  assert.deepEqual(ledger.getBotComputerSettings('b', account), { enabled: true, execPolicy: 'always_ask', revision: 3 });
});

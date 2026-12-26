import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { exportLegacyLedger } from './review-downgrade.mjs';

test('CET-075 offline downgrade leaves original signed cache and audit intact, preserves card decisions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'review-copy-'));
  const source = join(dir, 'original.sqlite'), dest = join(dir, 'copy.sqlite');
  const db = new DatabaseSync(source);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec(`CREATE TABLE turn_intents(status TEXT); CREATE TABLE confirmations(status TEXT);
    CREATE TABLE private_cards(phase INTEGER,body TEXT); CREATE TABLE audit_log(outcome TEXT);
    CREATE TABLE node_trust_state(id INTEGER,signed_policy_json TEXT,policy_expires_at INTEGER,policy_revision INTEGER,control_cursor INTEGER);
    CREATE TABLE bot_computer_settings(auto_review_json TEXT,revision INTEGER,updated_at INTEGER);
    INSERT INTO audit_log VALUES('usage'); INSERT INTO node_trust_state VALUES(1,'{"payload":{"localReview":{"enabled":true}}}',100,6,5);
    INSERT INTO bot_computer_settings VALUES('{"mode":"smart","route":"node"}',2,10),('{"mode":"smart"}',8,10),
      ('{"mode":"smart","route":"current"}',3,10),('{"mode":"smart","route":"selected","reviewModelId":"demo/chat"}',7,10),
      ('{"mode":"smart","route":"node","route":"current"}',3,10),('{"mode":"smart","route":"current","extra":1}',1,10),
      ('{"mode":"smart","route":"selected","reviewModelId":"local-review/lr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',6,10);
    INSERT INTO private_cards VALUES(-1,'{"card":{"execution":"unknown","decision":"approved","review":{"route":"node"}}}'),
      (-1,'{"card":{"execution":"succeeded","decision":"approved","review":{"route":"current","mode":"smart"}}}');`);
  await assert.rejects(exportLegacyLedger(source, dest), /shutdown policy/);
  db.exec(`UPDATE node_trust_state SET signed_policy_json='{"payload":{"localReview":{"enabled":false}}}';
    INSERT INTO confirmations VALUES('pending')`);
  await assert.rejects(exportLegacyLedger(source, dest), /active work/);
  db.exec("UPDATE confirmations SET status='declined'");
  writeFileSync(dest + '.old-wal', 'unrelated');
  await assert.rejects(exportLegacyLedger(source, dest + '.old'), /stale sidecar/);
  assert.deepEqual(await exportLegacyLedger(source, dest), { preferences: 6, cards: 2 });
  await assert.rejects(exportLegacyLedger(source, dest), { code: 'EEXIST' });
  assert.ok(db.prepare('SELECT signed_policy_json FROM node_trust_state').get().signed_policy_json);
  assert.match(db.prepare('SELECT body FROM private_cards').get().body, /node/);
  const copy = new DatabaseSync(dest, { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT outcome FROM audit_log').get().outcome, 'usage');
    assert.deepEqual(Object.values(copy.prepare('SELECT * FROM node_trust_state').get()), [1, null, null, 6, 5]);
    assert.deepEqual(copy.prepare('SELECT auto_review_json, revision FROM bot_computer_settings').all().map(Object.values),
      [[null, 3], ['{"mode":"smart"}', 8], ['{"mode":"smart"}', 4], ['{"mode":"smart","reviewModelId":"demo/chat"}', 8],
        [null, 4], [null, 2], [null, 7]]);
    assert.deepEqual(copy.prepare('SELECT body FROM private_cards').all().map(r => JSON.parse(r.body).card), [
      { execution: 'unknown', decision: 'approved' }, { execution: 'succeeded', decision: 'approved', review: { mode: 'smart' } },
    ]);
  } finally { copy.close(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// Execute the SQL shipped in the Android onUpgrade callback against SQLite, with mixed sources.
const source = readFileSync(new URL('../android/src/main/java/dev/dshmobile/nativemod/DeviceOperationJournal.kt', import.meta.url), 'utf8');
const upgrade = source.match(/override fun onUpgrade\([^]*?\n  }/)?.[0];
const statements = [...upgrade.matchAll(/db\.execSQL\("([^"\n]*)"\)/g)].map((match) => match[1]);

test('retiring v1 host journals removes remote identities and effect records while keeping local no-replay fences', () => {
  assert.equal(statements.length, 1, 'the actual Android migration SQL must be present');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE operations(source TEXT NOT NULL, task TEXT NOT NULL, effect TEXT NOT NULL)');
    const insert = db.prepare('INSERT INTO operations VALUES (?, ?, ?)');
    insert.run('host:h1:b1', 'remote-unknown', 'unknown');
    insert.run('host:h2:b2', 'remote-done', 'executed');
    insert.run('local:assistant', 'local-unknown', 'unknown');
    insert.run('local:assistant', 'local-done', 'executed');
    for (const sql of statements) db.exec(sql);
    assert.deepEqual(db.prepare('SELECT task,effect FROM operations ORDER BY task').all().map((row) => ({ ...row })), [
      { task: 'local-done', effect: 'executed' }, { task: 'local-unknown', effect: 'unknown' },
    ]);
    for (const sql of statements) db.exec(sql);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operations').get().count, 2);
  } finally { db.close(); }
});

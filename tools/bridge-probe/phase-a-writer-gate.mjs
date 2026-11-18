// Stage-A temporary experiment: a cooperative process gate, not a production
// writer lease. A raw writer or a process choosing another file can bypass it.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

export async function openWriterGate(file, { initialize = false } = {}) {
  const canonical = await assertTemporaryDataRoot(path.resolve(file));
  const db = new DatabaseSync(canonical);
  try {
    db.exec('PRAGMA busy_timeout=0;');
    if (initialize) db.exec('PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS gate_format(version INTEGER);');
  } catch (error) {
    db.close();
    throw error;
  }
  let held = null;
  let closed = false;
  return {
    file: canonical,
    tryAcquire(label) {
      if (closed) throw new Error('PHASE_A_GATE_CLOSED');
      if (held) throw new Error('PHASE_A_GATE_REENTRANT');
      try { db.exec('BEGIN IMMEDIATE'); }
      catch (error) {
        if (error.errcode === 5 || error.errcode === 6) return { acquired: false, reason: 'busy' };
        throw error;
      }
      const token = Symbol(label);
      held = token;
      return {
        acquired: true,
        release() {
          if (closed || held !== token) throw new Error('PHASE_A_STALE_GATE_CAPABILITY');
          db.exec('ROLLBACK');
          held = null;
        },
      };
    },
    close() {
      if (closed) return;
      if (held) db.exec('ROLLBACK');
      held = null;
      closed = true;
      db.close();
    },
  };
}

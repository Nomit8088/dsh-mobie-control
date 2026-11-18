// Stage-A experiment only. SQLite receipts and private admission are not Host
// business success, a complete inventory, or a global writer/authorization gate.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

const refuse = reason => { throw new Error(`PHASE_A_JOURNAL_${reason}`); };
const text = value => typeof value === 'string' && value.length > 0;
const integer = value => Number.isSafeInteger(value) && value >= 0;

// Strict JSON values, stable object-key order, no getters/coercion/undefined.
// This digest belongs to this local probe; it defines no new wire protocol.
function stableJson(value, seen = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object' || seen.has(value)) refuse('INVALID_JSON');
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) refuse('INVALID_JSON');
  if (Object.getOwnPropertySymbols(value).length) refuse('INVALID_JSON');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors);
  if (keys.some(key => !('value' in descriptors[key]))) refuse('INVALID_JSON');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (keys.length !== value.length + 1) refuse('INVALID_JSON');
      const parts = [];
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) refuse('INVALID_JSON');
        parts.push(stableJson(descriptors[i].value, seen));
      }
      return `[${parts.join(',')}]`;
    }
    if (keys.some(key => !descriptors[key].enumerable)) refuse('INVALID_JSON');
    return `{${keys.sort().map(key => `${JSON.stringify(key)}:${stableJson(descriptors[key].value, seen)}`).join(',')}}`;
  } finally { seen.delete(value); }
}
const hash = json => createHash('sha256').update(json).digest('hex');

export async function openAdmissionJournal(file, { boot = false } = {}) {
  assert.ok(typeof file === 'string' && path.isAbsolute(file), 'journal file must be an explicit absolute temporary path');
  const canonical = await assertTemporaryDataRoot(file);
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (normalize(canonical) !== normalize(path.resolve(file))) refuse('NONCANONICAL_PATH');
  // Refuse known aliases, including SQLite sidecars. This does not close a
  // malicious concurrent namespace race; no OS snapshot/handle pin is claimed.
  for (const name of [canonical, `${canonical}-wal`, `${canonical}-shm`, `${canonical}-journal`]) {
    try {
      const stat = await lstat(name);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) refuse('FILE_ALIAS');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const db = new DatabaseSync(canonical);
  let closed = false;
  const dispatchPermits = new Set();
  const checkOpen = () => { if (closed) refuse('CLOSED'); };
  const transaction = fn => {
    checkOpen();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  };
  try {
    db.exec(`PRAGMA busy_timeout=0; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS admission_meta (
        id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL,
        revision INTEGER NOT NULL, generation INTEGER NOT NULL,
        recoveryRequired INTEGER NOT NULL, reason TEXT
      );
      CREATE TABLE IF NOT EXISTS admission_operations (
        id TEXT PRIMARY KEY, parameters TEXT NOT NULL, parametersHash TEXT NOT NULL,
        owner TEXT NOT NULL, loginId TEXT NOT NULL, expectedRevision INTEGER NOT NULL,
        input TEXT NOT NULL, generation INTEGER NOT NULL, status TEXT NOT NULL,
        sessionId TEXT UNIQUE, hostHeader TEXT, hostHash TEXT, reason TEXT
      );
      CREATE TABLE IF NOT EXISTS admission_acl (
        sessionId TEXT PRIMARY KEY, operationId TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL, loginId TEXT NOT NULL, visibility TEXT NOT NULL,
        revision INTEGER NOT NULL,
        FOREIGN KEY(operationId) REFERENCES admission_operations(id)
      );
      CREATE TABLE IF NOT EXISTS admission_revocations (loginId TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS admission_events (
        sessionId TEXT NOT NULL, seq INTEGER NOT NULL, operationId TEXT NOT NULL,
        event TEXT NOT NULL, hash TEXT NOT NULL, flushed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(sessionId,seq),
        FOREIGN KEY(operationId) REFERENCES admission_operations(id)
      );`);
    if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal'
      || db.prepare('PRAGMA synchronous').get().synchronous !== 2
      || db.prepare('PRAGMA busy_timeout').get().timeout !== 0) refuse('UNSAFE_SQLITE_SETTINGS');
    transaction(() => {
      db.prepare('INSERT OR IGNORE INTO admission_meta VALUES(1,1,7,1,0,NULL)').run();
      const meta = db.prepare('SELECT * FROM admission_meta WHERE id=1').get();
      if (meta.version !== 1) refuse('FORMAT_UNSUPPORTED');
      if (boot) {
        db.prepare("UPDATE admission_meta SET generation=generation+1,recoveryRequired=1,reason='boot requires explicit recovery' WHERE id=1").run();
        db.prepare("UPDATE admission_operations SET status='unknown',reason='boot interrupted nonterminal operation' WHERE status!='admission_committed'").run();
      }
    });
  } catch (error) {
    db.close();
    closed = true;
    throw error;
  }
  const rawOperation = id => db.prepare('SELECT * FROM admission_operations WHERE id=?').get(id);
  const decodeOperation = row => row ? {
    id: row.id, owner: row.owner, loginId: row.loginId, expectedRevision: row.expectedRevision,
    input: JSON.parse(row.input), parametersHash: row.parametersHash, generation: row.generation,
    status: row.status, sessionId: row.sessionId, hostHeader: row.hostHeader === null ? null : JSON.parse(row.hostHeader),
    hostHash: row.hostHash, reason: row.reason,
  } : null;
  const decodeEvent = row => row ? {
    operationId: row.operationId, sessionId: row.sessionId, seq: row.seq,
    event: JSON.parse(row.event), hash: row.hash, flushed: Boolean(row.flushed),
  } : null;
  const getMeta = () => db.prepare('SELECT * FROM admission_meta WHERE id=1').get();
  const revoked = loginId => Boolean(db.prepare('SELECT 1 FROM admission_revocations WHERE loginId=?').get(loginId));
  const requiredOperation = id => {
    const op = rawOperation(id);
    if (!op) refuse('OPERATION_MISSING');
    return op;
  };
  const authorize = op => {
    const meta = getMeta();
    if (meta.recoveryRequired) refuse('RECOVERY_REQUIRED');
    if (op.generation !== meta.generation) refuse('STALE_GENERATION');
    if (op.expectedRevision !== meta.revision) refuse('REVISION_CONFLICT');
    if (revoked(op.loginId)) refuse('LOGIN_REVOKED');
    return meta;
  };
  const journal = {
    file: canonical,
    state() {
      checkOpen();
      const meta = getMeta();
      return { revision: meta.revision, generation: meta.generation, recoveryRequired: Boolean(meta.recoveryRequired) };
    },
    beginOperation(id, { owner, loginId, expectedRevision, input } = {}) {
      if (!text(id) || !text(owner) || !text(loginId) || !integer(expectedRevision)) refuse('INVALID_OPERATION');
      const inputJson = stableJson(input);
      const parameters = stableJson({ owner, loginId, expectedRevision, input });
      const parametersHash = hash(parameters);
      let fresh = false;
      const result = transaction(() => {
        const previous = rawOperation(id);
        if (previous) {
          if (previous.parametersHash !== parametersHash || previous.parameters !== parameters) refuse('OPERATION_CONFLICT');
          // A retry only reports the durable record. It grants no dispatch permit.
          return { reused: true, operation: decodeOperation(previous) };
        }
        const meta = getMeta();
        authorize({ loginId, expectedRevision, generation: meta.generation });
        db.prepare("INSERT INTO admission_operations(id,parameters,parametersHash,owner,loginId,expectedRevision,input,generation,status) VALUES(?,?,?,?,?,?,?,?,'intent')")
          .run(id, parameters, parametersHash, owner, loginId, expectedRevision, inputJson, meta.generation);
        fresh = true;
        return { reused: false, operation: decodeOperation(rawOperation(id)) };
      });
      if (fresh) dispatchPermits.add(id);
      return result;
    },
    dispatch(id, sessionId) {
      if (!text(id) || !text(sessionId)) refuse('INVALID_CANDIDATE');
      const result = transaction(() => {
        const op = requiredOperation(id);
        authorize(op);
        if (op.status !== 'intent' || !dispatchPermits.has(id)) refuse('DISPATCH_NO_REPLAY');
        if (db.prepare('SELECT 1 FROM admission_operations WHERE sessionId=?').get(sessionId)
          || db.prepare('SELECT 1 FROM admission_acl WHERE sessionId=?').get(sessionId)) refuse('CANDIDATE_CONFLICT');
        db.prepare("UPDATE admission_operations SET sessionId=?,status='dispatched' WHERE id=?").run(sessionId, id);
        return decodeOperation(rawOperation(id));
      });
      dispatchPermits.delete(id);
      return result;
    },
    recordHost(id, header) {
      const json = stableJson(header);
      const digest = hash(json);
      return transaction(() => {
        const op = requiredOperation(id);
        if (!op.sessionId || !header || header.id !== op.sessionId) refuse('HOST_CANDIDATE_MISMATCH');
        if (op.hostHeader !== null) {
          if (op.hostHeader !== json || op.hostHash !== digest) refuse('HOST_RECEIPT_CONFLICT');
          return decodeOperation(op);
        }
        if (!['dispatched', 'unknown'].includes(op.status)) refuse('HOST_RECEIPT_STATE');
        // A late return is forensic evidence even after revocation or boot.
        // Recording it never promotes an unknown operation or grants access.
        db.prepare("UPDATE admission_operations SET hostHeader=?,hostHash=?,status=CASE WHEN status='dispatched' THEN 'host_recorded' ELSE status END WHERE id=?").run(json, digest, id);
        return decodeOperation(rawOperation(id));
      });
    },
    commitPublication(id, { fail = false } = {}) {
      return transaction(() => {
        const op = requiredOperation(id);
        const meta = authorize(op);
        if (op.status === 'admission_committed') return decodeOperation(op);
        if (op.status !== 'host_recorded' || !op.sessionId || !op.hostHash) refuse('HOST_RECEIPT_REQUIRED');
        if (db.prepare('SELECT 1 FROM admission_acl WHERE sessionId=?').get(op.sessionId)) refuse('ACL_CONFLICT');
        db.prepare("INSERT INTO admission_acl VALUES(?,?,?,?,'private',?)").run(op.sessionId, id, op.owner, op.loginId, meta.revision);
        db.prepare("UPDATE admission_operations SET status='admission_committed' WHERE id=?").run(id);
        if (fail) refuse('INJECTED_PUBLICATION_FAILURE');
        return decodeOperation(rawOperation(id));
      });
    },
    operation(id) { checkOpen(); return decodeOperation(rawOperation(id)); },
    binding(sessionId) {
      checkOpen();
      return decodeOperation(db.prepare('SELECT * FROM admission_operations WHERE sessionId=?').get(sessionId));
    },
    // Trusted fixture caller identity is supplied separately from the creator's
    // login. A session ACL belongs to an account, not the login that created it.
    assertLogin(loginId) {
      checkOpen();
      if (!text(loginId)) refuse('INVALID_LOGIN');
      if (revoked(loginId)) refuse('LOGIN_REVOKED');
    },
    accountAccess(sessionId, { owner, loginId } = {}) {
      journal.assertLogin(loginId);
      if (!text(owner)) refuse('INVALID_OWNER');
      const acl = db.prepare('SELECT * FROM admission_acl WHERE sessionId=?').get(sessionId);
      return acl?.owner === owner ? { ...acl } : null;
    },
    // Historical creator-login view retained for the earlier experiment. New
    // controller authorization uses accountAccess with the current login.
    access(sessionId) {
      checkOpen();
      const acl = db.prepare('SELECT * FROM admission_acl WHERE sessionId=?').get(sessionId);
      return !acl || revoked(acl.loginId) ? null : { ...acl };
    },
    acceptEvent(id, sessionId, event) {
      const json = stableJson(event);
      const digest = hash(json);
      if (!event || !integer(event.seq)) refuse('INVALID_EVENT_SEQ');
      return transaction(() => {
        const op = requiredOperation(id);
        if (!op.sessionId || op.sessionId !== sessionId) refuse('EVENT_CANDIDATE_MISMATCH');
        const previous = db.prepare('SELECT * FROM admission_events WHERE sessionId=? AND seq=?').get(sessionId, event.seq);
        if (previous) {
          if (previous.operationId !== id || previous.hash !== digest || previous.event !== json) refuse('EVENT_CONFLICT');
          return { reused: true, row: decodeEvent(previous) };
        }
        // Even a blocked generation accepts evidence. This grants neither Host
        // writes nor publication permission and prevents silent event loss.
        db.prepare('INSERT INTO admission_events(sessionId,seq,operationId,event,hash) VALUES(?,?,?,?,?)').run(sessionId, event.seq, id, json, digest);
        return { reused: false, row: decodeEvent(db.prepare('SELECT * FROM admission_events WHERE sessionId=? AND seq=?').get(sessionId, event.seq)) };
      });
    },
    events(sessionId) {
      checkOpen();
      return db.prepare('SELECT * FROM admission_events WHERE sessionId=? ORDER BY seq').all(sessionId).map(decodeEvent);
    },
    pendingEvents(sessionId) {
      checkOpen();
      const rows = sessionId === undefined
        ? db.prepare('SELECT * FROM admission_events WHERE flushed=0 ORDER BY sessionId,seq').all()
        : db.prepare('SELECT * FROM admission_events WHERE flushed=0 AND sessionId=? ORDER BY seq').all(sessionId);
      return rows.map(decodeEvent);
    },
    markFlushed(sessionId, seq, digest) {
      if (!text(sessionId) || !integer(seq) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) refuse('FLUSH_CAS_CONFLICT');
      return transaction(() => {
        const previous = db.prepare('SELECT * FROM admission_events WHERE sessionId=? AND seq=?').get(sessionId, seq);
        if (!previous || previous.hash !== digest) refuse('FLUSH_CAS_CONFLICT');
        db.prepare('UPDATE admission_events SET flushed=1 WHERE sessionId=? AND seq=? AND hash=?').run(sessionId, seq, digest);
        return decodeEvent(db.prepare('SELECT * FROM admission_events WHERE sessionId=? AND seq=?').get(sessionId, seq));
      });
    },
    revoke(loginId) {
      if (!text(loginId)) refuse('INVALID_LOGIN');
      return transaction(() => {
        db.prepare('INSERT OR IGNORE INTO admission_revocations VALUES(?)').run(loginId);
        db.prepare('UPDATE admission_meta SET revision=revision+1 WHERE id=1').run();
        return { loginId, revision: getMeta().revision };
      });
    },
    markUnknown(id, reason) {
      if (!text(reason)) refuse('INVALID_REASON');
      const result = transaction(() => {
        const op = requiredOperation(id);
        if (op.status !== 'admission_committed') db.prepare("UPDATE admission_operations SET status='unknown',reason=? WHERE id=?").run(reason, id);
        return decodeOperation(rawOperation(id));
      });
      dispatchPermits.delete(id);
      return result;
    },
    block(reason) {
      if (!text(reason)) refuse('INVALID_REASON');
      return transaction(() => {
        db.prepare('UPDATE admission_meta SET recoveryRequired=1,reason=? WHERE id=1').run(reason);
        return journal.state();
      });
    },
    close() {
      if (closed) return;
      db.close();
      closed = true;
      dispatchPermits.clear();
    },
  };
  return journal;
}

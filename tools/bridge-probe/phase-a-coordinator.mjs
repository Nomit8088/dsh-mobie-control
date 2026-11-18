// Stage-A experiment only. SQLite is a sidecar, not a production ACL store.
// Only explicit cooperating calls are fenced. Raw writers AND ordinary live
// session/event routing can bypass this model; both gaps are asserted in tests.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const refuse = reason => { throw new Error(`PHASE_A_${reason}`); };
export class ProbeCoordinator {
  scope = new AsyncLocalStorage();
  constructor(file, { boot = true } = {}) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS authority(id INTEGER PRIMARY KEY CHECK(id=1),phase TEXT,revision INTEGER,mode TEXT,owner TEXT,fence TEXT,generation INTEGER);
      INSERT OR IGNORE INTO authority VALUES(1,'boot_blocked',0,NULL,NULL,NULL,0);
      CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,digest TEXT,owner TEXT,status TEXT,sessionId TEXT,receipt TEXT,inflight INTEGER DEFAULT 0,generation INTEGER);
      CREATE TABLE IF NOT EXISTS acl(sessionId TEXT PRIMARY KEY,owner TEXT,visibility TEXT,revision INTEGER);
      CREATE TABLE IF NOT EXISTS revocations(loginId TEXT PRIMARY KEY);
    `);
    if (boot) this.db.prepare("UPDATE authority SET phase='boot_blocked',generation=generation+1 WHERE id=1").run();
  }
  close() { this.db.close(); }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  state() { return this.db.prepare('SELECT * FROM authority WHERE id=1').get(); }
  operation(id) { return this.db.prepare('SELECT * FROM operations WHERE id=?').get(id); }
  access(id) { return this.db.prepare('SELECT * FROM acl WHERE sessionId=?').get(id); }
  // The caller must supply strict inventory evidence; this model does not infer
  // physical completeness from backend.list(). Restart never silently opens.
  reconcile({ complete, diagnostics = [] }) {
    if (!complete || diagnostics.length) refuse('INVENTORY_BLOCKED');
    return this.transaction(() => {
      if (this.state().fence) refuse('FENCE_RECOVERY_REQUIRED');
      if (this.state().phase !== 'boot_blocked') refuse('RECONCILE_REQUIRES_BOOT');
      this.db.prepare("UPDATE operations SET status='unknown',inflight=0 WHERE status IN ('intent','dispatched') OR inflight>0").run();
      this.db.prepare("UPDATE authority SET phase='open',fence=NULL WHERE id=1").run();
    });
  }
  async run(id, parameters, owner, fn) {
    const fingerprint = digest(parameters);
    const existing = this.transaction(() => {
      const previous = this.operation(id);
      if (previous) {
        if (previous.digest !== fingerprint || previous.owner !== owner) refuse('OPERATION_CONFLICT');
        return previous;
      }
      if (this.state().phase !== 'open') refuse('FENCED');
      this.assertMode(owner);
      this.db.prepare("INSERT INTO operations(id,digest,owner,status,generation) VALUES(?,?,?,'intent',?)").run(id, fingerprint, owner, this.state().generation);
    });
    // Even an unresolved intent is not automatically replayed.
    if (existing) return { reused: true, operation: existing };
    return this.scope.run({ id, owner }, fn);
  }
  current() { return this.scope.getStore() ?? refuse('UNCORRELATED'); }
  assertMode(owner) {
    const state = this.state();
    if (state.mode === 'exclusive' && state.owner !== owner) refuse('EXCLUSIVE_OWNER_REQUIRED');
  }
  dispatch(sessionId) {
    const { id } = this.current();
    this.transaction(() => {
      if (this.state().phase !== 'open') refuse('FENCED');
      const op = this.operation(id);
      this.assertMode(op.owner);
      if (op.status !== 'intent' || op.generation !== this.state().generation) refuse('NO_REPLAY');
      if (this.access(sessionId)) refuse('EXISTING_ACL');
      if (this.db.prepare('SELECT id FROM operations WHERE sessionId=? AND id<>?').get(sessionId, id)) refuse('CANDIDATE_RESERVED');
      this.db.prepare("UPDATE operations SET status='dispatched',sessionId=?,inflight=1 WHERE id=?").run(sessionId, id);
    });
  }
  failCreation() {
    this.db.prepare("UPDATE operations SET status=CASE WHEN status='dispatched' THEN 'unknown' ELSE status END,inflight=0 WHERE id=?").run(this.current().id);
  }
  record(header) {
    const { id } = this.current();
    this.transaction(() => {
      const op = this.operation(id);
      if (op.status !== 'dispatched' || op.sessionId !== header.id || op.generation !== this.state().generation) refuse('WRONG_RETURN_ID');
      this.db.prepare("UPDATE operations SET status='host_recorded',receipt=?,inflight=0 WHERE id=?").run(digest(header), id);
    });
  }
  commit({ fail = false } = {}) {
    const { id, owner } = this.current();
    this.transaction(() => {
      if (this.state().phase !== 'open') refuse('FENCED');
      const op = this.operation(id);
      this.assertMode(owner);
      if (op.status !== 'host_recorded' || !op.receipt || op.generation !== this.state().generation) refuse('NO_RECEIPT');
      if (this.access(op.sessionId)) refuse('EXISTING_ACL');
      this.db.prepare("INSERT INTO acl VALUES(?,?,'private',1)").run(op.sessionId, owner);
      if (fail) refuse('INJECTED_COMMIT_FAILURE');
      this.db.prepare("UPDATE operations SET status='committed' WHERE id=?").run(id);
    });
  }
  assertEnter(sessionId) {
    const { id, owner } = this.current();
    const op = this.operation(id);
    const access = this.access(sessionId);
    this.assertMode(owner);
    if (this.state().phase !== 'open' || op?.status !== 'committed' || op.inflight !== 0 || op.generation !== this.state().generation || op.sessionId !== sessionId || access?.owner !== owner) refuse('NO_PUBLICATION_PERMIT');
  }
  startIO(sessionId) {
    const { id } = this.current();
    this.transaction(() => {
      const state = this.state();
      const op = this.operation(id);
      this.assertMode(op.owner);
      if (op.sessionId !== sessionId || this.access(sessionId)?.owner !== op.owner) refuse('WRONG_HANDLE');
      if (state.phase !== 'open' || op.status !== 'committed' || op.generation !== state.generation) refuse('FENCED');
      this.db.prepare('UPDATE operations SET inflight=inflight+1 WHERE id=?').run(id);
    });
  }
  finishIO() { this.db.prepare('UPDATE operations SET inflight=inflight-1 WHERE id=? AND inflight>0 AND generation=(SELECT generation FROM authority WHERE id=1)').run(this.current().id); }
  failIO() { this.db.prepare("UPDATE operations SET status='unknown' WHERE id=? AND generation=(SELECT generation FROM authority WHERE id=1)").run(this.current().id); }
  fence(token = randomUUID()) {
    return this.transaction(() => {
      const state = this.state();
      if (state.fence && state.fence !== token) refuse('FENCE_CONFLICT');
      this.db.prepare("UPDATE authority SET phase='fenced',fence=? WHERE id=1").run(token);
      const active = this.db.prepare('SELECT SUM(inflight) AS n FROM operations').get().n ?? 0;
      return { token, drained: active === 0, active };
    });
  }
  commitMode(token, expectedRevision, mode, owner, inventory, { fail = false } = {}) {
    if (!inventory.complete || inventory.diagnostics.length) refuse('INVENTORY_BLOCKED');
    if (!['exclusive', 'shared'].includes(mode) || (mode === 'exclusive' ? !owner : owner !== null)) refuse('INVALID_MODE');
    this.transaction(() => {
      const state = this.state();
      if (state.phase !== 'fenced' || state.fence !== token) refuse('FENCE_LOST');
      if (state.revision !== expectedRevision) refuse('REVISION_CONFLICT');
      if ((this.db.prepare('SELECT SUM(inflight) AS n FROM operations').get().n ?? 0) !== 0) refuse('NOT_DRAINED');
      if (this.db.prepare("SELECT id FROM operations WHERE status<>'committed' LIMIT 1").get()) refuse('UNRESOLVED_OPERATION');
      this.db.prepare("UPDATE authority SET revision=revision+1,mode=?,owner=?,phase='open',fence=NULL WHERE id=1").run(mode, owner);
      if (fail) refuse('INJECTED_COMMIT_FAILURE');
    });
  }
  revoke(loginId) { this.db.prepare('INSERT OR IGNORE INTO revocations VALUES(?)').run(loginId); }
}

export function coordinatedStore(SessionStore, coordinator) {
  return class BridgeProbeSessionStore extends SessionStore {
    enter(session) { coordinator.assertEnter(session.id); return super.enter(session); }
    announce(session) { coordinator.assertEnter(session.id); return super.announce(session); }
  };
}

// Public contract facade; no private JSONL methods or module monkey patches.
export function coordinatedPersistence(backend, coordinator, { checkpoint = async () => {}, failCommit = false } = {}) {
  const wrap = handle => ({
    id: handle.id, header: handle.header, access: handle.access, inheritedEventCount: handle.inheritedEventCount,
    read: (...args) => handle.read(...args),
    async append(...args) {
      coordinator.startIO(handle.id);
      try { await handle.append(...args); await handle.flush(); }
      catch (error) { coordinator.failIO(); throw error; }
      finally { coordinator.finishIO(); }
    },
    async flush(...args) {
      coordinator.startIO(handle.id);
      try { await handle.flush(...args); }
      catch (error) { coordinator.failIO(); throw error; }
      finally { coordinator.finishIO(); }
    },
    close: () => handle.close(),
    [Symbol.asyncDispose]: () => handle.close(),
  });
  return {
    identity: Symbol('phase-a-facade'),
    async create(header, options) {
      coordinator.dispatch(header.id);
      let handle;
      try {
        await checkpoint('after-dispatch');
        handle = await backend.create(header, options);
        await checkpoint('after-create');
        await handle.flush();
        await checkpoint('after-flush');
        coordinator.record(handle.header);
        await checkpoint('after-receipt');
        coordinator.commit({ fail: failCommit });
        await checkpoint('after-commit');
        return wrap(handle);
      } catch (error) {
        coordinator.failCreation();
        await handle?.close();
        throw error;
      }
    },
    async open(id, access, options) {
      if (access === 'read') return backend.open(id, access, options);
      // Existing/empty sessions are never claimed as a new operation. The full
      // resume permit protocol remains an explicit dependency, not a fallback.
      coordinator.assertEnter(id);
      const handle = await backend.open(id, access, options);
      return wrap(handle);
    },
    stat: (...args) => backend.stat(...args), list: (...args) => backend.list(...args),
    flush: () => backend.flush(),
  };
}

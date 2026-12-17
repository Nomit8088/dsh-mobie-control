import { observeProcessTree, validProcessIdentity, type TaskProcessIdentity, type TaskProcessObserver } from './task-process-boundary.ts';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

/** Host-local identities only. Use databaseFile for a local file and database for a logical instance. */
export type TaskResource =
  | { kind: 'directory' | 'environment' | 'databaseFile'; path: string }
  | { kind: 'service' | 'database' | 'dependency'; id: string }
  | { kind: 'port'; port: number };

export interface TaskResourceRequest {
  owner: string; // verified principal digest
  taskId: string;
  ownerRunId: string;
  resources: readonly TaskResource[];
}
export interface TaskResourceClaim extends TaskResourceRequest {
  hostId: string;
  claimId: string;
}

type Occupancy = 'idle' | 'busy' | 'unknown';
/** Trusted synchronous host observation, never RPC data. Inventory must cover every dependency,
 * including aliases. Check the exact run (including descendants and pending work) before release.
 * If external access cannot be fenced or verified, report unknown. No network waits under the lock. */
export type TaskResourceProbe = (claim: TaskResourceClaim, phase: 'acquire' | 'release') => {
  inventory: 'complete' | 'unknown';
  directDsh: Occupancy;
  externalWriters: Occupancy;
  worktree: 'clean' | 'dirty' | 'unknown';
  residual: Occupancy;
  ownerRun: 'notStarted' | 'stopped' | 'running' | 'unknown';
  resources: readonly Occupancy[]; // same order as the canonical claim
};

type Blocked = {
  state: 'waiting' | 'paused';
  reason: 'inventory' | 'directDsh' | 'externalWriters' | 'worktree' | 'residual' | 'ownerRun'
    | 'resource' | 'claim' | 'identity' | 'storage';
  kind?: TaskResource['kind'];
};
/** Read-only answer of {@link TaskResourceClaims.conflicts}. Stale as soon as it returns. */
export type TaskResourceConflict =
  | { state: 'clear' }
  | { state: 'conflict'; kind: TaskResource['kind'] }
  | { state: 'unknown'; reason: 'inventory' | 'storage' };

const pause = (reason: Blocked['reason']): Blocked => ({ state: 'paused', reason });
const validId = (id: string) => typeof id === 'string' && /^[\w.:@+-]{1,256}$/.test(id);
const digest = (body: string) => createHash('sha256').update(body).digest('hex');

/** Canonical host identity of one resource, as stored in the ledger. Throws when the identity is invalid or ambiguous. */
export function canonicalTaskResource(resource: TaskResource): TaskResource {
  return canonical(resource);
}

function canonical(resource: TaskResource): TaskResource {
  const { kind } = resource;
  switch (kind) {
    case 'directory': case 'databaseFile': case 'environment': {
      if (!isAbsolute(resource.path)) break;
      const path = realpathSync.native(resource.path);
      const stat = statSync(path, { bigint: true });
      if (kind === 'directory' ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n) {
        return { kind, path };
      }
      break;
    }
    case 'port':
      if (Number.isInteger(resource.port) && resource.port > 0 && resource.port <= 65535) {
        return { kind, port: resource.port };
      }
      break;
    case 'database': case 'service': case 'dependency':
      if (validId(resource.id)) return { kind, id: resource.id.toLowerCase() };
  }
  throw new Error('invalid host resource');
}

function normalize(request: TaskResourceRequest): TaskResourceRequest {
  const { owner, taskId, ownerRunId, resources } = request;
  if (![owner, taskId, ownerRunId].every(validId) || !Array.isArray(resources) || !resources.length) {
    throw new Error('invalid resource request');
  }
  const keys = Array.from(resources, resource => JSON.stringify(canonical(resource))).sort();
  const ordered: TaskResource[] = keys.map(key => JSON.parse(key));
  if (!ordered.some(r => r.kind === 'directory') || new Set(keys).size !== keys.length) {
    throw new Error('incomplete or duplicate resources');
  }
  return { owner, taskId, ownerRunId, resources: ordered };
}

type Tracking = { state: 'reserved' } | { state: 'executing' | 'stopRequested'; identity: TaskProcessIdentity };
interface StoredClaim { claim: TaskResourceClaim; files: string[][]; tracking?: Tracking }

// Old readers reject the envelope. The claim suffix also prevents a missing envelope from looking legacy.
function encode({ claim, files, tracking }: StoredClaim) {
  return JSON.stringify(tracking ? { tracked: { claim, files }, tracking } : { claim, files });
}

// Match both the canonical name and the object, including ancestors reached through mount aliases.
function identities(resources: readonly TaskResource[]) {
  return resources.map(resource => {
    const files: string[] = [];
    if ('path' in resource) {
      let path = resource.path;
      for (;;) {
        const stat = statSync(path, { bigint: true });
        if (!stat.ino) throw new Error('unknown file identity');
        files.push(`${stat.dev}:${stat.ino}`);
        const parent = dirname(path);
        if (path === parent) break;
        path = parent;
      }
    }
    return files;
  });
}

function contains(parent: string, child: string) {
  const suffix = relative(parent.normalize().toLowerCase(), child.normalize().toLowerCase());
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
}

function overlaps(a: TaskResource, b: TaskResource, left: string[], right: string[]) {
  if ('path' in a && 'path' in b) {
    return left.includes(right[0]) || right.includes(left[0]) || contains(a.path, b.path) || contains(b.path, a.path);
  }
  if ('port' in a && 'port' in b) return a.port === b.port;
  return 'id' in a && 'id' in b && a.kind === b.kind && a.id === b.id;
}

/** First canonical resource of `resources` that overlaps any resource of the held claim. */
function overlapping(resources: readonly TaskResource[], files: string[][], held: StoredClaim) {
  return resources.find((a, i) => held.claim.resources.some((b, j) => overlaps(a, b, files[i], held.files[j])));
}

/** One durable file per host across all processes and owners. All claims are exclusive.
 * A single row owns the whole set. Closing the connection or missing heartbeats never releases it. */
export class TaskResourceClaims {
  private readonly db: DatabaseSync;
  private readonly hostId: string;
  private readonly probe: TaskResourceProbe;

  private readonly observe?: TaskProcessObserver;

  constructor(dbPath: string, hostId: string, probe: TaskResourceProbe, observe?: TaskProcessObserver) {
    this.observe = observe;
    if (!validId(hostId) || !isAbsolute(dbPath)) throw new Error('invalid host ledger');
    this.hostId = hostId;
    this.probe = probe;
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec(`PRAGMA busy_timeout=500; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS task_resource_claims (
          claim_id TEXT PRIMARY KEY, body TEXT NOT NULL, digest TEXT NOT NULL
        ) STRICT`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  /** For trusted recovery only. An unreadable ledger must not look empty. */
  active(): TaskResourceClaim[] { return this.records().map(row => row.claim); }

  private records(): StoredClaim[] {
    return this.db.prepare('SELECT * FROM task_resource_claims ORDER BY claim_id').all().map(row => {
      if (typeof row.body !== 'string' || digest(row.body) !== row.digest) throw new Error('damaged claim');
      const parsed = JSON.parse(row.body);
      const { claim, files } = parsed.tracked ?? parsed;
      const tracking = parsed.tracking;
      if (claim.claimId.endsWith('.tree') !== !!tracking || !!parsed.tracked !== !!tracking
        || (tracking && !isDeepStrictEqual(tracking, { state: 'reserved' })
          && (!['executing', 'stopRequested'].includes(tracking.state) || !validProcessIdentity(tracking.identity)))) {
        throw new Error('unverified process registration');
      }
      if (claim.hostId !== this.hostId || claim.claimId !== row.claim_id || !validId(claim.claimId)
          || !isDeepStrictEqual(claim, { ...normalize(claim), hostId: this.hostId, claimId: row.claim_id })
          || !isDeepStrictEqual(files, identities(claim.resources))) throw new Error('unverified claim');
      return tracking ? { claim, files, tracking } : { claim, files };
    });
  }

  private transaction<T>(action: () => T): T | Blocked {
    try { this.db.exec('BEGIN IMMEDIATE'); }
    catch { return pause('storage'); }
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      return pause('storage');
    }
  }

  private inspect(claim: TaskResourceClaim, phase: 'acquire' | 'release', proof?: 'terminal' | 'neverStarted'): Blocked | undefined {
    try {
      const evidence = this.probe(structuredClone(claim), phase);
      if (evidence.inventory !== 'complete') return pause('inventory');
      if (evidence.ownerRun !== (phase === 'release' ? 'stopped' : 'notStarted')
        && !(phase === 'release' && proof === 'neverStarted' && evidence.ownerRun === 'notStarted')) return pause('ownerRun');
      if (evidence.worktree !== 'clean' && !(phase === 'release' && (proof === 'terminal' || proof === 'neverStarted') && evidence.worktree === 'dirty')) return pause('worktree');
      for (const reason of ['directDsh', 'externalWriters', 'residual'] as const) {
        if (evidence[reason] !== 'idle') return { state: evidence[reason] === 'busy' ? 'waiting' : 'paused', reason };
      }
      const states = evidence.resources;
      if (!Array.isArray(states) || states.length !== claim.resources.length) return pause('inventory');
      for (const [index, resource] of claim.resources.entries()) {
        if (states[index] !== 'idle') {
          return { state: states[index] === 'busy' ? 'waiting' : 'paused', reason: 'resource', kind: resource.kind };
        }
      }
    } catch { return pause('inventory'); }
  }

  /**
   * Side-effect-free overlap check of `resources` against every active claim of every process on this host, with
   * the same canonical names, file identities (aliases, symlinks, ancestors) and overlap rules as {@link acquire}.
   * It takes no write lock, never calls the probe and writes nothing. For discovery and before creating a session
   * only: the answer can be stale when it returns, so it is never a substitute for {@link acquire}, which alone
   * excludes a concurrent claim. An unreadable inventory or ledger is `unknown`, never `clear`.
   */
  conflicts(resources: readonly TaskResource[]): TaskResourceConflict {
    let query: TaskResource[];
    let files: string[][];
    try {
      if (!Array.isArray(resources) || !resources.length) throw new Error('empty resources');
      query = Array.from(resources, canonical);
      files = identities(query);
    } catch { return { state: 'unknown', reason: 'inventory' }; }
    let active: StoredClaim[];
    try { active = this.records(); }
    catch { return { state: 'unknown', reason: 'storage' }; }
    for (const held of active) {
      const conflict = overlapping(query, files, held);
      if (conflict) return { state: 'conflict', kind: conflict.kind };
    }
    return { state: 'clear' };
  }

  acquire(request: TaskResourceRequest & { intentId?: string; trackProcess?: boolean }): { state: 'acquired'; claim: TaskResourceClaim } | Blocked {
    return this.transaction(() => {
      let claim: TaskResourceClaim;
      // Recovery supplies a correlation id, never the release handle. Reusing an intent
      // must not allow a stale handle to release a later run.
      const prefix = request.intentId;
      if (prefix !== undefined && (typeof prefix !== 'string' || !/^[a-f0-9-]{36}$/.test(prefix))) return pause('identity');
      if (request.trackProcess !== undefined && typeof request.trackProcess !== 'boolean') return pause('identity');
      const tracking = request.trackProcess ? { state: 'reserved' } as const : undefined;
      const claimId = (prefix ? `${prefix}.${randomUUID()}` : randomUUID()) + (tracking ? '.tree' : '');
      try { claim = { ...normalize(request), hostId: this.hostId, claimId }; }
      catch { return pause('inventory'); }
      const active = this.records();
      const files = identities(claim.resources);
      for (const held of active) {
        if (held.claim.ownerRunId === claim.ownerRunId) return pause('ownerRun');
        const conflict = overlapping(claim.resources, files, held);
        if (conflict) return { state: 'waiting', reason: 'claim', kind: conflict.kind } as const;
      }
      const record = tracking ? { claim, files, tracking } : { claim, files };
      const body = encode(record);
      const blocked = this.inspect(claim, 'acquire');
      if (blocked) return blocked;
      if (!isDeepStrictEqual(normalize(request).resources, claim.resources)) return pause('inventory');
      const inserted = this.db.prepare('INSERT INTO task_resource_claims VALUES (?,?,?)')
        .run(claim.claimId, body, digest(body));
      const current = this.records();
      if (inserted.changes !== 1 || !current.some(c => isDeepStrictEqual(c, record))
          || !isDeepStrictEqual(current.filter(c => c.claim.claimId !== claim.claimId), active)) {
        throw new Error('claim not recorded');
      }
      return { state: 'acquired', claim } as const;
    });
  }

  registerProcess(handle: TaskResourceClaim, identity: TaskProcessIdentity) {
    return this.updateProcess(handle, 'executing', identity);
  }

  /** Records intent only. Never send a signal to a numeric PID. */
  requestStop(handle: TaskResourceClaim) {
    return this.updateProcess(handle, 'stopRequested');
  }

  private updateProcess(handle: TaskResourceClaim, state: 'executing' | 'stopRequested', supplied?: TaskProcessIdentity) {
    return this.transaction(() => {
      const row = this.records().find(r => isDeepStrictEqual(r.claim, handle));
      if (!row?.tracking || row.tracking.state !== (state === 'executing' ? 'reserved' : 'executing')) return pause('identity');
      const identity = row.tracking.state === 'reserved' ? structuredClone(supplied) : row.tracking.identity;
      if (!identity || !validProcessIdentity(identity)
        || observeProcessTree(this.observe, row.claim.claimId, identity) !== 'executing') return pause('ownerRun');
      row.tracking = { state, identity };
      const body = encode(row);
      const updated = this.db.prepare('UPDATE task_resource_claims SET body=?,digest=? WHERE claim_id=?')
        .run(body, digest(body), row.claim.claimId);
      if (updated.changes !== 1 || !this.records().some(r => isDeepStrictEqual(r, row))) throw new Error('registration failed');
      return { state };
    });
  }

  verifyProcess(handle: TaskResourceClaim) {
    try {
      const row = this.records().find(r => isDeepStrictEqual(r.claim, handle));
      if (row?.tracking && row.tracking.state !== 'reserved') {
        return { state: observeProcessTree(this.observe, row.claim.claimId, row.tracking.identity) };
      }
    } catch { /* Missing or corrupt registration is never evidence of exit. */ }
    return { state: 'unknown' } as const;
  }

  /** A point-in-time check only. The caller still needs continuous OS enforcement until termination. */
  checkStart(handle: TaskResourceClaim): { state: 'held' } | Blocked {
    try {
      const held = () => this.records().some(r => isDeepStrictEqual(r.claim, handle)
        && (!r.tracking || r.tracking.state === 'reserved'));
      if (!held()) return pause('identity');
      const blocked = this.inspect(handle, 'acquire');
      if (blocked) return blocked;
      return held() ? { state: 'held' } : pause('identity');
    } catch { return pause('storage'); }
  }

  release(handle: TaskResourceClaim, proof?: 'terminal' | 'neverStarted'): { state: 'released' } | Blocked {
    return this.transaction(() => {
      const active = this.active();
      const claim = active.find(c => c.claimId === handle.claimId);
      if (!claim || !isDeepStrictEqual(handle, claim)) return pause('identity');
      const blocked = this.inspect(claim, 'release', proof);
      if (blocked) return blocked;
      if (claim.claimId.endsWith('.tree') && (proof === 'neverStarted' || this.verifyProcess(claim).state !== 'releasable')) {
        return pause('ownerRun');
      }
      // A file may have been replaced while the host was checking occupancy.
      this.active();
      const removed = this.db.prepare('DELETE FROM task_resource_claims WHERE claim_id=?').run(claim.claimId);
      const remaining = active.filter(c => c.claimId !== claim.claimId);
      if (removed.changes !== 1 || !isDeepStrictEqual(this.active(), remaining)) {
        throw new Error('release failed');
      }
      return { state: 'released' } as const;
    });
  }
}

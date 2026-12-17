import { observeProcessTree, validProcessIdentity } from "./task-process-boundary.js";
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
const pause = (reason) => ({ state: 'paused', reason });
const validId = (id) => typeof id === 'string' && /^[\w.:@+-]{1,256}$/.test(id);
const digest = (body) => createHash('sha256').update(body).digest('hex');
/** Canonical host identity of one resource, as stored in the ledger. Throws when the identity is invalid or ambiguous. */
export function canonicalTaskResource(resource) {
    return canonical(resource);
}
function canonical(resource) {
    const { kind } = resource;
    switch (kind) {
        case 'directory':
        case 'databaseFile':
        case 'environment': {
            if (!isAbsolute(resource.path))
                break;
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
        case 'database':
        case 'service':
        case 'dependency':
            if (validId(resource.id))
                return { kind, id: resource.id.toLowerCase() };
    }
    throw new Error('invalid host resource');
}
function normalize(request) {
    const { owner, taskId, ownerRunId, resources } = request;
    if (![owner, taskId, ownerRunId].every(validId) || !Array.isArray(resources) || !resources.length) {
        throw new Error('invalid resource request');
    }
    const keys = Array.from(resources, resource => JSON.stringify(canonical(resource))).sort();
    const ordered = keys.map(key => JSON.parse(key));
    if (!ordered.some(r => r.kind === 'directory') || new Set(keys).size !== keys.length) {
        throw new Error('incomplete or duplicate resources');
    }
    return { owner, taskId, ownerRunId, resources: ordered };
}
function validTracking(value) {
    if (value.state === 'ready')
        return isDeepStrictEqual(value, { state: 'ready' });
    return ['claimed', 'running', 'stopping', 'breached'].includes(value.state) && validProcessIdentity(value.identity)
        && isDeepStrictEqual(value, { state: value.state, identity: value.identity });
}
// Old readers reject the envelope. The claim suffix also prevents a missing envelope from looking legacy.
function encode({ claim, files, tracking }) {
    return JSON.stringify(tracking ? { tracked: { claim, files }, tracking } : { claim, files });
}
// Match both the canonical name and the object, including ancestors reached through mount aliases.
function identities(resources) {
    return resources.map(resource => {
        const files = [];
        if ('path' in resource) {
            let path = resource.path;
            for (;;) {
                const stat = statSync(path, { bigint: true });
                if (!stat.ino)
                    throw new Error('unknown file identity');
                files.push(`${stat.dev}:${stat.ino}`);
                const parent = dirname(path);
                if (path === parent)
                    break;
                path = parent;
            }
        }
        return files;
    });
}
function contains(parent, child) {
    const suffix = relative(parent.normalize().toLowerCase(), child.normalize().toLowerCase());
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
}
function overlaps(a, b, left, right) {
    if ('path' in a && 'path' in b) {
        return left.includes(right[0]) || right.includes(left[0]) || contains(a.path, b.path) || contains(b.path, a.path);
    }
    if ('port' in a && 'port' in b)
        return a.port === b.port;
    return 'id' in a && 'id' in b && a.kind === b.kind && a.id === b.id;
}
/** First canonical resource of `resources` that overlaps any resource of the held claim. */
function overlapping(resources, files, held) {
    return resources.find((a, i) => held.claim.resources.some((b, j) => overlaps(a, b, files[i], held.files[j])));
}
/** One durable file per host across all processes and owners. All claims are exclusive.
 * A single row owns the whole set. Closing the connection or missing heartbeats never releases it. */
export class TaskResourceClaims {
    db;
    hostId;
    probe;
    observe;
    constructor(dbPath, hostId, probe, observe) {
        this.observe = observe;
        if (!validId(hostId) || !isAbsolute(dbPath))
            throw new Error('invalid host ledger');
        this.hostId = hostId;
        this.probe = probe;
        this.db = new DatabaseSync(dbPath);
        try {
            this.db.exec(`PRAGMA busy_timeout=500; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS task_resource_claims (
          claim_id TEXT PRIMARY KEY, body TEXT NOT NULL, digest TEXT NOT NULL
        ) STRICT`);
        }
        catch (error) {
            this.db.close();
            throw error;
        }
    }
    close() { this.db.close(); }
    /** For trusted recovery only. An unreadable ledger must not look empty. */
    active() { return this.records().map(row => row.claim); }
    records() {
        return this.db.prepare('SELECT * FROM task_resource_claims ORDER BY claim_id').all().map(row => {
            if (typeof row.body !== 'string' || digest(row.body) !== row.digest)
                throw new Error('damaged claim');
            const parsed = JSON.parse(row.body);
            const { claim, files } = parsed.tracked ?? parsed;
            const tracking = parsed.tracking;
            // X8 reservations may already have launched. Never upgrade them to a fresh start.
            if (claim.claimId.endsWith('.tree') !== !!tracking || !!parsed.tracked !== !!tracking
                || (tracking && (!claim.claimId.endsWith('.v2.tree') || !validTracking(tracking)))) {
                throw new Error('unverified process registration');
            }
            if (claim.hostId !== this.hostId || claim.claimId !== row.claim_id || !validId(claim.claimId)
                || !isDeepStrictEqual(claim, { ...normalize(claim), hostId: this.hostId, claimId: row.claim_id })
                || !isDeepStrictEqual(files, identities(claim.resources)))
                throw new Error('unverified claim');
            return tracking ? { claim, files, tracking } : { claim, files };
        });
    }
    transaction(action) {
        try {
            this.db.exec('BEGIN IMMEDIATE');
        }
        catch {
            return pause('storage');
        }
        try {
            const result = action();
            this.db.exec('COMMIT');
            return result;
        }
        catch {
            if (this.db.isTransaction)
                this.db.exec('ROLLBACK');
            return pause('storage');
        }
    }
    inspect(claim, phase, proof) {
        try {
            const evidence = this.probe(structuredClone(claim), phase);
            if (evidence.inventory !== 'complete')
                return pause('inventory');
            if (evidence.ownerRun !== (phase === 'release' ? 'stopped' : 'notStarted')
                && !(phase === 'release' && proof === 'neverStarted' && evidence.ownerRun === 'notStarted'))
                return pause('ownerRun');
            if (evidence.worktree !== 'clean' && !(phase === 'release' && (proof === 'terminal' || proof === 'neverStarted') && evidence.worktree === 'dirty'))
                return pause('worktree');
            for (const reason of ['directDsh', 'externalWriters', 'residual']) {
                if (evidence[reason] !== 'idle')
                    return { state: evidence[reason] === 'busy' ? 'waiting' : 'paused', reason };
            }
            const states = evidence.resources;
            if (!Array.isArray(states) || states.length !== claim.resources.length)
                return pause('inventory');
            for (const [index, resource] of claim.resources.entries()) {
                if (states[index] !== 'idle') {
                    return { state: states[index] === 'busy' ? 'waiting' : 'paused', reason: 'resource', kind: resource.kind };
                }
            }
        }
        catch {
            return pause('inventory');
        }
    }
    /**
     * Side-effect-free overlap check of `resources` against every active claim of every process on this host, with
     * the same canonical names, file identities (aliases, symlinks, ancestors) and overlap rules as {@link acquire}.
     * It takes no write lock, never calls the probe and writes nothing. For discovery and before creating a session
     * only: the answer can be stale when it returns, so it is never a substitute for {@link acquire}, which alone
     * excludes a concurrent claim. An unreadable inventory or ledger is `unknown`, never `clear`.
     */
    conflicts(resources) {
        let query;
        let files;
        try {
            if (!Array.isArray(resources) || !resources.length)
                throw new Error('empty resources');
            query = Array.from(resources, canonical);
            files = identities(query);
        }
        catch {
            return { state: 'unknown', reason: 'inventory' };
        }
        let active;
        try {
            active = this.records();
        }
        catch {
            return { state: 'unknown', reason: 'storage' };
        }
        for (const held of active) {
            const conflict = overlapping(query, files, held);
            if (conflict)
                return { state: 'conflict', kind: conflict.kind };
        }
        return { state: 'clear' };
    }
    acquire(request) {
        return this.transaction(() => {
            let claim;
            // Recovery supplies a correlation id, never the release handle. Reusing an intent
            // must not allow a stale handle to release a later run.
            const prefix = request.intentId;
            if (prefix !== undefined && (typeof prefix !== 'string' || !/^[a-f0-9-]{36}$/.test(prefix)))
                return pause('identity');
            if (request.trackProcess !== undefined && typeof request.trackProcess !== 'boolean')
                return pause('identity');
            const tracking = request.trackProcess ? { state: 'ready' } : undefined;
            const claimId = (prefix ? `${prefix}.${randomUUID()}` : randomUUID()) + (tracking ? '.v2.tree' : '');
            try {
                claim = { ...normalize(request), hostId: this.hostId, claimId };
            }
            catch {
                return pause('inventory');
            }
            const active = this.records();
            const files = identities(claim.resources);
            for (const held of active) {
                if (held.claim.ownerRunId === claim.ownerRunId)
                    return pause('ownerRun');
                const conflict = overlapping(claim.resources, files, held);
                if (conflict)
                    return { state: 'waiting', reason: 'claim', kind: conflict.kind };
            }
            const record = tracking ? { claim, files, tracking } : { claim, files };
            const body = encode(record);
            const blocked = this.inspect(claim, 'acquire');
            if (blocked)
                return blocked;
            if (!isDeepStrictEqual(normalize(request).resources, claim.resources))
                return pause('inventory');
            const inserted = this.db.prepare('INSERT INTO task_resource_claims VALUES (?,?,?)')
                .run(claim.claimId, body, digest(body));
            const current = this.records();
            if (inserted.changes !== 1 || !current.some(c => isDeepStrictEqual(c, record))
                || !isDeepStrictEqual(current.filter(c => c.claim.claimId !== claim.claimId), active)) {
                throw new Error('claim not recorded');
            }
            return { state: 'acquired', claim };
        });
    }
    /** Single winner before resume. Losing or uncertain callers must never resume or retry. */
    claimStart(handle, identity) {
        return this.updateProcess(handle, 'claimed', identity);
    }
    registerProcess(handle, identity) {
        return this.updateProcess(handle, 'executing', identity);
    }
    /** Records intent only. Never send a signal to a numeric PID. */
    requestStop(handle) {
        return this.updateProcess(handle, 'stopRequested');
    }
    updateProcess(handle, state, supplied) {
        return this.transaction(() => {
            const rows = this.records();
            const row = rows.find(r => isDeepStrictEqual(r.claim, handle));
            const previous = { claimed: 'ready', executing: 'claimed', stopRequested: 'running' };
            if (!row?.tracking || row.tracking.state !== previous[state])
                return pause('identity');
            const identity = row.tracking.state === 'ready' ? structuredClone(supplied) : row.tracking.identity;
            if (!identity || !validProcessIdentity(identity)
                || (state === 'executing' && !isDeepStrictEqual(identity, supplied)))
                return pause('identity');
            const start = process.hrtime.bigint();
            if (state === 'claimed') {
                for (const peer of rows) {
                    if (!peer.tracking || peer.tracking.state === 'ready')
                        continue;
                    const other = peer.tracking.identity;
                    if (other.boundary === identity.boundary || (other.boot === identity.boot && other.pid === identity.pid)) {
                        return pause('identity');
                    }
                }
                const blocked = this.inspect(row.claim, 'acquire');
                if (blocked)
                    return blocked;
            }
            const expected = state === 'claimed' ? 'suspended' : 'executing';
            if (this.observeTracked(row, identity, start) !== expected)
                return pause('ownerRun');
            const next = { claimed: 'claimed', executing: 'running', stopRequested: 'stopping' };
            row.tracking = { state: next[state], identity };
            this.saveTracking(row);
            return { state };
        });
    }
    saveTracking(row) {
        const body = encode(row);
        const updated = this.db.prepare('UPDATE task_resource_claims SET body=?,digest=? WHERE claim_id=?')
            .run(body, digest(body), row.claim.claimId);
        if (updated.changes !== 1)
            throw new Error('registration failed');
        // A concurrent path change must not roll back the negative observation.
        if (row.tracking?.state === 'breached') {
            const stored = this.db.prepare('SELECT body,digest FROM task_resource_claims WHERE claim_id=?').get(row.claim.claimId);
            if (stored?.body !== body || stored.digest !== digest(body))
                throw new Error('breach not recorded');
        }
        else if (!this.records().some(r => isDeepStrictEqual(r, row)))
            throw new Error('registration failed');
    }
    // Called under BEGIN IMMEDIATE. A confirmed breach cannot be undone by a later positive snapshot.
    observeTracked(row, identity, start) {
        if (process.hrtime.bigint() - start >= 500000000n)
            return 'unknown';
        const state = observeProcessTree(this.observe, row.claim.claimId, identity);
        if (state === 'breached') {
            row.tracking = { state: 'breached', identity };
            this.saveTracking(row);
            return 'unknown';
        }
        return process.hrtime.bigint() - start >= 500000000n ? 'unknown' : state;
    }
    verifyTracked(row, start) {
        if (row.tracking?.state !== 'running' && row.tracking?.state !== 'stopping')
            return 'unknown';
        const state = this.observeTracked(row, row.tracking.identity, start);
        return state === 'suspended' ? 'unknown' : state;
    }
    verifyProcess(handle) {
        const result = this.transaction(() => {
            const row = this.records().find(r => isDeepStrictEqual(r.claim, handle));
            return row ? this.verifyTracked(row, process.hrtime.bigint()) : 'unknown';
        });
        return { state: typeof result === 'string' ? result : 'unknown' };
    }
    /** A point-in-time check only. The caller still needs continuous OS enforcement until termination. */
    checkStart(handle) {
        try {
            const held = () => this.records().some(r => isDeepStrictEqual(r.claim, handle)
                && !r.tracking);
            if (!held())
                return pause('identity');
            const blocked = this.inspect(handle, 'acquire');
            if (blocked)
                return blocked;
            return held() ? { state: 'held' } : pause('identity');
        }
        catch {
            return pause('storage');
        }
    }
    release(handle, proof) {
        return this.transaction(() => {
            const rows = this.records();
            const row = rows.find(r => isDeepStrictEqual(r.claim, handle));
            if (!row)
                return pause('identity');
            const claim = row.claim;
            const start = process.hrtime.bigint();
            const blocked = this.inspect(claim, 'release', proof);
            if (blocked)
                return blocked;
            if (row.tracking && (proof === 'neverStarted' || this.verifyTracked(row, start) !== 'releasable')) {
                return pause('ownerRun');
            }
            // A file may have been replaced while the host was checking occupancy.
            this.active();
            const removed = this.db.prepare('DELETE FROM task_resource_claims WHERE claim_id=?').run(claim.claimId);
            const remaining = rows.filter(r => r !== row).map(r => r.claim);
            if (removed.changes !== 1 || !isDeepStrictEqual(this.active(), remaining)) {
                throw new Error('release failed');
            }
            return { state: 'released' };
        });
    }
}

import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { legacyDomainMatches, stableDomainId } from "./physical-domain.js";
const failure = (reason) => new Error(`fixed-owner/${reason}`);
const hash = (text) => createHash('sha256').update(text).digest('hex');
function physicalIdentity(path) {
    const stat = statSync(path, { bigint: true });
    if (!stat.isDirectory() || !stat.ino)
        throw failure('unknown-physical-directory');
    return { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
}
function claimText(claim) {
    const { hostId, platformId, ownerId, authorityPath, operationId } = claim;
    if (![hostId, platformId, ownerId, authorityPath, operationId].every(v => typeof v === 'string' && v.length > 0)
        || !isAbsolute(authorityPath))
        throw failure('invalid-claim');
    return JSON.stringify({ hostId, platformId, ownerId, authorityPath, operationId });
}
function present(path) {
    try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.nlink !== 1)
            throw failure('redirected-record');
        return true;
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return false;
        throw error;
    }
}
/** Immutable domain-wide owner. SQLite's rollback-journal multi-file transaction
 * mirrors the floor inside and outside the history directory, independently of
 * the bridge authority snapshot + witness. All opens derive both names from the
 * same physical directory. Lost, corrupt or partially initialized evidence blocks.
 * A restore of ALL local evidence requires an independent central witness. */
export class FixedOwnerDomain {
    /** Canonical domain id: the stable id for a new claim, or the id a pre-existing
     * record was enrolled under (the platform's signed policy already names it). */
    get domainId() { return this.enrolledDomain ?? this.stableId; }
    root;
    identity;
    stableId;
    marker;
    anchor;
    enrolledDomain;
    observedClaim;
    observedFloor = 0;
    constructor(root) {
        if (!isAbsolute(root))
            throw failure('absolute-root-required');
        this.root = realpathSync.native(root);
        this.identity = physicalIdentity(this.root);
        this.stableId = stableDomainId(this.identity);
        this.marker = join(this.root, '.cetus-fixed-owner.v1');
        const name = basename(this.root);
        if (!name)
            throw failure('volume-root');
        const key = hash(process.platform === 'win32' ? name.toLowerCase() : name);
        this.anchor = join(dirname(this.root), `.cetus-domain-${key}.sqlite`);
    }
    /**
     * Resolve the domain id stored on a record. Older builds hashed `st_dev`,
     * which moves with the mount, so the same directory can carry an id that no
     * longer recomputes after a reboot. Keep that id when the legacy formula over
     * this inode and creation time proves it belongs to this directory; otherwise
     * fail closed.
     */
    canonicalDomain(stored) {
        if (this.enrolledDomain !== undefined) {
            if (stored !== this.enrolledDomain)
                throw failure('invalid-record');
            return stored;
        }
        if (stored !== this.stableId && !legacyDomainMatches(stored, this.identity))
            throw failure('invalid-record');
        this.enrolledDomain = stored;
        return stored;
    }
    exists() {
        if (realpathSync.native(this.root) !== this.root)
            throw failure('directory-changed');
        const now = physicalIdentity(this.root);
        if (now.ino !== this.identity.ino || now.birthtimeNs !== this.identity.birthtimeNs)
            throw failure('directory-changed');
        const marker = present(this.marker), anchor = present(this.anchor);
        if (marker !== anchor || (!marker && this.observedClaim))
            throw failure('missing-record');
        return marker;
    }
    row(db, schema) {
        if (db.prepare(`PRAGMA ${schema}.user_version`).get()?.user_version !== 1)
            throw failure('schema');
        const rows = db.prepare(`SELECT domain,claim,floor FROM ${schema}.owner`).all();
        const row = rows[0];
        if (rows.length !== 1 || typeof row?.domain !== 'string' || typeof row.claim !== 'string'
            || typeof row.floor !== 'number' || !Number.isSafeInteger(row.floor) || row.floor < this.observedFloor)
            throw failure('invalid-record');
        if (this.observedClaim && this.observedClaim !== row.claim)
            throw failure('claim-changed');
        return { domain: row.domain, claim: row.claim, floor: row.floor };
    }
    snapshot() {
        if (!this.exists())
            return undefined;
        const inspect = (path) => {
            const db = new DatabaseSync(path, { readOnly: true });
            try {
                return this.row(db, 'main');
            }
            finally {
                db.close();
            }
        };
        const marker = inspect(this.marker), anchor = inspect(this.anchor);
        if (marker.domain !== anchor.domain || marker.claim !== anchor.claim || marker.floor !== anchor.floor)
            throw failure('record-mismatch');
        this.canonicalDomain(marker.domain);
        const claim = JSON.parse(marker.claim);
        if (claimText(claim) !== marker.claim)
            throw failure('invalid-claim-record');
        this.observedClaim = marker.claim;
        this.observedFloor = marker.floor;
        return { claim, floor: marker.floor };
    }
    read() { return this.snapshot()?.claim; }
    transaction(action) {
        const db = new DatabaseSync(this.marker);
        try {
            // A concurrent read can briefly block COMMIT on either rollback journal.
            db.exec('PRAGMA busy_timeout=500');
            db.prepare('ATTACH DATABASE ? AS witness').run(this.anchor);
            for (const schema of ['main', 'witness']) {
                if (db.prepare(`PRAGMA ${schema}.journal_mode`).get()?.journal_mode !== 'delete')
                    throw failure('unsupported-journal-mode');
                db.exec(`PRAGMA ${schema}.synchronous=FULL`);
            }
            db.exec('BEGIN IMMEDIATE');
            action(db);
            db.exec('COMMIT');
        }
        finally {
            db.close();
        }
    }
    claim(expected) {
        const text = claimText(expected);
        if (this.exists()) {
            this.assert(expected);
            return;
        }
        // O_EXCL reserves the physical domain before either database is initialized.
        // An interrupted setup deliberately leaves the reservation for explicit repair.
        for (const path of [this.marker, this.anchor])
            closeSync(openSync(path, 'wx', 0o600));
        this.transaction(db => {
            for (const schema of ['main', 'witness']) {
                db.exec(`CREATE TABLE ${schema}.owner(id INTEGER PRIMARY KEY CHECK(id=1), domain TEXT NOT NULL, claim TEXT NOT NULL, floor INTEGER NOT NULL CHECK(floor>=0)) STRICT; PRAGMA ${schema}.user_version=1`);
                db.prepare(`INSERT INTO ${schema}.owner VALUES(1,?,?,0)`).run(this.domainId, text);
            }
        });
        this.assert(expected);
    }
    assert(expected) { this.floor(expected); }
    floor(expected) {
        const state = this.snapshot();
        if (!state || claimText(expected) !== claimText(state.claim))
            throw failure('claim-mismatch');
        return state.floor;
    }
    advance(expected, previous, next) {
        if (!Number.isSafeInteger(previous) || previous < 0 || !Number.isSafeInteger(next) || next <= previous)
            throw failure('invalid-generation');
        if (this.floor(expected) !== previous)
            throw failure('generation-conflict');
        const text = claimText(expected);
        this.transaction(db => {
            for (const schema of ['main', 'witness']) {
                const row = this.row(db, schema);
                if (row.floor !== previous || row.claim !== text)
                    throw failure('generation-conflict');
                db.prepare(`UPDATE ${schema}.owner SET floor=? WHERE id=1`).run(next);
            }
        });
        this.observedFloor = next;
    }
}

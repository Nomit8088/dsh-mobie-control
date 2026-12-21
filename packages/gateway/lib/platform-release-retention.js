import { requireRelease } from "./platform-release-contract.js";
const REFERENCES = `SELECT a.sha256 FROM platform_release_artifacts a JOIN platform_releases r USING(release_id)
  WHERE a.kind IN ('apk','manifest') AND (
    r.status='draft'
    OR EXISTS (SELECT 1 FROM platform_release_operations o WHERE o.phase IN ('prepared','materialized','activated','unknown')
      AND (o.release_id=r.release_id OR o.target_release_id=r.release_id)))`;
export function apkHistoryLimit(value = process.env.CETUS_APK_HISTORY_LIMIT ?? 2) {
    requireRelease(/^(0|[1-9]\d{0,3})$/.test(String(value)) && Number(value) <= 1000, 'release/invalid-apk-history-limit');
    return Number(value);
}
export class ReleaseRetention {
    store;
    files;
    limit;
    active = new Set();
    closed = false;
    constructor(store, files, limit) {
        this.store = store;
        this.files = files;
        this.limit = limit;
        store.db.exec('CREATE TABLE IF NOT EXISTS platform_release_apk_archives (sha256 TEXT PRIMARY KEY) STRICT');
    }
    close() { this.closed = true; }
    async protect(releaseId, artifacts, work) {
        const lease = { releaseId, digests: new Set(artifacts.map(a => a.sha256)) };
        this.active.add(lease);
        try {
            return await work(sha => lease.digests.add(sha));
        }
        finally {
            this.active.delete(lease);
            this.cleanup(lease.digests);
            if (lease.retryArchive)
                this.archive();
        }
    }
    checkDiscard(id) {
        requireRelease(![...this.active].some(item => item.releaseId === id)
            && !this.store.db.prepare(`SELECT 1 FROM platform_release_operations WHERE phase IN ('prepared','materialized','activated','unknown')
        AND (release_id=? OR target_release_id=?)`).get(id, id), 'release/draft-immutable', 409);
    }
    archived(sha) {
        return !!this.store.db.prepare('SELECT 1 FROM platform_release_apk_archives WHERE sha256=?').get(sha)
            && !this.files.objectExists(sha);
    }
    safe() {
        if (this.closed || this.store.db.isTransaction)
            return false;
        const feed = this.store.db.prepare("SELECT digest, frozen FROM platform_release_feeds WHERE product='app'").get();
        if (!feed || feed.frozen || this.store.db.prepare("SELECT 1 FROM platform_release_operations WHERE product='app' AND phase='unknown'").get())
            return false;
        const actual = this.files.actual('app');
        const pending = this.store.db.prepare(`SELECT phase, target_feed_digest FROM platform_release_operations
      WHERE product='app' AND phase IN ('prepared','materialized','activated')`).get();
        return (actual === feed.digest && pending?.phase !== 'activated') || actual === pending?.target_feed_digest;
    }
    // Only the constructor, under the owner lock, may enumerate temporary files.
    startup() {
        try {
            if (!this.safe())
                return;
            const keep = new Set(this.store.db.prepare(REFERENCES).all().map(row => String(row.sha256)));
            // Never repair a missing live object from an untrusted duplicate.
            for (const row of this.store.db.prepare(`SELECT a.sha256 FROM platform_release_artifacts a JOIN platform_release_feeds f
        ON a.release_id=f.live_release_id WHERE f.product='app'`).all())
                if (!this.files.objectExists(String(row.sha256)))
                    return;
            // A legacy store may still depend on a staged copy of a historical proof.
            for (const row of this.store.db.prepare(`SELECT a.sha256, a.size_bytes AS sizeBytes FROM platform_release_artifacts a
        JOIN platform_releases r USING(release_id) WHERE r.published_at IS NOT NULL AND a.kind='manifest'`).all()) {
                try {
                    this.files.materialize(row);
                }
                catch {
                    keep.add(row.sha256);
                }
            }
            this.files.pruneStaging(keep);
        }
        catch { /* Retry on next exclusive open. */ }
    }
    cleanup(digests) {
        try {
            if (!this.safe())
                return;
            const referenced = this.store.db.prepare(`${REFERENCES} AND a.sha256=?`);
            for (const sha of digests) {
                if (![...this.active].some(item => item.digests.has(sha)) && !referenced.get(sha))
                    this.files.removeStaged(sha);
            }
        }
        catch { /* A failed unlink must not change the outcome of a committed write. */ }
    }
    settled(releaseId, target) {
        try {
            const rows = this.store.db.prepare('SELECT sha256 FROM platform_release_artifacts WHERE release_id IN (?,?)').all(releaseId, target);
            this.cleanup(rows.map(row => String(row.sha256)));
            this.archive();
        }
        catch { /* Never report an already reconciled operation as unknown because of GC. */ }
    }
    archive() {
        try {
            if (!this.safe())
                return;
            const db = this.store.db;
            const candidates = db.prepare(`WITH history AS (
        SELECT r.release_id FROM platform_releases r WHERE r.product='app' AND r.published_at IS NOT NULL
          AND r.status IN ('published','withdrawn') AND r.release_id IS NOT (SELECT live_release_id FROM platform_release_feeds WHERE product='app')
        ORDER BY r.published_at DESC, r.version_code DESC, r.release_id LIMIT -1 OFFSET ?
      ), disposable AS (
        SELECT release_id FROM history UNION ALL
        SELECT release_id FROM platform_releases WHERE product='app' AND status='discarded' AND published_at IS NULL
          AND release_id IS NOT (SELECT live_release_id FROM platform_release_feeds WHERE product='app')
      ) SELECT DISTINCT a.sha256, a.size_bytes AS sizeBytes FROM platform_release_artifacts a JOIN disposable USING(release_id)
        WHERE a.kind='apk' AND a.sha256 NOT IN (${REFERENCES})
        AND NOT EXISTS (SELECT 1 FROM platform_release_artifacts other WHERE other.sha256=a.sha256
          AND (other.kind='manifest' OR (other.kind='apk' AND other.release_id NOT IN (SELECT release_id FROM disposable))))`).all(this.limit);
            for (const blob of candidates) {
                const lease = [...this.active].find(item => item.digests.has(blob.sha256));
                if (lease) {
                    lease.retryArchive = true;
                    continue;
                }
                try {
                    if (!this.files.objectExists(blob.sha256))
                        continue;
                    // One auto-committed statement under the root lock. GC must not advance the authority witness.
                    this.files.archiveApk(blob, () => {
                        db.prepare(`INSERT OR IGNORE INTO platform_release_apk_archives SELECT a.sha256 FROM platform_release_artifacts a
              JOIN platform_releases r USING(release_id) WHERE a.kind='apk' AND a.sha256=? AND r.published_at IS NOT NULL`).run(blob.sha256);
                    });
                }
                catch { /* Never label a missing or damaged object as a successful archive. */ }
            }
        }
        catch { /* Recovery or the next settlement retries retention independently. */ }
    }
}

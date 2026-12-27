import { isNasDisplayName, isNasResourceId, NAS_LIMITS, platformEpochsEqual } from '@dsh-mobile/protocol';
import { platformId, requirePlatform } from "./platform-common.js";
import { accountCheck, hostIdCheck } from "./platform-http-wire.js";
export const NAS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_nas_resources (
    resource_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_nas_paths (
    resource_id TEXT NOT NULL REFERENCES platform_nas_resources(resource_id),
    host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),
    readable INTEGER CHECK (readable IN (0, 1)),
    reported_at INTEGER,
    PRIMARY KEY (resource_id, host_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_nas_grants (
    resource_id TEXT NOT NULL REFERENCES platform_nas_resources(resource_id),
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    PRIMARY KEY (resource_id, account_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS platform_nas_paths_host ON platform_nas_paths(host_id, resource_id);
  CREATE INDEX IF NOT EXISTS platform_nas_grants_account ON platform_nas_grants(account_id, resource_id);
`;
export const reportLifetimeMs = 90_000;
export class PlatformNas {
    store;
    control;
    constructor(store, control) {
        this.store = store;
        this.control = control;
    }
    admin(actor) {
        const row = this.store.db.prepare('SELECT role,status FROM platform_users WHERE account_id=?').get(actor);
        requirePlatform(row?.role === 'admin' && row.status === 'active', 'permission/denied');
    }
    create(actor, resourceId, displayName) {
        requirePlatform(isNasResourceId(resourceId) && isNasDisplayName(displayName));
        this.store.transaction(now => {
            this.admin(actor);
            const result = this.store.db.prepare('INSERT OR IGNORE INTO platform_nas_resources VALUES (?,?)').run(resourceId, displayName);
            if (result.changes)
                this.store.audit(now, 'nas.create', actor, resourceId);
            else
                requirePlatform(this.store.db.prepare('SELECT display_name FROM platform_nas_resources WHERE resource_id=?').get(resourceId)?.display_name === displayName, 'operation/conflict');
        });
    }
    // Only configuration writes advance this cursor. A Bridge heartbeat must not invalidate a preview.
    checkRevision(resourceId, expectedRevision) {
        const db = this.store.db;
        requirePlatform(db.prepare('SELECT 1 FROM platform_nas_resources WHERE resource_id=?').get(resourceId), 'resource/not-found');
        const current = db.prepare("SELECT max(id) AS revision FROM platform_audit WHERE subject=? AND event GLOB 'nas.*'").get(resourceId);
        requirePlatform((current?.revision ?? 0) === expectedRevision, 'revision/conflict');
    }
    setPath(actor, resourceId, hostId, enabled, expectedRevision) {
        requirePlatform(isNasResourceId(resourceId) && hostIdCheck(hostId));
        this.store.transaction(now => {
            this.admin(actor);
            const db = this.store.db;
            this.checkRevision(resourceId, expectedRevision);
            if (enabled) {
                requirePlatform(this.control.hostShareKey(hostId), 'permission/denied');
                const count = db.prepare('SELECT count(*) AS entries FROM platform_nas_paths WHERE host_id=?').get(hostId)?.entries;
                requirePlatform(Number(count) < NAS_LIMITS.resources || db.prepare('SELECT 1 FROM platform_nas_paths WHERE resource_id=? AND host_id=?').get(resourceId, hostId), 'request/invalid');
            }
            const sql = enabled ? 'INSERT OR IGNORE INTO platform_nas_paths(resource_id,host_id) VALUES (?,?)'
                : 'DELETE FROM platform_nas_paths WHERE resource_id=? AND host_id=?';
            if (db.prepare(sql).run(resourceId, hostId).changes)
                this.store.audit(now, enabled ? 'nas.path.enable' : 'nas.path.remove', actor, resourceId, hostId);
        });
    }
    setGrant(actor, resourceId, accountId, granted, expectedRevision) {
        requirePlatform(isNasResourceId(resourceId) && accountCheck(accountId));
        this.store.transaction(now => {
            this.admin(actor);
            const db = this.store.db;
            this.checkRevision(resourceId, expectedRevision);
            if (granted)
                requirePlatform(db.prepare('SELECT status FROM platform_users WHERE account_id=?').get(accountId)?.status === 'active', 'permission/denied');
            const sql = granted ? 'INSERT OR IGNORE INTO platform_nas_grants VALUES (?,?)' : 'DELETE FROM platform_nas_grants WHERE resource_id=? AND account_id=?';
            if (db.prepare(sql).run(resourceId, accountId).changes)
                this.store.audit(now, granted ? 'nas.grant' : 'nas.revoke', actor, resourceId, accountId);
        });
    }
    report(hostId, report, now) {
        // The enclosing proof transaction pins the signed reporting host and its approved key.
        const db = this.store.db;
        const reports = new Map(report.resources.map(resource => [resource.resourceId, resource.readable]));
        const paths = db.prepare('SELECT resource_id FROM platform_nas_paths WHERE host_id=?').all(hostId);
        const update = db.prepare('UPDATE platform_nas_paths SET readable=?,reported_at=? WHERE host_id=? AND resource_id=?');
        for (const path of paths)
            update.run(reports.get(String(path.resource_id)) ? 1 : 0, now, hostId, path.resource_id);
        return { reported: true };
    }
    authorize(hostId, lease, resourceId, now) {
        requirePlatform(lease.hostId === hostId && lease.expiresAt > now, 'auth/invalid');
        const current = this.control.resourceEligibility(lease, now);
        requirePlatform(current.deviceId === lease.deviceId && current.deviceKeyFingerprint === lease.deviceKeyFingerprint
            && current.loginAbsoluteExpiresAt === lease.loginAbsoluteExpiresAt && current.policyRevision >= lease.policyRevision
            && platformEpochsEqual(current.authEpoch, lease.authEpoch), 'permission/denied');
        const rows = this.store.db.prepare(`SELECT r.resource_id,r.display_name FROM platform_nas_resources r
      JOIN platform_nas_paths p ON p.resource_id=r.resource_id AND p.host_id=? AND p.readable=1 AND p.reported_at>?
      JOIN platform_nas_grants g ON g.resource_id=r.resource_id AND g.account_id=?
      WHERE (? IS NULL OR r.resource_id=?) ORDER BY r.display_name,r.resource_id LIMIT ?`)
            .all(hostId, now - reportLifetimeMs, lease.accountId, resourceId, resourceId, NAS_LIMITS.resources);
        if (resourceId !== null)
            requirePlatform(rows.length === 1, 'permission/denied');
        return { resources: rows.map(row => ({ resourceId: row.resource_id, displayName: row.display_name })) };
    }
    console(actor, now) {
        this.admin(actor);
        const db = this.store.db;
        const resources = new Map(db.prepare('SELECT resource_id,display_name FROM platform_nas_resources ORDER BY display_name,resource_id')
            .all().map(row => [row.resource_id, { resourceId: row.resource_id, displayName: row.display_name, revision: 0, paths: [], accounts: [] }]));
        if (!resources.size)
            return [];
        for (const row of db.prepare("SELECT subject,max(id) AS revision FROM platform_audit WHERE event GLOB 'nas.*' GROUP BY subject").all()) {
            const resource = resources.get(String(row.subject));
            if (resource)
                resource.revision = Number(row.revision);
        }
        const paths = db.prepare('SELECT resource_id,host_id,readable,reported_at FROM platform_nas_paths ORDER BY host_id').all();
        for (const path of paths)
            resources.get(path.resource_id)?.paths.push({ hostId: path.host_id, reportedAt: path.reported_at,
                state: path.reported_at === null ? 'waiting' : now - path.reported_at >= reportLifetimeMs ? 'stale' : path.readable ? 'ready' : 'unavailable' });
        for (const grant of db.prepare('SELECT resource_id,account_id FROM platform_nas_grants ORDER BY account_id').all()) {
            resources.get(String(grant.resource_id))?.accounts.push(String(grant.account_id));
        }
        return [...resources.values()];
    }
}
export const newNasId = () => platformId('nas_');

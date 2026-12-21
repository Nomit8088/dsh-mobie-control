import { statfsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseControlOperation, parseHostPolicySnapshot, parseLoginRevocation, parsePlatformInstance, parsePlatformSigned, platformInteger, platformSigningBytes, } from '@dsh-mobile/protocol';
import { controlAckResultDigest, verifyAckShape } from "./platform-control-helpers.js";
import { verifyEd25519 } from "./platform-signing.js";
import { canonicalPath, withControlMaintenance } from "./platform-store.js";
const tables = ['platform_control_outbox', 'platform_control_policies', 'platform_signed_delivery'];
const day = 86_400_000;
const batch = 128;
export function retention(keep = process.env.CETUS_CONTROL_KEEP_ACKS ?? '50', days = process.env.CETUS_CONTROL_KEEP_DAYS ?? '30') {
    if (![keep, days].every(v => /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v) * day))) {
        throw new Error('control retention requires positive integers');
    }
    return { keep: Number(keep), days: Number(days) };
}
/** Held for the listener lifetime. SQLite releases the lock even on an unclean exit. */
export function platformServiceLock(path) {
    const lock = new DatabaseSync(`${canonicalPath(path)}.service.sqlite`);
    try {
        lock.exec('BEGIN IMMEDIATE');
        return lock;
    }
    catch (cause) {
        lock.close();
        throw new Error('stop the platform service before offline maintenance', { cause });
    }
}
function json(text) {
    try {
        return JSON.parse(String(text));
    }
    catch {
        return null;
    }
}
function terminal(row) {
    const delivery = json(row.body);
    if (!delivery || delivery.cursor !== row.cursor || delivery.desiredRevision !== row.revision
        || delivery.operationId !== row.operation_id || !platformInteger(delivery.baseAppliedRevision))
        return false;
    if (delivery.snapshot !== null) {
        const snapshot = parseHostPolicySnapshot(delivery.snapshot);
        if (!snapshot || snapshot.hostId !== row.host_id || snapshot.policyRevision !== row.revision)
            return false;
    }
    if (delivery.kind === 'operation') {
        if (parseControlOperation(delivery.operation)?.operationId !== row.operation_id)
            return false;
    }
    else if (delivery.kind === 'login-revocation') {
        const revocation = parseLoginRevocation(delivery.revocation);
        if (!revocation || revocation.hostId !== row.host_id || revocation.operationId !== row.operation_id)
            return false;
    }
    else if (delivery.kind !== 'policy' || !delivery.snapshot)
        return false;
    try {
        const ack = json(row.ack);
        verifyAckShape(ack);
        const { resultDigest, ...result } = ack;
        return ack.status !== 'unknown' && (ack.status !== 'applied' || ack.resultRevision === row.revision)
            && resultDigest === controlAckResultDigest(String(row.host_id), delivery, result);
    }
    catch {
        return false;
    }
}
function prune(db, now, issuer, policy, execute, position) {
    const cutoff = now - policy.days * day;
    const hosts = new Map();
    const latest = db.prepare(`SELECT operation_id FROM platform_control_outbox WHERE host_id=? AND ack IS NOT NULL
    ORDER BY ack_at DESC,cursor DESC LIMIT ?`);
    const cursors = db.prepare(`SELECT operation_id FROM platform_control_outbox WHERE host_id=? AND ack IS NOT NULL
    ORDER BY cursor DESC LIMIT ?`);
    for (const row of db.prepare('SELECT host_id,entity,consumed_cursor FROM platform_control_hosts').iterate()) {
        const host = parsePlatformInstance(json(row.entity));
        if (!host || host.hostId !== row.host_id || !platformInteger(row.consumed_cursor))
            continue;
        const recent = [latest, cursors].flatMap(q => q.all(host.hostId, policy.keep).map(r => String(r.operation_id)));
        hosts.set(host.hostId, { applied: host.appliedRevision, consumed: Number(row.consumed_cursor), protected: new Set(recent) });
    }
    for (const row of db.prepare('SELECT host_id,body FROM platform_control_revocations').iterate()) {
        const revocation = parseLoginRevocation(json(row.body));
        if (!revocation || revocation.hostId !== row.host_id)
            hosts.delete(String(row.host_id));
        else
            hosts.get(revocation.hostId)?.protected.add(revocation.operationId);
    }
    // The dry run uses the same plan as execution, including remaining references to shared revisions.
    const ids = { outbox: new Set(), policies: new Set(), signed: new Set() };
    function* scan(key, table) {
        let count = 0;
        for (const row of db.prepare(`SELECT rowid,* FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT ?`)
            .iterate(position?.[key] ?? 0, position ? batch : -1)) {
            if (position)
                position[key] = Number(row.rowid);
            count++;
            yield row;
        }
        if (position && count < batch)
            position[key] = 0;
    }
    const retained = new Set();
    for (const row of scan('outbox', tables[0])) {
        const host = hosts.get(String(row.host_id));
        if (host && row.ack !== null && platformInteger(row.ack_at) && Number(row.ack_at) < cutoff
            && platformInteger(row.queued_at) && Number(row.queued_at) <= Number(row.ack_at)
            && platformInteger(row.cursor) && Number(row.cursor) > 0 && Number(row.cursor) <= host.consumed
            && platformInteger(row.revision) && Number(row.revision) > 0 && Number(row.revision) < host.applied
            && !host.protected.has(String(row.operation_id)) && terminal(row))
            ids.outbox.add(Number(row.rowid));
        else
            retained.add(`${row.host_id}:${row.revision}`);
    }
    const references = db.prepare('SELECT rowid FROM platform_control_outbox WHERE host_id=? AND revision=?');
    const referenced = (host, revision) => position
        ? references.all(host, revision).some(row => !ids.outbox.has(Number(row.rowid))) : retained.has(`${host}:${revision}`);
    for (const row of scan('policies', tables[1])) {
        const host = hosts.get(String(row.host_id));
        if (!host || Number(row.revision) >= host.applied || referenced(String(row.host_id), Number(row.revision)))
            continue;
        const snapshot = parseHostPolicySnapshot(json(row.body));
        if (snapshot && snapshot.hostId === row.host_id && snapshot.policyRevision === row.revision)
            ids.policies.add(Number(row.rowid));
    }
    const policyRow = db.prepare('SELECT rowid FROM platform_control_policies WHERE host_id=? AND revision=?');
    const key = db.prepare("SELECT public_key FROM trust_keys WHERE domain='dsh' AND kid=?");
    for (const row of scan('signed', tables[2])) {
        if (row.purpose !== 'host-policy')
            continue;
        const signed = parsePlatformSigned(json(row.envelope));
        if (signed?.purpose !== 'host-policy' || signed.issuer !== issuer || signed.audience.kind !== 'host')
            continue;
        const { hostId, policyRevision, expiresAt } = signed.payload;
        if (signed.audience.hostId !== hostId || row.object_id !== `${hostId}:${policyRevision}` || expiresAt > now
            || policyRevision >= (hosts.get(hostId)?.applied ?? 0) || referenced(hostId, policyRevision))
            continue;
        const snapshot = policyRow.get(hostId, policyRevision);
        if (snapshot && !ids.policies.has(Number(snapshot.rowid)))
            continue;
        const pub = key.get(signed.kid)?.public_key;
        if (typeof pub === 'string' && verifyEd25519(Buffer.from(pub, 'base64url'), platformSigningBytes(signed), Buffer.from(signed.signature, 'base64url')))
            ids.signed.add(Number(row.rowid));
    }
    const groups = [ids.outbox, ids.policies, ids.signed];
    return Object.fromEntries(tables.map((table, i) => {
        const rows = groups[i];
        if (execute) {
            const remove = db.prepare(`DELETE FROM ${table} WHERE rowid=?`);
            for (const id of rows)
                if (remove.run(id).changes !== 1)
                    throw new Error('control history changed during maintenance');
        }
        return [table, rows.size];
    }));
}
function report(db, path) {
    const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    const foreignKeyErrors = db.prepare('PRAGMA foreign_key_check').all().length;
    if (integrity !== 'ok' || foreignKeyErrors)
        throw new Error('platform integrity or foreign key check failed');
    const rows = Object.fromEntries([...tables, 'platform_audit'].map(table => [table, Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n)]));
    return { rows, pages: Number(db.prepare('PRAGMA page_count').get()?.page_count),
        freePages: Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count), bytes: statSync(path).size, integrity, foreignKeyErrors };
}
export function maintainControl(options, mode) {
    const policy = mode.policy ? retention(String(mode.policy.keep), String(mode.policy.days)) : retention();
    if (mode.vacuum && !(mode.execute && mode.offline))
        throw new Error('VACUUM requires --execute --offline');
    const lock = mode.vacuum ? platformServiceLock(options.dbPath) : null;
    try {
        let after;
        const result = withControlMaintenance(options, mode.execute, (db, now, issuer) => {
            const before = report(db, options.dbPath);
            if (mode.vacuum) {
                const disk = statfsSync(options.dbPath);
                if (disk.bavail * disk.bsize < 2 * before.bytes)
                    throw new Error('VACUUM needs twice the database size free');
            }
            const removed = prune(db, now, issuer, policy, mode.execute);
            if (mode.execute)
                report(db, options.dbPath);
            return { target: 'control', dryRun: !mode.execute, vacuum: !!mode.vacuum, policy, before, removed };
        }, db => {
            if (mode.vacuum) {
                try {
                    db.exec('VACUUM');
                }
                catch (cause) {
                    throw new Error('history pruning committed but VACUUM failed', { cause });
                }
            }
            after = report(db, options.dbPath);
        });
        return { ...result, after: after ?? result.before };
    }
    finally {
        lock?.close();
    }
}
export function scheduleControlMaintenance(options) {
    const policy = retention();
    let position = { outbox: 0, policies: 0, signed: 0 };
    return setInterval(() => {
        const next = { ...position };
        try {
            withControlMaintenance(options, true, (db, now, issuer) => {
                prune(db, now, issuer, policy, true, next);
                if (db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum === 2)
                    db.exec('PRAGMA incremental_vacuum(128)');
            });
            position = next;
        }
        catch {
            console.warn('Control history maintenance failed, retrying next interval');
        }
    }, 10 * 60_000).unref();
}

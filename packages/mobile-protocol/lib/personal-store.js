// Node-only. The caller owns the private directory, target signing key and TLS material.
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { positiveInt } from "./bot-fields.js";
import { platformExact } from "./platform.js";
import { platformParseData } from "./platform-data.js";
import { isPersonalId, isPersonalKey, isPersonalKind, isPersonalName, isPersonalResourceId, parsePersonalScope, personalAllows, personalHash } from "./personal-access.js";
import { isPersonalOperationId, parsePersonalOperation, parsePersonalRpc, PERSONAL_METHODS } from "./personal-rpc.js";
function fail(code) {
    throw Object.assign(new Error(code), { code });
}
function check(condition, code = 'storage/unavailable') {
    if (!condition)
        fail(code);
}
const witnessText = (v) => typeof v === 'string' && v.trim().length > 0
    && Buffer.byteLength(v) <= 256 * 1024 && !/[\p{Cc}\p{Cs}]/u.test(v);
const bindingFields = (kind) => ({ bindingId: isPersonalId, deviceKey: isPersonalKey,
    deviceName: isPersonalName, scope: (s) => !!parsePersonalScope(s, kind), witness: witnessText });
const uncertainOrNegative = (status) => status === 'unknown' || status === 'failed'
    || status === 'cancelled' || status === 'incomplete';
/** RC1 prompt can prove enqueue only. A session is usable only with its own local creation evidence. */
function validReceipt(operation, resultWitness) {
    return !!parsePersonalOperation(operation) && (operation.status === 'completed' && operation.method === 'session/create'
        ? witnessText(resultWitness) : resultWitness === undefined);
}
function fileIdentity(path, directory = false) {
    const stat = lstatSync(path, { bigint: true });
    check(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n);
    // Windows can report a directory junction as an ordinary directory. Also check the resolved path.
    if (process.platform === 'win32')
        check(realpathSync.native(path) === resolve(path));
    if (process.platform !== 'win32')
        check((stat.mode & 63n) === 0n && stat.uid === BigInt(process.geteuid()));
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}
const schema = `(binding TEXT NOT NULL, operation TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY(binding,operation)) STRICT, WITHOUT ROWID`;
function verifySchema(db, name) {
    check(db.prepare(`PRAGMA ${name}.integrity_check(1)`).get()?.integrity_check === 'ok');
    const objects = db.prepare(`SELECT sql FROM ${name}.sqlite_schema WHERE sql IS NOT NULL`).all();
    check(objects.length === 1 && objects[0].sql === `CREATE TABLE records ${schema}`);
}
function ownerIdentity(identity) {
    const target = platformParseData(identity, v => platformExact(v, {
        kind: isPersonalKind, targetId: isPersonalId, signKey: isPersonalKey, pin: isPersonalKey,
    }));
    check(target);
    return { kind: target.kind, owner: personalHash({ v: 1, target }) };
}
const checksum = (owner, binding, operation, value) => createHash('sha256').update(JSON.stringify([owner, binding, operation, value])).digest('base64url');
/** One process holds both files exclusively. Rollback journals and their super-journal live beside the databases. */
export class PersonalStore {
    db;
    kind;
    owner;
    files;
    identities;
    bindings = new Map();
    revoked = new Set();
    operations = new Map();
    blocked = false;
    closed = false;
    lastTime = 0;
    expiredThrough = 0;
    /** A handoff must never recover an operation, create a database or change authority. Hold both read locks through confirmation. */
    static inspectReleased(dir, identity, confirm) {
        const opened = [];
        try {
            const { owner } = ownerIdentity(identity);
            const root = resolve(dir), names = [root, join(root, 'personal.sqlite'), join(root, 'personal-checkpoint.sqlite')];
            const snapshot = () => names.map((path, i) => {
                if (i)
                    for (const suffix of ['-journal', '-wal', '-shm'])
                        check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
                return fileIdentity(path, i === 0);
            }).join('/');
            const original = snapshot();
            const [db, proof] = names.slice(1).map(path => {
                const conn = new DatabaseSync(path, { readOnly: true, timeout: 0 });
                opened.push(conn);
                conn.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
                check(conn.prepare('PRAGMA journal_mode').get()?.journal_mode === 'delete');
                verifySchema(conn, 'main');
                return conn;
            });
            const count = (conn) => conn.prepare('SELECT COUNT(*) AS n FROM records').get()?.n;
            check(count(db) === count(proof));
            const witness = proof.prepare('SELECT value FROM records WHERE binding=? AND operation=?');
            const stamp = createHash('sha256');
            let owned = false;
            for (const { binding, operation, value } of db.prepare('SELECT * FROM records ORDER BY binding,operation').iterate()) {
                check(typeof binding === 'string' && typeof operation === 'string' && typeof value === 'string');
                const digest = checksum(owner, binding, operation, value);
                check(witness.get(binding, operation)?.value === digest);
                const row = JSON.parse(value);
                if (!binding && !operation) {
                    check(row === owner);
                    owned = true;
                }
                else if (!binding && operation === 'expiredThrough')
                    check(positiveInt(row));
                else
                    check(isPersonalId(binding) && !operation && platformExact(row, { revokedAt: positiveInt, grantRev: positiveInt }));
                stamp.update(digest);
            }
            check(owned && snapshot() === original);
            const result = confirm(stamp.digest('hex'));
            check(typeof result === 'string' && snapshot() === original);
            return result;
        }
        catch {
            return fail('storage/unavailable');
        }
        finally {
            for (const db of opened)
                db.close();
        }
    }
    constructor(dir, identity, create = false) {
        let db;
        try {
            check(typeof create === 'boolean');
            const { kind, owner } = ownerIdentity(identity);
            this.kind = kind;
            this.owner = owner;
            const root = resolve(dir);
            fileIdentity(root, true);
            this.files = [root, join(root, 'personal.sqlite'), join(root, 'personal-checkpoint.sqlite')];
            const [, data, checkpoint] = this.files;
            for (const file of [data, checkpoint]) {
                if (create)
                    check(!lstatSync(file, { throwIfNoEntry: false }));
                for (const suffix of ['-journal', '-wal', '-shm']) {
                    if (!lstatSync(file + suffix, { throwIfNoEntry: false }))
                        continue;
                    check(!create && suffix === '-journal');
                    fileIdentity(file + suffix);
                }
            }
            // Only initial enrollment reserves new files. Interrupted enrollment requires owner recovery.
            if (create)
                for (const file of [data, checkpoint])
                    closeSync(openSync(file, 'wx', 0o600));
            this.identities = this.files.map((path, i) => fileIdentity(path, i === 0));
            this.db = db = new DatabaseSync(data, { timeout: 0 });
            db.exec('PRAGMA trusted_schema=OFF; PRAGMA locking_mode=EXCLUSIVE; PRAGMA fullfsync=ON');
            db.prepare('ATTACH DATABASE ? AS proof').run(checkpoint);
            for (const name of ['main', 'proof']) {
                check(db.prepare(`PRAGMA ${name}.journal_mode`).get()?.journal_mode === 'delete');
                db.exec(`PRAGMA ${name}.synchronous=EXTRA; PRAGMA ${name}.secure_delete=ON`);
            }
            db.exec('BEGIN EXCLUSIVE');
            if (create) {
                db.exec(`CREATE TABLE main.records ${schema}; CREATE TABLE proof.records ${schema}`);
                this.put('', '', this.owner);
            }
            this.restore();
            db.exec('COMMIT');
            this.assertOpen();
        }
        catch (error) {
            try {
                db?.close();
            }
            catch { /* No usable authority. */ }
            fail(error?.errcode === 5 ? 'operation/conflict' : 'storage/unavailable');
        }
    }
    assertOpen() {
        check(!this.blocked && !this.closed);
        try {
            this.files.forEach((path, i) => check(fileIdentity(path, i === 0) === this.identities[i]));
        }
        catch {
            this.blocked = true;
            fail('storage/unavailable');
        }
    }
    now() {
        const now = Date.now();
        check(positiveInt(now) && now >= this.lastTime, 'auth/expired');
        this.lastTime = now;
        return now;
    }
    active({ scope: { validUntil } }) {
        if (validUntil !== undefined && validUntil <= this.expiredThrough)
            return false;
        const now = this.now();
        if (validUntil === undefined || now < validUntil)
            return true;
        // Do not revive an observed expiry when the target restarts with an earlier wall clock.
        this.commit(() => this.put('', 'expiredThrough', validUntil));
        this.expiredThrough = validUntil;
        return false;
    }
    put(binding, operation, record) {
        const value = JSON.stringify(record);
        this.db.prepare('INSERT OR REPLACE INTO main.records VALUES(?,?,?)').run(binding, operation, value);
        this.db.prepare('INSERT OR REPLACE INTO proof.records VALUES(?,?,?)').run(binding, operation, checksum(this.owner, binding, operation, value));
    }
    commit(action, changingGrant = false) {
        this.assertOpen();
        try {
            // A failed grant change must stay frozen across restart, even if SQLite rolls back the change itself.
            if (changingGrant)
                check(this.db.prepare("UPDATE proof.records SET value='blocked' WHERE binding='' AND operation=''").run().changes === 1);
            this.db.exec('BEGIN EXCLUSIVE');
            action();
            if (changingGrant)
                this.put('', '', this.owner);
            this.db.exec('COMMIT');
            this.assertOpen();
        }
        catch {
            this.blocked = true;
            fail('storage/unavailable');
        }
    }
    hostRequestId(bindingId, operationId) {
        return createHash('sha256').update(JSON.stringify(['personal/request/v1', this.owner, bindingId, operationId]))
            .digest('hex').slice(0, 32);
    }
    restore() {
        verifySchema(this.db, 'main');
        verifySchema(this.db, 'proof');
        check(this.db.prepare('SELECT (SELECT COUNT(*) FROM main.records) = (SELECT COUNT(*) FROM proof.records) AS same').get()?.same === 1);
        let owned = false;
        const recovered = [];
        const keys = new Set();
        const rows = this.db.prepare(`SELECT m.binding, m.operation, m.value, p.value AS checksum FROM main.records m
      LEFT JOIN proof.records p USING(binding,operation) ORDER BY m.binding,m.operation`);
        for (const { binding, operation, value, checksum: proof } of rows.iterate()) {
            check(typeof binding === 'string' && typeof operation === 'string' && typeof value === 'string'
                && proof === checksum(this.owner, binding, operation, value));
            const data = JSON.parse(value);
            if (binding === '' && operation === 'expiredThrough') {
                check(positiveInt(data));
                this.expiredThrough = data;
                this.lastTime = Math.max(this.lastTime, data);
            }
            else if (binding === '') {
                check(operation === '' && data === this.owner);
                owned = true;
            }
            else if (operation === '') {
                check(isPersonalId(binding));
                if (platformExact(data, { revokedAt: positiveInt, grantRev: positiveInt })) {
                    this.revoked.add(binding);
                    this.lastTime = Math.max(this.lastTime, data.revokedAt);
                }
                else {
                    check(platformExact(data, { ...bindingFields(this.kind), grantRev: positiveInt, createdAt: positiveInt })
                        && data.bindingId === binding && !keys.has(data.deviceKey));
                    this.bindings.set(binding, data);
                    this.operations.set(binding, new Map());
                    keys.add(data.deviceKey);
                    this.lastTime = Math.max(this.lastTime, data.createdAt);
                }
            }
            else {
                const grant = this.bindings.get(binding);
                const entry = data;
                check(grant && platformExact(data, { grantRev: positiveInt, requestDigest: isPersonalKey,
                    hostRequestId: id => id === this.hostRequestId(binding, operation), operation: v => !!parsePersonalOperation(v),
                    createdAt: positiveInt, updatedAt: positiveInt, ...(Object.hasOwn(data, 'resultWitness') ? { resultWitness: witnessText } : {}),
                }) && entry.grantRev <= grant.grantRev && entry.createdAt >= grant.createdAt && entry.updatedAt >= entry.createdAt);
                const op = entry.operation;
                check(op.operationId === operation && isPersonalResourceId(op.resourceId)
                    && PERSONAL_METHODS[this.kind].includes(op.method));
                check(validReceipt(op, entry.resultWitness));
                this.lastTime = Math.max(this.lastTime, entry.updatedAt);
                if (op.status === 'intent' || op.status === 'dispatching') {
                    op.status = op.status === 'intent' ? 'not_dispatched' : 'unknown';
                    recovered.push([binding, entry]);
                }
                this.operations.get(binding).set(operation, entry);
            }
        }
        check(owned);
        for (const [binding, entry] of recovered) {
            entry.updatedAt = Math.max(entry.updatedAt, Date.now());
            this.put(binding, entry.operation.operationId, entry);
        }
    }
    bind(input) {
        this.assertOpen();
        const data = platformParseData(input, v => platformExact(v, bindingFields(this.kind)));
        check(data, 'pair/invalid');
        const createdAt = this.now();
        const scope = parsePersonalScope(data.scope, this.kind);
        check(!scope.validUntil || scope.validUntil > createdAt, 'auth/expired');
        check(!this.bindings.has(data.bindingId) && !this.revoked.has(data.bindingId)
            && ![...this.bindings.values()].some(b => b.deviceKey === data.deviceKey), 'operation/conflict');
        const binding = { ...data, scope, createdAt, grantRev: 1 };
        this.commit(() => this.put(binding.bindingId, '', binding));
        this.bindings.set(binding.bindingId, binding);
        this.operations.set(binding.bindingId, new Map());
        return structuredClone(binding);
    }
    get(bindingId) {
        this.assertOpen();
        const binding = this.bindings.get(bindingId);
        if (!binding || !this.active(binding))
            return undefined;
        return structuredClone(binding);
    }
    list() {
        this.assertOpen();
        return structuredClone([...this.bindings.values()]);
    }
    grant(bindingId, rev, admin = false) {
        this.assertOpen();
        const binding = this.bindings.get(bindingId);
        check(binding, 'auth/binding-revoked');
        check(binding.grantRev === rev, admin ? 'operation/conflict' : 'permission/denied');
        if (!admin)
            check(this.active(binding), 'auth/expired');
        return binding;
    }
    isRevoked(bindingId) {
        this.assertOpen();
        return this.revoked.has(bindingId);
    }
    revoke(bindingId, expectedRev) {
        this.assertOpen();
        if (this.revoked.has(bindingId))
            return;
        this.grant(bindingId, expectedRev, true);
        // A bad clock must never prevent the local owner from withdrawing authority.
        const revokedAt = Math.max(this.lastTime, Date.now());
        this.commit(() => {
            for (const name of ['main', 'proof'])
                this.db.prepare(`DELETE FROM ${name}.records WHERE binding=?`).run(bindingId);
            this.put(bindingId, '', { grantRev: expectedRev + 1, revokedAt });
        }, true);
        this.bindings.delete(bindingId);
        this.operations.delete(bindingId);
        this.revoked.add(bindingId);
        this.lastTime = revokedAt;
    }
    replace(bindingId, expectedRev, scope, witness) {
        const old = this.grant(bindingId, expectedRev, true);
        const parsed = parsePersonalScope(scope, this.kind);
        check(parsed && witnessText(witness) && positiveInt(expectedRev + 1), 'protocol/args-invalid');
        check(!parsed.validUntil || parsed.validUntil > this.now(), 'auth/expired');
        const binding = { ...old, scope: parsed, witness, grantRev: expectedRev + 1 };
        this.commit(() => this.put(bindingId, '', binding), true);
        this.bindings.set(bindingId, binding);
        return structuredClone(binding);
    }
    created(bindingId, grantRev) {
        this.grant(bindingId, grantRev);
        const result = [];
        for (const { grantRev: rev, operation: op, resultWitness } of this.operations.get(bindingId).values()) {
            if (rev === grantRev && op.method === 'session/create' && op.status === 'completed' && op.resultId && resultWitness) {
                result.push({ operationId: op.operationId, resourceId: op.resourceId, resultId: op.resultId, resultWitness });
            }
        }
        return result;
    }
    allows(binding, req, id) {
        const { scope, bindingId, grantRev } = binding;
        switch (req.method) {
            case 'personal/device/unbind': return id === bindingId && req.args.expectedRev === grantRev;
            case 'session/create': return id === req.args.workspaceId && personalAllows(scope, 'workspace', id, 'session.create');
            case 'session/send': return id === req.args.sessionId && (personalAllows(scope, 'session', id, 'session.send')
                || this.created(bindingId, grantRev).some(c => c.resultId === id));
            case 'approval/respond':
            case 'question/respond': return id === req.args.sessionId
                && personalAllows(scope, 'session', id, req.method === 'approval/respond' ? 'pending.approval' : 'pending.question');
            case 'bot/turn/send': return id === req.args.threadId && personalAllows(scope, 'bot', scope.rules[0].id, 'bot.chat');
            case 'bot/thread/create': return personalAllows(scope, 'bot', id, 'bot.chat');
            case 'bot/model/set': return personalAllows(scope, 'bot', id, 'bot.model');
        }
    }
    begin(bindingId, grantRev, req, resourceId) {
        const binding = this.grant(bindingId, grantRev);
        const write = parsePersonalRpc(req, this.kind);
        check(write?.operationId && isPersonalResourceId(resourceId), 'protocol/args-invalid');
        check(this.allows(binding, write, resourceId), 'permission/denied');
        const { operationId, method, args } = write;
        const requestDigest = personalHash({ v: 1, method, resourceId, args });
        const operations = this.operations.get(bindingId);
        const existing = operations.get(operationId);
        if (existing) {
            check(existing.grantRev === grantRev && existing.requestDigest === requestDigest, 'operation/conflict');
            return { fresh: false, operation: { ...existing.operation }, hostRequestId: existing.hostRequestId };
        }
        const createdAt = this.now();
        const hostRequestId = this.hostRequestId(bindingId, operationId);
        const entry = { operation: { operationId, method, resourceId, status: 'intent' },
            grantRev, requestDigest, hostRequestId, createdAt, updatedAt: createdAt };
        this.commit(() => this.put(bindingId, operationId, entry));
        operations.set(operationId, entry);
        return { fresh: true, operation: { ...entry.operation }, hostRequestId };
    }
    mark(bindingId, grantRev, operationId, status, resultId, resultWitness) {
        const grant = this.grant(bindingId, grantRev);
        const operations = this.operations.get(bindingId);
        const current = operations.get(operationId);
        check(current?.grantRev === grantRev, 'operation/unknown');
        const { method, status: previous } = current.operation;
        if (previous === 'intent') {
            check(status === 'dispatching' || status === 'not_dispatched', 'operation/conflict');
        }
        else if (previous === 'dispatching') {
            check(status === 'running' || status === 'accepted' || status === 'completed' || uncertainOrNegative(status), 'operation/conflict');
        }
        else {
            check(method === 'bot/turn/send' && previous === 'running' && (status === 'completed' || status === 'not_dispatched' || uncertainOrNegative(status))
                && (resultId === undefined || resultId === current.operation.resultId), 'operation/conflict');
        }
        const operation = { ...current.operation, status, ...(resultId === undefined ? {} : { resultId }) };
        check(validReceipt(operation, resultWitness), 'protocol/args-invalid');
        if (method === 'session/create' && status === 'completed') {
            check(![...this.bindings.values()].some(b => b.scope.rules.some(r => r.type === 'session' && r.id === resultId))
                && ![...this.operations.values()].some(ops => [...ops.values()].some(r => r.operation.method === 'session/create'
                    && r.operation.resultId === resultId)), 'operation/conflict');
        }
        const updated = { ...current, operation, updatedAt: this.now(), ...(resultWitness === undefined ? {} : { resultWitness }) };
        this.commit(() => this.put(grant.bindingId, operationId, updated));
        operations.set(operationId, updated);
    }
    /** Only the original, acknowledged decision can acquire late settlement evidence. */
    confirmDecision(bindingId, grantRev, operationId, requestDigest) {
        this.grant(bindingId, grantRev);
        const operations = this.operations.get(bindingId);
        const current = operations.get(operationId);
        check(current?.grantRev === grantRev && current.requestDigest === requestDigest
            && (current.operation.method === 'approval/respond' || current.operation.method === 'question/respond'), 'operation/conflict');
        if (current.operation.status === 'completed')
            return;
        check(current.operation.status === 'accepted', 'operation/conflict');
        const updated = { ...current, operation: { ...current.operation, status: 'completed' }, updatedAt: this.now() };
        this.commit(() => this.put(bindingId, operationId, updated));
        operations.set(operationId, updated);
    }
    lookup(bindingId, grantRev, operationId) {
        this.grant(bindingId, grantRev);
        check(isPersonalOperationId(operationId), 'protocol/args-invalid');
        const entry = this.operations.get(bindingId).get(operationId);
        return entry?.grantRev === grantRev ? { ...entry.operation } : { operationId, status: 'unknown' };
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        try {
            this.db.close();
        }
        catch {
            fail('storage/unavailable');
        }
    }
}

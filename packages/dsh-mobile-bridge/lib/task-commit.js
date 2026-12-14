import { randomUUID } from 'node:crypto';
import { BridgeError } from '@dsh-mobile/protocol';
import { TaskJournal, taskHash } from '@dsh-mobile/protocol/task-journal';
function requireAccess(value) {
    if (!value)
        throw new BridgeError('permission/denied');
}
/** One database per isolated host. The row itself is the simulated creation or acceptance.
 * This cannot serialize an external controller.prompt/create or an external authority store. */
export class IsolatedHostCommands {
    db;
    hostId;
    authority;
    journal;
    constructor(db, hostId, authority) {
        this.db = db;
        this.hostId = hostId;
        this.authority = authority;
        this.journal = new TaskJournal(db);
        db.exec(`CREATE TABLE IF NOT EXISTS host_authority (
      host TEXT PRIMARY KEY, generation INTEGER NOT NULL, enabled INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS host_commits (
      command_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, command_digest TEXT NOT NULL,
      generation INTEGER NOT NULL, session_id TEXT NOT NULL
    ) STRICT`);
    }
    transaction(run, mode = 'write') {
        this.db.exec(mode === 'read' ? 'BEGIN' : 'BEGIN IMMEDIATE');
        try {
            const value = run();
            this.db.exec('COMMIT');
            return value;
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }
    /** Trusted control plane only. Every policy change, including re-enable, advances the fence. */
    changeAuthority(expected, enabled) {
        requireAccess(Number.isSafeInteger(expected) && expected >= 0 && Number.isSafeInteger(expected + 1)
            && typeof enabled === 'boolean');
        return this.transaction(() => {
            const current = this.db.prepare('SELECT generation FROM host_authority WHERE host=?').get(this.hostId);
            requireAccess((current?.generation ?? 0) === expected);
            const result = this.db.prepare(`INSERT INTO host_authority VALUES(?,?,?) ON CONFLICT(host) DO UPDATE SET
        generation=excluded.generation, enabled=excluded.enabled`).run(this.hostId, expected + 1, Number(enabled));
            const saved = this.db.prepare('SELECT generation,enabled FROM host_authority WHERE host=?').get(this.hostId);
            requireAccess(result.changes === 1 && saved?.generation === expected + 1 && saved.enabled === Number(enabled));
            return expected + 1;
        });
    }
    check(method, command) {
        requireAccess(command.hostId === this.hostId && (command.kind === 'bind' || command.kind === 'message'));
        const grant = this.authority.verify(method, Object.freeze({ ...command }));
        const row = this.db.prepare('SELECT generation,enabled FROM host_authority WHERE host=?').get(this.hostId);
        const now = this.authority.now();
        requireAccess(grant && grant.method === method && grant.commandDigest === taskHash(command)
            && row?.enabled === 1 && grant.generation === row.generation && Number.isSafeInteger(grant.generation)
            && Number.isSafeInteger(grant.expiresAt) && Number.isSafeInteger(now) && now < grant.expiresAt
            && (command.kind === 'bind' ? grant.sessionId === undefined : typeof grant.sessionId === 'string'
                && /^[\w.:@+-]{1,256}$/.test(grant.sessionId)));
        return { ...grant };
    }
    // Never synthesize a missing proof from a legacy row or an already projected receipt.
    evidence(command, grant, original) {
        const row = this.db.prepare('SELECT * FROM host_commits WHERE command_id=?').get(command.commandId);
        const hasProofs = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='host_commit_proofs'").get();
        const proof = hasProofs && this.db.prepare('SELECT digest FROM host_commit_proofs WHERE command_id=?').get(command.commandId);
        if (!row) {
            requireAccess(!proof && (!original || original.phase === 'unknown'));
            return original ?? null;
        }
        requireAccess(original && row.request_id === original.requestId && row.command_digest === taskHash(command)
            && row.generation === grant.generation && typeof row.session_id === 'string'
            && /^[\w.:@+-]{1,256}$/.test(row.session_id) && (!original.sessionId || row.session_id === original.sessionId)
            && (command.kind === 'bind' || row.session_id === grant.sessionId)
            && proof?.digest === taskHash([command, original.requestId, grant.generation, row.session_id]));
        if (original.phase !== 'unknown')
            return original;
        return { requestId: original.requestId, phase: command.kind === 'bind' ? 'bound' : 'accepted', sessionId: row.session_id };
    }
    /** Read committed evidence only. A fresh read grant is required even for a duplicate write. */
    lookup(input, requestId) {
        const command = structuredClone(input);
        requireAccess(!this.db.isTransaction);
        const grant = this.check('task/status', command);
        const result = this.transaction(() => {
            const original = this.journal.status(command);
            requireAccess(!original || original.requestId === requestId);
            return this.evidence(command, grant, original);
        }, 'read');
        // Leave the snapshot before checking for concurrent revocation.
        const current = this.check('task/status', command);
        requireAccess(current.generation === grant.generation && current.sessionId === grant.sessionId
            && current.expiresAt === grant.expiresAt);
        return result;
    }
    async run(input, body) {
        const command = structuredClone(input), payload = structuredClone(body);
        const method = command.kind === 'bind' ? 'task/bind' : 'task/submit';
        requireAccess(taskHash(payload) === command.payloadDigest);
        const initial = this.check(method, command);
        const { generation, sessionId } = initial;
        const recheck = () => {
            const current = this.check(method, command);
            requireAccess(current.generation === generation && current.sessionId === sessionId
                && current.expiresAt === initial.expiresAt);
        };
        const { fresh, receipt } = this.journal.begin(command, () => {
            recheck();
            // Missing intent with residual effect evidence must not grant a new attempt.
            if (!this.journal.status(command))
                this.evidence(command, initial);
        });
        const { requestId } = receipt;
        if (fresh) {
            await this.authority.prepare(Object.freeze({ ...command }), payload);
            const target = sessionId ?? randomUUID();
            this.transaction(() => {
                requireAccess(taskHash(payload) === command.payloadDigest);
                const pending = this.journal.status(command);
                requireAccess(pending?.requestId === requestId && pending.phase === 'unknown');
                // Lazy creation keeps legacy databases readable without a write or backfill.
                this.db.exec('CREATE TABLE IF NOT EXISTS host_commit_proofs (command_id TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT');
                const digest = taskHash([command, requestId, generation, target]);
                recheck();
                const effect = this.db.prepare('INSERT INTO host_commits VALUES(?,?,?,?,?)')
                    .run(command.commandId, requestId, taskHash(command), generation, target);
                const proof = this.db.prepare('INSERT INTO host_commit_proofs VALUES(?,?)').run(command.commandId, digest);
                requireAccess(effect.changes === 1 && proof.changes === 1);
                const intent = this.journal.status(command);
                requireAccess(intent?.requestId === requestId && intent.phase === 'unknown'
                    && this.evidence(command, initial, intent)?.sessionId === target);
            });
            // The effect is durable before the journal projection. Recovery reads the original row.
            const phase = command.kind === 'bind' ? 'bound' : 'accepted';
            this.journal.record(command, { requestId, sessionId: target, phase });
            const saved = this.transaction(() => {
                const projected = this.journal.status(command);
                requireAccess(projected?.requestId === requestId && projected.sessionId === target);
                return this.evidence(command, initial, projected);
            }, 'read');
            recheck();
            // Concurrent progress is readable only with independent status authority.
            if (saved?.phase === phase && saved.turnId === undefined && saved.sourceSeq === undefined)
                return saved;
        }
        return this.lookup(command, requestId) ?? { requestId, phase: 'unknown' };
    }
}

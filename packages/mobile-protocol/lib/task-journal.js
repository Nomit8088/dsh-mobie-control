import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { platformCanonicalJson } from "./platform-sign.js";
import { PLATFORM_MAX_SIGNED_BYTES, isPlatformBase64url } from "./platform.js";
import { BOT_TASK_PATH, parseBotTaskChallenge, parseBotTaskHello, parseBotTaskOffer } from "./task-wire.js";
import { utf8 } from "./util.js";
export const taskHash = (value) => createHash('sha256').update(platformCanonicalJson(value)).digest('hex');
const token = (v) => typeof v === 'string' && /^[\w.:@+-]{1,256}$/.test(v);
function identity(c) {
    const fields = [c.platformId, c.accountId, c.nodeId, c.botId, c.spaceId, c.hostId, c.taskId, c.commandId];
    if (!fields.every(token))
        throw new Error('invalid command identity');
    return taskHash(fields);
}
const rank = { unknown: 0, bound: 1, accepted: 1, queued: 2, running: 3, completed: 4, failed: 4, cancelled: 4 };
const receiptKeys = new Set(['requestId', 'phase', 'sessionId', 'turnId', 'sourceSeq', 'refusal', 'refusalDigest']);
// Integrity binding only. Authenticity comes from the authorized host channel.
export function taskRefusal(c, requestId, sessionId, sourceSeq, refusal) {
    const receipt = { requestId, sessionId, phase: 'cancelled', sourceSeq, refusal };
    return { ...receipt, refusalDigest: taskHash(['task-refusal/v1', c, receipt]) };
}
function validReceipt(c, value) {
    if (!value || typeof value.phase !== 'string' || !Object.hasOwn(rank, value.phase)
        || Object.keys(value).some(key => !receiptKeys.has(key)))
        return false;
    if (value.refusal !== undefined || value.refusalDigest !== undefined) {
        return c.kind === 'message' && value.phase === 'cancelled' && value.turnId === undefined && token(value.sessionId)
            && (value.refusal === 'busy' || value.refusal === 'unverified') && value.sourceSeq !== undefined
            && Number.isSafeInteger(value.sourceSeq) && value.sourceSeq > 0 && token(value.requestId)
            && value.refusalDigest === taskRefusal(c, value.requestId, value.sessionId, value.sourceSeq, value.refusal).refusalDigest;
    }
    if (value.phase === 'unknown')
        return value.sessionId === undefined && value.turnId === undefined && value.sourceSeq === undefined;
    return token(value.sessionId) && (value.turnId === undefined || token(value.turnId))
        && (value.sourceSeq === undefined || (Number.isSafeInteger(value.sourceSeq) && value.sourceSeq >= 0))
        && (c.kind === 'bind') === (value.phase === 'bound')
        && (rank[value.phase] < 3 || (value.sourceSeq !== undefined && (!!value.turnId || value.phase === 'cancelled')));
}
export function isTaskCommand(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const c = value;
    const fields = ['platformId', 'accountId', 'nodeId', 'botId', 'spaceId', 'hostId', 'taskId', 'commandId'];
    return Object.keys(c).length === fields.length + 3 && fields.every(key => Object.hasOwn(c, key) && token(c[key]))
        && Object.hasOwn(c, 'kind') && (c.kind === 'bind' || c.kind === 'message')
        && Object.hasOwn(c, 'revision') && Number.isSafeInteger(c.revision) && c.revision >= 0
        && Object.hasOwn(c, 'payloadDigest') && typeof c.payloadDigest === 'string' && /^[0-9a-f]{64}$/.test(c.payloadDigest);
}
export function isTaskReceipt(command, value) {
    return !!value && typeof value === 'object' && !Array.isArray(value) && isTaskCommand(command)
        && value.requestId === `task_${identity(command)}` && validReceipt(command, value);
}
function validBindContext(ctx) {
    const { command: c, original, payload, targetDigest } = ctx;
    const { target, scope } = payload;
    const { requestId } = original;
    if (ctx.hostVersion !== BIND_REFUSAL_VERSION || ctx.nodeVersion !== ctx.hostVersion
        || !isTaskCommand(c) || c.kind !== 'bind' || c.taskId !== original.taskId || c.commandId !== original.commandId
        || requestId !== `task_${identity(c)}` || taskHash(payload) !== c.payloadDigest || taskHash(target) !== targetDigest
        || !['platformId', 'accountId', 'nodeId', 'botId', 'spaceId'].every(k => scope[k] === c[k])
        || target.hostId !== c.hostId || !token(target.workspaceId) || !token(target.projectId) || !token(target.versionFamily)
        || !Number.isSafeInteger(target.grantEpoch) || Number(target.grantEpoch) < 0 || 'sessionId' in target || 'messages' in payload
        || !token(payload.grantId) || !token(payload.contextId) || typeof payload.contextDigest !== 'string'
        || !/^[a-f0-9]{64}$/.test(payload.contextDigest) || !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= 0
        || !Array.isArray(payload.actions) || !payload.actions.length || !payload.actions.every(token))
        return false;
    return true;
}
/** Host only, from a durable pending -> refused decision mutually exclusive with entering create. */
export function bindRefusalProof(ctx, decision) {
    try {
        const { command: c, original: { requestId }, targetDigest } = ctx;
        const { stage, sourceSeq, refusal } = decision;
        if (!validBindContext(ctx) || decision.taskId !== c.taskId || decision.commandId !== c.commandId
            || decision.requestId !== requestId || decision.payloadDigest !== c.payloadDigest || decision.targetDigest !== targetDigest
            || stage !== 'refused-before-create' || !Number.isSafeInteger(sourceSeq) || sourceSeq <= 0
            || (refusal !== 'busy' && refusal !== 'unverified'))
            return null;
        return makeProof(c, requestId, targetDigest, sourceSeq, refusal);
    }
    catch {
        return null;
    }
}
/** Compare authenticated replies with the original intent and all prior terminal observations.
 * The digest binds fields, it cannot attest to host behavior or authorize a retry. */
export function verifyBindRefusal(ctx, reply, prior) {
    if (!reply || typeof reply !== 'object' || !Array.isArray(prior))
        return 'unknown';
    const proof = bindRefusalProof(ctx, reply);
    if (!proof || !isDeepStrictEqual(reply, proof))
        return 'unknown';
    for (const observed of prior)
        if (!isDeepStrictEqual(observed, proof))
            return 'unknown';
    return 'refused';
}
export const BIND_REFUSAL_VERSION = 'task.bindRefusal/v1';
export function negotiatedBind(channel) {
    return channel?.authenticated === true && channel.hostVersion === BIND_REFUSAL_VERSION
        && channel.nodeVersion === BIND_REFUSAL_VERSION;
}
/** Both sides must be authenticated and speak the same bind refusal version. */
export function agreeBindRefusal(node, host) {
    if (!node || !host || node.authenticated !== true || host.authenticated !== true)
        return;
    if (node.version !== BIND_REFUSAL_VERSION || host.version !== BIND_REFUSAL_VERSION)
        return;
    return Object.freeze({ authenticated: true, hostVersion: BIND_REFUSAL_VERSION, nodeVersion: BIND_REFUSAL_VERSION });
}
const exactKeys = (value, keys) => {
    const own = Object.keys(value);
    return own.length === keys.length && keys.every(key => Object.hasOwn(value, key));
};
/** Strict v3 parsers. The v2 envelope is validated by the unchanged v2 parser, so no legacy rule is relaxed. */
export function parseBindRefusalOffer(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const v = value;
    if (v.t !== 'platform/task-offer' || v.schemaVersion !== 3 || v.bindRefusal !== BIND_REFUSAL_VERSION
        || !exactKeys(v, ['t', 'schemaVersion', 'lease', 'connectionNonce', 'bindRefusal']))
        return null;
    return parseBotTaskOffer({ t: 'platform/task-offer', schemaVersion: 2, lease: v.lease, connectionNonce: v.connectionNonce })
        ? value : null;
}
export function parseBindRefusalChallenge(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const v = value;
    if (v.t !== 'platform/task-challenge' || v.schemaVersion !== 3 || v.bindRefusal !== BIND_REFUSAL_VERSION
        || !exactKeys(v, ['t', 'schemaVersion', 'nonce', 'hostProof', 'bindRefusal']))
        return null;
    return parseBotTaskChallenge({ t: 'platform/task-challenge', schemaVersion: 2, nonce: v.nonce, hostProof: v.hostProof })
        ? value : null;
}
export function parseBindRefusalHello(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const v = value;
    if (v.t !== 'platform/task-hello' || v.schemaVersion !== 3
        || !exactKeys(v, ['t', 'schemaVersion', 'botNodeProof']))
        return null;
    return parseBotTaskHello({ t: 'platform/task-hello', schemaVersion: 2, botNodeProof: v.botNodeProof })
        ? value : null;
}
export function parseBindRefusalAccepted(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const v = value;
    if (v.t !== 'platform/task-accepted' || v.schemaVersion !== 3 || v.bindRefusal !== BIND_REFUSAL_VERSION
        || !exactKeys(v, ['t', 'schemaVersion', 'bindRefusal']))
        return null;
    return value;
}
/** Distinct transcript domain for v3. A proof made for v2 can never verify a v3 connection or vice versa. */
export function bindRefusalProofSigningBytes(role, offerDigest, hostNonce) {
    if ((role !== 'host-proof' && role !== 'bot-node-proof') || !/^[a-f0-9]{64}$/.test(offerDigest)
        || !isPlatformBase64url(hostNonce, 32))
        throw new TypeError('Invalid bind refusal transcript');
    return utf8(platformCanonicalJson(['dsh-mobile/bot-task-bind-refusal/v1', BOT_TASK_PATH, role, offerDigest, hostNonce]));
}
function makeProof(c, requestId, targetDigest, sourceSeq, refusal) {
    const stage = 'refused-before-create';
    const sessionId = `s_${createHash('sha256').update(`${c.commandId}\0${requestId}`).digest('hex').slice(0, 32)}`;
    const proof = { taskId: c.taskId, commandId: c.commandId, requestId, sessionId, targetDigest, payloadDigest: c.payloadDigest,
        phase: 'cancelled', stage, sourceSeq, refusal };
    return { ...proof, refusalDigest: taskHash([BIND_REFUSAL_VERSION, c, proof]) };
}
/** Wire integrity only. The consumer must also verify the local intent and prior decisions. */
export function isBindCandidate(c, value, channel) {
    if (!negotiatedBind(channel) || !isTaskCommand(c) || c.kind !== 'bind' || !value || typeof value !== 'object')
        return false;
    const { targetDigest, sourceSeq, refusal } = value;
    return typeof targetDigest === 'string' && /^[a-f0-9]{64}$/.test(targetDigest)
        && Number.isSafeInteger(sourceSeq) && sourceSeq > 0 && (refusal === 'busy' || refusal === 'unverified')
        && isDeepStrictEqual(value, makeProof(c, `task_${identity(c)}`, targetDigest, sourceSeq, refusal));
}
function bindContext(command, requestId, intent) {
    const payload = intent.payload;
    const original = { taskId: command.taskId, commandId: command.commandId, requestId };
    return { command, original, payload, targetDigest: taskHash(payload.target),
        hostVersion: intent.hostVersion, nodeVersion: intent.nodeVersion };
}
/** Only digests and immutable coordinates survive. The host never needs to reload a lease or message. */
class BindDecisions {
    fresh = new WeakSet();
    db;
    constructor(db) {
        this.db = db;
        db.exec(`CREATE TABLE IF NOT EXISTS task_bind_decisions_v1 (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT UNIQUE NOT NULL, request_id TEXT UNIQUE NOT NULL,
      side TEXT NOT NULL, target_digest TEXT NOT NULL, coordinates TEXT NOT NULL, state TEXT NOT NULL, seal TEXT NOT NULL
    ) STRICT`);
    }
    pending(c, id, intent) {
        const nodeChannel = intent.side === 'node'
            ? (negotiatedBind(intent.channel) ? intent.channel
                : intent.nodeVersion === BIND_REFUSAL_VERSION ? { hostVersion: intent.nodeVersion, nodeVersion: intent.nodeVersion } : undefined)
            : undefined;
        if (!this.db.isTransaction || (intent.side === 'host'
            ? !negotiatedBind(intent.channel) : nodeChannel === undefined))
            throw new Error('invalid bind channel');
        const ctx = bindContext(c, id, intent.side === 'host'
            ? { payload: intent.payload, side: 'host', hostVersion: intent.channel.hostVersion, nodeVersion: intent.channel.nodeVersion }
            : { payload: intent.payload, side: 'node', hostVersion: nodeChannel.hostVersion, nodeVersion: nodeChannel.nodeVersion });
        const { targetDigest, payload } = ctx;
        if (!validBindContext(ctx))
            throw new Error('invalid bind intent');
        const coordinates = JSON.stringify({ version: BIND_REFUSAL_VERSION, taskId: c.taskId, hostId: c.hostId,
            workspaceId: payload.target.workspaceId, grantEpoch: payload.target.grantEpoch, bindingRevision: c.revision,
            scopeDigest: taskHash(payload.scope), payloadDigest: c.payloadDigest });
        const { lastInsertRowid: seq } = this.db.prepare(`INSERT INTO task_bind_decisions_v1
      (command_id,request_id,side,target_digest,coordinates,state,seal) VALUES (?,?,?,?,?,'pending','')`)
            .run(c.commandId, id, intent.side, targetDigest, coordinates);
        this.db.prepare('UPDATE task_bind_decisions_v1 SET seal=? WHERE seq=?')
            .run(taskHash([c, id, intent.side, targetDigest, coordinates, seq, 'pending']), seq);
        if (this.read(c, id)?.state !== 'pending')
            throw new Error('bind intent missing');
        if (intent.side === 'host')
            this.fresh.add(c);
    }
    read(c, id) {
        const row = this.db.prepare('SELECT * FROM task_bind_decisions_v1 WHERE command_id=?').get(c.commandId);
        if (!row)
            return;
        const { seq, side, target_digest: target, coordinates, state, seal } = row;
        if (row.request_id !== id || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0
            || typeof state !== 'string' || typeof target !== 'string' || seal !== taskHash([c, id, side, target, coordinates, seq, state]))
            throw new Error('invalid bind decision');
        return { seq, side, target, coordinates, state, seal };
    }
    change(c, id, row, state) {
        if (this.db.isTransaction)
            throw new Error('uncommitted bind decision');
        if (this.db.prepare(`UPDATE task_bind_decisions_v1 SET state=?,seal=? WHERE command_id=? AND seal=?
      AND EXISTS (SELECT 1 FROM task_commands WHERE command_id=? AND request_id=? AND json_extract(receipt,'$.phase')='unknown')`)
            .run(state, taskHash([c, id, row.side, row.target, row.coordinates, row.seq, state]), c.commandId, row.seal, c.commandId, id).changes !== 1)
            throw new Error('conflicting bind decision');
    }
    decide(c, id, outcome) {
        const row = this.read(c, id);
        if (!this.fresh.delete(c) || row?.side !== 'host' || row.state !== 'pending' || !['creating', 'busy', 'unverified'].includes(outcome))
            throw new Error('invalid bind transition');
        this.change(c, id, row, outcome);
        if (this.read(c, id)?.state !== outcome)
            throw new Error('bind decision missing');
        return outcome === 'creating';
    }
    proof(c, id, channel) {
        if (!negotiatedBind(channel) || this.db.isTransaction)
            return null;
        if (this.db.prepare('SELECT receipt FROM task_commands WHERE command_id=?').get(c.commandId)?.receipt
            !== JSON.stringify({ requestId: id, phase: 'unknown' }))
            return null;
        const row = this.read(c, id);
        if (row?.side !== 'host' || (row.state !== 'busy' && row.state !== 'unverified'))
            return null;
        return makeProof(c, id, row.target, row.seq, row.state);
    }
    /** The node's own durable observation of a verified host proof. Never a host decision and never a send permit. */
    confirmed(c, id) {
        if (this.db.isTransaction || !isTaskCommand(c) || c.kind !== 'bind')
            return;
        try {
            if (this.db.prepare('SELECT receipt FROM task_commands WHERE command_id=? AND request_id=?').get(c.commandId, id)?.receipt
                !== JSON.stringify({ requestId: id, phase: 'unknown' }))
                return;
            const row = this.read(c, id);
            // The sealed node state stores the host sequence independently of the local primary key.
            // Legacy digest-only rows lack that provenance, even when the two sequences happen to coincide.
            if (row?.side !== 'node' || !row.state.startsWith('['))
                return;
            const [refusal, sourceSeq, digest] = JSON.parse(row.state);
            if ((refusal !== 'busy' && refusal !== 'unverified') || !Number.isSafeInteger(sourceSeq) || sourceSeq < 1
                || row.state !== JSON.stringify([refusal, sourceSeq, digest]))
                return;
            const proof = makeProof(c, id, row.target, sourceSeq, refusal);
            if (proof.refusalDigest === digest)
                return proof;
        }
        catch {
            return;
        } // Corrupt or unavailable storage cannot attest a refusal.
    }
    observe(c, id, payload, channel, reply) {
        if (this.db.isTransaction || !negotiatedBind(channel))
            return;
        const row = this.read(c, id);
        if (row?.side !== 'node' || row.state === 'conflict')
            return;
        const ctx = bindContext(c, id, { payload, side: 'node', hostVersion: channel.hostVersion, nodeVersion: channel.nodeVersion });
        if (row.target !== ctx.targetDigest || verifyBindRefusal(ctx, reply, []) !== 'refused')
            return;
        const proof = reply;
        const observed = JSON.stringify([proof.refusal, proof.sourceSeq, proof.refusalDigest]);
        if (row.state !== observed) {
            const matches = row.state === 'pending' || row.state === proof.refusalDigest;
            this.change(c, id, row, matches ? observed : 'conflict');
            if (!matches)
                return;
        }
        if (this.confirmed(c, id)?.refusalDigest === proof.refusalDigest)
            return proof;
    }
    beforeBound(c, id) {
        const row = this.read(c, id);
        if (!row || row.state === 'creating' || row.state === 'bound')
            return;
        if (row.side === 'node' && row.state === 'pending')
            return this.change(c, id, row, 'bound');
        if (row.side === 'node' && row.state !== 'conflict')
            this.change(c, id, row, 'conflict');
        throw new Error('conflicting bind evidence');
    }
}
function receiptDigest(c, receipt) {
    if (rank[receipt.phase] < 2 && receipt.turnId === undefined && receipt.sourceSeq === undefined)
        return undefined;
    return taskHash([identity(c), c.kind, c.revision, c.payloadDigest, receipt]);
}
/** A newly inserted intent is the only token to attempt an external effect. A crash consumes it too. */
export class TaskJournal {
    bindDecisions;
    db;
    constructor(db) {
        this.db = db;
        this.bindDecisions = new BindDecisions(db);
        db.exec(`CREATE TABLE IF NOT EXISTS task_commands (
      command_id TEXT PRIMARY KEY, principal TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL,
      digest TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, receipt TEXT NOT NULL
    ) STRICT`);
    }
    readRow(c) {
        const row = this.db.prepare('SELECT * FROM task_commands WHERE command_id=?').get(c.commandId);
        if (!row)
            return;
        return { receipt: this.verifyStoredReceipt(c, row), raw: String(row.receipt) };
    }
    /** Integrity check for local journal joins only. Never authorizes a write or a wire receipt. */
    verifyStoredReceipt(c, row) {
        if (row.command_id !== c.commandId || row.principal !== identity(c) || row.kind !== c.kind
            || row.revision !== c.revision || row.digest !== c.payloadDigest)
            throw new Error('command conflict');
        const raw = String(row.receipt);
        const stored = JSON.parse(raw);
        if (!stored || typeof stored !== 'object' || Array.isArray(stored))
            throw new Error('invalid persisted receipt');
        // Local corruption check only. Never expose this field or accept it on the wire.
        const { progressDigest, ...receipt } = stored;
        if (row.request_id !== `task_${row.principal}` || !validReceipt(c, receipt) || receipt.requestId !== row.request_id)
            throw new Error('invalid persisted receipt');
        if (progressDigest !== receiptDigest(c, receipt))
            throw new Error('invalid persisted receipt');
        return receipt;
    }
    status(c) { return this.readRow(c)?.receipt; }
    begin(c, check, bind) {
        if (this.db.isTransaction || !Number.isSafeInteger(c.revision) || c.revision < 0 || !['bind', 'message'].includes(c.kind)
            || !/^[0-9a-f]{64}$/.test(c.payloadDigest))
            throw new Error('invalid command');
        const principal = identity(c);
        const requestId = `task_${principal}`;
        this.db.exec('BEGIN IMMEDIATE');
        try {
            check?.();
            const result = this.db.prepare(`INSERT INTO task_commands VALUES (?,?,?,?,?,?,?) ON CONFLICT(command_id) DO NOTHING`)
                .run(c.commandId, principal, c.kind, c.revision, c.payloadDigest, requestId, JSON.stringify({ requestId, phase: 'unknown' }));
            const receipt = this.status(c);
            if (!receipt || (result.changes === 1 && receipt.phase !== 'unknown'))
                throw new Error('invalid intent');
            if (bind && result.changes === 1)
                this.bindDecisions.pending(c, requestId, bind);
            this.db.exec('COMMIT');
            return { fresh: result.changes === 1, receipt };
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }
    record(c, next) {
        if (this.db.isTransaction)
            throw new Error('uncommitted receipt');
        // Re-evaluate the winning receipt on contention, including terminal/turn conflicts.
        // Retry only this local projection. No external command is reissued.
        for (let attempt = 0; attempt < 4; attempt++) {
            const row = this.readRow(c);
            const prior = row?.receipt;
            if (!prior || prior.requestId !== next.requestId || next.phase === 'unknown' || !validReceipt(c, next)
                || (prior.sessionId && prior.sessionId !== next.sessionId) || (prior.turnId && prior.turnId !== next.turnId))
                throw new Error('invalid receipt');
            if (c.kind === 'bind')
                this.bindDecisions.beforeBound(c, next.requestId);
            if ((prior.refusal || next.refusal) && prior.phase !== 'unknown' && prior.refusalDigest !== next.refusalDigest)
                throw new Error('conflicting refusal');
            const clean = { requestId: prior.requestId, phase: next.phase, sessionId: next.sessionId,
                ...(next.refusal ? { refusal: next.refusal, refusalDigest: next.refusalDigest } : {}),
                ...(next.turnId ? { turnId: next.turnId } : {}), ...(next.sourceSeq === undefined ? {} : { sourceSeq: next.sourceSeq }) };
            if (rank[prior.phase] === 4 && prior.phase === next.phase) {
                if (prior.sourceSeq !== next.sourceSeq || prior.turnId !== next.turnId)
                    throw new Error('conflicting receipt');
                return prior;
            }
            if (rank[prior.phase] > rank[next.phase] || (prior.sourceSeq !== undefined && (next.sourceSeq ?? -1) < prior.sourceSeq))
                return prior;
            if ((rank[prior.phase] === 4 || (prior.sourceSeq !== undefined && prior.sourceSeq === next.sourceSeq)) && prior.phase !== next.phase)
                throw new Error('conflicting receipt');
            const result = this.db.prepare('UPDATE task_commands SET receipt=? WHERE command_id=? AND receipt=?')
                .run(JSON.stringify({ ...clean, progressDigest: receiptDigest(c, clean) }), c.commandId, row.raw);
            if (result.changes === 1)
                return clean;
        }
        throw new Error('receipt update not committed');
    }
}
/** Bytes in one context part before base64url encoding. */
export const TASK_CONTEXT_PART_BYTES = 48 * 1024;
/** platformCanonicalJson refuses values above PLATFORM_MAX_SIGNED_BYTES, so no task payload can be larger.
 * Node splitting, host buffers and Bridge quotas all derive from this one limit. */
export const TASK_CONTEXT_MAX_BYTES = PLATFORM_MAX_SIGNED_BYTES;
export const TASK_CONTEXT_MAX_PARTS = Math.ceil(TASK_CONTEXT_MAX_BYTES / TASK_CONTEXT_PART_BYTES);
const partBytes = TASK_CONTEXT_PART_BYTES;
const maxParts = TASK_CONTEXT_MAX_PARTS;
const bytesDigest = (data) => createHash('sha256').update(data).digest('hex');
/** The digest covers the exact canonical payload (including scope and evidence digest). */
export function contextParts(taskId, contextId, payload) {
    const bytes = Buffer.from(platformCanonicalJson(payload));
    const partCount = Math.ceil(bytes.length / partBytes);
    if (!token(taskId) || !token(contextId) || partCount > maxParts)
        throw new Error('invalid context');
    const manifest = { taskId, contextId, digest: bytesDigest(bytes), partCount };
    const parts = Array.from({ length: partCount }, (_, partIndex) => {
        const chunk = bytes.subarray(partIndex * partBytes, (partIndex + 1) * partBytes);
        return { ...manifest, partIndex, partDigest: bytesDigest(chunk), data: chunk.toString('base64url') };
    });
    return { manifest, parts };
}

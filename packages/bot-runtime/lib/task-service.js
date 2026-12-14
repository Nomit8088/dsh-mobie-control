import { BotError } from "@dsh-mobile/protocol";
import { TaskJournal, taskHash } from '@dsh-mobile/protocol/task-journal';
import { encodeTaskCommand, preflightMessage } from "./task-command.js";
import { z } from "zod";
import { candidateSchema, digest, filterFields, newId, readEvidence, readSources, validateReplies, requireTask, scopeSchema, taskAction, taskId, } from "./task-context.js";
const page = { cursor: taskId.optional(), limit: z.number().int().min(1).max(50).default(20) };
const messageIds = z.array(taskId).min(1).max(200);
const write = { operationId: taskId };
const revision = z.number().int().positive();
const request = z.discriminatedUnion("method", [
    z.strictObject({ method: z.literal("bot/task/resolve"), ...filterFields, ...page, messageIds, taskId: taskId.optional() }),
    z.strictObject({ method: z.literal("bot/task/context/build"), ...write, routeId: taskId, messageIds }),
    z.strictObject({ method: z.literal("bot/task/context/read"), ...page, contextId: taskId }),
    z.strictObject({ method: z.literal("bot/task/context/revise"), ...write, contextId: taskId, expectedRevision: revision, messageIds }),
    z.strictObject({ method: z.literal("bot/task/prepare"), ...write, routeId: taskId, contextId: taskId, actions: z.array(taskAction).min(1).max(5) }),
    z.strictObject({ method: z.literal("bot/task/confirm"), ...write, taskId, previewId: taskId, digest: z.string().regex(/^[a-f0-9]{64}$/u), decision: z.enum(["allow", "deny"]) }),
    z.strictObject({ method: z.literal("bot/task/message"), ...write, taskId, expectedRevision: revision, messageIds, actions: z.array(taskAction).min(1).max(5).optional() }),
    z.strictObject({ method: z.literal("bot/task/detach"), ...write, taskId, expectedRevision: revision }),
]);
const coordinate = ({ hostId, projectId, versionFamily, workspaceId, sessionId }) => ({ hostId, projectId, versionFamily, workspaceId, ...(sessionId ? { sessionId } : {}) });
const matches = (candidate, filter) => Object.keys(filter).every(key => candidate[key] === filter[key]);
function fingerprint({ updatedAt: _updated, running: _running, title: _title, ...target }) {
    return digest(target);
}
function usable(target, actions, now) {
    requireTask(target.registered && !target.archived && target.online && (!target.skillIds.length || target.skillDigest)
        && (target.expiresAt === undefined || now < target.expiresAt)
        && actions.every(action => target.enforceableActions.includes(action)), "capability/unavailable");
}
// An unprojected reply is only a lower bound. It never supplies a successful status by itself.
function covers(next, floor) {
    if (next.phase === 'accepted' || (floor.turnId && next.turnId !== floor.turnId))
        return false;
    if (floor.phase === 'completed' || floor.phase === 'failed' || floor.phase === 'cancelled')
        return next.phase === floor.phase && next.sourceSeq === floor.sourceSeq && next.turnId === floor.turnId;
    if (floor.phase === 'running' && next.phase === 'queued')
        return false;
    if (floor.sourceSeq === undefined)
        return true;
    return next.sourceSeq !== undefined && (next.sourceSeq > floor.sourceSeq
        || (next.sourceSeq === floor.sourceSeq && next.phase === floor.phase));
}
// Keep explicit completion evidence if cleanup failed. A different module instance
// with an empty registry must not infer that the original caller has stopped.
const localChecks = new Map();
function inFlight(check) {
    if (!check.pid)
        return false;
    if (check.pid === process.pid) {
        const local = localChecks.get(check.token);
        return !local || (local.db !== null && local.db.isOpen);
    }
    // Signal zero checks existence without delivering a signal. Fail closed on access errors.
    try {
        process.kill(check.pid, 0);
        return true;
    }
    catch (error) {
        return error.code !== 'ESRCH';
    }
}
/** No dispatch or lease acquisition. Source callbacks are supplied by the authenticated caller on every invocation. */
export class TaskService {
    db;
    journal;
    // Preserve full evidence (including an accepted prefix) off the wire and out of the ledger.
    snapshots = new WeakMap();
    now;
    constructor(options) {
        this.db = options.db;
        this.journal = new TaskJournal(this.db);
        this.now = options.now ?? Date.now;
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS task_records (
        owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(owner,kind,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS task_bindings (
        session_key TEXT PRIMARY KEY, owner TEXT NOT NULL, task_id TEXT NOT NULL, UNIQUE(owner,task_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS task_binding_proofs (
        command_id TEXT PRIMARY KEY, digest TEXT NOT NULL
      ) STRICT;
    `);
    }
    // The unbound task has no session coordinate to compare against a cached receipt.
    bindingVerified(command, receipt) {
        const row = this.db.prepare('SELECT digest FROM task_binding_proofs WHERE command_id=?').get(command.commandId);
        if (!row)
            return false;
        requireTask(receipt.phase === 'bound' && row.digest === taskHash([command, receipt.requestId, receipt.sessionId]), 'dsh/target-changed');
        return true;
    }
    project(owner, command, reply, grant, kind, token) {
        if (command.kind === 'message') {
            // Persist before projection. A crash or failed write must not let an old accepted reply release the task.
            const current = this.journal.status(command);
            const { phase, sourceSeq, turnId } = reply;
            const valid = current && reply.requestId === current.requestId && reply.sessionId === grant.target.sessionId
                && ['queued', 'running', 'completed', 'failed', 'cancelled'].includes(phase)
                && sourceSeq !== undefined && Number.isSafeInteger(sourceSeq) && sourceSeq >= 0
                && (taskId.safeParse(turnId).success || ((phase === 'queued' || phase === 'cancelled') && turnId === undefined)) && covers(reply, current);
            const patch = { requireProgress: true, ...(valid ? { floor: { phase, sourceSeq, turnId } } : {}) };
            const marked = this.db.prepare(`UPDATE task_records SET data=json_patch(data,?)
        WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.token')=?`)
                .run(JSON.stringify(patch), owner, kind, command.taskId, token);
            requireTask(marked.changes === 1 && reply.sessionId === grant.target.sessionId, 'dsh/target-changed');
        }
        const saved = this.journal.record(command, reply);
        const durable = this.journal.status(command);
        requireTask(durable && taskHash(durable) === taskHash(saved), 'dsh/target-changed');
        if (saved.phase === 'bound') {
            // Only a validated external reply can supply a missing coordinate after interruption.
            this.db.prepare('INSERT INTO task_binding_proofs VALUES(?,?) ON CONFLICT(command_id) DO NOTHING')
                .run(command.commandId, taskHash([command, reply.requestId, reply.sessionId]));
            requireTask(this.bindingVerified(command, saved), 'dsh/target-changed');
        }
        return saved;
    }
    atomic(fn) {
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = fn();
            this.db.exec("COMMIT");
            return result;
        }
        catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
    }
    get(owner, kind, id) {
        const row = this.db.prepare("SELECT data FROM task_records WHERE owner=? AND kind=? AND id=?").get(owner, kind, id);
        return row ? JSON.parse(String(row.data)) : undefined;
    }
    load(owner, kind, id) {
        const value = this.get(owner, kind, id);
        requireTask(value);
        return value;
    }
    save(owner, kind, id, data) {
        this.db.prepare(`INSERT INTO task_records VALUES(?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET data=excluded.data`)
            .run(owner, kind, id, JSON.stringify(data));
    }
    current(owner, task) {
        requireTask(this.load(owner, "task", task.taskId).revision === task.revision, "dsh/target-changed");
    }
    restrictions(owner, id) {
        return this.get(owner, 'restrictions', id) ?? [];
    }
    checkRestrictionSource(owner, taskId, message) {
        const source = this.get(owner, 'restrictionSource', message.messageId);
        requireTask(!source || (source.taskId === taskId && source.digest === digest(message)));
        return source;
    }
    // Called under BEGIN IMMEDIATE. A later explicit preview on another task does
    // not transfer ownership of an already verified direct append.
    saveRestrictions(owner, taskId, delta, restrictions) {
        const unclaimed = delta.filter(m => !this.checkRestrictionSource(owner, taskId, m));
        if (!unclaimed.some(m => m.deniedActions?.length))
            return;
        // Old action-only rows cannot prove which rejected messages they covered.
        const legacy = this.db.prepare(`SELECT 1 FROM task_records r WHERE r.owner=? AND r.kind='restrictions'
      AND r.id<>? AND json_array_length(r.data)>0 AND NOT EXISTS (
        SELECT 1 FROM task_records o WHERE o.owner=r.owner AND o.kind='restrictionOrigin' AND o.id=r.id
      ) LIMIT 1`).get(owner, taskId);
        requireTask(!legacy);
        const foreign = this.db.prepare(`SELECT 1 FROM task_records p JOIN task_records c
      ON c.owner=p.owner AND c.kind='context' AND c.id=p.id, json_each(c.data,'$.messageIds') m
      WHERE p.owner=? AND p.kind='prepared' AND json_extract(p.data,'$.taskId')<>?
        AND m.value IN (SELECT value FROM json_each(?)) LIMIT 1`);
        requireTask(!foreign.get(owner, taskId, JSON.stringify(unclaimed.map(m => m.messageId))));
        // Never certify a pre-upgrade task just because it receives a new denial.
        if (!this.get(owner, 'restrictions', taskId))
            this.save(owner, 'restrictionOrigin', taskId, { complete: true });
        for (const m of unclaimed) {
            if (!m.deniedActions?.length)
                continue;
            this.save(owner, 'restrictionSource', m.messageId, { taskId, sourceRevision: m.sourceRevision, digest: digest(m) });
        }
        this.save(owner, 'restrictions', taskId, [...new Set([...this.restrictions(owner, taskId), ...restrictions])]);
    }
    checkSnapshot(owner, task, messages, target, sources) {
        sources.assertAccess();
        requireTask(sources.matchesSnapshot?.(structuredClone(messages), structuredClone(target)) === true, 'dsh/target-changed');
        sources.assertAccess();
        this.current(owner, task);
        const now = this.now();
        requireTask(now < task.expiresAt && !this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
        usable(target, task.actions, now);
    }
    checkGrantSnapshot(grant) {
        const check = this.snapshots.get(grant);
        requireTask(check, 'dsh/target-changed');
        check();
    }
    // Runs inside the journal write transaction, after competing append/detach transactions.
    checkCurrentGrant(scope, grant, command) {
        const owner = digest(scope);
        const task = this.load(owner, 'task', grant.taskId);
        requireTask(task.state === 'authorized' && task.grantId === grant.grantId && task.contextId === grant.contextId
            && task.bindingRevision === grant.bindingRevision && this.now() < task.expiresAt
            && !this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
        const existing = this.journal.status(command);
        this.history(owner, task, existing ? 'send' : 'change');
        if (existing) {
            // A dead first caller cannot deliver a late reply. Replace its guard with
            // the exact status check in this transaction, never just on a timeout.
            const first = this.get(owner, 'firstCall', task.taskId);
            if (first) {
                requireTask(first.commandId === command.commandId && first.contextId === task.contextId, 'dsh/target-changed');
                requireTask(first.pid === undefined || (Number.isSafeInteger(first.pid) && first.pid > 0), 'dsh/target-changed');
            }
            const recovering = first && !inFlight(first);
            if (recovering)
                this.db.prepare("DELETE FROM task_records WHERE owner=? AND kind='firstCall' AND id=?").run(owner, task.taskId);
            const prior = this.get(owner, 'statusCheck', task.taskId);
            const bound = existing.phase === 'bound' && this.bindingVerified(command, existing);
            if (!prior && !recovering && (bound || ['completed', 'failed', 'cancelled'].includes(existing.phase)))
                return;
            if (prior)
                requireTask(prior.commandId === command.commandId && prior.contextId === task.contextId
                    && !inFlight(prior), 'dsh/target-changed');
            const requireProgress = command.kind === 'message' && (prior?.requireProgress
                || (recovering && (first.pid === undefined || first.requireProgress)));
            let floor = prior?.floor;
            if (recovering && first.floor) {
                if (!floor || covers(first.floor, floor))
                    floor = first.floor;
                else
                    requireTask(covers(floor, first.floor), 'dsh/target-changed');
            }
            const check = { commandId: command.commandId, contextId: task.contextId, token: newId('check'), pid: process.pid,
                ...(requireProgress ? { requireProgress: true } : {}), floor };
            this.save(owner, 'statusCheck', task.taskId, check);
            requireTask(this.get(owner, 'statusCheck', task.taskId)?.token === check.token, 'dsh/target-changed');
            return check.token;
        }
        requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
        requireTask(!task.actions.some(action => this.restrictions(owner, task.taskId).includes(action)));
        this.checkGrantSnapshot(grant);
        // Keep original metadata across grant/context replacement, without copying the message body.
        this.save(owner, 'command', command.commandId, { command, contextId: task.contextId });
        // Consumed atomically with the first command intent. A rollback restores the guard.
        if (grant.target.sessionId && this.get(owner, 'firstWrite', task.taskId)?.requireIdle !== false) {
            this.save(owner, 'firstWrite', task.taskId, { requireIdle: false });
        }
        const first = { commandId: command.commandId, contextId: task.contextId, token: newId('call'), pid: process.pid };
        this.save(owner, 'firstCall', task.taskId, first);
        requireTask(this.get(owner, 'firstCall', task.taskId)?.token === first.token, 'dsh/target-changed');
        return first.token;
    }
    async duringFirstCall(scope, grant, command, token, run) {
        const owner = digest(scope);
        const checkOwner = () => {
            const current = this.get(owner, 'firstCall', command.taskId);
            requireTask(current?.token === token && current.commandId === command.commandId && current.pid === process.pid
                && current.contextId === grant.contextId, 'dsh/target-changed');
        };
        checkOwner();
        requireTask(!localChecks.has(token), 'dsh/target-changed');
        const local = { db: this.db };
        localChecks.set(token, local);
        let projecting = false;
        try {
            // The write lock might have delayed COMMIT past the grant deadline.
            this.checkGrantSnapshot(grant);
            const response = await run();
            // A closed handle can be reopened after another handle recovered its guard.
            checkOwner();
            projecting = true;
            let receipt;
            if (response && response.phase !== 'unknown') {
                const prior = this.get(owner, 'statusCheck', command.taskId);
                requireTask(!prior?.floor || covers(response, prior.floor), 'dsh/target-changed');
                receipt = this.project(owner, command, response, grant, 'firstCall', token);
                // A discarded older running reply cannot turn accepted into proof of idleness.
                requireTask(receipt.phase !== 'accepted' || response.phase === 'accepted', 'dsh/target-changed');
            }
            else {
                receipt = this.journal.status(command);
                requireTask(receipt, 'dsh/target-changed');
            }
            projecting = false;
            return receipt;
        }
        finally {
            local.db = null;
            // A failed projection must outlive even a successful concurrent status check.
            this.finishCheck(owner, command, token, 'firstCall', !projecting);
        }
    }
    async duringStatusCheck(scope, command, token, run) {
        const local = { db: this.db };
        localChecks.set(token, local);
        let recorded = false;
        try {
            recorded = await run() === true;
        }
        finally {
            local.db = null;
            // Record first. A crash between commits leaves the exact check recoverable.
            // On interruption release the live owner only. Context changes stay blocked.
            this.finishCheck(digest(scope), command, token, 'statusCheck', recorded);
        }
    }
    finishCheck(owner, command, token, kind, release) {
        if (!this.db.isOpen)
            return;
        const finish = release ? 'DELETE FROM task_records' : `UPDATE task_records SET data=json_remove(data,'$.pid')`;
        this.db.prepare(`${finish} WHERE owner=? AND kind=? AND id=?
      AND json_extract(data,'$.token')=? AND json_extract(data,'$.commandId')=?`)
            .run(owner, kind, command.taskId, token, command.commandId);
        localChecks.delete(token);
    }
    acceptedCount(context) {
        // Pre-fix deltaStart was derived from edits alone. Never skip or replay that prefix automatically.
        if ('deltaStart' in context)
            throw new BotError('dsh/result-unknown');
        return context.acceptedCount ?? 0;
    }
    authority(task, messages) {
        return { taskId: task.taskId, grantId: task.grantId ?? 'grant_' + '0'.repeat(32), target: task.target,
            actions: task.actions, contextId: task.contextId, contextDigest: task.contextDigest, messages,
            bindingRevision: task.bindingRevision, expiresAt: task.expiresAt };
    }
    // Initial preparations and append receipts both carry the task/context pair. Early
    // databases did not create a prepared row for every appended context.
    history(owner, task, mode = 'change') {
        if (mode === 'change')
            requireTask(!this.get(owner, 'statusCheck', task.taskId)
                && !this.get(owner, 'firstCall', task.taskId), 'dsh/target-changed');
        const ids = this.db.prepare(`SELECT id FROM task_records
        WHERE owner=? AND kind='prepared' AND json_extract(data,'$.taskId')=?
      UNION SELECT json_extract(data,'$.response.contextId') AS id FROM task_records
        WHERE owner=? AND kind='receipt' AND json_extract(data,'$.response.taskId')=?
          AND json_type(data,'$.response.contextId')='text'
      UNION SELECT json_extract(data,'$.contextId') AS id FROM task_records
        WHERE owner=? AND kind='command' AND json_extract(data,'$.command.taskId')=?`)
            .all(owner, task.taskId, owner, task.taskId, owner, task.taskId);
        const phase = (kind, ref) => {
            const id = taskHash([task.taskId, kind, ref]);
            const original = this.get(owner, 'command', id);
            if (!original) {
                // An uncorroborated legacy intent cannot prove either submission or absence.
                if (this.db.prepare('SELECT 1 FROM task_commands WHERE command_id=?').get(id))
                    throw new BotError('dsh/result-unknown');
                return;
            }
            const { command, contextId } = original;
            requireTask(command.commandId === id && command.kind === kind && command.taskId === task.taskId
                && command.hostId === task.target.hostId && (kind === 'bind' || contextId === ref), 'dsh/target-changed');
            const receipt = this.journal.status(command);
            requireTask(receipt && (!receipt.sessionId || !task.target.sessionId || receipt.sessionId === task.target.sessionId), 'dsh/target-changed');
            return receipt.phase;
        };
        const binding = phase('bind', 'initial');
        if (binding && (task.target.sessionId ? binding !== 'bound' : mode !== 'send'))
            throw new BotError('dsh/result-unknown');
        const accepted = [];
        const contexts = new Set([task.contextId, ...ids.map(row => String(row.id))]);
        for (const id of contexts) {
            const context = this.get(owner, 'context', id);
            if (!context || 'deltaStart' in context)
                throw new BotError('dsh/result-unknown');
            const state = phase('message', id);
            if (!state)
                continue;
            // Only the current command can be reconciled by a status-only call.
            if (state === 'unknown' && !(mode === 'send' && id === task.contextId))
                throw new BotError('dsh/result-unknown');
            // Replacing the active context would strand the only exact status-only request.
            if (mode !== 'send' || id !== task.contextId)
                requireTask(state !== 'running' && state !== 'queued', 'dsh/target-changed');
            if (['accepted', 'queued', 'running', 'completed', 'failed', 'cancelled'].includes(state))
                accepted.push(context);
        }
        return accepted;
    }
    // A failed or pre-turn cancelled command stays submitted. The host may refuse further input on that
    // session, so the task cannot continue there without detaching and choosing a target again.
    // Check every message command of the task: an earlier context may fail or cancel after a later append.
    failedOnSession(owner, task) {
        const rows = this.db.prepare(`SELECT data FROM task_records WHERE owner=? AND kind='command'
      AND json_extract(data,'$.command.taskId')=? AND json_extract(data,'$.command.kind')='message'`).all(owner, task.taskId);
        return rows.some(row => {
            const phase = this.journal.status(JSON.parse(String(row.data)).command)?.phase;
            return phase === 'failed' || phase === 'cancelled';
        });
    }
    verifiedPrefix(scope, owner, task, evidence, mode) {
        const accepted = this.history(owner, task, mode === 'send' ? 'send' : 'change');
        const current = this.load(owner, 'context', task.contextId);
        // Verify source revisions, exact text hashes, references and constraints before skipping anything.
        const verify = (context) => {
            const length = context.messageIds.length;
            requireTask(length <= evidence.refs.length && context.digest === digest({ scope, refs: evidence.refs.slice(0, length) }), 'dsh/target-changed');
            return length;
        };
        verify(current);
        let count = 0;
        for (const prior of accepted) {
            // Repeated sends must reconstruct the original command for a status-only lookup.
            if (mode !== 'prepare' && prior.contextId === task.contextId)
                continue;
            count = Math.max(count, verify(prior));
        }
        const saved = this.acceptedCount(current);
        requireTask((mode === 'prepare' ? count >= saved : count === saved) && count < evidence.messages.length, 'dsh/target-changed');
        return count;
    }
    bindingVersion(scope, target) {
        if (!target.sessionId)
            return;
        const key = digest([scope.platformId, scope.accountId, target.hostId, target.sessionId]);
        const row = this.db.prepare('SELECT owner,task_id FROM task_bindings WHERE session_key=?').get(key);
        if (!row)
            return;
        const task = this.load(String(row.owner), 'task', String(row.task_id));
        return digest([row.owner, row.task_id, task.revision]);
    }
    claim(scope, owner, task, current, initial = current) {
        const { hostId, sessionId } = task.target;
        if (!sessionId)
            return;
        const key = digest([scope.platformId, scope.accountId, hostId, sessionId]);
        const { accountEpoch, nodeEpoch, deviceEpoch, botGrantEpoch } = scope;
        const epochs = { accountEpoch, nodeEpoch, deviceEpoch, botGrantEpoch };
        const existing = this.db.prepare('SELECT owner,task_id FROM task_bindings WHERE session_key=?').get(key);
        if (existing && (existing.owner !== owner || existing.task_id !== task.taskId)) {
            const oldOwner = String(existing.owner), oldId = String(existing.task_id);
            const prior = this.get(oldOwner, 'epochs', oldId);
            const old = this.load(oldOwner, 'task', oldId);
            // Reconstruct the old owner digest with only the epochs substituted. Never transfer
            // a claim between accounts, devices, bots, spaces, threads or different workspaces.
            requireTask(prior && digest({ ...scope, ...prior }) === oldOwner && this.now() >= old.expiresAt
                && Object.entries(epochs).every(([k, v]) => v >= prior[k])
                && digest(coordinate(old.target)) === digest(coordinate(task.target)), 'dsh/target-changed');
            this.history(oldOwner, old);
            requireTask(initial.running === false && current.running === false, "dsh/target-changed");
            old.state = 'detached';
            old.revision++;
            delete old.grantId;
            this.save(oldOwner, 'task', oldId, old);
            this.db.prepare('DELETE FROM task_bindings WHERE session_key=?').run(key);
        }
        // Keep this independent of previews: a new context or grant must not reset a pending takeover.
        if (!existing || existing.owner !== owner || existing.task_id !== task.taskId) {
            this.save(owner, 'firstWrite', task.taskId, { requireIdle: !!existing });
        }
        this.db.prepare('INSERT INTO task_bindings VALUES(?,?,?) ON CONFLICT(session_key) DO NOTHING').run(key, owner, task.taskId);
        this.save(owner, 'epochs', task.taskId, epochs);
    }
    async directory(filter, sources) {
        sources.assertAccess();
        const items = await sources.discover({ ...filter });
        sources.assertAccess();
        const candidates = items.map(item => {
            const parsed = candidateSchema.safeParse(item);
            requireTask(parsed.success, "capability/unavailable");
            return parsed.data;
        }).filter(item => item.registered && matches(item, filter));
        const keys = candidates.map(item => digest(coordinate(item)));
        requireTask(new Set(keys).size === keys.length, "dsh/target-changed");
        return candidates;
    }
    refreshTask(owner, task, sources) {
        // A host write (including bind) changes the domain-wide JSONL catalog. Keep
        // previews, takeovers and a resumed session's first write strictly pinned.
        // A lost create reply leaves only the original bind intent, which can be queried but never reissued.
        const dispatched = task.target.sessionId ? !!this.db.prepare(`SELECT 1 FROM task_records
      WHERE owner=? AND kind='command' AND json_extract(data,'$.command.taskId')=? LIMIT 1`).get(owner, task.taskId)
            : !!this.get(owner, 'command', taskHash([task.taskId, 'bind', 'initial']));
        return this.refresh(task.target, sources, dispatched);
    }
    async refresh(target, sources, dispatched = false) {
        const items = await this.directory(coordinate(target), sources);
        const current = items.find(t => t.sessionId === target.sessionId);
        const expected = dispatched && current && current.catalogRevision > target.catalogRevision
            ? { ...target, catalogRevision: current.catalogRevision } : target;
        requireTask(current && fingerprint(current) === fingerprint(expected), "dsh/target-changed");
        return current;
    }
    async evidence(scope, owner, context, sources) {
        const result = await readEvidence(scope, context.messageIds, sources);
        requireTask(result.digest === context.digest && !this.load(owner, "context", context.contextId).replacedBy, "dsh/target-changed");
        return result;
    }
    paginate(owner, items, key, limit, cursor) {
        const start = cursor ? this.load(owner, "cursor", cursor) : undefined;
        requireTask(!start || (start.key === key && this.now() < start.expiresAt), "dsh/target-changed");
        const offset = start?.offset ?? 0;
        // Leave room for the RPC envelope, route metadata and cursor. Never truncate source text.
        let bytes = 0;
        let end = offset;
        while (end < items.length && end - offset < limit) {
            bytes += Buffer.byteLength(JSON.stringify(items[end])) + 1;
            if (bytes > 224 * 1024)
                break;
            end++;
        }
        requireTask(end > offset || offset === items.length, "capability/unavailable");
        const nextCursor = end < items.length ? newId("tc") : undefined;
        if (nextCursor)
            this.save(owner, "cursor", nextCursor, { key, offset: end, expiresAt: this.now() + 300_000 });
        return { items: items.slice(offset, end), ...(nextCursor ? { nextCursor } : {}) };
    }
    async handle(input, method, args, sources) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        requireTask(args && typeof args === "object" && !Array.isArray(args) && !("method" in args), "protocol/args-invalid");
        const parsed = request.safeParse({ ...args, method });
        requireTask(parsed.success, "protocol/args-invalid");
        const req = parsed.data;
        sources.assertAccess();
        if (req.method === "bot/task/resolve") {
            const { method: _method, cursor, limit, messageIds, taskId, ...filter } = req;
            const task = taskId ? this.load(owner, "task", taskId) : undefined;
            if (task)
                requireTask(task.state !== "detached" && matches(task.target, filter), "dsh/target-changed");
            const evidence = await readEvidence(scope, messageIds, sources);
            const candidates = await this.directory(task ? coordinate(task.target) : filter, sources);
            if (task)
                this.current(owner, task);
            const matching = task ? candidates.filter(c => c.sessionId === task.target.sessionId) : candidates;
            const key = digest([filter, taskId ?? null, task?.revision ?? null, evidence.digest, matching.map(c => digest(c))]);
            const page = this.paginate(owner, matching, key, limit, cursor);
            const routes = page.items.map(target => {
                const route = { routeId: newId("route"), target, messageIds, evidence: evidence.digest,
                    expiresAt: Math.min(this.now() + 300_000, target.expiresAt ?? Infinity),
                    ...(task ? { taskId: task.taskId, taskRevision: task.revision } : {}) };
                this.save(owner, "route", route.routeId, route);
                return { routeId: route.routeId, target, action: target.sessionId ? "resume" : "create", expiresAt: route.expiresAt };
            });
            const first = matching[0];
            const reason = matching.length > 1 ? "ambiguous" : !first ? "unavailable" : !first.online ? "offline"
                : first.archived || !first.enforceableActions.length || (first.expiresAt ?? Infinity) <= this.now() ? "unavailable" : "ready";
            return { routes, reason, ...(task ? { revision: task.revision, state: task.state } : {}), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
        }
        if (req.method === "bot/task/context/read") {
            const context = this.load(owner, "context", req.contextId);
            const route = this.load(owner, "route", context.routeId);
            await this.refresh(route.target, sources);
            const evidence = await this.evidence(scope, owner, context, sources);
            requireTask(this.now() < route.expiresAt, "dsh/target-changed");
            return { ...this.paginate(owner, evidence.messages, digest([context.contextId, context.digest]), req.limit, req.cursor),
                digest: context.digest, revision: context.revision, deniedActions: evidence.deniedActions };
        }
        const hash = digest(req);
        const prior = () => {
            const row = this.get(owner, "receipt", req.operationId);
            requireTask(!row || row.hash === hash, "turn/request-id-conflict");
            return row?.response;
        };
        const commit = (apply) => this.atomic(() => {
            sources.assertAccess();
            const replay = prior();
            if (replay)
                return replay;
            const response = apply();
            this.save(owner, "receipt", req.operationId, { hash, response });
            return response;
        });
        const replay = prior();
        if (req.method === "bot/task/detach") {
            return commit(() => {
                const task = this.load(owner, "task", req.taskId);
                requireTask(task.revision === req.expectedRevision && task.state !== "detached", "dsh/target-changed");
                this.history(owner, task);
                this.db.prepare("DELETE FROM task_bindings WHERE owner=? AND task_id=?").run(owner, task.taskId);
                task.state = "detached";
                delete task.grantId;
                task.revision++;
                this.save(owner, "task", task.taskId, task);
                return { taskId: task.taskId, state: task.state, revision: task.revision };
            });
        }
        if (req.method === "bot/task/message") {
            const task = this.load(owner, "task", req.taskId);
            requireTask(task.target.sessionId && (task.state === "authorized" || (replay && task.state === "review-required")));
            const context = this.load(owner, "context", task.contextId);
            await this.refreshTask(owner, task, sources);
            const ids = replay ? context.messageIds : [...context.messageIds, ...req.messageIds];
            requireTask(ids.length <= 200, "protocol/args-invalid");
            const evidence = await readSources(scope, ids, sources);
            this.current(owner, task);
            requireTask(!this.load(owner, "context", context.contextId).replacedBy && this.now() < task.expiresAt, "dsh/target-changed");
            usable(task.target, task.actions, this.now());
            if (replay) {
                validateReplies(evidence.messages);
                requireTask(task.contextId === replay.contextId && task.contextDigest === evidence.digest, "dsh/target-changed");
                return replay;
            }
            requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
            const start = context.messageIds.length;
            const delta = evidence.messages.slice(start);
            requireTask(task.revision === req.expectedRevision && task.contextDigest === digest({ scope, refs: evidence.refs.slice(0, start) }), "dsh/target-changed");
            requireTask(delta.every(m => m.source === "human" && m.text.trim()));
            const requested = req.actions ?? task.actions;
            requireTask(new Set(requested).size === requested.length && requested.every(a => task.actions.includes(a)));
            const restrictions = delta.flatMap(m => m.deniedActions ?? []);
            if (restrictions.length) {
                // Commit independently: a rejected answer or a concurrent status check must
                // never re-enable a denied action. Keep the original status payload intact.
                this.atomic(() => {
                    sources.assertAccess();
                    this.current(owner, task);
                    requireTask(!this.load(owner, 'context', context.contextId).replacedBy && this.now() < task.expiresAt, 'dsh/target-changed');
                    this.saveRestrictions(owner, task.taskId, delta, restrictions);
                });
            }
            validateReplies(evidence.messages);
            return commit(() => {
                this.current(owner, task);
                requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
                // Check every direct append even if a newer source revision omits deniedActions.
                for (const m of delta)
                    this.checkRestrictionSource(owner, task.taskId, m);
                const denied = new Set([...evidence.deniedActions, ...this.restrictions(owner, task.taskId)]);
                const actions = requested.filter(a => !denied.has(a));
                const priorStart = this.verifiedPrefix(scope, owner, task, evidence, 'confirm');
                const previous = this.authority(task, evidence.messages.slice(priorStart, start));
                const { command } = encodeTaskCommand(scope, previous, 'message');
                const receipt = this.journal.status(command);
                if (receipt && !['accepted', 'queued', 'running', 'completed'].includes(receipt.phase)) {
                    throw new BotError('dsh/result-unknown');
                }
                const acceptedCount = receipt ? start : priorStart;
                const next = { contextId: newId("ctx"), routeId: context.routeId, messageIds: ids,
                    digest: evidence.digest, revision: context.revision + 1, acceptedCount };
                this.save(owner, "context", next.contextId, next);
                this.save(owner, "prepared", next.contextId, { taskId: task.taskId });
                this.save(owner, "context", context.contextId, { ...context, replacedBy: next.contextId });
                task.contextId = next.contextId;
                task.contextDigest = next.digest;
                task.revision++;
                task.actions = actions;
                preflightMessage(scope, this.authority(task, evidence.messages.slice(acceptedCount)));
                if (!actions.length || delta.some(m => m.supersedes)) {
                    task.state = "review-required";
                    delete task.grantId;
                }
                this.save(owner, "task", task.taskId, task);
                return { taskId: task.taskId, contextId: next.contextId, revision: task.revision, state: task.state, actions, contextDigest: next.digest };
            });
        }
        if (req.method === "bot/task/confirm") {
            const task = this.load(owner, "task", req.taskId);
            requireTask(task.previewId === req.previewId && task.digest === req.digest, "dsh/target-changed");
            const context = this.load(owner, "context", task.contextId);
            const priorBinding = this.bindingVersion(scope, task.target);
            const initial = await this.refresh(task.target, sources);
            const evidence = await this.evidence(scope, owner, context, sources);
            const current = task.target.sessionId && req.decision === 'allow' && !replay ? await this.refresh(task.target, sources) : initial;
            this.current(owner, task);
            requireTask(this.now() < task.expiresAt && task.state !== "detached", "dsh/target-changed");
            if (replay) {
                requireTask(task.revision === replay.revision && task.state === replay.state, "dsh/target-changed");
                return replay;
            }
            return commit(() => {
                this.current(owner, task);
                requireTask(task.state === "confirming", "dsh/target-changed");
                if (req.decision === "allow") {
                    requireTask(!this.failedOnSession(owner, task), 'dsh/target-changed');
                    requireTask(this.bindingVersion(scope, task.target) === priorBinding, 'dsh/target-changed');
                    requireTask(!this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
                    requireTask(!task.actions.some(action => this.restrictions(owner, task.taskId).includes(action)));
                    usable(task.target, task.actions, this.now());
                    this.verifiedPrefix(scope, owner, task, evidence, 'confirm');
                    task.grantId = newId("grant");
                    preflightMessage(scope, this.authority(task, evidence.messages.slice(this.acceptedCount(context))));
                    this.claim(scope, owner, task, current, initial);
                    task.state = "authorized";
                }
                else
                    task.state = "denied";
                task.revision++;
                this.save(owner, "task", task.taskId, task);
                return { taskId: task.taskId, state: task.state, revision: task.revision, ...(task.grantId ? { grantId: task.grantId } : {}) };
            });
        }
        const priorContext = req.method === "bot/task/context/build" ? undefined : this.load(owner, "context", req.contextId);
        const route = this.load(owner, "route", req.method === "bot/task/context/revise" ? priorContext.routeId : req.routeId);
        await this.refresh(route.target, sources);
        if (req.method === "bot/task/prepare") {
            const context = priorContext;
            requireTask(context.routeId === route.routeId, "dsh/target-changed");
            const evidence = await this.evidence(scope, owner, context, sources);
            const actions = req.actions;
            requireTask(new Set(actions).size === actions.length && !actions.some(action => evidence.deniedActions.includes(action)));
            usable(route.target, actions, this.now());
            requireTask(this.now() < route.expiresAt, "dsh/target-changed");
            if (replay) {
                const task = this.load(owner, "task", String(replay.taskId));
                requireTask(task.previewId === replay.previewId && task.state !== "detached", "dsh/target-changed");
                return replay;
            }
            return commit(() => {
                const previous = route.taskId ? this.load(owner, "task", route.taskId) : undefined;
                requireTask(previous?.revision === route.taskRevision && !this.get(owner, "prepared", context.contextId), "dsh/target-changed");
                if (previous) {
                    requireTask(!this.failedOnSession(owner, previous), 'dsh/target-changed');
                    for (const action of this.restrictions(owner, previous.taskId)) {
                        requireTask(!actions.includes(action));
                        if (!evidence.deniedActions.includes(action))
                            evidence.deniedActions.push(action);
                    }
                    context.acceptedCount = this.verifiedPrefix(scope, owner, previous, evidence, 'prepare');
                    this.save(owner, 'context', context.contextId, context);
                }
                const preview = { taskId: previous?.taskId ?? newId("task"), previewId: newId("preview"), target: route.target,
                    actions, contextId: context.contextId, contextDigest: context.digest, expiresAt: route.expiresAt,
                    bindingRevision: previous?.bindingRevision ?? 1, revision: (previous?.revision ?? 0) + 1 };
                const task = { ...preview, state: "confirming", digest: digest([scope, preview, evidence.deniedActions]) };
                this.save(owner, "task", task.taskId, task);
                preflightMessage(scope, this.authority(task, evidence.messages.slice(this.acceptedCount(context))));
                this.save(owner, "prepared", context.contextId, { taskId: task.taskId });
                return { ...task, deniedActions: evidence.deniedActions };
            });
        }
        const evidence = await readEvidence(scope, req.messageIds, sources);
        requireTask(this.now() < route.expiresAt, "dsh/target-changed");
        if (replay) {
            const context = this.load(owner, "context", String(replay.contextId));
            requireTask(!context.replacedBy && context.digest === evidence.digest, "dsh/target-changed");
            return replay;
        }
        return commit(() => {
            if (req.method === "bot/task/context/revise") {
                const previous = this.load(owner, "context", req.contextId);
                requireTask(!previous.replacedBy && previous.revision === req.expectedRevision, "dsh/target-changed");
                const prepared = this.get(owner, 'prepared', previous.contextId);
                const bound = prepared?.taskId ?? this.db.prepare(`SELECT id FROM task_records WHERE owner=? AND kind='task'
          AND json_extract(data,'$.contextId')=?`).get(owner, previous.contextId)?.id;
                if (bound)
                    this.history(owner, this.load(owner, 'task', String(bound)));
                this.acceptedCount(previous);
            }
            else
                requireTask(evidence.digest === route.evidence, "dsh/target-changed");
            const context = { contextId: newId("ctx"), routeId: route.routeId, messageIds: req.messageIds,
                digest: evidence.digest, revision: (priorContext?.revision ?? 0) + 1 };
            if (priorContext)
                this.save(owner, "context", priorContext.contextId, { ...priorContext, replacedBy: context.contextId });
            this.save(owner, "context", context.contextId, context);
            return { contextId: context.contextId, digest: context.digest, revision: context.revision, missing: [] };
        });
    }
    async verifyTask(input, id, sources, mode) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        sources.assertAccess();
        const task = this.load(owner, "task", id);
        requireTask((task.state === "authorized" || (mode === 'send' && task.state === "created")) && task.grantId);
        const context = this.load(owner, "context", task.contextId);
        const result = await this.evidence(scope, owner, context, sources);
        const target = await this.refreshTask(owner, task, sources);
        requireTask(!this.load(owner, 'context', task.contextId).replacedBy, 'dsh/target-changed');
        this.current(owner, task);
        requireTask(task.contextDigest === result.digest && this.now() < task.expiresAt);
        usable(target, task.actions, this.now());
        return { scope, owner, task, result, target };
    }
    // Reconstruct the original payload from verified sources. No claim, first-write guard or intent creation.
    async withStatus(input, ref, sources, operation, run) {
        const { scope, owner, task, result, target } = await this.verifyTask(input, ref.taskId, sources, 'status');
        const check = () => this.checkSnapshot(owner, task, result.messages, target, sources);
        const verify = () => {
            const count = this.verifiedPrefix(scope, owner, task, result, 'send');
            const grant = this.authority(task, result.messages.slice(count));
            const { command } = encodeTaskCommand(scope, grant, task.target.sessionId ? 'message' : 'bind');
            requireTask(command.commandId === ref.commandId, 'dsh/target-changed');
            const receipt = this.journal.status(command);
            requireTask(receipt && receipt.requestId === ref.requestId, 'dsh/target-changed');
            requireTask(command.kind !== 'message' || receipt.phase === 'unknown' || receipt.sessionId === grant.target.sessionId, 'dsh/target-changed');
            check();
            return run(scope, grant, command, receipt, check);
        };
        // Only acquisition needs a transaction. The durable check pins the task while
        // TaskJournal.record performs its own autocommit compare-and-swap.
        return operation === 'acquire' ? this.atomic(verify) : verify();
    }
    statusCommand(input, ref, sources) {
        return this.withStatus(input, ref, sources, 'acquire', (scope, grant, command, receipt, check) => ({
            command, receipt, check, token: this.checkCurrentGrant(scope, grant, command),
        }));
    }
    recordStatus(input, ref, sources, token, reply) {
        return this.withStatus(input, ref, sources, 'record', (scope, grant, command) => {
            const owner = digest(scope);
            const check = this.get(owner, 'statusCheck', command.taskId);
            requireTask(check?.token === token && check.commandId === command.commandId && check.contextId === grant.contextId
                && reply.requestId === ref.requestId, 'dsh/target-changed');
            const first = this.get(owner, 'firstCall', command.taskId);
            if (command.kind === 'message' && ((reply.phase === 'accepted' && (check.requireProgress || first?.requireProgress))
                || (check.floor && !covers(reply, check.floor)) || (first?.floor && !covers(reply, first.floor)))) {
                requireTask(reply.sessionId === grant.target.sessionId, 'dsh/target-changed');
                return;
            }
            const saved = this.project(owner, command, reply, grant, 'statusCheck', token);
            return saved.phase === reply.phase && saved.sourceSeq === reply.sourceSeq ? saved : undefined;
        });
    }
    async authorized(input, id, sources) {
        const { scope, owner, task, result, target } = await this.verifyTask(input, id, sources, 'send');
        if (task.state === "created") {
            this.atomic(() => {
                this.checkSnapshot(owner, task, result.messages, target, sources);
                this.claim(scope, owner, task, target);
                task.state = 'authorized';
                task.revision++;
                this.save(owner, "task", task.taskId, task);
            });
        }
        const count = this.verifiedPrefix(scope, owner, task, result, 'send');
        // Presentation metadata may have changed. Replays must hash the original confirmed payload.
        const grant = this.authority(task, result.messages.slice(count));
        if (task.target.sessionId && !this.journal.status(encodeTaskCommand(scope, grant, 'message').command)) {
            requireTask(!task.actions.some(action => this.restrictions(owner, id).includes(action)));
            const guard = this.get(owner, 'firstWrite', id);
            // Pre-upgrade bindings have no origin marker. Require positive idle evidence for the first write.
            if (guard?.requireIdle ?? (count === 0))
                requireTask(target.running === false, 'dsh/target-changed');
        }
        this.snapshots.set(grant, () => this.checkSnapshot(owner, task, result.messages, target, sources));
        return grant;
    }
    /** Persist the host's creation receipt before attempting any further discovery or submission. */
    async recordBinding(input, authority, sessionId, sources) {
        const scope = scopeSchema.parse(input);
        const owner = digest(scope);
        requireTask(taskId.safeParse(sessionId).success, "protocol/args-invalid");
        const task = this.atomic(() => {
            sources.assertAccess();
            const t = this.load(owner, "task", authority.taskId);
            requireTask(this.now() < t.expiresAt && !this.load(owner, 'context', t.contextId).replacedBy, 'dsh/target-changed');
            requireTask(!this.get(owner, 'statusCheck', t.taskId) && !this.get(owner, 'firstCall', t.taskId), 'dsh/target-changed');
            const { command } = encodeTaskCommand(scope, authority, 'bind');
            const receipt = this.journal.status(command);
            requireTask(!authority.target.sessionId && receipt?.phase === 'bound' && receipt.sessionId === sessionId
                && this.bindingVerified(command, receipt), 'dsh/target-changed');
            this.history(owner, t, 'send');
            this.checkGrantSnapshot(authority);
            requireTask(t.grantId === authority.grantId && t.contextDigest === authority.contextDigest);
            if (t.target.sessionId) {
                requireTask(t.target.sessionId === sessionId, "dsh/target-changed");
                return t;
            }
            requireTask(t.state === "authorized" && t.bindingRevision === authority.bindingRevision);
            t.target = { ...t.target, sessionId };
            t.bindingRevision++;
            t.revision++;
            t.state = "created";
            this.save(owner, "task", t.taskId, t);
            return t;
        });
        return this.authorized(scope, task.taskId, sources);
    }
}

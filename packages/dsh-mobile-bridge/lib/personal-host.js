import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { BridgeError } from '@dsh-mobile/protocol';
import { snapshotTaskSession, traceTaskInput } from "./task-host-trace.js";
import { sha256Hex } from "./platform-http.js";
import { personalWorkspace } from "./personal-workspace.js";
import { exchangePanel } from "./personal-panel.js";
function known(ok) {
    if (!ok)
        throw new BridgeError('operation/unknown');
}
function physical(path) {
    const root = realpathSync.native(path);
    const stat = statSync(root, { bigint: true });
    known(stat.isDirectory());
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}
function terminal(reason) {
    switch (reason?.kind) {
        case 'completed': return 'completed';
        case 'aborted': return 'stopped';
        case 'blocked':
        case 'interrupted':
        case 'error': return 'failed';
        default: return 'unknown';
    }
}
/** Durable intent precedes the host call. Losing the response never grants another create or send. */
export class PersonalHost {
    db;
    dispatching = new Set();
    constructor(dataDir) {
        this.db = new DatabaseSync(join(dataDir, 'personal-host.sqlite'), { timeout: 500 });
        this.db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS personal_intents (
        id TEXT PRIMARY KEY, subject TEXT NOT NULL, digest TEXT NOT NULL, result TEXT
      ) STRICT`);
    }
    close() { this.db.close(); }
    reserve(id, subject, digest) {
        const result = this.db.prepare('INSERT OR IGNORE INTO personal_intents(id,subject,digest) VALUES(?,?,?)').run(id, subject, digest);
        known(result.changes === 1);
    }
    async control(scope, grant, request, deps) {
        const { sessions, workspaces, authorize, controller } = deps;
        authorize();
        const key = (action, id) => sha256Hex(JSON.stringify([scope, grant.botId, action, id]));
        if (request.action === 'workspace')
            return personalWorkspace(grant, request, workspaces, authorize);
        if (request.action === 'open') {
            const { workspaceId, requestId } = request;
            const path = workspaces.pathFor(workspaceId);
            if (!path)
                throw new BridgeError('workspace/not-found');
            const stamp = physical(path);
            const id = key('open', requestId);
            const existing = this.db.prepare('SELECT subject,result FROM personal_intents WHERE id=?').get(id);
            if (existing) {
                known(existing.subject === workspaceId && typeof existing.result === 'string' && workspaces.workspaceIdFor(existing.result) === workspaceId);
                return { workspaceId, sessionId: existing.result };
            }
            const previous = workspaces.ownershipIndex();
            this.reserve(id, workspaceId, stamp);
            const { sessionId } = await sessions.create({ workspaceId }, true, authorize);
            authorize();
            known(!previous.has(sessionId) && workspaces.workspaceIdFor(sessionId) === workspaceId
                && workspaces.pathFor(workspaceId) === path && physical(path) === stamp);
            this.db.prepare('UPDATE personal_intents SET result=? WHERE id=?').run(sessionId, id);
            return { workspaceId, sessionId };
        }
        const { sessionId } = request;
        const workspaceId = workspaces.workspaceIdFor(sessionId);
        const path = workspaceId && workspaces.pathFor(workspaceId);
        if (!workspaceId || !path || workspaces.archivedSessionIds().includes(sessionId))
            throw new BridgeError('session/not-found');
        const stamp = physical(path);
        const target = await sessions.resolveAgent(sessionId);
        authorize();
        const session = target.session;
        const signal = AbortSignal.timeout(5000);
        const { items } = await controller.list({}, signal);
        authorize();
        const projections = await controller.projections({ sessionId }, signal);
        authorize();
        const sample = await controller.state({ sessionId }, signal);
        authorize();
        const events = snapshotTaskSession(session, sessionId);
        const stillCurrent = () => {
            authorize();
            known(deps.agent(sessionId) === target && target.session === session && session.id === sessionId
                && workspaces.workspaceIdFor(sessionId) === workspaceId && !workspaces.archivedSessionIds().includes(sessionId)
                && workspaces.pathFor(workspaceId) === path && physical(path) === stamp && session.header?.cwd === path
                && projections.values && (projections.values.workingDirectory ?? path) === path
                && projections.asOfSeq === sample.cursor && sample.cursor === session.seq - 1);
        };
        stillCurrent();
        known(events && sample.active === true && Array.isArray(sample.queue) && Array.isArray(sample.pendingInput)
            && (target.status === 'idle' || target.status === 'running') && sample.running === (target.status === 'running')
            && sample.queue.length === target.inbox.nextTurn.length + target.inbox.nextStep.length);
        const nativePending = sample.queue.length > 0;
        const waiting = sample.pendingInput.length > 0 || deps.pending(sessionId);
        const busy = () => items.some(row => {
            if (row.sessionId === sessionId || typeof row.sessionId !== 'string')
                return false;
            const other = deps.agent(row.sessionId);
            if (!row.running && other?.status !== 'running' && !other?.inbox.nextStep.length && !other?.inbox.nextTurn.length)
                return false;
            const id = workspaces.workspaceIdFor(row.sessionId);
            const otherPath = (id && workspaces.pathFor(id)) || row.cwd;
            return !otherPath || typeof otherPath !== 'string' || physical(otherPath) === stamp;
        });
        const last = events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end');
        let state = waiting ? 'waiting' : sample.running ? 'running' : busy() ? 'conflict'
            : !last ? 'idle' : last.type === 'turn/end' ? terminal(last.data.reason) : 'unknown';
        const cursor = sha256Hex(JSON.stringify([scope, grant.botId, workspaceId, stamp, sessionId, sample.cursor, state, nativePending, last]));
        if (request.action === 'observe') {
            const interrupted = events.findLast(e => e.type === 'turn/end' && terminal(e.data.reason) !== 'completed');
            const observation = { state, nativePending, cursor,
                interruption: sha256Hex(JSON.stringify(interrupted ?? null)),
                location: sha256Hex(JSON.stringify([workspaceId, stamp])) };
            if (request.requestId) {
                const id = key('send', request.requestId);
                const prior = this.db.prepare('SELECT subject,digest FROM personal_intents WHERE id=?').get(id);
                const trace = prior?.subject === sessionId && typeof prior.digest === 'string'
                    ? traceTaskInput(events, `personal_${id}`, prior.digest, session.inheritedEventCount) : undefined;
                if (!trace || trace.status === 'corrupted' || trace.status === 'missing')
                    observation.state = 'unknown';
                else {
                    observation.requestId = request.requestId;
                    if (trace.status === 'completed' || trace.status === 'failed' || trace.status === 'cancelled') {
                        known(await deps.flush(session) === true);
                        stillCurrent();
                        if (trace.status === 'completed')
                            observation.completedId = request.requestId;
                        else
                            observation.endedId = request.requestId;
                    }
                    else if (!(sample.running || nativePending || waiting))
                        observation.state = 'unknown';
                }
            }
            if (request.view && request.view.hostId !== grant.hostId)
                throw new BridgeError('permission/denied');
            const command = exchangePanel(scope, grant.botId, sessionId, request.view, request.ack);
            return { observation, ...(command ? { command } : {}) };
        }
        if (request.cursor !== cursor)
            throw new BridgeError('operation/unknown');
        if (request.action === 'stop') {
            known(sample.running);
            await sessions.cancel({ sessionId }, stillCurrent);
            return { accepted: true };
        }
        if (waiting || nativePending || sample.running || state === 'unknown' || state === 'conflict' || this.dispatching.has(stamp)) {
            throw new BridgeError('session/agent-busy');
        }
        if (!deps.approval(session))
            throw new BridgeError('permission/denied');
        const id = key('send', request.requestId);
        const rpcId = `personal_${id}`;
        const digest = sha256Hex(request.text);
        known(traceTaskInput(events, rpcId, digest, session.inheritedEventCount).status === 'missing');
        this.dispatching.add(stamp);
        try {
            stillCurrent();
            this.reserve(id, sessionId, digest);
            await sessions.prompt({ sessionId, requestId: rpcId, mode: 'queue', content: [{ type: 'text', text: request.text }] }, authorize);
            return { accepted: true };
        }
        finally {
            this.dispatching.delete(stamp);
        }
    }
}

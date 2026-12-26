import { createHash } from 'node:crypto';
import { BOT_CAP_PERSONAL, BOT_DEFAULT_LIMITS, BotError, parsePersonalHostReply, parsePersonalRequest, parsePersonalView, } from '@dsh-mobile/protocol';
const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const owner = (s) => [s.nodeId, s.botId, s.accountId];
const keyFor = (s, t) => hash(...owner(s), t.hostId, t.sessionId);
const identity = (s) => JSON.stringify([s.loginSessionId, s.registrationId, s.deviceId,
    s.deviceKeyFingerprint, s.authEpoch, s.loginAbsoluteExpiresAt, s.scope.personalDefinitionRevision]);
// Project the authenticated fields explicitly. A session can carry callbacks and unrelated UI payloads.
function queueActor(s) {
    const { nodeId, botId, accountId, registrationId, deviceId, loginSessionId, deviceKeyFingerprint, leaseId, bindingId, authEpoch, leaseExpiresAt, loginAbsoluteExpiresAt, scope, context } = s;
    return { nodeId, botId, accountId, registrationId, deviceId, loginSessionId, deviceKeyFingerprint, leaseId,
        bindingId, authEpoch, leaseExpiresAt, loginAbsoluteExpiresAt, scope,
        context: { ...context, activeTurn: null, pendingConfirmations: [] } };
}
const changed = () => new BotError('dsh/target-changed');
const unknown = () => new BotError('dsh/result-unknown');
const pause = (v, reason) => { v.paused = true; v.reason = reason; };
const pending = (v) => v.items[0]?.state === 'waiting' ? undefined : v.items[0];
// Only the consumer creates an identity for a single sealed request. It cannot survive serialization.
const authorized = new WeakMap();
export function isPersonalQueueActor(actor, hostId, request, epoch) {
    const entry = authorized.get(actor);
    return !!entry && (hostId === undefined || hostId === entry.hostId)
        && (request === undefined || (request === entry.request && entry.epoch === epoch));
}
/** A queue is local to the authenticated owner and a single bot-v1 host session. */
export class PersonalQueue {
    /** Synchronous ledger projection in the queue transaction. Never send notifications here. */
    onObservation;
    db;
    dispatch;
    shutdown = new AbortController();
    jobs = new Map();
    get hasActiveJob() { return this.jobs.size > 0; }
    timer;
    constructor(db) {
        this.db = db;
        db.exec(`CREATE TABLE IF NOT EXISTS personal_queues (
      id TEXT PRIMARY KEY, bot TEXT NOT NULL, account TEXT NOT NULL, data TEXT NOT NULL, wake INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS personal_wake ON personal_queues(wake);
    CREATE TABLE IF NOT EXISTS personal_receipts (
      owner TEXT NOT NULL, kind TEXT NOT NULL, intent TEXT NOT NULL, digest TEXT NOT NULL,
      queue TEXT NOT NULL REFERENCES personal_queues(id) ON DELETE CASCADE,
      PRIMARY KEY(owner, kind, intent)
    ) STRICT;`);
    }
    attach(dispatch) { this.dispatch = dispatch; }
    purge(bot, account) {
        this.db.prepare('DELETE FROM personal_queues WHERE account=? AND (? IS NULL OR bot=?)').run(account, bot, bot);
    }
    epoch(actor, hostId) {
        if (this.shutdown.signal.aborted || !this.dispatch || actor.groupScope || !actor.context.personal
            || !actor.context.negotiatedCaps.includes(BOT_CAP_PERSONAL) || !actor.context.dshDispatch
            || !actor.scope.permissions.dshDispatch)
            throw new BotError('permission/denied');
        const epoch = this.dispatch.personalEpoch(actor, hostId);
        if (!epoch)
            throw new BotError('permission/denied');
        return epoch;
    }
    read(id) {
        const row = this.db.prepare('SELECT data FROM personal_queues WHERE id=?').get(id);
        if (!row)
            return;
        const q = JSON.parse(String(row.data));
        if (!parsePersonalView(q.view) || id !== keyFor(q.actor, q.view)
            || q.view.items.slice(1).some(i => i.state !== 'waiting'))
            throw unknown();
        return q;
    }
    // No await between reading a revision, claiming an intent and sealing its new state.
    transaction(fn) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const result = fn();
            this.db.exec('COMMIT');
            return result;
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }
    save(id, q, wake = Date.now()) {
        // Reserve space for state transitions, the RPC envelope and the observation cursor.
        if (!parsePersonalView(q.view) || Buffer.byteLength(JSON.stringify(q.view.items)) > BOT_DEFAULT_LIMITS.maxFrameBytes - 8192) {
            throw new BotError('protocol/args-invalid');
        }
        this.db.prepare(`INSERT INTO personal_queues VALUES(?,?,?,?,?) ON CONFLICT(id)
      DO UPDATE SET data=excluded.data, wake=excluded.wake`).run(id, q.actor.botId, q.actor.accountId, JSON.stringify(q), wake);
    }
    receipt(q, kind, intent, digest) {
        const params = [hash(...owner(q.actor)), kind, intent];
        const row = this.db.prepare('SELECT digest FROM personal_receipts WHERE owner=? AND kind=? AND intent=?').get(...params);
        if (row) {
            if (row.digest !== digest)
                throw new BotError('turn/request-id-conflict');
            return false;
        }
        this.db.prepare('INSERT INTO personal_receipts VALUES(?,?,?,?,?)').run(...params, digest, keyFor(q.actor, q.view));
        return true;
    }
    observe(q, itemId, phase) {
        const origin = q.origins?.find(o => o.itemId === itemId);
        if (!origin || origin.phase === phase)
            return;
        origin.phase = phase;
        origin.revision++;
        this.onObservation?.(structuredClone(origin));
        if (phase === 'removed' || phase === 'turn_end' || phase === 'interrupted') {
            q.origins = q.origins.filter(o => o !== origin);
        }
    }
    apply(q, request, actor, sourceTurnId) {
        const v = q.view;
        if (request.action === 'list')
            return;
        if (request.action === 'enqueue') {
            if (!this.receipt(q, 'app', request.id, hash(v.hostId, v.sessionId, request.text)))
                return;
            v.items = [...v.items, { id: request.id, text: request.text, state: 'waiting' }];
            if (this.onObservation && sourceTurnId && actor?.scope.threadId && actor.authEpoch && actor.scope.botGrantEpoch
                && request.id === hash('personal', actor.accountId, actor.botId, sourceTurnId)) {
                const origin = { nodeId: actor.nodeId, botId: actor.botId, accountId: actor.accountId,
                    threadId: actor.scope.threadId, sourceTurnId, sourceMessageId: `user:${sourceTurnId}`,
                    authEpoch: actor.authEpoch, botGrantEpoch: actor.scope.botGrantEpoch, hostId: v.hostId, sessionId: v.sessionId,
                    itemId: request.id, requestId: hash(keyFor(actor, v), request.id), epoch: q.epoch, revision: 1, phase: 'waiting' };
                (q.origins ??= []).push(origin);
                this.onObservation(structuredClone(origin));
            }
        }
        else {
            if (request.revision !== v.revision)
                throw changed();
            switch (request.action) {
                case 'edit':
                case 'remove': {
                    const item = v.items.find(i => i.id === request.id);
                    if (item?.state !== 'waiting')
                        throw changed();
                    // An edit breaks the link to the original human message.
                    if (request.action === 'remove' || request.text !== item.text)
                        this.observe(q, item.id, 'removed');
                    if (request.action === 'edit')
                        item.text = request.text;
                    else
                        v.items = v.items.filter(i => i !== item);
                    break;
                }
                case 'clear':
                    for (const item of v.items)
                        if (item.state === 'waiting')
                            this.observe(q, item.id, 'removed');
                    v.items = v.items.filter(i => i.state !== 'waiting');
                    break;
                case 'pause':
                    pause(v, 'paused');
                    break;
                case 'resume':
                    if (!v.paused || pending(v)?.state === 'unknown' || v.state === 'unknown' || v.state === 'conflict')
                        throw unknown();
                    v.paused = false;
                    v.reason = '';
                    q.resumed = q.cursor;
                    break;
                case 'stop':
                    if (v.state !== 'running' || !q.cursor)
                        throw changed();
                    pause(v, 'paused');
                    break;
            }
        }
        v.revision++;
    }
    async request(actor, args, signal, sourceTurnId) {
        const request = parsePersonalRequest(args);
        if (!request)
            throw new BotError('protocol/args-invalid');
        signal?.throwIfAborted();
        const { hostId, sessionId } = request;
        const id = keyFor(actor, request);
        const epoch = this.epoch(actor, hostId);
        const q = this.transaction(() => {
            let current = this.read(id);
            if (!current) {
                if (request.action !== 'enqueue' && request.action !== 'list')
                    throw changed();
                current = { actor: queueActor(actor), epoch, view: { hostId, sessionId, revision: 1, paused: false, reason: '', items: [] } };
                this.save(id, current); // Insert the parent row before creating an intent receipt.
            }
            if (current.epoch !== epoch)
                throw changed();
            if (identity(current.actor) !== identity(actor)) {
                // A new login may inspect the original request. Never silently resume its pending work.
                if (request.action !== 'list')
                    throw changed();
                if (current.view.items.length)
                    pause(current.view, 'authorization');
                current.view.revision++;
                current.actor = queueActor(actor);
            }
            this.apply(current, request, actor, sourceTurnId);
            this.save(id, current);
            return current;
        });
        if (request.action === 'stop') {
            q.actor = actor;
            const head = pending(q.view);
            const requestId = head && hash(id, head.id);
            const live = await this.call(q, { action: 'observe', botId: actor.botId, sessionId,
                ...(requestId ? { requestId } : {}) }, signal);
            if (!('observation' in live))
                throw unknown();
            const { state, cursor, nativePending, requestId: observed, completedId, endedId, location, interruption } = live.observation;
            if (state !== 'running' || cursor !== q.cursor || nativePending || observed !== requestId
                || completedId || endedId || location !== q.location || interruption !== q.interruption
                || this.read(id)?.view.revision !== q.view.revision)
                throw changed();
            const result = await this.call(q, { action: 'stop', botId: actor.botId, sessionId, cursor: q.cursor }, signal);
            if (!('accepted' in result))
                throw unknown();
        }
        if (request.action === 'list')
            await this.poll(id);
        if (epoch !== this.epoch(actor, hostId))
            throw changed();
        const latest = this.read(id);
        if (!latest || latest.epoch !== epoch)
            throw changed();
        return latest.view;
    }
    async background(q, request) {
        const actor = q.actor;
        authorized.set(actor, { hostId: q.view.hostId, request, epoch: q.epoch });
        try {
            return await this.call(q, request);
        }
        finally {
            authorized.delete(actor);
        }
    }
    async call(q, request, signal) {
        const signals = [this.shutdown.signal, AbortSignal.timeout(15000)];
        if (signal)
            signals.push(signal);
        const combined = AbortSignal.any(signals);
        combined.throwIfAborted();
        if (q.epoch !== this.epoch(q.actor, q.view.hostId))
            throw changed();
        const reply = parsePersonalHostReply(await this.dispatch.personal(q.actor, q.view.hostId, request, combined, q.epoch));
        combined.throwIfAborted();
        if (!reply || q.epoch !== this.epoch(q.actor, q.view.hostId))
            throw unknown();
        return reply;
    }
    reconcile(q, observation, requestId) {
        const { state, cursor, nativePending, completedId, endedId } = observation;
        const v = q.view;
        const head = pending(v);
        const previous = v.state;
        v.state = state;
        if (q.location && observation.location !== q.location)
            throw changed();
        if (q.interruption && observation.interruption !== q.interruption)
            pause(v, 'interrupted');
        if (observation.location)
            q.location = observation.location;
        if (observation.interruption)
            q.interruption = observation.interruption;
        q.cursor = cursor;
        if (q.resumed !== cursor)
            delete q.resumed;
        if (head) {
            if (!requestId || observation.requestId !== requestId || (completedId && endedId)
                || (completedId && completedId !== requestId) || (endedId && endedId !== requestId))
                throw unknown();
            if (completedId === requestId || endedId === requestId) {
                this.observe(q, head.id, completedId ? 'turn_end' : 'interrupted');
                v.items = v.items.slice(1);
                if (endedId)
                    pause(v, 'stopped');
            }
            else if (state !== 'running' && state !== 'waiting') {
                head.state = 'unknown';
                this.observe(q, head.id, 'unknown');
                pause(v, 'unknown');
            }
            else if (state === 'running')
                this.observe(q, head.id, 'running');
        }
        if (state === 'unknown' || state === 'conflict')
            pause(v, state);
        if ((state === 'stopped' || state === 'failed') && !q.resumed)
            pause(v, state);
        if (state === 'idle' && previous && previous !== 'idle' && previous !== 'unknown')
            pause(v, 'unknown');
        return !v.paused && !nativePending && !head && v.items.length > 0
            && (state === 'idle' || state === 'completed' || ((state === 'stopped' || state === 'failed') && !!q.resumed));
    }
    async consume(id) {
        const before = this.read(id);
        if (!before)
            return;
        const { actor: { botId }, view } = before;
        const { sessionId } = view;
        const original = pending(view);
        const requestId = original && hash(id, original.id);
        let sending;
        try {
            const reply = await this.background(before, { botId, action: 'observe', sessionId, view,
                ...(requestId ? { requestId } : {}), ...(before.ack ? { ack: before.ack } : {}) });
            if (!('observation' in reply))
                throw unknown();
            const claimed = this.transaction(() => {
                const q = this.read(id);
                if (!q || q.view.revision !== view.revision || q.epoch !== before.epoch)
                    return;
                const v = q.view;
                delete q.ack;
                if (reply.command) {
                    const { id: command, request } = reply.command;
                    if (request.hostId !== v.hostId || request.sessionId !== sessionId
                        || !['edit', 'remove', 'pause', 'resume', 'clear'].includes(request.action))
                        throw changed();
                    if (this.receipt(q, 'web', command, hash(id, JSON.stringify(request)))) {
                        if (request.revision === v.revision)
                            this.apply(q, request);
                    }
                    q.ack = command;
                }
                const ready = this.reconcile(q, reply.observation, requestId);
                if (ready && !reply.command) {
                    v.items[0].state = 'sending';
                    sending = v.items[0].id;
                    this.observe(q, sending, 'sending');
                    delete q.resumed;
                }
                if (v.revision === view.revision && (JSON.stringify(v) !== JSON.stringify(view) || q.cursor !== before.cursor))
                    v.revision++;
                this.save(id, q, v.items.length || q.ack || v.revision !== view.revision ? Date.now() + 1000 : null);
                return sending ? q : undefined;
            });
            if (!claimed)
                return;
            const item = claimed.view.items[0];
            const result = await this.background(claimed, { botId, action: 'send', sessionId, requestId: hash(id, item.id),
                text: item.text, cursor: reply.observation.cursor });
            if (!('accepted' in result))
                throw unknown();
            this.transaction(() => {
                const current = this.read(id);
                const head = current && pending(current.view);
                if (!current || !head || head.id !== sending || head.state !== 'sending')
                    return;
                head.state = 'accepted';
                this.observe(current, head.id, 'accepted');
                current.view.revision++;
                this.save(id, current);
            });
        }
        catch {
            if (this.shutdown.signal.aborted)
                return;
            this.transaction(() => {
                const current = this.read(id);
                if (!current || current.epoch !== before.epoch)
                    return;
                const head = pending(current.view);
                // A concurrent edit or enqueue does not resolve an observation failure.
                if (head?.id !== (sending ?? original?.id))
                    return;
                if (!sending && current.view.revision !== view.revision && (current.view.paused
                    || current.cursor !== before.cursor || identity(current.actor) !== identity(before.actor)))
                    return;
                if (head)
                    head.state = 'unknown';
                if (head)
                    this.observe(current, head.id, 'unknown');
                current.view.state = 'unknown';
                pause(current.view, 'unknown');
                current.view.revision++;
                this.save(id, current, Date.now() + 10000);
            });
        }
    }
    poll(id) {
        const existing = this.jobs.get(id);
        if (existing)
            return existing;
        const job = this.consume(id).finally(() => this.jobs.delete(id));
        this.jobs.set(id, job);
        return job;
    }
    async tick() {
        if (this.shutdown.signal.aborted || !this.dispatch)
            return;
        const rows = this.db.prepare('SELECT id,wake FROM personal_queues WHERE wake<=? ORDER BY wake LIMIT 8').all(Date.now());
        await Promise.allSettled(rows.map(row => this.poll(String(row.id)).catch(() => {
            // Back off unreadable rows without replacing their data or a newer wake time.
            this.db.prepare('UPDATE personal_queues SET wake=? WHERE id=? AND wake=?').run(Date.now() + 10000, row.id, row.wake);
        })));
    }
    start(canRun = () => true) {
        if (!this.timer)
            this.timer = setInterval(() => { if (canRun())
                void this.tick().catch(() => { }); }, 1000).unref();
    }
    async close() {
        clearInterval(this.timer);
        this.shutdown.abort();
        await Promise.allSettled(this.jobs.values());
    }
}

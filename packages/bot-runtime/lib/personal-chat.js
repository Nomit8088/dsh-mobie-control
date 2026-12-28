import { setImmediate as nextTick } from 'node:timers/promises';
import { DEFAULT_LIMITS, PERSONAL_METHODS, isPersonalOperationId, personalAllows, personalHash, } from '@dsh-mobile/protocol';
import { inputCost, openPersonalHistory, streamPersonalText } from "./engine/personal-text.js";
import { estimateTurnTokens } from "./engine/turn-usage.js";
import { PersonalLedger } from "./personal-ledger.js";
import { failPersonal as deny } from "./personal-model.js";
export const PERSONAL_BOT_CAPS = PERSONAL_METHODS.bot.filter(method => method.startsWith('bot/'));
export function personalBotWitness(node) {
    const { nodeId, ownerId, botId, config: { policyRev, definitionRev } } = node;
    return personalHash({ v: 1, nodeId, ownerId, botId, policyRev, definitionRev });
}
const required = ['personal/operation/get', 'bot/thread/list', 'bot/turn/status'];
export class PersonalChat {
    node;
    history;
    ledger;
    streams = new Map();
    shutdown = new AbortController();
    prepared;
    running;
    static async open(node) {
        node.recheck();
        const history = await openPersonalHistory(node);
        try {
            return new PersonalChat(node, history);
        }
        catch (cause) {
            await history.close();
            throw cause;
        }
    }
    constructor(node, history) {
        this.node = node;
        this.history = history;
        this.ledger = new PersonalLedger(node);
    }
    async close() {
        if (this.shutdown.signal.aborted)
            return;
        this.shutdown.abort();
        this.streams.clear();
        await this.running;
        try {
            await this.history.close();
        }
        finally {
            this.ledger.close();
        }
    }
    /** A committed turn may outlive its transport. Its original grant and local definition must
     * still be live. A new socket can only see the stream after subscribing under that same grant. */
    grant(peer, action) {
        if (this.shutdown.signal.aborted)
            deny('authority/unavailable');
        const current = this.node.keys.store.get(peer.bindingId);
        if (!current || current.deviceKey !== peer.deviceKey || current.grantRev !== peer.grantRev
            || current.witness !== peer.witness || current.witness !== personalBotWitness(this.node)
            || !personalAllows(current.scope, 'bot', this.node.botId, action)
            || !personalAllows(peer.scope, 'bot', this.node.botId, action))
            deny('permission/denied');
    }
    async connect(peer) {
        if (!required.every(method => peer.caps.includes(method)))
            deny('protocol/incompatible');
        const { policyRev, definitionRev } = this.node.config;
        let closed = false;
        const check = (action = 'bot.read') => {
            if (closed)
                deny('auth/invalid');
            peer.recheck();
            this.node.recheck(policyRev);
            this.grant(peer, action);
        };
        check();
        // The preference is shared by all bindings. A send must not inherit a change
        // made by another connection after this one's last selection or preview.
        let observedModel = this.ledger.model();
        const validate = (req) => {
            if (!peer.caps.includes(req.method))
                deny('capability/unavailable');
            check(req.method.startsWith('bot/model/') ? 'bot.model'
                : req.method === 'bot/thread/create' || req.method === 'bot/turn/send' ? 'bot.chat' : 'bot.read');
            if ('threadId' in req.args)
                this.ledger.thread(req.args.threadId);
        };
        const checkOperation = async (op, req) => {
            check();
            if (!('method' in op))
                return;
            if (req && (req.operationId !== op.operationId || req.method !== op.method || op.status !== 'intent'))
                deny('operation/conflict');
            if (op.method === 'bot/turn/send') {
                const thread = this.ledger.thread(op.resourceId);
                if (!req) {
                    await this.status(peer, thread.threadId, op.operationId, op);
                    return;
                }
                if (req.method !== 'bot/turn/send' || req.args.threadId !== thread.threadId)
                    deny('permission/denied');
                validate(req);
                if (this.prepared)
                    deny('rate/limited');
                this.ledger.available();
                const model = this.ledger.model();
                if (observedModel !== model)
                    deny('turn/model-not-allowed');
                const capability = await this.node.models(policyRev);
                validate(req);
                if (!capability.includes(model))
                    deny('turn/model-not-allowed');
                const page = await this.page(thread.threadId, true, 20, undefined, () => validate(req));
                const prompt = page.items.map(item => item.role === 'user'
                    ? { role: 'user', content: item.text } : { role: 'assistant', content: item.text });
                prompt.push({ role: 'user', content: req.args.text });
                validate(req);
                if (observedModel !== model || this.ledger.model() !== model)
                    deny('turn/model-not-allowed');
                if (this.prepared)
                    deny('rate/limited');
                if (inputCost(prompt) >= this.ledger.available())
                    deny('quota/exceeded');
                this.prepared = { request: req, peer, model, prompt };
                // The dispatcher consumes this synchronously after its final grant check. A failed
                // check must not leave an unconsumed authorization or lock the next writer out.
                setImmediate(() => { if (this.prepared?.request === req)
                    this.prepared = undefined; });
                return;
            }
            if (op.resourceId !== this.node.botId)
                deny('permission/denied');
            if (op.method === 'bot/thread/create') {
                check('bot.chat');
                if (op.resultId)
                    this.ledger.thread(op.resultId);
                if (req) {
                    validate(req);
                    this.ledger.checkCreate();
                }
            }
            else if (op.method === 'bot/model/set') {
                check('bot.model');
                if (req?.method === 'bot/model/set') {
                    validate(req);
                    if (req.args.reasoningEffort !== undefined)
                        deny('capability/unavailable');
                    if (!(await this.node.models(policyRev)).includes(req.args.model))
                        deny('turn/model-not-allowed');
                    validate(req);
                }
            }
            else
                deny('capability/unavailable');
        };
        const request = async (req, hostRequestId) => {
            validate(req);
            if (req.operationId) {
                const op = this.node.keys.store.lookup(peer.bindingId, peer.grantRev, req.operationId);
                if (!isPersonalOperationId(hostRequestId) || op.status !== 'dispatching' || op.method !== req.method)
                    deny('operation/conflict');
            }
            switch (req.method) {
                case 'bot/thread/list': return { threads: this.ledger.threads(req.args) };
                case 'bot/thread/create': return { thread: this.ledger.createThread(req.args.title) };
                case 'bot/history': return this.page(req.args.threadId, req.args.order === 'recent', req.args.limit ?? 40, req.args.cursor, () => validate(req));
                case 'bot/model/options': {
                    const modelCatalog = await this.node.models(policyRev);
                    validate(req);
                    const selected = this.ledger.model();
                    observedModel = modelCatalog.includes(selected) ? selected : null;
                    return { modelCatalog, selectedModel: observedModel,
                        modelEfforts: {}, selectedReasoningEffort: null, imageModels: [], attachmentMimeTypes: [] };
                }
                case 'bot/model/set': {
                    const { model } = req.args;
                    if (!this.node.config.allowedModels.includes(model) || req.args.reasoningEffort !== undefined)
                        deny('turn/model-not-allowed');
                    this.ledger.select(model);
                    observedModel = model;
                    return { model };
                }
                case 'bot/turn/status': return this.status(peer, req.args.threadId, req.args.requestId);
                case 'bot/turn/subscribe': return this.subscribe(peer, req.args.threadId, req.args.turnId, req.args.afterSeq ?? 0, check);
                case 'bot/turn/send': {
                    const prepared = this.prepared;
                    if (prepared?.request !== req || prepared.peer !== peer || this.ledger.model() !== prepared.model)
                        deny('operation/conflict');
                    this.prepared = undefined;
                    const { model, prompt } = prepared;
                    const threadId = req.args.threadId, requestId = req.operationId;
                    const turn = this.ledger.reserve({ operationId: requestId, hostRequestId: hostRequestId, threadId, model,
                        policyRev, definitionRev, bindingId: peer.bindingId, grantRev: peer.grantRev, inputTokens: inputCost(prompt) });
                    const stream = { events: [], seq: 0, receiver: peer, done: false };
                    if (this.streams.size >= 8)
                        this.streams.delete(this.streams.keys().next().value);
                    this.streams.set(turn.turnId, stream);
                    this.running = this.run(turn, peer, stream, prompt);
                    return { status: 'started', threadId, model, requestId, turnId: turn.turnId };
                }
                default: deny('capability/unavailable');
            }
        };
        return { request, checkOperation, close: () => {
                closed = true;
                if (this.prepared?.peer === peer)
                    this.prepared = undefined;
                for (const stream of this.streams.values())
                    if (stream.receiver === peer)
                        stream.receiver = undefined;
            } };
    }
    async status(peer, threadId, requestId, receipt = this.node.keys.store.lookup(peer.bindingId, peer.grantRev, requestId)) {
        const row = this.ledger.lookup(peer, requestId, threadId);
        if (!('method' in receipt))
            return { requestId, status: 'unknown' };
        if (receipt.method !== 'bot/turn/send' || receipt.resourceId !== threadId)
            deny('permission/denied');
        if ((receipt.resultId && !row) || (receipt.status === 'completed' && row?.status !== 'completed'))
            deny('storage/unavailable');
        if (!row)
            return { requestId, status: receipt.status === 'not_dispatched' ? 'not_dispatched' : 'unknown' };
        const { definitionRev, policyRev } = this.node.config;
        if (row.definitionRev !== definitionRev || row.policyRev !== policyRev || (receipt.resultId && receipt.resultId !== row.turnId))
            deny('permission/denied');
        const status = row.status === 'reserved' ? 'running' : row.status;
        if (status === 'completed') {
            // The receipt, turn and both original Mastra messages must refer to the same exchange.
            await this.history.read(threadId, this.ledger.committed(row.turnId, threadId));
            peer.recheck();
            this.grant(peer, 'bot.read');
            this.ledger.thread(threadId);
        }
        if (receipt.status === 'running' && status !== 'running')
            peer.settleTurn(requestId, row.turnId, status);
        return { requestId, status, turnId: row.turnId };
    }
    async page(threadId, recent, limit, cursor, check) {
        const refs = this.ledger.page(threadId, recent, limit + 1, cursor);
        const items = [];
        let remaining = DEFAULT_LIMITS.maxFrameBytes - 4096;
        outer: for (let start = 0; start < Math.min(limit, refs.length); start += 8) {
            const batch = await this.history.read(threadId, refs.slice(start, Math.min(start + 8, limit)));
            check();
            for (const item of batch) {
                remaining -= Buffer.byteLength(JSON.stringify(item)) + 1;
                if (remaining < 0)
                    break outer;
                items.push(item);
            }
        }
        const hasMore = items.length < refs.length;
        if (hasMore && !items.length)
            deny('storage/unavailable');
        const nextCursor = hasMore ? (recent ? 'before:' : 'after:') + items.at(-1).messageId : null;
        return { threadId, items: recent ? items.reverse() : items, nextCursor, hasMore };
    }
    async subscribe(peer, threadId, turnId, after, check) {
        const turn = this.ledger.byTurn(peer, turnId, threadId);
        if (!turn)
            deny('permission/denied');
        const evidence = await this.status(peer, threadId, turn.operationId);
        if (evidence.turnId !== turnId)
            deny('permission/denied');
        check();
        const stream = this.streams.get(turnId);
        if (!stream)
            return { subscribed: true, turnId, active: false, lastSeq: 0, gap: true, replayed: 0 };
        const gap = after > stream.seq || after < (stream.events[0]?.seq ?? 1) - 1;
        const replayed = gap ? 0 : stream.seq - after;
        const replay = stream.replay = {};
        stream.receiver = gap && !stream.done ? peer : undefined;
        if (!gap)
            setImmediate(() => {
                try {
                    check();
                    if (this.streams.get(turnId) !== stream || stream.replay !== replay)
                        return;
                    for (const frame of stream.events)
                        if (frame.seq > after) {
                            check();
                            this.ledger.thread(threadId);
                            peer.emit(frame);
                        }
                    if (!stream.done)
                        stream.receiver = peer;
                }
                catch { /* The subscriber is no longer live. */ }
            });
        return { subscribed: true, turnId, active: !stream.done, lastSeq: stream.seq, gap, replayed };
    }
    async run(turn, peer, stream, prompt) {
        const { turnId, operationId: requestId, threadId } = turn;
        const controller = new AbortController();
        const signal = AbortSignal.any([this.shutdown.signal, controller.signal, AbortSignal.timeout(120_000)]);
        const started = Date.now();
        let dispatched = false, settled = false;
        const check = () => {
            signal.throwIfAborted();
            this.node.recheck(turn.policyRev);
            this.grant(peer, 'bot.chat');
            this.ledger.thread(threadId);
            if (!settled)
                this.ledger.checkReservation(turn, dispatched);
            if (!this.node.config.allowedModels.includes(turn.model))
                deny('turn/model-not-allowed');
        };
        const emit = (frame) => {
            check();
            stream.events.push(frame);
            if (stream.events.length > 256)
                stream.events.shift();
            const receiver = stream.receiver;
            if (!receiver)
                return;
            try {
                receiver.recheck();
                this.grant(receiver, 'bot.read');
                receiver.emit(frame);
            }
            catch {
                stream.receiver = undefined;
            }
        };
        const verify = setInterval(() => { try {
            check();
        }
        catch {
            controller.abort();
        } }, 1000);
        verify.unref();
        try {
            await nextTick(); // The dispatcher must durably bind the public operation to this turn first.
            check();
            const result = await streamPersonalText({ node: this.node, turn, prompt, signal, check,
                dispatch: () => {
                    peer.recheck();
                    const op = this.node.keys.store.lookup(peer.bindingId, peer.grantRev, requestId);
                    if (op.status !== 'running' || op.resultId !== turnId || op.resourceId !== threadId)
                        deny('operation/conflict');
                    this.ledger.dispatch(turn);
                    dispatched = true;
                },
                delta: delta => emit({ t: 'bot/turn/delta', turnId, threadId, seq: ++stream.seq, kind: 'text', delta, at: Date.now() }),
            });
            check();
            const status = dispatched ? result.status : 'not_dispatched';
            const messages = status === 'completed' ? await this.history.save(turn, prompt.at(-1).content, result.text, started, check) : undefined;
            check();
            const charge = result.usage?.totalTokens ?? (status === 'unknown' ? turn.inputTokens + turn.maxOutputTokens
                : estimateTurnTokens('', result.text, turn.inputTokens));
            this.ledger.settle(turn, status, charge, !result.usage, messages);
            settled = true;
            const receiver = stream.receiver ?? peer;
            try {
                receiver.settleTurn(requestId, turnId, status);
            }
            catch { /* Repair from the original binding on lookup. */ }
            const terminal = status === 'not_dispatched' ? 'unknown' : status;
            emit({ t: 'bot/turn/terminal', turnId, requestId, threadId, seq: ++stream.seq, status: terminal,
                ...(messages ? { text: result.text, assistantMessageId: messages[1].messageId } : {}),
                ...(result.usage ? { usage: result.usage } : {}), finishedAt: Date.now() });
        }
        catch {
            if (!settled) {
                try {
                    this.ledger.settle(turn, dispatched ? 'unknown' : 'not_dispatched', turn.inputTokens + turn.maxOutputTokens, true);
                }
                catch { /* Keep the uncertain reservation for recovery. Never resend. */ }
            }
        }
        finally {
            clearInterval(verify);
            controller.abort();
            stream.done = true;
            stream.receiver = undefined;
        }
    }
}

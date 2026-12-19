import { randomUUID } from 'node:crypto';
import { BOT_ROUTE_DEFAULT_LIMIT, BotError, parseBotRouteListResponse, } from '@dsh-mobile/protocol';
import { redactDshText } from "./dsh-dispatch.js";
const changed = () => new BotError('dsh/target-changed');
const label = (s) => redactDshText(s, 160).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();
function present(o) {
    const workspace = label(o.workspaceName);
    return {
        optionId: randomUUID(), hostLabel: label(o.hostName),
        workspaceLabel: o.version && !workspace.includes(o.version) ? `${workspace} · ${label(o.version)}` : workspace,
        ...(o.sessionId ? { mode: 'continue', sessionLabel: `${label(o.sessionName ?? '')} · ${o.sessionId.slice(-8)}`.trim() }
            : { mode: 'new' }), available: true,
    };
}
/** A single live turn on its initiating socket. Only the original tool can consume a choice. */
export class RouteOptions {
    threadId;
    sourceMessageId;
    targets;
    checkAccess;
    signal;
    intentId = randomUUID();
    #options = new Map();
    #pages = new Map();
    #operations = new Map();
    #resolve;
    #ready = new Promise(resolve => { this.#resolve = resolve; });
    #deadline = Date.now() + 60_000;
    #revision = 1;
    #closed = false;
    #selecting = false;
    #replaced = new AbortController();
    #latest;
    constructor(threadId, sourceMessageId, targets, checkAccess, signal) {
        this.threadId = threadId;
        this.sourceMessageId = sourceMessageId;
        this.targets = targets;
        this.checkAccess = checkAccess;
        this.signal = signal;
        const options = targets.options();
        const hosts = new Map();
        const workspaces = new Map();
        const workspaceKey = (o) => JSON.stringify([o.hostId, label(o.workspaceName)]);
        for (const o of options) {
            const host = label(o.hostName), workspace = workspaceKey(o);
            hosts.set(host, (hosts.get(host) ?? new Set()).add(o.hostId));
            workspaces.set(workspace, (workspaces.get(workspace) ?? new Set()).add(o.workspaceId));
        }
        const seen = new Set();
        for (const option of options) {
            const view = present(option);
            const hostLabel = hosts.get(view.hostLabel).size > 1 ? `${view.hostLabel} · ${option.hostId.slice(-8)}` : view.hostLabel;
            const workspaceLabel = workspaces.get(workspaceKey(option)).size > 1
                ? `${view.workspaceLabel} · ${option.workspaceId.slice(-8)}` : view.workspaceLabel;
            const key = JSON.stringify([hostLabel, workspaceLabel, view.mode, view.sessionLabel]);
            if (seen.has(key))
                throw changed();
            seen.add(key);
            this.#options.set(view.optionId, { view: { ...view, hostLabel, workspaceLabel }, targetRef: option.targetRef });
        }
    }
    get expiresAt() {
        return this.#revision === 1 ? Math.min(this.#deadline, this.targets.expiresAt) : this.targets.expiresAt;
    }
    check() {
        if (this.#closed || this.signal.aborted || Date.now() >= this.expiresAt)
            throw changed();
        this.checkAccess();
        this.targets.assertCurrent();
    }
    async wait() {
        this.check();
        const expire = () => this.close();
        this.signal.addEventListener('abort', expire, { once: true });
        const timer = setTimeout(expire, this.expiresAt - Date.now());
        try {
            return await this.#ready;
        }
        finally {
            clearTimeout(timer);
            this.signal.removeEventListener('abort', expire);
        }
    }
    close() {
        this.#closed = true;
        this.#replaced.abort(changed());
        this.#resolve();
    }
    current(sourceMessageId) {
        if (sourceMessageId !== this.sourceMessageId || this.#closed || this.signal.aborted || Date.now() >= this.expiresAt)
            return {};
        this.check();
        return { intentId: this.intentId, revision: this.#revision, expiresAt: this.expiresAt };
    }
    list({ cursor, limit = BOT_ROUTE_DEFAULT_LIMIT }) {
        this.check();
        const page = cursor ? this.#pages.get(cursor) : { offset: 0, limit };
        if (!page || page.limit !== limit)
            throw changed();
        const end = page.offset + limit;
        const options = [...this.#options.values()].slice(page.offset, end).map(row => row.view);
        let nextCursor;
        if (end < this.#options.size) {
            nextCursor = [...this.#pages].find(([, p]) => p.offset === end && p.limit === limit)?.[0] ?? randomUUID();
            this.#pages.set(nextCursor, { offset: end, limit });
        }
        // The directory snapshot is complete even if it takes several UI pages to display it.
        const value = parseBotRouteListResponse({ revision: this.#revision, options, complete: true,
            ...(nextCursor && { nextCursor }), expiresAt: this.expiresAt });
        if (!value)
            throw changed();
        return value;
    }
    select(args) {
        this.check();
        const { optionId, expectedRevision, operationId } = args;
        const key = JSON.stringify([optionId, expectedRevision]);
        const prior = this.#operations.get(operationId);
        if (prior) {
            if (prior.key !== key)
                throw changed();
            return prior.response;
        }
        const option = this.#options.get(optionId);
        if (!option || this.#selecting || expectedRevision !== this.#revision || this.#operations.size >= 64)
            throw changed();
        this.#selecting = true;
        const response = this.verifySelection(option.targetRef);
        this.#operations.set(operationId, { key, response });
        return response;
    }
    async verifySelection(targetRef) {
        try {
            await this.targets.verify(targetRef, true);
            this.check();
        }
        catch (error) {
            this.close();
            throw error;
        }
        const revision = ++this.#revision;
        const selectionRef = randomUUID();
        this.#pages.clear();
        const assertCurrent = () => {
            this.check();
            if (revision !== this.#revision || this.#selecting)
                throw changed();
        };
        this.#selecting = false;
        const previous = this.#replaced;
        this.#replaced = new AbortController();
        this.#latest = { targetRef, selectionRef, assertCurrent,
            newest: () => {
                if (this.#closed || this.signal.aborted || this.#revision === revision)
                    return;
                this.#latest?.assertCurrent();
                return this.#latest;
            },
            changed: AbortSignal.any([this.#replaced.signal, this.signal, AbortSignal.timeout(Math.max(0, this.targets.expiresAt - Date.now()))]),
            claim: () => { assertCurrent(); this.#closed = true; } };
        previous.abort(changed());
        this.#resolve(this.#latest);
        return { intentId: this.intentId, revision, selectionRef, expiresAt: this.targets.expiresAt };
    }
}

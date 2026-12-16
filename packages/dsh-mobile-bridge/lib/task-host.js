import { BridgeError } from '@dsh-mobile/protocol';
import { TaskJournal, taskHash } from '@dsh-mobile/protocol/task-journal';
const denied = () => { throw new BridgeError('permission/denied'); };
/** An adapter must attach the capability to the actual inbox object before scheduling it.
 * No adapter exists for ordinary controller.prompt: it cannot carry authenticated origin. */
export class TaskOrigin {
    bound = new WeakSet();
    policy;
    recheck;
    constructor(policy, recheck) {
        this.policy = structuredClone(policy);
        this.recheck = recheck;
    }
    attach(inbox) { this.recheck(); this.bound.add(inbox); }
    check(session, items) {
        this.recheck();
        if (session !== this.policy.sessionId || !items.length || items.some(item => !this.bound.has(item)))
            denied();
    }
    beforeExpansion(session, items, resolved) {
        this.check(session, items);
        if (!this.policy.skills.some(skill => taskHash(skill) === taskHash(resolved)))
            denied();
    }
    beforeEffect(session, items, action) {
        this.check(session, items);
        if (!this.policy.actions.includes(action) || this.policy.denied.includes(action))
            denied();
    }
    child(session, items, actions) {
        this.check(session, items);
        for (const action of actions)
            this.beforeEffect(session, items, action);
        return new TaskOrigin({ ...this.policy, actions }, this.recheck);
    }
}
export class HostCommands {
    journal;
    host;
    constructor(journal, host) { this.journal = journal; this.host = host; }
    async run(command, payload, statusOnly = false, actor) {
        const digestOnly = statusOnly && payload === undefined;
        if (digestOnly) {
            if (!actor || typeof actor !== 'object' || Array.isArray(actor))
                denied();
        }
        else if (payload === undefined || taskHash(payload) !== command.payloadDigest) {
            denied();
        }
        const check = () => this.host.authorize(command, payload, actor);
        check();
        const { fresh, receipt } = statusOnly ? { fresh: false, receipt: this.journal.status(command) } : this.journal.begin(command);
        if (!receipt)
            return null;
        try {
            if (!fresh) {
                if (command.kind === 'bind' && receipt.phase === 'bound')
                    return receipt;
                const evidence = await this.host.evidence(command, receipt.requestId);
                if (evidence)
                    this.journal.record(command, evidence);
            }
            else if (command.kind === 'bind') {
                check();
                const sessionId = await this.host.bind(command, receipt.requestId, payload);
                this.journal.record(command, { ...receipt, sessionId, phase: 'bound' });
            }
            else {
                check();
                const result = await this.host.submit(command, receipt.requestId, payload, check);
                if (result.accepted === true)
                    this.journal.record(command, { ...receipt, sessionId: result.sessionId, phase: 'accepted' });
                else if (result.receipt.refusal)
                    this.journal.record(command, result.receipt);
            }
        }
        catch {
            check();
            throw new BridgeError('operation/unknown');
        }
        check();
        return this.journal.status(command) ?? null;
    }
}
import { createHash } from 'node:crypto';
import { TASK_CONTEXT_MAX_PARTS, TASK_CONTEXT_PART_BYTES } from '@dsh-mobile/protocol/task-journal';
/** Unpadded base64url length of one full part (65536 for 48 KiB). */
const PART_BASE64_CHARS = Math.ceil(TASK_CONTEXT_PART_BYTES * 4 / 3);
/** One short-lived buffer per authorized manifest. No unverified bytes reach the adapter. */
export class HostContext {
    chunks = new Map();
    manifest;
    authorize;
    timer;
    closed = false;
    constructor(manifest, authorize, ttlMs) {
        authorize();
        if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 300_000 || !Number.isSafeInteger(manifest.partCount)
            || manifest.partCount < 1 || manifest.partCount > TASK_CONTEXT_MAX_PARTS || !/^[a-f0-9]{64}$/.test(manifest.digest))
            denied();
        this.manifest = { ...manifest };
        const deadline = performance.now() + ttlMs;
        this.authorize = () => {
            if (this.closed || performance.now() >= deadline) {
                this.close();
                denied();
            }
            try {
                authorize();
            }
            catch {
                this.close();
                denied();
            }
        };
        this.timer = setTimeout(() => this.close(), ttlMs).unref();
    }
    close() {
        clearTimeout(this.timer);
        this.closed = true;
        this.chunks.clear();
    }
    put(part) {
        this.authorize();
        const { partIndex, partDigest, data, ...manifest } = part;
        if (taskHash(manifest) !== taskHash(this.manifest) || !Number.isSafeInteger(partIndex)
            || partIndex < 0 || partIndex >= manifest.partCount || typeof data !== 'string' || !data.length || data.length > PART_BASE64_CHARS)
            denied();
        const bytes = Buffer.from(data, 'base64url');
        const prior = this.chunks.get(partIndex);
        if (bytes.toString('base64url') !== data || createHash('sha256').update(bytes).digest('hex') !== partDigest
            || (prior && !prior.equals(bytes)))
            denied();
        this.chunks.set(partIndex, bytes);
        const verified = this.chunks.size === manifest.partCount;
        if (verified)
            this.read();
        return { received: this.chunks.size, verified };
    }
    read() {
        this.authorize();
        if (this.chunks.size !== this.manifest.partCount)
            denied();
        const bytes = Buffer.concat(Array.from({ length: this.manifest.partCount }, (_, i) => this.chunks.get(i)));
        if (createHash('sha256').update(bytes).digest('hex') !== this.manifest.digest) {
            this.close();
            denied();
        }
        const payload = JSON.parse(bytes.toString('utf8'));
        if (taskHash(payload) !== this.manifest.digest)
            denied();
        return payload;
    }
}

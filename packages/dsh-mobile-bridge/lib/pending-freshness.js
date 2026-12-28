import { createHash } from "node:crypto";
const EVENTS = ["approval/request", "user-questions/request"];
function row(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}
function scope(event, agentId) { return JSON.stringify([event, agentId]); }
export function fingerprint(event, agentId, request) {
    const { agent: _agent, signal: _signal, ...fields } = request;
    return createHash("sha256").update(JSON.stringify([event, agentId, fields])).digest("hex");
}
/** The owner stream starts with unmarked backlog. Require a matching, still-active local waterfall. */
export class PendingFreshness {
    generation = 0;
    ready = false;
    recovery;
    opening = new Map();
    active = new Map();
    source;
    constructor(source, observe) {
        this.source = source;
        for (const event of EVENTS) {
            observe(event, (request, next) => this.observe(event, request, next), { prepend: true });
        }
    }
    /** Snapshot before opening the stream, so closed-before-ready backlog is also suppressed. */
    beforeOpen() {
        this.disconnect();
        this.generation += 1;
        try {
            const recovery = new Map();
            for (const { event, agentId } of this.source.getPendingRemoteEvents()) {
                if (event !== "approval/request" && event !== "user-questions/request")
                    continue;
                const key = scope(event, agentId);
                recovery.set(key, (recovery.get(key) ?? 0) + 1);
            }
            this.recovery = recovery;
            for (const [key, active] of this.active)
                this.opening.set(key, active.size);
        }
        catch {
            this.recovery = undefined;
        }
    }
    get available() { return this.ready; }
    onReady() { this.ready = this.recovery !== undefined; }
    disconnect() { this.ready = false; this.recovery = undefined; this.opening.clear(); }
    claim(frame) {
        if (!this.ready || !this.recovery)
            return undefined;
        let key;
        try {
            key = fingerprint(frame.event, frame.agentId, frame.request);
        }
        catch {
            return undefined;
        }
        const recovering = this.consume(this.recovery, scope(frame.event, frame.agentId));
        const opening = this.consume(this.opening, key);
        if (recovering || opening)
            return undefined;
        const matches = this.active.get(key);
        if (matches?.size !== 1)
            return undefined;
        const [request] = matches;
        if (request.consumed || request.generation !== this.generation || request.signal?.aborted)
            return undefined;
        request.consumed = true;
        return () => this.ready && request.generation === this.generation && matches.has(request) && !request.signal?.aborted;
    }
    consume(counts, key) {
        const count = counts.get(key) ?? 0;
        if (count === 1)
            counts.delete(key);
        if (count > 1)
            counts.set(key, count - 1);
        return count > 0;
    }
    observe(event, input, next) {
        const request = row(input), agent = row(request?.agent), session = row(agent?.session), header = row(session?.header);
        if (!request || !agent || typeof agent.id !== "string" || session?.id !== agent.id || header?.id !== agent.id
            || header.origin === "subagent" || (typeof header.delegationDepth === "number" && header.delegationDepth > 0))
            return next();
        let key;
        try {
            key = fingerprint(event, agent.id, request);
        }
        catch {
            return next();
        }
        const active = this.active.get(key) ?? new Set();
        this.active.set(key, active);
        if (!this.ready && this.recovery)
            this.opening.set(key, (this.opening.get(key) ?? 0) + 1);
        const observation = { generation: this.ready ? this.generation : undefined, consumed: false,
            signal: request.signal instanceof AbortSignal ? request.signal : undefined };
        active.add(observation);
        const release = () => {
            active.delete(observation);
            if (active.size === 0)
                this.active.delete(key);
        };
        try {
            return Promise.resolve(next()).finally(release);
        }
        catch (error) {
            release();
            throw error;
        }
    }
}

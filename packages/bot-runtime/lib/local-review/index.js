import { BOT_LOCAL_REVIEW_TTL_MS, isBotChatModelId, } from "@dsh-mobile/protocol";
import { TIMEOUT_MS, modelReason } from "../auto-review/index.js";
import { readConfig } from "./config.js";
import { generate, probe, reviewBody } from "./proxy.js";
function overlaps(model, id) {
    const normalize = (name) => name.toLowerCase().replace(/@\d+k$/, "").replace(/:latest$/, "");
    const chat = normalize(id);
    const local = normalize(model.model).replace(/^(?:registry\.ollama\.ai\/)?library\//, "");
    return chat === local || chat.endsWith(`/${local}`);
}
/** Configuration and authenticated health grant availability only. LocalReviewAccess checks policy separately. */
export class LocalReviewClient {
    #options;
    #stats = { calls: 0, timeouts: 0, manual: 0 };
    #ready = new Map();
    #config = "absent";
    #timer;
    #probing;
    #latency = null;
    #checkedAt = 0;
    constructor(options) { this.#options = options; }
    start() {
        if (this.#timer)
            return;
        let ticks = 0;
        this.#timer = setInterval(() => this.#refresh(++ticks % 4 === 0), 5_000);
        this.#timer.unref();
        this.#refresh(true);
    }
    stop() {
        clearInterval(this.#timer);
        this.#timer = undefined;
        this.#reset("absent");
    }
    #reset(next) {
        this.#probing?.abort();
        this.#probing = undefined;
        for (const controller of this.#ready.values())
            controller.abort();
        this.#ready.clear();
        this.#config = next;
        this.#latency = null;
    }
    #notify() {
        try {
            this.#options.onChange();
        }
        catch { /* Reporting cannot change availability or stop the poller. */ }
    }
    #isolated(model) {
        try {
            return !this.#options.chatModelIds().some(id => overlaps(model, id));
        }
        catch {
            return false;
        }
    }
    #fresh() {
        const age = Date.now() - this.#checkedAt;
        return age >= 0 && age < BOT_LOCAL_REVIEW_TTL_MS;
    }
    #disable(key) {
        const controller = this.#ready.get(key);
        this.#ready.delete(key);
        controller?.abort();
    }
    #refresh(periodic) {
        if (!this.#timer)
            return;
        const next = readConfig(this.#options.configPath, this.#options.nodeId);
        const current = this.#config;
        const changed = typeof next === "string" || typeof current === "string" ? next !== current : next.digest !== current.digest;
        if (changed)
            this.#reset(next);
        if (typeof next === "string") {
            if (changed || periodic)
                this.#notify();
            return;
        }
        const before = this.#ready.size;
        for (const m of next.models)
            if (!this.#fresh() || !this.#isolated(m))
                this.#disable(m.key);
        if (changed || before !== this.#ready.size)
            this.#notify();
        if ((changed || periodic) && typeof this.#config !== "string")
            void this.#check(this.#config);
    }
    async #check(config) {
        this.#probing?.abort();
        const controller = this.#probing = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]);
        const start = performance.now();
        const keys = await probe(config, signal).catch(() => new Set());
        if (controller.signal.aborted)
            return;
        // A replacement can arrive between polls, while a previous health request is in flight.
        this.#refresh(false);
        if (controller.signal.aborted)
            return;
        this.#probing = undefined;
        this.#latency = Math.ceil(performance.now() - start);
        this.#checkedAt = Date.now();
        for (const m of config.models) {
            if (signal.aborted || this.#latency >= TIMEOUT_MS || !keys.has(m.key) || !this.#isolated(m))
                this.#disable(m.key);
            else if (!this.#ready.has(m.key))
                this.#ready.set(m.key, new AbortController());
        }
        this.#notify();
    }
    status(nodeEpoch, sampledAt, stage) {
        const config = this.#config;
        const models = typeof config === "string" ? [] : config.models.map(({ key, name, version }) => ({ key, name, version, ready: this.#fresh() && this.#ready.has(key) }));
        return {
            schemaVersion: 1, nodeEpoch, sampledAt, stage, models, engine: typeof config === "string" ? null : config.engine,
            state: typeof config === "string" ? config : models.some(m => m.ready) ? "ready" : this.#latency === null ? "preparing" : "unavailable",
            latencyMs: this.#latency, stats: { ...this.#stats },
        };
    }
    ready(key) {
        if (this.#ready.has(key))
            this.#refresh(false);
        return this.#ready.has(key);
    }
    bind(key, effectiveModel) {
        if (!isBotChatModelId(effectiveModel) || !this.ready(key))
            return;
        const config = this.#config;
        if (typeof config === "string")
            return;
        const model = config.models.find(m => m.key === key);
        const lifetime = this.#ready.get(key);
        if (!model || !lifetime || overlaps(model, effectiveModel))
            return;
        // Each binding can issue one inference. Losing readiness permanently invalidates even a completed binding.
        let used = false;
        const valid = () => !lifetime.signal.aborted && this.ready(key) && this.#ready.get(key) === lifetime;
        return {
            key, version: model.version, valid,
            generate: async (input) => {
                if (used || input.signal.aborted || !valid())
                    throw new Error("review unavailable");
                used = true;
                const body = reviewBody(model, input);
                const signal = AbortSignal.any([lifetime.signal, input.signal, AbortSignal.timeout(TIMEOUT_MS)]);
                const start = performance.now();
                this.#stats.calls++;
                try {
                    const response = await generate(config, model, signal, body);
                    if (!valid()) {
                        this.#stats.manual++;
                        return { ...response, output: null };
                    }
                    if (signal.aborted || performance.now() - start >= TIMEOUT_MS)
                        throw new Error("review expired");
                    if (modelReason(response.output) !== "low_risk")
                        this.#stats.manual++;
                    return response;
                }
                catch {
                    this.#stats.manual++;
                    const timeout = signal.reason?.name === "TimeoutError" || performance.now() - start >= TIMEOUT_MS;
                    if (timeout)
                        this.#stats.timeouts++;
                    if (!lifetime.signal.aborted && (!input.signal.aborted || timeout)) {
                        this.#probing?.abort();
                        this.#disable(key);
                        this.#notify();
                    }
                    throw new Error("review unavailable");
                }
            },
        };
    }
}

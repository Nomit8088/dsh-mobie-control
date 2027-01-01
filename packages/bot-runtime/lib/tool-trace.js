import { BOT_TOOL_TRACE_TTL_MS, parseBotToolTraceResult, } from "@dsh-mobile/protocol";
/** One instance per authenticated socket. Never attached to the replay buffer or ledger. */
export class ToolTraces {
    #turns = new Map();
    #now;
    #grant;
    #revision;
    constructor(now, grant) {
        this.#now = now;
        this.#grant = grant;
    }
    retire(id) {
        const entry = this.#turns.get(id);
        // A late producer may still hold the entry after it has been removed from the map.
        if (entry)
            delete entry.value;
        this.#turns.delete(id);
    }
    clear(threadId) {
        for (const [turnId, entry] of this.#turns) {
            if (!threadId || entry.threadId === threadId)
                this.retire(turnId);
        }
    }
    sweep() {
        if (this.#turns.size)
            this.check();
    }
    check() {
        let revision;
        try {
            revision = this.#grant();
        }
        catch { /* An unavailable local grant invalidates diagnostics only. */ }
        if (!revision || revision !== this.#revision)
            this.clear();
        this.#revision = revision;
        const now = this.#now();
        for (const [id, entry] of this.#turns)
            if (now >= entry.expiresAt)
                this.retire(id);
        return !!revision;
    }
    begin(threadId, turnId) {
        if (!this.check())
            return;
        const entry = { threadId, expiresAt: this.#now() + BOT_TOOL_TRACE_TTL_MS };
        this.#turns.set(turnId, entry);
        if (this.#turns.size > 20)
            this.retire(this.#turns.keys().next().value);
        return (id, result) => {
            // Erasure, expiry, revocation and eviction retire the entry even if the engine finishes later.
            if (id !== turnId || !this.check() || this.#turns.get(id) !== entry || entry.value)
                return;
            const snapshot = parseBotToolTraceResult(result);
            if (snapshot?.state === "available")
                entry.value = snapshot;
        };
    }
    read(threadId, turnId) {
        const entry = this.check() && this.#turns.get(turnId);
        return entry && entry.threadId === threadId && entry.value ? entry.value : { schemaVersion: 1, state: "unavailable" };
    }
}

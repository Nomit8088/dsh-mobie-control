import { BotError } from "@dsh-mobile/protocol";
export const reads = ["read", "search"];
// One current scope per owner/Bot. Old turns keep a detached map, so late completions cannot recreate a cleared scope.
export class ReadPreferences {
    #owners = new Map();
    open(accountId, botId, device, scope, now) {
        const owner = JSON.stringify([accountId, botId]);
        for (const [id, row] of this.#owners) {
            for (const [key, expiry] of row.expires)
                if (expiry <= now)
                    row.expires.delete(key);
            if (!row.expires.size || row.device === device && id !== owner)
                this.#owners.delete(id);
        }
        const previous = this.#owners.get(owner);
        const expires = previous?.scope === scope && previous.device === device ? previous.expires : new Map();
        this.#owners.delete(owner);
        this.#owners.set(owner, { device, scope, expires });
        if (this.#owners.size > 256)
            this.#owners.delete(this.#owners.keys().next().value);
        return expires;
    }
    clear(accountId, botId) {
        this.#owners.delete(JSON.stringify([accountId, botId]));
    }
}
/** A service connection lives only in this turn. Share the opening promise, never the read or its result. */
export class ReadConnections {
    connect;
    signal;
    counts;
    #leases = new Map();
    #closing = new Set();
    constructor(connect, signal, counts) {
        this.connect = connect;
        this.signal = signal;
        this.counts = counts;
    }
    async use(grant, request, read) {
        const { serverId, revision, authorizationVersion } = grant;
        let lease = this.#leases.get(serverId);
        if (!lease) {
            const stop = new AbortController();
            const pending = this.connect(serverId, AbortSignal.any([stop.signal, this.signal])).then(client => {
                if (this.counts)
                    this.counts.serviceOpened++;
                return client;
            });
            lease = { pending, users: 0, released: false, ready: false, stop };
            this.#leases.set(serverId, lease);
        }
        lease.users++;
        const signal = AbortSignal.any([lease.stop.signal, this.signal, request]);
        let detached = false;
        const detach = () => {
            if (detached)
                return;
            detached = true;
            lease.users--;
            if (!lease.users && (signal.aborted || lease.released) && this.#leases.get(serverId) === lease)
                this.release(serverId, false);
        };
        signal.addEventListener('abort', detach, { once: true });
        try {
            signal.throwIfAborted();
            // ReadQueue owns logical cancellation. Keep this promise pending until the actual dial/read settles.
            const client = await lease.pending;
            lease.ready = true;
            if (client.serverId !== serverId || client.revision !== revision || client.authorizationVersion !== authorizationVersion) {
                throw new BotError("permission/denied");
            }
            signal.throwIfAborted();
            return await read(client, signal);
        }
        finally {
            signal.removeEventListener('abort', detach);
            detach();
        }
    }
    release(id, revoke) {
        const lease = this.#leases.get(id);
        if (!lease)
            return;
        lease.released = true;
        if (!revoke && lease.users)
            return;
        this.#leases.delete(id);
        lease.stop.abort();
        const closing = lease.pending.then(async (client) => {
            await client.disconnect();
            if (this.counts)
                this.counts.serviceClosed++;
        }).catch(() => { });
        // A cancelled dial may ignore the signal. Close its late client without holding the turn open.
        if (!lease.ready)
            return;
        this.#closing.add(closing);
        void closing.finally(() => this.#closing.delete(closing));
    }
    async close() {
        for (const id of this.#leases.keys())
            this.release(id, true);
        if (!this.#closing.size)
            return;
        let timer;
        try {
            await Promise.race([Promise.all(this.#closing), new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
        }
        finally {
            clearTimeout(timer);
        }
    }
}

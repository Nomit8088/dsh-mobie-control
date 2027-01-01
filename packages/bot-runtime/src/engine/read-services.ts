import { BotError } from "@dsh-mobile/protocol";

export const reads = ["read", "search"] as const;
export type ReadAction = typeof reads[number];
export type ServiceGrant = {
  serverId: string; revision: number; authorizationVersion: string; actions: readonly string[];
  /** Local, reviewed names. A change to the action contract must bump the definition revision. */
  label: string; qualifier: string; service?: string; definitionRevision?: number;
  aliases?: readonly string[]; usage?: string;
};
type Connection = Pick<ServiceGrant, "serverId" | "revision" | "authorizationVersion"> & {
  read(action: ReadAction, query: string, signal: AbortSignal, service?: string,
    prior?: readonly import('../read-provider.ts').ReadEvidence[]): Promise<unknown>;
  disconnect(): Promise<void>;
};
export type ConnectService = (serverId: string, signal: AbortSignal) => Promise<Connection>;

// One current scope per owner/Bot. Old turns keep a detached map, so late completions cannot recreate a cleared scope.
export class ReadPreferences {
  readonly #owners = new Map<string, { device: string; scope: string; expires: Map<string, number> }>();

  open(accountId: string, botId: string, device: string, scope: string, now: number) {
    const owner = JSON.stringify([accountId, botId]);
    for (const [id, row] of this.#owners) {
      for (const [key, expiry] of row.expires) if (expiry <= now) row.expires.delete(key);
      if (!row.expires.size || row.device === device && id !== owner) this.#owners.delete(id);
    }
    const previous = this.#owners.get(owner);
    const expires = previous?.scope === scope && previous.device === device ? previous.expires : new Map<string, number>();
    this.#owners.delete(owner);
    this.#owners.set(owner, { device, scope, expires });
    if (this.#owners.size > 256) this.#owners.delete(this.#owners.keys().next().value!);
    return expires;
  }

  clear(accountId: string, botId: string) {
    this.#owners.delete(JSON.stringify([accountId, botId]));
  }
}

type Lease = { pending: Promise<Connection>; users: number; released: boolean; ready: boolean; stop: AbortController };

/** A service connection lives only in this turn. Share the opening promise, never the read or its result. */
export class ReadConnections {
  readonly #leases = new Map<string, Lease>();
  readonly #closing = new Set<Promise<void>>();
  constructor(private readonly connect: ConnectService, private readonly signal: AbortSignal,
    private readonly counts?: { serviceOpened: number; serviceClosed: number }) {}

  async use(grant: ServiceGrant, request: AbortSignal, read: (connection: Connection, signal: AbortSignal) => Promise<unknown>) {
    const { serverId, revision, authorizationVersion } = grant;
    let lease = this.#leases.get(serverId);
    if (!lease) {
      const stop = new AbortController();
      const pending = this.connect(serverId, AbortSignal.any([stop.signal, this.signal])).then(client => {
        if (this.counts) this.counts.serviceOpened++;
        return client;
      });
      lease = { pending, users: 0, released: false, ready: false, stop };
      this.#leases.set(serverId, lease);
    }
    lease.users++;
    const signal = AbortSignal.any([lease.stop.signal, this.signal, request]);
    let detached = false;
    const detach = () => {
      if (detached) return;
      detached = true;
      lease.users--;
      if (!lease.users && (signal.aborted || lease.released) && this.#leases.get(serverId) === lease) this.release(serverId, false);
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
    } finally {
      signal.removeEventListener('abort', detach);
      detach();
    }
  }

  release(id: string, revoke: boolean) {
    const lease = this.#leases.get(id);
    if (!lease) return;
    lease.released = true;
    if (!revoke && lease.users) return;
    this.#leases.delete(id);
    lease.stop.abort();
    const closing = lease.pending.then(async client => {
      await client.disconnect();
      if (this.counts) this.counts.serviceClosed++;
    }).catch(() => {});
    // A cancelled dial may ignore the signal. Close its late client without holding the turn open.
    if (!lease.ready) return;
    this.#closing.add(closing);
    void closing.finally(() => this.#closing.delete(closing));
  }

  async close() {
    for (const id of this.#leases.keys()) this.release(id, true);
    if (!this.#closing.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.all(this.#closing), new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
    } finally { clearTimeout(timer); }
  }
}

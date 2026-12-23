import { utf8 } from "@dsh-mobile/protocol";
import type { KeyValueStore } from "../contracts/storage.ts";

// Independent AtomicFile in PlatformSecureStore. Cache eviction must never lose a lookup key.
export const PRIVATE_REQUESTS_KEY = "dsh-mobile.bot.requests.v1";
export interface RequestOwner {
  readonly login: string;
  readonly scope: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly grant: number;
  readonly registrationId: string;
  readonly registrationEpoch: number;
}
type Coordinates = { threadId: string; spaceId?: string; contextId?: string; createdAt: number; requestId: string } & (
  | { namespace: "turn"; continued?: true }
  | { namespace: "decide"; confirmId: string }
);
export type PrivateRequest = RequestOwner & Coordinates;

function valid(row: PrivateRequest): boolean {
  return !!row && /^[a-f0-9]{64}$/.test(row.scope) && /^[a-f0-9]{64}$/.test(row.login)
    && [row.createdAt, row.grant, row.registrationEpoch].every(n => Number.isSafeInteger(n) && n > 0)
    && (row.namespace === "turn" || (row.namespace === "decide" && typeof row.confirmId === "string" && !!row.confirmId))
    && [row.nodeId, row.botId, row.registrationId, row.threadId, row.requestId].every(id => typeof id === "string" && id.length > 0 && id.length <= 512)
    && [row.spaceId,row.contextId].every(id => id === undefined || (typeof id === "string" && !!id && id.length <= 512))
    && Object.keys(row).every(key => ["scope", "login", "nodeId", "botId", "registrationId", "registrationEpoch", "grant", "threadId",
      "namespace", "createdAt", "requestId", "spaceId", "contextId", ...(row.namespace === "decide" ? ["confirmId"] : row.continued === true ? ["continued"] : [])].includes(key));
}

export class PrivateRequests {
  private readonly storage: KeyValueStore;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(storage: KeyValueStore) { this.storage = storage; }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job);
    this.tail = result.catch(() => {});
    return result;
  }

  private async rows(): Promise<PrivateRequest[]> {
    const raw = await this.storage.get(PRIVATE_REQUESTS_KEY);
    if (raw === null) return [];
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || !rows.every(valid)) throw new Error("待核实记录损坏");
    return rows;
  }

  list(scope: string): Promise<PrivateRequest[]> {
    return this.serial(async () => (await this.rows()).filter(row => row.scope === scope));
  }

  reserve(owner: RequestOwner, request: Coordinates): Promise<boolean> {
    const row = { ...owner, ...request };
    return this.serial(async () => {
      if (!valid(row)) return false;
      const rows = await this.rows();
      // One live turn per Bot. Decisions on different cards are independent.
      if (rows.some(old => old.scope === row.scope && old.namespace === row.namespace &&
        (old.requestId === row.requestId || (old.namespace === "turn" && !old.continued) ||
          (old.namespace === "decide" && row.namespace === "decide" && old.confirmId === row.confirmId)))) return false;
      const raw = JSON.stringify([...rows, row]);
      if (utf8(raw).length > 64 * 1024) return false;
      await this.storage.set(PRIVATE_REQUESTS_KEY, raw);
      return await this.storage.get(PRIVATE_REQUESTS_KEY) === raw;
    }).catch(() => false);
  }

  continueChat(scope: string, requestId: string): Promise<void> {
    return this.serial(async () => {
      const rows = await this.rows();
      const row = rows.find(r => r.scope === scope && r.requestId === requestId);
      if (row?.namespace !== "turn") return;
      row.continued = true;
      await this.storage.set(PRIVATE_REQUESTS_KEY, JSON.stringify(rows));
    });
  }

  retire(matches: (row: PrivateRequest) => boolean): Promise<void> {
    return this.serial(async () => {
      const rows = await this.rows();
      const keep = rows.filter(row => !matches(row));
      if (keep.length === rows.length) return;
      if (keep.length) await this.storage.set(PRIVATE_REQUESTS_KEY, JSON.stringify(keep));
      else await this.storage.delete(PRIVATE_REQUESTS_KEY);
    });
  }

  clear(): Promise<void> {
    return this.serial(() => this.storage.delete(PRIVATE_REQUESTS_KEY));
  }
}

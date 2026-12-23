import { utf8 } from "@dsh-mobile/protocol";
import type { KeyValueStore } from "../contracts/storage.ts";

// Independent AtomicFile in PlatformSecureStore. Cache eviction must never lose a lookup key.
export const PRIVATE_REQUESTS_KEY = "dsh-mobile.bot.requests.v1";
// Older builds reject the whole turn/decision journal if they encounter a new namespace.
export const ACTION_REQUESTS_KEY = "dsh-mobile.bot.action-requests.v1";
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
  | { namespace: "action" }
);
export type PrivateRequest = RequestOwner & Coordinates;

function valid(row: PrivateRequest): boolean {
  return !!row && /^[a-f0-9]{64}$/.test(row.scope) && /^[a-f0-9]{64}$/.test(row.login)
    && [row.createdAt, row.grant, row.registrationEpoch].every(n => Number.isSafeInteger(n) && n > 0)
    && (row.namespace === "turn" || row.namespace === "action" || (row.namespace === "decide" && typeof row.confirmId === "string" && !!row.confirmId))
    && [row.nodeId, row.botId, row.registrationId, row.threadId, row.requestId].every(id => typeof id === "string" && id.length > 0 && id.length <= 512)
    && [row.spaceId,row.contextId].every(id => id === undefined || (typeof id === "string" && !!id && id.length <= 512))
    && Object.keys(row).every(key => ["scope", "login", "nodeId", "botId", "registrationId", "registrationEpoch", "grant", "threadId",
      "namespace", "createdAt", "requestId", "spaceId", "contextId", ...(row.namespace === "decide" ? ["confirmId"] : row.namespace === "turn" && row.continued === true ? ["continued"] : [])].includes(key));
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

  private async rows(key = PRIVATE_REQUESTS_KEY): Promise<PrivateRequest[]> {
    const raw = await this.storage.get(key);
    if (raw === null) return [];
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || !rows.every(row => valid(row) && (row.namespace === "action") === (key === ACTION_REQUESTS_KEY))) throw new Error("待核实记录损坏");
    return rows;
  }

  list(scope: string): Promise<PrivateRequest[]> {
    return this.serial(async () => (await this.rows()).filter(row => row.scope === scope));
  }

  actions(scope: string): Promise<PrivateRequest[]> {
    return this.serial(async () => (await this.rows(ACTION_REQUESTS_KEY)).filter(row => row.scope === scope));
  }

  // Queue at the clear acknowledgement, before a fresh source can reserve a new action.
  clearActions(scope: string, threadId: string): Promise<string[]> {
    return this.serial(async () => {
      const rows = await this.rows(ACTION_REQUESTS_KEY);
      const retired: string[] = [];
      const keep = rows.filter(row => {
        if (row.scope !== scope || row.threadId !== threadId) return true;
        retired.push(row.requestId);
        return false;
      });
      if (retired.length) {
        if (keep.length) await this.storage.set(ACTION_REQUESTS_KEY, JSON.stringify(keep));
        else await this.storage.delete(ACTION_REQUESTS_KEY);
        if (await this.storage.get(ACTION_REQUESTS_KEY) !== (keep.length ? JSON.stringify(keep) : null)) throw new Error("快捷操作记录未清除");
      }
      return retired;
    });
  }

  reserve(owner: RequestOwner, request: Coordinates): Promise<boolean> {
    const row = { ...owner, ...request };
    return this.serial(async () => {
      if (!valid(row)) return false;
      const key = row.namespace === "action" ? ACTION_REQUESTS_KEY : PRIVATE_REQUESTS_KEY;
      const rows = await this.rows(key);
      // One live turn per Bot. Decisions on different cards are independent.
      if (rows.some(old => old.scope === row.scope && old.namespace === row.namespace &&
        (old.requestId === row.requestId || (old.namespace === "turn" && !old.continued) ||
          (old.namespace === "decide" && row.namespace === "decide" && old.confirmId === row.confirmId)))) return false;
      const raw = JSON.stringify([...rows, row]);
      if (utf8(raw).length > 64 * 1024) return false;
      await this.storage.set(key, raw);
      return await this.storage.get(key) === raw;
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
      for (const key of [PRIVATE_REQUESTS_KEY, ACTION_REQUESTS_KEY]) {
        const rows = await this.rows(key);
        const keep = rows.filter(row => !matches(row));
        if (keep.length === rows.length) continue;
        if (keep.length) await this.storage.set(key, JSON.stringify(keep));
        else await this.storage.delete(key);
      }
    });
  }

  clear(): Promise<void> {
    return this.serial(async () => { await Promise.all([this.storage.delete(PRIVATE_REQUESTS_KEY), this.storage.delete(ACTION_REQUESTS_KEY)]); });
  }
}

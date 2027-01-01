import { isBotSpaceId, utf8 } from "@dsh-mobile/protocol";
import type { KeyValueStore } from "../contracts/storage.ts";

// Independent AtomicFile in PlatformSecureStore. Cache eviction must never lose a lookup key.
export const PRIVATE_REQUESTS_KEY = "dsh-mobile.bot.requests.v1";
// Older builds reject the whole turn/decision journal if they encounter a new namespace.
export const ACTION_REQUESTS_KEY = "dsh-mobile.bot.action-requests.v1";
export const KNOWLEDGE_REQUESTS_KEY = "dsh-mobile.bot.knowledge-requests.v1";
// CET-055 dispatch-config operations live in their own AtomicFile key so older builds stay unaffected.
export const DISPATCH_REQUESTS_KEY = "dsh-mobile.bot.dispatch-requests.v1";
export const OUTCOME_HISTORY_KEY = "dsh-mobile.bot.outcome-history.v1";
export type DispatchRequestNamespace = "origin" | "prepare" | "revise" | "confirm" | "dismiss";
export interface DispatchJournalEntry {
  readonly scope: string;
  readonly login: string;
  readonly threadId: string;
  readonly spaceId?: string;
  readonly contextId?: string;
  readonly namespace: DispatchRequestNamespace;
  readonly operationId: string;
  readonly previewId?: string;
  /** Plan controls use the same non-evictable confirm journal, with an exact read-back coordinate. */
  readonly planTurnId?: string;
  readonly originRef?: string;
  readonly createdAt: number;
}
function validDispatchEntry(row: DispatchJournalEntry): boolean {
  return !!row && /^[a-f0-9]{64}$/.test(row.scope) && /^[a-f0-9]{64}$/.test(row.login)
    && Number.isSafeInteger(row.createdAt) && row.createdAt > 0
    && ["origin", "prepare", "revise", "confirm", "dismiss"].includes(row.namespace)
    && typeof row.threadId === "string" && row.threadId.length > 0 && row.threadId.length <= 512
    && typeof row.operationId === "string" && row.operationId.length > 0 && row.operationId.length <= 512
    && (row.planTurnId === undefined || (row.namespace === "confirm" && typeof row.planTurnId === "string"
      && row.planTurnId.length > 0 && row.planTurnId.length <= 128))
    && (row.previewId === undefined || (typeof row.previewId === "string" && row.previewId.length > 0 && row.previewId.length <= 128))
    && (row.originRef === undefined || (typeof row.originRef === "string" && row.originRef.length > 0 && row.originRef.length <= 128));
}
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
  | { namespace: "knowledge"; spaceId: string; spaceRevision: number; libraryId: string }
);
export type PrivateRequest = RequestOwner & Coordinates;
export type KnowledgeRequest = Extract<PrivateRequest, { namespace: "knowledge" }>;

// Reuse the owner and topic retirement rules. Only digests identify a file, its version and the accepted turn.
type OutcomeLink = { origin: PrivateRequest; versionKey: string; nextTurnKey: string };
function validOutcome(row: OutcomeLink): boolean {
  return !!row && Object.keys(row).length === 3 && valid(row.origin) && row.origin.namespace === "turn" &&
    [row.origin.requestId, row.versionKey, row.nextTurnKey].every(id => typeof id === "string" && /^[a-f0-9]{64}$/u.test(id));
}

function requestKey(row: PrivateRequest) {
  return row.namespace === "knowledge" ? KNOWLEDGE_REQUESTS_KEY : row.namespace === "action" ? ACTION_REQUESTS_KEY : PRIVATE_REQUESTS_KEY;
}

function valid(row: PrivateRequest): boolean {
  return !!row && /^[a-f0-9]{64}$/.test(row.scope) && /^[a-f0-9]{64}$/.test(row.login)
    && [row.createdAt, row.grant, row.registrationEpoch].every(n => Number.isSafeInteger(n) && n > 0)
    && (row.namespace === "turn" || row.namespace === "action" || (row.namespace === "decide" && typeof row.confirmId === "string" && !!row.confirmId)
      || (row.namespace === "knowledge" && isBotSpaceId(row.libraryId) && isBotSpaceId(row.spaceId) && isBotSpaceId(row.requestId)
        && row.contextId === undefined && Number.isSafeInteger(row.spaceRevision) && row.spaceRevision > 0))
    && [row.nodeId, row.botId, row.registrationId, row.threadId, row.requestId].every(id => typeof id === "string" && id.length > 0 && id.length <= 512)
    && [row.spaceId,row.contextId].every(id => id === undefined || (typeof id === "string" && !!id && id.length <= 512))
    && Object.keys(row).every(key => ["scope", "login", "nodeId", "botId", "registrationId", "registrationEpoch", "grant", "threadId",
      "namespace", "createdAt", "requestId", "spaceId", "contextId", ...(row.namespace === "knowledge" ? ["libraryId", "spaceRevision"]
        : row.namespace === "decide" ? ["confirmId"] : row.namespace === "turn" && row.continued === true ? ["continued"] : [])].includes(key));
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
    if (!Array.isArray(rows) || !rows.every(row => valid(row) && requestKey(row) === key)) throw new Error("待核实记录损坏");
    return rows;
  }

  list(scope: string): Promise<PrivateRequest[]> {
    return this.serial(async () => (await this.rows()).filter(row => row.scope === scope));
  }

  actions(scope: string): Promise<PrivateRequest[]> {
    return this.serial(async () => (await this.rows(ACTION_REQUESTS_KEY)).filter(row => row.scope === scope));
  }

  knowledge(scope: string, threadId: string): Promise<KnowledgeRequest | undefined> {
    return this.serial(async () => (await this.rows(KNOWLEDGE_REQUESTS_KEY)).find((row): row is KnowledgeRequest =>
      row.namespace === "knowledge" && row.scope === scope && row.threadId === threadId));
  }

  // Queue at the clear acknowledgement, before a fresh source can reserve a new action.
  clearActions(scope: string, threadId: string): Promise<string[]> {
    return this.serial(async () => {
      await this.retireOutcomes(row => row.scope === scope && row.threadId === threadId);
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
      const key = requestKey(row);
      // New grants cannot recover receipts scoped to a retired policy revision.
      const rows = (await this.rows(key)).filter(old => !(old.namespace === "knowledge" && row.namespace === "knowledge"
        && old.scope === row.scope && old.threadId === row.threadId && (old.spaceId !== row.spaceId || old.spaceRevision !== row.spaceRevision)));
      // One live turn per Bot. Decisions on different cards are independent.
      if (rows.some(old => old.scope === row.scope && old.namespace === row.namespace &&
        (old.requestId === row.requestId || (old.namespace === "turn" && !old.continued) ||
          (old.namespace === "knowledge" && old.threadId === row.threadId) ||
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
      await this.retireOutcomes(matches);
      for (const key of [PRIVATE_REQUESTS_KEY, ACTION_REQUESTS_KEY, KNOWLEDGE_REQUESTS_KEY]) {
        const rows = await this.rows(key);
        const keep = rows.filter(row => !matches(row));
        if (keep.length === rows.length) continue;
        if (keep.length) await this.storage.set(key, JSON.stringify(keep));
        else await this.storage.delete(key);
      }
    });
  }

  clear(): Promise<void> {
    return this.serial(async () => {
      await Promise.all([
        this.storage.delete(PRIVATE_REQUESTS_KEY),
        this.storage.delete(ACTION_REQUESTS_KEY),
        this.storage.delete(KNOWLEDGE_REQUESTS_KEY),
        this.storage.delete(DISPATCH_REQUESTS_KEY),
        this.storage.delete(OUTCOME_HISTORY_KEY),
      ]);
    });
  }

  private async outcomeRows(): Promise<OutcomeLink[]> {
    const raw = await this.storage.get(OUTCOME_HISTORY_KEY);
    if (raw === null) return [];
    try {
      const rows = utf8(raw).length <= 65536 && JSON.parse(raw);
      if (Array.isArray(rows) && rows.length <= 64 && rows.every(validOutcome)) return rows;
    } catch { /* This optional index cannot block the request journal. */ }
    await this.storage.delete(OUTCOME_HISTORY_KEY);
    return [];
  }

  private async retireOutcomes(matches: (row: PrivateRequest) => boolean): Promise<void> {
    try {
      const rows = await this.outcomeRows();
      const keep = rows.filter(row => !matches(row.origin));
      if (keep.length === rows.length) return;
      if (keep.length) await this.storage.set(OUTCOME_HISTORY_KEY, JSON.stringify(keep));
      else await this.storage.delete(OUTCOME_HISTORY_KEY);
    } catch { await this.storage.delete(OUTCOME_HISTORY_KEY).catch(() => {}); }
  }

  readOutcomes(scope: string, threadId: string) {
    return this.serial(async () => (await this.outcomeRows()).filter(row => row.origin.scope === scope && row.origin.threadId === threadId));
  }

  recordOutcome(owner: RequestOwner, threadId: string, digest: string, versionKey: string, nextTurnKey: string) {
    return this.serial(async () => {
      const link: OutcomeLink = { origin: { ...owner, namespace: "turn", threadId, requestId: digest, createdAt: Date.now() }, versionKey, nextTurnKey };
      if (!validOutcome(link)) return;
      const rows = (await this.outcomeRows()).filter(row => row.origin.scope !== owner.scope || row.origin.requestId !== digest).slice(-63);
      rows.push(link);
      while (utf8(JSON.stringify(rows)).length > 65536) rows.shift();
      await this.storage.set(OUTCOME_HISTORY_KEY, JSON.stringify(rows));
    });
  }

  private async dispatchRows(): Promise<DispatchJournalEntry[]> {
    const raw = await this.storage.get(DISPATCH_REQUESTS_KEY);
    if (raw === null) return [];
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || !rows.every(validDispatchEntry)) throw new Error("派发待核实记录损坏");
    return rows;
  }

  /** Persist & read-back BEFORE issuing any mutating CET-055 RPC (fail-closed if storage write fails). */
  reserveDispatch(entry: DispatchJournalEntry): Promise<boolean> {
    return this.serial(async () => {
      if (!validDispatchEntry(entry)) return false;
      const rows = await this.dispatchRows();
      if (rows.some(r => r.scope === entry.scope && r.namespace === entry.namespace && (r.operationId === entry.operationId
        || (entry.planTurnId && entry.planTurnId === r.planTurnId && r.login === entry.login && r.threadId === entry.threadId
          && r.spaceId === entry.spaceId && r.contextId === entry.contextId)))) {
        return false;
      }
      // Never silently evict unresolved `confirm` records. Prune oldest non-confirm rows first; fail closed if still full.
      const next = [...rows, entry];
      while (next.length > 128 || utf8(JSON.stringify(next)).length > 64 * 1024) {
        const dropIndex = next.findIndex((r, idx) => idx < next.length - 1 && r.namespace !== "confirm");
        if (dropIndex === -1) return false;
        next.splice(dropIndex, 1);
      }
      const raw = JSON.stringify(next);
      await this.storage.set(DISPATCH_REQUESTS_KEY, raw);
      return (await this.storage.get(DISPATCH_REQUESTS_KEY)) === raw;
    }).catch(() => false);
  }

  listDispatch(scope: string): Promise<DispatchJournalEntry[]> {
    return this.serial(async () => (await this.dispatchRows()).filter(r => r.scope === scope));
  }

  retireDispatch(matches: (row: DispatchJournalEntry) => boolean): Promise<void> {
    return this.serial(async () => {
      const rows = await this.dispatchRows();
      const keep = rows.filter(r => !matches(r));
      if (keep.length === rows.length) return;
      if (keep.length) await this.storage.set(DISPATCH_REQUESTS_KEY, JSON.stringify(keep));
      else await this.storage.delete(DISPATCH_REQUESTS_KEY);
    });
  }
}

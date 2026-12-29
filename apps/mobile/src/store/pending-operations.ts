import { sha256 } from "@noble/hashes/sha2.js";
import { CAP_PLATFORM_SESSION_ACCESS, b64urlEncode, isPlatformBusinessOperationId, isPlatformSessionId, platformCanonicalJson, utf8 } from "@dsh-mobile/protocol";
import type { KeyValueStore } from "../contracts/storage.ts";
import { businessRecord, PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import type { PlatformConnection } from "../transport/platform-connections.ts";
import { pendingKey, type PendingSettlementRecord } from "./platform-business/types.ts";
import { platformScopeKey, type PlatformScope } from "./platform-scope.ts";

type Coordinate = Pick<PendingSettlementRecord, "sessionId" | "kind" | "pendingId">;
type Operation = Coordinate & Pick<PendingSettlementRecord, "interactionKey" | "updatedAt"> & { operationId: string };
const prefix = "dsh-mobile.pending.v1.";
const digest = (text: string) => b64urlEncode(sha256(utf8(text)));
const scopePrefix = (scope: PlatformScope) => `${prefix}${scope.hostId}.${digest(platformScopeKey(scope))}.`;

function partition(connection: PlatformConnection): string {
  const { platformId, platformOrigin, loginSessionId, registrationEpoch } = connection.subject;
  return scopePrefix(connection.identity) + digest(platformCanonicalJson([
    platformId, platformOrigin, loginSessionId, registrationEpoch, connection.context.principal.authEpoch,
  ])) + ".";
}

const storageFailure = () => new PlatformBusinessRpcError("interaction/storage");
const storageKey = (start: string, item: Coordinate) => start + digest(pendingKey(item));

export function canCheckPendingOperation(connection: PlatformConnection, caps: readonly string[]) {
  return connection.context.mode === "shared" && (caps.includes(CAP_PLATFORM_SESSION_ACCESS) || caps.includes("session/operation/get"));
}

function parse(raw: string): Operation {
  const item = businessRecord(JSON.parse(raw));
  if (!item || !isPlatformBusinessOperationId(item.operationId) || !isPlatformSessionId(item.sessionId)
    || !isPlatformSessionId(item.pendingId) || (item.kind !== "approval" && item.kind !== "question")
    || typeof item.updatedAt !== "number" || !Number.isSafeInteger(item.updatedAt) || item.updatedAt <= 0
    || (item.interactionKey !== undefined && !isPlatformSessionId(item.interactionKey))
    || Object.keys(item).length !== (item.interactionKey === undefined ? 5 : 6)) throw storageFailure();
  return { sessionId: item.sessionId, pendingId: item.pendingId, kind: item.kind, operationId: item.operationId,
    updatedAt: item.updatedAt, ...(item.interactionKey !== undefined && { interactionKey: item.interactionKey }) };
}

/** The shared operation ledger returns no pendingId. The locally reserved id binds it to one answer. */
export function pendingOperationResult(value: unknown, item: PendingSettlementRecord) {
  const row = businessRecord(value);
  if (!row || !item.operationId || row.operationId !== item.operationId || row.sessionId !== item.sessionId
    || Object.keys(row).length !== 7 || row.requestId !== null || row.messageId !== null || row.sequence !== null) return;
  if (row.status === "committed" && row.error === null) return "settled";
  // A competing answer is terminal for this operation. It does not prove who settled the interaction.
  if (row.status === "failed" && row.error === "operation/conflict") return "conflict";
}

/** One lock per pending card, not an outbox. No answer, question text, arguments, or credentials. */
export class PendingOperations {
  private readonly storage: KeyValueStore;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(storage: KeyValueStore) { this.storage = storage; }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job).catch(error => {
      if (error instanceof PlatformBusinessRpcError) throw error;
      throw storageFailure();
    });
    this.tail = result.catch(() => {});
    return result;
  }

  read(connection: PlatformConnection, caps: readonly string[]): Promise<Record<string, PendingSettlementRecord>> {
    return this.serial(async () => {
      const start = partition(connection);
      const receipts: Record<string, PendingSettlementRecord> = {};
      const seen = new Set<string>();
      for (const key of await this.storage.keys(start)) {
        if (!key.startsWith(start)) continue;
        const raw = await this.storage.get(key);
        if (!raw) throw storageFailure();
        const item = parse(raw);
        if (storageKey(start, item) !== key || seen.has(item.operationId)) throw storageFailure();
        seen.add(item.operationId);
        const id = pendingKey(item);
        receipts[id] = { ...item, key: id, status: "closed-unconfirmed", detail: canCheckPendingOperation(connection, caps)
          ? "结果待核实，请刷新原会话查询原操作" : "电脑不支持原操作查询，请在电脑端核实，不能重复提交" };
      }
      return receipts;
    });
  }

  reserve(connection: PlatformConnection, item: PendingSettlementRecord, operationId: string, current: () => boolean): Promise<void> {
    return this.serial(async () => {
      const key = storageKey(partition(connection), item);
      if (await this.storage.get(key) !== null) throw new PlatformBusinessRpcError("operation/unknown");
      if (!current()) throw new PlatformBusinessRpcError("authority/unavailable");
      const { sessionId, pendingId, kind, interactionKey, updatedAt } = item;
      const raw = JSON.stringify({ sessionId, pendingId, kind, interactionKey, updatedAt, operationId });
      parse(raw);
      await this.storage.set(key, raw);
      if (await this.storage.get(key) !== raw) throw storageFailure();
    });
  }

  settle(connection: PlatformConnection, item: Coordinate & { operationId: string }): Promise<void> {
    return this.serial(async () => {
      const key = storageKey(partition(connection), item);
      const raw = await this.storage.get(key);
      if (raw !== null && parse(raw).operationId === item.operationId) await this.storage.delete(key);
    });
  }

  retireLogin(): Promise<void> { return this.retire(prefix); }
  retireScope(scope: PlatformScope): Promise<void> { return this.retire(scopePrefix(scope)); }
  forgetHost(hostId: string): Promise<void> { return this.retire(`${prefix}${hostId}.`); }
  reconcileHosts(hostIds: readonly string[]): Promise<void> {
    const allowed = new Set(hostIds);
    return this.retire(prefix, key => !allowed.has(key.slice(prefix.length).split(".")[0]!));
  }
  retireSession(connection: PlatformConnection, sessionId: string): Promise<void> {
    return this.retire(partition(connection), async key => {
      const raw = await this.storage.get(key);
      return raw !== null && parse(raw).sessionId === sessionId;
    });
  }

  private retire(start: string, matches: (key: string) => boolean | Promise<boolean> = () => true): Promise<void> {
    return this.serial(async () => {
      for (const key of await this.storage.keys(start)) if (key.startsWith(start) && await matches(key)) await this.storage.delete(key);
    });
  }
}

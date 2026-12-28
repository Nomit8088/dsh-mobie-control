import {
  b64urlDecode, isPersonalKey, isPersonalOperationId, isPersonalResourceId, isPlatformBase64url,
  parseBotTurnStatusResponse, parsePersonalOperation, parsePersonalRpc, personalHash, platformExact,
  PERSONAL_STATUSES, toHex, utf8, type PersonalRpc, type PersonalStatus,
} from "@dsh-mobile/protocol";
import { loadBinding, type PersonalClient } from "../access.ts";
import { writeJournalRow } from "../journal-write.ts";
import type { PersonalNative } from "../socket.ts";

type Method = "bot/turn/send" | "bot/thread/create" | "bot/model/set";
export type BotWrite = PersonalRpc<Method>;
export interface BotRecord {
  operationId: string; method: Method; scope: string; grantRev: number; resourceId: string;
  requestDigest: string; status: PersonalStatus; createdAt: number; updatedAt: number; resultId?: string;
}
export const pending = (row: BotRecord) => ["unknown", "intent", "dispatching", "accepted", "running"].includes(row.status);
export function blocksWrite(row: BotRecord, method: Method, resourceId: string) {
  if (!pending(row)) return false;
  if (method !== "bot/turn/send") return row.method === method;
  return row.method === "bot/model/set" || (row.method === method && row.resourceId === resourceId);
}
const KEY = "bot-operations";
const positive = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const valid = (row: BotRecord) => row && platformExact(row, {
  operationId: isPersonalOperationId, method: m => m === "bot/turn/send" || m === "bot/thread/create" || m === "bot/model/set",
  scope: isPersonalKey, grantRev: positive, resourceId: isPersonalResourceId, requestDigest: isPersonalKey,
  status: v => PERSONAL_STATUSES.some(s => s === v), createdAt: positive, updatedAt: positive,
  ...(Object.hasOwn(row, "resultId") && { resultId: isPersonalResourceId }),
});

// One native file per binding. Reconnect may race a final write from the prior socket.
let tail: Promise<unknown> = Promise.resolve();
function serial<T>(run: () => Promise<T>) {
  const task = tail.then(run);
  tail = task.catch(() => {});
  return task;
}

async function read(native: PersonalNative, keyRef: string): Promise<BotRecord[]> {
  const raw = await native.personalStorageGet(keyRef, KEY);
  if (raw === null) return [];
  const data = JSON.parse(raw);
  if (JSON.stringify(data) !== raw || !platformExact(data, { schema: v => v === 1, rows: Array.isArray })
    || !data.rows.every(valid) || new Set(data.rows.map((r: BotRecord) => r.operationId)).size !== data.rows.length) {
    throw new Error("storage/unavailable");
  }
  return data.rows;
}

export function pendingBotCount(native: PersonalNative, keyRef: string) {
  return serial(async () => {
    const binding = await loadBinding(native, keyRef);
    if (binding.kind !== "bot") throw new Error("auth/invalid");
    return (await read(native, keyRef)).filter(r => r.grantRev === binding.grantRev && pending(r)).length;
  });
}

/** The payload never joins the journal. Only the caller holding this exact new reservation may send it. */
export class BotJournal {
  private readonly client: PersonalClient;
  private readonly scope: string;
  private readonly check: () => void;

  constructor(client: PersonalClient, check: () => void) {
    this.client = client;
    this.check = check;
    const { kind, targetId, bindingId, deviceKey, grantRev } = client.binding;
    if (kind !== "bot" || client.context.kind !== "bot" || !grantRev || targetId !== client.context.targetId) throw new Error("auth/invalid");
    this.scope = personalHash([kind, targetId, client.context.ownerRef, deviceKey, bindingId, grantRev, client.context.botId]);
  }

  list() {
    return serial(async () => {
      this.check();
      const rows = await read(this.client.native, this.client.binding.keyRef);
      this.check();
      return rows.filter(row => row.scope === this.scope && row.grantRev === this.client.binding.grantRev);
    });
  }

  private save(row: BotRecord, fresh = false) {
    return serial(async () => {
      this.check();
      const { native, binding } = this.client;
      const rows = await read(native, binding.keyRef);
      this.check();
      const index = rows.findIndex(r => r.operationId === row.operationId);
      const old = rows[index];
      if (!valid(row) || row.scope !== this.scope || (fresh ? !!old : !old || old.scope !== this.scope
        || old.requestDigest !== row.requestDigest || old.resultId && row.resultId !== old.resultId)) throw new Error("operation/conflict");
      // A second connection may have reserved an operation since this screen was loaded.
      if (fresh && rows.some(r => r.scope === this.scope && r.grantRev === row.grantRev
        && blocksWrite(r, row.method, row.resourceId))) throw new Error("operation/conflict");
      if (old && (!pending(old) || (old.status === row.status && old.resultId === row.resultId))) return old;
      return writeJournalRow(this.client, KEY, rows, index, row, this.check);
    });
  }

  async reserve(method: Method, resourceId: string, args: object) {
    this.check();
    const random = await this.client.native.randomBytes(16);
    if (!isPlatformBase64url(random, 16)) throw new Error("storage/unavailable");
    const operationId = toHex(b64urlDecode(random));
    const req = parsePersonalRpc({ t: "req", method, id: operationId, operationId,
      args: method === "bot/turn/send" ? { ...args, requestId: operationId } : args }, "bot");
    if (!req || req.method !== method || utf8(JSON.stringify(req)).length > this.client.context.limits.maxFrameBytes) {
      throw new Error("protocol/args-invalid");
    }
    const now = Date.now();
    const record = await this.save({ scope: this.scope, grantRev: this.client.binding.grantRev, operationId,
      method, resourceId, requestDigest: personalHash({ v: 1, method, resourceId, args: req.args }),
      status: "unknown", createdAt: now, updatedAt: now }, true);
    return { req: record.status === "unknown" ? req : undefined, record };
  }

  settle(row: BotRecord, status: PersonalStatus, resultId?: string) {
    return this.save({ ...row, status, updatedAt: Date.now(), ...(resultId && { resultId }) });
  }

  async query(row: BotRecord) {
    this.check();
    const { operationId, resourceId } = row;
    if (row.method === "bot/turn/send") {
      const proof = parseBotTurnStatusResponse(await this.client.read("bot/turn/status", { requestId: operationId, threadId: resourceId }));
      // A reserved turn already has an id even when preflight stopped before the model call.
      if (!proof || proof.requestId !== operationId || (row.resultId && row.resultId !== proof.turnId)
        || (!proof.turnId && proof.status !== "not_dispatched" && proof.status !== "unknown")) return this.settle(row, "unknown");
      return this.settle(row, proof.status, proof.turnId);
    }
    const proof = parsePersonalOperation(await this.client.read("personal/operation/get", { operationId }));
    if (!proof || !("method" in proof) || proof.operationId !== operationId || proof.method !== row.method
      || proof.resourceId !== resourceId || proof.status === "unknown") return row;
    return this.settle(row, proof.status, proof.resultId);
  }
}

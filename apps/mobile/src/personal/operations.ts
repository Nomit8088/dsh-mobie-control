import {
  b64urlDecode, isPersonalKey, isPersonalOperationId, isPersonalResourceId, isPlatformBase64url, parsePersonalOperation,
  parsePersonalRpc, personalHash, PERSONAL_STATUSES, platformExact, toHex, utf8, type PersonalRpc, type PersonalStatus,
} from "@dsh-mobile/protocol";
import { loadBinding, type PersonalClient } from "./access.ts";
import { writeJournalRow } from "./journal-write.ts";
import type { PersonalNative } from "./socket.ts";

type ResponseMethod = "approval/respond" | "question/respond";
type Method = "session/send" | "session/create" | ResponseMethod;
export interface OperationRecord {
  scope: string; grantRev: number; operationId: string; method: Method; resourceId: string;
  requestDigest: string; status: PersonalStatus; createdAt: number; updatedAt: number; resultId?: string;
  pendingId?: string; interactionKey?: string;
}

const isResponse = (m: unknown): m is ResponseMethod => m === "approval/respond" || m === "question/respond";
const positive = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
function valid(row: OperationRecord) {
  return row && platformExact(row, { scope: isPersonalKey, grantRev: positive, operationId: isPersonalOperationId,
    method: m => m === "session/send" || m === "session/create" || isResponse(m), resourceId: isPersonalResourceId, requestDigest: isPersonalKey,
    status: s => PERSONAL_STATUSES.some(value => value === s), createdAt: positive, updatedAt: positive,
    ...(isResponse(row.method) && { pendingId: isPersonalResourceId, interactionKey: isPersonalResourceId }),
    ...(row.method === "session/create" && Object.hasOwn(row, "resultId") && { resultId: isPersonalResourceId }) });
}

// A reconnect may still overlap the previous socket's last native write.
let writes: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>) {
  const result = writes.then(job);
  writes = result.catch(() => {});
  return result;
}

export const pendingOperation = (record: OperationRecord) => ["intent", "dispatching", "unknown", "running"].includes(record.status)
  || isResponse(record.method) && record.status === "accepted";

async function readRecords(native: PersonalNative, keyRef: string): Promise<OperationRecord[]> {
  const raw = await native.personalStorageGet(keyRef, "operations");
  if (raw === null) return [];
  const data = JSON.parse(raw);
  if (JSON.stringify(data) !== raw || !platformExact(data, { schema: v => v === 1, rows: Array.isArray })
    || !data.rows.every(valid) || new Set(data.rows.map((r: OperationRecord) => r.operationId)).size !== data.rows.length) {
    throw new Error("storage/unavailable");
  }
  return data.rows;
}

/** The offline switch prompt receives a count, never a prior environment's operation details. */
export function pendingPersonalCount(native: PersonalNative, keyRef: string) {
  return serial(async () => {
    const { grantRev } = await loadBinding(native, keyRef);
    if (grantRev === null) return 0;
    const rows = await readRecords(native, keyRef);
    return rows.filter(row => row.grantRev === grantRev && pendingOperation(row)).length;
  });
}

export class PersonalOperations {
  private readonly client: PersonalClient;
  private readonly reserved?: (record: OperationRecord) => void;
  readonly scope: string;

  constructor(client: PersonalClient, reserved?: (record: OperationRecord) => void) {
    this.client = client;
    this.reserved = reserved;
    const { kind, targetId, deviceKey, bindingId, grantRev } = client.binding;
    this.scope = personalHash([kind, targetId, client.context.ownerRef, deviceKey, bindingId, grantRev]);
  }

  private async load(): Promise<OperationRecord[]> {
    const { native, binding } = this.client;
    this.client.check();
    const rows = await readRecords(native, binding.keyRef);
    this.client.check();
    return rows;
  }

  private save(row: OperationRecord, reserve = false) {
    return serial(async () => {
      const rows = await this.load();
      const index = rows.findIndex(r => r.operationId === row.operationId);
      const old = rows[index];
      if (reserve ? !!old : !old || old.scope !== this.scope || old.requestDigest !== row.requestDigest) throw new Error("operation/conflict");
      // Re-read under the same lock as reservation. A screen can be stale after a lost acknowledgement.
      if (reserve && !isResponse(row.method) && rows.some(r => r.scope === row.scope && r.method === row.method
        && (row.method === "session/create" || r.resourceId === row.resourceId) && pendingOperation(r))) throw new Error("operation/conflict");
      // A reconnect rotates the interaction key. An unresolved decision still belongs to the same pending request.
      if (reserve && isResponse(row.method) && rows.some(r => r.scope === row.scope && r.resourceId === row.resourceId
        && r.method === row.method && r.pendingId === row.pendingId
        && (pendingOperation(r) || r.interactionKey === row.interactionKey && r.status !== "not_dispatched"))) throw new Error("operation/conflict");
      if (old && !pendingOperation(old)) return old;
      if (old && ["accepted", "running"].includes(old.status) && ["unknown", "intent", "dispatching"].includes(row.status)) return old;
      return writeJournalRow(this.client, "operations", rows, index, row, () => this.client.check());
    });
  }

  list() {
    return serial(async () => (await this.load()).filter(r => r.scope === this.scope && r.grantRev === this.client.binding.grantRev));
  }

  private async lookup(record: OperationRecord) {
    const { operationId } = record;
    const evidence = parsePersonalOperation(await this.client.read("personal/operation/get", { operationId }));
    this.client.check();
    if (!evidence || evidence.operationId !== operationId || !("method" in evidence) || evidence.method !== record.method
      || evidence.resourceId !== record.resourceId || evidence.status === record.status) return record;
    return this.save({ ...record, status: evidence.status, updatedAt: Date.now(),
      ...(evidence.resultId && { resultId: evidence.resultId }) });
  }

  async recover() {
    const records = await this.list();
    for (const record of records) if (pendingOperation(record)) await this.lookup(record);
    return this.list();
  }

  send(sessionId: string, text: string, current?: () => boolean) {
    return this.write("session/send", sessionId, requestId => ({ sessionId, requestId, mode: "queue", content: [{ type: "text", text }] }), current);
  }

  create(workspaceId: string, current?: () => boolean) {
    return this.write("session/create", workspaceId, () => ({ workspaceId }), current);
  }

  respond(method: ResponseMethod, args: PersonalRpc<ResponseMethod>["args"], current: () => boolean) {
    return this.write(method, args.sessionId, () => args, current);
  }

  private async write(method: Method, resourceId: string, buildArgs: (id: string) => PersonalRpc<Method>["args"], current?: () => boolean) {
    const { client } = this;
    client.check();
    if (!client.supports(method) || (method === "session/create" && (client.context.kind !== "workbench" || !client.context.workspaceIds.includes(resourceId)))) {
      throw new Error("permission/denied");
    }
    const random = await client.native.randomBytes(16);
    if (!isPlatformBase64url(random, 16)) throw new Error("storage/unavailable");
    const operationId = toHex(b64urlDecode(random));
    const args = buildArgs(operationId);
    const req = parsePersonalRpc({ t: "req", method, id: operationId, operationId, args }, "workbench");
    if (!req || req.method !== method || utf8(JSON.stringify(req)).length > client.context.limits.maxFrameBytes) {
      throw new Error("protocol/args-invalid");
    }
    const now = Date.now();
    const record = await this.save({ scope: this.scope, grantRev: client.binding.grantRev, operationId, method, resourceId,
      ...("interactionKey" in req.args && { interactionKey: req.args.interactionKey, pendingId: req.args.pendingId }),
      requestDigest: personalHash({ v: 1, method, resourceId, args }), status: "unknown", createdAt: now, updatedAt: now }, true);
    if (record.status !== "unknown") return record;
    this.reserved?.({ ...record });
    client.check();
    if (current && !current()) return this.save({ ...record, status: "not_dispatched", updatedAt: Date.now() });
    // Only this explicit user gesture has the payload. Recovery has no dispatch path.
    let value: unknown;
    try { value = await client.dispatch(req); }
    catch { client.check(); return record; }
    client.check();
    if (isResponse(method) && platformExact(value, { submitted: v => v === true,
      settleState: s => s === "submitted" || s === "queued" || s === "settled" })) {
      // The RPC acknowledges submission. A Web decision or a disappearing card cannot settle this phone's operation.
      const accepted = await this.save({ ...record, status: "accepted", updatedAt: Date.now() });
      if ((value as { settleState: string }).settleState !== "settled") return accepted;
      try { return await this.lookup(accepted); } catch { client.check(); return accepted; }
    }
    if (method === "session/send" && platformExact(value, { accepted: v => v === true })) {
      return this.save({ ...record, status: "accepted", updatedAt: Date.now() });
    }
    if (method === "session/create" && platformExact(value, { sessionId: isPersonalResourceId, workspaceId: id => id === resourceId })) {
      return this.save({ ...record, status: "completed", updatedAt: Date.now(), resultId: (value as { sessionId: string }).sessionId });
    }
    return record;
  }
}

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BotError,
  botCanonicalJson,
  getBotConnectorServiceSpec,
  isBotConnectorPolicyForApp,
  type BotConnectorApp,
  type BotConnectorOperationState,
  type BotConnectorPolicy,
  type BotErrorCode,
} from "@dsh-mobile/protocol";

const MAX_DECRYPTED_POLICY_BYTES = 32 * 1024;
const TERMINAL_RETENTION_MS = 30 * 86_400_000;
const TERMINAL_STATES = new Set<BotConnectorOperationState>(["applied", "cancelled", "expired", "failed", "unknown"]);

export interface ConnectorSlotRow {
  readonly slotKey: string;
  readonly ownerKey: string;
  readonly app: BotConnectorApp;
  readonly instance: string;
  readonly generation: string;
  readonly settingsRevision: number;
  readonly updatedAt: number;
}

export interface ConnectorServiceRecord {
  readonly slotKey: string;
  readonly service: string;
  readonly rev: number;
  readonly generation: string;
  readonly policy: BotConnectorPolicy;
  readonly updatedAt: number;
}

export type ConnectorServiceLookup =
  | { readonly state: "missing" }
  | { readonly state: "corrupted"; readonly rev: number }
  | { readonly state: "ok"; readonly record: ConnectorServiceRecord };

export interface ConnectorExceptionRow {
  readonly slotKey: string;
  readonly service: string;
  readonly botId: string;
  readonly rev: number;
  readonly blocked: boolean;
  readonly updatedAt: number;
}

export interface ConnectorChangeRow {
  readonly ownerKey: string;
  readonly operationId: string;
  readonly slotKey: string;
  readonly digest: string;
  readonly state: BotConnectorOperationState;
  readonly revision: number | null;
  readonly code: BotErrorCode | null;
  readonly expiresAt: number | null;
  readonly updatedAt: number;
}

export function connectorOwnerKey(platformId: string, platformOrigin: string, nodeId: string, accountId: string): string {
  return createHash("sha256").update(JSON.stringify([platformId, platformOrigin, nodeId, accountId])).digest("hex");
}

export function connectorSlotKey(ownerKey: string, app: BotConnectorApp, instance: string): string {
  return createHash("sha256").update(JSON.stringify([ownerKey, app, instance])).digest("hex");
}

export function connectorChangeDigest(value: unknown): string {
  return createHash("sha256").update(botCanonicalJson(value)).digest("hex");
}

export function newConnectorGeneration(): string {
  return randomBytes(16).toString("hex");
}

export function defaultDisabledPolicy(app: BotConnectorApp, service: string): BotConnectorPolicy {
  const spec = getBotConnectorServiceSpec(app, service);
  if (!spec) throw new BotError("protocol/args-invalid", `unknown service ${app}:${service}`);
  const resource = spec.defaultResource === "primary"
    ? { kind: "primary" as const }
    : { kind: "account" as const };
  return {
    service: spec.service,
    actions: [],
    resource: spec.allowedResources.includes(resource.kind) ? resource : { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  };
}

function samePolicy(a: BotConnectorPolicy, b: BotConnectorPolicy): boolean {
  return botCanonicalJson(a) === botCanonicalJson(b);
}

/**
 * Persists connector slot generations, settings revisions, encrypted service policies,
 * per-Bot exceptions, and idempotent authorization change receipts on `ledger.sqlite`.
 */
export class ConnectorAccessStore {
  readonly #db: DatabaseSync;
  readonly #atomic: <T>(fn: () => T) => T;
  #key: Buffer | null = null;

  constructor(db: DatabaseSync, atomic: <T>(fn: () => T) => T, encryptionKey?: Uint8Array) {
    this.#db = db;
    this.#atomic = atomic;
    if (encryptionKey) this.setEncryptionKey(encryptionKey);
    db.exec(`
      CREATE TABLE IF NOT EXISTS connector_slots (
        slot_key TEXT PRIMARY KEY,
        owner_key TEXT NOT NULL,
        app TEXT NOT NULL,
        instance TEXT NOT NULL,
        generation TEXT NOT NULL,
        settings_revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS connector_slots_owner ON connector_slots(owner_key);
      CREATE TABLE IF NOT EXISTS connector_service (
        slot_key TEXT NOT NULL,
        service TEXT NOT NULL,
        rev INTEGER NOT NULL,
        sealed TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (slot_key, service)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS connector_exception (
        slot_key TEXT NOT NULL,
        service TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        rev INTEGER NOT NULL,
        blocked INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (slot_key, service, bot_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS connector_exception_bot ON connector_exception(slot_key, bot_id);
      CREATE TABLE IF NOT EXISTS connector_change (
        owner_key TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        slot_key TEXT NOT NULL,
        digest TEXT NOT NULL,
        state TEXT NOT NULL,
        revision INTEGER,
        code TEXT,
        expires_at INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_key, operation_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS connector_change_owner_time ON connector_change(owner_key, updated_at);
    `);
  }

  setEncryptionKey(key: Uint8Array): void {
    if (key.byteLength !== 32) {
      throw new Error("ConnectorAccessStore requires a 32-byte encryption key");
    }
    this.#key = Buffer.from(key);
  }

  private requireKey(): Buffer {
    if (!this.#key) throw new BotError("authority/unavailable", "connector policy encryption key is unavailable");
    return this.#key;
  }

  private aad(slotKey: string, service: string, rev: number): Buffer {
    return Buffer.from(JSON.stringify(["cetus/connector-service/v1", slotKey, service, rev]));
  }

  private sealPolicy(slotKey: string, service: string, rev: number, generation: string, policy: BotConnectorPolicy): string {
    const key = this.requireKey();
    const plaintext = Buffer.from(JSON.stringify({ generation, policy }), "utf8");
    if (plaintext.byteLength > MAX_DECRYPTED_POLICY_BYTES) {
      throw new BotError("connector/limit-exceeded", "connector service policy exceeds size limit");
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(this.aad(slotKey, service, rev));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }

  private openPolicy(app: BotConnectorApp, slotKey: string, service: string, rev: number, sealed: string): { generation: string; policy: BotConnectorPolicy } | null {
    if (!this.#key) return null;
    try {
      const raw = Buffer.from(sealed, "base64url");
      if (raw.byteLength < 29) return null;
      const decipher = createDecipheriv("aes-256-gcm", this.#key, raw.subarray(0, 12));
      decipher.setAAD(this.aad(slotKey, service, rev));
      decipher.setAuthTag(raw.subarray(12, 28));
      const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
      if (plain.byteLength > MAX_DECRYPTED_POLICY_BYTES) return null;
      const parsed = JSON.parse(plain.toString("utf8")) as { generation?: unknown; policy?: unknown };
      if (typeof parsed.generation !== "string" || !/^[0-9a-f]{32}$/.test(parsed.generation)) return null;
      if (!isBotConnectorPolicyForApp(app, parsed.policy) || parsed.policy.service !== service) return null;
      return { generation: parsed.generation, policy: parsed.policy };
    } catch {
      return null;
    }
  }

  getSlot(slotKey: string): ConnectorSlotRow | null {
    const row = this.#db.prepare(
      "SELECT slot_key, owner_key, app, instance, generation, settings_revision, updated_at FROM connector_slots WHERE slot_key = ?",
    ).get(slotKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      slotKey: String(row.slot_key),
      ownerKey: String(row.owner_key),
      app: String(row.app) as BotConnectorApp,
      instance: String(row.instance),
      generation: String(row.generation),
      settingsRevision: Number(row.settings_revision),
      updatedAt: Number(row.updated_at),
    };
  }

  currentRevision(slotKey: string): number {
    return this.getSlot(slotKey)?.settingsRevision ?? 1;
  }

  listSlotsForOwner(ownerKey: string): ConnectorSlotRow[] {
    const rows = this.#db.prepare(
      "SELECT slot_key, owner_key, app, instance, generation, settings_revision, updated_at FROM connector_slots WHERE owner_key = ? ORDER BY app, instance",
    ).all(ownerKey) as Record<string, unknown>[];
    return rows.map(row => ({
      slotKey: String(row.slot_key),
      ownerKey: String(row.owner_key),
      app: String(row.app) as BotConnectorApp,
      instance: String(row.instance),
      generation: String(row.generation),
      settingsRevision: Number(row.settings_revision),
      updatedAt: Number(row.updated_at),
    }));
  }

  private ensureSlotInTx(ownerKey: string, app: BotConnectorApp, instance: string, now: number, generation?: string): ConnectorSlotRow {
    const slotKey = connectorSlotKey(ownerKey, app, instance);
    const existing = this.getSlot(slotKey);
    if (existing) return existing;
    const gen = generation ?? newConnectorGeneration();
    this.#db.prepare(
      "INSERT INTO connector_slots (slot_key, owner_key, app, instance, generation, settings_revision, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
    ).run(slotKey, ownerKey, app, instance, gen, now);
    return { slotKey, ownerKey, app, instance, generation: gen, settingsRevision: 1, updatedAt: now };
  }

  getService(app: BotConnectorApp, slotKey: string, service: string): ConnectorServiceLookup {
    const row = this.#db.prepare(
      "SELECT rev, sealed, updated_at FROM connector_service WHERE slot_key = ? AND service = ?",
    ).get(slotKey, service) as { rev: number; sealed: string; updated_at: number } | undefined;
    if (!row) return { state: "missing" };
    const opened = this.openPolicy(app, slotKey, service, Number(row.rev), String(row.sealed));
    if (!opened) return { state: "corrupted", rev: Number(row.rev) };
    return {
      state: "ok",
      record: {
        slotKey,
        service,
        rev: Number(row.rev),
        generation: opened.generation,
        policy: opened.policy,
        updatedAt: Number(row.updated_at),
      },
    };
  }

  listServices(app: BotConnectorApp, slotKey: string): Map<string, ConnectorServiceLookup> {
    const rows = this.#db.prepare(
      "SELECT service, rev, sealed, updated_at FROM connector_service WHERE slot_key = ? ORDER BY service",
    ).all(slotKey) as { service: string; rev: number; sealed: string; updated_at: number }[];
    const out = new Map<string, ConnectorServiceLookup>();
    for (const row of rows) {
      const opened = this.openPolicy(app, slotKey, row.service, Number(row.rev), String(row.sealed));
      if (!opened) out.set(row.service, { state: "corrupted", rev: Number(row.rev) });
      else {
        out.set(row.service, {
          state: "ok",
          record: {
            slotKey,
            service: row.service,
            rev: Number(row.rev),
            generation: opened.generation,
            policy: opened.policy,
            updatedAt: Number(row.updated_at),
          },
        });
      }
    }
    return out;
  }

  getException(slotKey: string, service: string, botId: string): ConnectorExceptionRow | null {
    const row = this.#db.prepare(
      "SELECT rev, blocked, updated_at FROM connector_exception WHERE slot_key = ? AND service = ? AND bot_id = ?",
    ).get(slotKey, service, botId) as { rev: number; blocked: number; updated_at: number } | undefined;
    if (!row) return null;
    return {
      slotKey,
      service,
      botId,
      rev: Number(row.rev),
      blocked: Number(row.blocked) === 1,
      updatedAt: Number(row.updated_at),
    };
  }

  listExceptionsForSlot(slotKey: string): ConnectorExceptionRow[] {
    const rows = this.#db.prepare(
      "SELECT service, bot_id, rev, blocked, updated_at FROM connector_exception WHERE slot_key = ? ORDER BY service, bot_id",
    ).all(slotKey) as { service: string; bot_id: string; rev: number; blocked: number; updated_at: number }[];
    return rows.map(row => ({
      slotKey,
      service: row.service,
      botId: row.bot_id,
      rev: Number(row.rev),
      blocked: Number(row.blocked) === 1,
      updatedAt: Number(row.updated_at),
    }));
  }

  getChange(ownerKey: string, operationId: string): ConnectorChangeRow | null {
    const row = this.#db.prepare(
      "SELECT owner_key, operation_id, slot_key, digest, state, revision, code, expires_at, updated_at FROM connector_change WHERE owner_key = ? AND operation_id = ?",
    ).get(ownerKey, operationId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      ownerKey: String(row.owner_key),
      operationId: String(row.operation_id),
      slotKey: String(row.slot_key),
      digest: String(row.digest),
      state: String(row.state) as BotConnectorOperationState,
      revision: row.revision === null || row.revision === undefined ? null : Number(row.revision),
      code: row.code === null || row.code === undefined ? null : (String(row.code) as BotErrorCode),
      expiresAt: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private upsertChangeInTx(row: ConnectorChangeRow): void {
    this.#db.prepare(
      `INSERT INTO connector_change (owner_key, operation_id, slot_key, digest, state, revision, code, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_key, operation_id) DO UPDATE SET
         slot_key = excluded.slot_key,
         digest = excluded.digest,
         state = excluded.state,
         revision = excluded.revision,
         code = excluded.code,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
    ).run(row.ownerKey, row.operationId, row.slotKey, row.digest, row.state, row.revision, row.code, row.expiresAt, row.updatedAt);
  }

  recordPendingChange(input: {
    ownerKey: string;
    operationId: string;
    slotKey: string;
    digest: string;
    state: "needs_auth" | "pending";
    expiresAt: number;
    now: number;
  }): { readonly replayed: boolean; readonly row: ConnectorChangeRow } {
    return this.#atomic(() => {
      const prior = this.getChange(input.ownerKey, input.operationId);
      if (prior) {
        if (prior.digest !== input.digest) throw new BotError("connector/conflict", "operationId already bound to a different change");
        return { replayed: true, row: prior };
      }
      const row: ConnectorChangeRow = {
        ownerKey: input.ownerKey,
        operationId: input.operationId,
        slotKey: input.slotKey,
        digest: input.digest,
        state: input.state,
        revision: null,
        code: null,
        expiresAt: input.expiresAt,
        updatedAt: input.now,
      };
      this.upsertChangeInTx(row);
      return { replayed: false, row };
    });
  }

  /** An explicit cancel can arrive before apply. An empty digest never matches a real preview. */
  cancelIfMissing(ownerKey: string, operationId: string, now: number): ConnectorChangeRow {
    return this.#atomic(() => {
      const prior = this.getChange(ownerKey, operationId);
      if (prior) return prior;
      const row: ConnectorChangeRow = {
        ownerKey, operationId, slotKey: "", digest: "", state: "cancelled",
        revision: null, code: null, expiresAt: null, updatedAt: now,
      };
      this.upsertChangeInTx(row);
      return row;
    });
  }

  commitServicePolicy(input: {
    ownerKey: string;
    app: BotConnectorApp;
    instance: string;
    operationId: string;
    digest: string;
    expectedRevision: number;
    policy: BotConnectorPolicy;
    newGeneration?: string;
    now: number;
    finalizeInFlight?: boolean;
    extraPolicies?: readonly BotConnectorPolicy[];
  }): { readonly replayed: boolean; readonly changed: boolean; readonly revision: number; readonly generation: string; readonly row: ConnectorChangeRow } {
    if (!isBotConnectorPolicyForApp(input.app, input.policy)) {
      throw new BotError("protocol/args-invalid", "invalid connector service policy");
    }
    return this.#atomic(() => {
      const slotKey = connectorSlotKey(input.ownerKey, input.app, input.instance);
      const prior = this.getChange(input.ownerKey, input.operationId);
      if (prior) {
        if (prior.digest !== input.digest) throw new BotError("connector/conflict", "operationId already bound to a different change");
        if (TERMINAL_STATES.has(prior.state) || !input.finalizeInFlight) {
          const slot = this.getSlot(slotKey);
          return {
            replayed: true,
            changed: false,
            revision: prior.revision ?? slot?.settingsRevision ?? 1,
            generation: slot?.generation ?? "",
            row: prior,
          };
        }
      }
      const currentRev = this.currentRevision(slotKey);
      if (currentRev !== input.expectedRevision) {
        throw new BotError("connector/conflict", "connector settings revision mismatch");
      }
      const slot = this.ensureSlotInTx(input.ownerKey, input.app, input.instance, input.now, input.newGeneration);
      const nextGeneration = input.newGeneration ?? slot.generation;
      const generationChanged = nextGeneration !== slot.generation;
      const existing = this.getService(input.app, slotKey, input.policy.service);
      const unchanged = !generationChanged
        && existing.state === "ok"
        && existing.record.generation === nextGeneration
        && samePolicy(existing.record.policy, input.policy)
        && !(input.extraPolicies?.length);
      let nextRevision = slot.settingsRevision;
      if (!unchanged) {
        nextRevision = slot.settingsRevision + 1;
        this.#db.prepare(
          "UPDATE connector_slots SET generation = ?, settings_revision = ?, updated_at = ? WHERE slot_key = ?",
        ).run(nextGeneration, nextRevision, input.now, slotKey);
        const policies = [input.policy, ...(input.extraPolicies ?? [])];
        for (const policy of policies) {
          const prev = this.getService(input.app, slotKey, policy.service);
          const nextRev = prev.state === "missing" ? 1 : prev.state === "corrupted" ? prev.rev + 1 : prev.record.rev + 1;
          const sealed = this.sealPolicy(slotKey, policy.service, nextRev, nextGeneration, policy);
          this.#db.prepare(
            `INSERT INTO connector_service (slot_key, service, rev, sealed, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(slot_key, service) DO UPDATE SET rev = excluded.rev, sealed = excluded.sealed, updated_at = excluded.updated_at`,
          ).run(slotKey, policy.service, nextRev, sealed, input.now);
        }
        if (generationChanged) {
          // Re-bind any surviving service policies that weren't explicitly updated so they stay consistent or disabled.
          const updatedNames = new Set(policies.map(p => p.service));
          const allExisting = this.listServices(input.app, slotKey);
          for (const [svc, lookup] of allExisting) {
            if (updatedNames.has(svc)) continue;
            if (lookup.state === "ok") {
              const nextRev = lookup.record.rev + 1;
              const disabled = defaultDisabledPolicy(input.app, svc);
              const sealed = this.sealPolicy(slotKey, svc, nextRev, nextGeneration, disabled);
              this.#db.prepare(
                "UPDATE connector_service SET rev = ?, sealed = ?, updated_at = ? WHERE slot_key = ? AND service = ?",
              ).run(nextRev, sealed, input.now, slotKey, svc);
            }
          }
        }
      }
      const changeRow: ConnectorChangeRow = {
        ownerKey: input.ownerKey,
        operationId: input.operationId,
        slotKey,
        digest: input.digest,
        state: "applied",
        revision: nextRevision,
        code: null,
        expiresAt: null,
        updatedAt: input.now,
      };
      this.upsertChangeInTx(changeRow);
      return { replayed: false, changed: !unchanged, revision: nextRevision, generation: nextGeneration, row: changeRow };
    });
  }

  commitException(input: {
    ownerKey: string;
    app: BotConnectorApp;
    instance: string;
    operationId: string;
    digest: string;
    expectedRevision: number;
    service: string;
    botId: string;
    blocked: boolean;
    now: number;
  }): { readonly replayed: boolean; readonly changed: boolean; readonly revision: number; readonly exceptionRev: number; readonly row: ConnectorChangeRow } {
    return this.#atomic(() => {
      const slotKey = connectorSlotKey(input.ownerKey, input.app, input.instance);
      const prior = this.getChange(input.ownerKey, input.operationId);
      if (prior) {
        if (prior.digest !== input.digest) throw new BotError("connector/conflict", "operationId already bound to a different change");
        const ex = this.getException(slotKey, input.service, input.botId);
        return {
          replayed: true,
          changed: false,
          revision: prior.revision ?? this.currentRevision(slotKey),
          exceptionRev: ex?.rev ?? 0,
          row: prior,
        };
      }
      const currentRev = this.currentRevision(slotKey);
      if (currentRev !== input.expectedRevision) {
        throw new BotError("connector/conflict", "connector settings revision mismatch");
      }
      const slot = this.ensureSlotInTx(input.ownerKey, input.app, input.instance, input.now);
      const existing = this.getException(slotKey, input.service, input.botId);
      const currentlyBlocked = existing?.blocked ?? false;
      let nextRevision = slot.settingsRevision;
      let nextExRev = existing?.rev ?? 0;
      const changed = currentlyBlocked !== input.blocked;
      if (changed) {
        nextRevision = slot.settingsRevision + 1;
        nextExRev = existing ? existing.rev + 1 : 1;
        this.#db.prepare(
          "UPDATE connector_slots SET settings_revision = ?, updated_at = ? WHERE slot_key = ?",
        ).run(nextRevision, input.now, slotKey);
        this.#db.prepare(
          `INSERT INTO connector_exception (slot_key, service, bot_id, rev, blocked, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(slot_key, service, bot_id) DO UPDATE SET rev = excluded.rev, blocked = excluded.blocked, updated_at = excluded.updated_at`,
        ).run(slotKey, input.service, input.botId, nextExRev, input.blocked ? 1 : 0, input.now);
      }
      const changeRow: ConnectorChangeRow = {
        ownerKey: input.ownerKey,
        operationId: input.operationId,
        slotKey,
        digest: input.digest,
        state: "applied",
        revision: nextRevision,
        code: null,
        expiresAt: null,
        updatedAt: input.now,
      };
      this.upsertChangeInTx(changeRow);
      return { replayed: false, changed, revision: nextRevision, exceptionRev: nextExRev, row: changeRow };
    });
  }

  commitDisconnect(input: {
    ownerKey: string;
    app: BotConnectorApp;
    instance: string;
    operationId: string;
    digest: string;
    expectedRevision: number;
    now: number;
  }): { readonly replayed: boolean; readonly changed: boolean; readonly revision: number; readonly generation: string; readonly row: ConnectorChangeRow } {
    return this.#atomic(() => {
      const slotKey = connectorSlotKey(input.ownerKey, input.app, input.instance);
      const prior = this.getChange(input.ownerKey, input.operationId);
      if (prior) {
        if (prior.digest !== input.digest) throw new BotError("connector/conflict", "operationId already bound to a different change");
        const slot = this.getSlot(slotKey);
        return {
          replayed: true,
          changed: false,
          revision: prior.revision ?? slot?.settingsRevision ?? 1,
          generation: slot?.generation ?? "",
          row: prior,
        };
      }
      const currentRev = this.currentRevision(slotKey);
      if (currentRev !== input.expectedRevision) {
        throw new BotError("connector/conflict", "connector settings revision mismatch");
      }
      const slot = this.ensureSlotInTx(input.ownerKey, input.app, input.instance, input.now);
      const nextGeneration = newConnectorGeneration();
      const nextRevision = slot.settingsRevision + 1;
      this.#db.prepare(
        "UPDATE connector_slots SET generation = ?, settings_revision = ?, updated_at = ? WHERE slot_key = ?",
      ).run(nextGeneration, nextRevision, input.now, slotKey);
      const existingServices = this.listServices(input.app, slotKey);
      for (const [svc, lookup] of existingServices) {
        const nextRev = lookup.state === "corrupted" ? lookup.rev + 1 : lookup.state === "ok" ? lookup.record.rev + 1 : 1;
        const disabled = defaultDisabledPolicy(input.app, svc);
        const sealed = this.sealPolicy(slotKey, svc, nextRev, nextGeneration, disabled);
        this.#db.prepare(
          "UPDATE connector_service SET rev = ?, sealed = ?, updated_at = ? WHERE slot_key = ? AND service = ?",
        ).run(nextRev, sealed, input.now, slotKey, svc);
      }
      // Note: connector_exception rows are intentionally preserved across disconnect/reconnect!
      const changeRow: ConnectorChangeRow = {
        ownerKey: input.ownerKey,
        operationId: input.operationId,
        slotKey,
        digest: input.digest,
        state: "applied",
        revision: nextRevision,
        code: null,
        expiresAt: null,
        updatedAt: input.now,
      };
      this.upsertChangeInTx(changeRow);
      return { replayed: false, changed: true, revision: nextRevision, generation: nextGeneration, row: changeRow };
    });
  }

  /** Shrinks active service policies when upstream revoked/narrowed scopes (e.g. during refresh). */
  shrinkServicePolicies(input: {
    ownerKey: string;
    app: BotConnectorApp;
    instance: string;
    allowedActionsByService: ReadonlyMap<string, ReadonlySet<string>>;
    now: number;
  }): { readonly changed: boolean; readonly revision: number } {
    return this.#atomic(() => {
      const slotKey = connectorSlotKey(input.ownerKey, input.app, input.instance);
      const slot = this.getSlot(slotKey);
      if (!slot) return { changed: false, revision: 1 };
      const services = this.listServices(input.app, slotKey);
      const updates: Array<{ service: string; nextRev: number; policy: BotConnectorPolicy }> = [];
      for (const [service, lookup] of services) {
        if (lookup.state !== "ok" || lookup.record.generation !== slot.generation) continue;
        const spec = getBotConnectorServiceSpec(input.app, service);
        if (!spec) continue;
        const allowed = input.allowedActionsByService.get(service) ?? new Set<string>();
        const nextActions = lookup.record.policy.actions.filter(a => allowed.has(a));
        const hasRead = nextActions.some(a => spec.readActions.includes(a));
        const nextPolicy: BotConnectorPolicy = {
          ...lookup.record.policy,
          actions: nextActions,
          groupRead: hasRead ? lookup.record.policy.groupRead : false,
          scheduleRead: hasRead && spec.allowScheduleRead ? lookup.record.policy.scheduleRead : false,
        };
        if (!samePolicy(nextPolicy, lookup.record.policy)) {
          updates.push({ service, nextRev: lookup.record.rev + 1, policy: nextPolicy });
        }
      }
      if (updates.length === 0) return { changed: false, revision: slot.settingsRevision };
      const nextRevision = slot.settingsRevision + 1;
      this.#db.prepare(
        "UPDATE connector_slots SET settings_revision = ?, updated_at = ? WHERE slot_key = ?",
      ).run(nextRevision, input.now, slotKey);
      for (const item of updates) {
        const sealed = this.sealPolicy(slotKey, item.service, item.nextRev, slot.generation, item.policy);
        this.#db.prepare(
          "UPDATE connector_service SET rev = ?, sealed = ?, updated_at = ? WHERE slot_key = ? AND service = ?",
        ).run(item.nextRev, sealed, input.now, slotKey, item.service);
      }
      return { changed: true, revision: nextRevision };
    });
  }

  /** Invalidates an MCP slot's policies & rotates generation when server URL/identity/config changes. */
  rotateSlotOnConfigChange(input: {
    ownerKey: string;
    app: BotConnectorApp;
    instance: string;
    now: number;
  }): { readonly revision: number; readonly generation: string } {
    return this.#atomic(() => {
      const slot = this.ensureSlotInTx(input.ownerKey, input.app, input.instance, input.now);
      const nextGeneration = newConnectorGeneration();
      const nextRevision = slot.settingsRevision + 1;
      this.#db.prepare(
        "UPDATE connector_slots SET generation = ?, settings_revision = ?, updated_at = ? WHERE slot_key = ?",
      ).run(nextGeneration, nextRevision, input.now, slot.slotKey);
      const services = this.listServices(input.app, slot.slotKey);
      for (const [svc, lookup] of services) {
        const nextRev = lookup.state === "corrupted" ? lookup.rev + 1 : lookup.state === "ok" ? lookup.record.rev + 1 : 1;
        const disabled = defaultDisabledPolicy(input.app, svc);
        const sealed = this.sealPolicy(slot.slotKey, svc, nextRev, nextGeneration, disabled);
        this.#db.prepare(
          "UPDATE connector_service SET rev = ?, sealed = ?, updated_at = ? WHERE slot_key = ? AND service = ?",
        ).run(nextRev, sealed, input.now, slot.slotKey, svc);
      }
      return { revision: nextRevision, generation: nextGeneration };
    });
  }

  settleChange(input: {
    ownerKey: string;
    operationId: string;
    state: "cancelled" | "expired" | "failed" | "unknown";
    code?: BotErrorCode;
    now: number;
  }): ConnectorChangeRow | null {
    return this.#atomic(() => {
      const prior = this.getChange(input.ownerKey, input.operationId);
      if (!prior) return null;
      if (TERMINAL_STATES.has(prior.state)) return prior;
      const next: ConnectorChangeRow = {
        ...prior,
        state: input.state,
        code: input.code ?? null,
        expiresAt: null,
        updatedAt: input.now,
      };
      this.upsertChangeInTx(next);
      return next;
    });
  }

  expireInFlightOnStartup(now: number): number {
    const res = this.#db.prepare(
      "UPDATE connector_change SET state = 'expired', expires_at = NULL, updated_at = ? WHERE state IN ('needs_auth', 'pending')",
    ).run(now);
    return Number(res.changes);
  }

  pruneTerminalChanges(now: number, retentionMs = TERMINAL_RETENTION_MS): number {
    const cutoff = now - retentionMs;
    const res = this.#db.prepare(
      "DELETE FROM connector_change WHERE state IN ('applied', 'cancelled', 'expired', 'failed', 'unknown') AND updated_at < ?",
    ).run(cutoff);
    return Number(res.changes);
  }
}

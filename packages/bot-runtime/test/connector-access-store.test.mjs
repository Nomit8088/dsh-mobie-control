import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { BotLedger } from "../lib/ledger.js";
import {
  connectorChangeDigest,
  connectorOwnerKey,
  connectorSlotKey,
  newConnectorGeneration,
} from "../lib/connector-access-store.js";

const opId = (tag) => `op_${Buffer.from(tag.padEnd(16, "0")).subarray(0, 16).toString("base64url")}`;

test("M1.3: ConnectorAccessStore preserves encrypted policies, revisions and receipts when retiring legacy exceptions", () => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-m13-"));
  const dbPath = join(dir, "ledger.sqlite");
  const key = randomBytes(32);
  const ownerKey = connectorOwnerKey("plat_1", "https://platform.example.com", "bn_1", "acc_1");
  const slotKey = connectorSlotKey(ownerKey, "google", "default");
  const calRead = {
    service: "calendar",
    actions: ["search", "read"],
    resource: { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  };
  const calWrite = {
    ...calRead,
    actions: ["search", "read", "create_event", "update_event"],
  };

  try {
    const ledger = new BotLedger(dbPath);
    ledger.connectorAccess.setEncryptionKey(key);
    assert.equal(ledger.connectorAccess.currentRevision(slotKey), 1);

    // 1. Commit initial calendar read-only policy
    const d1 = connectorChangeDigest({ kind: "service", policy: calRead });
    const r1 = ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("op1"), digest: d1, expectedRevision: 1,
      policy: calRead, now: 1000,
    });
    assert.equal(r1.changed, true);
    assert.equal(r1.revision, 2);

    // Idempotent replay with same opId and digest returns same receipt without bumping revision
    const r1Replay = ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("op1"), digest: d1, expectedRevision: 1,
      policy: calRead, now: 1005,
    });
    assert.equal(r1Replay.replayed, true);
    assert.equal(r1Replay.revision, 2);
    assert.equal(ledger.connectorAccess.currentRevision(slotKey), 2);

    // Same opId with different digest throws connector/conflict
    assert.throws(() => ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("op1"), digest: connectorChangeDigest({ kind: "disconnect" }),
      expectedRevision: 2, policy: calWrite, now: 1010,
    }), { code: "connector/conflict" });

    // Stale expectedRevision throws connector/conflict
    assert.throws(() => ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("op2"), digest: connectorChangeDigest({ kind: "service", policy: calWrite }),
      expectedRevision: 1, policy: calWrite, now: 1020,
    }), { code: "connector/conflict" });

    // Expand policy
    const r2 = ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("op3"), digest: connectorChangeDigest({ kind: "service", policy: calWrite }),
      expectedRevision: 2, policy: calWrite, now: 1040,
    });
    assert.equal(r2.revision, 3);

    // Disconnect rotates generation, disables services and advances settingsRevision.
    const disc = ledger.connectorAccess.commitDisconnect({
      ownerKey, app: "google", instance: "default",
      operationId: opId("disc1"), digest: connectorChangeDigest({ kind: "disconnect" }),
      expectedRevision: 3, now: 1050,
    });
    assert.equal(disc.revision, 4);
    assert.notEqual(disc.generation, r2.generation);
    const svcAfterDisc = ledger.connectorAccess.getService("google", slotKey, "calendar");
    assert.equal(svcAfterDisc.state, "ok");
    assert.deepEqual(svcAfterDisc.record.policy.actions, []);

    const reconnGen = newConnectorGeneration();
    const r3 = ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("reconn"), digest: connectorChangeDigest({ kind: "service", policy: calRead }),
      expectedRevision: 4, policy: calRead, newGeneration: reconnGen, now: 1060,
    });
    assert.equal(r3.revision, 5);
    const other = ledger.connectorAccess.commitServicePolicy({
      ownerKey: "another-owner", app: "google", instance: "default", operationId: opId("op1"), digest: d1,
      expectedRevision: 1, policy: calRead, now: 1070,
    });

    // Record an in-flight needs_auth change, then simulate process restart
    ledger.connectorAccess.recordPendingChange({
      ownerKey, operationId: opId("inflight"), slotKey, digest: connectorChangeDigest({ inflight: true }),
      state: "needs_auth", expiresAt: 5000, now: 1080,
    });
    ledger.close();

    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE connector_exception (slot_key TEXT, service TEXT, bot_id TEXT, rev INTEGER, blocked INTEGER, updated_at INTEGER,
      PRIMARY KEY (slot_key, service, bot_id)) STRICT;
      INSERT INTO cli_connections VALUES ('alice', 3, 'Alice', 2, 1, '[{"botId":"bot_B","epoch":1}]');`);
    for (const [service, bot, blocked] of [["*", "bot_B", 1], ["calendar", "bot_B", 1], ["calendar", "bot_A", 0]]) {
      db.prepare("INSERT INTO connector_exception VALUES (?, ?, ?, 2, ?, 1100)").run(slotKey, service, bot, blocked);
    }
    db.close();

    const restarted = new BotLedger(dbPath);
    restarted.connectorAccess.setEncryptionKey(key);
    assert.equal(restarted.connectorAccess.expireInFlightOnStartup(2000), 1);
    assert.equal(restarted.connectorAccess.getChange(ownerKey, opId("inflight"))?.state, "expired");
    assert.equal(restarted.connectorAccess.currentRevision(slotKey), 6);
    assert.equal(restarted.connectorAccess.currentRevision(other.row.slotKey), 2);
    assert.equal(restarted.connectorAccess.getChange(ownerKey, opId("reconn")).revision, 5);
    assert.throws(() => restarted.connectorAccess.commitDisconnect({
      ownerKey, app: "google", instance: "default", operationId: opId("stale"), digest: d1, expectedRevision: 5, now: 2100,
    }), { code: "connector/conflict" });
    assert.deepEqual(restarted.cli.get("alice"), { revision: 4, label: "Alice", accountEpoch: 2, connected: true });
    const loadedSvc = restarted.connectorAccess.getService("google", slotKey, "calendar");
    assert.equal(loadedSvc.state, "ok");
    assert.equal(loadedSvc.record.generation, reconnGen);
    assert.deepEqual(loadedSvc.record.policy.actions, ["search", "read"]);
    restarted.close();
    const check = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(check.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'connector_exception'").get(), undefined);
    assert.equal(check.prepare("SELECT disabled_bots_json FROM cli_connections").get().disabled_bots_json, "[]");
    check.close();

    // Wrong key fails closed (corrupted)
    const wrongKeyLedger = new BotLedger(dbPath);
    assert.equal(wrongKeyLedger.connectorAccess.currentRevision(slotKey), 6);
    assert.equal(wrongKeyLedger.cli.get("alice").revision, 4);
    wrongKeyLedger.connectorAccess.setEncryptionKey(randomBytes(32));
    assert.equal(wrongKeyLedger.connectorAccess.getService("google", slotKey, "calendar").state, "corrupted");
    wrongKeyLedger.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BotLedger } from "../lib/ledger.js";
import {
  connectorChangeDigest,
  connectorOwnerKey,
  connectorSlotKey,
  newConnectorGeneration,
} from "../lib/connector-access-store.js";

const opId = (tag) => `op_${Buffer.from(tag.padEnd(16, "0")).subarray(0, 16).toString("base64url")}`;

test("M1.3: ConnectorAccessStore persists encrypted policies, exceptions, revisions, conflicts and restarts", () => {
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

    // 2. Block bot_B, then expand policy, then disconnect & reconnect — bot_B exception stays blocked!
    const ex1 = ledger.connectorAccess.commitException({
      ownerKey, app: "google", instance: "default",
      operationId: opId("ex1"), digest: connectorChangeDigest({ kind: "exception", service: "calendar", botId: "bot_B", blocked: true }),
      expectedRevision: 2, service: "calendar", botId: "bot_B", blocked: true, now: 1030,
    });
    assert.equal(ex1.changed, true);
    assert.equal(ex1.revision, 3);
    assert.equal(ex1.exceptionRev, 1);

    // Repeated block is a no-op and does not advance revision
    const exNoop = ledger.connectorAccess.commitException({
      ownerKey, app: "google", instance: "default",
      operationId: opId("ex2"), digest: connectorChangeDigest({ kind: "exception", service: "calendar", botId: "bot_B", blocked: true }),
      expectedRevision: 3, service: "calendar", botId: "bot_B", blocked: true, now: 1035,
    });
    assert.equal(exNoop.changed, false);
    assert.equal(exNoop.revision, 3);
    assert.equal(exNoop.exceptionRev, 1);

    // Expand policy
    const r2 = ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("op3"), digest: connectorChangeDigest({ kind: "service", policy: calWrite }),
      expectedRevision: 3, policy: calWrite, now: 1040,
    });
    assert.equal(r2.revision, 4);
    assert.equal(ledger.connectorAccess.getException(slotKey, "calendar", "bot_B")?.blocked, true);

    // Disconnect rotates generation, disables services, preserves settingsRevision monotonically & preserves exceptions
    const disc = ledger.connectorAccess.commitDisconnect({
      ownerKey, app: "google", instance: "default",
      operationId: opId("disc1"), digest: connectorChangeDigest({ kind: "disconnect" }),
      expectedRevision: 4, now: 1050,
    });
    assert.equal(disc.revision, 5);
    assert.notEqual(disc.generation, r2.generation);
    const svcAfterDisc = ledger.connectorAccess.getService("google", slotKey, "calendar");
    assert.equal(svcAfterDisc.state, "ok");
    assert.deepEqual(svcAfterDisc.record.policy.actions, []);
    assert.equal(ledger.connectorAccess.getException(slotKey, "calendar", "bot_B")?.blocked, true);

    // Reconnect with new generation keeps bot_B exception
    const reconnGen = newConnectorGeneration();
    const r3 = ledger.connectorAccess.commitServicePolicy({
      ownerKey, app: "google", instance: "default",
      operationId: opId("reconn"), digest: connectorChangeDigest({ kind: "service", policy: calRead }),
      expectedRevision: 5, policy: calRead, newGeneration: reconnGen, now: 1060,
    });
    assert.equal(r3.revision, 6);
    assert.equal(ledger.connectorAccess.getException(slotKey, "calendar", "bot_B")?.blocked, true);

    // Restore bot_B increments exception rev (never deletes row!)
    const exRestore = ledger.connectorAccess.commitException({
      ownerKey, app: "google", instance: "default",
      operationId: opId("ex3"), digest: connectorChangeDigest({ kind: "exception", service: "calendar", botId: "bot_B", blocked: false }),
      expectedRevision: 6, service: "calendar", botId: "bot_B", blocked: false, now: 1070,
    });
    assert.equal(exRestore.changed, true);
    assert.equal(exRestore.revision, 7);
    assert.equal(exRestore.exceptionRev, 2);
    assert.equal(ledger.connectorAccess.getException(slotKey, "calendar", "bot_B")?.blocked, false);
    assert.equal(ledger.connectorAccess.getException(slotKey, "calendar", "bot_B")?.rev, 2);

    // Record an in-flight needs_auth change, then simulate process restart
    ledger.connectorAccess.recordPendingChange({
      ownerKey, operationId: opId("inflight"), slotKey, digest: connectorChangeDigest({ inflight: true }),
      state: "needs_auth", expiresAt: 5000, now: 1080,
    });
    ledger.close();

    // Reopen ledger after restart
    const restarted = new BotLedger(dbPath);
    restarted.connectorAccess.setEncryptionKey(key);
    assert.equal(restarted.connectorAccess.expireInFlightOnStartup(2000), 1);
    assert.equal(restarted.connectorAccess.getChange(ownerKey, opId("inflight"))?.state, "expired");
    assert.equal(restarted.connectorAccess.currentRevision(slotKey), 7);
    const loadedSvc = restarted.connectorAccess.getService("google", slotKey, "calendar");
    assert.equal(loadedSvc.state, "ok");
    assert.deepEqual(loadedSvc.record.policy.actions, ["search", "read"]);
    restarted.close();

    // Wrong key fails closed (corrupted)
    const wrongKeyLedger = new BotLedger(dbPath);
    wrongKeyLedger.connectorAccess.setEncryptionKey(randomBytes(32));
    assert.equal(wrongKeyLedger.connectorAccess.getService("google", slotKey, "calendar").state, "corrupted");
    wrongKeyLedger.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

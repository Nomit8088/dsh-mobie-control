import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  BOT_NODE_PROOF_HEADER, PLATFORM_BOT_NODE_CHALLENGES_PATH, PLATFORM_BOT_NODE_OBSERVATION_PATH,
  parseUpgradeObservation, verifyBotNodeHttpProof,
} from "@dsh-mobile/protocol";
import { generateBotEd25519KeyPair, nodeSha256Hex, nodeVerifyEd25519 } from "../lib/admission.js";
import { BotLedger } from "../lib/ledger.js";
import { runObsidianGitProcess } from "../lib/obsidian-git.js";
import { BotPlatformSync, PlatformSyncHttpError } from "../lib/platform-sync.js";
import { buildReference, createUpgradeObserver } from "../lib/upgrade-observation.js";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "bot-observation-"));
  const path = join(dir, "ledger.sqlite");
  const ledger = new BotLedger(path);
  const db = new DatabaseSync(path);
  t.after(() => { db.close(); ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  const runtime = { ledger, engine: { started: true }, server: { listening: true }, browser: {}, computerBridge: {} };
  const observe = createUpgradeObserver(runtime, { schedules: true, browser: true });
  return { dir, db, runtime, observe };
}

test("build reference depends on actual JS bytes, never a desired version or model settings", t => {
  const { dir, observe } = fixture(t);
  assert.match(observe().actualReference, /^sha256:[0-9a-f]{64}$/);
  assert.equal(buildReference(dir), null);
  writeFileSync(join(dir, "index.js"), "first");
  writeFileSync(join(dir, "upgrade-observation.js"), "observer");
  const first = buildReference(dir);
  writeFileSync(join(dir, "bots.json"), "private");
  assert.equal(buildReference(dir), first);
  writeFileSync(join(dir, "index.js"), "other");
  assert.notEqual(buildReference(dir), first);
});

test("live busy reasons and health cover concurrent work, uncertain receipts and unreadable ledger", async t => {
  const { runtime, observe, db, dir } = fixture(t);
  const idle = observe();
  assert.deepEqual(parseUpgradeObservation(idle, "bot-runtime"), idle);
  assert.equal(idle.busy, false);
  assert.equal(idle.health, "healthy");
  assert.deepEqual(idle.upgradeCapabilities, []);
  assert.equal(idle.databaseVersion, null);
  runtime.engine.hasActiveSchedule = runtime.server.hasActiveChat = runtime.computerBridge.hasComputerActivity = true;
  runtime.browser.activeContextCount = 1;
  void runtime.ledger.tasks;
  db.exec(`INSERT INTO task_commands VALUES ('private','private','message',1,'digest','request','{"phase":"queued"}');
    INSERT INTO coord_goal(scope,goalId,accountId,botId,originThreadId,sourceMessageId,title,createdAt,updatedAt)
      VALUES ('scope','goal','account','bot','thread','message','private',0,0);
    INSERT INTO coord_item VALUES ('item','scope','goal',0,'private','{}');
    INSERT INTO coord_resource_claim VALUES ('scope','private','item',0,0);`);
  const child = Object.assign(new EventEmitter(), { send() {} });
  const fork = t.mock.method(childProcess, "fork", () => child);
  syncBuiltinESMExports();
  const worker = runObsidianGitProcess({ cwd: dir, bin: "git", args: ["--version"], env: {} });
  fork.mock.restore();
  syncBuiltinESMExports();
  const busy = observe();
  child.emit("message", { stdout: "", stderr: "" });
  child.emit("close");
  await worker;
  assert.equal(busy.busy, true);
  assert.deepEqual(busy.busyReasons, ["chat", "schedule", "obsidian-git", "browser", "computer", "task", "plan"]);
  assert.equal(JSON.stringify(busy).includes("private"), false);
  runtime.engine.hasActiveSchedule = runtime.server.hasActiveChat = runtime.computerBridge.hasComputerActivity = false;
  runtime.browser.activeContextCount = 0;
  db.exec(`DELETE FROM coord_resource_claim; UPDATE task_commands SET receipt='{"phase":"unknown"}'`);
  assert.equal(observe().busy, null);
  db.exec(`UPDATE task_commands SET receipt='{"phase":"completed"}'`);
  assert.deepEqual(observe(), idle);
  runtime.server.listening = false;
  assert.equal(observe().health, "unhealthy");
  runtime.server.listening = true;
  db.exec("DROP TABLE coord_resource_claim");
  assert.equal(observe().health, "degraded");
  assert.equal(observe().busy, null);
});

test("upgrade capabilities require readable stores and background writes prevent idle", t => {
  const { runtime, db } = fixture(t);
  let background = true;
  let missing;
  runtime.engine.checkUpgradeSchema = () => { if (missing === "mastra") throw Error(); };
  const observe = createUpgradeObserver(runtime, {}, { backgroundBusy: () => background,
    checkKnowledgeSchema() { if (missing === "knowledge") throw Error(); } });
  assert.deepEqual(observe().busyReasons, ["task"]);
  background = false;
  assert.equal(observe().busy, false);
  assert.equal(observe().databaseVersion, 1);
  for (missing of ["mastra", "knowledge", "ledger"]) {
    if (missing === "ledger") db.exec("DROP TABLE bot_schedules");
    const sample = observe();
    assert.equal(sample.databaseVersion, null);
    assert.equal(sample.busy, null);
    assert.equal(sample.health, "degraded");
    assert.deepEqual(sample.upgradeCapabilities, []);
  }
});

test("approved node signs each fresh observation independently and backs off on legacy Gateway", async t => {
  const { runtime, observe } = fixture(t);
  const config = { nodeId: `bn_${"1".repeat(32)}`, platformId: "test-platform", platformOrigin: "https://example.test" };
  const key = generateBotEd25519KeyPair();
  const errors = [], reports = [], delays = [];
  const sync = new BotPlatformSync({ config, nodeKeyPair: key, admission: {}, ledger: runtime.ledger,
    getUpgradeObservation: observe, onSyncError: error => errors.push(error) });
  const controller = new AbortController();
  await sync.observeRuntime(controller.signal);
  sync.authenticatedNodeRequest = async ({ body }) => ({ body: { ...body, keyFingerprint: key.fingerprint,
    approval: "approved", status: "enabled", nodeEpoch: 1, desiredRevision: 0, appliedRevision: 0, createdAt: 1, updatedAt: 1 } });
  await sync.registerNode();
  assert.equal(sync.registeredEpoch, 1);
  assert.equal(sync.observationReported, false);
  delete sync.authenticatedNodeRequest;
  let challenge;
  sync.requestJson = async ({ path, bodyText, headers }) => {
    if (path === PLATFORM_BOT_NODE_CHALLENGES_PATH) {
      if (reports.length === 2) throw new PlatformSyncHttpError(400, "request/invalid");
      const request = JSON.parse(bodyText), now = Date.now();
      challenge = { schemaVersion: 1, challengeId: `ch_${randomBytes(16).toString("base64url")}`,
        nonce: randomBytes(32).toString("base64url"), purpose: "bot-node-control", issuer: config.nodeId,
        audience: { kind: "platform", platformId: config.platformId }, origin: config.platformOrigin, method: "POST",
        path: request.path, bodyDigest: request.bodyDigest, issuedAt: now, expiresAt: now + 10_000 };
      return { body: challenge };
    }
    assert.equal(path, PLATFORM_BOT_NODE_OBSERVATION_PATH);
    assert.equal(challenge.bodyDigest, nodeSha256Hex(Buffer.from(bodyText)));
    const proof = JSON.parse(Buffer.from(headers[BOT_NODE_PROOF_HEADER], "base64url"));
    assert.equal(verifyBotNodeHttpProof(proof, { nodeId: config.nodeId, publicKey: key.publicKeyB64Url,
      keyFingerprint: key.fingerprint, expectedChallenge: challenge, verify: nodeVerifyEd25519,
      time: { trusted: true, now: Date.now(), lastTrustedNow: 0 } }).ok, true);
    reports.push(JSON.parse(bodyText));
    return { body: { reportedAt: Date.now() } };
  };
  sync.sleep = async delay => {
    assert.equal(sync.observationReported, true);
    delays.push(delay);
    runtime.server.hasActiveChat = true;
    if (delays.length === 3) controller.abort();
  };
  await sync.observeRuntime(controller.signal);
  assert.deepEqual(errors, []);
  assert.deepEqual(reports.map(report => report.busy), [false, true]);
  assert.deepEqual(delays, [30_000, 30_000, 900_000]);
});

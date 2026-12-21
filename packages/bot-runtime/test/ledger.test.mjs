import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { BotError } from "@dsh-mobile/protocol";
import { BotLedger, computeCronMinIntervalSec } from "../lib/index.js";

function withLedger(fn) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-m1-ledger-"));
  const dbPath = join(dir, "ledger.sqlite");
  let ledger = new BotLedger(dbPath);
  const reopen = () => {
    ledger.close();
    ledger = new BotLedger(dbPath);
    return ledger;
  };
  try {
    return fn({ ledger, dbPath, reopen });
  } finally {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("M1 ledger.sqlite: idempotency, crash reconciliation, quotas, confirmations, and sanitized audit", () => {
  test("requestId idempotency, conflict detection, serial concurrency, and crash dispatched->unknown reconciliation", () => {
    withLedger(({ ledger, reopen }) => {
      const t0 = 1_780_000_000_000;
      const digestA = "a".repeat(64);
      const digestB = "b".repeat(64);

      // 1. Create turn intent
      const r1 = ledger.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_alice",
        requestId: "req_1",
        turnId: "turn_1",
        threadId: "main:bot_a:acc_alice",
        argsDigest: digestA,
        model: "openai/gpt-4.1-mini",
        now: t0,
      });
      assert.equal(r1.kind, "created");

      // 2. Same requestId + same args -> in_flight dedup
      const dup = ledger.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_alice",
        requestId: "req_1",
        turnId: "turn_1_dup",
        threadId: "main:bot_a:acc_alice",
        argsDigest: digestA,
        now: t0 + 10,
      });
      assert.equal(dup.kind, "in_flight");
      assert.equal(dup.record.turnId, "turn_1");

      // 3. Same requestId + different args -> conflict
      const conflict = ledger.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_alice",
        requestId: "req_1",
        turnId: "turn_1_conflict",
        threadId: "main:bot_a:acc_alice",
        argsDigest: digestB,
        now: t0 + 20,
      });
      assert.equal(conflict.kind, "conflict");

      // 4. Different requestId for same (botId, accountId) while active -> serial concurrency busy
      const busy = ledger.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_alice",
        requestId: "req_2",
        turnId: "turn_2",
        threadId: "main:bot_a:acc_alice",
        argsDigest: digestB,
        now: t0 + 30,
      });
      assert.equal(busy.kind, "busy");
      assert.equal(busy.activeTurnId, "turn_1");

      // 5. Different user on same bot is NOT blocked
      const bobTurn = ledger.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_bob",
        requestId: "req_bob_1",
        turnId: "turn_bob_1",
        threadId: "main:bot_a:acc_bob",
        argsDigest: digestA,
        now: t0 + 40,
      });
      assert.equal(bobTurn.kind, "created");

      // 6. Mark Alice's turn dispatched, leave Bob's turn in intent, simulate process crash & reopen
      ledger.markTurnDispatched("turn_1", t0 + 50);

      const reopened = reopen();
      const rec = reopened.reconcileCrashedTurns(t0 + 10_000);
      assert.deepEqual(rec.unknownTurnIds, ["turn_1"]);
      assert.deepEqual(rec.incompleteTurnIds, ["turn_bob_1"]);
      const neverDispatched = reopened.getTurnByRequestId("bot_a", "acc_bob", "req_bob_1");
      assert.equal(neverDispatched.status, "incomplete");
      assert.equal(neverDispatched.errorCode, "turn/not-dispatched");

      // Retrying Alice's crashed requestId MUST return `unknown` and NEVER silently replay
      const retryAfterCrash = reopened.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_alice",
        requestId: "req_1",
        turnId: "turn_1_retry",
        threadId: "main:bot_a:acc_alice",
        argsDigest: digestA,
        now: t0 + 10_001,
      });
      assert.equal(retryAfterCrash.kind, "unknown");
      assert.equal(retryAfterCrash.record.status, "unknown");

      // Settled turn returns `settled` without re-running
      const r3 = reopened.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_alice",
        requestId: "req_3",
        turnId: "turn_3",
        threadId: "main:bot_a:acc_alice",
        argsDigest: digestB,
        now: t0 + 10_010,
      });
      assert.equal(r3.kind, "created");
      reopened.markTurnDispatched("turn_3", t0 + 10_020);
      reopened.settleTurn("turn_3", "completed", { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }, t0 + 10_050);

      const settledAgain = reopened.beginTurnIntent({
        botId: "bot_a",
        accountId: "acc_alice",
        requestId: "req_3",
        turnId: "turn_3_dup",
        threadId: "main:bot_a:acc_alice",
        argsDigest: digestB,
        now: t0 + 10_100,
      });
      assert.equal(settledAgain.kind, "settled");
      assert.equal(settledAgain.record.status, "completed");
      assert.equal(settledAgain.record.usage?.totalTokens, 15);
    });
  });

  test("enforces model whitelist, daily turn/token budgets, search daily quota, and schedule cadence/count quotas", () => {
    withLedger(({ ledger }) => {
      const now = 1_780_000_000_000;
      const allowed = ["openai/gpt-4.1-mini", "ollama/qwen3:8b"];

      // Model whitelist
      assert.equal(ledger.setUserModel("bot_a", "acc_alice", "ollama/qwen3:8b", allowed, now), "ollama/qwen3:8b");
      assert.equal(ledger.getUserModel("bot_a", "acc_alice", allowed), "ollama/qwen3:8b");
      assert.equal(ledger.getUserModel("bot_a", "acc_bob", allowed), null);
      assert.throws(
        () => ledger.setUserModel("bot_a", "acc_alice", "anthropic/claude-opus", allowed, now),
        err => err instanceof BotError && err.code === "turn/model-not-allowed",
      );

      // Daily turn & token budgets
      ledger.checkAndReserveTurnQuota("bot_a", "acc_alice", { maxDailyTurns: 2, maxDailyTokens: 100 }, now);
      ledger.recordTokenUsage("bot_a", "acc_alice", 60, now);
      ledger.checkAndReserveTurnQuota("bot_a", "acc_alice", { maxDailyTurns: 2, maxDailyTokens: 100 }, now);
      assert.throws(
        () => ledger.checkAndReserveTurnQuota("bot_a", "acc_alice", { maxDailyTurns: 2, maxDailyTokens: 100 }, now),
        err => err instanceof BotError && err.code === "turn/quota-exceeded",
      );
      // Token budget exhaustion for Bob
      ledger.recordTokenUsage("bot_a", "acc_bob", 100, now);
      assert.throws(
        () => ledger.checkAndReserveTurnQuota("bot_a", "acc_bob", { maxDailyTurns: 10, maxDailyTokens: 100 }, now),
        err => err instanceof BotError && err.code === "turn/quota-exceeded",
      );

      // Daily search quota
      ledger.checkAndConsumeSearchQuota("bot_a", "acc_alice", 2, now);
      ledger.checkAndConsumeSearchQuota("bot_a", "acc_alice", 2, now);
      assert.throws(
        () => ledger.checkAndConsumeSearchQuota("bot_a", "acc_alice", 2, now),
        err => err instanceof BotError && err.code === "search/quota-exceeded",
      );

      // Cron minimum interval analyzer & schedule slot quota
      assert.equal(computeCronMinIntervalSec("* * * * * *"), 1);
      assert.equal(computeCronMinIntervalSec("*/15 * * * *"), 900);
      assert.equal(computeCronMinIntervalSec("*/30 * * * *"), 1800);
      assert.equal(computeCronMinIntervalSec("0,10 * * * *"), 600);
      assert.equal(computeCronMinIntervalSec("0 9 * * *"), 86_400);
      assert.equal(computeCronMinIntervalSec("invalid cron"), null);

      assert.throws(
        () =>
          ledger.reserveScheduleSlot({
            scheduleId: "agent_fast",
            botId: "bot_a",
            accountId: "acc_alice",
            agentId: "bot:bot_a",
            threadId: "main:bot_a:acc_alice",
            resourceId: "bot_a:acc_alice",
            cron: "*/10 * * * *",
            now,
          }),
        err => err instanceof BotError && err.code === "schedule/interval-too-short",
      );

      // Default maxActiveSchedules = 5
      for (let i = 1; i <= 5; i++) {
        ledger.reserveScheduleSlot({
          scheduleId: `agent_s${i}`,
          botId: "bot_a",
          accountId: "acc_alice",
          agentId: "bot:bot_a",
          threadId: "main:bot_a:acc_alice",
          resourceId: "bot_a:acc_alice",
          cron: "*/30 * * * *",
          now,
        });
        ledger.activateSchedule(`agent_s${i}`, "active", now);
      }
      assert.throws(
        () =>
          ledger.reserveScheduleSlot({
            scheduleId: "agent_s6",
            botId: "bot_a",
            accountId: "acc_alice",
            agentId: "bot:bot_a",
            threadId: "main:bot_a:acc_alice",
            resourceId: "bot_a:acc_alice",
            cron: "0 * * * *",
            now,
          }),
        err => err instanceof BotError && err.code === "schedule/quota-exceeded",
      );
    });
  });

  test("confirmation cards enforce strong 6-tuple binding, single-use consumption, TTL, and retirement", () => {
    withLedger(({ ledger }) => {
      const now = 1_780_000_000_000;
      const digest = "c".repeat(64);
      const base = {
        confirmId: "cfm_1",
        nodeId: "bn_0123456789abcdef0123456789abcdef",
        botId: "bot_a",
        accountId: "acc_alice",
        turnId: "turn_1",
        toolCallId: "tc_1",
        argsDigest: digest,
      };

      ledger.createConfirmation({
        ...base,
        toolName: "bot_schedule_create",
        title: "Create Schedule",
        summary: "Daily check",
        argsPreview: { cron: "0 9 * * *" },
        ttlMs: 300_000,
        now,
      });

      // Mismatch on ANY single bound field fails with confirm/mismatch WITHOUT consuming
      const badVariants = [
        { ...base, nodeId: "bn_ffffffffffffffffffffffffffffffff" },
        { ...base, botId: "bot_other" },
        { ...base, accountId: "acc_bob" },
        { ...base, turnId: "turn_other" },
        { ...base, toolCallId: "tc_other" },
        { ...base, argsDigest: "d".repeat(64) },
      ];
      for (const bad of badVariants) {
        assert.throws(
          () => ledger.consumeConfirmation({ ...bad, approved: true, now: now + 1000 }),
          err => err instanceof BotError && err.code === "confirm/mismatch",
        );
      }

      // Genuine match succeeds ONCE
      const consumed = ledger.consumeConfirmation({ ...base, approved: true, now: now + 2000 });
      assert.equal(consumed.status, "approved");

      // Second attempt fails with confirm/already-consumed
      assert.throws(
        () => ledger.consumeConfirmation({ ...base, approved: true, now: now + 3000 }),
        err => err instanceof BotError && err.code === "confirm/already-consumed",
      );

      // TTL expiry check
      ledger.createConfirmation({
        ...base,
        confirmId: "cfm_ttl",
        toolName: "bot_schedule_delete",
        title: "Delete Schedule",
        summary: "Delete",
        argsPreview: { scheduleId: "agent_1" },
        ttlMs: 5_000,
        now,
      });
      assert.throws(
        () =>
          ledger.consumeConfirmation({
            ...base,
            confirmId: "cfm_ttl",
            approved: true,
            now: now + 5_000,
          }),
        err => err instanceof BotError && err.code === "confirm/expired",
      );

      // Retirement on cancel/revoke
      ledger.createConfirmation({
        ...base,
        confirmId: "cfm_retire",
        toolName: "bot_schedule_pause",
        title: "Pause",
        summary: "Pause",
        argsPreview: {},
        ttlMs: 300_000,
        now,
      });
      const retired = ledger.retireConfirmationsForUser("bot_a", "acc_alice", "revoked", now + 100);
      assert.equal(retired.length, 1);
      assert.equal(retired[0].confirmId, "cfm_retire");
      assert.equal(ledger.listPendingConfirmations("bot_a", "acc_alice", now + 100).length, 0);
    });
  });

  test("audit_log stores strictly sanitized metadata columns and monotonic trusted clock never regresses", () => {
    withLedger(({ ledger }) => {
      const now = 1_780_000_000_000;
      assert.equal(ledger.advanceTrustedClock(now + 10_000), now + 10_000);
      assert.equal(ledger.advanceTrustedClock(now + 1_000), now + 10_000);

      ledger.appendAudit({
        at: now,
        event: "turn.completed",
        nodeId: "bn_0123456789abcdef0123456789abcdef",
        botId: "bot_a",
        accountId: "acc_alice",
        subject: "turn_1",
        outcome: "completed",
      });
      const rows = ledger.listAudit(10);
      assert.equal(rows.length, 1);
      assert.deepEqual(Object.keys(rows[0]).sort(), [
        "accountId",
        "at",
        "botId",
        "event",
        "id",
        "nodeId",
        "outcome",
        "subject",
      ]);
      assert.equal(rows[0].outcome, "completed");
    });
  });
});


test("personal definitions, settings, operation results and account budgets survive crash and deletion", () => {
  withLedger(({ ledger, reopen }) => {
    const now = Date.UTC(2026, 11, 1, 23, 59, 59);
    const tomorrow = now + 1_000;
    const accountId = "acc_owner";
    const nodeId = "bn_0123456789abcdef0123456789abcdef";
    const platformId = "platform_fixture";
    const command = (botId, revision, type = "upsert") => ({
      schemaVersion: 1, platformId, nodeId, ownerAccountId: accountId, botId,
      operationId: `op_${botId}_${revision}`, revision, issuedAt: now, expiresAt: now + 10_000,
      change: type === "upsert" ? { type, avatar: "star:teal", displayName: botId } : { type },
    });
    const finish = (db, input) => {
      const definition = db.beginPersonalOperation(input, input.operationId);
      assert.equal(definition.ready, false);
      const descriptor = input.change.type === "delete" ? null : {
        botId: input.botId, displayName: input.change.displayName, description: "", avatar: input.change.avatar,
        status: "enabled", definitionRevision: input.revision, allowedModels: ["mock/model"], capabilityPacks: ["core"],
      };
      const ack = { operationId: input.operationId, botId: input.botId, revision: input.revision, status: "applied", descriptor, error: null };
      db.finishPersonalOperation(ack);
      return ack;
    };
    const first = command("personal_a", 1);
    const second = command("personal_b", 1);
    const firstAck = finish(ledger, first);
    finish(ledger, second);
    const settings = { revision: 2, instructions: "Keep this on the node." };
    assert.deepEqual(ledger.setPersonalSettings(first.botId, accountId, 1, settings.instructions), settings);
    assert.throws(() => ledger.setPersonalSettings(first.botId, accountId, 1, "stale"), { code: "personal/settings-conflict" });
    assert.throws(() => ledger.getPersonalSettings(first.botId, "acc_other"), { code: "permission/denied" });
    ledger.acknowledgePersonalOperations([firstAck]);

    const intent = (db, botId, requestId, at = now) => db.beginTurnIntent({
      botId, accountId, requestId, turnId: `${botId}:${requestId}`, threadId: `main:${botId}:${accountId}`,
      argsDigest: "request", now: at, accountQuotas: { maxDailyTurns: 2, maxDailyTokens: 100 },
    });
    const turnA = intent(ledger, first.botId, "req_a");
    assert.equal(turnA.tokenReservation, 100);
    assert.equal(turnA.remainingDailyTokens, 100);
    assert.equal(intent(ledger, first.botId, "req_a").kind, "in_flight");
    assert.throws(() => intent(ledger, second.botId, "req_b"), { code: "turn/quota-exceeded" });
    ledger.markTurnDispatched(turnA.record.turnId, now);
    ledger.settleTurn(turnA.record.turnId, "completed", {
      usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 },
    }, tomorrow);
    assert.equal(ledger.getPersonalDailyUsage(accountId, now).tokensUsed, 10);
    assert.equal(ledger.getPersonalDailyUsage(accountId, tomorrow).tokensUsed, 0);
    const turnB = intent(ledger, second.botId, "req_b");
    assert.equal(turnB.tokenReservation, 90);
    ledger.markTurnDispatched(turnB.record.turnId, now);
    ledger.checkAndConsumeSearchQuota(first.botId, accountId, 1, now);
    assert.throws(() => ledger.checkAndConsumeSearchQuota(second.botId, accountId, 1, now), { code: "search/quota-exceeded" });

    const db = reopen();
    assert.deepEqual(db.reconcileCrashedTurns(tomorrow).unknownTurnIds, [turnB.record.turnId]);
    assert.equal(intent(db, second.botId, "req_b", tomorrow).kind, "unknown");
    assert.deepEqual({ ...db.getPersonalSettings(first.botId, accountId) }, settings);
    finish(db, command(first.botId, 2, "delete"));
    db.purgeUserRecords(first.botId, accountId, tomorrow);
    assert.equal(db.beginPersonalOperation({ ...first, issuedAt: tomorrow, expiresAt: tomorrow + 10_000 },
      first.operationId), null);
    assert.deepEqual(db.listPersonalAcknowledgements(platformId, nodeId, 16)[0], firstAck);
    assert.equal(db.getPersonalBotDefinition(first.botId).deleted, true);
    assert.throws(() => db.getPersonalSettings(first.botId, accountId), { code: "permission/denied" });
    assert.deepEqual({ ...db.getPersonalDailyUsage(accountId, now) }, { turnsCount: 2, tokensUsed: 100, searchCalls: 1, browserPages: 0 });
    assert.equal(intent(db, second.botId, "req_next_day", tomorrow).tokenReservation, 100);
  });
});

describe("user model reasoning effort", () => {
  const allowed = ["openai/gpt-4.1-mini", "ollama/qwen3:8b"];
  const now = 1_780_000_000_000;

  test("stores the effort with the model, clears it when omitted, and rejects unknown values", () => {
    withLedger(({ ledger: first, reopen }) => {
      let ledger = first;
      assert.equal(ledger.getUserModelSelection("bot_a", "acc_alice", allowed), null);
      ledger.setUserModel("bot_a", "acc_alice", allowed[0], allowed, now, "high");
      assert.deepEqual(ledger.getUserModelSelection("bot_a", "acc_alice", allowed), { model: allowed[0], reasoningEffort: "high" });
      assert.equal(ledger.getUserModel("bot_a", "acc_alice", allowed), allowed[0]);
      assert.equal(ledger.getUserModelSelection("bot_a", "acc_bob", allowed), null);
      // The effort survives a reopen.
      ledger = reopen();
      assert.deepEqual(ledger.getUserModelSelection("bot_a", "acc_alice", allowed), { model: allowed[0], reasoningEffort: "high" });
      // Switching the model without an effort stores NULL, so the old effort never carries over.
      ledger.setUserModel("bot_a", "acc_alice", allowed[1], allowed, now + 1);
      assert.deepEqual(ledger.getUserModelSelection("bot_a", "acc_alice", allowed), { model: allowed[1], reasoningEffort: null });
      // A model that left the allowlist hides the whole selection.
      assert.equal(ledger.getUserModelSelection("bot_a", "acc_alice", [allowed[0]]), null);
      assert.throws(
        () => ledger.setUserModel("bot_a", "acc_alice", allowed[0], allowed, now, "bogus"),
        err => err instanceof BotError && err.code === "protocol/args-invalid",
      );
      assert.deepEqual(ledger.getUserModelSelection("bot_a", "acc_alice", allowed), { model: allowed[1], reasoningEffort: null });
    });
  });

  test("migrates a user_model_prefs table that predates reasoning_effort", () => {
    const dir = mkdtempSync(join(tmpdir(), "cetus-ledger-migrate-"));
    const dbPath = join(dir, "ledger.sqlite");
    try {
      const old = new DatabaseSync(dbPath);
      old.exec(`
        CREATE TABLE user_model_prefs (
          bot_id TEXT NOT NULL,
          account_id TEXT NOT NULL,
          model TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (bot_id, account_id)
        );
        INSERT INTO user_model_prefs (bot_id, account_id, model, updated_at) VALUES ('bot_a', 'acc_alice', 'ollama/qwen3:8b', 1);
      `);
      old.close();

      let ledger = new BotLedger(dbPath);
      try {
        assert.deepEqual(ledger.getUserModelSelection("bot_a", "acc_alice", allowed), { model: "ollama/qwen3:8b", reasoningEffort: null });
        assert.equal(ledger.getUserModel("bot_a", "acc_alice", allowed), "ollama/qwen3:8b");
        ledger.setUserModel("bot_a", "acc_alice", allowed[0], allowed, now, "low");
        ledger.close();
        // Reopening an already migrated database must not try to add the column again.
        ledger = new BotLedger(dbPath);
        assert.deepEqual(ledger.getUserModelSelection("bot_a", "acc_alice", allowed), { model: allowed[0], reasoningEffort: "low" });
      } finally {
        ledger.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Timeline projection authority persists exact task, attempt, source and binding coordinates", () => {
    withLedger(({ ledger, reopen }) => {
      const binding = {
        accountId: "acc_alice", nodeId: "node_a", botId: "bot_a", spaceId: "space_a", threadId: "thread_a",
        hostId: "host_a", workspaceId: "workspace_a", sessionId: "session_a", treeId: "tree_a",
        grantEpoch: 3, policyRevision: 7, bindingRevision: 2,
      };
      const input = { taskId: "task_a", attemptId: "attempt_a", sourceRef: "session/timeline/summary", binding };
      assert.equal(ledger.isTimelineProjectionRegistered(input), false);
      ledger.registerTimelineProjection(input);
      assert.equal(ledger.isTimelineProjectionRegistered(input), true);
      assert.equal(ledger.isTimelineProjectionRegistered({ ...input, attemptId: "attempt_b" }), false);
      const reopened = reopen();
      assert.equal(reopened.isTimelineProjectionRegistered(input), true);
      assert.equal(reopened.isTimelineProjectionRegistered({ ...input, binding: { ...binding, policyRevision: 8 } }), false);
    });
  });
});

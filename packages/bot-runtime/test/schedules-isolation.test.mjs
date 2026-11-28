import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Mastra } from "@mastra/core";
import { Agent } from "@mastra/core/agent";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";
import {
  botMainThreadId,
  botResourceId,
  BotScheduleLedger,
  createLedgerSchedulePrepareHook,
} from "../lib/index.js";

function createReadableStreamFromChunks(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

function createLocalLanguageModelStub(onInvoke) {
  return {
    specificationVersion: "v2",
    provider: "m0-local-stub",
    modelId: "m0-deterministic",
    supportedUrls: {},
    async doStream(options) {
      const promptText = JSON.stringify(options?.prompt ?? "");
      onInvoke("stream", promptText);
      return {
        stream: createReadableStreamFromChunks([
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "schedule-ack" },
          { type: "text-end", id: "t1" },
          {
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
          },
        ]),
      };
    },
    async doGenerate(options) {
      const promptText = JSON.stringify(options?.prompt ?? "");
      onInvoke("generate", promptText);
      return {
        finishReason: "stop",
        usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
        content: [{ type: "text", text: "schedule-ack" }],
        warnings: [],
      };
    },
  };
}

async function waitUntil(predicate, timeoutMs = 8_000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

describe("M0-3: Mastra 1.86.0 threaded schedule isolation, startWorkers() firing, and ledger.sqlite revocation via schedules.prepare", () => {
  test(
    "rejects threadless resourceId, isolates list by resourceId, fires via startWorkers(), and blocks revoked user via schedules.prepare returning null",
    { timeout: 30_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cetus-m0-schedules-"));
      const mastraDbPath = join(dir, "mastra.sqlite");
      const ledgerDbPath = join(dir, "ledger.sqlite");

      const botId = "bot_alpha";
      const agentId = `bot:${botId}`;
      const aliceAccount = "acc_alice";
      const bobAccount = "acc_bob";
      const aliceResource = botResourceId(botId, aliceAccount);
      const bobResource = botResourceId(botId, bobAccount);
      const aliceThread = botMainThreadId(botId, aliceAccount);
      const bobThread = botMainThreadId(botId, bobAccount);

      const ledger = new BotScheduleLedger(ledgerDbPath);
      const storage = new LibSQLStore({ id: "m0-schedules-store", url: `file:${mastraDbPath}` });
      const memory = new Memory({ storage });

      const modelExecutions = [];
      const prepareDecisions = [];
      const finishEvents = [];
      const errorEvents = [];

      const agent = new Agent({
        id: agentId,
        name: "Bot Alpha",
        instructions: "Respond briefly to scheduled prompts.",
        model: createLocalLanguageModelStub((mode, promptText) => {
          modelExecutions.push({ mode, promptText, at: Date.now() });
        }),
        memory,
      });

      const mastra = new Mastra({
        logger: false,
        storage,
        agents: { [agentId]: agent },
        notifications: { dispatch: { enabled: false } },
        scheduler: { tickIntervalMs: 50 },
        schedules: {
          prepare: createLedgerSchedulePrepareHook(ledger, {
            onDecision: evt => prepareDecisions.push(evt),
          }),
          onFinish: evt => {
            finishEvents.push({
              scheduleId: evt.schedule.id,
              outcome: evt.outcome,
              at: Date.now(),
            });
          },
          onError: evt => {
            errorEvents.push({
              scheduleId: evt.schedule.id,
              phase: evt.phase,
              message: evt.error.message,
            });
          },
        },
      });

      try {
        await storage.init();

        // 1. Verify threadless schedule with resourceId is strictly rejected by Mastra 1.86.0
        await assert.rejects(
          () =>
            mastra.schedules.create({
              agentId,
              cron: "* * * * * *",
              prompt: "should-be-rejected",
              resourceId: aliceResource,
            }),
          err => err?.id === "SCHEDULES_THREADLESS_OPTIONS" || /require a threadId/i.test(String(err?.message)),
          "threadless schedule with resourceId must fail with SCHEDULES_THREADLESS_OPTIONS",
        );

        // 2. Seed both users' main threads in Memory and grant enabled access in ledger.sqlite
        await memory.createThread({
          threadId: aliceThread,
          resourceId: aliceResource,
          title: "Alice main",
        });
        await memory.createThread({
          threadId: bobThread,
          resourceId: bobResource,
          title: "Bob main",
        });
        ledger.setGrantStatus(botId, aliceAccount, "enabled", 1);
        ledger.setGrantStatus(botId, bobAccount, "enabled", 1);

        // 3. Create threaded schedules for Alice and Bob (1-second croner cadence for M0 verification)
        const aliceSched = await mastra.schedules.create({
          agentId,
          cron: "* * * * * *",
          prompt: "SCHEDULE_PING_ALICE",
          threadId: aliceThread,
          resourceId: aliceResource,
          name: "alice-check",
        });
        ledger.registerSchedule({
          scheduleId: aliceSched.id,
          botId,
          accountId: aliceAccount,
          agentId,
          threadId: aliceThread,
          resourceId: aliceResource,
        });

        const bobSched = await mastra.schedules.create({
          agentId,
          cron: "* * * * * *",
          prompt: "SCHEDULE_PING_BOB",
          threadId: bobThread,
          resourceId: bobResource,
          name: "bob-check",
        });
        ledger.registerSchedule({
          scheduleId: bobSched.id,
          botId,
          accountId: bobAccount,
          agentId,
          threadId: bobThread,
          resourceId: bobResource,
        });

        // 4. Verify strict resourceId isolation in mastra.schedules.list()
        const aliceList = await mastra.schedules.list({ agentId, resourceId: aliceResource });
        assert.equal(aliceList.length, 1);
        assert.equal(aliceList[0].id, aliceSched.id);
        assert.equal(aliceList[0].resourceId, aliceResource);
        assert.equal(aliceList[0].threadId, aliceThread);

        const bobList = await mastra.schedules.list({ agentId, resourceId: bobResource });
        assert.equal(bobList.length, 1);
        assert.equal(bobList[0].id, bobSched.id);
        assert.equal(bobList[0].resourceId, bobResource);
        assert.equal(bobList[0].threadId, bobThread);

        // 5. Explicitly start workers and verify both schedules genuinely fire through schedules.prepare
        await mastra.startWorkers();
        await waitUntil(() => mastra.scheduler?.isRunning === true, 5_000);

        await waitUntil(
          () =>
            prepareDecisions.some(d => d.scheduleId === aliceSched.id && d.allowed === true) &&
            prepareDecisions.some(d => d.scheduleId === bobSched.id && d.allowed === true) &&
            modelExecutions.some(e => e.promptText.includes("SCHEDULE_PING_ALICE")) &&
            modelExecutions.some(e => e.promptText.includes("SCHEDULE_PING_BOB")),
          10_000,
        );

        assert.deepEqual(errorEvents, [], `Unexpected schedule errors before revocation: ${JSON.stringify(errorEvents)}`);

        // 6. Revoke Alice ONLY in ledger.sqlite (intentionally leaving Mastra's schedule row 'active'
        //    to prove schedules.prepare is a hard fail-closed fence even before async pause compensation).
        ledger.revokeUserGrant(botId, aliceAccount, 2);

        const aliceDecisionOffset = prepareDecisions.length;
        const finishOffset = finishEvents.length;

        // Wait until Alice hits prepare -> denied (returns null -> skipped), while Bob continues succeeding!
        await waitUntil(
          () => {
            const newDecisions = prepareDecisions.slice(aliceDecisionOffset);
            const newFinishes = finishEvents.slice(finishOffset);
            const aliceBlocked =
              newDecisions.some(d => d.scheduleId === aliceSched.id && d.allowed === false) &&
              newFinishes.some(f => f.scheduleId === aliceSched.id && f.outcome === "skipped");
            const bobAllowed =
              newDecisions.some(d => d.scheduleId === bobSched.id && d.allowed === true) &&
              newFinishes.some(
                f => f.scheduleId === bobSched.id && (f.outcome === "succeeded" || f.outcome === "delivered"),
              );
            return aliceBlocked && bobAllowed;
          },
          10_000,
        );

        // Wait one more second and verify Alice's model execution count does NOT advance after revocation skip
        const aliceExecCountAfterRevoke = modelExecutions.filter(e => e.promptText.includes("SCHEDULE_PING_ALICE")).length;
        const bobExecCountAfterRevoke = modelExecutions.filter(e => e.promptText.includes("SCHEDULE_PING_BOB")).length;
        await waitUntil(
          () =>
            modelExecutions.filter(e => e.promptText.includes("SCHEDULE_PING_BOB")).length > bobExecCountAfterRevoke,
          6_000,
        );
        const aliceExecCountLater = modelExecutions.filter(e => e.promptText.includes("SCHEDULE_PING_ALICE")).length;
        assert.equal(
          aliceExecCountLater,
          aliceExecCountAfterRevoke,
          "Revoked user Alice must NOT trigger any further agent execution",
        );

        // Verify trigger audit rows persisted in mastra.sqlite reflect Alice's 'skipped' triggers
        const schedulesStore = await storage.getStore("schedules");
        const aliceTriggers = await schedulesStore.listTriggers(aliceSched.id);
        assert.ok(
          aliceTriggers.some(t => t.outcome === "skipped"),
          `Alice triggers must record skipped outcome, got: ${JSON.stringify(aliceTriggers.map(t => t.outcome))}`,
        );
        const bobTriggers = await schedulesStore.listTriggers(bobSched.id);
        assert.ok(
          bobTriggers.some(t => t.outcome === "succeeded" || t.outcome === "delivered"),
          `Bob triggers must record succeeded/delivered outcome, got: ${JSON.stringify(bobTriggers.map(t => t.outcome))}`,
        );
      } finally {
        await mastra.shutdown({ drainTimeout: 3_000 }).catch(() => {});
        ledger.close();
        rmSync(dir, { recursive: true, force: true });
      }

      assert.equal(existsSync(dir), false, "temp directory must be cleaned up");
    },
  );
});

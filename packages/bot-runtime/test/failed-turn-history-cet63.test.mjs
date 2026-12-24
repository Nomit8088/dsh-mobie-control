import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_BOT_ACCOUNT_QUOTAS, botMainThreadId } from "@dsh-mobile/protocol";
import { BotLedger, MastraEngine, validateBotRuntimeConfig } from "../lib/index.js";

const nodeId = "bn_0123456789abcdef0123456789abcdef";
const platformId = "plat_cet63";
const modelId = "mock/cet63";
const botId = "bot_cet63";
const accountId = "acc_cet63";

function baseScope(threadId = botMainThreadId(botId, accountId)) {
  return {
    nodeId,
    botId,
    accountId,
    threadId,
    botGrantEpoch: 1,
    personalDefinitionRevision: 1,
    allowedModels: [modelId],
    defaultModel: modelId,
    quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    permissions: {
      search: false,
      browser: false,
      schedules: false,
      connectors: false,
      computer: false,
      dshDispatch: false,
    },
    capabilityPacks: ["core"],
  };
}

function registerBot(ledger) {
  const now = Date.now();
  ledger.beginPersonalOperation(
    {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId,
      ownerAccountId: accountId,
      operationId: "op_cet63",
      revision: 1,
      issuedAt: now,
      expiresAt: now + 60_000,
      change: { type: "upsert", displayName: "CET63 Bot", avatar: null },
    },
    "op_cet63",
  );
  ledger.finishPersonalOperation({
    operationId: "op_cet63",
    botId,
    revision: 1,
    status: "applied",
    error: null,
    descriptor: {
      botId,
      displayName: "CET63 Bot",
      description: "",
      avatar: null,
      status: "enabled",
      definitionRevision: 1,
      allowedModels: [],
      capabilityPacks: ["core"],
    },
  });
  ledger.setGrantStatus(botId, accountId, "enabled", 1);
}

test("CET-63: stream error classifies HTTP status safely, persists failed user turn in history without polluting Mastra memory, and clears on erase", { timeout: 20_000 }, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), "cetus-cet63-"));
  const config = validateBotRuntimeConfig({
    nodeId,
    platformId,
    platformOrigin: "https://platform.example.com",
    dataDir,
    systemPrompt: "Test",
    models: [{ id: modelId }],
    memory: { autoExtract: false },
  });
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  registerBot(ledger);

  let mode = "ok";
  const model = {
    specificationVersion: "v2",
    provider: "mock",
    modelId,
    supportedUrls: {},
    async doStream() {
      if (mode === "fail429") {
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({
                type: "error",
                error: { statusCode: 429, message: "secret-upstream-token-leak" },
              });
              controller.close();
            },
          }),
        };
      }
      if (mode === "fail404") {
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({
                type: "error",
                error: { statusCode: 404, message: "internal-url-leak" },
              });
              controller.close();
            },
          }),
        };
      }
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({ type: "text-delta", id: "t1", delta: "正常回复" });
            controller.enqueue({ type: "text-end", id: "t1" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
            });
            controller.close();
          },
        }),
      };
    },
  };

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  const engine = new MastraEngine({ config, ledger, modelResolver: () => model });
  await engine.start();
  t.after(async () => {
    console.warn = origWarn;
    try { await engine.stop(); } finally {
      ledger.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const runTurn = async (text, threadId) => {
    const events = [];
    for await (const ev of engine.sendTurnStream({
      scope: baseScope(threadId),
      turnId: `turn_${randomBytes(6).toString("base64url")}`,
      requestId: `req_${randomBytes(6).toString("base64url")}`,
      text,
      signal: new AbortController().signal,
    })) {
      events.push(ev);
    }
    return events.at(-1);
  };

  // 1. Brand-new thread whose very first turn fails with HTTP 404 still returns the failed turn in history.
  const freshThread = await engine.createThread(baseScope(), "Fresh");
  mode = "fail404";
  const firstFail = await runTurn("first-prompt-secret", freshThread.threadId);
  assert.equal(firstFail.status, "failed");
  assert.match(firstFail.error.message, /HTTP 404/);
  assert.ok(!firstFail.error.message.includes("internal-url-leak"));

  const freshHistory = await engine.listHistory(baseScope(freshThread.threadId), undefined, 20, "recent");
  assert.equal(freshHistory.items.length, 1);
  assert.equal(freshHistory.items[0].role, "user");
  assert.equal(freshHistory.items[0].text, "first-prompt-secret");
  assert.equal(freshHistory.items[0].turnError.code, "turn/failed");
  assert.match(freshHistory.items[0].turnError.message, /HTTP 404/);

  // 2. Existing thread: normal turn followed by HTTP 429 failed turn.
  const mainThread = botMainThreadId(botId, accountId);
  mode = "ok";
  const okTurn = await runTurn("hello", mainThread);
  assert.equal(okTurn.status, "completed");

  mode = "fail429";
  const failTurn = await runTurn("continue", mainThread);
  assert.equal(failTurn.status, "failed");
  assert.match(failTurn.error.message, /HTTP 429/);
  assert.ok(!failTurn.error.message.includes("secret-upstream-token-leak"));
  assert.ok(warnings.some(line => line.includes("bot-model-run") && line.includes("http:429") && !line.includes("continue") && !line.includes("secret-upstream-token-leak")));

  // Recent and offset history both include the failed turn with its error metadata.
  const recent = await engine.listHistory(baseScope(mainThread), undefined, 10, "recent");
  assert.equal(recent.items.at(-1).text, "continue");
  assert.equal(recent.items.at(-1).role, "user");
  assert.match(recent.items.at(-1).turnError.message, /HTTP 429/);

  const pageFromFailed = await engine.listHistory(baseScope(mainThread), undefined, 1, "recent");
  assert.equal(pageFromFailed.items.length, 1);
  assert.equal(pageFromFailed.items[0].text, "continue");
  assert.equal(pageFromFailed.hasMore, true);
  const older = await engine.listHistory(baseScope(mainThread), pageFromFailed.nextCursor, 5, "recent");
  assert.ok(older.items.some(item => item.role === "assistant" && item.text === "正常回复"));

  const offset = await engine.listHistory(baseScope(mainThread), undefined, 10);
  assert.equal(offset.items.at(-1).text, "continue");

  // 3. Clearing the thread removes persisted failed turns as well.
  await engine.clearThread(baseScope(mainThread), mainThread);
  const cleared = await engine.listHistory(baseScope(mainThread), undefined, 10, "recent");
  assert.deepEqual(cleared.items, []);
});

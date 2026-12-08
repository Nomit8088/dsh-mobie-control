import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_BOT_ACCOUNT_QUOTAS, botMainThreadId, botValueCanonicalJson } from "@dsh-mobile/protocol";
import { BotLedger, BotSandboxFs, MastraEngine, validateBotRuntimeConfig } from "../lib/index.js";

function scriptedGitLabModel(args, advertisedTools) {
  let calls = 0;
  const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };
  return {
    specificationVersion: "v2",
    provider: "connector-test",
    modelId: "gitlab-approval",
    supportedUrls: {},
    async doGenerate() {
      return { content: [{ type: "text", text: "OK" }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      const afterTool = options.prompt.at(-1)?.role === "tool";
      if (!afterTool) advertisedTools.push(options.tools?.map(tool => tool.name) ?? []);
      const chunks = afterTool ? [
        { type: "text-start", id: "answer" },
        { type: "text-delta", id: "answer", delta: "Handled the GitLab request." },
        { type: "text-end", id: "answer" },
      ] : [{
        type: "tool-call",
        toolCallId: `gitlab-write-${++calls}`,
        toolName: "bot_gitlab_write",
        input: JSON.stringify(args),
        providerExecuted: false,
      }];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.enqueue({ type: "finish", finishReason: afterTool ? "stop" : "tool-calls", usage });
            controller.close();
          },
        }),
      };
    },
  };
}

test("Mastra GitLab writes dispatch once after exact approval and reject replay and late approval", { timeout: 15_000 }, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), "cetus-gitlab-approval-"));
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "gitlab_bot";
  const accountId = "acc_alice";
  const platformId = "plat_test";
  const modelId = "mock/gitlab-approval";
  const config = validateBotRuntimeConfig({
    nodeId, platformId, platformOrigin: "https://platform.example.com", dataDir,
    systemPrompt: "Use the GitLab tools for the user's GitLab requests.",
    models: [{ id: modelId }],
  });
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  const permissions = { search: false, browser: false, schedules: false, connectors: true };
  const scope = {
    nodeId, botId, accountId, permissions,
    threadId: botMainThreadId(botId, accountId),
    botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: [modelId], defaultModel: modelId, capabilityPacks: ["core"], quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  };
  const actor = { nodeId, botId, accountId, authEpoch: { account: 1, node: 1, botGrant: 1 }, permissions: () => permissions };
  const args = { request: { action: "create_issue", projectId: "example/project", title: "Add test coverage", description: "Exercise the approval path." } };
  const dispatches = [];
  const advertisedTools = [];
  const appConnections = {
    status: (_actor, kind) => kind === "gitlab" ? { id: "gitlab", label: "GitLab", status: "connected" } : undefined,
    listGitlabForTools: () => ({ revision: 7, instances: [{ instanceId: "a".repeat(32), alias: null, host: "gitlab.example.com" }] }),
    async useGitlab(target, request, signal, approval) {
      signal.throwIfAborted();
      dispatches.push({ target, request, approval });
      return { iid: 14, title: request.title };
    },
  };
  const model = scriptedGitLabModel(args, advertisedTools);
  const engine = new MastraEngine({ config, ledger, sandbox: new BotSandboxFs(dataDir), modelResolver: () => model, appConnections });
  t.after(async () => {
    try { await engine.stop(); }
    finally {
      ledger.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
  const issuedAt = Date.now();
  const operationId = "op_gitlab_test";
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId, operationId,
    revision: 1, issuedAt, expiresAt: issuedAt + 60_000, change: { type: "upsert", displayName: "GitLab Bot", avatar: null },
  }, operationId);
  ledger.finishPersonalOperation({
    operationId, botId, revision: 1, status: "applied", error: null,
    descriptor: { botId, displayName: "GitLab Bot", description: "", avatar: null, status: "enabled",
      definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] },
  });
  await engine.start();
  ledger.setGrantStatus(botId, accountId, "enabled", 1);

  const digest = createHash("sha256").update(botValueCanonicalJson(args)).digest("hex");
  async function runTurn(turnId, handleConfirmation) {
    const events = [];
    for await (const event of engine.sendTurnStream({
      scope, appConnectorActor: actor, turnId, requestId: `req_${turnId}`, text: "Create the issue in GitLab.",
      signal: new AbortController().signal,
    })) {
      events.push(event);
      if (event.type !== "confirm_request") continue;
      const { confirmId, toolCallId, argsDigest, argsPreview, summary, toolName, allowTurnGrant } = event.confirmation;
      assert.equal(toolName, "bot_gitlab_write");
      assert.deepEqual(argsPreview, args);
      assert.equal(argsDigest, digest);
      assert.match(summary, /create issue.*example\/project/i);
      assert.notEqual(allowTurnGrant, true);
      await handleConfirmation({ scope, confirmId, turnId, toolCallId, argsDigest, decision: { approved: true } });
    }
    assert.equal(events.filter(event => event.type === "confirm_request").length, 1);
    return events;
  }

  let acceptedDecision;
  const approved = await runTurn("gitlab_approved", async decision => {
    assert.deepEqual(dispatches, []);
    const wrongDigest = createHash("sha256").update(botValueCanonicalJson({ request: { ...args.request, title: "Different issue" } })).digest("hex");
    await assert.rejects(engine.respondConfirmation({ ...decision, argsDigest: wrongDigest }), { code: "confirm/mismatch" });
    assert.deepEqual(dispatches, []);
    assert.equal(ledger.getConfirmation(decision.confirmId)?.status, "pending");
    await engine.respondConfirmation(decision);
    await assert.rejects(engine.respondConfirmation(decision), { code: "confirm/already-consumed" });
    acceptedDecision = decision;
  });
  assert.ok(advertisedTools[0]?.includes("bot_gitlab_write"));
  assert.ok(approved.some(event => event.type === "confirm_closed" && event.reason === "approved"));
  assert.equal(approved.find(event => event.type === "terminal")?.status, "completed");
  assert.deepEqual(dispatches, [{ target: actor, request: args.request, approval: { revision: 7 } }]);
  await assert.rejects(engine.respondConfirmation(acceptedDecision), { code: "confirm/already-consumed" });

  let cancelledDecision;
  const cancelled = await runTurn("gitlab_cancelled", async decision => {
    assert.equal(dispatches.length, 1);
    await engine.cancelTurn(scope, decision.turnId);
    cancelledDecision = decision;
  });
  assert.ok(cancelled.some(event => event.type === "confirm_closed" && event.reason === "cancelled"));
  assert.equal(cancelled.find(event => event.type === "terminal")?.status, "cancelled");
  await assert.rejects(engine.respondConfirmation(cancelledDecision), { code: "confirm/already-consumed" });
  assert.equal(dispatches.length, 1);
});

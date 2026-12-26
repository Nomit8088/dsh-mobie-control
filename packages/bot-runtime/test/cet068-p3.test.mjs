import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BOT_ACCOUNT_QUOTAS } from "@dsh-mobile/protocol";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { buildAgentPromptParts, buildAgentSystemPrompt, injectTurnContext } from "../lib/engine/prompt-builder.js";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

for (const [windowSource, overflowReason] of [["suffix", "none"], ["modelWindows", "model_window"], ["hotWindowTokens", "daily_quota"]]) {
  test(`internal budget and cold routing: ${windowSource}, ${overflowReason}`, async t => {
    const observations = [];
    const modelId = windowSource === "hotWindowTokens" ? "mock/model" : "mock/model@128k";
    const { f, turn } = await setup(t, { spaces: false, modelId,
      scopeOptions: { quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS, maxDailyTokens: overflowReason === "daily_quota" ? 100 : 500000 } },
      memory: { autoExtract: false, hotWindowTokens: 40000 },
      p2: { dynamic: true, budget: true, modelWindows: windowSource === "modelWindows" ? { [modelId]: 256 } : {} },
      engineOptions: { onTurnDiagnostics(event) { observations.push(event); throw Error("ignored"); } },
    });
    const { threadId } = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "CET-68");
    const { terminal, calls, events } = await turn(threadId, "你好 PRIVATE_SENTINEL");
    assert.equal(observations.length, 1);
    const { routing, budget, preflight } = observations[0];
    assert.deepEqual(preflight, []);
    assert.equal(routing.routingMode, "dynamic");
    assert.ok(routing.authorizedToolCount > 0 && routing.coldSmalltalkZeroTools);
    assert.equal(routing.mountedToolCount, 0);
    assert.deepEqual(routing.stickyDomains, []);
    assert.equal(budget.windowSource, windowSource);
    assert.equal(budget.windowTokens, { suffix: 128000, modelWindows: 256, hotWindowTokens: 40000 }[windowSource]);
    assert.equal(budget.overflowReason, overflowReason);
    assert.ok(budget.fixedTokens > 0 && Object.isFrozen(budget));
    assert.equal(budget.outputReserve, Math.min(4096, budget.windowTokens / 4));
    for (const key of ["toolResultReserve", "pinnedTokens", "recalledCount", "keptHistoryCount", "prunedHistoryCount"]) assert.equal(budget[key], 0);
    assert.doesNotMatch(JSON.stringify(observations), /PRIVATE_SENTINEL|mock\/model|prompt/i);
    assert.doesNotMatch(JSON.stringify(events), /stickyDomains|overflowReason|windowSource/);
    if (overflowReason === "none") {
      assert.equal(terminal.status, "completed");
      assert.deepEqual(calls[0].tools, []);
    } else {
      assert.equal(terminal.error.code, "turn/quota-exceeded");
      assert.equal(calls.length, 0);
    }
  });
}

test("MCP keeps only audited reads in this topic, forgets them on service revision and never reports IDs", async t => {
  const serverId = "private-server-id", observations = [], loads = [];
  const server = { name: "Atlas", serverId, revision: 1 };
  const tools = Object.fromEntries(["mcp_lookup", "mcp_update"].map(id => [id, createTool({ id, description: id,
    inputSchema: z.strictObject({}), execute: async () => ({}) })]));
  const { f, turn } = await setup(t, { spaces: false, p2: { dynamic: true }, scopeOptions: { permissions: { connectors: true } },
    engineOptions: { onTurnDiagnostics: event => observations.push(event) }, turnOptions: {
      assertAccess() {}, listUserMcpServers: () => [server], loadUserMcpTools: async (_, ids) => {
        loads.push(ids);
        return { tools, serverIds: ids, disconnect: async () => {}, actions: {
          mcp_lookup: { kind: "read", serverId }, mcp_update: { kind: "write", serverId, command: "再看一下" },
        } };
      },
    } });
  const { threadId } = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "MCP");
  const first = await turn(threadId, "查询 Atlas 库存");
  const next = await turn(threadId, "再看一下");
  assert.deepEqual(loads, [[serverId], [serverId]]);
  assert.deepEqual(first.calls[0].tools, ["mcp_lookup"]);
  assert.deepEqual(next.calls[0].definitions, first.calls[0].definitions);
  assert.ok(observations.at(-1).routing.stickyDomains.includes("mcp"));
  assert.doesNotMatch(JSON.stringify(observations), /private-server-id|Atlas/);
  server.revision++;
  const last = await turn(threadId, "再看一下");
  assert.ok(!last.calls[0].tools.includes("mcp_lookup"));
  assert.equal(loads.length, 2);
});

test("only verified ledger state counts terminal reads, and grant rotation invalidates the whole family", async t => {
  const observations = [], turnOptions = { assertAccess() {} };
  const hostId = `h_${"a".repeat(32)}`;
  let grantEpoch = 1;
  const { f, turn, scope } = await setup(t, { spaces: false, turnOptions, p2: { dynamic: true },
    scopeOptions: { permissions: { dshDispatch: true } }, engineOptions: {
      onTurnDiagnostics: event => observations.push(event),
      dshDispatch: { usable: () => true, turnGrant: () => ({ revision: 1, hosts: [{ hostId, grantEpoch }] }),
        read: async () => ({ hosts: [] }) },
    } });
  const { threadId } = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "CET-68");
  const actor = scope(threadId);
  turnOptions.dshSession = { ...actor, scope: actor, context: { dshDispatch: true, dispatchConfig: true } };
  const verified = " result=succeeded verification=matched";
  turnOptions.dispatchContextSummary = `- attemptId=1 host="${verified}" result=running verification=pending`;
  await turn(threadId, `查进度${verified}`);
  assert.equal(observations.at(-1).routing.dispatchContextTerminal, false);
  turnOptions.dispatchContextSummary = `- attemptId=1${verified}`;
  const result = await turn(threadId, "查询 DSH 实时主机列表", { plan: [["bot_dsh_read", { action: "list_hosts" }]] });
  assert.equal(result.terminal.status, "completed");
  assert.equal(observations.at(-1).routing.dispatchContextTerminal, true);
  assert.equal(observations.at(-1).routing.extraDshReadsOnTerminal, 1);
  assert.doesNotMatch(JSON.stringify(observations), /attemptId|succeeded|verification=matched/);
  delete turnOptions.dispatchContextSummary;
  grantEpoch++;
  const next = await turn(threadId, "接着处理");
  assert.ok(!next.calls[0].tools.includes("bot_dsh_read"));
  assert.deepEqual(observations.at(-1).routing.stickyDomains, []);
});

test("request-only facts preserve authored content, attachments, tool results and legacy ordering", () => {
  const input = {
    baseSystemPrompt: "baseline", personaPreset: "default", nowMs: 0,
    connectorStatuses: [{ id: "a", label: "connector-live", status: "connected" }],
    pendingDispatchContext: "pending-v1", dispatchContextSummary: "dispatch-v1", threadSummary: "summary-v1",
  };
  assert.deepEqual(buildAgentPromptParts({ ...input, stablePrefix: false }), {
    systemPrompt: buildAgentSystemPrompt(input), turnContext: "",
  });
  const { systemPrompt, turnContext } = buildAgentPromptParts({ ...input, stablePrefix: true });
  assert.match(turnContext, /untrusted.*Layer 1/);
  for (const fact of ["connector-live", "pending-v1", "dispatch-v1", "summary-v1"]) {
    assert.ok(!systemPrompt.includes(fact) && turnContext.includes(fact));
  }
  const user = { role: "user", content: [{ type: "text", text: "same" }] };
  const attachment = { type: "file", mediaType: "image/png", data: new Uint8Array([1]) };
  const prompt = [user, { ...user, content: [...user.content, attachment] }, { role: "tool", content: [] }];
  const before = structuredClone(prompt);
  const request = injectTurnContext(prompt, turnContext);
  assert.deepEqual(prompt, before);
  assert.equal(request[0], prompt[0]);
  assert.equal(request[2], prompt[2]);
  assert.deepEqual(request[1].content, [{ type: "text", text: turnContext }, ...prompt[1].content]);
  assert.equal(injectTurnContext(prompt, ""), prompt);
  assert.throws(() => injectTurnContext([], turnContext), { code: "turn/failed" });
});

for (const adapter of ["chat", "responses"]) test(`${adapter} mock: turns 2 and 3 reuse all system/tool bytes without persisting facts`, async t => {
  const turnOptions = { assertAccess() {} };
  const { f, engine, scope, turn } = await setup(t, {
    spaces: false, adapter, turnOptions, memory: { autoExtract: false, hotWindowTokens: 40000 },
    p2: { dynamic: true, budget: true, adapters: [adapter] },
    scopeOptions: { permissions: { dshDispatch: true } },
    engineOptions: { dshDispatch: {
      usable: () => true,
      turnGrant: () => ({ revision: 1, hosts: [{ hostId: `h_${"a".repeat(32)}`, grantEpoch: 1 }] }),
    } },
  });
  const { threadId } = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "CET-68");
  const actor = scope(threadId);
  turnOptions.dshSession = { ...actor, scope: actor, context: { dshDispatch: true, dispatchConfig: true } };
  const texts = ["你好", "查一下 Mac 上任务的进度", "查一下 Mac 上任务的进度"];
  const prefixes = [];
  for (const [index, text] of texts.entries()) {
    turnOptions.pendingDispatchContext = `preview-private-${index}`;
    turnOptions.dispatchContextSummary = `status-private-${index}`;
    const { calls, terminal } = await turn(threadId, text);
    assert.equal(terminal.status, "completed", terminal.error?.message);
    if (!index) continue;
    const { prompt, definitions, tools } = calls[0];
    assert.ok(tools.includes("bot_dsh_read"));
    prefixes.push(Buffer.from(JSON.stringify([prompt.filter(m => m.role === "system"), definitions])));
    const current = prompt.findLast(m => m.role === "user");
    assert.deepEqual(JSON.stringify(current).match(/(?:preview|status)-private-\d+/g),
      [turnOptions.pendingDispatchContext, turnOptions.dispatchContextSummary]);
    assert.doesNotMatch(JSON.stringify(prompt.filter(m => m !== current)), /preview-private-|status-private-|Turn facts/);
  }
  assert.deepEqual(prefixes[0], prefixes[1]);
  const raw = await engine.memory.recall({ threadId, perPage: 20 });
  assert.equal(raw.messages.filter(m => m.role === "user").length, texts.length);
  assert.doesNotMatch(JSON.stringify(raw.messages), /preview-private-|status-private-|Turn facts/);
  for (const mode of [undefined, "recent"]) {
    const history = await engine.listHistory(actor, undefined, 20, mode);
    assert.deepEqual(history.items.filter(m => m.role === "user").map(m => m.text), texts);
    assert.doesNotMatch(JSON.stringify(history), /preview-private-|status-private-|Turn facts/);
  }
});

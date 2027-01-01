import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import {
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  parseBotServerFrame,
} from "@dsh-mobile/protocol";
import {
  BotLedger,
  MastraEngine,
  buildAgentSystemPrompt,
  estimateTextTokens,
  mountAdminComputerTools,
  normalizeDetailedUsage,
  normalizeUsage,
  validateBotRuntimeConfig,
} from "../lib/index.js";
import { BotAppConnections } from "../lib/app-connections.js";
import { createAppConnectorTools } from "../lib/capabilities/app-connections.js";
import { createDshDispatchTools } from "../lib/capabilities/dsh-dispatch.js";
import { ActionTools } from "../lib/engine/action-tools.js";
import { closeEngineFixture } from "./engine-fixture-cleanup.mjs";

const NODE_ID = "bn_0123456789abcdef0123456789abcdef";
const ACCOUNT_ID = `acc_${Buffer.alloc(16, 9).toString("base64url")}`;
const BOT_ID = "bot_cet021_test";
const HOST_A = `h_${"a".repeat(32)}`;
const HOST_B = `h_${"b".repeat(32)}`;
const INST_1 = "a".repeat(32);
const INST_2 = "b".repeat(32);

function makeGitLabTools(instances = [INST_1, INST_2]) {
  let useCalls = 0;
  let approvalCalls = 0;
  const connectors = {
    status: (_actor, kind) => (kind === "gitlab" ? { status: "connected" } : undefined),
    turnVersion: () => "rev_1",
    listGitlabForTools: () => ({
      revision: 1,
      instances: instances.map(instanceId => ({ instanceId, label: instanceId.slice(0, 8) })),
    }),
    useGitlab: async (_actor, action) => {
      useCalls++;
      return { action: action.action, items: [{ kind: "issue", iid: 7, title: "ok" }], truncated: false };
    },
  };
  const tools = createAppConnectorTools({
    connectors,
    actor: { nodeId: NODE_ID, accountId: ACCOUNT_ID, botId: BOT_ID },
    unattended: false,
    signal: new AbortController().signal,
    consumeApproval: () => { approvalCalls++; },
  });
  return { tools, counts: () => ({ useCalls, approvalCalls }) };
}

test("CET-021 P1: flattened GitLab schemas cut token overhead sharply while preserving zero-relaxation server validation", async () => {
  const { tools, counts } = makeGitLabTools([INST_1, INST_2]);

  const readSchemaJson = JSON.stringify(z.toJSONSchema(tools.bot_gitlab_read.inputSchema, { io: "input", unrepresentable: "any" }));
  const writeSchemaJson = JSON.stringify(z.toJSONSchema(tools.bot_gitlab_write.inputSchema, { io: "input", unrepresentable: "any" }));
  const readFull = JSON.stringify({ name: "bot_gitlab_read", description: tools.bot_gitlab_read.description, inputSchema: JSON.parse(readSchemaJson) });
  const writeFull = JSON.stringify({ name: "bot_gitlab_write", description: tools.bot_gitlab_write.description, inputSchema: JSON.parse(writeSchemaJson) });
  const combinedTokens = estimateTextTokens(readFull) + estimateTextTokens(writeFull);
  assert.ok(combinedTokens <= 1_400, `expected combined GitLab estTokens <= 1400, got ${combinedTokens}`);
  assert.equal(readSchemaJson.includes("anyOf"), true); // only for flat projectId number|string, NOT 18-branch action union
  assert.ok(Buffer.byteLength(readSchemaJson) < 2_200, `read schema too large: ${Buffer.byteLength(readSchemaJson)}`);
  assert.ok(Buffer.byteLength(writeSchemaJson) < 1_800, `write schema too large: ${Buffer.byteLength(writeSchemaJson)}`);

  // Multi-instance schema rules: list_instances allowed without instanceId, other actions require valid instanceId
  assert.equal(tools.bot_gitlab_read.inputSchema.safeParse({ request: { action: "list_instances" } }).success, true);
  assert.equal(tools.bot_gitlab_read.inputSchema.safeParse({ request: { action: "list_projects" } }).success, false);
  assert.equal(tools.bot_gitlab_read.inputSchema.safeParse({ request: { action: "list_projects", instanceId: INST_1 } }).success, true);
  assert.equal(tools.bot_gitlab_write.inputSchema.safeParse({ request: { action: "create_issue", projectId: 1, title: "hi" } }).success, false);
  assert.equal(tools.bot_gitlab_write.inputSchema.safeParse({ request: { action: "create_issue", instanceId: "c".repeat(32), projectId: 1, title: "hi" } }).success, false);

  // Strict server-side read validation returns readable error objects without throwing or calling useGitlab
  const invalidReads = [
    { action: "list_instances", projectId: 1 },
    { action: "get_file", instanceId: INST_1, projectId: "team/repo", path: "src/../.env" },
    { action: "get_issue", instanceId: INST_1, projectId: "team/repo" }, // missing iid
    { action: "search", instanceId: INST_1, scope: "projects", query: "cetus", projectId: "team/repo" },
    { action: "get_project", instanceId: INST_1, projectId: "https://evil.test/team/repo" },
  ];
  for (const request of invalidReads) {
    const out = await tools.bot_gitlab_read.execute({ request });
    assert.equal(out.error, true, JSON.stringify(request));
    assert.equal(out.code, "protocol/args-invalid", JSON.stringify(request));
    assert.equal(typeof out.message, "string");
    assert.ok(out.message.length > 0);
  }
  // Unknown instanceId is rejected already at the flat enum schema layer before execute runs
  const unknownInstRead = await tools.bot_gitlab_read.execute({
    request: { action: "get_project", instanceId: "c".repeat(32), projectId: "team/repo" },
  });
  assert.equal(unknownInstRead.error, true);
  assert.equal(counts().useCalls, 0);

  // Valid read succeeds
  const validRead = await tools.bot_gitlab_read.execute({
    request: { action: "get_issue", instanceId: INST_1, projectId: "team/repo", iid: 7 },
  });
  assert.equal(validRead.action, "get_issue");
  assert.equal(counts().useCalls, 1);

  // Strict server-side write validation in beforeApproval AND execute blocks slash quick actions, missing fields, and cross-action fields
  const invalidWrites = [
    { action: "comment_issue", instanceId: INST_1, projectId: "team/repo", iid: 7, body: "/close" },
    { action: "comment_merge_request", instanceId: INST_1, projectId: "team/repo", iid: 7, body: "looks good\n/mer\rge" },
    { action: "create_issue", instanceId: INST_1, projectId: "team/repo", title: "hi", description: "ok\n  /assign @dev" },
    { action: "update_issue", instanceId: INST_1, projectId: "team/repo", iid: 7 }, // neither labels nor state
    { action: "update_issue", instanceId: INST_1, projectId: "team/repo", iid: 7, state: "closed", title: "forbidden-extra" },
    { action: "create_merge_request", instanceId: INST_1, projectId: "team/repo", title: "mr", sourceBranch: "../bad", targetBranch: "main" },
  ];
  for (const request of invalidWrites) {
    const pre = await tools.bot_gitlab_write.beforeApproval({ request });
    assert.equal(pre?.proceed, false, `beforeApproval must block: ${JSON.stringify(request)}`);
    assert.equal(pre?.output?.error, true);
    assert.equal(pre?.output?.code, "protocol/args-invalid");
    const execOut = await tools.bot_gitlab_write.execute({ request }, { agent: { toolCallId: "tc_bad" } });
    assert.equal(execOut.error, true, `execute must block: ${JSON.stringify(request)}`);
    assert.equal(execOut.code, "protocol/args-invalid");
  }
  const unknownInstWrite = await tools.bot_gitlab_write.beforeApproval({
    request: { action: "comment_issue", instanceId: "c".repeat(32), projectId: "team/repo", iid: 7, body: "hello" },
  });
  assert.equal(unknownInstWrite?.proceed, false);
  const unknownInstWriteExec = await tools.bot_gitlab_write.execute(
    { request: { action: "comment_issue", instanceId: "c".repeat(32), projectId: "team/repo", iid: 7, body: "hello" } },
    { agent: { toolCallId: "tc_bad_inst" } },
  );
  assert.equal(unknownInstWriteExec.error, true);
  assert.equal(counts().approvalCalls, 0);
  assert.equal(counts().useCalls, 1);

  // Valid write passes beforeApproval and calls consumeApproval + useGitlab on execute
  const validWrite = { request: { action: "comment_issue", instanceId: INST_1, projectId: "team/repo", iid: 7, body: "LGTM" } };
  assert.equal(await tools.bot_gitlab_write.beforeApproval(validWrite), undefined);
  const writeOut = await tools.bot_gitlab_write.execute(validWrite, { agent: { toolCallId: "tc_ok" } });
  assert.equal(writeOut.action, "comment_issue");
  assert.equal(counts().approvalCalls, 1);
  assert.equal(counts().useCalls, 2);

  // ActionTools.observeIssue continues to strictly validate with gitlabReadToolInputSchema
  let observed = 0;
  const actionTools = new ActionTools();
  const single = makeGitLabTools([INST_1]).tools;
  assert.equal(
    actionTools.observeIssue(single, { instanceId: INST_1, projectId: "team/repo", iid: 7 }, async () => { observed++; }),
    true,
  );
  await single.bot_gitlab_read.execute({ request: { action: "get_issue", projectId: "team/repo", iid: 7, extra: true } });
  assert.equal(observed, 0);
  await single.bot_gitlab_read.execute({ request: { action: "get_issue", projectId: "team/repo", iid: 7 } });
  assert.equal(observed, 1);
});

test("CET-021 P1: DSH and Computer flat schemas keep compact JSON Schema and strict addDshTool / runtime locking", async () => {
  const { tools } = createDshDispatchTools({
    service: { read: async () => ({ hosts: [] }), prepare: async () => ({}) },
    session: { accountId: ACCOUNT_ID, botId: BOT_ID, context: { dispatchConfig: true }, scope: {} },
    signal: new AbortController().signal,
    consumeApproval: () => {},
    onReceipt: () => {},
  });

  const actionTools = new ActionTools();
  const projected = actionTools.project(
    tools,
    "在 Mac mini 建个任务",
    JSON.stringify([NODE_ID, ACCOUNT_ID, BOT_ID, "cap"]),
    false,
    undefined,
    new Set([HOST_A]),
  ).tools;

  // Flat JSON schema without multi-branch anyOf duplication
  const readJson = JSON.stringify(z.toJSONSchema(projected.bot_dsh_read.inputSchema, { io: "input", unrepresentable: "any" }));
  const dispatchJson = JSON.stringify(z.toJSONSchema(projected.bot_dsh_dispatch.inputSchema, { io: "input", unrepresentable: "any" }));
  assert.equal(readJson.includes("anyOf"), false);
  assert.equal(dispatchJson.includes("anyOf"), false);
  assert.equal("cwd" in (projected.bot_dsh_dispatch.inputSchema.shape ?? {}), false);
  assert.equal(projected.bot_dsh_dispatch.requireApproval, true);
  assert.equal(projected.bot_dsh_stop, undefined);
  assert.equal(actionTools.project(tools, "停止会话 sessionId=abc", "stop", false, undefined, new Set([HOST_A])).tools.bot_dsh_stop.requireApproval, true);

  // Strict per-action and allowedHosts locking still enforced
  assert.equal(projected.bot_dsh_read.inputSchema.safeParse({ action: "list_hosts" }).success, true);
  assert.equal(projected.bot_dsh_read.inputSchema.safeParse({ action: "list_hosts", hostId: HOST_A }).success, false);
  assert.equal(projected.bot_dsh_read.inputSchema.safeParse({ action: "list_workspaces" }).success, false);
  assert.equal(projected.bot_dsh_read.inputSchema.safeParse({ action: "list_workspaces", hostId: HOST_B }).success, false);
  assert.equal(projected.bot_dsh_dispatch.inputSchema.safeParse({
    action: "create_and_send", hostId: HOST_A, workspaceId: "ws1", instruction: "run tests",
  }).success, true);
  assert.equal(projected.bot_dsh_dispatch.inputSchema.safeParse({
    action: "create_and_send", hostId: HOST_A, workspaceId: "ws1", cwd: "/", instruction: "run tests",
  }).success, false);
  assert.equal(projected.bot_dsh_dispatch.inputSchema.safeParse({
    action: "send_to_session", hostId: HOST_A, workspaceId: "ws1", sessionId: "s1", instruction: "run tests",
  }).success, false);

  // Compact Mac Chrome schemas still enforce strict UUID/ref/fileName validation at runtime
  const comp = mountAdminComputerTools({
    scope: { nodeId: NODE_ID, accountId: ACCOUNT_ID, botId: BOT_ID, threadId: "t", permissions: { computer: true } },
    computerConfig: { enabled: true, ownerAccountId: ACCOUNT_ID, execEnabled: true },
    bridge: { browserReady: true, browser: async () => ({ result: { ok: true }, observe: null }) },
    ledger: { appendAudit() {} },
    supportsImages: true,
    unattended: false,
    signal: new AbortController().signal,
    now: Date.now,
    consumeApproval: () => {},
    onFrame: () => {},
    waitForTakeoverRelease: async () => ({ waited: false, observe: null }),
  }).tools;
  const confirmSchemaJson = JSON.stringify(z.toJSONSchema(comp.bot_computer_browser_confirm.inputSchema));
  assert.ok(Buffer.byteLength(confirmSchemaJson) < 250, `confirm schema should omit verbose uuid regex: ${Buffer.byteLength(confirmSchemaJson)}`);
  assert.equal((await comp.bot_computer_browser_confirm.beforeApproval({ requestId: "not-a-uuid" })).proceed, false);
  assert.equal((await comp.bot_computer_browser.execute({ action: "switch_tab", tabId: "not-a-uuid" })).error, true);
  assert.equal((await comp.bot_computer_browser.execute({ action: "upload", ref: "e1", fileName: "../secret" })).error, true);
});

test("CET-021 P1: stablePrefix puts strictly static prefix before dynamic tail with date-level UTC clock and byte-exact reuse", async t => {
  const mkMem = (memoryId, content, pinned = false) => ({
    memoryId, scope: "account", category: pinned ? "profile" : "fact", content,
    tags: [], pinned, locked: false, source: "explicit", confidence: 100, createdAt: 1, updatedAt: 1,
  });

  const baseInput = {
    baseSystemPrompt: "NODE_SAFETY_BASE",
    personaPreset: "assistant",
    botDisplayName: "基米",
    userInstructions: "USER_FIXED_RULE",
    skillCatalog: [
      { slug: "z-skill", name: "Z", description: "desc z" },
      { slug: "a-skill", name: "A", description: "desc a" },
    ],
    accountPinnedMemories: [mkMem("mem_p2", "PINNED_2", true), mkMem("mem_p1", "PINNED_1", true)],
    botPinnedMemories: [mkMem("mem_b1", "BOT_PINNED_1", true)],
    hasMemoryTools: true,
    hasHistorySearchTool: true,
    webGuidance: "WEB_STATIC_RULE",
    computerGuidance: "COMPUTER_STATIC_RULE",
    dshGuidance: "DSH_STATIC_RULE",
    threadSuggestGuidance: "SUGGEST_STATIC_RULE",
    nowMs: Date.UTC(2026, 11, 26, 2, 10, 5),
  };

  // Date-level UTC clock (no HH:MM:SS) even when stablePrefix is off
  const defaultPrompt = buildAgentSystemPrompt(baseInput);
  assert.match(defaultPrompt, /Current UTC date: 2026-12-26 \(Saturday\)/);
  assert.doesNotMatch(defaultPrompt, /Current UTC time:/);

  // stablePrefix: true strict ordering: L1 -> L2 -> L3 -> L6(sorted) -> L5(pinned sorted + hints) -> L7(static) -> recalled -> threadSummary -> dynamic DSH -> UTC date
  const turn1 = buildAgentSystemPrompt({
    ...baseInput,
    stablePrefix: true,
    accountRecalledMemories: [mkMem("mem_r2", "RECALLED_A")],
    threadSummary: "SUMMARY_TURN_1",
    pendingDispatchContext: "PENDING_CARD_1",
    dispatchContextSummary: "DISPATCH_SUMMARY_1 updatedAt=2026-12-26T02:10:05.000Z",
  });
  const turn2 = buildAgentSystemPrompt({
    ...baseInput,
    stablePrefix: true,
    nowMs: Date.UTC(2026, 11, 26, 2, 25, 45), // > 15 min later, same UTC date
    accountRecalledMemories: [mkMem("mem_r9", "RECALLED_B"), mkMem("mem_r3", "RECALLED_C")],
    botRecalledMemories: [mkMem("mem_br1", "BOT_RECALLED_X")],
    threadSummary: "SUMMARY_TURN_2_CHANGED",
    pendingDispatchContext: undefined,
    dispatchContextSummary: "DISPATCH_SUMMARY_2 updatedAt=2026-12-26T02:25:45.000Z",
  });

  const positions = [
    turn1.indexOf("NODE_SAFETY_BASE"),
    turn1.indexOf("[Persona & Expression]"),
    turn1.indexOf("USER_FIXED_RULE"),
    turn1.indexOf("[Available Read-Only Skills"),
    turn1.indexOf("`a-skill`"),
    turn1.indexOf("`z-skill`"),
    turn1.indexOf("[Memory Context"),
    turn1.indexOf("mem_p1"),
    turn1.indexOf("mem_p2"),
    turn1.indexOf("mem_b1"),
    turn1.indexOf("bot_memory_save"),
    turn1.indexOf("[Turn Scenario Guardrails]"),
    turn1.indexOf("DSH_STATIC_RULE"),
    turn1.indexOf("[Turn Recalled Memory"),
    turn1.indexOf("RECALLED_A"),
    turn1.indexOf("L3 Earlier Thread Summary"),
    turn1.indexOf("[Dynamic DSH Dispatch Context]"),
    turn1.indexOf("PENDING_CARD_1"),
    turn1.indexOf("DISPATCH_SUMMARY_1"),
    turn1.indexOf("Current UTC date: 2026-12-26 (Saturday)"),
  ];
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i - 1] >= 0 && positions[i - 1] < positions[i], `ordering violated at index ${i}: ${JSON.stringify(positions)}`);
  }

  // Exact byte-for-byte stable prefix equality between Turn 1 and Turn 2 despite >60s, recalled memory change, summary change, and dispatchContextSummary change
  const splitMarker = "[Turn Recalled Memory";
  const prefix1 = turn1.slice(0, turn1.indexOf(splitMarker));
  const prefix2 = turn2.slice(0, turn2.indexOf(splitMarker));
  assert.equal(Buffer.compare(Buffer.from(prefix1, "utf8"), Buffer.from(prefix2, "utf8")), 0);

  // Engine-level cross-turn (>60s) & intra-turn multi-step byte-exact prefix verification
  const dataDir = mkdtempSync(join(tmpdir(), "cet021-prefix-"));
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  let nowMs = Date.UTC(2026, 11, 26, 2, 0, 0);
  const seenPrompts = [];
  const seenUsers = [];
  let plan = [];
  const model = {
    specificationVersion: "v2",
    provider: "local",
    modelId: "mock/prefix",
    supportedUrls: {},
    async doGenerate() { throw new Error("unexpected"); },
    async doStream({ prompt }) {
      const sys = prompt.filter(m => m.role === "system").map(m => m.content).join("\n");
      seenPrompts.push(sys);
      seenUsers.push(JSON.stringify(prompt.findLast(m => m.role === "user").content));
      const next = plan.shift();
      if (next) nowMs += 75_000; // advance >60s between steps inside one turn
      const chunks = next
        ? [{ type: "tool-call", toolName: next[0], input: JSON.stringify(next[1]), toolCallId: `tc_${seenPrompts.length}` }]
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: "ok" }, { type: "text-end", id: "r" }];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const c of chunks) controller.enqueue(c);
            controller.enqueue({ type: "finish", finishReason: next ? "tool-calls" : "stop", usage: {} });
            controller.close();
          },
        }),
      };
    },
  };
  const config = validateBotRuntimeConfig({
    nodeId: NODE_ID, platformId: "plat_p1", platformOrigin: "https://platform.invalid", dataDir,
    providers: { mock: { providerId: "mock", api: "chat" } }, models: [{ id: "mock/prefix" }], memory: { autoExtract: false },
  });
  // The engine applies the default without mutating node configuration.
  assert.equal(config.p2?.stablePrefix, undefined);

  const engine = new MastraEngine({
    config, ledger, modelResolver: () => model, now: () => nowMs,
    p2: { dynamic: false, budget: true, stablePrefix: true },
    dshDispatch: {
      usable: () => true,
      turnGrant: () => ({ revision: 1, hosts: [{ hostId: HOST_A, grantEpoch: 1 }] }),
      read: async () => ({ hosts: [{ hostId: HOST_A, displayName: "Mac", online: true }] }),
    },
    skillManager: { getPromptCatalog: () => [{ slug: "alpha", name: "Alpha", description: "a" }] },
  });
  t.after(() => closeEngineFixture(engine, ledger, dataDir));
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId: "plat_p1", nodeId: NODE_ID, botId: BOT_ID, ownerAccountId: ACCOUNT_ID,
    operationId: "op_p1", revision: 1, issuedAt: nowMs, expiresAt: nowMs + 60_000,
    change: { type: "upsert", displayName: "基米", avatar: null },
  }, "op_p1");
  ledger.finishPersonalOperation({
    operationId: "op_p1", botId: BOT_ID, revision: 1, status: "applied", error: null,
    descriptor: { botId: BOT_ID, displayName: "基米", description: "", avatar: null, status: "enabled", definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] },
  });
  ledger.setGrantStatus(BOT_ID, ACCOUNT_ID, "enabled", 1);
  ledger.memories.upsert({ scope: "account", accountId: ACCOUNT_ID, actor: "user", category: "profile", pinned: true, content: "固定偏好：简体中文" });
  ledger.memories.upsert({ scope: "bot", botId: BOT_ID, accountId: ACCOUNT_ID, actor: "user", category: "fact", pinned: false, tags: ["alpha"], content: "alpha 项目使用 Node 24" });
  ledger.memories.upsert({ scope: "bot", botId: BOT_ID, accountId: ACCOUNT_ID, actor: "user", category: "fact", pinned: false, tags: ["beta"], content: "beta 项目使用 SQLite" });
  await engine.start();
  const { threadId } = ledger.threads.createThread(BOT_ID, ACCOUNT_ID, "prefix-test");
  const scope = {
    nodeId: NODE_ID, botId: BOT_ID, accountId: ACCOUNT_ID, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: ["mock/prefix"], defaultModel: "mock/prefix", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    capabilityPacks: ["core"], permissions: { search: false, browser: false, schedules: true, dshDispatch: true, connectors: false },
  };
  const dshSession = { nodeId: NODE_ID, botId: BOT_ID, accountId: ACCOUNT_ID, context: { dshDispatch: true, dispatchConfig: true }, scope };

  // Turn 1: multi-step tool call + alpha recalled + dispatchContextSummary v1
  plan = [["bot_dsh_read", { action: "list_hosts" }]];
  for await (const _ of engine.sendTurnStream({
    scope, turnId: "t1", requestId: "r1", threadId, text: "查一下 alpha 进度",
    signal: new AbortController().signal, assertAccess: () => {}, dshSession,
    dispatchContextSummary: "Recent dispatch: result=running updatedAt=2026-12-26T02:00:00.000Z",
  })) {}
  assert.equal(seenPrompts.length, 2);
  // Intra-turn multi-step (even >60s apart): entire system prompt is byte-identical
  assert.equal(seenPrompts[0], seenPrompts[1]);

  // Turn 2: >120s later + beta recalled + dispatchContextSummary v2
  nowMs += 130_000;
  plan = [];
  for await (const _ of engine.sendTurnStream({
    scope, turnId: "t2", requestId: "r2", threadId, text: "再查一下 beta 进度",
    signal: new AbortController().signal, assertAccess: () => {}, dshSession,
    dispatchContextSummary: "Recent dispatch: result=succeeded updatedAt=2026-12-26T02:04:00.000Z",
  })) {}
  assert.equal(seenPrompts.length, 3);
  assert.ok(seenPrompts[0].length > 200);
  assert.deepEqual(Buffer.from(seenPrompts[0]), Buffer.from(seenPrompts[2]));
  assert.doesNotMatch(seenPrompts[0], /Turn Recalled Memory|Dynamic DSH Dispatch Context/);
  assert.equal(seenUsers[0], seenUsers[1]);
  assert.match(seenUsers[0], /alpha 项目使用 Node 24/);
  assert.match(seenUsers[2], /beta 项目使用 SQLite/);
  assert.match(seenUsers[2], /result=succeeded/);
});

test("CET-021 P1: action-tools fixes git word boundary (GitHub/GitLab+Mac never mounts bot_computer_exec) and computerHints decrement lifecycle", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const tools = {
    bot_github_cli: { inputSchema: z.strictObject({ args: z.array(z.string()) }), execute: async x => x },
    bot_gitlab_read: { inputSchema: z.strictObject({ request: z.object({ action: z.string() }) }), execute: async x => x },
    bot_dsh_read: createDshDispatchTools({
      service: {}, session: { accountId: ACCOUNT_ID, botId: BOT_ID, context: { dispatchConfig: true }, scope: {} },
      signal: new AbortController().signal, consumeApproval: () => {}, onReceipt: () => {},
    }).tools.bot_dsh_read,
    bot_computer_profile: {},
    bot_computer_exec: {},
    bot_computer_observe: {},
    bot_computer_mouse: {},
    bot_computer_keyboard: {},
    bot_computer_app: {},
  };
  const action = new ActionTools();
  const scopeA = JSON.stringify([NODE_ID, ACCOUNT_ID, BOT_ID, "space1", "thread1", 1]);
  const scopeAOtherThread = JSON.stringify([NODE_ID, ACCOUNT_ID, BOT_ID, "space1", "thread2", 1]);
  const scopeB = JSON.stringify([NODE_ID, `acc_${Buffer.alloc(16, 2).toString("base64url")}`, BOT_ID, "space1", "thread1", 1]);
  const hosts = new Set([HOST_A]);

  // 1. Word-boundary regression: GitHub/GitLab/digital/executive/nutshell + Mac must NOT mount bot_computer_exec
  for (const text of [
    "帮我查下 GitHub issue #12，然后给 Mac mini 建个任务修一下",
    "查下 GitLab MR #8，然后看下 Mac mini 的状态",
    "看看 Mac mini 上的 digital 资产清单",
    "在 Mac 上写一份 executive 摘要",
    "给我一份 Mac nutshell 概览",
  ]) {
    const res = action.project(tools, text, scopeA, true, undefined, hosts);
    assert.equal(res.tools.bot_computer_exec, undefined, `bot_computer_exec must NOT mount for: ${text}`);
  }

  // Real local shell/git/pnpm/command triggers on Mac still mount bot_computer_exec
  for (const text of [
    "在 Mac mini 上跑 git status",
    "在 Mac 上用git看最近提交",
    "在 Mac 终端运行 pnpm test",
    "在 Mac 上跑 pnpm --version",
    "在 Mac 打开终端执行 shell 脚本",
    "run command on Mac mini",
  ]) {
    const res = action.project(tools, text, scopeA, true, undefined, hosts);
    assert.ok(res.tools.bot_computer_exec, `bot_computer_exec SHOULD mount for: ${text}`);
  }

  // 2. computerHints lifecycle:
  const guiTools = ["bot_computer_app", "bot_computer_keyboard", "bot_computer_mouse", "bot_computer_observe", "bot_computer_profile"];
  const hasGui = res => guiTools.every(k => Boolean(res.tools[k]));

  // 2a. Continuous GUI operations keep hint alive
  assert.equal(hasGui(action.project(tools, "检查 Mac 屏幕", scopeA, true, undefined, hosts)), true);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), true);
  assert.equal(hasGui(action.project(tools, "按回车", scopeA, true, undefined, hosts)), true);

  // 2b. Intervening 1 non-GUI turn decrements remaining (2 -> 1), next turn still works and refreshes
  assert.equal(hasGui(action.project(tools, "刚才截屏里那个数字什么意思？", scopeA, true, undefined, hosts)), false);
  assert.equal(hasGui(action.project(tools, "再点一次确定", scopeA, true, undefined, hosts)), true);

  // 2c. Two consecutive non-GUI turns exhaust remaining (2 -> 1 -> 0 -> deleted)
  assert.equal(hasGui(action.project(tools, "先等一下", scopeA, true, undefined, hosts)), false);
  assert.equal(hasGui(action.project(tools, "好的谢谢", scopeA, true, undefined, hosts)), false);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), false);

  // 2d. Explicit topic reset invalidates hint immediately
  assert.equal(hasGui(action.project(tools, "检查 Mac 屏幕", scopeA, true, undefined, hosts)), true);
  assert.equal(hasGui(action.project(tools, "换个话题，今天好累", scopeA, true, undefined, hosts)), false);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), false);

  // 2e. Switching to a DSH turn invalidates hint immediately
  assert.equal(hasGui(action.project(tools, "检查 Mac 屏幕", scopeA, true, undefined, hosts)), true);
  assert.equal(hasGui(action.project(tools, "查看 DSH 主机", scopeA, true, undefined, hosts)), false);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), false);

  // 2f. Cross-owner isolation (user B does not inherit or disturb user A's hint) & cross-thread invalidation
  assert.equal(hasGui(action.project(tools, "检查 Mac 屏幕", scopeA, true, undefined, hosts)), true);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeB, true, undefined, hosts)), false);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), true);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeAOtherThread, true, undefined, hosts)), false);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), false);

  // 2g. TTL expiry (300_000 ms) invalidates hint
  assert.equal(hasGui(action.project(tools, "检查 Mac 屏幕", scopeA, true, undefined, hosts)), true);
  t.mock.timers.tick(300_000);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), false);

  // 2h. Explicit clear(nodeId, accountId, botId) invalidates hint immediately
  assert.equal(hasGui(action.project(tools, "检查 Mac 屏幕", scopeA, true, undefined, hosts)), true);
  action.clear(NODE_ID, ACCOUNT_ID, BOT_ID);
  assert.equal(hasGui(action.project(tools, "再点一次", scopeA, true, undefined, hosts)), false);
});

test("CET-021 P1: normalizeDetailedUsage parses AI SDK v2/v3, OpenAI, Anthropic, DeepSeek/Magpie cache tokens while keeping BotTurnUsage wire-strict", async t => {
  // AI SDK v3 object usage
  assert.deepEqual(
    normalizeDetailedUsage({
      inputTokens: { total: 1200, noCache: 300, cacheRead: 800, cacheWrite: 100 },
      outputTokens: { total: 80, text: 60, reasoning: 20 },
    }),
    { inputTokens: 1200, outputTokens: 80, totalTokens: 1280, cachedInputTokens: 800, cacheReadTokens: 800, cacheWriteTokens: 100, noCacheInputTokens: 300 },
  );

  // AI SDK v2 / Mastra normalized usage
  assert.deepEqual(
    normalizeDetailedUsage({
      inputTokens: 1000, outputTokens: 50, totalTokens: 1050, cachedInputTokens: 700,
      inputTokenDetails: { noCacheTokens: 300, cacheReadTokens: 700, cacheWriteTokens: 0 },
    }),
    { inputTokens: 1000, outputTokens: 50, totalTokens: 1050, cachedInputTokens: 700, cacheReadTokens: 700, cacheWriteTokens: 0, noCacheInputTokens: 300 },
  );

  // OpenAI Chat Completions raw usage
  assert.deepEqual(
    normalizeDetailedUsage({
      prompt_tokens: 1000, completion_tokens: 40, total_tokens: 1040,
      prompt_tokens_details: { cached_tokens: 768 },
    }),
    { inputTokens: 1000, outputTokens: 40, totalTokens: 1040, cachedInputTokens: 768, cacheReadTokens: 768 },
  );

  // OpenAI Responses raw usage
  assert.deepEqual(
    normalizeDetailedUsage({
      input_tokens: 2000, output_tokens: 100, total_tokens: 2100,
      input_tokens_details: { cached_tokens: 1536 },
    }),
    { inputTokens: 2000, outputTokens: 100, totalTokens: 2100, cachedInputTokens: 1536, cacheReadTokens: 1536 },
  );

  // Anthropic raw usage (input_tokens is uncached portion)
  assert.deepEqual(
    normalizeDetailedUsage({
      input_tokens: 200, output_tokens: 60,
      cache_read_input_tokens: 1800, cache_creation_input_tokens: 150,
    }),
    { inputTokens: 2150, outputTokens: 60, totalTokens: 2210, cachedInputTokens: 1800, cacheReadTokens: 1800, cacheWriteTokens: 150, noCacheInputTokens: 200 },
  );

  // DeepSeek / Magpie raw usage
  assert.deepEqual(
    normalizeDetailedUsage({
      prompt_tokens: 1500, completion_tokens: 90, total_tokens: 1590,
      prompt_cache_hit_tokens: 1280, prompt_cache_miss_tokens: 220,
    }),
    { inputTokens: 1500, outputTokens: 90, totalTokens: 1590, cachedInputTokens: 1280, cacheReadTokens: 1280, noCacheInputTokens: 220 },
  );

  // Nested raw fallback
  assert.deepEqual(
    normalizeDetailedUsage({
      inputTokens: 900, outputTokens: 30, totalTokens: 930,
      raw: { prompt_tokens_details: { cached_tokens: 640 } },
    }),
    { inputTokens: 900, outputTokens: 30, totalTokens: 930, cachedInputTokens: 640, cacheReadTokens: 640 },
  );

  // Empty v3 usage returns undefined
  assert.equal(normalizeDetailedUsage({ inputTokens: {}, outputTokens: {} }), undefined);
  assert.equal(normalizeUsage({ inputTokens: {}, outputTokens: {} }), undefined);

  // Wire-strict check: normalizeUsage strips cache fields and passes strict /bot/v1 frame parser
  const wireUsage = normalizeUsage({
    inputTokens: 1200, outputTokens: 80, totalTokens: 1280, cachedInputTokens: 900,
    inputTokenDetails: { cacheReadTokens: 900, cacheWriteTokens: 100 },
  });
  assert.deepEqual(Object.keys(wireUsage).sort(), ["inputTokens", "outputTokens", "totalTokens"]);
  const parsedFrame = parseBotServerFrame(JSON.stringify({
    t: "bot/turn/terminal",
    turnId: "turn_1",
    requestId: "req_1",
    threadId: "thread_1",
    seq: 2,
    status: "completed",
    text: "ok",
    usage: wireUsage,
    finishedAt: 1_700_000_000_000,
  }));
  assert.equal(parsedFrame.t, "bot/turn/terminal");

  // Engine emits detailed cache usage via internal onTurnUsage while keeping stream terminal.usage strict
  const dataDir = mkdtempSync(join(tmpdir(), "cet021-usage-"));
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  const observed = [];
  const model = {
    specificationVersion: "v2",
    provider: "local",
    modelId: "mock/cache-usage",
    supportedUrls: {},
    async doGenerate() { throw new Error("unexpected"); },
    async doStream() {
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "r" });
            controller.enqueue({ type: "text-delta", id: "r", delta: "ok" });
            controller.enqueue({ type: "text-end", id: "r" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 1000, outputTokens: 20, totalTokens: 1020, cachedInputTokens: 768 },
            });
            controller.close();
          },
        }),
      };
    },
  };
  const config = validateBotRuntimeConfig({
    nodeId: NODE_ID, platformId: "plat_u", platformOrigin: "https://platform.invalid", dataDir,
    providers: { mock: { providerId: "mock", api: "chat" } }, models: [{ id: "mock/cache-usage" }], memory: { autoExtract: false },
  });
  const engine = new MastraEngine({ config, ledger, modelResolver: () => model, onTurnUsage: ev => observed.push(ev) });
  t.after(() => closeEngineFixture(engine, ledger, dataDir));
  const now = Date.now();
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId: "plat_u", nodeId: NODE_ID, botId: BOT_ID, ownerAccountId: ACCOUNT_ID,
    operationId: "op_u", revision: 1, issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "基米", avatar: null },
  }, "op_u");
  ledger.finishPersonalOperation({
    operationId: "op_u", botId: BOT_ID, revision: 1, status: "applied", error: null,
    descriptor: { botId: BOT_ID, displayName: "基米", description: "", avatar: null, status: "enabled", definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] },
  });
  ledger.setGrantStatus(BOT_ID, ACCOUNT_ID, "enabled", 1);
  await engine.start();
  const { threadId } = ledger.threads.createThread(BOT_ID, ACCOUNT_ID, "usage");
  const scope = {
    nodeId: NODE_ID, botId: BOT_ID, accountId: ACCOUNT_ID, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: ["mock/cache-usage"], defaultModel: "mock/cache-usage", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    capabilityPacks: ["core"], permissions: { search: false, browser: false, schedules: false, dshDispatch: false, connectors: false },
  };
  let terminal;
  for await (const ev of engine.sendTurnStream({
    scope, turnId: "t_u1", requestId: "req_u1", threadId, text: "hi",
    signal: new AbortController().signal, assertAccess: () => {},
  })) {
    if (ev.type === "terminal") terminal = ev;
  }
  assert.deepEqual(terminal.usage, { inputTokens: 1000, outputTokens: 20, totalTokens: 1020 });
  assert.equal(observed.length, 1);
  assert.equal(observed[0].usage.cachedInputTokens, 768);
  assert.equal(observed[0].usage.cacheReadTokens, 768);
});

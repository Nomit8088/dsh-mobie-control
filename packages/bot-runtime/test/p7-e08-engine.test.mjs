// P7 E08 at engine level: every model request, tool result, summary and restore stays inside its space.
// Synthetic markers only; a scripted model records each request so a miss in the other space is meaningful.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BOT_ACCOUNT_QUOTAS } from "@dsh-mobile/protocol";
import { BotSpaceRouter, MastraEngine, validateBotRuntimeConfig } from "../lib/index.js";
import { IDS, MARK, createActor, createPolicy, createTwoSpaceFixture } from "./p7-fixture.mjs";

const NODE = "bn_0123456789abcdef0123456789abcdef";
const MODEL = "mock/p7-engine";
const GLOBAL_MARK = "ZQXGLOBAL7";
const KMAC_MARK = "ZQXKMAC7";
const TMP_MARK = "ZQXTMP7";
const AUTO_MARK = "ZQXPAUTO7";
const PERSONAL = [MARK.personalBody, MARK.personalTitle, MARK.personalSummary, MARK.personalMemory, MARK.personalShort];
const DEV = [MARK.devBody, MARK.devTitle, MARK.devSummary, MARK.devMemory, MARK.devShort];
const LEGACY = [MARK.legacyMemory, MARK.legacyBody];

const usage = { inputTokens: 5, outputTokens: 5, totalTokens: 10 };

/** Scripted model: a queued plan of tool calls per turn, then a fixed reply. Records every request. */
function scriptedModel() {
  const model = {
    calls: [],
    label: "",
    plan: [],
    specificationVersion: "v2", provider: "p7-test", modelId: MODEL, supportedUrls: {},
    async doGenerate() {
      return { content: [{ type: "text", text: "ok" }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      const afterTool = options.prompt.at(-1)?.role === "tool";
      model.calls.push({ label: model.label, prompt: options.prompt, afterTool, tools: options.tools?.map(tool => tool.name) ?? [] });
      const planned = afterTool ? [] : model.plan.splice(0);
      const chunks = planned.length
        ? planned.map(([toolName, args], index) => ({
          type: "tool-call", toolCallId: `call_${model.calls.length}_${index}`, toolName, input: JSON.stringify(args), providerExecuted: false,
        }))
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: "好的，已处理。" }, { type: "text-end", id: "r" }];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.enqueue({ type: "finish", finishReason: planned.length ? "tool-calls" : "stop", usage });
            controller.close();
          },
        }),
      };
    },
  };
  return model;
}

/** The request as the model sees it, minus the model's own tool arguments (echoed in tool-call and tool-result parts). */
function visible(prompt) {
  return JSON.stringify(prompt.map(message => Array.isArray(message.content)
    ? { ...message, content: message.content.map(part => part.type === "tool-call" || part.type === "tool-result" ? { ...part, input: "" } : part) }
    : message));
}

function toolOutputs(prompt) {
  return prompt.filter(message => message.role === "tool").flatMap(message => message.content)
    .filter(part => part.type === "tool-result").map(part => part.output?.value ?? part.output);
}

function assertNone(text, markers, label) {
  for (const marker of markers) assert.equal(text.includes(marker), false, `${label} leaked ${marker}`);
}

async function setup(t, { spaces = true, memory } = {}) {
  const f = createTwoSpaceFixture();
  // Policy and actors on the engine's node so the default schedule actor matches too.
  f.policyState.value = createPolicy({ nodeId: NODE });
  const config = validateBotRuntimeConfig({
    nodeId: NODE, platformId: IDS.platformId, platformOrigin: "https://platform.example.com", dataDir: f.dir,
    systemPrompt: "P7 test node", models: [{ id: MODEL }],
    memory: { autoExtract: true, hotWindowTokens: 256, hotMaxMessages: 8, ...memory },
  });
  const { ledger } = f;
  const now = Date.now();
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId: IDS.platformId, nodeId: NODE, botId: IDS.botId, ownerAccountId: IDS.accountId,
    operationId: "op_p7_engine", revision: 1, issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "P7 Bot", avatar: null },
  }, "op_p7_engine");
  ledger.finishPersonalOperation({
    operationId: "op_p7_engine", botId: IDS.botId, revision: 1, status: "applied", error: null,
    descriptor: { botId: IDS.botId, displayName: "P7 Bot", description: "", avatar: null, status: "enabled",
      definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] },
  });
  ledger.setGrantStatus(IDS.botId, IDS.accountId, "enabled", 1);
  ledger.setPersonalSettingsProfile(IDS.botId, IDS.accountId, {
    expectedRevision: ledger.getPersonalSettingsProfile(IDS.botId, IDS.accountId).revision,
    memoryEnabled: true, inheritAccountMemory: true,
  });
  const actors = new Map([
    [f.personalThread.threadId, createActor(f.personalThread.threadId, { nodeId: NODE })],
    [f.devThread.threadId, createActor(f.devThread.threadId, { nodeId: NODE })],
  ]);
  const actorFor = threadId => {
    if (!actors.has(threadId)) actors.set(threadId, createActor(threadId, { nodeId: NODE }));
    return actors.get(threadId);
  };
  const model = scriptedModel();
  const engine = new MastraEngine({
    config, ledger, modelResolver: () => model, schedulerTickIntervalMs: 50,
    ...(spaces ? { spaces: { router: f.router, actor: (_scope, threadId) => actorFor(threadId).current } } : {}),
  });
  await engine.start();
  t.after(async () => {
    try { await engine.stop(); } finally { f.close(); }
  });
  const scope = threadId => ({
    nodeId: NODE, botId: IDS.botId, accountId: IDS.accountId, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: [MODEL], defaultModel: MODEL, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, capabilityPacks: ["core"],
    permissions: { search: false, browser: false, schedules: true, connectors: false },
  });
  let seq = 0;
  async function turn(threadId, text, { label = threadId, plan = [], spaceTarget, groupContext } = {}) {
    model.label = label;
    model.plan = plan;
    const start = model.calls.length;
    const turnId = `turn_p7_${++seq}`;
    const events = [];
    const confirmations = [];
    for await (const event of engine.sendTurnStream({
      scope: scope(threadId), ...(groupContext ? {} : { threadId }), turnId, requestId: `req_${turnId}`, text,
      signal: new AbortController().signal,
      ...(spaceTarget ? { spaceTarget } : {}),
      ...(groupContext ? { groupContext, assertAccess: () => {} } : {}),
    })) {
      events.push(event);
      if (event.type === "confirm_request") {
        // Approve every card, so a refusal can only come from the space check behind it.
        const { confirmId, toolCallId, argsDigest } = event.confirmation;
        confirmations.push(event.confirmation);
        await engine.respondConfirmation({ scope: scope(threadId), confirmId, turnId, toolCallId, argsDigest, decision: { approved: true } });
      }
    }
    return { events, terminal: events.at(-1), calls: model.calls.slice(start), confirmations };
  }
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 30));
  };
  return { f, engine, model, scope, turn, actorFor, settle };
}

const filler = word => `${word}相关的讨论与记录。`.repeat(14);
const personalText = i => `${MARK.personalBody} ${MARK.personalSummary} 第${i}次${MARK.personalShort}训练计划 ${filler("健身")}`;
const devText = i => `${MARK.devBody} ${MARK.devSummary} 第${i}次${MARK.devShort}发布排查 ${filler("研发")}`;

test("space-routed turns keep model requests, tools, summaries, memories and restore inside their space", { timeout: 60_000 }, async t => {
  const { f, engine, model, scope, turn, settle } = await setup(t);
  const { ledger } = f;
  const personal = f.personalThread.threadId;
  const dev = f.devThread.threadId;

  // Legacy L1/L2 and a legacy topic with unclassified history: never visible in space mode.
  ledger.memories.upsert({ scope: "account", accountId: IDS.accountId, content: `旧账号记忆 ${MARK.legacyMemory}`, pinned: true, actor: "user" });
  ledger.memories.upsert({ scope: "bot", accountId: IDS.accountId, botId: IDS.botId, content: `旧Bot记忆 ${MARK.legacyMemory}`, pinned: true, actor: "user" });
  const legacy = ledger.threads.createThread(IDS.botId, IDS.accountId, "旧话题");
  ledger.threads.indexHistoryMessages(IDS.botId, IDS.accountId, legacy.threadId,
    [{ messageId: "legacy_msg_1", role: "user", content: `旧消息 ${MARK.legacyBody} ${MARK.personalShort}`, createdAt: 1 }]);
  // Pinned space memories: positive proof that each space's own memory reaches its prompt.
  ledger.spaceMemory.saveSpace(f.view(IDS.personal), { content: `个人记忆 ${MARK.personalMemory}`, pinned: true, actor: "user" });
  ledger.spaceMemory.saveSpace(f.view(IDS.dev), { content: `研发记忆 ${MARK.devMemory}`, pinned: true, actor: "user" });

  // Interleave four turns per space so compaction runs in both topics.
  for (let i = 1; i <= 4; i++) {
    for (const [threadId, text] of [[personal, personalText(i)], [dev, devText(i)]]) {
      const { terminal } = await turn(threadId, text);
      assert.equal(terminal.status, "completed", JSON.stringify(terminal.error));
    }
  }

  // Compaction: each summary is written with its space and contains only its own markers.
  const personalSummary = ledger.threads.getSummary(IDS.botId, IDS.accountId, personal, { spaceId: IDS.personal });
  const devSummary = ledger.threads.getSummary(IDS.botId, IDS.accountId, dev, { spaceId: IDS.dev });
  assert.ok(personalSummary?.summaryText.includes(MARK.personalSummary));
  assert.ok(devSummary?.summaryText.includes(MARK.devSummary));
  assertNone(personalSummary.summaryText, DEV, "personal summary");
  assertNone(devSummary.summaryText, PERSONAL, "dev summary");
  assert.equal(ledger.threads.getSummary(IDS.botId, IDS.accountId, personal, { spaceId: null }), null);

  // History search tools: whole space with currentThreadOnly=false (FTS and short-word), zero foreign hits.
  const search = (query, currentThreadOnly = false) => ["bot_history_search", { query, currentThreadOnly }];
  const pSearch = await turn(personal, "帮我查一下之前的训练记录", {
    plan: [search(MARK.personalBody), search(MARK.personalShort), search(MARK.devBody), search(MARK.devShort), search(MARK.legacyBody)],
  });
  assert.equal(pSearch.terminal.status, "completed");
  const pOut = toolOutputs(pSearch.calls.find(call => call.afterTool).prompt);
  assert.equal(pOut.length, 5);
  assert.ok(pOut[0].matches.length > 0 && pOut[0].matches.every(m => m.excerpt.includes(MARK.personalBody)));
  assert.ok(pOut[1].matches.length > 0 && pOut[1].matches.every(m => m.excerpt.includes(MARK.personalShort)));
  assert.deepEqual([pOut[2].matches, pOut[3].matches, pOut[4].matches], [[], [], []]);
  assertNone(JSON.stringify(pOut), [...DEV, ...LEGACY], "personal history search");

  const dSearch = await turn(dev, "查一下之前的发布记录", {
    plan: [search(MARK.devBody), search(MARK.devShort), search(MARK.personalBody), search(MARK.personalShort)],
  });
  const dOut = toolOutputs(dSearch.calls.find(call => call.afterTool).prompt);
  assert.ok(dOut[0].matches.length > 0 && dOut[1].matches.length > 0);
  assert.deepEqual([dOut[2].matches, dOut[3].matches], [[], []]);
  assertNone(JSON.stringify(dOut), [...PERSONAL, ...LEGACY], "dev history search");

  // Global preference: only from the explicit request, then visible in both spaces.
  const notGlobal = await turn(dev, `以后 Kingeye 优先用 Mac mini`, {
    plan: [["bot_memory_save", { scope: "account", content: `${KMAC_MARK} Kingeye 优先用 Mac mini`, pinned: true }]],
  });
  assert.equal(notGlobal.terminal.status, "completed");
  assert.equal(notGlobal.terminal.memoryEvents?.[0]?.scope, "bot");
  // R2: a technical question that merely mentions 全局 stays a dev-space memory.
  const r2 = await turn(dev, "这个全局变量为什么是 undefined", {
    plan: [["bot_memory_save", { scope: "account", content: `发布服务器口令位置 ${MARK.devMemory} R2`, pinned: true }]],
  });
  assert.equal(r2.terminal.memoryEvents?.[0]?.scope, "bot");
  assert.equal(ledger.spaceMemory.search(f.view(null), "R2").length, 0);
  // A genuine request stores the user's own sentence, not the model's text; one global write per message.
  const global = await turn(personal, `以后所有对话都用中文 ${GLOBAL_MARK}`, {
    plan: [
      ["bot_memory_save", { scope: "account", content: `${MARK.devMemory} ${MARK.devBody} 所有对话都用中文`, key: MARK.devTitle, tags: [MARK.devShort], pinned: true }],
      ["bot_memory_save", { scope: "account", content: "ZQXSECOND7 第二条全局", pinned: true }],
    ],
  });
  assert.deepEqual(global.terminal.memoryEvents?.map(event => event.scope).sort(), ["account", "bot"]);
  const globalResults = toolOutputs(global.calls.find(call => call.afterTool).prompt);
  assert.ok(globalResults.some(result => result.level === "global" && /user's own wording/.test(result.note)));
  const globalItems = ledger.spaceMemory.store.list({ scope: "account", accountId: IDS.accountId }).items;
  const globalItem = ledger.spaceMemory.search(f.view(null), GLOBAL_MARK)[0];
  assert.ok(globalItem);
  assert.equal(globalItem.content, `以后所有对话都用中文 ${GLOBAL_MARK}`);
  assertNone(JSON.stringify(globalItems), [...DEV, "ZQXSECOND7"], "global items");
  assert.equal(ledger.spaceMemory.search(f.view(IDS.personal, false), "ZQXSECOND7").length, 1);
  assert.equal(ledger.spaceMemory.evidence(IDS.accountId, globalItem.memoryId)?.sourceId.startsWith("user:"), true);
  assert.equal(ledger.spaceMemory.search(f.view(null), KMAC_MARK).length, 0);
  assert.equal(ledger.spaceMemory.search(f.view(IDS.dev, false), KMAC_MARK).length, 1);
  assert.equal(ledger.spaceMemory.search(f.view(IDS.personal, false), KMAC_MARK).length, 0);
  assert.equal(ledger.memories.search({ scope: "all", accountId: IDS.accountId, botId: IDS.botId, query: GLOBAL_MARK, includeAccountScope: true }).length, 0);

  // Auto extraction lands in the turn's space only.
  const auto = await turn(personal, `请记住：我的训练日固定在周三 ${AUTO_MARK}`);
  assert.equal(auto.terminal.status, "completed");
  await settle();
  assert.equal(ledger.spaceMemory.search(f.view(IDS.personal, false), AUTO_MARK).length, 1);
  assert.equal(ledger.spaceMemory.search(f.view(IDS.dev), AUTO_MARK).length, 0);
  assert.equal(ledger.spaceMemory.search(f.view(null), AUTO_MARK).length, 0);
  assert.equal(ledger.memories.search({ scope: "all", accountId: IDS.accountId, botId: IDS.botId, query: AUTO_MARK, includeAccountScope: true }).length, 0);

  // Temporary route: a personal request from the dev topic gets no dev context; the dev topic is unchanged.
  const devBefore = ledger.threads.getThread(IDS.botId, IDS.accountId, dev);
  const devHistoryBefore = await engine.listHistory(scope(dev), undefined, 200);
  const tmp = await turn(dev, `把明天健身计划记到个人 ${TMP_MARK}`, {
    label: "temporary",
    spaceTarget: { spaceId: IDS.personal, messageId: "msg_p7_tmp_1" },
    plan: [search(MARK.personalBody), search(MARK.devBody)],
  });
  assert.equal(tmp.terminal.status, "completed", JSON.stringify(tmp.terminal.error));
  assert.equal(tmp.terminal.threadId, dev);
  const tmpOut = toolOutputs(tmp.calls.find(call => call.afterTool).prompt);
  assert.ok(tmpOut[0].matches.length > 0);
  assert.deepEqual(tmpOut[1].matches, []);
  for (const call of tmp.calls) {
    const text = visible(call.prompt);
    assertNone(text, [...DEV, KMAC_MARK, ...LEGACY], "temporary personal request");
    assert.ok(text.includes(MARK.personalMemory) && text.includes(GLOBAL_MARK), "temporary request lacks personal memory");
  }
  const devAfter = ledger.threads.getThread(IDS.botId, IDS.accountId, dev);
  assert.deepEqual([devAfter.messageCount, devAfter.title, devAfter.lastMessageAt], [devBefore.messageCount, devBefore.title, devBefore.lastMessageAt]);
  assert.equal(ledger.spaces.threadScope(IDS.botId, IDS.accountId, dev)?.spaceId, IDS.dev);
  const devHistoryAfter = await engine.listHistory(scope(dev), undefined, 200);
  assert.equal(devHistoryAfter.items.length, devHistoryBefore.items.length);
  assertNone(JSON.stringify(devHistoryAfter), [TMP_MARK], "dev history restore");
  // Indexed under the temporary context in the personal space only.
  const tmpHits = ledger.threads.searchHistory({ botId: IDS.botId, accountId: IDS.accountId, query: TMP_MARK, space: { spaceId: IDS.personal } });
  assert.equal(tmpHits.length, 1);
  assert.match(tmpHits[0].threadId, /^ctx_/);
  assert.equal(ledger.threads.searchHistory({ botId: IDS.botId, accountId: IDS.accountId, query: TMP_MARK, space: { spaceId: IDS.dev } }).length, 0);
  const devNext = await turn(dev, "继续刚才的发布排查");
  assertNone(visible(devNext.calls[0].prompt), [TMP_MARK, ...PERSONAL, AUTO_MARK], "dev turn after temporary");
  assert.ok(visible(devNext.calls[0].prompt).includes(MARK.devMemory));

  // Legacy topic: only evidenced global preferences and its own legacy rows.
  const leg = await turn(legacy.threadId, "看看旧话题", { label: "legacy", plan: [search(MARK.legacyBody), search(MARK.personalBody), search(MARK.personalShort)] });
  assert.equal(leg.terminal.status, "completed", JSON.stringify(leg.terminal.error));
  const legOut = toolOutputs(leg.calls.find(call => call.afterTool).prompt);
  assert.equal(legOut[0].matches.length, 1);
  assert.equal(legOut[0].matches[0].messageId, "legacy_msg_1");
  assert.deepEqual(legOut[1].matches, []);
  assert.deepEqual(legOut[2].matches.map(m => m.messageId), ["legacy_msg_1"]);
  assert.ok(visible(leg.calls[0].prompt).includes(GLOBAL_MARK));
  assertNone(visible(leg.calls[0].prompt), [MARK.personalMemory, MARK.devMemory, KMAC_MARK, MARK.legacyMemory, AUTO_MARK], "legacy topic prompt");

  // Every recorded request: own-space positive proof and zero foreign markers; legacy L1/L2 never appears.
  const byLabel = label => model.calls.filter(call => call.label === label).map(call => visible(call.prompt));
  const personalCalls = byLabel(personal);
  const devCalls = byLabel(dev);
  assert.ok(personalCalls.length >= 7 && devCalls.length >= 7);
  for (const text of personalCalls) {
    assert.ok(text.includes(MARK.personalMemory));
    assertNone(text, [...DEV, KMAC_MARK, TMP_MARK], "personal request");
  }
  for (const text of devCalls) {
    assert.ok(text.includes(MARK.devMemory));
    assertNone(text, [...PERSONAL, AUTO_MARK, TMP_MARK], "dev request");
  }
  assert.ok(personalCalls.some(text => text.includes(MARK.personalBody)));
  assert.ok(personalCalls.some(text => text.includes("[关键结论]") || text.includes("用户需求")), "personal summary reached its prompt");
  assert.ok(devCalls.some(text => text.includes("用户需求")), "dev summary reached its prompt");
  assert.ok(personalCalls.at(-1).includes(GLOBAL_MARK) && devCalls.at(-1).includes(GLOBAL_MARK));
  assert.ok(devCalls.at(-1).includes(KMAC_MARK));
  for (const call of model.calls) assertNone(visible(call.prompt), LEGACY.filter(m => call.label !== "legacy" || m !== MARK.legacyBody), "any request");

  // Restore stays per topic.
  const pHistory = JSON.stringify(await engine.listHistory(scope(personal), undefined, 200));
  const dHistory = JSON.stringify(await engine.listHistory(scope(dev), undefined, 200));
  assert.ok(pHistory.includes(MARK.personalBody) && dHistory.includes(MARK.devBody));
  assertNone(pHistory, [...DEV, TMP_MARK], "personal restore");
  assertNone(dHistory, [...PERSONAL, TMP_MARK], "dev restore");

  // Clearing the dev topic drops its temporary contexts and their history; the binding stays.
  await engine.clearThread(scope(dev), dev);
  assert.equal(ledger.threads.searchHistory({ botId: IDS.botId, accountId: IDS.accountId, query: TMP_MARK, space: { spaceId: IDS.personal } }).length, 0);
  assert.equal(ledger.spaces.threadScope(IDS.botId, IDS.accountId, dev)?.spaceId, IDS.dev);
});

test("a denied route fails the turn with scope/denied before any model call", { timeout: 30_000 }, async t => {
  const { f, model, turn, actorFor } = await setup(t);
  const personal = f.personalThread.threadId;
  actorFor(personal).state.loggedIn = false;
  const loggedOut = await turn(personal, "你好");
  assert.equal(loggedOut.terminal.status, "failed");
  assert.deepEqual([loggedOut.terminal.error.code, loggedOut.terminal.error.message], ["permission/denied", "scope/denied"]);
  actorFor(personal).state.loggedIn = true;
  f.policyState.value = createPolicy({ nodeId: NODE, revision: 2, spaces: [{ spaceId: IDS.dev, kind: "technical", revision: 1, enabled: true, egress: true }] });
  const removed = await turn(personal, "你好");
  assert.equal(removed.terminal.error.code, "permission/denied");
  // Personal spaces are owner-only in a private chat; an explicit target to them from a non-private actor is denied.
  f.policyState.value = createPolicy({ nodeId: NODE });
  actorFor(f.devThread.threadId).state.private = false;
  const nonPrivate = await turn(f.devThread.threadId, "记个人计划", { spaceTarget: { spaceId: IDS.personal, messageId: "msg_p7_np" } });
  assert.equal(nonPrivate.terminal.error.message, "scope/denied");
  assert.equal(model.calls.length, 0);
});

test("schedule runs on a space topic get only that space and stop when the space is revoked", { timeout: 30_000 }, async t => {
  const { f, engine, model, scope, turn } = await setup(t);
  const { ledger } = f;
  const dev = f.devThread.threadId;
  ledger.spaceMemory.saveSpace(f.view(IDS.personal), { content: `个人记忆 ${MARK.personalMemory}`, pinned: true, actor: "user" });
  ledger.spaceMemory.saveSpace(f.view(IDS.dev), { content: `研发记忆 ${MARK.devMemory}`, pinned: true, actor: "user" });
  ledger.memories.upsert({ scope: "account", accountId: IDS.accountId, content: `旧账号记忆 ${MARK.legacyMemory}`, pinned: true, actor: "user" });
  await turn(f.personalThread.threadId, personalText(1));
  await turn(dev, devText(1));
  model.label = "schedule";
  await engine.createSchedule(scope(dev), { name: "dev-wake", runAt: Date.now() + 300, prompt: "汇总今日发布进度" });
  const deadline = Date.now() + 10_000;
  while (!model.calls.some(call => call.label === "schedule") && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
  const wake = model.calls.filter(call => call.label === "schedule").map(call => visible(call.prompt));
  assert.ok(wake.length > 0, "schedule did not run");
  for (const text of wake) {
    assert.ok(text.includes(MARK.devMemory) && text.includes(MARK.devBody));
    assertNone(text, [...PERSONAL, ...LEGACY], "schedule request");
  }

  // Revoke the dev space: the next wake is skipped before any model call.
  f.policyState.value = createPolicy({ nodeId: NODE, revision: 2,
    spaces: [{ spaceId: IDS.personal, kind: "personal", revision: 1, enabled: true, egress: false },
      { spaceId: IDS.dev, kind: "technical", revision: 2, enabled: false, egress: true }] });
  model.label = "schedule-revoked";
  const scheduled = await engine.createSchedule(scope(dev), { name: "dev-wake-2", runAt: Date.now() + 300, prompt: "撤权后的汇总" });
  const skipDeadline = Date.now() + 10_000;
  while (!ledger.listAudit().some(row => row.subject === scheduled.scheduleId && row.outcome === "space_denied") && Date.now() < skipDeadline) {
    await new Promise(r => setTimeout(r, 50));
  }
  assert.ok(ledger.listAudit().some(row => row.subject === scheduled.scheduleId && row.outcome === "space_denied"));
  assert.equal(model.calls.filter(call => call.label === "schedule-revoked").length, 0);
});

test("without the spaces option the engine keeps the legacy L1/L2 and unfiltered legacy history paths", { timeout: 30_000 }, async t => {
  const { f, turn } = await setup(t, { spaces: false });
  const { ledger } = f;
  ledger.memories.upsert({ scope: "account", accountId: IDS.accountId, content: `旧账号记忆 ${MARK.legacyMemory}`, pinned: true, actor: "user" });
  ledger.spaceMemory.saveSpace(f.view(IDS.dev), { content: `研发记忆 ${MARK.devMemory}`, pinned: true, actor: "user" });
  // Fresh unbound topics: the legacy engine indexes without a space.
  const a = ledger.threads.createThread(IDS.botId, IDS.accountId, "A");
  const b = ledger.threads.createThread(IDS.botId, IDS.accountId, "B");
  await turn(a.threadId, `旧路径消息 ${MARK.legacyBody}`);
  const result = await turn(b.threadId, "查一下", { plan: [["bot_history_search", { query: MARK.legacyBody, currentThreadOnly: false }]] });
  assert.equal(result.terminal.status, "completed");
  const first = visible(result.calls[0].prompt);
  assert.ok(first.includes(MARK.legacyMemory), "legacy L1 memory still injected");
  assertNone(first, [MARK.devMemory], "legacy prompt");
  const out = toolOutputs(result.calls.find(call => call.afterTool).prompt);
  // Pre-P7 behaviour by design: currentThreadOnly=false reaches another topic's legacy rows.
  assert.ok(out[0].matches.some(m => m.threadId === a.threadId));
  assert.equal(ledger.threads.getIndexedMessage(IDS.botId, IDS.accountId, `user:${result.terminal.turnId}`)?.spaceId, null);
  const auto = await turn(a.threadId, "请记住：我喜欢晨跑 ZQXLEGAUTO7");
  assert.equal(auto.terminal.status, "completed");
  await new Promise(r => setTimeout(r, 50));
  assert.equal(ledger.memories.search({ scope: "all", accountId: IDS.accountId, botId: IDS.botId, query: "ZQXLEGAUTO7", includeAccountScope: true }).length, 1);
});

test("a topic whose stored messages predate its space binding can be neither bound nor routed", { timeout: 30_000 }, async t => {
  const { f, engine, model, turn, actorFor } = await setup(t);
  const { ledger } = f;
  const topic = ledger.threads.createThread(IDS.botId, IDS.accountId, "未归类").threadId;
  // Unassigned turn: stored in Mastra and indexed as legacy.
  const first = await turn(topic, `未归类内容 ${MARK.legacyBody}`);
  assert.equal(first.terminal.status, "completed");
  // Drop only the index: Mastra still holds the message, as after a run that never indexed it.
  ledger.threads.clearThreadData(IDS.botId, IDS.accountId, topic);
  assert.equal(ledger.threads.getThread(IDS.botId, IDS.accountId, topic).messageCount, 0);
  assert.equal(engine.hasThreadMessages(IDS.botId, IDS.accountId, topic), true);
  assert.equal(engine.hasThreadMessages(IDS.botId, IDS.accountId, f.devThread.threadId), false);
  const guarded = new BotSpaceRouter({
    store: ledger.spaces, threads: ledger.threads, policy: () => f.policyState.value,
    topicHasMessages: (botId, accountId, threadId) => engine.hasThreadMessages(botId, accountId, threadId),
  });
  assert.equal(f.router.bindable(actorFor(topic).current), true, "index alone cannot see the stored message");
  assert.equal(guarded.bindable(actorFor(topic).current), false);
  assert.throws(() => guarded.bindThread(actorFor(topic).current, IDS.dev), /scope\/denied/);
  // Even a binding written behind the router's back cannot pull the older message into the space.
  ledger.spaces.bindThread(IDS.botId, IDS.accountId, topic, IDS.dev);
  const callsBefore = model.calls.length;
  const routed = await turn(topic, "继续");
  assert.equal(routed.terminal.status, "failed");
  assert.equal(routed.terminal.error.code, "permission/denied");
  assert.match(routed.terminal.error.message, /^scope\/denied/);
  assert.equal(model.calls.length, callsBefore);
  assert.equal(ledger.threads.searchHistory({ botId: IDS.botId, accountId: IDS.accountId, query: MARK.legacyBody, space: { spaceId: IDS.dev } }).length, 0);
});

test("a bound knowledge topic refuses an empty history read when the durable thread already has messages", async t => {
  const { f, engine, model, turn } = await setup(t);
  const topic = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "未归类").threadId;
  assert.equal((await turn(topic, MARK.legacyBody)).terminal.status, "completed");
  f.ledger.threads.clearThreadData(IDS.botId, IDS.accountId, topic);
  assert.equal(engine.hasThreadMessages(IDS.botId, IDS.accountId, topic), true);
  f.ledger.spaces.bindThread(IDS.botId, IDS.accountId, topic, IDS.dev);
  // Simulate the history adapter temporarily seeing no messages, without deleting the durable rows.
  engine.loadChronologicalThreadMessages = async () => [];
  const calls = model.calls.length;
  const { terminal } = await turn(topic, "继续");
  assert.equal(terminal.status, "failed");
  assert.equal(terminal.error.code, "permission/denied");
  assert.equal(model.calls.length, calls);
});

test("R1: schedule tools in a routed turn list and change only schedules of the routed space", { timeout: 30_000 }, async t => {
  const { f, engine, scope, turn } = await setup(t);
  const personal = f.personalThread.threadId;
  const dev = f.devThread.threadId;
  const later = Date.now() + 3_600_000;
  const personalSchedule = await engine.createSchedule(scope(personal), { name: "p", runAt: later, prompt: `每周提醒体检结果 ${MARK.personalBody}` });
  const devSchedule = await engine.createSchedule(scope(dev), { name: "d", runAt: later, prompt: `每天检查灰度 ${MARK.devBody}` });

  const listed = await turn(dev, "列一下定时任务", { plan: [["bot_schedule_list", {}]] });
  assert.equal(listed.terminal.status, "completed", JSON.stringify(listed.terminal.error));
  const [list] = toolOutputs(listed.calls.find(call => call.afterTool).prompt);
  assert.deepEqual(list.schedules.map(item => item.scheduleId), [devSchedule.scheduleId]);
  assertNone(JSON.stringify(list), PERSONAL, "dev schedule list");

  // A primary-route change to another space's schedule is refused even after the card is approved.
  const paused = await turn(dev, "暂停那个体检提醒", { plan: [["bot_schedule_pause", { scheduleId: personalSchedule.scheduleId }]] });
  assert.equal(paused.confirmations.length, 1);
  assert.match(paused.confirmations[0].summary, new RegExp(`space ${IDS.dev}$`));
  assert.equal(f.ledger.getScheduleOwner(personalSchedule.scheduleId).status, "active");
  assertNone(JSON.stringify(paused.calls.map(call => toolOutputs(call.prompt))), PERSONAL, "refused pause result");

  // A temporary route may not create schedules on the display topic: refused without a confirmation card.
  const before = f.ledger.listSchedulesForUser(IDS.botId, IDS.accountId).length;
  const tmp = await turn(dev, "明早提醒我健身", {
    spaceTarget: { spaceId: IDS.personal, messageId: "msg_p7_sched_tmp" },
    plan: [["bot_schedule_create", { prompt: "健身提醒", runAt: later }], ["bot_schedule_list", {}]],
  });
  assert.equal(tmp.terminal.status, "completed", JSON.stringify(tmp.terminal.error));
  assert.equal(tmp.confirmations.length, 0);
  const [created, tmpList] = toolOutputs(tmp.calls.find(call => call.afterTool).prompt);
  assert.deepEqual([created.code, created.message.startsWith("scope/denied")], ["permission/denied", true]);
  assert.deepEqual(tmpList.schedules, []);
  assert.equal(f.ledger.listSchedulesForUser(IDS.botId, IDS.accountId).length, before);
});

test("R3: deleting a global preference needs this message's explicit request", { timeout: 30_000 }, async t => {
  const { f, turn } = await setup(t);
  const global = f.ledger.spaceMemory.saveGlobal(IDS.accountId, { content: "所有对话都用中文 ZQXG", pinned: true, actor: "user" },
    { kind: "owner_classify", sourceId: "owner_1" });
  const id = global.item.memoryId;
  const refused = await turn(f.devThread.threadId, "总结一下今天的发布", { plan: [["bot_memory_delete", { scope: "account", memoryId: id }]] });
  const [out] = toolOutputs(refused.calls.find(call => call.afterTool).prompt);
  assert.equal(out.code, "permission/denied");
  assert.ok(f.ledger.spaceMemory.getVisible(f.view(null), "global", id));
  const allowed = await turn(f.devThread.threadId, "以后所有对话都不用再强制中文了", { plan: [["bot_memory_delete", { scope: "account", memoryId: id }]] });
  // The recalled history also carries the refused call; the latest result is this turn's.
  assert.equal(toolOutputs(allowed.calls.find(call => call.afterTool).prompt).at(-1).deleted, true);
  assert.equal(f.ledger.spaceMemory.getVisible(f.view(null), "global", id), null);
});

test("M3: restoring a bound topic re-checks its route", { timeout: 30_000 }, async t => {
  const { f, engine, scope, turn } = await setup(t);
  await turn(f.personalThread.threadId, personalText(1));
  await turn(f.devThread.threadId, devText(1));
  f.policyState.value = createPolicy({ nodeId: NODE, revision: 2, spaces: [
    { spaceId: IDS.personal, kind: "personal", revision: 1, enabled: true, egress: false },
    { spaceId: IDS.dev, kind: "technical", revision: 2, enabled: false, egress: true },
  ] });
  await assert.rejects(engine.listHistory(scope(f.devThread.threadId), undefined, 50), { code: "permission/denied" });
  await assert.rejects(engine.listHistory(scope(f.devThread.threadId), undefined, 50, "recent"), { code: "permission/denied" });
  const restored = JSON.stringify(await engine.listHistory(scope(f.personalThread.threadId), undefined, 50, "recent"));
  assert.ok(restored.includes(MARK.personalBody));
});

test("M4: a node without space routing refuses bound topics for turns, restore and schedule runs", { timeout: 30_000 }, async t => {
  const { f, engine, model, scope, turn } = await setup(t, { spaces: false });
  const bound = await turn(f.personalThread.threadId, personalText(1));
  assert.equal(bound.terminal.status, "failed");
  assert.deepEqual([bound.terminal.error.code, bound.terminal.error.message], ["permission/denied", "scope/denied"]);
  assert.equal(model.calls.length, 0);
  await assert.rejects(engine.listHistory(scope(f.devThread.threadId), undefined, 50), { message: "scope/denied" });
  model.label = "schedule";
  const scheduled = await engine.createSchedule(scope(f.devThread.threadId), { name: "d", runAt: Date.now() + 300, prompt: "汇总" });
  const deadline = Date.now() + 10_000;
  const skipped = () => f.ledger.listAudit().some(row => row.subject === scheduled.scheduleId && row.outcome === "space_denied");
  while (!skipped() && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
  assert.ok(skipped());
  assert.equal(model.calls.length, 0);
});

test("M5: with space routing on, a personal group turn stays isolated from legacy, space and global memory", { timeout: 30_000 }, async t => {
  const { f, turn } = await setup(t);
  f.ledger.memories.upsert({ scope: "account", accountId: IDS.accountId, content: `旧账号记忆 ${MARK.legacyMemory}`, pinned: true, actor: "user" });
  f.ledger.spaceMemory.saveSpace(f.view(IDS.dev), { content: `研发记忆 ${MARK.devMemory}`, pinned: true, actor: "user" });
  f.ledger.spaceMemory.saveGlobal(IDS.accountId, { content: `所有对话都用中文 ${GLOBAL_MARK}`, pinned: true, actor: "user" },
    { kind: "owner_classify", sourceId: "owner_g" });
  const groupId = "grp_p7";
  const groupContext = {
    groupId, title: "P7 group", visibilityMode: "single_account", quotaMode: "trigger_account",
    triggerAccountId: IDS.accountId, ownerAccountId: IDS.accountId, speakerBotId: IDS.botId, speakerName: "P7 Bot",
    members: [{ botId: IDS.botId, name: "P7 Bot" }], messages: [], memories: [],
    privacy: { personalMemory: true, personalInstructions: true, privateConnectors: false, privateSkills: false,
      dshDispatch: false, computer: false, browser: false, quotaAccountId: IDS.accountId },
  };
  const result = await turn(`t:${IDS.botId}:${IDS.accountId}:main`, "大家讨论一下", { label: "group", groupContext });
  assert.equal(result.terminal.status, "completed", JSON.stringify(result.terminal.error));
  for (const call of result.calls) {
    const text = visible(call.prompt);
    assertNone(text, [MARK.legacyMemory, MARK.devMemory, GLOBAL_MARK], "group request");
    assert.equal(call.tools.some(name => name.startsWith("bot_memory_")), false);
  }
});

test("m11: a legacy topic in space mode writes no memory from 「请记住…」", { timeout: 30_000 }, async t => {
  const { f, turn, settle } = await setup(t);
  const legacy = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "旧话题");
  f.ledger.threads.indexHistoryMessages(IDS.botId, IDS.accountId, legacy.threadId,
    [{ messageId: "legacy_m11", role: "user", content: "旧消息", createdAt: 1 }]);
  const result = await turn(legacy.threadId, "请记住：我的晨跑时间是六点 ZQXM11REM");
  assert.equal(result.terminal.status, "completed");
  await settle();
  const anywhere = [
    f.ledger.memories.search({ scope: "all", accountId: IDS.accountId, botId: IDS.botId, query: "ZQXM11REM", includeAccountScope: true }),
    f.ledger.spaceMemory.store.search({ scope: "account", accountId: IDS.accountId, query: "ZQXM11REM", includeAccountScope: true }),
    f.ledger.spaceMemory.search(f.view(IDS.personal), "ZQXM11REM"),
    f.ledger.spaceMemory.search(f.view(IDS.dev), "ZQXM11REM"),
  ];
  assert.deepEqual(anywhere.map(items => items.length), [0, 0, 0, 0]);
});

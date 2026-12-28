// P7 races: background memory extraction and tool callbacks against revoke, logout, topic and account
// switches and policy revision changes. Old callbacks write nothing; a later re-grant does not revive them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeEngineFixture } from "./engine-fixture-cleanup.mjs";
import { DEFAULT_BOT_ACCOUNT_QUOTAS } from "@dsh-mobile/protocol";
import { MastraEngine, validateBotRuntimeConfig } from "../lib/index.js";
import { IDS, MARK, createActor, createPolicy, createTwoSpaceFixture } from "./p7-fixture.mjs";

const NODE = "bn_0123456789abcdef0123456789abcdef";
const MODEL = "mock/p7-race";
const usage = { inputTokens: 5, outputTokens: 5, totalTokens: 10 };

function scriptedModel() {
  const model = {
    calls: [],
    plan: [],
    /** Runs before a planned tool call is emitted, i.e. between prompt preparation and the tool callback. */
    beforeToolCall: null,
    specificationVersion: "v2", provider: "p7-race", modelId: MODEL, supportedUrls: {},
    async doGenerate() {
      return { content: [{ type: "text", text: "ok" }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      const afterTool = options.prompt.at(-1)?.role === "tool";
      model.calls.push({ prompt: options.prompt, afterTool });
      const planned = afterTool ? [] : model.plan.splice(0);
      if (planned.length) model.beforeToolCall?.();
      const chunks = planned.length
        ? planned.map(([toolName, args], index) => ({
          type: "tool-call", toolCallId: `call_${model.calls.length}_${index}`, toolName, input: JSON.stringify(args), providerExecuted: false,
        }))
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: "好的。" }, { type: "text-end", id: "r" }];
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

async function setup(t, { sharedSession = false } = {}) {
  const f = createTwoSpaceFixture();
  f.policyState.value = createPolicy({ nodeId: NODE });
  const config = validateBotRuntimeConfig({
    nodeId: NODE, platformId: IDS.platformId, platformOrigin: "https://platform.example.com", dataDir: f.dir,
    systemPrompt: "P7 race node", models: [{ id: MODEL }], memory: { autoExtract: true },
  });
  const { ledger } = f;
  const now = Date.now();
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId: IDS.platformId, nodeId: NODE, botId: IDS.botId, ownerAccountId: IDS.accountId,
    operationId: "op_p7_race", revision: 1, issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "P7 Bot", avatar: null },
  }, "op_p7_race");
  ledger.finishPersonalOperation({
    operationId: "op_p7_race", botId: IDS.botId, revision: 1, status: "applied", error: null,
    descriptor: { botId: IDS.botId, displayName: "P7 Bot", description: "", avatar: null, status: "enabled",
      definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] },
  });
  ledger.setGrantStatus(IDS.botId, IDS.accountId, "enabled", 1);
  ledger.setPersonalSettingsProfile(IDS.botId, IDS.accountId, {
    expectedRevision: ledger.getPersonalSettingsProfile(IDS.botId, IDS.accountId).revision,
    memoryEnabled: true, inheritAccountMemory: true,
  });
  // Per-turn actors bound to their own topic, or one session actor whose thread follows the App.
  const session = createActor(f.personalThread.threadId, { nodeId: NODE });
  const actors = new Map();
  const actorFor = threadId => {
    if (sharedSession) return session;
    if (!actors.has(threadId)) actors.set(threadId, createActor(threadId, { nodeId: NODE }));
    return actors.get(threadId);
  };
  const model = scriptedModel();
  const engine = new MastraEngine({
    config, ledger, modelResolver: () => model,
    spaces: { router: f.router, actor: (_scope, threadId) => actorFor(threadId).current },
  });
  t.after(() => closeEngineFixture(engine, ledger, f.dir));
  await engine.start();
  const scope = threadId => ({
    nodeId: NODE, botId: IDS.botId, accountId: IDS.accountId, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: [MODEL], defaultModel: MODEL, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, capabilityPacks: ["core"],
    permissions: { search: false, browser: false, schedules: false, connectors: false },
  });
  let seq = 0;
  /** Runs one turn; `onTerminal` runs synchronously on the terminal event, before the background extraction. */
  async function turn(threadId, text, { plan = [], onTerminal } = {}) {
    model.plan = plan;
    const turnId = `turn_race_${++seq}`;
    let terminal;
    for await (const event of engine.sendTurnStream({
      scope: scope(threadId), threadId, turnId, requestId: `req_${turnId}`, text, signal: new AbortController().signal,
    })) {
      if (event.type === "terminal") {
        terminal = event;
        onTerminal?.();
      }
    }
    return terminal;
  }
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 30));
  };
  /** Every place an extracted marker could land: both spaces, global preferences and legacy L1/L2. */
  const where = marker => ({
    personal: f.ledger.spaceMemory.search(f.view(IDS.personal, false), marker).length,
    dev: f.ledger.spaceMemory.search(f.view(IDS.dev, false), marker).length,
    global: f.ledger.spaceMemory.store.search({ scope: "account", accountId: IDS.accountId, query: marker, includeAccountScope: true }).length,
    legacy: f.ledger.memories.search({ scope: "all", accountId: IDS.accountId, botId: IDS.botId, query: marker, includeAccountScope: true }).length,
  });
  const nothing = { personal: 0, dev: 0, global: 0, legacy: 0 };
  return { f, engine, model, turn, settle, where, nothing, session, actorFor };
}

const remember = marker => `请记住：我的训练日固定在周三 ${marker}`;
const policyWith = (revision, personal, dev) => createPolicy({
  nodeId: NODE, revision,
  spaces: [
    { spaceId: IDS.personal, kind: "personal", revision: personal.revision, enabled: personal.enabled, egress: false },
    { spaceId: IDS.dev, kind: "technical", revision: dev?.revision ?? 1, enabled: dev?.enabled ?? true, egress: true },
  ],
});

test("an un-raced extraction lands in the turn's space only (positive control)", async t => {
  const { f, turn, settle, where } = await setup(t);
  assert.equal((await turn(f.personalThread.threadId, remember("ZQXRACE0")))?.status, "completed");
  await settle();
  assert.deepEqual(where("ZQXRACE0"), { personal: 1, dev: 0, global: 0, legacy: 0 });
});

test("revoke then re-grant before the extraction runs: the old callback writes nothing", async t => {
  const { f, turn, settle, where, nothing } = await setup(t);
  const personal = f.personalThread.threadId;
  await turn(personal, remember("ZQXRACE1"), {
    onTerminal: () => {
      f.policyState.value = policyWith(2, { revision: 2, enabled: false });
      f.policyState.value = policyWith(3, { revision: 3, enabled: true });
    },
  });
  await settle();
  assert.deepEqual(where("ZQXRACE1"), nothing);
  // A fresh turn under the new grant works, proving only the old callback was refused.
  await turn(personal, remember("ZQXFRESH1"));
  await settle();
  assert.equal(where("ZQXFRESH1").personal, 1);
  assert.deepEqual(where("ZQXRACE1"), nothing);
});

test("a policy revision or space revision change between prepare and write blocks the write", async t => {
  const { f, turn, settle, where, nothing } = await setup(t);
  const personal = f.personalThread.threadId;
  await turn(personal, remember("ZQXRACE2"), { onTerminal: () => { f.policyState.value = policyWith(2, { revision: 1, enabled: true }); } });
  await settle();
  assert.deepEqual(where("ZQXRACE2"), nothing);
  await turn(personal, remember("ZQXRACE3"), { onTerminal: () => { f.policyState.value = policyWith(2, { revision: 2, enabled: true }); } });
  await settle();
  assert.deepEqual(where("ZQXRACE3"), nothing);
});

test("logout, re-login with a new session and account switch all refuse the old callback", async t => {
  const { f, turn, settle, where, nothing, actorFor } = await setup(t);
  const personal = f.personalThread.threadId;
  const actor = actorFor(personal);
  await turn(personal, remember("ZQXRACE4"), {
    onTerminal: () => {
      actor.state.loggedIn = false;
    },
  });
  await settle();
  assert.deepEqual(where("ZQXRACE4"), nothing);
  actor.state.loggedIn = true;
  await turn(personal, remember("ZQXRACE5"), {
    onTerminal: () => {
      actor.state.loggedIn = false;
      actor.state.sessionId = "session_p7_relogin";
      actor.state.loggedIn = true;
    },
  });
  await settle();
  assert.deepEqual(where("ZQXRACE5"), nothing);
  await turn(personal, remember("ZQXRACE6"), { onTerminal: () => { actor.state.accountId = IDS.otherAccountId; } });
  await settle();
  assert.deepEqual(where("ZQXRACE6"), nothing);
  assert.equal(f.ledger.spaceMemory.store.search({ scope: "all", accountId: IDS.otherAccountId, botId: `${IDS.botId}\u001f${IDS.personal}`, query: "ZQXRACE6", includeAccountScope: true }).length, 0);
});

test("topic switch: a pending extraction never follows the App to the other space", async t => {
  // Per-turn actors: the user starts a dev turn while the personal extraction is pending.
  const perTurn = await setup(t);
  const { f } = perTurn;
  let devTurn;
  await perTurn.turn(f.personalThread.threadId, remember("ZQXRACE7"), {
    onTerminal: () => { devTurn = perTurn.turn(f.devThread.threadId, `${MARK.devBody} 继续发布排查`); },
  });
  assert.equal((await devTurn)?.status, "completed");
  await perTurn.settle();
  assert.deepEqual(perTurn.where("ZQXRACE7"), { personal: 1, dev: 0, global: 0, legacy: 0 });
});

test("topic switch on a shared session actor refuses the old callback instead of retargeting it", async t => {
  const { f, turn, settle, where, nothing, session } = await setup(t, { sharedSession: true });
  await turn(f.personalThread.threadId, remember("ZQXRACE8"), { onTerminal: () => { session.state.threadId = f.devThread.threadId; } });
  await settle();
  assert.deepEqual(where("ZQXRACE8"), nothing);
  session.state.threadId = f.personalThread.threadId;
  await turn(f.personalThread.threadId, remember("ZQXFRESH8"));
  await settle();
  assert.deepEqual(where("ZQXFRESH8"), { personal: 1, dev: 0, global: 0, legacy: 0 });
  assert.deepEqual(where("ZQXRACE8"), nothing);
});

test("tool callbacks re-check the grant: a revoke before the call writes nothing, after the read returns nothing", async t => {
  const { f, model, turn, settle, where, nothing } = await setup(t);
  const { ledger } = f;
  const personal = f.personalThread.threadId;
  ledger.spaceMemory.saveSpace(f.view(IDS.personal), { content: "个人检索目标 ZQXRACEMEM", actor: "user" });

  // Revoke lands after the model prepared the save call but before the tool runs.
  model.beforeToolCall = () => { f.policyState.value = policyWith(2, { revision: 2, enabled: false }); };
  const save = await turn(personal, "以后所有对话都用中文", {
    plan: [["bot_memory_save", { scope: "account", content: "ZQXRACESAVE 所有对话都用中文" }]],
  });
  assert.equal(save.status, "failed");
  assert.equal(save.error.code, "permission/denied");
  await settle();
  assert.deepEqual(where("ZQXRACESAVE"), nothing);

  // Revoke lands inside the read, after the store answered: the result never reaches the model.
  f.policyState.value = policyWith(3, { revision: 3, enabled: true });
  model.beforeToolCall = null;
  const search = ledger.spaceMemory.search.bind(ledger.spaceMemory);
  ledger.spaceMemory.search = (...args) => {
    const items = search(...args);
    f.policyState.value = policyWith(4, { revision: 4, enabled: false });
    return items;
  };
  const start = model.calls.length;
  const read = await turn(personal, "查一下我的记忆", { plan: [["bot_memory_search", { query: "ZQXRACEMEM" }]] });
  assert.equal(read.status, "failed");
  assert.equal(read.error.code, "permission/denied");
  for (const call of model.calls.slice(start)) {
    const tool = call.prompt.filter(message => message.role === "tool");
    assert.equal(JSON.stringify(tool).includes("个人检索目标"), false);
  }
  // Re-granting does not resurrect the earlier save.
  f.policyState.value = policyWith(5, { revision: 5, enabled: true });
  await settle();
  assert.deepEqual(where("ZQXRACESAVE"), nothing);
});

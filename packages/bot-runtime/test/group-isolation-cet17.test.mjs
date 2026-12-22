import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_BOT_ACCOUNT_QUOTAS, botMainThreadId } from "@dsh-mobile/protocol";
import { validateBotRuntimeConfig } from "../lib/config.js";
import { MastraEngine } from "../lib/engine/mastra-engine.js";
import { resolveGroupExecutionPrivacy } from "../lib/engine/group-orchestrator.js";
import { BotLedger } from "../lib/ledger.js";

const nodeId = "bn_0123456789abcdef0123456789abcdef";
const platformId = "plat_cet17";
const modelId = "mock/cet17";
const botId = "bot_cet17";
const ownerAccountId = "acc_owner17";
const peerAccountId = "acc_peer17";
const personalGroupId = "grp_cet17_personal";
const collabGroupId = "grp_cet17_collab";

const MARK = {
  privateL1: "CET17_PRIVATE_L1_MEMORY",
  privateL2: "CET17_PRIVATE_L2_MEMORY",
  privateInstr: "CET17_PRIVATE_INSTRUCTIONS",
  privateHistory: "CET17_PRIVATE_HISTORY_MSG",
  personalGroupMsg: "CET17_PERSONAL_GROUP_MSG",
  personalGroupMem: "CET17_PERSONAL_GROUP_MEM",
  collabGroupMsg: "CET17_COLLAB_GROUP_MSG",
  collabGroupMem: "CET17_COLLAB_GROUP_MEM",
  autoExtractFromGroup: "CET17_GROUP_EXTRACT_PROBE",
};

const baseScope = (accountId, threadId) => ({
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
    search: true,
    browser: false,
    schedules: false,
    connectors: true,
    computer: false,
    dshDispatch: false,
  },
  capabilityPacks: ["core", "search"],
});

function scriptedModel(calls, reply = "ok") {
  return {
    specificationVersion: "v2",
    provider: "cet17",
    modelId,
    supportedUrls: {},
    async doStream({ prompt, tools }) {
      calls.push({ prompt, names: tools?.map(t => t.name) ?? [] });
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "r" });
            controller.enqueue({ type: "text-delta", id: "r", delta: reply });
            controller.enqueue({ type: "text-end", id: "r" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            });
            controller.close();
          },
        }),
      };
    },
  };
}

async function runStream(engine, input) {
  const events = [];
  for await (const event of engine.sendTurnStream(input)) events.push(event);
  return events;
}

async function setup(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "cetus-cet17-"));
  const calls = [];
  const config = validateBotRuntimeConfig({
    nodeId,
    platformId,
    platformOrigin: "https://platform.example.com",
    dataDir,
    systemPrompt: "Public node baseline",
    models: [{ id: modelId }],
    memory: { autoExtract: true },
  });
  const ledger = new BotLedger(join(dataDir, "ledger.sqlite"));
  const model = scriptedModel(calls);
  const now = Date.now();
  ledger.beginPersonalOperation(
    {
      schemaVersion: 1,
      platformId,
      nodeId,
      botId,
      ownerAccountId,
      operationId: "op_cet17",
      revision: 1,
      issuedAt: now,
      expiresAt: now + 60_000,
      change: { type: "upsert", displayName: "CET17 Bot", avatar: null },
    },
    "op_cet17",
  );
  ledger.finishPersonalOperation({
    operationId: "op_cet17",
    botId,
    revision: 1,
    status: "applied",
    error: null,
    descriptor: {
      botId,
      displayName: "CET17 Bot",
      description: "",
      avatar: null,
      status: "enabled",
      definitionRevision: 1,
      allowedModels: [],
      capabilityPacks: ["core", "search"],
    },
  });
  ledger.setGrantStatus(botId, ownerAccountId, "enabled", 1);
  ledger.setPersonalSettingsProfile(botId, ownerAccountId, {
    expectedRevision: ledger.getPersonalSettingsProfile(botId, ownerAccountId).revision,
    instructions: `My secret instruction ${MARK.privateInstr}`,
    personaPreset: "concise",
    memoryEnabled: true,
    inheritAccountMemory: true,
  });
  ledger.memories.upsert({
    scope: "account",
    accountId: ownerAccountId,
    category: "preference",
    content: `Account fact ${MARK.privateL1}`,
    pinned: true,
    source: "explicit",
    actor: "user",
  });
  ledger.memories.upsert({
    scope: "bot",
    accountId: ownerAccountId,
    botId,
    category: "fact",
    content: `Bot fact ${MARK.privateL2}`,
    pinned: true,
    source: "explicit",
    actor: "user",
  });
  const engine = new MastraEngine({ config, ledger, modelResolver: () => model });
  await engine.start();
  t.after(async () => {
    try {
      await engine.stop();
    } finally {
      ledger.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  return { ledger, engine, calls };
}

test("CET-17: personal and collaborative groups default to strict bidirectional context isolation", { timeout: 20_000 }, async t => {
  const { ledger, engine, calls } = await setup(t);
  const ownerThread = botMainThreadId(botId, ownerAccountId);

  // 1. Resolve canonical privacy flags for both group modes.
  const personalPrivacy = resolveGroupExecutionPrivacy(
    { visibilityMode: "single_account", ownerAccountId, quotaMode: "trigger_account" },
    ownerAccountId,
    botId,
  );
  assert.equal(personalPrivacy.personalMemory, false);
  assert.equal(personalPrivacy.personalInstructions, false);
  assert.equal(personalPrivacy.privateConnectors, true);
  assert.equal(personalPrivacy.privateSkills, true);

  const collabPrivacy = resolveGroupExecutionPrivacy(
    { visibilityMode: "multi_account", ownerAccountId, quotaMode: "trigger_account" },
    peerAccountId,
    botId,
  );
  assert.deepEqual(collabPrivacy, {
    quotaAccountId: peerAccountId,
    personalMemory: false,
    personalInstructions: false,
    privateConnectors: false,
    dshDispatch: false,
    computer: false,
    browser: false,
    privateSkills: false,
  });

  // 2. Private chat writes history and sees private L1/L2 + instructions.
  const privateEvents = await runStream(engine, {
    scope: baseScope(ownerAccountId, ownerThread),
    turnId: "cet17_priv_1",
    requestId: "req_cet17_priv_1",
    text: `Private note ${MARK.privateHistory}`,
    signal: new AbortController().signal,
  });
  assert.equal(privateEvents.at(-1).status, "completed");
  const privPrompt = JSON.stringify(calls.at(-1).prompt);
  assert.ok(privPrompt.includes(MARK.privateL1), "private chat should see L1 memory");
  assert.ok(privPrompt.includes(MARK.privateL2), "private chat should see L2 memory");
  assert.ok(privPrompt.includes(MARK.privateInstr), "private chat should see personal instructions");
  assert.ok(calls.at(-1).names.includes("bot_memory_search"));
  assert.ok(calls.at(-1).names.includes("bot_history_search"));

  // 3. Personal group tries to pass personalMemory/personalInstructions=true explicitly -> MUST still be blocked.
  const attemptedBypassPrivacy = {
    personalMemory: true,
    personalInstructions: true,
    privateConnectors: true,
    privateSkills: true,
    dshDispatch: false,
    computer: false,
    browser: false,
    quotaAccountId: ownerAccountId,
  };
  const personalGroupEvents = await runStream(engine, {
    scope: baseScope(ownerAccountId, `group:${personalGroupId}`),
    turnId: "cet17_pg_1",
    requestId: "group/cet17_pg_1",
    text: `请记住：${MARK.autoExtractFromGroup}，讨论 ${MARK.personalGroupMsg}`,
    signal: new AbortController().signal,
    groupContext: {
      groupId: personalGroupId,
      title: "Personal Group",
      visibilityMode: "single_account",
      quotaMode: "trigger_account",
      triggerAccountId: ownerAccountId,
      ownerAccountId,
      speakerBotId: botId,
      speakerName: "CET17 Bot",
      members: [{ botId, name: "CET17 Bot" }],
      messages: [
        {
          groupId: personalGroupId,
          seq: 1,
          messageId: "pg_m1",
          senderKind: "account",
          senderId: ownerAccountId,
          senderName: "Owner",
          text: MARK.personalGroupMsg,
          createdAt: 1,
        },
      ],
      memories: [
        { groupId: personalGroupId, memoryId: "pg_mem1", category: "fact", content: MARK.personalGroupMem },
      ],
      privacy: attemptedBypassPrivacy,
    },
  });
  assert.equal(personalGroupEvents.at(-1).status, "completed");
  const pgCall = calls.at(-1);
  const pgPrompt = JSON.stringify(pgCall.prompt);
  assert.ok(pgPrompt.includes(MARK.personalGroupMsg), "personal group sees its own message");
  assert.ok(pgPrompt.includes(MARK.personalGroupMem), "personal group sees its own group memory");
  for (const leaked of [MARK.privateL1, MARK.privateL2, MARK.privateInstr, MARK.privateHistory]) {
    assert.ok(!pgPrompt.includes(leaked), `private marker ${leaked} must NOT leak into personal group`);
  }
  assert.ok(!pgPrompt.includes("Ultra-concise"), "personal persona preset must NOT leak into personal group");
  assert.ok(
    pgCall.names.every(name => !name.startsWith("bot_memory_") && name !== "bot_history_search"),
    `memory/history tools must NOT mount in personal group: ${pgCall.names.join(",")}`,
  );

  // 4. Collaborative group must stay strictly isolated from both private chat and personal group.
  const collabEvents = await runStream(engine, {
    scope: baseScope(peerAccountId, `group:${collabGroupId}`),
    turnId: "cet17_cg_1",
    requestId: "group/cet17_cg_1",
    text: `Collab topic ${MARK.collabGroupMsg}`,
    signal: new AbortController().signal,
    assertAccess: () => {},
    groupContext: {
      groupId: collabGroupId,
      title: "Collab Group",
      visibilityMode: "multi_account",
      quotaMode: "trigger_account",
      triggerAccountId: peerAccountId,
      ownerAccountId,
      speakerBotId: botId,
      speakerName: "CET17 Bot",
      members: [{ botId, name: "CET17 Bot" }],
      messages: [
        {
          groupId: collabGroupId,
          seq: 1,
          messageId: "cg_m1",
          senderKind: "account",
          senderId: peerAccountId,
          senderName: "Peer",
          text: MARK.collabGroupMsg,
          createdAt: 1,
        },
      ],
      memories: [
        { groupId: collabGroupId, memoryId: "cg_mem1", category: "fact", content: MARK.collabGroupMem },
      ],
      privacy: collabPrivacy,
    },
  });
  assert.equal(collabEvents.at(-1).status, "completed");
  const cgCall = calls.at(-1);
  const cgPrompt = JSON.stringify(cgCall.prompt);
  assert.ok(cgPrompt.includes(MARK.collabGroupMsg));
  assert.ok(cgPrompt.includes(MARK.collabGroupMem));
  for (const leaked of [
    MARK.privateL1,
    MARK.privateL2,
    MARK.privateInstr,
    MARK.privateHistory,
    MARK.personalGroupMsg,
    MARK.personalGroupMem,
  ]) {
    assert.ok(!cgPrompt.includes(leaked), `marker ${leaked} must NOT leak into collab group`);
  }
  assert.deepEqual(cgCall.names, []);

  // 5. Group -> Private chat: wait briefly for any background extraction, then verify ZERO leakage or writeback.
  await new Promise(resolve => setTimeout(resolve, 60));
  for (const probe of [MARK.personalGroupMsg, MARK.personalGroupMem, MARK.collabGroupMsg, MARK.collabGroupMem, MARK.autoExtractFromGroup]) {
    assert.deepEqual(
      ledger.memories.search({ scope: "all", accountId: ownerAccountId, botId, query: probe, includeAccountScope: true }),
      [],
      `group marker ${probe} must NOT be extracted into private L1/L2 memory`,
    );
    assert.deepEqual(
      ledger.threads.searchHistory({ accountId: ownerAccountId, botId, query: probe, currentThreadOnly: false }),
      [],
      `group marker ${probe} must NOT be indexed into private thread history`,
    );
  }

  const privateFollowUp = await runStream(engine, {
    scope: baseScope(ownerAccountId, ownerThread),
    turnId: "cet17_priv_2",
    requestId: "req_cet17_priv_2",
    text: "回顾我们之前的所有对话",
    signal: new AbortController().signal,
  });
  assert.equal(privateFollowUp.at(-1).status, "completed");
  const privPrompt2 = JSON.stringify(calls.at(-1).prompt);
  for (const leaked of [
    MARK.personalGroupMsg,
    MARK.personalGroupMem,
    MARK.collabGroupMsg,
    MARK.collabGroupMem,
    MARK.autoExtractFromGroup,
  ]) {
    assert.ok(!privPrompt2.includes(leaked), `group marker ${leaked} must NOT leak into private chat`);
  }
  assert.ok(privPrompt2.includes(MARK.privateL1));
  assert.ok(privPrompt2.includes(MARK.privateL2));
  assert.ok(privPrompt2.includes(MARK.privateInstr));
});

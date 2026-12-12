import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_CORE,
  BOT_CAP_MEMORY,
  BOT_CAP_MANAGED_SKILLS,
  parseBotManagedSkillListResponse,
  parseBotManagedSkillSetResponse,
  parseBotRpcArgs,
  BOT_CAP_SKILLS,
  BOT_CAP_THREADS,
  BOT_CAP_THREAD_SUGGEST,
  BOT_DEFAULT_LIMITS,
  BOT_ERROR_DEFINITIONS,
  BOT_MEMORY_MAX_CONTENT,
  BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS,
  BOT_PERSONAL_MAX_INSTRUCTIONS,
  BOT_PERSONA_PRESETS,
  BOT_PROTOCOL_VERSION,
  BOT_SKILL_MAX_CONTENT_BYTES,
  botCustomThreadId,
  botMainThreadId,
  checkBotPersonalInstructions,
  checkBotPersonalLegacyInstructions,
  isBotMemoryChangeEvents,
  isBotMemoryItem,
  isBotPersonaPreset,
  isBotSkillDetail,
  isBotThreadSuggestion,
  isOwnedBotThreadId,
  parseBotClientFrame,
  parseBotContextV1,
  parseBotMemoryClearResponse,
  parseBotMemoryDeleteResponse,
  parseBotMemoryListResponse,
  parseBotMemorySearchResponse,
  parseBotMemoryUpsertResponse,
  parseBotPersonalSettings,
  parseBotPersonalSettingsSetArgs,
  parseBotServerFrame,
  parseBotSkillDeleteResponse,
  parseBotSkillGetResponse,
  parseBotSkillListResponse,
  parseBotSkillUpsertResponse,
  parseBotThreadClearResponse,
  parseBotThreadCreateResponse,
  parseBotThreadDeleteResponse,
  parseBotThreadListResponse,
  parseBotThreadUpdateResponse,
} from "../lib/index.js";

const NODE_ID = `bn_${"a".repeat(32)}`;
const BOT_ID = "bot_alpha";
const ACCOUNT_ID = "acc_AAAAAAAAAAAAAAAAAAAAAA";
const REG_ID = "reg_BBBBBBBBBBBBBBBBBBBBBA";
const DEVICE_ID = `d_${"b".repeat(32)}`;
const LEASE_ID = "lease_CCCCCCCCCCCCCCCCCCCCCA";
const BINDING_ID = `bb_${"c".repeat(32)}`;

function baseContext(overrides = {}) {
  return {
    schemaVersion: 1,
    protocolVersion: BOT_PROTOCOL_VERSION,
    nodeId: NODE_ID,
    botId: BOT_ID,
    accountId: ACCOUNT_ID,
    registrationId: REG_ID,
    deviceId: DEVICE_ID,
    leaseId: LEASE_ID,
    bindingId: BINDING_ID,
    threadId: botMainThreadId(BOT_ID, ACCOUNT_ID),
    negotiatedCaps: [BOT_CAP_CORE],
    limits: {
      maxFrameBytes: BOT_DEFAULT_LIMITS.maxFrameBytes,
      maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
      maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
      maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
      confirmationTtlMs: BOT_DEFAULT_LIMITS.confirmationTtlMs,
    },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    policyRevision: 1,
    leaseExpiresAt: 2_000_000_000_000,
    policyExpiresAt: 2_000_000_000_000,
    selectedModel: "openai/gpt-4o",
    modelCatalog: ["openai/gpt-4o"],
    capabilityPacks: ["core"],
    activeTurn: null,
    pendingConfirmations: [],
    ...overrides,
  };
}

describe("bot Phase 1 protocol contracts", () => {
  it("contains zero node:* imports in new portable protocol modules", () => {
    for (const file of ["bot-memory.ts", "bot-threads.ts", "bot-skills.ts"]) {
      const src = fs.readFileSync(
        path.resolve(import.meta.dirname, "..", "src", file),
        "utf8",
      );
      assert.doesNotMatch(src, /from\s+["']node:/);
    }
  });

  it("registers all Phase 1 error codes", () => {
    for (const code of [
      "memory/not-found",
      "memory/locked",
      "memory/limit-exceeded",
      "memory/secret-rejected",
      "thread/not-found",
      "thread/forbidden",
      "thread/has-active-schedules",
      "thread/cannot-delete-main",
      "thread/limit-exceeded",
      "skill/not-found",
      "skill/limit-exceeded",
      "skill/invalid",
    ]) {
      assert.ok(Object.hasOwn(BOT_ERROR_DEFINITIONS, code), `missing error code ${code}`);
    }
  });

  it("gates BotContextV1 Phase 1 fields strictly on negotiatedCaps", () => {
    // Legacy context without Phase 1 caps stays valid
    assert.ok(parseBotContextV1(baseContext()));

    // Without caps, each new context field is rejected
    assert.equal(
      parseBotContextV1(baseContext({ memory: { enabled: true, maxPerScope: 500 } })),
      null,
    );
    assert.equal(
      parseBotContextV1(baseContext({
        threadsSummary: { activeThreadId: botMainThreadId(BOT_ID, ACCOUNT_ID), totalCount: 1 },
      })),
      null,
    );
    assert.equal(parseBotContextV1(baseContext({ agentProfile: true })), null);
    assert.equal(
      parseBotContextV1(baseContext({
        skills: { enabled: true, maxPrivateSkills: 64, publicCount: 2, privateCount: 1 },
      })),
      null,
    );

    // With caps, all new context fields validate cleanly
    const full = parseBotContextV1(baseContext({
      negotiatedCaps: [
        BOT_CAP_CORE,
        BOT_CAP_MEMORY,
        BOT_CAP_THREADS,
        BOT_CAP_AGENT_PROFILE,
        BOT_CAP_SKILLS,
      ],
      memory: { enabled: true, maxPerScope: 500 },
      threadsSummary: { activeThreadId: botMainThreadId(BOT_ID, ACCOUNT_ID), totalCount: 3 },
      agentProfile: true,
      skills: { enabled: true, maxPrivateSkills: 64, publicCount: 2, privateCount: 1 },
    }));
    assert.ok(full);
    assert.equal(full.memory?.maxPerScope, 500);
    assert.equal(full.threadsSummary?.totalCount, 3);
    assert.equal(full.agentProfile, true);
    assert.equal(full.skills?.privateCount, 1);
  });

  it("binds managed skill switches to the negotiated space and stable ID without extending legacy frames", () => {
    const spaceId = `space_${"1".repeat(32)}`;
    const skillId = `skill_${"2".repeat(32)}`;
    const negotiatedCaps = [BOT_CAP_CORE, BOT_CAP_MANAGED_SKILLS];
    assert.equal(parseBotContextV1(baseContext({ managedSkillSpaceId: spaceId })), null);
    assert.equal(parseBotContextV1(baseContext({ negotiatedCaps, managedSkillSpaceId: skillId })), null);
    assert.ok(parseBotContextV1(baseContext({ negotiatedCaps, managedSkillSpaceId: spaceId })));
    assert.ok(parseBotContextV1(baseContext({ negotiatedCaps }))); // Old nodes can echo unknown capabilities.
    const args = { skillId, spaceId, enabled: true, expectedRevision: 0 };
    assert.deepEqual(parseBotRpcArgs("bot/skill/managed/list", {}), {});
    assert.throws(() => parseBotRpcArgs("bot/skill/managed/list", { spaceId }));
    assert.deepEqual(parseBotClientFrame(JSON.stringify({ t: "req", id: "r1", method: "bot/skill/managed/set", args })).args, args);
    for (const bad of [{ skillId: "foo" }, { slug: "foo" }, { spaceId: skillId }, { expectedRevision: -1 }, { enabled: 1 }]) {
      assert.throws(() => parseBotRpcArgs("bot/skill/managed/set", { ...args, ...bad }));
    }
    const skill = { skillId, spaceId, slug: "foo", name: "Foo", description: "", version: "1.2", enabled: true,
      revision: 1, requiredConnectors: ["gitlab"], requiresSkills: [], resources: ["project.root"], available: false, unavailableReason: "connector" };
    assert.ok(parseBotManagedSkillSetResponse({ skill }));
    assert.ok(parseBotManagedSkillListResponse({ skills: [skill] }));
    assert.equal(parseBotSkillListResponse({ skills: [skill], maxPrivateSkills: 64 }), null);
    assert.equal(parseBotManagedSkillListResponse({ skills: [skill, skill] }), null);
    for (const bad of [{ content: "hidden" }, { resources: ["/private"] }, { requiresSkills: ["foo"] }, { available: true }, { unavailableReason: "raw error" }]) {
      assert.equal(parseBotManagedSkillSetResponse({ skill: { ...skill, ...bad } }), null);
    }
  });

  it("validates extended personal settings while preserving legacy exact payload", () => {
    assert.equal(BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS, 4_000);
    assert.equal(BOT_PERSONAL_MAX_INSTRUCTIONS, 8_000);
    assert.equal(checkBotPersonalLegacyInstructions("a".repeat(4_000)), true);
    assert.equal(checkBotPersonalLegacyInstructions("a".repeat(4_001)), false);
    assert.equal(checkBotPersonalInstructions("a".repeat(8_000)), true);
    assert.equal(checkBotPersonalInstructions("a".repeat(8_001)), false);

    for (const preset of BOT_PERSONA_PRESETS) {
      assert.equal(isBotPersonaPreset(preset), true);
    }
    assert.equal(isBotPersonaPreset("unknown"), false);

    // Legacy shape
    assert.deepEqual(parseBotPersonalSettings({ revision: 2, instructions: "简短回复" }), {
      revision: 2,
      instructions: "简短回复",
    });

    // Extended shape
    const extended = parseBotPersonalSettings({
      revision: 3,
      instructions: "a".repeat(5_000),
      personaPreset: "companion",
      memoryEnabled: true,
      inheritAccountMemory: false,
      disabledSkillIds: ["daily-brief", "meeting-notes"],
    });
    assert.ok(extended);
    assert.equal(extended.personaPreset, "companion");
    assert.equal(extended.inheritAccountMemory, false);
    assert.deepEqual(extended.disabledSkillIds, ["daily-brief", "meeting-notes"]);

    // Reject duplicate disabledSkillIds or empty set args
    assert.equal(
      parseBotPersonalSettingsSetArgs({ expectedRevision: 1 }),
      null,
    );
    assert.equal(
      parseBotPersonalSettingsSetArgs({ expectedRevision: 1, disabledSkillIds: ["dup", "dup"] }),
      null,
    );

    const req = parseBotClientFrame(JSON.stringify({
      t: "req",
      id: "r1",
      method: "bot/personal/settings/set",
      args: {
        expectedRevision: 1,
        personaPreset: "expert",
        memoryEnabled: false,
      },
    }));
    assert.equal(req.t, "req");
    assert.equal(req.method, "bot/personal/settings/set");
  });

  it("validates memory RPC frames, items, responses, and terminal memoryEvents", () => {
    const accountItem = {
      memoryId: "mem_1",
      scope: "account",
      category: "preference",
      key: "preferred_name",
      content: "请称呼我为阿明",
      tags: ["称呼"],
      pinned: true,
      locked: false,
      source: "explicit",
      confidence: 100,
      createdAt: 1000,
      updatedAt: 2000,
    };
    assert.equal(isBotMemoryItem(accountItem), true);
    // account scope must NOT carry botId
    assert.equal(isBotMemoryItem({ ...accountItem, botId: BOT_ID }), false);
    // bot scope MUST carry botId
    assert.equal(isBotMemoryItem({ ...accountItem, scope: "bot" }), false);
    assert.equal(isBotMemoryItem({ ...accountItem, scope: "bot", botId: BOT_ID }), true);

    assert.ok(parseBotMemoryListResponse({ scope: "account", items: [accountItem], total: 1, limit: 50 }));
    assert.ok(parseBotMemorySearchResponse({ items: [accountItem] }));
    assert.ok(parseBotMemoryUpsertResponse({ item: accountItem, created: true }));
    assert.ok(parseBotMemoryDeleteResponse({ scope: "account", memoryId: "mem_1", deleted: true }));
    assert.ok(parseBotMemoryClearResponse({ scope: "bot", deletedCount: 2 }));

    // RPC parsing
    assert.equal(
      parseBotClientFrame(JSON.stringify({
        t: "req",
        id: "m1",
        method: "bot/memory/upsert",
        args: { scope: "account", category: "profile", content: "我在上海工作", pinned: true },
      })).method,
      "bot/memory/upsert",
    );
    assert.throws(
      () => parseBotClientFrame(JSON.stringify({
        t: "req",
        id: "m2",
        method: "bot/memory/upsert",
        args: { scope: "account", content: "x".repeat(BOT_MEMORY_MAX_CONTENT + 1) },
      })),
      err => err?.code === "protocol/args-invalid",
    );

    const memoryEvents = [
      {
        eventId: "mev_1",
        action: "created",
        scope: "account",
        memoryId: "mem_1",
        summary: "记住了称呼偏好：阿明",
        at: 1_700_000_000_000,
      },
    ];
    assert.equal(isBotMemoryChangeEvents(memoryEvents), true);
    const terminal = parseBotServerFrame(JSON.stringify({
      t: "bot/turn/terminal",
      turnId: "turn_1",
      requestId: "req_1",
      threadId: botMainThreadId(BOT_ID, ACCOUNT_ID),
      seq: 2,
      status: "completed",
      text: "好的，阿明。",
      memoryEvents,
      finishedAt: 1_700_000_000_100,
    }));
    assert.equal(terminal.t, "bot/turn/terminal");
    assert.equal(terminal.memoryEvents?.length, 1);
  });

  it("validates thread ownership helpers, RPCs, and schedule threadId", () => {
    const main = botMainThreadId(BOT_ID, ACCOUNT_ID);
    const custom = botCustomThreadId(BOT_ID, ACCOUNT_ID, "AbCdEfGh1234");
    assert.equal(isOwnedBotThreadId(main, BOT_ID, ACCOUNT_ID), true);
    assert.equal(isOwnedBotThreadId(custom, BOT_ID, ACCOUNT_ID), true);
    assert.equal(isOwnedBotThreadId(custom, "other_bot", ACCOUNT_ID), false);
    assert.equal(isOwnedBotThreadId(custom, BOT_ID, "acc_OTHERAAAAAAAAAAAAAAAAA"), false);
    assert.equal(isOwnedBotThreadId(`t:${BOT_ID}:${ACCOUNT_ID}:short`, BOT_ID, ACCOUNT_ID), false);

    const thread = {
      threadId: custom,
      title: "Q3 预算讨论",
      isMain: false,
      pinned: true,
      archived: false,
      messageCount: 4,
      lastMessageAt: 2000,
      createdAt: 1000,
      updatedAt: 2000,
    };
    assert.ok(parseBotThreadListResponse({ threads: [thread] }));
    assert.ok(parseBotThreadCreateResponse({ thread }));
    assert.ok(parseBotThreadUpdateResponse({ thread }));
    assert.ok(parseBotThreadClearResponse({ thread: { ...thread, messageCount: 0, lastMessageAt: null }, clearedMessages: 4 }));
    assert.ok(parseBotThreadDeleteResponse({ threadId: custom, deleted: true }));

    assert.equal(
      parseBotClientFrame(JSON.stringify({
        t: "req",
        id: "t1",
        method: "bot/schedule/create",
        args: { threadId: custom, prompt: "早安汇总", cron: "0 9 * * *" },
      })).method,
      "bot/schedule/create",
    );
    assert.throws(
      () => parseBotClientFrame(JSON.stringify({
        t: "req",
        id: "t2",
        method: "bot/thread/update",
        args: { threadId: custom },
      })),
      err => err?.code === "protocol/args-invalid",
    );
  });

  it("accepts the optional threadSuggestion on terminal frames and rejects malformed shapes", () => {
    assert.equal(BOT_CAP_THREAD_SUGGEST, "bot/v1/thread-suggest");
    assert.equal(isBotThreadSuggestion({ title: "旅行计划" }), true);
    for (const bad of [{}, { title: "" }, { title: "   " }, { title: "a\nb" }, { title: "x".repeat(121) },
      { title: "ok", extra: 1 }, "ok", null]) {
      assert.equal(isBotThreadSuggestion(bad), false, JSON.stringify(bad));
    }
    const base = {
      t: "bot/turn/terminal",
      turnId: "turn_1",
      requestId: "req_1",
      threadId: botMainThreadId(BOT_ID, ACCOUNT_ID),
      seq: 2,
      status: "completed",
      text: "好的",
      finishedAt: 1_700_000_000_100,
    };
    const terminal = parseBotServerFrame(JSON.stringify({ ...base, threadSuggestion: { title: "旅行计划" } }));
    assert.deepEqual(terminal.threadSuggestion, { title: "旅行计划" });
    assert.equal(parseBotServerFrame(JSON.stringify(base)).threadSuggestion, undefined);
    for (const threadSuggestion of [{ title: "" }, { title: "a", why: "b" }, "旅行"]) {
      assert.throws(() => parseBotServerFrame(JSON.stringify({ ...base, threadSuggestion })),
        err => err?.code === "protocol/bad-frame");
    }
  });

  it("validates skill contracts and enforces 16 KiB UTF-8 content cap", () => {
    const skill = {
      skillId: "priv_skill_1",
      slug: "daily-brief",
      source: "manual",
      name: "每日晨报",
      description: "整理今日重点日程与待办",
      tags: ["效率", "日报"],
      requiredConnectors: ["google"],
      version: "1.0.0",
      editable: true,
      disabledForBot: false,
      revision: 1,
      updatedAt: 3000,
      content: "# 每日晨报\n1. 查看日历\n2. 整理待办",
    };
    assert.equal(isBotSkillDetail(skill), true);
    assert.ok(parseBotSkillListResponse({ skills: [{ ...skill, content: undefined }].map(({ content: _c, ...rest }) => rest), maxPrivateSkills: 64 }));
    assert.ok(parseBotSkillGetResponse({ skill }));
    assert.ok(parseBotSkillUpsertResponse({ skill, created: true }));
    assert.ok(parseBotSkillDeleteResponse({ slug: "daily-brief", deleted: true }));

    // 16 KiB boundary (UTF-8 bytes)
    const maxBody = "a".repeat(BOT_SKILL_MAX_CONTENT_BYTES);
    assert.equal(
      parseBotClientFrame(JSON.stringify({
        t: "req",
        id: "s1",
        method: "bot/skill/upsert",
        args: { slug: "ok-skill", content: maxBody },
      })).method,
      "bot/skill/upsert",
    );
    assert.throws(
      () => parseBotClientFrame(JSON.stringify({
        t: "req",
        id: "s2",
        method: "bot/skill/upsert",
        args: { slug: "too-big", content: `${maxBody}x` },
      })),
      err => err?.code === "protocol/args-invalid",
    );
  });
});

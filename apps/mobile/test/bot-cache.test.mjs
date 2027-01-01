/**
 * M4 Keystore-backed isolated Bot offline text cache (`BotCache`) tests:
 *  - Full isolation tuple (`platformId × platformOrigin × accountId × loginSessionId ×
 *    deviceId × deviceKeyFingerprint × registrationId × registrationEpoch × nodeId ×
 *    botId × botGrantEpoch`);
 *  - Byte/message budget enforcement (`96 KiB` total / `24 KiB` per bot / `40` messages);
 *  - Plain-text only persistence (ignores system/tool messages);
 *  - Exact retirement on revocation, directory removal, grantEpoch change, registrationEpoch
 *    change, account switch, and logout (`retireLogin`).
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  BOT_CACHE_LIMITS,
  BOT_CACHE_STORAGE_KEY,
  BotCache,
  botCacheScopeKey,
  extractBotPreviewText,
} from "../src/store/bot-cache.ts";

function createMemoryStore() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

function makeSession(overrides = {}) {
  return {
    platformId: "plat_1",
    platformOrigin: "https://platform.example.com",
    accountId: "acc_alice",
    loginSessionId: "login_alice_1",
    deviceId: "dev_phone_1",
    deviceKeyFingerprint: "a".repeat(64),
    ...overrides,
  };
}

const NODE_ALPHA = "bn_" + "a".repeat(32);

function makeBotItem(overrides = {}) {
  return {
    nodeId: NODE_ALPHA,
    nodeDisplayName: "Alpha Node",
    bot: {
      botId: "research",
      displayName: "Research Bot",
      description: "Helps with research",
      avatar: null,
      capabilityPacks: ["core", "search"],
      allowedModels: ["deepseek-chat"],
    },
    role: "user",
    grantEpoch: 1,
    presence: "online",
    presenceValidForMs: 30_000,
    ...overrides,
  };
}

test("BotCache scope key separates every single dimension of the isolation tuple", () => {
  const base = {
    platformId: "plat_1",
    platformOrigin: "https://platform.example.com",
    accountId: "acc_alice",
    loginSessionId: "login_1",
    deviceId: "dev_1",
    deviceKeyFingerprint: "a".repeat(64),
    registrationId: "reg_1",
    registrationEpoch: 1,
    nodeId: "node_alpha",
    botId: "research",
    botGrantEpoch: 1,
  };
  const baseKey = botCacheScopeKey(base);
  const mutations = [
    { platformId: "plat_2" },
    { platformOrigin: "https://other.example.com" },
    { accountId: "acc_bob" },
    { loginSessionId: "login_2" },
    { deviceId: "dev_2" },
    { deviceKeyFingerprint: "b".repeat(64) },
    { registrationId: "reg_2" },
    { registrationEpoch: 2 },
    { nodeId: "node_beta" },
    { botId: "writer" },
    { botGrantEpoch: 2 },
  ];
  for (const mutation of mutations) {
    assert.notEqual(
      botCacheScopeKey({ ...base, ...mutation }),
      baseKey,
      `scope key must change when mutating ${Object.keys(mutation).join(",")}`,
    );
  }
});

test("B04 直接写入有界缓存也不持久化受控回执旧坐标，同文普通消息原样保留", async () => {
  const storage = createMemoryStore(), session = makeSession(), cache = new BotCache(storage);
  await cache.init(session);
  cache.confirmRegistration({ registrationId: "reg_1", epoch: 4 });
  const scope = { ...session, registrationId: "reg_1", registrationEpoch: 4, nodeId: NODE_ALPHA, botId: "research", botGrantEpoch: 1 };
  const ordinary = { messageId: "normal", role: "assistant", text: "已核实交付文件：旧报告.md", createdAt: 1 };
  cache.recordHistory(scope, [ordinary, { ...ordinary, messageId: "drec:a:turn_end", createdAt: 2 }], false);
  await cache.flush();
  const { messages } = JSON.parse(storage.map.get(BOT_CACHE_STORAGE_KEY)).bots[0].history;
  assert.deepEqual(messages[0], ordinary);
  assert.match(messages[1].text, /本轮已结束.*待核实/);
  assert.doesNotMatch(messages[1].text, /旧报告|已核实/);
  assert.deepEqual(cache.getHistory(scope).messages, messages);
  assert.equal(cache.getSnapshot().bots[0].lastMessagePreview, messages[1].text);
});

test("BotCache persists and restores offline history only for exact matching tuple and drops non-text roles", async () => {
  const store = createMemoryStore();
  const session = makeSession();
  const cache1 = new BotCache(store);
  await cache1.init(session);
  cache1.confirmRegistration({ registrationId: "reg_1", epoch: 4 });
  cache1.reconcileDirectory([makeBotItem()]);

  cache1.recordHistory(
    {
      ...session,
      registrationId: "reg_1",
      registrationEpoch: 4,
      nodeId: NODE_ALPHA,
      botId: "research",
      botGrantEpoch: 1,
    },
    [
      { messageId: "m1", role: "user", text: "你好", createdAt: 1000 },
      { messageId: "m2", role: "tool", text: "huge raw tool dump", createdAt: 1001 },
      { messageId: "m3", role: "system", text: "system prompt", createdAt: 1002 },
      { messageId: "m4", role: "assistant", text: "你好！我可以帮你整理资料。", createdAt: 1003 },
    ],
    false,
  );
  await cache1.flush();
  assert.ok(store.map.has(BOT_CACHE_STORAGE_KEY));

  // Restore into a fresh instance with same session & registration.
  const cache2 = new BotCache(store);
  await cache2.init(session);
  cache2.confirmRegistration({ registrationId: "reg_1", epoch: 4 });
  assert.equal(cache2.getSnapshot().bots.length, 1);
  const history = cache2.getActiveHistory(NODE_ALPHA, "research");
  assert.ok(history);
  assert.deepEqual(
    history.messages.map(m => ({ id: m.messageId, role: m.role, text: m.text })),
    [
      { id: "m1", role: "user", text: "你好" },
      { id: "m4", role: "assistant", text: "你好！我可以帮你整理资料。" },
    ],
  );

  // Mismatched grantEpoch must NOT match.
  assert.equal(cache2.getActiveHistory(NODE_ALPHA, "research", 2), null);

  // Mismatched accountId or loginSessionId must restore empty and never leak Alice's messages.
  const cacheBob = new BotCache(store);
  await cacheBob.init(makeSession({ accountId: "acc_bob", loginSessionId: "login_bob_1" }));
  assert.equal(cacheBob.getSnapshot().bots.length, 0);
  assert.equal(cacheBob.getActiveHistory(NODE_ALPHA, "research"), null);
});

test("CET-075 恢复旧缓存目录时过滤专用审核标识，保留普通模型与原 Bot", async () => {
  const store = createMemoryStore(), session = makeSession();
  const original = new BotCache(store);
  await original.init(session);
  original.confirmRegistration({ registrationId: "reg_1", epoch: 4 });
  const entry = makeBotItem(), key = `lr_${"a".repeat(32)}`;
  entry.bot.allowedModels.push(key, `local-review/${key}`, `provider/${key}`);
  original.reconcileDirectory([entry]);
  await original.flush();
  assert.deepEqual(original.getSnapshot().bots[0].allowedModels, ["deepseek-chat"]);
  const saved = store.map.get(BOT_CACHE_STORAGE_KEY);
  assert.doesNotMatch(saved, /lr_/);
  store.map.set(BOT_CACHE_STORAGE_KEY, saved.replace('["deepseek-chat"]', JSON.stringify(entry.bot.allowedModels)));
  assert.match(store.map.get(BOT_CACHE_STORAGE_KEY), /lr_/);
  const restored = new BotCache(store);
  await restored.init(session);
  restored.confirmRegistration({ registrationId: "reg_1", epoch: 4 });
  assert.deepEqual(restored.getSnapshot().bots[0].allowedModels, ["deepseek-chat"]);
});

test("BotCache retires entries precisely on revocation, directory removal, grantEpoch bump, registrationEpoch bump, and logout", async () => {
  const store = createMemoryStore();
  const session = makeSession();
  const cache = new BotCache(store);
  await cache.init(session);
  cache.confirmRegistration({ registrationId: "reg_1", epoch: 1 });

  const botA = makeBotItem({ nodeId: "node_a", bot: { ...makeBotItem().bot, botId: "bot_a", displayName: "Bot A" }, grantEpoch: 1 });
  const botB = makeBotItem({ nodeId: "node_b", bot: { ...makeBotItem().bot, botId: "bot_b", displayName: "Bot B" }, grantEpoch: 1 });
  const botC = makeBotItem({ nodeId: "node_c", bot: { ...makeBotItem().bot, botId: "bot_c", displayName: "Bot C" }, grantEpoch: 1 });
  cache.reconcileDirectory([botA, botB, botC]);

  for (const [nodeId, botId] of [["node_a", "bot_a"], ["node_b", "bot_b"], ["node_c", "bot_c"]]) {
    cache.recordHistory(
      { ...session, registrationId: "reg_1", registrationEpoch: 1, nodeId, botId, botGrantEpoch: 1 },
      [{ messageId: `m_${botId}`, role: "user", text: `hi ${botId}`, createdAt: 1000 }],
      false,
    );
  }
  await cache.flush();
  assert.equal(cache.getSnapshot().bots.length, 3);

  // 1) Revoking bot_a removes only bot_a.
  cache.retireBot("node_a", "bot_a");
  assert.equal(cache.getActiveHistory("node_a", "bot_a"), null);
  assert.ok(cache.getActiveHistory("node_b", "bot_b"));
  assert.ok(cache.getActiveHistory("node_c", "bot_c"));

  // 2) Directory update removes bot_c and bumps bot_b grantEpoch 1 -> 2 (old grantEpoch history dropped).
  cache.reconcileDirectory([{ ...botB, grantEpoch: 2 }]);
  assert.equal(cache.getActiveHistory("node_c", "bot_c"), null);
  assert.equal(cache.getActiveHistory("node_b", "bot_b", 1), null);
  assert.equal(cache.getActiveHistory("node_b", "bot_b", 2), null);
  assert.equal(cache.getSnapshot().bots.length, 1);
  assert.equal(cache.getSnapshot().bots[0].grantEpoch, 2);

  // Save new history under grantEpoch 2, then bump registrationEpoch 1 -> 2 -> old reg epoch wiped.
  cache.recordHistory(
    { ...session, registrationId: "reg_1", registrationEpoch: 1, nodeId: "node_b", botId: "bot_b", botGrantEpoch: 2 },
    [{ messageId: "m_b2", role: "assistant", text: "new epoch", createdAt: 2000 }],
    false,
  );
  assert.ok(cache.getActiveHistory("node_b", "bot_b", 2));
  cache.confirmRegistration({ registrationId: "reg_1", epoch: 2 });
  assert.equal(cache.getSnapshot().bots.length, 0);
  assert.equal(cache.getActiveHistory("node_b", "bot_b", 2), null);

  // 3) Re-seed and logout -> durably deletes storage key.
  cache.reconcileDirectory([{ ...botB, grantEpoch: 2 }]);
  await cache.flush();
  assert.ok(store.map.has(BOT_CACHE_STORAGE_KEY));
  await cache.retireLogin();
  assert.equal(store.map.has(BOT_CACHE_STORAGE_KEY), false);
  assert.equal(cache.getSnapshot().bots.length, 0);
});

test("BotCache enforces 96 KiB total record cap and 40-message / 24 KiB per-bot budget", async () => {
  const store = createMemoryStore();
  const session = makeSession();
  const cache = new BotCache(store);
  await cache.init(session);
  cache.confirmRegistration({ registrationId: "reg_1", epoch: 1 });

  const bots = Array.from({ length: 8 }, (_, idx) =>
    makeBotItem({
      nodeId: `node_${idx}`,
      bot: { ...makeBotItem().bot, botId: `bot_${idx}`, displayName: `Bot ${idx}` },
      grantEpoch: 1,
    }),
  );
  cache.reconcileDirectory(bots);

  for (let idx = 0; idx < bots.length; idx++) {
    const messages = Array.from({ length: 50 }, (_, m) => ({
      messageId: `m_${idx}_${m}`,
      role: m % 2 === 0 ? "user" : "assistant",
      text: `msg-${idx}-${m}-` + "x".repeat(900),
      createdAt: 1000 + idx * 100 + m,
    }));
    cache.recordHistory(
      {
        ...session,
        registrationId: "reg_1",
        registrationEpoch: 1,
        nodeId: `node_${idx}`,
        botId: `bot_${idx}`,
        botGrantEpoch: 1,
      },
      messages,
      false,
    );
  }
  await cache.flush();

  const serialized = store.map.get(BOT_CACHE_STORAGE_KEY);
  assert.ok(typeof serialized === "string");
  assert.ok(
    Buffer.byteLength(serialized, "utf8") <= BOT_CACHE_LIMITS.maxRecordBytes,
    `serialized cache ${Buffer.byteLength(serialized, "utf8")} must stay <= ${BOT_CACHE_LIMITS.maxRecordBytes}`,
  );
  for (const bot of cache.getSnapshot().bots) {
    const history = cache.getActiveHistory(bot.nodeId, bot.botId);
    if (history) {
      assert.ok(history.messages.length <= BOT_CACHE_LIMITS.maxMessagesPerBot);
    }
  }
});

test("M4.1: extractBotPreviewText strips Markdown syntax and BotCache projects latest message preview", async () => {
  assert.equal(
    extractBotPreviewText("## **总结报告**\n- 第一条要点\n- 第二条要点"),
    "总结报告",
  );
  assert.equal(
    extractBotPreviewText("```bash\nls -la\n```\n已查看 [文档](https://example.com) 中的 `config.json` 配置。"),
    "已查看 文档 中的 config.json 配置。",
  );
  assert.equal(
    extractBotPreviewText("```ts\nconst answer = 42;\nconsole.log(answer);\n```"),
    "const answer = 42;",
  );
  assert.equal(
    extractBotPreviewText("> - [x] 完成 *构建* 与 **验证**"),
    "完成 构建 与 验证",
  );
  const longText = "这是一段非常长的中文回复内容，用来验证提取列表预览文本时会按上限平滑截断并加上省略号而不是把整个卡片撑破。";
  const clipped = extractBotPreviewText(longText, 24);
  assert.ok(clipped.length <= 24);
  assert.ok(clipped.endsWith("…"));

  const storage = createMemoryStore();
  const session = makeSession();
  const cache = new BotCache(storage);
  await cache.init(session);
  cache.confirmRegistration({ registrationId: "reg_1", epoch: 1 });
  const scope = {
    ...session,
    registrationId: "reg_1",
    registrationEpoch: 1,
    nodeId: NODE_ALPHA,
    botId: "research",
    botGrantEpoch: 1,
  };

  cache.recordHistory(scope, [
    { messageId: "m1", role: "user", text: "帮我看一下 Mac mini 状态", createdAt: 1000 },
    { messageId: "m2", role: "assistant", text: "### 状态正常\nCPU 占用较低。", createdAt: 2000 },
  ], false);
  await cache.flush();

  const summary = cache.getSnapshot().bots.find(b => b.botId === scope.botId);
  assert.equal(summary?.lastMessagePreview, "状态正常");
  assert.equal(summary?.lastMessageAt, 2000);
});

test("group cache shares the personal budget and retires only affected member grants, registration and login", async () => {
  const storage = createMemoryStore();
  const session = makeSession({ accountId: `acc_${Buffer.alloc(16, 10).toString("base64url")}` });
  const registration = { registrationId: "reg_1", epoch: 1 };
  const cache = new BotCache(storage, () => 9_000);
  await cache.init(session);
  cache.confirmRegistration(registration);
  const directory = ["research", "writer", "design", "review"].map(id => makeBotItem({
    bot: { ...makeBotItem().bot, botId: id, displayName: id },
  }));
  cache.reconcileDirectory(directory);
  for (const { bot } of directory) {
    cache.recordHistory({ ...session, registrationId: registration.registrationId, registrationEpoch: registration.epoch,
      nodeId: NODE_ALPHA, botId: bot.botId, botGrantEpoch: 1 },
    [{ messageId: `msg_${bot.botId}`, role: "assistant", text: "🐳".repeat(4_000), createdAt: 4_000 }], false);
  }
  const recordGroup = (groupId, botIds, updatedAt) => {
    const messages = Array.from({ length: 12 }, (_, index) => ({
      groupId, seq: index + 1, messageId: `msg_${index}`, senderKind: "bot", senderId: botIds[0], senderName: "Speaker",
      createdAt: updatedAt, text: "群".repeat(8_000), metadata: { sources: [{ kind: "web", label: "metadata must not persist" }] },
      chainId: "live_chain", turnId: "live_turn",
    }));
    cache.recordGroup({ group: { groupId, nodeId: NODE_ALPHA, ownerAccountId: session.accountId, title: groupId,
      visibilityMode: "single_account", routingMode: "auto", maxChainReplies: 3, quotaMode: "trigger_account", status: "active",
      revision: 1, createdAt: 1, updatedAt },
    members: botIds.map(botId => ({ botId, displayName: botId, status: "active", ready: true })), latestMessage: messages.at(-1), running: true,
    }, directory, { items: messages, partial: false });
  };
  recordGroup("grp_one", ["research", "writer"], 4_000);
  recordGroup("grp_two", ["review", "design"], 5_000);
  recordGroup("grp_three", ["research", "design"], 6_000);
  await cache.flush();
  const payload = storage.map.get(BOT_CACHE_STORAGE_KEY);
  assert.ok(Buffer.byteLength(payload) <= BOT_CACHE_LIMITS.maxRecordBytes);
  assert.doesNotMatch(payload, /metadata must not persist|live_chain|live_turn/);
  assert.ok(cache.getGroups().some(entry => entry.history?.partial));
  assert.equal(cache.getGroups().every(entry => !entry.summary.running), true);

  const restored = new BotCache(storage);
  await restored.init(session);
  assert.equal(restored.getGroups().length, 0);
  restored.confirmRegistration(registration);
  assert.equal(restored.getGroups().length, 3);
  restored.reconcileDirectory(directory.map(item => item.bot.botId === "research" ? { ...item, grantEpoch: 2 } : item));
  assert.deepEqual(restored.getGroups().map(row => row.summary.group.groupId), ["grp_two"]);
  assert.equal(restored.getSnapshot().bots.length, 4);
  restored.confirmRegistration({ ...registration, epoch: 2 });
  assert.equal(restored.getGroups().length, 0);
  await restored.flush();
  await restored.retireLogin();
  assert.equal(storage.map.has(BOT_CACHE_STORAGE_KEY), false);
});

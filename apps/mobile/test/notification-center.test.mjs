import assert from "node:assert/strict";
import test from "node:test";
import {
  NOTIFICATION_DEDUP_WINDOW_MS,
  NOTIFICATION_MAX_SOURCE_LABEL_CHARS,
  createNotificationCenter,
  formatDesensitizedNotification,
} from "../src/store/notification-center.ts";
import {
  botTargetKey,
  createNotificationPrefsStore,
  groupTargetKey,
  hostTargetKey,
} from "../src/store/notification-prefs.ts";

function createMemoryStore() {
  const map = new Map();
  return {
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
    async keys(prefix = "") { return [...map.keys()].filter((k) => k.startsWith(prefix)); },
  };
}

async function setup(options = {}) {
  let clock = options.startTime ?? 100_000;
  const prefs = createNotificationPrefsStore(createMemoryStore(), { now: () => clock });
  await prefs.setScope({ platformOrigin: "https://platform.example.com", accountId: "acc_alice" });
  const backgroundAlerts = [];
  const center = createNotificationCenter({
    prefs,
    now: () => clock,
    claimEventId: options.claimEventId,
    onBackgroundAlert: (presentation, signal) => backgroundAlerts.push({ presentation, signal }),
    initialAppForeground: options.initialAppForeground ?? true,
    initialActiveSurface: options.initialActiveSurface ?? { kind: "home" },
  });
  return {
    prefs,
    center,
    backgroundAlerts,
    advance(ms) { clock += ms; },
    now() { return clock; },
  };
}

function dshSignal(overrides = {}) {
  const hostId = overrides.hostId ?? "h_1";
  const sessionId = overrides.sessionId ?? "s_1";
  return {
    eventId: "pe_1",
    domain: "dsh",
    kind: "approval",
    targetKey: hostTargetKey(hostId),
    sourceLabel: "Mac mini",
    urgent: true,
    occurredAt: 100_000,
    destination: {
      kind: "dsh-pending",
      hostId,
      sessionId,
      pendingId: "p_1",
      pendingKind: "approval",
    },
    ...overrides,
  };
}

function botSignal(overrides = {}) {
  const nodeId = overrides.nodeId ?? "bn_1";
  const botId = overrides.botId ?? "coder";
  const threadId = overrides.threadId ?? "t_main";
  return {
    eventId: "bpe_1",
    domain: "bot",
    kind: "bot/turn-ended",
    targetKey: botTargetKey(nodeId, botId),
    sourceLabel: "代码助手",
    urgent: false,
    occurredAt: 100_000,
    destination: { kind: "bot-chat", nodeId, botId, threadId },
    ...overrides,
  };
}

test("formatDesensitizedNotification enforces hidden/source privacy modes and zero-body sanitization", () => {
  // hidden mode always returns fixed generic text regardless of source/kind.
  assert.deepEqual(
    formatDesensitizedNotification("hidden", "绝密项目 Mac", "approval"),
    { title: "Cetus", body: "有一条新通知", kindLabel: "新通知", conceal: true },
  );

  // source mode strips control/bidi characters, collapses whitespace, and caps length at 64 chars.
  const dirty = "Mac\u0000\u0007\n\tmini\u202e " + "甲".repeat(80);
  const formatted = formatDesensitizedNotification("source", dirty, "approval");
  assert.equal(formatted.conceal, false);
  assert.equal(formatted.body, "待审批");
  assert.equal(formatted.kindLabel, "待审批");
  assert.ok(Array.from(formatted.title).length <= NOTIFICATION_MAX_SOURCE_LABEL_CHARS);
  assert.ok(!/[\p{Cc}\p{Cf}]/u.test(formatted.title));

  // Verify fixed enum copy across kinds.
  assert.equal(formatDesensitizedNotification("source", "Mac", "question").kindLabel, "有新提问");
  assert.equal(formatDesensitizedNotification("source", "Mac", "turn-result").kindLabel, "回复已完成");
  assert.equal(formatDesensitizedNotification("source", "Bot", "bot/turn-ended").kindLabel, "回复已完成");
  assert.equal(formatDesensitizedNotification("source", "Bot", "bot/confirm-request").kindLabel, "待确认操作");
  assert.equal(formatDesensitizedNotification("source", "Bot", "bot/schedule-fired").kindLabel, "定时简报");
  assert.equal(formatDesensitizedNotification("source", "Bot", "bot/task-attention").kindLabel, "任务需要关注");
  assert.equal(formatDesensitizedNotification("source", "Bot", "bot/task-result").kindLabel, "任务有新结果");
  assert.deepEqual(formatDesensitizedNotification("hidden", "Bot", "bot/task-result"),
    { title: "Cetus", body: "有一条新通知", kindLabel: "新通知", conceal: true });
  assert.equal(formatDesensitizedNotification("source", "群", "bot/group-message").kindLabel, "群聊新消息");
  assert.equal(formatDesensitizedNotification("source", "群", "bot/group-mention").kindLabel, "有人 @ 了你");
  assert.equal(formatDesensitizedNotification("source", "群", "bot/group-confirm-request").kindLabel, "待确认操作");
  assert.equal(formatDesensitizedNotification("source", "   \n\u0007 ", "approval").title, "Cetus");
});

test("step 1 dedup enforces 605s sliding window and optional native claimEventId", async () => {
  const nativeSeen = new Set(["pe_already_native"]);
  const { center, prefs, advance } = await setup({
    claimEventId(id) {
      if (nativeSeen.has(id)) return false;
      nativeSeen.add(id);
      return true;
    },
  });

  // Already claimed by native FCM ledger -> dropped immediately.
  assert.deepEqual(center.ingest(dshSignal({ eventId: "pe_already_native" })), {
    action: "dropped",
    reason: "duplicate",
  });
  assert.equal(center.getSnapshot().banners.length, 0);
  assert.equal(prefs.getSnapshot().unread[hostTargetKey("h_1")], undefined);

  // First ingest succeeds.
  assert.equal(center.ingest(dshSignal({ eventId: "pe_dup" })).action, "banner");
  // Duplicate within 605s window is dropped.
  advance(NOTIFICATION_DEDUP_WINDOW_MS);
  assert.deepEqual(center.ingest(dshSignal({ eventId: "pe_dup" })), {
    action: "dropped",
    reason: "duplicate",
  });
  // After 605s expires, in-memory window releases the key (native ledger cleared too in simulation).
  nativeSeen.delete("pe_dup");
  advance(1);
  assert.equal(center.ingest(dshSignal({ eventId: "pe_dup" })).action, "banner");
});

test("step 2 suppresses exact foreground active surface, pops cross-topic Bot banners, and clears on focus", async () => {
  const { center, prefs } = await setup({
    initialActiveSurface: { kind: "bot", nodeId: "bn_1", botId: "coder", threadId: "t_main" },
  });

  // Same Bot + same thread while foreground -> suppressed (no banner, no unread).
  assert.deepEqual(center.ingest(botSignal({ eventId: "bpe_same", threadId: "t_main" })), {
    action: "suppressed",
    reason: "active-surface",
  });
  assert.equal(center.getSnapshot().banners.length, 0);
  assert.equal(prefs.getSnapshot().unread[botTargetKey("bn_1", "coder")], undefined);

  // Same Bot + DIFFERENT thread -> pops banner & increments unread!
  const crossTopic = center.ingest(botSignal({ eventId: "bpe_other", threadId: "t_side" }));
  assert.equal(crossTopic.action, "banner");
  assert.equal(center.getSnapshot().banners.length, 1);
  assert.equal(prefs.getSnapshot().unread[botTargetKey("bn_1", "coder")]?.count, 1);

  // Backgrounded on the exact same surface -> NOT suppressed, triggers background alert.
  center.setAppForeground(false);
  const bg = center.ingest(botSignal({ eventId: "bpe_bg", threadId: "t_main" }));
  assert.equal(bg.action, "background-alert");
  assert.equal(prefs.getSnapshot().unread[botTargetKey("bn_1", "coder")]?.count, 2);

  // Switching to foreground & active surface marks target read and clears same-target banners.
  center.setAppForeground(true);
  assert.equal(prefs.getSnapshot().unread[botTargetKey("bn_1", "coder")]?.count, 0);
  assert.equal(center.getSnapshot().banners.length, 0);

  // DSH and group exact matching.
  center.setActiveSurface({ kind: "dsh", hostId: "h_1", sessionId: "s_1" });
  assert.equal(center.ingest(dshSignal({ eventId: "pe_s1", hostId: "h_1", sessionId: "s_1" })).action, "suppressed");
  assert.equal(center.ingest(dshSignal({ eventId: "pe_s2", hostId: "h_1", sessionId: "s_2" })).action, "banner");

  center.setActiveSurface({ kind: "bot-group", nodeId: "bn_1", groupId: "g_1", shared: true });
  assert.equal(
    center.ingest({
      eventId: "bge_same",
      domain: "bot-group",
      kind: "bot/group-mention",
      targetKey: groupTargetKey("bn_1", "g_1", true),
      sourceLabel: "前端协作群",
      urgent: false,
      mentioned: true,
      occurredAt: 100_000,
      destination: { kind: "bot-group", nodeId: "bn_1", groupId: "g_1", shared: true },
    }).action,
    "suppressed",
  );
  // Different `shared` flag does not falsely suppress.
  assert.equal(
    center.ingest({
      eventId: "bge_personal",
      domain: "bot-group",
      kind: "bot/group-message",
      targetKey: groupTargetKey("bn_1", "g_1", false),
      sourceLabel: "个人群",
      urgent: false,
      occurredAt: 100_000,
      destination: { kind: "bot-group", nodeId: "bn_1", groupId: "g_1", shared: false },
    }).action,
    "banner",
  );

  // Switching activeSurface to `bot-group` (personal) while foreground clears its unread & banner.
  center.setActiveSurface({ kind: "bot-group", nodeId: "bn_1", groupId: "g_1", shared: false });
  assert.equal(prefs.getSnapshot().unread[groupTargetKey("bn_1", "g_1", false)]?.count, 0);
  assert.equal(center.getSnapshot().banners.some((b) => b.targetKey === groupTargetKey("bn_1", "g_1", false)), false);
});

test("step 3 keeps bot/task-milestone completely silent", async () => {
  const { center, prefs, backgroundAlerts } = await setup();
  const res = center.ingest({
    eventId: "bpe_milestone",
    domain: "bot",
    kind: "bot/task-milestone",
    targetKey: botTargetKey("bn_1", "coder"),
    sourceLabel: "代码助手",
    urgent: false,
    occurredAt: 100_000,
    destination: { kind: "bot-chat", nodeId: "bn_1", botId: "coder", threadId: "t_task", taskId: "task_1" },
  });
  assert.deepEqual(res, { action: "silent", reason: "silent-kind" });
  assert.equal(center.getSnapshot().banners.length, 0);
  assert.equal(backgroundAlerts.length, 0);
  assert.equal(prefs.getSnapshot().unread[botTargetKey("bn_1", "coder")], undefined);

  // Same when backgrounded.
  center.setAppForeground(false);
  assert.deepEqual(
    center.ingest({
      eventId: "bpe_milestone_bg",
      domain: "bot",
      kind: "bot/task-milestone",
      targetKey: botTargetKey("bn_1", "coder"),
      sourceLabel: "代码助手",
      urgent: false,
      occurredAt: 100_000,
      destination: { kind: "bot-chat", nodeId: "bn_1", botId: "coder", threadId: "t_task" },
    }),
    { action: "silent", reason: "silent-kind" },
  );
  assert.equal(backgroundAlerts.length, 0);
});

test("step 4 folding, urgent preservation, and revoke decrement accurately", async () => {
  const { center, prefs } = await setup();
  const h1 = hostTargetKey("h_1");

  const r1 = center.ingest(dshSignal({ eventId: "pe_urgent_1", kind: "approval", urgent: true, occurredAt: 100_000 }));
  assert.equal(r1.action, "banner");
  const r2 = center.ingest(dshSignal({
    eventId: "pe_normal_2",
    kind: "turn-result",
    urgent: false,
    occurredAt: 101_000,
    destination: { kind: "dsh-session", hostId: "h_1", sessionId: "s_1" },
  }));
  assert.equal(r2.action, "banner");

  // Same targetKey folds into 1 banner with count=2 and preserves urgent approval destination.
  const banners = center.getSnapshot().banners;
  assert.equal(banners.length, 1);
  assert.equal(banners[0].count, 2);
  assert.equal(banners[0].urgent, true);
  assert.equal(banners[0].kind, "approval");
  assert.equal(banners[0].destination.kind, "dsh-pending");
  assert.equal(prefs.getSnapshot().unread[h1]?.count, 2);
  assert.equal(prefs.getSnapshot().unread[h1]?.urgentCount, 1);

  // Revoking urgent event decrements urgentCount and unfolds banner back to the remaining event.
  assert.equal(center.revoke("pe_urgent_1", h1), true);
  assert.equal(prefs.getSnapshot().unread[h1]?.urgentCount, 0);
  assert.equal(center.getSnapshot().banners.length, 1);
  assert.equal(center.getSnapshot().banners[0].count, 1);
  assert.equal(center.getSnapshot().banners[0].urgent, false);
  assert.equal(center.getSnapshot().banners[0].eventId, "pe_normal_2");

  // Double revoke does not double decrement.
  assert.equal(center.revoke("pe_urgent_1", h1), false);
  assert.equal(prefs.getSnapshot().unread[h1]?.urgentCount, 0);

  // Revoking last event removes banner.
  assert.equal(center.revoke("pe_normal_2"), true);
  assert.equal(center.getSnapshot().banners.length, 0);
});

test("step 5 replay stays silent for normal items and aggregates unexpired unmuted urgent cards", async () => {
  const { center, prefs, backgroundAlerts, now } = await setup({ startTime: 500_000 });
  const mutedHost = hostTargetKey("h_muted");
  prefs.setTargetMuted(mutedHost, { muted: true });

  // Single replay: unread increments, zero banner.
  const single = center.ingest(botSignal({ eventId: "bpe_single_replay", replay: true }));
  assert.equal(single.action, "replayed");
  assert.equal(center.getSnapshot().banners.length, 0);
  assert.equal(prefs.getSnapshot().unread[botTargetKey("bn_1", "coder")]?.count, 1);

  // Batch replay with: 2 normal, 1 expired urgent, 1 muted urgent, 1 silent milestone, 2 valid urgent, 1 duplicate.
  const batch = center.ingestReplayBatch([
    botSignal({ eventId: "bpe_r1", urgent: false }),
    botSignal({ eventId: "bpe_r2", urgent: false }),
    dshSignal({ eventId: "pe_expired", hostId: "h_1", urgent: true, expiresAt: now() - 1 }),
    dshSignal({ eventId: "pe_muted", hostId: "h_muted", urgent: true, expiresAt: now() + 60_000 }),
    botSignal({ eventId: "bpe_ms", kind: "bot/task-milestone", urgent: false }),
    dshSignal({ eventId: "pe_valid_1", hostId: "h_1", sessionId: "s_first", urgent: true, expiresAt: now() + 60_000 }),
    {
      eventId: "bpe_valid_2",
      domain: "bot",
      kind: "bot/confirm-request",
      targetKey: botTargetKey("bn_1", "coder"),
      sourceLabel: "代码助手",
      urgent: true,
      occurredAt: now(),
      expiresAt: now() + 60_000,
      destination: { kind: "bot-confirm", nodeId: "bn_1", botId: "coder", confirmId: "c_2", threadId: "t_2" },
    },
    dshSignal({ eventId: "pe_valid_1", hostId: "h_1", sessionId: "s_first", urgent: true, expiresAt: now() + 60_000 }),
  ]);

  assert.equal(batch.total, 8);
  assert.equal(batch.duplicates, 1);
  assert.equal(batch.silent, 1);
  assert.equal(batch.unreadAdded, 6);
  assert.equal(batch.aggregatedCount, 2);
  assert.ok(batch.banner);
  assert.equal(batch.banner.aggregated, true);
  assert.equal(batch.banner.title, "有 2 项待审批/确认待处理");
  assert.equal(batch.banner.destination.kind, "dsh-pending");
  assert.equal(batch.banner.destination.sessionId, "s_first");
  assert.equal(center.getSnapshot().banners.length, 1);

  // Revoking one urgent item from aggregated banner updates count to 1 and redirects destination.
  center.revoke("pe_valid_1");
  assert.equal(center.getSnapshot().banners[0].title, "有 1 项待审批/确认待处理");
  assert.equal(center.getSnapshot().banners[0].destination.kind, "bot-confirm");

  // Revoking the second clears the aggregated banner entirely.
  center.revoke("bpe_valid_2");
  assert.equal(center.getSnapshot().banners.length, 0);

  // Background replay batch emits exactly 1 concealed alert in hidden mode.
  prefs.setPrivacyMode("hidden");
  center.setAppForeground(false);
  const bgBatch = center.ingestReplayBatch([
    dshSignal({ eventId: "pe_bg_1", urgent: true, expiresAt: now() + 60_000 }),
    dshSignal({ eventId: "pe_bg_2", urgent: true, expiresAt: now() + 60_000 }),
  ]);
  assert.equal(bgBatch.banner, null);
  assert.equal(backgroundAlerts.length, 1);
  assert.deepEqual(backgroundAlerts[0].presentation, {
    title: "Cetus",
    body: "有一条新通知",
    kindLabel: "新通知",
    conceal: true,
  });
});

test("step 6 DND keeps unread while blocking banner/background alert and respects privacy conceal", async () => {
  const { center, prefs, backgroundAlerts } = await setup();
  const h1 = hostTargetKey("h_1");
  prefs.updateDnd({ enabled: true, allowUrgentBypass: true });

  // Normal event under global DND: unread still grows, no banner.
  const mutedRes = center.ingest(dshSignal({ eventId: "pe_muted_turn", kind: "turn-result", urgent: false }));
  assert.deepEqual(mutedRes, { action: "muted", reason: "global-dnd" });
  assert.equal(center.getSnapshot().banners.length, 0);
  assert.equal(prefs.getSnapshot().unread[h1]?.count, 1);

  // Urgent approval bypasses global DND.
  const bypassRes = center.ingest(dshSignal({ eventId: "pe_bypass", kind: "approval", urgent: true }));
  assert.equal(bypassRes.action, "banner");
  assert.equal(center.getSnapshot().banners.length, 1);
  assert.equal(center.getSnapshot().banners[0].title, "Mac mini");
  assert.equal(center.getSnapshot().banners[0].subtitle, "待审批");

  // Background hidden mode emits conceal: true with zero source leak.
  prefs.setPrivacyMode("hidden");
  center.setAppForeground(false);
  const bgRes = center.ingest(dshSignal({ eventId: "pe_bg_hidden", kind: "approval", urgent: true }));
  assert.equal(bgRes.action, "background-alert");
  assert.equal(backgroundAlerts.length, 1);
  assert.deepEqual(backgroundAlerts[0].presentation, {
    title: "Cetus",
    body: "有一条新通知",
    kindLabel: "新通知",
    conceal: true,
  });

  // clearAll removes banners and resets dedup/urgent maps on account switch.
  center.clearAll();
  assert.equal(center.getSnapshot().banners.length, 0);
});

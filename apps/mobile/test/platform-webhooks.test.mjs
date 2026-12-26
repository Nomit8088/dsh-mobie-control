import assert from "node:assert/strict";
import test from "node:test";
import {
  describeWebhookScopeAndEvents,
  filterWebhooksForHost,
  summarizeAccountWebhooks,
  summarizeWebhooksForHost,
  webhookMatchesHost,
} from "../src/store/platform-webhooks.ts";
import { createAppStore } from "../src/store/store.ts";

function makeHook(overrides = {}) {
  return {
    webhookId: "wh_test1",
    name: "个人飞书",
    channel: "feishu",
    urlMask: "https://open.feishu.cn/open-apis/***",
    hasSecret: false,
    enabled: true,
    hostIds: [],
    kinds: ["approval/request", "question/request"],
    whenOfflineOnly: true,
    cooldownSeconds: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
    consecutiveFailures: 0,
    circuitOpenUntil: null,
    lastDeliveredAt: null,
    lastFailedAt: null,
    lastErrorCode: null,
    ...overrides,
  };
}

test("webhookMatchesHost and filterWebhooksForHost isolate per-host and global webhooks", () => {
  const globalHook = makeHook({ webhookId: "wh_global", hostIds: [] });
  const hostAHook = makeHook({ webhookId: "wh_host_a", hostIds: ["h_a"] });
  const hostBHook = makeHook({ webhookId: "wh_host_b", hostIds: ["h_b"] });

  assert.equal(webhookMatchesHost(globalHook, "h_a"), true);
  assert.equal(webhookMatchesHost(hostAHook, "h_a"), true);
  assert.equal(webhookMatchesHost(hostBHook, "h_a"), false);

  const forA = filterWebhooksForHost([globalHook, hostAHook, hostBHook], "h_a");
  assert.deepEqual(forA.map(item => item.webhookId), ["wh_global", "wh_host_a"]);
});

test("summarizeWebhooksForHost reports empty, disabled, active, circuit-open, and server-disabled states", () => {
  const now = 10_000;
  const hostAHook = makeHook({ webhookId: "wh_a", channel: "feishu", hostIds: ["h_a"], enabled: true });
  const hostBHook = makeHook({ webhookId: "wh_b", channel: "bark", hostIds: ["h_b"], enabled: true });
  const disabledGlobal = makeHook({ webhookId: "wh_off", channel: "gotify", hostIds: [], enabled: false });
  const openCircuit = makeHook({ webhookId: "wh_open", channel: "dingtalk", hostIds: ["h_a"], enabled: true, circuitOpenUntil: now + 60_000 });

  assert.equal(summarizeWebhooksForHost([hostAHook], "h_a", false, now).value, "服务端已禁用");
  assert.equal(summarizeWebhooksForHost([hostBHook], "h_a", true, now).value, "未配置");
  assert.equal(summarizeWebhooksForHost([disabledGlobal, hostBHook], "h_a", true, now).value, "已停用");

  const active = summarizeWebhooksForHost([hostAHook, hostBHook, disabledGlobal], "h_a", true, now);
  assert.equal(active.value, "1 个已启用");
  assert.equal(active.matchedCount, 2);
  assert.equal(active.enabledCount, 1);
  assert.match(active.subtitle, /飞书/);

  const degraded = summarizeWebhooksForHost([hostAHook, openCircuit], "h_a", true, now);
  assert.equal(degraded.value, "2 个（含熔断）");
  assert.equal(degraded.circuitOpenCount, 1);
  assert.match(degraded.subtitle, /1 个已熔断/);
});

test("summarizeAccountWebhooks summarizes enabled and disabled channels", () => {
  const now = 10_000;
  assert.equal(summarizeAccountWebhooks([], true, now).value, "未配置");
  assert.equal(summarizeAccountWebhooks([makeHook({ enabled: false })], true, now).value, "已停用");
  const summary = summarizeAccountWebhooks([
    makeHook({ webhookId: "wh_1", channel: "feishu" }),
    makeHook({ webhookId: "wh_2", channel: "bark" }),
  ], true, now);
  assert.equal(summary.value, "2 个已启用");
  assert.match(summary.subtitle, /飞书、Bark/);
});

test("store.navigate deduplicates settings_webhooks by optional hostId", () => {
  const store = createAppStore({});
  store.getState().navigate({ name: "settings_webhooks", hostId: "h_a" });
  store.getState().navigate({ name: "settings_webhooks", hostId: "h_a" });
  assert.equal(store.getState().routes.length, 2);

  store.getState().navigate({ name: "settings_webhooks", hostId: "h_b" });
  assert.equal(store.getState().routes.length, 3);

  store.getState().navigate({ name: "settings_webhooks" });
  assert.equal(store.getState().routes.length, 4);
});

test("describeWebhookScopeAndEvents distinguishes legacy global, explicit Bot, and group webhooks", () => {
  const hostMap = new Map([["h_a", "Mac mini"]]);
  const legacy = makeHook({ hostIds: [], kinds: ["approval/request"] });
  assert.match(describeWebhookScopeAndEvents(legacy, hostMap), /全部电脑 \/ Bot（兼容模式）/);

  const explicit = makeHook({
    hostIds: ["h_a"],
    kinds: ["approval/request"],
    includeBots: true,
    botKinds: ["bot/confirm-request"],
    includeGroups: true,
    groupKinds: ["bot/group-mention"],
  });
  const text = describeWebhookScopeAndEvents(explicit, hostMap);
  assert.match(text, /Mac mini \/ Bot \/ 群聊/);
  assert.match(text, /Bot 待确认/);
  assert.match(text, /协作群 @ 我/);

  const pureBot = makeHook({
    hostIds: [],
    kinds: [],
    includeBots: true,
    botKinds: ["bot/turn-ended", "bot/schedule-fired"],
    includeGroups: false,
    groupKinds: [],
  });
  const pureText = describeWebhookScopeAndEvents(pureBot, hostMap);
  assert.match(pureText, /^范围：Bot · 事件：Bot 回合完成 \/ 定时任务触发$/);
});

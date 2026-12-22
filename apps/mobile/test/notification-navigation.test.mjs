import assert from "node:assert/strict";
import test from "node:test";
import {
  NOTIFICATION_NAV_MESSAGES,
  executeNotificationNavigation,
  targetKeyForDestination,
} from "../src/store/notification-navigation.ts";

function makeAdapters(overrides = {}) {
  const calls = {
    toasts: [],
    opened: [],
    goHome: 0,
    hostHomes: [],
    botMains: [],
    offlineCaches: [],
  };
  const adapters = {
    isScopeCurrent: () => true,
    openDshSession: async () => "opened",
    openDshPending: async () => "opened",
    openBotChat: async () => "opened",
    openBotConfirm: async () => "opened",
    openBotGroup: async () => "opened",
    openDshHostHome: async (hostId) => { calls.hostHomes.push(hostId); },
    openBotMainThread: async (nodeId, botId) => { calls.botMains.push({ nodeId, botId }); },
    openOfflineCache: async (dest) => {
      calls.offlineCaches.push(dest);
      return true;
    },
    goHome: async () => { calls.goHome += 1; },
    showToast: (toast) => { calls.toasts.push(toast); },
    onOpened: (dest, result) => { calls.opened.push({ dest, result }); },
    ...overrides,
  };
  return { adapters, calls };
}

const DSH_SESSION = { kind: "dsh-session", hostId: "h_1", sessionId: "s_1" };
const DSH_PENDING = {
  kind: "dsh-pending",
  hostId: "h_1",
  sessionId: "s_1",
  pendingId: "p_1",
  pendingKind: "approval",
  interactionKey: "ik_1",
};
const BOT_CHAT = { kind: "bot-chat", nodeId: "bn_1", botId: "coder", threadId: "t_1", taskId: "task_1" };
const BOT_CONFIRM = { kind: "bot-confirm", nodeId: "bn_1", botId: "coder", confirmId: "c_1", threadId: "t_1" };
const PERSONAL_GROUP = { kind: "bot-group", nodeId: "bn_1", groupId: "g_p1", shared: false };
const SHARED_GROUP = { kind: "bot-group", nodeId: "bn_1", groupId: "g_s1", shared: true };

test("targetKeyForDestination covers all 6 destination kinds", () => {
  assert.equal(targetKeyForDestination(DSH_SESSION), "host:h_1");
  assert.equal(targetKeyForDestination(DSH_PENDING), "host:h_1");
  assert.equal(targetKeyForDestination(BOT_CHAT), "bot:bn_1:coder");
  assert.equal(targetKeyForDestination(BOT_CONFIRM), "bot:bn_1:coder");
  assert.equal(targetKeyForDestination(PERSONAL_GROUP), "group:bn_1:g_p1");
  assert.equal(targetKeyForDestination(SHARED_GROUP), "shared:bn_1:g_s1");
});

test("level 1: stale/logged-out scope drops silently before and after async opener", async () => {
  const pre = makeAdapters({ isScopeCurrent: () => false });
  const preRes = await executeNotificationNavigation(DSH_PENDING, pre.adapters);
  assert.deepEqual(preRes, { status: "dropped" });
  assert.equal(pre.calls.toasts.length, 0);
  assert.equal(pre.calls.goHome, 0);
  assert.equal(pre.calls.opened.length, 0);

  let current = true;
  const post = makeAdapters({
    isScopeCurrent: () => current,
    openBotConfirm: async () => {
      current = false; // Simulate logout/account switch mid-flight.
      return "confirm-settled";
    },
  });
  const postRes = await executeNotificationNavigation(BOT_CONFIRM, post.adapters);
  assert.deepEqual(postRes, { status: "dropped" });
  assert.equal(post.calls.toasts.length, 0);
  assert.equal(post.calls.opened.length, 0);

  const thrownAfterLogout = makeAdapters({
    isScopeCurrent: () => current,
    openDshSession: async () => {
      current = false;
      throw new Error("aborted");
    },
  });
  current = true;
  assert.deepEqual(
    await executeNotificationNavigation(DSH_SESSION, thrownAfterLogout.adapters),
    { status: "dropped" },
  );
  assert.equal(thrownAfterLogout.calls.toasts.length, 0);
  assert.equal(thrownAfterLogout.calls.goHome, 0);
});

test("level 2: settled approval/confirm card opens parent chat with info toast", async () => {
  const dsh = makeAdapters({ openDshPending: async () => "pending-settled" });
  const dshRes = await executeNotificationNavigation(DSH_PENDING, dsh.adapters);
  assert.deepEqual(dshRes, {
    status: "opened",
    toast: { text: NOTIFICATION_NAV_MESSAGES.dshPendingSettled, tone: "info" },
  });
  assert.equal(dsh.calls.toasts[0]?.text, "该待审批/提问已处理或过期");
  assert.equal(dsh.calls.opened.length, 1);

  const bot = makeAdapters({ openBotConfirm: async () => "confirm-settled" });
  const botRes = await executeNotificationNavigation(BOT_CONFIRM, bot.adapters);
  assert.deepEqual(botRes, {
    status: "opened",
    toast: { text: NOTIFICATION_NAV_MESSAGES.botConfirmSettled, tone: "info" },
  });
  assert.equal(bot.calls.toasts[0]?.text, "该确认卡片已处理或过期");

  const grp = makeAdapters({ openBotGroup: async () => "confirm-settled" });
  const grpRes = await executeNotificationNavigation({ ...PERSONAL_GROUP, confirmId: "gc_1" }, grp.adapters);
  assert.deepEqual(grpRes, {
    status: "opened",
    toast: { text: NOTIFICATION_NAV_MESSAGES.botConfirmSettled, tone: "info" },
  });
});

test("level 3: deleted session/topic falls back to host home or Bot main thread", async () => {
  const dsh = makeAdapters({ openDshSession: async () => "session-missing" });
  const dshRes = await executeNotificationNavigation(DSH_SESSION, dsh.adapters);
  assert.equal(dshRes.status, "fallback-entity");
  assert.equal(dshRes.toast.tone, "info");
  assert.deepEqual(dsh.calls.hostHomes, ["h_1"]);
  assert.equal(dsh.calls.opened.length, 1);

  const bot = makeAdapters({ openBotChat: async () => "thread-missing" });
  const botRes = await executeNotificationNavigation(BOT_CHAT, bot.adapters);
  assert.equal(botRes.status, "fallback-entity");
  assert.equal(botRes.toast.tone, "info");
  assert.deepEqual(bot.calls.botMains, [{ nodeId: "bn_1", botId: "coder" }]);
  assert.equal(bot.calls.opened.length, 1);
});

test("level 4: offline cache opens for host/Bot/personal group, NEVER for shared group", async () => {
  for (const dest of [DSH_SESSION, BOT_CHAT, PERSONAL_GROUP]) {
    const adapter = makeAdapters({
      openDshSession: async () => "offline-cache",
      openBotChat: async () => "offline-cache",
      openBotGroup: async () => "offline-cache",
    });
    const res = await executeNotificationNavigation(dest, adapter.adapters);
    assert.deepEqual(res, {
      status: "opened-cache",
      toast: { text: "当前离线，已打开本机只读缓存", tone: "warn" },
    });
  }

  // Fallback to openOfflineCache hook when opener reports offline-unavailable.
  const fallbackCache = makeAdapters({
    openBotChat: async () => "offline-unavailable",
  });
  const fbRes = await executeNotificationNavigation(BOT_CHAT, fallbackCache.adapters);
  assert.equal(fbRes.status, "opened-cache");
  assert.equal(fallbackCache.calls.offlineCaches.length, 1);

  // When offline cache itself is absent, return offline-unavailable.
  const noCache = makeAdapters({
    openDshSession: async () => "offline-unavailable",
    openOfflineCache: async () => false,
  });
  const ncRes = await executeNotificationNavigation(DSH_SESSION, noCache.adapters);
  assert.equal(ncRes.status, "offline-unavailable");
  assert.equal(ncRes.toast.tone, "warn");

  // Shared group offline MUST NEVER open cache — even if a buggy adapter returns "offline-cache"!
  const sharedUnavailable = makeAdapters({
    openBotGroup: async () => "offline-unavailable",
  });
  const s1 = await executeNotificationNavigation(SHARED_GROUP, sharedUnavailable.adapters);
  assert.deepEqual(s1, {
    status: "offline-unavailable",
    toast: { text: "节点离线，暂无法查看协作群", tone: "warn" },
  });
  assert.equal(sharedUnavailable.calls.offlineCaches.length, 0);
  assert.equal(sharedUnavailable.calls.opened.length, 0);

  const sharedBuggyAdapter = makeAdapters({
    openBotGroup: async () => "offline-cache",
  });
  const s2 = await executeNotificationNavigation(SHARED_GROUP, sharedBuggyAdapter.adapters);
  assert.deepEqual(s2, {
    status: "offline-unavailable",
    toast: { text: "节点离线，暂无法查看协作群", tone: "warn" },
  });
  assert.equal(sharedBuggyAdapter.calls.offlineCaches.length, 0);
  assert.equal(sharedBuggyAdapter.calls.opened.length, 0);
});

test("level 5: revoked entity or thrown error returns denied on Home with warn toast", async () => {
  const denied = makeAdapters({ openBotGroup: async () => "denied" });
  const res = await executeNotificationNavigation(SHARED_GROUP, denied.adapters);
  assert.deepEqual(res, {
    status: "denied",
    toast: { text: "当前无权访问该目标", tone: "warn" },
  });
  assert.equal(denied.calls.goHome, 1);
  assert.equal(denied.calls.opened.length, 0);
  assert.equal(denied.calls.toasts[0]?.text, "当前无权访问该目标");

  const thrown = makeAdapters({
    openDshPending: async () => { throw new Error("403 forbidden"); },
  });
  const thrownRes = await executeNotificationNavigation(DSH_PENDING, thrown.adapters);
  assert.deepEqual(thrownRes, {
    status: "denied",
    toast: { text: "当前无权访问该目标", tone: "warn" },
  });
  assert.equal(thrown.calls.goHome, 1);
});

test("normal opened returns opened without toast and invokes onOpened", async () => {
  const { adapters, calls } = makeAdapters();
  const res = await executeNotificationNavigation(BOT_CHAT, adapters);
  assert.deepEqual(res, { status: "opened" });
  assert.equal(calls.toasts.length, 0);
  assert.equal(calls.opened.length, 1);
});

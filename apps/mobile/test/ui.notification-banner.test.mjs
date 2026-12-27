/**
 * CET-19 Stage 1 UI, wiring, and real-time Bot signal regression tests.
 *
 * Covers:
 *  - NotificationBannerHost: safe-area top placement, zero message body, privacy modes,
 *    folding count (`· N 条`), 4s auto-dismiss, swipe-up dismiss, tap callback, reduceMotion.
 *  - BotPushSettings: 3 normal Bot push kinds via `syncBotPreferences` (task kinds preserved),
 *    independent local mute via `notificationPrefs.setTargetMuted`, unavailable hints.
 *  - Settings / ComputerDetail / Home / AppNavigator / Bootstrap wiring invariants.
 *  - BotStore real-time `onNotificationSignal` (completed/failed/incomplete, confirm request/revoke,
 *    cross-thread banner vs same-thread suppression) and `openPushThreadWithOutcome` D3 outcomes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { BotCache } from "../src/store/bot-cache.ts";
import { BotStore } from "../src/store/bot-store.ts";
import { createEmptyBotTasksState } from "../src/store/bot-tasks.ts";
import {
  createNotificationCenter,
  formatDesensitizedNotification,
} from "../src/store/notification-center.ts";
import {
  botTargetKey,
  createNotificationPrefsStore,
  evaluateDndDecision,
  hostTargetKey,
} from "../src/store/notification-prefs.ts";
import { executeNotificationNavigation } from "../src/store/notification-navigation.ts";

const MOBILE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const readSrc = (rel) => readFileSync(join(MOBILE_ROOT, rel), "utf8");

function createMemoryStore() {
  const map = new Map();
  return {
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
    async keys(prefix = "") { return [...map.keys()].filter((k) => k.startsWith(prefix)); },
  };
}

function makeBotContext(overrides = {}) {
  const now = Date.now();
  return {
    nodeId: "bn_1",
    botId: "coder",
    accountId: "acc_1",
    deviceId: "dev_1",
    registrationId: "reg_1",
    threadId: "t_main",
    displayName: "代码助手",
    negotiatedCaps: ["bot/v1/threads"],
    authEpoch: { account: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: now + 60_000,
    policyExpiresAt: now + 60_000,
    selectedModel: "m1",
    modelCatalog: ["m1"],
    ...overrides,
  };
}

function makeSession(overrides = {}) {
  const now = Date.now();
  return {
    platformId: "plat_1",
    platformOrigin: "https://platform.example.com",
    accountId: "acc_1",
    loginSessionId: "login_1",
    deviceId: "dev_1",
    deviceKeyFingerprint: "fp_1",
    absoluteExpiresAt: now + 3_600_000,
    ...overrides,
  };
}

function makeBotStoreFixture({ threads = [], refreshThreadsError = null, cachedMessages = [], activeOverrides = {}, onNotificationSignal } = {}) {
  const session = makeSession();
  const storage = createMemoryStore();
  const cache = new BotCache(storage);
  let currentActive = {
    nodeId: "bn_1",
    botId: "coder",
    displayName: "代码助手",
    nodeDisplayName: "主节点",
    description: "",
    connectionState: "connected",
    offlineReadOnly: false,
    offlineSavedAt: null,
    context: makeBotContext(),
    activeThreadId: "t_main",
    threads,
    threadsLoading: false,
    threadsError: null,
    undoneMemoryEventIds: [],
    messages: cachedMessages,
    historyCursor: null,
    hasMoreHistory: false,
    loadingHistory: false,
    historyLoaded: true,
    streaming: null,
    completedTurnId: null,
    inFlightRequest: null,
    turnRecovery: null,
    pendingConfirmations: [],
    selectedModel: "m1",
    modelCatalog: ["m1"],
    modelEfforts: {},
    selectedReasoningEffort: null,
    imageModels: [],
    attachmentMimeTypes: undefined,
    loadingModelOptions: false,
    modelOptionsError: null,
    savingModel: false,
    schedules: [],
    schedulesLoading: false,
    schedulesError: null,
    tasks: createEmptyBotTasksState(),
    deliverables: [],
    computer: null,
    computerStateMode: null,
    computerStateReason: null,
    computerProfile: null,
    computerTurnRecords: [],
    revokedReason: null,
    lastError: null,
    ...activeOverrides,
  };
  const store = new BotStore({
    account: {
      getAuthorizedSession: () => session,
      listBots: async () => ({ ok: true, value: { bots: [] } }),
      connectBot: async () => ({ ok: false, error: "offline", recoverable: true }),
      ensureBusinessTime: async () => ({ ok: true, value: "reused" }),
      sampleTrustedTime: () => ({ now: Date.now(), trusted: true, monotonicAt: 0 }),
      currentGeneration: () => ({ bootId: "b1", connectionGeneration: 1, taskGeneration: 1 }),
    },
    crypto: {
      ensureIdentity: async () => ({ deviceId: "dev_1", publicKeyB64url: "pk" }),
      getIdentity: async () => ({ deviceId: "dev_1", publicKeyB64url: "pk" }),
      deleteIdentity: async () => {},
      signText: async () => "sig",
      verifyText: async () => true,
      randomBytes: async (n) => new Uint8Array(n),
    },
    publicTransport: {
      kind: "android",
      openSocket: () => ({ send() {}, close() {} }),
      closeAll() {},
    },
    cache,
    onNotificationSignal,
  });
  store.owner = session;
  store.foreground = true;
  store.snapshot = { ...store.snapshot, active: currentActive };
  const conn = {
    context: currentActive.context,
    isOpen: () => currentActive.connectionState === "connected",
    request: async () => ({}),
    close() {},
  };
  store.connection = currentActive.connectionState === "connected" ? conn : null;
  store.isCurrentAuthorizedConnection = (c) => c === store.connection && store.snapshot.active?.connectionState === "connected";
  store.isCurrentCapabilityConnection = (cap, c) =>
    store.isCurrentAuthorizedConnection(c) && c.context.negotiatedCaps.includes(cap);
  store.refreshThreads = async () => {
    if (refreshThreadsError) {
      store.snapshot = { ...store.snapshot, active: { ...store.snapshot.active, threadsError: refreshThreadsError } };
      return [];
    }
    return threads;
  };
  store.refreshRecoveryHistory = async () => true;
  store.selectThread = async (threadId) => {
    store.snapshot = { ...store.snapshot, active: { ...store.snapshot.active, activeThreadId: threadId } };
    return true;
  };
  store.coord.refresh = async () => {};
  return { store, cache, session };
}

test("NotificationBannerHost follows Codex tokens, safe-area top, 4s auto-dismiss, swipe-up, and zero body", () => {
  const src = readSrc("src/ui/components/NotificationBannerHost.tsx");
  assert.match(src, /NOTIFICATION_BANNER_AUTO_DISMISS_MS\s*=\s*4_000/);
  assert.match(src, /insets\.top/);
  assert.match(src, /useTheme\(\)/);
  assert.match(src, /reduceMotion/);
  assert.match(src, /dismissBanner\(banner\.id\)|dismissBanner\(headBanner\.id\)/);
  assert.match(src, /PanResponder\.create/);
  assert.match(src, /· \$\{banner\.count\} 条/);
  assert.match(src, /onPress\?\.\(activeBanner\)/);
  assert.match(src, /accessibilityLabel="关闭通知"/);
  assert.match(src, /activeBanner\.title/);
  assert.match(src, /activeBanner\.kindLabel|formatBannerKindMeta/);
  assert.doesNotMatch(src, /banner\.body|banner\.text|message\.text|argsPreview/);
  assert.match(src, /position:\s*"absolute"/);
  assert.doesNotMatch(src, /\bbottom:\s/);
});

test("NotificationBannerHost pure behavior matches D2 privacy two modes and folding count via NotificationCenter", async () => {
  const prefs = createNotificationPrefsStore(createMemoryStore());
  await prefs.setScope({ platformOrigin: "https://platform.example.com", accountId: "acc_1" });
  const center = createNotificationCenter({
    prefs,
    initialAppForeground: true,
    initialActiveSurface: { kind: "home" },
  });

  // source mode: shows source title + kindLabel, folds repeat events for same targetKey
  center.ingest({
    eventId: "pe_1",
    domain: "dsh",
    kind: "approval",
    targetKey: hostTargetKey("h_1"),
    sourceLabel: "Mac mini",
    urgent: true,
    occurredAt: 1000,
    destination: { kind: "dsh-pending", hostId: "h_1", sessionId: "s_1", pendingId: "p_1", pendingKind: "approval" },
  });
  center.ingest({
    eventId: "pe_2",
    domain: "dsh",
    kind: "turn-result",
    targetKey: hostTargetKey("h_1"),
    sourceLabel: "Mac mini",
    urgent: false,
    occurredAt: 2000,
    destination: { kind: "dsh-session", hostId: "h_1", sessionId: "s_1" },
  });
  const head = center.getSnapshot().banners[0];
  assert.ok(head);
  assert.equal(head.title, "Mac mini");
  assert.equal(head.kindLabel, "待审批");
  assert.equal(head.count, 2);
  assert.equal(head.urgent, true);

  // hidden mode: generic text only, never exposes source label
  const hidden = formatDesensitizedNotification("hidden", "机密电脑-01", "approval");
  assert.deepEqual(hidden, { title: "Cetus", body: "有一条新通知", kindLabel: "新通知", conceal: true });

  // verify banner dismissal
  center.dismissBanner(head.id);
  assert.equal(center.getSnapshot().banners.length, 0);
});

test("BotPushSettings wires 3 normal push kinds via syncBotPreferences and independent local mute", () => {
  const src = readSrc("src/ui/codex/BotPushSettings.tsx");
  assert.match(src, /"bot\/turn-ended"/);
  assert.match(src, /"bot\/confirm-request"/);
  assert.match(src, /"bot\/schedule-fired"/);
  assert.doesNotMatch(src, /"bot\/task-milestone"|"bot\/task-attention"|"bot\/task-result"/);
  assert.match(src, /push\.syncBotPreferences\(resolvedNodeId,\s*resolvedBotId,\s*next\)/);
  assert.match(src, /notificationPrefs\.setTargetMuted\(targetKey/);
  assert.match(src, /botTargetKey\(resolvedNodeId,\s*resolvedBotId\)/);
  assert.match(src, /静音期间仍累加未读灰点，不弹窗不响铃/);
  assert.match(src, /系统通知已关闭/);
  assert.match(src, /独立推送当前不可用/);
  // Local mute disablement never depends on FCM push availability.
  assert.match(src, /const muteDisabled = !notificationPrefs \|\| prefs\.scope === null;/);
});

test("BotStore emits live notification signals (cross-thread allowed, replay/cancelled/unknown skipped) and revokes closed confirms", async () => {
  const events = [];
  const prefs = createNotificationPrefsStore(createMemoryStore());
  await prefs.setScope({ platformOrigin: "https://platform.example.com", accountId: "acc_1" });
  const center = createNotificationCenter({
    prefs,
    initialAppForeground: true,
    initialActiveSurface: { kind: "bot", nodeId: "bn_1", botId: "coder", threadId: "t_main" },
  });
  const { store } = makeBotStoreFixture({
    onNotificationSignal: (event) => {
      events.push(event);
      const targetKey = botTargetKey(event.nodeId, event.botId);
      if (event.action === "revoke") {
        center.revoke(event.eventId, targetKey);
      } else {
        center.ingest({
          eventId: event.eventId,
          domain: "bot",
          kind: event.kind,
          targetKey,
          sourceLabel: "代码助手",
          urgent: event.urgent,
          occurredAt: event.occurredAt,
          ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
          destination: event.kind === "bot/confirm-request" && event.confirmId
            ? { kind: "bot-confirm", nodeId: event.nodeId, botId: event.botId, confirmId: event.confirmId, threadId: event.threadId }
            : { kind: "bot-chat", nodeId: event.nodeId, botId: event.botId, threadId: event.threadId },
        });
      }
    },
  });

  // 1. Same-thread turn completed -> emitted, then suppressed by NotificationCenter activeSurface
  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/turn/terminal",
    turnId: "turn_same",
    requestId: "req_1",
    threadId: "t_main",
    seq: 1,
    status: "completed",
    text: "秘密正文绝不进横幅",
    finishedAt: 1000,
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "bot/turn-ended");
  assert.equal(center.getSnapshot().banners.length, 0);

  // 2. Cross-thread turn completed (same Bot, different topic) -> pops foreground banner + unread!
  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/turn/terminal",
    turnId: "turn_other",
    requestId: "req_2",
    threadId: "t_side",
    seq: 2,
    status: "completed",
    text: "绝密回复内容",
    finishedAt: 2000,
  });
  assert.equal(events.length, 2);
  assert.equal(center.getSnapshot().banners.length, 1);
  assert.equal(center.getSnapshot().banners[0].title, "代码助手");
  assert.equal(center.getSnapshot().banners[0].kindLabel, "回复已完成");
  assert.doesNotMatch(JSON.stringify(center.getSnapshot().banners[0]), /绝密回复内容/);
  assert.equal(prefs.getSnapshot().unread[botTargetKey("bn_1", "coder")]?.count, 1);

  // 3. failed & incomplete emit; cancelled & unknown do NOT emit
  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/turn/terminal", turnId: "turn_fail", requestId: "req_3", threadId: "t_side", seq: 3, status: "failed", finishedAt: 3000,
  });
  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/turn/terminal", turnId: "turn_inc", requestId: "req_4", threadId: "t_side", seq: 4, status: "incomplete", finishedAt: 4000,
  });
  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/turn/terminal", turnId: "turn_can", requestId: "req_5", threadId: "t_side", seq: 5, status: "cancelled", finishedAt: 5000,
  });
  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/turn/terminal", turnId: "turn_unk", requestId: "req_6", threadId: "t_side", seq: 6, status: "unknown", finishedAt: 6000,
  });
  assert.equal(events.length, 4);

  // 4. confirm request pops urgent banner and confirm closed revokes it
  center.dismissBanner(center.getSnapshot().banners[0].id);
  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/confirm/request",
    turnId: "turn_cfg",
    threadId: "t_side",
    seq: 7,
    confirmation: {
      confirmId: "cfm_1",
      turnId: "turn_cfg",
      toolCallId: "tc_1",
      toolName: "bot_dsh_dispatch",
      title: "敏感操作标题",
      summary: "敏感命令参数",
      argsDigest: "dg",
      argsPreview: { cmd: "rm -rf" },
      createdAt: 7000,
      expiresAt: Date.now() + 60_000,
    },
  });
  assert.equal(center.getSnapshot().banners.length, 1);
  assert.equal(center.getSnapshot().banners[0].urgent, true);
  assert.equal(center.getSnapshot().banners[0].kindLabel, "待确认操作");
  assert.doesNotMatch(JSON.stringify(center.getSnapshot().banners[0]), /敏感操作标题|敏感命令参数|rm -rf/);

  store.handlePushFrame("bn_1", "coder", 0, {
    t: "bot/confirm/closed",
    confirmId: "cfm_1",
    turnId: "turn_cfg",
    threadId: "t_side",
    seq: 8,
    reason: "approved",
    at: 8000,
  });
  assert.equal(events.at(-1).action, "revoke");
  assert.equal(center.getSnapshot().banners.length, 0);
});

test("BotStore openPushThreadWithOutcome classifies opened, deleted-topic fallback, offline-cache, offline-unavailable, and revoked", async () => {
  const threads = [
    { threadId: "t_main", title: "主话题", isMain: true, pinned: false, archived: false, messageCount: 2, lastMessageAt: 10, createdAt: 1, updatedAt: 10 },
    { threadId: "t_side", title: "副话题", isMain: false, pinned: false, archived: false, messageCount: 1, lastMessageAt: 20, createdAt: 2, updatedAt: 20 },
  ];

  // opened
  const f1 = makeBotStoreFixture({ threads });
  assert.equal(await f1.store.openPushThreadWithOutcome("t_side", () => true), "opened");
  assert.equal(f1.store.getSnapshot().active.activeThreadId, "t_side");

  // thread-deleted-fallback-main
  const f2 = makeBotStoreFixture({ threads });
  assert.equal(await f2.store.openPushThreadWithOutcome("t_deleted", () => true), "thread-deleted-fallback-main");
  assert.equal(f2.store.getSnapshot().active.activeThreadId, "t_main");

  // offline-cache
  const f3 = makeBotStoreFixture({
    activeOverrides: {
      connectionState: "offline",
      offlineReadOnly: true,
      messages: [{ messageId: "m1", role: "assistant", text: "cached", createdAt: 1 }],
    },
  });
  assert.equal(await f3.store.openPushThreadWithOutcome("t_side", () => true), "offline-cache");

  // offline-unavailable
  const f4 = makeBotStoreFixture({
    activeOverrides: {
      connectionState: "offline",
      offlineReadOnly: false,
      messages: [],
    },
  });
  assert.equal(await f4.store.openPushThreadWithOutcome("t_side", () => true), "offline-unavailable");

  // revoked
  const f5 = makeBotStoreFixture({
    activeOverrides: {
      connectionState: "revoked",
      revokedReason: "grant_revoked",
    },
  });
  assert.equal(await f5.store.openPushThreadWithOutcome("t_side", () => true), "revoked");

  // network error during refreshThreads must NOT masquerade as deleted topic
  const f6 = makeBotStoreFixture({ threads, refreshThreadsError: "network timeout" });
  assert.equal(await f6.store.openPushThreadWithOutcome("t_side", () => true), "offline-unavailable");
});

test("Stage 1 wiring across bootstrap, AppNavigator, Settings, BotSettings, ComputerDetail, and Home", () => {
  const deps = readSrc("src/store/deps.ts");
  assert.match(deps, /notificationPrefs\?: NotificationPrefsStore;/);
  assert.match(deps, /notificationCenter\?: NotificationCenter;/);

  const bootstrap = readSrc("src/bootstrap.ts");
  assert.match(bootstrap, /createNotificationPrefsStore\(platformStorage\)/);
  assert.match(bootstrap, /createNotificationCenter\(/);
  assert.match(bootstrap, /localNotificationPrefs\.setScope\(/);
  assert.match(bootstrap, /localNotificationPrefs\.clearScope\(\)/);
  assert.match(bootstrap, /localNotificationCenter\.clearAll\(\)/);
  assert.match(bootstrap, /resolveNotificationPresentation:/);
  assert.match(bootstrap, /onNotificationSignal:/);
  assert.match(bootstrap, /suppressSystemAlert:\s*true/);
  assert.match(bootstrap, /pruneTargets\(/);

  const nav = readSrc("src/screens/AppNavigator.tsx");
  assert.match(nav, /<NotificationBannerHost\b/);
  assert.match(nav, /setAppForeground\(/);
  assert.match(nav, /setActiveSurface\(/);
  assert.match(nav, /executeNotificationNavigation\(/);
  assert.match(nav, /openFromNotificationWithOutcome\(/);
  assert.match(nav, /openResolvedPushWithOutcome\(/);
  assert.match(nav, /openPushThreadWithOutcome\(/);
  assert.doesNotMatch(nav, /Alert\.alert\("无法打开提醒"/);

  const settings = readSrc("src/screens/SettingsScreen.tsx");
  assert.match(settings, /\["cetus-bot-messages",\s*"Bot 与群聊消息"\]/);
  assert.match(settings, /隐私与免打扰/);
  assert.match(settings, /显示来源与事件类型/);
  assert.match(settings, /隐藏来源/);
  assert.match(settings, /锁屏态始终隐藏来源与正文/);
  assert.match(settings, /全局免打扰/);
  assert.match(settings, /每日静默时段/);
  assert.match(settings, /跨午夜/);
  assert.match(settings, /紧急审批\/确认穿透静音/);

  const personalBotSettings = readSrc("src/screens/PersonalBotSettings.tsx");
  assert.match(personalBotSettings, /<BotPushSettings\b/);
  assert.match(personalBotSettings, /<BotTaskPushSettings\b/);

  const botChat = readSrc("src/screens/BotChatScreen.tsx");
  assert.match(botChat, /<BotPushSettings\b/);
  assert.match(botChat, /<BotTaskPushSettings\b/);

  const computers = readSrc("src/screens/PlatformComputersScreen.tsx");
  assert.match(computers, /hostTargetKey\(hostId\)/);
  assert.match(computers, /label="本机静音"/);
  assert.match(computers, /静音期间仍累加未读灰点，不弹窗不响铃/);

  const home = readSrc("src/screens/PlatformHomeScreen.tsx");
  assert.match(home, /resolveUnreadBadge/);
  assert.match(home, /unread=\{notifPrefs\.unread\}/);
  assert.match(home, /mutedTargets=\{notifPrefs\.mutedTargets\}/);
  assert.match(home, /colors\.danger/);
  assert.match(home, /colors\.textTertiary/);

  const botHome = readSrc("src/ui/codex/BotHomeSection.tsx");
  assert.match(botHome, /botTargetKey\(row\.nodeId,\s*row\.botId\)/);
  assert.match(botHome, /unreadCount=\{notice.count\} muted=\{notice.muted\}/);
  const botAvatar = readSrc("src/ui/codex/BotAvatar.tsx");
  assert.match(botAvatar, /muted \? colors\.bgPill : colors\.danger/);
  assert.match(botAvatar, /count > 99 \? "99\+"/);

  const businessPanel = readSrc("src/ui/codex/PlatformBusinessPanel.tsx");
  assert.match(businessPanel, /hostTargetKey\(state\.active\.hostId\)/);
  assert.match(businessPanel, /showSessionUnread/);
  assert.match(businessPanel, /hostMuted/);
});

test("D3 settled pending card navigates to original session with gentle toast (no Alert)", async () => {
  const toasts = [];
  const opened = [];
  const result = await executeNotificationNavigation(
    {
      kind: "dsh-pending",
      hostId: "h_1",
      sessionId: "s_1",
      pendingId: "p_settled",
      pendingKind: "approval",
    },
    {
      isScopeCurrent: () => true,
      openDshSession: async () => "dropped",
      openDshPending: async () => "pending-settled",
      openBotChat: async () => "dropped",
      openBotConfirm: async () => "dropped",
      openBotGroup: async () => "dropped",
      showToast: (toast) => toasts.push(toast),
      onOpened: (dest) => opened.push(dest),
    },
  );
  assert.equal(result.status, "opened");
  assert.equal(opened.length, 1);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].text, "该待审批/提问已处理或过期");
  assert.equal(toasts[0].tone, "info");

  // Also verify DND cross-midnight quiet hours & urgent bypass
  const prefs = {
    dnd: { enabled: false, quietHoursEnabled: true, startMinute: 23 * 60, endMinute: 7 * 60, allowUrgentBypass: true },
    mutedTargets: {},
  };
  const atMidnight = new Date(2026, 11, 22, 0, 30, 0).getTime();
  assert.deepEqual(evaluateDndDecision(prefs, hostTargetKey("h_1"), { urgent: false, now: atMidnight }), {
    muted: true,
    reason: "quiet-hours",
  });
  assert.deepEqual(evaluateDndDecision(prefs, hostTargetKey("h_1"), { urgent: true, now: atMidnight }), {
    muted: false,
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PUSH_CAPABILITY,
  makeBotGroupPushEventId,
} from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { PlatformPush } from "../src/store/platform-push.ts";
import { createNotificationCenter } from "../src/store/notification-center.ts";
import {
  createNotificationPrefsStore,
  groupTargetKey,
} from "../src/store/notification-prefs.ts";
import { executeNotificationNavigation } from "../src/store/notification-navigation.ts";
import { BotGroupStore } from "../src/store/bot-group-store.ts";

const sha256Hex = (bytes) => bytesToHex(sha256(bytes));
const NODE_ID = "bn_0123456789abcdef0123456789abcdef";
const GROUP_PERSONAL = "grp_personal_01";
const GROUP_SHARED = "grp_shared_02";
const ACC_ME = `acc_${"A".repeat(21)}Q`;
const ACC_PEER = `acc_${"B".repeat(21)}Q`;
const REG_ID = `reg_${"C".repeat(21)}Q`;
const DEV_ID = "d_0123456789abcdef0123456789abcdef";
const SCOPE_KEY = "a".repeat(64);
const TOKEN_VER = "b".repeat(64);
const SUB_MSG = `bgs_${"m".repeat(32)}`;
const SUB_MENTION = `bgs_${"n".repeat(32)}`;
const DELIV_GROUP = `bgd_${"d".repeat(32)}`;
const EVT_GROUP = makeBotGroupPushEventId(NODE_ID, GROUP_SHARED, "bot/group-mention", "msg:m1", sha256Hex);

function makeMemoryStorage() {
  const map = new Map();
  return {
    get: async (key) => map.get(key) ?? null,
    set: async (key, value) => { map.set(key, value); },
    remove: async (key) => { map.delete(key); },
  };
}

function makeNativeHarness() {
  const listeners = new Map();
  let foreground = false;
  let state = {
    status: "ready",
    notificationStatus: "enabled",
    milestoneStatus: "enabled",
    backgroundRestricted: false,
    scopeKey: null,
    token: "fcm-token-test-0001",
    tokenVersion: TOKEN_VER,
    generationFloor: 10,
    preparedChannelGeneration: null,
    activeChannelGeneration: 10,
    preferences: [],
    botPreferences: [],
    groupPreferences: [],
  };
  let lastDisplay = null;
  let opens = [];
  const claimed = new Set();
  const displayCalls = [];
  const acked = [];

  const native = {
    addListener(name, listener) {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
      return { remove: () => {} };
    },
    emit(name, payload) {
      for (const fn of listeners.get(name) ?? []) fn(payload);
    },
    getState: async () => structuredClone(state),
    requestToken: async () => structuredClone(state),
    refreshToken: async () => structuredClone(state),
    setScope(scope) {
      state.scopeKey = scope?.scopeKey ?? null;
      if (!scope) {
        state.groupPreferences = [];
        state.botPreferences = [];
        lastDisplay = null;
      }
      return true;
    },
    prepareChannel: () => true,
    bindChannel: () => true,
    retireChannel: () => true,
    setPreferenceIntent: () => true,
    applyPreference: () => true,
    retireEvent: () => true,
    setAppForeground(next) { foreground = next; },
    isAppForeground: () => foreground,
    setDisplayPreferences(scopeKey, privacyMode, targetLabels) {
      if (state.scopeKey !== scopeKey) return false;
      lastDisplay = { scopeKey, privacyMode, targetLabels: { ...targetLabels } };
      displayCalls.push(lastDisplay);
      return true;
    },
    setGroupPreferenceIntent(scopeKey, nodeId, groupId, shared, revision, kinds) {
      if (state.scopeKey !== scopeKey) return false;
      state.groupPreferences = [
        ...state.groupPreferences.filter(p => p.nodeId !== nodeId || p.groupId !== groupId || p.shared !== shared),
        { nodeId, groupId, shared, revision, kinds: [...kinds], synced: false },
      ];
      return true;
    },
    applyGroupPreference(scopeKey, _gen, nodeId, groupId, shared, revision, subscriptions) {
      if (state.scopeKey !== scopeKey) return false;
      const idx = state.groupPreferences.findIndex(
        p => p.nodeId === nodeId && p.groupId === groupId && p.shared === shared && p.revision === revision,
      );
      if (idx < 0 || subscriptions.length < 0) return false;
      state.groupPreferences[idx] = { ...state.groupPreferences[idx], synced: true };
      return true;
    },
    retireGroupEvent: () => true,
    matchesGroupOpen(scopeKey, deliveryId, nodeId, groupId, shared, kind, eventId) {
      return scopeKey === state.scopeKey
        && deliveryId === DELIV_GROUP
        && nodeId === NODE_ID
        && groupId === GROUP_SHARED
        && shared === true
        && kind === "bot/group-mention"
        && eventId === EVT_GROUP;
    },
    claimOnlineEvent(scopeKey, targetKey, eventId) {
      if (scopeKey !== state.scopeKey) return false;
      const key = `${scopeKey}:${targetKey}:${eventId}`;
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
    drainOpens: async () => [...opens],
    ackOpen: async (id) => {
      acked.push(id);
      opens = opens.filter(o => o.deliveryId !== id);
      return true;
    },
  };

  return { native, displayCalls, acked, setOpens: (next) => { opens = next; }, claimed };
}

function makeAccountHarness() {
  const prefCalls = [];
  return {
    prefCalls,
    getPushCapabilities: async () => ({
      ok: true,
      value: { schemaVersion: 1, capabilities: [PUSH_CAPABILITY], providers: ["fcm"] },
    }),
    getHostPushStatus: async () => ({
      ok: true,
      value: { schemaVersion: 1, hostAvailable: false, channelGeneration: 10, channelActive: true, channelState: "active" },
    }),
    updatePushChannel: async () => ({ ok: true, value: { schemaVersion: 1, active: true, channelGeneration: 10 } }),
    updatePushPreferences: async () => ({ ok: true, value: { schemaVersion: 1, revision: 1, subscriptions: [] } }),
    resolvePushDelivery: async () => ({ ok: false, status: 404, code: "resource/not-found", recoverable: false }),
    getBotGroupPushStatus: async () => ({
      ok: true,
      value: { schemaVersion: 1, nodeAvailable: true, channelGeneration: 10, channelActive: true, channelState: "active" },
    }),
    setBotGroupPushPreferences: async (input) => {
      prefCalls.push(input);
      const subscriptions = input.kinds.map(kind => ({
        kind,
        subscriptionId: kind === "bot/group-mention" ? SUB_MENTION : SUB_MSG,
      }));
      return { ok: true, value: { schemaVersion: 1, revision: input.revision, subscriptions } };
    },
    resolveBotPush: async (_regId, deliveryId) => {
      if (deliveryId !== DELIV_GROUP) {
        return { ok: false, status: 404, code: "resource/not-found", recoverable: false };
      }
      return {
        ok: true,
        value: {
          schemaVersion: 1,
          targetKind: "group",
          nodeId: NODE_ID,
          groupId: GROUP_SHARED,
          shared: true,
          kind: "bot/group-mention",
          eventId: EVT_GROUP,
          expiresAt: Date.now() + 30_000,
        },
      };
    },
  };
}

test("PlatformPush syncs foreground flag, display preferences, group preferences, and bgd_ open routing", async () => {
  const harness = makeNativeHarness();
  const account = makeAccountHarness();
  const scope = {
    scopeKey: SCOPE_KEY,
    deviceId: DEV_ID,
    accountId: ACC_ME,
    loginSessionId: "ls_test_01",
    registrationId: REG_ID,
    registrationEpoch: 1,
    absoluteExpiresAt: Date.now() + 3_600_000,
    platformId: "plat_test",
    platformOrigin: "https://platform.example.com",
  };
  const push = new PlatformPush({
    native: harness.native,
    account,
    admission: () => ({ scope, hosts: new Map(), routeReady: false }),
  });

  const fgEvents = [];
  push.observeForegroundEvents((event) => fgEvents.push(event));
  push.setForeground(true);
  assert.equal(harness.native.isAppForeground(), true);

  await new Promise(r => setTimeout(r, 20));
  assert.equal(push.syncDisplayPreferences("source", { [groupTargetKey(NODE_ID, GROUP_SHARED, true)]: "研发群" }), true);
  assert.equal(push.syncDisplayPreferences("source", { [groupTargetKey(NODE_ID, GROUP_SHARED, true)]: "研发群" }), true);
  assert.equal(harness.displayCalls.length, 1, "unchanged display prefs should be cached");

  // Shared group rejects confirm-request preference.
  assert.equal(await push.syncGroupPreferences(NODE_ID, GROUP_SHARED, true, ["bot/group-confirm-request"]), false);
  assert.equal(await push.syncGroupPreferences(NODE_ID, GROUP_SHARED, true, ["bot/group-message", "bot/group-mention"]), true);
  assert.equal(account.prefCalls.length, 1);

  // Foreground FCM event forwards cleanly.
  harness.native.emit("onPushForegroundEvent", {
    deliveryId: DELIV_GROUP,
    eventId: EVT_GROUP,
    targetId: groupTargetKey(NODE_ID, GROUP_SHARED, true),
    targetKind: "group",
    kind: "bot/group-mention",
    expiresAt: Date.now() + 30_000,
  });
  assert.equal(fgEvents.length, 1);
  assert.equal(fgEvents[0].targetKind, "group");

  // bgd_ notification tap resolves cleanly via observeGroupOpens without waiting for Tailscale routeReady.
  const opened = [];
  push.observeGroupOpens(
    (target) => opened.push(target),
    () => assert.fail("unexpected group open failure"),
  );
  harness.setOpens([{
    deliveryId: DELIV_GROUP,
    scopeKey: SCOPE_KEY,
    expiresAt: Date.now() + 30_000,
    targetKind: "group",
  }]);
  push.schedule();
  await new Promise(r => setTimeout(r, 40));
  assert.equal(opened.length, 1);
  assert.equal(opened[0].targetKind, "group");
  assert.equal(opened[0].groupId, GROUP_SHARED);
  assert.equal(opened[0].shared, true);
  assert.deepEqual(harness.acked, [DELIV_GROUP]);

  // Atomic online/FCM dedup prevents double popup.
  assert.equal(push.claimOnlineEvent(groupTargetKey(NODE_ID, GROUP_SHARED, true), EVT_GROUP), true);
  assert.equal(push.claimOnlineEvent(groupTargetKey(NODE_ID, GROUP_SHARED, true), EVT_GROUP), false);

  // Invalidate clears scope and display digest.
  push.invalidate();
  assert.equal(push.syncDisplayPreferences("hidden", {}), false);
});

test("NotificationCenter accepts alreadyClaimedByNative foreground FCM once and blocks duplicates", async () => {
  const prefs = createNotificationPrefsStore(makeMemoryStorage());
  await prefs.setScope({ platformOrigin: "https://platform.example.com", accountId: ACC_ME });
  const center = createNotificationCenter({
    prefs,
    claimEventId: () => false, // Simulate native ledger already claiming the FCM eventId.
  });
  center.setAppForeground(true);

  const signal = {
    eventId: EVT_GROUP,
    domain: "bot-group",
    kind: "bot/group-mention",
    targetKey: groupTargetKey(NODE_ID, GROUP_SHARED, true),
    sourceLabel: "研发协作群",
    urgent: true,
    mentioned: true,
    occurredAt: Date.now(),
    alreadyClaimedByNative: true,
    destination: { kind: "bot-group", nodeId: NODE_ID, groupId: GROUP_SHARED, shared: true },
  };
  const first = center.ingest(signal);
  assert.equal(first.action, "banner");
  const dup = center.ingest(signal);
  assert.equal(dup.action, "dropped");
  assert.equal(dup.reason, "duplicate");
});

test("D3 navigation refuses offline cache for shared groups with exact toast copy", async () => {
  const toasts = [];
  let wentHome = false;
  const adapters = {
    isScopeCurrent: () => true,
    openDshSession: async () => "offline-unavailable",
    openDshPending: async () => "offline-unavailable",
    openBotChat: async () => "offline-unavailable",
    openBotConfirm: async () => "offline-unavailable",
    openBotGroup: async (dest) => dest.shared ? "offline-cache" : "offline-cache",
    openOfflineCache: async () => true,
    openDshHostHome: () => {},
    openBotMainThread: () => {},
    goHome: () => { wentHome = true; },
    showToast: (t) => toasts.push(t),
    onOpened: () => {},
  };

  const sharedRes = await executeNotificationNavigation(
    { kind: "bot-group", nodeId: NODE_ID, groupId: GROUP_SHARED, shared: true },
    adapters,
  );
  assert.equal(sharedRes.status, "offline-unavailable");
  assert.equal(sharedRes.toast.text, "节点离线，暂无法查看协作群");
  assert.equal(wentHome, false);

  const personalRes = await executeNotificationNavigation(
    { kind: "bot-group", nodeId: NODE_ID, groupId: GROUP_PERSONAL, shared: false },
    adapters,
  );
  assert.equal(personalRes.status, "opened-cache");
});

test("BotGroupStore D1 signals suppress shared Bot replies and emit human/mention/personal events", () => {
  const signals = [];
  const store = new BotGroupStore({
    account: { getAuthorizedSession: () => null },
    crypto: {},
    publicTransport: {},
    pinnedTransport: {},
    cache: {},
    sha256Hex,
    onGroupNotificationSignal: (evt) => signals.push(evt),
  });

  const sharedActive = {
    nodeId: NODE_ID,
    groupId: GROUP_SHARED,
    shared: true,
    accountId: ACC_ME,
    state: "online",
  };
  // Bot non-@me message and chain terminal in shared group MUST stay silent.
  store.emitGroupNotificationSignal(sharedActive, {
    t: "bot/group/message/created",
    groupId: GROUP_SHARED,
    message: { messageId: "m_bot", senderKind: "bot", senderId: "bot_1", createdAt: 1_000, mentions: [] },
  });
  store.emitGroupNotificationSignal(sharedActive, {
    t: "bot/group/chain/terminal",
    groupId: GROUP_SHARED,
    chainId: "ch_1",
    seq: 2,
    status: "completed",
    finishedAt: 2_000,
  });
  // Human self message stays silent.
  store.emitGroupNotificationSignal(sharedActive, {
    t: "bot/group/message/created",
    groupId: GROUP_SHARED,
    message: { messageId: "m_self", senderKind: "account", senderId: ACC_ME, createdAt: 2_500, mentions: [] },
  });
  assert.equal(signals.length, 0);

  // Peer human message mentioning me emits bot/group-mention (urgent=true).
  store.emitGroupNotificationSignal(sharedActive, {
    t: "bot/group/message/created",
    groupId: GROUP_SHARED,
    pushEventId: EVT_GROUP,
    message: { messageId: "m_peer", senderKind: "account", senderId: ACC_PEER, createdAt: 3_000, mentions: [ACC_ME] },
  });
  assert.equal(signals.length, 1);
  assert.equal(signals[0].kind, "bot/group-mention");
  assert.equal(signals[0].eventId, EVT_GROUP);
  assert.equal(signals[0].urgent, true);

  // Personal group chain terminal, confirm request, and confirm closed emit & revoke cleanly.
  const personalActive = {
    nodeId: NODE_ID,
    groupId: GROUP_PERSONAL,
    shared: false,
    accountId: ACC_ME,
    state: "online",
  };
  store.emitGroupNotificationSignal(personalActive, {
    t: "bot/group/chain/terminal",
    groupId: GROUP_PERSONAL,
    chainId: "ch_p1",
    seq: 3,
    status: "completed",
    finishedAt: 4_000,
  });
  store.emitGroupNotificationSignal(personalActive, {
    t: "bot/group/confirm/request",
    groupId: GROUP_PERSONAL,
    chainId: "ch_p2",
    seq: 4,
    confirmation: { confirmId: "cfm_p1", createdAt: 4_500, expiresAt: 64_500 },
  });
  store.emitGroupNotificationSignal(personalActive, {
    t: "bot/group/confirm/closed",
    groupId: GROUP_PERSONAL,
    chainId: "ch_p2",
    seq: 5,
    confirmId: "cfm_p1",
  });
  assert.equal(signals.length, 4);
  assert.equal(signals[1].kind, "bot/group-message");
  assert.equal(signals[1].shared, false);
  assert.equal(signals[2].kind, "bot/group-confirm-request");
  assert.equal(signals[2].urgent, true);
  assert.equal(signals[3].action, "revoke");
  assert.equal(signals[3].eventId, signals[2].eventId);
});

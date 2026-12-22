import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createNotificationCenter } from "../src/store/notification-center.ts";
import { createNotificationPrefsStore } from "../src/store/notification-prefs.ts";
import { PlatformBackground } from "../src/store/platform-background.ts";
import { decideHeadlessStartFromTaskData } from "../src/native/platform-notification-runtime.ts";
import { parseEventNotificationDestination } from "../src/store/notification-navigation.ts";

function createMemoryStore() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
    async keys(prefix = "") { return [...map.keys()].filter(k => k.startsWith(prefix)); },
  };
}

const identity = { platformId: "platform", platformOrigin: "https://local.example", accountId: "account", registrationId: "registration" };
const off = { enabled: false, running: false, status: "off", userStopped: false };
const running = { ...off, enabled: true, running: true, status: "running" };
const disabledByUser = { ...off, status: "stopped", reason: "userStopped", userStopped: true };

test("PlatformBackground runs pure events mode without DSH hosts or Tailscale overlay", async t => {
  let system = off;
  let notify;
  const requests = [];
  let admission = {
    identity,
    loginSessionId: "login",
    registrationEpoch: 1,
    overlayReady: false,
    eventsEnabled: true,
    eventsConnected: false,
    hosts: [],
  };
  const background = new PlatformBackground({
    admission: () => admission,
    legacyTurnResults: () => false,
    preferences: {
      read: async () => ({ backgroundEnabled: false, reminders: null }),
      update: async (_scope, patch) => ({ backgroundEnabled: patch.backgroundEnabled ?? false, reminders: null }),
    },
    service: {
      async read() { return system; },
      subscribe(listener) { notify = listener; return () => {}; },
      async sync(intent) {
        requests.push(intent);
        if (!intent.enabled) return system = off;
        if (system.userStopped && !intent.userInitiated) return system;
        return system = running;
      },
    },
    hold() {
      throw new Error("pure events mode must never dial DSH hosts");
    },
  });
  t.after(() => { background.setForeground(false); admission = null; background.invalidate(); });

  background.setForeground(true);
  await setImmediate();
  assert.equal(background.getSnapshot().service?.running, true);
  assert.equal(background.getSnapshot().enabledCount, 0);
  assert.equal(background.getSnapshot().eventsEnabled, true);
  assert.equal(requests.at(-1).mode, "events");
  assert.equal(requests.at(-1).eventsEnabled, true);
  assert.equal(requests.at(-1).eventsConnected, false);
  assert.equal(requests.at(-1).anchor, null);

  admission = { ...admission, eventsConnected: true };
  background.schedule();
  await setImmediate();
  assert.equal(requests.at(-1).eventsConnected, true);

  // User stop fences pure events mode until explicit resume.
  system = disabledByUser;
  notify(system);
  await setImmediate();
  assert.equal(await background.resume(), true);
  await setImmediate();
  assert.equal(requests.some(r => r.mode === "events" && r.userInitiated && r.enabled), true);

  // Disabling events with zero hosts stops the foreground service.
  admission = { ...admission, eventsEnabled: false, eventsConnected: false };
  background.schedule();
  await setImmediate();
  assert.equal(requests.at(-1).enabled, false);
});

test("notification-prefs persists backgroundEventsEnabled per account and defaults to false", async () => {
  const storage = createMemoryStore();
  const prefs = createNotificationPrefsStore(storage);
  assert.equal(prefs.getSnapshot().backgroundEventsEnabled, false);

  await prefs.setScope({ platformOrigin: "https://a.example", accountId: "acc_1" });
  assert.equal(prefs.getSnapshot().backgroundEventsEnabled, false);
  prefs.setBackgroundEventsEnabled(true);
  await prefs.flush();

  await prefs.setScope({ platformOrigin: "https://a.example", accountId: "acc_2" });
  assert.equal(prefs.getSnapshot().backgroundEventsEnabled, false);

  await prefs.setScope({ platformOrigin: "https://a.example", accountId: "acc_1" });
  assert.equal(prefs.getSnapshot().backgroundEventsEnabled, true);
});

test("decideHeadlessStartFromTaskData accepts fresh events mode and still rejects untagged/stale tasks", () => {
  assert.deepEqual(
    decideHeadlessStartFromTaskData({
      platformMarker: "CONFIGURED",
      mode: "events",
      eventsLoginFresh: true,
      eventsLoginKey: "login-hash-123",
    }),
    { proceed: true, reason: "current" },
  );
  assert.deepEqual(
    decideHeadlessStartFromTaskData({
      platformMarker: "CONFIGURED",
      mode: "events",
      eventsLoginFresh: false,
      eventsLoginKey: "login-hash-123",
    }),
    { proceed: false, reason: "stale-boot" },
  );
  assert.deepEqual(
    decideHeadlessStartFromTaskData({
      platformMarker: "CONFIGURED",
      mode: "events",
      eventsLoginFresh: true,
    }),
    { proceed: false, reason: "untagged-when-configured" },
  );
  assert.deepEqual(
    decideHeadlessStartFromTaskData({ platformMarker: "CONFIGURED" }),
    { proceed: false, reason: "untagged-when-configured" },
  );
});

test("parseEventNotificationDestination validates all coordinates and rejects unsafe payloads", () => {
  const valid = [
    { kind: "dsh-session", hostId: "h_1", sessionId: "s_1" },
    { kind: "dsh-pending", hostId: "h_1", sessionId: "s_1", pendingId: "p_1", pendingKind: "approval" },
    { kind: "bot-chat", nodeId: "bn_1", botId: "b_1", threadId: "t_1" },
    { kind: "bot-confirm", nodeId: "bn_1", botId: "b_1", confirmId: "c_1", threadId: "t_1" },
    { kind: "bot-group", nodeId: "bn_1", groupId: "g_1", shared: false, confirmId: "c_1" },
    { kind: "bot-group", nodeId: "bn_1", groupId: "g_2", shared: true },
  ];
  for (const item of valid) {
    assert.deepEqual(parseEventNotificationDestination(item), item);
  }
  assert.equal(parseEventNotificationDestination({ kind: "bot-group", nodeId: "bn_1", groupId: "g_2", shared: true, confirmId: "c_1" }), null);
  assert.equal(parseEventNotificationDestination({ kind: "dsh-session", hostId: "bad\n", sessionId: "s_1" }), null);
  assert.equal(parseEventNotificationDestination({ kind: "unknown" }), null);
});

test("NotificationCenter tags replay background alerts with aggregated metadata and signal source", async () => {
  const alerts = [];
  const prefs = createNotificationPrefsStore(createMemoryStore());
  await prefs.setScope({ platformOrigin: "https://a.example", accountId: "acc_1" });
  const center = createNotificationCenter({
    prefs,
    now: () => 1_000,
    initialAppForeground: false,
    onBackgroundAlert: (presentation, signal, meta) => {
      alerts.push({ presentation, signal, meta });
    },
  });

  center.ingestReplayBatch([
    {
      eventId: "bpe_msg_1",
      domain: "bot",
      kind: "bot/turn-ended",
      targetKey: "bot:bn_1:b_1",
      sourceLabel: "助手",
      urgent: false,
      occurredAt: 900,
      expiresAt: 10_000,
      source: "app-events",
      destination: { kind: "bot-chat", nodeId: "bn_1", botId: "b_1" },
    },
    {
      eventId: "bpe_cfm_1",
      domain: "bot",
      kind: "bot/confirm-request",
      targetKey: "bot:bn_1:b_1",
      sourceLabel: "助手",
      urgent: true,
      occurredAt: 950,
      expiresAt: 10_000,
      source: "app-events",
      destination: { kind: "bot-confirm", nodeId: "bn_1", botId: "b_1", confirmId: "c_1" },
    },
    {
      eventId: "bge_cfm_2",
      domain: "bot-group",
      kind: "bot/group-confirm-request",
      targetKey: "group:bn_1:g_1",
      sourceLabel: "研究群",
      urgent: true,
      occurredAt: 980,
      expiresAt: 10_000,
      source: "app-events",
      destination: { kind: "bot-group", nodeId: "bn_1", groupId: "g_1", shared: false, confirmId: "c_2" },
    },
  ]);

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].signal.source, "app-events");
  assert.equal(alerts[0].meta?.aggregated, true);
  assert.equal(alerts[0].meta?.aggregatedCount, 2);
  assert.match(alerts[0].presentation.title, /有 2 项待审批\/确认待处理/);
});

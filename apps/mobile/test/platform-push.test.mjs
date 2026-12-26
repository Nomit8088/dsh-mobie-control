import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { PlatformPush } from "../src/store/platform-push.ts";

const host = "fixture-host";
const other = "fixture-other";
const scope = { scopeKey: "fixture-login", registrationId: "fixture-registration" };
const enabled = { backgroundEnabled: false, pushEnabled: true, reminders: { enabled: true, kinds: ["approval"] } };
const disabled = { ...enabled, pushEnabled: false };
const ok = value => ({ ok: true, value });
const channel = { schemaVersion: 1, hostAvailable: true, channelActive: false, channelState: "missing", channelGeneration: null };

function fixture(t, options = {}) {
  let admission = { scope, hosts: new Map([[host, enabled]]), routeReady: true };
  let tokenVersion = "token-version";
  let generationFloor = 0;
  let preparedChannelGeneration = options.prepared ?? null;
  let activeChannelGeneration = options.active ?? null;
  let scopeKey = null;
  let opens = options.opens ?? [];
  const calls = [];
  const preferences = new Map(options.preferences ?? []);
  const botPreferences = new Map(options.botPreferences ?? []);
  const native = {
    addListener() { return { remove() {} }; },
    setScope(value) { scopeKey = value?.scopeKey ?? null; calls.push(["scope", scopeKey]); return true; },
    async getState() {
      return { status: options.status ?? "ready", notificationStatus: "enabled", scopeKey,
        token: "fake-provider-token", tokenVersion, generationFloor, preparedChannelGeneration,
        activeChannelGeneration, preferences: [...preferences.values()], botPreferences: [...botPreferences.values()] };
    },
    prepareChannel(key, version, generation) {
      if (key !== scopeKey || version !== tokenVersion) return false;
      generationFloor = preparedChannelGeneration = generation;
      calls.push(["prepare", generation]);
      return true;
    },
    bindChannel(key, version, generation) {
      if (key !== scopeKey || version !== tokenVersion || generation !== preparedChannelGeneration) return false;
      activeChannelGeneration = generation;
      preparedChannelGeneration = null;
      calls.push(["bind", generation]);
      return true;
    },
    retireChannel(key, generation) {
      if (key !== scopeKey || generation !== (activeChannelGeneration ?? preparedChannelGeneration)) return false;
      activeChannelGeneration = preparedChannelGeneration = null;
      calls.push(["retire", generation]);
      return true;
    },
    setPreferenceIntent(key, hostId, revision, kinds) {
      if (key !== scopeKey || revision <= (preferences.get(hostId)?.revision ?? 0)) return false;
      preferences.set(hostId, { hostId, revision, kinds, synced: false });
      calls.push(["intent", hostId, kinds]);
      return true;
    },
    applyPreference(key, generation, hostId, revision, subscriptions) {
      const preference = preferences.get(hostId);
      if (key !== scopeKey || generation !== activeChannelGeneration || revision !== preference?.revision) return false;
      preferences.set(hostId, { ...preference, synced: true });
      calls.push(["apply", hostId, subscriptions]);
      return true;
    },
    setBotPreferenceIntent(key, nodeId, botId, revision, kinds) {
      const id = `${nodeId}:${botId}`;
      if (key !== scopeKey || revision <= (botPreferences.get(id)?.revision ?? 0)) return false;
      botPreferences.set(id, { nodeId, botId, revision, kinds: [...kinds], synced: false });
      calls.push(["bot-intent", id, [...kinds]]);
      return true;
    },
    applyBotPreference(key, generation, nodeId, botId, revision, subscriptions) {
      const id = `${nodeId}:${botId}`;
      const preference = botPreferences.get(id);
      if (key !== scopeKey || generation !== activeChannelGeneration || revision !== preference?.revision) return false;
      botPreferences.set(id, { ...preference, synced: true });
      calls.push(["bot-apply", id, subscriptions]);
      return true;
    },
    async refreshToken(key, version) {
      if (key === scopeKey && version === tokenVersion) {
        calls.push(["refresh", version]);
        tokenVersion = "new-token-version";
        activeChannelGeneration = preparedChannelGeneration = null;
      }
      return this.getState();
    },
    async drainOpens() { return opens; },
    async ackOpen(deliveryId) { opens = opens.filter(item => item.deliveryId !== deliveryId); return true; },
  };
  const account = {
    getPushCapabilities: async () => ok({ capabilities: ["push/v1"], providers: ["fcm"] }),
    getHostPushStatus: async () => ok(channel),
    updatePushChannel: async input => {
      calls.push(["channel", input.action]);
      return ok({ channelGeneration: input.channelGeneration, active: input.action === "bind" });
    },
    updatePushPreferences: async input => {
      calls.push(["preferences", input.hostId, input.kinds]);
      return ok({ revision: input.revision, subscriptions: input.kinds.map(kind => ({ kind, subscriptionId: `sub:${kind}` })) });
    },
    setBotPushPreferences: async input => {
      calls.push(["bot-preferences", input.nodeId, input.botId, input.kinds]);
      return ok({ revision: input.revision, subscriptions: input.kinds.map(kind => ({ kind, subscriptionId: `bps:${kind}` })) });
    },
    ...options.account,
  };
  const runtime = new PlatformPush({ native, account, admission: () => admission });
  const replace = value => { admission = value; };
  t.after(() => { runtime.setForeground(false); replace(null); runtime.invalidate(); });
  return { runtime, calls, preferences, replace, native };
}

test("turning off locally while an enable is in flight blocks the late acknowledgement", async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { runtime, replace, preferences, calls } = fixture(t, { account: {
    updatePushPreferences: input => {
      started.resolve();
      return pending.promise.then(() => ok({ revision: input.revision, subscriptions: [{ kind: "approval/request", subscriptionId: "sub" }] }));
    },
  } });
  runtime.setForeground(true);
  await started.promise;
  replace({ scope, hosts: new Map([[host, disabled], [other, undefined]]), routeReady: true });
  await runtime.applyLocalIntents();
  assert.deepEqual(preferences.get(host).kinds, []);
  pending.resolve();
  await setImmediate();
  assert.ok(!calls.some(([action]) => action === "apply"));
});

test("unsupported and stale per-host availability never presents an active channel for that host", async t => {
  const { runtime, calls } = fixture(t, { account: { getHostPushStatus: async () => ok({ ...channel, hostAvailable: false }) } });
  runtime.setForeground(true);
  await setImmediate();
  assert.equal(runtime.getSnapshot().hosts.get(host), "unsupported");
  assert.ok(!calls.some(([action]) => action === "prepare"));
});

test("permanently invalid remote token retires the matching native channel before retry", async t => {
  const { runtime, calls, native } = fixture(t, { active: 81, account: {
    getHostPushStatus: async () => ok({ ...channel, channelState: "invalid-token", channelGeneration: 81 }),
  } });
  runtime.setForeground(true);
  await setImmediate();
  assert.ok(calls.some(([action, version]) => action === "refresh" && version === "token-version"));
  assert.equal((await native.getState()).activeChannelGeneration, null);
});

test("an opaque click resolved after logout never opens a conversation", async t => {
  const pending = Promise.withResolvers();
  const dispatch = Promise.withResolvers();
  const opened = [];
  const { runtime, replace } = fixture(t, { opens: [{ scopeKey: scope.scopeKey, deliveryId: "opaque", expiresAt: Date.now() + 15_000 }],
    account: { resolvePushDelivery: () => { dispatch.resolve(); return pending.promise; } },
  });
  runtime.observeOpens(value => opened.push(value), () => assert.fail("old login displayed an error"));
  runtime.setForeground(true);
  await dispatch.promise;
  replace(null);
  assert.equal(runtime.invalidate(), true);
  pending.resolve(ok({ hostId: host, kind: "session/turn-ended", sessionId: "S", expiresAt: Date.now() + 1000 }));
  await setImmediate();
  assert.deepEqual(opened, []);
});

test("bot-only syncBotPreferences binds a missing channel through reconcile and applies merged intent", async t => {
  const { runtime, replace, calls } = fixture(t, { active: null });
  replace({ scope, hosts: new Map(), routeReady: false });
  runtime.setForeground(true);
  await setImmediate();
  await setImmediate();
  assert.equal(await runtime.syncBotPreferences("node_1", "bot_1", ["bot/confirm-request"]), true);
  assert.equal(runtime.getSnapshot().status, "syncing");
  for (let i = 0; i < 6; i++) await setImmediate();
  assert.ok(calls.some(([action]) => action === "prepare"));
  assert.ok(calls.some(([action, kind]) => action === "channel" && kind === "bind"));
  assert.ok(calls.some(([action, id, kinds]) => action === "bot-intent" && id === "node_1:bot_1" && kinds[0] === "bot/confirm-request"));
  assert.ok(calls.some(([action, id]) => action === "bot-apply" && id === "node_1:bot_1"));
  assert.equal(runtime.getSnapshot().status, "active");
});

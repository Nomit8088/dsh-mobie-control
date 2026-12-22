/**
 * M4 Bot push orchestration tests (`PlatformPush`):
 *  - `bpd_` Bot push opens resolve via `POST /api/v1/app/bot-push/resolve` even when
 *    `routeReady: false` (pure Bot users without Tailscale);
 *  - DSH `pd_` opens remain gated on `routeReady: true` and never cross-route to Bot listener;
 *  - Revoked/invalidated scope suppresses navigation callbacks;
 *  - `retireBotEvent` and `syncBotPreferences` respect the installed native scope.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import { BOT_CAP_DSH_DISPATCH, BOT_CAP_TASK_PUSH } from "@dsh-mobile/protocol";
import { PlatformPush } from "../src/store/platform-push.ts";

const ok = value => ({ ok: true, value });

function createPushFixture(t, options = {}) {
  const scope = { scopeKey: "scope_bot_1", registrationId: "reg_bot_1" };
  let admission = {
    scope,
    hosts: options.hosts ?? new Map(),
    routeReady: options.routeReady ?? false,
  };
  let scopeKey = null;
  let activeChannelGeneration = options.activeChannelGeneration !== undefined ? options.activeChannelGeneration : 1;
  let preparedChannelGeneration = options.preparedChannelGeneration ?? null;
  let generationFloor = activeChannelGeneration ?? 0;
  let opens = [...(options.opens ?? [])];
  const calls = [];
  const botPreferences = new Map(
    (options.initialBotPreferences ?? []).map(pref => [`${pref.nodeId}:${pref.botId}`, { ...pref, kinds: [...pref.kinds] }]),
  );

  const native = {
    addListener() { return { remove() {} }; },
    setScope(value) {
      scopeKey = value?.scopeKey ?? null;
      calls.push(["setScope", scopeKey]);
      return true;
    },
    async getState() {
      return {
        status: "ready",
        notificationStatus: "enabled",
        milestoneStatus: "enabled",
        ...(options.taskPush ? { taskPush: true } : {}),
        scopeKey,
        token: "fcm-token-1",
        tokenVersion: "v1",
        generationFloor,
        preparedChannelGeneration,
        activeChannelGeneration,
        preferences: [],
        botPreferences: [...botPreferences.values()],
      };
    },
    prepareChannel(key, version, generation) {
      if (key !== scopeKey || version !== "v1") return false;
      generationFloor = preparedChannelGeneration = generation;
      calls.push(["prepareChannel", generation]);
      return true;
    },
    bindChannel(key, version, generation) {
      if (key !== scopeKey || version !== "v1" || generation !== preparedChannelGeneration) return false;
      activeChannelGeneration = generation;
      preparedChannelGeneration = null;
      calls.push(["bindChannel", generation]);
      return true;
    },
    retireChannel() { return true; },
    setPreferenceIntent() { return true; },
    applyPreference() { return true; },
    setBotPreferenceIntent(key, nodeId, botId, revision, kinds) {
      if (key !== scopeKey) return false;
      botPreferences.set(`${nodeId}:${botId}`, { nodeId, botId, revision, kinds: [...kinds], synced: false });
      calls.push(["setBotPreferenceIntent", nodeId, botId, revision, [...kinds]]);
      return true;
    },
    applyBotPreference(key, generation, nodeId, botId, revision, subscriptions) {
      if (key !== scopeKey || generation !== activeChannelGeneration) return false;
      const existing = botPreferences.get(`${nodeId}:${botId}`);
      if (!existing || existing.revision !== revision) return false;
      botPreferences.set(`${nodeId}:${botId}`, { ...existing, synced: true });
      calls.push(["applyBotPreference", nodeId, botId, subscriptions]);
      return true;
    },
    matchesBotOpen: () => true,
    retireEvent(key, hostId, eventId) { calls.push(["retireEvent", key, hostId, eventId]); },
    retireBotEvent(key, nodeId, botId, eventId) { calls.push(["retireBotEvent", key, nodeId, botId, eventId]); },
    async refreshToken() { return this.getState(); },
    async drainOpens() { return [...opens]; },
    async ackOpen(deliveryId) {
      calls.push(["ackOpen", deliveryId]);
      opens = opens.filter(item => item.deliveryId !== deliveryId);
      return true;
    },
  };

  const account = {
    getPushCapabilities: async () => ok({ capabilities: ["push/v1"], providers: ["fcm"] }),
    getHostPushStatus: async () => ok({ schemaVersion: 1, hostAvailable: false, channelActive: true, channelState: "active", channelGeneration: 1 }),
    updatePushChannel: async input => {
      calls.push(["updatePushChannel", input.action, input.channelGeneration]);
      return ok({ channelGeneration: input.channelGeneration, active: input.action === "bind" });
    },
    updatePushPreferences: async () => ok({ revision: 1, subscriptions: [] }),
    resolvePushDelivery: async (_registrationId, deliveryId) => {
      calls.push(["resolveDsh", deliveryId]);
      return ok({ schemaVersion: 1, hostId: "host_1", sessionId: "sess_1", kind: "approval/request", eventId: "pe_1", pendingId: "p1", expiresAt: Date.now() + 60_000 });
    },
    resolveBotPush: async (_registrationId, deliveryId) => {
      calls.push(["resolveBot", deliveryId]);
      if (options.resolveBotFailure) return options.resolveBotFailure;
      return ok({
        schemaVersion: 1,
        targetKind: "bot",
        deliveryId,
        eventId: "bpe_01",
        nodeId: "node_alpha",
        botId: "research",
        threadId: "thr_main",
        kind: "bot/confirm-request",
        confirmId: "cfm_1",
        turnId: "turn_1",
        expiresAt: Date.now() + 60_000,
      });
    },
    getBotPushStatus: async (_registrationId, _nodeId, _botId, _signal, probe) => {
      calls.push(["getBotPushStatus", probe === true]);
      return ok({
        schemaVersion: 1,
        nodeAvailable: true,
        taskPush: probe === true,
        channelGeneration: activeChannelGeneration,
        channelState: activeChannelGeneration ? "active" : "missing",
        channelActive: !!activeChannelGeneration,
      });
    },
    setBotPushPreferences: async input => {
      calls.push(["setBotPushPreferences", input.nodeId, input.botId, input.kinds, input.revision]);
      return ok({
        schemaVersion: 1,
        nodeId: input.nodeId,
        botId: input.botId,
        revision: input.revision,
        subscriptions: input.kinds.map(kind => ({ kind, subscriptionId: `bps_${kind}` })),
      });
    },
  };

  const push = new PlatformPush({ native, account, admission: () => admission, botContext: options.botContext });
  t.after(() => { push.setForeground(false); admission = null; push.invalidate(); });
  return { push, calls, botPreferences, getActiveChannel: () => activeChannelGeneration, setAdmission: next => { admission = next; }, pushOpen: item => opens.push(item) };
}

test("Bot push bpd_ open resolves and navigates without Tailscale (routeReady: false) while DSH pd_ waits", async t => {
  const future = Date.now() + 60_000;
  const { push, calls } = createPushFixture(t, {
    routeReady: false,
    opens: [
      { deliveryId: "bpd_001", eventId: "bpe_001", targetKind: "bot", nodeId: "node_alpha", botId: "research", kind: "bot/confirm-request", scopeKey: "scope_bot_1", expiresAt: future },
      { deliveryId: "pd_001", eventId: "pe_001", targetKind: "host", hostId: "host_1", kind: "approval/request", scopeKey: "scope_bot_1", expiresAt: future },
    ],
  });

  const botOpened = [];
  const dshOpened = [];
  push.observeBotOpens((target, authorized) => botOpened.push({ target, authorized: authorized() }), () => { throw new Error("unexpected bot failure"); });
  push.observeOpens((target, authorized) => dshOpened.push({ target, authorized: authorized() }), () => { throw new Error("unexpected dsh failure"); });

  push.setForeground(true);
  await yieldImmediate();
  await yieldImmediate();
  await yieldImmediate();

  // Bot push resolved immediately even though Tailscale is NOT ready!
  assert.equal(botOpened.length, 1);
  assert.equal(botOpened[0].target.nodeId, "node_alpha");
  assert.equal(botOpened[0].target.botId, "research");
  assert.equal(botOpened[0].authorized, true);
  assert.ok(calls.some(c => c[0] === "resolveBot" && c[1] === "bpd_001"));
  assert.ok(calls.some(c => c[0] === "ackOpen" && c[1] === "bpd_001"));

  // DSH push waited because routeReady is false!
  assert.equal(dshOpened.length, 0);
  assert.ok(!calls.some(c => c[0] === "resolveDsh"));
});

test("Bot push resolve failure notifies failure listener and invalidation blocks stale actions", async t => {
  let failedCount = 0;
  const { push, calls } = createPushFixture(t, {
    routeReady: false,
    opens: [
      { deliveryId: "bpd_expired", eventId: "bpe_exp", targetKind: "bot", nodeId: "node_alpha", botId: "research", kind: "bot/turn-ended", scopeKey: "scope_bot_1", expiresAt: Date.now() + 60_000 },
    ],
    resolveBotFailure: { ok: false, error: "not-found", status: 404, code: "bot-push/delivery-expired" },
  });

  push.observeBotOpens(() => { throw new Error("must not navigate on expired delivery"); }, () => { failedCount++; });
  push.setForeground(true);
  await yieldImmediate();
  await yieldImmediate();
  await yieldImmediate();

  assert.equal(failedCount, 1);
  assert.ok(calls.some(c => c[0] === "ackOpen" && c[1] === "bpd_expired"));

  // Sync Bot preferences + retireBotEvent work while scope active.
  const synced = await push.syncBotPreferences("node_alpha", "research", ["bot/confirm-request", "bot/schedule-fired"]);
  assert.equal(synced, true);
  push.retireBotEvent("node_alpha", "research", "bpe_009");
  assert.ok(calls.some(c => c[0] === "retireBotEvent" && c[2] === "node_alpha" && c[3] === "research" && c[4] === "bpe_009"));

  // After invalidate, retireBotEvent & syncBotPreferences do nothing.
  push.invalidate();
  const callsAfterInvalidate = calls.length;
  push.retireBotEvent("node_alpha", "research", "bpe_010");
  assert.equal(await push.syncBotPreferences("node_alpha", "research", ["bot/confirm-request"]), false);
  assert.equal(calls.length, callsAfterInvalidate);
});

test("syncBotPreferences preserves existing task push kinds, rejects invalid/duplicate/task kinds, and enforces taskContext", async t => {
  const ctx = {
    nodeId: "node_alpha",
    botId: "research",
    registrationId: "reg_bot_1",
    accountId: undefined,
    deviceId: undefined,
    dshDispatch: true,
    taskPush: true,
    negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_TASK_PUSH],
    leaseExpiresAt: Date.now() + 60_000,
    policyExpiresAt: Date.now() + 60_000,
  };
  // Use matching admission fields so taskContext succeeds.
  const scope = { scopeKey: "scope_bot_1", registrationId: "reg_bot_1", accountId: "acc_1", deviceId: "dev_1", absoluteExpiresAt: Date.now() + 60_000 };
  ctx.accountId = "acc_1";
  ctx.deviceId = "dev_1";
  const f = createPushFixture(t, {
    routeReady: false,
    taskPush: true,
    activeChannelGeneration: 1,
    initialBotPreferences: [{ nodeId: "node_alpha", botId: "research", revision: 10, kinds: ["bot/task-milestone", "bot/task-result"], synced: true }],
    botContext: () => ctx,
  });
  f.setAdmission({ scope, hosts: new Map(), routeReady: false });
  f.push.setForeground(true);
  await yieldImmediate();
  await yieldImmediate();

  // Defensive rejection: task kind, invalid kind, and duplicates never write intent or call Gateway.
  const beforeInvalid = f.calls.length;
  assert.equal(await f.push.syncBotPreferences("node_alpha", "research", ["bot/task-result"]), false);
  assert.equal(await f.push.syncBotPreferences("node_alpha", "research", ["bot/not-a-kind"]), false);
  assert.equal(await f.push.syncBotPreferences("node_alpha", "research", ["bot/turn-ended", "bot/turn-ended"]), false);
  assert.equal(f.calls.length, beforeInvalid);

  // Coexistence with active channel + taskContext merges legacy and preserved task kinds atomically.
  assert.equal(await f.push.syncBotPreferences("node_alpha", "research", ["bot/turn-ended", "bot/confirm-request"]), true);
  const firstPref = f.botPreferences.get("node_alpha:research");
  assert.deepEqual(firstPref.kinds, ["bot/turn-ended", "bot/confirm-request", "bot/task-milestone", "bot/task-result"]);
  assert.equal(firstPref.synced, true);
  assert.ok(firstPref.revision > 10);
  const firstRemoteCall = f.calls.find(c => c[0] === "setBotPushPreferences");
  assert.deepEqual(firstRemoteCall[3], ["bot/turn-ended", "bot/confirm-request", "bot/task-milestone", "bot/task-result"]);

  // Turning off legacy kinds still preserves task kinds with strictly increasing revision.
  assert.equal(await f.push.syncBotPreferences("node_alpha", "research", []), true);
  const secondPref = f.botPreferences.get("node_alpha:research");
  assert.deepEqual(secondPref.kinds, ["bot/task-milestone", "bot/task-result"]);
  assert.ok(secondPref.revision > firstPref.revision);

  // Without taskContext, intent is saved and published as syncing without bypassing Gateway task probe.
  const noCtx = createPushFixture(t, {
    routeReady: false,
    taskPush: true,
    activeChannelGeneration: 1,
    initialBotPreferences: [{ nodeId: "node_alpha", botId: "research", revision: 5, kinds: ["bot/task-result"], synced: true }],
  });
  noCtx.push.setForeground(true);
  await yieldImmediate();
  await yieldImmediate();
  const remoteBefore = noCtx.calls.filter(c => c[0] === "setBotPushPreferences").length;
  assert.equal(await noCtx.push.syncBotPreferences("node_alpha", "research", ["bot/turn-ended"]), true);
  assert.equal(noCtx.calls.filter(c => c[0] === "setBotPushPreferences").length, remoteBefore);
  assert.equal(noCtx.push.getSnapshot().status, "syncing");
  assert.deepEqual(noCtx.botPreferences.get("node_alpha:research").kinds, ["bot/turn-ended", "bot/task-result"]);
  assert.equal(noCtx.botPreferences.get("node_alpha:research").synced, false);
});

test("syncBotPreferences without activeChannelGeneration persists intent, publishes syncing, and binds via reconcile", async t => {
  const { push, calls, botPreferences, getActiveChannel } = createPushFixture(t, {
    routeReady: false,
    activeChannelGeneration: null,
  });
  push.setForeground(true);
  await yieldImmediate();
  await yieldImmediate();
  assert.equal(getActiveChannel(), null);

  assert.equal(await push.syncBotPreferences("node_alpha", "research", ["bot/turn-ended"]), true);
  assert.equal(push.getSnapshot().status, "syncing");
  assert.deepEqual(push.getSnapshot().botPreferences[0].kinds, ["bot/turn-ended"]);
  assert.equal(push.getSnapshot().botPreferences[0].synced, false);

  for (let i = 0; i < 6; i++) await yieldImmediate();
  assert.ok(getActiveChannel() !== null);
  assert.ok(calls.some(c => c[0] === "prepareChannel"));
  assert.ok(calls.some(c => c[0] === "updatePushChannel" && c[1] === "bind"));
  assert.ok(calls.some(c => c[0] === "bindChannel"));
  assert.ok(calls.some(c => c[0] === "setBotPushPreferences" && c[3][0] === "bot/turn-ended"));
  assert.equal(botPreferences.get("node_alpha:research").synced, true);
  assert.equal(push.getSnapshot().status, "active");
});

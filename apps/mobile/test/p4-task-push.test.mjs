import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createHash } from "node:crypto";
import { BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_THREADS, BOT_CAP_TASK_PUSH, BOT_TASK_PUSH_KINDS, makeBotPushEventId } from "@dsh-mobile/protocol";
import { PlatformPush } from "../src/store/platform-push.ts";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";

const ok = value => ({ ok: true, value });
const nodeId = `bn_${"c".repeat(32)}`, botId = "research";
const threadId = "thr_original";
const [milestone, attention, result] = BOT_TASK_PUSH_KINDS;
const legacy = "bot/schedule-fired";
const deliveryId = `bpd_${"a".repeat(32)}`;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function fixture(t, options = {}) {
  const scope = { scopeKey: "scope1", registrationId: "reg1", accountId: "a1", deviceId: "phone1", absoluteExpiresAt: Date.now() + 600_000 };
  const ctx = { ...scope, nodeId, botId, dshDispatch: true, taskPush: true, negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_TASK_PUSH],
    policyExpiresAt: Date.now() + 120_000, leaseExpiresAt: Date.now() + 60_000, ...options.ctx };
  const admission = { scope, hosts: options.unknownHosts ? null : new Map(), routeReady: false };
  const calls = [];
  const state = { status: "ready", notificationStatus: "enabled", milestoneStatus: "enabled", taskPush: true,
    token: "token", tokenVersion: "v1", scopeKey: scope.scopeKey, activeChannelGeneration: options.initial ? 7 : null,
    generationFloor: 7, preferences: [], botPreferences: options.initial ? [{ nodeId, botId, kinds: options.initial, revision: 1, synced: true }] : [] };
  const opens = [];
  const native = {
    addListener() {}, setScope: () => true, getState: async () => structuredClone(state),
    prepareChannel: () => true,
    bindChannel(key, token, generation) { state.activeChannelGeneration = generation; return true; },
    retireChannel() { calls.push("retired"); state.activeChannelGeneration = null; return true; },
    setBotPreferenceIntent(key, nodeId, botId, revision, kinds) {
      if (key !== state.scopeKey || options.rejectIntent) return false;
      state.botPreferences = [{ nodeId, botId, revision, kinds, synced: false }];
      return true;
    },
    applyBotPreference(key, generation, nodeId, botId, revision) {
      if (key !== state.scopeKey || generation !== state.activeChannelGeneration || options.rejectApply || state.botPreferences[0].revision !== revision) return false;
      state.botPreferences[0].synced = true;
      return true;
    },
    retireBotEvent(...args) { calls.push(args); },
    drainOpens: async () => [...opens],
    ackOpen() { calls.push("ack"); opens.pop(); return true; },
    matchesBotOpen(key, id, node, bot, kind) {
      return !options.mismatch && key === state.scopeKey && id === deliveryId && node === nodeId && bot === botId && kind === result;
    },
  };
  const account = {
    getPushCapabilities: async () => ok({ capabilities: ["push/v1"], providers: ["fcm"] }),
    getBotPushStatus: async (_reg, _node, _bot, _signal, probe) => {
      calls.push(probe ? "probe" : "status");
      if (options.revoked) return { ok: false, status: 403 };
      return ok({ nodeAvailable: true, taskPush: probe && !options.oldGateway, channelGeneration: options.wrongGeneration ? 1 : state.activeChannelGeneration,
        channelState: state.activeChannelGeneration ? "active" : "missing", channelActive: !!state.activeChannelGeneration });
    },
    updatePushChannel: async input => { calls.push(input.action); return ok({ ...input, active: true }); },
    setBotPushPreferences: async input => {
      calls.push(input);
      options.onWrite?.(admission);
      return ok({ revision: input.revision, subscriptions: (options.wrongKinds ? [legacy] : input.kinds)
        .map((kind, i) => ({ kind, subscriptionId: `bps_${String(i).repeat(32)}` })) });
    },
    resolveBotPush: async () => ok({ targetKind: "bot", nodeId, botId, threadId, kind: result,
      expiresAt: Date.now() + (options.expired ? -1 : 30_000), eventId: `bpe_${"e".repeat(64)}` }),
  };
  const push = new PlatformPush({ native, account, admission: () => admission, botContext: () => ctx });
  push.setForeground(true);
  t.after(() => { push.setForeground(false); push.invalidate(); });
  return { push, calls, ctx, state, opens, native, admission };
}

test("Bot-only enrollment creates a channel with no host, confirms current generation and retires read events by source", async t => {
  const { push, ctx, calls, state } = fixture(t, { unknownHosts: true });
  await flush();
  assert.equal(await push.setTaskPushKinds(ctx, [milestone, attention, result]), true);
  assert.equal(push.getSnapshot().botPreferences[0].synced, false);
  await flush();
  assert.deepEqual(calls.slice(0, 3), ["probe", "bind", "probe"]);
  assert.equal(calls[3].channelGeneration, state.activeChannelGeneration);
  assert.deepEqual(calls[3].kinds, BOT_TASK_PUSH_KINDS);
  assert.equal(push.getSnapshot().botPreferences[0].synced, true);
  push.retireReadEvents(ctx, threadId, ["milestone", "failure", "final", "progress", "closed"].map((kind, i) => ({
    kind, eventId: `e_${i}`, occurredAt: Date.now(),
  })));
  assert.deepEqual(calls.slice(4), BOT_TASK_PUSH_KINDS.map((kind, i) => ["scope1", nodeId, botId,
    makeBotPushEventId(nodeId, botId, kind, threadId, `e_${i}`, digest)]));
});

test("empty host directory preserves Bot channel and legacy preferences through task opt-in and opt-out", async t => {
  const { push, ctx, calls, state } = fixture(t, { initial: [legacy] });
  await flush();
  assert.equal(await push.setTaskPushKinds(ctx, [result]), true);
  await flush();
  assert.deepEqual(state.botPreferences[0].kinds, [legacy, result]);
  assert.equal(await push.setTaskPushKinds(ctx, []), true);
  await flush();
  assert.deepEqual(state.botPreferences[0].kinds, [legacy]);
  assert.equal(calls.includes("retired"), false);
});

test("echoed capability, missing capability, old Gateway, old APK, stale lease or different registration fail closed", async t => {
  for (const options of [{ ctx: { taskPush: undefined } }, { ctx: { negotiatedCaps: [] } }, { oldGateway: true }, { oldApk: true },
    { ctx: { leaseExpiresAt: 1 } }, { ctx: { registrationId: "other" } }, { rejectIntent: true }]) {
    const { push, ctx, calls, state } = fixture(t, { ...options, initial: [legacy] });
    if (options.oldApk) delete state.taskPush;
    await flush();
    assert.equal(await push.setTaskPushKinds(ctx, [attention]), false);
    assert.deepEqual(state.botPreferences[0].kinds, [legacy]);
    assert.equal(calls.some(call => call.kinds), false);
  }
});

test("stale generation, mismatched ACK, changed scope and rejected local apply cannot confirm delivery mapping", async t => {
  for (const options of [{ wrongGeneration: true }, { wrongKinds: true }, { rejectApply: true },
    { onWrite: admission => { admission.scope = { ...admission.scope, scopeKey: "next" }; } }]) {
    const { push, ctx, calls, state } = fixture(t, { ...options, initial: [legacy] });
    await flush();
    await push.setTaskPushKinds(ctx, [result]);
    await flush();
    if (options.wrongGeneration) assert.equal(calls.some(call => call.kinds), false);
    assert.equal(state.botPreferences[0].synced, false);
  }
});

test("legacy sync reports native refusal", async t => {
  for (const options of [{ rejectIntent: true }, { rejectApply: true }]) {
    const { push, calls } = fixture(t, { ...options, initial: [legacy] });
    await flush();
    assert.equal(await push.syncBotPreferences(nodeId, botId, [legacy]), false);
    if (options.rejectIntent) assert.equal(calls.some(call => call.kinds), false);
  }
});

test("explicit revocation clears local subscriptions even when the computer directory is unavailable", async t => {
  const { state, calls } = fixture(t, { initial: [legacy, attention], unknownHosts: true, revoked: true });
  await flush();
  assert.deepEqual(state.botPreferences[0].kinds, []);
  assert.ok(calls.some(call => call.kinds?.length === 0));
  assert.equal(calls.includes("retired"), false);
});

test("notification permission is checked per channel, opt-out can narrow without waiting for the platform", async t => {
  const { state, ctx, push, calls } = fixture(t, { initial: [attention, result] });
  await flush();
  state.milestoneStatus = "channelDisabled";
  assert.equal(await push.setTaskPushKinds(ctx, [milestone, result]), false);
  assert.equal(await push.setTaskPushKinds(ctx, [result]), true);
  assert.deepEqual(state.botPreferences[0].kinds, [result]);
  assert.ok(!calls.includes("probe"));
});

test("opaque tap is retained during draft submission and opens only verified, unexpired original thread without Tailnet", async t => {
  for (const options of [{ mismatch: true }, { expired: true }, { oldNative: true }, {}]) {
    const { push, calls, opens, native, admission, ctx } = fixture(t, { ...options, initial: [result] });
    if (options.oldNative) delete native.matchesBotOpen;
    let ready = false;
    let clicked;
    opens.push({ targetKind: "bot", deliveryId, scopeKey: "scope1", expiresAt: Date.now() + 10_000 });
    push.observeBotOpens((target, current) => { clicked = { target, current }; }, () => calls.push("expired"), () => ready);
    await flush();
    assert.equal(opens.length, 1);
    ready = true;
    push.schedule();
    await flush();
    assert.equal(calls.filter(c => c === "ack").length, 1);
    if (Object.keys(options).length) {
      assert.equal(clicked, undefined);
      assert.ok(calls.includes("expired"));
    } else {
      assert.equal(clicked.target.threadId, threadId);
      assert.equal(clicked.current(), true);
      assert.equal(push.canReadBotOpen(clicked.target, ctx), true);
      assert.equal(push.canReadBotOpen({ ...clicked.target, nodeId: "other" }, ctx), false);
      assert.equal(push.canReadBotOpen(clicked.target, { ...ctx }), false);
      assert.equal(push.canReadBotOpen({ ...clicked.target, expiresAt: Date.now() }, ctx), false);
      admission.scope = { ...admission.scope, scopeKey: "switched" };
      assert.equal(clicked.current(), false);
      assert.equal(push.canReadBotOpen(clicked.target, ctx), false);
    }
  }
});

test("loopback tap reads only the original thread and ignores late list after navigation", async t => {
  const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_TASK_PUSH],
    markers: { dshDispatch: true, taskPush: true } });
  await h.store.openBot(h.nodeId, h.botId);
  assert.equal(h.store.getSnapshot().active.connectionState, "connected");
  await waitFor(() => h.store.getSnapshot().active?.historyLoaded && h.rpcCalls.some(call => call.method === "bot/schedule/list"));
  h.rpcCalls.length = 0;
  let current = true;
  const read = thread => h.store.refreshPushThread(thread, () => current);
  assert.equal(await read("thr_missing"), false);
  assert.equal(await read("thr_second"), true);
  assert.equal(await read("thr_second"), true);
  assert.equal(h.store.getSnapshot().active.activeThreadId, "thr_second");
  assert.deepEqual(h.rpcCalls.filter(call => call.method === "bot/history").map(call => call.args.threadId), ["thr_second", "thr_second"]);
  let late;
  h.setHandler((frame, reply) => {
    if (frame.method !== "bot/thread/list") return false;
    late = () => reply({ threads: h.store.getSnapshot().active.threads });
    return true;
  });
  const pending = read("thr_main");
  await waitFor(() => late);
  current = false;
  late();
  assert.equal(await pending, false);
  assert.equal(h.store.getSnapshot().active.activeThreadId, "thr_second");
  assert.deepEqual(h.rpcCalls.filter(call => !["bot/thread/list", "bot/history"].includes(call.method)), []);
});

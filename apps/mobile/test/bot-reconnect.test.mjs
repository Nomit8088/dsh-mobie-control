import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_CORE, BOT_CAP_GROUPS, BOT_CAP_THREADS, encodeBotFrame } from "@dsh-mobile/protocol";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";

async function harness(t, storeOptions = {}) {
  const events = [];
  const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE, BOT_CAP_THREADS], markers: {},
    storeOptions: { ...storeOptions, onConnectionEvent: event => events.push(event) } });
  const active = () => h.store.getSnapshot().active;
  const open = () => h.store.openBot(h.nodeId, h.botId);
  const retries = () => events.filter(e => e.kind === "retry");
  return { ...h, active, open, events, retries };
}

test("network return gets a fresh lease and resumes the selected thread exactly once at the received cursor", async t => {
  const h = await harness(t);
  await h.open();
  assert.ok(await h.store.selectThread("thr_second"));
  const turn = { threadId: "thr_second", turnId: "turn_a" };
  const delta = (seq, text) => encodeBotFrame({ ...turn, t: "bot/turn/delta", seq, kind: "text", delta: text, at: Date.now() });
  [...h.activeSockets][0].send(delta(1, "前"));
  await waitFor(() => h.active().streaming?.text === "前");
  h.store.setNetworkState("offline");
  h.dropSockets();
  await waitFor(() => h.active().connectionState === "offline");
  assert.deepEqual(h.retries(), []);
  const start = h.rpcCalls.length;
  h.setHandler((frame, ok, _, ws) => {
    if (frame.method !== "bot/turn/subscribe") return false;
    ok({ active: true, lastSeq: 2 });
    ws.send(delta(1, "重复"));
    ws.send(delta(2, "后"));
    return true;
  });
  h.store.setNetworkState("online");
  h.store.setNetworkState("online");
  await waitFor(() => h.active().streaming?.text === "前后");
  assert.equal(h.active().activeThreadId, turn.threadId);
  assert.equal(h.observedOffers.length, 2);
  assert.notEqual(h.observedOffers[0].binding.leaseId, h.observedOffers[1].binding.leaseId);
  const calls = h.rpcCalls.slice(start);
  assert.deepEqual(calls.filter(c => c.method === "bot/turn/subscribe").map(c => c.args), [{ ...turn, afterSeq: 1 }]);
  assert.equal(calls.find(c => c.method === "bot/history").args.threadId, turn.threadId);
  assert.deepEqual(h.retries(), [{ kind: "retry", attempt: 1, delayMs: 0 }]);
  assert.ok(h.events.filter(e => e.kind === "connected").every(e => e.route === "public-wss" && e.durationMs >= 0));
  assert.equal(JSON.stringify(h.events).includes(h.nodeId), false);
});

test("foreground reconnect leaves an unacknowledged write unknown and never repeats it", async t => {
  const h = await harness(t);
  await h.open();
  h.setHandler((frame, _, __, ws) => {
    if (frame.method !== "bot/turn/send") return false;
    ws.terminate();
    return true;
  });
  const sent = await h.store.sendMessage("一次");
  assert.equal(sent.code, "turn/result-unknown");
  const pending = h.active().inFlightRequest;
  assert.equal(pending.outcome, "unknown");
  await waitFor(() => h.active().connectionState === "connected" && h.observedOffers.length === 2);
  await h.store.refreshSchedules();
  assert.deepEqual(h.active().inFlightRequest, pending);
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/turn/send").length, 1);
  assert.deepEqual(h.retries(), [{ kind: "retry", attempt: 1, delayMs: 1000 }]);
});

test("link retries pause offscreen, stop after five attempts, and never overlap manual recovery", async t => {
  const h = await harness(t);
  h.store.setNetworkState("online");
  let attempts = 0;
  const original = h.account.connectBot;
  h.account.connectBot = async () => { attempts++; return { ok: false, error: "network", recoverable: true }; };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await h.open();
  h.store.setForeground(false);
  t.mock.timers.tick(60_000);
  assert.equal(attempts, 1);
  h.store.setForeground(true);
  for (const [index, delay] of [1000, 3000, 8000, 15000, 30000].entries()) {
    t.mock.timers.tick(delay - 1);
    assert.equal(attempts, index + 1);
    t.mock.timers.tick(1);
    await new Promise(setImmediate);
    assert.equal(attempts, index + 2);
  }
  h.store.setNetworkState("online");
  t.mock.timers.tick(120_000);
  await new Promise(setImmediate);
  assert.equal(attempts, 6);
  h.store.setNetworkState("offline");
  h.store.setNetworkState("online");
  h.account.connectBot = original;
  await h.store.reconnectActive();
  t.mock.timers.tick(2000);
  assert.equal(h.observedOffers.length, 1);
  assert.equal(h.active().connectionState, "connected");
});

test("switching between online networks probes the existing personal and group sockets without redialing", async t => {
  const probeTailnetPath = async () => "direct";
  let groupSocket;
  const h = await harness(t, { pinnedTransport: { openSocket(_, __, events) {
    groupSocket = events;
    const raw = h.publicTransport.openSocket("wss://bot.example.com/bot/v1", { generation: h.account.currentGeneration() }, events);
    return { ...raw, probeTailnetPath };
  } } });
  h.store.setNetworkState("online");
  const open = h.publicTransport.openSocket;
  const pings = [];
  h.publicTransport.openSocket = (...args) => {
    const raw = open(...args);
    const i = pings.push(0) - 1;
    return { ...raw, send(text) {
      if (JSON.parse(text).t === "ping") pings[i]++;
      raw.send(text);
    } };
  };
  await h.open();
  const connect = h.account.connectBot;
  h.account.connectBot = async input => {
    const { value } = await connect(input);
    const { nodeId, nodeKeyFingerprint } = value.binding;
    return { ok: true, value: { ...value, tailnetRoute: { nodeId, nodeKeyFingerprint,
      socketUrl: "wss://100.64.1.2:8443/bot/v1", tlsSpkiSha256B64: Buffer.alloc(32, 1).toString("base64") } } };
  };
  const groupId = "grp_switch";
  const groups = h.store.groups;
  const target = { nodeId: h.nodeId, groupId };
  const group = { ...target, ownerAccountId: h.accountId, title: "切网", visibilityMode: "single_account", routingMode: "auto",
    maxChainReplies: 3, quotaMode: "trigger_account", status: "active", revision: 1, createdAt: 1000, updatedAt: 1000 };
  const members = [{ botId: h.botId, displayName: "Research", status: "active", ready: true }];
  h.setCaps([BOT_CAP_CORE, BOT_CAP_GROUPS]);
  h.setMarkers({ groups: { enabled: true, maxGroupsPerAccount: 32, maxBotsPerGroup: 8, maxChainReplies: 5 } });
  h.setHandler((frame, ok) => {
    switch (frame.method) {
      case "bot/group/list": ok({ items: [] }); break;
      case "bot/group/get": ok({ group, members, latestMessage: null, running: false, activeChain: null }); break;
      case "bot/group/history": ok({ groupId, items: [], nextCursor: null, hasMore: false }); break;
      case "bot/group/turn/subscribe": ok({ activeChain: null }); break;
      default: return false;
    }
    return true;
  });
  groups.syncDirectory((await h.account.listBots()).value.bots, [{ nodeId: h.nodeId, botId: h.botId, state: "ready" }]);
  groups.setHomeVisible(true);
  await waitFor(() => h.rpcCalls.some(c => c.method === "bot/group/list") && !groups.getSnapshot().refreshing);
  groups.setHomeVisible(false);
  assert.equal(h.store.getTailnetProbe(), undefined);
  assert.equal(h.events.filter(e => e.kind === "connected").length, 1);
  const visibleProbes = [];
  const stop = h.store.subscribeTailnetProbe(() => visibleProbes.push(h.store.getTailnetProbe()));
  groups.open(target, groups.getSnapshot().scope);
  await waitFor(() => groups.getSnapshot().active?.state === "online");
  assert.equal(h.store.getTailnetProbe(), probeTailnetPath);
  assert.equal(visibleProbes.at(-1), probeTailnetPath);
  h.store.setNetworkState("online");
  h.store.setNetworkState("online");
  assert.deepEqual(pings, [1, 0, 1]);
  await waitFor(() => h.events.filter(e => e.kind === "probe" && e.outcome === "pong").length === 2);
  assert.deepEqual(h.events.filter(e => e.kind === "connected").map(e => e.route), ["public-wss", "tailnet-wss"]);
  assert.equal(h.observedOffers.length, 3);
  assert.deepEqual(h.retries(), []);
  groupSocket.onError("socket closed", "ERR_BOT_NETWORK");
  assert.equal(h.store.getTailnetProbe(), undefined);
  assert.equal(visibleProbes.at(-1), undefined);
  stop();
  const calls = visibleProbes.length;
  assert.deepEqual(h.retries(), [{ kind: "retry", attempt: 1, delayMs: 1000 }]);
  assert.ok(!JSON.stringify(h.events).includes(groupId));
  groups.close(target);
  assert.equal(visibleProbes.length, calls);
});

test("a group transport rejection stays stopped across connectivity changes and directory refreshes", async t => {
  const h = await harness(t);
  const groups = h.store.groups;
  const target = { nodeId: h.nodeId, groupId: "grp_stopped" };
  const directory = (await h.account.listBots()).value.bots;
  const personal = [{ nodeId: h.nodeId, botId: h.botId, state: "ready" }];
  let attempts = 0;
  h.publicTransport.openSocket = (_, __, events) => {
    attempts++;
    events.onError("TLS verification failed", "ERR_BOT_TLS");
    return { close() {}, send() { assert.fail(); } };
  };
  groups.syncDirectory(directory, personal);
  groups.open(target, groups.getSnapshot().scope);
  await waitFor(() => attempts === 1 && groups.getSnapshot().active?.state === "offline");
  h.store.setNetworkState("offline");
  h.store.setNetworkState("online");
  groups.syncDirectory(directory, personal);
  await new Promise(setImmediate);
  assert.equal(attempts, 1);
  groups.reconnect();
  await waitFor(() => attempts === 2);
  groups.close(target);
});

test("a confirmed HTTP 503 waits for backoff and a misleading retryable auth failure cannot start a dial", async t => {
  const h = await harness(t);
  let attempts = 0;
  h.account.connectBot = async () => {
    attempts++;
    return attempts === 1 ? { ok: false, error: "server", recoverable: true, status: 503 }
      : { ok: false, error: "server", recoverable: true, status: 503, code: "auth/invalid" };
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await h.open();
  h.store.setNetworkState("offline");
  h.store.setNetworkState("online");
  t.mock.timers.tick(999);
  await new Promise(setImmediate);
  assert.equal(attempts, 1);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.equal(attempts, 2);
  assert.ok(h.retries().every(e => e.delayMs === 1000));
});

test("closing the chat, replacing login or changing platform generation retires queued dials", async t => {
  for (const stop of [h => h.store.closeBot(), h => h.replaceLogin(), h => h.bumpGeneration(), h => h.store.confirmRegistration(null)]) {
    const h = await harness(t);
    let attempts = 0;
    h.account.connectBot = async () => { attempts++; return { ok: false, error: "timeout", recoverable: true }; };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await h.open();
    assert.equal(h.retries().length, 1);
    stop(h);
    t.mock.timers.tick(10_000);
    await new Promise(setImmediate);
    assert.equal(attempts, 1);
    t.mock.timers.reset();
  }
});

test("an interrupted automatic dial is cancelled on background and a late lease cannot re-open it", async t => {
  const h = await harness(t);
  const original = h.account.connectBot;
  let release, signal;
  h.account.connectBot = input => {
    signal = input.signal;
    return new Promise(resolve => { release = () => resolve(original(input)); });
  };
  h.store.setNetworkState("offline");
  await h.open();
  h.store.setNetworkState("online");
  await waitFor(() => signal);
  h.store.setForeground(false);
  assert.ok(signal.aborted);
  release();
  await new Promise(setImmediate);
  assert.equal(h.observedOffers.length, 0);
  assert.notEqual(h.active().connectionState, "connected");
});

test("permission, pin, TLS, HTTP and generation failures cannot be revived by foreground or connectivity events", async t => {
  const h = await harness(t);
  for (const code of ["ERR_BOT_TLS", "ERR_PIN_MISMATCH", "ERR_BOT_ENDPOINT_NOT_FOUND", "ERR_BOT_UPGRADE_REJECTED", "generation-stale", "network"]) {
    h.publicTransport.openSocket = (_, __, events) => {
      events.onError("TLS certificate failure", code);
      events.onClose(1006, "late network close");
      return { close() {}, send() { assert.fail(); } };
    };
    await h.open();
    assert.equal(h.active().connectionState, "error");
    h.store.setForeground(false);
    h.store.setForeground(true);
    h.store.setNetworkState("offline");
    h.store.setNetworkState("online");
    assert.deepEqual(h.retries(), []);
  }
  h.account.connectBot = async () => ({ ok: false, error: "server", recoverable: true, status: 403, code: "permission/denied" });
  await h.open();
  assert.equal(h.active().connectionState, "revoked");
  assert.deepEqual(h.retries(), []);
  assert.equal(h.events.at(-1).reason, "auth");
});

test("a new grant retires the prior thread and stream before replacement history is read", async t => {
  const h = await harness(t);
  await h.open();
  assert.ok(await h.store.selectThread("thr_second"));
  [...h.activeSockets][0].send(encodeBotFrame({ t: "bot/turn/delta", threadId: "thr_second", turnId: "turn_a",
    seq: 1, kind: "text", delta: "旧授权", at: Date.now() }));
  await waitFor(() => h.active().streaming?.text === "旧授权");
  h.setGrantEpoch(4);
  h.setHandler((frame, ok) => {
    if (frame.method !== "bot/history") return false;
    ok({ threadId: "thr_second", items: [{ messageId: "invalid", role: "user", text: "其他话题", createdAt: 1000 }], hasMore: false, nextCursor: null });
    return true;
  });
  await h.store.reconnectActive();
  assert.equal(h.active().context.authEpoch.botGrant, 4);
  assert.equal(h.active().activeThreadId, "thr_main");
  assert.equal(h.active().streaming, null);
  assert.deepEqual(h.active().messages, []);
  assert.ok(!h.rpcCalls.some(c => c.method === "bot/turn/subscribe"));
});

test("an access denial during catch-up clears thread content and blocks further subscriptions", async t => {
  const h = await harness(t);
  await h.open();
  [...h.activeSockets][0].send(encodeBotFrame({ t: "bot/turn/delta", threadId: "thr_main", turnId: "turn_a",
    seq: 1, kind: "text", delta: "待核实", at: Date.now() }));
  await waitFor(() => h.active().streaming?.text === "待核实");
  h.setHandler((frame, _, deny) => {
    if (frame.method !== "bot/history") return false;
    deny("permission/denied", "access denied");
    return true;
  });
  await h.store.reconnectActive();
  assert.equal(h.active().streaming, null);
  assert.deepEqual(h.active().messages, []);
  h.setHandler(null);
  await h.store.reconnectActive();
  assert.ok(!h.rpcCalls.some(c => c.method === "bot/turn/subscribe"));
});

import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { PlatformOverlay } from "../src/agent/platform-overlay.ts";

const source = new URL("../src/native/index.ts?tailnet-path", import.meta.url).href;
const stub = "tailnet-path-test:module";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === source && (specifier === "react-native" || specifier.endsWith("modules/dsh-mobile-native/index.ts"))) {
      return { url: stub, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    return url === stub ? { format: "module", shortCircuit: true, source: `
      export const Platform={OS:"android",Version:32}, PermissionsAndroid={};
      export const getNativeModule=()=>globalThis.__tailnetPathNative;
      export const isNativeModuleLinked=()=>true;` } : next(url, context);
  },
});
const { createNativeTransport, createNativeBotTailnetTransport, createNativePublicWssTransport } =
  await import(source).finally(() => hooks.deregister());

const unknown = { path: "unknown" };
const direct = { path: "direct", latencyMs: 12 };
const settle = () => new Promise(resolve => setImmediate(resolve));

test("only open pinned sockets can measure their own path, and native details never reach JS state", async t => {
  let emit, reply;
  const opened = [], probes = [];
  const native = globalThis.__tailnetPathNative = {
    addListener(name, callback) { if (name === "onSocketEvent") emit = callback; return { remove() {} }; },
    async openSocket(_url, _pin, socketId) { opened.push(socketId); },
    async closeSocket() {},
    async publicWssOpen() {}, async publicWssClose() {}, async publicWssSend() {},
    async tailnetProbePath(...args) { probes.push(args); return await reply; },
  };
  t.after(() => { delete globalThis.__tailnetPathNative; });
  const handlers = { onText() {}, onClose() {}, onError() {} };
  const publicSocket = createNativePublicWssTransport().openSocket("wss://bot.example.com/bot/v1", {}, handlers);
  assert.equal(publicSocket.probeTailnetPath, undefined);
  publicSocket.close();
  for (const [factory, path] of [[createNativeTransport, "/mobile/v3"], [createNativeBotTailnetTransport, "/bot/v1"]]) {
    const socket = factory().openSocket(`wss://100.64.1.7${path}`, "pin", handlers);
    const socketId = opened.at(-1);
    const before = probes.length;
    assert.deepEqual(await socket.probeTailnetPath(), unknown);
    assert.equal(probes.length, before);
    emit({ event: "open", socketId });
    for (const path of ["direct", "derp", "peer-relay"]) {
      reply = { path, latencyMs: 11, endpoint: "private", hostname: "hidden", token: "never" };
      assert.deepEqual(await socket.probeTailnetPath(), { path, latencyMs: 11 });
      assert.deepEqual(probes.at(-1), [socketId]);
    }
    for (reply of [null, { online: true }, { path: "direct" }, { path: "other", latencyMs: 50 },
      ...[0, -1, 3001, NaN, Infinity, "17", 1.25].map(latencyMs => ({ path: "direct", latencyMs }))]) {
      assert.deepEqual(await socket.probeTailnetPath(), unknown);
    }
    reply = Promise.reject(new Error("private endpoint"));
    assert.deepEqual(await socket.probeTailnetPath(), unknown);
    reply = direct;
    const pending = socket.probeTailnetPath();
    socket.close();
    assert.deepEqual(await pending, unknown);
    emit({ event: "close", socketId });
    const after = probes.length;
    assert.deepEqual(await socket.probeTailnetPath(), unknown);
    assert.equal(probes.length, after);
  }
  const failed = createNativeTransport().openSocket("wss://100.64.1.7/mobile/v3", "pin", handlers);
  emit({ event: "open", socketId: opened.at(-1) });
  emit({ event: "error", socketId: opened.at(-1) });
  const count = probes.length;
  assert.deepEqual(await failed.probeTailnetPath(), unknown);
  assert.equal(probes.length, count);
  emit({ event: "close", socketId: opened.at(-1) });
  delete native.tailnetProbePath;
  assert.equal(createNativeTransport().openSocket("wss://100.64.1.7/mobile/v3", "pin", handlers).probeTailnetPath, undefined);
});

async function fixture(t, overlayRequired = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
  const session = { accountId: "account", deviceId: "device", deviceKeyFingerprint: "fp", loginSessionId: "login" };
  const phone = { ...session, registrationId: "registration", registrationEpoch: 1, status: "enabled", approval: "approved",
    overlayStatus: "enrolled", overlayHostname: "cetus-phone-abcdef12" };
  const peers = [];
  const calls = [];
  const results = [];
  const overlay = new PlatformOverlay({
    getSession: () => session,
    listRegistrations: async () => ({ ok: true, value: [phone] }),
    reportOverlay: async () => ({ ok: true }),
  }, {
    async status() { calls.push("status"); return { state: "running", online: true, hostname: phone.overlayHostname, tailscaleDeviceId: "node", generation: 1 }; },
    async stop() { calls.push("stop"); return { state: "stopped", generation: 2 }; },
  }, { overlayRequired, getTailnetProbes: () => peers, onTailnetPath: (peer, sample) => results.push([peer, sample]) });
  overlay.setForeground(true);
  t.after(() => overlay.setForeground(false));
  await settle();
  assert.equal(overlay.getSnapshot(), overlayRequired ? "ready" : "approved");
  return { overlay, peers, phone, calls, results };
}

test("first accepted socket discovers its path once without waiting, and a handover drops its late reply", async t => {
  const { overlay, peers, results } = await fixture(t);
  let resolve, calls = 0;
  const probe = () => { calls++; return new Promise(done => { resolve = done; }); };
  peers.push(probe);
  assert.equal(overlay.peerConnected(probe), undefined);
  overlay.peerConnected(probe);
  assert.equal(calls, 1);
  overlay.networkChanged(true);
  resolve(direct);
  await settle();
  assert.deepEqual(results, []);
  t.mock.timers.tick(4999);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  assert.equal(calls, 2);
  resolve(direct);
  await settle();
  assert.deepEqual(results, [[probe, direct]]);
  t.mock.timers.tick(6000);
  overlay.peerConnected(probe);
  assert.equal(calls, 2);
});

test("diagnosis follows a current authorized socket, coalesces reads and retires late samples", async t => {
  const { overlay, peers, results } = await fixture(t);
  let pings = 0;
  const probe = async () => { pings++; return direct; };
  await overlay.probePath(probe);
  assert.equal(pings, 0);
  peers.push(probe);
  assert.equal(overlay.getPath(probe), undefined);
  await Promise.all([overlay.probePath(probe), overlay.probePath(probe)]);
  assert.deepEqual(overlay.getPath(probe).result, direct);
  t.mock.timers.tick(4999);
  await overlay.probePath(probe);
  assert.equal(pings, 1);
  t.mock.timers.tick(1);
  const late = overlay.probePath(probe);
  peers[0] = async () => { throw new Error("sensitive data"); };
  await late;
  assert.equal(pings, 2);
  assert.equal(overlay.getPath(probe), undefined);
  assert.deepEqual(results, [[probe, direct]]);
  await overlay.probePath(peers[0]);
  assert.deepEqual(overlay.getPath(peers[0]).result, unknown);
  peers[0] = probe;
  assert.equal(overlay.getPath(probe), undefined);
  await overlay.probePath(probe);
  assert.equal(pings, 3);
  overlay.invalidate();
  assert.equal(overlay.getPath(peers[0]), undefined);
});

test("live network handover rechecks only foreground authorized peers after the last event", async t => {
  const { overlay, peers, phone } = await fixture(t);
  const pings = [];
  const workbench = async () => { pings.push("workbench"); return direct; };
  const bot = async () => { pings.push("bot"); return { path: "derp", latencyMs: 145 }; };
  peers.push(workbench, bot);
  overlay.networkChanged(true);
  t.mock.timers.tick(500);
  overlay.networkChanged(true);
  peers[0] = undefined;
  t.mock.timers.tick(749);
  assert.deepEqual(pings, []);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(pings, ["bot"]);
  assert.equal(overlay.getPath(bot).result.path, "derp");
  overlay.networkChanged(false);
  assert.equal(overlay.getPath(bot), undefined);
  await overlay.probePath(bot);
  overlay.networkChanged(true);
  overlay.setForeground(false);
  t.mock.timers.tick(1000);
  phone.status = "disabled";
  overlay.setForeground(true);
  await settle();
  overlay.networkChanged(true);
  t.mock.timers.tick(1000);
  assert.deepEqual(pings, ["bot"]);
  assert.equal(overlay.getSnapshot(), "blocked");
});

test("a background handover waits for foreground admission and never starts a periodic ping", async t => {
  const { overlay, peers, results } = await fixture(t);
  const probe = async () => direct;
  peers.push(probe);
  overlay.setForeground(false);
  overlay.networkChanged(true);
  t.mock.timers.tick(5000);
  assert.deepEqual(results, []);
  overlay.setForeground(true);
  assert.deepEqual(results, []);
  await settle();
  assert.deepEqual(results, [[probe, direct]]);
  t.mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(results, [[probe, direct]]);
});

test("public-only Bot demand never starts an overlay or measures a path", async t => {
  const { overlay, peers, calls } = await fixture(t, false);
  peers.push(async () => { calls.push("ping"); return direct; });
  overlay.networkChanged(true);
  t.mock.timers.tick(1000);
  await overlay.probePath(peers[0]);
  assert.deepEqual(calls, []);
});

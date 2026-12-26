import assert from "node:assert/strict";
import test from "node:test";
import { isBotNetworkError, openBotSocket } from "../src/transport/bot-route.ts";
import { connectBotSession } from "../src/transport/bot-connection.ts";
import { createTaskHarness, sampleTrustedTime, waitFor } from "./support/bot-task-harness.mjs";

const binding = { nodeId: "bn_" + "1".repeat(32), nodeKeyFingerprint: "a".repeat(64),
  transport: "public-wss", socketUrl: "wss://bot.example.com/bot/v1", tlsSpkiSha256B64: null };
const pin = Buffer.from(Array.from({ length: 32 }, (_, i) => i % 2 ? 255 : 251));
const routeFor = ({ nodeId, nodeKeyFingerprint }) => ({ nodeId, nodeKeyFingerprint,
  socketUrl: "wss://100.64.1.2:8443/bot/v1", tlsSpkiSha256B64: pin.toString("base64") });
const tailnetRoute = routeFor(binding);
const generation = { bootId: "boot", connectionGeneration: 1, taskGeneration: 1 };

function dial(overrides = {}) {
  const sockets = [], routes = [], errors = [], messages = [];
  let current = true;
  const transport = { openSocket(url, tls, handlers) {
    const socket = { url, tls, handlers, sent: [], closed: [], probeTailnetPath: async () => "test",
      send(text) { this.sent.push(text); },
      close(code, reason) { this.closed.push([code, reason]); handlers.onClose(code, reason); } };
    sockets.push(socket);
    return socket;
  } };
  const socket = openBotSocket({ binding, tailnetRoute, generation, isCurrent: () => current,
    publicTransport: transport, pinnedTransport: transport, onRoute: (...args) => routes.push(args), ...overrides }, {
    onText: text => messages.push(text), onError: (message, code) => errors.push(code), onClose: code => errors.push(code),
  });
  return { socket, sockets, routes, errors, messages, retire: () => { current = false; } };
}

test("Tailnet uses the Android pin encoding and commits at open before the first Bot frame", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = dial();
  const [tail] = h.sockets;
  assert.equal(tail.url, tailnetRoute.socketUrl);
  assert.equal(tail.tls, pin.toString("base64url"));
  assert.throws(() => h.socket.send("too early"));
  assert.equal(h.socket.probeTailnetPath, undefined);
  tail.handlers.onOpen();
  assert.equal(h.socket.probeTailnetPath, tail.probeTailnetPath);
  h.socket.send("offer");
  h.socket.send("write");
  tail.handlers.onError("reset", "ERR_BOT_NETWORK");
  t.mock.timers.tick(10_000);
  assert.equal(h.sockets.length, 1);
  assert.deepEqual(h.errors, ["ERR_BOT_NETWORK"]);
  assert.deepEqual(h.routes, [["tailnet-wss", false]]);
  assert.deepEqual(tail.sent, ["offer", "write"]);
});

test("a timeout or known pre-open network failure retires the candidate before opening only the original public socket", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const code of [null, "ERR_BOT_NETWORK", "ERR_TAILNET_NOT_READY", "ERR_TAILNET_PAUSED", "ECONNREFUSED"]) {
    const h = dial();
    const [tail] = h.sockets;
    if (code) tail.handlers.onError("offline", code);
    else { t.mock.timers.tick(1499); assert.equal(h.sockets.length, 1); t.mock.timers.tick(1); }
    assert.equal(tail.closed[0][0], 1006);
    assert.equal(h.sockets.length, 2);
    const pub = h.sockets[1];
    assert.equal(pub.url, binding.socketUrl);
    assert.deepEqual(pub.tls, { generation });
    tail.handlers.onOpen(); tail.handlers.onText("late"); tail.handlers.onError("late", "ERR_BOT_NETWORK"); tail.handlers.onClose(1006, "late");
    pub.handlers.onOpen(); pub.handlers.onOpen(); pub.handlers.onText("current");
    assert.equal(h.socket.probeTailnetPath, undefined);
    h.socket.send("one");
    h.socket.close();
    t.mock.timers.tick(10_000);
    assert.deepEqual(h.messages, ["current"]);
    assert.deepEqual(h.errors, []);
    assert.deepEqual(h.routes, [["public-wss", true]]);
    assert.deepEqual(tail.sent, []);
    assert.deepEqual(pub.sent, ["one"]);
  }
});

test("TLS, HTTP, policy, protocol and ambiguous failures never start a public dial", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const args of [["ERR_TLS_PIN_MISMATCH"], ["ERR_BOT_TLS"], ["ERR_TRANSPORT"], ["ERR_UNEXPECTED_BINARY_FRAME"],
    ["permission/denied"], ["ERR_BOT_NETWORK", { httpStatus: 403 }], ["ERR_BRIDGE_UNAVAILABLE", { httpStatus: 503 }],
    ["network"], ["protocol/bad-frame"], [undefined]]) {
    const h = dial();
    const [{ handlers }] = h.sockets;
    handlers.onError("unexpected HTTP 403", ...args);
    handlers.onOpen(); handlers.onError("late", "ERR_BOT_NETWORK");
    t.mock.timers.tick(2_000);
    assert.deepEqual(h.errors, [args[0] === "ERR_BRIDGE_UNAVAILABLE" ? "ERR_BOT_UNAVAILABLE" : "bot-route-rejected"]);
    assert.equal(h.sockets.length, 1);
    assert.deepEqual(h.routes, []);
  }
  assert.equal(isBotNetworkError("connect ECONNREFUSED 127.0.0.1:8443", "network"), true);
  assert.equal(isBotNetworkError("certificate has expired", "network"), false);
  assert.equal(isBotNetworkError("unexpected HTTP 503", "network"), false);
  const closed = dial();
  closed.sockets[0].handlers.onClose(1012, "permissions changed");
  t.mock.timers.tick(2_000);
  assert.deepEqual(closed.errors, [1012]);
  assert.equal(closed.sockets.length, 1);
  assert.throws(() => dial({ tailnetRoute: { ...tailnetRoute, nodeId: "bn_" + "f".repeat(32) } }), { code: "auth/invalid" });
});

test("previously supported single-path bindings, missing optional transport and stale dials stay isolated", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const options of [{ tailnetRoute: undefined }, { pinnedTransport: undefined }]) {
    const h = dial(options);
    assert.equal(h.sockets[0].url, binding.socketUrl);
    h.sockets[0].handlers.onOpen(); h.socket.close();
    assert.deepEqual(h.routes, [["public-wss", false]]);
  }
  const only = { binding: { ...binding, ...tailnetRoute, transport: "tailnet-wss" }, tailnetRoute: undefined };
  assert.throws(() => dial({ ...only, pinnedTransport: undefined }), { code: "protocol/incompatible" });
  const single = dial(only);
  assert.equal(single.sockets[0].tls, pin.toString("base64url"));
  single.sockets[0].handlers.onError("unavailable", "ERR_BOT_NETWORK");
  assert.equal(single.sockets.length, 1);
  for (const close of [true, false]) {
    const h = dial();
    if (close) h.socket.close(); else h.retire();
    t.mock.timers.tick(2_000);
    h.sockets[0].handlers.onOpen();
    assert.deepEqual(h.errors, close ? [] : ["generation-stale"]);
    assert.equal(h.sockets[0].closed.length, 1);
    assert.equal(h.sockets.length, 1);
    assert.deepEqual(h.routes, []);
  }
});

test("both route choices complete a single four-step Ed25519 handshake with the unchanged Gateway binding", async t => {
  const h = await createTaskHarness(t);
  for (const fallback of [false, true]) {
    const { value } = await h.account.connectBot(h);
    const routes = [];
    let publicOpens = 0;
    const generation = h.account.currentGeneration();
    const conn = await connectBotSession({ ...value, crypto: h.crypto, time: sampleTrustedTime,
      generation, isCurrent: () => true, tailnetRoute: routeFor(value.binding),
      publicTransport: { openSocket(...args) { publicOpens++; return h.publicTransport.openSocket(...args); } },
      pinnedTransport: { openSocket(url, expected, handlers) {
        assert.equal(url, tailnetRoute.socketUrl);
        assert.equal(expected, pin.toString("base64url"));
        if (!fallback) return h.publicTransport.openSocket(value.binding.socketUrl, { generation }, handlers);
        queueMicrotask(() => handlers.onError("target unavailable", "ERR_BOT_NETWORK"));
        return { close() { handlers.onOpen(); }, send() { assert.fail("lost candidate sent an offer"); } };
      } },
      onRoute: (...args) => routes.push(args), onPush() {}, onClosed() {}, heartbeatIntervalMs: 0 });
    conn.close();
    assert.deepEqual(routes, [[fallback ? "public-wss" : "tailnet-wss", fallback]]);
    assert.equal(publicOpens, Number(fallback));
    assert.equal(h.observedOffers.length, Number(fallback) + 1);
    assert.deepEqual(h.observedOffers.at(-1).binding, value.binding);
    assert.deepEqual(h.observedOffers.at(-1).lease, value.lease);
    assert.equal(h.observedOffers.at(-1).tailnetRoute, undefined);
  }
});

test("the Bot store reports the committed path and never retries a rejected pin", async t => {
  for (const code of ["ERR_BOT_NETWORK", "ERR_TLS_PIN_MISMATCH"]) {
    const events = [];
    let attempts = 0;
    const h = await createTaskHarness(t, { storeOptions: {
      onConnectionEvent: event => events.push(event),
      pinnedTransport: { openSocket(url, expected, handlers) {
        attempts++;
        assert.equal(url, tailnetRoute.socketUrl);
        assert.equal(expected, pin.toString("base64url"));
        queueMicrotask(() => handlers.onError("private socket failed", code));
        return { close() {}, send() { assert.fail("failed socket sent a frame"); } };
      } },
    } });
    const connect = h.account.connectBot;
    h.account.connectBot = async args => {
      const { value } = await connect(args);
      return { ok: true, value: { ...value, tailnetRoute: routeFor(value.binding) } };
    };
    await h.store.openBot(h.nodeId, h.botId);
    assert.equal(attempts, 1);
    assert.equal(events.some(event => event.kind === "retry"), false);
    if (code === "ERR_BOT_NETWORK") {
      assert.equal(h.store.getSnapshot().active.connectionState, "connected");
      const event = events.find(e => e.kind === "connected");
      assert.equal(event.route, "public-wss");
      assert.equal(event.fallback, true);
      assert.equal(h.observedOffers.length, 1);
    } else {
      assert.equal(events.find(e => e.kind === "closed")?.reason, "protocol");
      assert.equal(h.observedOffers.length, 0);
    }
    h.store.closeBot();
  }
});

test("cancelling a Bot connect while the private socket is opening closes it without fallback or offer", async t => {
  const h = await createTaskHarness(t);
  const { value } = await h.account.connectBot(h);
  const controller = new AbortController();
  let candidate, closed = 0, opened = 0;
  const result = connectBotSession({ ...value, crypto: h.crypto, time: sampleTrustedTime,
    generation: h.account.currentGeneration(), isCurrent: () => true, tailnetRoute: routeFor(value.binding), signal: controller.signal,
    publicTransport: { openSocket() { opened++; throw new Error("unexpected public dial"); } },
    pinnedTransport: { openSocket(_url, _pin, handlers) { candidate = handlers;
      return { close() { closed++; }, send() { assert.fail("cancelled candidate sent an offer"); } }; } },
    onPush() {}, onClosed() {}, heartbeatIntervalMs: 0 });
  await waitFor(() => candidate);
  controller.abort();
  await assert.rejects(result, { code: "authority/unavailable" });
  candidate.onError("offline", "ERR_BOT_NETWORK"); candidate.onOpen();
  assert.equal(opened, 0);
  assert.equal(closed, 1);
  assert.deepEqual(h.observedOffers, []);
});

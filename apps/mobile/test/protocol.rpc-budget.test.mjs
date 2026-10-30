/** Local RPC admission, cancellation and total-deadline regression coverage. */
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";

import { createConnection, DEFAULT_MAX_QUEUED_REQUESTS, RpcLocalError } from "../src/protocol/connection.ts";
import { ClientProtocolError } from "../src/protocol/errors.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { createFakeBridge, FakeTransport, silent, sleep, wireError } from "./protocol.fake-peer.mjs";

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function observe(promise) {
  return promise.then(value => ({ value }), error => ({ error }));
}

async function failure(result, code, dispatchState, stage) {
  const { error } = await result;
  assert.ok(error instanceof ClientProtocolError);
  assert.ok(error instanceof RpcLocalError);
  assert.equal(error.code, code);
  assert.deepEqual(error.details, { dispatchState, stage });
  assert.deepEqual(error.toWire().details, error.details);
  return error;
}

async function waitUntil(predicate) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(2);
  }
  assert.fail("timed out waiting for fake peer");
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const rpc = (connection, sessionId, timeout = 1_000, options) => connection.rpc("session/stop", { sessionId }, timeout, options);
const requests = harness => harness.bridge.reqsFor("session/stop");
function reply(harness, request, value = { accepted: true }) {
  harness.transport.emit({ t: "res", id: request.id, ok: true, value });
}

async function makeHarness(t, options = {}) {
  const transport = new FakeTransport();
  if (options.ignoreCloseAck) {
    const open = transport.openSocket.bind(transport);
    transport.openSocket = (...args) => ({ ...open(...args), close() {} });
  }
  const crypto = createNodeCrypto();
  const device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, { expectedDevice: device, limits: { maxInFlight: options.maxInFlight ?? 1 } });
  const binding = await bridge.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  const connectionOptions = { transport, crypto, binding, platform: "test", appVersion: "0.0.1",
    ...(options.maxQueuedRequests === undefined ? {} : { maxQueuedRequests: options.maxQueuedRequests }),
    ...(options.now === undefined ? {} : { now: options.now }) };
  const connection = createConnection(connectionOptions);
  t.after(() => connection.close());
  await connection.connect();
  return { transport, crypto, bridge, binding, connection, connectionOptions };
}

function delayNextId(crypto) {
  const gate = deferred();
  const original = crypto.randomBytes.bind(crypto);
  let delayed = false;
  crypto.randomBytes = size => {
    if (size === 6 && !delayed) { delayed = true; return gate.promise; }
    return original(size);
  };
  return gate;
}

test("RPC budget: configured queue capacity is validated and zero disables waiting", async t => {
  const harness = await makeHarness(t, { maxQueuedRequests: 0 });
  for (const invalid of [null, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1"]) {
    assert.throws(() => createConnection({ ...harness.connectionOptions, maxQueuedRequests: invalid }), RangeError);
  }
  harness.bridge.on("session/stop", silent());
  const first = observe(rpc(harness.connection, "first"));
  await waitUntil(() => requests(harness).length === 1);
  const error = await failure(observe(rpc(harness.connection, "overflow")), "transport/queue-full", "not_started", "admission");
  assert.equal(error.retryable, false);
  assert.equal(harness.connection.isReady, true);
  reply(harness, requests(harness)[0]);
  assert.equal((await first).value.accepted, true);
  assert.equal(requests(harness).length, 1);
});

test("RPC budget: default capacity counts only waiting calls and recovers after draining", async t => {
  const harness = await makeHarness(t);
  harness.bridge.on("session/stop", silent());
  const running = observe(rpc(harness.connection, "running", 5_000));
  await waitUntil(() => requests(harness).length === 1);
  const controller = new AbortController();
  const queued = Array.from({ length: DEFAULT_MAX_QUEUED_REQUESTS }, (_, i) => observe(rpc(harness.connection, `queued-${i}`, 5_000, { signal: controller.signal })));
  await failure(observe(rpc(harness.connection, "overflow")), "transport/queue-full", "not_started", "admission");
  controller.abort();
  for (const result of queued) await failure(result, "transport/aborted", "not_started", "queued");
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  reply(harness, requests(harness)[0]);
  await running;
  harness.bridge.on("session/stop", () => ({ accepted: true }));
  assert.equal((await rpc(harness.connection, "after-drain")).accepted, true);
  assert.equal(requests(harness).length, 2);
});

test("RPC budget: queued deadline expires before a released slot and never dispatches", async t => {
  let clock = Date.now();
  const harness = await makeHarness(t, { now: () => clock });
  harness.bridge.on("session/stop", silent());
  const first = observe(rpc(harness.connection, "running", 1_000));
  await waitUntil(() => requests(harness).length === 1);
  const expired = observe(rpc(harness.connection, "expired", 100));
  const next = observe(rpc(harness.connection, "next", 1_000));
  clock += 101; // Slot transfer runs before the expired call's timer callback.
  reply(harness, requests(harness)[0]);
  await first;
  await failure(expired, "transport/timeout", "not_started", "queued");
  await waitUntil(() => requests(harness).length === 2);
  assert.equal(requests(harness)[1].args.sessionId, "next");
  reply(harness, requests(harness)[1]);
  await next;
});

test("RPC budget: queue time reduces the response budget and late replies cannot win", async t => {
  let clock = Date.now();
  const harness = await makeHarness(t, { now: () => clock });
  harness.bridge.on("session/stop", silent());
  const first = observe(rpc(harness.connection, "running", 1_000));
  await waitUntil(() => requests(harness).length === 1);
  const queued = observe(rpc(harness.connection, "queued", 100));
  clock += 60;
  reply(harness, requests(harness)[0]);
  await first;
  await waitUntil(() => requests(harness).length === 2);
  clock += 41;
  reply(harness, requests(harness)[1]);
  const error = await failure(queued, "transport/timeout", "unknown", "awaiting-response");
  assert.equal(error.retryable, true);
  harness.bridge.on("session/stop", () => ({ accepted: true }));
  assert.equal((await rpc(harness.connection, "after-timeout")).accepted, true);
});

test("RPC budget: actual queued timeout removes the waiter while the slot remains occupied", async t => {
  const harness = await makeHarness(t, { maxQueuedRequests: 1 });
  harness.bridge.on("session/stop", silent());
  const first = observe(rpc(harness.connection, "running"));
  await waitUntil(() => requests(harness).length === 1);
  const expiring = observe(rpc(harness.connection, "expiring", 20));
  await sleep(30);
  await failure(expiring, "transport/timeout", "not_started", "queued");
  const next = observe(rpc(harness.connection, "next"));
  reply(harness, requests(harness)[0]);
  await first;
  await waitUntil(() => requests(harness).length === 2);
  assert.equal(requests(harness)[1].args.sessionId, "next");
  reply(harness, requests(harness)[1]);
  await next;
});

test("RPC budget: pre-abort has no admission/crypto side effect and invalid timeouts fail locally", async t => {
  const harness = await makeHarness(t);
  let idCalls = 0;
  const original = harness.crypto.randomBytes.bind(harness.crypto);
  harness.crypto.randomBytes = size => { if (size === 6) idCalls++; return original(size); };
  const controller = new AbortController();
  controller.abort(new Error("private reason should not be logged"));
  await failure(observe(rpc(harness.connection, "cancelled", 100, { signal: controller.signal })), "transport/aborted", "not_started", "admission");
  for (const timeout of [-1, NaN, Infinity, 2_147_483_648, "10"]) {
    await failure(observe(rpc(harness.connection, "invalid", timeout)), "protocol/args-invalid", "not_started", "admission");
  }
  await failure(observe(rpc(harness.connection, "zero", 0)), "transport/timeout", "not_started", "preparing");
  assert.equal(idCalls, 0);
  assert.equal(requests(harness).length, 0);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("RPC budget: abort removes a queued waiter without disturbing FIFO slot transfer", async t => {
  const harness = await makeHarness(t, { maxQueuedRequests: 2 });
  harness.bridge.on("session/stop", silent());
  const first = observe(rpc(harness.connection, "first"));
  await waitUntil(() => requests(harness).length === 1);
  const controller = new AbortController();
  const cancelled = observe(rpc(harness.connection, "cancelled", 1_000, { signal: controller.signal }));
  const second = observe(rpc(harness.connection, "second"));
  controller.abort();
  const error = await failure(cancelled, "transport/aborted", "not_started", "queued");
  assert.equal(error.retryable, false);
  const third = observe(rpc(harness.connection, "third")); // Freed waiting capacity is reusable.
  reply(harness, requests(harness)[0]);
  await first;
  await waitUntil(() => requests(harness).length === 2);
  assert.equal(requests(harness)[1].args.sessionId, "second");
  reply(harness, requests(harness)[1]);
  await second;
  await waitUntil(() => requests(harness).length === 3);
  assert.equal(requests(harness)[2].args.sessionId, "third");
  reply(harness, requests(harness)[2]);
  await third;
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("RPC budget: abort during ID generation transfers the slot and ignores late crypto", async t => {
  const harness = await makeHarness(t);
  const gate = delayNextId(harness.crypto);
  const controller = new AbortController();
  const cancelled = observe(rpc(harness.connection, "cancelled", 1_000, { signal: controller.signal }));
  const next = observe(rpc(harness.connection, "next"));
  controller.abort();
  await failure(cancelled, "transport/aborted", "not_started", "preparing");
  assert.equal((await next).value.accepted, true);
  gate.resolve(new Uint8Array(6));
  await flush();
  assert.deepEqual(requests(harness).map(req => req.args.sessionId), ["next"]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("RPC budget: stalled crypto times out, frees its slot, and its late rejection is observed", async t => {
  const harness = await makeHarness(t);
  const gate = delayNextId(harness.crypto);
  const timedOut = observe(rpc(harness.connection, "stalled", 20));
  const next = observe(rpc(harness.connection, "next"));
  await sleep(30);
  await failure(timedOut, "transport/timeout", "not_started", "preparing");
  assert.equal((await next).value.accepted, true);
  gate.reject(new Error("late randomBytes failure"));
  await flush(); // node:test fails on an unhandledRejection from the abandoned crypto.
  assert.deepEqual(requests(harness).map(req => req.args.sessionId), ["next"]);
});

test("RPC budget: expired crypto cannot dispatch before its timer callback runs", async t => {
  let clock = Date.now();
  const harness = await makeHarness(t, { now: () => clock });
  const gate = delayNextId(harness.crypto);
  const expired = observe(rpc(harness.connection, "expired", 100));
  clock += 101;
  gate.resolve(new Uint8Array(6));
  await failure(expired, "transport/timeout", "not_started", "preparing");
  assert.equal(requests(harness).length, 0);
  assert.equal((await rpc(harness.connection, "next")).accepted, true);
});

test("RPC budget: close immediately settles queued and preparing calls before native close acknowledgement", async t => {
  const harness = await makeHarness(t, { ignoreCloseAck: true });
  const gate = delayNextId(harness.crypto);
  const controller = new AbortController();
  const preparing = observe(rpc(harness.connection, "preparing", 1_000, { signal: controller.signal }));
  const queued = observe(rpc(harness.connection, "queued", 1_000, { signal: controller.signal }));
  // Model a native transport which acknowledges close only via the fallback.
  harness.connection.close();
  await failure(preparing, "transport/closed", "not_started", "preparing");
  await failure(queued, "transport/closed", "not_started", "queued");
  gate.resolve(new Uint8Array(6));
  await flush();
  assert.equal(requests(harness).length, 0);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  harness.transport.serverClose(1000, "closed");
  await flush();
});

test("RPC budget: old ID completion cannot dispatch on a replacement connection generation", async t => {
  const harness = await makeHarness(t);
  const gate = delayNextId(harness.crypto);
  const old = observe(rpc(harness.connection, "old"));
  harness.connection.close();
  await failure(old, "transport/closed", "not_started", "preparing");
  await flush();
  harness.bridge.generation++;
  const replacement = createConnection(harness.connectionOptions);
  t.after(() => replacement.close());
  await replacement.connect();
  gate.resolve(new Uint8Array(6));
  await flush();
  assert.equal((await rpc(replacement, "replacement")).accepted, true);
  assert.deepEqual(requests(harness).map(req => req.args.sessionId), ["replacement"]);
});

test("RPC budget: sent abort is unknown, sends no cancellation, and ignores late responses", async t => {
  const harness = await makeHarness(t);
  harness.bridge.on("session/stop", silent());
  const controller = new AbortController();
  const cancelled = observe(rpc(harness.connection, "sent", 1_000, { signal: controller.signal }));
  await waitUntil(() => requests(harness).length === 1);
  controller.abort();
  await failure(cancelled, "transport/aborted", "unknown", "awaiting-response");
  reply(harness, requests(harness)[0]);
  await flush();
  assert.equal(requests(harness).length, 1);
  assert.equal(harness.connection.isReady, true);
  harness.bridge.on("session/stop", () => ({ accepted: true }));
  assert.equal((await rpc(harness.connection, "next")).accepted, true);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("RPC budget: synchronous send error is conservatively unknown and releases the slot", async t => {
  const harness = await makeHarness(t);
  const original = harness.transport.onFrame;
  harness.transport.onFrame = frame => {
    if (frame.t === "req" && frame.args.sessionId === "broken") throw new Error("send failed after an unknown write");
    original(frame);
  };
  const broken = observe(rpc(harness.connection, "broken"));
  const next = observe(rpc(harness.connection, "next"));
  await failure(broken, "transport/closed", "unknown", "dispatching");
  assert.equal((await next).value.accepted, true);
});

test("RPC budget: synchronous close during send settles one promise and drains no queued work", async t => {
  const harness = await makeHarness(t);
  const original = harness.transport.onFrame;
  harness.transport.onFrame = frame => {
    if (frame.t === "req") harness.connection.close();
    original(frame);
  };
  const sent = observe(rpc(harness.connection, "sent"));
  const queued = observe(rpc(harness.connection, "queued"));
  await failure(sent, "transport/closed", "unknown", "dispatching");
  await failure(queued, "transport/closed", "not_started", "queued");
  await flush(); // Also detects detached/unhandled result rejections.
  assert.deepEqual(requests(harness).map(req => req.args.sessionId), ["sent"]);
});

test("RPC budget: abort immediately after slot release cannot lose or duplicate the transferred slot", async t => {
  const harness = await makeHarness(t);
  harness.bridge.on("session/stop", silent());
  const first = observe(rpc(harness.connection, "first"));
  await waitUntil(() => requests(harness).length === 1);
  const gate = delayNextId(harness.crypto);
  const controller = new AbortController();
  const cancelled = observe(rpc(harness.connection, "cancelled", 1_000, { signal: controller.signal }));
  const next = observe(rpc(harness.connection, "next"));
  reply(harness, requests(harness)[0]);
  await first;
  controller.abort(); // Transferred slot is now preparing its delayed ID.
  await failure(cancelled, "transport/aborted", "not_started", "preparing");
  await waitUntil(() => requests(harness).length === 2);
  assert.equal(requests(harness)[1].args.sessionId, "next");
  gate.resolve(new Uint8Array(6));
  await flush();
  assert.equal(requests(harness).length, 2);
  reply(harness, requests(harness)[1]);
  await next;
});

test("RPC budget: success and wire rejection remove abort listeners without rewriting server errors", async t => {
  const harness = await makeHarness(t);
  const controller = new AbortController();
  assert.equal((await rpc(harness.connection, "ok", 100, { signal: controller.signal })).accepted, true);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  harness.bridge.on("session/stop", () => ({ __error: wireError("session/not-found", "gone", false) }));
  const { error } = await observe(rpc(harness.connection, "missing", 100, { signal: controller.signal }));
  assert.ok(error instanceof ClientProtocolError);
  assert.equal(error.code, "session/not-found");
  assert.equal(error instanceof RpcLocalError, false);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  controller.abort();
  await flush();
});

test("RPC budget: network close settles every phase without transferring occupied slots", async t => {
  const harness = await makeHarness(t, { maxInFlight: 2 });
  harness.bridge.on("session/stop", silent());
  const gate = delayNextId(harness.crypto);
  const controller = new AbortController();
  const preparing = observe(rpc(harness.connection, "preparing", 1_000, { signal: controller.signal }));
  const sent = observe(rpc(harness.connection, "sent", 1_000, { signal: controller.signal }));
  const queued = observe(rpc(harness.connection, "queued", 1_000, { signal: controller.signal }));
  await waitUntil(() => requests(harness).length === 1);
  harness.transport.serverClose(1006, "network dropped");
  const closed = await failure(preparing, "transport/closed", "not_started", "preparing");
  assert.equal(closed.retryable, true);
  await failure(sent, "transport/closed", "unknown", "awaiting-response");
  await failure(queued, "transport/closed", "not_started", "queued");
  gate.reject(new Error("late crypto after network close"));
  await flush();
  assert.deepEqual(requests(harness).map(req => req.args.sessionId), ["sent"]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("RPC budget: a blocking send consumes the remaining total deadline", async t => {
  let clock = Date.now();
  const harness = await makeHarness(t, { now: () => clock });
  const original = harness.transport.onFrame;
  harness.transport.onFrame = frame => {
    if (frame.t === "req" && frame.args.sessionId === "slow-send") clock += 101;
    original(frame);
  };
  await failure(observe(rpc(harness.connection, "slow-send", 100)), "transport/timeout", "unknown", "awaiting-response");
  assert.equal((await rpc(harness.connection, "next")).accepted, true);
});

test("RPC budget: serialization and frame-budget failures release slots before dispatch", async t => {
  const harness = await makeHarness(t);
  await failure(observe(rpc(harness.connection, "x".repeat(256 * 1024))), "transport/frame-too-large", "not_started", "preparing");
  const circular = {}; circular.self = circular;
  await failure(observe(harness.connection.rpc("session/stop", circular, 100)), "transport/error", "not_started", "preparing");
  assert.equal(requests(harness).length, 0);
  assert.equal((await rpc(harness.connection, "next")).accepted, true);
});

test("RPC budget: abort or deadline during JSON serialization prevents dispatch", async t => {
  let clock = Date.now();
  const harness = await makeHarness(t, { now: () => clock });
  const controller = new AbortController();
  const cancelledArgs = { toJSON() { controller.abort(); return { sessionId: "cancelled" }; } };
  await failure(observe(harness.connection.rpc("session/stop", cancelledArgs, 100, { signal: controller.signal })),
    "transport/aborted", "not_started", "preparing");
  const expiredArgs = { toJSON() { clock += 101; return { sessionId: "expired" }; } };
  await failure(observe(harness.connection.rpc("session/stop", expiredArgs, 100)),
    "transport/timeout", "not_started", "preparing");
  assert.equal(requests(harness).length, 0);
  assert.equal((await rpc(harness.connection, "next")).accepted, true);
});

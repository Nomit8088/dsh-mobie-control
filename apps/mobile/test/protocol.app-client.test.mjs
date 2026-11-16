/**
 * AppClient tests: host lifecycle, automatic reconnect with backoff, §6.6
 * recovery order, close-code decisions, background suppression, session/send
 * idempotent outbox and pending recovery fan-out.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createAppClient } from "../src/protocol/app-client.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { FakeTransport, createFakeBridge, silent, sleep, wireError } from "./protocol.fake-peer.mjs";

async function waitUntil(predicate, timeoutMs = 8_000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = predicate();
    if (result !== undefined && result !== false && result !== null) return result;
    await sleep(5);
  }
  throw new Error("timeout waiting for " + label);
}

class MemoryStore {
  constructor() {
    this.map = new Map();
  }
  async get(key) {
    return this.map.get(key) ?? null;
  }
  async set(key, value) {
    this.map.set(key, value);
  }
  async delete(key) {
    this.map.delete(key);
  }
  async keys(prefix = "") {
    return [...this.map.keys()].filter((key) => key.startsWith(prefix));
  }
}

function makeEvents() {
  const events = {
    phases: [],
    network: [],
    events: [],
    assistant: [],
    subEnds: [],
    resync: [],
    rebaseline: [],
    approvals: [],
    questions: [],
    closed: [],
    revoked: [],
    byes: [],
  };
  events.callbacks = {
    onConnectionDiagnostic: (value) => events.network.push(value),
    onPhase: (phase) => events.phases.push(phase),
    onEvent: (frame) => events.events.push(frame),
    onAssistant: (frame) => events.assistant.push(frame),
    onSubEnd: (frame) => events.subEnds.push(frame),
    onApproval: (frame) => events.approvals.push(frame),
    onQuestion: (frame) => events.questions.push(frame),
    onInteractionClosed: (frame) => events.closed.push(frame),
    onBindingRevoked: (frame) => events.revoked.push(frame),
    onBye: (frame) => events.byes.push(frame),
    onResyncRequired: (sessionId, reason) => events.resync.push({ sessionId, reason }),
    onAssistantRebaseline: (sessionId, attemptId, reason) => events.rebaseline.push({ sessionId, attemptId, reason }),
  };
  return events;
}

async function makeApp(options = {}) {
  const transport = new FakeTransport();
  const crypto = createNodeCrypto();
  const device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, {
    expectedDevice: device,
    ...(options.bridgeOptions ?? {}),
  });
  const binding = await bridge.hostBinding({
    deviceId: device.deviceId,
    devicePubKey: device.publicKeyB64url,
    ...(options.bindingOverrides ?? {}),
  });
  const events = makeEvents();
  const store = new MemoryStore();
  const client = createAppClient({
    transport,
    crypto,
    store,
    events: events.callbacks,
    appVersion: "0.0.1",
    platform: "test",
    ...(options.backoff === undefined ? { backoff: { minMs: 10, maxMs: 40 } } : { backoff: options.backoff }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { transport, crypto, device, bridge, binding, client, events, store };
}

function phaseKinds(events) {
  return events.phases.map((phase) => phase.kind);
}

test("app-client: connectHost reaches ready, refreshSessions works and disconnect stops reconnecting", async () => {
  const harness = await makeApp();
  harness.bridge.listItems = [{ sessionId: "s_1", title: "One" }];
  const hello = await harness.client.connectHost(harness.binding);
  assert.equal(hello.host.hostId, harness.bridge.hostId);
  assert.equal(harness.client.phase.kind, "ready");
  assert.equal(harness.client.currentHost.hostId, harness.bridge.hostId);
  assert.equal(harness.client.reconnecting, false);
  assert.equal(harness.client.connectionDiagnostics.transport, "tailnet");
  assert.ok(harness.client.connectionDiagnostics.connectDurationMs >= 0);
  assert.equal(harness.client.connectionDiagnostics.roundTripMs, undefined, "no fabricated RTT before heartbeat");
  assert.ok(Object.isFrozen(harness.client.connectionDiagnostics));
  assert.equal(harness.events.network.at(-1), harness.client.connectionDiagnostics);

  const sessions = await harness.client.refreshSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].sessionId, "s_1");
  await waitUntil(async () => (await harness.store.get("client/" + harness.bridge.hostId + "/lastSeenAt")) !== null, 2_000, "lastSeenAt persisted");

  await harness.client.disconnect();
  assert.equal(harness.client.phase.kind, "offline");
  assert.deepEqual(harness.client.connectionDiagnostics, {});
  assert.equal(harness.events.network.at(-1), harness.client.connectionDiagnostics);
  assert.equal(harness.transport.sockets.length, 1);
  await sleep(60);
  assert.equal(harness.transport.sockets.length, 1, "explicit disconnect must stop the reconnect loop");
});

test("app-client: heartbeat diagnostics clear on disconnect and stale socket cannot republish", async t => {
  const h = await makeApp({ bridgeOptions: { limits: { pingIntervalMs: 10, pongTimeoutMs: 500 } } });
  t.after(() => h.client.disconnect());
  await h.client.connectHost(h.binding);
  await waitUntil(() => h.client.connectionDiagnostics.roundTripMs !== undefined, 2000, "RTT measurement");
  assert.equal(h.client.connectionDiagnostics.transport, "tailnet");
  assert.ok(Number.isInteger(h.client.connectionDiagnostics.roundTripMs));
  const oldSocket = h.transport.sockets[0], ping = h.bridge.pings[0];
  const snapshot = h.client.connectionDiagnostics;
  await h.client.disconnect();
  const eventCount = h.events.network.length;
  oldSocket.handlers.onText(JSON.stringify({ t: "pong", at: ping.at, serverTime: Date.now() }));
  await sleep(5);
  assert.deepEqual(h.client.connectionDiagnostics, {});
  assert.equal(h.events.network.length, eventCount);
  assert.ok(snapshot.roundTripMs >= 0, "previous snapshot is immutable");
});

test("app-client: five connect failures stop even when background reconnect is enabled", async () => {
  const harness = await makeApp({ backoff: { minMs: 5, maxMs: 5 } });
  harness.transport.openError = new Error("offline");
  harness.client.setBackgroundEnabled(true);
  await assert.rejects(() => harness.client.connectHost(harness.binding));
  await waitUntil(() => harness.client.phase.kind === "fatal", 2_000, "attempt limit");
  assert.equal(harness.client.phase.code, "auth/attempt-limit");
  await sleep(40);
  assert.equal(harness.client.phase.kind, "fatal");
  assert.equal(harness.transport.sockets.length, 0);
  harness.client.setForeground(false);
  harness.client.setForeground(true);
  await sleep(40);
  assert.equal(harness.client.phase.kind, "fatal", "background or foreground resume must not bypass the stop");
});

test("app-client: reconnect runs the §6.6 recovery order and buffers the new snapshot", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  const opened = await harness.client.openSession("s_1");
  assert.equal(opened.snapshot.cursor, 0);
  harness.bridge.snapshotFactory = () => ({
    header: {},
    cursor: 42,
    records: [{ type: "event", event: { type: "user/message", seq: 42, time: 1, data: {} } }],
    hasMore: true,
    projections: {},
  });
  const reqMark = harness.bridge.reqs.length;
  harness.bridge.drop(4009, "host-restart");

  await waitUntil(
    () => harness.client.phase.kind === "ready" && harness.transport.sockets.length === 2,
    8_000,
    "reconnect ready",
  );
  const recoveryReqs = harness.bridge.reqs.slice(reqMark).map((req) => req.method);
  // A host that serves the scoped page does NOT need the global list during
  // recovery: the store re-reads the current scope once it is ready, so a
  // global read here would be a second full scan of every session.
  assert.deepEqual(recoveryReqs.slice(0, 2), ["pending/list", "session/subscribe"]);
  assert.equal(recoveryReqs.includes("session/list"), false, "a paged host skips the global list during recovery");
  assert.ok(phaseKinds(harness.events).includes("reconnecting"));
  assert.ok(phaseKinds(harness.events).includes("handshaking"));
  await waitUntil(() => harness.events.resync.some((entry) => entry.reason === "reconnected"), 2_000, "reconnected resync signal");
  const resyncEntry = harness.events.resync.find((entry) => entry.reason === "reconnected");
  assert.equal(resyncEntry.sessionId, "s_1");

  const subscribeCount = harness.bridge.reqsFor("session/subscribe").length;
  const rebuilt = await harness.client.openSession("s_1");
  assert.equal(rebuilt.snapshot.cursor, 42); // buffered from recovery, not a new subscribe
  assert.equal(harness.bridge.reqsFor("session/subscribe").length, subscribeCount);
  assert.equal(harness.client.activeSessionId, "s_1");
  await harness.client.disconnect();
});

test("app-client: pending/list is applied before the session snapshot during recovery", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  await harness.client.openSession("s_1");
  harness.bridge.pendingRevision = 7;
  harness.bridge.pendingItems = [
    {
      kind: "approval",
      pendingId: "p_recovered_a",
      sessionId: "s_1",
      agentId: "s_1",
      toolName: "bash",
      createdAt: 1,
      answerable: true,
    },
    {
      kind: "question",
      pendingId: "p_recovered_q",
      sessionId: "s_1",
      agentId: "s_1",
      callId: "call_9",
      phase: "continued",
      answerPath: "answer",
      questions: [{ id: "q1", question: "选哪个" }],
      createdAt: 2,
      answerable: true,
    },
  ];
  harness.bridge.drop(4009, "host-restart");
  await waitUntil(() => harness.client.phase.kind === "ready" && harness.transport.sockets.length === 2, 8_000, "reconnect");
  assert.ok(harness.events.approvals.some((frame) => frame.pendingId === "p_recovered_a"));
  assert.ok(harness.events.questions.some((frame) => frame.pendingId === "p_recovered_q"));
  assert.equal(harness.client.pendingRevision, 7);
  await harness.client.disconnect();
});

test("app-client: revoked 4001 stops the reconnect loop and reports phase revoked", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  harness.bridge.sendRevoked();
  harness.bridge.sendBye(4001, "revoked");
  await waitUntil(() => harness.client.phase.kind === "revoked", 3_000, "revoked phase");
  assert.equal(harness.events.revoked.length, 1);
  await sleep(120);
  assert.equal(harness.transport.sockets.length, 1, "revoked binding must never reconnect");
  assert.equal(
    harness.events.phases.filter((phase) => phase.kind === "revoked").length,
    1,
    "terminal revoked phase must be emitted exactly once",
  );
});

test("app-client: superseded 4005 and version 4002 are fatal without retry loops", async () => {
  const superseded = await makeApp();
  await superseded.client.connectHost(superseded.binding);
  superseded.bridge.sendBye(4005, "superseded");
  await waitUntil(() => superseded.client.phase.kind === "fatal", 3_000, "superseded fatal");
  await sleep(120);
  assert.equal(superseded.transport.sockets.length, 1);
  assert.equal(superseded.client.reconnecting, false);

  const version = await makeApp();
  await version.client.connectHost(version.binding);
  version.bridge.sendBye(4002, "version-unsupported");
  await waitUntil(() => version.client.phase.kind === "fatal", 3_000, "version fatal");
  await sleep(120);
  assert.equal(version.transport.sockets.length, 1);
});

test("app-client: background suppresses reconnects and foreground retries immediately", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  harness.client.setForeground(false);
  harness.bridge.drop(4009, "host-restart");
  await sleep(120);
  assert.equal(harness.transport.sockets.length, 1, "background must not reconnect");
  assert.equal(harness.client.phase.kind, "offline");

  harness.client.setForeground(true);
  await waitUntil(() => harness.client.phase.kind === "ready" && harness.transport.sockets.length === 2, 8_000, "foreground retry");
  await harness.client.disconnect();
});

test("app-client: session/send outbox retries with the same requestId after a drop", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  let firstSend = null;
  harness.bridge.on("session/send", async (args) => {
    if (firstSend === null) {
      firstSend = args.requestId;
      harness.bridge.drop(4009, "drop during send");
      return silent();
    }
    return { accepted: true };
  });
  const sent = await harness.client.sendMessage("s_1", "hello", "queue", "r_stable_test_0001");
  assert.equal(sent.accepted, true);
  await waitUntil(() => harness.transport.sockets.length === 2, 8_000, "reconnect after send drop");
  const requests = harness.bridge.reqsFor("session/send");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].args.requestId, "r_stable_test_0001");
  assert.equal(requests[1].args.requestId, "r_stable_test_0001");
  assert.equal(firstSend, "r_stable_test_0001");
  await harness.client.disconnect();
});

test("app-client: unconfirmed send is not retried across a bridge restart (hostBootId change)", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  harness.bridge.on("session/send", async () => {
    harness.bridge.drop(4009, "bridge restarting");
    return silent();
  });
  // Simulate the bridge restarting before the client reconnects.
  const originalHostBootId = harness.bridge.hostBootId;
  const pending = harness.client.sendMessage("s_1", "hello", "queue", "r_stable_restart_1");
  await waitUntil(() => harness.transport.sockets.length === 1 && harness.bridge.reqsFor("session/send").length === 1, 5_000, "send attempted");
  harness.bridge.hostBootId = "hb_other_boot";
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, "session/send-interrupted");
    assert.equal(error.retryable, false);
    return true;
  });
  assert.notEqual(harness.bridge.hostBootId, originalHostBootId);
  await harness.client.disconnect();
});

test("app-client: switchHost tears down the old host and clears transient session state", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  await harness.client.openSession("s_1");
  assert.equal(harness.client.activeSessionId, "s_1");

  const bridgeB = await createFakeBridge(harness.transport, {});
  const device = harness.device;
  const bindingB = await bridgeB.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  bridgeB.listItems = [{ sessionId: "s_b" }];
  bridgeB.attach(harness.transport);

  await harness.client.switchHost(bindingB);
  assert.equal(harness.client.currentHost.hostId, bridgeB.hostId);
  assert.equal(harness.client.phase.kind, "ready");
  assert.equal(harness.client.activeSessionId, null, "transient session state must not leak across hosts");
  assert.equal(harness.bridge.hellos.length, 1, "old host must not be re-dialed");
  assert.equal(bridgeB.hellos.length, 1, "new host is dialed");
  await harness.client.disconnect();
});

test("app-client: answerApproval/answerQuestion proxy to the connection", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  const approval = await harness.client.answerApproval("p_1", "allowed-once");
  assert.equal(approval.submitted, true);
  assert.equal(approval.settleState, "submitted");
  assert.deepEqual(harness.bridge.reqsFor("approval/respond")[0].args, { pendingId: "p_1", value: "allowed-once" });

  const question = await harness.client.answerQuestion("p_2", [{ id: "q1", selected: ["A"] }]);
  assert.equal(question.submitted, true);
  assert.deepEqual(harness.bridge.reqsFor("question/respond")[0].args, {
    pendingId: "p_2",
    answers: [{ id: "q1", selected: ["A"] }],
  });
  await harness.client.disconnect();
});

test("app-client: post-reconnect frames are routed to ClientEvents; stale frames are ignored", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  const { subId } = await harness.client.openSession("s_1");
  harness.bridge.sendEvent(subId, 1, "user/message", { text: "first" });
  await waitUntil(() => harness.events.events.length === 1, 3_000, "first event");
  harness.bridge.snapshotFactory = () => ({ header: {}, cursor: 10, records: [], hasMore: false, projections: {} });
  harness.bridge.drop(4009, "host-restart");
  await waitUntil(() => harness.client.phase.kind === "ready" && harness.transport.sockets.length === 2, 8_000, "reconnect");
  await harness.client.openSession("s_1");
  const newSub = harness.client.activeSessionId === "s_1" ? harness.bridge.subscriptions.keys().next().value : null;
  assert.ok(newSub !== null);
  // Send an event for the *old* subId — it must be dropped, not routed.
  harness.bridge.sendEvent(subId, 2, "user/message", { text: "stale" });
  await sleep(30);
  assert.equal(harness.events.events.length, 1);
  await harness.client.disconnect();
});

test("app-client: recovery subscribe failure still completes recovery and signals resync", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  await harness.client.openSession("s_1");
  harness.bridge.on("session/subscribe", () => ({ __error: wireError("session/history-unavailable", "nope", true) }));
  harness.bridge.drop(4009, "host-restart");
  await waitUntil(() => harness.client.phase.kind === "ready" && harness.transport.sockets.length === 2, 8_000, "recovery ready");
  assert.ok(harness.events.resync.some((entry) => entry.reason === "recovery-subscribe-failed"));
  await harness.client.disconnect();
});

test("app-client: sendMessage while offline is queued and flushed with a stable requestId", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  harness.client.setForeground(false);
  harness.bridge.drop(4009, "offline");
  await sleep(60);
  const pending = harness.client.sendMessage("s_1", "queued text", "queue", "r_offline_stable_01");
  harness.client.setForeground(true);
  const sent = await pending;
  assert.equal(sent.accepted, true);
  const requests = harness.bridge.reqsFor("session/send");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].args.requestId, "r_offline_stable_01");
  await harness.client.disconnect();
});

// ---------------------------------------------------------------------------
// Opening-snapshot coalescing
// ---------------------------------------------------------------------------

test("app-client: concurrent openSession calls share ONE session/subscribe", async () => {
  // The opening snapshot is the most expensive single frame in mobile/v2, and two
  // code paths (the store's subscribe and the reconnect/resync path) can ask for
  // the same session in the same tick. Each duplicate used to re-transfer the
  // whole window, which is exactly the "opening a session hangs" symptom.
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  harness.bridge.snapshotFactory = () => ({
    header: {},
    cursor: 7,
    records: [{ type: "event", event: { type: "user/message", seq: 7, time: 1, data: {} } }],
    hasMore: true,
    projections: {},
  });
  const before = harness.bridge.reqsFor("session/subscribe").length;
  const [first, second, third] = await Promise.all([
    harness.client.openSession("s_1"),
    harness.client.openSession("s_1"),
    harness.client.openSession("s_1"),
  ]);
  // One subscribe for all three callers, and every caller sees the same window.
  assert.equal(harness.bridge.reqsFor("session/subscribe").length - before, 1);
  assert.equal(first.subId, second.subId);
  assert.equal(second.subId, third.subId);
  assert.equal(first.snapshot.cursor, 7);
  // A later, sequential open is a real open again: the coalescing only covers
  // overlapping calls, never a stale result.
  await harness.client.openSession("s_1");
  assert.equal(harness.bridge.reqsFor("session/subscribe").length - before, 2);
  await harness.client.disconnect();
});

test("app-client: a failed open is not cached for the next caller", async () => {
  const harness = await makeApp();
  await harness.client.connectHost(harness.binding);
  harness.bridge.requestHook = (method) => {
    if (method === "session/subscribe") throw wireError("session/not-found", "no such session");
    return undefined;
  };
  const before = harness.bridge.reqsFor("session/subscribe").length;
  const results = await Promise.allSettled([harness.client.openSession("s_404"), harness.client.openSession("s_404")]);
  assert.equal(results.every((result) => result.status === "rejected"), true);
  assert.equal(harness.bridge.reqsFor("session/subscribe").length - before, 1, "the two callers share one attempt");
  // The failure must not be remembered: retrying issues a fresh subscribe.
  harness.bridge.requestHook = () => undefined;
  const retried = await harness.client.openSession("s_404");
  assert.ok(retried.subId);
  await harness.client.disconnect();
});

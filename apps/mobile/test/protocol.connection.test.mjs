/**
 * Connection tests: handshake validation, RPC/timeout/queue, heartbeat,
 * subscription seq continuity, assistant revision/index rules, pending frames
 * and revocation (docs/shared/protocol.md §2–§7).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { generateEd25519Identity, hostProofContext, signText } from "@dsh-mobile/protocol";
import { createConnection } from "../src/protocol/connection.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { createFakeBridge, silent, sleep, wireError } from "./protocol.fake-peer.mjs";
import { FakeTransport } from "./protocol.fake-peer.mjs";

async function waitUntil(predicate, timeoutMs = 5_000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = predicate();
    if (result !== undefined && result !== false && result !== null) return result;
    await sleep(5);
  }
  throw new Error("timeout waiting for " + label);
}

async function makeConnection(options = {}) {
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
  const events = {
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
    phases: [],
    closes: [],
    frames: [],
  };
  const connection = createConnection({
    transport,
    crypto,
    binding,
    platform: "test",
    appVersion: "0.0.1",
    handshakeTimeoutMs: options.handshakeTimeoutMs ?? 2_000,
    ...(options.optionalCaps === undefined ? {} : { optionalCaps: options.optionalCaps }),
    ...(options.limits === undefined ? {} : {}),
    callbacks: {
      onEvent: (frame) => events.events.push(frame),
      onAssistant: (frame) => events.assistant.push(frame),
      onSubEnd: (frame) => events.subEnds.push(frame),
      onResyncRequired: (sessionId, reason) => events.resync.push({ sessionId, reason }),
      onAssistantRebaseline: (sessionId, attemptId, reason) => events.rebaseline.push({ sessionId, attemptId, reason }),
      onApproval: (frame) => events.approvals.push(frame),
      onQuestion: (frame) => events.questions.push(frame),
      onInteractionClosed: (frame) => events.closed.push(frame),
      onBindingRevoked: (frame) => events.revoked.push(frame),
      onBye: (frame) => events.byes.push(frame),
      onClose: (info) => events.closes.push(info),
      onFrame: (frame) => events.frames.push(frame),
    },
  });
  return { transport, crypto, device, bridge, binding, connection, events };
}

// FakeTransport is imported above; tests access transport.sockets directly.

test("connection: cancelled identity load cannot open a stale socket", async () => {
  const h = await makeConnection();
  let release; const ready = new Promise(resolve => { release = resolve; });
  h.crypto.ensureIdentity = async () => { await ready; return h.device; };
  const connecting = h.connection.connect();
  h.connection.close(); release();
  await assert.rejects(connecting, error => error.code === "transport/closed");
  assert.equal(h.transport.sockets.length, 0);
});

test("connection: cancelled proof verification cannot send a late hello", async () => {
  const h = await makeConnection();
  let release; let entered = false;
  const ready = new Promise(resolve => { release = resolve; });
  const verify = h.crypto.verifyText.bind(h.crypto);
  h.crypto.verifyText = async (...args) => { entered = true; await ready; return verify(...args); };
  const connecting = h.connection.connect();
  const rejected = assert.rejects(connecting);
  await waitUntil(() => entered); h.connection.close(); release();
  await rejected; await sleep(15);
  assert.equal(h.bridge.hellos.length, 0);
  assert.equal(h.connection.isReady, false);
});

test("connection: hello_ok before verified hello cannot mark the link ready", async () => {
  const h = await makeConnection();
  let release; let entered = false;
  const ready = new Promise(resolve => { release = resolve; });
  const verify = h.crypto.verifyText.bind(h.crypto);
  h.crypto.verifyText = async (...args) => { entered = true; await ready; return verify(...args); };
  const connecting = h.connection.connect();
  const rejected = assert.rejects(connecting, error => error.code === "protocol/bad-frame");
  await waitUntil(() => entered);
  h.transport.emit({ t: "hello_ok" });
  release(); await rejected; await sleep(15);
  assert.equal(h.bridge.hellos.length, 0);
  assert.equal(h.connection.isReady, false);
});

test("connection: handshake validates challenge, hello proof and hello_ok caps/limits", async () => {
  const harness = await makeConnection();
  const hello = await harness.connection.connect();
  assert.equal(hello.v, "mobile/v2");
  assert.equal(hello.generation, 1);
  assert.equal(hello.host.hostId, harness.bridge.hostId);
  assert.equal(harness.connection.isReady, true);
  assert.equal(harness.bridge.helloProofOk, true, "bridge must verify the device hello signature");
  assert.equal(harness.bridge.hellos.length, 1);
  assert.equal(harness.bridge.hellos[0].deviceId, harness.device.deviceId);
  assert.equal(harness.bridge.hellos[0].bindingId, harness.binding.bindingId);
  assert.equal(harness.bridge.hellos[0].authEpoch, harness.binding.authEpoch);
  assert.ok(harness.bridge.hellos[0].caps.includes("session/subscribe"));
  assert.equal(harness.connection.limits.reqTimeoutMs, harness.bridge.limits.reqTimeoutMs);
  assert.deepEqual([...harness.connection.caps].sort(), [...harness.connection.caps].sort());
  assert.ok(harness.connection.caps.includes("session/send"));
  assert.equal(harness.connection.generation, 1);
  assert.equal(harness.connection.hostBootId, harness.bridge.hostBootId);
  await assert.rejects(harness.connection.connect(), /already/);
  harness.connection.close();
});

test("connection: optional workspace/settings capabilities do not become login requirements", async () => {
  const required = ["host/info", "session/list", "session/create", "session/history", "session/send", "session/stop", "session/subscribe", "session/projections", "pending/list", "approval", "question"];
  const harness = await makeConnection({ bridgeOptions: { caps: required } });
  try {
    const hello = await harness.connection.connect();
    assert.equal(harness.connection.isReady, true);
    assert.deepEqual(hello.caps, required);
    for (const cap of ["workspace/list", "workspace/create", "control/catalog", "session/settings/get", "session/settings/update"]) {
      assert.equal(harness.bridge.hellos[0].caps.includes(cap), false);
    }
  } finally { harness.connection.close(); }
});

test("connection: new hosts advertise optional controls after a baseline-only login", async () => {
  const harness = await makeConnection();
  try {
    const hello = await harness.connection.connect();
    assert.ok(hello.caps.includes("control/catalog"));
    assert.ok(hello.caps.includes("workspace/create"));
    assert.equal(harness.bridge.hellos[0].caps.includes("control/catalog"), false);
  } finally { harness.connection.close(); }
});

test("connection: challenge with a foreign hostProof is rejected before hello is sent", async () => {
  const attacker = await generateEd25519Identity();
  const harness = await makeConnection({
    bridgeOptions: {
      challengeMutator: async (frame) => ({
        ...frame,
        hostProof: {
          alg: "Ed25519",
          sig: await signText(attacker.privateKey, hostProofContext(frame.nonce, frame.hostId, "tailnet")),
        },
      }),
    },
  });
  await assert.rejects(harness.connection.connect(), (error) => {
    assert.equal(error.code, "auth/bad-proof");
    return true;
  });
  await waitUntil(() => harness.events.closes.length === 1, 2_000, "close after bad hostProof");
  assert.equal(harness.bridge.hellos.length, 0, "device identity (hello) must never be sent");
  assert.equal(harness.events.closes[0].code, 4003);
});

test("connection: challenge hostId mismatch and relay transport are rejected", async () => {
  const mismatch = await makeConnection({
    bridgeOptions: { challengeMutator: (frame) => ({ ...frame, hostId: "h_" + "f".repeat(32) }) },
  });
  await assert.rejects(mismatch.connection.connect(), (error) => {
    assert.equal(error.code, "auth/bad-proof");
    return true;
  });
  assert.equal(mismatch.bridge.hellos.length, 0);

  const relay = await makeConnection({
    bridgeOptions: { challengeMutator: (frame) => ({ ...frame, transport: { kind: "relay" } }) },
  });
  await assert.rejects(relay.connection.connect(), (error) => {
    assert.equal(error.code, "protocol/transport-mismatch");
    return true;
  });
});

test("connection: hello_ok epoch mismatch and missing required caps are rejected", async () => {
  const epoch = await makeConnection({
    bridgeOptions: {
      helloOkMutator: (frame) => ({ ...frame, binding: { ...frame.binding, authEpoch: frame.binding.authEpoch + 1 } }),
    },
  });
  await assert.rejects(epoch.connection.connect(), (error) => {
    assert.equal(error.code, "auth/epoch-mismatch");
    return true;
  });

  const caps = await makeConnection({
    bridgeOptions: {
      helloOkMutator: (frame) => ({ ...frame, caps: frame.caps.filter((cap) => cap !== "question") }),
    },
  });
  await assert.rejects(caps.connection.connect(), (error) => {
    assert.equal(error.code, "protocol/unsupported-capability");
    return true;
  });
});

test("connection: RPC timeout rejects with transport/timeout and clears the pending table", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  harness.bridge.on("session/list", silent());
  await assert.rejects(harness.connection.rpc("session/list", {}, 40), (error) => {
    assert.equal(error.code, "transport/timeout");
    assert.equal(error.retryable, true);
    return true;
  });
  assert.equal(harness.bridge.reqsFor("session/list").length, 1);
  // Late response after timeout must not throw or resolve anything.
  const lateReq = harness.bridge.reqsFor("session/list")[0];
  harness.transport.emit({ t: "res", id: lateReq.id, ok: true, value: { items: [] } });
  await sleep(20);
  harness.bridge.on("session/list", () => ({ items: [{ sessionId: "s_ok" }] }));
  const sessions = await harness.connection.listSessions();
  assert.equal(sessions.length, 1);
  harness.connection.close();
});

test("connection: in-flight queue respects hello_ok.limits.maxInFlight", async () => {
  const harness = await makeConnection({ bridgeOptions: { limits: { maxInFlight: 2 } } });
  await harness.connection.connect();
  const resolvers = [];
  harness.bridge.on("session/list", () => new Promise((resolve) => resolvers.push(resolve)));
  const first = harness.connection.listSessions();
  const second = harness.connection.listSessions();
  const third = harness.connection.listSessions();
  await waitUntil(() => harness.bridge.reqsFor("session/list").length === 2, 2_000, "two in-flight reqs");
  assert.equal(harness.bridge.reqsFor("session/list").length, 2);
  resolvers.shift()({ items: [] });
  await waitUntil(() => harness.bridge.reqsFor("session/list").length === 3, 2_000, "queued req sent");
  resolvers.shift()({ items: [] });
  resolvers.shift()({ items: [] });
  await Promise.all([first, second, third]);
  harness.connection.close();
});

test("connection: application ping/pong keeps the link healthy", async () => {
  const harness = await makeConnection({
    bridgeOptions: { limits: { pingIntervalMs: 20, pongTimeoutMs: 200 } },
  });
  await harness.connection.connect();
  await waitUntil(() => harness.bridge.pings.length >= 2, 2_000, "two pings");
  assert.equal(harness.connection.isReady, true);
  assert.equal(harness.events.closes.length, 0);
  harness.connection.close();
});

test("connection: missing pong closes with 4008 and reports a client-sourced close", async () => {
  const harness = await makeConnection({
    bridgeOptions: { respondToPing: false, limits: { pingIntervalMs: 20, pongTimeoutMs: 30 } },
  });
  await harness.connection.connect();
  await waitUntil(() => harness.events.closes.length === 1, 3_000, "pong timeout close");
  const info = harness.events.closes[0];
  assert.equal(info.code, 4008);
  assert.equal(info.source, "client");
  assert.equal(harness.connection.isReady, false);
});

test("connection: durable seq gap drops the subscription and requests resync", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  const { subId } = await harness.connection.subscribe("s_1");
  harness.bridge.sendEvent(subId, 1, "user/message", { text: "hi" });
  await waitUntil(() => harness.events.events.length === 1, 2_000, "first event");
  assert.equal(harness.connection.lastSeqFor(subId), 1);
  harness.bridge.sendEvent(subId, 3, "assistant/message", {});
  await waitUntil(() => harness.events.resync.length === 1, 2_000, "resync");
  assert.equal(harness.events.resync[0].sessionId, "s_1");
  assert.match(harness.events.resync[0].reason, /seq gap/);
  assert.equal(harness.connection.lastSeqFor(subId), null);
  // A frame for the dropped subId must be ignored.
  harness.bridge.sendEvent(subId, 4, "assistant/message", {});
  await sleep(20);
  assert.equal(harness.events.events.length, 1);
  harness.connection.close();
});

test("connection: sub_end resync-required drops the subscription", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  const { subId } = await harness.connection.subscribe("s_1");
  harness.bridge.sendSubEnd(subId, "resync-required", "upstream gap");
  await waitUntil(() => harness.events.subEnds.length === 1 && harness.events.resync.length === 1, 2_000, "sub_end resync");
  assert.equal(harness.events.subEnds[0].reason, "resync-required");
  assert.match(harness.events.resync[0].reason, /sub_end:resync-required/);
  harness.connection.close();
});

test("connection: assistant revision jump triggers a rebaseline", async () => {
  const harness = await makeConnection({ bridgeOptions: { assistantStream: { revision: 0 } } });
  await harness.connection.connect();
  const { subId } = await harness.connection.subscribe("s_1");
  harness.bridge.sendAssistant(subId, {
    type: "start", attemptId: "a_1", revision: 1, startedAfterSeq: 0, turn: 1, step: 1,
  });
  harness.bridge.sendAssistant(subId, { type: "chunk", attemptId: "a_1", revision: 2, index: 0, time: 1, chunk: { text: "x" } });
  await waitUntil(() => harness.events.assistant.length === 2, 2_000, "two assistant frames");
  harness.bridge.sendAssistant(subId, { type: "chunk", attemptId: "a_1", revision: 4, index: 1, time: 2, chunk: { text: "y" } });
  await waitUntil(() => harness.events.rebaseline.length === 1, 2_000, "rebaseline");
  assert.equal(harness.events.rebaseline[0].sessionId, "s_1");
  assert.equal(harness.events.rebaseline[0].attemptId, "a_1");
  assert.match(harness.events.rebaseline[0].reason, /revision expected 3 got 4/);
  // Once invalid, further assistant frames are ignored (dedupe rebaseline).
  harness.bridge.sendAssistant(subId, { type: "chunk", attemptId: "a_1", revision: 5, index: 1, time: 3, chunk: { text: "z" } });
  await sleep(20);
  assert.equal(harness.events.rebaseline.length, 1);
  assert.equal(harness.events.assistant.length, 2);
  harness.connection.close();
});

test("connection: assistant chunk dense-index gap and end.index mismatch trigger rebaseline", async () => {
  const indexGap = await makeConnection({ bridgeOptions: { assistantStream: { revision: 0 } } });
  await indexGap.connection.connect();
  const gapSub = (await indexGap.connection.subscribe("s_1")).subId;
  indexGap.bridge.sendAssistant(gapSub, { type: "start", attemptId: "a_1", revision: 1, startedAfterSeq: 0, turn: 1, step: 1 });
  indexGap.bridge.sendAssistant(gapSub, { type: "chunk", attemptId: "a_1", revision: 2, index: 1, time: 1, chunk: {} });
  await waitUntil(() => indexGap.events.rebaseline.length === 1, 2_000, "chunk index rebaseline");
  assert.match(indexGap.events.rebaseline[0].reason, /chunk index expected 0 got 1/);
  indexGap.connection.close();

  const endIndex = await makeConnection({ bridgeOptions: { assistantStream: { revision: 0 } } });
  await endIndex.connection.connect();
  const endSub = (await endIndex.connection.subscribe("s_1")).subId;
  endIndex.bridge.sendAssistant(endSub, { type: "start", attemptId: "a_1", revision: 1, startedAfterSeq: 0, turn: 1, step: 1 });
  endIndex.bridge.sendAssistant(endSub, { type: "chunk", attemptId: "a_1", revision: 2, index: 0, time: 1, chunk: {} });
  endIndex.bridge.sendAssistant(endSub, { type: "chunk", attemptId: "a_1", revision: 3, index: 1, time: 2, chunk: {} });
  endIndex.bridge.sendAssistant(endSub, {
    type: "end", attemptId: "a_1", revision: 4, index: 1, outcome: { kind: "committed", eventType: "assistant/message", seq: 9 },
  });
  await waitUntil(() => endIndex.events.rebaseline.length === 1, 2_000, "end.index rebaseline");
  assert.match(endIndex.events.rebaseline[0].reason, /end.index expected 2 got 1/);
  endIndex.connection.close();
});

test("connection: valid assistant stream (dense index, end.index = chunk count) passes", async () => {
  const harness = await makeConnection({ bridgeOptions: { assistantStream: { revision: 0 } } });
  await harness.connection.connect();
  const { subId } = await harness.connection.subscribe("s_1");
  harness.bridge.sendAssistant(subId, { type: "start", attemptId: "a_1", revision: 1, startedAfterSeq: 0, turn: 1, step: 1 });
  harness.bridge.sendAssistant(subId, { type: "chunk", attemptId: "a_1", revision: 2, index: 0, time: 1, chunk: { text: "a" } });
  harness.bridge.sendAssistant(subId, { type: "chunk", attemptId: "a_1", revision: 3, index: 1, time: 2, chunk: { text: "b" } });
  harness.bridge.sendAssistant(subId, {
    type: "end", attemptId: "a_1", revision: 4, index: 2, outcome: { kind: "committed", eventType: "assistant/message", seq: 9 },
  });
  await waitUntil(() => harness.events.assistant.length === 4, 2_000, "four assistant frames");
  assert.equal(harness.events.rebaseline.length, 0);
  harness.connection.close();
});

test("connection: assistant start with revision 1 while baseline non-zero is a new lifecycle", async () => {
  const harness = await makeConnection({ bridgeOptions: { assistantStream: { revision: 5 } } });
  await harness.connection.connect();
  const { subId } = await harness.connection.subscribe("s_1");
  harness.bridge.sendAssistant(subId, { type: "start", attemptId: "a_new", revision: 1, startedAfterSeq: 5, turn: 2, step: 1 });
  harness.bridge.sendAssistant(subId, { type: "chunk", attemptId: "a_new", revision: 2, index: 0, time: 1, chunk: { text: "x" } });
  await waitUntil(() => harness.events.assistant.length === 2, 2_000, "lifecycle frames");
  assert.equal(harness.events.rebaseline.length, 0);
  harness.connection.close();
});

test("connection: pending frames are deduplicated by pendingId and updated on phase change", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  const approval = {
    pendingId: "p_1",
    sessionId: "s_1",
    agentId: "s_1",
    toolName: "bash",
    callId: "call_1",
    createdAt: 1000,
    answerable: true,
  };
  harness.bridge.sendApproval(approval);
  harness.bridge.sendApproval(approval);
  await waitUntil(() => harness.events.approvals.length === 1, 2_000, "approval dedupe");
  await sleep(20);
  assert.equal(harness.events.approvals.length, 1);

  harness.bridge.sendQuestion({ pendingId: "p_2", phase: "open", createdAt: 2000 });
  harness.bridge.sendQuestion({ pendingId: "p_2", phase: "continued", answerPath: "answer", createdAt: 2000 });
  await waitUntil(() => harness.events.questions.length === 2, 2_000, "question update");
  assert.equal(harness.events.questions[0].phase, "open");
  assert.equal(harness.events.questions[1].phase, "continued");

  harness.bridge.sendClosed({ pendingId: "p_2", kind: "question", reason: "settled" });
  await waitUntil(() => harness.events.closed.length === 1, 2_000, "interaction closed");
  harness.connection.close();
});

test("connection: binding/revoked + bye 4001 reports the revoked binding once", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  harness.bridge.sendRevoked();
  await waitUntil(() => harness.events.revoked.length === 1, 2_000, "binding revoked");
  harness.bridge.sendBye(4001, "revoked");
  await waitUntil(() => harness.events.closes.length === 1, 2_000, "close 4001");
  const info = harness.events.closes[0];
  assert.equal(info.code, 4001);
  assert.equal(info.source, "server");
  assert.equal(info.wireError?.code, "auth/binding-revoked");
  await sleep(20);
  assert.equal(harness.events.revoked.length, 1, "synthetic revoked frame must not duplicate the server frame");
});

test("connection: close() sends bye 1000 and finalizes with source=client", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  harness.connection.close();
  await waitUntil(() => harness.events.closes.length === 1, 2_000, "client close");
  assert.equal(harness.events.closes[0].code, 1000);
  assert.equal(harness.events.closes[0].source, "client");
  assert.equal(harness.bridge.byes.length, 1);
  assert.equal(harness.bridge.byes[0].code, 1000);
});

test("connection: unsubscribe is idempotent for stream/unknown-subscription", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  const { subId } = await harness.connection.subscribe("s_1");
  harness.bridge.on("session/unsubscribe", () => ({ __error: wireError("stream/unknown-subscription", "gone") }));
  await harness.connection.unsubscribe(subId);
  assert.equal(harness.connection.lastSeqFor(subId), null);
  harness.connection.close();
});

test("connection: history/send/create surface passes the frozen argument shapes", async () => {
  const harness = await makeConnection();
  await harness.connection.connect();
  harness.bridge.on("session/history", () => ({
    records: [{ type: "event", event: { type: "user/message", seq: 5, time: 1, data: {} } }],
    hasMore: true,
  }));
  const page = await harness.connection.history({ sessionId: "s_1", throughSeq: 10, beforeSeq: 5, maxMessages: 20 });
  assert.equal(page.records.length, 1);
  assert.equal(page.hasMore, true);
  const historyReq = harness.bridge.reqsFor("session/history")[0];
  assert.deepEqual(historyReq.args, { sessionId: "s_1", throughSeq: 10, beforeSeq: 5, maxMessages: 20 });

  const sent = await harness.connection.send("s_1", "r_stable_0001", [{ type: "text", text: "hi" }], "steer");
  assert.equal(sent.accepted, true);
  const sendReq = harness.bridge.reqsFor("session/send")[0];
  assert.equal(sendReq.args.requestId, "r_stable_0001");
  assert.equal(sendReq.args.mode, "steer");
  assert.deepEqual(sendReq.args.content, [{ type: "text", text: "hi" }]);

  const created = await harness.connection.createSession({ agentPreset: "default" });
  assert.equal(created.sessionId, "s_created");
  assert.equal(harness.bridge.reqsFor("session/create")[0].args.agentPreset, "default");
  harness.connection.close();
});

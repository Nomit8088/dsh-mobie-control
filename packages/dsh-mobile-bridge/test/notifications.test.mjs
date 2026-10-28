import test from "node:test";
import assert from "node:assert/strict";
import { NotificationService } from "../src/notifications.ts";
import { Bridge } from "../src/bridge.ts";
import { CAP_NOTIFICATION_SUBSCRIBE } from "@dsh-mobile/protocol";

function fixture(boot = "boot-a", capacity = 256) {
  const revoked = new Set();
  const service = new NotificationService({ hostBootId: boot, capacity, authorize: sink => !revoked.has(sink.id), workspaceIdForSession: () => "workspace-1" });
  const frames = [];
  const sink = { id: "phone-1", negotiatedCapabilities: [CAP_NOTIFICATION_SUBSCRIBE], send: frame => { frames.push(frame); return true; } };
  return { service, sink, frames, revoked };
}
const session = (id = "root", extra = {}) => ({ id, firstLiveSeq: 10, header: { id, ...extra } });
const end = (seq, kind = "completed", extra = {}) => ({ type: "turn/end", seq, time: 1000 + seq, data: { turn: seq, reason: { kind, ...extra } } });

test("host-wide completion requires explicit subscription and never reads/follows a selected session", () => {
  const { service, sink, frames } = fixture();
  const root = session("never-opened-on-phone");
  service.onSessionEvent(root, end(10));
  assert.equal(frames.length, 0);
  assert.deepEqual(service.subscribe(sink, {}), { cursor: { hostBootId: "boot-a", seq: 1 }, events: [], reset: true });
  service.onSessionEvent(root, end(11));
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].event, { id: "boot-a:2", cursor: { hostBootId: "boot-a", seq: 2 }, kind: "session/turn-ended", sessionId: root.id, turn: 11, seq: 11, at: 1011, outcome: "succeeded", reason: "completed", workspaceId: "workspace-1" });
});

test("exclude descendants, tool/request retry errors, old seed records and synthetic repair closers", () => {
  const { service, sink, frames } = fixture();
  service.subscribe(sink, {});
  service.onSessionEvent(session("child", { origin: "subagent" }), end(10));
  service.onSessionEvent(session("descendant", { delegationDepth: 2 }), end(10));
  const root = session();
  service.onSessionEvent(root, end(9));
  service.onSessionEvent(root, { type: "tool/result", seq: 10, time: 1000, data: { isError: true } });
  service.onSessionEvent(root, { type: "agent/error", seq: 11, time: 1000, data: {} });
  service.onSessionEvent(root, end(12, "forked"));
  service.onSessionEvent(root, end(13, "interrupted"));
  service.onSessionEvent({ id: "missing-header" }, end(14));
  assert.deepEqual(frames, []);
  // A user's normal fork is still a main session, not a subagent.
  service.onSessionEvent(session("normal-fork", { parentSession: "root", isSeeded: true }), end(15));
  assert.equal(frames.length, 1);
});

test("terminal vocabulary keeps failure/error/user cancellation and unknown distinct; goal rounds are turn boundaries", () => {
  const { service, sink, frames } = fixture(); service.subscribe(sink, {});
  const root = session();
  const reasons = [
    ["completed", {}, "succeeded"], ["blocked", {}, "failed"], ["max-tokens", {}, "failed"],
    ["error", { error: { message: "private upstream body" } }, "error"],
    ["aborted", { reason: { kind: "user" } }, "cancelled"],
    ["aborted", { reason: { kind: "parent" } }, "interrupted"],
    ["aborted", { reason: { kind: "disposed" } }, "interrupted"], ["future-plugin-reason", {}, "unknown"],
  ];
  reasons.forEach(([kind, extra], index) => service.onSessionEvent(root, end(10 + index, kind, extra)));
  assert.deepEqual(frames.map(frame => frame.event.outcome), reasons.map(row => row[2]));
  assert.equal(JSON.stringify(frames).includes("private upstream body"), false);
  assert.ok(frames.every(frame => frame.event.kind === "session/turn-ended"));
});

test("duplicate live delivery, unsubscribe and reconnect cursor recovery do not repeat alerts", () => {
  const { service, sink, frames } = fixture();
  const baseline = service.subscribe(sink, {}).cursor, root = session();
  service.onSessionEvent(root, end(10));
  service.onSessionEvent(root, end(10));
  assert.equal(frames.length, 1);
  service.unsubscribe(sink.id);
  service.onSessionEvent(root, end(11));
  assert.equal(frames.length, 1);
  const recovered = service.subscribe(sink, { cursor: baseline });
  assert.equal(recovered.reset, false);
  assert.deepEqual(recovered.events.map(event => event.seq), [10, 11]);
  assert.equal(frames.length, 1, "recovery lives in RPC value, never live alert frames");
  assert.deepEqual(service.subscribe(sink, { cursor: recovered.cursor }).events, []);
});

test("ring overflow, changed host/boot and future cursors reset silently without old-history flood", () => {
  const { service, sink } = fixture("computer-a", 2), root = session();
  const first = service.subscribe(sink, {}).cursor;
  for (let i = 10; i < 14; i++) service.onSessionEvent(root, end(i));
  for (const cursor of [first, { hostBootId: "computer-b", seq: 3 }, { hostBootId: "computer-a", seq: 999 }]) {
    const value = service.subscribe(sink, { cursor });
    assert.equal(value.reset, true); assert.deepEqual(value.events, []);
  }
  const recovered = service.subscribe(sink, { cursor: { hostBootId: "computer-a", seq: 2 } });
  assert.equal(recovered.reset, false); assert.equal(recovered.events.length, 2);
  const other = fixture("computer-b");
  assert.equal(other.service.subscribe(other.sink, { cursor: recovered.cursor }).reset, true);
});

test("revocation is checked again per live event, and legacy/closed peers receive no new frames", () => {
  const { service, sink, frames, revoked } = fixture(), root = session();
  const oldFrames = [], old = { id: "legacy", negotiatedCapabilities: [], send: frame => { oldFrames.push(frame); return true; } };
  service.subscribe(sink, {}); service.subscribe(old, {});
  service.onSessionEvent(root, end(10));
  assert.equal(frames.length, 1); assert.deepEqual(oldFrames, []);
  revoked.add(sink.id); service.onSessionEvent(root, end(11));
  assert.equal(frames.length, 1);
  revoked.delete(sink.id); service.onSessionEvent(root, end(12));
  assert.equal(frames.length, 1, "revoked sink removed rather than silently reauthorized");
  service.dispose(); service.onSessionEvent(root, end(13));
  assert.equal(frames.length, 1);
});

function rpcFixture() {
  const { service } = fixture();
  const bridge = new Bridge({ sessionController: {}, get: () => undefined }, { dataDir: ".tmp/unused-notifications" });
  bridge.notifications = service;
  bridge.store = { current: { devices: { d1: { deviceId: "d1" } }, bindings: { b1: { bindingId: "b1", deviceId: "d1", role: "operator", authEpoch: 1, certificateExpiresAt: Date.now() + 60000 } } } };
  const connection = { id: "p1", bindingId: "b1", deviceId: "d1", authEpoch: 1, negotiatedCapabilities: [CAP_NOTIFICATION_SUBSCRIBE], close() {}, send() { return true; } };
  return { bridge, connection, rpc: args => bridge.handleRequest(connection, { t: "req", id: "r1", method: "notification/subscribe", args }) };
}

test("RPC gates capability and binding authorization before replay, with unsubscribe", async () => {
  const { bridge, connection, rpc } = rpcFixture();
  assert.equal(bridge.capabilities().includes(CAP_NOTIFICATION_SUBSCRIBE), true);
  connection.negotiatedCapabilities = [];
  assert.equal((await rpc({})).error.code, "protocol/unknown-method");
  connection.negotiatedCapabilities = [CAP_NOTIFICATION_SUBSCRIBE];
  assert.equal((await rpc({ cursor: { hostBootId: "boot-a", seq: -1 } })).error.code, "protocol/args-invalid");
  assert.equal((await rpc({})).ok, true);
  const unsub = await bridge.handleRequest(connection, { t: "req", id: "r2", method: "notification/unsubscribe", args: {} });
  assert.deepEqual(unsub.value, {});
  bridge.store.current.bindings.b1.revokedAt = Date.now();
  const denied = await rpc({});
  assert.equal(denied.error.code, "auth/binding-revoked");
});

test("RPC rejects viewer roles, expired relay leases and cross-binding credentials", async () => {
  for (const mode of ["viewer", "lease", "epoch"]) {
    const { bridge, connection, rpc } = rpcFixture();
    if (mode === "viewer") bridge.store.current.bindings.b1.role = "viewer";
    if (mode === "lease") { bridge.store.current.bindings.b1.authMode = "gateway-managed"; connection.authLeaseExpiresAt = Date.now() - 1; }
    if (mode === "epoch") connection.authEpoch = 2;
    assert.equal((await rpc({})).ok, false, mode);
  }
});

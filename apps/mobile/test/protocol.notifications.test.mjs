import assert from "node:assert/strict";
import test from "node:test";
import { BRIDGE_CAPABILITIES, CAP_NOTIFICATION_SUBSCRIBE } from "@dsh-mobile/protocol";
import { createAppClient } from "../src/protocol/app-client.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { FakeTransport, createFakeBridge, sleep } from "./protocol.fake-peer.mjs";

async function harness(caps = [...BRIDGE_CAPABILITIES]) {
  const transport = new FakeTransport(), crypto = createNodeCrypto(), device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, { expectedDevice: device, caps });
  bridge.challengeMutator = (frame) => ({ ...frame, caps });
  const binding = await bridge.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  const memory = new Map(), notifications = [];
  const events = { onPhase() {}, onEvent() {}, onAssistant() {}, onSubEnd() {}, onApproval() {}, onQuestion() {}, onInteractionClosed() {}, onBindingRevoked() {}, onResyncRequired() {}, onAssistantRebaseline() {}, onNotification: (event) => notifications.push(event) };
  const client = createAppClient({ transport, crypto, store: { get: async (k) => memory.get(k) ?? null, set: async (k, v) => { memory.set(k, v); }, delete: async (k) => { memory.delete(k); }, keys: async () => [...memory.keys()] }, events, platform: "test", appVersion: "0.0.0", backoff: { minMs: 5, maxMs: 10 } });
  return { transport, bridge, binding, client, notifications };
}
async function until(fn) {
  const end = Date.now() + 3000;
  while (Date.now() < end) { if (fn()) return; await sleep(5); }
  assert.fail("connection did not reach expected state");
}

test("notifications: negotiated host-wide frames work without an open chat; malformed frames are ignored", async () => {
  const h = await harness();
  try {
    const cursor = { hostBootId: h.bridge.hostBootId, seq: 1 };
    h.bridge.on("notification/subscribe", () => ({ cursor, reset: true, events: [] }));
    await h.client.connectHost(h.binding);
    assert.ok(h.bridge.hellos.at(-1).caps.includes(CAP_NOTIFICATION_SUBSCRIBE));
    assert.equal(h.client.activeSessionId, null);
    await h.client.subscribeNotifications();
    const event = { id: "n1", cursor, kind: "session/turn-ended", sessionId: "another_session", turn: 3, seq: 20, at: Date.now(), outcome: "succeeded", reason: "completed" };
    h.transport.emit({ t: "notification/event", event });
    h.transport.emit({ t: "notification/event", event: { ...event, outcome: "invented-success" } });
    await sleep(10);
    assert.equal(h.notifications.length, 1);
    assert.equal(h.notifications[0].event.sessionId, "another_session");
  } finally { await h.client.disconnect(); }
});

test("notifications: old host negotiates normally and unsupported completion subscription does not send an RPC", async () => {
  const h = await harness(BRIDGE_CAPABILITIES.filter((cap) => cap !== CAP_NOTIFICATION_SUBSCRIBE));
  try {
    await h.client.connectHost(h.binding);
    assert.ok(!h.bridge.hellos.at(-1).caps.includes(CAP_NOTIFICATION_SUBSCRIBE));
    await assert.rejects(h.client.subscribeNotifications(), /不支持完成通知/);
    assert.equal(h.bridge.reqsFor("notification/subscribe").length, 0);
  } finally { await h.client.disconnect(); }
});

test("notifications: explicitly enabled background reconnects, disabling it pauses retries and manual disconnect remains stopped", async () => {
  const h = await harness();
  try {
    await h.client.connectHost(h.binding);
    h.client.setBackgroundEnabled(true); h.client.setForeground(false);
    h.bridge.drop(4009, "network-change");
    await until(() => h.transport.sockets.length >= 2 && h.client.phase.kind === "ready");
    h.client.setBackgroundEnabled(false);
    const count = h.transport.sockets.length;
    h.bridge.drop(4009, "network-change");
    await sleep(50);
    assert.equal(h.transport.sockets.length, count);
    await h.client.disconnect({ stopReconnect: true });
    h.client.setBackgroundEnabled(true); h.client.setForeground(true); h.client.retryNow();
    await sleep(50);
    assert.equal(h.transport.sockets.length, count);
  } finally { await h.client.disconnect(); }
});

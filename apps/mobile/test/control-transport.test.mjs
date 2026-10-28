import test from "node:test";
import assert from "node:assert/strict";
import { createAppClient } from "../src/protocol/app-client.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { BRIDGE_CAPABILITIES, CAP_DEVICE_CONTROL_V2 } from "@dsh-mobile/protocol";
import { FakeTransport, createFakeBridge, sleep } from "./protocol.fake-peer.mjs";

async function until(predicate) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) { const value = predicate(); if (value) return value; await sleep(5); }
  throw new Error("condition did not settle");
}
async function setup({ advertise = true, rpc, bind } = {}) {
  const transport = new FakeTransport();
  const bindings = [];
  const open = transport.openSocket.bind(transport);
  transport.openSocket = (...args) => ({ ...open(...args), bindControlIdentity: async (identity) => { if (bind) await bind(identity); bindings.push(identity); } });
  const crypto = createNodeCrypto();
  const device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, {
    expectedDevice: device,
    caps: [...BRIDGE_CAPABILITIES, CAP_DEVICE_CONTROL_V2],
    challengeMutator: (frame) => advertise ? { ...frame, caps: [CAP_DEVICE_CONTROL_V2] } : frame,
  });
  const binding = await bridge.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  const values = new Map();
  const client = createAppClient({
    transport, crypto, store: { get: async (k) => values.get(k) ?? null, set: async (k,v) => { values.set(k,v); }, delete: async (k) => { values.delete(k); }, keys: async () => [...values.keys()] },
    events: Object.fromEntries(["onPhase", "onEvent", "onAssistant", "onSubEnd", "onApproval", "onQuestion", "onInteractionClosed", "onBindingRevoked", "onResyncRequired", "onAssistantRebaseline"].map((name) => [name, () => {}])),
    appVersion: "test", platform: "test", backoff: { minMs: 10000, maxMs: 10000 },
  });
  const seen = { identities: [], calls: [], disconnects: 0, listener: null, legacy: 0 };
  client.deviceControlRuntime = { connect: async (identity) => {
    seen.identities.push(identity);
    return {
      rpc: async (method, args) => { seen.calls.push({ method, args }); return rpc ? rpc(method, args) : { taskId: "task:1", state: "ready", generation: 1 }; },
      subscribe: (listener) => { seen.listener = listener; return () => { seen.listener = null; }; },
      disconnect: () => { seen.disconnects++; },
    };
  } };
  client.deviceExecutor = { handle: async () => { seen.legacy++; }, cancel() {}, cancelAll() {}, toolStates: async () => [] };
  await client.connectHost(binding);
  return { client, transport, bridge, binding, seen, bindings };
}
const owner = { ownerId: "owner:1", ownerEpoch: 1, originInputId: "input:1", hostBootId: "boot:1", sessionId: "session:1", agentId: "agent:1" };
function request(transport, id, method = "device/control/open", args = { deviceId: "device:1", owner }) {
  transport.emit({ t: "req", id, method, args });
}
function response(bridge, id) { return bridge.frames.find((f) => f.t === "res" && f.id === id); }

test("v2 is explicitly offered only after a supporting challenge; old hosts keep connecting", async () => {
  const h = await setup({ advertise: false });
  try {
    assert.equal(h.bridge.hellos[0].caps.includes(CAP_DEVICE_CONTROL_V2), false);
    request(h.transport, "rpc:old");
    const result = await until(() => response(h.bridge, "rpc:old"));
    assert.equal(result.ok, false);
    assert.equal(h.seen.identities.length, 0);
  } finally { await h.client.disconnect(); }
});

test("v2 binds caller to authenticated host/binding/socket and blocks the legacy tool bypass", async () => {
  const h = await setup();
  try {
    assert.equal(h.bridge.hellos[0].caps.includes(CAP_DEVICE_CONTROL_V2), true);
    request(h.transport, "rpc:open");
    assert.equal((await until(() => response(h.bridge, "rpc:open"))).ok, true);
    assert.equal(h.seen.identities[0].sourceId, `host:${h.binding.hostId}:${h.binding.bindingId}`);
    assert.ok(h.seen.identities[0].connectionId);
    assert.ok(h.seen.identities[0].connectionId.length <= 128);
    assert.deepEqual(h.bindings[0], { sourceId: h.seen.identities[0].sourceId, connectionId: h.seen.identities[0].connectionId });
    assert.equal(h.seen.calls[0].method, "device/control/open");
    request(h.transport, "rpc:bad", "device/control/execute", { taskId: "task:1", taskGeneration: 1, operationId: "op:1", operation: "ui.observe", input: { resourceId: "app:1", sourceId: "forged" } });
    assert.equal((await until(() => response(h.bridge, "rpc:bad"))).ok, false);
    assert.equal(h.seen.calls.length, 1);
    request(h.transport, "legacy", "device/tool/call", { callId: "legacy", tool: "fs.read", args: { path: "/private" } });
    assert.equal((await until(() => response(h.bridge, "legacy"))).ok, false);
    assert.equal(h.seen.legacy, 0);
  } finally { await h.client.disconnect(); }
  assert.equal(h.seen.disconnects, 1);
});

test("disconnect invalidates control once and never publishes a late result to a replacement socket", async () => {
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const h = await setup({ rpc: () => gate });
  request(h.transport, "rpc:late");
  await until(() => h.seen.calls.length === 1);
  const staleListener = h.seen.listener;
  await h.client.disconnect();
  assert.equal(h.seen.disconnects, 1);
  const nextTransportRecordCount = h.bridge.frames.length;
  finish({ secret: "old-content" });
  staleListener?.({ t: "device/control/event", taskId: "task:1", generation: 1, seq: 1, event: { type: "task", state: "ready" } });
  await sleep(20);
  assert.equal(h.bridge.frames.slice(nextTransportRecordCount).some((f) => JSON.stringify(f).includes("old-content")), false);
  assert.equal(h.bridge.frames.some((f) => f.t === "device/control/event"), false);
});

test("native binding failure refuses control before constructing phone authority", async () => {
  const h = await setup({ bind: async () => { throw new Error("closed native socket"); } });
  try {
    request(h.transport, "bind-failed");
    assert.equal((await until(() => response(h.bridge, "bind-failed"))).ok, false);
    assert.equal(h.seen.identities.length, 0);
    assert.equal(h.seen.calls.length, 0);
  } finally { await h.client.disconnect(); }
});

test("socket closing during native binding cannot create control authority afterward", async () => {
  let release, started = false;
  const gate = new Promise(resolve => { release = resolve; });
  const h = await setup({ bind: async () => { started = true; await gate; } });
  request(h.transport, "bind-late");
  await until(() => started);
  await h.client.disconnect();
  release(); await sleep(20);
  assert.equal(h.seen.identities.length, 0);
  assert.equal(h.seen.calls.length, 0);
});

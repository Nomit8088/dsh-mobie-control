/**
 * Regression for the relay `unknown-binding` gap.
 *
 * The gateway asks for `auth/sync` exactly once per uplink handshake
 * (`packages/gateway/src/uplink.ts` sends `auth/sync req` right after
 * `uplink/hello`). A binding created after that handshake therefore stayed
 * invisible to the gateway, and every relay dial failed with `unknown-binding`
 * until the uplink happened to reconnect.
 *
 * `notifyBindingsChanged()` must push the current snapshot, and must stay a
 * no-op when the handshake has not happened yet — the handshake itself sends a
 * full snapshot, so there is nothing to push.
 *
 * The uplink's socket/flag fields are TS-`private` (compile-time only), so this
 * test drives them directly instead of standing up a gateway.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { GatewayUplinkClient } from "../src/gateway-uplink.ts";

const baseBinding = {
  bindingId: "b_1",
  deviceId: "d_1",
  devicePubKey: "A".repeat(43),
  deviceName: "android",
  role: "operator",
  authEpoch: 1,
};

function makeClient(overrides = {}) {
  return new GatewayUplinkClient({
    gatewayUrl: "wss://gateway.test:8443",
    gatewayPin: "A".repeat(43),
    workerCredential: "worker-credential",
    transport: { hostId: "h_test" },
    getSyncBindings: () => [baseBinding],
    getRevokedBindingIds: () => [],
    hostAuthEpoch: () => 1,
    ...overrides,
  });
}

/** Minimal stand-in for the uplink's WebSocket, capturing every sent frame. */
function attachSocket(client) {
  const sent = [];
  client.ws = { readyState: 1, send: (data) => sent.push(JSON.parse(String(data))) };
  return sent;
}

test("notifyBindingsChanged pushes the current binding snapshot", () => {
  const client = makeClient();
  const sent = attachSocket(client);
  client.isConnected = true;
  client.authSynced = true;

  client.notifyBindingsChanged();

  assert.equal(sent.length, 1);
  const frame = sent[0];
  assert.equal(frame.t, "auth/sync");
  assert.equal(frame.op, "res");
  assert.equal(frame.hostId, "h_test");
  assert.equal(frame.authEpoch, 1);
  assert.deepEqual(frame.bindings.map((b) => b.bindingId), ["b_1"]);
});

test("every push re-reads the binding set, so a binding added later is included", () => {
  const bindings = [baseBinding];
  const client = makeClient({ getSyncBindings: () => bindings });
  const sent = attachSocket(client);
  client.isConnected = true;
  client.authSynced = true;

  client.notifyBindingsChanged();
  // This is the case that used to break: a phone pairs while the uplink is up.
  bindings.push({ ...baseBinding, bindingId: "b_2", deviceId: "d_2" });
  client.notifyBindingsChanged();

  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].bindings.map((b) => b.bindingId), ["b_1"]);
  assert.deepEqual(sent[1].bindings.map((b) => b.bindingId), ["b_1", "b_2"]);
});

test("revoked bindings are reported so the gateway can revoke them", () => {
  const client = makeClient({
    getSyncBindings: () => [{ ...baseBinding, revokedAt: 123 }],
    getRevokedBindingIds: () => ["b_1"],
  });
  const sent = attachSocket(client);
  client.isConnected = true;
  client.authSynced = true;

  client.notifyBindingsChanged();

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].revokedBindings, ["b_1"]);
});

test("notifyBindingsChanged is a no-op before the handshake sync", () => {
  const client = makeClient();
  const sent = attachSocket(client);
  client.isConnected = true;
  client.authSynced = false;

  client.notifyBindingsChanged();

  assert.equal(sent.length, 0);
});

test("notifyBindingsChanged is a no-op while the uplink is down", () => {
  const client = makeClient();
  const sent = attachSocket(client);
  client.isConnected = false;
  client.authSynced = true;

  client.notifyBindingsChanged();

  assert.equal(sent.length, 0);
});

test("notifyBindingsChanged is a no-op on a closing socket", () => {
  const client = makeClient();
  const sent = attachSocket(client);
  client.ws.readyState = 2; // CLOSING
  client.isConnected = true;
  client.authSynced = true;

  client.notifyBindingsChanged();

  assert.equal(sent.length, 0);
});

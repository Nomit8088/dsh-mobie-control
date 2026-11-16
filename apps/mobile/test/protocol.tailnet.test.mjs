/**
 * P3 Gateway app-client tests: session HTTP + relayParams, host/info upsert.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createAppClient } from "../src/protocol/app-client.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { FakeTransport, createFakeBridge, sleep } from "./protocol.fake-peer.mjs";

function jsonResponse(status, body) {
  return { status, text: JSON.stringify(body), json: body };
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
  const events = {
    phases: [],
    callbacks: {
      onPhase: (phase) => events.phases.push(phase),
      onEvent: () => undefined,
      onAssistant: () => undefined,
      onSubEnd: () => undefined,
      onApproval: () => undefined,
      onQuestion: () => undefined,
      onInteractionClosed: () => undefined,
      onBindingRevoked: () => undefined,
      onResyncRequired: () => undefined,
      onAssistantRebaseline: () => undefined,
    },
  };
  const store = {
    map: new Map(),
    async get(key) {
      return this.map.get(key) ?? null;
    },
    async set(key, value) {
      this.map.set(key, value);
    },
    async delete(key) {
      this.map.delete(key);
    },
    async keys(prefix = "") {
      return [...this.map.keys()].filter((key) => key.startsWith(prefix));
    },
  };
  const client = createAppClient({
    transport,
    crypto,
    store,
    events: events.callbacks,
    appVersion: "0.0.1",
    platform: "test",
    backoff: { minMs: 10, maxMs: 40 },
  });
  return { transport, crypto, device, bridge, binding, client, events, store };
}

test("tailnet dial ignores legacy transport memory and gateway fields", async (t) => {
  const h = await makeApp({ bindingOverrides: { gatewayUrl: "wss://old.example", gatewayPin: "C".repeat(43), preferredTransport: "relay" } });
  t.after(() => h.client.disconnect());
  await h.store.set("client/" + h.binding.hostId + "/lastTransport", "relay");
  await h.client.connectHost(h.binding);
  assert.equal(h.transport.sockets.length, 1);
  assert.equal(h.transport.sockets[0].url, h.binding.wsUrl);
  assert.equal(h.transport.httpRequests.length, 0);
  assert.equal(h.client.connectionDiagnostics.transport, "tailnet");
  assert.equal(h.bridge.reqsFor("host/info").length, 0);
});

test("a failed tailnet dial never tries a gateway or a second endpoint", async (t) => {
  const h = await makeApp({ bindingOverrides: { gatewayUrl: "wss://old.example", gatewayPin: "C".repeat(43) } });
  t.after(() => h.client.disconnect());
  h.transport.openError = new Error("offline");
  await assert.rejects(h.client.connectHost(h.binding));
  assert.equal(h.transport.sockets.length, 0);
  assert.equal(h.transport.httpRequests.length, 0);
});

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

test("beginConnect passes relayParams when preferredTransport is relay", async () => {
  const gatewayUrl = "wss://10.0.0.2:8443";
  const gatewayPin = "C".repeat(43);
  const harness = await makeApp({
    bindingOverrides: {
      gatewayUrl,
      gatewayPin,
      preferredTransport: "relay",
    },
  });
  const httpCalls = [];
  harness.transport.httpHandler = async (url, expectedSpkiB64, requestOptions = {}) => {
    httpCalls.push({ url, expectedSpkiB64, method: requestOptions.method ?? "GET" });
    if (String(url).includes("/v1/auth/challenge")) {
      return jsonResponse(200, { nonce: "n_test", expiresAt: Date.now() + 60_000, gatewayId: "gw_test" });
    }
    if (String(url).includes("/v1/auth/session")) {
      const body = JSON.parse(requestOptions.body ?? "{}");
      assert.equal(typeof body.sig, "string");
      assert.equal(body.deviceId, harness.device.deviceId);
      assert.ok(!JSON.stringify(httpCalls).includes("sess_live"), "session token must not leak into logs/call traces");
      return jsonResponse(200, { sessionToken: "sess_live", expiresAt: Date.now() + 3_600_000, gatewayId: "gw_test" });
    }
    throw new Error("unexpected gateway http " + url);
  };

  await assert.rejects(() => harness.client.connectHost(harness.binding), (error) => {
    assert.equal(error.code, "protocol/transport-mismatch");
    return true;
  });

  assert.equal(harness.transport.sockets.length, 1);
  assert.equal(harness.transport.sockets[0].url, gatewayUrl + "/v1/connect");
  assert.equal(harness.transport.sockets[0].expectedSpkiB64, gatewayPin);
  assert.ok(httpCalls.some((call) => call.url.includes("/v1/auth/challenge") && call.expectedSpkiB64 === gatewayPin));
  assert.ok(httpCalls.some((call) => call.url.includes("/v1/auth/session") && call.method === "POST"));
});

test("host/info gateway fields are upserted onto the current HostBinding", async () => {
  const harness = await makeApp();
  harness.bridge.on("host/info", () => ({
    host: { hostId: harness.bridge.hostId, name: "书房 PC", platform: "test" },
    caps: ["host/info", "session/list", "session/create", "session/history", "session/send", "session/stop", "session/subscribe", "session/projections", "pending/list", "approval", "question"],
    limits: {},
    authEpoch: 1,
    gateway: { url: "wss://gw.example:8443", pin: "D".repeat(43) },
  }));
  await harness.client.connectHost(harness.binding);
  assert.equal(harness.client.currentHost.gatewayUrl, "wss://gw.example:8443");
  assert.equal(harness.client.currentHost.gatewayPin, "D".repeat(43));
  assert.equal(harness.client.currentHost.wsUrl, harness.binding.wsUrl);
});

test("LAN preferred connect does not open the gateway socket", async () => {
  const harness = await makeApp({
    bindingOverrides: {
      gatewayUrl: "wss://10.0.0.2:8443",
      gatewayPin: "C".repeat(43),
      preferredTransport: "lan",
    },
  });
  harness.transport.httpHandler = async () => {
    throw new Error("LAN connect must not issue a gateway session");
  };
  await harness.client.connectHost(harness.binding);
  assert.equal(harness.client.phase.kind, "ready");
  assert.equal(harness.transport.sockets[0].url, harness.binding.wsUrl);
  assert.equal(harness.transport.httpRequests.length, 0);
  await sleep(10);
});

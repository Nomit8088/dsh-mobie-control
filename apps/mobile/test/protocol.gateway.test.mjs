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

// ---------------------------------------------------------------------------
// Durable last-transport memory
//
// The reported symptom was "the app authenticates every time I open it". The
// handshake itself is fast (measured 63-258 ms against the live bridge); what
// actually took ~10 s was the cold start: `chooseTransport()` read
// `lastTransportByHost` only for `mode === "reconnect"`, so every fresh launch
// dialed the private LAN address (e.g. wss://10.10.41.210:3780), which is
// unroutable from cellular and hangs until OkHttp's 10 s connect timeout before
// the relay — which would have answered in ~80 ms — was even attempted.
// ---------------------------------------------------------------------------

const GW_URL = "wss://10.0.0.2:8443";
const GW_PIN = "C".repeat(43);

function gatewayHttpHandler(harness) {
  harness.transport.httpHandler = async (url, _pin, requestOptions = {}) => {
    if (String(url).includes("/v1/auth/challenge")) {
      return jsonResponse(200, { nonce: "n_mem", expiresAt: Date.now() + 60_000, gatewayId: "gw_mem" });
    }
    if (String(url).includes("/v1/auth/session")) {
      return jsonResponse(200, { sessionToken: "sess_mem", expiresAt: Date.now() + 3_600_000, gatewayId: "gw_mem" });
    }
    throw new Error("unexpected gateway http " + url);
  };
}

test("a remembered relay transport is honoured on a COLD start (initial mode)", async () => {
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN },
  });
  gatewayHttpHandler(harness);
  // Simulate "last time we reached this host over the relay" as persisted by a
  // previous process. No explicit preference is set, so only the memory decides.
  await harness.store.set("client/" + harness.binding.hostId + "/lastTransport", "relay");

  // The fake bridge is LAN-only, so the relay handshake ultimately fails; that is
  // fine — what matters is WHICH endpoint the very first dial targeted.
  await harness.client.connectHost(harness.binding).catch(() => undefined);

  assert.equal(harness.transport.sockets.length >= 1, true, "a socket was opened");
  assert.equal(harness.transport.sockets[0].url, GW_URL + "/v1/connect");
  assert.equal(harness.transport.sockets[0].expectedSpkiB64, GW_PIN);
});

test("without any memory a cold start still dials LAN first", async () => {
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN },
  });
  gatewayHttpHandler(harness);
  await harness.client.connectHost(harness.binding);
  assert.equal(harness.client.phase.kind, "ready");
  assert.equal(harness.transport.sockets[0].url, harness.binding.wsUrl);
});

test("a successful dial persists the transport it used", async () => {
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN },
  });
  gatewayHttpHandler(harness);
  await harness.client.connectHost(harness.binding);
  await sleep(10);
  assert.equal(
    await harness.store.get("client/" + harness.binding.hostId + "/lastTransport"),
    "lan",
    "a LAN success must be remembered as LAN",
  );
});

test("a failed relay dial is NOT remembered", async () => {
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN, preferredTransport: "relay" },
  });
  gatewayHttpHandler(harness);
  // The LAN-only fake bridge rejects the relay handshake (transport-mismatch), so
  // nothing must be written: a memory of "relay works" would pin the phone to a
  // path that just failed.
  await assert.rejects(() => harness.client.connectHost(harness.binding));
  await sleep(10);
  assert.equal(await harness.store.get("client/" + harness.binding.hostId + "/lastTransport"), null);
});

test("the explicit preference still overrides the memory", async () => {
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN, preferredTransport: "lan" },
  });
  harness.transport.httpHandler = async () => {
    throw new Error("preferred=lan must not issue a gateway session");
  };
  await harness.store.set("client/" + harness.binding.hostId + "/lastTransport", "relay");
  await harness.client.connectHost(harness.binding);
  assert.equal(harness.client.phase.kind, "ready");
  assert.equal(harness.transport.sockets[0].url, harness.binding.wsUrl);
});

test("the memory is read at most once per host and a corrupt value is ignored", async () => {
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN },
  });
  gatewayHttpHandler(harness);
  await harness.store.set("client/" + harness.binding.hostId + "/lastTransport", "garbage");
  let reads = 0;
  const originalGet = harness.store.get.bind(harness.store);
  harness.store.get = async (key) => {
    if (key.endsWith("/lastTransport")) reads += 1;
    return originalGet(key);
  };

  await harness.client.connectHost(harness.binding).catch(() => undefined);
  await harness.client.connectHost(harness.binding).catch(() => undefined);

  assert.equal(reads, 1, "loaded once per host per process");
  // "garbage" is not "lan"/"relay", so the fallback stays LAN-first.
  assert.equal(harness.transport.sockets[0].url, harness.binding.wsUrl);
});

test("a remembered relay that fails RETRYABLY still falls back to LAN", async () => {
  // The memory only decides which endpoint is tried FIRST. If relay is down (a
  // gateway restart, a transient outage) the phone must degrade to LAN instead of
  // being pinned to a path that just failed — that would be worse than the
  // pre-memory behaviour.
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN },
  });
  gatewayHttpHandler(harness);
  await harness.store.set("client/" + harness.binding.hostId + "/lastTransport", "relay");
  // Every dial opens a socket; make the relay one fail as a transport error so
  // the fallback is eligible, then let the LAN attempt succeed normally.
  const realOpen = harness.transport.openSocket.bind(harness.transport);
  harness.transport.openSocket = (url, pin, handlers) => {
    const socket = realOpen(url, pin, handlers);
    if (String(url).includes("/v1/connect")) {
      queueMicrotask(() => handlers.onError?.("relay unreachable"));
    }
    return socket;
  };
  await harness.client.connectHost(harness.binding);
  assert.equal(harness.client.phase.kind, "ready", "LAN fallback must still connect");
  assert.equal(harness.transport.sockets[0].url, GW_URL + "/v1/connect", "relay tried first, per the memory");
  assert.equal(harness.transport.sockets[1].url, harness.binding.wsUrl, "then fell back to LAN");
  assert.equal(harness.client.connectionDiagnostics.transport, "lan");
  assert.equal(harness.client.connectionDiagnostics.fallbackReason, "relay_failed");
  assert.ok(harness.client.connectionDiagnostics.connectDurationMs >= 0);
  assert.equal(JSON.stringify(harness.client.connectionDiagnostics).includes("unreachable"), false);
  await harness.client.disconnect();
  assert.deepEqual(harness.client.connectionDiagnostics, {});
});

test("an EXPLICIT preferred=relay does not fall back to LAN", async () => {
  // The fallback rule differs by provenance: a remembered transport is a
  // heuristic and may degrade, but 「优先网关中继」 is a choice the user made in
  // Settings. Spending another connect timeout on a LAN address they declined
  // would be slower and would contradict the UI.
  const harness = await makeApp({
    bindingOverrides: { gatewayUrl: GW_URL, gatewayPin: GW_PIN, preferredTransport: "relay" },
  });
  gatewayHttpHandler(harness);
  const realOpen = harness.transport.openSocket.bind(harness.transport);
  harness.transport.openSocket = (url, pin, handlers) => {
    const socket = realOpen(url, pin, handlers);
    queueMicrotask(() => handlers.onError?.("relay unreachable"));
    return socket;
  };
  await assert.rejects(() => harness.client.connectHost(harness.binding));
  assert.equal(harness.transport.sockets.length, 1, "explicit relay must fail fast, not dial LAN");
  assert.equal(harness.transport.sockets[0].url, GW_URL + "/v1/connect");
});

/**
 * Wiring guard for the `auth/sync` push.
 *
 * `notifyBindingsChanged()` itself is covered by
 * `gateway-uplink-sync-push.test.mjs`, but that suite stays fully green when
 * the two call sites in `bridge.ts` are deleted — exactly the refactor that
 * would silently bring back the relay `unknown-binding` failure. These tests
 * drive the real handlers with the narrowest stubs and assert that each
 * binding-set change actually reaches the uplink.
 *
 * The `new Bridge({ get: () => undefined }, { dataDir })` fixture style follows
 * `test/control-dispatch.test.mjs`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { PROTOCOL_VERSION } from "@dsh-mobile/protocol";

import { Bridge } from "../src/bridge.ts";

const claimBody = {
  v: PROTOCOL_VERSION,
  code: "code-1",
  device: { deviceId: "d1", pubKey: "device-pubkey" },
  claimProof: { alg: "ed25519", sig: "signature" },
};

function fixture({ duplicate = false, bindings } = {}) {
  const notified = [];
  const now = Date.now();
  const bridge = new Bridge({ get: () => undefined }, { dataDir: ".tmp/unused-gateway-sync-hooks" });
  bridge.store = {
    current: {
      bindings: bindings ?? {
        b1: { bindingId: "b1", deviceId: "d1", role: "operator", authEpoch: 1, certificateExpiresAt: now + 60_000 },
      },
      devices: { d1: { deviceId: "d1", publicKey: "device-pubkey" } },
    },
    mutate: async (mutator) => await mutator(bridge.store.current),
  };
  bridge.gatewayUplink = { notifyBindingsChanged: () => notified.push(now) };
  bridge.pairing = {
    claim: async () => ({
      host: { hostId: "h1", name: "host", platform: "win32" },
      binding: { bindingId: "b1", role: "operator", authEpoch: 1 },
      certificate: { bindingId: "b1", authEpoch: 1 },
      duplicate,
    }),
  };
  return { bridge, notified };
}

test("a new pairing claim pushes the binding set to the gateway", async () => {
  const { bridge, notified } = fixture();
  const result = await bridge.handlePairClaim(claimBody, "127.0.0.1");
  assert.equal(result.binding.bindingId, "b1");
  assert.equal(notified.length, 1);
});

test("a duplicate pairing claim does not re-push the binding set", async () => {
  const { bridge, notified } = fixture({ duplicate: true });
  await bridge.handlePairClaim(claimBody, "127.0.0.1");
  assert.equal(notified.length, 0);
});

test("revoking a binding pushes the binding set to the gateway", async () => {
  const { bridge, notified } = fixture();
  const result = await bridge.adminRevoke({ bindingId: "b1" });
  assert.deepEqual(result.bindings, ["b1"]);
  assert.equal(notified.length, 1);
});

test("revoking a device pushes the binding set to the gateway", async () => {
  const { bridge, notified } = fixture();
  const result = await bridge.adminRevoke({ deviceId: "d1" });
  assert.deepEqual(result.bindings, ["b1"]);
  assert.equal(notified.length, 1);
});

test("a revoke with no target is rejected and does not push", async () => {
  const { bridge, notified } = fixture();
  await assert.rejects(
    () => bridge.adminRevoke({}),
    (error) => error.code === "protocol/args-invalid",
  );
  assert.equal(notified.length, 0);
});

test("revoking the same binding twice pushes the binding set only once", async () => {
  const { bridge, notified } = fixture();
  await bridge.adminRevoke({ bindingId: "b1" });
  await bridge.adminRevoke({ bindingId: "b1" });
  assert.equal(notified.length, 1);
  // A repeat revoke must not bump the epoch again: live links would be
  // invalidated for nothing, and the snapshot did not change.
  assert.equal(bridge.store.current.bindings.b1.authEpoch, 2);
});

test("revoking a device with no active bindings does not push", async () => {
  const { bridge, notified } = fixture({ bindings: {} });
  const result = await bridge.adminRevoke({ deviceId: "d1" });
  assert.deepEqual(result.bindings, []);
  // `auth/sync` carries the binding set only, so a device row revoked on its own
  // has nothing to propagate; the next handshake still sends a full snapshot.
  assert.equal(notified.length, 0);
});

test("a binding without a device record is excluded and logged, never silent", () => {
  const { bridge } = fixture({ bindings: { b1: { bindingId: "b1", deviceId: "missing", role: "operator", authEpoch: 1 } } });
  assert.deepEqual(bridge.gatewaySyncBindings(), []);
  assert.ok(
    bridge.recentLogs.some((line) => line.includes("warn") && line.includes("has no device record") && line.includes("b1")),
    "expected a warn log naming the device-less binding, got: " + JSON.stringify(bridge.recentLogs),
  );
});

test("the uplink options are wired to the sync seam, warning included", () => {
  const { bridge } = fixture({ bindings: { b1: { bindingId: "b1", deviceId: "missing", role: "operator", authEpoch: 1 } } });
  bridge.config = {
    gatewayEnabled: true,
    gatewayUrl: "wss://gateway.test:8443",
    gatewayPin: "A".repeat(43),
    gatewayWorkerCredential: "worker-credential",
  };
  bridge.transport = {};

  const client = bridge.createGatewayUplink();
  assert.ok(client !== undefined, "expected an uplink client for a complete gateway config");
  // Drive the real option the uplink uses, not the seam method directly: this is
  // what regresses if the call site inlines the projection and drops the warning.
  assert.deepEqual(client.options.getSyncBindings(), []);
  assert.ok(bridge.recentLogs.some((line) => line.includes("has no device record")));
});

test("no uplink is built while the gateway config is incomplete", () => {
  const { bridge } = fixture();
  bridge.config = { gatewayEnabled: true, gatewayUrl: "wss://gateway.test:8443" };
  bridge.transport = {};
  assert.equal(bridge.createGatewayUplink(), undefined);
});

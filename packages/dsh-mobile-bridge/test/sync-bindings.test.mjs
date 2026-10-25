/**
 * The gateway binding snapshot is a projection of the durable store. These tests
 * pin the projection's two non-obvious rules: a binding whose device record is
 * missing can never authenticate and must be reported instead of silently
 * vanishing, and revoked bindings stay in the snapshot so the gateway can
 * converge on the revocation.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { buildSyncBindings } from "../src/sync-bindings.ts";

function storeData({ bindings, devices } = {}) {
  return {
    bindings: {
      b1: {
        bindingId: "b1",
        deviceId: "d1",
        hostId: "h1",
        role: "operator",
        authEpoch: 1,
        certificateExpiresAt: 1,
        authMode: "lan-local",
        createdAt: 1,
      },
      ...bindings,
    },
    devices: {
      d1: { deviceId: "d1", publicKey: "device-pubkey", name: "android", platform: "android", createdAt: 1 },
      ...devices,
    },
  };
}

test("projects every binding whose device record exists", () => {
  const out = buildSyncBindings(storeData());
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    bindingId: "b1",
    deviceId: "d1",
    devicePubKey: "device-pubkey",
    deviceName: "android",
    role: "operator",
    authEpoch: 1,
    revokedAt: undefined,
  });
});

test("an undefined store projects to an empty snapshot", () => {
  assert.deepEqual(buildSyncBindings(undefined), []);
});

test("a binding without a device record is excluded and reported, never silently lost", () => {
  const reported = [];
  const out = buildSyncBindings(storeData({ devices: { d1: undefined } }), (bindingId, deviceId) => {
    reported.push([bindingId, deviceId]);
  });
  assert.deepEqual(out, []);
  assert.deepEqual(reported, [["b1", "d1"]]);
});

test("revoked bindings stay in the snapshot so the gateway converges on the revocation", () => {
  const data = storeData();
  data.bindings.b1 = { ...data.bindings.b1, revokedAt: 123 };
  const out = buildSyncBindings(data);
  assert.equal(out.length, 1);
  assert.equal(out[0].revokedAt, 123);
});

test("a null device record is reported instead of throwing", () => {
  const reported = [];
  const out = buildSyncBindings(storeData({ devices: { d1: null } }), (bindingId, deviceId) => {
    reported.push([bindingId, deviceId]);
  });
  assert.deepEqual(out, []);
  assert.deepEqual(reported, [["b1", "d1"]]);
});

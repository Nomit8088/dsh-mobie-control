import { test } from "node:test";
import assert from "node:assert/strict";
import { checkConnectionAuthorization } from "../src/auth.ts";

function data(overrides = {}) {
  const now = Date.now();
  return {
    version: 2,
    host: { hostId: "h1", hostName: "t", publicKey: "pk", privateKey: "sk", createdAt: now },
    tls: { certPem: "c", keyPem: "k", spkiFingerprint: "fp", createdAt: now, hostName: "t" },
    devices: {
      d1: { deviceId: "d1", publicKey: "pub", createdAt: now },
      d2: { deviceId: "d2", publicKey: "pub2", createdAt: now, revokedAt: now },
      ...(overrides.devices ?? {}),
    },
    bindings: {
      b1: { bindingId: "b1", deviceId: "d1", hostId: "h1", role: "operator", authEpoch: 3, certificateExpiresAt: now + 100000, authMode: "host-local", createdAt: now },
      b2: { bindingId: "b2", deviceId: "d2", hostId: "h1", role: "operator", authEpoch: 1, certificateExpiresAt: now + 100000, authMode: "host-local", createdAt: now },
      bRevoked: { bindingId: "bRevoked", deviceId: "d1", hostId: "h1", role: "operator", authEpoch: 5, certificateExpiresAt: now + 100000, authMode: "host-local", createdAt: now, revokedAt: now },
      ...(overrides.bindings ?? {}),
    },
    pairings: {},
    hostBootCount: 0,
  };
}

test("live binding at the authenticated epoch is authorized", () => {
  const result = checkConnectionAuthorization(data(), "b1", 3);
  assert.equal(result.ok, true);
});

test("revoked binding is rejected with auth/binding-revoked", () => {
  const result = checkConnectionAuthorization(data(), "bRevoked", 5);
  assert.equal(result.ok, false);
  assert.equal(result.code, "auth/binding-revoked");
});

test("revoked device rejects every binding of that device", () => {
  const result = checkConnectionAuthorization(data(), "b2", 1);
  assert.equal(result.ok, false);
  assert.equal(result.code, "auth/binding-revoked");
});

test("epoch change after the connection authenticated is rejected with auth/epoch-mismatch", () => {
  const result = checkConnectionAuthorization(data(), "b1", 2);
  assert.equal(result.ok, false);
  assert.equal(result.code, "auth/epoch-mismatch");
});

test("certificate expiry ends local authorization without a gateway lease", () => {
  const state = data();
  const expiry = state.bindings.b1.certificateExpiresAt;
  assert.equal(checkConnectionAuthorization(state, "b1", 3, expiry - 1).ok, true);
  assert.deepEqual(checkConnectionAuthorization(state, "b1", 3, expiry), { ok: false, code: "auth/certificate-expired" });
});

test("unknown binding and missing epoch are rejected", () => {
  assert.equal(checkConnectionAuthorization(data(), "missing", 1).code, "auth/unknown-binding");
  assert.equal(checkConnectionAuthorization(data(), undefined, 1).code, "auth/unknown-binding");
  assert.equal(checkConnectionAuthorization(data(), "b1", undefined).code, "auth/epoch-mismatch");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createChallenge, verifyHello } from "../src/auth.ts";
import {
  authProofContext,
  b64urlEncode,
  deriveDeviceId,
  generateEd25519Identity,
  signText,
} from "../../mobile-protocol/src/index.ts";

async function fixture() {
  const hostIdentity = await generateEd25519Identity();
  const device = await generateEd25519Identity();
  const deviceId = await deriveDeviceId(device.publicKey);
  const now = Date.now();
  const data = {
    version: 2,
    host: { hostId: "h_test", hostName: "t", publicKey: b64urlEncode(hostIdentity.publicKey), privateKey: b64urlEncode(hostIdentity.privateKey), createdAt: now },
    tls: { certPem: "c", keyPem: "k", spkiFingerprint: "fp", createdAt: now, hostName: "t" },
    devices: { [deviceId]: { deviceId, publicKey: b64urlEncode(device.publicKey), createdAt: now } },
    bindings: {
      b1: { bindingId: "b1", deviceId, hostId: "h_test", role: "operator", authEpoch: 2, certificateExpiresAt: now + 100000, authMode: "host-local", createdAt: now },
    },
    pairings: {},
    hostBootCount: 0,
  };
  const challenge = await createChallenge(hostIdentity, "h_test", "tailnet", now);
  const hello = {
    t: "hello",
    v: "mobile/v2",
    nonce: challenge.state.nonce,
    hostId: "h_test",
    deviceId,
    bindingId: "b1",
    authEpoch: 2,
    proof: { alg: "Ed25519", sig: await signText(device.privateKey, authProofContext(challenge.state.nonce, "h_test", deviceId, "b1", 2)) },
  };
  return { hostIdentity, device, deviceId, data, challenge, hello };
}

test("valid hello verifies", async () => {
  const { data, challenge, hello } = await fixture();
  const result = await verifyHello({ data, hello, challenge: challenge.state, hostId: "h_test", caps: ["session/list"] });
  assert.equal(result.binding.bindingId, "b1");
});

test("forged device proof is rejected with auth/bad-proof", async () => {
  const { data, challenge, hello } = await fixture();
  const attacker = await generateEd25519Identity();
  const forged = { ...hello, proof: { alg: "Ed25519", sig: await signText(attacker.privateKey, authProofContext(hello.nonce, "h_test", hello.deviceId, "b1", 2)) } };
  await assert.rejects(() => verifyHello({ data, hello: forged, challenge: challenge.state, hostId: "h_test", caps: [] }), (error) => error.code === "auth/bad-proof");
});

test("nonce replay/expired challenge is rejected with auth/challenge-expired or bad-proof", async () => {
  const { data, challenge, hello } = await fixture();
  await assert.rejects(
    () => verifyHello({ data, hello, challenge: { ...challenge.state, issuedAt: challenge.state.issuedAt - 60_000, expiresAt: challenge.state.expiresAt - 60_000 }, hostId: "h_test", caps: [], now: Date.now() + 1_000_000 }),
    (error) => error.code === "auth/challenge-expired",
  );
  await assert.rejects(
    () => verifyHello({ data, hello: { ...hello, nonce: "other-nonce" }, challenge: challenge.state, hostId: "h_test", caps: [] }),
    (error) => error.code === "auth/bad-proof",
  );
});

test("epoch mismatch and revoked binding are rejected", async () => {
  const { data, challenge, hello } = await fixture();
  await assert.rejects(() => verifyHello({ data, hello: { ...hello, authEpoch: 1 }, challenge: challenge.state, hostId: "h_test", caps: [] }), (error) => error.code === "auth/epoch-mismatch");
  const revoked = { ...data, bindings: { b1: { ...data.bindings.b1, revokedAt: Date.now() } } };
  await assert.rejects(() => verifyHello({ data: revoked, hello, challenge: challenge.state, hostId: "h_test", caps: [] }), (error) => error.code === "auth/binding-revoked");
});

test("unknown binding and unsupported capability are rejected", async () => {
  const { data, challenge, hello } = await fixture();
  await assert.rejects(() => verifyHello({ data, hello: { ...hello, bindingId: "missing" }, challenge: challenge.state, hostId: "h_test", caps: [] }), (error) => error.code === "auth/unknown-binding");
  await assert.rejects(() => verifyHello({ data, hello: { ...hello, caps: ["terminal/attach"] }, challenge: challenge.state, hostId: "h_test", caps: ["session/list"] }), (error) => error.code === "protocol/unsupported-capability");
});

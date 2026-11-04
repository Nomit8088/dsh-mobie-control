import assert from "node:assert/strict";
import test from "node:test";
import {
  E2eeSession,
  E2EE_COUNTER_MAX,
  e2eeSealedFrameBytes,
  e2eePlaintextBudget,
  createE2eeEphemeral,
  e2eeAcceptTranscript,
  e2eeHelloTranscript,
} from "../src/e2ee.ts";

test("e2ee seals are directional and a changed transcript cannot be opened", () => {
  const client = createE2eeEphemeral();
  const host = createE2eeEphemeral();
  const context = { hostId: "h", deviceId: "d", bindingId: "b", authEpoch: 1, generation: 2, hostBootId: "boot" };
  const transcript = e2eeAcceptTranscript(context, client.publicKey, host.publicKey);
  const left = E2eeSession.open({ role: "client", secretKey: client.secretKey, remotePublicKey: host.publicKey, acceptTranscript: transcript });
  const right = E2eeSession.open({ role: "host", secretKey: host.secretKey, remotePublicKey: client.publicKey, acceptTranscript: transcript });
  const sealed = JSON.parse(left.seal("{\"t\":\"ping\"}"));
  assert.equal(sealed.t, "seal");
  assert.equal(right.open(sealed), "{\"t\":\"ping\"}");
  assert.throws(() => left.open(sealed), /rejected|failed/);

  const other = createE2eeEphemeral();
  const mismatch = E2eeSession.open({
    role: "host",
    secretKey: other.secretKey,
    remotePublicKey: client.publicKey,
    acceptTranscript: e2eeHelloTranscript(context, client.publicKey),
  });
  assert.throws(() => mismatch.open(JSON.parse(left.seal("{\"t\":\"ping\"}"))), /rejected|failed/);
});

test("seal size and plaintext budget include UTF-8, base64 rounding and counter growth", () => {
  const client = createE2eeEphemeral();
  const host = createE2eeEphemeral();
  const session = E2eeSession.open({ role: "host", secretKey: host.secretKey,
    remotePublicKey: client.publicKey, acceptTranscript: "size-test" });
  for (let counter = 0; counter <= 10; counter += 1) {
    const text = "历史🙂".repeat(counter) + "x".repeat(counter % 3);
    const bytes = Buffer.byteLength(text);
    assert.equal(Buffer.byteLength(session.seal(text)), e2eeSealedFrameBytes(bytes, counter));
  }
  for (const limit of [1024, 65536, 1048575, 1048576, 1048577]) {
    const budget = e2eePlaintextBudget(limit);
    assert.ok(e2eeSealedFrameBytes(budget, E2EE_COUNTER_MAX) <= limit);
    assert.ok(e2eeSealedFrameBytes(budget + 1, E2EE_COUNTER_MAX) > limit);
  }
  assert.equal(e2eePlaintextBudget(1048576), 786383);
});

test("a caller-supplied seed does not ask WebCrypto for randomness", () => {
  const seed = new Uint8Array(32).fill(9);
  const first = createE2eeEphemeral(seed);
  const second = createE2eeEphemeral(seed);
  assert.equal(first.publicKey, second.publicKey);
  assert.notEqual(seed[0], 0);
  assert.throws(() => createE2eeEphemeral(new Uint8Array(16)), /seed|32/);
});

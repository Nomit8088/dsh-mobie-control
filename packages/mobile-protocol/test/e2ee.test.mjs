import assert from "node:assert/strict";
import test from "node:test";
import {
  E2eeSession,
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

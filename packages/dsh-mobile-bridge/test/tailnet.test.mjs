import test from "node:test";
import assert from "node:assert/strict";
import { b64urlEncode, PROTOCOL_VERSION, parsePairingUri } from "@dsh-mobile/protocol";
import { pickTailnetAddress } from "../src/tls.ts";
import { Bridge } from "../src/bridge.ts";
import { MobileTransport } from "../src/transport.ts";

const V4 = "100.101.102.103";
const V6 = "fd7a:115c:a1e0::1234";

test("tailnet address selection requires an actual local Tailscale address without fallback", () => {
  assert.equal(pickTailnetAddress(undefined, ["192.168.1.9", V4, V6]), V4);
  assert.equal(pickTailnetAddress(V6, [V4, V6]), V6);
  assert.equal(pickTailnetAddress(undefined, [V6]), V6);
  for (const value of ["0.0.0.0", "::", "127.0.0.1", "::1", "192.168.1.9", "8.8.8.8", "100.101.102.104", "desk.tailnet.ts.net"]) {
    assert.throws(() => pickTailnetAddress(value, [V4, V6]), /must be a local Tailscale IP/, value);
  }
  for (const values of [[], ["127.0.0.1"], ["192.168.1.9", "8.8.8.8"]]) {
    assert.throws(() => pickTailnetAddress(undefined, values), /no local Tailscale IP/);
  }
});

test("the transport refuses non-tailnet listeners before opening TLS or a socket", async () => {
  for (const bindHost of ["0.0.0.0", "::", "127.0.0.1", "192.168.1.9", "8.8.8.8"]) {
    const transport = new MobileTransport({ bindHost }, {}, () => {});
    await assert.rejects(transport.start(), /listener requires a Tailscale IP/);
    await transport.stop();
  }
});

function fixture(url) {
  const bridge = new Bridge({ sessionController: {}, get() {} }, {});
  let issued = 0;
  const key = b64urlEncode(new Uint8Array(32).fill(1));
  bridge.hostIdentity = { publicKey: new Uint8Array(32).fill(1) };
  bridge.hostId = "host-test";
  bridge.hostName = "Desk";
  bridge.wsUrl = url;
  bridge.store = { current: { tls: { spkiFingerprint: key } } };
  const certificate = { v: PROTOCOL_VERSION, bindingId: "new-binding", authEpoch: 1 };
  bridge.pairing = {
    async issue() { issued++; return { code: "ABCD-EFGH", expiresAt: Date.now() + 60_000 }; },
    async claim() { return { host: { hostId: "host-test" }, binding: { bindingId: "new-binding" }, certificate, duplicate: false }; },
  };
  return { bridge, issued: () => issued, certificate };
}

test("pairing publishes only the active tailnet listener for IPv4 and IPv6", async () => {
  for (const ip of [V4, V6]) {
    const url = `wss://${ip.includes(":") ? `[${ip}]` : ip}:3780/mobile/v2`;
    const { bridge, issued } = fixture(url);
    for (const override of ["192.168.1.9", "0.0.0.0", "8.8.8.8", "100.101.102.104"]) {
      await assert.rejects(bridge.issuePairing(override), (error) => error.code === "protocol/args-invalid");
    }
    assert.equal(issued(), 0, "invalid overrides must not mint pairing codes");
    for (const override of [undefined, ip]) {
      const result = await bridge.issuePairing(override);
      const payload = parsePairingUri(result.pairingUri);
      assert.equal(payload.v, "mobile/v2");
      assert.equal(payload.u, url);
      assert.equal(result.wsUrl, url);
      assert.deepEqual(Object.keys(payload).sort(), ["c", "exp", "fp", "h", "hk", "hn", "u", "v"]);
    }
  }
});

test("pair claims ignore a forged HTTP Host and reject retired wire versions", async () => {
  const url = `wss://${V4}:3780/mobile/v2`;
  const { bridge, certificate } = fixture(url);
  const claim = { v: PROTOCOL_VERSION, code: "ABCD-EFGH", device: { deviceId: "device", pubKey: "key" }, claimProof: { alg: "Ed25519", sig: "signed" } };
  const result = await bridge.handlePairClaim(claim, V4, "attacker.invalid:443");
  assert.deepEqual(result.endpoints, { wss: url });
  assert.deepEqual(result.certificate, certificate);
  assert.equal("gateway" in result, false);
  await assert.rejects(bridge.handlePairClaim({ ...claim, v: "mobile/v1" }, V4), (error) => error.code === "protocol/version-unsupported");
});

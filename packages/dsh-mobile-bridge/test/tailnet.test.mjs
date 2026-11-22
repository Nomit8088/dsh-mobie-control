import test from "node:test";
import assert from "node:assert/strict";
import { pickTailnetAddress } from "../src/tls.ts";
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

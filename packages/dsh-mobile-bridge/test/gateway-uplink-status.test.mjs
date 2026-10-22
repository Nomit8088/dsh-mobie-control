/**
 * The bridge admin surface exposes Gateway uplink state so the operator can see
 * whether the host is reachable over the public relay. `status()` must stay
 * cheap and side-effect free: constructing the client (before `start()`) is the
 * state the DSH plugin itself reports when the uplink is disabled or missing
 * configuration.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { GatewayUplinkClient } from "../src/gateway-uplink.ts";

test("gateway uplink status reports the endpoint without starting a socket", () => {
  const client = new GatewayUplinkClient({
    gatewayUrl: "wss://114.132.184.78:8443",
    gatewayPin: "A".repeat(43),
    transport: {},
    getSyncBindings: () => [],
  });
  const status = client.status();
  assert.equal(status.url, "wss://114.132.184.78:8443");
  assert.equal(status.connected, false);
  assert.equal(status.authSynced, false);
  assert.equal(status.activeLinks, 0);
  assert.equal(status.lastError, null);
  assert.equal(status.connectedAt, null);
  assert.equal(status.lastCloseAt, null);
});

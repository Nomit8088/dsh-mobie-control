// Fail-closed transport upgrade routing: only byte-exact /mobile/v3 is served
// when the platform transport is available; /mobile/v2 and every other path are rejected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideTransportUpgrade } from "../src/transport.ts";

test("no platform config: /mobile/v2 and /mobile/v3 are rejected with 404", () => {
  assert.deepEqual(decideTransportUpgrade("/mobile/v2", false, false), { action: "reject", status: 404, reason: "unknown path" });
  assert.equal(decideTransportUpgrade("/mobile/v3", false, false).action, "reject");
  assert.equal(decideTransportUpgrade("/mobile/v3", false, false).status, 404);
});

test("platform configured: /mobile/v2 is rejected and /mobile/v3 is served when available", () => {
  assert.equal(decideTransportUpgrade("/mobile/v2", true, true).action, "reject");
  assert.equal(decideTransportUpgrade("/mobile/v2", true, true).status, 404);
  assert.deepEqual(decideTransportUpgrade("/mobile/v3", true, true), { action: "v3" });
});

test("platform required but transport unavailable: /mobile/v3 returns 503", () => {
  assert.deepEqual(decideTransportUpgrade("/mobile/v3", true, false), {
    action: "reject",
    status: 503,
    reason: "platform business path unavailable",
  });
  assert.equal(decideTransportUpgrade("/mobile/v2", true, false).status, 404);
});

test("unknown and non-exact targets never resolve to /mobile/v3", () => {
  for (const target of [
    "/mobile/v1",
    "/mobile/v2",
    "/",
    "/mobile/v3?x=1",
    "/mobile/v3#frag",
    "/mobile/v3/",
    "/./mobile/v3",
    "/foo/../mobile/v3",
    "//mobile/v3",
    "/api/../mobile/v3",
    "/unknown",
  ]) {
    const result = decideTransportUpgrade(target, true, true);
    assert.equal(result.action, "reject", `expected ${target} to be rejected`);
    assert.equal(result.status, 404, `expected 404 for ${target}`);
  }
});

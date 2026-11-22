// Fail-closed transport upgrade routing: mobile/v2 is only served when the
// platform plane is NOT explicitly configured; mobile/v3 is only served when the
// platform transport is available; every other path is rejected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideTransportUpgrade } from "../src/transport.ts";

test("no platform config: /mobile/v2 is served, /mobile/v3 rejected", () => {
  assert.deepEqual(decideTransportUpgrade("/mobile/v2", false, false), { action: "v2" });
  assert.equal(decideTransportUpgrade("/mobile/v3", false, false).action, "reject");
});

test("platform configured: /mobile/v2 is rejected (no bypass) and /mobile/v3 served", () => {
  assert.equal(decideTransportUpgrade("/mobile/v2", true, true).action, "reject");
  assert.deepEqual(decideTransportUpgrade("/mobile/v3", true, true), { action: "v3" });
});

test("platform required but transport unavailable: every business path rejected (fail closed)", () => {
  assert.equal(decideTransportUpgrade("/mobile/v2", true, false).action, "reject");
  assert.equal(decideTransportUpgrade("/mobile/v3", true, false).action, "reject");
});

test("unknown paths rejected", () => {
  assert.equal(decideTransportUpgrade("/mobile/v1", false, true).action, "reject");
  assert.equal(decideTransportUpgrade("/", false, true).action, "reject");
});

// Exact-path regression: the route is matched on the RAW request target, so a
// query string or any path that a URL parser would normalize back to the exact
// route must NOT be treated as the v3 (or v2) route.
test("non-exact targets (query / normalization) never resolve to v3", () => {
  for (const target of [
    "/mobile/v3?x=1",
    "/mobile/v3#frag",
    "/mobile/v3/",
    "/./mobile/v3",
    "/foo/../mobile/v3",
    "//mobile/v3",
    "/api/../mobile/v3",
  ]) {
    const result = decideTransportUpgrade(target, true, true);
    assert.equal(result.action, "reject", `expected ${target} to be rejected, got ${JSON.stringify(result)}`);
  }
  // The byte-exact target is still served.
  assert.deepEqual(decideTransportUpgrade("/mobile/v3", true, true), { action: "v3" });
});

test("non-exact targets never resolve to legacy v2 either", () => {
  assert.equal(decideTransportUpgrade("/mobile/v2?x=1", false, false).action, "reject");
  assert.equal(decideTransportUpgrade("/mobile/v2/", false, false).action, "reject");
  assert.deepEqual(decideTransportUpgrade("/mobile/v2", false, false), { action: "v2" });
});

test("reject statuses distinguish unavailable /mobile/v3 in platform mode (503) from unknown/blocked routes (404)", () => {
  assert.deepEqual(decideTransportUpgrade("/mobile/v3", true, false), {
    action: "reject",
    status: 503,
    reason: "platform business path unavailable",
  });
  assert.equal(decideTransportUpgrade("/mobile/v3", false, false).status, 404);
  assert.equal(decideTransportUpgrade("/mobile/v2", true, false).status, 404);
  assert.equal(decideTransportUpgrade("/mobile/v2", true, true).status, 404);
  assert.equal(decideTransportUpgrade("/mobile/v3?x=1", true, false).status, 404);
  assert.equal(decideTransportUpgrade("/unknown", true, false).status, 404);
});

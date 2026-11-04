import assert from "node:assert/strict";
import test from "node:test";
import { e2eeEphemeralSeed } from "../src/protocol/e2ee-random.ts";

test("webcrypto keeps the noble path and a missing provider uses the supplied seed", async () => {
  let loaded = false;
  assert.equal(await e2eeEphemeralSeed({ hasWebCrypto: true, load: async () => { loaded = true; return { getRandomValues: (bytes) => bytes }; } }), undefined);
  assert.equal(loaded, false);

  const seed = await e2eeEphemeralSeed({
    hasWebCrypto: false,
    load: async () => ({ getRandomValues(bytes) { bytes.fill(4); return bytes; } }),
  });
  assert.equal(seed?.length, 32);
  assert.equal(seed?.[0], 4);
  await assert.rejects(e2eeEphemeralSeed({
    hasWebCrypto: false,
    load: async () => ({ getRandomValues: (bytes) => bytes }),
  }), /e2ee random source failed/);
});
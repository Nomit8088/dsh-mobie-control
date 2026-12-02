// Platform trust store: root pinned on first contact over the configured origin, root-signed
// bundle updates, no downgrade, recovery after an offline period, legacy schema migration,
// future-schema-before-write and halt only on a root-signed key rewrite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { verifyEd25519 } from "../src/platform-http.ts";
import { PlatformTrustStore, TrustSchemaError, TrustHaltedError } from "../src/platform-trust.ts";
import { otherRoot, trustBundleFor, trustLeaf } from "./trust-fixture.mjs";

const PLATFORM = "plat_test";
const ORIGIN = "https://gateway.fixture.example.com";
const DAY = 24 * 3600 * 1000;

function leafKey() {
  const { publicKey } = generateKeyPairSync("ed25519");
  return publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
}
function tmpFile() {
  return join(mkdtempSync(join(tmpdir(), "trust-")), "trust.json");
}
function bootstrapped(now = Date.now()) {
  const leaf = trustLeaf(leafKey(), { notBefore: now - 1000 });
  const store = new PlatformTrustStore({ filePath: tmpFile(), origin: ORIGIN, platformId: PLATFORM });
  store.load();
  assert.equal(store.bootstrap(trustBundleFor(PLATFORM, leaf, { now }), verifyEd25519).ok, true);
  return { store, leaf };
}

test("first contact pins the root for the configured platform only", () => {
  const { store, leaf } = bootstrapped();
  assert.equal(store.keyset.version, 1);
  assert.equal(store.keyset.keys[0].kid, leaf.kid);
  assert.equal(store.isHalted(), false);
  const other = new PlatformTrustStore({ filePath: tmpFile(), origin: ORIGIN, platformId: "plat_other" });
  other.load();
  assert.equal(other.bootstrap(trustBundleFor(PLATFORM, leaf), verifyEd25519).error, "auth/issuer");
  assert.equal(store.bootstrap(trustBundleFor(PLATFORM, leaf), verifyEd25519).error, "trust/key-conflict");
});

test("bootstrap rejects an origin that is a legacy Serve origin", () => {
  assert.throws(
    () => new PlatformTrustStore({ filePath: tmpFile(), origin: "https://legacy.tailnet.ts.net", platformId: PLATFORM }),
    TrustSchemaError,
  );
});

test("a newer root-signed bundle advances the version and adds the pre-published successor", () => {
  const now = Date.now();
  const { store, leaf } = bootstrapped(now);
  const next = trustLeaf(leafKey(), { notBefore: now + DAY });
  const result = store.updateKeyset(trustBundleFor(PLATFORM, [leaf, next], { now: now + 1000, version: 2 }), { verify: verifyEd25519 });
  assert.equal(result.ok && result.changed, true, JSON.stringify(result));
  assert.equal(store.keyset.version, 2);
  assert.deepEqual(store.keyset.keys.map(k => k.kid), [leaf.kid, next.kid]);
});

test("an older bundle is a no-op (never a downgrade) and does not halt", () => {
  const now = Date.now();
  const { store, leaf } = bootstrapped(now);
  store.updateKeyset(trustBundleFor(PLATFORM, leaf, { now: now + 1000, version: 3 }), { verify: verifyEd25519 });
  const result = store.updateKeyset(trustBundleFor(PLATFORM, leaf, { now: now + 2000, version: 2 }), { verify: verifyEd25519 });
  assert.equal(result.ok && result.changed, false);
  assert.equal(store.keyset.version, 3);
  assert.equal(store.isHalted(), false);
});

test("a bundle signed by another root is rejected without halting; a root-signed key rewrite halts", () => {
  const now = Date.now();
  const { store, leaf } = bootstrapped(now);
  const forged = store.updateKeyset(trustBundleFor(PLATFORM, leaf, { now: now + 1000, version: 2, root: otherRoot }), { verify: verifyEd25519 });
  assert.equal(forged.ok, false);
  assert.equal(store.isHalted(), false);
  const rewritten = { ...leaf, signUntil: leaf.signUntil + 1, verifyUntil: leaf.verifyUntil + 1 };
  const conflict = store.updateKeyset(trustBundleFor(PLATFORM, rewritten, { now: now + 1000, version: 2 }), { verify: verifyEd25519 });
  assert.equal(conflict.error, "trust/key-conflict");
  assert.equal(store.isHalted(), true);
  assert.throws(() => store.updateKeyset(trustBundleFor(PLATFORM, leaf, { version: 3 }), { verify: verifyEd25519 }), TrustHaltedError);
});

test("a bridge offline far past its document expiry recovers on the next refresh", () => {
  const now = Date.now();
  const { store } = bootstrapped(now - 30 * DAY);
  const fresh = trustLeaf(leafKey(), { notBefore: now - DAY });
  const result = store.updateKeyset(trustBundleFor(PLATFORM, fresh, { now, version: 700 }), { verify: verifyEd25519 });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(store.keyset.keys[0].kid, fresh.kid);
});

test("schema 1 single-key trust is dropped (root re-pinned later) and the time floor is kept", () => {
  const filePath = tmpFile();
  writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, origin: ORIGIN, platformId: PLATFORM, trust: { keyset: {}, keyHistory: [] },
    timeAnchor: null, lastTrustedNow: 12345, halted: "keyset-rotation:auth/expired" }), "utf8");
  const store = new PlatformTrustStore({ filePath, origin: ORIGIN, platformId: PLATFORM });
  store.load();
  assert.equal(store.isHalted(), false);
  assert.equal(store.keyset, null);
  assert.equal(store.state.lastTrustedNow, 12345);
  assert.equal(JSON.parse(readFileSync(filePath, "utf8")).schemaVersion, 2);
});

test("future trust schema is rejected before any write", () => {
  const filePath = tmpFile();
  writeFileSync(filePath, JSON.stringify({ schemaVersion: 99, origin: ORIGIN, platformId: PLATFORM, trust: null, timeAnchor: null, lastTrustedNow: 0, halted: null }), "utf8");
  const store = new PlatformTrustStore({ filePath, origin: ORIGIN, platformId: PLATFORM });
  assert.throws(() => store.load(), TrustSchemaError);
  assert.ok(existsSync(filePath));
});

/**
 * Bounded keyset/time refresh (turn-4). Exercises PlatformPlane.refreshKeyset
 * against an injected transport: a monotonic rotation is applied, an older
 * version is a no-op (never a downgrade), and a rotation signed by an unknown key
 * halts trust (fail closed). No network.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { otherRoot, trustBundleFor, trustLeaf } from "./trust-fixture.mjs";
import { PlatformPlane } from "../src/platform-plane.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";

const ORIGIN = "https://gateway.fixture.example.com";
const PLATFORM = "plat_fixture";
const HOST_ID = `h_${"1".repeat(32)}`;
const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);

function keypair() {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { pair, raw, b64: raw.toString("base64url"), fingerprint: sha256Hex(raw) };
}
/** A plane with a bootstrapped v1 keyset and a trusted time anchor, plus a fake transport. */
function makePlane(nextKeyset) {
  const dir = mkdtempSync(join(tmpdir(), "plane-refresh-"));
  const platform = keypair();
  const host = keypair();
  const hostIdentity = { publicKey: host.raw, privateKey: Buffer.from(host.pair.privateKey.export({ format: "der", type: "pkcs8" })) };
  const fakeTransport = {
    origin: ORIGIN,
    async send(request) {
      if (request.path === "/api/v1/trust/keys") {
        const body = nextKeyset(platform);
        return { status: 200, headers: {}, text: "", json: () => body };
      }
      return { status: 404, headers: {}, text: "", json: () => ({}) };
    },
  };
  const plane = new PlatformPlane({
    hostId: HOST_ID, hostName: "test", hostIdentity, origin: ORIGIN, platformId: PLATFORM, dataDir: dir,
    dshVersion: "test", bridgeVersion: "test", transport: fakeTransport,
    clock: () => ({ bootId: "boot", monotonicMs: 1000, wallClockMs: NOW }),
    now: () => NOW, verify: verifyEd25519,
  });
  plane.trust.load();
  assert.equal(plane.trust.bootstrap(trustBundleFor(PLATFORM, trustLeaf(platform.b64, { notBefore: NOW - 1000 }), { now: NOW }), verifyEd25519).ok, true);
  plane.trust.recordTrustedTime({ bootId: "boot", monotonicMs: 500, wallClockMs: NOW - 500, trustedNow: NOW - 500 }, NOW - 500);
  return { plane, platform };
}

const leafOf = (key, notBefore = NOW - 1000) => trustLeaf(key.b64, { notBefore });

test("refreshKeyset applies a newer root-signed bundle", async () => {
  const successor = keypair();
  const { plane, platform } = makePlane(platform => trustBundleFor(PLATFORM, [leafOf(platform), leafOf(successor, NOW + DAY)], { now: NOW, version: 2 }));
  assert.equal(plane.trust.keyset.version, 1);
  await plane.refreshKeyset();
  assert.equal(plane.trust.keyset.version, 2);
  assert.equal(plane.trust.keyset.keys.length, 2);
  assert.equal(plane.trust.isHalted(), false);
  assert.ok(platform);
});

test("refreshKeyset never downgrades when the origin reports the same version", async () => {
  const { plane } = makePlane(platform => trustBundleFor(PLATFORM, leafOf(platform), { now: NOW, version: 1 }));
  await plane.refreshKeyset();
  assert.equal(plane.trust.keyset.version, 1);
  assert.equal(plane.trust.isHalted(), false);
});

test("refreshKeyset rejects a bundle from a foreign root without halting (retried next round)", async () => {
  const { plane } = makePlane(platform => trustBundleFor(PLATFORM, leafOf(platform), { now: NOW, version: 2, root: otherRoot }));
  await assert.rejects(() => plane.refreshKeyset());
  assert.equal(plane.trust.isHalted(), false);
  assert.equal(plane.trust.keyset.version, 1);
});

test("refreshKeyset halts trust when the root rewrites an existing key", async () => {
  const { plane } = makePlane(platform => {
    const leaf = leafOf(platform);
    return trustBundleFor(PLATFORM, { ...leaf, signUntil: leaf.signUntil + 1, verifyUntil: leaf.verifyUntil + 1 }, { now: NOW, version: 2 });
  });
  await assert.rejects(() => plane.refreshKeyset());
  assert.equal(plane.trust.isHalted(), true);
});

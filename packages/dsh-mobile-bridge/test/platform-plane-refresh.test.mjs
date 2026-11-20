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
import { platformSigningBytes } from "@dsh-mobile/protocol";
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
function signEnvelope(unsigned, privateKey) {
  return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), privateKey).toString("base64url") };
}
function keysetEnvelope(signKey, keys, version) {
  const payload = {
    schemaVersion: 1, issuer: PLATFORM, version, issuedAt: NOW - 1000, expiresAt: NOW + 6 * DAY,
    keys,
  };
  return signEnvelope({ schemaVersion: 1, purpose: "keyset", issuer: PLATFORM,
    audience: { kind: "platform", platformId: PLATFORM }, kid: signKey.fingerprint, payload }, signKey.pair.privateKey);
}
function keyEntry(key) {
  return { kid: key.fingerprint, algorithm: "Ed25519", publicKey: key.b64,
    purposes: ["keyset", "business-lease", "host-policy", "login-revocation", "platform-time"],
    notBefore: NOW - 1000, expiresAt: NOW + 6 * DAY };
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
  assert.equal(plane.trust.bootstrap(keysetEnvelope(platform, [keyEntry(platform)], 1)).ok, true);
  plane.trust.recordTrustedTime({ bootId: "boot", monotonicMs: 500, wallClockMs: NOW - 500, trustedNow: NOW - 500 }, NOW - 500);
  return { plane, platform };
}

test("refreshKeyset applies a monotonic v2 rotation signed by the old key", async () => {
  const { plane, platform } = makePlane(() => ({ latestVersion: 2, keyset: keysetEnvelope(platform, [keyEntry(platform)], 2) }));
  assert.equal(plane.trust.keyset.version, 1);
  await plane.refreshKeyset();
  assert.equal(plane.trust.keyset.version, 2);
  assert.equal(plane.trust.isHalted(), false);
});

test("refreshKeyset never downgrades when the origin reports the same version", async () => {
  const { plane, platform } = makePlane(() => ({ latestVersion: 1, keyset: keysetEnvelope(platform, [keyEntry(platform)], 1) }));
  await plane.refreshKeyset();
  assert.equal(plane.trust.keyset.version, 1);
  assert.equal(plane.trust.isHalted(), false);
});

test("refreshKeyset halts trust fail-closed when a v2 rotation is signed by an unknown key", async () => {
  const rogue = keypair();
  const { plane } = makePlane(() => ({ latestVersion: 2, keyset: keysetEnvelope(rogue, [keyEntry(rogue)], 2) }));
  await assert.rejects(() => plane.refreshKeyset());
  assert.equal(plane.trust.isHalted(), true, "an unverifiable rotation must halt trust (no silent acceptance)");
});

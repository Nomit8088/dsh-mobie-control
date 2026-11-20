// Platform trust store: first-key bootstrap over the configured origin only,
// routine rotation chain, rollback refusal (halt), future-schema-before-write,
// and corrupt-state halt. Uses a locally generated Ed25519 platform key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { platformSigningBytes } from "@dsh-mobile/protocol";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import { PlatformTrustStore, TrustSchemaError, TrustHaltedError } from "../src/platform-trust.ts";

const PLATFORM = "plat_test";
const ORIGIN = "https://gateway.fixture.example.com";

function platformKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const b64 = raw.toString("base64url");
  const kid = sha256Hex(raw);
  return { kid, b64, privateKey };
}

function unsignedKeyset(kid, b64, version, issuedAt, notBefore, expiresAt) {
  return {
    schemaVersion: 1,
    purpose: "keyset",
    issuer: PLATFORM,
    audience: { kind: "platform", platformId: PLATFORM },
    kid,
    payload: {
      schemaVersion: 1,
      issuer: PLATFORM,
      version,
      issuedAt,
      expiresAt,
      keys: [
        { kid, algorithm: "Ed25519", publicKey: b64, purposes: ["keyset", "business-lease", "host-policy", "login-revocation", "platform-time"], notBefore, expiresAt },
      ],
    },
  };
}

function signEnvelope(unsigned, privateKey) {
  const bytes = platformSigningBytes(unsigned);
  const signature = nodeSign(null, bytes, privateKey).toString("base64url");
  return { ...unsigned, signature };
}

function tmpFile() {
  const dir = mkdtempSync(join(tmpdir(), "trust-"));
  return join(dir, "trust.json");
}

test("bootstrap TOFU of a keyset from the configured origin", () => {
  const now = Date.now();
  const key = platformKey();
  const envelope = signEnvelope(unsignedKeyset(key.kid, key.b64, 1, now, now - 1000, now + 6 * 24 * 3600 * 1000), key.privateKey);
  const store = new PlatformTrustStore({ filePath: tmpFile(), origin: ORIGIN, platformId: PLATFORM });
  store.load();
  const result = store.bootstrap(envelope);
  assert.equal(result.ok, true);
  assert.equal(store.keyset.version, 1);
  assert.equal(store.isHalted(), false);
});

test("bootstrap rejects an origin that is a legacy Serve origin", () => {
  assert.throws(
    () => new PlatformTrustStore({ filePath: tmpFile(), origin: "https://legacy.tailnet.ts.net", platformId: PLATFORM }),
    TrustSchemaError,
  );
});

test("routine rotation advances the version when signed by the old key", () => {
  const now = Date.now();
  const key = platformKey();
  const store = new PlatformTrustStore({ filePath: tmpFile(), origin: ORIGIN, platformId: PLATFORM });
  store.load();
  store.bootstrap(signEnvelope(unsignedKeyset(key.kid, key.b64, 1, now, now - 1000, now + 6 * 24 * 3600 * 1000), key.privateKey));
  const next = signEnvelope(unsignedKeyset(key.kid, key.b64, 2, now + 1000, now - 1000, now + 6 * 24 * 3600 * 1000), key.privateKey);
  const rotated = store.updateKeyset(next, { time: { now: now + 1000, lastTrustedNow: now, trusted: true }, verify: verifyEd25519 });
  assert.equal(rotated.ok, true, JSON.stringify(rotated));
  assert.equal(store.keyset.version, 2);
});

test("a rollback to a lower keyset version halts trust (no silent downgrade)", () => {
  const now = Date.now();
  const key = platformKey();
  const store = new PlatformTrustStore({ filePath: tmpFile(), origin: ORIGIN, platformId: PLATFORM });
  store.load();
  store.bootstrap(signEnvelope(unsignedKeyset(key.kid, key.b64, 3, now, now - 1000, now + 6 * 24 * 3600 * 1000), key.privateKey));
  const downgrade = signEnvelope(unsignedKeyset(key.kid, key.b64, 2, now, now - 1000, now + 6 * 24 * 3600 * 1000), key.privateKey);
  const result = store.updateKeyset(downgrade, { time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519 });
  assert.equal(result.ok, false);
  assert.equal(store.isHalted(), true);
  assert.throws(() => store.bootstrap(signEnvelope(unsignedKeyset(key.kid, key.b64, 4, now, now - 1000, now + 6 * 24 * 3600 * 1000), key.privateKey)), TrustHaltedError);
});

test("future trust schema is rejected before any write", () => {
  const filePath = tmpFile();
  writeFileSync(filePath, JSON.stringify({ schemaVersion: 99, origin: ORIGIN, platformId: PLATFORM, trust: null, timeAnchor: null, lastTrustedNow: 0, halted: null }), "utf8");
  const store = new PlatformTrustStore({ filePath, origin: ORIGIN, platformId: PLATFORM });
  assert.throws(() => store.load(), TrustSchemaError);
  assert.ok(existsSync(filePath));
});

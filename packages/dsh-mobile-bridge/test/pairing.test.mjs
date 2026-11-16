import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BridgeStore, newStoreData } from "../src/store.ts";
import { AccountAuthority } from "../src/account-authority.ts";
import { PairingManager, formatPairCode } from "../src/pairing.ts";
import {
  b64urlEncode,
  deriveDeviceId,
  generateEd25519Identity,
  pairClaimContext,
  signText,
} from "../../mobile-protocol/src/index.ts";

const HOST_ID = "h_paitest";
const ROOT = join(process.cwd(), ".tmp", "unit-pairing", String(process.pid));

function freshManager(options = {}) {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
  const store = new BridgeStore({ dataDir: ROOT });
  const identityPromise = (async () => {
    const hostIdentity = await generateEd25519Identity();
    await store.initialize(
      newStoreData({
        host: {
          hostId: HOST_ID,
          hostName: "pairing-test",
          publicKey: b64urlEncode(hostIdentity.publicKey),
          privateKey: b64urlEncode(hostIdentity.privateKey),
          createdAt: Date.now(),
        },
        tls: { certPem: "unused", keyPem: "unused", spkiFingerprint: "fp-test", createdAt: Date.now(), hostName: "pairing-test" },
      }),
    );
    await new AccountAuthority(store, () => 1_700_000_000_000).initialize({
      hostId: HOST_ID, displayName: "配对测试", confirm: true,
    });
    const manager = new PairingManager(store, {
      hostId: HOST_ID,
      hostName: "pairing-test",
      hostIdentity,
      tlsFp: "fp-test",
      dshVersion: "0.2.1-rc.2",
      platform: "win32",
      bridgeVersion: "0.1.0",
      pairTtlMs: options.pairTtlMs,
      now: options.now,
    });
    return { store, manager };
  })();
  return identityPromise;
}

async function deviceClaim(manager, code, device) {
  const deviceId = await deriveDeviceId(device.publicKey);
  const display = formatPairCode(code.normalizedCode);
  const sig = await signText(device.privateKey, pairClaimContext(display, HOST_ID, deviceId));
  return manager.claim(
    {
      code: display,
      device: { deviceId, pubKey: b64urlEncode(device.publicKey), platform: "test" },
      claimProof: { alg: "Ed25519", sig },
    },
    "127.0.0.1",
  );
}

test("8 concurrent claims from the same device create one binding and return one certificate", async () => {
  const { store, manager } = await freshManager();
  const device = await generateEd25519Identity();
  const deviceId = await deriveDeviceId(device.publicKey);
  const code = await manager.issue();
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => deviceClaim(manager, code, device)));
  const fulfilled = results.filter((entry) => entry.status === "fulfilled").map((entry) => entry.value);
  assert.equal(fulfilled.length, 8, "all same-device concurrent claims should succeed idempotently");
  const bindingIds = new Set(fulfilled.map((value) => value.binding.bindingId));
  assert.equal(bindingIds.size, 1, "every claim must return the same bindingId");
  const certificates = new Set(fulfilled.map((value) => value.certificate.sig.sig));
  assert.equal(certificates.size, 1, "every claim must return the same certificate");
  const bindings = Object.values(store.current.bindings).filter((binding) => binding.deviceId === deviceId);
  assert.equal(bindings.length, 1, "store must contain exactly one binding for the device");
  const pairings = Object.values(store.current.pairings).filter((record) => record.state === "claimed");
  assert.equal(pairings.length, 1, "one pairing record must be claimed");
});

test("concurrent claims from two different devices: exactly one wins", async () => {
  const { store, manager } = await freshManager();
  const [deviceA, deviceB] = await Promise.all([generateEd25519Identity(), generateEd25519Identity()]);
  const code = await manager.issue();
  const results = await Promise.allSettled([deviceClaim(manager, code, deviceA), deviceClaim(manager, code, deviceB)]);
  const fulfilled = results.filter((entry) => entry.status === "fulfilled");
  const rejected = results.filter((entry) => entry.status === "rejected");
  assert.equal(fulfilled.length, 1, "only one device may claim a one-time code");
  assert.equal(rejected.length, 1, "the losing device must be rejected");
  const loserError = rejected[0].reason;
  assert.ok(
    loserError && (loserError.code === "auth/pairing-code-used" || loserError.code === "auth/pairing-code-invalid"),
    "loser must get auth/pairing-code-used or -invalid, got " + JSON.stringify(loserError && loserError.code),
  );
  assert.equal(Object.keys(store.current.bindings).length, 1, "store must contain exactly one binding");
});

test("sequential same-device retry is idempotent (duplicate certificate)", async () => {
  const { manager } = await freshManager();
  const device = await generateEd25519Identity();
  const code = await manager.issue();
  const first = await deviceClaim(manager, code, device);
  const second = await deviceClaim(manager, code, device);
  assert.equal(first.binding.bindingId, second.binding.bindingId);
  assert.equal(first.certificate.sig.sig, second.certificate.sig.sig);
  assert.equal(second.duplicate, true);
});

test("20 rounds of 2-device races never leak a second binding", async () => {
  for (let round = 0; round < 20; round += 1) {
    const { store, manager } = await freshManager();
    const [deviceA, deviceB] = await Promise.all([generateEd25519Identity(), generateEd25519Identity()]);
    const code = await manager.issue();
    await Promise.allSettled([deviceClaim(manager, code, deviceA), deviceClaim(manager, code, deviceB)]);
    const bindings = Object.values(store.current.bindings);
    assert.equal(bindings.length, 1, "round " + round + ": exactly one binding expected, got " + bindings.length);
  }
});


test("expired pair code is rejected after the ttl", async () => {
  let fakeNow = Date.now();
  const { manager } = await freshManager({ pairTtlMs: 1000, now: () => fakeNow });
  const device = await generateEd25519Identity();
  const code = await manager.issue();
  fakeNow += 2000;
  const display = formatPairCode(code.normalizedCode);
  const deviceId = await deriveDeviceId(device.publicKey);
  const sig = await signText(device.privateKey, pairClaimContext(display, HOST_ID, deviceId));
  await assert.rejects(
    () => manager.claim({ code: display, device: { deviceId, pubKey: b64urlEncode(device.publicKey) }, claimProof: { alg: "Ed25519", sig } }, "127.0.0.1"),
    (error) => error.code === "auth/pairing-code-invalid",
  );
});

test("pairing failure rate limit rejects the sixth attempt from one IP", async () => {
  const { manager } = await freshManager();
  const bad = {
    code: "AAAA-AAAA",
    device: { deviceId: "d_" + "0".repeat(32), pubKey: b64urlEncode(new Uint8Array(32)) },
    claimProof: { alg: "Ed25519", sig: b64urlEncode(new Uint8Array(64)) },
  };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(() => manager.claim(bad, "10.0.0.9"), (error) => error.code === "auth/pairing-code-invalid");
  }
  await assert.rejects(() => manager.claim(bad, "10.0.0.9"), (error) => error.code === "auth/pairing-rate-limited");
});

test("a successful claim clears the source IP failure bucket", async () => {
  const { manager } = await freshManager();
  const bad = {
    code: "AAAA-AAAA",
    device: { deviceId: "d_" + "0".repeat(32), pubKey: b64urlEncode(new Uint8Array(32)) },
    claimProof: { alg: "Ed25519", sig: b64urlEncode(new Uint8Array(64)) },
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await assert.rejects(() => manager.claim(bad, "10.0.0.10"), (error) => error.code === "auth/pairing-code-invalid");
  }
  const device = await generateEd25519Identity();
  const code = await manager.issue();
  await deviceClaim(manager, code, device);
  await assert.rejects(() => manager.claim(bad, "10.0.0.10"), (error) => error.code === "auth/pairing-code-invalid");
});

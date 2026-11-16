import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeStore, newStoreData, STORE_VERSION } from "../src/store.ts";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "bridge-store-v2-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new BridgeStore({ dataDir: root });
  const data = newStoreData({
    host: { hostId: "host", hostName: "Desk", publicKey: "public", privateKey: "private", createdAt: 1 },
    tls: { certPem: "cert", keyPem: "key", spkiFingerprint: "pin", createdAt: 1, hostName: "Desk" },
  });
  return { store, data, root };
}

function legacyData(data) {
  return {
    ...data, version: 1, hostBootCount: 12, manualOrders: { workspace: ["s2", "s1"] },
    devices: { oldDevice: { deviceId: "oldDevice", publicKey: "old-key" } },
    bindings: { oldBinding: { bindingId: "oldBinding", deviceId: "oldDevice", authMode: "gateway-managed" } },
    pairings: { oldCode: { state: "claimed", certificate: { v: "mobile/v1", sig: "old" } } },
    deviceGrants: { oldGrant: { bindingId: "oldBinding", scope: "fs.write:/" } },
    gateway: { workerCredential: "retired", sync: ["oldBinding"] },
  };
}

test("v1 authorization is erased durably while host identity, TLS and manual ordering survive", async (t) => {
  const { store, data } = await fixture(t);
  const legacy = legacyData(data);
  await writeFile(store.filePath, JSON.stringify(legacy));
  const current = await store.load();
  assert.equal(current.version, STORE_VERSION);
  assert.equal(current.version, 2);
  for (const key of ["devices", "bindings", "pairings", "deviceGrants"]) assert.deepEqual(current[key], {}, key);
  assert.deepEqual(current.host, legacy.host);
  assert.deepEqual(current.tls, legacy.tls);
  assert.deepEqual(current.manualOrders, legacy.manualOrders);
  assert.equal(current.hostBootCount, 12);
  assert.equal("gateway" in current, false);
  assert.deepEqual(JSON.parse(await readFile(store.filePath, "utf8")), current);
  await store.mutate((state) => { state.devices.newDevice = { deviceId: "newDevice", publicKey: "new-key", createdAt: 2 }; });
  const reloaded = new BridgeStore({ dataDir: store.dataDir });
  assert.deepEqual((await reloaded.load()).devices, store.current.devices, "current v2 data is not reset again");
});

test("a failed generation reset never publishes state and retry retains the original host", async (t) => {
  const { store, data } = await fixture(t);
  const legacy = legacyData(data);
  const text = JSON.stringify(legacy);
  await writeFile(store.filePath, text);
  const failure = Object.assign(new Error("fixture write unavailable"), { code: "ENOENT" });
  const write = t.mock.method(store, "writeData", async () => { throw failure; });
  await assert.rejects(store.load(), (error) => error === failure);
  assert.throws(() => store.current, /not loaded/);
  assert.equal(await readFile(store.filePath, "utf8"), text);
  write.mock.restore();
  assert.deepEqual((await store.load()).host, legacy.host);
});

test("unsupported generations fail without changing or publishing the store", async (t) => {
  const { store, data } = await fixture(t);
  const text = JSON.stringify({ ...data, version: 99 });
  await writeFile(store.filePath, text);
  await assert.rejects(store.load(), /unsupported bridge store version 99/);
  assert.throws(() => store.current, /not loaded/);
  assert.equal(await readFile(store.filePath, "utf8"), text);
});

test("failed mutations do not leak uncommitted authorization and later writes still serialize", async (t) => {
  const { store, data } = await fixture(t);
  await store.initialize(data);
  const failure = new Error("fixture disk failure");
  const write = t.mock.method(store, "writeData", async () => { throw failure; });
  await assert.rejects(store.mutate((state) => {
    state.devices.uncommitted = { deviceId: "uncommitted", publicKey: "bad", createdAt: 3 };
    state.hostBootCount = 999;
  }), (error) => error === failure);
  assert.deepEqual(store.current.devices, {});
  assert.equal(store.current.hostBootCount, 0);
  assert.deepEqual(JSON.parse(await readFile(store.filePath, "utf8")), data);
  write.mock.restore();
  await Promise.all(Array.from({ length: 8 }, () => store.mutate((state) => { state.hostBootCount++; })));
  assert.equal(store.current.hostBootCount, 8);
  assert.equal(JSON.parse(await readFile(store.filePath, "utf8")).hostBootCount, 8);
});

import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { migrateToTailnet, TAILNET_MIGRATION_KEY } from "../src/storage/tailnet-migration.ts";
import { UPDATE_SOURCE_KEY } from "../src/update/source.ts";

const source = new URL("../src/storage/secure-store.ts", import.meta.url).href;
const stub = "tailnet-secure-migration:expo";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === source && specifier === "expo-secure-store") return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stub) return { format: "module", shortCircuit: true, source: `
      export const getItemAsync = key => globalThis.__migrationSecure.get(key);
      export const setItemAsync = (key, value) => globalThis.__migrationSecure.set(key, value);
      export const deleteItemAsync = key => globalThis.__migrationSecure.delete(key);
    ` };
    return next(url, context);
  },
});
let createSecureStore, physicalKey;
try { ({ createSecureStore, physicalKey } = await import(source)); } finally { hooks.deregister(); }

function fixture() {
  const values = new Map();
  const adapter = {
    async get(key) { return values.get(key) ?? null; },
    async set(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
  };
  globalThis.__migrationSecure = adapter;
  const settings = createSecureStore("settings/", { strict: true });
  const legacyHosts = createSecureStore("hosts/", { strict: true });
  const control = createSecureStore("control/", { strict: true });
  const legacyDrafts = createSecureStore("drafts/", { strict: true });
  let clears = 0;
  const run = () => migrateToTailnet({ settings, legacyHosts, control, legacyPartitions: [legacyDrafts], revokeTask: async () => {}, clearCache: async () => { clears++; } });
  return { values, adapter, settings, legacyHosts, control, legacyDrafts, run, clears: () => clears };
}

for (const failOnRead of [2, 3]) {
  test(`real SecureStore: legacy index read ${failOnRead} failure blocks marker and retries on restart`, async () => {
    const f = fixture();
    await f.legacyHosts.set("h/old", JSON.stringify({ hostId: "old", gatewayUrl: "wss://updates.example:8443", gatewayPin: "A".repeat(43) }));
    await f.legacyHosts.set("current", "old");
    await f.legacyDrafts.set("old/chat", "private draft");
    await f.settings.set("client/old/token", "old credential");
    await f.settings.set("assistant/local", "keep local");
    const read = f.adapter.get;
    let indexReads = 0;
    f.adapter.get = async key => {
      if (key === physicalKey("hosts/__dsh_kv_index") && ++indexReads === failOnRead) throw new Error("temporary keystore index error");
      return read(key);
    };
    await assert.rejects(f.run(), /temporary keystore index error/);
    assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), null);
    assert.ok(await f.legacyHosts.get("h/old"));
    assert.equal(await f.legacyHosts.get("current"), "old");
    assert.equal(f.clears(), 0);
    // A new startup uses the same encrypted storage, after the transient I/O recovers.
    f.adapter.get = read;
    await f.run();
    assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), "complete");
    assert.deepEqual(await f.legacyHosts.keys(), []);
    assert.deepEqual(await f.legacyDrafts.keys(), []);
    assert.equal(f.values.has(physicalKey("hosts/h/old")), false);
    assert.equal(f.values.has(physicalKey("hosts/current")), false);
    assert.equal(await f.settings.get("client/old/token"), null);
    assert.equal(await f.settings.get("assistant/local"), "keep local");
    assert.deepEqual(JSON.parse(await f.settings.get(UPDATE_SOURCE_KEY)), { origin: "https://updates.example:8443", spki: "A".repeat(43) });
    assert.equal(f.clears(), 1);
  });
}

test("real SecureStore: corrupt migration index blocks completion without changing tolerant UI reads", async () => {
  for (const raw of ["{broken", "{}", '["h/old",2]']) {
    const f = fixture();
    f.values.set(physicalKey("hosts/__dsh_kv_index"), raw);
    await assert.rejects(f.run());
    assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), null);
    const tolerant = createSecureStore("hosts/");
    assert.deepEqual(await tolerant.keys(), raw === '["h/old",2]' ? ["h/old"] : []);
  }
});

test("real SecureStore: missing committed chunk cannot masquerade as an absent legacy binding", async () => {
  const f = fixture();
  await f.legacyHosts.set("h/old", "x".repeat(2000));
  const base = physicalKey("hosts/h/old");
  const manifest = JSON.parse(f.values.get(base));
  f.values.delete(base + "_g" + manifest.__dsh_gen + "_c0");
  await assert.rejects(f.run(), /committed chunk is missing/);
  assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), null);
  assert.equal(f.values.has(base), true);
});

import test from "node:test";
import assert from "node:assert/strict";
import { migrateToTailnet, TAILNET_MIGRATION_KEY } from "../src/storage/tailnet-migration.ts";
import { readUpdateSource } from "../src/update/source.ts";
import { assertBusinessRoute } from "../src/native/business-route.ts";

function storage(entries = {}) {
  const data = new Map(Object.entries(entries));
  return { data, async get(k) { return data.get(k) ?? null; }, async set(k,v) { data.set(k,v); }, async delete(k) { data.delete(k); }, async keys(prefix = "") { return [...data.keys()].filter(k => k.startsWith(prefix)); } };
}
function fixture(overrides = {}) {
  const host = { hostId: "h1", gatewayUrl: "wss://updates.example:8443", gatewayPin: "A".repeat(43), bindingId: "old", deviceSession: "must-delete" };
  const snapshot = { schemaVersion: 2, revision: 1, settings: {}, sources: [{ sourceId: "local:assistant", kind: "local" }, { sourceId: "host:h1:old", kind: "host" }], resources: [{ resourceId: "project" }], grants: [{ sourceId: "local:assistant" }, { sourceId: "host:h1:old" }], tasks: [{ taskId: "local", sourceId: "local:assistant" }, { taskId: "remote", sourceId: "host:h1:old" }], requests: [{ taskId: "remote", sourceId: "host:h1:old" }], continuations: [{ taskId: "remote", sourceId: "host:h1:old" }], operations: [{ taskId: "remote", phase: "dispatched", effect: "unknown" }, { taskId: "local", phase: "completed" }], audit: [{ sourceId: "host:h1:old" }], lease: { taskId: "remote", fence: 2 }, fence: 2 };
  const options = { settings: storage({ "client/h1/lastSeenAt": "1", "gateway/session/h1": "credential", "dsh-mobile.create-preset.h1": "old-preset", "assistant/conversation": "keep", "models/preferences": "keep" }), legacyHosts: storage({ current: "h1", index: '["h1"]', "h/h1": JSON.stringify(host) }), legacyPartitions: [storage({ draft: "delete" }), storage({ position: "delete" })], control: storage({ "dsh-mobile/control/v2/snapshot": JSON.stringify(snapshot) }), revoked: [], cacheCleared: 0, async revokeTask(id) { this.revoked.push(id); }, async clearCache() { this.cacheCleared++; }, ...overrides };
  return options;
}

test("upgrade erases old pairings, scopes and host authority while preserving local work and public update source", async () => {
  const f = fixture(); await migrateToTailnet(f);
  assert.deepEqual(await f.legacyHosts.keys(), []);
  assert.deepEqual(await f.legacyPartitions[0].keys(), []);
  assert.deepEqual(await f.legacyPartitions[1].keys(), []);
  assert.equal(await f.settings.get("gateway/session/h1"), null);
  assert.equal(await f.settings.get("client/h1/lastSeenAt"), null);
  assert.equal(await f.settings.get("dsh-mobile.create-preset.h1"), null);
  assert.equal(await f.settings.get("assistant/conversation"), "keep");
  assert.equal(await f.settings.get("models/preferences"), "keep");
  assert.deepEqual(await readUpdateSource(f.settings), { origin: "https://updates.example:8443", spki: "A".repeat(43) });
  const state = JSON.parse(await f.control.get("dsh-mobile/control/v2/snapshot"));
  assert.deepEqual(state.sources.map(s => s.sourceId), ["local:assistant"]);
  assert.deepEqual(state.tasks.map(t => t.taskId), ["local"]);
  assert.deepEqual(state.operations, [{ taskId: "local", phase: "completed" }]);
  assert.deepEqual(state.resources, [{ resourceId: "project" }]);
  assert.equal(state.lease, undefined); assert.equal(state.fence, 3);
  assert.deepEqual(f.revoked, ["remote"]); assert.equal(f.cacheCleared, 1);
  assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), "complete");
  await migrateToTailnet(f); assert.equal(f.cacheCleared, 1);
});

test("ambiguous update sources are not guessed and a failed purge must retry before startup", async () => {
  const f = fixture(); await f.legacyHosts.delete("current");
  await f.legacyHosts.set("h/h2", JSON.stringify({ hostId: "h2", gatewayUrl: "wss://other.example", gatewayPin: "B".repeat(43) }));
  f.clearCache = async () => { throw Error("disk unavailable"); };
  await assert.rejects(migrateToTailnet(f), /disk unavailable/);
  assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), null);
  assert.equal(await readUpdateSource(f.settings), null);
  f.clearCache = async () => {};
  await migrateToTailnet(f); assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), "complete");
});

test("failed native revocation cannot grant a new pairing or mark migration complete", async () => {
  const f = fixture({ revokeTask: async () => { throw Error("revoke failed"); } });
  await assert.rejects(migrateToTailnet(f), /revoke failed/);
  assert.equal(await f.settings.get(TAILNET_MIGRATION_KEY), null);
  assert.equal(JSON.parse(await f.control.get("dsh-mobile/control/v2/snapshot")).sources.length, 2);
});

test("Android business guard only admits tailnet v2 claim and socket routes", () => {
  assertBusinessRoute("wss://100.64.0.8/mobile/v2", "socket");
  assertBusinessRoute("https://host.tail.ts.net/mobile/v2/pair/claim", "request");
  for (const value of ["wss://192.168.0.8/mobile/v2", "wss://example.com/mobile/v2", "wss://100.64.0.8/mobile/v1", "wss://100.64.0.8/v1/connect", "wss://user@100.64.0.8/mobile/v2", "wss://100.64.0.8/mobile/v2?x=1"]) assert.throws(() => assertBusinessRoute(value, "socket"));
});

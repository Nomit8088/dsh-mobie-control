import test from "node:test";
import assert from "node:assert/strict";
import { DeviceAuthorization, authorizeDeviceKernel, deviceScopeCovers } from "../src/device/authorization.ts";
import { createNativeDeviceKernel } from "../src/device/native-kernel.ts";

const ROOT = "/data/app/files";
const IDS = ["fs.list", "fs.read", "media.search", "calendar.read"];

function memoryStore() {
  const data = new Map();
  return { data, get: async (key) => data.get(key) ?? null, set: async (key, value) => { data.set(key, value); }, delete: async (key) => { data.delete(key); } };
}

function harness() {
  const store = memoryStore();
  const calls = [];
  const native = {
    devicePermissionStates: async () => IDS.map((id) => ({ id, v: 1, state: "granted", ...(id.startsWith("fs.") ? { granted: [ROOT] } : {}) })),
    deviceFsList: async () => { calls.push("fs.list"); return [{ name: "a.txt", kind: "file", bytes: 1 }]; },
    deviceFsRead: async () => { calls.push("fs.read"); return { data: "YQ==", bytes: 1, eof: true }; },
    deviceMediaRecent: async () => { calls.push("media.search"); return [{ id: 1 }]; },
    deviceCalendarUpcoming: async () => { calls.push("calendar.read"); return [{ title: "meeting" }]; },
  };
  const authorization = new DeviceAuthorization(store);
  const platform = createNativeDeviceKernel(native);
  const kernel = authorizeDeviceKernel(platform, authorization);
  return { authorization, kernel, platform, calls, store };
}

test("scope matching keeps tool namespaces and complete SAF URI targets independent", () => {
  assert.equal(deviceScopeCovers("fs.list:*", "fs.list:/data/app/files"), true);
  assert.equal(deviceScopeCovers("fs.list:/data/app/files", "fs.list:/data/app/files"), true);
  assert.equal(deviceScopeCovers("fs.list:/data/app/files", "fs.list:/data/app/files/sub"), true);
  assert.equal(deviceScopeCovers("fs.list:/data/app/files", "fs.list:/data/app/files2"), false);
  assert.equal(deviceScopeCovers("fs.read:*", "fs.list:/data/app/files"), false);
  assert.equal(deviceScopeCovers("media.search:*", "calendar.read:*"), false);
  // SAF URIs contain colons; only the tool namespace is split off.
  assert.equal(deviceScopeCovers("fs.read:content://docs/document/one", "fs.read:content://docs/document/one"), true);
  assert.equal(deviceScopeCovers("fs.read:content://docs/document", "fs.read:content://docs/document/one"), true);
  assert.equal(deviceScopeCovers("bad", "fs.read:x"), false);
});

test("platform permission alone is not consent: every tool stays denied until the phone grants it", async () => {
  const h = harness();
  const initial = await h.authorization.states(await h.platform.toolStates());
  assert.ok(initial.every((row) => row.state === "denied" && row.platformState === "granted" && row.localGranted === false));
  await h.authorization.grant("media.search", "media.search:*");
  const rows = await h.authorization.states(await h.platform.toolStates());
  assert.deepEqual(rows.filter((row) => row.localGranted).map((row) => row.id), ["media.search"]);
  assert.equal(rows.find((row) => row.id === "media.search").state, "granted");
  assert.equal(rows.find((row) => row.id === "calendar.read").state, "denied");
});

test("execution is blocked without consent and reaches the native kernel only after a grant", async () => {
  const h = harness();
  await assert.rejects(h.kernel.mediaRecent(5, 1), (error) => error.code === "device/scope-not-granted");
  assert.deepEqual(h.calls, []);
  await h.authorization.grant("media.search", "media.search:*");
  assert.deepEqual(await h.kernel.mediaRecent(5, 1), [{ id: 1 }]);
  assert.deepEqual(h.calls, ["media.search"]);
  await h.authorization.revoke("media.search");
  await assert.rejects(h.kernel.mediaRecent(5, 1), (error) => error.code === "device/scope-not-granted");
});

test("fs schemas are filtered per root and read-only grants do not imply list elsewhere", async () => {
  const h = harness();
  await h.authorization.grant("fs.list", "fs.list:" + ROOT);
  const rows = await h.authorization.states(await h.platform.toolStates());
  const list = rows.find((row) => row.id === "fs.list");
  assert.deepEqual(list.granted, [ROOT]);
  assert.equal(list.localGranted, true);
  assert.deepEqual(await h.kernel.fsList(ROOT, 10), [{ name: "a.txt", kind: "file", bytes: 1 }]);
  await assert.rejects(h.kernel.fsRead({ offset: 0, maxBytes: 10, path: ROOT + "/a.txt" }), (error) => error.code === "device/scope-not-granted");
  await assert.rejects(h.kernel.fsList("/data/other", 10), (error) => error.code === "device/scope-not-granted");
});

test("concurrent independent grants preserve every scope and revoking one keeps the others", async () => {
  const h = harness();
  await Promise.all([h.authorization.grant("fs.list", "fs.list:" + ROOT), h.authorization.grant("media.search", "media.search:*")]);
  let rows = await h.authorization.states(await h.platform.toolStates());
  assert.deepEqual(rows.filter((row) => row.localGranted).map((row) => row.id).sort(), ["fs.list", "media.search"]);
  await h.authorization.revoke("media.search");
  rows = await h.authorization.states(await h.platform.toolStates());
  assert.deepEqual(rows.filter((row) => row.localGranted).map((row) => row.id), ["fs.list"]);
});

test("grants persist across recreation and revoke without ids clears every local switch", async () => {
  const first = harness();
  await first.authorization.grant("calendar.read", "calendar.read:*");
  const second = new DeviceAuthorization(first.store);
  const rows = await second.states(await first.kernel.toolStates());
  assert.equal(rows.find((row) => row.id === "calendar.read").localGranted, true);
  await second.revoke();
  const cleared = await second.states(await first.kernel.toolStates());
  assert.ok(cleared.every((row) => row.localGranted === false));
});

test("a grant whose scope disagrees with its tool is rejected", async () => {
  const h = harness();
  await assert.rejects(h.authorization.grant("fs.read", "fs.list:" + ROOT), /授权范围不匹配/);
});

test("malformed stored grants fail closed instead of granting everything", async () => {
  const h = harness();
  await h.store.set("device-tool-grants/v1", '{"fs.read":"all"}');
  const rows = await h.authorization.states(await h.platform.toolStates());
  assert.ok(rows.every((row) => row.localGranted === false));
  await assert.rejects(h.kernel.fsRead({ offset: 0, maxBytes: 10, path: ROOT + "/a.txt" }), (error) => error.code === "device/scope-not-granted");
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DeviceAuthorization, authorizeDeviceKernel, createDeviceToolsApi, deviceScopeCovers } from "../src/device/authorization.ts";
import { DeviceExecutor } from "../src/device/executor.ts";
import { createNativeDeviceKernel } from "../src/device/native-kernel.ts";
import { FilePolicyEngine, createFilePolicyStore } from "../src/device/file-policy.ts";
import { DeviceToolChannel, scopeCovers } from "../../../packages/dsh-mobile-bridge/src/device-tools.ts";

const IDS = ["fs.list", "fs.read", "media.search", "calendar.read"];
const ROOT = "/data/app/files";
function memoryStore() {
  const data = new Map();
  return { get: async (key) => data.get(key) ?? null, set: async (key, value) => { data.set(key, value); }, delete: async (key) => { data.delete(key); } };
}

function harness() {
  const store = memoryStore();
  const authorization = new DeviceAuthorization(store);
  const policy = new FilePolicyEngine(createFilePolicyStore(store));
  const platformStates = Object.fromEntries(IDS.map((id) => [id, "granted"]));
  const calls = [];
  const native = {
    devicePermissionStates: async () => IDS.map((id) => ({ id, v: 1, state: platformStates[id], ...(id.startsWith("fs.") ? { granted: [ROOT] } : {}) })),
    ensureDevicePermission: async () => true,
    deviceFsList: async () => { calls.push("fs.list"); return [{ name: "a.txt", kind: "file", bytes: 1 }]; },
    deviceFsRead: async () => { calls.push("fs.read"); return { data: "YQ==", bytes: 1, eof: true }; },
    deviceMediaRecent: async () => { calls.push("media.search"); return [{ id: 1 }]; },
    deviceCalendarUpcoming: async () => { calls.push("calendar.read"); return [{ title: "meeting" }]; },
  };
  const platform = createNativeDeviceKernel(native);
  const kernel = authorizeDeviceKernel(platform, authorization);
  const definitions = new Map();
  const data = { bindings: { b1: { bindingId: "b1", deviceId: "d1", authEpoch: 1 } }, deviceGrants: {} };
  const channel = new DeviceToolChannel({
    tools: { register: (definition) => { definitions.set(definition.name, definition); return () => {}; } },
    store: { current: data, mutate: async (fn) => fn(data) },
    authorize: () => ({ ok: true }),
  });
  const executor = new DeviceExecutor(kernel, { sendDeviceResult: (frame) => channel.onResult(frame, "c1") }, undefined, undefined, policy);
  const connection = { id: "c1", deviceId: "d1", bindingId: "b1", authEpoch: 1,
    send(frame) {
      void executor.handle(frame.args, (reply) => channel.onClientRes({ type: "res", id: frame.id, ok: reply.ok, ...(reply.ok ? { value: {} } : { error: { code: reply.code } }) }, "c1"));
      return true;
    },
  };
  const client = {
    phase: { kind: "ready" }, capabilities: ["device"],
    deviceCapabilities: ({ tools }) => channel.setCapabilities(connection, tools),
    deviceGrant: (args) => channel.grant(connection, args),
    deviceRevoke: (args) => channel.revoke(connection, args),
  };
  const api = createDeviceToolsApi({
    client, platform, kernel, authorization, ensurePermission: native.ensureDevicePermission,
    onGrant: async (id) => {
      if (id.startsWith("fs.")) await policy.addGrant({ displayName: "app", absPath: ROOT, mode: "ro", source: "appdir", expiresAt: null });
    },
  });
  const args = { "fs.list": { root: ROOT }, "fs.read": { path: ROOT + "/a.txt" }, "media.search": {}, "calendar.read": {} };
  const names = { "fs.list": "device_fs_list", "fs.read": "device_fs_read", "media.search": "device_media_recent", "calendar.read": "device_calendar_upcoming" };
  const execute = (id) => definitions.get(names[id]).execute({ ...args[id], deviceId: "d1" }, { signal: new AbortController().signal });
  return { api, authorization, kernel, platformStates, calls, client, channel, execute, data, store };
}

test("each switch grants/revokes only its own tool across settings, bridge dispatch and native execution", async (t) => {
  for (const selected of IDS) {
    await t.test(selected, async () => {
      const h = harness();
      try {
        const initial = await h.api.states();
        assert.ok(initial.every((row) => row.state === "denied" && row.platformState === "granted" && row.bridgeState === "denied"));
        await h.api.grant(selected, selected + ":*");
        await h.api.refresh();
        const rows = await h.api.states();
        assert.deepEqual(rows.filter((row) => row.localGranted).map((row) => row.id), [selected]);
        assert.deepEqual(rows.filter((row) => row.bridgeState === "granted").map((row) => row.id), [selected]);
        assert.equal((await h.execute(selected)).ok, true);
        for (const other of IDS.filter((id) => id !== selected)) {
          await assert.rejects(h.execute(other), (error) => error.code === "device/unavailable" || error.code === "device/scope-not-granted");
        }
        assert.deepEqual(h.calls, [selected]);
        await h.api.revoke(selected);
        assert.ok((await h.api.states()).every((row) => row.state === "denied" && row.bridgeState === "denied"));
        assert.equal(Object.keys(h.data.deviceGrants).length, 0);
      } finally { h.channel.dispose(); }
    });
  }
});

test("revoking list preserves read and vice versa, while phone independently blocks stale bridge calls", async () => {
  const h = harness();
  try {
    await h.api.grant("fs.list", "fs.list:*");
    await h.api.grant("fs.read", "fs.read:*");
    await h.api.revoke("fs.list");
    await h.api.refresh();
    assert.equal((await h.execute("fs.read")).ok, true);
    await assert.rejects(h.kernel.fsList(ROOT, 20), (error) => error.code === "device/scope-not-granted");
    h.client.phase = { kind: "offline" };
    await h.api.revoke("fs.read");
    await assert.rejects(h.kernel.fsRead(ROOT + "/a.txt", 0, 10), (error) => error.code === "device/scope-not-granted");
    assert.ok((await h.api.states()).every((row) => !row.localGranted && row.bridgeState === "offline"));
  } finally { h.channel.dispose(); }
});

test("local offline grants persist across recreation and local media execution obeys revocation", async () => {
  const h = harness();
  try {
    h.client.phase = { kind: "offline" };
    await h.api.grant("media.search", "media.search:*");
    assert.equal(Object.keys(h.data.deviceGrants).length, 0);
    const restarted = new DeviceAuthorization(h.store);
    await restarted.assertAllowed("media.search");
    assert.equal((await h.kernel.mediaRecent(20)).length, 1);
    await h.api.revoke("media.search");
    await assert.rejects(h.kernel.mediaRecent(20), (error) => error.code === "device/scope-not-granted");
  } finally { h.channel.dispose(); }
});

test("platform permission denial cannot record a grant; partial media remains partial on the bridge", async () => {
  const h = harness();
  try {
    h.platformStates["media.search"] = "denied";
    await assert.rejects(h.api.grant("media.search", "media.search:*"), /系统权限未授予/);
    assert.equal(Object.keys(h.data.deviceGrants).length, 0);
    h.platformStates["media.search"] = "partial";
    await h.api.grant("media.search", "media.search:*");
    const row = (await h.api.states()).find((row) => row.id === "media.search");
    assert.equal(row.state, "partial");
    assert.equal(row.bridgeState, "partial");
    assert.equal((await h.execute("media.search")).ok, true);
    h.platformStates["media.search"] = "denied";
    await assert.rejects(h.kernel.mediaRecent(20), (error) => error.code === "device/permission-denied");
    assert.equal((await h.api.states()).find((row) => row.id === "media.search").bridgeState, "denied");
  } finally { h.channel.dispose(); }
});

test("bridge effective authorization remains per-tool even if all platform permissions are granted", async () => {
  const h = harness();
  try {
    const connection = { id: "report-only", deviceId: "d1", bindingId: "b1", authEpoch: 1, send: () => true };
    await h.channel.grant(connection, { toolId: "media.search", scope: "media.search:*" });
    const report = await h.channel.setCapabilities(connection, IDS.map((id) => ({ id, v: 1, state: "granted" })));
    assert.deepEqual(report.effectiveTools.filter((row) => row.state === "granted").map((row) => row.id), ["media.search"]);
    await assert.rejects(h.channel.grant(connection, { toolId: "fs.list", scope: "fs.read:*" }), (error) => error.code === "protocol/args-invalid");
    await assert.rejects(h.authorization.grant("fs.list", "fs.read:*"), /不匹配/);
  } finally { h.channel.dispose(); }
});

test("local consent persists when bridge synchronization fails and local revoke still blocks execution", async () => {
  const h = harness();
  try {
    h.client.deviceGrant = async () => { throw new Error("connection lost"); };
    await assert.rejects(h.api.grant("media.search", "media.search:*"), /本机授权已保存/);
    assert.equal((await h.api.states()).find((row) => row.id === "media.search").localGranted, true);
    assert.equal((await h.kernel.mediaRecent(20)).length, 1);
    h.client.deviceRevoke = async () => { throw new Error("connection lost"); };
    await assert.rejects(h.api.revoke("media.search"), /本机已撤销/);
    await assert.rejects(h.kernel.mediaRecent(20), (error) => error.code === "device/scope-not-granted");
  } finally { h.channel.dispose(); }
});

test("concurrent independent local grants preserve every scope", async () => {
  const authorization = new DeviceAuthorization(memoryStore());
  await Promise.all(IDS.map((id) => authorization.grant(id, id + ":*")));
  for (const id of IDS) await authorization.assertAllowed(id);
  await authorization.revoke("fs.list");
  for (const id of IDS.filter((id) => id !== "fs.list")) await authorization.assertAllowed(id);
});

test("scope matching keeps tool namespaces and complete SAF URI targets independent", () => {
  for (const covers of [deviceScopeCovers, scopeCovers]) {
    assert.equal(covers("fs.list:*", "fs.read:/data/app/files/a"), false);
    assert.equal(covers("media.search:*", "calendar.read:*"), false);
    const uri = "content://provider/tree/primary%3ADocuments";
    assert.equal(covers("fs.read:" + uri, "fs.read:" + uri + "/child"), true);
    assert.equal(covers("fs.read:" + uri, "fs.read:content://other/tree/primary%3ADocuments"), false);
  }
});

test("settings waits for denial/result and refreshes on foreground/host changes without stale read overwrite", () => {
  const source = readFileSync(new URL("../src/ui/codex/DeviceToolsCard.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(!\(await api\.ensurePermission\(row\.permission\)\)\)/);
  assert.match(source, /AppState\.addEventListener\("change"/);
  assert.match(source, /\[reload, deviceCapability, phase, currentHostId\]/);
  assert.match(source, /version !== reloadVersion\.current/);
  assert.match(source, /const localGranted = status\?\.localGranted === true/);
  const native = readFileSync(new URL("../modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt", import.meta.url), "utf8");
  assert.match(native, /manager\.askForPermissions\(\{ _ ->/);
  assert.doesNotMatch(native, /ActivityCompat\.requestPermissions/);
  assert.match(native, /deviceMediaPermissions\(\)/);
});

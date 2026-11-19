import test from "node:test";
import assert from "node:assert/strict";
import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps, makeFakeHost, makeFakeSession } from "../src/store/fake-client.ts";

const first = makeFakeHost();
const second = makeFakeHost({ hostId: "h_11111111111111111111111111111111", bindingId: "b_11111111111111111111111111111111", hostName: "笔记本" });
const flush = async () => { for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };

function fakeNotifications(deps, options = {}) {
  let state = { supported: true, permissionGranted: false, backgroundRunning: false, hosts: [] };
  const listeners = new Set();
  const navigation = new Set();
  const calls = [];
  const preferences = new Map();
  const suspended = new Set(options.suspended ?? []);
  const emit = () => { for (const listener of listeners) listener(); };
  const runtime = {
    calls,
    snapshot: () => state,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    subscribeNavigation: (listener) => { navigation.add(listener); return () => navigation.delete(listener); },
    async start() {
      calls.push(["start", deps.client.phase.kind]);
      if (options.failStart) throw new Error("preferences unavailable");
      if (options.coldTarget) runtime.navigate(options.coldTarget);
    },
    async refreshHosts() {
      calls.push(["refreshHosts"]);
      state = { ...state, hosts: (await deps.hostStore.list()).map((host) => ({
        hostId: host.hostId, bindingId: host.bindingId, hostName: host.hostName,
        connected: deps.client.currentHost?.hostId === host.hostId && deps.client.phase.kind === "ready",
        completionSupported: true, suspended: suspended.has(host.hostId),
        messages: false, background: false, ...preferences.get(host.hostId),
      })) };
      emit();
    },
    async setHostPreferences(hostId, patch) {
      calls.push(["setHostPreferences", hostId, patch]);
      if (options.failPreferences) throw new Error("storage failed");
      preferences.set(hostId, { ...preferences.get(hostId), ...patch });
      await runtime.refreshHosts();
    },
    async requestPermission() { calls.push(["requestPermission"]); state = { ...state, permissionGranted: true }; emit(); return true; },
    async openSettings() { calls.push(["openSettings"]); },
    async openBackgroundSettings() { calls.push(["openBackgroundSettings"]); },
    setForeground: (value) => calls.push(["setForeground", value]),
    setVisibleSession: (hostId, sessionId) => calls.push(["setVisibleSession", hostId, sessionId]),
    async suspendHost(hostId) { calls.push(["suspendHost", hostId]); suspended.add(hostId); await runtime.refreshHosts(); },
    async resumeHost(hostId) { calls.push(["resumeHost", hostId]); suspended.delete(hostId); await runtime.refreshHosts(); },
    dispose: () => calls.push(["dispose"]),
    navigate: (target) => { for (const listener of navigation) listener(target); },
    update: (patch) => { state = { ...state, ...patch }; emit(); },
    listenerCount: () => listeners.size + navigation.size,
  };
  return runtime;
}

async function boot(options = {}) {
  const deps = createFakeDeps({ hosts: [first, second], sessions: [makeFakeSession({ sessionId: "s_target" }), makeFakeSession({ sessionId: "s_other" })] });
  const runtime = fakeNotifications(deps, options);
  deps.notifications = runtime;
  if (options.platformBusiness) deps.platformBusiness = options.platformBusiness;
  const store = createAppStore(deps);
  await store.getState().init();
  await flush();
  return { deps, runtime, store };
}

const target = (host = second, patch = {}) => ({ screen: "session", hostId: host.hostId, bindingId: host.bindingId, sessionId: "s_target", ...patch });

test("cold scoped notification uses the platform destination and bypasses the legacy host selector", async (t) => {
  const platform = { sessionId: "S", expiresAt: Date.now() + 10_000 };
  const identity = {};
  let state = { active: null, sessionId: null };
  let onOpen;
  const opening = new Promise((resolve) => { onOpen = resolve; });
  let release;
  const platformBusiness = {
    getSnapshot: () => state,
    async openFromNotification(incoming, isCurrent) {
      assert.equal(incoming, platform);
      assert.equal(isCurrent(), true);
      onOpen();
      await new Promise((resolve) => { release = resolve; });
      if (!isCurrent()) return undefined;
      state = { active: identity, sessionId: "S" };
      return identity;
    },
  };
  const { store, deps } = await boot({ coldTarget: { platform }, platformBusiness });
  t.after(() => store.getState().dispose());
  await opening;
  assert.notEqual(store.getState().routes.at(-1).name, "settings");
  release();
  await flush();
  assert.equal(store.getState().routes.at(-1).name, "settings");
  assert.ok(!deps.client.calls.some(({ method }) => method === "switchHost"));
});

test("notifications restore before main connection and project permission and service state", async (t) => {
  const { store, runtime } = await boot();
  t.after(() => store.getState().dispose());
  assert.deepEqual(runtime.calls.find(([name]) => name === "start"), ["start", "offline"]);
  assert.equal(store.getState().notifications.hosts.length, 2);
  assert.equal(store.getState().notifications.hosts.every((host) => !host.messages && !host.background), true);
  runtime.update({ backgroundRunning: true });
  assert.equal(store.getState().notifications.backgroundRunning, true);
  assert.equal(await store.getState().requestNotificationPermission(), true);
  assert.equal(store.getState().notifications.permissionGranted, true);
  await store.getState().openNotificationSettings();
  assert.ok(runtime.calls.some(([name]) => name === "openSettings"));
});

test("background diagnostics project and settings entry handles unsupported or failed launch", async (t) => {
  const { store, runtime } = await boot();
  t.after(() => store.getState().dispose());
  runtime.update({ permissionGranted: true, channels: { "cetus-session-results": false, "cetus-interactions": true }, backgroundRestricted: true, batteryOptimizationIgnored: false });
  assert.equal(store.getState().notifications.permissionGranted, true);
  assert.equal(store.getState().notifications.channels["cetus-session-results"], false);
  assert.equal(store.getState().notifications.backgroundRestricted, true);
  assert.equal(store.getState().notifications.batteryOptimizationIgnored, false);
  await store.getState().openBackgroundSettings();
  assert.ok(runtime.calls.some(([name]) => name === "openBackgroundSettings"));
  runtime.openBackgroundSettings = undefined;
  await store.getState().openBackgroundSettings();
  assert.match(store.getState().toast.text, /当前版本无法直接打开后台设置/);
  runtime.openBackgroundSettings = async () => { throw new Error("settings unavailable"); };
  await store.getState().openBackgroundSettings();
  assert.match(store.getState().toast.text, /无法打开后台设置/);
});

test("per-host switches remain independent and failed persistence never appears enabled", async (t) => {
  const { store } = await boot();
  t.after(() => store.getState().dispose());
  assert.equal(await store.getState().setHostNotificationPreferences(first.hostId, { messages: true }), true);
  assert.equal(await store.getState().setHostNotificationPreferences(second.hostId, { background: true }), true);
  const [a, b] = store.getState().notifications.hosts;
  assert.deepEqual([a.messages, a.background, b.messages, b.background], [true, false, false, true]);
  assert.equal(await store.getState().setHostNotificationPreferences("missing", { messages: true }), false);
  const failed = await boot({ failPreferences: true });
  t.after(() => failed.store.getState().dispose());
  assert.equal(await failed.store.getState().setHostNotificationPreferences(first.hostId, { messages: true }), false);
  assert.equal(failed.store.getState().notifications.hosts[0].messages, false);
  assert.deepEqual(failed.store.getState().notificationSettingsBusy, []);
  assert.match(failed.store.getState().notifications.error, /storage failed/);
});

test("missing native runtime honestly reports unsupported and offers no successful toggle", async (t) => {
  const store = createAppStore(createFakeDeps());
  t.after(() => store.getState().dispose());
  await store.getState().init();
  assert.equal(store.getState().notifications.supported, false);
  assert.equal(await store.getState().setHostNotificationPreferences(first.hostId, { background: true }), false);
  assert.equal(await store.getState().requestNotificationPermission(), false);
});

test("notification switches computer before opening the exact session and tracks visible routes", async (t) => {
  const { store, deps, runtime } = await boot();
  t.after(() => store.getState().dispose());
  runtime.navigate(target());
  await flush();
  assert.equal(store.getState().currentHostId, second.hostId);
  assert.equal(store.getState().activeSessionId, "s_target");
  assert.equal(store.getState().routes.at(-1).name, "chat");
  assert.ok(deps.client.calls.some((call) => call.method === "switchHost" && call.args === second.hostId));
  assert.deepEqual(runtime.calls.filter(([name]) => name === "setVisibleSession").at(-1), ["setVisibleSession", second.hostId, "s_target"]);
  store.getState().navigate({ name: "settings" });
  assert.deepEqual(runtime.calls.filter(([name]) => name === "setVisibleSession").at(-1), ["setVisibleSession", null, null]);
  store.getState().back();
  assert.deepEqual(runtime.calls.filter(([name]) => name === "setVisibleSession").at(-1), ["setVisibleSession", second.hostId, "s_target"]);
});

test("offline notification target survives until connection becomes ready", async (t) => {
  const { store, deps, runtime } = await boot();
  t.after(() => store.getState().dispose());
  deps.client.switchHost = async (host) => {
    deps.client.currentHost = host;
    deps.client.emitPhase({ kind: "offline" });
  };
  runtime.navigate(target());
  await flush();
  assert.equal(store.getState().currentHostId, second.hostId);
  assert.equal(store.getState().activeSessionId, null);
  deps.client.emitPhase({ kind: "ready", generation: 8, hostBootId: "boot-1", since: Date.now() });
  await flush();
  assert.equal(store.getState().activeSessionId, "s_target");
  assert.equal(store.getState().routes.at(-1).sessionId, "s_target");
});

test("stale binding and incomplete remote coordinates cannot switch computers", async (t) => {
  const { store, deps, runtime } = await boot();
  t.after(() => store.getState().dispose());
  for (const invalid of [target(second, { bindingId: "old-binding" }), { screen: "session", sessionId: "s_target" }, target(second, { bindingId: undefined })]) {
    runtime.navigate(invalid);
    await flush();
  }
  assert.equal(store.getState().currentHostId, first.hostId);
  assert.equal(store.getState().activeSessionId, null);
  assert.equal(deps.client.calls.some((call) => call.method === "switchHost"), false);
});

test("replaced pairing invalidates a retained offline target before ready recovery", async (t) => {
  const { store, deps, runtime } = await boot();
  t.after(() => store.getState().dispose());
  deps.client.switchHost = async (host) => { deps.client.currentHost = host; deps.client.emitPhase({ kind: "offline" }); };
  runtime.navigate(target());
  await flush();
  await deps.hostStore.upsert({ ...second, bindingId: "replacement" });
  await store.getState().refreshHosts();
  await flush();
  deps.client.emitPhase({ kind: "ready", generation: 9, hostBootId: "boot-1", since: Date.now() });
  await flush();
  assert.equal(store.getState().activeSessionId, null);
  assert.equal(deps.client.calls.some((call) => call.method === "openSession"), false);
});

test("cold-start notification enters a session after the initial host is ready", async (t) => {
  const { store } = await boot({ coldTarget: target() });
  t.after(() => store.getState().dispose());
  assert.equal(store.getState().currentHostId, second.hostId);
  assert.equal(store.getState().routes.at(-1).sessionId, "s_target");
});

test("pending and phone permission destinations remain reachable without inventing a session", async (t) => {
  const { store, runtime } = await boot();
  t.after(() => store.getState().dispose());
  runtime.navigate(target(first, { screen: "pending", sessionId: undefined }));
  await flush();
  assert.equal(store.getState().routes.at(-1).name, "pending");
  runtime.navigate({ screen: "device_control" });
  await flush();
  assert.equal(store.getState().routes.at(-1).name, "device_control");
  runtime.navigate(target(second, { screen: "device_control", sessionId: undefined }));
  await flush();
  assert.equal(store.getState().routes.at(-1).name, "device_control");
});

test("manual disconnect stays suspended across foreground changes; explicit retry resumes", async (t) => {
  const { store, deps, runtime } = await boot();
  t.after(() => store.getState().dispose());
  await store.getState().disconnect();
  assert.ok(runtime.calls.some(([name, id]) => name === "suspendHost" && id === first.hostId));
  assert.equal(store.getState().notifications.hosts[0].suspended, true);
  const callsBefore = deps.client.calls.length;
  store.getState().setForeground(false);
  store.getState().setForeground(true);
  await flush();
  assert.equal(deps.client.calls.slice(callsBefore).some((call) => ["retryNow", "connectHost", "switchHost"].includes(call.method)), false);
  assert.equal(store.getState().phase.kind, "offline");
  store.getState().retryNow();
  await flush();
  assert.equal(store.getState().phase.kind, "ready");
  assert.ok(runtime.calls.some(([name, id]) => name === "resumeHost" && id === first.hostId));
  assert.equal(store.getState().notifications.hosts[0].suspended, false);
});

test("failed preference hydration cannot connect and an explicit boot retry can recover", async (t) => {
  const options = { failStart: true, suspended: [first.hostId] };
  const { store, deps, runtime } = await boot(options);
  t.after(() => store.getState().dispose());
  assert.equal(store.getState().phase.kind, "offline");
  assert.equal(store.getState().bootError, undefined);
  assert.match(store.getState().notifications.error, /preferences unavailable/);
  assert.match(store.getState().lastConnectError, /无法读取消息与连接设置/);
  assert.equal(deps.client.calls.some((call) => call.method === "connectHost"), false);
  assert.equal(runtime.listenerCount(), 0);
  await store.getState().selectHost(first.hostId);
  store.getState().retryNow();
  await flush();
  assert.equal(deps.client.calls.some((call) => call.method === "connectHost" || call.method === "switchHost"), false);
  options.failStart = false;
  await store.getState().init();
  await flush();
  assert.equal(store.getState().bootError, undefined);
  assert.equal(store.getState().phase.kind, "offline");
  assert.equal(deps.client.calls.some((call) => call.method === "connectHost"), false);
  assert.equal(runtime.listenerCount(), 2);
});

test("explicit retry recovers successful preference hydration without reloading the screen", async (t) => {
  const options = { failStart: true };
  const { store, deps } = await boot(options);
  t.after(() => store.getState().dispose());
  assert.equal(store.getState().ready, true);
  assert.equal(store.getState().phase.kind, "offline");
  options.failStart = false;
  store.getState().retryNow();
  await flush();
  assert.equal(store.getState().phase.kind, "ready");
  assert.equal(deps.client.calls.filter((call) => call.method === "connectHost").length, 1);
});

test("persisted suspension prevents any initial connection and explicit selection restores it", async (t) => {
  const { store, deps } = await boot({ suspended: [first.hostId] });
  t.after(() => store.getState().dispose());
  assert.equal(deps.client.calls.some((call) => call.method === "connectHost" || call.method === "switchHost"), false);
  assert.equal(store.getState().phase.kind, "offline");
  store.getState().setForeground(true);
  await flush();
  assert.equal(store.getState().phase.kind, "offline");
  await store.getState().selectHost(first.hostId);
  assert.equal(store.getState().phase.kind, "ready");
  assert.equal(store.getState().notifications.hosts[0].suspended, false);
});

test("rename and forget reconcile notification host metadata", async (t) => {
  const { store } = await boot();
  t.after(() => store.getState().dispose());
  assert.equal(await store.getState().renameHost(second.hostId, "工作电脑"), true);
  assert.equal(store.getState().notifications.hosts[1].hostName, "工作电脑");
  await store.getState().forgetHost(second.hostId);
  assert.equal(store.getState().notifications.hosts.some((host) => host.hostId === second.hostId), false);
});

test("newer notification wins while a previous computer switch is still in flight", async (t) => {
  const { store, deps, runtime } = await boot();
  t.after(() => store.getState().dispose());
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const switchHost = deps.client.switchHost.bind(deps.client);
  deps.client.switchHost = async (host) => {
    if (host.hostId === second.hostId) await held;
    await switchHost(host);
  };
  runtime.navigate(target(second));
  await flush();
  runtime.navigate(target(first, { sessionId: "s_other" }));
  release();
  await flush();
  assert.equal(store.getState().currentHostId, first.hostId);
  assert.equal(store.getState().activeSessionId, "s_other");
  assert.equal(store.getState().routes.at(-1).sessionId, "s_other");
});

test("a background notification waits for foreground and permission centre suppresses repeats", async (t) => {
  const { store, runtime } = await boot();
  t.after(() => store.getState().dispose());
  store.getState().setForeground(false);
  runtime.navigate(target());
  await flush();
  assert.equal(store.getState().currentHostId, first.hostId);
  store.getState().setForeground(true);
  await flush();
  assert.equal(store.getState().routes.at(-1).sessionId, "s_target");
  runtime.navigate({ screen: "device_control" });
  await flush();
  assert.deepEqual(runtime.calls.filter(([name]) => name === "setVisibleSession").at(-1), ["setVisibleSession", null, "@device_control"]);
});

test("dispose releases notification listeners and cannot reopen a session", async () => {
  const { store, runtime } = await boot();
  assert.equal(runtime.listenerCount(), 2);
  store.getState().dispose();
  assert.equal(runtime.listenerCount(), 0);
  runtime.navigate(target());
  await flush();
  assert.equal(store.getState().activeSessionId, null);
  assert.ok(runtime.calls.some(([name]) => name === "dispose"));
});

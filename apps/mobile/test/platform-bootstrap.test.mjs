import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as startup from "../src/access/startup.ts";
import * as active from "../src/access/active.ts";
import * as manager from "../src/access/manager.ts";
import { ACCESS_KEY } from "../src/agent/install-inspection.ts";
import { decideHeadlessStartFromTaskData } from "../src/native/platform-notification-runtime.ts";

// Exercise the production bootstrap with the real install gate, and no Android runtime.
const source = readFileSync(new URL("../src/bootstrap.ts", import.meta.url), "utf8");
const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, ["exports", "require", "process"]);

const managed = { schema: 1, kind: "managed", origin: "https://platform.example.com", issuer: "issuer" };
const none = { schema: 1, kind: "none" };
function boot(preset, snapshot = { state: "absent" }, moduleOverride) {
  const calls = [];
  const storage = new Map();
  const native = { inspectInstall: async () => snapshot, readPlatformPreset: async () => JSON.stringify(preset) };
  const mocks = {
    ...startup, ...active, ...manager,
    PendingNotificationDeduplicator: class { clearAll() {} },
    createNativeTransport() { calls.push("transport"); },
    createNativeCrypto: () => ({ ensureIdentity: async () => { calls.push("identity"); return { deviceId: "test" }; } }),
    createNativePlatformStore: () => ({ get: async k => storage.get(k) ?? null, set: async (k, v) => storage.set(k, v) }),
    getNativeModule: moduleOverride ?? (() => native), resolveAppVersion: () => "test", createSecureStore: () => ({}),
    initPrivateChatSettings: async () => {}, createNativeTailnet: () => ({}), randomUUID: () => "boot",
    createNativePlatformNotificationBridge: () => ({}),
    createPlatformNotificationRuntime: () => ({ init: async () => { calls.push("notifications"); throw new Error("sensitive native failure"); } }),
  };
  const exports = {};
  load(exports, () => mocks, { env: { EXPO_PUBLIC_PLATFORM_ORIGIN: managed.origin, EXPO_PUBLIC_PLATFORM_ID: managed.issuer } });
  return { calls, storage, initialize: exports.createAppDependencies };
}

test("missing or invalid signed asset fails before device and network initialization despite stale JS env", async () => {
  for (const preset of [undefined, { ...managed, issuer: "  " }, { ...managed, origin: "http://127.0.0.1:8080" },
    { ...managed, origin: "https://platform.example.com/path" }, { ...none, issuer: "stale" }]) {
    const { calls, initialize } = boot(preset);
    await assert.rejects(initialize(), /平台配置异常，已保留原数据/);
    assert.deepEqual(calls, []);
  }
});

test("choosing a mode does not construct any platform dependencies or write a profile", async () => {
  for (const preset of [none, managed]) {
    const { calls, storage, initialize } = boot(preset);
    const choice = await initialize();
    assert.equal(choice.kind, "choose");
    assert.equal(choice.hasPreset, preset === managed);
    assert.equal(choice.access.current, null);
    assert.deepEqual(calls, []);
    assert.equal(storage.size, 0);
  }
  for (const state of ["managed", "retiring", "unavailable", "ambiguous"]) {
    const { calls, storage, initialize } = boot(managed, { state });
    await assert.rejects(initialize());
    assert.deepEqual(calls, []);
    assert.equal(storage.size, 0);
  }
});

test("cold start during a pending personal switch only recovers the transaction and requests reload", async () => {
  const id = `workbench:${"a".repeat(32)}`;
  let raw = JSON.stringify({ schema: 1, activeId: id, revision: 4,
    intent: { fromId: id, toId: null, expectedRevision: 4, phase: "retired" } });
  const trace = [];
  const { calls, initialize } = boot(none, undefined, () => ({
    inspectInstall: async () => ({ state: "absent", records: { [active.ACTIVE_KEY]: raw } }),
    readPlatformPreset: async () => JSON.stringify(none),
    async retireAccess(expected) { assert.equal(expected, raw); trace.push("stop"); },
    async compareAndSetActive(expected, next) { assert.equal(expected, raw); raw = next; trace.push(JSON.parse(next).intent?.phase ?? "commit"); },
  }));
  assert.deepEqual(await initialize(), { kind: "reload" });
  assert.deepEqual(trace, ["stop", "activated", "commit"]);
  assert.deepEqual(calls, []);
  assert.deepEqual(JSON.parse(raw), { schema: 1, activeId: null, revision: 5, intent: null });
});

test("valid configuration with a failed platform service never yields partial dependencies or a raw error", async () => {
  const { calls, storage, initialize } = boot(managed);
  await assert.rejects(initialize({ kind: "preset" }), { message: "平台服务初始化失败，请检查设备安全存储后重试" });
  assert.deepEqual(calls, ["identity", "transport", "notifications"]);
  assert.equal(JSON.parse(storage.get(ACCESS_KEY)).activeId, null);
});

test("a missing native module never leaks its diagnostic detail or becomes a fresh install", async () => {
  const { calls, initialize } = boot(none, undefined, () => { throw new Error("sensitive native failure"); });
  await assert.rejects(initialize(), { message: "暂时无法读取此设备身份，请解锁设备后重试。" });
  assert.deepEqual(calls, []);
});

test("headless notification cold starts neither render the root nor create platform dependencies", async () => {
  const entry = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  const register = compileFunction(ts.transpileModule(entry, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
  let headless;
  const calls = [];
  const mocks = {
    default: () => calls.push("mount"), registerRootComponent() {}, decideHeadlessStartFromTaskData,
    AppRegistry: { registerHeadlessTask(name, factory) { assert.equal(name, "CetusBackgroundConnection"); headless = factory(); } },
    createAppDependencies() { calls.push("platform"); },
  };
  register({}, () => mocks);
  for (const marker of ["UNCONFIGURED", "UNREADABLE", "FUTURE", "CONFIGURED"]) {
    await headless({ platformMarker: marker, mode: "events", eventsLoginKey: "old", eventsLoginFresh: false });
  }
  assert.deepEqual(calls, []);
});

test("the fresh App mounts the personal entry before any account gate and waits for an explicit platform choice", async () => {
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const compiled = ts.transpileModule(app, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const load = compileFunction(compiled + "\nreturn BootApp;", ["exports", "require"]);
  const state = [], calls = [];
  let cursor = 0, start;
  const jsx = (type, props) => ({ type, props });
  const account = { getAuthorizedSession: () => null };
  const mocks = {
    Component: class {}, jsx, jsxs: jsx, View: "view", AccessScreen: "access", PersonalScreen: "workbench",
    CODEX_COLORS: { dark: {} }, useTheme: () => ({ resolvedScheme: "dark", settingsLoaded: true }),
    preventAutoHideAsync: async () => {}, createSecureStore() {},
    useRef(initial) { return state[cursor++] ??= { current: initial }; },
    useCallback: callback => callback,
    useState(initial) { const i = cursor++; state[i] ??= initial; return [state[i], value => { state[i] = value; }]; },
    useSyncExternalStore: (_, get) => get(), useEffect(fn) { start ??= fn; },
    async createAppDependencies(choice) {
      calls.push(choice);
      return choice ? { platformAccount: account } : { kind: "choose", hasPreset: false };
    },
  };
  const BootApp = load({}, () => mocks);
  const render = () => { cursor = 0; return BootApp().props.children[1]; };
  assert.equal(render(), false);
  const dispose = start();
  await new Promise(resolve => setImmediate(resolve));
  const chooser = render();
  assert.equal(chooser.type, "access");
  assert.equal(chooser.props.personalScreen, "workbench");
  assert.deepEqual(calls, [undefined]);
  const selected = { kind: "manual", origin: managed.origin, issuer: managed.issuer };
  await chooser.props.onManaged(selected);
  assert.equal(render().props.client, account);
  assert.deepEqual(calls, [undefined, selected]);
  dispose();
});

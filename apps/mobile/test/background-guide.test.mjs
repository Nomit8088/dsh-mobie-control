import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTick } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import { buildBackgroundGuide, createNotificationRuntime } from "../src/native/notification-runtime.ts";

const device = (manufacturer, brand = manufacturer) => ({ manufacturer, brand });
const statuses = guide => guide.system.map(step => step.status);

test("initial and missing system readings stay unknown instead of claiming unrestricted", () => {
  assert.deepEqual(statuses(buildBackgroundGuide()), ["unknown", "unknown", "unknown"]);
  assert.deepEqual(statuses(buildBackgroundGuide({ granted: true, canAskAgain: false })), ["enabled", "unknown", "unknown"]);
  assert.deepEqual(statuses(buildBackgroundGuide({ granted: false, canAskAgain: false, backgroundRestricted: true, batteryOptimizationIgnored: false })), ["restricted", "restricted", "restricted"]);
  assert.equal(buildBackgroundGuide({ granted: true, canAskAgain: false, channels: { results: false } }).system[0].status, "restricted");
});

test("Xiaomi, Redmi and POCO use HyperOS/MIUI guidance while vendor toggles remain manual", () => {
  for (const d of [device("Xiaomi"), device("Redmi"), device("unknown", "POCO")]) {
    const guide = buildBackgroundGuide({ granted: true, canAskAgain: false, backgroundRestricted: false, batteryOptimizationIgnored: true }, d);
    assert.equal(guide.family, "xiaomi");
    assert.match(guide.title, /HyperOS.*MIUI/);
    assert.match(guide.vendor[0].detail, /后台自启动/);
    assert.match(guide.vendor[1].detail, /无限制/);
    assert.ok(guide.vendor.every(step => step.status === "manual"));
    assert.deepEqual(statuses(guide), ["enabled", "enabled", "enabled"]);
  }
});

test("other supported brands offer manual paths and unknown devices retain a generic fallback", () => {
  for (const [brand, family, path] of [["HONOR", "huawei", /应用启动管理/], ["OnePlus", "oppo", /自启动/], ["realme", "oppo", /自启动/], ["iQOO", "vivo", /i管家/], ["Samsung", "samsung", /后台活动/]]) {
    const guide = buildBackgroundGuide(undefined, device(brand));
    assert.equal(guide.family, family); assert.match(guide.vendor[0].detail, path);
    assert.ok(guide.vendor.every(step => step.status === "manual"));
  }
  for (const d of [undefined, device("Other")]) {
    const guide = buildBackgroundGuide(undefined, d);
    assert.equal(guide.family, "generic"); assert.ok(guide.vendor.every(step => step.status === "unknown"));
    assert.match(guide.vendor[1].detail, /应用信息/);
  }
});

function fixture(t, { modern = true, guideFails = false } = {}) {
  const state = { permission: { granted: false, canAskAgain: false, backgroundRestricted: true, batteryOptimizationIgnored: false }, failRead: false };
  const calls = [];
  const presenter = {
    async notificationPermission() { calls.push("read"); if (state.failRead) throw new Error("system read failed"); return structuredClone(state.permission); },
    async requestNotificationPermission() { return structuredClone(state.permission); },
    async syncBackgroundState(value) { return { enabled: value.enabled, running: false }; },
    async openNotificationSettings() { calls.push("notifications"); },
    async openBackgroundSettings() { calls.push("legacy_battery"); },
    async showNotification() {}, async cancelNotification() {}, async drainNotificationActions() { return []; }, async ackNotificationActions() {}, subscribeActions() { return () => {}; },
    ...(modern ? { async getBackgroundGuide() { if (guideFails) throw new Error("no device info"); return device("Xiaomi", "POCO"); }, async openBackgroundGuideStep(step) { calls.push(step); } } : {}),
  };
  const runtime = createNotificationRuntime({
    primary: { currentHost: null, setForeground() {}, setBackgroundEnabled() {} }, subscribePrimary() { return () => {}; }, createClient() { throw new Error("unexpected client creation"); },
    hostStore: { async list() { return []; } }, storage: { async get() { return null; }, async set() {} }, presenter,
  });
  t.after(() => runtime.dispose());
  return { runtime, state, presenter, calls, async flush() { for (let i = 0; i < 6; i++) await nextTick(); } };
}

test("opening vendor settings does not grant, and returning to App refreshes real readings", async t => {
  const f = fixture(t);
  assert.deepEqual(statuses(f.runtime.snapshot().backgroundGuide), ["unknown", "unknown", "unknown"]);
  await f.runtime.start();
  const before = f.runtime.snapshot();
  await f.runtime.openBackgroundGuideStep("autostart"); await f.runtime.openBackgroundGuideStep("battery");
  assert.equal(f.runtime.snapshot().permissionGranted, false);
  assert.deepEqual(f.runtime.snapshot().backgroundGuide, before.backgroundGuide);
  assert.deepEqual(f.calls.filter(v => v !== "read"), ["autostart", "battery"]);
  f.runtime.setForeground(false); await f.flush();
  f.state.permission = { granted: true, canAskAgain: false, backgroundRestricted: false, batteryOptimizationIgnored: true };
  f.runtime.setForeground(true); await f.flush();
  assert.deepEqual(statuses(f.runtime.snapshot().backgroundGuide), ["enabled", "enabled", "enabled"]);
  assert.ok(f.runtime.snapshot().backgroundGuide.vendor.every(step => step.status === "manual"));
  assert.ok(f.calls.filter(v => v === "read").length >= 3);
});

test("old APK optional methods downgrade to generic guidance and existing settings", async t => {
  const f = fixture(t, { modern: false }); await f.runtime.start();
  assert.equal(f.runtime.snapshot().backgroundGuide.family, "generic");
  await f.runtime.openBackgroundGuideStep("battery"); await f.runtime.openBackgroundGuideStep("autostart");
  assert.ok(f.calls.includes("legacy_battery")); assert.ok(f.calls.includes("notifications"));
  assert.equal(f.runtime.snapshot().permissionGranted, false);
  await assert.rejects(f.runtime.openBackgroundGuideStep("unexpected"), /未知/);
});

test("metadata failure preserves real system state; failed system refresh clears stale success", async t => {
  const f = fixture(t, { guideFails: true });
  f.state.permission = { granted: true, canAskAgain: false, backgroundRestricted: false, batteryOptimizationIgnored: true };
  await f.runtime.start();
  assert.equal(f.runtime.snapshot().backgroundGuide.family, "generic");
  assert.deepEqual(statuses(f.runtime.snapshot().backgroundGuide), ["enabled", "enabled", "enabled"]);
  f.state.failRead = true; f.runtime.setForeground(true); await f.flush();
  assert.equal(f.runtime.snapshot().permissionGranted, false);
  assert.deepEqual(statuses(f.runtime.snapshot().backgroundGuide), ["unknown", "unknown", "unknown"]);
  assert.equal(f.runtime.snapshot().backgroundRestricted, undefined);
  assert.equal(f.runtime.snapshot().batteryOptimizationIgnored, undefined);
});

test("native navigation guards all candidates and falls back without writing grant state", () => {
  const source = readFileSync(new URL("../modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/VendorBackgroundSettings.kt", import.meta.url), "utf8");
  assert.match(source, /resolveActivity\(intent, PackageManager\.MATCH_DEFAULT_ONLY\)/);
  assert.match(source, /!info\.exported \|\| !info\.enabled \|\| !info\.applicationInfo\.enabled/);
  assert.match(source, /checkSelfPermission\(requiredPermission\)/);
  assert.match(source, /intent\.component = ComponentName\(info\.packageName, info\.name\)/);
  assert.match(source, /for \(candidate in candidates\)[\s\S]*launchIfAvailable\(candidate\)/);
  assert.ok(source.indexOf("ACTION_APPLICATION_DETAILS_SETTINGS") < source.indexOf("ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS"));
  assert.match(source, /ACTION_SETTINGS/);
  assert.doesNotMatch(source, /REQUEST_IGNORE_BATTERY_OPTIMIZATIONS|SharedPreferences|startForegroundService|putBoolean/);
});

const cardUrl = new URL("../src/ui/codex/BackgroundGuideCard.tsx", import.meta.url).href;
const jsxUrl = "background-guide-test:jsx", stubUrl = "background-guide-test:leaves";
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === cardUrl) {
      if (specifier === "react/jsx-runtime") return { url: jsxUrl, shortCircuit: true };
      if (["react", "react-native", "./Primitives.tsx", "./tokens.ts"].includes(specifier)) return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === cardUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    if (url === jsxUrl) return { format: "module", shortCircuit: true, source: 'export const jsx=(type,props)=>({type,props:props??{}});export const jsxs=jsx;export const Fragment="Fragment";' };
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const useState=initial=>globalThis.__backgroundGuideCardTest.useState(initial),useRef=initial=>globalThis.__backgroundGuideCardTest.useRef(initial),useEffect=(effect,deps)=>globalThis.__backgroundGuideCardTest.useEffect(effect,deps);
      export const Text="Text",View="View",ActionButton="ActionButton",text=()=>({});
      export const metrics={space:{sm:4,md:8,xs:2},font:{body:14,small:12}};
      export const useCodexColors=()=>({});
    ` };
    return next(url, context);
  },
});
const { BackgroundGuideCard } = await import(cardUrl);
const nodes = (tree, predicate) => Array.isArray(tree) ? tree.flatMap(v => nodes(v, predicate)) : tree && typeof tree === "object" ? [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)] : [];
const content = tree => Array.isArray(tree) ? tree.map(content).join(" ") : tree && typeof tree === "object" ? content(tree.props?.children) : tree ?? "";

function cardFixture() {
  const slots = [], cleanups = []; let cursor = 0, alive = true, writes = 0;
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { assert.equal(alive, true, "no late UI state writes"); writes++; slots[i] = value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useEffect(effect) { const i = cursor++; if (!(i in slots)) { slots[i] = true; cleanups.push(effect()); } },
  };
  return { render(props) { globalThis.__backgroundGuideCardTest = hooks; cursor = 0; return BackgroundGuideCard(props); },
    unmount() { for (const cleanup of cleanups) cleanup?.(); alive = false; }, get writes() { return writes; } };
}

test("guide UI keeps manual checks visible after opening settings and shows launch failure", async () => {
  const ui = cardFixture();
  const guide = buildBackgroundGuide({ granted: false, canAskAgain: false }, device("Xiaomi"));
  const calls = [];
  const render = () => ui.render({ guide, onOpen: async step => { calls.push(step); throw new Error("设置页面不可用"); } });
  let tree = render();
  nodes(tree, node => node.type === "ActionButton")[0].props.onPress(); tree = render();
  assert.match(content(tree), /HyperOS/); assert.match(content(tree), /需手动核对/); assert.match(content(tree), /未知 \/ 尚未读取/);
  const button = nodes(tree, node => node.type === "ActionButton" && node.props.label === "打开自启动设置")[0];
  await button.props.onPress(); tree = render();
  assert.deepEqual(calls, ["autostart"]); assert.match(content(tree), /设置页面不可用/); assert.match(content(tree), /需手动核对/);
  assert.ok(guide.vendor.every(step => step.status === "manual"));
  assert.equal(ui.render({ onOpen: async () => {} }), null, "old snapshots need no guide or new store action");
  ui.unmount(); delete globalThis.__backgroundGuideCardTest;
});

test("unmounted or replaced guide ignores late failure and blocks duplicate launches", async () => {
  const ui = cardFixture();
  const guide = buildBackgroundGuide(undefined, device("Xiaomi"));
  let reject; let calls = 0;
  const pending = new Promise((_, no) => { reject = no; });
  const render = () => ui.render({ guide, onOpen: () => { calls++; return pending; } });
  let tree = render(); nodes(tree, node => node.type === "ActionButton")[0].props.onPress(); tree = render();
  const button = nodes(tree, node => node.type === "ActionButton" && node.props.label === "打开自启动设置")[0];
  const action = button.props.onPress(); await button.props.onPress(); assert.equal(calls, 1);
  ui.unmount(); const writes = ui.writes;
  reject(new Error("late failure")); await action;
  assert.equal(ui.writes, writes);
  await button.props.onPress(); assert.equal(calls, 1);
  delete globalThis.__backgroundGuideCardTest;
});

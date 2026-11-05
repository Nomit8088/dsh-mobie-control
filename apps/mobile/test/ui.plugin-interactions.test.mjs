/** Render the real sheet, its action fields, session runtime, Codex sheet and buttons. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";

const root = new URL("../src/", import.meta.url);
const sheet = new URL("ui/codex/PluginInteractionsSheet.tsx", root).href;
const runtimeURL = new URL("plugins/interactions.ts", root).href;
const real = new Set([sheet, runtimeURL, new URL("ui/codex/Primitives.tsx", root).href, new URL("ui/codex/Sheet.tsx", root).href]);
const stub = "plugin-interactions-ui-test:";
globalThis.__pluginPalette = { colors: codexColors("dark"), metrics };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (real.has(context.parentURL)) {
      if (["react", "react/jsx-runtime", "react-native"].includes(specifier)) return { url: stub + specifier, shortCircuit: true };
      for (const [suffix, name] of [["tokens.ts", "tokens"], ["icons.tsx", "icons"], ["KeyboardViewport.tsx", "viewport"]]) {
        if (specifier.endsWith(suffix)) return { url: stub + name, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (real.has(url)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    if (url.startsWith(stub)) {
      const sources = {
        react: `export const Fragment=Symbol.for('plugin.fragment');export const useState=x=>globalThis.__pluginUI.useState(x);export const useEffect=(fn,deps)=>globalThis.__pluginUI.useEffect(fn,deps);export const useSyncExternalStore=(sub,get)=>globalThis.__pluginUI.useSyncExternalStore(sub,get);`,
        "react/jsx-runtime": `export const Fragment=Symbol.for('plugin.fragment');export const jsx=(type,props,key)=>({type,props:props??{},key});export const jsxs=jsx;`,
        "react-native": `export const View='View',Text='Text',Pressable='Pressable',ScrollView='ScrollView',TextInput='TextInput',Modal='Modal';export const AppState={get currentState(){return globalThis.__pluginUI.appState},addEventListener:(_,fn)=>globalThis.__pluginUI.addAppListener(fn)};`,
        tokens: `export const metrics=globalThis.__pluginPalette.metrics;export const useCodexColors=()=>globalThis.__pluginPalette.colors;`,
        icons: `export const CloseIcon='CloseIcon';`,
        viewport: `export const KeyboardViewport='KeyboardViewport';`,
      };
      return { format: "module", shortCircuit: true, source: sources[url.slice(stub.length)] };
    }
    return next(url, context);
  },
});
const { PluginInteractionsSheet } = await import(sheet);
hooks.deregister();
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const card = (extra = {}) => ({ viewId: "view-1", token: "lease-1", expiresAt: Date.now() + 60_000, pluginId: "service-tools", title: "服务检查", text: "仅提交当前卡片的参数", actions: [{ actionId: "check", label: "提交检查" }], ...extra });
const fields = [
  { type: "text", id: "note", label: "检查说明", required: true, maxLength: 12 },
  { type: "select", id: "env", label: "环境", required: true, options: [{ value: "test", label: "测试环境" }, { value: "prod", label: "生产环境" }] },
  { type: "multiselect", id: "checks", label: "检查项", required: true, options: [{ value: "disk", label: "检查磁盘" }, { value: "cpu", label: "检查CPU" }] },
  { type: "confirm", id: "consent", label: "确认执行检查", required: true },
];
function fixture(overrides = {}, options = {}) {
  const calls = [], applied = [], owners = new Set(), apps = new Set(), fibers = new Map(), pendingEffects = [];
  const initialCard = card();
  const client = { capabilities: ["plugin/interactions/v1"],
    pluginInteractions: async sessionId => { calls.push(["list", sessionId]); return { views: [initialCard] }; },
    invokePluginInteraction: async args => { calls.push(["invoke", args]); return { status: "completed", effects: [] }; },
    cancelPluginInteraction: async args => { calls.push(["cancel", args]); return { cancelled: true }; }, ...overrides };
  let owner = { scope: "host:binding:ready:g1:boot:session:panel", sessionId: "session-1", client, draftRevision: 1 };
  let current, cursor = 0, dirty = true, tree, mounted = true, appState = options.appState ?? "active";
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const runtime = {
    get appState() { return appState; }, addAppListener(fn) { apps.add(fn); return { remove: () => apps.delete(fn) }; },
    useState(initial) { const fiber = current, index = cursor++; if (!(index in fiber.slots)) fiber.slots[index] = typeof initial === "function" ? initial() : initial;
      return [fiber.slots[index], value => { const next = typeof value === "function" ? value(fiber.slots[index]) : value; if (!Object.is(next, fiber.slots[index])) { fiber.slots[index] = next; dirty = true; } }]; },
    useEffect(fn, deps) { const fiber = current, index = cursor++, previous = fiber.slots[index]; if (!previous || !same(previous.deps, deps)) {
      const effect = { deps, cleanup: previous?.cleanup }; fiber.slots[index] = effect; pendingEffects.push(() => { effect.cleanup?.(); effect.cleanup = fn(); }); } },
    useSyncExternalStore(subscribe, getSnapshot) { const [snapshot, setSnapshot] = runtime.useState(getSnapshot); runtime.useEffect(() => {
      const update = () => setSnapshot(getSnapshot()); const remove = subscribe(update); update(); return remove;
    }, [subscribe, getSnapshot]); return snapshot; },
  };
  const props = { readOwner: () => owner, subscribeOwner: fn => { owners.add(fn); return () => owners.delete(fn); },
    applyEffect: (effect, authority) => applied.push([effect, authority]), retireEffects: options.retireEffects, bottomInset: 12,
    onClose: () => { options.onClose?.(); calls.push(["close"]); mounted = false; dirty = true; } };
  function render(node, path = "root", seen = new Set()) {
    if (node == null || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((child, index) => render(child, path + ":" + index, seen));
    if (typeof node.type === "symbol") return render(node.props.children, path + ":fragment", seen);
    if (typeof node.type === "function") {
      const id = path + ":" + node.type.name + ":" + (node.key ?? ""); seen.add(id);
      const fiber = fibers.get(id) ?? { slots: [] }; fibers.set(id, fiber);
      const before = current, beforeCursor = cursor; current = fiber; cursor = 0; const output = node.type(node.props); current = before; cursor = beforeCursor;
      return render(output, id, seen);
    }
    return { ...node, props: { ...node.props, children: render(node.props.children, path + ":" + node.type + ":children", seen) } };
  }
  function paint() { globalThis.__pluginUI = runtime; const seen = new Set(); tree = mounted ? render({ type: PluginInteractionsSheet, props }, "root", seen) : null;
    for (const [id, fiber] of fibers) if (!seen.has(id)) { for (const hook of fiber.slots) hook?.cleanup?.(); fibers.delete(id); }
    dirty = false; for (const effect of pendingEffects.splice(0)) effect(); }
  async function flush() { for (let i = 0; i < 10; i++) { if (dirty || !tree && mounted) paint(); await tick(); } if (dirty) paint(); }
  function nodes(node = tree) { if (!node || typeof node !== "object") return []; if (Array.isArray(node)) return node.flatMap(child => nodes(child)); return [node, ...nodes(node.props?.children ?? null)]; }
  function visible(node = tree) { if (node == null || typeof node === "boolean") return ""; if (typeof node !== "object") return String(node); if (Array.isArray(node)) return node.map(child => visible(child)).join(""); return visible(node.props?.children ?? null); }
  function find(label, type = "Pressable") { const node = nodes().find(node => node.type === type && node.props.accessibilityLabel === label); assert.ok(node, `missing ${label}: ${visible()}`); return node; }
  async function press(label) { const node = find(label); assert.notEqual(node.props.disabled, true, "disabled " + label); node.props.onPress(); await flush(); }
  async function input(label, value) { const node = find(label, "TextInput"); assert.notEqual(node.props.editable, false); node.props.onChangeText(value); await flush(); }
  function dispose() { mounted = false; paint(); assert.equal(owners.size, 0); assert.equal(apps.size, 0); if (globalThis.__pluginUI === runtime) delete globalThis.__pluginUI; }
  return { client, calls, applied, initialCard, flush, find, nodes, visible, press, input, dispose,
    count(name) { return calls.filter(call => call[0] === name).length; },
    async setOwner(next) { owner = next; for (const fn of owners) fn(); await flush(); }, get owner() { return owner; },
    async background(value) { appState = value; for (const fn of apps) fn(value); await flush(); } };
}

test("real plugin sheet distinguishes loading, empty, unsupported and failed reads", async () => {
  const wait = deferred(), f = fixture({ pluginInteractions: () => wait.promise });
  try { await f.flush(); assert.equal(f.find("读取中…").props.disabled, true); assert.doesNotMatch(f.visible(), /没有插件/);
    wait.resolve({ views: [] }); await f.flush(); assert.match(f.visible(), /没有插件提供的交互卡片/);
    f.client.pluginInteractions = async () => { throw new Error("offline"); }; await f.press("刷新卡片"); assert.match(f.visible(), /无法读取插件卡片/);
  } finally { f.dispose(); }
  for (const override of [{ capabilities: [] }, { pluginInteractions: undefined }]) { const old = fixture(override); try { await old.flush(); assert.match(old.visible(), /未提供插件交互/); assert.equal(old.count("list"), 0); } finally { old.dispose(); } }
});

test("real text/select/multi/required-confirm controls validate and submit only explicit field values", async () => {
  const leased = card({ actions: [{ actionId: "check", label: "提交检查", fields }] });
  const f = fixture({ pluginInteractions: async () => ({ views: [leased] }) });
  try { await f.flush(); assert.match(f.visible(), /提交可能执行宿主操作/); assert.match(f.visible(), /返回文字仅填入草稿/);
    assert.equal(f.find("检查说明", "TextInput").props.maxLength, 12); assert.equal(f.find("确认执行检查").props.accessibilityState.checked, false);
    await f.press("提交检查"); assert.equal(f.count("invoke"), 0); assert.match(f.visible(), /请填写必填项/);
    await f.input("检查说明", "检查主机"); await f.press("生产环境"); await f.press("测试环境");
    assert.equal(f.find("生产环境").props.accessibilityState.checked, false); assert.equal(f.find("测试环境").props.accessibilityState.checked, true);
    await f.press("检查磁盘"); await f.press("检查CPU"); await f.press("检查磁盘");
    assert.equal(f.find("检查磁盘").props.accessibilityState.checked, false); assert.equal(f.find("检查CPU").props.accessibilityState.checked, true);
    await f.press("提交检查"); assert.equal(f.count("invoke"), 0); await f.press("确认执行检查"); await f.press("提交检查");
    assert.equal(f.count("invoke"), 1); const args = f.calls.find(call => call[0] === "invoke")[1];
    assert.equal(args.sessionId, "session-1"); assert.equal(args.viewId, leased.viewId); assert.equal(args.token, leased.token); assert.equal(args.actionId, "check"); assert.ok(args.requestId);
    assert.deepEqual({ ...args.values }, { note: "检查主机", env: "test", checks: ["cpu"], consent: true });
    assert.equal(f.find("提交检查").props.disabled, true); assert.equal(f.find("检查说明", "TextInput").props.editable, false);
  } finally { f.dispose(); }
});

test("real field validation rejects whitespace, oversized text and a toggled-off required confirmation", async () => {
  const f = fixture({ pluginInteractions: async () => ({ views: [card({ actions: [{ actionId: "check", label: "提交检查", fields: [fields[0], fields[3]] }] })] }) });
  try { await f.flush(); await f.input("检查说明", "   "); await f.press("确认执行检查"); await f.press("提交检查"); assert.equal(f.count("invoke"), 0);
    await f.input("检查说明", "x".repeat(13)); await f.press("提交检查"); assert.equal(f.count("invoke"), 0);
    await f.input("检查说明", "有效"); await f.press("确认执行检查"); await f.press("提交检查"); assert.equal(f.count("invoke"), 0);
    await f.press("确认执行检查"); await f.press("提交检查"); assert.equal(f.count("invoke"), 1);
  } finally { f.dispose(); }
});

test("pending and consumed cards suppress every action, duplicate taps and refresh until settlement", async () => {
  const wait = deferred(), second = card({ viewId: "view-2", token: "lease-2", title: "另一卡片", actions: [{ actionId: "other", label: "另一操作" }] });
  const first = card({ actions: [{ actionId: "check", label: "提交检查" }, { actionId: "other", label: "同卡另一操作" }] });
  const f = fixture({ pluginInteractions: async () => ({ views: [first, second] }), invokePluginInteraction: args => { f.calls.push(["invoke", args]); return wait.promise; } });
  try { await f.flush(); const captured = f.find("提交检查").props.onPress; captured(); captured(); await f.flush(); assert.equal(f.count("invoke"), 1);
    for (const label of ["刷新卡片", "提交检查", "同卡另一操作", "另一操作"]) assert.equal(f.find(label).props.disabled, true);
    wait.resolve({ status: "unknown", effects: [] }); await f.flush(); assert.match(f.visible(), /结果未知/); assert.equal(f.find("提交检查").props.disabled, true); assert.equal(f.find("另一操作").props.disabled, false);
    captured(); await f.flush(); assert.equal(f.count("invoke"), 1);
    f.client.pluginInteractions = async () => ({ views: [card({ viewId: "new-view", token: "new-lease" })] }); await f.press("刷新卡片"); assert.equal(f.find("提交检查").props.disabled, false);
  } finally { f.dispose(); }
});

test("live owner retirement clears cards and denies stale captured actions after A→B→A", async () => {
  const f = fixture();
  try { await f.flush(); const original = f.owner, stale = f.find("提交检查").props.onPress;
    await f.setOwner({ ...original, scope: "other-host" }); await f.setOwner(original); assert.doesNotMatch(f.visible(), /服务检查/);
    stale(); await f.flush(); assert.equal(f.count("invoke"), 0); await f.press("刷新卡片"); assert.match(f.visible(), /服务检查/);
  } finally { f.dispose(); }
});

test("background and unmount retire late results; the sheet removes all live subscriptions", async () => {
  for (const retire of ["background", "close"]) {
    const wait = deferred(), f = fixture({ invokePluginInteraction: args => { f.calls.push(["invoke", args]); return wait.promise; } });
    try { await f.flush(); await f.press("提交检查"); if (retire === "background") { await f.background("inactive"); await f.background("active"); } else await f.press("关闭");
      wait.resolve({ status: "completed", effects: [{ type: "insert", text: "late draft" }, { type: "copy", text: "late clipboard" }] }); await f.flush();
      assert.deepEqual(f.applied, []); assert.equal(f.count("invoke"), 1); assert.equal(f.count("cancel"), 1);
    } finally { f.dispose(); }
  }
});

test("a close tap retires native effects and cancels the handler synchronously before the parent closes", async () => {
  const wait = deferred(); let retired = 0, beforeClose, parentCalled = false;
  const f = fixture({ invokePluginInteraction: args => { f.calls.push(["invoke", args]); return wait.promise; } }, {
    retireEffects: () => { retired++; },
    onClose: () => { parentCalled = true; assert.equal(retired, beforeClose + 1); assert.equal(f.count("cancel"), 1); },
  });
  try { await f.flush(); await f.press("提交检查"); beforeClose = retired;
    f.find("关闭面板").props.onPress(); assert.equal(parentCalled, true); assert.equal(f.count("cancel"), 1);
    // No render or effect cleanup has happened between the close tap and these assertions.
    wait.resolve({ status: "completed", effects: [{ type: "copy", text: "late" }, { type: "insert", text: "late" }] });
    await f.flush(); assert.deepEqual(f.applied, []); assert.equal(f.count("cancel"), 1);
  } finally { f.dispose(); }
});

test("closing an untouched card best-effort cancels its exact lease once", async () => {
  const f = fixture(); await f.flush(); await f.press("关闭面板"); assert.deepEqual(f.calls.find(call => call[0] === "cancel")[1], { sessionId: "session-1", viewId: "view-1", token: "lease-1" });
  assert.equal(f.count("cancel"), 1); f.dispose(); assert.equal(f.count("cancel"), 1);
});

test("background-mounted sheet never silently loads until the user explicitly refreshes in foreground", async () => {
  const f = fixture({}, { appState: "background" });
  try { await f.flush(); assert.equal(f.count("list"), 0); await f.background("active"); assert.equal(f.count("list"), 0); await f.press("刷新卡片"); assert.equal(f.count("list"), 1); } finally { f.dispose(); }
});

/** Real host management/detail/settings components and shared grip; native leaves are stubbed. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
import { reorderHostIds } from "../src/ui/codex/host-organization.ts";
const root = new URL("../src/", import.meta.url);
const managementUrl = new URL("screens/HostSettingsScreen.tsx", root).href;
const detailUrl = new URL("screens/HostDetailScreen.tsx", root).href;
const settingsUrl = new URL("screens/SettingsScreen.tsx", root).href;
const gripUrl = new URL("ui/codex/useLongPressDrag.ts", root).href;
const screens = [managementUrl, detailUrl, settingsUrl];
const stub = "host-management-test:leaves", jsx = "host-management-test:jsx";
const key = "__hostManagementTest";
const real = new Set(["../store/logic.ts", "../contracts/host.ts", "../version.ts", "../ui/codex/host-organization.ts", "../ui/codex/useLongPressDrag.ts"]);
registerHooks({
  resolve(specifier, context, next) {
    if ([...screens, gripUrl].includes(context.parentURL)) {
      if (specifier === "react/jsx-runtime") return { url: jsx, shortCircuit: true };
      if (!real.has(specifier)) return { url: stub, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (screens.includes(url)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: new URL(url).pathname, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText };
    if (url === jsx) return { format: "module", shortCircuit: true, source: 'export const jsx=(type,props,key)=>({type,props:props??{},key});export const jsxs=jsx;export const Fragment="Fragment";' };
    if (url === stub) return { format: "module", shortCircuit: true, source: `
      const r=()=>globalThis.${key};
      export const useRef=value=>r().useRef(value),useState=value=>r().useState(value),useMemo=(factory,deps)=>r().useMemo(factory,deps),
        useCallback=(fn,deps)=>r().useMemo(()=>fn,deps),useEffect=(effect,deps)=>r().useEffect(effect,deps);
      export const useAppStore=selector=>selector(r().state),useAppStoreApi=()=>r().store,useCodexColors=()=>r().colors,useNow=()=>1761600000000;
      export const useTheme=()=>({settings:{mode:"dark",fontScale:"standard",simplifiedShadows:false},setMode(){},setFontScale(){},setSimplifiedShadows(){}});
      export const Animated={Value:class{constructor(value){this.value=value}setValue(value){this.value=value}},View:"Animated.View"};
      export const PanResponder={create:config=>{r().responders++;return{panHandlers:{onStartShouldSetResponder:config.onStartShouldSetPanResponder,
        onResponderGrant:config.onPanResponderGrant,onResponderStart:config.onPanResponderStart,onResponderMove:config.onPanResponderMove,
        onResponderRelease:config.onPanResponderRelease,onResponderTerminate:config.onPanResponderTerminate,onResponderTerminationRequest:config.onPanResponderTerminationRequest}}}};
      export const Pressable="Pressable",ScrollView="ScrollView",Switch="Switch",Text="Text",TextInput="TextInput",View="View",StatusBar={currentHeight:24};
      export const ChevronLeftIcon="ChevronLeftIcon",ChevronRightIcon="ChevronRightIcon",DotIcon="DotIcon",GripIcon="GripIcon",LaptopIcon="LaptopIcon",PlusIcon="PlusIcon";
      export const ActionButton="ActionButton",Badge="Badge",Card="Card",CodexSheet="CodexSheet",ConfirmSheet="ConfirmSheet",ToastHost="ToastHost",
        NeuSegmented="NeuSegmented",NeuSwitch="NeuSwitch",AgentPresetSettings="AgentPresetSettings",DeviceToolsCard="DeviceToolsCard",AppUpdateCard="AppUpdateCard",DiagnosticsCard="DiagnosticsCard",TailnetCard="TailnetCard",BackgroundGuideCard="BackgroundGuideCard",PlatformAccountCard="PlatformAccountCard";
      export const text=(fontSize,options={})=>({fontSize,...options});
      export {metrics} from ${JSON.stringify(new URL("ui/codex/palette.ts", root).href)};
    ` };
    return next(url, context);
  },
});
const { HostSettingsScreen } = await import(managementUrl);
const { HostDetailScreen } = await import(detailUrl);
const { SettingsScreen } = await import(settingsUrl);
const { DRAG_HOLD_MS } = await import(gripUrl);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const binding = (hostId, patch = {}) => ({ hostId, bindingId: `binding-${hostId}`, hostName: `Computer ${hostId}`, platform: "windows", addedAt: 1761000000000,
  wsUrl: "wss://computer.test", tlsFp: "fingerprint", ...patch });
const host = (hostId, patch = {}, extra = {}) => ({ binding: binding(hostId, patch), online: false, revoked: false, ...extra });
const at = (pageY, touches = 1) => ({ nativeEvent: { pageY, touches: Array.from({ length: touches }, () => ({ pageY })) } });
const gesture = dy => ({ dy, dx: 0, numberActiveTouches: 1, y0: 300, moveY: 300 + dy });
const sameDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
function nodes(tree, predicate, out = []) {
  if (Array.isArray(tree)) { tree.forEach(child => nodes(child, predicate, out)); return out; }
  if (tree === null || tree === undefined || typeof tree !== "object") return out;
  if (predicate(tree)) out.push(tree);
  nodes(tree.props?.children, predicate, out); return out;
}
const style = value => Array.isArray(value) ? Object.assign({}, ...value.map(style)) : value ?? {};
function textContent(tree) {
  if (Array.isArray(tree)) return tree.map(textContent).join(" ");
  if (tree !== null && typeof tree === "object") return textContent(tree.props?.children);
  return typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
}
function fixture(t, { page = "management", hostId = "a", patch = {} } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const instances = new Map(), effects = [], measured = new Set(); let activeInstance, dirty = false, disposed = false;
  const calls = { navigate: [], back: 0, visibility: [], reorder: [], pairing: [], toasts: [], forget: [], rename: [], scroll: [] };
  const noop = async () => true;
  const r = {
    colors: codexColors("dark"), responders: 0, rows: new Map(), tree: null,
    state: { deps: {}, hosts: [host("a"), host("b", { hidden: true }), host("c")], currentHostId: "a", phase: { kind: "ready", generation: 1, hostBootId: "boot" },
      routes: [{ name: page === "detail" ? "host_detail" : "host_settings", hostId }], reconnecting: false,
      selfCheck: { running: false, results: [] }, notifications: { supported: false, hosts: [], permissionGranted: false }, notificationSettingsBusy: [],
      navigate: route => calls.navigate.push(route), back: () => calls.back++, startPairingFlow: (...args) => calls.pairing.push(args), showToast: (...args) => calls.toasts.push(args),
      retryNow: noop, disconnect: noop, selectHost: noop, setPreferredTransport: noop, setHostGateway: noop, runSelfCheck: noop,
      setHostNotificationPreferences: noop, requestNotificationPermission: noop, openNotificationSettings: noop, openBackgroundSettings: noop,
      setHostVisibility: async (id, visible) => { calls.visibility.push([id, visible]); r.update({ hosts: r.state.hosts.map(row => row.binding.hostId === id ? { ...row, binding: { ...row.binding, hidden: !visible } } : row) }); return true; },
      reorderHost: async (id, before) => { calls.reorder.push([id, before]); const order = reorderHostIds(r.state.hosts.map(row => row.binding.hostId), id, before);
        r.update({ hosts: order.map(id => r.state.hosts.find(row => row.binding.hostId === id)) }); return true; },
      forgetHost: async id => { calls.forget.push(id); r.update({ hosts: r.state.hosts.filter(row => row.binding.hostId !== id) }); },
      renameHost: async (id, name) => { calls.rename.push([id, name]); return true; },
      ...patch,
    },
    store: { getState: () => r.state },
    scrollRef: { scrollTo: options => calls.scroll.push(options), measureInWindow: done => done(0, 100, 400, 600) },
    enter(id, render) {
      const previous = activeInstance;
      let value = instances.get(id); if (!value) { value = { slots: [], cursor: 0, alive: true }; instances.set(id, value); }
      value.cursor = 0; activeInstance = value; const result = render(); activeInstance = previous; return result;
    },
    useRef(initial) { const index = activeInstance.cursor++; if (!(index in activeInstance.slots)) activeInstance.slots[index] = { current: initial }; return activeInstance.slots[index]; },
    useState(initial) {
      const target = activeInstance, index = target.cursor++;
      if (!(index in target.slots)) target.slots[index] = { value: typeof initial === "function" ? initial() : initial };
      return [target.slots[index].value, next => { assert.equal(target.alive, true, "no component state write after unmount");
        const value = typeof next === "function" ? next(target.slots[index].value) : next;
        if (!Object.is(value, target.slots[index].value)) { target.slots[index].value = value; dirty = true; } }];
    },
    useMemo(factory, deps) { const index = activeInstance.cursor++; if (!(index in activeInstance.slots) || !sameDeps(activeInstance.slots[index].deps, deps)) activeInstance.slots[index] = { value: factory(), deps }; return activeInstance.slots[index].value; },
    useEffect(effect, deps) {
      const target = activeInstance, index = target.cursor++;
      if (!(index in target.slots) || !sameDeps(target.slots[index].deps, deps)) {
        const previous = target.slots[index]; target.slots[index] = { deps, cleanup: previous?.cleanup };
        effects.push(() => { target.slots[index].cleanup?.(); target.slots[index].cleanup = effect(); });
      }
    },
    expand(node) {
      if (Array.isArray(node)) return node.map(child => r.expand(child));
      if (node === null || node === undefined || typeof node !== "object") return node;
      if (typeof node.type === "function") {
        const id = String(node.key ?? node.type.name);
        const tree = r.enter(`row:${id}`, () => r.expand(node.type(node.props)));
        r.rows.set(node.props.row.binding.hostId, { props: node.props, tree, identity: `row:${id}` }); return tree;
      }
      const result = { ...node, props: { ...node.props, children: r.expand(node.props?.children) } };
      if (result.type === "ScrollView" && result.props.ref) result.props.ref.current = r.scrollRef;
      return result;
    },
    render() {
      globalThis[key] = r; dirty = false; r.rows.clear();
      r.tree = r.enter("screen", () => r.expand(page === "detail" ? HostDetailScreen({ hostId }) : page === "settings" ? SettingsScreen() : HostSettingsScreen()));
      for (const [id, value] of instances) if (id.startsWith("row:") && ![...r.rows.values()].some(row => row.identity === id)) {
        value.alive = false; value.slots.forEach(slot => slot?.cleanup?.()); instances.delete(id);
      }
      while (effects.length) effects.shift()();
      for (const [id, row] of r.rows) if (!measured.has(row.identity)) { measured.add(row.identity); row.tree.props.onLayout({ nativeEvent: { layout: { x: 0, y: row.props.index * 112, width: 400, height: 100 } } }); }
      if (!measured.has("viewport")) { measured.add("viewport"); r.scroll?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 100, width: 400, height: 600 } } }); r.scroll?.props.onContentSizeChange?.(400, 2000); }
    },
    flush() { let count = 0; do { r.render(); assert.ok(++count < 30, "hook effects settle"); } while (dirty && !disposed); },
    update(patch) { r.state = { ...r.state, ...patch }; dirty = true; },
    get scroll() { return nodes(r.tree, node => node.type === "ScrollView")[0]; },
    find(type, predicate = () => true) { return nodes(r.tree, node => node.type === type && predicate(node.props))[0]; },
    grip(id) { return nodes(r.rows.get(id).tree, node => node.type === "View" && typeof node.props.onResponderGrant === "function")[0].props; },
    shift(id) { const value = style(r.rows.get(id).tree.props.style).transform[0].translateY; return typeof value === "number" ? value : value.value; },
    grant(id, y = 300) { r.grip(id).onResponderGrant(at(y), gesture(0)); r.flush(); },
    move(id, y) { r.grip(id).onResponderMove(at(y), gesture(y - 300)); r.flush(); },
    release(id, y = 300) { r.grip(id).onResponderRelease(at(y, 0), { ...gesture(y - 300), numberActiveTouches: 0 }); r.flush(); },
    advance(ms = DRAG_HOLD_MS) { t.mock.timers.tick(ms); r.flush(); },
    async settle() { for (let index = 0; index < 8; index++) { await Promise.resolve(); if (!disposed) r.flush(); } },
    dispose() { if (disposed) return; disposed = true; for (const [, value] of [...instances].reverse()) { value.alive = false; value.slots.forEach(slot => slot?.cleanup?.()); } },
  };
  r.flush(); t.after(() => r.dispose()); return { r, calls };
}

test("management lists all paired computers including hidden rows and visibility toggles never open details", async t => {
  const { r, calls } = fixture(t);
  assert.match(textContent(r.tree), /电脑管理/);
  assert.deepEqual([...r.rows.keys()], ["a", "b", "c"]);
  const hidden = r.find("Switch", props => props.accessibilityLabel.endsWith("Computer b"));
  assert.equal(hidden.props.value, false);
  await hidden.props.onValueChange(true); await r.settle();
  assert.deepEqual(calls.visibility, [["b", true]]);
  assert.deepEqual(calls.navigate, []);
  assert.equal(r.state.hosts[1].binding.hidden, false);
  r.find("Pressable", props => props.accessibilityLabel === "查看电脑 Computer b 详情").props.onPress();
  assert.deepEqual(calls.navigate, [{ name: "host_detail", hostId: "b" }]);
  r.find("Pressable", props => props.accessibilityLabel === "添加新电脑").props.onPress();
  assert.deepEqual(calls.pairing, [["scan"]]);
});

test("management distinguishes current, online, unconnected, hidden and revoked computers without hiding their switches", t => {
  const { r } = fixture(t, { patch: { hosts: [host("a"), host("b", { hidden: true }, { online: true }), host("c"), host("revoked", {}, { revoked: true })] } });
  assert.ok(nodes(r.rows.get("a").tree, node => node.type === "Badge" && node.props.label === "当前控制").length > 0);
  assert.ok(nodes(r.rows.get("b").tree, node => node.type === "Badge" && node.props.label === "已隐藏").length > 0);
  assert.match(textContent(r.rows.get("b").tree), /在线/);
  assert.match(textContent(r.rows.get("c").tree), /未连接/);
  assert.match(textContent(r.rows.get("revoked").tree), /已吊销/);
  assert.equal(nodes(r.tree, node => node.type === "Switch").length, 4);
});

test("hidden computers still reorder: measured displacement and final release save one correct before id", async t => {
  const { r, calls } = fixture(t); const count = r.responders;
  r.grant("a"); r.advance(); r.move("a", 420);
  assert.equal(r.scroll.props.scrollEnabled, false);
  assert.equal(r.shift("a"), 120); assert.equal(r.shift("b"), -112);
  r.release("a", 420); await r.settle();
  assert.deepEqual(calls.reorder, [["a", "c"]]);
  assert.deepEqual(r.state.hosts.map(row => row.binding.hostId), ["b", "a", "c"]);
  assert.equal(r.scroll.props.scrollEnabled, true);
  assert.equal(r.responders, count);
});

for (const change of ["pairing", "order", "remove"]) {
  test(`${change} changes cancel the held snapshot without submitting to a replacement computer`, async t => {
    const { r, calls } = fixture(t);
    r.grant("a"); r.advance(); r.move("a", 420); const oldGrip = r.grip("a");
    const hosts = change === "pairing" ? [host("a", { bindingId: "replacement" }), host("b"), host("c")]
      : change === "order" ? [host("b"), host("a"), host("c")] : [host("b"), host("c")];
    r.update({ hosts }); r.flush(); oldGrip.onResponderRelease(at(520, 0), gesture(220)); await r.settle();
    assert.deepEqual(calls.reorder, []); assert.equal(r.scroll.props.scrollEnabled, true);
  });
}

test("saving locks the next gesture, shows the pending order, and false result restores original rows", async t => {
  const save = deferred(); const { r, calls } = fixture(t);
  r.state.reorderHost = async (...args) => { calls.reorder.push(args); return save.promise; };
  r.flush(); r.grant("a"); r.advance(); r.move("a", 420); r.release("a", 420); await r.settle();
  assert.deepEqual([...r.rows.keys()], ["b", "a", "c"]);
  assert.match(textContent(r.tree), /正在保存顺序/);
  assert.ok([...r.rows.values()].every(row => !row.props.draggable));
  r.grant("b"); r.advance(); r.release("b", 520); await r.settle(); assert.equal(calls.reorder.length, 1);
  save.resolve(false); await r.settle(); assert.deepEqual([...r.rows.keys()], ["a", "b", "c"]);
  assert.ok(calls.toasts.some(([message]) => /未保存|恢复/.test(message)));
});

test("visibility saving is isolated, disabled until settled, and does not affect current connection", async t => {
  const save = deferred(); const { r, calls } = fixture(t);
  r.state.setHostVisibility = async (...args) => { calls.visibility.push(args); return save.promise; }; r.flush();
  const toggle = r.find("Switch", props => props.accessibilityLabel.endsWith("Computer a")).props;
  toggle.onValueChange(false); r.flush(); toggle.onValueChange(false);
  assert.equal(r.find("Switch", props => props.accessibilityLabel.endsWith("Computer a")).props.disabled, true);
  assert.equal(r.find("Switch", props => props.accessibilityLabel.endsWith("Computer b")).props.disabled, false);
  assert.deepEqual(calls.visibility, [["a", false]]); assert.equal(r.state.phase.kind, "ready"); assert.deepEqual(calls.navigate, []);
  save.resolve(false); await r.settle(); assert.equal(r.find("Switch", props => props.accessibilityLabel.endsWith("Computer a")).props.value, true);
});

test("edge scrolling follows a stationary pointer and release commits using scroll offset", async t => {
  const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const { r, calls } = fixture(t, { patch: { hosts: ids.map(id => host(id)) } });
  r.grant("a"); r.advance(); r.move("a", 680); const initial = r.shift("a");
  r.advance(192); assert.ok(calls.scroll.length > 0); assert.ok(r.shift("a") > initial);
  const target = r.rows.get("a").props.drag.targetIndex, follower = ids.filter(id => id !== "a")[target];
  r.release("a", 680); await r.settle(); assert.deepEqual(calls.reorder, [["a", follower]]);
  const count = calls.scroll.length; r.advance(192); assert.equal(calls.scroll.length, count);
});

test("native scroll events with viewport measurements adjust the held drop slot", async t => {
  const { r, calls } = fixture(t); r.grant("a"); r.advance(); r.move("a", 410);
  r.scroll.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 120 }, layoutMeasurement: { width: 400, height: 600 }, contentSize: { width: 400, height: 2000 } } });
  r.flush(); assert.equal(r.shift("a"), 230);
  r.release("a", 410); await r.settle(); assert.deepEqual(calls.reorder, [["a", undefined]]);
});

test("wrapped computer rows freeze measured heights and make neighbours yield the source pitch", async t => {
  const { r, calls } = fixture(t);
  for (const [id, height] of [["a", 140], ["b", 80], ["c", 100]]) r.rows.get(id).tree.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height } } });
  r.flush(); r.grant("a"); r.advance(); r.move("a", 425);
  assert.equal(r.shift("b"), -152);
  r.rows.get("a").tree.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 60 } } });
  r.move("a", 425); assert.equal(r.shift("b"), -152, "active snapshot must retain the source's original measured pitch");
  r.release("a", 425); await r.settle(); assert.deepEqual(calls.reorder, [["a", "c"]]);
});

test("a stale visibility switch callback cannot modify a re-paired binding", async t => {
  const { r, calls } = fixture(t); const toggle = r.find("Switch", props => props.accessibilityLabel.endsWith("Computer a")).props.onValueChange;
  r.update({ hosts: [host("a", { bindingId: "replacement" }), host("b")] }); r.flush();
  toggle(false); await r.settle(); assert.deepEqual(calls.visibility, []);
});

test("unmount cancels an active edge-scrolling grip without stale saves or state writes", t => {
  const { r, calls } = fixture(t); r.grant("a"); r.advance(); r.move("a", 680); r.advance(64);
  const count = calls.scroll.length, oldGrip = r.grip("a"); r.dispose(); t.mock.timers.tick(320);
  oldGrip.onResponderRelease(at(680, 0), gesture(380)); assert.equal(calls.scroll.length, count); assert.deepEqual(calls.reorder, []);
});

test("settings offers phone permissions without standalone pairing or manual network login", t => {
  const { r, calls } = fixture(t, { page: "settings", patch: { deps: { tailnet: {} } } });
  assert.equal(r.find("Pressable", props => props.accessibilityLabel === "进入电脑管理"), undefined);
  assert.equal(r.find("TailnetCard"), undefined);
  r.find("Pressable", props => props.accessibilityLabel === "进入手机能力与授权").props.onPress();
  assert.deepEqual(calls.navigate, [{ name: "device_control" }]);
});

test("settings renders the platform account entry only when configured", t => {
  const { r } = fixture(t, { page: "settings" });
  assert.equal(r.find("PlatformAccountCard"), undefined);
  const platformAccount = {};
  r.update({ deps: { platformAccount } });
  r.flush();
  assert.equal(r.find("PlatformAccountCard").props.client, platformAccount);
});

test("detail uses successful lastSeenAt and keeps current-host error history out of another computer's view", t => {
  const { r } = fixture(t, { page: "detail", hostId: "b", patch: { hosts: [host("a"), host("b", { lastSeenAt: 1761599940000 })], lastConnectError: "OTHER-COMPUTER-ERROR" } });
  assert.match(textContent(r.tree), /最近成功连接/); assert.match(textContent(r.tree), /1 分钟前/);
  assert.match(textContent(r.tree), /只保存在本手机/); assert.ok(!textContent(r.tree).includes("OTHER-COMPUTER-ERROR"));
});

for (const result of ["success", "storage failure", "throws", "repaired binding"]) {
  test(`forget ${result} only leaves details after the expected local pairing is confirmed absent`, async t => {
    const { r, calls } = fixture(t, { page: "detail" }); const gate = deferred();
    r.state.forgetHost = async id => { calls.forget.push(id); await gate.promise;
      if (result === "throws") throw new Error("storage unavailable");
      if (result === "success") r.update({ hosts: r.state.hosts.filter(row => row.binding.hostId !== id) });
    }; r.flush();
    r.find("ActionButton", props => props.label === "忘记此电脑（仅本手机）").props.onPress(); r.flush();
    const sheet = r.find("ConfirmSheet", props => props.visible);
    assert.match(sheet.props.message, /当前电脑将断开连接/); assert.match(sheet.props.message, /不会吊销电脑端/);
    const pending = sheet.props.onConfirm(); r.flush(); assert.equal(calls.back, 0);
    if (result === "repaired binding") r.update({ hosts: [host("a", { bindingId: "replacement" }), host("b")] });
    gate.resolve(); await pending; await r.settle(); assert.equal(calls.back, result === "success" ? 1 : 0);
  });
}

test("cancelled forget confirmation and stale rename callbacks cannot change pairing preferences", async t => {
  const { r, calls } = fixture(t, { page: "detail" });
  r.find("ActionButton", props => props.label === "忘记此电脑（仅本手机）").props.onPress(); r.flush();
  const forget = r.find("ConfirmSheet", props => props.visible).props;
  forget.onClose(); r.flush(); await forget.onConfirm();
  assert.deepEqual(calls.forget, []);
  r.find("ActionButton", props => props.label === "修改名称").props.onPress(); r.flush();
  const save = r.find("ActionButton", props => props.label === "保存").props.onPress;
  r.update({ hosts: [host("a", { bindingId: "replacement" }), host("b")] }); r.flush();
  await save(); assert.deepEqual(calls.rename, []);
});

test("a stale forget confirmation after re-pairing never deletes the replacement binding", async t => {
  const { r, calls } = fixture(t, { page: "detail" });
  r.find("ActionButton", props => props.label === "忘记此电脑（仅本手机）").props.onPress(); r.flush();
  const confirm = r.find("ConfirmSheet", props => props.visible).props.onConfirm;
  r.update({ hosts: [host("a", { bindingId: "replacement" }), host("b")] }); r.flush();
  await confirm(); await r.settle(); assert.deepEqual(calls.forget, []); assert.equal(calls.back, 0);
});

for (const change of ["unchanged", "cancel", "switch", "re-pair"]) {
  test(`disconnect confirmation ${change} acts only on the original current pairing`, async t => {
    const disconnected = [];
    const { r } = fixture(t, { page: "detail", patch: { disconnect: async () => { disconnected.push(true); } } });
    assert.ok(r.find("ToastHost"), "detail errors have a visible toast host");
    r.find("ActionButton", props => props.label === "断开连接").props.onPress(); r.flush();
    const confirmation = r.find("ConfirmSheet", props => props.visible).props;
    if (change === "cancel") confirmation.onClose();
    if (change === "switch") r.update({ currentHostId: "b" });
    if (change === "re-pair") r.update({ hosts: [host("a", { bindingId: "replacement" }), host("b")] });
    r.flush();
    confirmation.onConfirm(); await r.settle();
    assert.equal(disconnected.length, change === "unchanged" ? 1 : 0);
  });
}

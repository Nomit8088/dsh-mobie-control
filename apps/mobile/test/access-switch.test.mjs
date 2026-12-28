import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import test from "node:test";
import { ACTIVE_KEY, initializeManaged, moveActive, parseActive, recoverActive } from "../src/access/active.ts";
import { createAccessManager, managedPending, pauseManaged, SwitchBlocked } from "../src/access/manager.ts";
import { readAccess, stageProfile } from "../src/access/startup.ts";
import { ACCESS_KEY } from "../src/agent/install-inspection.ts";

const a = `workbench:${"1".repeat(32)}`, b = `workbench:${"2".repeat(32)}`;
const active = (activeId = a, revision = 1) => ({ schema: 1, activeId, revision, intent: null });
const json = JSON.stringify;
function gate(initial = active()) {
  let raw = initial && json(initial);
  const events = [];
  const native = {
    async inspectInstall() { return { state: "absent", records: raw ? { [ACTIVE_KEY]: raw } : {} }; },
    async readPlatformPreset() { return json({ schema: 1, kind: "none" }); },
    async compareAndSetActive(expected, next) {
      if (raw !== expected) throw new Error("conflict");
      raw = next;
      const state = parseActive(raw);
      events.push(state.intent?.phase ?? "committed");
    },
    async retireAccess(expected) { assert.equal(expected, raw); events.push("close native"); },
  };
  return { native, events, get: () => raw && JSON.parse(raw), set: next => { raw = json(next); } };
}

test("switch freezes, closes JS and native runtime, and commits one revision without deleting either identity", async () => {
  const f = gate();
  await moveActive(f.native, active(), b, async () => { f.events.push("close JS"); });
  assert.deepEqual(f.events, ["freezing", "close JS", "close native", "retired", "activated", "committed"]);
  assert.deepEqual(f.get(), active(b, 2));
  assert.equal(await moveActive(f.native, f.get(), b, () => assert.fail("unchanged")), false);
  await assert.rejects(moveActive(f.native, active(), null, () => assert.fail("stale")));
  assert.deepEqual(f.get(), active(b, 2));
});

test("each crash phase recovers only the saved destination and rechecks native closure", async () => {
  for (const failure of ["freezing", "retired", "activated", "committed"]) {
    const f = gate();
    const interrupted = { ...f.native, async compareAndSetActive(old, next) {
      await f.native.compareAndSetActive(old, next);
      if (f.events.at(-1) === failure) throw new Error("process interrupted");
    } };
    await assert.rejects(moveActive(interrupted, active(), b, () => {}));
    f.events.length = 0;
    const launch = await readAccess(f.native);
    if (failure !== "committed") {
      assert.equal(launch.kind, "recover");
      await recoverActive(f.native, launch.active);
      assert.equal(f.events[0], "close native");
    } else assert.equal(launch.kind, "personal");
    assert.deepEqual(f.get(), active(b, 2));
    assert.equal((await readAccess(f.native)).keyRef, b.slice(10));
  }
});

test("a failed shutdown cannot publish another target or allow a second selection", async () => {
  for (const failing of ["JS", "native"]) {
    const f = gate();
    const fail = () => { throw new Error("not stopped"); };
    if (failing === "native") f.native.retireAccess = fail;
    await assert.rejects(moveActive(f.native, active(), null, failing === "JS" ? fail : () => {}));
    assert.equal(f.get().intent.phase, "freezing");
    assert.equal(f.get().activeId, a);
    await assert.rejects(readAccess(f.native, { kind: "preset" }));
    await assert.rejects(moveActive(f.native, f.get(), b, () => {}));
  }
});

test("unknown, inconsistent, overflow or mixed switch records never enter a runtime", async () => {
  const intent = { fromId: a, toId: b, expectedRevision: 1, phase: "freezing" };
  for (const bad of [{ ...active(), extra: true }, { ...active(), schema: 2 }, active("other"), active("workbench:invalid"),
    active(a, -1), active(a, 1.2), active(a, Number.MAX_SAFE_INTEGER + 1), { ...active(), intent: { ...intent, fromId: b } },
    { ...active(), intent: { ...intent, expectedRevision: 2 } }, { ...active(), intent: { ...intent, phase: "activated" } },
    { ...active(), intent: { ...intent, phase: "stale" } }, { ...active(), intent: { ...intent, toId: a } }]) {
    const f = gate(bad);
    await assert.rejects(readAccess(f.native), /已保留原数据/);
    assert.deepEqual(f.events, []);
  }
  const f = gate(active(a, Number.MAX_SAFE_INTEGER));
  await assert.rejects(moveActive(f.native, f.get(), b, () => {}));
  assert.deepEqual(f.events, []);
  await assert.rejects(readAccess(gate(active("managed")).native), /已保留原数据/);
});

test("managed migration and first personal selection are explicit, and idle never picks the first binding", async () => {
  const managed = gate(null);
  assert.deepEqual(await initializeManaged(managed.native), active("managed"));
  assert.deepEqual(managed.events, ["committed"]);
  const f = gate(null);
  assert.equal((await readAccess(f.native)).kind, "choose");
  assert.deepEqual(f.events, []);
  await moveActive(f.native, null, b, () => {});
  assert.deepEqual(f.get(), active(b));
  await moveActive(f.native, f.get(), null, () => {});
  assert.deepEqual(f.get(), active(null, 2));
  assert.equal((await readAccess(f.native)).kind, "choose");
});

test("pending summary includes work, doubtful replies and Bot turns but never terminal items or drafts", () => {
  const summary = managedPending({
    platformBusiness: { getSnapshot: () => ({ sessions: [{ running: true }, { running: false }],
      pendingSettlements: { a: { status: "closed-unconfirmed" }, b: { status: "settled" }, c: { status: "submitted" } } }) },
    botStore: { getSnapshot: () => ({ active: { inFlightRequest: {}, streaming: {} } }) },
    platformOutbox: { getSnapshot: () => ({ totalItems: 8 }) },
  });
  assert.equal(summary, 4);
});

test("switch checks the exact binding and rejects stale controls before retiring any environment", async () => {
  const f = gate();
  const manager = createAccessManager(f.native, active(), false);
  await assert.rejects(manager.switchTo(b, () => assert.fail("missing target")));
  await assert.rejects(manager.switchTo("managed", () => assert.fail("no verified managed source")));
  assert.deepEqual(f.events, []);
  f.set(active(b, 2));
  await assert.rejects(manager.switchTo(null, () => assert.fail("late control")));
  assert.deepEqual(f.events, []);
});

test("managed pause releases local resources without logout, revocation or remote turn cancellation", async () => {
  const calls = [];
  const mark = key => () => calls.push(key);
  const forbidden = () => assert.fail("switch cannot clear another authority");
  const deps = {
    platformAccount: { bumpConnection: mark("generation"), bumpTask: mark("task"), logout: forbidden },
    platformOverlay: { setForeground: mark("overlay"), setBackgroundRetention: mark("overlay retention"), invalidate: forbidden },
    platformComputers: { setForeground: mark("computers"), setBackgroundRetention: mark("computer retention") },
    platformBusiness: { setForeground: mark("business"), invalidateConnections: mark("connections") },
    platformBackground: { setForeground: mark("service"), invalidate: mark("holds") },
    platformPush: { setForeground: mark("push"), invalidate: forbidden },
    botStore: { setForeground: mark("bot"), closeBot: mark("bot connection"), invalidate: forbidden },
    localAssistant: { cancel: forbidden }, crypto: { deleteIdentity: forbidden }, platformOutbox: { retireLogin: forbidden },
  };
  pauseManaged(deps, mark("network"));
  for (const event of ["generation", "task", "network", "holds", "bot connection", "push", "connections", "overlay retention", "computer retention"]) {
    assert.ok(calls.includes(event), event);
  }
});

test("same-name targets are isolated by exact key and late taps cannot activate a second connection", async () => {
  const f = gate();
  const bytes = n => randomBytes(n).toString("base64url");
  const rows = [a, b].map(id => ({ kind: "workbench", keyRef: id.slice(10), targetId: bytes(16),
    signKey: bytes(32), pin: bytes(32), endpoint: "wss://192.168.1.23:5000/personal/pair/v1", bindingId: bytes(16),
    deviceKey: bytes(32), name: "工作电脑", scopeHash: bytes(32), grantRev: 1 }));
  Object.assign(f.native, {
    listPersonalBindings: async () => rows.map(r => r.keyRef),
    getPersonalBinding: async key => json(rows.find(r => r.keyRef === key)),
    getPersonalIdentity: async keyRef => ({ keyRef, publicKeyB64url: rows.find(r => r.keyRef === keyRef).deviceKey }),
    personalStorageGet: async () => null,
  });
  const manager = createAccessManager(f.native, active(), false);
  assert.deepEqual((await manager.list()).map(t => t.id), [a, b]);
  assert.equal(await manager.pending(), 0);
  const switching = manager.switchTo(b, async () => f.events.push("stop A"));
  await assert.rejects(manager.switchTo(null));
  await switching;
  assert.deepEqual(f.get(), active(b, 2));
  assert.equal(f.events.filter(event => event === "stop A").length, 1);
  await assert.rejects(manager.switchTo(a));
});

test("an independent Bot binding is never opened as a workbench and is recoverable after explicit local removal", async () => {
  const f = gate(null);
  const keyRef = "f".repeat(32), id = `bot:${keyRef}`;
  const bytes = n => randomBytes(n).toString("base64url");
  const binding = { kind: "bot", keyRef, targetId: bytes(16), signKey: bytes(32), pin: bytes(32),
    endpoint: "wss://192.168.1.23:5000/personal/pair/v1", bindingId: bytes(16), deviceKey: bytes(32),
    name: "工作电脑", scopeHash: bytes(32), grantRev: 1 };
  const computer = { ...binding, kind: "workbench", keyRef: a.slice(10), bindingId: bytes(16), targetId: bytes(16) };
  Object.assign(f.native, {
    listPersonalBindings: async () => [keyRef, computer.keyRef], getPersonalBinding: async ref => json(ref === keyRef ? binding : computer),
    getPersonalIdentity: async ref => ({ keyRef: ref, publicKeyB64url: binding.deviceKey }),
    personalStorageGet: async (_, key) => { assert.equal(key, "bot-operations"); return null; },
  });
  const chooser = createAccessManager(f.native, null, false);
  const targets = await chooser.list();
  assert.deepEqual(targets.map(t => t.id), [id, a]);
  assert.match(targets[0].label, /^Bot · 工作电脑/);
  assert.match(targets[1].label, /^电脑 · 工作电脑/);
  const lost = "0".repeat(32);
  f.native.listPersonalBindings = async () => [lost, keyRef, computer.keyRef, lost];
  const readBinding = f.native.getPersonalBinding;
  f.native.getPersonalBinding = async ref => {
    if (ref === lost) throw new Error("unreadable identity");
    return readBinding(ref);
  };
  const partial = await chooser.list();
  assert.deepEqual(partial.slice(0, 2), targets);
  assert.equal(partial[2].unavailable, true);
  assert.equal(partial[2].id, null);
  assert.ok(!JSON.stringify(partial).includes(lost));
  await assert.rejects(chooser.switchTo(`bot:${lost}`));
  await assert.rejects(chooser.switchTo(`workbench:${keyRef}`));
  await chooser.switchTo(id);
  const selected = await readAccess(f.native);
  assert.equal(selected.personalKind, "bot");
  assert.equal(selected.keyRef, keyRef);
  const manager = createAccessManager(f.native, selected.active, false);
  assert.equal(await manager.pending(), 0);
  f.native.getPersonalBinding = async () => null;
  await manager.switchTo(null);
  assert.equal((await readAccess(f.native)).kind, "choose");
});

test("App only leaves the removed active key and offers manual recovery after an interrupted deletion", async () => {
  const source = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  const compile = compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText + "\nreturn BootApp;", ["exports", "require"]);
  for (const unavailable of [false, true]) {
    const hooks = [], switches = [], keyRef = "e".repeat(32);
    const access = { current: `bot:${keyRef}`, async switchTo(id) { switches.push(id); } };
    const launch = { kind: "personal", personalKind: "bot", keyRef, unavailable, access };
    let cursor = 0, mount;
    const jsx = (type, props) => ({ type, props });
    const mocks = { Component: class {}, jsx, jsxs: jsx, PersonalScreen: "personal", Connections: "connections", SwitchBlocked,
      CODEX_COLORS: { dark: {} }, useTheme: () => ({ resolvedScheme: "dark", settingsLoaded: true }),
      preventAutoHideAsync: async () => {}, createSecureStore() {}, createAppDependencies: async () => launch,
      useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], value => { hooks[i] = value; }]; },
      useRef(initial) { return hooks[cursor++] ??= { current: initial }; }, useSyncExternalStore: (_, get) => get(),
      useCallback: fn => fn, useEffect(fn) { mount ??= fn; } };
    const BootApp = compile({}, () => mocks);
    const render = () => { cursor = 0; return BootApp().props.children.filter(Boolean); };
    render();
    const dispose = mount();
    await new Promise(resolve => setImmediate(resolve));
    if (unavailable) {
      const button = render().find(n => n.props.action === "连接与设备");
      assert.ok(!render().some(n => n.type === "personal"));
      button.props.onRetry();
      const sheet = render().find(n => n.type === "connections");
      assert.deepEqual(switches, []);
      await sheet.props.onSwitch(null);
    } else {
      const view = render().find(n => n.type === "personal");
      assert.equal(view.props.kind, "bot");
      assert.equal(view.props.initialKeyRef, keyRef);
      await assert.rejects(view.props.onRemoved("d".repeat(32)), SwitchBlocked);
      assert.deepEqual(switches, []);
      await view.props.onRemoved(keyRef);
    }
    assert.deepEqual(switches, [null]);
    dispose();
  }
});

test("a first platform added after personal use resumes its staged, verified choice across reload", async () => {
  const f = gate(active(null, 2));
  const preset = { schema: 1, kind: "managed", origin: "https://platform.example.com", issuer: "fixture" };
  f.native.readPlatformPreset = async () => json(preset);
  const staged = await readAccess(f.native, { kind: "preset" });
  const records = {};
  await stageProfile(staged, { get: async key => records[key] ?? null, set: async (k, v) => { records[k] = v; } });
  const inspect = f.native.inspectInstall;
  f.native.inspectInstall = async () => ({ state: "absent", records: { ...records, ...(await inspect()).records } });
  const interrupted = await readAccess(f.native);
  assert.equal(interrupted.kind, "choose");
  assert.equal(interrupted.hasManaged, true);
  await createAccessManager(f.native, interrupted.active, true).switchTo("managed");
  const restarted = await readAccess(f.native);
  assert.equal(restarted.kind, "managed");
  assert.equal(restarted.source.issuer, preset.issuer);
  assert.equal(restarted.active.revision, 3);
  assert.equal(JSON.parse(records[ACCESS_KEY]).activeId, null);
});

test("the switch sheet requires confirmation, reports pending operations and never switches on cancel", async () => {
  const source = readFileSync(new URL("../src/access/Connections.tsx", import.meta.url), "utf8");
  const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
  const state = [], effects = [], events = [];
  let cursor = 0, count;
  const jsx = (type, props) => ({ type, props });
  const mocks = { jsx, jsxs: jsx, SwitchBlocked, useCodexColors: () => ({}), useCodexFonts: () => ({}), text: () => ({}),
    metrics: { space: {} }, PersonalReleaseButton: "release", ActionButton: "button", Text: "text", View: "view", Modal: "modal", PlatformEntryPage: "page",
    useState(initial) { const i = cursor++; if (!(i in state)) state[i] = initial; return [state[i], next => { state[i] = next; }]; },
    useEffect(effect, deps) {
      const i = cursor++;
      if (state[i] && deps.every((d, j) => state[i].deps[j] === d)) return;
      effects.push(() => { state[i]?.cleanup?.(); state[i] = { deps, cleanup: effect() }; });
    },
  };
  const exports = {};
  load(exports, () => mocks);
  const props = { access: { current: a, list: async () => [{ id: a, label: "当前电脑" }, { id: b, label: "目标电脑" }],
    pending: () => new Promise(resolve => { count = resolve; }) }, personal: { pending: () => 5 },
    onSwitch: async id => { events.push(id); }, onCancel: () => events.push("cancel") };
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return node?.props ? [node, ...nodes(node.props.children)] : [];
  }
  function render() {
    cursor = 0;
    const result = nodes(exports.Connections(props));
    effects.splice(0).forEach(effect => effect());
    return result;
  }
  const button = label => render().find(n => n.props.label === label).props;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  render(); await tick();
  for (const current of ["managed", null, `bot:${"3".repeat(32)}`, a]) {
    props.access.current = current;
    assert.equal(render().some(node => node.type === "release"), !!current && current !== "managed");
  }
  assert.equal(button("当前电脑（当前）").disabled, true);
  button("目标电脑").onPress();
  assert.ok(!render().some(node => node.type === "release"));
  assert.equal(button("确认切换").disabled, true);
  const late = count;
  button("取消").onPress();
  button("目标电脑").onPress();
  render();
  late(99); await tick();
  assert.equal(button("确认切换").disabled, true);
  count(3); await tick();
  assert.ok(render().some(row => /5 项正在执行/.test(row.props.children)));
  assert.deepEqual(events, []);
  button("确认切换").onPress();
  assert.deepEqual(events, [b]);
});

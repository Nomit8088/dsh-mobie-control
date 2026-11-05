/** Execute the real schedules screen, controller, model and Codex buttons. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";

const root = new URL("../src/", import.meta.url);
const screen = new URL("screens/SchedulesScreen.tsx", root).href;
const real = new Set([screen, new URL("ui/codex/Primitives.tsx", root).href]);
const stub = "schedules-ui-test:";
globalThis.__schedulePalette = { colors: codexColors("dark"), metrics };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (real.has(context.parentURL)) {
      if (["react", "react/jsx-runtime", "react-native"].includes(specifier)) return { url: stub + specifier, shortCircuit: true };
      for (const [suffix, name] of [["AppStoreProvider.tsx", "store"], ["tokens.ts", "tokens"], ["icons.tsx", "icons"]]) {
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
        react: `export const useState=x=>globalThis.__schedulesUI.useState(x);export const useEffect=(fn,deps)=>globalThis.__schedulesUI.useEffect(fn,deps);`,
        "react/jsx-runtime": `export const Fragment=Symbol.for('schedules.fragment');export const jsx=(type,props,key)=>({type,props:props??{},key});export const jsxs=jsx;`,
        "react-native": `export const View='View',Text='Text',Pressable='Pressable',ScrollView='ScrollView',TextInput='TextInput',ActivityIndicator='ActivityIndicator';export const StatusBar={currentHeight:24};`,
        store: `export const useAppStore=selector=>selector(globalThis.__schedulesUI.store.getState());export const useAppStoreApi=()=>globalThis.__schedulesUI.store;`,
        tokens: `export const metrics=globalThis.__schedulePalette.metrics;export const useCodexColors=()=>globalThis.__schedulePalette.colors;`,
        icons: `export const ChevronLeftIcon='ChevronLeftIcon';`,
      };
      return { format: "module", shortCircuit: true, source: sources[url.slice(stub.length)] };
    }
    return next(url, context);
  },
});
const { SchedulesScreen } = await import(screen);
hooks.deregister();
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const record = (extra = {}) => ({ sessionId: "session-1", id: "schedule-1", status: "active", title: "检查服务", prompt: "检查服务并记录结果", kind: "daily", scheduledAt: "2030-01-01T01:00:00Z", time: "09:00:00.000", timeZone: "Asia/Shanghai", ...extra });
const past = (extra = {}) => ({ id: "schedule-1", records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { days: 30, records: 100 }, ...extra });
function fixture(overrides = {}) {
  const calls = [], listeners = new Set(), fibers = new Map(), effects = [];
  const client = { capabilities: ["read", "history", "update", "delete", "pause", "resume", "run"].map(name => `schedule/${name}`),
    scheduleCatalog: async () => ({ schedules: [record()] }), scheduleGet: async () => ({ schedule: record() }), scheduleHistory: async () => past(),
    schedulePause: async args => { calls.push(["pause", args]); return { id: args.id, record: args.expected, status: "paused", changed: true }; },
    scheduleResume: async args => { calls.push(["resume", args]); return { id: args.id, record: args.expected, status: "active", changed: true }; },
    scheduleRun: async args => { calls.push(["run", args]); return { id: args.id, requestId: args.requestId, outcome: "accepted" }; },
    scheduleDelete: async args => { calls.push(["delete", args]); return { id: args.id, deleted: true }; },
    scheduleUpdate: async args => { calls.push(["update", args]); return { schedule: record({ title: args.title, prompt: args.prompt }) }; }, ...overrides };
  let state = { currentHostId: "host-1", hosts: [{ binding: { hostId: "host-1", bindingId: "binding-1", hostName: "工作电脑" } }],
    phase: { kind: "ready", generation: 1, hostBootId: "boot-1" }, activeSessionId: "session-1", routes: [{ name: "control" }, { name: "schedules" }],
    deps: { client, crypto: { randomBytes: async length => new Uint8Array(length).fill(9) } }, back: () => calls.push(["back"]) };
  const store = { getState: () => state, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  let current, cursor = 0, dirty = true, tree;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const runtime = { store,
    useState(initial) { const fiber = current, index = cursor++; if (!(index in fiber.slots)) fiber.slots[index] = typeof initial === "function" ? initial() : initial;
      return [fiber.slots[index], value => { const next = typeof value === "function" ? value(fiber.slots[index]) : value; if (!Object.is(next, fiber.slots[index])) { fiber.slots[index] = next; dirty = true; } }]; },
    useEffect(fn, deps) { const fiber = current, index = cursor++, previous = fiber.slots[index]; if (!previous || !same(previous.deps, deps)) {
      const effect = { deps, cleanup: previous?.cleanup }; fiber.slots[index] = effect; effects.push(() => { effect.cleanup?.(); effect.cleanup = fn(); }); } },
  };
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
  function paint() { globalThis.__schedulesUI = runtime; const seen = new Set(); tree = render({ type: SchedulesScreen, props: {} }, "root", seen);
    for (const [id, fiber] of fibers) if (!seen.has(id)) { for (const hook of fiber.slots) hook?.cleanup?.(); fibers.delete(id); }
    dirty = false; for (const effect of effects.splice(0)) effect(); }
  async function flush() { for (let i = 0; i < 10; i++) { if (dirty || !tree) paint(); await tick(); } if (dirty) paint(); }
  function nodes(node = tree) { if (!node || typeof node !== "object") return []; if (Array.isArray(node)) return node.flatMap(child => nodes(child)); return [node, ...nodes(node.props?.children ?? null)]; }
  function visible(node = tree) { if (node == null || typeof node === "boolean") return ""; if (typeof node !== "object") return String(node); if (Array.isArray(node)) return node.map(child => visible(child)).join(""); return visible(node.props?.children ?? null); }
  function find(label, type = "Pressable") { const found = nodes().find(node => node.type === type && node.props.accessibilityLabel === label); assert.ok(found, `missing ${label}: ${visible()}`); return found; }
  async function press(label) { const node = find(label); assert.notEqual(node.props.disabled, true, "disabled " + label); node.props.onPress(); await flush(); }
  async function input(label, value) { const node = find(label, "TextInput"); assert.notEqual(node.props.editable, false); node.props.onChangeText(value); await flush(); }
  async function set(patch) { state = { ...state, ...patch }; dirty = true; for (const fn of listeners) fn(); await flush(); }
  function dispose() { for (const fiber of fibers.values()) for (const hook of fiber.slots) hook?.cleanup?.(); fibers.clear(); assert.equal(listeners.size, 0); if (globalThis.__schedulesUI === runtime) delete globalThis.__schedulesUI; }
  return { client, calls, store, flush, find, nodes, visible, press, input, set, dispose };
}

test("real schedules screen distinguishes unread, empty, errors and old-host capability gaps", async () => {
  const wait = deferred(), f = fixture({ scheduleCatalog: () => wait.promise });
  try { await f.flush(); assert.match(f.visible(), /计划数量尚未知/); assert.doesNotMatch(f.visible(), /没有定时计划/);
    wait.resolve({ schedules: [] }); await f.flush(); assert.match(f.visible(), /当前电脑没有定时计划/);
    f.client.scheduleCatalog = async () => { throw new Error("offline"); }; await f.press("刷新计划"); assert.match(f.visible(), /读取计划失败/);
    f.client.capabilities = undefined; await f.set({}); assert.match(f.visible(), /未提供计划读取能力/); assert.doesNotMatch(f.visible(), /没有定时计划/);
  } finally { wait.resolve({ schedules: [] }); f.dispose(); }
});

test("real list searches and filters, details render actual prompt, history facts and paging", async () => {
  const seen = [], f = fixture({ scheduleCatalog: async () => ({ schedules: [record(), record({ id: "paused", title: "暂停项目", status: "paused" })] }),
    scheduleHistory: async args => { seen.push(args); return past({ records: [{ scheduledAt: "2029-12-31T01:00:00Z", deliveredAt: "2029-12-31T01:00:01Z", messageId: "receipt-1" }],
      earlierRecordsUnavailable: true, earlierRecordsPruned: true, nextBefore: args.before ? undefined : "receipt-1" }); } });
  try { await f.flush(); await f.press("已暂停"); assert.ok(f.find("查看计划 暂停项目")); assert.equal(f.nodes().some(node => node.props?.accessibilityLabel === "查看计划 检查服务"), false);
    await f.press("全部"); await f.input("搜索计划", "服务"); await f.press("查看计划 检查服务");
    assert.match(f.visible(), /检查服务并记录结果/); assert.match(f.visible(), /记录仅证明.*不表示模型或工具已执行完成/);
    assert.match(f.visible(), /更早的投递记录不可用/); assert.match(f.visible(), /按保留策略清理/); assert.match(f.visible(), /本次投递内容未保存/);
    await f.press("加载更早投递记录"); assert.equal(seen[1].before, "receipt-1");
    await f.press("返回计划列表"); await f.press("返回"); assert.deepEqual(f.calls, [["back"]]);
  } finally { f.dispose(); }
});

test("real confirmation gates every destructive action and repeated taps issue one CAS write", async () => {
  const pause = deferred(), f = fixture({ schedulePause: args => { f.calls.push(["pause", args]); return pause.promise; } });
  try { await f.flush(); await f.press("查看计划 检查服务"); await f.press("暂停计划"); assert.equal(f.calls.length, 0); assert.match(f.visible(), /已排队的消息不会撤回/);
    const confirm = f.find("确认暂停计划"); confirm.props.onPress(); confirm.props.onPress(); await f.flush(); assert.equal(f.calls.length, 1); assert.equal(f.find("确认暂停计划").props.disabled, true);
    const args = f.calls[0][1]; assert.equal(args.expectedStatus, "active"); assert.equal("sessionId" in args.expected, false);
    pause.resolve({ id: args.id, record: args.expected, status: "paused", changed: true }); await f.flush();
    await f.press("恢复计划"); await f.press("确认恢复计划"); assert.equal(f.calls[1][0], "resume");
    await f.press("立即运行"); assert.match(f.visible(), /可能触发模型及工具执行/); assert.equal(f.calls.length, 2); await f.press("确认立即运行");
    assert.equal(f.calls[2][0], "run"); assert.match(f.visible(), /不代表.*完成/);
    await f.press("删除计划"); assert.equal(f.calls.length, 3); await f.press("取消操作"); assert.equal(f.calls.length, 3);
    await f.press("删除计划"); await f.press("确认删除计划"); assert.equal(f.calls[3][0], "delete"); assert.match(f.visible(), /当前电脑没有定时计划/);
  } finally { pause.resolve({}); f.dispose(); }
});

test("real editor preserves exact rule, validates seconds and retains a conflicting draft", async () => {
  const f = fixture();
  try { await f.flush(); await f.press("查看计划 检查服务"); await f.press("编辑计划"); await f.input("计划标题", "新标题"); await f.press("保存计划");
    assert.equal(f.calls[0][1].change, undefined); assert.equal(f.calls[0][1].expected.timeZone, "Asia/Shanghai");
    await f.press("编辑计划"); await f.press("修改时间规则"); await f.press("固定间隔"); await f.input("间隔秒数（至少 60）", "59"); assert.equal(f.find("保存计划").props.disabled, true);
    await f.input("间隔秒数（至少 60）", "90");
    f.client.scheduleUpdate = async args => { f.calls.push(["update", args]); throw { code: "schedule/conflict" }; };
    f.client.scheduleGet = async () => ({ schedule: record({ title: "其他端标题" }) });
    await f.press("保存计划"); assert.equal(f.calls[1][1].change.every_seconds, 90); assert.match(f.visible(), /编辑草稿已保留/);
    assert.equal(f.find("计划标题", "TextInput").props.value, "新标题"); assert.equal(f.find("保存计划").props.disabled, true); assert.match(f.visible(), /其他端标题/);
  } finally { f.dispose(); }
});

test("live generation change clears a pending confirmation and stale captured press cannot write", async () => {
  const f = fixture();
  try { await f.flush(); await f.press("查看计划 检查服务"); await f.press("删除计划"); const stale = f.find("确认删除计划").props.onPress;
    await f.set({ phase: { kind: "ready", generation: 2, hostBootId: "boot-1" } }); stale(); await f.flush();
    assert.equal(f.calls.length, 0); assert.doesNotMatch(f.visible(), /确认删除计划/); assert.ok(f.find("查看计划 检查服务"));
  } finally { f.dispose(); }
});

test("failed detail refresh keeps an edited draft and disables submission until explicit refresh succeeds", async () => {
  const f = fixture();
  try { await f.flush(); await f.press("查看计划 检查服务"); await f.press("编辑计划"); await f.input("计划标题", "手机草稿");
    f.client.scheduleGet = async () => { throw { code: "schedule/not-found" }; }; await f.press("刷新详情");
    assert.match(f.visible(), /无法确认最新计划状态/); assert.equal(f.find("保存计划").props.disabled, true);
    assert.equal(f.find("计划标题", "TextInput").props.value, "手机草稿"); assert.equal(f.calls.length, 0);
    f.client.scheduleGet = async () => ({ schedule: record() }); await f.press("刷新详情"); await f.press("保存计划");
    assert.equal(f.calls[0][1].title, "手机草稿");
  } finally { f.dispose(); }
});

test("missing optional management and history capabilities stay visibly disabled", async () => {
  const f = fixture({ capabilities: ["schedule/read"] });
  try { await f.flush(); await f.press("查看计划 检查服务");
    for (const label of ["编辑计划", "暂停计划", "立即运行", "删除计划"]) assert.equal(f.find(label).props.disabled, true);
    assert.match(f.visible(), /未提供投递记录读取能力/); assert.match(f.visible(), /仅开放部分管理能力/);
  } finally { f.dispose(); }
});

/** Exercise the real native CommandPicker, including asynchronous effect lifecycles. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
import { isRequestId } from "../src/store/logic.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const componentUrl = new URL("CommandPicker.tsx", root).href;
const stubUrl = "command-picker-test:native";
const runtimeKey = "__commandPickerTest";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === componentUrl && ["react", "react-native", "./Primitives.tsx", "./Sheet.tsx", "./tokens.ts"].includes(specifier)) {
      return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const ActivityIndicator="ActivityIndicator",Pressable="Pressable",ScrollView="ScrollView",Text="Text",TextInput="TextInput",View="View",CodexSheet="CodexSheet";
      export const useCodexColors=()=>globalThis.${runtimeKey}.colors;
      export const useState=initial=>globalThis.${runtimeKey}.useState(initial);
      export const useEffect=(effect,deps)=>globalThis.${runtimeKey}.useEffect(effect,deps);
      export const text=(fontSize,options={})=>({fontSize,...options});
      export {metrics} from ${JSON.stringify(new URL("palette.ts", root).href)};
    ` };
    if (url === componentUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
let CommandPicker;
try {
  ({ CommandPicker } = await import(componentUrl));
} finally {
  hooks.deregister();
}

function expand(tree) {
  if (Array.isArray(tree)) return tree.map(expand);
  if (tree === null || typeof tree !== "object") return tree;
  if (typeof tree.type === "function") return expand(tree.type(tree.props));
  return { ...tree, props: { ...tree.props, children: expand(tree.props?.children) } };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (tree === null || typeof tree !== "object") return [];
  return [tree, ...nodes(tree.props?.children)];
}
function plainText(tree) {
  if (Array.isArray(tree)) return tree.map(plainText).join("");
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  return tree === null || typeof tree !== "object" ? "" : plainText(tree.props?.children);
}
function texts(tree) {
  return nodes(tree).filter(node => node.type === "Text").map(plainText);
}
function byLabel(tree, label) {
  const result = nodes(tree).find(node => node.props?.accessibilityLabel === label);
  assert.ok(result, `Missing accessibility label ${label}; available: ${nodes(tree).map(node => node.props?.accessibilityLabel).filter(Boolean).join(", ")}`);
  return result;
}
function button(tree, title) {
  const result = nodes(tree).find(node => node.type === "Pressable" && texts(node).includes(title));
  assert.ok(result, `Missing button ${title}; text: ${texts(tree).join(", ")}`);
  return result;
}
function press(node) {
  assert.notEqual(node.props.disabled, true, `Cannot press disabled ${node.props.accessibilityLabel ?? plainText(node)}`);
  assert.equal(typeof node.props.onPress, "function");
  node.props.onPress();
}
function tab(tree, label, selected, count) {
  const result = byLabel(tree, label);
  assert.equal(result.type, "Pressable");
  assert.equal(result.props.accessibilityRole, "tab");
  assert.equal(result.props.accessibilityState?.selected, selected);
  if (count !== undefined) assert.match(plainText(result), new RegExp(`(?:^|\\D)${count}(?:\\D|$)`), `${label} must show its unfiltered total ${count}`);
  return result;
}
function search(tree, category, value) {
  const label = `筛选${category}`;
  const input = byLabel(tree, label);
  assert.equal(input.type, "TextInput");
  assert.equal(input.props.placeholder, label);
  if (value !== undefined) assert.equal(input.props.value, value);
  return input;
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function palette(patch = {}) {
  return {
    commands: [
      { name: "status", description: "command match: current session status" },
      { name: "compact", description: "compact conversation", hint: "保留哪些内容" },
      { name: "attach", description: "command requiring attachments", attachments: true },
      { name: "shared", description: "command owns this name" },
      { name: "help", description: "list available commands" },
    ],
    skills: [
      { name: "explain", description: "skill match: explain code", modelInvocable: true },
      { name: "manual", description: "manual invocation skill", modelInvocable: false },
      { name: "shared", description: "conflicting skill", modelInvocable: true, commandConflict: true },
      { name: "review", description: "review changes", modelInvocable: true },
    ],
    commandsUnavailable: false, skillsUnavailable: false, truncated: false,
    ...patch,
  };
}
function fixture(scheme = "dark", overrides = {}) {
  const calls = { loads: 0, executed: [], inserted: [], succeeded: [], failed: [], closes: 0 };
  const state = {
    colors: codexColors(scheme), slots: [], cursor: 0, effects: [], dirty: false, mounted: true, writes: 0,
    useState(initial) {
      const index = this.cursor++;
      if (!(index in this.slots)) this.slots[index] = { value: typeof initial === "function" ? initial() : initial };
      const slot = this.slots[index];
      return [slot.value, value => {
        this.writes++;
        if (!this.mounted) return;
        const next = typeof value === "function" ? value(slot.value) : value;
        if (!Object.is(next, slot.value)) { slot.value = next; this.dirty = true; }
      }];
    },
    useEffect(effect, deps) {
      const index = this.cursor++;
      const previous = this.slots[index];
      const changed = deps === undefined || previous === undefined || previous.deps === undefined
        || deps.length !== previous.deps.length || deps.some((value, i) => !Object.is(value, previous.deps[i]));
      if (!changed) return;
      const slot = { deps: deps === undefined ? undefined : [...deps], cleanup: previous?.cleanup };
      this.slots[index] = slot;
      this.effects.push(() => {
        slot.cleanup?.();
        slot.cleanup = effect();
      });
    },
  };
  let props = {
    visible: true, bottomInset: 16,
    load: async () => { calls.loads++; return palette(); },
    execute: async input => { calls.executed.push(input); return { kind: "success", text: "操作完成" }; },
    onInsertSkill: name => calls.inserted.push(name),
    onExecuted: message => calls.succeeded.push(message),
    onFailed: message => calls.failed.push(message),
    onClose: () => { calls.closes++; },
    ...overrides,
  };
  let tree;
  function render(patch = {}) {
    assert.equal(state.mounted, true);
    props = { ...props, ...patch };
    let passes = 0;
    do {
      assert.ok(passes++ < 20, "effects must settle without an infinite render loop");
      state.dirty = false;
      state.cursor = 0;
      state.effects = [];
      globalThis[runtimeKey] = state;
      tree = expand(CommandPicker(props));
      for (const commit of state.effects) commit();
    } while (state.dirty);
    return tree;
  }
  async function flush() {
    // Let the actual load/execute promise chains, including finally(), finish.
    await new Promise(resolve => setImmediate(resolve));
    return render();
  }
  function dispose() {
    state.mounted = false;
    for (const slot of state.slots) slot.cleanup?.();
  }
  function close() {
    tree.props.onClose();
    return render({ visible: false });
  }
  return { calls, state, render, flush, dispose, close, get tree() { return tree; } };
}

for (const scheme of ["dark", "light"]) {
  test(`${scheme}: opening loads once, exposes native command tabs and uses the active palette`, async t => {
    const pending = deferred();
    let loads = 0;
    const f = fixture(scheme, { visible: false, load: () => { loads++; return pending.promise; } });
    t.after(f.dispose);
    f.render();
    assert.equal(loads, 0);
    let tree = f.render({ visible: true });
    assert.equal(tree.type, "CodexSheet");
    assert.equal(tree.props.title, "命令与技能");
    assert.equal(tree.props.bottomInset, 16);
    assert.equal(tree.props.scroll, false);
    const commandsTab = tab(tree, "命令", true);
    const skillsTab = tab(tree, "技能", false);
    assert.equal(commandsTab.props.style({ pressed: false }).backgroundColor, f.state.colors.bgSheet);
    assert.equal(skillsTab.props.style({ pressed: false }).backgroundColor, "transparent");
    assert.ok(commandsTab.props.style({ pressed: false }).minHeight >= 44);
    assert.ok(skillsTab.props.style({ pressed: false }).minHeight >= 44);
    assert.ok(texts(tree).includes("直接执行当前会话操作"));
    assert.ok(nodes(tree).some(node => node.type === "ActivityIndicator"));
    assert.equal(search(tree, "命令", "").props.style.color, codexColors(scheme).text);
    f.render();
    assert.equal(loads, 1, "unchanged effect dependencies must not reload");
    pending.resolve(palette());
    tree = await f.flush();
    assert.equal(nodes(tree).some(node => node.type === "ActivityIndicator"), false);
    tab(tree, "命令", true, 5);
    tab(tree, "技能", false, 4);
    assert.ok(texts(tree).includes("command match: current session status"));
    assert.equal(texts(tree).includes("skill match: explain code"), false);
    const rowText = nodes(button(tree, "/status")).find(node => node.type === "Text");
    assert.equal(rowText.props.style.color, codexColors(scheme).text);
    assert.equal(loads, 1);
  });

  test(`${scheme}: categories isolate rows, preserve search and show original counts after filtering`, async t => {
    const f = fixture(scheme, { load: async () => palette({ truncated: true }) });
    t.after(f.dispose);
    f.render();
    let tree = await f.flush();
    search(tree, "命令").props.onChangeText("  MaTcH  ");
    tree = f.render();
    tab(tree, "命令", true, 5);
    tab(tree, "技能", false, 4);
    assert.deepEqual(texts(tree).filter(value => value.startsWith("/")), ["/status"]);
    assert.ok(texts(tree).includes("目录过长，只显示前面一部分"));
    press(tab(tree, "技能", false));
    tree = f.render();
    search(tree, "技能", "  MaTcH  ");
    tab(tree, "命令", false, 5);
    tab(tree, "技能", true, 4);
    assert.deepEqual(texts(tree).filter(value => value.startsWith("/")), ["/explain"]);
    assert.ok(texts(tree).includes("插入输入框，发送后调用"));
    assert.equal(texts(tree).includes("command match: current session status"), false);
    press(tab(tree, "命令", false));
    tree = f.render();
    search(tree, "命令", "  MaTcH  ");
    assert.deepEqual(texts(tree).filter(value => value.startsWith("/")), ["/status"]);
    search(tree, "命令").props.onChangeText("no-such-entry");
    tree = f.render();
    assert.ok(texts(tree).includes("没有匹配的命令"));
    assert.equal(texts(tree).includes("没有匹配的技能"), false);
    tab(tree, "命令", true, 5);
    press(tab(tree, "技能", false));
    tree = f.render();
    search(tree, "技能", "no-such-entry");
    assert.ok(texts(tree).includes("没有匹配的技能"));
    assert.equal(texts(tree).includes("没有匹配的命令"), false);
    tab(tree, "技能", true, 4);
  });

  for (const [category, key, other, healthyDescription] of [
    ["命令", "commands", "技能", "skill match: explain code"],
    ["技能", "skills", "命令", "command match: current session status"],
  ]) {
    for (const [kind, patch, message] of [
      ["empty", { [key]: [] }, `没有匹配的${category}`],
      ["error", { [key]: [], [`${key}Error`]: `${category}目录读取失败` }, `${category}目录读取失败`],
      ["unavailable", { [key]: [], [`${key}Unavailable`]: true }, `这台电脑不支持${category}`],
    ]) {
      test(`${scheme}: ${category} ${kind} state stays independent of ${other}`, async t => {
        const f = fixture(scheme, { load: async () => palette(patch) });
        t.after(f.dispose);
        f.render();
        let tree = await f.flush();
        if (category === "技能") { press(tab(tree, category, false)); tree = f.render(); }
        assert.ok(texts(tree).includes(message), `Missing ${kind} state: ${message}`);
        assert.equal(texts(tree).includes(healthyDescription), false, "inactive category must not render its list");
        const emptyNode = nodes(tree).find(node => node.type === "Text" && plainText(node) === message);
        assert.equal(emptyNode.props.style.color, kind === "empty" ? f.state.colors.textSecondary : f.state.colors.danger);
        press(tab(tree, other, false));
        tree = f.render();
        assert.equal(texts(tree).includes(message), false, "inactive category must not leak its status");
        assert.ok(texts(tree).includes(healthyDescription));
        assert.equal(nodes(tree).some(node => node.type === "ActivityIndicator"), false);
        assert.deepEqual(f.calls.executed, []);
      });
    }
  }

  test(`${scheme}: skill selection only inserts and attachment commands or conflicting skills stay disabled`, async t => {
    const f = fixture(scheme);
    t.after(f.dispose);
    f.render();
    let tree = await f.flush();
    const blockedCommand = button(tree, "/attach");
    assert.equal(blockedCommand.props.disabled, true);
    assert.equal(blockedCommand.props.accessibilityState.disabled, true);
    assert.ok(texts(blockedCommand).includes("暂不支持带附件"));
    assert.equal(button(tree, "/shared").props.disabled, false, "the owning command remains executable");
    press(tab(tree, "技能", false));
    tree = f.render();
    const blockedSkill = button(tree, "/shared");
    assert.equal(blockedSkill.props.disabled, true);
    assert.equal(blockedSkill.props.accessibilityState.disabled, true);
    assert.ok(texts(blockedSkill).includes("与同名命令冲突"));
    assert.ok(texts(button(tree, "/manual")).includes("仅手动调用"));
    press(button(tree, "/explain"));
    press(button(tree, "/manual"));
    assert.deepEqual(f.calls.inserted, ["explain", "manual"]);
    assert.deepEqual(f.calls.executed, []);
    assert.deepEqual(f.calls.succeeded, []);
    assert.deepEqual(f.calls.failed, []);
  });

  test(`${scheme}: direct command execution sends its name and request ID, locks rows and closes on success`, async t => {
    const result = deferred();
    const executed = [];
    const f = fixture(scheme, { execute: input => { executed.push(input); return result.promise; } });
    t.after(f.dispose);
    f.render();
    let tree = await f.flush();
    press(button(tree, "/status"));
    tree = f.render();
    assert.equal(executed.length, 1);
    assert.equal(executed[0].name, "status");
    assert.equal(isRequestId(executed[0].requestId), true);
    assert.equal(Object.hasOwn(executed[0], "args"), false);
    for (const title of ["/status", "/compact", "/shared"]) assert.equal(button(tree, title).props.disabled, true);
    assert.deepEqual(f.calls.inserted, []);
    assert.equal(f.calls.closes, 0);
    result.resolve({ kind: "success", text: "已完成状态检查" });
    await f.flush();
    assert.deepEqual(f.calls.succeeded, ["已完成状态检查"]);
    assert.equal(f.calls.closes, 1);
    assert.equal(executed.length, 1);
  });

  test(`${scheme}: parameter back preserves search and category; execution trims arguments`, async t => {
    const result = deferred();
    const executed = [];
    const f = fixture(scheme, { execute: input => { executed.push(input); return result.promise; } });
    t.after(f.dispose);
    f.render();
    let tree = await f.flush();
    search(tree, "命令").props.onChangeText("compact");
    tree = f.render();
    press(button(tree, "/compact"));
    tree = f.render();
    assert.equal(tree.props.title, "/compact");
    assert.equal(tree.props.subtitle, "保留哪些内容");
    assert.deepEqual(executed, []);
    assert.equal(nodes(tree).some(node => node.props?.accessibilityRole === "tab"), false);
    byLabel(tree, "命令 /compact 的参数").props.onChangeText("放弃的参数");
    tree = f.render();
    press(button(tree, "返回"));
    tree = f.render();
    assert.equal(tree.props.title, "命令与技能");
    tab(tree, "命令", true, 5);
    search(tree, "命令", "compact");
    assert.deepEqual(texts(tree).filter(value => value.startsWith("/")), ["/compact"]);
    press(button(tree, "/compact"));
    tree = f.render();
    assert.equal(byLabel(tree, "命令 /compact 的参数").props.value, "");
    byLabel(tree, "命令 /compact 的参数").props.onChangeText("  保留最近上下文  \n");
    tree = f.render();
    press(button(tree, "执行"));
    tree = f.render();
    assert.equal(executed.length, 1);
    assert.equal(executed[0].name, "compact");
    assert.equal(executed[0].args, "保留最近上下文");
    assert.equal(isRequestId(executed[0].requestId), true);
    assert.equal(byLabel(tree, "命令 /compact 的参数").props.editable, false);
    assert.equal(button(tree, "返回").props.disabled, true);
    assert.equal(button(tree, "正在执行").props.disabled, true);
    result.resolve({ kind: "success" });
    await f.flush();
    assert.deepEqual(f.calls.succeeded, ["已执行 /compact"]);
    assert.equal(f.calls.closes, 1);
  });

  test(`${scheme}: closing resets skill query and selection, then clears a pending parameter page on reopen`, async t => {
    const f = fixture(scheme);
    t.after(f.dispose);
    f.render();
    let tree = await f.flush();
    press(tab(tree, "技能", false));
    tree = f.render();
    search(tree, "技能").props.onChangeText("review");
    f.render();
    f.close();
    f.render({ visible: true });
    tree = await f.flush();
    tab(tree, "命令", true);
    tab(tree, "技能", false);
    search(tree, "命令", "");
    press(button(tree, "/compact"));
    tree = f.render();
    byLabel(tree, "命令 /compact 的参数").props.onChangeText("不应保留的参数");
    f.render();
    f.close();
    f.render({ visible: true });
    tree = await f.flush();
    assert.equal(tree.props.title, "命令与技能");
    tab(tree, "命令", true);
    search(tree, "命令", "");
    press(button(tree, "/compact"));
    tree = f.render();
    assert.equal(byLabel(tree, "命令 /compact 的参数").props.value, "");
    assert.equal(f.calls.loads, 3, "each opening reloads the catalogue once");
    assert.deepEqual(f.calls.executed, []);
  });
}

for (const [kind, resolveLoad, expected] of [
  ["disconnected", job => job.resolve(null), "电脑未连接"],
  ["rejected", job => job.reject(new Error("读取目录失败")), "读取目录失败"],
]) {
  test(`load ${kind} surfaces the global error and ends loading without retry`, async t => {
    const job = deferred();
    let loads = 0;
    const f = fixture("dark", { load: () => { loads++; return job.promise; } });
    t.after(f.dispose);
    f.render();
    resolveLoad(job);
    const tree = await f.flush();
    assert.ok(texts(tree).includes(expected));
    assert.equal(nodes(tree).some(node => node.type === "ActivityIndicator"), false);
    assert.equal(texts(tree).some(value => value.startsWith("/")), false);
    assert.equal(loads, 1);
    assert.deepEqual(f.calls.failed, []);
  });
}

for (const staleResult of ["resolved", "rejected"]) {
  test(`effect cleanup ignores a ${staleResult} request from the previous opening`, async t => {
    const old = deferred();
    const current = deferred();
    let loads = 0;
    const f = fixture("dark", { load: () => ++loads === 1 ? old.promise : current.promise });
    t.after(f.dispose);
    f.render();
    f.close();
    f.render({ visible: true });
    if (staleResult === "resolved") old.resolve(palette({ commands: [{ name: "stale", description: "过期目录" }] }));
    else old.reject(new Error("过期错误"));
    let tree = await f.flush();
    assert.ok(nodes(tree).some(node => node.type === "ActivityIndicator"), "stale finally() must not stop the current spinner");
    assert.equal(texts(tree).includes("/stale"), false);
    assert.equal(texts(tree).includes("过期错误"), false);
    current.resolve(palette());
    tree = await f.flush();
    assert.ok(texts(tree).includes("/status"));
    assert.equal(nodes(tree).some(node => node.type === "ActivityIndicator"), false);
    assert.equal(loads, 2);
  });
}

test("changing the load dependency cleans up its request; unmount cleans up the replacement", async () => {
  const old = deferred();
  const replacement = deferred();
  const f = fixture("dark", { load: () => old.promise });
  f.render();
  let loads = 0;
  f.render({ load: () => { loads++; return replacement.promise; } });
  old.resolve(palette());
  let tree = await f.flush();
  assert.equal(loads, 1);
  assert.ok(nodes(tree).some(node => node.type === "ActivityIndicator"));
  assert.equal(texts(tree).includes("/status"), false);
  f.dispose();
  const writesBeforeResolution = f.state.writes;
  replacement.resolve(palette());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.writes, writesBeforeResolution, "unmounted effect must not attempt state writes");
});

for (const [kind, execute, expected] of [
  ["host error", async () => ({ kind: "error", text: "主机拒绝执行" }), "主机拒绝执行"],
  ["transport error", async () => { throw new Error("连接已断开"); }, "连接已断开"],
]) {
  test(`command ${kind} reports failure without closing or retrying`, async t => {
    let executions = 0;
    const f = fixture("dark", { execute: input => { executions++; return execute(input); } });
    t.after(f.dispose);
    f.render();
    let tree = await f.flush();
    press(button(tree, "/status"));
    tree = await f.flush();
    assert.deepEqual(f.calls.failed, [expected]);
    assert.deepEqual(f.calls.succeeded, []);
    assert.equal(f.calls.closes, 0);
    assert.equal(executions, 1);
    assert.equal(button(tree, "/status").props.disabled, false);
  });
}

test("parameter execution omits an empty argument string", async t => {
  const f = fixture();
  t.after(f.dispose);
  f.render();
  let tree = await f.flush();
  press(button(tree, "/compact"));
  tree = f.render();
  byLabel(tree, "命令 /compact 的参数").props.onChangeText("  \n ");
  tree = f.render();
  press(button(tree, "执行"));
  await f.flush();
  assert.equal(f.calls.executed.length, 1);
  assert.equal(f.calls.executed[0].name, "compact");
  assert.equal(Object.hasOwn(f.calls.executed[0], "args"), false);
});

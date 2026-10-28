/** Exercise Goal management controls with native component stubs, without an emulator. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
import { goalDraftProblem, goalToggleAction, goalPhaseLabel } from "../src/ui/codex/goal-view-model.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const componentUrl = new URL("SessionGoal.tsx", root).href;
const panelUrl = new URL("SessionGoalPanel.tsx", root).href;
const stubUrl = "session-goal-test:components";
globalThis.__goalColors = codexColors("dark");
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const componentStub = context.parentURL === componentUrl && ["react", "react-native", "./Sheet.tsx", "./icons.tsx", "./Primitives.tsx", "./tokens.ts"].includes(specifier);
    const panelStub = context.parentURL === panelUrl && ["react", "react-native", "../../store/AppStoreProvider.tsx", "./SessionGoal.tsx"].includes(specifier);
    if (componentStub || panelStub) return { url: stubUrl, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const View="View",Text="Text",TextInput="TextInput",Pressable="Pressable",ActivityIndicator="ActivityIndicator";
      export const ActionButton="ActionButton",CodexSheet="CodexSheet",RefreshIcon="RefreshIcon",ChevronRightIcon="ChevronRightIcon",SessionGoal="SessionGoal";
      export const Keyboard={dismiss(){}};
      export const AppState={currentState:"active",addEventListener(){return {remove(){}};}};
      export const useState=value=>globalThis.__goalHooks?.state(value)??[value,()=>{}];
      export const useRef=value=>globalThis.__goalHooks?.ref(value)??{current:value};
      export const useEffect=(effect,deps)=>globalThis.__goalHooks?.effect(effect,deps);
      export const useAppStore=selector=>selector(globalThis.__goalState);
      export const text=(size,options)=>({fontSize:size,...options});
      export const useCodexColors=()=>globalThis.__goalColors;
      export {metrics,SECTION_CARD_GAP,SECTION_CARD_INSET} from ${JSON.stringify(new URL("palette.ts", root).href)};
    ` };
    if (url === componentUrl || url === panelUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
const { SessionGoal } = await import(componentUrl);
const { SessionGoalPanel } = await import(panelUrl);
hooks.deregister();

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (typeof tree.type === "function") return nodes(tree.type(tree.props));
  return [tree, ...nodes(tree.props?.children)];
}
function visible(tree) {
  if (tree == null || typeof tree === "boolean") return "";
  if (Array.isArray(tree)) return tree.map(visible).join("");
  if (typeof tree !== "object") return String(tree);
  if (typeof tree.type === "function") return visible(tree.type(tree.props));
  return visible(tree.props?.children);
}
const goal = { id: "g1", revision: 2, objective: "完成移动端适配", phase: "active", activation: "armed", maxGoalRounds: 8, roundsStarted: 3, createdAt: 100, updatedAt: 200 };
const base = { goal, online: true, canRead: true, canManage: true, loading: false, busy: false, action: null, onRefresh() {}, onAction: async () => true };
const button = (tree, label) => nodes(tree).find(node => node.type === "ActionButton" && node.props.label === label);
const input = (tree, label) => nodes(tree).find(node => node.type === "TextInput" && node.props.accessibilityLabel === label);
const header = tree => nodes(tree).find(node => node.type === "Pressable" && node.props.accessibilityLabel?.startsWith("目标，"));
const quick = tree => nodes(tree).find(node => node.type === "Pressable" && /^(暂停|恢复)目标自动继续$/.test(node.props.accessibilityLabel ?? ""));
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
function harness(initial = {}) {
  const values = [], cleanups = [];
  let cursor = 0, props = { ...base, ...initial };
  const runtime = {
    state(initialValue) { const index = cursor++; if (!(index in values)) values[index] = typeof initialValue === "function" ? initialValue() : initialValue; return [values[index], value => { values[index] = typeof value === "function" ? value(values[index]) : value; }]; },
    ref(initialValue) { const index = cursor++; return values[index] ??= { current: initialValue }; },
    effect(effect) { const index = cursor++; if (!(index in values)) { values[index] = true; const cleanup = effect(); if (typeof cleanup === "function") cleanups.push(cleanup); } },
  };
  return {
    render(patch = {}) { props = { ...props, ...patch }; cursor = 0; globalThis.__goalHooks = runtime; return SessionGoal(props); },
    open() { header(this.render()).props.onPress(); return this.render(); },
    edit() { button(this.open(), "编辑目标").props.onPress(); return this.render(); },
    dispose() { cleanups.forEach(cleanup => cleanup()); delete globalThis.__goalHooks; },
  };
}

test("Goal toggle reflects activation independently of phase and uses 44dp targets in both themes", () => {
  for (const theme of ["dark", "light"]) for (const [phase, activation, label] of [["active", "armed", "暂停目标自动继续"], ["active", "disarmed", "恢复目标自动继续"], ["paused", "disarmed", "恢复目标自动继续"], ["blocked", "disarmed", "恢复目标自动继续"]]) {
    globalThis.__goalColors = codexColors(theme);
    const h = harness({ goal: { ...goal, phase, activation } });
    try {
      const tree = h.render();
      assert.equal(quick(tree).props.accessibilityLabel, label);
      assert.equal(quick(tree).props.disabled, false);
      assert.equal(quick(tree).props.style({ pressed: false }).minHeight, 44);
      assert.equal(header(tree).props.style({ pressed: false }).minHeight, 44);
      assert.equal(nodes(tree).find(node => node.type === "CodexSheet").props.avoidKeyboard, true);
    } finally { h.dispose(); }
  }
});

test("unknown activation never offers a guessed pause or resume; exhausted budget disables resume only", () => {
  assert.equal(goalToggleAction({ ...goal, activation: undefined }), null);
  assert.match(goalPhaseLabel({ ...goal, activation: undefined }), /执行状态未知/);
  for (const phase of ["active", "paused", "blocked"]) {
    const h = harness({ goal: { ...goal, phase, activation: "disarmed", maxGoalRounds: 3 } });
    try { const tree = h.open(); assert.equal(quick(tree).props.disabled, true); assert.match(visible(tree), /轮数已用完/); assert.equal(button(tree, "编辑目标").props.disabled, false); }
    finally { h.dispose(); }
  }
  const h = harness({ goal: { ...goal, roundsStarted: 8 } });
  try { assert.equal(quick(h.render()).props.disabled, false); } finally { h.dispose(); }
});

test("offline, read-only, missing capability and invalid identity keep management disabled", () => {
  for (const patch of [{ online: false }, { canManage: false }, { goal: { ...goal, readOnly: true } }, { goal: { ...goal, revision: undefined } }, { goal: { ...goal, phase: "future" } }]) {
    const h = harness(patch);
    try {
      const tree = h.open();
      assert.equal(button(tree, "编辑目标").props.disabled, true);
      assert.equal(button(tree, "清除目标").props.disabled, true);
      if (quick(tree)) assert.equal(quick(tree).props.disabled, true);
      assert.match(visible(tree), /断开连接|仅可查看/);
    } finally { h.dispose(); }
  }
});

test("editor retains its captured CAS ref and draft when another revision arrives", () => {
  const calls = [], h = harness({ onAction: async value => { calls.push(value); return true; } });
  try {
    let tree = h.edit();
    input(tree, "编辑目标内容").props.onChangeText("本地草稿\n第二行");
    tree = h.render({ goal: { ...goal, revision: 3, objective: "另一端内容" } });
    assert.equal(input(tree, "编辑目标内容").props.value, "本地草稿\n第二行");
    assert.match(visible(tree), /草稿已保留/);
    assert.equal(button(tree, "保存").props.disabled, true);
    button(tree, "保存").props.onPress();
    assert.deepEqual(calls, []);
    button(tree, "取消编辑").props.onPress();
    button(h.render(), "编辑目标").props.onPress();
    assert.equal(input(h.render(), "编辑目标内容").props.value, "另一端内容");
  } finally { h.dispose(); }
});

test("edit validates objective and safe-integer cap while permitting a cap below admitted rounds", async () => {
  assert.equal(goalDraftProblem("目标", "1"), undefined);
  for (const cap of ["", "0", "1.5", "-1", "9007199254740992"]) assert.ok(goalDraftProblem("目标", cap));
  assert.ok(goalDraftProblem(" ", "8"));
  assert.ok(goalDraftProblem("x".repeat(32001), "8"));
  const calls = [], h = harness({ onAction: async value => { calls.push(value); return true; } });
  try {
    let tree = h.edit();
    input(tree, "自动继续轮数上限").props.onChangeText("1");
    input(h.render(), "编辑目标内容").props.onChangeText("  新目标  ");
    tree = h.render();
    assert.equal(button(tree, "保存").props.disabled, false);
    button(tree, "保存").props.onPress(); await tick();
    assert.deepEqual(calls, [{ action: "edit", ref: { id: "g1", revision: 2 }, objective: "新目标", maxGoalRounds: 1 }]);
    assert.equal(input(h.render(), "编辑目标内容"), undefined);
  } finally { h.dispose(); }
});

test("failed edit retains draft and displays error; cancelling or closing clears it", async () => {
  const h = harness({ onAction: async () => { throw new Error("network"); } });
  try {
    let tree = h.edit();
    input(tree, "编辑目标内容").props.onChangeText("失败后保留");
    button(h.render(), "保存").props.onPress(); await tick();
    tree = h.render();
    assert.equal(input(tree, "编辑目标内容").props.value, "失败后保留");
    assert.match(visible(tree), /操作失败/);
    assert.equal(button(tree, "保存").props.disabled, false);
    button(tree, "取消编辑").props.onPress();
    assert.doesNotMatch(visible(h.render()), /操作失败/);
    button(h.render(), "编辑目标").props.onPress();
    assert.equal(input(h.render(), "编辑目标内容").props.value, goal.objective);
    nodes(h.render()).find(node => node.type === "CodexSheet").props.onClose();
    assert.equal(nodes(h.render()).find(node => node.type === "CodexSheet").props.visible, false);
  } finally { h.dispose(); }
});

test("CAS refusal keeps the draft visible alongside the store error until explicit cancellation", async () => {
  const h = harness({ onAction: async () => false });
  try {
    let tree = h.edit();
    input(tree, "编辑目标内容").props.onChangeText("CAS失败保留草稿");
    button(h.render(), "保存").props.onPress(); await tick();
    tree = h.render({ error: "目标已发生变化，请刷新后重新操作", goal: { ...goal, revision: 3 } });
    assert.equal(input(tree, "编辑目标内容").props.value, "CAS失败保留草稿");
    assert.match(visible(tree), /目标已发生变化/);
    assert.equal(button(tree, "保存").props.disabled, true);
  } finally { h.dispose(); }
});

test("clear requires confirmation of the exact revision and never requests stop", async () => {
  const calls = [], h = harness({ onAction: async value => { calls.push(value); return true; } });
  try {
    button(h.open(), "清除目标").props.onPress();
    let tree = h.render();
    assert.deepEqual(calls, []);
    assert.match(visible(tree), /当前回合与会话记录保留/);
    button(tree, "确认清除目标").props.onPress(); await tick();
    assert.deepEqual(calls, [{ action: "clear", ref: { id: "g1", revision: 2 } }]);
    button(h.render(), "清除目标").props.onPress();
    tree = h.render({ goal: { ...goal, revision: 3 } });
    assert.equal(button(tree, "确认清除目标").props.disabled, true);
    button(tree, "确认清除目标").props.onPress();
    assert.equal(calls.length, 1);
  } finally { h.dispose(); }
});

test("complete goals can edit their contents without emitting resume or changing phase", async () => {
  const calls = [], h = harness({ goal: { ...goal, phase: "complete", activation: "disarmed" }, onAction: async value => { calls.push(value); return true; } });
  try {
    assert.equal(quick(h.render()), undefined);
    button(h.edit(), "保存").props.onPress(); await tick();
    assert.equal(calls[0].action, "edit");
    assert.equal("phase" in calls[0], false);
    assert.equal("activation" in calls[0], false);
    assert.match(visible(h.render()), /已完成/);
    assert.equal(quick(h.render()), undefined);
  } finally { h.dispose(); }
});

test("pending work disables all actions and unmount ignores late completion", async () => {
  let finish;
  const h = harness({ onAction: () => new Promise(resolve => { finish = resolve; }) });
  let tree = h.edit();
  button(tree, "保存").props.onPress();
  tree = h.render({ busy: true, action: "edit" });
  assert.equal(button(tree, "正在保存…").props.disabled, true);
  assert.equal(input(tree, "编辑目标内容").props.editable, false);
  assert.equal(quick(tree).props.disabled, true);
  h.dispose(); finish(true); await tick();
});

test("panel remount key scopes drafts to host, generation, session and Goal identity", () => {
  delete globalThis.__goalHooks;
  const initial = { phase: { kind: "ready", generation: 4 }, currentHostId: "host-a", activeSessionId: "s1", goalState: goal,
    goalReadCapability: true, goalCapability: true, goalLoading: false, goalBusy: false, goalAction: null, refreshGoal: async () => {}, mutateGoal: async () => true };
  globalThis.__goalState = initial;
  const first = SessionGoalPanel();
  assert.equal(first.key, "host-a:4:s1:g1");
  assert.equal(first.props.onAction, initial.mutateGoal);
  for (const patch of [{ currentHostId: "host-b" }, { activeSessionId: "s2" }, { phase: { kind: "ready", generation: 5 } }, { goalState: { ...goal, id: "g2" } }]) {
    globalThis.__goalState = { ...initial, ...patch };
    assert.notEqual(SessionGoalPanel().key, first.key);
  }
  globalThis.__goalState = { ...initial, phase: { kind: "offline" } };
  assert.equal(SessionGoalPanel().props.online, false);
  globalThis.__goalState = { ...initial, goalState: null };
  assert.equal(SessionGoalPanel(), null);
  delete globalThis.__goalState;
});

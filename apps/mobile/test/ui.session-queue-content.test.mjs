/** Exercise the native queue cards and panel wiring without an Android runtime. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const componentUrl = new URL("SessionQueue.tsx", root).href;
const panelUrl = new URL("SessionQueuePanel.tsx", root).href;
const sheetUrl = new URL("Sheet.tsx", root).href;
const stubUrl = "queue-content-test:components";
globalThis.__queueColors = codexColors("dark");
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const sheetStub = context.parentURL === componentUrl && ["react", "react-native", "./Sheet.tsx", "./icons.tsx", "./Primitives.tsx", "./tokens.ts"].includes(specifier);
    const panelStub = context.parentURL === panelUrl && ["react", "react-native", "../../store/AppStoreProvider.tsx", "./SessionQueue.tsx"].includes(specifier);
    const viewportStub = context.parentURL === sheetUrl && ["react-native", "./icons.tsx", "./Primitives.tsx", "./tokens.ts", "../hooks/KeyboardViewport.tsx"].includes(specifier);
    if (sheetStub || panelStub || viewportStub) return { url: stubUrl, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const View="View",Text="Text",TextInput="TextInput",Pressable="Pressable",ActivityIndicator="ActivityIndicator",Modal="Modal",ScrollView="ScrollView";
      export const KeyboardViewport="KeyboardViewport",CloseIcon="CloseIcon";
      export const ActionButton="ActionButton",CodexSheet="CodexSheet",RefreshIcon="RefreshIcon",ChevronRightIcon="ChevronRightIcon";
      export const SessionQueueSheet="SessionQueueSheet",SessionQueueStrip="SessionQueueStrip";
      export const Keyboard={dismiss(){}};
      export const useState=value=>globalThis.__queueHooks?.state(value)??[value,()=>{}];
      export const useRef=value=>globalThis.__queueHooks?.ref(value)??{current:value};
      export const useEffect=()=>{};
      export const useAppStore=selector=>selector(globalThis.__queueState);
      export const text=(size,options)=>({fontSize:size,...options});
      export const useCodexColors=()=>globalThis.__queueColors;
      export {metrics,SECTION_CARD_GAP,SECTION_CARD_INSET} from ${JSON.stringify(new URL("palette.ts", root).href)};
    ` };
    if (url === componentUrl || url === panelUrl || url === sheetUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
const { SessionQueueSheet, SessionQueueStrip } = await import(componentUrl);
const { SessionQueuePanel } = await import(panelUrl);
const { CodexSheet } = await import(sheetUrl);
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
const message = { id: "m1", text: "12", textOnly: true, target: "next-turn" };
const base = {
  visible: true, onClose() {}, view: { status: "ready", items: [message] }, pending: [],
  online: true, supported: true, canMutate: true, busy: true, busyItemId: null, action: null,
  loading: false, onRefresh() {}, onRemove() {}, onSteer() {}, onEdit: async () => true,
};
const buttons = tree => nodes(tree).filter(node => node.type === "ActionButton");

test("queue cards expose cancel and send callbacks in both themes, with no explanatory paragraphs", () => {
  for (const theme of ["dark", "light"]) {
    globalThis.__queueColors = codexColors(theme);
    const calls = [];
    const tree = SessionQueueSheet({ ...base, onRemove: id => calls.push(["remove", id]), onSteer: id => calls.push(["steer", id]) });
    assert.equal(tree.props.subtitle, undefined);
    assert.doesNotMatch(visible(tree), /繁忙时发送的指令|下一个步骤边界|会话投影|推测的条目/);
    assert.match(visible(tree), /1 条消息.*12/);
    const actions = buttons(tree);
    assert.deepEqual(actions.map(node => [node.props.label, node.props.disabled]), [["取消排队", false], ["立即发送", false]]);
    assert.ok(actions.every(node => node.props.style.minHeight >= 44));
    actions[0].props.onPress();
    actions[1].props.onPress();
    assert.deepEqual(calls, [["remove", "m1"], ["steer", "m1"]]);
  }
});

test("unavailable queue actions stay visible with disabled controls and a reason", () => {
  const cases = [
    { online: false }, { canMutate: false },
    { view: { status: "ready", items: [] }, pending: [{ ...message, id: "local:r1" }] },
  ];
  for (const input of cases) {
    const tree = SessionQueueSheet({ ...base, ...input });
    assert.deepEqual(buttons(tree).map(node => [node.props.label, node.props.disabled]), [["取消排队", true], ["立即发送", true]]);
    assert.match(visible(tree), /已断开连接|未开放队列操作|等待确认/);
  }
  const idleTree = SessionQueueSheet({ ...base, busy: false });
  const idle = buttons(idleTree);
  assert.deepEqual(idle.map(node => node.props.disabled), [false, true]);
  assert.match(visible(idleTree), /等待自动执行/);
  const nextStep = SessionQueueSheet({ ...base, view: { status: "ready", items: [{ ...message, target: "next-step" }] } });
  assert.deepEqual(buttons(nextStep).map(node => node.props.disabled), [false, true]);
  assert.match(visible(nextStep), /已提交插话/);
});

test("in-flight cancel and send have distinct labels and lock all queue actions", () => {
  for (const [action, labels] of [["remove", ["正在取消…", "立即发送"]], ["steer", ["取消排队", "正在发送…"]]]) {
    const tree = SessionQueueSheet({ ...base, action, busyItemId: "m1" });
    assert.deepEqual(buttons(tree).map(node => node.props.label), labels);
    assert.ok(buttons(tree).every(node => node.props.disabled));
    assert.equal(nodes(tree).filter(node => node.type === "ActivityIndicator").length, 1);
    const twoRows = SessionQueueSheet({ ...base, action, busyItemId: "m1", view: { status: "ready", items: [message, { ...message, id: "m2", text: "下一条" }] } });
    assert.equal(buttons(twoRows).length, 4);
    assert.ok(buttons(twoRows).every(node => node.props.disabled));
    assert.match(visible(twoRows), /队列操作中/);
  }
});

test("queue counts do not double-count a host-confirmed optimistic row", () => {
  const input = { ...base, view: { status: "ready", items: [{ ...message, rpcId: "r1" }] }, pending: [{ ...message, id: "local:r1", rpcId: "r1" }] };
  const sheet = SessionQueueSheet(input);
  assert.match(visible(sheet), /1 条消息/);
  assert.equal(buttons(sheet).length, 2);
  const strip = SessionQueueStrip({ ...input, onPress() {} });
  assert.doesNotMatch(strip.props.accessibilityLabel, /2 条/);
});

test("the panel enables immediate send during a tool call without streaming text and forwards errors", () => {
  globalThis.__queueState = {
    ...base, phase: { kind: "ready" }, chat: { sessionId: "s1", items: [{ kind: "tool", status: "running" }], queue: base.view },
    pendingQueue: [], queueCapability: true, queueViewCapability: true, queueBusy: "m1", queueAction: "remove", queueError: "请求失败",
    refreshSessionMetrics: async () => {}, removeQueuedMessage() {}, steerQueuedMessage() {},
  };
  const sheet = nodes(SessionQueuePanel()).find(node => node.type === "SessionQueueSheet");
  assert.equal(sheet.props.busy, true);
  assert.equal(sheet.props.action, "remove");
  assert.equal(sheet.props.error, "请求失败");
});

test("compact strip uses one shared-shell slot and preserves unknown and error states", () => {
  const strip = SessionQueueStrip({ ...base, compact: true, onPress() {} });
  assert.match(visible(strip), /待发送 · 1/);
  const style = strip.props.style({ pressed: false });
  assert.equal(style.flex, 1);
  assert.equal(style.minHeight, 44);
  assert.equal(style.marginHorizontal, undefined);
  assert.equal(style.backgroundColor, undefined);
  assert.equal(style.borderWidth, undefined);
  assert.match(visible(SessionQueueStrip({ ...base, compact: true, error: "失败", onPress() {} })), /待发送 · 失败/);
  assert.match(visible(SessionQueueStrip({ ...base, compact: true, view: undefined, onPress() {} })), /待发送 · 未知/);
  assert.match(visible(SessionQueueStrip({ ...base, compact: true, view: { status: "unknown" }, onPress() {} })), /待发送 · 未知/);
});

function rowElement(tree) {
  const children = tree.props.children.props.children;
  return children.flat(Infinity).find(node => node && typeof node.type === "function" && node.props?.row);
}
function rowHarness(props) {
  const values = [];
  let cursor = 0;
  globalThis.__queueHooks = {
    state(initial) { const i = cursor++; if (!(i in values)) values[i] = initial; return [values[i], value => { values[i] = value; }]; },
    ref(initial) { const i = cursor++; return values[i] ??= { current: initial }; },
  };
  const element = rowElement(SessionQueueSheet(props));
  return { render(extra = {}) { cursor = 0; return element.type({ ...element.props, ...extra }); } };
}

test("edit is disabled for unconfirmed, mixed-content, read-only and offline rows", () => {
  for (const input of [{ canMutate: false }, { online: false }, { view: { status: "ready", items: [{ ...message, textOnly: undefined }] } },
    { view: { status: "ready", items: [] }, pending: [{ ...message, id: "local:r1" }] }]) {
    const pencil = nodes(SessionQueueSheet({ ...base, ...input })).find(node => node.type === "Pressable" && node.props.accessibilityLabel?.startsWith("编辑排队消息："));
    assert.equal(pencil.props.disabled, true);
    assert.equal(pencil.props.style({ pressed: false }).minHeight, 44);
  }
});

test("inline edit preserves a failed draft, rejects empty input, and saves without remove or resend", async () => {
  let finish;
  let accepted = false;
  const calls = [];
  const h = rowHarness({ ...base, onEdit: (id, text) => { calls.push([id, text]); return new Promise(resolve => { finish = () => resolve(accepted); }); } });
  try {
    let tree = h.render();
    nodes(tree).find(node => node.props.accessibilityLabel?.startsWith("编辑排队消息：")).props.onPress();
    tree = h.render();
    let input = nodes(tree).find(node => node.type === "TextInput");
    assert.equal(input.props.value, "12");
    input.props.onChangeText("  ");
    assert.equal(buttons(h.render()).find(node => node.props.label === "保存").props.disabled, true);
    nodes(h.render()).find(node => node.type === "TextInput").props.onChangeText("修改后\n第二行");
    buttons(h.render()).find(node => node.props.label === "保存").props.onPress();
    assert.ok(buttons(h.render()).every(node => node.props.disabled));
    finish();
    await Promise.resolve(); await Promise.resolve();
    tree = h.render({ row: { ...rowElement(SessionQueueSheet(base)).props.row, text: "电脑端并发变化" } });
    assert.equal(nodes(tree).find(node => node.type === "TextInput").props.value, "修改后\n第二行");
    accepted = true;
    buttons(h.render()).find(node => node.props.label === "保存").props.onPress();
    finish();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(nodes(h.render()).some(node => node.type === "TextInput"), false);
    assert.deepEqual(calls, [["m1", "修改后\n第二行"], ["m1", "修改后\n第二行"]]);
  } finally { delete globalThis.__queueHooks; }
});

test("cancel discards the editor and a rejected save keeps its draft with an error", async () => {
  const h = rowHarness({ ...base, onEdit: async () => { throw new Error("offline"); } });
  try {
    const pencil = tree => nodes(tree).find(node => node.props.accessibilityLabel?.startsWith("编辑排队消息："));
    pencil(h.render()).props.onPress();
    nodes(h.render()).find(node => node.type === "TextInput").props.onChangeText("不提交");
    buttons(h.render()).find(node => node.props.label === "取消编辑").props.onPress();
    assert.equal(nodes(h.render()).some(node => node.type === "TextInput"), false);
    pencil(h.render()).props.onPress();
    assert.equal(nodes(h.render()).find(node => node.type === "TextInput").props.value, "12");
    nodes(h.render()).find(node => node.type === "TextInput").props.onChangeText("保留的草稿");
    buttons(h.render()).find(node => node.props.label === "保存").props.onPress();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(nodes(h.render()).find(node => node.type === "TextInput").props.value, "保留的草稿");
    assert.match(visible(h.render()), /保存失败，请重试/);
    assert.equal(nodes(h.render({ row: { ...rowElement(SessionQueueSheet(base)).props.row, canEdit: false } })).find(node => node.type === "TextInput").props.editable, false);
    buttons(h.render()).find(node => node.props.label === "取消编辑").props.onPress();
    assert.doesNotMatch(visible(h.render()), /保存失败，请重试/);
    pencil(h.render()).props.onPress();
    assert.equal(nodes(h.render()).find(node => node.type === "TextInput").props.value, "12");
    assert.doesNotMatch(visible(h.render()), /保存失败，请重试/);
  } finally { delete globalThis.__queueHooks; }
});

test("queue editing opts into keyboard avoidance inside Modal without changing other sheet defaults", () => {
  assert.equal(SessionQueueSheet(base).props.avoidKeyboard, true);
  const avoiding = CodexSheet({ visible: true, onClose() {}, bottomInset: 12, children: "editor", avoidKeyboard: true });
  assert.equal(avoiding.type, "Modal");
  assert.equal(avoiding.props.children.type, "KeyboardViewport");
  assert.deepEqual(avoiding.props.children.props.children.props.style, { flex: 1, justifyContent: "flex-end" });
  const normal = CodexSheet({ visible: true, onClose() {}, bottomInset: 12, children: "content" });
  assert.equal(normal.props.children.type, Symbol.for("react.fragment"));
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { BOT_CAP_ATTACHMENTS } from "@dsh-mobile/protocol";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import { PrivateDrafts } from "../src/chat/private-draft.ts";

// Execute both production components. Like p5-loop-ui, leave native controls as inspectable leaves.
const jsx = (type, props, key) => ({ type, props, key });
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
const compiled = new Map();
function fixture(t, width = 360, height = 740, fontScale = 1) {
  const active = { connectionState: "connected", connectionSerial: 1, activeThreadId: "A", modelCatalog: ["model"],
    selectedModel: "model", modelEfforts: { model: ["high"] }, selectedReasoningEffort: "high", imageModels: [],
    pendingConfirmations: [], context: { limits: {}, negotiatedCaps: [BOT_CAP_ATTACHMENTS] }, attachmentMimeTypes: ["text/markdown"] };
  const subscribe = () => () => {};
  const sends = [];
  const store = { getSnapshot: () => ({ active }), subscribe, spaces: { subscribe, sendTarget: () => undefined, getSnapshot: () => ({ threadRoutes: {}, items: [] }) },
    privateDraftOwner: () => "owner", privateDraftScope: () => "scope", tryCoordQuery: () => false,
    async sendMessage(text) { sends.push(text); return { ok: true }; } };
  const drafts = new PrivateDrafts(store, { release() {} });
  t.after(drafts.mount());
  let state, cursor;
  function useState(initial) {
    const i = cursor++, saved = state;
    if (!(i in saved)) saved[i] = typeof initial === "function" ? initial() : initial;
    return [saved[i], next => { saved[i] = typeof next === "function" ? next(saved[i]) : next; }];
  }
  function useMemo(factory, deps) {
    const saved = useState({})[0];
    if (!saved.deps || deps.some((dep, i) => dep !== saved.deps[i])) {
      saved.deps = deps; saved.value = factory();
    }
    return saved.value;
  }
  const react = { useState, useMemo, useRef: initial => useState({ current: initial })[0],
    useSyncExternalStore: (_, get) => get(), useEffect() {}, useLayoutEffect(fn, deps) {
      const effect = useState({})[0];
      useMemo(() => { effect.cleanup?.(); effect.cleanup = fn(); }, deps);
    },
    memo: component => component };
  const deps = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { Text: "Text", View: "View", ScrollView: "ScrollView", Pressable: "Pressable", Keyboard: { dismiss() {} },
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
      useWindowDimensions: () => ({ width, height, fontScale }) },
    "expo-file-system": {}, "../../attachments/picker.ts": {}, "../../../modules/dsh-mobile-native/index.ts": { getNativeModule: () => ({}) },
    "../hooks/useLayoutFrame.ts": { useKeyboardOpen: () => false },
    "./tokens.ts": { metrics, useCodexColors: () => codexColors("dark"), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { text: (fontSize, style) => ({ fontSize, ...style }), Hint: "Hint", ActionButton: "ActionButton" },
    "./ChatEffects.tsx": { ComposerInput: "TextInput", ChatReveal: "Reveal", useComposerHeight: value => value },
    "./SessionModelPicker.tsx": { modelEffortLabel: () => "高" },
    "./Motion.tsx": { useHaptics: () => () => {}, ScalePressable: "ScalePressable" },
  };
  const load = name => {
    const file = new URL(`../src/ui/codex/${name}.tsx`, import.meta.url);
    const require = createRequire(file);
    if (!compiled.has(name)) compiled.set(name, compileFunction(ts.transpileModule(readFileSync(file, "utf8"),
      { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    ["require", "exports"]));
    const module = {};
    compiled.get(name)(id => deps[id] ?? (id.endsWith(".tsx") ? new Proxy({}, { get: (_, key) => key }) : require(id)), module);
    return module;
  };
  const { CodexComposer } = deps["./Composer.tsx"] = load("Composer");
  const { PrivateComposer } = load("PrivateComposer");
  const props = { drafts, store, title: "鲸", canEdit: true, canSend: true, bottomInset: 8, showToast() {}, onFocusChange() {}, onModel() {} };
  const states = new Map();
  function render(component, props) {
    if (!states.has(component)) states.set(component, []);
    state = states.get(component); cursor = 0;
    return component(props);
  }
  const project = () => render(PrivateComposer, props);
  const draw = () => {
    const editor = project();
    const view = render(editor.type, editor.props);
    const composer = nodes(view).find(n => n.type === CodexComposer);
    const list = nodes(render(CodexComposer, composer.props));
    return { input: list.find(n => n.type === "TextInput").props, list, props: composer.props,
      byLabel: label => list.find(n => label.test(n.props.accessibilityLabel ?? n.props.label ?? ""))?.props };
  };
  return { draw, props, active, drafts, sends, project };
}

test("empty composer expands on focus, combines model and effort at 360dp, caps six lines at five", t => {
  const { draw } = fixture(t);
  const initial = draw();
  assert.equal(initial.byLabel(/^对话模型/), undefined);
  assert.equal(initial.input.editable, true);
  assert.equal(initial.byLabel(/^发送消息/).disabled, true);
  initial.input.onFocus();
  const focused = draw();
  assert.equal(focused.byLabel(/^对话模型/).accessibilityLabel, "对话模型，model，思考强度 高");
  assert.equal(focused.byLabel(/^对话思考强度/), undefined);
  assert.equal(focused.input.submitBehavior, "newline");
  assert.equal(focused.input.maxLength, undefined);
  focused.input.onChangeText("1\n2\n3\n4\n5\n6");
  const updated = draw();
  assert.equal(updated.input.style.height, 5 * updated.input.style.lineHeight);
  assert.equal(updated.byLabel(/^发送消息/).disabled, false);
  updated.input.onChangeText("测".repeat(64001));
  assert.equal(draw().byLabel(/^发送消息/).disabled, true);
  assert.equal(draw().input.value.length, 64001);
});

test("wide toolbar exposes both model and effort controls, landscape caps three lines with fullscreen disabled", t => {
  const wide = fixture(t, 410, 820);
  let changes = 0;
  wide.props.onModel = () => { changes++; };
  wide.draw().input.onFocus();
  wide.draw().byLabel(/^对话模型/).onPress();
  wide.draw().byLabel(/^对话思考强度/).onPress();
  assert.equal(changes, 2);
  const landscape = fixture(t, 690, 360);
  landscape.draw().input.onChangeText("1\n2\n3\n4");
  const { input } = landscape.draw();
  assert.equal(input.disableFullscreenUI, true);
  assert.equal(input.style.height, input.style.lineHeight * 3);
  const zoom = fixture(t, 270, 740, 2);
  zoom.draw().input.onFocus();
  assert.equal(zoom.draw().byLabel(/^对话模型/).style({}).minWidth, 44);
});

test("streaming and pending turns allow edits but not sends, stop remains independent, disabled means read only", t => {
  const { draw, props, active, drafts, sends } = fixture(t);
  let stops = 0;
  active.streaming = { turnId: "one" }; props.canSend = false; props.onStop = () => { stops++; };
  draw().input.onChangeText("下一条");
  const streaming = draw();
  assert.equal(streaming.input.editable, true);
  assert.equal(streaming.byLabel(/^发送消息/), undefined);
  streaming.byLabel(/^停止 Bot 回复/).onPress();
  assert.equal(stops, 1);
  props.onStop = undefined; active.pendingConfirmations = [{ confirmation: { turnId: "one" } }];
  assert.equal(draw().byLabel(/^发送消息/).disabled, true);
  assert.match(draw().input.placeholder, /确认/);
  active.pendingConfirmations = [{ confirmation: { turnId: "detached" } }];
  assert.doesNotMatch(draw().input.placeholder, /确认/);
  assert.equal(drafts.current().text, "下一条");
  props.canEdit = false; draw().input.onChangeText("不允许");
  assert.equal(draw().input.editable, false);
  assert.equal(drafts.current().text, "下一条");
  assert.deepEqual(sends, []);
});

test("tool-only updates keep all memoized editor props shallow-equal with screen callback replacements", t => {
  const { project, props, active } = fixture(t);
  active.streaming = { turnId: "running" }; props.canSend = false; props.onStop = () => {};
  const before = project();
  for (let n = 0; n < 1800; n++) {
    active.streaming = { turnId: "running", tools: [{ seq: n }] };
    props.onStop = () => {}; props.onModel = () => {};
    const next = project();
    assert.equal(next.key, before.key);
    for (const [key, value] of Object.entries(next.props)) assert.equal(value, before.props[key], key);
  }
  active.streaming = { turnId: "different" };
  assert.notEqual(project().props.onStop, before.props.onStop);
});

test("quote details and attachment sheet report occlusion to the approval visibility guard", t => {
  const { draw, props, drafts } = fixture(t);
  const visibility = [];
  props.onSheetChange = open => visibility.push(open);
  drafts.quote("scope", { messageId: "m1", kind: "assistant", text: "草稿引用" });
  const quote = nodes(draw().props.accessory).find(node => node.type === "QuoteCards");
  quote.props.onSheetChange(true); draw();
  assert.deepEqual(visibility, [true]);
  quote.props.onRemove(0); draw();
  assert.deepEqual(visibility, [true, false]);
  draw().props.onAttachments(); draw();
  assert.deepEqual(visibility, [true, false, true]);
});

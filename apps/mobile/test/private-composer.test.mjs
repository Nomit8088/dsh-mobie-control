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
  const screen = { width, height, fontScale };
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
  const events = {};
  const deps = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { Text: "Text", View: "View", ScrollView: "ScrollView", Pressable: "Pressable",
      Keyboard: { dismiss() {}, metrics: () => ({ screenY: screen.keyboardTop }), isVisible: () => screen.keyboardTop !== undefined },
      AppState: { currentState: "active", addEventListener(name, fn) { events[name] = fn; return { remove() {} }; } },
      useWindowDimensions: () => screen },
    "expo-file-system": {}, "../../attachments/picker.ts": {}, "../../../modules/dsh-mobile-native/index.ts": { getNativeModule: () => ({}) },
    "../hooks/useLayoutFrame.ts": { useKeyboardOpen: () => screen.keyboardTop !== undefined },
    "./tokens.ts": { metrics, useCodexColors: () => codexColors("dark"), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { text: (fontSize, style) => ({ fontSize, ...style }), Hint: "Hint", ActionButton: "ActionButton" },
    "./ChatEffects.tsx": { ComposerInput: "TextInput", ChatReveal: "Reveal", useComposerHeight: value => value },
    "./SessionModelPicker.tsx": { modelEffortLabel: () => "高" },
    "./Motion.tsx": { useHaptics: () => () => {}, ScalePressable: "ScalePressable", BusyIndicator: "ActivityIndicator" },
  };
  const pending = new Set();
  const schedule = run => { pending.add(run); return run; };
  const settle = () => { for (const run of pending) { pending.delete(run); run(); } };
  const load = name => {
    const file = new URL(`../src/ui/codex/${name}.tsx`, import.meta.url);
    const require = createRequire(file);
    if (!compiled.has(name)) compiled.set(name, compileFunction(ts.transpileModule(readFileSync(file, "utf8"),
      { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    ["require", "exports", "requestAnimationFrame", "cancelAnimationFrame"]));
    const module = {};
    compiled.get(name)(id => deps[id] ?? (id.endsWith(".tsx") ? new Proxy({}, { get: (_, key) => key }) : require(id)), module,
      schedule, run => pending.delete(run));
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
  const draw = overrides => {
    const editor = project();
    const view = render(editor.type, editor.props);
    const composer = nodes(view).find(n => n.type === CodexComposer);
    const list = nodes(render(CodexComposer, { ...composer.props, ...overrides }));
    const field = list.find(n => n.type === "TextInput");
    return { input: field.props, key: field.key, list, props: composer.props,
      capsule: list.find(n => n.props.style?.borderWidth === 1 && n.props.style?.borderRadius)?.props,
      byLabel: label => list.find(n => label.test(n.props.accessibilityLabel ?? n.props.label ?? ""))?.props };
  };
  return { draw, props, active, drafts, sends, project, screen, settle, events };
}

test("V3 keeps a single-line draft compact on focus and opens model and effort only for multiple lines", t => {
  const { draw } = fixture(t);
  const initial = draw();
  assert.equal(initial.byLabel(/^对话模型/), undefined);
  assert.equal(initial.input.editable, true);
  assert.equal(initial.input.placeholder, "发消息…");
  assert.equal(initial.input.accessibilityLabel, "发送给 鲸 的消息");
  assert.equal(initial.byLabel(/^发送消息/).disabled, true);
  assert.ok(initial.list.findIndex(n => n.type === "TextInput") > initial.list.findIndex(n => n.props.label === "添加附件"));
  initial.input.onFocus();
  const focused = draw();
  assert.equal(focused.byLabel(/^发送消息/).disabled, true);
  assert.equal(focused.input.style.paddingVertical, 11);
  for (const metric of ["height", "lineHeight", "paddingVertical", "paddingLeft"]) {
    assert.equal(focused.input.style[metric], initial.input.style[metric]);
  }
  assert.equal(focused.byLabel(/^对话模型/), undefined);
  assert.equal(focused.byLabel(/^对话思考强度/), undefined);
  assert.equal(focused.input.submitBehavior, "newline");
  assert.equal(focused.input.maxLength, undefined);
  focused.input.onChangeText("1\n2\n3\n4\n5\n6");
  const updated = draw();
  assert.equal(updated.input.style.height, 138);
  assert.equal(updated.byLabel(/^对话模型/).accessibilityLabel, "对话模型，model");
  assert.equal(updated.byLabel(/^对话思考强度/).accessibilityLabel, "对话思考强度，高");
  assert.equal(updated.byLabel(/^发送消息/).disabled, false);
  updated.input.onChangeText("测".repeat(64001));
  assert.equal(draw().byLabel(/^发送消息/).disabled, true);
  assert.equal(draw().input.value.length, 64001);
});

test("V3 compact-width probe keeps the same editor when widening eliminates the original soft wrap", t => {
  for (const [width, inner] of [[320, 169], [360, 193], [390, 223], [430, 263]]) {
    const { draw } = fixture(t, width);
    const render = () => draw({onVoice() {}});
    const field = render();
    field.input.onChangeText("测".repeat(18));
    const probe = () => render().list.find(n => n.props.onTextLayout).props;
    assert.equal(probe().style.width, inner);
    assert.equal(probe().importantForAccessibility, "no-hide-descendants");
    probe().onTextLayout({nativeEvent: {lines:[{}, {}]}});
    const expanded = render();
    assert.ok(expanded.byLabel(/^对话模型/));
    assert.ok(expanded.byLabel(/^对话思考强度/));
    assert.equal(expanded.key, field.key);
    expanded.input.onContentSizeChange({nativeEvent: {contentSize:{height:44}}});
    assert.ok(render().byLabel(/^对话模型/));
    assert.equal(probe().style.width, inner);
    expanded.input.onChangeText("短");
    probe().onTextLayout({nativeEvent: {lines:[{}]}});
    assert.equal(render().byLabel(/^对话模型/), undefined);
  }
});

test("V3 only new follow-up and quote actions focus the editor, stale quote coordinates cannot jump", t => {
  const { draw, drafts, props, settle, events } = fixture(t);
  let focuses = 0, blurs = 0;
  props.focusRequest = 1;
  const jumped = [];
  props.onJumpQuote = (id, start) => { jumped.push([id, start]); return true; };
  draw().input.ref.current = { focus() { focuses++; }, isFocused: () => focuses > 0, blur() { blurs++; } };
  draw();
  assert.equal(focuses, 0);
  props.focusRequest++;
  draw(); draw();
  assert.equal(focuses, 0);
  settle();
  assert.equal(focuses, 1);
  events.blur();
  drafts.quote("scope", { kind: "assistant", messageId: "m1", start: 9, end: 11, text: "引用" });
  const card = nodes(draw().props.accessory).find(n => n.type === "QuoteCards").props;
  settle();
  assert.equal(focuses, 1);
  events.focus();
  settle();
  assert.equal(blurs, 1);
  assert.equal(focuses, 2);
  assert.equal(card.onJump(0), true);
  card.onRemove(0);
  assert.equal(card.onJump(0), false);
  props.focusRequest++;
  draw();
  props.canEdit = false;
  props.focusRequest++;
  draw();
  props.canEdit = true;
  draw();
  settle();
  assert.equal(focuses, 2);
  assert.deepEqual(jumped, [["m1", 9]]);
});

test("wide toolbar exposes both model and effort controls, landscape caps the editor at 54dp with fullscreen disabled", t => {
  const wide = fixture(t, 410, 820);
  let changes = 0;
  wide.props.onModel = () => { changes++; };
  wide.draw().input.onChangeText("a\nb");
  wide.draw().byLabel(/^对话模型/).onPress();
  wide.draw().byLabel(/^对话思考强度/).onPress();
  assert.equal(changes, 2);
  const landscape = fixture(t, 690, 360);
  landscape.draw().input.onChangeText("1\n2\n3\n4");
  const { input } = landscape.draw();
  assert.equal(input.disableFullscreenUI, true);
  assert.equal(input.style.height, 54);
  assert.ok(input.style.height >= 2 * input.style.lineHeight + 2 * input.style.paddingVertical);
  const zoom = fixture(t, 270, 740, 2);
  zoom.draw().input.onChangeText("a\nb");
  assert.equal(zoom.draw().byLabel(/^对话模型/).style({}).minWidth, 44);
  const large = zoom.draw().input.style;
  assert.ok(large.paddingVertical > 0);
  assert.ok(large.height >= large.lineHeight * 2 + large.paddingVertical * 2);
});

test("native soft wraps include the insets once and the keyboard viewport caps the editor at 22 percent", t => {
  const { draw, screen } = fixture(t);
  draw().input.onChangeText("中文输入法的自动换行".repeat(20));
  const measure = height => draw().input.onContentSizeChange({ nativeEvent: { contentSize: { height } } });
  measure(68);
  assert.equal(draw().input.style.height, 68);
  measure(182);
  assert.equal(draw().input.style.height, 138);
  screen.keyboardTop = 390;
  assert.equal(draw().input.style.height, Math.floor(390 * 0.22));
  delete screen.keyboardTop;
  assert.equal(draw().input.style.height, 138);
  measure(44);
  assert.equal(draw().input.style.height, 44);
});

test("IME selection and editor identity survive quoting, streaming, stop and a keyboard cycle", t => {
  const { draw, drafts, props, screen, sends } = fixture(t);
  const first = draw();
  assert.equal(first.key, "editor");
  first.input.onFocus();
  first.input.onChangeText("请保留原稿\nzhong");
  const selection = { start: 6, end: 11 };
  draw().input.onSelectionChange({ nativeEvent: { selection } });
  drafts.quote("scope", { kind: "assistant", text: "引用", messageId: "m1" });
  props.canSend = false;
  props.onStop = () => {};
  screen.keyboardTop = 330;
  const streaming = draw();
  assert.ok(streaming.byLabel(/^停止 Bot 回复/));
  streaming.list.find(n => n.type === "QuoteCards").props.onRemove(0);
  delete screen.keyboardTop;
  props.onStop = undefined;
  for (const view of [streaming, draw()]) {
    assert.equal(view.key, first.key);
    assert.equal(view.input.value, "请保留原稿\nzhong");
    assert.equal(view.input.selection, undefined);
    assert.equal(view.input.submitBehavior, "newline");
    assert.equal(view.input.onSubmitEditing, undefined);
    assert.equal(view.input.style.height, 66);
  }
  assert.deepEqual(drafts.current().selection, selection);
  assert.deepEqual(sends, []);
});

test("workbench opens tools under the editor on focus and keeps attachment, permission and voice controls reachable", t => {
  const { draw, screen } = fixture(t, 390);
  const workbench = {
    privateLayout: undefined, compactWhenEmpty: true, onVoice() {}, onSendOptions() {}, sendKind: "queue", sendLabel: "排队发送",
    permissionControl: { label: "只读", onPress() {} },
  };
  const empty = draw(workbench);
  assert.equal(empty.byLabel(/^模型设置/), undefined);
  assert.ok(empty.byLabel(/^添加附件/));
  assert.ok(empty.byLabel(/^语音听写/));
  empty.input.onFocus();
  const focused = draw(workbench);
  assert.ok(focused.byLabel(/^模型设置/));
  assert.equal(focused.capsule.style.flexDirection, undefined);
  assert.equal(focused.input.style.paddingVertical, 10);
  assert.equal(focused.byLabel(/^发送选项/).width ?? 44, 44);
  assert.equal(focused.byLabel(/^排队发送/).width, 46 + 2 * metrics.font.small);
  assert.ok(focused.list.some(n => n.type === "QueueIcon"));
  assert.equal(focused.list.find(n => n.type === "Text" && n.props.children === "排队").props.style.color, codexColors("dark").invert);
  focused.input.onBlur();
  assert.ok(draw({ ...workbench, compactWhenEmpty: false, canSend: false }).byLabel(/^模型设置/));
  const withQuote = draw({ ...workbench, compactWhenEmpty: false, canSend: true });
  assert.ok(withQuote.byLabel(/^发送选项/));
  assert.equal(withQuote.byLabel(/^排队发送/).disabled, false);
  screen.width = 270;
  screen.fontScale = 2;
  const highRisk = draw({ ...workbench, permissionControl: { label: "完全权限", highRisk: true, onPress() {} } });
  assert.ok(highRisk.byLabel(/^权限预设，完全权限/));
  assert.equal(highRisk.byLabel(/^发送选项/).width ?? 44, 44);
  assert.equal(highRisk.capsule.children.at(-1).props.style.flexWrap, "wrap");
  assert.ok(draw({ ...workbench, voiceBusy: true }).byLabel(/^模型设置/));
});

test("streaming and pending turns allow edits but not sends, stop remains independent, disabled means read only", t => {
  const { draw, props, active, drafts, sends } = fixture(t);
  let stops = 0;
  active.streaming = { turnId: "one" }; props.canSend = false; props.onStop = () => { stops++; };
  assert.ok(draw().byLabel(/^停止 Bot 回复/));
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

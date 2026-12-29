import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { CAP_ATTACHMENT, CAP_WORKSPACE_LIST } from "@dsh-mobile/protocol";
import { PlatformBusinessRpcError } from "../src/protocol/platform-client.ts";
import { NewSessionTeamError } from "../src/store/platform-business.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";

const noop = () => {};
const tick = () => new Promise(resolve => setImmediate(resolve));
const jsx = (type, props, key) => ({ type, props, key });
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : [];
const image = { localId: "u_image001", kind: "image", name: "image.jpg", uri: "file:///cache/image.jpg" };
const file = { localId: "u_file0001", kind: "file", name: "file.txt", uri: "file:///cache/file.txt" };
const model = { provider: "provider", model: "test-model", reasoningEffort: "high" };
const compiled = new Map();

// Load the real page, expanded composer and attachment tray in their own hook environment.
async function fixture(draft = {}, overrides = {}) {
  const screen = { keyboard: false, width: 320, height: 640, fontScale: 1.4 };
  const colors = codexColors("dark");
  const saved = [];
  const alerts = [];
  const owner = { accountId: "a", hostId: "h", bindingId: "b", registrationId: "r", schemaVersion: 1 };
  const business = {
    canAccessNewSessionDraft: () => true,
    loadNewSessionDraft: async () => ({ text: "第一行\n第二行", attachments: [image, file], permission: "danger-full-access", teamEnabled: true, model, ...draft }),
    saveNewSessionDraft: async (_, value) => { saved.push(value); },
    loadNewSessionModels: async () => ({ models: [{ ...model, label: "长模型名".repeat(30), reasoningEfforts: ["high"] }],
      permissions: [{ id: "danger-full-access", label: "Danger full access" }], presets: [{ id: "agent" }], canSelectPreset: true, canSelectPermission: true }),
    ...overrides,
  };
  const state = { active: owner, mode: "exclusive", canCreate: true, workspaces: [{ workspaceId: "w", title: "项目".repeat(45) }],
    caps: [CAP_ATTACHMENT, CAP_WORKSPACE_LIST, "session/send", "session/team/get", "session/team/update", "control/catalog", "session/settings/get", "session/settings/update"] };
  const props = { target: { scope: owner, workspaceId: "w", hostLabel: "我的电脑".repeat(20) }, business, state, onBusyChange: noop, onClose: noop };
  const slots = new Map();
  let cursor, current;
  function useState(initial) {
    const index = cursor++, values = current;
    if (!(index in values)) values[index] = initial;
    return [values[index], next => { values[index] = typeof next === "function" ? next(values[index]) : next; }];
  }
  const react = { useState, useRef: initial => useState({ current: initial })[0], useEffect(effect, deps) {
    const [prev, set] = useState();
    if (!prev || deps.some((dep, i) => dep !== prev[i])) { set(deps); effect(); }
  } };
  const deps = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { Pressable: "Pressable", View: "View", ScrollView: "ScrollView", Text: "Text", Image: "Image", Modal: "Modal",
      Keyboard: { dismiss: () => { screen.keyboard = false; } }, Alert: { alert: (...args) => alerts.push(args) }, useWindowDimensions: () => screen },
    "picker.ts": { isPickedAttachmentInCache: item => item.uri.startsWith("file:///cache/") },
    "useComposerReferences.ts": { useComposerReferences: () => ({}) },
    "useScreenInsets.ts": { screenEdges: () => ({}), useScreenInsets: () => ({ bottom: 24 }) },
    "useLayoutFrame.ts": { useKeyboardOpen: () => screen.keyboard },
    "tokens.ts": { metrics, useCodexFonts: () => metrics.font, useCodexColors: () => colors },
    "Primitives.tsx": { text: (fontSize, style) => ({ fontSize, ...style }), Hint: "Hint", ActionButton: "ActionButton", Pill: "Pill" },
    "ChatEffects.tsx": { ComposerInput: "TextInput", ChatReveal: "Reveal", useComposerHeight: size => size },
    "Motion.tsx": { useHaptics: () => noop, BusyIndicator: "BusyIndicator", ScalePressable: "ScalePressable" },
    "platform-business.ts": { NewSessionTeamError }, "platform-client.ts": { PlatformBusinessRpcError },
    "SessionModelPicker.tsx": { SessionModelPicker: "SessionModelPicker", modelEffortLabel: () => "高" },
  };
  for (const path of ["ui/hooks/useComposerTrigger.ts", "ui/codex/Composer.tsx", "ui/codex/NewSessionAttachments.tsx", "screens/NewSessionScreen.tsx"]) {
    const url = new URL(`../src/${path}`, import.meta.url);
    const require = createRequire(url);
    if (!compiled.has(path)) compiled.set(path, compileFunction(ts.transpileModule(readFileSync(url, "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, ["require", "exports"]));
    const exports = deps[path.split("/").at(-1)] = {};
    compiled.get(path)(id => deps[id.split("/").at(-1)] ?? (id.endsWith(".tsx") ? new Proxy({}, { get: (_, key) => key }) : require(id)), exports);
  }
  function render(component, props) {
    if (!slots.has(component)) slots.set(component, []);
    current = slots.get(component); cursor = 0;
    return component(props);
  }
  const draw = () => {
    const page = nodes(render(deps["NewSessionScreen.tsx"].NewSessionScreen, props));
    const composer = page.find(item => item.type === deps["Composer.tsx"].CodexComposer);
    const body = nodes(render(composer.type, composer.props));
    const dock = composer.props.dock;
    const tray = dock ? nodes(render(dock.type, dock.props)) : [];
    const all = [...page, ...body, ...tray];
    return { all, body, tray, composer: composer.props, input: body.find(item => item.type === "TextInput").props,
      byLabel: label => all.find(({ props }) => label.test(props.accessibilityLabel ?? props.label ?? ""))?.props,
      byText: text => all.find(item => item.type === "Text" && item.props.children === text)?.props,
      measure: height => page.find(item => item.props.onLayout).props.onLayout({ nativeEvent: { layout: { height } } }) };
  };
  draw(); await tick(); draw().measure(580);
  return { draw, saved, colors, screen, alerts, props };
}

test("expanded first message scrolls separately above the tray and toolbar as the keyboard opens", async () => {
  const { draw, colors, screen } = await fixture();
  const initial = draw();
  assert.equal(initial.composer.bottomInset, 24);
  assert.equal(initial.byText("完全访问").style.color, colors.danger);
  const options = initial.all.find(node => node.props.style?.flexDirection === "row" && node.props.children?.length === 3 &&
    node.props.children[0]?.props?.accessibilityLabel?.startsWith("Agent 预设"));
  assert.deepEqual(options.props.children.map(item => item.props.accessibilityLabel.split("，")[0]), ["Agent 预设", "权限预设", "Agent Team"]);
  screen.keyboard = true;
  initial.measure(320);
  initial.input.onFocus();
  initial.input.onChangeText("多行正文\n".repeat(500));
  const next = draw();
  assert.equal(next.input.value.length, 2500);
  assert.ok(next.input.multiline && next.input.scrollEnabled && next.input.disableFullscreenUI);
  assert.equal(next.input.submitBehavior, "newline");
  assert.equal(next.input.style.flex, 1);
  assert.equal(next.input.style.height, undefined);
  assert.equal(next.composer.bottomInset, 4);
  assert.ok(next.composer.accessory.props.style.maxHeight <= 100);
  assert.equal(next.tray[1].props.horizontal, true);
  assert.equal(next.tray[1].props.style.height, 80);
  const order = next.body.map(node => node.props.accessibilityLabel ?? node.props.label ?? node.type);
  assert.ok(order.indexOf("首条消息") < order.indexOf(next.composer.dock.type));
  assert.ok(order.indexOf(next.composer.dock.type) < order.indexOf("添加附件"));
  assert.equal(next.byLabel(/^创建并发送$/).disabled, false);
  assert.equal(next.byLabel(/^模型设置/).onPress, next.byLabel(/^对话思考强度，高/).onPress);
  next.measure(145);
  const short = draw();
  assert.ok(short.byText("新建会话 · 2 个附件"));
  assert.equal(short.tray.length, 0);
  assert.equal(short.input.value, next.input.value);
  assert.equal(short.byLabel(/^创建并发送$/).disabled, false);
  short.byLabel(/^收起键盘/).onPress();
  short.measure(580);
  assert.ok(draw().byLabel(/^预览图片 image/));
  next.byLabel(/^对话思考强度/).onPress();
  assert.equal(draw().all.find(node => node.type === "SessionModelPicker").props.current, model);
});

test("Team recovery retains the editor and only resumes sending on a separate explicit action", async () => {
  const actions = [];
  const { draw, saved } = await fixture({}, {
    async sendNewSessionDraft(_, draft, { save }) {
      actions.push("send");
      await save({ ...draft, sessionId: "new" });
      throw new NewSessionTeamError("session/not-found");
    },
    async checkNewSessionTeam(_, draft) { actions.push(`check ${draft.sessionId}`); },
  });
  draw().byLabel(/^创建并发送$/).onPress(); await tick();
  const failed = draw();
  assert.ok(failed.byText("会话已创建。消息和附件未发送，草稿已保留。"));
  assert.equal(failed.byText("暂时无法访问这个会话，草稿已保留。"), undefined);
  assert.equal(failed.byLabel(/^工作区，/).disabled, true);
  assert.equal(failed.byLabel(/^发送首条消息/).disabled, true);
  failed.byLabel(/^重试检查/).onPress(); await tick();
  assert.deepEqual(actions, ["send", "check new"]);
  assert.equal(draw().byLabel(/^发送首条消息/).disabled, false);
  draw().byLabel(/^发送首条消息/).onPress(); await tick();
  draw().byLabel(/^改用电脑默认/).onPress(); await tick();
  assert.deepEqual(actions, ["send", "check new", "send"]);
  assert.equal(saved.at(-1).sessionId, "new");
  assert.equal(saved.at(-1).teamEnabled, undefined);
  assert.deepEqual(saved.at(-1).attachments, [image, file]);
  assert.ok(draw().byText("Team 默认"));
});

test("local previews are cache-bound and removable, waiting and failed attachments have distinct actions", async () => {
  const outside = { ...image, localId: "other", name: "outside.jpg", uri: "file:///private/outside.jpg" };
  let fail;
  let calls = 0;
  const { draw, alerts, saved } = await fixture({ attachments: [image, file, outside] }, {
    async sendNewSessionDraft(_, draft, { onUpload }) {
      calls++;
      onUpload({ localId: image.localId, status: "uploading", progress: 0.25 });
      await new Promise(resolve => { fail = resolve; });
      onUpload({ localId: image.localId, status: "failed", progress: 0 });
      throw new Error("upload failed");
    },
  });
  const initial = draw();
  assert.equal(initial.byLabel(/^预览图片 outside/), undefined);
  assert.equal(initial.tray.some(n => n.props.source?.uri === outside.uri), false);
  initial.byLabel(/^预览图片 image/).onPress();
  assert.ok(draw().tray.some(n => n.type === "Image" && n.props.resizeMode === "contain"));
  draw().tray.find(n => n.type === "Modal").props.onRequestClose();
  draw().byLabel(/^创建并发送/).onPress();
  const uploading = draw();
  assert.ok(uploading.tray.some(n => n.type === "BusyIndicator"));
  assert.equal(uploading.byLabel(/file.txt，排队中/).disabled, true);
  assert.equal(uploading.byLabel(/^移除附件/), undefined);
  fail(); await tick();
  draw().byLabel(/上传失败，重试并发送/).onPress();
  assert.equal(calls, 1);
  assert.equal(alerts[0][2][1].text, "重试并发送");
  alerts[0][2][1].onPress();
  assert.equal(calls, 2);
  fail(); await tick();
  draw().byLabel(/^移除此附件/).onPress();
  assert.deepEqual(saved.at(-1).attachments, [file, outside]);
  assert.equal(draw().byLabel(/^重试并发送/), undefined);
});

test("non-Team missing sessions and uncertain operations keep their original recovery paths", async () => {
  const { draw } = await fixture({}, { async sendNewSessionDraft() { throw new PlatformBusinessRpcError("resource/not-found"); } });
  draw().byLabel(/^创建并发送/).onPress(); await tick();
  assert.equal(draw().byLabel(/^重试检查/), undefined);
  assert.ok(draw().byText("暂时无法访问这个会话，草稿已保留。"));
  const pending = await fixture({ sessionId: "new", pending: { kind: "send" } });
  pending.props.state.mode = "shared";
  assert.equal(pending.draw().input.editable, false);
  assert.ok(pending.draw().byLabel(/^核对上次操作/));
  assert.ok(pending.draw().byLabel(/^我已在电脑上核对/));
});

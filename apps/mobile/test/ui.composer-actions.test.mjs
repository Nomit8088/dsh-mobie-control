/** Exercise the real native composer actions without an Android renderer. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";

const root = new URL("../src/ui/codex/", import.meta.url);
const componentUrl = new URL("Composer.tsx", root).href;
const stubUrl = "composer-actions-test:components";
globalThis.__composerActions = { colors: codexColors("dark"), slots: [], cursor: 0 };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === componentUrl && ["react", "react-native", "./icons.tsx", "./tokens.ts"].includes(specifier)) {
      return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      export const View="View",TextInput="TextInput",Pressable="Pressable",ActivityIndicator="ActivityIndicator";
      export const ArrowUpIcon="ArrowUpIcon",CircleCloseIcon="CircleCloseIcon",PlusIcon="PlusIcon",SlidersIcon="SlidersIcon",SlashIcon="SlashIcon",StopIcon="StopIcon";
      export const useWindowDimensions=()=>({width:390,height:844});
      export const useCodexColors=()=>globalThis.__composerActions.colors;
      export const useEffect=()=>{};
      export const useState=initial=>{
        const harness=globalThis.__composerActions,index=harness.cursor++;
        if(!(index in harness.slots))harness.slots[index]=typeof initial==='function'?initial():initial;
        return [harness.slots[index],value=>{harness.slots[index]=typeof value==='function'?value(harness.slots[index]):value;}];
      };
      export const useRef=initial=>{
        const harness=globalThis.__composerActions,index=harness.cursor++;
        return harness.slots[index]??(harness.slots[index]={current:initial});
      };
      export {metrics} from ${JSON.stringify(new URL("palette.ts", root).href)};
    ` };
    if (url === componentUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
const { CodexComposer } = await import(componentUrl);
hooks.deregister();

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function buttons(tree) { return nodes(tree).filter(node => node.type === "Pressable"); }
function byLabel(tree, label) {
  const node = buttons(tree).find(row => row.props.accessibilityLabel === label);
  assert.ok(node, `Missing button ${label}; available: ${buttons(tree).map(row => row.props.accessibilityLabel).join(", ")}`);
  return node;
}
function icons(tree) { return nodes(tree).filter(node => typeof node.type === "string" && node.type.endsWith("Icon")).map(node => node.type); }
function fixture(scheme = "dark") {
  globalThis.__composerActions = { colors: codexColors(scheme), slots: [], cursor: 0 };
  const calls = [];
  const base = {
    value: "", placeholder: "发送消息…", bottomInset: 12,
    onChange: value => calls.push(["change", value]), onSend: () => calls.push(["send"]),
    onPlus: () => calls.push(["plus"]), onAction: () => calls.push(["action"]),
    onSendLongPress: () => calls.push(["options"]),
    // A former voice handler must not become an implicit fallback for the new action API.
    onMic: () => assert.fail("composer actions must never invoke voice"),
  };
  function render(patch = {}) {
    globalThis.__composerActions.cursor = 0;
    return CodexComposer({ ...base, ...patch });
  }
  return { calls, render };
}

for (const [actionKind, actionLabel, expectedIcon] of [
  ["controls", "快捷控制", "SlidersIcon"],
  ["stop", "停止当前回合", "StopIcon"],
  ["commands", "打开会话命令", "SlashIcon"],
]) {
  test(`empty ${actionKind} action uses its own icon and callback without sending or recording`, () => {
    for (const scheme of ["dark", "light"]) {
      const { calls, render } = fixture(scheme);
      const tree = render({ value: " \n ", actionKind, actionLabel, showSendOptions: true });
      const action = byLabel(tree, actionLabel);
      assert.deepEqual(icons(action), [expectedIcon]);
      assert.equal(action.props.disabled, false);
      assert.equal(buttons(tree).length, 3, "empty composer keeps separate attachment, action and send buttons");
      const send = byLabel(tree, "发送指令");
      assert.deepEqual(icons(send), ["ArrowUpIcon"]);
      assert.equal(send.props.disabled, true);
      assert.equal(send.props.onPress, undefined);
      assert.equal(send.props.onLongPress, undefined);
      assert.equal(send.props.accessibilityHint, "输入消息或添加附件后即可发送");
      assert.equal(buttons(tree).some(node => /语音|录音|麦克风/.test(node.props.accessibilityLabel)), false);
      assert.deepEqual(calls, [], "rendering does not trigger an action");
      action.props.onPress();
      assert.deepEqual(calls, [["action"]]);
      byLabel(tree, "添加附件").props.onPress();
      assert.deepEqual(calls, [["action"], ["plus"]]);
      const style = action.props.style({ pressed: false });
      assert.ok(style.minWidth >= 44 && style.minHeight >= 44);
    }
  });
}

test("the default empty action is controls; explicit canSend=false keeps draft input from sending", () => {
  const { calls, render } = fixture();
  assert.deepEqual(icons(byLabel(render(), "快捷控制")), ["SlidersIcon"]);
  const tree = render({ value: "尚不可发送的草稿", canSend: false, actionKind: "commands", actionLabel: "打开会话命令" });
  assert.deepEqual(icons(byLabel(tree, "打开会话命令")), ["SlashIcon"]);
  assert.equal(byLabel(tree, "发送指令").props.disabled, true);
  assert.equal(byLabel(tree, "发送指令").props.onPress, undefined);
  assert.deepEqual(calls, []);
});

test("send stays last and changes from disabled to enabled without replacing the action", () => {
  for (const scheme of ["dark", "light"]) {
    const { calls, render } = fixture(scheme);
    for (const patch of [{}, { value: " \n " }, { value: "", canSend: true }, { value: "draft", disabled: true }]) {
      const tree = render(patch);
      const send = byLabel(tree, "发送指令");
      assert.equal(buttons(tree).at(-1), send);
      assert.equal(send.props.disabled, true);
      assert.equal(send.props.onPress, undefined);
      const style = send.props.style({ pressed: false });
      assert.ok(style.minWidth >= 44 && style.minHeight >= 44);
      assert.ok(style.opacity < 1);
    }
    const typed = render({ value: "继续" });
    const send = byLabel(typed, "发送指令");
    assert.equal(buttons(typed).at(-1), send);
    assert.equal(send.props.disabled, false);
    send.props.onPress();
    assert.deepEqual(calls, [["send"]]);
    const cleared = byLabel(render({ value: "" }), "发送指令");
    assert.equal(cleared.props.disabled, true);
    assert.deepEqual(icons(cleared), ["ArrowUpIcon"]);
  }
});

test("actionDisabled and actionBusy independently expose unavailable and stopping states", () => {
  const { calls, render } = fixture();
  const unavailable = byLabel(render({ disabled: true, actionKind: "stop", actionLabel: "停止当前回合", actionDisabled: true }), "停止当前回合");
  assert.equal(unavailable.props.disabled, true);
  assert.deepEqual(unavailable.props.accessibilityState, { disabled: true, busy: false });
  assert.deepEqual(icons(unavailable), ["StopIcon"]);
  const stopping = byLabel(render({ actionKind: "stop", actionLabel: "正在停止", actionDisabled: true, actionBusy: true }), "正在停止");
  assert.equal(stopping.props.disabled, true);
  assert.equal(stopping.props.accessibilityState.busy, true);
  assert.equal(nodes(stopping).filter(node => node.type === "ActivityIndicator").length, 1);
  assert.deepEqual(icons(stopping), []);
  assert.deepEqual(calls, []);
});

test("text shows the send arrow; running mode choice and long press open options without sending", () => {
  const { calls, render } = fixture();
  const tree = render({ value: "继续检查", actionKind: "stop", actionLabel: "停止当前回合", showSendOptions: true, sendLabel: "排队发送" });
  const send = byLabel(tree, "排队发送");
  assert.deepEqual(icons(send), ["ArrowUpIcon"]);
  assert.equal(buttons(tree).some(node => node.props.accessibilityLabel === "停止当前回合"), false);
  const options = byLabel(tree, "选择发送模式");
  assert.deepEqual(icons(options), ["SlidersIcon"]);
  assert.deepEqual(calls, []);
  options.props.onPress();
  assert.deepEqual(calls, [["options"]]);
  assert.equal(send.props.delayLongPress, 350);
  send.props.onLongPress();
  assert.deepEqual(calls, [["options"], ["options"]]);
  send.props.onPress();
  assert.deepEqual(calls, [["options"], ["options"], ["send"]]);
});

test("idle text keeps long press available without adding a separate mode button", () => {
  const { calls, render } = fixture();
  const tree = render({ value: "新消息", sendLabel: "发送消息", showSendOptions: false });
  assert.equal(buttons(tree).some(node => node.props.accessibilityLabel === "选择发送模式"), false);
  const send = byLabel(tree, "发送消息");
  assert.equal(send.props.accessibilityHint, "长按选择发送模式");
  send.props.onLongPress();
  assert.deepEqual(calls, [["options"]]);
  const noHandler = render({ value: "新消息", showSendOptions: true, onSendLongPress: undefined });
  assert.equal(buttons(noHandler).some(node => node.props.accessibilityLabel === "选择发送模式"), false);
});

for (const busyProp of ["sending", "attachmentsBusy", "disabled"]) {
  test(`${busyProp} locks both send and mode choice while preserving the draft`, () => {
    const { calls, render } = fixture();
    const tree = render({ value: "保留草稿", showSendOptions: true, [busyProp]: true });
    const options = byLabel(tree, "选择发送模式");
    const send = byLabel(tree, busyProp === "disabled" ? "发送指令" : "正在发送");
    assert.equal(send.props.disabled, true);
    assert.equal(send.props.accessibilityState.disabled, true);
    assert.equal(options.props.disabled, true);
    assert.equal(options.props.accessibilityState.disabled, true);
    assert.equal(nodes(tree).find(node => node.type === "TextInput").props.value, "保留草稿");
    assert.equal(send.props.accessibilityState.busy, busyProp !== "disabled");
    assert.equal(nodes(send).some(node => node.type === "ActivityIndicator"), busyProp !== "disabled");
    assert.deepEqual(calls, []);
  });
}

test("attachments alone are sendable and keep the send callback distinct from attachment controls", () => {
  const { calls, render } = fixture();
  const tree = render({ hasAttachments: true, attachmentTray: "已选附件", plusExpanded: true, attachmentPanel: "附件菜单" });
  assert.deepEqual(icons(byLabel(tree, "发送指令")), ["ArrowUpIcon"]);
  assert.deepEqual(icons(byLabel(tree, "收起附件菜单")), ["CircleCloseIcon"]);
  byLabel(tree, "发送指令").props.onPress();
  assert.deepEqual(calls, [["send"]]);
  byLabel(tree, "收起附件菜单").props.onPress();
  assert.deepEqual(calls, [["send"], ["plus"]]);
  assert.equal(nodes(tree).some(node => node.props?.accessibilityLabel === "快捷控制"), false);
});

test("typing multiline text changes the draft without invoking action, options, voice or automatic send", () => {
  const { calls, render } = fixture();
  const tree = render();
  const input = nodes(tree).find(node => node.type === "TextInput");
  assert.equal(input.props.multiline, true);
  assert.equal(input.props.submitBehavior, "newline");
  assert.equal(input.props.blurOnSubmit, false);
  assert.equal(input.props.onSubmitEditing, undefined);
  input.props.onChangeText("第一行\n第二行");
  assert.deepEqual(calls, [["change", "第一行\n第二行"]]);
});

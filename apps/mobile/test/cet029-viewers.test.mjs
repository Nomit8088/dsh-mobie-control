import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import { WORKSPACE_REVIEW_LIMITS } from "@dsh-mobile/protocol";
import * as policy from "../src/computer/policy.ts";
import * as files from "../src/ui/codex/file-icon-kind.ts";
import * as helpers from "../src/ui/codex/bot-ui-helpers.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import { previewMode } from "../src/preview/model.ts";

// Exercise the actual JSX, callbacks and effects with inert native controls and local requests.
const jsx = (type, props, key) => ({ type, props, key });
const native = new Proxy({}, { get: (_, name) => name });
const subscription = { addEventListener: () => ({ remove() {} }) };
const tick = () => new Promise(resolve => setImmediate(resolve));
function mount(name, props, deps = {}) {
  const source = readFileSync(new URL(`../src/ui/codex/${name}.tsx`, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const hooks = [], effects = [];
  let slot, dirty;
  function useMemo(fn, keys) {
    const index = slot++, old = hooks[index];
    if (!old || !keys || keys.some((key, i) => !Object.is(key, old.keys[i]))) hooks[index] = { keys, value: fn() };
    return hooks[index].value;
  }
  const useEffect = (fn, keys) => useMemo(() => effects.push(fn), keys);
  const modules = {
    react: { useEffect, useLayoutEffect: useEffect, useMemo, useCallback: (fn, keys) => useMemo(() => fn, keys),
      useSyncExternalStore: (_, read) => read(), useRef: current => hooks[slot++] ??= { current },
      useState(initial) {
        const index = slot++;
        if (!(index in hooks)) hooks[index] = typeof initial === "function" ? initial() : initial;
        return [hooks[index], next => {
          const value = typeof next === "function" ? next(hooks[index]) : next;
          if (!Object.is(value, hooks[index])) { hooks[index] = value; dirty = true; }
        }];
      } },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { View: "View", Pressable: "Pressable", Text: "Text", AppState: subscription, BackHandler: subscription,
      StyleSheet: { create: styles => styles }, Keyboard: { dismiss() {} }, useWindowDimensions: () => ({ width: 320, height: 640, fontScale: 1.2 }) },
    "./tokens.ts": { metrics, useCodexColors: () => codexColors("dark"), useCodexFonts: () => metrics.font },
    "./Primitives.tsx": { text: (_, style) => style, Hint: "Hint", Card: "Card" },
    "../hooks/useScreenInsets.ts": { useScreenInsets: () => ({ left: 0, right: 0, bottom: 16 }), screenEdges: () => ({}) },
    "../hooks/useScreenOrientation.ts": { useModalOrientation: () => ({ supported: true }) },
    "../../theme/ThemeProvider.tsx": { useTheme: () => ({ resolvedScheme: "dark", reduceMotion: true }) },
    "./file-icon-kind.ts": files, "./bot-ui-helpers.ts": helpers, "../../computer/policy.ts": policy,
    ...deps,
  };
  const exports = {};
  compileFunction(js, ["require", "exports"])(id => modules[id] ?? native, exports);
  const nodes = node => node?.props ? [node, ...[node.props.children].flat(Infinity).flatMap(nodes)] : [];
  return () => {
    let view;
    do {
      slot = 0;
      dirty = false;
      view = exports[name](props);
      for (const run of effects.splice(0)) run();
    } while (dirty);
    return nodes(view);
  };
}

test("actual attachment and diff badges preserve archive, office and MIME formats without tiny text", () => {
  for (const [ext, kind] of [["7z", "archive"], ["rar", "archive"], ["tar.gz", "archive"], ["odt", "doc"], ["pages", "doc"], ["key", "ppt"], ["odp", "ppt"], ["numbers", "sheet"]]) {
    const name = `测试.${ext}`;
    assert.deepEqual(files.classifyFileIcon(name), { badge: ext.toUpperCase(), kind });
    assert.equal(previewMode(name), "download");
  }
  assert.equal(files.classifyFileIcon("backup.tar.gz", ".gz").badge, "TAR.GZ");
  assert.equal(files.classifyAttachmentIcon({ name: "blob", mimeType: "application/x-7z-compressed" }).badge, "7Z");
  const props = { name: "说明.odt", kind: "doc", size: 42 };
  const render = mount("FileTypeBadge", props);
  assert.equal(render().find(node => node.type === "Text").props.children, "ODT");
  props.size = 18;
  assert.equal(render().some(node => node.type === "Text"), false);
  assert.ok(render().some(node => node.type === "FileIcon"));
});

test("saving or cancelling on the same image preserves the WebView, a replacement remounts it", () => {
  const props = { file: { mode: "image", name: "test.png", bytes: new Uint8Array([7]) } };
  let mounts = 0;
  const render = mount("DeliverablePreview", props, {
    "expo-crypto": { randomUUID: () => String(++mounts) },
    "../../preview/model.ts": { encodeBase64: () => "Bw==" },
    "../../preview/viewer/document.ts": { buildViewerDocument: ({ nonce }) => nonce, viewerNeedsResourceDiscovery: () => false },
  });
  const web = () => render().find(node => node.type === "WebView");
  const initial = web();
  props.file = { ...props.file };
  assert.equal(web().key, initial.key);
  assert.equal(web().props.source, initial.props.source);
  props.file = { ...props.file, bytes: new Uint8Array([9]) };
  assert.notEqual(web().key, initial.key);
});

test("workspace retry reads the failed directory and an error never masquerades as an empty folder", async () => {
  const paths = [];
  const business = { async readWorkspaceTree(_, { path }) {
    paths.push(path);
    if (paths.length === 2) throw new Error("unavailable");
    return { path, entries: path ? [] : [{ kind: "dir", name: "assets", path: "assets" },
      { kind: "file", name: "large.txt", path: "large.txt", readable: false }], hasMore: false };
  } };
  const render = mount("WorkspaceTreeSheet", { sessionId: "session", business, busy: false }, {
    "@dsh-mobile/protocol": { WORKSPACE_REVIEW_LIMITS }, "./session-progress.ts": { formatByteSize: String },
  });
  const button = label => render().find(n => n.props.accessibilityLabel?.startsWith(label))?.props;
  render(); await tick();
  assert.equal(button("large.txt").disabled, true);
  button("assets").onPress(); await tick();
  assert.equal(render().some(n => n.props.children === "此目录为空"), false);
  button("重试读取目录").onPress(); await tick();
  assert.deepEqual(paths, ["", "assets", "assets"]);
  assert.equal(render().some(n => n.props.children === "此目录为空"), true);
});

test("only confirmed live Bot operation pulses, takeover and yielding stop the same mounted indicator", () => {
  const props = { mode: "live_operating", stateMode: "bot_active", summary: "摘要", onPress() {} };
  const render = mount("BotComputerPreviewCard", props);
  for (const [mode, icon] of [["bot_active", "ControlIcon"], ["human_takeover", "HandIcon"], ["yielding", "PauseIcon"], ["estop", "EmergencyStopIcon"], [null, "EyeIcon"]]) {
    props.stateMode = mode;
    const pulses = render().filter(node => node.type === "PulseView");
    assert.equal(pulses.length, 1);
    assert.equal(pulses[0].props.active, mode === "bot_active");
    assert.equal(pulses[0].props.children.type, icon);
  }
});

async function modal(pendingConfirmations = []) {
  const calls = [], notices = [], scripts = [];
  const props = {
    currentBotId: "test", pendingConfirmations, streaming: { tools: [], text: "" }, stateMode: "bot_active",
    computer: { enabled: true, botEnabled: true, tccReady: true, daemonOnline: true, screenLocked: false, controlMode: "bot_active" },
    onToast: message => notices.push(message),
    botStore: {
      openComputerStream: async () => ({ sessionId: "offline", display: { width: 1280, height: 800 }, controlMode: "bot_active" }),
      controlComputer(action, signal) {
        const request = Promise.withResolvers();
        calls.push({ action, signal, ...request });
        return request.promise;
      },
      refreshComputerStatus: async () => { calls.push({ action: "verify" }); return { context: props.computer }; },
    },
  };
  const render = mount("BotComputerModal", props, {
    "../../computer/native.ts": { getNativeBotComputerSupport: () => ({ streamProxySupported: true }),
      startNativeBotComputerStream: async () => ({ localSessionId: "mock" }), stopNativeBotComputerStream() {} },
    "../../computer/viewer.ts": { buildBotComputerViewerHtml: options => { assert.equal(options.initialInputLocked, true); return ""; } },
  });
  const button = label => render().find(node => node.type === "Pressable" && node.props.accessibilityLabel === label)?.props;
  const web = () => render().find(node => node.type === "WebView").props;
  const frame = data => web().onMessage({ nativeEvent: { data: JSON.stringify(data) } });
  assert.equal(button("接管电脑").disabled, true);
  await tick();
  web().ref({ injectJavaScript: script => scripts.push(script) });
  frame({ t: "viewer/ready", mode: "bot_active", width: 1280, height: 800, fps: 4 });
  assert.equal(button("接管电脑").disabled, true);
  frame({ t: "viewer/painted", source: "desktop" });
  assert.equal(button("接管电脑").disabled, false);
  return { props, calls, notices, scripts, frame, button, render };
}

test("fullscreen decisions stay on the original card and disappear on lock, takeover and disconnection", async () => {
  const card = id => ({ confirmation: { confirmId: id, turnId: 't', toolCallId: id, argsDigest: 'hash' } });
  const { render, props } = await modal([card('a'), card('b')]);
  const original = () => render().find(n => n.type === 'BotConfirmationCard');
  assert.equal(original().props.privateChat, true);
  props.pendingConfirmations.shift();
  assert.equal(original(), undefined);
  props.approval = jsx('Decision', {});
  const shown = () => render().some(n => n.type === 'Decision');
  assert.equal(shown(), true);
  props.computer.screenLocked = true;
  assert.equal(shown(), false);
  // Locking destroys the viewer. Each transition starts with a new live screen.
  for (const action of ['offline', 'takeover']) {
    const m = await modal();
    m.props.approval = jsx('Decision', {});
    assert.ok(m.render().some(n => n.type === 'Decision'));
    if (action === 'offline') m.props.computer.daemonOnline = false;
    else {
      m.button('接管电脑').onPress();
      assert.ok(!m.render().some(n => n.type === 'Decision'));
      m.frame({ t: 'viewer/state', mode: 'human_takeover' });
    }
    assert.ok(!m.render().some(n => n.type === 'Decision'));
  }
});

test("emergency stop supersedes takeover without accepting a late RPC or activating input", async () => {
  const { props, button, calls, scripts, notices, frame } = await modal();
  button("接管电脑").onPress();
  props.stateMode = "human_takeover";
  frame({ t: "viewer/state", mode: props.stateMode });
  assert.equal(button("正在请求接管").disabled, true);
  const stop = button("紧急停止电脑操作");
  assert.equal(stop.disabled, false);
  stop.onPress(); stop.onPress();
  assert.equal(button("正在急停").disabled, true);
  assert.deepEqual(calls.map(c => c.action), ["takeover", "estop"]);
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(notices, []);
  props.stateMode = "estop";
  frame({ t: "viewer/state", mode: props.stateMode });
  calls[1].resolve({ ok: true, action: "estop", controlMode: "estop" });
  await tick();
  calls[0].resolve({ ok: true, action: "takeover", controlMode: "human_takeover" });
  await tick();
  assert.equal(button("接管电脑").disabled, true);
  assert.deepEqual(notices, ["电脑已确认急停"]);
  assert.ok(!scripts.includes(policy.buildViewerCommandScript({ t: "setInputLocked", locked: false })));
});

test("mismatched response locks manual input until a read-only check, revocation disables stop", async () => {
  const { props, button, calls, scripts, notices, frame } = await modal();
  button("接管电脑").onPress();
  props.stateMode = "human_takeover";
  frame({ t: "viewer/state", mode: props.stateMode });
  calls[0].resolve({ ok: true, action: "release", controlMode: "human_takeover" });
  await tick();
  assert.deepEqual(notices, []);
  button("核实控制权").onPress();
  await tick();
  assert.equal(button("交还 Bot").disabled, false);
  assert.deepEqual(calls.map(c => c.action), ["takeover", "verify"]);
  assert.ok(scripts.includes(policy.buildViewerCommandScript({ t: "setInputLocked", locked: false })));
  frame({ t: "viewer/revoked", reason: "denied" });
  assert.equal(button("紧急停止电脑操作").disabled, true);
});

test("stop interrupts release, lost reply keeps input locked and a fresh screen requires explicit takeover", async () => {
  const { props, button, calls, scripts, notices, frame } = await modal();
  props.stateMode = "human_takeover";
  frame({ t: "viewer/state", mode: props.stateMode });
  button("交还 Bot").onPress();
  const stop = button("紧急停止电脑操作");
  assert.equal(stop.disabled, false);
  stop.onPress();
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve({ ok: true, action: "release", controlMode: "idle" });
  calls[1].reject(new Error("timeout"));
  await tick();
  assert.equal(button("核实控制权").disabled, false);
  assert.deepEqual(notices, []);
  assert.equal(scripts.at(-1), policy.buildViewerCommandScript({ t: "setInputLocked", locked: true }));
  const fresh = await modal();
  fresh.props.stateMode = "estop";
  fresh.frame({ t: "viewer/state", mode: "estop" });
  assert.equal(fresh.button("重新接管").disabled, false);
  assert.deepEqual(fresh.calls, []);
});

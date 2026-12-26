import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { normalizeBrowserInput } from "../src/computer/browser.ts";
import { buildViewerCommandScript, describeComputerStreamClose, parseViewerInboundMessage } from "../src/computer/policy.ts";
import { buildBotComputerViewerHtml } from "../src/computer/viewer.ts";
import { formatBotConfirmation, humanizeBotTool } from "../src/ui/codex/bot-ui-helpers.ts";

const status = {
  activeTabId: "a", tabs: [{ id: "a", title: "网站", url: "https://example.org/" }],
  downloads: ["data.csv"], autoDownload: false, idleMinutes: 30,
};
const chrome = { t: "source", source: "browser" };
const desktop = { t: "source", source: "desktop" };
const key = { t: "sendKey", action: "key_press", key: "enter" };
const refresh = { t: "browser", input: { action: "status" } };
const newTab = { t: "browser", input: { action: "new_tab" } };

test("Chrome control accepts bounded wire data and strips unneeded daemon fields", () => {
  const parse = data => parseViewerInboundMessage(JSON.stringify({ t: "viewer/browser", status: data }));
  assert.deepEqual(parse({ ...status, profileDir: "/private", tabs: [{ ...status.tabs[0], extra: true }] }).status, status);
  assert.ok(parse({ ...status, activeTabId: null, tabs: [] }));
  assert.ok(parse({ ...status, tabs: Array.from({ length: 32 }, (_, i) => ({ id: `${i}`, title: "A".repeat(512), url: "a".repeat(4096) })) }));
  for (const bad of [{ idleMinutes: 0 }, { idleMinutes: 121 }, { autoDownload: 1 }, { tabs: [null] },
    { tabs: [...status.tabs, ...status.tabs] }, { downloads: [true] }, { downloads: Array(51).fill("a") }]) {
    assert.equal(parse({ ...status, ...bad }), null);
  }
  for (const input of [{ action: "eval" }, { action: "close_tab" }, { action: "open", url: "file:///tmp" },
    { action: "open", url: "https://u:p@example.org" }, { action: "settings", idleMinutes: 145, autoDownload: true }]) {
    assert.equal(buildViewerCommandScript({ t: "browser", input }), null);
  }
  assert.deepEqual(normalizeBrowserInput({ action: "open", url: "https://example.org", extra: 1 }),
    { action: "open", url: "https://example.org/" });
  assert.equal(buildViewerCommandScript({ t: "source", source: "unknown" }), null);
  assert.match(humanizeBotTool({ toolName: "bot_computer_browser_confirm", phase: "awaiting_confirmation" }).label, /等待确认.*Chrome/);
});

test("Chrome confirmation shows the intended target and omits raw fields", () => {
  const view = formatBotConfirmation({ toolName: "bot_computer_browser_confirm", argsPreview: {
    action: "fill", textLength: 5, host: "example.org", text: "secret", url: "https://example.org/?key=secret",
  } });
  assert.ok(view.rows.some(field => field.value === "example.org"));
  assert.ok(view.rows.some(field => field.value === "5"));
  assert.doesNotMatch(JSON.stringify(view), /secret/);
});

test("legacy Chrome cards require an identifiable field and the exact selection before allowing approval", () => {
  const view = argsPreview => formatBotConfirmation({ toolName: "bot_computer_browser_confirm", argsPreview });
  const target = { action: "select", host: "example.org", label: "权限", ref: "e2" };
  const normal = view({ ...target, option: "admin" });
  assert.ok(normal.rows.some(row => row.label === "目标" && row.value === "权限"));
  assert.ok(normal.rows.some(row => row.label === "选项" && row.value === "admin"));
  assert.ok(!normal.approvalDisabled);
  for (const patch of [{ textLength: 5 }, { action: "fill", textLength: 12 }, { action: "type" },
    { action: "click", label: "确认…" }, { action: "click", label: "Pay TOKEN=[REDACTED]" },
    { action: "click", ref: undefined }, { option: "admin", label: "select" }]) {
    assert.equal(view({ ...target, ...patch }).approvalDisabled, true, JSON.stringify(patch));
  }
});

// Execute the actual offline script and inject the RN commands, including an out-of-order JPEG decode.
function viewer(browserReady) {
  const html = buildBotComputerViewerHtml({ width: 1280, height: 800, initialControlMode: "idle" });
  const packets = [], messages = [], paints = [], decodes = [], listeners = {};
  const ctx = { clearRect() { paints.push("clear"); }, drawImage(image) { paints.push(image.name); } };
  const element = {
    style: {}, classList: { add() {}, remove() {} }, getContext: () => ctx,
    addEventListener(event, callback) { listeners[event] = callback; },
  };
  let socket, timer;
  const context = vm.createContext({
    document: { getElementById: () => element }, location: { port: "5000" },
    window: { addEventListener() {}, ReactNativeWebView: { postMessage(raw) { messages.push(parseViewerInboundMessage(raw)); } } },
    WebSocket: class {
      constructor() { socket = this; this.readyState = 1; }
      send(raw) { packets.push(JSON.parse(raw)); }
      close(code, reason) { this.onclose({ code, reason }); }
    },
    ArrayBuffer, Blob, createImageBitmap: () => new Promise(resolve => decodes.push(resolve)),
    setTimeout(fn) { timer = fn; return 1; }, clearTimeout() { timer = null; },
  });
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  const fromServer = payload => socket.onmessage({ data: JSON.stringify(payload) });
  fromServer({ t: "ready", mode: "idle", browserReady });
  return {
    packets, messages, paints, fromServer,
    timeout() { timer(); },
    command(cmd) { vm.runInContext(buildViewerCommandScript(cmd), context); },
    tap() {
      listeners.touchstart({ preventDefault() {}, touches: [{ clientX: 0, clientY: 0 }] });
      listeners.touchend({ preventDefault() {}, touches: [] });
    },
    frame() {
      const data = new ArrayBuffer(18);
      const view = new DataView(data);
      view.setUint8(0, 1);
      view.setUint16(13, 1280);
      view.setUint16(15, 800);
      socket.onmessage({ data });
    },
    async decode(name) { decodes.shift()({ name }); await Promise.resolve(); },
  };
}

test("legacy viewer never sends a Chrome command and retains desktop takeover", async () => {
  const v = viewer(undefined);
  assert.equal(v.messages.at(-1).browserReady, undefined);
  v.command(chrome);
  v.fromServer(chrome);
  v.command(refresh);
  v.fromServer({ t: "state", mode: "human_takeover" });
  v.frame(); await v.decode("desktop");
  v.command(key);
  assert.deepEqual(v.packets, [{ t: "key", action: "key_press", key: "enter" }]);
});

test("watcher can query Chrome status but cannot send browser actions, keyboard or mouse", async () => {
  const v = viewer(true);
  assert.equal(v.messages.at(-1).browserReady, true);
  v.command(chrome);
  v.command(refresh);
  v.fromServer(chrome);
  v.frame(); await v.decode("browser");
  v.command(refresh);
  v.fromServer({ t: "browser", status });
  assert.deepEqual(v.messages.at(-1), { t: "viewer/browser", status });
  v.command(newTab); v.command(key); v.tap();
  assert.deepEqual(v.packets, [chrome, refresh]);
});

test("source switch waits for acknowledgement, discards stale JPEGs and routes takeover input only to the visible surface", async () => {
  const v = viewer(true);
  v.fromServer({ t: "state", mode: "human_takeover" });
  v.frame(); await v.decode("desktop");
  v.frame();
  v.command(chrome); v.command(key); v.tap();
  assert.deepEqual(v.paints, ["desktop"]);
  v.fromServer(chrome);
  v.frame();
  await v.decode("late desktop");
  v.command(key); v.tap();
  assert.deepEqual(v.paints, ["desktop", "clear"]);
  assert.deepEqual(v.packets, [chrome]);
  await v.decode("browser");
  v.command(newTab); v.command(key); v.tap();
  assert.deepEqual(v.packets, [chrome, newTab]);
  v.fromServer({ t: "browser", status });
  v.command(key); v.tap();
  assert.deepEqual(v.packets, [chrome, newTab]);
  v.frame(); await v.decode("new page");
  v.command(key); v.tap();
  assert.deepEqual(v.packets.slice(2).map(({ t, source }) => [t, source]), [["key", "browser"], ["mouse", "browser"]]);
  v.command(desktop);
  v.fromServer({ t: "browser", error: "unavailable" });
  v.command(key);
  assert.deepEqual(v.packets.at(-1), desktop);
  v.fromServer(desktop);
  v.frame(); await v.decode("desktop");
  v.command(newTab); v.command(key);
  assert.equal(v.packets.at(-1).source, undefined);
  assert.deepEqual(v.paints, ["desktop", "clear", "browser", "clear", "new page", "clear", "desktop"]);
});

test("unacknowledged switch closes the ambiguous stream and offers reconnection", () => {
  const v = viewer(true);
  v.command(chrome);
  v.timeout();
  const closed = v.messages.at(-1);
  assert.equal(closed.t, "viewer/closed");
  assert.equal(closed.code, 4010);
  assert.equal(describeComputerStreamClose(closed.code, closed.reason).canRetry, true);
});

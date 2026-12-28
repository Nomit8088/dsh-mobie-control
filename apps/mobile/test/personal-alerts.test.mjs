import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { DEFAULT_LIMITS } from "@dsh-mobile/protocol";
import { createPersonalAlerts } from "../src/personal/alerts.ts";

function fixture(kind = "workbench", targetId = "one") {
  const calls = [];
  let active = true;
  const native = {
    async configurePersonalAlerts(...args) { calls.push(["configure", ...args]); return args.at(-1); },
    async publishPersonalAlert(...args) { calls.push(["publish", ...args]); },
  };
  const client = { native, binding: { kind, keyRef: "ref", bindingId: "binding", targetId, grantRev: 2 }, connectionId: "socket",
    check() { if (!active) throw new Error("closed"); } };
  return { calls, client, native, retire() { active = false; }, alerts: createPersonalAlerts(client) };
}

const card = { t: "approval/request", sessionId: "session-private", pendingId: "pending-private", interactionKey: "private-key", text: "do not show" };
const done = { t: "event", sessionId: "session-private", seq: 3, event: { type: "turn/end", seq: 3, data: { output: "do not show" } } };

test("personal reminders are opt-in, redact payloads and deduplicate per target and resource", async () => {
  const a = fixture(), b = fixture("workbench", "two");
  a.alerts.receive(card);
  assert.deepEqual(a.calls, []);
  await a.alerts.configure("online");
  await b.alerts.configure("online");
  for (const sample of [a, b]) {
    sample.alerts.receive(card);
    sample.alerts.receive(card);
    sample.alerts.receive({ ...card, t: "interaction/closed" });
    sample.alerts.receive(card);
    sample.alerts.receive(done);
    sample.alerts.receive({ ...done, seq: 4 });
    sample.alerts.receive({ t: "pending_on_host", pending: true });
    sample.alerts.receive({ ...done, sessionId: "other-private" });
    assert.deepEqual(sample.calls.slice(1).map(row => row.at(-1)), ["show", "dismiss", "show", "show"]);
    assert.equal(sample.calls[1][3], sample.calls[2][3]);
    assert.notEqual(sample.calls[3][3], sample.calls[4][3]);
    assert.doesNotMatch(JSON.stringify(sample.calls), /private|do not show/);
  }
  assert.notEqual(a.calls[1][3], b.calls[1][3]);
});

test("only verified bot terminals notify and disposal blocks stale callbacks", async () => {
  const { alerts, calls, retire } = fixture("bot");
  const terminal = { t: "bot/turn/terminal", threadId: "private", turnId: "turn", requestId: "request", content: "do not show" };
  await alerts.configure("background");
  alerts.receive(card);
  alerts.receive(done);
  alerts.receive({ ...terminal, t: "bot/turn/delta" });
  alerts.receive(terminal);
  alerts.receive(terminal);
  alerts.clear();
  retire();
  alerts.receive({ ...terminal, turnId: "later" });
  alerts.dispose();
  assert.deepEqual(calls.map(row => row.at(-1)), ["background", "show", "clear", "off"]);
  assert.doesNotMatch(JSON.stringify(calls), /private|do not show/);
});

test("a late permission result, unsupported build or refusal cannot activate new alerts", async () => {
  const { native, alerts, calls } = fixture();
  let resume;
  native.configurePersonalAlerts = () => new Promise(resolve => { resume = resolve; });
  const pending = alerts.configure("background");
  native.configurePersonalAlerts = async () => "off";
  alerts.dispose();
  resume("background");
  await pending;
  assert.equal(alerts.getSnapshot(), "off");
  alerts.receive(done);
  assert.deepEqual(calls, []);
  for (const status of ["denied", "unavailable"]) {
    const sample = fixture();
    sample.native.configurePersonalAlerts = status === "denied" ? async () => status : undefined;
    await sample.alerts.configure("online");
    assert.equal(sample.alerts.getSnapshot(), status);
    sample.alerts.receive(done);
    assert.deepEqual(sample.calls, []);
  }
});

test("restricted background falls back to online delivery, and a changed grant or connection blocks it", async () => {
  for (const invalidate of [client => { client.binding.grantRev++; }, client => { client.connectionId = "next"; }]) {
    const { native, alerts, calls, client } = fixture();
    native.configurePersonalAlerts = async () => "restricted";
    await alerts.configure("background");
    assert.equal(alerts.getSnapshot(), "restricted");
    alerts.receive(card);
    assert.equal(calls.length, 1);
    invalidate(client);
    alerts.receive(done);
    assert.equal(calls.length, 1);
    alerts.dispose();
  }
});

const loadSettings = compileFunction(ts.transpileModule(readFileSync(new URL("../src/personal/AlertSettings.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText, ["exports", "require"]);

function settings(alerts) {
  const slots = [], listeners = new Set(), exports = {};
  let cursor;
  const AppState = { currentState: "active", addEventListener(_, fn) {
    listeners.add(fn); return { remove: () => listeners.delete(fn) };
  } };
  const jsx = (type, props) => ({ type, ...props });
  const mocks = { AppState, jsx, jsxs: jsx, text() {}, useCodexColors: () => ({}), useCodexFonts: () => ({}),
    useSyncExternalStore(_, get) { return get(); },
    useState(initial) { const i = cursor++; return [slots[i] ??= initial, value => { slots[i] = value; }]; },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useLayoutEffect(fn, deps) {
      const i = cursor++;
      if (slots[i] && deps.every((dep, j) => dep === slots[i].deps[j])) return;
      slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
    } };
  loadSettings(exports, () => mocks);
  function find(node, label) {
    if (Array.isArray(node)) return node.map(n => find(n, label)).find(Boolean);
    if (node?.label === label) return node;
    if (node?.children) return find(node.children, label);
  }
  return {
    button(label) { cursor = 0; return find(exports.AlertSettings({ alerts }), label); },
    change(state) { AppState.currentState = state; listeners.forEach(fn => fn(state)); },
    unmount() { slots.forEach(s => s?.cleanup?.()); assert.equal(listeners.size, 0); },
  };
}

test("N05 old settings cannot restart background service after off, re-enable or unmount", async () => {
  for (const step of ["off", "online", "unmount", "background"]) {
    const { alerts, calls } = fixture(), page = settings(alerts);
    await alerts.configure("online");
    const keep = page.button("后台保持本次连接");
    if (step === "unmount") page.unmount();
    else if (step === "background") { page.change("background"); page.change("active"); }
    else {
      page.button("关闭提醒").onPress(); await tick();
      if (step === "online") { page.button("开启在线提醒").onPress(); await tick(); }
    }
    const before = calls.length;
    keep.onPress(); await tick();
    assert.equal(calls.length, before, step);
    if (step !== "unmount") page.unmount();
  }
});

test("N05 a pending request is single-use and cancellation fences a late permission or service result", async () => {
  for (const mode of ["online", "background"]) for (const action of ["cancel", "background", "unmount"]) {
    const { native, alerts } = fixture(), page = settings(alerts), calls = [];
    if (mode === "background") await alerts.configure("online");
    const result = Promise.withResolvers();
    native.configurePersonalAlerts = async (_, __, requested) => {
      calls.push(requested); return requested === "off" ? "off" : result.promise;
    };
    const start = page.button(mode === "online" ? "开启在线提醒" : "后台保持本次连接");
    start.onPress(); start.onPress(); await tick();
    assert.deepEqual(calls, [mode]);
    if (action === "cancel") page.button("取消并关闭提醒").onPress();
    else if (action === "background") page.change("background");
    else page.unmount();
    await tick();
    assert.deepEqual(calls, [mode, "off"]);
    result.resolve(mode); await tick();
    assert.equal(alerts.getSnapshot(), "off");
    if (action !== "unmount") page.unmount();
  }
});

test("N05 closing immediately mutes delivery, and a failed close leaves only a retry", async () => {
  const { alerts, calls, native } = fixture(), page = settings(alerts);
  await alerts.configure("background");
  const close = Promise.withResolvers();
  native.configurePersonalAlerts = async () => close.promise;
  page.button("关闭提醒").onPress();
  alerts.receive(done);
  assert.equal(calls.length, 1);
  close.reject(Error("service unavailable")); await tick();
  assert.equal(page.button("开启在线提醒"), undefined);
  native.configurePersonalAlerts = async (_, __, mode) => mode;
  page.button("重试关闭提醒").onPress(); await tick();
  assert.equal(alerts.getSnapshot(), "off");
  page.unmount();
});

test("N05 a publish or service fault requests shutdown and never hides an unconfirmed stop", async () => {
  for (const fault of ["show", "dismiss", "clear", "start"]) {
    const { native, alerts, calls } = fixture(), page = settings(alerts);
    await alerts.configure("online");
    native.configurePersonalAlerts = async (...args) => { calls.push(["configure", ...args]); throw Error("failed"); };
    native.publishPersonalAlert = async () => { throw Error("failed"); };
    if (fault === "start") await alerts.configure("background");
    else if (fault === "clear") alerts.clear();
    else alerts.receive(fault === "show" ? done : { ...card, t: "interaction/closed" });
    await tick();
    assert.equal(calls.at(-1).at(-1), "off", fault);
    assert.ok(page.button("重试关闭提醒"));
    assert.equal(page.button("开启在线提醒"), undefined);
    page.unmount();
  }
});

test("N05 a missing stop receipt allows manual shutdown only and an old result cannot disable a later choice", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { native, alerts, calls } = fixture(), page = settings(alerts);
  await alerts.configure("background");
  const pending = Promise.withResolvers(), configure = native.configurePersonalAlerts;
  native.configurePersonalAlerts = async (...args) => { calls.push(["configure", ...args]); return pending.promise; };
  page.button("关闭提醒").onPress(); await tick();
  t.mock.timers.tick(DEFAULT_LIMITS.reqTimeoutMs); await tick();
  assert.ok(page.button("重试关闭提醒"));
  await alerts.configure("online");
  assert.deepEqual(calls.map(c => c.at(-1)), ["background", "off"]);
  native.configurePersonalAlerts = configure;
  page.button("重试关闭提醒").onPress(); await tick();
  page.button("开启在线提醒").onPress(); await tick();
  pending.resolve("off"); await tick();
  assert.equal(alerts.getSnapshot(), "online");
  assert.deepEqual(calls.map(c => c.at(-1)), ["background", "off", "off", "online"]);
  page.unmount();
});

test("N05 leaving the page during the first settings update cannot start a service after cancellation", async () => {
  const { alerts, calls } = fixture();
  const release = alerts.subscribe(() => { release(); alerts.leaveSettings(); });
  await alerts.configure("online"); await tick();
  assert.deepEqual(calls.map(c => c.at(-1)), ["off"]);
  assert.equal(alerts.getSnapshot(), "off");
});

test("N05 retiring the connection releases a pending shutdown even without a native receipt", async () => {
  const { alerts, native } = fixture();
  await alerts.configure("online");
  const late = Promise.withResolvers();
  native.configurePersonalAlerts = async () => late.promise;
  const stopping = alerts.configure("off");
  alerts.dispose();
  const released = await Promise.race([stopping.then(() => true), tick(false)]);
  late.resolve("off"); await tick();
  assert.equal(released, true);
  assert.equal(alerts.getSnapshot(), "off");
});

test("N05 cancelling a system prompt releases its waiter before permission is returned", async () => {
  const { alerts, native } = fixture();
  const late = Promise.withResolvers();
  native.configurePersonalAlerts = async (_, __, mode) => mode === "off" ? "off" : late.promise;
  const enabling = alerts.configure("online");
  await alerts.configure("off");
  const released = await Promise.race([enabling.then(() => true), tick(false)]);
  late.resolve("online"); await tick();
  assert.equal(released, true);
  assert.equal(alerts.getSnapshot(), "off");
});

test("N05 confirmed background settings survive leaving the page and stale notification failures cannot stop a new choice", async () => {
  const { alerts, native, calls } = fixture(), page = settings(alerts);
  await alerts.configure("background");
  page.button("停止后台保持"); page.change("background"); page.unmount();
  assert.equal(alerts.getSnapshot(), "background");
  const late = Promise.withResolvers();
  native.publishPersonalAlert = async () => late.promise;
  alerts.receive(done);
  await alerts.configure("off"); await alerts.configure("online");
  late.reject(Error("old")); await tick();
  assert.equal(alerts.getSnapshot(), "online");
  assert.deepEqual(calls.map(c => c.at(-1)), ["background", "off", "online"]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Node strips TS by default; this class uses a parameter property, so execute its compiled body.
const runtimeURL = new URL("../src/plugins/interactions.ts", import.meta.url).href;
const loader = registerHooks({ load(url, context, next) {
  if (url !== runtimeURL) return next(url, context);
  return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText };
} });
const { PluginInteractionSession } = await import(runtimeURL);
loader.deregister();

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const view = (extra = {}) => ({ viewId: "view-1", token: "opaque-token", expiresAt: 70_000, pluginId: "plugin-1", title: "检查插件", actions: [{ actionId: "submit", label: "执行" }], ...extra });
const completed = effects => ({ status: "completed", effects });
function fixture(overrides = {}, options = {}) {
  let time = 10_000, serial = 0;
  const calls = [], effects = [], card = view();
  const client = {
    capabilities: ["plugin/interactions/v1"],
    pluginInteractions: async sessionId => { calls.push(["list", sessionId]); return { views: [card] }; },
    invokePluginInteraction: async args => { calls.push(["invoke", args]); return completed([]); },
    cancelPluginInteraction: async args => { calls.push(["cancel", args]); return { cancelled: true }; }, ...overrides,
  };
  let owner = { scope: "host:binding:ready:g1:boot:session:panel", sessionId: "session-1", client, draftRevision: 1 };
  const session = new PluginInteractionSession({ readOwner: () => owner, now: () => time, id: () => `request-${++serial}`,
    applyEffect: (effect, authority) => effects.push([effect, authority]), ...options });
  return { session, client, calls, effects, card, get owner() { return owner; }, setOwner(next, sync = true) { owner = next; if (sync) session.sync(); },
    setTime(next) { time = next; }, count(name) { return calls.filter(call => call[0] === name).length; } };
}

test("capability and optional method gaps are explicit; loading, empty and failed reads differ", async () => {
  for (const override of [{ capabilities: undefined }, { capabilities: [] }, { pluginInteractions: undefined }]) {
    const f = fixture(override); await f.session.load(); assert.match(f.session.getSnapshot().message, /未提供插件交互/); assert.equal(f.count("list"), 0); f.session.dispose();
  }
  const wait = deferred(), f = fixture({ pluginInteractions: () => wait.promise });
  const loading = f.session.load(); assert.equal(f.session.getSnapshot().loading, true);
  wait.resolve({ views: [] }); await loading; assert.match(f.session.getSnapshot().message, /没有插件/);
  f.client.pluginInteractions = async () => { throw new Error("offline"); }; await f.session.load(); assert.match(f.session.getSnapshot().message, /无法读取/);
  f.session.dispose();
});

test("a real tap submits exact leased authority once and forwards a fixed original tap deadline", async () => {
  const f = fixture(); f.client.invokePluginInteraction = async args => { f.calls.push(["invoke", args]); return completed([{ type: "insert", text: "草稿" }, { type: "copy", text: "复制" }, { type: "toast", text: "完成" }]); };
  await f.session.load(); await f.session.invoke(f.card, "submit", { text: "hello", flags: ["a"], confirmed: true });
  assert.deepEqual(f.calls.find(call => call[0] === "invoke")[1], { sessionId: "session-1", viewId: "view-1", token: "opaque-token", actionId: "submit", values: { text: "hello", flags: ["a"], confirmed: true }, requestId: "request-1" });
  assert.deepEqual(f.effects.map(([effect]) => effect.type), ["insert", "copy", "toast"]);
  for (const [, owner] of f.effects) { assert.equal(owner.scope, f.owner.scope); assert.equal(owner.client, f.client); assert.equal(owner.draftRevision, 1); assert.equal(owner.tapExpiresAt, 13_000); }
  assert.deepEqual(f.session.getSnapshot().consumed, [f.card.viewId]); assert.equal(f.session.getSnapshot().busyViewId, undefined);
  await f.session.invoke(f.card, "submit", {}); assert.equal(f.count("invoke"), 1); f.session.dispose(); assert.equal(f.count("cancel"), 1);
});

for (const transition of ["scope", "client", "background", "closed"]) {
  test(`late list and result are retired on ${transition}, including A→B→A`, async () => {
    for (const phase of ["list", "invoke"]) {
      const wait = deferred(), f = fixture(); const original = f.owner;
      if (phase === "list") f.client.pluginInteractions = () => wait.promise;
      else { await f.session.load(); f.client.invokePluginInteraction = () => wait.promise; }
      const flight = phase === "list" ? f.session.load() : f.session.invoke(f.card, "submit", {});
      if (transition === "scope") { f.setOwner({ ...original, scope: "other" }); f.setOwner(original); }
      if (transition === "client") { f.setOwner({ ...original, client: { ...f.client } }); f.setOwner(original); }
      if (transition === "background") { f.session.setForeground(false); f.session.setForeground(true); }
      if (transition === "closed") { f.setOwner(null); f.setOwner(original); }
      wait.resolve(phase === "list" ? { views: [f.card] } : completed([{ type: "insert", text: "late" }, { type: "copy", text: "late" }]));
      await flight; assert.deepEqual(f.session.getSnapshot().views, []); assert.deepEqual(f.effects, []); f.session.dispose();
    }
  });
}

test("background startup and absent owner do not read or invoke until a new explicit foreground load", async () => {
  const f = fixture(), owner = f.owner; f.session.setForeground(false); await f.session.load(); await f.session.invoke(f.card, "submit", {}); assert.equal(f.calls.length, 0);
  f.session.setForeground(true); assert.equal(f.calls.length, 0); f.setOwner(null); await f.session.load(); assert.equal(f.calls.length, 0);
  f.setOwner(owner); await f.session.load(); assert.equal(f.count("list"), 1); f.session.dispose();
});

test("draft edit and edit→restore revision both reject insert while copy and toast retain the original tap", async () => {
  for (const revision of [2, 3]) {
    const wait = deferred(), f = fixture({ invokePluginInteraction: () => wait.promise }); await f.session.load(); const flight = f.session.invoke(f.card, "submit", {});
    f.setOwner({ ...f.owner, draftRevision: revision }); wait.resolve(completed([{ type: "insert", text: "do not overwrite" }, { type: "copy", text: "copy" }, { type: "toast", text: "done" }])); await flight;
    assert.deepEqual(f.effects.map(([effect]) => effect.type), ["copy", "toast"]); assert.match(f.session.getSnapshot().message, /草稿已修改/);
    assert.ok(f.effects.every(([, owner]) => owner.tapExpiresAt === 13_000)); f.session.dispose();
  }
});

for (const age of [0, 3000, 3001, -1, NaN, Infinity]) {
  test(`copy/toast/refresh use original tap age ${String(age)} with a 3-second inclusive boundary`, async () => {
    const wait = deferred(), f = fixture({ invokePluginInteraction: () => wait.promise }); await f.session.load();
    const flight = f.session.invoke(f.card, "submit", {}); f.setTime(10_000 + age); wait.resolve(completed([{ type: "copy", text: "copy" }, { type: "toast", text: "done" }, { type: "refresh" }])); await flight;
    const allowed = Number.isFinite(age) && age >= 0 && age <= 3000;
    assert.equal(f.effects.length, allowed ? 2 : 0); assert.equal(f.count("list"), allowed ? 2 : 1);
    assert.ok(f.effects.every(([, owner]) => owner.tapExpiresAt === 13_000)); f.session.dispose();
  });
}

test("each effect rechecks the same tap age and a refresh never replays later effects", async () => {
  const f = fixture(); f.client.invokePluginInteraction = async () => completed([{ type: "copy", text: "first" }, { type: "toast", text: "late" }, { type: "refresh" }]);
  // A consumer taking time cannot extend the deadline of the next effect.
  let time = 10_000;
  const delayed = new PluginInteractionSession({ readOwner: () => f.owner, now: () => time, id: () => "fixed",
    applyEffect: effect => { f.effects.push(effect); time = 13_001; } });
  await delayed.load(); await delayed.invoke(f.card, "submit", {}); assert.deepEqual(f.effects, [{ type: "copy", text: "first" }]); assert.equal(f.count("list"), 1); delayed.dispose();
  f.client.invokePluginInteraction = async () => completed([{ type: "refresh" }, { type: "copy", text: "must not run after refresh" }]);
  await f.session.load(); await f.session.invoke(f.card, "submit", {}); assert.equal(f.effects.length, 1); f.session.dispose();
});

for (const failure of ["unknown", "throw"]) {
  test(`${failure} consumes the lease and never retries, even with duplicate or later taps`, async () => {
    const wait = deferred(), f = fixture({ invokePluginInteraction: args => { f.calls.push(["invoke", args]); return wait.promise; } }); await f.session.load();
    const first = f.session.invoke(f.card, "submit", {}); const duplicate = f.session.invoke(f.card, "submit", {}); assert.equal(f.count("invoke"), 1);
    if (failure === "unknown") wait.resolve({ status: "unknown", effects: [] }); else wait.reject(new Error("timeout after dispatch"));
    await Promise.all([first, duplicate]); assert.match(f.session.getSnapshot().message, /未知|未能确认/); assert.deepEqual(f.effects, []);
    await f.session.invoke(f.card, "submit", {}); assert.equal(f.count("invoke"), 1); f.session.dispose(); assert.equal(f.count("cancel"), 1);
  });
}

test("a pending invocation blocks captured list refresh and all other cards until settlement", async () => {
  const wait = deferred(), second = view({ viewId: "view-2", token: "token-2" }), f = fixture();
  f.client.pluginInteractions = async () => { f.calls.push(["list"]); return { views: [f.card, second] }; };
  f.client.invokePluginInteraction = args => { f.calls.push(["invoke", args]); return wait.promise; };
  await f.session.load(); const pending = f.session.invoke(f.card, "submit", {});
  await f.session.load(); await f.session.invoke(second, "submit", {}); assert.equal(f.count("list"), 1); assert.equal(f.count("invoke"), 1);
  wait.resolve(completed([])); await pending; f.session.dispose(); assert.equal(f.count("cancel"), 2);
});

test("a listener retiring the owner after completion prevents every returned effect", async () => {
  const f = fixture({ invokePluginInteraction: async () => completed([{ type: "insert", text: "late" }, { type: "copy", text: "late" }, { type: "refresh" }]) });
  await f.session.load(); const remove = f.session.subscribe(() => { if (f.session.getSnapshot().message?.startsWith("已提交")) f.setOwner(null); });
  await f.session.invoke(f.card, "submit", {}); assert.deepEqual(f.effects, []); assert.equal(f.count("list"), 1); remove(); f.session.dispose();
});

test("expired, forged and unavailable invoke views never dispatch", async () => {
  for (const expiresAt of [10_000, 9999, NaN, Infinity]) { const f = fixture(); f.card.expiresAt = expiresAt; await f.session.load(); await f.session.invoke(f.card, "submit", {}); assert.equal(f.count("invoke"), 0); assert.match(f.session.getSnapshot().message, /过期/); f.session.dispose(); }
  const f = fixture(); await f.session.load(); await f.session.invoke({ ...f.card }, "submit", {}); assert.equal(f.count("invoke"), 0);
  f.client.invokePluginInteraction = undefined; await f.session.invoke(f.card, "submit", {}); assert.equal(f.count("invoke"), 0); f.session.dispose();
});

test("dispose best-effort cancels all current leases once, absorbs failure and retires late reads", async () => {
  const f = fixture(), other = view({ viewId: "view-2", token: "token-2" }); f.client.pluginInteractions = async () => ({ views: [f.card, other] }); await f.session.load();
  await f.session.invoke(f.card, "submit", {}); f.client.cancelPluginInteraction = args => { f.calls.push(["cancel", args]); return Promise.reject(new Error("offline")); };
  f.session.dispose(); f.session.dispose(); await Promise.resolve(); assert.deepEqual(f.calls.filter(call => call[0] === "cancel"), [
    ["cancel", { sessionId: "session-1", viewId: "view-1", token: "opaque-token" }], ["cancel", { sessionId: "session-1", viewId: "view-2", token: "token-2" }],
  ]);
  const wait = deferred(), late = fixture({ pluginInteractions: () => wait.promise }); const pending = late.session.load(); late.session.dispose(); wait.resolve({ views: [late.card] }); await pending; assert.deepEqual(late.session.getSnapshot().views, []);
});

test("disposing an in-flight lease cancels its handler once and rejects every late effect", async () => {
  const wait = deferred(), f = fixture({ invokePluginInteraction: args => { f.calls.push(["invoke", args]); return wait.promise; } });
  await f.session.load(); const pending = f.session.invoke(f.card, "submit", {}); assert.equal(f.session.getSnapshot().busyViewId, f.card.viewId);
  f.session.dispose(); f.session.dispose(); assert.deepEqual(f.calls.filter(call => call[0] === "cancel"), [["cancel", { sessionId: "session-1", viewId: "view-1", token: "opaque-token" }]]);
  wait.resolve(completed([{ type: "insert", text: "late" }, { type: "copy", text: "late" }, { type: "refresh" }])); await pending;
  assert.deepEqual(f.effects, []); assert.equal(f.count("list"), 1); assert.equal(f.count("invoke"), 1);
});

test("native effect retirement is synchronous on scope A→B→A, background and dispose", async () => {
  const retired = [], f = fixture({}, { onRetire: () => retired.push("retired") }); await f.session.load();
  const initial = f.owner, before = retired.length;
  f.setOwner({ ...initial, scope: "other" }); assert.equal(retired.length, before + 1);
  f.setOwner(initial); assert.equal(retired.length, before + 2);
  const stable = retired.length; f.setOwner({ ...initial, draftRevision: 2 }); f.session.sync(); assert.equal(retired.length, stable);
  f.session.setForeground(false); assert.equal(retired.length, stable + 1); f.session.setForeground(false); assert.equal(retired.length, stable + 1);
  f.session.setForeground(true); const resumed = retired.length; f.session.dispose(); assert.equal(retired.length, resumed + 1); f.session.dispose(); assert.equal(retired.length, resumed + 1);
});

test("retirement precedes the notification that clears old leases", async () => {
  let retired = 0; const f = fixture({}, { onRetire: () => { retired++; } }); await f.session.load(); const before = retired;
  let notified = false; const remove = f.session.subscribe(() => { if (f.session.getSnapshot().views.length === 0) { notified = true; assert.equal(retired, before + 1); } });
  f.setOwner(null); assert.equal(notified, true); remove(); f.session.dispose();
});

test("dispose never sends cancellation through a retired connection", async () => {
  const f = fixture(); await f.session.load(); f.setOwner({ ...f.owner, scope: "another-host", client: { ...f.client } }, false); f.session.dispose(); assert.equal(f.count("cancel"), 0);
});

for (const transition of ["background", "scope", "dispose"]) {
  test(`a repointed client never receives retired lease cancellation on ${transition}`, async () => {
    const wait = deferred(), retired = [], f = fixture({ invokePluginInteraction: () => wait.promise }, { onRetire: () => retired.push("retired") });
    let current = true;
    f.setOwner({ ...f.owner, isConnectionCurrent: () => current }); await f.session.load();
    const pending = f.session.invoke(f.card, "submit", {}), before = retired.length;
    // The AppClient object survives host changes; object equality cannot authorize an old cancellation.
    current = false;
    if (transition === "background") f.session.setForeground(false);
    if (transition === "scope") f.setOwner({ ...f.owner, scope: "other-host:same-client" });
    if (transition === "dispose") f.session.dispose();
    assert.equal(retired.length, before + 1); assert.equal(f.count("cancel"), 0);
    wait.resolve(completed([{ type: "insert", text: "late" }, { type: "copy", text: "late" }, { type: "refresh" }])); await pending;
    assert.deepEqual(f.effects, []); assert.equal(f.count("list"), 1); f.session.dispose(); assert.equal(f.count("cancel"), 0);
  });
}

test("closing an owner still cancels its in-flight lease when the original connection remains current", async () => {
  const wait = deferred(), f = fixture({ invokePluginInteraction: () => wait.promise });
  f.setOwner({ ...f.owner, isConnectionCurrent: () => true }); await f.session.load(); const pending = f.session.invoke(f.card, "submit", {});
  f.setOwner(null); assert.equal(f.count("cancel"), 1); f.session.dispose(); assert.equal(f.count("cancel"), 1);
  wait.resolve(completed([{ type: "copy", text: "late" }])); await pending; assert.deepEqual(f.effects, []);
});

test("retiring ownership synchronously from a busy notification prevents the captured write dispatch", async () => {
  const f = fixture(); await f.session.load(); const remove = f.session.subscribe(() => { if (f.session.getSnapshot().busyViewId) f.setOwner(null); });
  await f.session.invoke(f.card, "submit", {}); assert.equal(f.count("invoke"), 0); assert.deepEqual(f.effects, []); remove(); f.session.dispose();
});

test("retiring ownership synchronously from loading prevents the captured read dispatch", async () => {
  const f = fixture(); const remove = f.session.subscribe(() => { if (f.session.getSnapshot().loading) f.setOwner(null); });
  await f.session.load(); assert.equal(f.count("list"), 0); remove(); f.session.dispose();
});

import test from "node:test";
import assert from "node:assert/strict";
import { createSpeechInput } from "../src/speech/runtime.ts";
import { createNativeSpeechInput } from "../src/speech/native.ts";

function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture(patch = {}) {
  let draft = { scope: "host:binding:generation:boot:session:local-draft", revision: 0, text: "原稿" };
  const listeners = new Set(), timers = new Set(), applied = [];
  const calls = { probes: 0, permissions: 0, starts: [], stops: [], cancels: [] };
  const bridge = {
    async capabilities() { calls.probes++; return { available: true }; },
    async requestPermission() { calls.permissions++; return "granted"; },
    async start(id) { calls.starts.push(id); }, async stop(id) { calls.stops.push(id); }, async cancel(id) { calls.cancels.push(id); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, ...patch,
  };
  const session = createSpeechInput(bridge, { schedule(callback, delay) {
    const timer = { callback, delay }; timers.add(timer); return () => timers.delete(timer);
  } }).createSession({ readDraft: () => draft, applyDraft: text => { applied.push(text); draft = { ...draft, text, revision: draft.revision + 1 }; } });
  return { session, bridge, calls, timers, applied, listeners,
    get draft() { return draft; }, set draft(value) { draft = value; },
    event(kind, extra = {}, requestId = calls.starts.at(-1)) { for (const listener of [...listeners]) listener({ kind, requestId, ...extra }); },
  };
}

test("capability probes never prompt; final text appends exactly once after listening and stop", async t => {
  const f = fixture(); t.after(() => f.session.dispose());
  const snapshots = []; f.session.subscribe(() => snapshots.push(f.session.getSnapshot()));
  await f.session.refresh(); assert.equal(f.calls.permissions, 0); assert.equal(f.session.getSnapshot().availability, "available");
  await f.session.start(); assert.equal(f.session.getSnapshot().phase, "starting");
  f.event("listening"); assert.equal(f.session.getSnapshot().phase, "listening");
  await f.session.stop(); assert.equal(f.session.getSnapshot().phase, "transcribing"); assert.deepEqual(f.calls.stops, f.calls.starts);
  f.event("result", { text: "  新的文字  " }); f.event("result", { text: "重复结果" });
  assert.deepEqual(f.applied, ["原稿 新的文字"]); assert.equal(f.session.getSnapshot().phase, "idle");
  assert.equal(f.timers.size, 0); assert.deepEqual(f.calls.cancels, f.calls.starts); assert.ok(snapshots.every(Object.isFrozen));
});

for (const permission of ["denied", "blocked"]) test(`permission ${permission} leaves draft intact and never starts native recording`, async t => {
  const f = fixture({ async requestPermission() { return permission; } }); t.after(() => f.session.dispose());
  await f.session.start(); assert.deepEqual(f.calls.starts, []); assert.deepEqual(f.applied, []);
  assert.equal(f.session.getSnapshot().error, permission === "blocked" ? "permission_blocked" : "permission_denied");
});

test("unavailable services, older APKs and absent event methods downgrade without requesting permission", async t => {
  const f = fixture({ async capabilities() { return { available: false }; } }); t.after(() => f.session.dispose());
  await f.session.start(); assert.equal(f.calls.permissions, 0); assert.equal(f.session.getSnapshot().error, "unavailable");
  for (const native of [{}, { speechCapabilities: async () => ({ available: true }) }]) {
    const session = createNativeSpeechInput(native).createSession({ readDraft: () => f.draft, applyDraft() { assert.fail("no draft write"); } });
    await session.refresh(); await session.start(); assert.equal(session.getSnapshot().availability, "unavailable"); assert.equal(session.getSnapshot().error, "unavailable"); session.dispose();
  }
});

for (const mutation of ["scope", "edit", "edit-then-restore", "inactive"]) test(`permission completion is fenced after ${mutation}`, async t => {
  const permission = deferred(), f = fixture({ requestPermission: () => permission.promise }); t.after(() => f.session.dispose());
  const starting = f.session.start(); await Promise.resolve();
  if (mutation === "scope") f.draft = { ...f.draft, scope: "other host/binding/generation/session/draft" };
  else if (mutation === "edit") f.draft = { ...f.draft, text: "用户输入", revision: 1 };
  else if (mutation === "edit-then-restore") f.draft = { ...f.draft, revision: 2 };
  else f.draft = null;
  permission.resolve("granted"); await starting;
  assert.deepEqual(f.calls.starts, []); assert.deepEqual(f.applied, []); assert.equal(f.session.getSnapshot().phase, "idle");
});

test("sync cancels a running recognizer before a scope returns, fencing A→B→A", async t => {
  const f = fixture(); t.after(() => f.session.dispose()); await f.session.start();
  const original = f.draft, id = f.calls.starts[0];
  f.draft = { ...original, scope: "other" }; f.session.sync(); f.draft = original;
  f.event("result", { text: "旧结果" }, id);
  assert.deepEqual(f.calls.cancels, [id]); assert.deepEqual(f.applied, []);
});

test("cancellation, background, disposal and late events never write or stop a newer request", async () => {
  const f = fixture(); await f.session.start(); const old = f.calls.starts[0];
  f.session.cancel(); await f.session.start(); const current = f.calls.starts[1];
  f.event("result", { text: "旧结果" }, old); f.event("error", { code: "network" }, old);
  assert.equal(f.session.getSnapshot().phase, "starting"); assert.deepEqual(f.applied, []);
  f.session.setForeground(false); assert.equal(f.session.getSnapshot().phase, "idle");
  await f.session.start(); assert.equal(f.calls.starts.length, 2);
  f.event("result", { text: "后台结果" }, current); f.session.setForeground(true); await f.session.start();
  const last = f.calls.starts[2]; f.session.dispose(); f.event("result", { text: "卸载结果" }, last);
  assert.deepEqual(f.applied, []); assert.deepEqual(f.calls.cancels, [old, current, last]); assert.equal(f.listeners.size, 0); assert.equal(f.timers.size, 0);
});

test("cancel while permission is pending allows a fresh run and rejects the old permission response", async t => {
  const permissions = [deferred(), deferred()]; let index = 0;
  const f = fixture({ requestPermission: () => permissions[index++].promise }); t.after(() => f.session.dispose());
  const old = f.session.start(); await Promise.resolve(); f.session.cancel();
  const fresh = f.session.start(); await Promise.resolve(); permissions[1].resolve("granted"); await fresh;
  permissions[0].resolve("granted"); await old;
  assert.equal(f.calls.starts.length, 1); f.event("result", { text: "新识别" }); assert.deepEqual(f.applied, ["原稿 新识别"]);
});

test("native synchronous results and rejected start/stop calls leave no active run", async t => {
  let f = fixture({ async start(id) { f.calls.starts.push(id); f.event("result", { text: "同步文字" }, id); } });
  t.after(() => f.session.dispose()); await f.session.start(); assert.deepEqual(f.applied, ["原稿 同步文字"]); assert.equal(f.timers.size, 0);
  const bad = fixture({ async start() { throw new Error("native failed"); } }); t.after(() => bad.session.dispose());
  await bad.session.start(); assert.equal(bad.session.getSnapshot().error, "failed"); assert.equal(bad.timers.size, 0);
  const stopping = fixture({ async stop() { throw new Error("native failed"); } }); t.after(() => stopping.session.dispose());
  await stopping.session.start(); stopping.event("listening"); await stopping.session.stop(); assert.equal(stopping.session.getSnapshot().error, "failed");
});

test("timeouts cancel native and allow retry; partial and duplicate lifecycle events do not commit", async t => {
  const f = fixture(); t.after(() => f.session.dispose()); await f.session.start();
  f.event("partial", { text: "猜测" }); assert.deepEqual(f.applied, []);
  f.event("listening"); f.event("transcribing"); f.event("listening"); assert.equal(f.session.getSnapshot().phase, "transcribing");
  const timer = [...f.timers][0]; assert.equal(timer.delay, 15_000); timer.callback();
  assert.equal(f.session.getSnapshot().error, "timeout"); assert.equal(f.timers.size, 0);
  await f.session.start(); f.event("error", { code: "vendor error leaks no message" }); assert.equal(f.session.getSnapshot().error, "failed");
});

test("empty and oversized results preserve the draft; whitespace is preserved on successful append", async t => {
  const f = fixture(); t.after(() => f.session.dispose()); await f.session.start(); f.event("result", { text: "  " });
  assert.equal(f.session.getSnapshot().error, "no_match"); assert.deepEqual(f.applied, []);
  await f.session.start(); f.event("result", { text: "x".repeat(32768) }); assert.equal(f.session.getSnapshot().error, "too_long"); assert.deepEqual(f.applied, []);
  f.draft = { ...f.draft, text: "保留换行\n" }; await f.session.start(); f.event("result", { text: "新行" }); assert.deepEqual(f.applied, ["保留换行\n新行"]);
});

test("duplicate starts request one microphone session and an idle listener cannot redirect the completed result", async t => {
  const permission = deferred(), f = fixture({ requestPermission: () => permission.promise }); t.after(() => f.session.dispose());
  const pending = f.session.start(); await Promise.resolve(); await f.session.start();
  permission.resolve("granted"); await pending; assert.equal(f.calls.starts.length, 1);
  f.session.subscribe(() => { if (f.session.getSnapshot().phase === "idle") f.draft = { ...f.draft, scope: "new owner" }; });
  f.event("result", { text: "已退役作用域的文本" }); assert.deepEqual(f.applied, []);
});

test("native adapter passes exact request ids/events and removes the listener on composer disposal", async () => {
  const calls = []; let listener, removed = 0;
  const native = {
    async speechCapabilities() { assert.equal(this, native); return { available: true }; }, async speechRequestPermission() { return "granted"; },
    async speechStart(id) { calls.push(["start", id]); }, async speechStop(id) { calls.push(["stop", id]); }, async speechCancel(id) { calls.push(["cancel", id]); },
    addListener(name, callback) { assert.equal(name, "onSpeechEvent"); listener = callback; return { remove: () => removed++ }; },
  };
  let result;
  const session = createNativeSpeechInput(native).createSession({ readDraft: () => ({ scope: "s", revision: 0, text: "" }), applyDraft: text => { result = text; } });
  await session.start(); const id = calls[0][1]; listener({ requestId: "other", kind: "result", text: "wrong" }); assert.equal(result, undefined);
  listener({ requestId: id, kind: "listening" }); await session.stop(); listener({ requestId: id, kind: "result", text: "正确" });
  assert.equal(result, "正确"); assert.deepEqual(calls, [["start", id], ["stop", id], ["cancel", id]]); session.dispose(); assert.equal(removed, 1);
});

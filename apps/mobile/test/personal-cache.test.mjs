import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as cacheModule from "../src/personal/cache.ts";
import { PersonalCache, blockPersonalCache, readOffline, saveOfflineDraft } from "../src/personal/cache.ts";

const bytes = n => randomBytes(n).toString("base64url");
function setup() {
  const keyRef = randomBytes(16).toString("hex");
  const binding = { keyRef, kind: "workbench", name: "pc", targetId: bytes(16), signKey: bytes(32), pin: bytes(32),
    endpoint: "wss://192.168.0.23:9080/personal/pair/v1", bindingId: bytes(16), deviceKey: bytes(32), scopeHash: bytes(32), grantRev: 4 };
  const db = new Map([["operations", "keep-operations"]]);
  const native = {
    async getPersonalBinding(key) { return key === keyRef ? JSON.stringify(binding) : null; },
    async getPersonalIdentity(ref) { return { keyRef: ref, publicKeyB64url: binding.deviceKey }; },
    async personalStorageGet(ref, key) { assert.equal(ref, keyRef); return db.get(key) ?? null; },
    async personalStorageSet(ref, key, data) { assert.equal(ref, keyRef); assert.ok(Buffer.byteLength(data) <= 1048576); db.set(key, data); },
    async personalStorageDelete(ref, key) { db.delete(key); },
  };
  const context = { kind: "workbench", ownerRef: bytes(16), validUntil: Date.now() + 3600000 };
  const client = { binding, context, native, check() {} };
  const cache = new PersonalCache(client);
  const read = () => readOffline(native, keyRef);
  return { keyRef, binding, db, native, context, client, cache, read };
}
const chat = { sessionId: "s1", items: [
  { kind: "user", seq: 1, time: 1, text: "hello", attachments: [{ uri: "private-file" }] },
  { kind: "assistant", seq: 2, time: 2, text: "answer" },
  { kind: "tool", text: "private-tool", input: { text: "private-input" } },
  { kind: "approval", text: "private-approval" }, { kind: "deliverable", text: "private-bytes" },
], streaming: { text: "private-stream" } };

test("N01 cache is opt-in, stores only durable message text, and never reads or sends a draft as a request", async () => {
  const f = setup();
  await f.cache.sync(["s1", "s2"]);
  await f.cache.remember(chat, "title");
  assert.equal(f.db.has("offline"), false);
  await f.cache.remember(chat, "title", true);
  assert.ok(!f.db.get("offline").includes("private-"));
  const [session] = await f.read();
  assert.deepEqual(session.messages.map(m => m.text), ["hello", "answer"]);
  assert.ok(session.verifiedAt > 0);
  await saveOfflineDraft(f.native, f.keyRef, session, "offline only");
  await assert.rejects(saveOfflineDraft(f.native, f.keyRef, session, "overwrite"));
  await f.cache.remember({ ...chat, sessionId: "s2" }, "title", true);
  await f.cache.remember(chat, "new title");
  const rows = await f.read();
  assert.equal(rows.find(r => r.sessionId === "s1").draft, "offline only");
  assert.equal(rows.find(r => r.sessionId === "s2").draft, "");
  await f.cache.sync(["s2"]);
  assert.deepEqual((await f.read()).map(r => r.sessionId), ["s2"]);
  await f.cache.forget("s2"); assert.equal(f.db.has("offline"), false);
  assert.equal(f.db.get("operations"), "keep-operations");
});

test("X01 owner, binding, grant, target or device change fences offline state, no reuse after re-grant", async () => {
  for (const field of ["targetId", "deviceKey", "bindingId", "grantRev", "scopeHash", "pin", "signKey", "ownerRef"]) {
    const f = setup(); await f.cache.sync(["s1"]); await f.cache.remember(chat, "title", true);
    const [session] = await f.read();
    if (field === "ownerRef") f.context.ownerRef = bytes(16);
    else f.binding[field] = field === "grantRev" ? 5 : bytes(["bindingId", "targetId"].includes(field) ? 16 : 32);
    await new PersonalCache(f.client).sync(["s1"]);
    assert.deepEqual(await f.read(), []);
    await assert.rejects(saveOfflineDraft(f.native, f.keyRef, session, "unsafe"));
  }
});

test("X03 an unverified denial quarantines the cache. Lock, expiry, rollback and removal hide all text and drafts", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
  const f = setup(); await f.cache.sync(["s1"]); await f.cache.remember(chat, "title", true);
  await blockPersonalCache(f.native, f.keyRef);
  assert.deepEqual(await f.read(), []); assert.ok(f.db.get("offline").includes("hello"));
  await new PersonalCache(f.client).sync(["s1"]); assert.equal((await f.read()).length, 1);
  f.db.set("unbind", "pending"); assert.deepEqual(await f.read(), []); f.db.delete("unbind");
  t.mock.timers.setTime(1699999999000); assert.deepEqual(await f.read(), []);
  t.mock.timers.setTime(f.context.validUntil); assert.deepEqual(await f.read(), []);
  f.native.getPersonalIdentity = async () => { throw new Error("locked"); };
  await assert.rejects(f.read());
});

test("an unauthorized session, corrupt envelope or missing readback cannot enable offline mode", async () => {
  const f = setup(); await f.cache.sync(["other"]);
  await assert.rejects(f.cache.remember(chat, "title", true));
  await f.cache.sync(["s1"]);
  f.native.personalStorageSet = async () => {};
  await assert.rejects(f.cache.remember(chat, "title", true));
  f.db.set("offline", "{broken");
  await assert.rejects(f.read());
  assert.equal(f.db.get("operations"), "keep-operations");
});

test("X01 a stale offline editor cannot restore text after forget, reauthorization or quarantine", async () => {
  for (const change of ["forget", "sync", "quarantine"]) {
    const f = setup();
    await f.cache.sync(["s1"]);
    await f.cache.remember(chat, "title", true);
    const [old] = await f.read();
    if (change === "forget") {
      await f.cache.forget("s1");
      await f.cache.remember(chat, "title", true);
    } else {
      if (change === "quarantine") await blockPersonalCache(f.native, f.keyRef);
      await f.cache.sync(["s1"]);
    }
    const [current] = await f.read();
    assert.equal(old.revision, current.revision);
    await assert.rejects(saveOfflineDraft(f.native, f.keyRef, old, "stale"), /storage\/unavailable/, change);
    assert.equal((await saveOfflineDraft(f.native, f.keyRef, current, "fresh")).draft, "fresh");
    assert.equal(f.db.get("operations"), "keep-operations");
  }
});

test("P04 failed quarantine persistence hides offline text until a complete authenticated sync", async () => {
  const f = setup(), other = setup();
  for (const entry of [f, other]) {
    await entry.cache.sync(["s1"]);
    await entry.cache.remember(chat, "title", true);
  }
  const [row] = await f.read();
  const set = f.native.personalStorageSet;
  f.native.personalStorageSet = async () => { throw new Error("locked"); };
  await assert.rejects(blockPersonalCache(f.native, f.keyRef), /locked/);
  f.native.personalStorageSet = set;
  assert.equal((await f.read()).length, 0);
  assert.equal((await other.read()).length, 1);
  await assert.rejects(saveOfflineDraft(f.native, f.keyRef, row, "old"));
  assert.ok(f.db.get("offline").includes("hello"));
  await f.cache.sync(["s1"]);
  assert.equal((await f.read()).length, 1);
});

test("P04 revoke or revision change during a native cache read cannot return old text", async () => {
  for (const change of ["revoked", "grant"]) {
    const f = setup();
    await f.cache.sync(["s1"]);
    await f.cache.remember(chat, "title", true);
    const get = f.native.personalStorageGet;
    f.native.personalStorageGet = async (ref, key) => {
      const result = await get(ref, key);
      if (key === "offline") {
        if (change === "grant") f.binding.grantRev++;
        else f.native.getPersonalIdentity = async () => ({ keyRef: ref, publicKeyB64url: f.binding.deviceKey, revoked: true });
        f.db.delete("offline");
      }
      return result;
    };
    const rows = await f.read().catch(() => []);
    assert.equal(rows.length, 0, change);
  }
});

test("N01 leaving the editor while native validation is pending cancels an unsent draft save", async () => {
  const f = setup();
  await f.cache.sync(["s1"]);
  await f.cache.remember(chat, "title", true);
  const [row] = await f.read();
  const get = f.native.personalStorageGet;
  let open = true;
  f.native.personalStorageGet = async (...args) => { open = false; return get(...args); };
  await assert.rejects(saveOfflineDraft(f.native, f.keyRef, row, "late", () => open));
  assert.equal((await f.read())[0].draft, "");
});

// Exercise the actual React handlers and storage code. Native widgets and app state are controlled here.
function screen(t, f, online = false) {
  const source = readFileSync(new URL("../src/personal/CacheView.tsx", import.meta.url), "utf8");
  const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
  const slots = [], effects = [], exports = {}, listeners = new Set(), fields = new Map(), confirms = [];
  let cursor = 0;
  const AppState = { currentState: "active", addEventListener(_type, fn) {
    listeners.add(fn); return { remove: () => listeners.delete(fn) };
  } };
  function jsx(type, props) {
    fields.set(props.label ?? props.accessibilityLabel ?? type, props);
    return { type, props };
  }
  const mocks = { ...cacheModule, jsx, jsxs: jsx, AppState, useCodexColors: () => ({}), useCodexFonts: () => ({}), text: () => ({}),
    ListRow: "row", CodexSheet: "sheet", ChatMessageRow: "message", Alert: { alert: (_title, _body, actions) => confirms.push(actions[1].onPress) },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useEffect(effect, deps) {
      const i = cursor++;
      if (slots[i] && deps.every((d, j) => d === slots[i].deps[j])) return;
      effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
    },
  };
  load(exports, () => mocks);
  const dispose = () => { for (const slot of slots) slot?.cleanup?.(); slots.length = 0; };
  t.after(dispose);
  function field(label) {
    fields.clear(); cursor = 0;
    if (online) exports.CacheControl({ cache: f.cache, chat, title: "test" });
    else exports.CacheView({ native: f.native, keyRef: f.keyRef, reason: "ERR_PERSONAL_NETWORK" });
    effects.splice(0).forEach(apply => apply());
    return fields.get(label);
  }
  return { field, confirms, dispose, change(state) { AppState.currentState = state; for (const fn of listeners) fn(state); } };
}

test("N01 a background transition during the initial offline read cannot reopen the sheet on return", async t => {
  const f = setup();
  await f.cache.sync(["s1"]);
  await f.cache.remember(chat, "test", true);
  const view = screen(t, f), started = Promise.withResolvers(), release = Promise.withResolvers();
  const get = f.native.personalStorageGet;
  f.native.personalStorageGet = async (...args) => { started.resolve(); await release.promise; return get(...args); };
  view.field("查看已保存的离线文字").onPress();
  await started.promise;
  view.change("background"); view.change("active");
  release.resolve(); await tick();
  assert.equal(!!view.field("sheet"), false);
  view.field("查看已保存的离线文字").onPress(); await tick();
  view.field("row").onPress();
  assert.equal(view.field("message").item.text, "answer");
  view.change("background");
  assert.equal(!!view.field("sheet"), false);
});

test("P04 a local quarantine immediately retires visible offline text and pending draft callbacks", async t => {
  const f = setup();
  await f.cache.sync(["s1"]);
  await f.cache.remember(chat, "test", true);
  const view = screen(t, f);
  view.field("查看已保存的离线文字").onPress(); await tick();
  view.field("row").onPress();
  view.field("离线草稿").onChangeText("private");
  const save = view.field("保存离线草稿").onPress;
  await blockPersonalCache(f.native, f.keyRef);
  assert.equal(!!view.field("message"), false);
  save(); await tick();
  assert.equal(!!view.field("sheet"), false);
  assert.ok(!f.db.get("offline").includes("private"));
});

test("X01 a late confirmation from a retired session cannot enable its cache", async t => {
  const f = setup();
  await f.cache.sync(["s1"]);
  const view = screen(t, f, true);
  view.field("开启离线文字"); await tick();
  view.field("开启离线文字").onPress();
  view.dispose();
  view.confirms[0](); await tick();
  assert.equal(f.db.has("offline"), false);
});

test("X01 leaving during the native opt-in check cannot create a new offline copy", async t => {
  const f = setup();
  await f.cache.sync(["s1"]);
  const view = screen(t, f, true);
  view.field("开启离线文字"); await tick();
  view.field("开启离线文字").onPress();
  const get = f.native.personalStorageGet, started = Promise.withResolvers(), release = Promise.withResolvers();
  f.native.personalStorageGet = async (...args) => { started.resolve(); await release.promise; return get(...args); };
  view.confirms[0]();
  await started.promise;
  view.dispose(); release.resolve(); await tick();
  assert.equal(f.db.has("offline"), false);
});

test("N01 the original button still opens after an idle background transition and saved drafts can be edited again", async t => {
  const f = setup();
  await f.cache.sync(["s1"]);
  await f.cache.remember(chat, "test", true);
  const view = screen(t, f);
  const press = view.field("查看已保存的离线文字").onPress;
  view.change("background"); view.change("active");
  press(); await tick();
  assert.ok(view.field("row"));
  view.field("row").onPress();
  for (const draft of ["first", "later"]) {
    view.field("离线草稿").onChangeText(draft);
    view.field("保存离线草稿").onPress(); await tick();
    assert.equal(view.field("保存离线草稿").disabled, true);
    assert.equal((await f.read())[0].draft, draft);
  }
});

test("P04 a denial interrupts both a pending read and an older authenticated refresh", async () => {
  for (const refresh of [false, true]) {
    const f = setup();
    await f.cache.sync(["s1"]);
    await f.cache.remember(chat, "test", true);
    const get = f.native.personalStorageGet, started = Promise.withResolvers(), release = Promise.withResolvers();
    f.native.personalStorageGet = async (...args) => { started.resolve(); await release.promise; return get(...args); };
    const inflight = refresh ? f.cache.sync(["s1"]) : f.read();
    await started.promise;
    const blocked = blockPersonalCache(f.native, f.keyRef);
    release.resolve();
    if (refresh) await assert.rejects(inflight, /storage\/unavailable/);
    else assert.deepEqual(await inflight, []);
    await blocked;
    assert.deepEqual(await f.read(), []);
    await assert.rejects(f.cache.remember(chat, "stale", true));
    assert.equal(JSON.parse(f.db.get("offline")).blocked, true);
  }
});

test("N01 visible offline text closes at the local authorization deadline", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1700000000000 });
  const f = setup();
  f.context.validUntil = Date.now() + 175;
  await f.cache.sync(["s1"]);
  await f.cache.remember(chat, "test", true);
  const view = screen(t, f);
  view.field("查看已保存的离线文字").onPress(); await tick();
  view.field("row").onPress();
  const change = view.field("离线草稿").onChangeText;
  t.mock.timers.tick(174);
  assert.ok(view.field("message"));
  t.mock.timers.tick(1);
  change("expired");
  assert.equal(!!view.field("sheet"), false);
  assert.deepEqual(await f.read(), []);
  assert.ok(!f.db.get("offline").includes("expired"));
});

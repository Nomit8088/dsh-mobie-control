import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import { setImmediate as tick } from "node:timers/promises";
import ts from "typescript";
import { parsePersonalRpc, personalHash } from "@dsh-mobile/protocol";
import { isRemovalPending, removePersonal } from "../src/personal/removal.ts";

const bytes = n => randomBytes(n).toString("base64url");
function setup() {
  const keyRef = randomBytes(16).toString("hex"), events = [];
  const binding = { keyRef, kind: "workbench", name: "pc", targetId: bytes(16), signKey: bytes(32), pin: bytes(32),
    endpoint: "wss://192.168.0.23:9080/personal/pair/v1", bindingId: bytes(16), deviceKey: bytes(32), scopeHash: bytes(32), grantRev: 4 };
  const records = new Map();
  let exists = true;
  const native = {
    async getPersonalBinding(ref) { assert.equal(ref, keyRef); return exists ? JSON.stringify(binding) : null; },
    async getPersonalIdentity(ref) { return { keyRef: ref, publicKeyB64url: binding.deviceKey }; },
    async listPersonalBindings() { return exists ? [keyRef] : []; },
    async personalStorageGet(ref, key) { assert.equal(ref, keyRef); return records.get(key) ?? null; },
    async personalStorageSet(ref, key, value) { assert.equal(ref, keyRef); events.push(key); records.set(key, value); },
    async personalStorageDelete(ref, key) { records.delete(key); },
    async randomBytes(n) { return bytes(n); },
    async deletePersonalIdentity(ref) { assert.equal(ref, keyRef); exists = false; events.push("delete"); },
  };
  const client = { binding: { ...binding }, native, check() {}, supports: () => true,
    async close() { events.push("close"); },
    async dispatch(request) {
      assert.ok(parsePersonalRpc(request, "workbench"));
      assert.equal(request.method, "personal/device/unbind");
      assert.equal(request.args.expectedRev, binding.grantRev);
      const marker = JSON.parse(records.get("unbind"));
      assert.equal(marker.operationId, request.operationId);
      assert.equal(marker.requestDigest, personalHash({ v: 1, method: request.method, resourceId: binding.bindingId, args: request.args }));
      events.push("send"); return { state: "revoked" };
    } };
  return { native, client, keyRef, binding, events, records };
}

test("X03 remove only the confirmed target, reserve once before dispatch, close before deleting its identity", async () => {
  const f = setup();
  assert.equal(await isRemovalPending(f.native, f.keyRef), false);
  const result = await removePersonal(f.native, f.keyRef, f.client, () => f.events.push("freeze"));
  assert.equal(result.revoked, true);
  assert.deepEqual(f.events, ["freeze", "unbind", "send", "close", "delete"]);
});

test("X03 interrupted removal never replays an uncertain request even if the original session reconnects", async () => {
  const f = setup();
  f.client.dispatch = async () => { f.events.push("send"); throw new Error("lost"); };
  const remove = f.native.deletePersonalIdentity;
  f.native.deletePersonalIdentity = async () => { throw new Error("locked"); };
  await assert.rejects(removePersonal(f.native, f.keyRef, f.client));
  assert.equal(await isRemovalPending(f.native, f.keyRef), true);
  f.native.deletePersonalIdentity = remove;
  const result = await removePersonal(f.native, f.keyRef, f.client);
  assert.equal(result.revoked, false);
  assert.equal(f.events.filter(e => e === "send").length, 1);
});

test("native confirmation of owner revocation allows local removal without issuing a second write", async () => {
  const f = setup();
  const identity = await f.native.getPersonalIdentity(f.keyRef);
  f.native.getPersonalIdentity = async () => ({ ...identity, revoked: true });
  assert.deepEqual(await removePersonal(f.native, f.keyRef, f.client), { revoked: true });
  assert.deepEqual(f.events, ["unbind", "close", "delete"]);
});

test("offline, unsupported or malformed acknowledgement never claims a confirmed remote revocation", async () => {
  for (const mode of ["offline", "unsupported", "malformed"]) {
    const f = setup();
    if (mode === "unsupported") f.client.supports = () => false;
    if (mode === "malformed") f.client.dispatch = async () => ({ state: "revoked", detail: "x" });
    const result = await removePersonal(f.native, f.keyRef, mode === "offline" ? undefined : f.client);
    assert.equal(result.revoked, false);
    assert.ok(f.events.includes("delete"));
    assert.ok(!f.events.includes("send"));
  }
});

test("no secure readback, wrong binding or incomplete shutdown cannot delete the local identity", async () => {
  for (const issue of ["storage", "binding", "close"]) {
    const f = setup();
    if (issue === "storage") f.native.personalStorageSet = async () => {};
    if (issue === "binding") f.client.binding.bindingId = bytes(16);
    if (issue === "close") f.client.close = async () => { throw new Error("busy"); };
    await assert.rejects(removePersonal(f.native, f.keyRef, f.client));
    assert.equal(f.events.includes("delete"), false);
    assert.equal(f.events.includes("send"), issue === "close");
    if (issue === "storage") assert.ok(f.events.includes("close"));
  }
});

test("double confirmation cannot race the original, and network failure still permits one local removal", async () => {
  const f = setup();
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  f.client.dispatch = async () => { f.events.push("send"); await waiting; throw new Error("lost"); };
  const removing = removePersonal(f.native, f.keyRef, f.client);
  await assert.rejects(removePersonal(f.native, f.keyRef, f.client), /operation\/conflict/);
  release();
  assert.equal((await removing).revoked, false);
  assert.deepEqual(f.events, ["unbind", "send", "close", "delete"]);
});

test("P04 an expired online removal action cannot silently become an offline deletion", async () => {
  const f = setup();
  f.client.check = () => { throw Error("personal/replaced"); };
  await assert.rejects(removePersonal(f.native, f.keyRef, f.client, () => f.events.push("freeze")), /personal\/replaced/);
  assert.deepEqual(f.events, []);
  assert.equal(await isRemovalPending(f.native, f.keyRef), false);
});

test("X01 while a pending-marker read is in flight, a concurrent removal must still block access", async () => {
  const f = setup();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const read = f.native.personalStorageGet;
  f.native.personalStorageGet = async (...args) => {
    const snapshot = await read(...args);
    f.native.personalStorageGet = read;
    started.resolve(); await release.promise;
    return snapshot;
  };
  const check = isRemovalPending(f.native, f.keyRef);
  await started.promise;
  const closed = Promise.withResolvers();
  f.client.close = () => closed.promise;
  const removal = removePersonal(f.native, f.keyRef, f.client);
  release.resolve();
  const blocked = await check;
  closed.resolve(); await removal;
  assert.equal(blocked, true);
});

// Use the actual component and removePersonal. Only hooks, the app lifecycle and native dialogs are simulated.
const loadRemoval = compileFunction(ts.transpileModule(readFileSync(new URL("../src/personal/RemovalView.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText, ["exports", "require"]);

function removalPage() {
  const dialogs = [], slots = [], listeners = new Set();
  let cursor = 0;
  const AppState = { currentState: "active", addEventListener(_, fn) {
    listeners.add(fn); return { remove: () => listeners.delete(fn) };
  } };
  function effect(fn, deps) {
    const i = cursor++;
    if (slots[i] && deps.every((v, j) => slots[i].deps[j] === v)) return;
    slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
  }
  const mocks = { AppState, removePersonal, Alert: { alert: (title, message, actions) => dialogs.push({ title, message, actions }) },
    ActionButton: "button", jsx: (_, props) => props, useEffect: effect, useLayoutEffect: effect,
    useRef(value) { return slots[cursor++] ??= { current: value }; },
    useState(value) { const i = cursor++; return [slots[i] ??= value, v => { slots[i] = v; }]; } };
  const exports = {};
  loadRemoval(exports, () => mocks);
  return { dialogs, render(props) { cursor = 0; return exports.RemovalView(props); },
    background() { for (const state of ["background", "active"]) { AppState.currentState = state; listeners.forEach(fn => fn(state)); } },
    unmount() { slots.forEach(s => s?.cleanup?.()); assert.equal(listeners.size, 0); } };
}

test("X01 a stale removal prompt cannot delete after background, unmount, target change or reconnect", async () => {
  for (const change of ["background", "unmount", "target", "reconnect", "cancel"]) {
    const view = removalPage(), f = setup(), other = setup();
    const props = { ...f, onRemoved: assert.fail, freeze: () => f.events.push("freeze") };
    view.render(props).onPress();
    const [cancel, confirm] = view.dialogs[0].actions;
    if (change === "background") view.background();
    if (change === "unmount") view.unmount();
    if (change === "target") view.render({ ...props, ...other });
    if (change === "reconnect") view.render({ ...props, client: { ...f.client } });
    if (change === "cancel") cancel.onPress?.();
    confirm.onPress(); await tick();
    assert.deepEqual(f.events, [], change);
    assert.deepEqual(other.events, []);
    assert.equal(view.dialogs.length, 1);
    view.unmount();
  }
});

test("P04 a fresh confirmation after cancellation is single-use and distinguishes local cleanup from revocation", async () => {
  for (const online of [true, false]) {
    const view = removalPage(), f = setup(), removed = [];
    const props = { ...f, client: online ? f.client : undefined, onRemoved: async ref => { removed.push(ref); } };
    const button = view.render(props);
    button.onPress(); button.onPress();
    assert.equal(view.dialogs.length, 1);
    const previous = view.dialogs[0].actions;
    previous[0].onPress(); button.onPress();
    previous[1].onPress(); await tick();
    assert.deepEqual(f.events, []);
    const confirm = view.dialogs[1].actions[1];
    confirm.onPress(); confirm.onPress(); await tick();
    assert.deepEqual(f.events, online ? ["unbind", "send", "close", "delete"] : ["unbind", "delete"]);
    assert.equal(view.dialogs.length, 3);
    assert.match(view.dialogs[2].message, online ? /目标已确认撤销/ : /撤销未确认/);
    view.dialogs[2].actions[0].onPress(); await tick();
    assert.deepEqual(removed, [f.keyRef]);
    view.unmount();
  }
});

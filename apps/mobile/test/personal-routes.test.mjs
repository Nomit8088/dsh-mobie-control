import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as p from "@dsh-mobile/protocol";
import { connectPersonal } from "../src/personal/access.ts";
import { addressChange, readSavedVpn, signedVpnChoices } from "../src/personal/routes.ts";
import * as routeApi from "../src/personal/routes.ts";

const bytes = n => randomBytes(n).toString("base64url");
const endpoint = "wss://192.168.1.8:4010/personal/pair/v1";
const moved = "wss://192.168.1.9:4011/personal/pair/v1";

function fixture() {
  const keys = generateKeyPairSync("ed25519");
  const proof = text => sign(null, Buffer.from(text), keys.privateKey).toString("base64url");
  const binding = { keyRef: "phone", targetId: bytes(16), signKey: keys.publicKey.export({ format: "jwk" }).x,
    pin: bytes(32), kind: "workbench", name: "电脑", deviceKey: bytes(32), bindingId: bytes(16), grantRev: 1, scopeHash: bytes(32), endpoint };
  const connectionId = bytes(16);
  const vpn = { routeId: bytes(16), kind: "systemVpn", host: "100.72.1.2", port: 3010 };
  const routes = { targetId: binding.targetId, routeRev: 4, routes: [vpn,
    { routeId: bytes(16), kind: "lan", host: "192.168.1.8", port: 4010 }] };
  const invite = { kind: binding.kind, targetId: binding.targetId, pin: binding.pin, signKey: binding.signKey, name: binding.name,
    scopeHash: bytes(32), scopeHint: { actions: ["session.read"], resources: 1 }, endpoint: moved, inviteId: bytes(16),
    secret: bytes(32), v: 1, expiresAt: Date.now() + 90_000 };
  const calls = [], fault = {};
  let saved = null, event, change, challenge, transcript;
  const native = {
    async getPersonalBinding() { return JSON.stringify(binding); },
    async personalStorageGet(ref, key) { assert.equal(ref, binding.keyRef); assert.equal(key, "unbind"); return null; },
    async getPersonalIdentity() { return { keyRef: binding.keyRef, publicKeyB64url: binding.deviceKey }; },
    async randomBytes(n) { return bytes(n); },
    async signPersonalText() { return bytes(64); },
    async verifyText(key, text, sig) {
      return key === binding.signKey && verify(null, Buffer.from(text), keys.publicKey, Buffer.from(sig, "base64url"));
    },
    async getPersonalRoute(key) { assert.equal(key, binding.keyRef); return saved; },
    async savePersonalRoute(key, text, signature, id) {
      assert.equal(key, binding.keyRef);
      assert.equal(text, p.personalRoutesText({ ...binding, connectionId }, routes));
      assert.equal(signature, proof(text));
      assert.equal(id, vpn.routeId);
      calls.push("save");
      if (!fault.ignoreSave) saved = JSON.stringify({ ...vpn, routeRev: routes.routeRev });
    },
    async preparePersonalRoute() { calls.push("lan"); return { routeId: bytes(16), connectionGeneration: 1 }; },
    async preparePersonalVpnRoute(key, id, rev) {
      assert.deepEqual([key, id, rev], [binding.keyRef, vpn.routeId, 4]);
      calls.push("vpn");
      if (fault.noVpn) throw new Error("ERR_PERSONAL_NETWORK");
      return { routeId: bytes(16), connectionGeneration: 2 };
    },
    async preparePersonalAddressChange(key, kind, targetId, signKey, pin, address) {
      assert.deepEqual([key, kind, targetId, signKey, pin, address], [binding.keyRef, "workbench", binding.targetId, binding.signKey, binding.pin, moved]);
      assert.equal(binding.endpoint, endpoint);
      calls.push("move"); change = address;
      return { routeId: bytes(16), connectionGeneration: 3 };
    },
    addListener(_, receive) { event = receive; return { remove() { event = undefined; } }; },
    async openPersonalSocket(_, connectionGeneration, socketId) { event({ socketId, connectionGeneration, event: "open" }); },
    async sendPersonalSocket(socketId, connectionGeneration, text) {
      const req = JSON.parse(text);
      const reply = frame => event({ socketId, connectionGeneration, event: "text", text: JSON.stringify(frame) });
      calls.push(req.t === "req" ? req.method : req.t);
      if (req.t === "connect/open") {
        const fields = { t: "connect/challenge", targetNonce: bytes(32), bootId: bytes(16), grantRev: 1, connectionId, caps: req.caps };
        transcript = p.personalConnectTranscript(binding, binding.deviceKey, req, fields);
        challenge = { ...fields, proof: proof(p.personalProofText(transcript)) };
        reply(challenge);
      } else if (req.t === "connect/prove") {
        const result = { t: "connect/accepted", grantRev: 1, connectionId, caps: challenge.caps, scopeHash: binding.scopeHash,
          context: { kind: "workbench", targetId: binding.targetId, ownerRef: bytes(16), workspaceIds: [], limits: { maxFrameBytes: 65536 } } };
        reply({ ...result, proof: fault.badFinal ? bytes(64) : proof(p.personalProofText(transcript,
          { targetProof: challenge.proof, decision: "allow" }, { deviceProof: req.proof, result })) });
      } else {
        assert.equal(req.method, "personal/routes/get");
        const text = p.personalRoutesText({ ...binding, connectionId, ...fault.peer }, routes);
        reply({ t: "res", id: req.id, ok: true, value: { ...routes, proof: proof(text), ...fault.content } });
      }
    },
    async confirmPersonalSocket() {
      calls.push("confirm");
      if (change) {
        assert.equal(binding.endpoint, endpoint);
        if (!fault.ignoreChange) binding.endpoint = change;
      }
    },
    async closePersonalSocket() {},
  };
  return { binding, native, calls, fault, routes, vpn, invite, connect: route => connectPersonal(native, binding.keyRef, {}, route),
    saved: value => { saved = value; } };
}

test("N02 verified VPN routes require separate selection, persistence and explicitly chosen dialing", async () => {
  const f = fixture();
  const c = await f.connect();
  assert.equal(c.routeKind, "lan");
  const menu = await signedVpnChoices(c);
  assert.deepEqual(menu.routes.map(item => item.routeId), [f.vpn.routeId]);
  assert.equal(await readSavedVpn(f.native, f.binding.keyRef), null);
  await assert.rejects(menu.save(f.routes.routes[1].routeId));
  assert.ok(!f.calls.includes("save"));
  const route = await menu.save(f.vpn.routeId);
  assert.deepEqual(await readSavedVpn(f.native, f.binding.keyRef), route);
  assert.ok(!f.calls.includes("vpn"));
  await c.close();
  const next = await f.connect(route);
  assert.equal(next.routeKind, "systemVpn");
  await next.close();
  assert.equal(f.calls.filter(s => s === "vpn").length, 1);
  assert.equal(f.binding.endpoint, endpoint);
});

test("N02 reject wrong peer, connection, stale revision, address substitution and closed replies", async () => {
  const f = fixture();
  const c = await f.connect();
  for (const peer of [{ bindingId: bytes(16) }, { grantRev: 2 }, { connectionId: bytes(16) }, { pin: bytes(32) }]) {
    f.fault.peer = peer;
    await assert.rejects(signedVpnChoices(c));
  }
  f.fault.peer = {};
  for (const content of [{ targetId: bytes(16) }, { routes: [{ ...f.vpn, port: 1 }] }, { proof: bytes(64) }]) {
    f.fault.content = content;
    await assert.rejects(signedVpnChoices(c));
  }
  f.fault.content = {};
  f.saved(JSON.stringify({ ...f.vpn, routeRev: 5 }));
  await assert.rejects(signedVpnChoices(c));
  f.saved(JSON.stringify({ ...f.vpn, routeRev: 4, port: 99 }));
  await assert.rejects(signedVpnChoices(c));
  f.saved(null);
  const menu = await signedVpnChoices(c);
  await c.close();
  await assert.rejects(menu.save(f.vpn.routeId));
  assert.ok(!f.calls.includes("save"));
});

test("N02 missing VPN, stale target, invalid native state and handshake failures never fall back to LAN", async () => {
  const f = fixture();
  const c = await f.connect();
  const menu = await signedVpnChoices(c);
  f.fault.ignoreSave = true;
  await assert.rejects(menu.save(f.vpn.routeId));
  f.fault.ignoreSave = false;
  const route = await menu.save(f.vpn.routeId);
  await c.close();
  f.calls.length = 0;
  await assert.rejects(f.connect({ ...route, keyRef: "other" }));
  await assert.rejects(f.connect({ ...route, routeRev: 1 }));
  assert.deepEqual(f.calls, []);
  f.fault.noVpn = true;
  await assert.rejects(f.connect(route), /ERR_PERSONAL_NETWORK/);
  f.fault.noVpn = false; f.fault.badFinal = true;
  await assert.rejects(f.connect(route), /auth\/invalid/);
  assert.deepEqual(f.calls, ["vpn", "vpn", "connect/open", "connect/prove"]);
  for (const row of [{ port: 65536 }, { host: "example.org" }, { kind: "lan" }, { routeId: "bad" }, { extra: true }]) {
    f.saved(JSON.stringify({ ...f.vpn, routeRev: 4, ...row }));
    await assert.rejects(readSavedVpn(f.native, f.binding.keyRef));
  }
});

test("P03 only an authenticated original target changes the address, with native read-back and no new pairing", async () => {
  const f = fixture();
  for (const change of [{ pin: bytes(32) }, { targetId: bytes(16) }, { signKey: bytes(32) }, { expiresAt: Date.now() - 1 }]) {
    assert.throws(() => addressChange(f.binding, p.encodePersonalInvite({ ...f.invite, ...change })));
  }
  const route = addressChange(f.binding, p.encodePersonalInvite(f.invite));
  assert.ok(!JSON.stringify(route).includes(f.invite.secret));
  assert.deepEqual(f.calls, []);
  f.fault.badFinal = true;
  await assert.rejects(f.connect(route), /auth\/invalid/);
  assert.equal(f.binding.endpoint, endpoint);
  assert.deepEqual(f.calls, ["move", "connect/open", "connect/prove"]);
  f.fault.badFinal = false; f.fault.ignoreChange = true;
  await assert.rejects(f.connect(route));
  f.fault.ignoreChange = false;
  const client = await f.connect(route);
  assert.equal(client.routeKind, "lan");
  assert.equal(client.binding.endpoint, moved);
  assert.equal(client.binding.bindingId, f.binding.bindingId);
  assert.equal(f.calls.filter(x => x === "pair/open" || x === "lan").length, 0);
  await client.close();
});

test("X01 switching targets during a VPN lookup cannot prepare or open the stale route", async () => {
  const f = fixture();
  const c = await f.connect();
  const route = await (await signedVpnChoices(c)).save(f.vpn.routeId);
  await c.close();
  f.calls.length = 0;
  const abort = new AbortController();
  const read = f.native.getPersonalRoute;
  f.native.getPersonalRoute = async key => { abort.abort(); return read(key); };
  await assert.rejects(connectPersonal(f.native, f.binding.keyRef, { signal: abort.signal }, route), /pair\/cancelled/);
  assert.deepEqual(f.calls, []);
});

const loadSettings = compileFunction(ts.transpileModule(readFileSync(new URL("../src/personal/RouteSettings.tsx", import.meta.url), "utf8"), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, ["exports", "require"]);

function settings(t, client) {
  const slots = [], effects = [], selected = [];
  const listeners = new Set(), backs = new Set(), exports = {};
  let cursor, closed = 0;
  function useState(initial) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], value => { slots[i] = value; }];
  }
  function effect(fn, deps) {
    const i = cursor++;
    if (slots[i] && deps.every((v, j) => v === slots[i].deps[j])) return;
    effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
  }
  const event = set => ({ addEventListener(_, fn) { set.add(fn); return { remove: () => set.delete(fn) }; } });
  const AppState = { ...event(listeners), currentState: "active" };
  const jsx = (type, props) => ({ type, props });
  const mocks = { ...routeApi, jsx, jsxs: jsx, useState, useRef: initial => useState({ current: initial })[0],
    useEffect: effect, useLayoutEffect: effect, AppState, BackHandler: event(backs), ActionButton: "button", TopBarBackButton: "back",
    text: () => ({}), useCodexColors: () => ({}), useCodexFonts: () => ({ body: 16, small: 12 }) };
  loadSettings(exports, () => mocks);
  function unmount() {
    for (const slot of slots) slot?.cleanup?.();
    slots.length = 0;
    assert.equal(listeners.size + backs.size, 0);
  }
  t.after(async () => { unmount(); await client.close(); });
  async function render(active = client) {
    await new Promise(r => setImmediate(r));
    cursor = 0;
    const tree = exports.RouteSettings({ client: active, onClose() { closed++; }, onConnect: route => selected.push(route) });
    effects.splice(0).forEach(fn => fn());
    const buttons = new Map();
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (node.type === "button") buttons.set(node.props.label, node.props.onPress);
      if (node.type === "back") buttons.set("back", node.props.onPress);
      visit(node.props.children);
    }
    visit(tree);
    return buttons;
  }
  return { render, selected, unmount, closed: () => closed, back: () => [...backs].forEach(fn => fn()),
    background() { for (const state of ["background", "active"]) { AppState.currentState = state; [...listeners].forEach(fn => fn(state)); } } };
}

test("N02 opening settings, saving a signed candidate and connecting require separate actions", async t => {
  const f = fixture();
  const { render, selected } = settings(t, await f.connect());
  await render();
  const choices = await render();
  assert.equal(choices.has("用已有系统 VPN 连接"), false);
  assert.ok(!f.calls.includes("save"));
  choices.get("保存此 VPN 地址")();
  const saved = await render();
  assert.equal(f.calls.filter(c => c === "save").length, 1);
  assert.deepEqual(selected, []);
  saved.get("用已有系统 VPN 连接")();
  await render();
  assert.deepEqual(selected, [await readSavedVpn(f.native, f.binding.keyRef)]);
});

test("N02 leaving the route menu invalidates old save and connect actions on the same connection", async t => {
  for (const saved of [false, true]) for (const step of ["back", "hardware", "unmount", "background", "disconnect"]) {
    const f = fixture(), client = await f.connect();
    if (saved) f.saved(JSON.stringify({ ...f.vpn, routeRev: 4 }));
    const page = settings(t, client);
    await page.render();
    const buttons = await page.render(), old = buttons.get(saved ? "用已有系统 VPN 连接" : "保存此 VPN 地址");
    if (step === "back") buttons.get("back")();
    if (step === "hardware") page.back();
    if (step === "unmount") page.unmount();
    if (step === "background") page.background();
    if (step === "disconnect") await client.close();
    old(); await new Promise(r => setImmediate(r));
    assert.equal(f.calls.includes("save"), false, step);
    assert.deepEqual(page.selected, [], step);
  }
});

test("N02 a save button is spent after success and a route switch is handed off once", async t => {
  const f = fixture(), page = settings(t, await f.connect());
  await page.render();
  const save = (await page.render()).get("保存此 VPN 地址");
  save(); save();
  const connect = (await page.render()).get("用已有系统 VPN 连接");
  save(); await page.render();
  assert.equal(f.calls.filter(c => c === "save").length, 1);
  connect(); connect(); await page.render();
  assert.equal(page.selected.length, 1);
});

test("N02 a changed native selection stops both overwrite and handoff before the LAN client is closed", async t => {
  for (const saved of [false, true]) {
    const f = fixture(), client = await f.connect(), page = settings(t, client);
    if (saved) f.saved(JSON.stringify({ ...f.vpn, routeRev: 4 }));
    await page.render();
    const choices = await page.render();
    const next = { ...f.vpn, routeRev: 5, port: 3100 };
    f.saved(JSON.stringify(next));
    choices.get(saved ? "用已有系统 VPN 连接" : "保存此 VPN 地址")();
    const failed = await page.render();
    assert.equal(f.calls.includes("save"), false);
    assert.equal(failed.has("用已有系统 VPN 连接"), false);
    assert.deepEqual(page.selected, []);
    assert.deepEqual(await readSavedVpn(f.native, f.binding.keyRef), { ...next, keyRef: f.binding.keyRef });
    client.check();
  }
});

test("N02 a local selection changed during target verification cannot be overwritten or used", async t => {
  for (const saved of [false, true]) {
    const f = fixture(), client = await f.connect(), page = settings(t, client);
    if (saved) f.saved(JSON.stringify({ ...f.vpn, routeRev: 4 }));
    await page.render();
    const choices = await page.render(), verify = f.native.verifyText;
    const next = { ...f.vpn, port: 3222, routeRev: 6 };
    f.native.verifyText = async (...args) => {
      const result = await verify(...args);
      f.saved(JSON.stringify(next));
      return result;
    };
    choices.get(saved ? "用已有系统 VPN 连接" : "保存此 VPN 地址")();
    await page.render();
    assert.deepEqual(page.selected, []);
    assert.equal(f.calls.includes("save"), false);
    assert.deepEqual(await readSavedVpn(f.native, f.binding.keyRef), { ...next, keyRef: f.binding.keyRef });
    client.check();
  }
});

test("N02 leaving during verification cannot commit a save or hand off a late route", async t => {
  for (const saved of [false, true]) for (const step of ["replace", "background", "back"]) {
    const f = fixture(), client = await f.connect(), page = settings(t, client);
    if (saved) f.saved(JSON.stringify({ ...f.vpn, routeRev: 4 }));
    await page.render();
    const buttons = await page.render(), verify = f.native.verifyText, release = Promise.withResolvers();
    let checking = false;
    f.native.verifyText = async (...args) => { checking = true; await release.promise; return verify(...args); };
    buttons.get(saved ? "用已有系统 VPN 连接" : "保存此 VPN 地址")();
    await page.render();
    assert.equal(checking, true);
    if (step === "back") page.back();
    if (step === "background") page.background();
    if (step === "replace") {
      const other = await fixture().connect();
      t.after(() => other.close());
      await page.render(other);
    } else assert.equal(page.closed(), 1);
    release.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(page.selected, []);
    assert.equal(f.calls.includes("save"), false);
  }
});

test("N02 a late native save may finish but cannot reveal a selection on another target", async t => {
  const f = fixture(), client = await f.connect(), page = settings(t, client), other = await fixture().connect();
  t.after(() => other.close());
  const release = Promise.withResolvers(), write = f.native.savePersonalRoute;
  f.native.savePersonalRoute = async (...args) => { await release.promise; await write(...args); };
  await page.render();
  (await page.render()).get("保存此 VPN 地址")();
  await page.render(); await page.render(other);
  release.resolve();
  const current = await page.render(other);
  assert.equal(f.calls.filter(c => c === "save").length, 1);
  assert.equal(current.has("用已有系统 VPN 连接"), false);
  assert.ok(current.has("保存此 VPN 地址"));
  assert.deepEqual(page.selected, []);
});

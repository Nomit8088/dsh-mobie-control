import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as p from "@dsh-mobile/protocol";
import { PersonalStore } from "@dsh-mobile/protocol/personal-store";
import { PersonalTargetServer } from "@dsh-mobile/protocol/personal-target";
import * as access from "../src/personal/access.ts";
import * as routes from "../src/personal/routes.ts";
import * as bot from "../src/personal/bot/bot.ts";
import * as cache from "../src/personal/cache.ts";
import * as operations from "../src/personal/operations.ts";
import { removePersonal } from "../src/personal/removal.ts";
import * as workbench from "../src/personal/workbench.ts";

const { pairPersonal, connectPersonal } = access;
const { addressChange } = routes;

const random = n => randomBytes(n).toString("base64url");
const key = keys => keys.publicKey.export({ format: "jwk" }).x;
const proof = (keys, text) => sign(null, Buffer.from(text), keys.privateKey).toString("base64url");
const endpoint = "wss://192.168.1.4:4010/personal/pair/v1";
const operationId = "b".repeat(32), threadId = "topic", turnId = "turn";
const delta = { t: "bot/turn/delta", threadId, turnId, seq: 1, kind: "text", delta: "hi", at: 2 };

// Exercise the app against the actual personal endpoint and its operation journal, with an in-memory native wire.
async function fixture(t, kind = "bot", secondSession = false, catalog) {
  const dir = mkdtempSync(join(tmpdir(), "personal-app-bot-"));
  const host = generateKeyPairSync("ed25519"), phone = generateKeyPairSync("ed25519");
  const device = { keyRef: randomBytes(16).toString("hex"), publicKeyB64url: key(phone) };
  const identity = { kind, targetId: random(16), signKey: key(host), pin: random(32) };
  const common = { kind, targetId: identity.targetId, ownerRef: random(16), limits: { maxFrameBytes: 65_536 } };
  const context = kind === "bot" ? { ...common, botId: "local", activeThreadId: threadId, definitionRev: 1, policyRev: 1,
    features: { threadsSummary: true, turnStatus: true, recentHistory: true, modelOptions: true } } : { ...common, workspaceIds: [] };
  const scope = { rules: [kind === "bot" ? { type: "bot", id: "local", actions: ["bot.read", "bot.chat", "bot.model"] }
    : { type: "session", id: "s1", actions: ["session.read"] }] };
  if (secondSession) scope.rules.push({ type: "session", id: "s2", actions: ["session.read"] });
  const calls = [], requests = [], listeners = new Set(), storage = new Map(), caps = [...p.PERSONAL_METHODS[kind]];
  const state = { generation: 0, identities: 0, confirmed: 0, binding: null };
  const server = new PersonalTargetServer({ identity, store: new PersonalStore(dir, identity, true), caps, name: "书房",
    routes: catalog && (() => ({ ...catalog, targetId: identity.targetId })),
    recheck() {}, sign: text => proof(host, text), context: () => context, prepare: async () => "local",
    async open(peer) {
      state.peer = peer;
      return { close() {}, async checkOperation() {}, async request(req) {
        requests.push(req.method);
        if (state.request) return state.request(req);
        if (req.method === "bot/turn/send") return { status: "started", turnId };
        return { items: [] };
      } };
    },
  });
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  const invite = await server.invite(endpoint, scope), qr = p.encodePersonalInvite(invite);
  const channels = new Map();
  const native = {
    async createPersonalIdentity(...args) {
      state.identities++;
      assert.deepEqual(args, [kind, identity.targetId, identity.signKey, identity.pin]);
      return device;
    },
    async getPersonalIdentity() { return device; }, async deletePersonalIdentity() { state.binding = null; },
    async savePersonalBinding(_, text) { state.binding = text; }, async getPersonalBinding() { return state.binding; },
    async listPersonalBindings() { return state.binding ? [device.keyRef] : []; },
    async personalStorageGet(_, name) { return storage.get(name) ?? null; },
    async personalStorageSet(_, name, text) { storage.set(name, text); }, async personalStorageDelete(_, name) { storage.delete(name); },
    async randomBytes(n) { return random(n); },
    async verifyText(pk, text, sig) { return pk === identity.signKey && verify(null, Buffer.from(text), host.publicKey, Buffer.from(sig, "base64url")); },
    async signPersonalText(_, text) { return proof(phone, text); },
    async preparePersonalRoute(_, address) { return { routeId: address ? "pair" : "connect", connectionGeneration: ++state.generation }; },
    async preparePersonalAddressChange(ref, targetKind, targetId, signKey, pin, moved) {
      assert.deepEqual([ref, targetKind, targetId, signKey, pin], [device.keyRef, kind, identity.targetId, identity.signKey, identity.pin]);
      state.moved = moved;
      return this.preparePersonalRoute(ref, null);
    },
    addListener(_, cb) { listeners.add(cb); return { remove: () => listeners.delete(cb) }; },
    async openPersonalSocket(flow, connectionGeneration, socketId) {
      const emit = e => listeners.forEach(cb => cb({ connectionGeneration, socketId, ...e }));
      state.emit = emit;
      channels.set(socketId, server.attach(flow, {
        send(frame) {
          const value = state.intercept?.(frame) ?? frame;
          emit({ event: "text", text: JSON.stringify(value) });
          if (state.closeAfterReply && frame.t === "res") emit({ event: "close", code: 4001 });
        },
        close: code => emit({ event: "close", code }),
      }));
      emit({ event: "open" });
    },
    async sendPersonalSocket(id, _, text) {
      const frame = JSON.parse(text);
      calls.push(frame);
      await channels.get(id).receive(frame);
    },
    async confirmPersonalSocket() {
      state.confirmed++;
      if (state.moved) state.binding = JSON.stringify({ ...JSON.parse(state.binding), endpoint: state.moved });
    },
    async closePersonalSocket(id) { channels.get(id)?.detach(); channels.delete(id); },
  };
  async function confirm(prompt) {
    assert.equal(prompt.shortCode, server.pending().shortCode);
    await server.decide(invite.inviteId, prompt.bindingId, "allow");
    return "allow";
  }
  return { native, invite, qr, device, context, server, state, calls, caps, requests, listeners, storage,
    renew: () => server.invite(endpoint, scope),
    pair: () => pairPersonal(native, qr, confirm, undefined, kind),
    connect: (callbacks, route) => connectPersonal(native, device.keyRef, { kind, ...callbacks }, route) };
}

test("B01 Bot and workbench QR, bindings, methods and push channels are isolated", async t => {
  for (const kind of ["bot", "workbench"]) {
    const f = await fixture(t, kind), other = kind === "bot" ? "workbench" : "bot";
    await assert.rejects(pairPersonal(f.native, f.qr, assert.fail, undefined, other), /pair\/invalid/);
    assert.equal(f.state.identities, 0);
    const binding = await f.pair();
    assert.equal(binding.kind, kind);
    assert.ok(!f.state.binding.includes(f.invite.secret));
    await assert.rejects(f.connect({ kind: other }), /protocol\/incompatible/);
    assert.equal(f.state.generation, 1);
    const client = await f.connect({ onEvent: assert.fail });
    assert.deepEqual(f.calls.find(c => c.t === "connect/open").caps, p.PERSONAL_METHODS[kind]);
    await assert.rejects(client.read(other === "bot" ? "bot/thread/list" : "session/list/page", {}), /capability/);
    await assert.rejects(client.dispatch({ method: other === "bot" ? "bot/model/set" : "session/send", operationId, args: {} }), /capability/);
    await assert.rejects(client.dispatch({ method: "personal/operation/get", args: { operationId } }), /capability/);
    assert.deepEqual(f.requests, []);
    f.state.peer.emit(other === "bot" ? delta : { t: "assistant" });
    assert.throws(client.check, /protocol\/bad-frame/);
    assert.equal(f.listeners.size, 0);
  }
});

test("B01 Bot negotiation requires status and the original signed context, optional features downgrade", async t => {
  const f = await fixture(t);
  await f.pair();
  for (const missing of ["bot/thread/list", "bot/turn/status", "personal/operation/get"]) {
    f.state.intercept = frame => frame.t === "connect/challenge" ? { ...frame, caps: frame.caps.filter(c => c !== missing) } : frame;
    await assert.rejects(f.connect(), /protocol\/incompatible/);
  }
  for (const change of [{ targetId: random(16) }, { ownerRef: random(16) }]) {
    f.state.intercept = frame => frame.t === "connect/accepted" ? { ...frame, context: { ...frame.context, ...change } } : frame;
    await assert.rejects(f.connect(), /auth\/invalid/);
  }
  f.state.intercept = undefined;
  f.context.features.turnStatus = false;
  await assert.rejects(f.connect(), /protocol\/incompatible/);
  assert.equal(f.state.confirmed, 0);
  f.context.features.turnStatus = true;
  f.context.features.modelOptions = false;
  f.caps.splice(f.caps.indexOf("bot/history"), 1);
  const client = await f.connect();
  for (const method of ["bot/history", "bot/model/options", "bot/model/set"]) assert.equal(client.supports(method), false);
  assert.deepEqual(await client.read("bot/thread/list", {}), { items: [] });
  await client.close();
});

test("B02 only current Bot turn pushes reach the phone, and reconnect looks up the original operation", async t => {
  const f = await fixture(t), events = [];
  await f.pair();
  const callbacks = { onEvent: frame => events.push(frame) };
  const client = await f.connect(callbacks), old = f.state.emit;
  const args = { requestId: operationId, text: "hello", threadId };
  assert.deepEqual(await client.dispatch({ method: "bot/turn/send", operationId, args }), { status: "started", turnId });
  const frames = [delta, { t: "bot/turn/terminal", requestId: operationId, threadId, turnId, seq: 2,
    status: "completed", text: "hi", finishedAt: 3 }];
  for (const frame of frames) f.state.peer.emit(frame);
  assert.deepEqual(events, frames);
  await client.close();
  const restored = await f.connect(callbacks);
  old({ event: "text", text: JSON.stringify(delta) });
  f.state.emit({ event: "text", connectionGeneration: f.state.generation - 1, text: JSON.stringify(delta) });
  assert.deepEqual(events, frames);
  assert.equal((await restored.read("personal/operation/get", { operationId })).resultId, turnId);
  assert.deepEqual(f.requests, ["bot/turn/send"]);
  f.state.peer.emit({ ...delta, seq: 0 });
  assert.deepEqual(events, frames);
  assert.throws(restored.check, /protocol\/bad-frame/);
});

test("B03 Bot address changes preserve the original target, identity and permissions", async t => {
  const f = await fixture(t), binding = await f.pair();
  const moved = { ...f.invite, endpoint: "wss://192.168.1.5:4010/personal/pair/v1" };
  assert.throws(() => addressChange(binding, p.encodePersonalInvite({ ...moved, targetId: random(16) })), /auth\/invalid/);
  const route = addressChange(binding, p.encodePersonalInvite(moved));
  await assert.rejects(f.connect({}, { ...route, targetKind: "workbench" }), /auth\/invalid/);
  const client = await f.connect({}, route);
  assert.deepEqual(client.binding, { ...binding, endpoint: moved.endpoint });
  assert.equal(f.state.identities, 1);
  await client.close();
});

test("X01 a replacement or rejected connection never reports a retriable network failure", async t => {
  const f = await fixture(t), closed = [];
  await f.pair();
  const callbacks = { onClosed: code => closed.push(code) };
  const original = await f.connect(callbacks);
  const next = await f.connect(callbacks);
  assert.throws(original.check, /personal\/replaced/);
  next.check();
  f.state.emit({ event: "close", code: 4003 });
  assert.deepEqual(closed, ["personal/replaced", "auth/invalid"]);
  assert.equal(f.listeners.size, 0);
});

test("P04 owner revocation retires each path, malformed notices fail closed, native denial never opens another socket", async t => {
  for (const kind of ["workbench", "bot"]) for (const malformed of [false, true]) {
    const f = await fixture(t, kind);
    const { bindingId } = await f.pair();
    const closed = [];
    const client = await f.connect({ onClosed: code => closed.push(code) });
    if (malformed) f.state.intercept = frame => ({ ...frame, unexpected: true });
    f.server.revoke(bindingId, 1);
    const expected = malformed ? "protocol/bad-frame" : "auth/binding-revoked";
    assert.deepEqual(closed, [expected]);
    assert.throws(client.check, { message: expected });
    const denied = Object.assign(new Error("access unavailable"), { code: "auth/binding-revoked" });
    f.native.preparePersonalRoute = async () => { throw denied; };
    await assert.rejects(f.connect(), { code: "auth/binding-revoked" });
    assert.equal(f.calls.filter(c => c.t === "connect/open").length, 1);
  }
});

test("P04 a pending removal blocks dialing, only the exact unbind receipt survives immediate close", async t => {
  for (const method of ["personal/device/unbind", "bot/thread/list", "malformed"]) {
    const f = await fixture(t);
    await f.pair();
    f.storage.set("unbind", "pending");
    await assert.rejects(f.connect(), /personal\/removal-pending/);
    assert.equal(f.state.generation, 1);
    f.storage.clear();
    const client = await f.connect();
    if (method === "bot/thread/list") {
      f.state.closeAfterReply = true;
      f.state.intercept = frame => ({ ...frame, value: { state: "revoked" } });
      await assert.rejects(client.read(method, {}), /auth\/binding-revoked/);
    } else {
      if (method === "malformed") f.state.intercept = frame => ({ ...frame, value: { state: "revoked", unexpected: true } });
      const result = client.dispatch({ method: "personal/device/unbind", operationId, args: { expectedRev: 1 } });
      if (method === "malformed") await assert.rejects(result, /auth\/binding-revoked/);
      else assert.deepEqual(await result, { state: "revoked" });
      f.state.intercept = undefined;
      await assert.rejects(f.connect(), /auth\/binding-revoked/);
    }
    assert.throws(client.check, /auth\/binding-revoked/);
  }
});

// Keep the authentication, view models and journals real, rendering only the entry screen with native widgets stubbed.
function screen(t, native, props, requestPermission) {
  const source = readFileSync(new URL("../src/personal/PersonalScreen.tsx", import.meta.url), "utf8");
  const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
  const slots = [], effects = [], exports = {}, appListeners = new Set();
  let cursor = 0;
  const jsx = (type, props) => ({ type, props });
  const mocks = { ...p, ...access, ...routes, ...bot, ...cache, ...operations, ...workbench,
    jsx, jsxs: jsx, useCodexColors: () => ({}), useCodexFonts: () => ({}), text: () => ({}), useScreenInsets: () => ({}),
    getNativeModule: () => native, useCameraPermissions: () => requestPermission ? [null, requestPermission] : [{ granted: true }],
    TopBarBackButton: "back", CameraView: "camera", ListRow: "list-row",
    PersonalBotView: "bot", WorkbenchView: "bench", RemovalView: "removal", CacheView: "cache",
    BackHandler: { addEventListener: () => ({ remove() {} }) }, AppState: { currentState: "active", addEventListener(_, fn) {
      appListeners.add(fn); return { remove: () => appListeners.delete(fn) };
    } },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], update => { slots[i] = typeof update === "function" ? update(slots[i]) : update; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useEffect(effect, deps) {
      const i = cursor++;
      if (slots[i] && deps.every((d, j) => d === slots[i].deps[j])) return;
      effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
    },
  };
  load(exports, () => mocks);
  t.after(() => slots.forEach(slot => slot?.cleanup?.()));
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return node?.props ? [node, ...nodes(node.props.children)] : [];
  }
  const render = async () => {
    await new Promise(resolve => setImmediate(resolve));
    cursor = 0;
    const elements = nodes(exports.PersonalScreen({ ...props }));
    effects.splice(0).forEach(apply => apply());
    return label => elements.find(n => n.type === label || n.props.label === label)?.props;
  };
  render.change = state => {
    mocks.AppState.currentState = state;
    for (const listener of appListeners) listener(state);
  };
  return render;
}

async function pairingScreen(t, kind, requestPermission) {
  const f = await fixture(t, kind), selected = [];
  const render = screen(t, f.native, { kind, onBack: assert.fail, onSelect: async ref => { selected.push(ref); } }, requestPermission);
  const scan = kind === "bot" ? "扫描 Bot 配对码" : "扫描电脑配对码";
  await render();
  async function camera() {
    await (await render())(scan).onPress();
    return (await render())("camera");
  }
  async function preview(invite = f.invite) {
    (await camera()).onBarcodeScanned({ data: p.encodePersonalInvite(invite) });
    return render();
  }
  async function confirm(invite) {
    (await preview(invite))("连接并核对短码").onPress();
    const page = await render();
    assert.ok(page("短码一致，同意配对"));
    return page;
  }
  return { ...f, render, scan, camera, preview, confirm, selected };
}

test("P01 an old short-code decision cannot approve or reject a different invitation", async t => {
  for (const kind of ["workbench", "bot"]) for (const label of ["短码一致，同意配对", "拒绝配对"]) {
    const f = await pairingScreen(t, kind);
    const old = await f.confirm(f.invite), first = f.server.pending().bindingId;
    old("back").onPress(); await f.render();
    assert.equal(f.state.binding, null);
    const newer = await f.renew(), current = await f.confirm(newer);
    const second = f.server.pending().bindingId;
    assert.notEqual(first, second);
    await f.server.decide(newer.inviteId, second, "allow");
    old(label).onPress(); await f.render();
    assert.deepEqual(f.calls.map(c => c.t), ["pair/open", "pair/open"]);
    assert.deepEqual(f.selected, []);
    current("短码一致，同意配对").onPress(); await f.render();
    assert.deepEqual(f.selected, [f.device.keyRef]);
    assert.equal(f.calls.at(-1).bindingId, second);
    assert.equal(f.listeners.size, 0);
  }
});

test("P01 a cancelled preview cannot start pairing for a newer scan", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await pairingScreen(t, kind), old = await f.preview();
    old("back").onPress(); await f.render();
    const current = await f.preview(await f.renew());
    old("连接并核对短码").onPress(); await f.render();
    assert.equal(f.state.identities, 0);
    current("连接并核对短码").onPress();
    const confirm = await f.render();
    assert.ok(confirm("拒绝配对"));
    confirm("拒绝配对").onPress(); await f.render();
    assert.deepEqual(f.calls.map(c => c.decision ?? c.t), ["pair/open", "deny"]);
    assert.equal(f.state.binding, null);
  }
});

test("P02 a retired camera cannot scan into or interrupt the next pairing", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await pairingScreen(t, kind), old = await f.camera();
    f.render.change("background"); await f.render(); f.render.change("active");
    const current = await f.camera();
    old.onBarcodeScanned({ data: f.qr });
    assert.ok((await f.render())("camera"));
    current.onBarcodeScanned({ data: f.qr });
    old.onMountError(); current.onMountError();
    assert.ok((await f.render())("连接并核对短码"));
    assert.equal(f.state.identities, 0);
  }
});

test("P01 background invalidates a pending camera permission even after the phone returns", async t => {
  for (const kind of ["workbench", "bot"]) {
    const granted = Promise.withResolvers();
    let requests = 0;
    const f = await pairingScreen(t, kind, () => { requests++; return granted.promise; });
    const start = (await f.render())(f.scan);
    const pending = [start.onPress(), start.onPress()];
    f.render.change("background"); f.render.change("active");
    granted.resolve({ granted: true }); await Promise.all(pending);
    assert.equal((await f.render())("camera"), undefined);
    assert.equal(requests, 1);
    assert.ok(await f.camera());
  }
});

test("P01 an earlier camera permission cannot consume a second request from the same page", async t => {
  for (const kind of ["workbench", "bot"]) {
    const first = Promise.withResolvers(), second = Promise.withResolvers(), grants = [first, second];
    const f = await pairingScreen(t, kind, () => grants.shift().promise);
    const old = (await f.render())(f.scan).onPress();
    f.render.change("background"); f.render.change("active");
    const fresh = (await f.render())(f.scan).onPress();
    first.resolve({ granted: true }); await old;
    assert.equal((await f.render())("camera"), undefined);
    second.resolve({ granted: true }); await fresh;
    assert.ok((await f.render())("camera"));
  }
});

test("P02 leaving during signing blocks the confirmation and releases only the pending identity", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await pairingScreen(t, kind), confirm = await f.confirm(f.invite);
    const sign = f.native.signPersonalText, release = Promise.withResolvers();
    let signing = false;
    f.native.signPersonalText = async (...args) => { signing = true; await release.promise; return sign(...args); };
    await f.server.decide(f.invite.inviteId, f.server.pending().bindingId, "allow");
    confirm("短码一致，同意配对").onPress(); await f.render();
    assert.equal(signing, true);
    f.render.change("background"); release.resolve(); await f.render();
    assert.equal(f.state.binding, null);
    assert.equal(f.listeners.size, 0);
    assert.deepEqual(f.calls.map(c => c.t), ["pair/open"]);
    assert.deepEqual(f.selected, []);
  }
});

test("P02 reaching the invitation deadline before the next UI tick cannot send approval", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await pairingScreen(t, kind), confirm = await f.confirm(f.invite);
    const clock = t.mock.method(Date, "now", () => f.invite.expiresAt);
    try { confirm("短码一致，同意配对").onPress(); await f.render(); }
    finally { clock.mock.restore(); }
    assert.deepEqual(f.calls.map(c => c.t), ["pair/open"]);
    assert.equal(f.state.binding, null);
    assert.deepEqual(f.selected, []);
  }
});

test("P03 leaving while saving an accepted pairing preserves it for explicit selection without re-pairing", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await pairingScreen(t, kind), confirm = await f.confirm(f.invite);
    const save = f.native.savePersonalBinding, release = Promise.withResolvers();
    let saving = false;
    f.native.savePersonalBinding = async (...args) => { saving = true; await release.promise; await save(...args); };
    const { bindingId } = f.server.pending();
    await f.server.decide(f.invite.inviteId, bindingId, "allow");
    confirm("短码一致，同意配对").onPress(); await f.render();
    assert.equal(saving, true);
    f.render.change("background"); release.resolve(); await f.render();
    f.render.change("active");
    assert.deepEqual(f.selected, []);
    assert.equal(JSON.parse(f.state.binding).bindingId, bindingId);
    (await f.render())("list-row").onPress(); await f.render();
    assert.deepEqual(f.selected, [f.device.keyRef]);
    assert.deepEqual(f.calls.map(c => c.t), ["pair/open", "pair/confirm"]);
    assert.equal(f.listeners.size, 0);
  }
});

test("P03 a cancelled address change cannot dial or replace the next scan", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await connectedScreen(t, kind);
    f.disconnect();
    const scan = async n => {
      (await f.render())("扫码更新局域网地址").onPress();
      const camera = (await f.render())("camera");
      const endpoint = `wss://192.168.1.${n}:4010/personal/pair/v1`;
      camera.onBarcodeScanned({ data: p.encodePersonalInvite({ ...f.invite, endpoint }) });
      return { review: await f.render(), endpoint };
    };
    const old = await scan(7);
    old.review("取消").onPress();
    const current = await scan(8);
    old.review("验证并更新地址").onPress(); await f.render();
    assert.equal(f.state.generation, 2);
    assert.equal(f.state.moved, undefined);
    current.review("验证并更新地址").onPress(); await f.render();
    assert.equal(f.state.moved, current.endpoint);
    assert.equal(f.state.generation, 3);
    assert.equal(f.state.identities, 1);
    await f.lifecycle.close();
  }
});

test("B01–03 Bot screen hands off only the approved key, restores the active topic and never resends", async t => {
  const f = await fixture(t), selected = [];
  const threads = [threadId, "second"].map((id, index) => ({ threadId: id, title: id, isMain: !index, pinned: false,
    archived: false, messageCount: 0, lastMessageAt: null, createdAt: 1, updatedAt: 1 }));
  f.context.features.modelOptions = false;
  f.state.request = req => {
    if (req.method === "bot/thread/list") return { threads };
    if (req.method === "bot/history") return { threadId: req.args.threadId, items: [], nextCursor: null, hasMore: false };
    if (req.method === "bot/turn/send") return { requestId: req.operationId, status: "started", turnId,
      threadId: req.args.threadId, model: "local/test" };
    if (req.method === "bot/turn/status") return { requestId: req.args.requestId, status: "completed", turnId };
    throw Error(req.method);
  };
  let lifecycle;
  const props = { kind: "bot", onBack: assert.fail, onRemoved: assert.fail, onLifecycle: value => { lifecycle = value; },
    onSelect: async keyRef => { selected.push(keyRef); await lifecycle.close(); } };
  const render = screen(t, f.native, props);
  await render();
  const home = await render();
  assert.equal(home("扫描电脑配对码"), undefined);
  await home("扫描 Bot 配对码").onPress();
  const wrong = p.encodePersonalInvite({ ...f.invite, kind: "workbench", scopeHint: { actions: ["session.read"], resources: 1 } });
  (await render())("camera").onBarcodeScanned({ data: wrong });
  assert.equal(f.state.identities, 0);
  await (await render())("扫描 Bot 配对码").onPress();
  (await render())("camera").onBarcodeScanned({ data: f.qr });
  (await render())("连接并核对短码").onPress();
  const confirm = await render();
  await f.server.decide(f.invite.inviteId, f.server.pending().bindingId, "allow");
  assert.deepEqual(selected, []);
  confirm("短码一致，同意配对").onPress();
  await render();
  assert.deepEqual(selected, [f.device.keyRef]);
  assert.equal(f.state.generation, 1, "the owner must select the active key before a business connection opens");
  props.initialKeyRef = selected[0];
  await render();
  const connected = (await render())("bot");
  assert.equal(connected.onRemoved, props.onRemoved);
  assert.equal(connected.bot.getSnapshot().threadId, threadId);
  await connected.bot.open("second");
  const sent = await connected.bot.send("original");
  assert.equal(lifecycle.pending(), 1);
  f.state.peer.emit({ ...delta, threadId: "second" });
  assert.equal(connected.bot.getSnapshot().stream.text, "hi");
  f.state.emit({ event: "error", errorCode: "ERR_PERSONAL_STALE" });
  const offline = await render();
  assert.equal(offline("bot"), undefined);
  assert.equal(offline("cache"), undefined);
  assert.equal(offline("removal").keyRef, f.device.keyRef);
  assert.equal(lifecycle.pending(), 1);
  offline("用局域网重新连接").onPress();
  const restored = (await render())("bot");
  assert.equal(restored.bot.getSnapshot().threadId, "second");
  assert.equal(lifecycle.pending(), 0);
  assert.equal(f.calls.find(c => c.method === "bot/turn/status").args.requestId, sent.operationId);
  assert.equal(f.requests.filter(method => method === "bot/turn/send").length, 1);
  assert.ok(!f.storage.get("bot-operations").includes("original"));
  await lifecycle.close();
  restored.onConnectRoute({ kind: "lan", keyRef: f.device.keyRef });
  await render();
  assert.equal(f.listeners.size, 0);
  assert.equal(f.state.generation, 3);
  assert.equal(restored.bot.getSnapshot().threadId, null);
});

test("X01 an interrupted local deletion never hides another binding or permits first pairing", async t => {
  const f = await fixture(t, "workbench"), valid = await f.pair(), selected = [];
  const lost = "b".repeat(32);
  f.native.listPersonalBindings = async () => [lost, valid.keyRef];
  const read = f.native.getPersonalBinding;
  f.native.getPersonalBinding = async ref => {
    if (ref === lost) throw new Error("key missing");
    return read(ref);
  };
  const render = screen(t, f.native, { kind: "workbench", onSelect: async key => { selected.push(key); } });
  await render();
  const page = await render();
  assert.equal(page("扫描电脑配对码"), undefined);
  assert.ok(page("重新读取设备"));
  page("list-row").onPress();
  await render();
  assert.deepEqual(selected, [valid.keyRef]);
  assert.equal(f.state.generation, 1);
});

test("P04 a verified tombstone permits only explicit removal, even after cold launch", async t => {
  for (const kind of ["bot", "workbench"]) {
    const f = await fixture(t, kind), binding = await f.pair();
    f.native.getPersonalIdentity = async () => ({ ...f.device, revoked: true });
    const render = screen(t, f.native, { kind, initialKeyRef: binding.keyRef, onRemoved: assert.fail });
    await render();
    const offline = await render();
    assert.equal(offline("用局域网重新连接"), undefined);
    assert.equal(offline("扫码更新局域网地址"), undefined);
    assert.equal(offline("cache"), undefined);
    assert.equal(offline("removal").revoked, true);
    assert.equal(f.state.generation, 1);
  }
});

test("X01 authorized workbench offline text is hidden after revocation and pending local removal", async t => {
  const f = await fixture(t, "workbench"), binding = await f.pair();
  f.state.request = () => ({ items: [], actionsBySession: {}, total: 0, hasMore: false });
  const render = screen(t, f.native, { kind: "workbench", initialKeyRef: binding.keyRef, onRemoved: assert.fail });
  await render();
  assert.ok((await render())("bench"));
  f.state.emit({ event: "error", errorCode: "ERR_PERSONAL_NETWORK" });
  const offline = await render();
  assert.equal(offline("cache").reason, "ERR_PERSONAL_NETWORK");
  offline("cache").onEditing(true);
  offline("用局域网重新连接").onPress();
  assert.ok((await render())("bench"));
  f.server.revoke(binding.bindingId, 1);
  const revoked = await render();
  assert.equal(revoked("cache"), undefined);
  assert.equal(revoked("removal").keyRef, binding.keyRef);
  f.storage.set("unbind", "pending");
  revoked("用局域网重新连接").onPress();
  const pending = await render();
  assert.equal(pending("cache"), undefined);
  assert.equal(pending("用局域网重新连接"), undefined);
  assert.equal(pending("removal").keyRef, binding.keyRef);
  assert.equal(f.state.generation, 3);
});

async function connectedScreen(t, kind = "workbench", secondSession = false) {
  const f = await fixture(t, kind, secondSession), binding = await f.pair();
  const sessions = secondSession ? ["s1", "s2"] : ["s1"];
  const threads = [threadId, "second"].map((id, i) => ({ threadId: id, title: id, isMain: !i, pinned: false,
    archived: false, messageCount: 0, lastMessageAt: null, createdAt: 1, updatedAt: 1 }));
  if (kind === "bot") f.context.features.modelOptions = false;
  f.state.request = req => {
    if (req.method === "session/list/page") return { items: sessions.map(sessionId => ({ sessionId })), total: sessions.length, hasMore: false,
      actionsBySession: Object.fromEntries(sessions.map(id => [id, ["session.read"]])) };
    if (req.method === "session/unsubscribe") return {};
    if (req.method === "session/subscribe") return { subId: "sub", snapshot: { header: { id: req.args.sessionId }, cursor: -1,
      records: [], hasMore: false, projections: {} } };
    if (req.method === "bot/thread/list") return { threads };
    if (req.method === "bot/history") return { threadId: req.args.threadId, items: [], nextCursor: null, hasMore: false };
    if (req.method === "bot/turn/send") return { requestId: req.operationId, status: "started", turnId,
      threadId: req.args.threadId, model: "local/test" };
    if (req.method === "bot/turn/status") return { requestId: req.args.requestId, status: "completed", turnId };
    throw Error(req.method);
  };
  let lifecycle;
  const render = screen(t, f.native, { kind, initialKeyRef: binding.keyRef, onRemoved: assert.fail,
    onLifecycle: value => { lifecycle = value; } });
  await render();
  const view = (await render())(kind === "bot" ? "bot" : "bench");
  assert.ok(view);
  const disconnect = (errorCode = "ERR_PERSONAL_NETWORK") => f.state.emit({ event: "error", errorCode });
  return { ...f, binding, view, lifecycle, render, disconnect };
}

test("B03 a full Bot burst while the phone saves the start receipt never closes the authorized socket", async t => {
  const f = await connectedScreen(t, "bot");
  const save = f.native.personalStorageSet;
  let emitted = 0;
  f.native.personalStorageSet = async (ref, name, raw) => {
    if (name === "bot-operations" && JSON.parse(raw).rows.at(-1).status === "running") {
      for (let seq = 1; seq <= 256 && f.listeners.size; seq++) {
        f.state.peer.emit({ ...delta, seq });
        emitted++;
      }
    }
    await save(ref, name, raw);
  };
  const row = await f.view.bot.send("once");
  f.view.bot.client.check();
  assert.equal(emitted, 256);
  assert.equal(f.view.bot.getSnapshot().stream.text, "hi".repeat(256));
  f.state.peer.emit({ t: "bot/turn/terminal", requestId: row.operationId, threadId, turnId, seq: 257,
    status: "completed", text: "hi".repeat(256), assistantMessageId: "answer", finishedAt: 3 });
  await f.render();
  assert.equal(f.view.bot.pendingCount(), 0);
  assert.equal(f.view.bot.getSnapshot().messages.at(-1).text, "hi".repeat(256));
  assert.equal(f.requests.filter(m => m === "bot/turn/send").length, 1);
  assert.equal(f.state.generation, 2);
  await f.lifecycle.close();
});

test("N05 permission granted after disconnect cannot activate reminders on a reconnected workbench or Bot", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await connectedScreen(t, kind), name = kind === "bot" ? "bot" : "bench";
    const old = f.view[name], pending = Promise.withResolvers(), calls = [];
    f.native.configurePersonalAlerts = async (key, connection, mode) => {
      assert.equal(key, f.binding.keyRef);
      calls.push([connection, mode]);
      return connection === old.client.connectionId && mode === "online" ? pending.promise : mode;
    };
    f.native.publishPersonalAlert = assert.fail;
    const waiting = old.alerts.configure("online");
    f.disconnect();
    (await f.render())("用局域网重新连接").onPress();
    const next = (await f.render())(name)[name];
    assert.notEqual(next.client.connectionId, old.client.connectionId);
    pending.resolve("online"); await waiting;
    assert.equal(old.alerts.getSnapshot(), "off");
    assert.equal(next.alerts.getSnapshot(), "off");
    assert.deepEqual(calls, [[old.client.connectionId, "online"], [old.client.connectionId, "off"]]);
    await next.alerts.configure("online");
    await f.lifecycle.close();
    assert.deepEqual(calls.slice(2), [[next.client.connectionId, "online"], [next.client.connectionId, "off"]]);
    assert.equal(f.listeners.size, 0);
  }
});

test("N01 a background disconnect resumes the original Bot topic on foreground and queries without resending", async t => {
  const f = await connectedScreen(t, "bot");
  await f.view.bot.open("second");
  const sent = await f.view.bot.send("one explicit send");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.render.change("background");
  f.disconnect();
  await f.render();
  t.mock.timers.tick(20000);
  assert.equal(f.state.generation, 2);
  f.render.change("active"); f.render.change("active");
  t.mock.timers.tick(1000);
  const restored = (await f.render())("bot");
  assert.equal(f.state.generation, 3);
  assert.equal(restored.bot.getSnapshot().threadId, "second");
  assert.equal(f.lifecycle.pending(), 0);
  assert.deepEqual(f.calls.filter(c => c.method === "bot/turn/status").map(c => c.args),
    [{ requestId: sent.operationId, threadId: "second" }]);
  assert.equal(f.requests.filter(method => method === "bot/turn/send").length, 1);
  assert.equal(f.state.identities, 1);
  await f.lifecycle.close();
});

test("N01 reading offline text suspends retry until close and a recovered connection gets a fresh retry budget", async t => {
  const f = await connectedScreen(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.disconnect();
  const offline = (await f.render())("cache");
  offline.onEditing(true);
  t.mock.timers.tick(20000);
  await f.render();
  assert.equal(f.state.generation, 2);
  offline.onEditing(false);
  t.mock.timers.tick(1000);
  assert.ok((await f.render())("bench"));
  assert.equal(f.state.generation, 3);
  f.disconnect();
  await f.render();
  offline.onEditing(true); // a late callback from the previous offline screen
  t.mock.timers.tick(1000);
  assert.ok((await f.render())("bench"));
  assert.equal(f.state.generation, 4);
  assert.equal(f.calls.filter(c => c.method === "session/subscribe").length, 3);
  assert.equal(f.calls.filter(c => c.operationId).length, 0);
  await f.lifecycle.close();
});

test("N01 backgrounding during the retry delay pauses it until the next foreground", async t => {
  const f = await connectedScreen(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.disconnect(); await f.render();
  f.render.change("background");
  t.mock.timers.tick(10000); await f.render();
  assert.equal(f.state.generation, 2);
  f.render.change("active");
  t.mock.timers.tick(1000);
  assert.ok((await f.render())("bench"));
  assert.equal(f.state.generation, 3);
  await f.lifecycle.close();
});

test("N01 only three failed LAN retries run, and foreground changes cannot restart an exhausted sequence", async t => {
  const f = await connectedScreen(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const prepare = f.native.preparePersonalRoute, dials = [];
  f.native.preparePersonalRoute = async (keyRef, address) => {
    dials.push([keyRef, address]);
    throw new Error("ERR_PERSONAL_NETWORK");
  };
  f.disconnect(); await f.render();
  for (const delay of [1000, 3000, 8000]) {
    const before = dials.length;
    t.mock.timers.tick(delay - 1); await f.render();
    assert.equal(dials.length, before);
    t.mock.timers.tick(1); await f.render();
    assert.equal(dials.length, before + 1);
  }
  f.render.change("background"); f.render.change("active");
  t.mock.timers.tick(60000);
  const offline = await f.render();
  assert.deepEqual(dials, Array.from({ length: 3 }, () => [f.binding.keyRef, null]));
  f.native.preparePersonalRoute = prepare;
  offline("用局域网重新连接").onPress();
  assert.ok((await f.render())("bench"));
  await f.lifecycle.close();
});

test("X01 while the previous native close is pending, background and retirement invalidate the queued retry", async t => {
  const f = await connectedScreen(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const close = f.native.closePersonalSocket, release = Promise.withResolvers();
  f.native.closePersonalSocket = async id => { await release.promise; await close(id); };
  f.disconnect(); await f.render();
  t.mock.timers.tick(1000); await f.render();
  assert.equal(f.state.generation, 2);
  f.render.change("background");
  release.resolve(); await f.render();
  assert.equal(f.state.generation, 2);
  f.render.change("active");
  t.mock.timers.tick(1000);
  assert.ok((await f.render())("bench"));
  assert.equal(f.state.generation, 3);
  f.disconnect(); await f.render();
  await f.lifecycle.close();
  f.render.change("background"); f.render.change("active");
  t.mock.timers.tick(30000); await f.render();
  assert.equal(f.state.generation, 3);
  assert.equal(f.listeners.size, 0);
});

test("P04 foreground cannot retry identity, authorization, protocol, stale route or replacement failures", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const code of ["ERR_TLS_PIN_MISMATCH", "auth/invalid", "auth/binding-revoked", "permission/denied", "protocol/bad-frame",
    "personal/replaced", "ERR_PERSONAL_STALE", "ERR_PERSONAL_ACCESS", "authority/unavailable"]) {
    const f = await connectedScreen(t);
    f.disconnect(code);
    await f.render();
    f.render.change("background"); f.render.change("active");
    t.mock.timers.tick(30000); await f.render();
    assert.equal(f.state.generation, 2, code);
    assert.equal(f.listeners.size, 0, code);
    await f.lifecycle.close();
  }
});

test("N02 real workbench and Bot route signatures are refreshed before saving and before switching", async t => {
  for (const kind of ["workbench", "bot"]) {
    const vpn = { kind: "systemVpn", routeId: random(16), host: "100.82.1.2", port: 4200 };
    const catalog = { routeRev: 1, routes: [vpn] };
    const f = await fixture(t, kind, false, catalog), binding = await f.pair();
    let saved = null, writes = 0, dials = 0;
    f.native.getPersonalRoute = async () => saved;
    f.native.savePersonalRoute = async (ref, text, signature, id) => {
      assert.equal(ref, binding.keyRef);
      assert.equal(id, vpn.routeId);
      assert.ok(await f.native.verifyText(binding.signKey, text, signature));
      saved = JSON.stringify({ ...vpn, routeRev: catalog.routeRev }); writes++;
    };
    f.native.preparePersonalVpnRoute = async (ref, id, revision) => {
      assert.deepEqual([ref, id, revision], [binding.keyRef, vpn.routeId, catalog.routeRev]);
      dials++; return f.native.preparePersonalRoute(ref, null);
    };
    const client = await f.connect(), first = await routes.signedVpnChoices(client);
    catalog.routeRev++;
    await assert.rejects(first.save(vpn.routeId), /ERR_PERSONAL_STALE/);
    assert.equal(writes, 0);
    const second = await routes.signedVpnChoices(client), selection = await second.save(vpn.routeId);
    assert.equal(writes, 1);
    catalog.routes = [];
    catalog.routeRev++;
    await assert.rejects(second.confirm(selection), /ERR_PERSONAL_STALE/);
    assert.equal(dials, 0);
    client.check();
    catalog.routes = [vpn]; catalog.routeRev++;
    const third = await routes.signedVpnChoices(client), current = await third.save(vpn.routeId);
    await third.confirm(current);
    assert.equal(dials, 0);
    await client.close();
    const connected = await f.connect({}, current);
    assert.equal(connected.routeKind, "systemVpn");
    assert.equal(dials, 1);
    assert.equal(f.state.identities, 1);
    assert.deepEqual(f.requests, []);
    await connected.close();
  }
});

test("N02 a failed explicit system VPN connection never falls back to LAN on foreground", async t => {
  const f = await connectedScreen(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const route = { kind: "systemVpn", routeId: random(16), host: "100.82.1.2", port: 4200, routeRev: 1 };
  let vpn = 0;
  f.native.getPersonalRoute = async () => JSON.stringify(route);
  f.native.preparePersonalVpnRoute = async () => { vpn++; throw new Error("ERR_PERSONAL_NETWORK"); };
  f.view.onConnectRoute({ ...route, keyRef: f.binding.keyRef });
  await f.render();
  f.render.change("background"); f.render.change("active");
  t.mock.timers.tick(30000);
  const offline = await f.render();
  assert.equal(vpn, 1);
  assert.equal(f.state.generation, 2);
  assert.ok(offline("用局域网重新连接"));
  await f.lifecycle.close();
});

test("N01 auto retry checks foreground again after device lookup and native route selection", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const hook of ["getPersonalIdentity", "preparePersonalRoute"]) {
    const f = await connectedScreen(t);
    f.disconnect(); await f.render();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const original = f.native[hook];
    f.native[hook] = async (...args) => {
      const result = await original(...args);
      entered.resolve();
      await release.promise;
      return result;
    };
    t.mock.timers.tick(1000);
    await entered.promise;
    f.render.change("background");
    release.resolve(); await f.render();
    assert.equal(f.calls.filter(c => c.t === "connect/open").length, 1, hook);
    assert.equal(f.listeners.size, 0);
    f.render.change("active");
    t.mock.timers.tick(1000);
    assert.ok((await f.render())("bench"));
    assert.equal(f.calls.filter(c => c.t === "connect/open").length, 2);
    await f.lifecycle.close();
  }
});

test("X01 workbench resumes the selected session, then respects a return to the authorized list", async t => {
  const f = await connectedScreen(t, "workbench", true);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(f.view.bench.getSnapshot().chat, undefined);
  await f.view.bench.open("s2");
  f.disconnect();
  const previous = await f.render();
  t.mock.timers.tick(1000);
  const restored = (await f.render())("bench").bench;
  assert.equal(restored.getSnapshot().chat.sessionId, "s2");
  previous("用局域网重新连接").onPress();
  f.view.onConnectRoute({ kind: "lan", keyRef: f.binding.keyRef });
  await f.render();
  assert.equal(f.state.generation, 3);
  restored.back(); await f.render();
  f.disconnect(); await f.render();
  t.mock.timers.tick(1000);
  const list = (await f.render())("bench").bench.getSnapshot();
  assert.equal(list.chat, undefined);
  assert.equal(list.sessions.length, 2);
  assert.deepEqual(f.calls.filter(c => c.method === "session/subscribe").map(c => c.args.sessionId), ["s2", "s2"]);
  assert.equal(f.calls.filter(c => c.operationId).length, 0);
  await f.lifecycle.close();
});

test("P04 workbench and Bot cannot skip the removal marker when a storage deletion method is missing", async t => {
  for (const kind of ["workbench", "bot"]) {
    const f = await fixture(t, kind);
    await f.pair();
    delete f.native.personalStorageDelete;
    f.storage.set("unbind", "pending");
    await assert.rejects(f.connect(), /personal\/removal-pending/);
    assert.equal(f.state.generation, 1);
    assert.equal(f.listeners.size, 0);
  }
});

test("P04 a removal during route selection or proof verification invalidates the original connection attempt", async t => {
  for (const kind of ["workbench", "bot"]) for (const hook of ["preparePersonalRoute", "verifyText", "confirmPersonalSocket"]) {
    const f = await fixture(t, kind), binding = await f.pair();
    const original = f.native[hook];
    f.native[hook] = async (...args) => {
      const value = await original(...args);
      f.native[hook] = original;
      f.native.deletePersonalIdentity = async () => { throw new Error("locked"); };
      await assert.rejects(removePersonal(f.native, binding.keyRef), /locked/);
      return value;
    };
    await assert.rejects(f.connect(), /personal\/removal-pending/, hook);
    assert.ok(f.storage.has("unbind"));
    assert.equal(f.listeners.size, 0);
    assert.equal(f.calls.filter(c => c.t === "connect/open").length, hook === "preparePersonalRoute" ? 0 : 1);
    assert.equal(f.calls.filter(c => c.t === "connect/prove").length, hook === "confirmPersonalSocket" ? 1 : 0);
    assert.deepEqual(f.requests, []);
  }
});

test("P04 offline cleanup waits for the original native close and rejects a stale recovery page", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const kind of ["bot", "workbench"]) {
    const f = await connectedScreen(t, kind);
    const close = f.native.closePersonalSocket, release = Promise.withResolvers();
    f.native.closePersonalSocket = async id => { await release.promise; await close(id); };
    f.disconnect();
    const opts = (await f.render())("removal");
    const cleanup = removePersonal(f.native, f.binding.keyRef, undefined, opts.freeze);
    await f.render();
    const before = [f.storage.has("unbind"), !!f.state.binding];
    release.resolve();
    assert.deepEqual(await cleanup, { revoked: false });
    assert.deepEqual(before, [false, true]);
    assert.equal(f.state.binding, null);
    t.mock.timers.tick(30000); await f.render();
    assert.equal(f.state.generation, 2);
    await f.lifecycle.close();

    const g = await connectedScreen(t, kind);
    g.disconnect();
    const previous = (await g.render())("removal");
    t.mock.timers.tick(1000); await g.render();
    assert.equal(g.state.generation, 3);
    await assert.rejects(removePersonal(g.native, g.binding.keyRef, undefined, previous.freeze));
    assert.ok(g.state.binding);
    assert.equal(g.storage.has("unbind"), false);
    await g.lifecycle.close();
  }
});

test("P04 workbench and Bot removal preserve a single unbind attempt across immediate close and interrupted cleanup", async t => {
  for (const kind of ["bot", "workbench"]) for (const lost of [false, true]) {
    const f = await connectedScreen(t, kind);
    const view = f.view.bot ?? f.view.bench;
    if (lost) {
      f.state.intercept = frame => {
        if (frame.t === "res") f.state.emit({ event: "close", code: 4001 });
        return frame;
      };
      const original = f.native.deletePersonalIdentity;
      f.native.deletePersonalIdentity = async () => { throw Error("locked"); };
      await assert.rejects(removePersonal(f.native, f.binding.keyRef, view.client, () => view.dispose()), /locked/);
      f.native.deletePersonalIdentity = original;
      await assert.rejects(f.connect(), /personal\/removal-pending/);
      assert.deepEqual(await removePersonal(f.native, f.binding.keyRef), { revoked: false });
    } else {
      assert.deepEqual(await removePersonal(f.native, f.binding.keyRef, view.client, () => view.dispose()), { revoked: true });
    }
    assert.equal(f.state.binding, null);
    assert.equal(f.calls.filter(c => c.method === "personal/device/unbind").length, 1);
    assert.equal(f.listeners.size, 0);
    assert.equal(f.state.generation, 2);
    await f.lifecycle.close();
  }
});

test("P04 starting removal or scanning an address cancels the old LAN retry permanently", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const scan of [false, true]) {
    const f = await connectedScreen(t);
    f.disconnect();
    const offline = await f.render();
    if (scan) offline("扫码更新局域网地址").onPress();
    else offline("removal").freeze();
    await f.render();
    f.render.change("background"); f.render.change("active");
    t.mock.timers.tick(30000); await f.render();
    assert.equal(f.state.generation, 2);
    assert.equal(f.listeners.size, 0);
    await f.lifecycle.close();
  }
});

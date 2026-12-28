import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as p from "@dsh-mobile/protocol";
import { connectPersonal, pairPersonal } from "../src/personal/access.ts";
import { PersonalOperations, pendingPersonalCount } from "../src/personal/operations.ts";

const bytes = n => randomBytes(n).toString("base64url");
const allow = async () => "allow";

// A test double for the Android module. Proofs are opaque handles to exact transcripts.
function fixture(fault = {}) {
  const scope = p.parsePersonalScope({ rules: [{ type: "session", id: "s1", actions: ["session.read", "session.send"] }] }, "workbench");
  const invite = { v: 1, kind: "workbench", name: "书房电脑", targetId: bytes(16), inviteId: bytes(16),
    endpoint: "wss://192.168.1.23:5000/personal/pair/v1", signKey: bytes(32), pin: bytes(32), secret: bytes(32),
    expiresAt: Date.now() + 90_000, scopeHash: p.personalHash(scope), scopeHint: { actions: scope.rules[0].actions, resources: 1 } };
  const device = { keyRef: "a".repeat(32), publicKeyB64url: bytes(32) };
  const bindingId = bytes(16), ownerRef = bytes(16), bootId = bytes(16);
  const proofs = new Map(), calls = [], listeners = new Set();
  const proof = text => { const id = bytes(64); proofs.set(id, text); return id; };
  let route = 0, binding = null, operations = null, challenge, transcript;
  function emit(socketId, connectionGeneration, event, text, errorCode) {
    for (const fn of listeners) fn({ event, text, socketId, connectionGeneration, errorCode });
  }
  const native = {
    async randomBytes(n) { return bytes(n); },
    async createPersonalIdentity(kind, targetId, signKey, pin) {
      assert.deepEqual([kind, targetId, signKey, pin], [invite.kind, invite.targetId, invite.signKey, invite.pin]);
      return device;
    },
    async getPersonalIdentity() { return device; },
    async listPersonalBindings() { return binding ? [device.keyRef] : []; },
    async deletePersonalIdentity() { binding = null; },
    async getPersonalBinding() { return binding; },
    async savePersonalBinding(ref, data) { assert.equal(ref, device.keyRef); if (!fault.noStorage) binding = data; },
    async personalStorageGet(_, key) { return key && key !== "operations" ? null : operations; },
    async personalStorageSet(ref, key, raw) {
      assert.equal(ref, device.keyRef); assert.equal(key, "operations");
      if (!fault.noStorage) operations = raw;
    },
    async personalStorageDelete() { operations = null; },
    async verifyText(key, text, sig) { return key === invite.signKey && proofs.get(sig) === text; },
    async signPersonalText(ref, text) {
      assert.equal(ref, device.keyRef);
      assert.equal(JSON.parse(binding).bindingId, bindingId);
      assert.ok(!text.includes(invite.secret));
      return proof(text);
    },
    async preparePersonalRoute(ref, endpoint) {
      assert.equal(ref, device.keyRef); assert.equal(endpoint, binding ? null : invite.endpoint);
      return { routeId: bytes(16), connectionGeneration: ++route };
    },
    addListener(name, fn) {
      assert.equal(name, "onPersonalSocketEvent"); listeners.add(fn); return { remove: () => listeners.delete(fn) };
    },
    async openPersonalSocket(_, generation, id) {
      emit(id, generation - 1, "error", undefined, "ERR_PERSONAL_STALE");
      emit(id, generation, fault.pin ? "error" : "open", undefined, "ERR_TLS_PIN_MISMATCH");
    },
    async closePersonalSocket() {},
    async confirmPersonalSocket(_, generation, maxBytes) { assert.equal(maxBytes, 65536); assert.equal(generation, route); },
    async sendPersonalSocket(id, generation, text) {
      const req = JSON.parse(text), pair = req.t.startsWith("pair/");
      calls.push(req);
      const reply = frame => emit(id, generation, "text", JSON.stringify(frame));
      const close = () => emit(id, generation, "close");
      if (req.t === "req") {
        assert.ok(p.parsePersonalRpc(req, "workbench"));
        const ok = value => reply({ t: "res", id: req.id, ok: true, value });
        if (req.method === "session/list/page") return ok({ items: [{ sessionId: "s1" }], total: 1, hasMore: false,
          actionsBySession: { s1: ["session.read", "session.send"] } });
        if (req.method === "session/subscribe") return ok({ subId: "subscription", snapshot: {
          header: { id: "s1" }, cursor: -1, records: [], hasMore: false, projections: {} } });
        if (req.method === "session/unsubscribe") return ok({});
        if (req.method === "session/send" || req.method === "session/create") {
          assert.ok(operations.includes(req.operationId));
          if (fault.loseWrite) return close();
          return reply({ t: "res", id: req.id, ok: true, value: req.method === "session/send" ? { accepted: true } : { sessionId: "s2", workspaceId: "w1" } });
        }
        if (fault.evidence) return ok({ operationId: req.args.operationId, ...fault.evidence });
        return reply({ t: "res", id: req.id, ok: true, value: { operationId: req.args.operationId, method: "session/send",
          status: "accepted", resourceId: fault.wrongResource ? "other" : "s1" } });
      }
      assert.ok(p.parsePersonalHandshake(req));
      if (req.t.endsWith("/open")) {
        if (fault.revoke) return reply({ t: "connect/rejected", code: "auth/binding-revoked" });
        const fields = { targetNonce: bytes(32), bootId };
        const frame = pair ? { t: "pair/challenge", ...fields, bindingId, expiresAt: invite.expiresAt, scopeHash: invite.scopeHash }
          : { t: "connect/challenge", ...fields, connectionId: bytes(16), grantRev: fault.rev ?? 1, caps: fault.caps ?? req.caps };
        transcript = pair ? p.personalPairTranscript(invite, req, frame) : p.personalConnectTranscript(invite, device.publicKeyB64url, req, frame);
        challenge = { ...frame, proof: proof(p.personalProofText(transcript)) };
        if (fault.badProof) challenge.proof = bytes(64);
        if (fault.duplicate) return emit(id, generation, "text", JSON.stringify(challenge).replace("{", `{"t":"${frame.t}",`));
        return reply(challenge);
      }
      const decision = { targetProof: challenge.proof, decision: pair ? req.decision : "allow" };
      assert.equal(proofs.get(req.proof), p.personalProofText(transcript, decision));
      if (decision.decision === "deny") return reply({ t: "pair/rejected", code: "pair/denied" });
      if (pair && fault.lost) return close();
      const result = pair ? { t: "pair/accepted", bindingId, grantRev: 1, scopeHash: invite.scopeHash }
        : { t: "connect/accepted", connectionId: challenge.connectionId, grantRev: challenge.grantRev, caps: challenge.caps,
          scopeHash: fault.scopeHash ?? invite.scopeHash, context: { kind: "workbench", targetId: invite.targetId, ownerRef,
            limits: { maxFrameBytes: 65536 }, workspaceIds: ["w1"] } };
      if (!pair) Object.assign(result, fault.result);
      const sig = proof(p.personalProofText(transcript, decision, { deviceProof: req.proof, result }));
      reply({ ...result, proof: fault.badFinal ? bytes(64) : sig });
      if (pair) close();
    },
  };
  const qr = p.encodePersonalInvite(invite);
  return { native, invite, device, qr, calls, fault, listeners, shortCode: () => p.personalShortCode(transcript),
    pair: () => pairPersonal(native, qr, allow), connect: () => connectPersonal(native, device.keyRef) };
}

test("P01 verify the challenge before showing the code, persist no secret, reconnect on a fresh socket", async () => {
  const f = fixture();
  const result = await pairPersonal(f.native, f.qr, async ({ shortCode, bindingId }) => {
    assert.equal(shortCode, f.shortCode());
    const pending = JSON.parse(await f.native.getPersonalBinding());
    assert.equal(pending.bindingId, bindingId); assert.equal(pending.grantRev, null);
    return "allow";
  });
  assert.equal(result.grantRev, 1); assert.equal(f.listeners.size, 0);
  assert.ok(!(await f.native.getPersonalBinding()).includes(f.invite.secret));
  const c = await f.connect();
  assert.equal(c.context.targetId, f.invite.targetId);
  assert.deepEqual(f.calls.map(x => x.t), ["pair/open", "pair/confirm", "connect/open", "connect/prove"]);
  assert.notEqual(f.calls[0].phoneNonce, f.calls[2].phoneNonce);
  await c.close(); assert.equal(f.listeners.size, 0);
});

test("P02 wrong type, unpinned TLS, duplicate JSON, forged proof and unwritable binding never confirm", async () => {
  for (const issue of ["pin", "duplicate", "badProof", "noStorage"]) {
    const f = fixture({ [issue]: true });
    await assert.rejects(f.pair());
    assert.equal(f.calls.length, issue === "pin" ? 0 : 1); assert.equal(f.listeners.size, 0);
  }
  const f = fixture();
  await assert.rejects(pairPersonal(f.native, "https://example.invalid", allow));
  assert.equal(f.calls.length, 0);
  await assert.rejects(pairPersonal(f.native, f.qr, async () => "deny"));
  assert.equal(f.calls.at(-1).decision, "deny"); assert.equal(await f.native.getPersonalBinding(), null);
});

test("P02 abort during human confirmation fences late approval", async () => {
  const f = fixture(), abort = new AbortController();
  let resolve;
  const approval = new Promise(r => { resolve = r; });
  await assert.rejects(pairPersonal(f.native, f.qr, () => { abort.abort(); return approval; }, abort.signal));
  resolve("allow"); await new Promise(r => setImmediate(r));
  assert.equal(f.calls.length, 1); assert.equal(f.listeners.size, 0);
});

test("P03 a lost acceptance preserves only a pending binding. Proof or scope substitution cannot publish a connection", async () => {
  const f = fixture({ lost: true });
  await assert.rejects(f.pair());
  assert.equal(JSON.parse(await f.native.getPersonalBinding()).grantRev, null);
  f.fault.badFinal = true; await assert.rejects(f.connect());
  f.fault.badFinal = false; f.fault.scopeHash = bytes(32); await assert.rejects(f.connect());
  f.fault.scopeHash = undefined; f.fault.caps = ["session/list/page"]; await assert.rejects(f.connect());
  f.fault.caps = undefined;
  const c = await f.connect(); assert.equal(c.binding.grantRev, 1);
  await c.close(); assert.equal(f.calls.filter(x => x.t === "pair/open").length, 1);
  f.fault.rev = 2; await (await f.connect()).close(); f.fault.rev = 1;
  await assert.rejects(f.connect());
});

test("X02 storage read-back precedes a single send, restart queries only its original ID", async () => {
  const f = fixture(); await f.pair();
  const c = await f.connect(), ops = new PersonalOperations(c);
  f.fault.noStorage = true;
  await assert.rejects(ops.send("s1", "secret body"));
  assert.equal(f.calls.filter(x => x.method).length, 0);
  f.fault.noStorage = false; f.fault.loseWrite = true;
  await ops.send("s1", "secret body").catch(() => {});
  const op = f.calls.at(-1);
  assert.equal(op.method, "session/send"); assert.equal(op.operationId, op.args.requestId);
  assert.ok(!(await f.native.personalStorageGet()).includes("secret body"));
  const retry = await f.connect(), recovered = new PersonalOperations(retry);
  f.fault.wrongResource = true;
  assert.equal((await recovered.recover())[0].status, "unknown");
  f.fault.wrongResource = false;
  const [original] = await recovered.recover();
  assert.equal(original.status, "accepted"); assert.equal(original.operationId, op.operationId);
  assert.deepEqual(f.calls.filter(x => x.method).map(x => x.method), ["session/send", "personal/operation/get", "personal/operation/get"]);
  await retry.close(); f.fault.revoke = true; await assert.rejects(f.connect());
  assert.ok((await f.native.personalStorageGet()).includes(op.operationId), "an unsigned rejection must not erase local evidence");
});

test("X02 a lost connection during reservation verification leaves an unknown record that a cold reader can only query", async () => {
  const f = fixture();
  await f.pair();
  const client = await f.connect();
  const set = f.native.personalStorageSet;
  const get = f.native.personalStorageGet;
  let writes = 0;
  f.native.personalStorageSet = async (...args) => {
    await set(...args); writes++;
    f.native.personalStorageGet = async (...read) => {
      const saved = await get(...read);
      f.native.personalStorageGet = get;
      await client.close();
      return saved;
    };
    throw Error("storage/unavailable");
  };
  await assert.rejects(new PersonalOperations(client).send("s1", "private"));
  assert.equal(writes, 1);
  assert.equal(await pendingPersonalCount(f.native, f.device.keyRef), 1);
  const raw = await get();
  const [row] = JSON.parse(raw).rows;
  assert.equal(row.status, "unknown");
  f.native.personalStorageSet = set;
  f.fault.evidence = { status: "unknown" };
  const next = await f.connect();
  const ops = new PersonalOperations(next);
  assert.deepEqual(await ops.recover(), [row]);
  await assert.rejects(ops.send("s1", "another"), /operation\/conflict/);
  assert.deepEqual(f.calls.filter(c => c.method).map(c => [c.method, c.args.operationId]), [["personal/operation/get", row.operationId]]);
  assert.equal(await get(), raw);
  await next.close();
});

test("P04 even valid proofs cannot swap connection, target, revision or permissions, or authorize expired credentials", async () => {
  const f = fixture(); await f.pair();
  const context = { kind: "workbench", ownerRef: bytes(16), targetId: f.invite.targetId, workspaceIds: [], limits: { maxFrameBytes: 4096 } };
  for (const result of [{ connectionId: bytes(16) }, { grantRev: 2 }, { caps: ["personal/operation/get"] },
    { context: { ...context, targetId: bytes(16) } }, { context: { ...context, validUntil: Date.now() - 1 } }]) {
    f.fault.result = result;
    await assert.rejects(f.connect()); assert.equal(f.listeners.size, 0);
  }
  const calls = f.calls.length;
  f.device.publicKeyB64url = bytes(32);
  await assert.rejects(f.connect()); assert.equal(f.calls.length, calls);
});

test("X02 creating a session survives a lost reply, requires matching parent and never crosses revisions", async () => {
  const f = fixture({ loseWrite: true }); await f.pair();
  const lost = new PersonalOperations(await f.connect());
  await assert.rejects(lost.create("w1"));
  assert.equal(await pendingPersonalCount(f.native, f.device.keyRef), 1);
  const client = await f.connect(), ops = new PersonalOperations(client);
  f.fault.evidence = { method: "session/create", resourceId: "w2", status: "completed", resultId: "s2" };
  assert.equal((await ops.recover())[0].status, "unknown");
  f.fault.evidence.resourceId = "w1";
  assert.equal((await ops.recover())[0].resultId, "s2");
  assert.equal(await pendingPersonalCount(f.native, f.device.keyRef), 0);
  await client.close();
  f.fault.rev = 2;
  const replaced = await f.connect();
  assert.deepEqual(await new PersonalOperations(replaced).recover(), []);
  assert.equal(f.calls.filter(c => c.method === "session/create").length, 1);
  await replaced.close();
});

test("P01 camera is opt-in, checks the target before dialing, and needs a separate affirmative gesture", async t => {
  const f = fixture();
  const root = new URL("../src/personal/PersonalScreen.tsx", import.meta.url);
  const slots = [], effects = [];
  let cursor, requests = 0, granted = false, back = 0;
  let props = {};
  const hooks = {
    useState(value) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = value;
      return [slots[index], next => { slots[index] = next; }];
    },
    useRef(value) { return hooks.useState({ current: value })[0]; },
    useEffect(fn, deps) {
      const index = cursor++;
      if (slots[index] && deps.every((v, i) => v === slots[index].deps[i])) return;
      effects.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: fn() }; });
    },
    permission() { return [null, async () => { requests++; return { granted }; }]; },
    native: f.native,
  };
  globalThis.personalScreenFixture = hooks;
  t.after(async () => {
    for (const slot of slots) slot?.cleanup?.();
    delete globalThis.personalScreenFixture;
  });
  const mocks = {
    react: "export const {useState,useRef,useEffect} = globalThis.personalScreenFixture;",
    "react/jsx-runtime": "export const Fragment='fragment', jsx=(type, props)=>({type,props}), jsxs=jsx;",
    "react-native": `export const Text='Text',View='View',ScrollView='ScrollView',Linking={},
      BackHandler={addEventListener:()=>({remove(){}})},AppState={...BackHandler,currentState:'active'};`,
    "expo-camera": "export const CameraView='CameraView',useCameraPermissions=globalThis.personalScreenFixture.permission;",
    "../../modules/dsh-mobile-native/index.ts": "export const getNativeModule=()=>globalThis.personalScreenFixture.native;",
    "../ui/codex/Primitives.tsx": "export const ActionButton='ActionButton', ListRow='ListRow', text=()=>({});",
    "../ui/codex/TopBar.tsx": "export const TopBar='TopBar', TopBarTitle='Title', TopBarBackButton='Back';",
    "../ui/codex/tokens.ts": "export const useCodexColors=()=>({}),useCodexFonts=()=>({body:16,header:18,small:13});",
    "../ui/hooks/useScreenInsets.ts": "export const useScreenInsets=()=>({});",
    "./WorkbenchView.tsx": "export const WorkbenchView='Workbench';",
    "./bot/bot.ts": "export const PersonalBot=class {}, pendingBotCount=async()=>0;",
    "./bot/PersonalBotView.tsx": "export const PersonalBotView='PersonalBotView';",
    "./CacheView.tsx": "export const CacheView='CacheView';",
    "./RemovalView.tsx": "export const RemovalView='RemovalView';",
  };
  const loader = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === root.href && Object.hasOwn(mocks, specifier)) return { url: `personal:${specifier}`, shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url.startsWith("personal:")) return { format: "module", source: mocks[url.slice(9)], shortCircuit: true };
      if (url !== root.href) return next(url, context);
      return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(root, "utf8"), { compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    },
  });
  const { PersonalScreen } = await import(root.href).finally(() => loader.deregister());
  async function render() {
    await new Promise(r => setImmediate(r));
    cursor = 0;
    const tree = PersonalScreen({ kind: "workbench", onBack: () => { back++; }, ...props });
    effects.splice(0).forEach(fn => fn());
    function find(node, name) {
      if (Array.isArray(node)) return node.map(child => find(child, name)).find(Boolean);
      if (!node?.props) return;
      if (node.type === name || node.props.label === name) return node.props;
      return find(node.props.children, name);
    }
    return name => find(tree, name);
  }
  await render();
  const home = await render(); assert.equal(requests, 0);
  await home("扫描电脑配对码").onPress(); assert.equal(requests, 1);
  assert.equal((await render())("CameraView"), undefined);
  granted = true; await home("扫描电脑配对码").onPress();
  const camera = (await render())("CameraView");
  assert.deepEqual(camera.barcodeScannerSettings.barcodeTypes, ["qr"]);
  camera.onBarcodeScanned({ data: f.qr }); camera.onBarcodeScanned({ data: "foreign" });
  const preview = await render(); assert.equal(f.calls.length, 0);
  preview("连接并核对短码").onPress();
  const compare = await render(); assert.deepEqual(f.calls.map(c => c.t), ["pair/open"]);
  compare("短码一致，同意配对").onPress(); compare("短码一致，同意配对").onPress();
  const bench = (await render())("Workbench");
  assert.equal(bench.bench.getSnapshot().chat.sessionId, "s1");
  assert.equal(f.calls.filter(c => c.t === "pair/confirm").length, 1);
  bench.onBack(); await render();
  assert.equal(f.listeners.size, 0);
  await (await render())("Back").onPress(); await render(); assert.equal(back, 1);

  // Mount from a verified active pointer, then freeze and release the previous environment.
  function unmount() {
    for (const slot of slots) slot?.cleanup?.();
    slots.length = 0;
  }
  unmount();
  const switches = [], selections = [];
  let lifecycle;
  props = { initialKeyRef: f.device.keyRef, onLifecycle: controls => { lifecycle = controls; },
    onSelect: async key => { selections.push(key); await lifecycle.close(); }, onBack: () => switches.push(lifecycle.pending()) };
  await render();
  const restored = (await render())("Workbench");
  assert.equal(restored.bench.getSnapshot().chat.sessionId, "s1");
  assert.equal(f.calls.filter(c => c.t === "pair/open").length, 1);
  assert.equal(requests, 2);
  assert.equal(typeof lifecycle.close, "function");
  restored.onBack(); await render();
  assert.deepEqual(switches, [0]);
  assert.equal(f.listeners.size, 1, "switch prompt can be cancelled without closing the connection");
  await lifecycle.close(); assert.equal(f.listeners.size, 0); unmount(); assert.equal(lifecycle, null);

  const prior = f.calls.length;
  props = { ...props, initialKeyRef: undefined };
  await render();
  (await render())("ListRow").onPress(); await render();
  assert.deepEqual(selections, [f.device.keyRef]);
  assert.equal(f.calls.length, prior, "must wait for the outer switch before dialing");
  unmount();
  props = { ...props, initialKeyRef: "missing-binding" };
  await render(); await render();
  assert.equal(f.calls.length, prior, "a missing pointer cannot select the first available binding");
});

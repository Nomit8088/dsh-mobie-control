import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const source = new URL("../src/native/index.ts", import.meta.url).href;
const stub = "tailnet-native-test:module";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === source && (specifier === "react-native" || specifier.endsWith("modules/dsh-mobile-native/index.ts"))) return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stub) return { format: "module", shortCircuit: true, source: `
      export const Platform={OS:"android",Version:32}, PermissionsAndroid={};
      export const getNativeModule=()=>globalThis.__tailnetNative;
      export const isNativeModuleLinked=()=>true;
    ` };
    return next(url, context);
  },
});
let createNativeTransport, createNativeUpdateBridge, createNativePlatformTransport, createNativeTailnet;
try { ({ createNativeTransport, createNativeUpdateBridge, createNativePlatformTransport, createNativeTailnet } = await import(source)); } finally { hooks.deregister(); }
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const response = { status: 200, text: '{"ok":true}', tls: { protocol: "TLSv1.3", cipher: "fake", peerSpkiB64: "pin" } };
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function native(patch = {}) {
  const calls = [], cancels = [];
  const value = { calls, cancels,
    request: async (...args) => { calls.push(args); return response; },
    cancelRequest: async id => { cancels.push(id); },
    ...patch,
  };
  globalThis.__tailnetNative = value;
  return value;
}

test("abort before dispatch does not call native request or cancellation", async () => {
  const fake = native(), controller = new AbortController(); controller.abort();
  await assert.rejects(createNativeTransport().request("https://100.64.0.8/mobile/v2/pair/claim", "pin", { signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(fake.calls, []); assert.deepEqual(fake.cancels, []);
});

test("in-flight cancellation rejects promptly and ignores late native success", async () => {
  const gate = deferred(), fake = native({ request: (...args) => { fake.calls.push(args); return gate.promise; } });
  const controller = new AbortController();
  const promise = createNativeTransport().request("https://100.64.0.8/mobile/v2/pair/claim", "pin", { signal: controller.signal });
  const requestId = fake.calls[0][5]; assert.equal(typeof requestId, "number");
  controller.abort();
  await assert.rejects(promise, { name: "AbortError" });
  assert.deepEqual(fake.cancels, [requestId]);
  gate.resolve(response); await tick(); assert.deepEqual(fake.cancels, [requestId]);
});

test("abort between native resolution and JS continuation still rejects", async () => {
  const gate = deferred(), fake = native({ request: (...args) => { fake.calls.push(args); return gate.promise; } });
  const controller = new AbortController();
  const pending = createNativeTransport().request("https://100.64.0.8/mobile/v2/pair/claim", "pin", { signal: controller.signal });
  gate.resolve(response);
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("settled request removes abort listener and manifest has a unique request id", async () => {
  const fake = native(), controller = new AbortController();
  const transport = createNativeTransport();
  assert.deepEqual((await transport.request("https://100.64.0.8/mobile/v2/pair/claim", "pin", { signal: controller.signal })).json, { ok: true });
  controller.abort(); assert.deepEqual(fake.cancels, []);
  await createNativeUpdateBridge().requestManifest("https://fake/manifest", "pin");
  assert.notEqual(fake.calls[0][5], fake.calls[1][5]);
  assert.equal(typeof fake.calls[1][5], "number");
});

test("socket closed during startup suppresses late open and text but reports one close", async () => {
  const gate = deferred(); let listener;
  native({ addListener: (_name, fn) => { listener = fn; return { remove() {} }; }, openSocket: () => gate.promise, closeSocket: async () => null });
  const seen = [], socket = createNativeTransport().openSocket("wss://100.64.0.8/mobile/v2", "pin", {
    onOpen: () => seen.push("open"), onText: () => seen.push("text"), onError: () => seen.push("error"), onClose: () => seen.push("close"),
  });
  socket.close();
  listener({ socketId: 1, event: "open" }); listener({ socketId: 1, event: "text", text: "late" });
  assert.deepEqual(seen, []);
  gate.reject(Error("cancelled startup")); await tick();
  listener({ socketId: 1, event: "close" });
  assert.deepEqual(seen, ["close"]);
});

test("tailnet adapter has no construction side effects and forwards only explicit operations", async () => {
  const calls = [], state = { state: "stopped", generation: 4 };
  native(Object.fromEntries(["Status", "Start", "Stop"].map(name => ["tailnet" + name, async () => { calls.push(name); return state; }])));
  const runtime = createNativeTailnet(); assert.deepEqual(calls, []);
  for (const method of ["status", "start", "stop"]) assert.equal(await runtime[method](), state);
  assert.deepEqual(calls, ["Status", "Start", "Stop"]);
  assert.equal(typeof runtime.startWithAuthKey, "function");
  assert.equal(runtime.login, undefined);
  assert.equal(runtime.logout, undefined);
});


test("explicit platform enrollment forwards the supplied identity and subsequent start uses no key", async () => {
  const snapshot = { state: "running", generation: 2, tailscaleDeviceId: "node-id", hostname: "cetus-phone-01abcdef" };
  const calls = [];
  native({
    tailnetStartWithAuthKey: async (...args) => { calls.push(args); return snapshot; },
    tailnetStart: async (...args) => { calls.push(args); return snapshot; },
    tailnetStatus: async () => snapshot,
  });
  const runtime = createNativeTailnet();
  assert.deepEqual(await runtime.startWithAuthKey("tskey-auth-fixture", snapshot.hostname), snapshot);
  await runtime.start();
  assert.deepEqual(await runtime.status(), snapshot);
  assert.deepEqual(calls, [["tskey-auth-fixture", snapshot.hostname], []]);
});

test("native platform requests retain the original native network failure code", async () => {
  for (const code of ["ERR_TAILNET_PAUSED", "ERR_TAILNET_NOT_READY"]) {
    native({ platformTransportConfigure: async () => {}, platformTransportSetGeneration: async value => value,
      platformRequest: async () => { throw Object.assign(new Error("internal route details"), { code }); } });
    const transport = await createNativePlatformTransport({ origin: "https://gateway.test.example.com", bootId: "boot-1" });
    await assert.rejects(transport.request({ method: "GET", path: "/api/v1/trust/keys", generation: transport.currentGeneration() }),
      { code: "network", nativeCode: code });
  }
});

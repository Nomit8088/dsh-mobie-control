import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
const source = new URL("../src/transport/node.ts", import.meta.url).href;
const tlsStub = "node-cancellation-test:tls", httpsStub = "node-cancellation-test:https", cryptoStub = "node-cancellation-test:crypto";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === source) {
      const url = specifier === "node:tls" ? tlsStub : specifier === "node:https" ? httpsStub : specifier === "node:crypto" ? cryptoStub : null;
      if (url) return { url, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === tlsStub) return { format: "module", shortCircuit: true, source: "export const connect=()=>globalThis.__nodeCancelTest.connect();" };
    if (url === httpsStub) return { format: "module", shortCircuit: true, source: "export const request=(options,callback)=>globalThis.__nodeCancelTest.request(options,callback);" };
    if (url === cryptoStub) return { format: "module", shortCircuit: true, source: 'export {createHash,randomBytes} from "node:crypto"; export class X509Certificate{publicKey={export:()=>Buffer.from("test-public-key")};}' };
    return next(url, context);
  },
});
let createNodeTransport;
try { ({ createNodeTransport } = await import(source)); } finally { hooks.deregister(); }
const pin = createHash("sha256").update("test-public-key").digest("base64url");
function fixture() {
  const sockets = [], requests = [];
  globalThis.__nodeCancelTest = {
    connect() { const socket = new EventEmitter(); Object.assign(socket, { destroyed: false,
      destroy() { socket.destroyed = true; }, getPeerCertificate: () => ({ raw: Buffer.from("fake-cert") }),
      getProtocol: () => "TLSv1.3", getCipher: () => ({ name: "fake" }),
    }); sockets.push(socket); return socket; },
    request(options, callback) { const request = new EventEmitter(); Object.assign(request, {
      setTimeout() {}, write() {}, end() {}, destroy() {}, response: () => { const response = new EventEmitter(); response.statusCode = 200; callback(response); return response; },
    }); requests.push(request); return request; },
  };
  return { sockets, requests, transport: createNodeTransport() };
}
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test("Node pre-dispatch abort starts no TLS or HTTP work", async () => {
  const f = fixture(), controller = new AbortController(); controller.abort();
  await assert.rejects(f.transport.request("https://fake", pin, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(f.sockets.length, 0); assert.equal(f.requests.length, 0);
});

test("Node abort while TLS is starting retires socket before HTTP dispatch", async () => {
  const f = fixture(), controller = new AbortController();
  const pending = f.transport.request("https://fake", pin, { signal: controller.signal });
  controller.abort(); await assert.rejects(pending, { name: "AbortError" });
  assert.equal(f.sockets[0].destroyed, true); assert.equal(f.requests.length, 0);
});

test("Node in-flight abort cannot become success when response finishes late", async () => {
  const f = fixture(), controller = new AbortController();
  const pending = f.transport.request("https://fake", pin, { signal: controller.signal });
  f.sockets[0].emit("secureConnect"); await tick();
  const response = f.requests[0].response(); response.emit("data", Buffer.from('{"ok":true}'));
  controller.abort(); await assert.rejects(pending, { name: "AbortError" });
  response.emit("end"); await tick(); assert.equal(f.sockets[0].destroyed, true);
});

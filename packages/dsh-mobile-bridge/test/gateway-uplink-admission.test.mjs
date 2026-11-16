import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Exercise the real uplink message handler without opening a network socket.
// A separate module URL keeps this socket stub local when test isolation is off.
const clientUrl = new URL("../src/gateway-uplink.ts?admission-test", import.meta.url).href;
const socketUrl = "gateway-admission-test:socket";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "ws" && context.parentURL === clientUrl) return { url: socketUrl, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === socketUrl) return { format: "module", shortCircuit: true, source: `
      import { EventEmitter } from "node:events";
      export class WebSocket extends EventEmitter {
        readyState = 1;
        sent = [];
        send(text) { this.sent.push(JSON.parse(text)); }
        close(code, reason) { this.readyState = 3; this.emit("close", code, Buffer.from(reason)); }
      }
    ` };
    return next(url, context);
  },
});
let GatewayUplinkClient;
try { ({ GatewayUplinkClient } = await import(clientUrl)); } finally { hooks.deregister(); }

function fixture(t, registerVirtualConnection) {
  const client = new GatewayUplinkClient({
    gatewayUrl: "wss://gateway.test:8443", gatewayPin: "test", workerCredential: "test",
    transport: { hostId: "host", registerVirtualConnection }, getSyncBindings: () => [],
  });
  t.after(() => client.close());
  client.start();
  assert.ok(client.ws, "fake socket must attach before opening links");
  const receive = (frame) => client.ws.emit("message", Buffer.from(JSON.stringify(frame)));
  receive({ t: "auth/sync", op: "req" });
  const open = (linkId) => receive({ t: "link/open", linkId, bindingId: "binding", deviceId: "device", role: "operator" });
  return { client, open };
}

test("relay admission rejection clears the link and permits retrying the same link id", (t) => {
  const sockets = [];
  const { client, open } = fixture(t, (socket) => {
    sockets.push(socket);
    socket.close(4011, "too many pending connections");
    return undefined;
  });
  open("link");
  open("link");
  assert.equal(sockets.length, 2, "rejected links must not retain an admission entry");
  assert.equal(client.status().activeLinks, 0);
  assert.equal(client.virtualSockets.size, 0);
  assert.equal(client.virtualConnections.size, 0);
  assert.deepEqual(client.ws.sent.filter((frame) => frame.t === "link/close").map((frame) => frame.code), [4011, 4011]);
});

test("replayed relay link/open preserves the existing socket and connection", (t) => {
  const sockets = [];
  const connection = {};
  const { client, open } = fixture(t, (socket) => { sockets.push(socket); return connection; });
  open("link");
  open("link");
  assert.equal(sockets.length, 1, "duplicate opens must not orphan the first socket");
  assert.equal(client.status().activeLinks, 1);
  assert.equal(client.virtualSockets.get("link"), sockets[0]);
  assert.equal(client.virtualConnections.get("link"), connection);
  assert.equal(client.ws.sent.some((frame) => frame.t === "link/close"), false);
});

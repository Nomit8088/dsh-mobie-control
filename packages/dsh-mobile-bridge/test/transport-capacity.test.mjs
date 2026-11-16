import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { MobileTransport } from "../src/transport.ts";
import {
  CAP_E2EE_V1, CLOSE_CODES, MAX_CONNECTIONS_PER_HOST, authProofContext,
  b64urlEncode, createE2eeEphemeral, deriveDeviceId, e2eeHelloTranscript,
  generateEd25519Identity, signText,
} from "@dsh-mobile/protocol";

class Socket extends EventEmitter {
  readyState = 1;
  frames = [];
  closes = [];
  send(text, callback) {
    const frame = JSON.parse(text);
    this.frames.push(frame);
    this.emit("sent", frame);
    callback?.();
  }
  // Deliberately defer the network close event: local retirement must suffice.
  close(code, reason) { this.readyState = 3; this.closes.push({ code, reason }); }
  next(type) {
    const existing = this.frames.find((frame) => frame.t === type);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const listener = (frame) => {
        if (frame.t !== type) return;
        this.off("sent", listener);
        resolve(frame);
      };
      this.on("sent", listener);
    });
  }
}

async function fixture(t, caps = []) {
  const host = await generateEd25519Identity();
  const phone = await generateEd25519Identity();
  const deviceId = await deriveDeviceId(phone.publicKey);
  const now = Date.now();
  const data = {
    devices: { [deviceId]: { deviceId, publicKey: b64urlEncode(phone.publicKey), createdAt: now } },
    bindings: Object.fromEntries(Array.from({ length: MAX_CONNECTIONS_PER_HOST + 1 }, (_, index) => {
      const bindingId = `b${index}`;
      return [bindingId, { bindingId, deviceId, hostId: "host", role: "operator", authEpoch: 1,
        certificateExpiresAt: now + 60000, authMode: "lan-local", createdAt: now }];
    })),
  };
  const ready = [];
  const transport = new MobileTransport({
    store: { current: data }, hostIdentity: host, hostId: "host", hostName: "test", platform: "win32",
    dshVersion: "test", bridgeVersion: "test", tls: {}, caps, hostBootId: "boot",
    bindHost: "127.0.0.1", port: 0, adminHost: "127.0.0.1", adminPort: 0,
    pairingHandler: async () => {},
  }, { onReady(connection) { ready.push(connection); }, onRequest() {}, onClose() {} }, () => {});
  t.after(() => transport.stop());
  const open = (kind = "lan") => {
    const socket = new Socket();
    return { socket, connection: transport.registerVirtualConnection(socket, "test", kind) };
  };
  const helloFor = async ({ socket }, bindingId) => {
    const challenge = await socket.next("challenge");
    return { t: "hello", v: "mobile/v1", nonce: challenge.nonce, hostId: "host", deviceId,
      bindingId, authEpoch: 1, caps, proof: { alg: "Ed25519", sig: await signText(phone.privateKey,
        authProofContext(challenge.nonce, "host", deviceId, bindingId, 1)) } };
  };
  const receive = (peer, frame) => peer.connection.handleMessage(Buffer.from(JSON.stringify(frame)), false);
  const authenticate = async (peer, bindingId) => receive(peer, await helloFor(peer, bindingId));
  const fill = async () => {
    const peers = [];
    for (let index = 0; index < MAX_CONNECTIONS_PER_HOST; index++) {
      const peer = open(index % 2 ? "relay" : "lan");
      await authenticate(peer, `b${index}`);
      peers.push(peer);
    }
    return peers;
  };
  return { transport, data, phone, ready, open, helloFor, receive, authenticate, fill };
}

test("direct and relay handshakes share a bounded pool and release before socket close", { timeout: 5000 }, async (t) => {
  const h = await fixture(t);
  const pending = Array.from({ length: MAX_CONNECTIONS_PER_HOST }, (_, index) => h.open(index % 2 ? "relay" : "lan"));
  for (const kind of ["lan", "relay"]) {
    const rejected = h.open(kind);
    assert.equal(rejected.connection, undefined);
    assert.equal(rejected.socket.closes[0].code, CLOSE_CODES.rateLimited);
    assert.deepEqual(rejected.socket.frames, []);
  }
  pending[0].connection.close(1000, "cancelled");
  const replacement = h.open("relay");
  assert.ok(replacement.connection);
  await replacement.socket.next("challenge");
  pending[0].socket.emit("close", 1000, "late close");
  assert.equal(h.open().connection, undefined);
});

test("a full host accepts a proven replacement and preserves every other binding", { timeout: 5000 }, async (t) => {
  const h = await fixture(t);
  const old = await h.fill();
  const replacement = h.open("relay");
  assert.ok(replacement.connection);
  await h.authenticate(replacement, "b0");
  assert.equal(old[0].connection.state, "closed");
  assert.equal(old[0].socket.closes[0].code, CLOSE_CODES.superseded);
  assert.ok(old.slice(1).every((peer) => peer.connection.state === "ready"));
  assert.equal(replacement.connection.state, "ready");
  assert.equal(h.transport.readyConnections().length, MAX_CONNECTIONS_PER_HOST);

  const extra = h.open();
  await h.authenticate(extra, `b${MAX_CONNECTIONS_PER_HOST}`);
  assert.equal(extra.connection.state, "closed");
  assert.equal(extra.socket.closes[0].code, CLOSE_CODES.rateLimited);
  assert.equal(extra.socket.frames.some((frame) => frame.t === "hello_ok"), false);
  assert.equal(h.ready.length, MAX_CONNECTIONS_PER_HOST + 1);
  assert.equal(h.transport.readyConnections().length, MAX_CONNECTIONS_PER_HOST);
});

test("claiming an existing binding with a bad proof cannot evict it", { timeout: 5000 }, async (t) => {
  const h = await fixture(t);
  const old = await h.fill();
  const attacker = h.open();
  const hello = await h.helloFor(attacker, "b0");
  hello.proof.sig = b64urlEncode(new Uint8Array(64));
  await h.receive(attacker, hello);
  assert.equal(attacker.connection.state, "closed");
  assert.equal(old[0].connection.state, "ready");
  assert.equal(h.transport.readyConnections().length, MAX_CONNECTIONS_PER_HOST);
});

test("duplicate hello during verification cannot publish ready twice", { timeout: 5000 }, async (t) => {
  const h = await fixture(t);
  const peer = h.open();
  const hello = await h.helloFor(peer, "b0");
  await Promise.all([h.receive(peer, hello), h.receive(peer, hello)]);
  assert.equal(peer.connection.state, "closed");
  assert.equal(h.ready.length, 0);
  assert.equal(peer.socket.frames.filter((frame) => frame.t === "hello_ok").length, 0);
});

test("close or revocation during signature verification prevents admission", { timeout: 5000 }, async (t) => {
  const h = await fixture(t);
  for (const revoke of [false, true]) {
    const peer = h.open();
    const hello = await h.helloFor(peer, "b0");
    const authentication = h.receive(peer, hello);
    if (revoke) h.data.bindings.b0.revokedAt = Date.now();
    else peer.connection.close(1000, "network lost");
    await authentication;
    assert.equal(peer.connection.state, "closed");
    assert.equal(peer.socket.frames.some((frame) => frame.t === "hello_ok"), false);
  }
  assert.deepEqual(h.ready, []);
  assert.deepEqual(h.transport.readyConnections(), []);
});

test("stop during challenge signing leaves no late challenge or timer", { timeout: 5000 }, async (t) => {
  const h = await fixture(t);
  const peer = h.open();
  await h.transport.stop();
  await new Promise(setImmediate);
  assert.equal(peer.connection.state, "closed");
  assert.deepEqual(peer.socket.frames.filter((frame) => frame.t === "challenge"), []);
  assert.equal(peer.connection.challengeTimer, undefined);
});

test("closed, revoked or duplicate E2EE handshakes cannot publish late ready", { timeout: 5000 }, async (t) => {
  for (const terminal of ["close", "revoke", "duplicate"]) {
    const h = await fixture(t, [CAP_E2EE_V1]);
    const peer = h.open("relay");
    await h.authenticate(peer, "b0");
    assert.equal(h.ready.length, 0);
    const hello = await peer.socket.next("hello_ok");
    const context = { hostId: "host", deviceId: h.data.bindings.b0.deviceId, bindingId: "b0", authEpoch: 1,
      generation: hello.generation, hostBootId: "boot" };
    const ephemeral = createE2eeEphemeral();
    const frame = { t: "e2ee/hello", v: 1, ek: ephemeral.publicKey,
      sig: await signText(h.phone.privateKey, e2eeHelloTranscript(context, ephemeral.publicKey)) };
    const accepting = h.receive(peer, frame);
    if (terminal === "close") peer.connection.close(1000, "network lost");
    else if (terminal === "revoke") h.data.bindings.b0.revokedAt = Date.now();
    else await h.receive(peer, frame);
    await accepting;
    assert.equal(peer.connection.state, "closed", terminal);
    assert.equal(peer.socket.frames.some((item) => item.t === "e2ee/accept"), false, terminal);
    assert.equal(h.ready.length, 0, terminal);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { MobileConnection, MobileTransport } from "../src/transport.ts";
import { SessionService } from "../src/sessions.ts";
import {
  CAP_E2EE_V1, E2eeSession, authProofContext, b64urlEncode,
  createE2eeEphemeral, deriveDeviceId, e2eeAcceptTranscript,
  e2eeHelloTranscript, generateEd25519Identity, signText,
} from "@dsh-mobile/protocol";

const MIB = 1024 * 1024;

async function connect(t, onRequest, maxFrameBytes = MIB, encrypted = true) {
  const host = await generateEd25519Identity();
  const phone = await generateEd25519Identity();
  const deviceId = await deriveDeviceId(phone.publicKey);
  const now = Date.now();
  const frames = [], closes = [], listeners = new Map(), waiters = new Map();
  const next = (type) => new Promise((resolve) => waiters.set(type, resolve));
  const socket = {
    readyState: 1,
    on(name, handler) { listeners.set(name, handler); return this; },
    send(text, callback) {
      const frame = JSON.parse(text);
      frames.push(frame);
      waiters.get(frame.t)?.(frame);
      waiters.delete(frame.t);
      callback?.();
    },
    close(code, reason) { closes.push({ code, reason }); this.readyState = 3; },
  };
  const caps = encrypted ? [CAP_E2EE_V1] : [];
  const ready = Promise.withResolvers();
  const transport = new MobileTransport({
    store: { current: {
      devices: { [deviceId]: { deviceId, publicKey: b64urlEncode(phone.publicKey), createdAt: now } },
      bindings: { b: { bindingId: "b", deviceId, hostId: "host", role: "operator", authEpoch: 1,
        certificateExpiresAt: now + 60000, authMode: "lan-local", createdAt: now } },
    } },
    hostIdentity: host, hostId: "host", hostName: "test", platform: "win32",
    dshVersion: "test", bridgeVersion: "test", tls: {}, caps, hostBootId: "boot",
    bindHost: "127.0.0.1", port: 0, adminHost: "127.0.0.1", adminPort: 0,
    maxFrameBytes, pairingHandler: async () => {},
  }, { onReady: ready.resolve, onRequest, onClose() {} }, () => {});
  const challenged = next("challenge");
  const connection = new MobileConnection(transport, socket, "127.0.0.1", () => now);
  t.after(() => connection.close(1000, "test"));
  const challenge = await challenged;
  const receive = (text) => listeners.get("message")(Buffer.from(text), false);
  const helloOk = next("hello_ok");
  receive(JSON.stringify({
    t: "hello", v: "mobile/v1", hostId: "host", deviceId, bindingId: "b", authEpoch: 1,
    nonce: challenge.nonce, caps,
    proof: { alg: "Ed25519", sig: await signText(phone.privateKey,
      authProofContext(challenge.nonce, "host", deviceId, "b", 1)) },
  }));
  const hello = await helloOk;
  let client;
  if (encrypted) {
    const context = { hostId: "host", deviceId, bindingId: "b", authEpoch: 1,
      generation: hello.generation, hostBootId: hello.hostBootId };
    const ephemeral = createE2eeEphemeral();
    const accepted = next("e2ee/accept");
    receive(JSON.stringify({ t: "e2ee/hello", v: 1, ek: ephemeral.publicKey,
      sig: await signText(phone.privateKey, e2eeHelloTranscript(context, ephemeral.publicKey)) }));
    const accept = await accepted;
    client = E2eeSession.open({ role: "client", secretKey: ephemeral.secretKey,
      remotePublicKey: accept.ek,
      acceptTranscript: e2eeAcceptTranscript(context, ephemeral.publicKey, accept.ek) });
  }
  await ready.promise;
  return { connection, client, frames, closes, next, receive };
}

for (const maxFrameBytes of [MIB, 64 * 1024]) {
  test(`encrypted history fits the ${maxFrameBytes}-byte wire ceiling and stays connected`, { timeout: 5000 }, async (t) => {
    const records = Array.from({ length: 100 }, (_, index) => ({ type: "event", event: {
      type: "assistant/message", seq: index + 1, time: 1, data: { text: "历史🙂".repeat(1100) },
    } }));
    const service = new SessionService({ page: async () => ({ records, hasMore: false }) }, { maxFrameBytes });
    t.after(() => service.dispose());
    const h = await connect(t, async (_connection, request) => ({ t: "res", id: request.id, ok: true,
      value: await service.page(request.args) }), maxFrameBytes);
    const response = h.next("seal");
    h.receive(h.client.seal(JSON.stringify({ t: "req", id: "c_history", method: "session/history",
      args: { sessionId: "s1", throughSeq: 100, beforeSeq: 101 } })));
    const wire = await response;
    const page = JSON.parse(h.client.open(wire));
    assert.equal(page.ok, true);
    assert.ok(page.value.records.length > 0);
    assert.ok(page.value.records.length < records.length);
    assert.equal(page.value.records.at(-1).event.seq, 100);
    assert.equal(page.value.hasMore, true);
    assert.ok(Buffer.byteLength(JSON.stringify(wire)) <= maxFrameBytes);
    assert.equal(h.connection.state, "ready");
    assert.deepEqual(h.closes, []);
  });
}

test("oversized encrypted response reports frame-too-large without skipping a seal counter", { timeout: 5000 }, async (t) => {
  const h = await connect(t, () => {});
  assert.equal(h.connection.send({ t: "res", id: "large", ok: true, value: "x".repeat(800000) }), false);
  const seals = h.frames.filter((frame) => frame.t === "seal");
  assert.equal(seals.length, 1);
  const error = JSON.parse(h.client.open(seals[0]));
  assert.equal(error.error.code, "transport/frame-too-large");
  assert.equal(seals[0].n, 0);
  assert.deepEqual(h.closes, [{ code: 4007, reason: "transport/frame-too-large" }]);
});

test("a peer without E2EE still receives a plaintext response under its wire limit", { timeout: 5000 }, async (t) => {
  const h = await connect(t, () => {}, MIB, false);
  const response = { t: "res", id: "plain", ok: true, value: "x".repeat(800000) };
  assert.equal(h.connection.send(response), true);
  assert.deepEqual(h.frames.at(-1), response);
  assert.equal(h.connection.state, "ready");
});

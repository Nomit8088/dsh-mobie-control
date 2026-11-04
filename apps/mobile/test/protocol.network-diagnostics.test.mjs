import test from "node:test";
import assert from "node:assert/strict";
import { createConnection } from "../src/protocol/connection.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { FakeTransport, createFakeBridge, sleep } from "./protocol.fake-peer.mjs";

async function setup(t, callback) {
  const transport = new FakeTransport(), crypto = createNodeCrypto();
  const device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, { expectedDevice: device, respondToPing: false,
    limits: { pingIntervalMs: 10, pongTimeoutMs: 2000 } });
  const binding = await bridge.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  let clock = Date.now();
  const samples = [];
  const connection = createConnection({ transport, crypto, binding, platform: "test", appVersion: "0.0.1",
    now: () => clock, callbacks: { onRoundTrip(value) { samples.push(value); callback?.(); } } });
  t.after(() => connection.close());
  await connection.connect();
  for (let i = 0; i < 200 && bridge.pings.length === 0; i++) await sleep(5);
  assert.ok(bridge.pings.length > 0, "received heartbeat");
  return { bridge, transport, connection, samples, setClock(value) { clock = value; }, ping: bridge.pings[0] };
}

for (const elapsed of [0, 37, 86_400_000]) test(`heartbeat diagnostic measures matching pong using local elapsed ${elapsed}`, async t => {
  const h = await setup(t);
  h.setClock(h.ping.at + elapsed);
  h.bridge.sendPong(h.ping.at);
  await sleep(5);
  assert.deepEqual(h.samples, [elapsed]);
  h.bridge.sendPong(h.ping.at); // Duplicate, before a new ping: no sample.
  await sleep(1);
  assert.deepEqual(h.samples, [elapsed]);
});

for (const elapsed of [-1, Infinity, 86_400_001]) test(`heartbeat diagnostic drops invalid local interval ${elapsed}`, async t => {
  const h = await setup(t);
  h.setClock(h.ping.at + elapsed);
  h.bridge.sendPong(h.ping.at);
  await sleep(5);
  assert.deepEqual(h.samples, []);
  assert.equal(h.connection.isReady, true);
});

test("unmatched and disconnected pongs never report RTT", async t => {
  const h = await setup(t);
  h.setClock(h.ping.at + 20);
  h.bridge.sendPong(h.ping.at - 1);
  await sleep(5);
  assert.deepEqual(h.samples, []);
  await h.connection.close();
  h.bridge.sendPong(h.ping.at);
  await sleep(5);
  assert.deepEqual(h.samples, []);
});

test("a diagnostic listener failure does not fail the ready connection", async t => {
  const h = await setup(t, () => { throw Error("listener failure"); });
  h.setClock(h.ping.at + 25);
  h.bridge.sendPong(h.ping.at);
  await sleep(5);
  assert.deepEqual(h.samples, [25]);
  assert.equal(h.connection.isReady, true);
});

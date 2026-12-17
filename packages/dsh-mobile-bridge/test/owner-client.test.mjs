import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { OwnerEventClient } from "../src/owner-client.ts";

import { ownerEntry } from "../src/bridge.ts";

test("rc.3 owner uses the scoped web entry only, rejects ambiguous or foreign providers", () => {
  const server = {}, origin = "http://127.0.0.1:1234";
  const entry = { label: "dsh web", open: true, url: origin + "/?token=fixture" };
  const resolve = (...values) => ownerEntry({emit(subject, event, base, entries) {
    assert.equal(subject, server); assert.equal(event, "webserver/entry-url"); assert.equal(base, origin);
    entries.push(...values);
  }}, server, origin);
  assert.equal(resolve(entry), entry.url);
  assert.throws(() => resolve(entry, entry));
  assert.throws(() => resolve({...entry, url: "http://example.invalid/"}));
  assert.throws(() => resolve());
});

async function host(t, { holdConnect = false } = {}) {
  const received = [];
  let connectResponse;
  let connectSeen;
  const connecting = new Promise((resolve) => { connectSeen = resolve; });
  const server = createServer(async (req, res) => {
    if (req.url.startsWith("/connect?")) {
      connectResponse = res;
      connectSeen();
      if (holdConnect) return;
      res.writeHead(302, { "set-cookie": "dsh=owner; HttpOnly" });
      res.end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    received.push(request);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "client-response", rpcId: request.rpcId, result: { ok: true } }));
  });
  const wss = new WebSocketServer({ server });
  let upgrades = 0;
  wss.on("connection", (socket) => {
    upgrades += 1;
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data));
      socket.send(JSON.stringify({ type: "item", streamId: frame.streamId, value: { type: "ready", clientId: "client-" + upgrades } }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  let ready;
  const readyPromise = new Promise((resolve) => { ready = resolve; });
  const client = new OwnerEventClient({ getOrigin: () => origin, authenticatedUrl: () => origin + "?token=fixture", log() {} }, {
    onReady: ready, onWaterfall() {}, onCancel() {},
  });
  t.after(async () => {
    await client.stop();
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { client, connecting, ready: readyPromise, received, upgrades: () => upgrades, finishConnect: () => {
    connectResponse.writeHead(302, { "set-cookie": "dsh=owner; HttpOnly" });
    connectResponse.end();
  } };
}

test("owner submits the first answer on its active client stream and rejects after stop", async (t) => {
  const harness = await host(t);
  await harness.client.start();
  await harness.ready;
  assert.deepEqual(await harness.client.respond("evt-first", { kind: "result", value: "allowed-once" }), { ok: true });
  assert.equal(harness.received.length, 1);
  assert.deepEqual(harness.received[0].payload.args, { clientId: "client-1", eventId: "evt-first", outcome: { kind: "result", value: "allowed-once" } });
  await harness.client.stop();
  await assert.rejects(harness.client.respond("evt-second", { kind: "next" }), (error) => error.code === "interaction/unavailable");
  assert.equal(harness.received.length, 1);
});

test("stopping while exchanging the cookie cannot create a late owner socket", async (t) => {
  const harness = await host(t, { holdConnect: true });
  const started = harness.client.start();
  // Register the rejection before stop aborts fetch.
  const outcome = started.then(() => "started", () => "cancelled");
  await harness.connecting;
  await harness.client.stop();
  harness.finishConnect();
  await outcome;
  assert.equal(harness.upgrades(), 0);
  assert.equal(harness.client.ready, false);
  assert.equal(harness.client.diagnostics().reconnectCount, 0);
});

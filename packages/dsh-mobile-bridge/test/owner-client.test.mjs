import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { OwnerEventClient } from "../src/owner-client.ts";

import { ownerEntry } from "../src/bridge.ts";

test("RC1 owner uses the scoped web entry only, rejects ambiguous or foreign providers", () => {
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

async function host(t, { holdConnect = false, reply } = {}) {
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
    const response = await reply?.(request);
    res.writeHead(response?.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "server-response", rpcId: request.rpcId, result: { ok: true }, ...response?.body }));
  });
  const wss = new WebSocketServer({ server });
  let upgrades = 0;
  wss.on("connection", (socket) => {
    upgrades += 1;
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data));
      socket.send(JSON.stringify({ type: "item", streamId: frame.streamId, value: { type: "ready", clientId: "client-" + upgrades, host: { home: "/fixture" } } }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  let ready;
  const readyPromise = new Promise((resolve) => { ready = resolve; });
  const disconnected = Promise.withResolvers();
  const reconnected = Promise.withResolvers();
  const client = new OwnerEventClient({ getOrigin: () => origin, authenticatedUrl: () => origin + "?token=fixture", log() {} }, {
    onReady(info) { if (info.generation === 1) ready(info); else reconnected.resolve(info); },
    onWaterfall() {}, onCancel() {}, onDisconnect: disconnected.resolve,
  });
  t.after(async () => {
    await client.stop();
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { client, connecting, ready: readyPromise, received, upgrades: () => upgrades,
    disconnected: disconnected.promise, reconnected: reconnected.promise,
    end: () => [...wss.clients][0].send(JSON.stringify({ type: "end", streamId: "events" })), finishConnect: () => {
    connectResponse.writeHead(302, { "set-cookie": "dsh=owner; HttpOnly" });
    connectResponse.end();
  } };
}

test("owner only acknowledges a matching RC1 response on a successful HTTP request", async (t) => {
  const invalid = [{ status: 503 }, { body: { type: "client-response" } }, { body: { rpcId: "other" } }, { body: { result: {} } }];
  const h = await host(t, { reply: () => invalid.shift() });
  await h.client.start();
  await h.ready;
  while (invalid.length) await assert.rejects(h.client.respond("evt", { kind: "next" }), { code: "internal/upstream-error" });
  assert.equal(h.received.length, 4);
});

test("a logical stream end immediately retires the owner generation, including outstanding replies", { timeout: 3000 }, async (t) => {
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  const h = await host(t, { reply: () => { arrived.resolve(); return release.promise; } });
  await h.client.start();
  await h.ready;
  const result = assert.rejects(h.client.respond("evt", { kind: "next" }), { code: "interaction/unavailable" });
  await arrived.promise;
  h.end();
  try {
    await h.disconnected;
    assert.equal(h.client.ready, false);
    await assert.rejects(h.client.respond("stale", { kind: "next" }), { code: "interaction/unavailable" });
  } finally { release.resolve(); }
  await result;
  assert.equal((await h.reconnected).clientId, "client-2");
  assert.equal(h.client.ready, true);
  assert.equal(h.received.length, 1);
  await h.client.respond("new", { kind: "next" });
  assert.deepEqual(h.received.map(({ payload }) => [payload.args.clientId, payload.args.eventId]), [["client-1", "evt"], ["client-2", "new"]]);
});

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

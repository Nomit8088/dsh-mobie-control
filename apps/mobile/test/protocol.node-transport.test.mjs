/**
 * Node pinned transport tests against a real self-signed TLS listener:
 * SPKI pin success/mismatch for HTTPS claim + WSS, and post-close socket
 * cleanup (no uncaught ECONNRESET in long-running e2e processes).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, X509Certificate } from "node:crypto";
import { createServer } from "node:https";
import { generate } from "selfsigned";
import { WebSocketServer } from "ws";

import { createNodeTransport } from "../src/transport/node.ts";
import { TlsPinMismatchError } from "../src/contracts/transport.ts";

async function makeTlsServer() {
  const pems = await generate([{ name: "commonName", value: "localhost" }], {
    days: 365,
    keySize: 2048,
    algorithm: "sha256",
  });
  const server = createServer({ cert: pems.cert, key: pems.private }, (request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, path: request.url }));
  });
  const wss = new WebSocketServer({ server, path: "/mobile/v2" });
  wss.on("connection", (socket) => {
    socket.on("message", (data) => {
      // Echo one JSON frame; mirrors the bridge's text-frame behavior.
      socket.send(typeof data === "string" ? data : data.toString());
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const pin = spkiPin(pems.cert);
  return {
    server,
    wss,
    port,
    pin,
    baseUrl: "https://127.0.0.1:" + String(port),
    wsUrl: "wss://127.0.0.1:" + String(port) + "/mobile/v2",
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function spkiPin(certPem) {
  const certificate = new X509Certificate(certPem);
  return createHash("sha256").update(certificate.publicKey.export({ type: "spki", format: "der" })).digest("base64url");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("node transport: pinned HTTPS request returns the pinned TLS metadata", async (t) => {
  const tls = await makeTlsServer();
  t.after(() => tls.close());
  const transport = createNodeTransport();
  const response = await transport.request(tls.baseUrl + "/mobile/v2/pair/claim", tls.pin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hello: "world" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { ok: true, path: "/mobile/v2/pair/claim" });
  assert.equal(response.tls.peerSpkiB64, tls.pin);
  assert.match(response.tls.protocol, /TLS/);
});

test("node transport: pinned HTTPS request with a wrong SPKI pin rejects securely", async (t) => {
  const tls = await makeTlsServer();
  t.after(() => tls.close());
  const transport = createNodeTransport();
  await assert.rejects(
    transport.request(tls.baseUrl + "/", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
    (error) => {
      assert.ok(error instanceof TlsPinMismatchError, "expected TlsPinMismatchError, got " + String(error));
      assert.equal(error.expected, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
      return true;
    },
  );
});

test("node transport: pinned WSS handshake opens, exchanges text frames and closes cleanly", async (t) => {
  const tls = await makeTlsServer();
  t.after(() => tls.close());
  const transport = createNodeTransport();
  const received = [];
  let closeInfo = null;
  let errors = [];
  let opened = false;
  const socket = transport.openSocket(tls.wsUrl, tls.pin, {
    onOpen: () => {
      opened = true;
    },
    onText: (text) => received.push(text),
    onError: (message) => errors.push(message),
    onClose: (code, reason) => {
      closeInfo = { code, reason };
    },
  });
  const deadline = Date.now() + 5_000;
  while (!opened && Date.now() < deadline) {
    if (errors.length > 0) break;
    await sleep(10);
  }
  assert.equal(errors.length, 0, "no transport errors: " + errors.join(","));
  assert.equal(opened, true, "socket must open");
  socket.send(JSON.stringify({ t: "ping", at: 1 }));
  while (received.length === 0 && Date.now() < deadline) await sleep(10);
  assert.equal(received.length, 1);
  assert.deepEqual(JSON.parse(received[0]), { t: "ping", at: 1 });
  socket.close(1000, "done");
  while (closeInfo === null && Date.now() < deadline) await sleep(10);
  assert.equal(closeInfo.code, 1000);
  assert.equal(closeInfo.reason, "done");
  // Let the underlying TLS socket finish closing; a reset here must not become
  // an uncaughtException (regression guard for the e2e cleanup crash).
  const uncaught = [];
  const onUncaught = (error) => uncaught.push(error);
  process.on("uncaughtException", onUncaught);
  t.after(() => process.removeListener("uncaughtException", onUncaught));
  await sleep(150);
  process.removeListener("uncaughtException", onUncaught);
  assert.equal(uncaught.length, 0, "no uncaught exception during socket cleanup: " + uncaught.map(String).join(","));
});

test("node transport: pinned WSS with a wrong SPKI reports 4013 and never opens", async (t) => {
  const tls = await makeTlsServer();
  t.after(() => tls.close());
  const transport = createNodeTransport();
  const states = { opened: 0, errors: [], close: null };
  transport.openSocket(tls.wsUrl, "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", {
    onOpen: () => {
      states.opened += 1;
    },
    onText: () => undefined,
    onError: (message) => states.errors.push(message),
    onClose: (code, reason) => {
      states.close = { code, reason };
    },
  });
  const deadline = Date.now() + 5_000;
  while (states.close === null && Date.now() < deadline) await sleep(20);
  assert.equal(states.opened, 0, "pin mismatch must not open the socket");
  assert.ok(states.errors.length >= 1);
  assert.equal(states.close.code, 4013);
  assert.equal(states.close.reason, "tls-pin-mismatch");
});

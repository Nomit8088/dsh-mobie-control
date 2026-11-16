import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { Bridge } from "../../packages/dsh-mobile-bridge/src/bridge.ts";
import { apply, inject } from "../../packages/dsh-mobile-bridge/src/index.ts";
import { resolveTailnetHost } from "./lib/tailnet.mjs";

// Uses the exact Cordis shipped with the installed DSH. No DSH GUI is started,
// no model is called, and no existing 3080 process or user profile is modified.
const installedDshBin = process.env.DSH_BIN ?? path.join(process.env.APPDATA ?? "", "npm/node_modules/@deepseek-ai/dsh/lib/bin.js");
const requireDsh = createRequire(installedDshBin);
const { Context } = await import(pathToFileURL(requireDsh.resolve("@deepseek-ai/cordis")).href);

async function waitFor(predicate, label) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("timed out: " + label);
    await delay(10);
  }
}

test("installed DSH Cordis reload awaits bridge teardown; first answer after reload reaches owner", { skip: !process.env.CETUS_TAILNET_HOST && 'requires explicit CETUS_TAILNET_HOST and network integration permission' }, async (t) => {
  const tailnetHost = resolveTailnetHost(process.env.CETUS_TAILNET_HOST);
  const received = [];
  const sockets = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith("/connect?")) {
      res.writeHead(302, { "set-cookie": "dsh=fixture-owner" });
      res.end();
      return;
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    const rpc = JSON.parse(text);
    received.push(rpc.payload.args);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "client-response", rpcId: rpc.rpcId, result: { ok: true } }));
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (socket) => {
    sockets.push(socket);
    socket.on("message", (data) => {
      const opened = JSON.parse(String(data));
      socket.send(JSON.stringify({ type: "item", streamId: opened.streamId, value: { type: "ready", clientId: "owner-" + sockets.length } }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const root = new Context();
  root.provide("sessionController", {});
  root.provide("userQuestions", { answer: () => true });
  root.provide("webServer", { getOrigin: () => origin });
  root.provide("connection", { authenticatedUrl: (base) => base + "?token=fixture" });
  const instances = [];
  const start = Bridge.prototype.start;
  t.mock.method(Bridge.prototype, "start", async function () {
    instances.push(this);
    return start.call(this);
  });
  await mkdir(".tmp", { recursive: true });
  const dataDir = await mkdtemp(path.resolve(".tmp/approval-lifecycle-"));
  const fiber = root.plugin({ name: "mobile-approval-lifecycle", inject, apply }, { host: tailnetHost, port: 0, adminHost: "127.0.0.1", adminPort: 0, dataDir });
  t.after(async () => {
    await fiber.dispose();
  });
  await fiber.await();
  assert.equal(fiber.state, 2);
  await waitFor(() => instances[0].owner.ready, "owner before reload");
  const first = instances[0];
  const oldPort = new URL(first.admin.url).port;
  await fiber.restart();
  assert.equal(instances.length, 2);
  assert.equal(first.stopped, true, "old activation must actually stop");
  assert.equal(first.owner.ready, false);
  assert.equal(first.pending.disposed, true);
  assert.equal(first.sessions.activeSubscriptionIds().length, 0);
  await waitFor(() => sockets[0].readyState === 3, "old owner socket closed");
  await assert.rejects(fetch("http://127.0.0.1:" + oldPort + "/admin/info"), "old admin listener must be released");
  const fresh = instances[1];
  await waitFor(() => fresh.owner.ready, "owner after reload");
  fresh.pending.onWaterfall({ type: "waterfall", event: "user-questions/request", eventId: "after-reload", agentId: "fixture-session", request: { questions: [{ id: "q", question: "continue?" }] } });
  const pendingId = fresh.pending.list().items[0].pendingId;
  const outcome = await fresh.pending.respond("fixture-device", "fixture-binding", pendingId, "question", { answers: [{ id: "q", selected: ["yes"] }] });
  assert.equal(outcome.duplicate, false);
  assert.equal(outcome.settleState, "submitted");
  assert.deepEqual(received, [{ clientId: "owner-2", eventId: "after-reload", outcome: { kind: "result", value: { answers: [{ id: "q", selected: ["yes"] }] } } }]);
  fresh.pending.onSessionEvent("fixture-session", { type: "tool/result", seq: 1, time: Date.now(), data: { message: { toolCallId: "fixture-call", content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q", selected: ["yes"] }] }) }] } } });
  assert.equal(fresh.pending.list().items.length, 0, "durable evidence settles the question");
  await fiber.dispose();
  assert.equal(fresh.stopped, true);
  assert.equal(fresh.owner.ready, false);
});

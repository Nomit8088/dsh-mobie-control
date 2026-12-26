import assert from "node:assert/strict";
import test from "node:test";
import { encodeBotFrame } from "@dsh-mobile/protocol";
import { BotNetworkError, connectBotSession } from "../src/transport/bot-connection.ts";
import { createTaskHarness, sampleTrustedTime } from "./support/bot-task-harness.mjs";

async function socket(t) {
  const h = await createTaskHarness(t);
  const { value } = await h.account.connectBot(h);
  const closed = [], probes = [], pings = [];
  const { nodeId, nodeKeyFingerprint, socketUrl } = value.binding;
  const generation = h.account.currentGeneration();
  let handlers;
  const probeTailnetPath = async () => "direct";
  const conn = await connectBotSession({ ...value, generation, isCurrent: () => true,
    tailnetRoute: { nodeId, nodeKeyFingerprint, socketUrl: "wss://100.64.1.2:8443/bot/v1", tlsSpkiSha256B64: Buffer.alloc(32, 1).toString("base64") },
    pinnedTransport: { openSocket(_, __, events) {
      handlers = events;
      const raw = h.publicTransport.openSocket(socketUrl, { generation }, events);
      return { ...raw, probeTailnetPath, send(text) {
        const frame = JSON.parse(text);
        if (frame.t === "ping") pings.push(frame);
        else raw.send(text);
      } };
    } },
    publicTransport: h.publicTransport, crypto: h.crypto, time: sampleTrustedTime, heartbeatIntervalMs: 15_000,
    onClosed: info => closed.push(info), onProbe: (outcome, durationMs) => probes.push({ outcome, durationMs }), onPush() {},
  });
  conn.setHeartbeatEnabled(false);
  t.after(() => conn.close());
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const tick = ms => t.mock.timers.tick(ms);
  const receive = frame => handlers.onText(encodeBotFrame(frame));
  return { conn, probeTailnetPath, tick, receive, closed, probes, pings };
}

test("idle resume and heartbeat coalesce, tolerate one loss and accept the server timestamp", async t => {
  const { conn, tick, receive, closed, pings, probes } = await socket(t);
  conn.setHeartbeatEnabled(true);
  conn.probeIfIdle();
  assert.equal(pings.length, 0);
  tick(5001);
  conn.probeIfIdle();
  conn.probeIfIdle(true);
  const pending = conn.ping();
  assert.equal(pings.length, 1);
  tick(5000);
  assert.equal(pings.length, 2);
  assert.deepEqual(closed, []);
  receive({ t: "pong", at: Date.now() + 123 });
  assert.equal(await pending, Date.now() + 123);
  assert.equal(probes[0].outcome, "pong");
  tick(14_999);
  assert.equal(pings.length, 2);
  tick(1);
  assert.equal(pings.length, 3);
  tick(10_000);
  assert.equal(pings.length, 4);
  assert.equal(conn.isOpen(), true);
  tick(10_000);
  assert.equal(closed.length, 1);
  assert.ok(closed[0].error instanceof BotNetworkError);
  assert.equal(closed[0].error.kind, "timeout");
  tick(120_000);
  assert.equal(pings.length, 4);
});

test("only a matching RPC proves liveness, pausing cancels the outstanding probe and resets misses", async t => {
  const { conn, tick, receive, closed, pings, probes } = await socket(t);
  conn.setHeartbeatEnabled(true);
  conn.probeIfIdle(true);
  receive({ t: "res", id: "r_999", ok: true, value: {} });
  tick(5000);
  assert.equal(pings.length, 2);
  await conn.rpc("bot/schedule/list", {});
  assert.equal(probes[0].outcome, "rpc");
  conn.probeIfIdle(true);
  tick(5000);
  conn.setHeartbeatEnabled(false);
  assert.equal(probes[1].outcome, "cancelled");
  tick(60_000);
  assert.equal(pings.length, 4);
  conn.setHeartbeatEnabled(true);
  conn.probeIfIdle();
  tick(5000);
  assert.equal(conn.isOpen(), true);
  tick(5000);
  assert.equal(probes[2].outcome, "timeout");
  assert.equal(closed.length, 1);
});

test("a path probe disappears on lease expiry and an expired session never starts a new heartbeat", async t => {
  const { conn, tick, closed, probeTailnetPath, pings } = await socket(t);
  assert.equal(conn.probeTailnetPath, probeTailnetPath);
  tick(301_000);
  assert.equal(conn.probeTailnetPath, undefined);
  conn.setHeartbeatEnabled(true);
  conn.probeIfIdle();
  assert.equal(closed[0].error.code, "auth/expired");
  assert.ok(!(closed[0].error instanceof BotNetworkError));
  assert.deepEqual(pings, []);
});

test("runtime idle timeout is recoverable and a connector permission change is final", async t => {
  const first = await socket(t);
  first.receive({ t: "error", error: { code: "transport/idle-timeout", message: "idle timeout", retryable: false } });
  assert.equal(first.closed[0].error.kind, "timeout");
  t.mock.timers.reset();
  const second = await socket(t);
  second.receive({ t: "bye", code: 1012, reason: "connector permissions changed" });
  assert.equal(second.closed.length, 1);
  assert.ok(!(second.closed[0].error instanceof BotNetworkError));
});

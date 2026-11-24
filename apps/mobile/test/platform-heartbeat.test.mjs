import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LIMITS } from "@dsh-mobile/protocol";
import { PlatformConnections } from "../src/transport/platform-connections.ts";
import { PlatformBusinessRpc } from "../src/protocol/platform-client.ts";

const { pingIntervalMs, pongTimeoutMs, idleTimeoutMs } = DEFAULT_LIMITS;
const identity = {
  platformId: "platform", platformOrigin: "https://local.example", accountId: `acc_${"a".repeat(16)}`,
  loginSessionId: "login", registrationId: `reg_${"b".repeat(16)}`, registrationEpoch: 1,
  deviceId: "device", deviceKeyFingerprint: "fingerprint",
};
const background = { keepInBackground: true };

function fixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
  const sockets = [];
  const probes = [];
  const connections = new PlatformConnections({
    async open(subject, controller, isCurrent, callbacks) {
      const socket = { sent: [], signal: controller.signal, reply: true, receive: frame => callbacks.onText(JSON.stringify(frame)) };
      sockets.push(socket);
      let idle;
      const armIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(callbacks.onClosed, idleTimeoutMs);
      };
      armIdle();
      controller.signal.addEventListener("abort", () => clearTimeout(idle), { once: true });
      return {
        ok: true,
        accepted: {
          context: { scope: { ...subject, bindingId: `b_${"c".repeat(32)}` } },
          socket: {
            send(text) {
              const frame = JSON.parse(text);
              socket.sent.push(frame);
              armIdle();
              if (frame.t === "ping" && socket.reply) socket.receive({ t: "pong", at: frame.at });
            },
          },
        },
        expiresAt: Date.now() + 60 * 60_000,
        authorized: () => socket.authorized !== false && isCurrent(),
      };
    },
    current: () => true,
    cancelled: () => ({ ok: false }),
    bootId: () => "boot",
    now: Date.now,
    onForegroundProbe: (subject, outcome, durationMs) => probes.push({ hostId: subject.hostId, outcome, durationMs }),
  });
  t.after(() => connections.invalidate(() => true));
  const hold = (digit, listener) => connections.acquire({ ...identity, hostId: `h_${digit.repeat(32)}` }, listener);
  return { connections, sockets, probes, hold, tick: ms => t.mock.timers.tick(ms) };
}

test("compact can receive a response after 38.75s while ordinary commands keep their 15s deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent = [];
  const rpc = new PlatformBusinessRpc({ send: (raw) => sent.push(JSON.parse(raw)) }, () => true, () => {}, () => {});
  t.after(() => rpc.close());
  const args = { sessionId: "s", operationId: "operation", requestId: "request" };
  const normal = assert.rejects(rpc.request("command/execute", { ...args, name: "context" }), { code: "transport/request-timeout" });
  const compact = rpc.request("command/execute", { ...args, name: "compact" });
  t.mock.timers.tick(15_000);
  await normal;
  t.mock.timers.tick(23_750);
  const value = { kind: "success", commandId: "host-command" };
  rpc.receive(JSON.stringify({ t: "res", id: sent[1].id, ok: true, value }));
  assert.deepEqual(await compact, value);
});

test("one heartbeat keeps the opted-in computer connected across five idle minutes in background", async t => {
  const { connections, hold, sockets, tick } = fixture(t);
  connections.setForeground(true);
  const front = hold("1");
  const kept = hold("1", background);
  const other = hold("2");
  assert.strictEqual((await front.ready).connection, (await kept.ready).connection);
  await other.ready;
  assert.equal(sockets.length, 2);
  connections.setForeground(false);
  front.release();
  for (let elapsed = 0; elapsed < 5 * 60_000; elapsed += pingIntervalMs) tick(pingIntervalMs);
  assert.equal(sockets[0].signal.aborted, false);
  assert.equal(sockets[0].sent.length, 5 * 60_000 / pingIntervalMs);
  assert.ok(sockets[0].sent.every(frame => frame.t === "ping"));
  assert.equal(sockets[1].signal.aborted, true);
  assert.deepEqual(sockets[1].sent, []);
  kept.release();
  tick(pingIntervalMs);
  assert.equal(sockets[0].signal.aborted, true);
  assert.equal(sockets[0].sent.length, 5 * 60_000 / pingIntervalMs);
});

test("turning off background retention leaves the shared foreground connection usable", async t => {
  const { connections, hold, sockets, tick } = fixture(t);
  connections.setForeground(true);
  const front = hold("1");
  const kept = hold("1", background);
  const { connection } = await front.ready;
  await kept.ready;
  kept.release();
  tick(pingIntervalMs);
  assert.equal(connection.isCurrent(), true);
  assert.equal(sockets[0].sent.length, 1);
  connections.setForeground(false);
  tick(pingIntervalMs);
  assert.equal(sockets[0].sent.length, 1);
  front.release();
  assert.equal(sockets[0].signal.aborted, true);
});

test("a wrong pong and two missed probes close only their socket and allow a fresh shared dial", async t => {
  const { hold, sockets, tick } = fixture(t);
  const closures = [];
  const first = hold("1", { ...background, onClosed: () => closures.push("background") });
  const same = hold("1", { onClosed: () => closures.push("foreground") });
  const other = hold("2", background);
  await Promise.all([first.ready, same.ready, other.ready]);
  sockets[0].reply = false;
  tick(pingIntervalMs);
  const firstPing = sockets[0].sent[0];
  sockets[0].receive({ t: "pong", at: firstPing.at - 1 });
  tick(pongTimeoutMs);
  assert.deepEqual(closures, []);
  tick(pingIntervalMs - pongTimeoutMs);
  sockets[0].receive({ t: "pong", at: firstPing.at });
  tick(pongTimeoutMs);
  assert.deepEqual(closures, ["background", "foreground"]);
  assert.equal(sockets[0].signal.aborted, true);
  assert.equal(sockets[1].signal.aborted, false);
  const fresh = await hold("1", background).ready;
  assert.equal(fresh.ok, true);
  assert.notEqual(fresh.connection.identity.connectionGeneration, (await first.ready).connection.identity.connectionGeneration);
  assert.equal(sockets.length, 3);
});

test("foreground resumes with one probe for an idle socket and a real RPC response resets misses", async t => {
  const { connections, hold, sockets, probes, tick } = fixture(t);
  const { connection } = await hold("1").ready;
  tick(6_000);
  sockets[0].reply = false;
  connections.setForeground(true);
  connections.setForeground(true);
  assert.equal(sockets[0].sent.length, 1);
  assert.equal(sockets[0].sent[0].t, "ping");
  tick(pongTimeoutMs);
  const request = connection.rpc.request("host/info", {});
  const requestId = sockets[0].sent.at(-1).id;
  sockets[0].receive({ t: "res", id: requestId, ok: true, value: {} });
  await request;
  tick(pingIntervalMs);
  tick(pongTimeoutMs);
  assert.equal(sockets[0].signal.aborted, false);
  assert.deepEqual(sockets[0].sent.map(frame => frame.t), ["ping", "req", "ping"]);
  assert.deepEqual(probes.map(probe => probe.outcome), ["timeout"]);
  assert.ok(Number.isSafeInteger(probes[0].durationMs));
});

test("foreground preserves healthy socket identity and immediately retires stale authorization", async t => {
  const { connections, hold, sockets, probes, tick } = fixture(t);
  const first = await hold("1", background).ready;
  await hold("2", background).ready;
  sockets[1].authorized = false;
  tick(6_000);
  connections.setForeground(true);
  assert.equal(sockets[0].sent.length, 1);
  assert.equal(sockets[0].signal.aborted, false);
  assert.equal(sockets[1].signal.aborted, true);
  assert.equal(sockets[1].sent.length, 0);
  assert.strictEqual((await hold("1").ready).connection, first.connection);
  assert.deepEqual(probes.map(({ outcome }) => outcome), ["pong", "stale"]);
});

test("foreground reuses an outstanding background ping and closes only after consecutive misses", async t => {
  const { connections, hold, sockets, probes, tick } = fixture(t);
  await hold("1", background).ready;
  sockets[0].reply = false;
  tick(pingIntervalMs);
  connections.setForeground(true);
  assert.equal(sockets[0].sent.length, 1);
  tick(pongTimeoutMs);
  assert.deepEqual(probes.map(({ outcome }) => outcome), ["timeout"]);
  assert.equal(sockets[0].signal.aborted, false);
  tick(pingIntervalMs - pongTimeoutMs);
  tick(pongTimeoutMs);
  assert.equal(sockets[0].signal.aborted, true);
});

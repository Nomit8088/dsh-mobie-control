import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, before, after } from "node:test";
import { connect as connectTls } from "node:tls";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { BOT_DSH_PATH, BOT_TASK_PATH } from "@dsh-mobile/protocol";
import { WebSocket, WebSocketServer } from "ws";
import {
  DSH_TAILNET_RELAY_PATH, DSH_TAILNET_RELAY_SLOTS, DshTailnetRelayServer, openDirectDshSocket, parseDshRelayRequest,
} from "../lib/dsh-transport.js";
import { startDshTailnetRelay } from "../../../deploy/bot-runtime/dsh-tailnet-relay.mjs";

const HOST = "bridge.example.ts.net";
const TAILNET_ADDRESS = "100.64.0.7";
const authToken = randomBytes(32).toString("base64url");
const noAbort = new AbortController().signal;
const execFile = promisify(execFileCallback);
const lookupTailnet = async hostname => {
  assert.equal(hostname, `${HOST}.`);
  return [{ address: TAILNET_ADDRESS, family: 4 }];
};
let tlsDir;
let tls;
let pin;

before(async () => {
  tlsDir = await mkdtemp(join(tmpdir(), "dsh-transport-"));
  const certPath = join(tlsDir, "bridge.pem");
  const keyPath = join(tlsDir, "bridge-key.pem");
  await execFile("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=DSH Mobile Bridge",
    "-keyout", keyPath, "-out", certPath]);
  const [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
  tls = { cert, key };
  pin = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64url");
});

after(async () => {
  if (tlsDir) await rm(tlsDir, { recursive: true, force: true });
});

function localTls(expected = TAILNET_ADDRESS) {
  return options => {
    assert.equal(options.host, expected);
    assert.equal(options.servername, expected.includes(":") ? undefined : HOST);
    return connectTls({ ...options, host: "127.0.0.1" });
  };
}

async function bridge(t, upgrade, onConnection, path = BOT_DSH_PATH, observe = false) {
  const server = createHttpsServer(tls);
  const wss = new WebSocketServer({ noServer: true });
  if (observe) wss.on('headers', h => h.push('x-cetus-observe: coord/observe-v1'));
  const sockets = new Set();
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const metrics = { upgrades: 0, sockets };
  server.on("upgrade", (req, socket, head) => {
    metrics.upgrades++;
    assert.equal(req.url, path);
    if (upgrade) return upgrade(socket, req);
    wss.handleUpgrade(req, socket, head, ws => {
      ws.send("first opaque bridge text ﷺ");
      ws.on("message", (data, binary) => ws.send(data, { binary }));
      onConnection?.(ws);
    });
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => wss.close(resolve));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return { metrics, target: { tailnetEndpoint: `wss://${HOST}:${port}${path}`, tlsSpkiSha256B64: pin } };
}

test('P4 discovery is local to the pinned v1 socket and never follows the next connection',async t=>{
  for (const [path,advertised] of [[BOT_DSH_PATH,true],[BOT_DSH_PATH,false],[BOT_TASK_PATH,true]]) {
    const {target}=await bridge(t,undefined,undefined,path,advertised);
    const socket=await openDirectDshSocket({...target,...(path===BOT_TASK_PATH?{taskVersion:2}:{})},noAbort,
      {lookup:lookupTailnet,connectTls:localTls()});
    assert.equal(socket.observeAdvertised,path===BOT_DSH_PATH && advertised);
    socket.close();
  }
});

test("task mode is explicit on both relay hops and direct TLS, and pins the exact v2 path", { timeout: 5000 }, async t => {
  const { metrics, target } = await bridge(t, undefined, undefined, BOT_TASK_PATH);
  const { server, port } = await relayServer(t);
  let lookups = 0;
  const deps = { lookup: name => { lookups++; return lookupTailnet(name); }, connectTls: localTls() };
  const task = { ...target, taskVersion: 2 };
  for (const bad of [target, { ...task, taskVersion: 1 }, { ...task, tlsSpkiSha256B64: "wrong" },
    { ...task, tailnetEndpoint: task.tailnetEndpoint.replace(BOT_TASK_PATH, BOT_DSH_PATH) },
    { ...task, tailnetEndpoint: `${task.tailnetEndpoint}?` }, { ...task, tailnetEndpoint: `${task.tailnetEndpoint}/` }]) {
    assert.throws(() => parseDshRelayRequest(JSON.stringify(bad)), /Invalid DSH/);
    await assert.rejects(openDirectDshSocket(bad, noAbort, deps), /Invalid DSH/);
    await assert.rejects(server.dial(bad, noAbort), /Invalid DSH/);
  }
  assert.equal(lookups, 0);
  assert.throws(() => parseDshRelayRequest(JSON.stringify({ ...task, tailnetEndpoint: task.tailnetEndpoint.replace(HOST, TAILNET_ADDRESS) })), /Invalid DSH/);
  await assert.rejects(openDirectDshSocket(task, noAbort, { lookup: async () => [
    { address: TAILNET_ADDRESS, family: 4 }, { address: "8.8.8.8", family: 4 },
  ] }), /Tailnet/);
  const relay = startDshTailnetRelay({ port, authToken }, deps);
  t.after(() => relay.close());
  const wrongPin = { ...task, tlsSpkiSha256B64: randomBytes(32).toString("base64url") };
  await assert.rejects(openDirectDshSocket(wrongPin, noAbort, deps), /pin mismatch/);
  await assert.rejects(server.dial(wrongPin, noAbort), /closed/);
  assert.equal(metrics.upgrades, 0);
  for (const socket of [await openDirectDshSocket(task, noAbort, deps), await server.dial(task, noAbort)]) {
    assert.equal(await socket.next(noAbort), "first opaque bridge text ﷺ");
    socket.close();
  }
  assert.equal(metrics.upgrades, 2);
});

async function relayServer(t, dependencies) {
  const server = new DshTailnetRelayServer({ host: "127.0.0.1", port: 0, authToken }, dependencies);
  t.after(() => server.close());
  return { server, ...await server.listen() };
}

async function rejectUpgrade(url, headers) {
  const ws = new WebSocket(url, { headers });
  return new Promise((resolve, reject) => {
    ws.on("error", reject);
    ws.once("open", () => { ws.terminate(); reject(new Error("Unexpected relay upgrade")); });
    ws.once("unexpected-response", (_request, response) => {
      response.resume();
      resolve(response.statusCode);
      ws.terminate();
    });
  });
}

test("direct accepts a pinned self-signed Bridge, including its first text frame, and cancels an active socket", { timeout: 3000 }, async t => {
  const { metrics, target } = await bridge(t);
  const owner = new AbortController();
  const socket = await openDirectDshSocket(target, owner.signal, { lookup: lookupTailnet, connectTls: localTls() });
  assert.equal(await socket.next(noAbort), "first opaque bridge text ﷺ");
  socket.send("not JSON 🎉");
  assert.equal(await socket.next(noAbort), "not JSON 🎉");
  const remoteClosed = once([...metrics.sockets][0], "close");
  const pending = socket.next(noAbort);
  const revoked = new Error("revoked");
  owner.abort(revoked);
  await assert.rejects(pending, revoked);
  await remoteClosed;
  assert.equal(metrics.upgrades, 1);
});

test("direct accepts a numeric Tailscale IPv6 endpoint without DNS", { timeout: 3000 }, async t => {
  const { target } = await bridge(t);
  const address = "fd7a:115c:a1e0::7";
  const socket = await openDirectDshSocket({ ...target, tailnetEndpoint: target.tailnetEndpoint.replace(HOST, `[${address}]`) }, noAbort, {
    lookup: () => assert.fail("IP literals must skip DNS"), connectTls: localTls(address),
  });
  t.after(() => socket.close());
  assert.equal(await socket.next(noAbort), "first opaque bridge text ﷺ");
});

test("direct pin mismatch sends no HTTP upgrade", { timeout: 3000 }, async t => {
  const { metrics, target } = await bridge(t);
  await assert.rejects(openDirectDshSocket({ ...target, tlsSpkiSha256B64: randomBytes(32).toString("base64url") }, noAbort, {
    lookup: lookupTailnet, connectTls: localTls(),
  }), /SPKI pin mismatch/);
  assert.equal(metrics.upgrades, 0);
});

test("direct forbids an HTTP upgrade redirect", { timeout: 3000 }, async t => {
  const redirected = await bridge(t);
  const { metrics, target } = await bridge(t, socket => socket.end(
    `HTTP/1.1 302 Found\r\nLocation: ${redirected.target.tailnetEndpoint}\r\nContent-Length: 0\r\n\r\n`,
  ));
  await assert.rejects(openDirectDshSocket(target, noAbort, { lookup: lookupTailnet, connectTls: localTls() }), /302/);
  assert.equal(metrics.upgrades, 1);
  assert.equal(redirected.metrics.upgrades, 0);
});

test("direct rejects noncanonical endpoints and all public or mixed DNS answers before dialing", async () => {
  const target = { tailnetEndpoint: `wss://${HOST}${BOT_DSH_PATH}`, tlsSpkiSha256B64: pin };
  const forbidden = () => assert.fail("validation must finish before dialing");
  for (const tailnetEndpoint of [target.tailnetEndpoint.replace(HOST, `${HOST}.`),
    target.tailnetEndpoint.replace(HOST, "127.0.0.1"), target.tailnetEndpoint.replace(HOST, "[fd7a::1]"),
    target.tailnetEndpoint.replace(HOST, `${HOST}:0`), `${target.tailnetEndpoint}?q=1`]) {
    await assert.rejects(openDirectDshSocket({ ...target, tailnetEndpoint }, noAbort, { lookup: forbidden, connectTls: forbidden }), /Invalid DSH/);
  }
  await assert.rejects(openDirectDshSocket({ ...target, tlsSpkiSha256B64: "?".repeat(43) }, noAbort, {
    lookup: forbidden, connectTls: forbidden,
  }), /Invalid DSH/);
  for (const records of [[], [{ address: "8.8.8.8", family: 4 }], [{ address: HOST, family: 4 }],
    [{ address: TAILNET_ADDRESS, family: 4 }, { address: "2001:4860:4860::8888", family: 6 }],
    [{ address: "100.128.0.7", family: 4 }], [{ address: "::ffff:100.64.0.7", family: 6 }]]) {
    await assert.rejects(openDirectDshSocket(target, noAbort, { lookup: async () => records, connectTls: forbidden }), /DNS/);
  }
});

test("direct tries one checked address without DNS fallback", async () => {
  const target = { tailnetEndpoint: `wss://${HOST}${BOT_DSH_PATH}`, tlsSpkiSha256B64: pin };
  const tried = [];
  await assert.rejects(openDirectDshSocket(target, noAbort, {
    lookup: async () => [{ address: TAILNET_ADDRESS, family: 4 }, { address: "fd7a:115c:a1e0::7", family: 6 }],
    connectTls: options => { tried.push(options.host); throw new Error("fixture dial failed"); },
  }), /fixture dial failed/);
  assert.deepEqual(tried, [TAILNET_ADDRESS]);
});

test("direct destroys the socket when a pending read is cancelled or its receive buffer overflows", { timeout: 3000 }, async t => {
  const peers = [];
  const { target } = await bridge(t, undefined, ws => peers.push(ws));
  const dependencies = { lookup: lookupTailnet, connectTls: localTls() };
  const first = await openDirectDshSocket(target, noAbort, dependencies);
  await first.next(noAbort);
  const read = new AbortController();
  const pending = first.next(read.signal);
  const readClosed = once(peers[0], "close");
  read.abort(new Error("read timeout"));
  await assert.rejects(pending, /read timeout/);
  await readClosed;

  const second = await openDirectDshSocket(target, noAbort, dependencies);
  const floodClosed = once(peers[1], "close");
  for (let index = 0; index < 130; index++) peers[1].send("");
  await floodClosed;
  await assert.rejects(second.next(noAbort), /receive buffer limit/);
});

test("direct has one connection deadline covering DNS and Upgrade and discards delayed DNS after cancellation", { timeout: 3000 }, async t => {
  const { metrics, target } = await bridge(t, () => {});
  await assert.rejects(openDirectDshSocket(target, noAbort, { lookup: () => new Promise(() => {}), connectTimeoutMs: 25 }), /timed out/);
  const owner = new AbortController();
  const dns = Promise.withResolvers();
  const aborted = openDirectDshSocket(target, owner.signal, {
    lookup: () => dns.promise, connectTls: () => assert.fail("cancelled DNS must never dial"),
  });
  owner.abort(new Error("cancelled during DNS"));
  await assert.rejects(aborted, /cancelled during DNS/);
  dns.resolve(await lookupTailnet(`${HOST}.`));
  const pending = openDirectDshSocket(target, noAbort, { lookup: lookupTailnet, connectTls: localTls(), connectTimeoutMs: 125 });
  const started = await waitFor(() => [...metrics.sockets][0]);
  const closed = once(started, "close");
  await assert.rejects(pending, /timed out/);
  await closed;
});

async function waitFor(read) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = read();
    if (value) return value;
    await delay(5);
  }
  assert.fail("fixture did not reach its expected state");
}

test("relay is an authenticated loopback-only, exact-path listener that rejects forwarded headers", { timeout: 3000 }, async t => {
  for (const host of ["0.0.0.0", "::", "100.64.0.1", "192.168.1.4"]) {
    assert.throws(() => new DshTailnetRelayServer({ host, port: 0, authToken }), /loopback/);
    if (host !== "0.0.0.0") assert.throws(() => new DshTailnetRelayServer({ host, port: 0, authToken, allowContainerBind: true }), /loopback/);
  }
  const container = new DshTailnetRelayServer({ host: "0.0.0.0", port: 0, authToken, allowContainerBind: true });
  t.after(() => container.close());
  assert.equal((await container.listen()).host, "0.0.0.0");
  assert.throws(() => new DshTailnetRelayServer({ host: "127.0.0.1", port: 0, authToken: "x".repeat(43) }), /32 bytes/);
  const { url } = await relayServer(t);
  const Authorization = `Bearer ${authToken}`;
  assert.equal(await rejectUpgrade(url, {}), 401);
  assert.equal(await rejectUpgrade(url, { Authorization: `Bearer ${randomBytes(32).toString("base64url")}` }), 401);
  assert.equal(await rejectUpgrade(`${url}?forward=1`, { Authorization }), 404);
  for (const header of ["Forwarded", "X-Forwarded-For", "X-Forwarded-Proto"]) {
    assert.equal(await rejectUpgrade(url, { Authorization, [header]: "127.0.0.1" }), 403);
  }
});

test("relay carries opaque bidirectional text on dedicated slots and tears down precisely the revoked connection", { timeout: 3000 }, async t => {
  const { metrics, target } = await bridge(t);
  const { server, port } = await relayServer(t);
  const host = startDshTailnetRelay({ port, authToken }, { lookup: lookupTailnet, connectTls: localTls() });
  t.after(() => host.close());
  const revoke = new AbortController();
  const first = await server.dial(target, revoke.signal);
  const second = await server.dial(target, noAbort);
  assert.equal(await first.next(noAbort), "first opaque bridge text ﷺ");
  assert.equal(await second.next(noAbort), "first opaque bridge text ﷺ");
  first.send("{invalid business JSON");
  second.send("second 🍎");
  assert.equal(await second.next(noAbort), "second 🍎");
  assert.equal(await first.next(noAbort), "{invalid business JSON");
  const firstClosed = once([...metrics.sockets][0], "close");
  const next = first.next(noAbort);
  revoke.abort(new Error("revoked"));
  await assert.rejects(next, /revoked/);
  await firstClosed;
  assert.equal(metrics.sockets.size, 1);
  second.send("still connected");
  assert.equal(await second.next(noAbort), "still connected");
  const remainingClosed = once([...metrics.sockets][0], "close");
  await server.close();
  await remainingClosed;
});

test("relay independently rejects malformed targets, public DNS and pin mismatches with no target HTTP", { timeout: 3000 }, async t => {
  const { metrics, target } = await bridge(t);
  const { port, server } = await relayServer(t);
  let dnsAnswer = [{ address: "8.8.8.8", family: 4 }];
  let lookups = 0;
  let tlsDials = 0;
  const host = startDshTailnetRelay({ port, authToken }, {
    lookup: async () => { lookups++; return dnsAnswer; },
    connectTls: options => { tlsDials++; return localTls()(options); },
  });
  t.after(() => host.close());
  await assert.rejects(server.dial({ ...target, tailnetEndpoint: target.tailnetEndpoint.replace(HOST, TAILNET_ADDRESS) }, noAbort), /Invalid DSH/);
  assert.equal(lookups, 0);
  await assert.rejects(server.dial(target, noAbort), /closed/);
  assert.equal(lookups, 1);
  assert.equal(tlsDials, 0);
  dnsAnswer = await lookupTailnet(`${HOST}.`);
  await assert.rejects(server.dial({ ...target, tlsSpkiSha256B64: randomBytes(32).toString("base64url") }, noAbort), /closed/);
  assert.equal(tlsDials, 1);
  assert.equal(metrics.upgrades, 0);
});

test("relay host validates the open request before DNS even if the runtime peer is malformed", { timeout: 3000 }, async t => {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(wss, "listening");
  const { port } = wss.address();
  let lookups = 0;
  const host = startDshTailnetRelay({ port, authToken }, { lookup: async () => { lookups++; return []; } });
  t.after(async () => {
    await host.close();
    await new Promise(resolve => wss.close(resolve));
  });
  const [peer, req] = await once(wss, "connection");
  assert.equal(req.url, DSH_TAILNET_RELAY_PATH);
  const closed = once(peer, "close");
  peer.send(JSON.stringify({ tailnetEndpoint: `wss://${TAILNET_ADDRESS}${BOT_DSH_PATH}`, tlsSpkiSha256B64: pin }));
  await closed;
  assert.equal(lookups, 0);
});

test("relay connection deadline closes an in-flight Bridge upgrade", { timeout: 3000 }, async t => {
  const { metrics, target } = await bridge(t, () => {});
  const { server, port } = await relayServer(t, { connectTimeoutMs: 200 });
  const host = startDshTailnetRelay({ port, authToken }, { lookup: lookupTailnet, connectTls: localTls() });
  t.after(() => host.close());
  const pending = server.dial(target, noAbort);
  const started = await waitFor(() => [...metrics.sockets][0]);
  const closed = once(started, "close");
  await assert.rejects(pending, /timed out/);
  await closed;
});

test("relay bounds waiting dials and aborts them before reserving an upstream slot", { timeout: 3000 }, async t => {
  const target = { tailnetEndpoint: `wss://${HOST}${BOT_DSH_PATH}`, tlsSpkiSha256B64: pin };
  const { server } = await relayServer(t, { connectTimeoutMs: 40 });
  const cancelled = new AbortController();
  const pending = Array.from({ length: 32 }, () => server.dial(target, cancelled.signal));
  const results = Promise.allSettled(pending);
  await assert.rejects(server.dial(target, cancelled.signal), /queue is full/);
  cancelled.abort(new Error("queued dial cancelled"));
  for (const result of await results) assert.equal(result.reason.message, "queued dial cancelled");
  await assert.rejects(server.dial(target, noAbort), /timed out/);
});

test("relay bounds authenticated slots", { timeout: 3000 }, async t => {
  const { url } = await relayServer(t);
  const headers = { Authorization: `Bearer ${authToken}` };
  const slots = Array.from({ length: DSH_TAILNET_RELAY_SLOTS }, () => new WebSocket(url, { headers }));
  t.after(() => slots.forEach(ws => ws.terminate()));
  await Promise.all(slots.map(ws => once(ws, "open")));
  assert.equal(await rejectUpgrade(url, headers), 503);
});

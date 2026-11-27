import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createRequire } from "node:module";
import test from "node:test";
import {
  DEV_PREVIEW_PATH_PREFIX,
  DEV_PREVIEW_TOKEN_HEADER,
} from "@dsh-mobile/protocol";
import {
  DevPreviewService,
  HARD_DENIED_INFRA_PORTS,
  extractPortFromOrigin,
  sanitizeUpstreamLocation,
} from "../lib/dev-preview.js";

const require = createRequire(import.meta.url);
const wsModule = require("ws");
const WebSocket = wsModule.WebSocket ?? wsModule;
const WebSocketServer = wsModule.WebSocketServer ?? wsModule.Server;

function makeOwner(overrides = {}) {
  let authorized = true;
  return {
    owner: {
      connectionId: "conn_1",
      generation: 1,
      bindingId: "b_1",
      deviceId: "d_1",
      accountId: "acc_1",
      authorize: () => {
        if (!authorized) throw new Error("revoked");
      },
      ...overrides,
    },
    revoke: () => {
      authorized = false;
    },
  };
}

function listenHttp(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(addr.port);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("hard-denied ports cannot be bypassed by allowedPorts configuration", () => {
  const service = new DevPreviewService({
    allowedPorts: "1024-65535",
    blockedPorts: "4567",
    hardDeniedPorts: () => new Set([...HARD_DENIED_INFRA_PORTS, 3456, 3780, 3781, 8889]),
    resolveSessionExists: async () => true,
  });

  // Privileged ports (< 1024)
  assert.equal(service.isPortAllowed(80), false);
  assert.equal(service.isPortAllowed(443), false);
  assert.equal(service.isPortAllowed(1023), false);

  // Bridge, admin, DSH host, Gateway, and infra ports
  for (const denied of [2375, 2376, 3306, 3456, 3780, 3781, 4567, 5037, 5432, 5555, 5900, 6379, 8443, 8787, 8889, 9200, 11211, 27017, 41641]) {
    assert.equal(service.isPortAllowed(denied), false, `port ${denied} must stay denied`);
  }

  // Ordinary dev server ports allowed
  assert.equal(service.isPortAllowed(3000), true);
  assert.equal(service.isPortAllowed(5173), true);
  assert.equal(service.isPortAllowed(8080), true);

  assert.equal(extractPortFromOrigin("http://127.0.0.1:4123"), 4123);
  assert.equal(extractPortFromOrigin("https://example.com"), 443);
  assert.equal(extractPortFromOrigin("not-a-url"), undefined);
});

test("sanitizeUpstreamLocation allows same-port loopback and blocks cross-port or external redirects", () => {
  assert.deepEqual(sanitizeUpstreamLocation("/dashboard?tab=1", 5173), { ok: true, value: "/dashboard?tab=1" });
  assert.deepEqual(sanitizeUpstreamLocation("http://127.0.0.1:5173/login?next=%2F", 5173), { ok: true, value: "/login?next=%2F" });
  assert.deepEqual(sanitizeUpstreamLocation("http://localhost:5173/app#top", 5173), { ok: true, value: "/app#top" });
  assert.deepEqual(sanitizeUpstreamLocation("http://[::1]:5173/ok", 5173), { ok: true, value: "/ok" });

  assert.deepEqual(sanitizeUpstreamLocation("http://127.0.0.1:3781/admin/debug", 5173), { ok: false });
  assert.deepEqual(sanitizeUpstreamLocation("http://localhost:8080/other", 5173), { ok: false });
  assert.deepEqual(sanitizeUpstreamLocation("https://evil.example/phish", 5173), { ok: false });
  assert.deepEqual(sanitizeUpstreamLocation("//evil.example/scheme-rel", 5173), { ok: false });
  assert.deepEqual(sanitizeUpstreamLocation("javascript:alert(1)", 5173), { ok: false });
});

test("end-to-end HTTP proxy, header rewriting, redirect fencing, body caps, WS HMR, and revocation", async () => {
  // 1. Start mock upstream dev server on loopback with HTTP + WebSocket HMR
  let lastUpstreamHost = "";
  let lastUpstreamOrigin = "";
  let lastUpstreamCookie = "";
  let lastCetusHeader = undefined;
  const upstream = createHttpServer((req, res) => {
    lastUpstreamHost = String(req.headers.host ?? "");
    lastUpstreamOrigin = String(req.headers.origin ?? "");
    lastUpstreamCookie = String(req.headers.cookie ?? "");
    lastCetusHeader = req.headers[DEV_PREVIEW_TOKEN_HEADER];

    if (req.url === "/hello?x=1") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": [
          "app_sid=xyz; Path=/; Domain=localhost; Secure",
          "__cetus_dev_preview=forged; Path=/",
        ],
      });
      res.end("<h1>dev ok</h1>");
      return;
    }
    if (req.url === "/redirect-same") {
      const port = upstream.address().port;
      res.writeHead(302, { location: `http://127.0.0.1:${port}/login?from=dev` });
      res.end();
      return;
    }
    if (req.url === "/redirect-evil") {
      res.writeHead(302, { location: "https://evil.example/steal" });
      res.end();
      return;
    }
    if (req.url === "/redirect-other-port") {
      res.writeHead(302, { location: "http://127.0.0.1:3781/admin/debug" });
      res.end();
      return;
    }
    if (req.url === "/huge") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(Buffer.alloc(2048, 0x41));
      return;
    }
    if (req.url === "/echo" && req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(Buffer.concat(chunks));
      });
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  const upstreamWss = new WebSocketServer({ noServer: true });
  upstream.on("upgrade", (req, socket, head) => {
    upstreamWss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (msg) => ws.send(`hmr:${msg.toString()}`));
    });
  });
  const upstreamPort = await listenHttp(upstream);

  // 2. Start DevPreviewService mounted on a local proxy server
  const service = new DevPreviewService({
    allowedPorts: [{ min: upstreamPort, max: upstreamPort }],
    limits: {
      maxRequestBodyBytes: 512,
      maxResponseBodyBytes: 1024,
    },
    resolveSessionExists: async (id) => id === "s_1",
  });
  const proxyServer = createHttpServer((req, res) => {
    if (service.handleHttpRequest(req, res)) return;
    res.writeHead(404);
    res.end("not found");
  });
  proxyServer.on("upgrade", (req, socket, head) => {
    if (service.handleUpgrade(req, socket, head)) return;
    socket.destroy();
  });
  const proxyPort = await listenHttp(proxyServer);

  try {
    const { owner, revoke } = makeOwner();

    // Forbidden port rejected
    await assert.rejects(
      () => service.open(owner, { sessionId: "s_1", port: 3781 }),
      (err) => err.code === "dev-preview/port-forbidden",
    );

    // Unknown session rejected
    await assert.rejects(
      () => service.open(owner, { sessionId: "s_missing", port: upstreamPort }),
      (err) => err.code === "session/not-found",
    );

    // Open preview session
    const opened = await service.open(owner, { sessionId: "s_1", port: upstreamPort, path: "/hello?x=1" });
    assert.equal(opened.port, upstreamPort);
    assert.equal(opened.initialPath, "/hello?x=1");

    const baseUrl = `http://127.0.0.1:${proxyPort}${DEV_PREVIEW_PATH_PREFIX}${opened.previewId}`;

    // Missing/wrong token rejected with 401
    const unauthRes = await fetch(`${baseUrl}/hello?x=1`);
    assert.equal(unauthRes.status, 401);
    const badTokRes = await fetch(`${baseUrl}/hello?x=1`, {
      headers: { [DEV_PREVIEW_TOKEN_HEADER]: "wrong-token" },
    });
    assert.equal(badTokRes.status, 401);

    // Valid token proxies cleanly, rewrites Host/Origin, strips X-Cetus-Preview-Token and internal cookies
    const okRes = await fetch(`${baseUrl}/hello?x=1`, {
      headers: {
        [DEV_PREVIEW_TOKEN_HEADER]: opened.token,
        origin: "http://127.0.0.1:45555",
        cookie: "app_sid=123",
      },
    });
    assert.equal(okRes.status, 200);
    assert.equal(await okRes.text(), "<h1>dev ok</h1>");
    assert.equal(lastUpstreamHost, `localhost:${upstreamPort}`);
    assert.equal(lastUpstreamOrigin, `http://localhost:${upstreamPort}`);
    assert.equal(lastUpstreamCookie, "app_sid=123");
    assert.equal(lastCetusHeader, undefined);
    const setCookies = okRes.headers.getSetCookie();
    assert.equal(setCookies.length, 1);
    assert.ok(setCookies[0].includes("app_sid=xyz"));
    assert.ok(!setCookies[0].toLowerCase().includes("domain="));
    assert.ok(!setCookies[0].toLowerCase().includes("secure"));

    // Same-port redirect rewritten to relative path
    const redirSame = await fetch(`${baseUrl}/redirect-same`, {
      redirect: "manual",
      headers: { [DEV_PREVIEW_TOKEN_HEADER]: opened.token },
    });
    assert.equal(redirSame.status, 302);
    assert.equal(redirSame.headers.get("location"), "/login?from=dev");

    // External and cross-port redirects blocked with 403
    const redirEvil = await fetch(`${baseUrl}/redirect-evil`, {
      redirect: "manual",
      headers: { [DEV_PREVIEW_TOKEN_HEADER]: opened.token },
    });
    assert.equal(redirEvil.status, 403);
    const redirOther = await fetch(`${baseUrl}/redirect-other-port`, {
      redirect: "manual",
      headers: { [DEV_PREVIEW_TOKEN_HEADER]: opened.token },
    });
    assert.equal(redirOther.status, 403);

    // Request body over limit rejected (413)
    const bigPost = await fetch(`${baseUrl}/echo`, {
      method: "POST",
      headers: { [DEV_PREVIEW_TOKEN_HEADER]: opened.token },
      body: "x".repeat(600),
    });
    assert.equal(bigPost.status, 413);

    // Response body over limit rejected/aborted
    await assert.rejects(async () => {
      const r = await fetch(`${baseUrl}/huge`, {
        headers: { [DEV_PREVIEW_TOKEN_HEADER]: opened.token },
      });
      await r.arrayBuffer();
    });

    // Different generation cannot renew or close
    const otherGen = makeOwner({ generation: 2 }).owner;
    assert.throws(
      () => service.renew(otherGen, opened.previewId),
      (err) => err.code === "dev-preview/session-not-found",
    );
    assert.throws(
      () => service.close(otherGen, opened.previewId),
      (err) => err.code === "dev-preview/session-not-found",
    );

    // WebSocket HMR tunnel works and is forcibly terminated on revokeConnection
    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}${DEV_PREVIEW_PATH_PREFIX}${opened.previewId}/__vite_hmr`, {
      headers: { [DEV_PREVIEW_TOKEN_HEADER]: opened.token },
    });
    const wsClosed = new Promise((resolve) => ws.once("close", () => resolve(true)));
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const echoReply = new Promise((resolve) => ws.once("message", (d) => resolve(d.toString())));
    ws.send("ping-hmr");
    assert.equal(await echoReply, "hmr:ping-hmr");

    // Revoking owner kills subsequent requests; revokeConnection terminates active WS immediately
    revoke();
    const afterRevoke = await fetch(`${baseUrl}/hello?x=1`, {
      headers: { [DEV_PREVIEW_TOKEN_HEADER]: opened.token },
    });
    assert.equal(afterRevoke.status, 403);
    assert.equal(await wsClosed, true);
  } finally {
    service.dispose();
    upstreamWss.close();
    await closeServer(proxyServer);
    await closeServer(upstream);
  }
});

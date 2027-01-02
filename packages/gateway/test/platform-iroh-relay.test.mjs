import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { IROH_ALPN_MOBILE_V4 } from "@dsh-mobile/protocol";
import { IrohNode } from "../../cetus-iroh/index.mjs";
import { PlatformIrohRegistry } from "../lib/platform-iroh.js";
import { startPlatform } from "../lib/platform-server.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const RELAY_BIN = join(REPO_ROOT, "packages/cetus-iroh/target/release/cetus-iroh-relay");

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

function httpGetJson(url, headers = {}) {
  return new Promise((resolveReq, reject) => {
    const req = http.get(url, { headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (c) => { body += c; });
      res.once("end", () => resolveReq({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.once("error", reject);
  });
}

test("Gateway loopback /internal/iroh/allow + real cetus-iroh-relay end-to-end relayed QUIC", async (t) => {
  if (!existsSync(RELAY_BIN)) {
    t.skip("cetus-iroh-relay release binary not built");
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), "cetus-iroh-gw-"));
  const relayToken = "relay-secret-token-for-test";
  const prevToken = process.env.CETUS_IROH_RELAY_TOKEN;
  process.env.CETUS_IROH_RELAY_TOKEN = relayToken;

  const signingKey = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const gw = await startPlatform({
    dbPath: join(dir, "authority.sqlite"),
    witnessPath: join(dir, "witness.sqlite"),
    origin: "https://platform.fixture.example.com",
    initialize: true,
    signingKey,
    port: 0,
    trustPlannerIntervalMs: 0,
  });

  const relayPort = await freePort();
  const relayUrl = `http://127.0.0.1:${relayPort}`;
  const relayProc = spawn(RELAY_BIN, [], {
    env: {
      ...process.env,
      CETUS_RELAY_HTTP_BIND: `127.0.0.1:${relayPort}`,
      CETUS_RELAY_QUIC_BIND: "", // HTTP relay-only for local loopback test (no public TLS cert)
      CETUS_RELAY_AUTH_URL: `http://127.0.0.1:${gw.port}/internal/iroh/allow`,
      CETUS_RELAY_AUTH_TOKEN: relayToken,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  t.after(async () => {
    relayProc.kill("SIGTERM");
    await gw.close();
    if (prevToken === undefined) delete process.env.CETUS_IROH_RELAY_TOKEN;
    else process.env.CETUS_IROH_RELAY_TOKEN = prevToken;
    await rm(dir, { recursive: true, force: true });
  });

  // Wait for relay HTTP server to listen
  for (let i = 0; i < 40; i++) {
    try {
      await new Promise((resOk, rejErr) => {
        const req = http.get(`${relayUrl}/ping`, (r) => { r.resume(); resOk(); });
        req.once("error", rejErr);
      });
      break;
    } catch {
      await delay(50);
    }
  }

  // 1. Wrong relay token -> 403 fail-closed
  const badAuth = await httpGetJson(
    `http://127.0.0.1:${gw.port}/internal/iroh/allow?endpointId=${"a".repeat(64)}`,
    { "X-Cetus-Relay-Token": "wrong-token" },
  );
  assert.equal(badAuth.status, 403);
  assert.equal(badAuth.body.allowed, false);

  // 2. Unknown endpointId with valid token -> 200 { allowed: false }
  const unknown = await httpGetJson(
    `http://127.0.0.1:${gw.port}/internal/iroh/allow?endpointId=${"a".repeat(64)}`,
    { "X-Cetus-Relay-Token": relayToken },
  );
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.allowed, false);

  // 3. Register two daemon endpoints directly in Gateway's SQLite registry (simulating approved devices)
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, "authority.sqlite"));
  const registry = new PlatformIrohRegistry(db, "https://platform.fixture.example.com", relayUrl);

  let serverGot = null;
  const server = await IrohNode.start({ relayUrl, alpns: [IROH_ALPN_MOBILE_V4] }, (ev) => {
    if (ev.type === "text") {
      serverGot = ev.text;
      server.sendText(ev.connId, `relayed-ack:${ev.text}`);
    }
  });
  let clientGot = null;
  const client = await IrohNode.start({ relayUrl }, (ev) => {
    if (ev.type === "text") clientGot = ev.text;
  });

  t.after(async () => {
    await client.shutdown();
    await server.shutdown();
    db.close();
  });

  // Register both endpoints so Gateway's /internal/iroh/allow admits them into cetus-iroh-relay!
  registry.register({ endpointId: server.endpointId, kind: "daemon", ownerId: "host_1", relayUrl, now: Date.now() });
  registry.register({ endpointId: client.endpointId, kind: "daemon", ownerId: "phone_1", relayUrl, now: Date.now() });

  const allowServer = await httpGetJson(
    `http://127.0.0.1:${gw.port}/internal/iroh/allow?endpointId=${server.endpointId}`,
    { "X-Cetus-Relay-Token": relayToken },
  );
  assert.equal(allowServer.status, 200);
  assert.equal(allowServer.body.allowed, true);

  await Promise.all([server.waitOnline(3000), client.waitOnline(3000)]);

  // Connect passing ONLY endpointId + relayUrl (ZERO directAddrs — proves real relay signaling & forwarding!)
  const info = await client.connect(server.endpointId, IROH_ALPN_MOBILE_V4, { relayUrl, directAddrs: [] });
  client.sendText(info.connId, "hello-via-cetus-relay");

  for (let i = 0; i < 40 && !clientGot; i++) await delay(25);
  assert.equal(serverGot, "hello-via-cetus-relay");
  assert.equal(clientGot, "relayed-ack:hello-via-cetus-relay");
});

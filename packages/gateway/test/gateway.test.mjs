import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  b64urlDecode,
  b64urlEncode,
  deriveDeviceId,
  generateEd25519Identity,
  gatewayAuthContext,
  relayProofContext,
  signText,
  pairClaimContext,
  authProofContext,
  makeRelayChallenge,
} from "@dsh-mobile/protocol";
import { GatewayServer, GatewayDb, GatewayRouter, getOrCreateGatewayTls } from "../src/index.ts";
import { GatewayUplinkClient } from "../../dsh-mobile-bridge/src/gateway-uplink.ts";
import https from "node:https";
import http from "node:http";

function createTempDir() {
  return mkdtempSync(join(tmpdir(), "gateway-test-"));
}

function requestHttps(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = https.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: options.method ?? "GET",
      headers: options.headers ?? {},
      rejectUnauthorized: false,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: res.statusCode,
          json: () => (bodyText ? JSON.parse(bodyText) : {}),
          text: () => bodyText,
        });
      });
    });
    req.on("error", reject);
    if (options.body) {
      req.write(typeof options.body === "string" ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

function requestHttp(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: options.method ?? "GET",
      headers: options.headers ?? {},
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: res.statusCode,
          json: () => (bodyText ? JSON.parse(bodyText) : {}),
          text: () => bodyText,
        });
      });
    });
    req.on("error", reject);
    if (options.body) {
      req.write(typeof options.body === "string" ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

function enrollHello(server, extra) {
  const code = server.db.createJoinCode("host-enroll");
  return {
    t: "uplink/hello",
    workerCredential: server.workerCredential,
    enrollCode: extra.hostId && extra.existing ? undefined : code,
    ...extra,
  };
}

test("db: initializes tables and manages records", () => {
  const db = new GatewayDb(":memory:");
  const gwId = db.getGatewayId();
  assert.ok(gwId.startsWith("gw_"));
  assert.equal(db.getGatewayId(), gwId);

  // Register device
  const device = db.registerDevice({
    deviceId: "d_0123456789abcdef",
    name: "Pixel 7",
    devicePubKey: "pubkey-1",
  });
  assert.equal(device.device_id, "d_0123456789abcdef");

  // Register host
  const host = db.registerHost({
    hostId: "h_0123456789abcdef",
    name: "My PC",
    platform: "win32",
    hostPubKey: "hostkey-1",
  });
  assert.equal(host.host_id, "h_0123456789abcdef");
  assert.throws(() => db.registerHost({
    hostId: host.host_id,
    name: "My PC",
    platform: "win32",
    hostPubKey: "hostkey-2",
  }), /host-key-mismatch/);

  // Create binding
  const binding = db.upsertBinding({
    bindingId: "b_01",
    hostId: host.host_id,
    deviceId: device.device_id,
  });
  assert.equal(binding.binding_id, "b_01");

  // List hosts for device
  const hosts = db.listHostsForDevice(device.device_id);
  assert.equal(hosts.length, 1);
  assert.equal(hosts[0].hostId, host.host_id);

  // Session
  const session = db.createDeviceSession(device.device_id, 3600_000);
  assert.ok(session.token);
  const verify = db.verifyDeviceSession(session.token);
  assert.equal(verify.valid, true);
  assert.equal(verify.deviceId, device.device_id);

  // Revoke binding
  assert.equal(db.revokeBinding("b_01"), true);
  assert.equal(db.listHostsForDevice(device.device_id).length, 0);

  // Revoke device
  assert.equal(db.revokeDevice(device.device_id), true);
  const verifyAfter = db.verifyDeviceSession(session.token);
  assert.equal(verifyAfter.valid, false);

  // Join codes
  const code = db.createJoinCode("host-enroll", 60_000);
  const claim1 = db.claimJoinCode(code, "h_test");
  assert.equal(claim1.ok, true);
  assert.equal(claim1.purpose, "host-enroll");

  // Second claim should fail
  const claim2 = db.claimJoinCode(code, "h_test2");
  assert.equal(claim2.ok, false);

  db.close();
});

test("gateway server: full flow (HTTP challenge/session/hosts + uplink + connect + relay)", async () => {
  const dir = createTempDir();
  const server = new GatewayServer({
    port: 0, // ephemeral port
    dataDir: dir,
  });

  const { port, spkiFingerprint, adminPort, adminToken } = await server.start();
  assert.ok(port > 0);
  assert.ok(spkiFingerprint);

  const baseUrl = `https://127.0.0.1:${port}`;
  const wsBaseUrl = `wss://127.0.0.1:${port}`;

  try {
    // 1. Health check
    const healthRes = await requestHttps(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthData = await healthRes.json();
    assert.equal(healthData.status, "ok");

    // 2. Setup Device Key & Identity
    const deviceKey = await generateEd25519Identity();
    const devicePubKeyB64 = b64urlEncode(deviceKey.publicKey);
    const deviceId = await deriveDeviceId(deviceKey.publicKey);

    // 3. Challenge
    const challengeRes = await requestHttps(`${baseUrl}/v1/auth/challenge?deviceId=${deviceId}`);
    assert.equal(challengeRes.status, 200);
    const challengeData = await challengeRes.json();
    assert.ok(challengeData.nonce);
    assert.equal(challengeData.gatewayId, server.gatewayId);

    // 4. Session exchange with signature
    const authContext = gatewayAuthContext(challengeData.nonce, deviceId, server.gatewayId);
    const sig = await signText(deviceKey.privateKey, authContext);

    const sessionRes = await requestHttps(`${baseUrl}/v1/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId,
        nonce: challengeData.nonce,
        sig,
        devicePubKey: devicePubKeyB64,
        name: "Test Mobile",
        platform: "android",
      }),
    });
    assert.equal(sessionRes.status, 200);
    const sessionData = await sessionRes.json();
    assert.ok(sessionData.sessionToken);

    // 5. Connect Uplink from a computer
    const hostKey = await generateEd25519Identity();
    const hostPubKeyB64 = b64urlEncode(hostKey.publicKey);
    const hostId = "h_test_pc";

    const uplinkWs = new WebSocket(`${wsBaseUrl}/v1/uplink`, {
      rejectUnauthorized: false,
    });

    await new Promise((resolve, reject) => {
      uplinkWs.on("open", resolve);
      uplinkWs.on("error", reject);
    });

    uplinkWs.send(JSON.stringify(enrollHello(server, {
      hostId,
      hostName: "Office PC",
      platform: "linux",
      hostPubKey: hostPubKeyB64,
      dshVersion: "0.2.1",
      bridgeVersion: "0.1.0",
      caps: ["session/list", "session/send"],
    })));

    // Expect uplink/hello_ok and auth/sync
    const uplinkHelloOk = await new Promise((resolve) => {
      uplinkWs.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.t === "uplink/hello_ok") resolve(frame);
      });
    });
    assert.equal(uplinkHelloOk.t, "uplink/hello_ok");

    // Reply auth/sync with the device binding
    uplinkWs.send(JSON.stringify({
      t: "auth/sync",
      op: "res",
      hostId,
      authEpoch: 1,
      bindings: [
        {
          bindingId: "b_test_link",
          deviceId,
          devicePubKey: devicePubKeyB64,
          deviceName: "Test Mobile",
          role: "operator",
          authEpoch: 1,
        },
      ],
    }));

    // Give gateway a tick to update DB
    await new Promise((r) => setTimeout(r, 50));

    // 6. GET /v1/hosts
    const hostsRes = await requestHttps(`${baseUrl}/v1/hosts`, {
      headers: { Authorization: `Bearer ${sessionData.sessionToken}` },
    });
    assert.equal(hostsRes.status, 200);
    const hostsData = await hostsRes.json();
    assert.equal(hostsData.items.length, 1);
    assert.equal(hostsData.items[0].hostId, hostId);
    assert.equal(hostsData.items[0].online, true);
    assert.equal(hostsData.items[0].bindingId, "b_test_link");

    // 7. Mobile connects to /v1/connect
    const phoneWs = new WebSocket(`${wsBaseUrl}/v1/connect`, {
      rejectUnauthorized: false,
    });

    const relayChallenge = await new Promise((resolve) => {
      phoneWs.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.t === "relay/challenge") resolve(frame);
      });
    });
    assert.equal(relayChallenge.t, "relay/challenge");
    assert.equal(relayChallenge.gatewayId, server.gatewayId);

    // Sign relay proof
    const relayContext = relayProofContext(
      relayChallenge.nonce,
      server.gatewayId,
      hostId,
      deviceId,
      "b_test_link"
    );
    const relaySig = await signText(deviceKey.privateKey, relayContext);

    // Send relay/hello
    phoneWs.send(JSON.stringify({
      t: "relay/hello",
      v: "mobile/v1",
      sessionToken: sessionData.sessionToken,
      hostId,
      deviceId,
      bindingId: "b_test_link",
      proof: { alg: "Ed25519", sig: relaySig },
    }));

    // Expect:
    // a) phone receives relay/hello_ok
    // b) uplink receives link/open
    const [relayHelloOk, linkOpen] = await Promise.all([
      new Promise((resolve) => {
        phoneWs.on("message", (raw) => {
          const frame = JSON.parse(raw.toString());
          if (frame.t === "relay/hello_ok") resolve(frame);
        });
      }),
      new Promise((resolve) => {
        uplinkWs.on("message", (raw) => {
          const frame = JSON.parse(raw.toString());
          if (frame.t === "link/open") resolve(frame);
        });
      }),
    ]);

    assert.equal(relayHelloOk.t, "relay/hello_ok");
    assert.equal(relayHelloOk.route.hostId, hostId);
    assert.ok(relayHelloOk.route.linkId);

    assert.equal(linkOpen.t, "link/open");
    assert.equal(linkOpen.linkId, relayHelloOk.route.linkId);
    assert.equal(linkOpen.bindingId, "b_test_link");

    // 8. Bi-directional relay frames
    // Uplink sends challenge for linkId -> phone receives it
    uplinkWs.send(JSON.stringify({
      t: "link/frame",
      linkId: linkOpen.linkId,
      frame: { t: "challenge", nonce: "test-nonce", hostId },
    }));

    const phoneReceivedChallenge = await new Promise((resolve) => {
      phoneWs.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.t === "challenge") resolve(frame);
      });
    });
    assert.equal(phoneReceivedChallenge.t, "challenge");
    assert.equal(phoneReceivedChallenge.nonce, "test-nonce");

    // Phone sends req -> uplink receives link/frame
    phoneWs.send(JSON.stringify({
      t: "req",
      id: "req_1",
      method: "session/list",
      args: {},
    }));

    const uplinkReceivedReq = await new Promise((resolve) => {
      uplinkWs.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.t === "link/frame" && frame.frame?.t === "req") resolve(frame);
      });
    });
    assert.equal(uplinkReceivedReq.linkId, linkOpen.linkId);
    assert.equal(uplinkReceivedReq.frame.method, "session/list");

    // 9. Revocation via admin HTTP (R6-gw) — must close live link AND refuse reconnect
    const revokeRes = await requestHttp(`http://127.0.0.1:${adminPort}/admin/revoke-binding`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ bindingId: "b_test_link" }),
    });
    assert.equal(revokeRes.status, 200);
    assert.equal((await revokeRes.json()).ok, true);

    const phoneClosedCode = await new Promise((resolve) => {
      phoneWs.on("close", (code) => resolve(code));
    });
    assert.equal(phoneClosedCode, 4001);

    const phoneWs2 = new WebSocket(`${wsBaseUrl}/v1/connect`, { rejectUnauthorized: false });
    const relayChallenge2 = await new Promise((resolve) => {
      phoneWs2.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        if (frame.t === "relay/challenge") resolve(frame);
      });
    });
    const relayContext2 = relayProofContext(relayChallenge2.nonce, server.gatewayId, hostId, deviceId, "b_test_link");
    const relaySig2 = await signText(deviceKey.privateKey, relayContext2);
    phoneWs2.send(JSON.stringify({
      t: "relay/hello",
      v: "mobile/v1",
      sessionToken: sessionData.sessionToken,
      hostId,
      deviceId,
      bindingId: "b_test_link",
      proof: { alg: "Ed25519", sig: relaySig2 },
    }));
    const reconnectCode = await new Promise((resolve) => {
      phoneWs2.on("close", (code) => resolve(code));
    });
    assert.equal(reconnectCode, 4001);

    // Cleanup
    phoneWs.close();
    uplinkWs.close();
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway server: R8-gw (gateway restart recovery) & R9 (host reconnect without re-pairing)", async () => {
  const dir = createTempDir();
  let server = new GatewayServer({
    port: 0,
    dataDir: dir,
  });

  let started = await server.start();
  let port = started.port;
  let spkiFingerprint = started.spkiFingerprint;
  let baseUrl = `https://127.0.0.1:${port}`;
  let wsBaseUrl = `wss://127.0.0.1:${port}`;

  try {
    const deviceKey = await generateEd25519Identity();
    const devicePubKeyB64 = b64urlEncode(deviceKey.publicKey);
    const deviceId = await deriveDeviceId(deviceKey.publicKey);

    // Initial auth
    const c1 = await (await requestHttps(`${baseUrl}/v1/auth/challenge?deviceId=${deviceId}`)).json();
    const sig1 = await signText(deviceKey.privateKey, gatewayAuthContext(c1.nonce, deviceId, server.gatewayId));
    const s1 = await (await requestHttps(`${baseUrl}/v1/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId,
        nonce: c1.nonce,
        sig: sig1,
        devicePubKey: devicePubKeyB64,
      }),
    })).json();

    const hostId = "h_host_1";
    let uplinkWs = new WebSocket(`${wsBaseUrl}/v1/uplink`, { rejectUnauthorized: false });
    await new Promise((res) => uplinkWs.on("open", res));

    uplinkWs.send(JSON.stringify(enrollHello(server, {
      hostId,
      hostName: "Desktop 1",
      platform: "win32",
      hostPubKey: "hostpub-1",
    })));

    uplinkWs.on("message", (raw) => {
      const f = JSON.parse(raw.toString());
      if (f.t === "auth/sync" && f.op === "req") {
        uplinkWs.send(JSON.stringify({
          t: "auth/sync",
          op: "res",
          hostId,
          authEpoch: 1,
          bindings: [{
            bindingId: "b_bound_1",
            deviceId,
            devicePubKey: devicePubKeyB64,
            role: "operator",
            authEpoch: 1,
          }],
        }));
      }
    });

    await new Promise((r) => setTimeout(r, 60));

    // Confirm host is online
    let list1 = await (await requestHttps(`${baseUrl}/v1/hosts`, {
      headers: { Authorization: `Bearer ${s1.sessionToken}` },
    })).json();
    assert.equal(list1.items.length, 1);
    assert.equal(list1.items[0].online, true);

    // --- Test Host Reconnect (R9:免重扫) ---
    // Host restarts and reconnects
    uplinkWs.close();
    await new Promise((r) => setTimeout(r, 60));

    // While disconnected, host is reported offline
    let listOffline = await (await requestHttps(`${baseUrl}/v1/hosts`, {
      headers: { Authorization: `Bearer ${s1.sessionToken}` },
    })).json();
    assert.equal(listOffline.items[0].online, false);

    // Host comes back online (new socket)
    uplinkWs = new WebSocket(`${wsBaseUrl}/v1/uplink`, { rejectUnauthorized: false });
    await new Promise((res) => uplinkWs.on("open", res));
    uplinkWs.send(JSON.stringify({
      t: "uplink/hello",
      workerCredential: server.workerCredential,
      hostId,
      hostName: "Desktop 1",
      platform: "win32",
      hostPubKey: "hostpub-1",
    }));
    uplinkWs.on("message", (raw) => {
      const f = JSON.parse(raw.toString());
      if (f.t === "auth/sync" && f.op === "req") {
        uplinkWs.send(JSON.stringify({
          t: "auth/sync",
          op: "res",
          hostId,
          authEpoch: 1,
          bindings: [{
            bindingId: "b_bound_1",
            deviceId,
            devicePubKey: devicePubKeyB64,
            role: "operator",
            authEpoch: 1,
          }],
        }));
      }
    });
    await new Promise((r) => setTimeout(r, 60));

    // Verify host is online again without phone re-scanning
    let listOnlineAgain = await (await requestHttps(`${baseUrl}/v1/hosts`, {
      headers: { Authorization: `Bearer ${s1.sessionToken}` },
    })).json();
    assert.equal(listOnlineAgain.items[0].online, true);
    assert.equal(listOnlineAgain.items[0].bindingId, "b_bound_1");

    // --- Test Gateway Process Restart (R8-gw) ---
    // Shut down gateway
    uplinkWs.close();
    await server.close();

    // Reopen Gateway with same dataDir (SQLite persists bindings & cert)
    server = new GatewayServer({
      port: 0,
      dataDir: dir,
    });
    started = await server.start();
    port = started.port;
    assert.equal(started.spkiFingerprint, spkiFingerprint); // Same SPKI pin preserved
    baseUrl = `https://127.0.0.1:${port}`;
    wsBaseUrl = `wss://127.0.0.1:${port}`;

    // Phone token is still valid across gateway restart
    const listAfterGwRestart = await (await requestHttps(`${baseUrl}/v1/hosts`, {
      headers: { Authorization: `Bearer ${s1.sessionToken}` },
    })).json();
    assert.equal(listAfterGwRestart.items.length, 1);
    assert.equal(listAfterGwRestart.items[0].online, false); // Host hasn't reconnected yet

    // Host reconnects to newly started gateway
    uplinkWs = new WebSocket(`${wsBaseUrl}/v1/uplink`, { rejectUnauthorized: false });
    await new Promise((res) => uplinkWs.on("open", res));
    uplinkWs.send(JSON.stringify({
      t: "uplink/hello",
      workerCredential: server.workerCredential,
      hostId,
      hostName: "Desktop 1",
      platform: "win32",
      hostPubKey: "hostpub-1",
    }));
    uplinkWs.on("message", (raw) => {
      const f = JSON.parse(raw.toString());
      if (f.t === "auth/sync" && f.op === "req") {
        uplinkWs.send(JSON.stringify({
          t: "auth/sync",
          op: "res",
          hostId,
          authEpoch: 1,
          bindings: [{
            bindingId: "b_bound_1",
            deviceId,
            devicePubKey: devicePubKeyB64,
            role: "operator",
            authEpoch: 1,
          }],
        }));
      }
    });
    await new Promise((r) => setTimeout(r, 60));

    // Check host is online again
    const listFinal = await (await requestHttps(`${baseUrl}/v1/hosts`, {
      headers: { Authorization: `Bearer ${s1.sessionToken}` },
    })).json();
    assert.equal(listFinal.items[0].online, true);
    assert.equal(server.db.listHostsForDevice(deviceId).length, 1);

    uplinkWs.close();
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway security: admin is loopback+token, uplink needs worker credential, pubkey cannot rotate", async () => {
  const dir = createTempDir();
  const server = new GatewayServer({
    port: 0,
    dataDir: dir,
  });
  const started = await server.start();
  const baseUrl = `https://127.0.0.1:${started.port}`;
  const wsBaseUrl = `wss://127.0.0.1:${started.port}`;
  try {
    const publicAdmin = await requestHttps(`${baseUrl}/admin/join-code`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(publicAdmin.status, 404);

    const noToken = await requestHttp(`http://127.0.0.1:${started.adminPort}/admin/status`);
    assert.equal(noToken.status, 401);

    const withToken = await requestHttp(`http://127.0.0.1:${started.adminPort}/admin/status`, {
      headers: { Authorization: `Bearer ${started.adminToken}` },
    });
    assert.equal(withToken.status, 200);
    assert.equal((await withToken.json()).gatewayId, server.gatewayId);

    const audit = await requestHttp(`http://127.0.0.1:${started.adminPort}/admin/audit`, {
      headers: { Authorization: `Bearer ${started.adminToken}` },
    });
    assert.equal(audit.status, 200);

    const badUplink = new WebSocket(`${wsBaseUrl}/v1/uplink`, { rejectUnauthorized: false });
    await new Promise((res) => badUplink.on("open", res));
    badUplink.send(JSON.stringify({
      t: "uplink/hello",
      workerCredential: "wrong",
      hostId: "h_evil",
      hostName: "evil",
      platform: "linux",
      hostPubKey: "pk",
    }));
    const badCode = await new Promise((resolve) => badUplink.on("close", (code) => resolve(code)));
    assert.equal(badCode, 4003);

    const hostWs = new WebSocket(`${wsBaseUrl}/v1/uplink`, { rejectUnauthorized: false });
    await new Promise((res) => hostWs.on("open", res));
    hostWs.send(JSON.stringify(enrollHello(server, {
      hostId: "h_real",
      hostName: "real",
      platform: "linux",
      hostPubKey: "pk-real",
    })));
    await new Promise((resolve) => {
      hostWs.on("message", (raw) => {
        if (JSON.parse(raw.toString()).t === "uplink/hello_ok") resolve(undefined);
      });
    });
    hostWs.close();
    await new Promise((r) => setTimeout(r, 40));

    const rotateWs = new WebSocket(`${wsBaseUrl}/v1/uplink`, { rejectUnauthorized: false });
    await new Promise((res) => rotateWs.on("open", res));
    rotateWs.send(JSON.stringify({
      t: "uplink/hello",
      workerCredential: server.workerCredential,
      hostId: "h_real",
      hostName: "real",
      platform: "linux",
      hostPubKey: "pk-other",
    }));
    const rotateCode = await new Promise((resolve) => rotateWs.on("close", (code) => resolve(code)));
    assert.equal(rotateCode, 4003);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


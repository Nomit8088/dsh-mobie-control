import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import https from "node:https";
import {
  b64urlDecode,
  b64urlEncode,
  deriveDeviceId,
  generateEd25519Identity,
  gatewayAuthContext,
  signText,
  makeResOk,
  signBindingCertificate,
} from "@dsh-mobile/protocol";
import { GatewayServer } from "../src/index.ts";
import { GatewayUplinkClient } from "../../dsh-mobile-bridge/src/gateway-uplink.ts";
import { MobileConnection } from "../../dsh-mobile-bridge/src/transport.ts";
import { ProtocolConnection, DEFAULT_CLIENT_CAPS } from "../../../apps/mobile/src/protocol/connection.ts";
import { NodePinnedTransport } from "../../../apps/mobile/src/transport/node.ts";

function createTempDir() {
  return mkdtempSync(join(tmpdir(), "gateway-relay-e2e-"));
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

test("relay e2e: Mobile ProtocolConnection connects to Bridge via Gateway (relay mode)", async () => {
  const dir = createTempDir();
  const server = new GatewayServer({
    port: 0,
    dataDir: dir,
  });

  const started = await server.start();
  const { port, spkiFingerprint: gatewayPin } = started;
  const enrollCode = server.db.createJoinCode("host-enroll");
  const baseUrl = `https://127.0.0.1:${port}`;
  const gatewayUrl = `wss://127.0.0.1:${port}`;

  let uplink = null;
  let connection = null;

  try {
    // 1. Setup Device
    const deviceKey = await generateEd25519Identity();
    const devicePubKeyB64 = b64urlEncode(deviceKey.publicKey);
    const deviceId = await deriveDeviceId(deviceKey.publicKey);

    // 2. Setup Host Identity & TLS
    const hostKey = await generateEd25519Identity();
    const hostPubKeyB64 = b64urlEncode(hostKey.publicKey);
    const hostId = "h_relay_pc";
    const certExpiresAt = Date.now() + 86400_000;

    // 3. Issue Gateway session token for phone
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

    // 4. Setup mock MobileTransport on the Host Bridge side
    const mockTransport = {
      hostId,
      hostName: "Relay PC",
      platform: "linux",
      hostBootId: "boot_01",
      hostDescriptor: {
        hostId,
        name: "Relay PC",
        platform: "linux",
        dshVersion: "0.2.1",
        bridgeVersion: "0.1.0",
      },
      hostIdentity: hostKey,
      caps: [...DEFAULT_CLIENT_CAPS],
      log: () => undefined,
      nextGeneration: () => 1,
      supersede: () => undefined,
      registerVirtualConnection(socket, remoteIp, transportKind) {
        // Create a MobileConnection-like handler
        const conn = new MobileConnection(mockTransport, socket, remoteIp, Date.now, transportKind);
        return conn;
      },
      storeData: {
        hostIdentity: hostKey,
        hostId,
        hostName: "Relay PC",
        tls: { spkiFingerprint: "unused-for-relay" },
        devices: {
          [deviceId]: {
            deviceId,
            publicKey: devicePubKeyB64,
            createdAt: Date.now(),
          },
        },
        bindings: {
          b_relay_01: {
            bindingId: "b_relay_01",
            deviceId,
            hostId,
            role: "operator",
            authEpoch: 1,
            certificateExpiresAt: certExpiresAt,
            authMode: "gateway-managed",
            createdAt: Date.now(),
          },
        },
        pairings: {},
        hostBootId: "boot_01",
        hostBootCount: 1,
      },
      deps: {
        caps: [...DEFAULT_CLIENT_CAPS],
      },
      callbacks: {
        onReady(conn, auth) {},
        onRequest(conn, frame) {
          if (frame.method === "session/list") {
            return makeResOk(frame.id, {
              items: [{ sessionId: "s_relayed", title: "Relayed Session", createdAt: Date.now() }],
            });
          }
          return makeResOk(frame.id, {});
        },
        onClose() {},
      },
    };

    // 5. Connect Bridge to Gateway via GatewayUplinkClient
    uplink = new GatewayUplinkClient({
      gatewayUrl,
      gatewayPin,
      workerCredential: server.workerCredential,
      enrollCode,
      transport: mockTransport,
      getSyncBindings: () => [
        {
          bindingId: "b_relay_01",
          deviceId,
          devicePubKey: devicePubKeyB64,
          role: "operator",
          authEpoch: 1,
        },
      ],
    });

    uplink.start();

    // Wait for uplink to connect & sync
    await new Promise((r) => setTimeout(r, 200));

    // Verify host is online in Gateway
    const listRes = await (await requestHttps(`${baseUrl}/v1/hosts`, {
      headers: { Authorization: `Bearer ${s1.sessionToken}` },
    })).json();
    assert.equal(listRes.items.length, 1);
    assert.equal(listRes.items[0].online, true);

    // 6. Sign Host Binding Certificate
    const cert = await signBindingCertificate(hostKey, {
      v: "mobile/v1",
      kind: "binding-certificate",
      hostName: "Relay PC",
      bindingId: "b_relay_01",
      hostId,
      hostPubKey: hostPubKeyB64,
      deviceId,
      devicePubKey: devicePubKeyB64,
      tlsFp: "dummy-tls-fp",
      role: "operator",
      authEpoch: 1,
      issuedAt: Date.now() - 1000,
      expiresAt: certExpiresAt,
    });

    // 7. Connect Mobile App's ProtocolConnection via Gateway in relay mode
    const nodeTransport = new NodePinnedTransport();
    const cryptoContract = {
      ensureIdentity: async () => ({
        deviceId,
        publicKeyB64url: devicePubKeyB64,
      }),
      randomBytes: (n) => new Uint8Array(randomBytes(n)),
      signText: async (text) => signText(deviceKey.privateKey, text),
      verifyText: async (publicKeyB64, text, sig) => {
        const { verifyText } = await import("@dsh-mobile/protocol");
        return verifyText(b64urlDecode(publicKeyB64), text, sig);
      },
    };

    connection = new ProtocolConnection({
      transport: nodeTransport,
      crypto: cryptoContract,
      binding: {
        hostId,
        hostName: "Relay PC",
        hostPubKey: hostPubKeyB64,
        tlsFp: "dummy-tls-fp", // In relay mode, gateway pin is used for TLS
        wsUrl: "dummy-ws-url", // Overridden by gatewayUrl in relay mode
        bindingId: "b_relay_01",
        certificate: cert,
        authEpoch: 1,
        role: "operator",
        pairedAt: Date.now(),
      },
      platform: "node",
      appVersion: "1.0.0",
      transportKind: "relay",
      relayParams: {
        gatewayUrl,
        gatewayPin,
        sessionToken: s1.sessionToken,
      },
    });

    // Perform handshake through Gateway relay!
    const helloOk = await connection.connect();
    assert.ok(helloOk);
    assert.equal(helloOk.host.hostId, hostId);
    assert.equal(connection.isReady, true);

    // 8. Invoke RPC session/list through relay
    const sessionList = await connection.listSessions();
    assert.ok(sessionList);
    assert.equal(sessionList[0].sessionId, "s_relayed");

    // 9. Close
    connection.close();
    await new Promise((r) => setTimeout(r, 60));
  } finally {
    if (connection) {
      try { connection.close(); } catch {}
    }
    if (uplink) {
      try { uplink.close(); } catch {}
    }
    await server.close();
    await new Promise((r) => setTimeout(r, 60));
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

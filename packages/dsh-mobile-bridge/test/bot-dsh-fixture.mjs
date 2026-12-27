import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { Server as HttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { BOT_DSH_PATH, BOT_DSH_LEASE_MAX_MS, deriveHostId, platformCanonicalJson, platformSigningBytes } from "@dsh-mobile/protocol";
import { BotDshTransport } from "../src/bot-dsh-transport.ts";
import { PlatformPlane } from "../src/platform-plane.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import { generateTlsMaterial, spkiFingerprint } from "../src/tls.ts";
import { MobileTransport } from "../src/transport.ts";
import { trustBundleFor } from "./trust-fixture.mjs";

const origin = "https://gateway.bot-dsh.example.com";
const issuer = "bot_dsh_test";
const id = prefix => prefix + randomBytes(16).toString("base64url");
const nonce = () => randomBytes(32).toString("base64url");

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { publicKey, privateKey, raw, b64: raw.toString("base64url"), fingerprint: sha256Hex(raw) };
}

async function fixture(t, taskDiscovery = false, taskWrites = false) {
  const dataDir = mkdtempSync(join(tmpdir(), "bridge-bot-dsh-"));
  const host = keypair();
  const node = keypair();
  const gateway = keypair();
  const hostId = await deriveHostId(host.raw);
  const nodeId = `bn_${node.fingerprint.slice(0, 32)}`;
  const accountId = id("acc_");
  const anotherAccount = id("acc_");
  const authEpoch = { account: 3, host: 2, membership: 1, node: 4 };
  const now = Date.now();
  let trustedNow = now;
  let trusted = true;
  let verified = true;
  class FixturePlane extends PlatformPlane {
    hasDomainAuthority() { return verified; }
    time() { return { now: trustedNow, lastTrustedNow: now - 5000, trusted }; }
  }
  const plane = new FixturePlane({
    hostId, hostName: "Fixture", hostIdentity: { publicKey: host.raw, privateKey: host.privateKey.export({ type: "pkcs8", format: "der" }) },
    origin, platformId: issuer, dataDir, dshVersion: "fixture", bridgeVersion: "fixture", taskDiscovery, taskWrites,
  });
  t.after(async () => {
    await plane.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  plane.trust.load();
  assert.equal(plane.trust.bootstrap(trustBundleFor(issuer, gateway.b64), verifyEd25519).ok, true);
  plane.authority.load({ freshOk: true });
  plane.healthy = true;
  const policy = {
    schemaVersion: 1, hostId, policyRevision: 1, mode: "exclusive", hostEpoch: authEpoch.host,
    hostStatus: "enabled", hostApproval: "approved", exclusiveOwnerAccountId: accountId,
    issuedAt: now - 1000, expiresAt: now + 60_000,
    members: [accountId, anotherAccount].map(accountId => ({ accountId, status: "enabled", membershipEpoch: authEpoch.membership })),
    phoneGrants: [], subjectEpochs: [], revokedLoginSessions: [],
    botHostGrants: [{ accountId, nodeId, nodePublicKey: node.b64, nodeKeyFingerprint: node.fingerprint, grantEpoch: 8, authEpoch }],
  };
  function install(change = original => original) {
    plane.authority.mutate(draft => {
      const revision = draft.policyRevision + 1;
      draft.policy = { ...change(structuredClone(policy)), policyRevision: revision };
      draft.policyRevision = revision;
    });
  }
  install();
  const audience = { kind: "host", hostId };
  function lease(patch = {}, outer = {}, signing = gateway.privateKey) {
    const payload = { schemaVersion: 1, leaseId: id("lease_"), accountId, nodeId, nodeKeyFingerprint: node.fingerprint,
      hostId, hostPublicKey: host.b64, authEpoch, botHostGrantEpoch: 8, policyRevision: 1, issuedAt: now - 100,
      expiresAt: now - 100 + BOT_DSH_LEASE_MAX_MS, ...patch };
    const unsigned = { schemaVersion: 1, issuer, purpose: "bot-dsh-lease", audience, kid: gateway.fingerprint, payload, ...outer };
    return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), signing).toString("base64url") };
  }
  function offer(signed = lease()) {
    return { t: "platform/bot-offer", schemaVersion: 1, lease: signed, connectionNonce: nonce() };
  }
  return { plane, host, node, gateway, now, hostId, accountId, anotherAccount, authEpoch, install, lease, offer,
    setTime: time => { trustedNow = time; }, setTrusted: current => { trusted = current; }, setVerified: current => { verified = current; } };
}

async function listener(t, f, callbacks) {
  const { material: tls } = await generateTlsMaterial("Fixture", ["100.64.0.1"]);
  const sockets = new Set();
  const botDshTransport = new BotDshTransport({
    allowObserve: callbacks.allowObserve,
    allowConfig: callbacks.allowConfig,
    allowKnowledge: callbacks.allowKnowledge,
    configRoute: callbacks.configRoute,
    admission: f.plane.admission, available: () => f.plane.businessAvailable,
    createHandshake: () => f.plane.createBotDshHandshake(callbacks.tasks, undefined, callbacks.allowConfig ? callbacks.configRoute : undefined), maxFrameBytes: 1024 * 1024,
    onRequest: callbacks.onRequest, onClose: callbacks.onClose ?? (() => {}),
  });
  const unsubscribe = f.plane.authority.onPolicyChange(() => botDshTransport.recheckConnections());
  const transport = new MobileTransport({ tls, bindHost: "100.64.0.1", port: 0, isPlatformAvailable: () => true,
    ...(callbacks.tasks ? {botTaskTransport:botDshTransport} : {botDshTransport}) },
    { onRequest() { assert.fail("unexpected mobile dispatch"); }, onClose() {} }, () => {});
  // Exercise the original HTTPS upgrade router without requiring a Tailnet device.
  const listen = HttpsServer.prototype.listen;
  const shim = t.mock.method(HttpsServer.prototype, "listen", function (port, host, callback) {
    assert.equal(host, "100.64.0.1");
    return listen.call(this, port, "127.0.0.1", callback);
  });
  const { port } = await transport.start();
  shim.mock.restore();
  t.after(async () => {
    unsubscribe();
    for (const socket of sockets) socket.terminate();
    await transport.stop();
  });
  async function open(path = BOT_DSH_PATH, pin = tls.spkiFingerprint) {
    const socket = new WebSocket(`wss://127.0.0.1:${port}${path}`, {
      ca: tls.certPem,
      checkServerIdentity: (_hostname, cert) => {
        if (spkiFingerprint(new X509Certificate(cert.raw).toString()) !== pin) return new Error("fixture SPKI mismatch");
      },
    });
    sockets.add(socket);
    socket.once('upgrade', response => {
      socket.advertised = response.headers['x-cetus-observe'];
      socket.upgradeHeaders = response.headers;
    });
    socket.once("close", () => sockets.delete(socket));
    await once(socket, "open");
    return socket;
  }
  return { transport, open, port, pin: tls.spkiFingerprint };
}

async function send(socket, frame) {
  const next = once(socket, "message");
  socket.send(platformCanonicalJson(frame));
  const [message] = await next;
  return JSON.parse(message.toString());
}

const rpc = (socket, method, args = {}) => send(socket, { t: "req", id: id("req_"), method, args });

export { fixture, listener, send, rpc, id, origin, issuer, nonce };

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MobileTransport } from "../src/transport.ts";
import { AuthorityStore } from "../src/platform-authority.ts";
import { PlatformAdmissionGate } from "../src/platform-admission.ts";
import { PlatformHandshakeSession } from "../src/platform-handshake.ts";
import { PlatformTrustStore } from "../src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import {
  CLOSE_CODES,
  MAX_CONNECTIONS_PER_HOST,
  PLATFORM_REQUIRED_CAPABILITIES,
  platformCanonicalJson,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { createPlatformBusinessHandshakeClient } from "../../../apps/mobile/src/contracts/platform-handshake.ts";

const id = (prefix) => `${prefix}${randomBytes(16).toString("base64url")}`;
const PLATFORM = "plat_cap";
const ORIGIN = "https://platform.example.com";
const HOST_ID = `h_${"1".repeat(32)}`;
const DEVICE_ID = `d_${"2".repeat(32)}`;
const DAY = 86_400_000;

function keypair() {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { pair, raw, b64: raw.toString("base64url"), fingerprint: sha256Hex(raw) };
}

function signEnvelope(unsigned, privateKey) {
  return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), privateKey).toString("base64url") };
}

class Socket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  frames = [];
  closes = [];
  send(text, callback) {
    const frame = JSON.parse(text);
    this.frames.push(frame);
    this.emit("sent", frame);
    callback?.();
  }
  close(code, reason) { this.readyState = 3; this.closes.push({ code, reason }); }
  next(type) {
    const existing = this.frames.find((frame) => frame.t === type);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const listener = (frame) => {
        if (frame.t !== type) return;
        this.off("sent", listener);
        resolve(frame);
      };
      this.on("sent", listener);
    });
  }
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-cap-v3-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const platform = keypair();
  const host = keypair();
  const device = keypair();
  const attacker = keypair();
  const now = Date.now();
  const accountId = id("acc_");
  const registrationId = id("reg_");
  const authEpoch = { account: 1, host: 1, registration: 1, membership: 1, grant: 1 };

  const policy = {
    schemaVersion: 1, hostId: HOST_ID, policyRevision: 1, mode: "exclusive",
    hostEpoch: 1, hostStatus: "enabled", hostApproval: "approved", exclusiveOwnerAccountId: accountId,
    issuedAt: now - 1000, expiresAt: now + 12 * 3600 * 1000,
    members: [{ accountId, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId, hostId: HOST_ID, registrationId, deviceId: DEVICE_ID, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [{ accountId, hostId: HOST_ID, registrationId, deviceId: DEVICE_ID, authEpoch,
      accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" }],
    revokedLoginSessions: [],
  };

  const trust = new PlatformTrustStore({ filePath: join(dir, "trust.json"), origin: ORIGIN, platformId: PLATFORM });
  trust.load();
  assert.equal(trust.bootstrap(signEnvelope({
    schemaVersion: 1, purpose: "keyset", issuer: PLATFORM,
    audience: { kind: "platform", platformId: PLATFORM }, kid: platform.fingerprint,
    payload: {
      schemaVersion: 1, issuer: PLATFORM, version: 1, issuedAt: now - 1000, expiresAt: now + 6 * DAY,
      keys: [{ kid: platform.fingerprint, algorithm: "Ed25519", publicKey: platform.b64,
        purposes: ["keyset", "business-lease", "host-policy", "login-revocation", "platform-time"],
        notBefore: now - 1000, expiresAt: now + 6 * DAY }],
    },
  }, platform.pair.privateKey)).ok, true);

  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST_ID });
  authority.load({ freshOk: true });
  authority.mutate((draft) => { draft.policy = policy; draft.policyRevision = policy.policyRevision; });

  const bindingIds = Array.from({ length: MAX_CONNECTIONS_PER_HOST + 1 }, (_, i) => `b_${String(i).padStart(32, "0")}`);
  const bindings = new Map(bindingIds.map((bindingId) => [bindingId, {
    bindingId, deviceId: DEVICE_ID, devicePublicKey: device.b64,
    deviceKeyFingerprint: device.fingerprint, certificateExpiresAt: now + 2 * DAY,
  }]));
  const resolveBinding = (bindingId) => bindings.get(bindingId);
  const trustedTime = () => ({ now, lastTrustedNow: now - 1000, trusted: true });
  const hostSigner = { fingerprint: host.fingerprint, publicKey: host.b64, sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)) };
  const admission = new PlatformAdmissionGate({ authority, hostId: HOST_ID, time: trustedTime, halted: () => false, verified: () => true, resolveBinding });

  const createSession = () => new PlatformHandshakeSession({
    hostId: HOST_ID, hostSigner, trust, authority, resolveBinding,
    time: trustedTime, verify: verifyEd25519, origin: ORIGIN, now: () => now,
  });

  const ready = [];
  const transport = new MobileTransport({
    store: { current: { devices: {}, bindings: {} } },
    hostIdentity: { publicKey: host.raw, privateKey: Buffer.from(host.pair.privateKey.export({ format: "der", type: "pkcs8" })) },
    hostId: HOST_ID, hostName: "test", platform: "win32",
    dshVersion: "test", bridgeVersion: "test", tls: {}, caps: [], hostBootId: "boot",
    bindHost: "127.0.0.1", port: 0,
    platformRequired: true, isPlatformAvailable: () => true,
    platformTransport: { origin: ORIGIN, createSession, admission },
  }, {
    onPlatformReady(connection) { ready.push(connection); },
    onRequest() {},
    onClose() {},
  }, () => {});
  t.after(() => transport.stop());

  const open = () => {
    const socket = new Socket();
    return { socket, connection: transport.registerConnection(socket, "test") };
  };

  const clientFor = (bindingId, signKey = device, loginSessionId = id("ls_")) => createPlatformBusinessHandshakeClient({
    lease: signEnvelope({
      schemaVersion: 1, purpose: "business-lease", issuer: PLATFORM,
      audience: { kind: "host", hostId: HOST_ID }, kid: platform.fingerprint,
      payload: {
        schemaVersion: 1, accountId, hostId: HOST_ID, registrationId, deviceId: DEVICE_ID,
        leaseId: id("lease_"), loginSessionId, deviceKeyFingerprint: device.fingerprint,
        authEpoch, policyRevision: 1, issuedAt: now, expiresAt: now + DAY, loginAbsoluteExpiresAt: now + 2 * DAY,
      },
    }, platform.pair.privateKey),
    bindingId,
    connectionNonce: randomBytes(32).toString("base64url"),
    deviceId: DEVICE_ID,
    deviceKeyFingerprint: device.fingerprint,
    hostId: HOST_ID,
    hostKeyFingerprint: host.fingerprint,
    hostPublicKey: host.b64,
    platformId: PLATFORM,
    keyset: () => trust.keyset,
    origin: ORIGIN,
    capabilities: PLATFORM_REQUIRED_CAPABILITIES,
    sign: async (bytes) => sign(null, bytes, signKey.pair.privateKey).toString("base64url"),
    verify: verifyEd25519,
    sha256Hex: (bytes) => sha256Hex(Buffer.from(bytes)),
    time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    isCurrent: () => true,
  });

  const receive = (peer, frame) => peer.connection.handleMessage(Buffer.from(platformCanonicalJson(frame), "utf8"), false);

  const authenticate = async (peer, bindingId, signKey = device, loginSessionId = id("ls_")) => {
    const client = clientFor(bindingId, signKey, loginSessionId);
    await receive(peer, client.offer());
    const challenge = await peer.socket.next("platform/challenge");
    const hello = await client.handleChallenge(challenge);
    assert.equal(hello.kind, "hello");
    await receive(peer, hello.frame);
    return { peer, challenge, hello };
  };

  const fill = async () => {
    const peers = [];
    for (let index = 0; index < MAX_CONNECTIONS_PER_HOST; index += 1) {
      const peer = open();
      await authenticate(peer, bindingIds[index]);
      peers.push(peer);
    }
    return peers;
  };

  return { transport, authority, attacker, bindingIds, ready, open, clientFor, receive, authenticate, fill };
}

test("tailnet handshakes use a bounded pool and release before socket close", { timeout: 5000 }, async (t) => {
  const h = fixture(t);
  const pending = Array.from({ length: MAX_CONNECTIONS_PER_HOST }, () => h.open());
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const rejected = h.open();
    assert.equal(rejected.connection, undefined);
    assert.equal(rejected.socket.closes[0].code, CLOSE_CODES.rateLimited);
    assert.deepEqual(rejected.socket.frames, []);
  }
  pending[0].connection.close(1000, "cancelled");
  const replacement = h.open();
  assert.ok(replacement.connection);
  pending[0].socket.emit("close", 1000, "late close");
  assert.equal(h.open().connection, undefined);
});

test("a full host accepts a proven replacement and preserves every other binding", { timeout: 5000 }, async (t) => {
  const h = fixture(t);
  const old = await h.fill();
  const replacement = h.open();
  assert.ok(replacement.connection);
  await h.authenticate(replacement, h.bindingIds[0]);
  assert.equal(old[0].connection.state, "closed");
  assert.equal(old[0].socket.closes[0].code, CLOSE_CODES.superseded);
  assert.ok(old.slice(1).every((peer) => peer.connection.state === "ready"));
  assert.equal(replacement.connection.state, "ready");
  assert.equal(h.transport.readyConnections().length, MAX_CONNECTIONS_PER_HOST);

  const extra = h.open();
  await h.authenticate(extra, h.bindingIds[MAX_CONNECTIONS_PER_HOST]);
  assert.equal(extra.connection.state, "closed");
  assert.equal(extra.socket.closes[0].code, CLOSE_CODES.rateLimited);
  assert.equal(extra.socket.frames.some((frame) => frame.t === "platform/accepted"), false);
  assert.equal(h.ready.length, MAX_CONNECTIONS_PER_HOST + 1);
  assert.equal(h.transport.readyConnections().length, MAX_CONNECTIONS_PER_HOST);
});

test("claiming an existing binding with a bad proof cannot evict it", { timeout: 5000 }, async (t) => {
  const h = fixture(t);
  const old = await h.fill();
  const attackerPeer = h.open();
  await h.authenticate(attackerPeer, h.bindingIds[0], h.attacker);
  assert.equal(attackerPeer.connection.state, "closed");
  assert.equal(old[0].connection.state, "ready");
  assert.equal(h.transport.readyConnections().length, MAX_CONNECTIONS_PER_HOST);
});

test("duplicate platform/hello cannot publish ready twice", { timeout: 5000 }, async (t) => {
  const h = fixture(t);
  const peer = h.open();
  const client = h.clientFor(h.bindingIds[0]);
  await h.receive(peer, client.offer());
  const challenge = await peer.socket.next("platform/challenge");
  const hello = await client.handleChallenge(challenge);
  await h.receive(peer, hello.frame);
  await h.receive(peer, hello.frame);
  assert.equal(peer.connection.state, "closed");
  assert.equal(h.ready.length, 1);
  assert.equal(peer.socket.frames.filter((frame) => frame.t === "platform/accepted").length, 1);
});

test("close or revocation before platform/hello prevents admission", { timeout: 5000 }, async (t) => {
  const h = fixture(t);
  for (const revoke of [false, true]) {
    const peer = h.open();
    const revokedLs = id("ls_");
    const client = h.clientFor(h.bindingIds[0], undefined, revokedLs);
    await h.receive(peer, client.offer());
    const challenge = await peer.socket.next("platform/challenge");
    const hello = await client.handleChallenge(challenge);
    if (revoke) {
      h.authority.mutate((draft) => {
        draft.policy.revokedLoginSessions = [{ loginSessionId: revokedLs, revokedAt: Date.now() }];
      });
    } else {
      peer.connection.close(1000, "network lost");
    }
    await h.receive(peer, hello.frame);
    assert.equal(peer.connection.state, "closed");
    assert.equal(peer.socket.frames.some((frame) => frame.t === "platform/accepted"), false);
  }
  assert.deepEqual(h.ready, []);
  assert.deepEqual(h.transport.readyConnections(), []);
});

test("stop during handshake leaves no pending timer or open connection", { timeout: 5000 }, async (t) => {
  const h = fixture(t);
  const peer = h.open();
  await h.transport.stop();
  await new Promise(setImmediate);
  assert.equal(peer.connection.state, "closed");
  assert.equal(peer.connection.challengeTimer, undefined);
});

/**
 * Real fixture WebSocket mobile/v3 handshake (work item 14/15, turn-4).
 *
 * Unlike `platform-handshake.test.mjs` (which calls PlatformHandshakeSession
 * directly and hand-rolls the app hello), this drives a REAL MobileTransport /
 * MobileConnection over the /mobile/v3 path and uses the actual App consumer
 * `createPlatformBusinessHandshakeClient` from apps/mobile to build the offer and
 * the app-proof hello. It also asserts a FAILED handshake on a second socket does
 * NOT evict a legal already-ready connection (supersede only on full verify), and
 * that the production default (no verified provider) fails closed.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import test from "node:test";
import { platformCanonicalJson, platformSigningBytes } from "@dsh-mobile/protocol";
import { MobileTransport } from "../src/transport.ts";
import { AuthorityStore } from "../src/platform-authority.ts";
import { PlatformAdmissionGate } from "../src/platform-admission.ts";
import { PlatformHandshakeSession } from "../src/platform-handshake.ts";
import { PlatformTrustStore } from "../src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import { createPlatformBusinessHandshakeClient } from "../../../apps/mobile/src/contracts/platform-handshake.ts";

const ORIGIN = "https://gateway.fixture.example.com";
const PLATFORM = "plat_fixture";
const HOST_ID = `h_${"1".repeat(32)}`;
const BINDING_ID = `b_${"3".repeat(32)}`;
const DEVICE_ID = `d_${"2".repeat(32)}`;
const DAY = 24 * 3600 * 1000;
const id = (prefix) => `${prefix}${randomBytes(16).toString("base64url")}`;

/** Minimal in-memory socket mirroring transport-capacity.test.mjs. */
class Socket extends EventEmitter {
  readyState = 1;
  frames = [];
  texts = [];
  closes = [];
  send(text, callback) {
    const frame = JSON.parse(text);
    this.texts.push(text);
    this.frames.push(frame);
    this.emit("sent", frame);
    callback?.();
  }
  close(code, reason) { this.readyState = 3; this.closes.push({ code, reason }); }
  next(type) {
    const existing = this.frames.find((frame) => frame.t === type);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out waiting for ${type}; frames=${JSON.stringify(this.frames)} closes=${JSON.stringify(this.closes)}`));
      }, 3000);
      const listener = (frame) => {
        if (frame.t !== type) return;
        clearTimeout(timer);
        this.off("sent", listener);
        resolve(frame);
      };
      this.on("sent", listener);
    });
  }
}

function keypair() {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { pair, raw, b64: raw.toString("base64url"), fingerprint: sha256Hex(raw) };
}

function signEnvelope(unsigned, privateKey) {
  return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), privateKey).toString("base64url") };
}

function trustStore(dir, platform) {
  const now = Date.now();
  const keysetPayload = {
    schemaVersion: 1, issuer: PLATFORM, version: 1, issuedAt: now - 1000, expiresAt: now + 6 * DAY,
    keys: [{ kid: platform.fingerprint, algorithm: "Ed25519", publicKey: platform.b64,
      purposes: ["keyset", "business-lease", "host-policy", "login-revocation", "platform-time"],
      notBefore: now - 1000, expiresAt: now + 6 * DAY }],
  };
  const envelope = signEnvelope({ schemaVersion: 1, purpose: "keyset", issuer: PLATFORM,
    audience: { kind: "platform", platformId: PLATFORM }, kid: platform.fingerprint, payload: keysetPayload }, platform.pair.privateKey);
  const store = new PlatformTrustStore({ filePath: join(dir, "trust.json"), origin: ORIGIN, platformId: PLATFORM });
  store.load();
  assert.equal(store.bootstrap(envelope).ok, true);
  return store;
}

/** Fixture: trust + authority + admission gate + a v3 MobileTransport. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "bridge-v3-ws-"));
  const platform = keypair();
  const host = keypair();
  const device = keypair();
  const now = Date.now();
  const accountId = id("acc_");
  const registrationId = id("reg_");
  const leaseId = id("lease_");
  const loginSessionId = id("ls_");
  const authEpoch = { account: 1, host: 1, registration: 1, membership: 1, grant: 1 };
  const policy = {
    schemaVersion: 1, hostId: HOST_ID, policyRevision: 5, mode: "exclusive",
    hostEpoch: 1, hostStatus: "enabled", hostApproval: "approved", exclusiveOwnerAccountId: accountId,
    issuedAt: now - 1000, expiresAt: now + 12 * 3600 * 1000,
    members: [{ accountId, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId, hostId: HOST_ID, registrationId, deviceId: DEVICE_ID, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [{ accountId, hostId: HOST_ID, registrationId, deviceId: DEVICE_ID, authEpoch,
      accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" }],
    revokedLoginSessions: [],
  };
  const leasePayload = { schemaVersion: 1, accountId, hostId: HOST_ID, registrationId, deviceId: DEVICE_ID,
    leaseId, loginSessionId, deviceKeyFingerprint: device.fingerprint, authEpoch, policyRevision: 5,
    issuedAt: now, expiresAt: now + DAY, loginAbsoluteExpiresAt: now + 2 * DAY };
  const leaseEnvelope = signEnvelope({ schemaVersion: 1, purpose: "business-lease", issuer: PLATFORM,
    audience: { kind: "host", hostId: HOST_ID }, kid: platform.fingerprint, payload: leasePayload }, platform.pair.privateKey);

  const trust = trustStore(dir, platform);
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST_ID });
  authority.load({ freshOk: true });
  authority.mutate((draft) => { draft.policy = policy; draft.policyRevision = policy.policyRevision; });

  const binding = { bindingId: BINDING_ID, deviceId: DEVICE_ID, devicePublicKey: device.b64,
    deviceKeyFingerprint: device.fingerprint, certificateExpiresAt: now + 2 * DAY };
  const trustedTime = () => ({ now, lastTrustedNow: now - 1000, trusted: true });
  const hostSigner = { fingerprint: host.fingerprint, publicKey: host.b64,
    sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)) };

  // A verified-provider style resolveBinding: the ONLY binding source for v3.
  const resolveBinding = (idArg) => (idArg === BINDING_ID ? binding : undefined);

  const admission = new PlatformAdmissionGate({ authority, hostId: HOST_ID, time: trustedTime, halted: () => false, verified: () => true, resolveBinding });

  const hostIdentity = {
    publicKey: host.raw,
    privateKey: Buffer.from(host.pair.privateKey.export({ format: "der", type: "pkcs8" })),
  };

  const createSession = () => new PlatformHandshakeSession({
    hostId: HOST_ID, hostSigner, trust, authority, resolveBinding,
    time: trustedTime, verify: verifyEd25519, origin: ORIGIN, now: () => now,
  });

  const ready = [];
  const platformReady = [];
  const transport = new MobileTransport({
    store: { current: { devices: {}, bindings: {} } },
    hostIdentity, hostId: HOST_ID, hostName: "test", platform: "win32",
    dshVersion: "test", bridgeVersion: "test", tls: {}, caps: ["account/context/v2", "platform/lease/v1", "session/access/v1"],
    hostBootId: "boot", bindHost: "127.0.0.1", port: 0, adminHost: "127.0.0.1", adminPort: 0,
    pairingHandler: async () => {},
    platformRequired: true,
    isPlatformAvailable: () => true,
    platformTransport: { origin: ORIGIN, createSession, admission },
  }, {
    onReady(connection) { ready.push(connection); },
    onRequest() {},
    onClose() {},
    onPlatformReady(connection, principal, context) { platformReady.push({ connection, principal, context }); },
  }, () => now);

  return { dir, platform, host, device, accountId, leaseEnvelope, policy, trust, authority, binding,
    leasePayload, resolveBinding, transport, ready, platformReady };
}

/** Build the App business-handshake consumer bound to the fixture. */
function appClient(f, { signKey = f.device } = {}) {
  return createPlatformBusinessHandshakeClient({
    lease: f.leaseEnvelope,
    bindingId: BINDING_ID,
    connectionNonce: randomBytes(32).toString("base64url"),
    deviceId: DEVICE_ID,
    deviceKeyFingerprint: f.device.fingerprint,
    hostId: HOST_ID,
    hostKeyFingerprint: f.host.fingerprint,
    hostPublicKey: f.host.b64,
    platformId: PLATFORM,
    keyset: () => f.trust.keyset,
    origin: ORIGIN,
    capabilities: ["account/context/v2", "platform/lease/v1", "session/access/v1"],
    sign: async (bytes) => sign(null, bytes, signKey.pair.privateKey).toString("base64url"),
    verify: verifyEd25519,
    sha256Hex: (bytes) => sha256Hex(Buffer.from(bytes)),
    time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    isCurrent: () => true,
  });
}

const receive = (connection, frame) => connection.handleMessage(Buffer.from(platformCanonicalJson(frame), "utf8"), false);

async function fullHandshake(f, socket, connection, client) {
  const offer = client.offer();
  receive(connection, offer);
  const challenge = await socket.next("platform/challenge");
  const helloOutcome = await client.handleChallenge(challenge);
  assert.equal(helloOutcome.kind, "hello", JSON.stringify(helloOutcome));
  receive(connection, helloOutcome.frame);
  const accepted = await socket.next("platform/accepted");
  const response = client.handleResponse(accepted);
  return response;
}

test("real /mobile/v3 WS business handshake via the App consumer yields a ready connection", { timeout: 5000 }, async (t) => {
  const f = fixture();
  t.after(() => f.transport.stop());
  const socket = new Socket();
  const connection = f.transport.registerConnection(socket, "test", true);
  assert.ok(connection);
  assert.equal(connection.platformMode, true);
  assert.equal(connection.state, "awaiting-hello");

  const client = appClient(f);
  const response = await fullHandshake(f, socket, connection, client);
  assert.equal(response.kind, "accepted", JSON.stringify(response));
  assert.equal(response.context.mode, "exclusive");
  assert.ok(!response.context.actions.includes("session.share"));
  assert.deepEqual([...response.context.actions].sort(), ["session.create", "session.fork", "session.read"]);
  // Both outbound handshake frames are canonical JSON, matching the strict
  // canonical decoder the connection applies inbound (C-01 wire symmetry).
  assert.ok(socket.texts.length >= 2);
  for (const text of socket.texts) assert.equal(platformCanonicalJson(JSON.parse(text)), text);

  assert.equal(connection.state, "ready");
  assert.ok(connection.platformPrincipal);
  assert.equal(connection.platformPrincipal.accountId, f.accountId);
  assert.equal(connection.platformPrincipal.bindingId, BINDING_ID);
  // onPlatformReady fires just after the accepted frame is written; let the
  // handler's microtask continue before observing the callback.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.platformReady.length, 1);
  assert.equal(f.ready.length, 0, "platform connections use onPlatformReady, not the legacy onReady");
});

test("a failed handshake on a second socket does NOT evict a legal ready connection", { timeout: 5000 }, async (t) => {
  const f = fixture();
  t.after(() => f.transport.stop());
  // Establish the legal connection A.
  const socketA = new Socket();
  const connA = f.transport.registerConnection(socketA, "test", true);
  const respA = await fullHandshake(f, socketA, connA, appClient(f));
  assert.equal(respA.kind, "accepted");
  assert.equal(connA.state, "ready");

  // Socket B: offer OK, then a forged app-proof (wrong device key).
  const socketB = new Socket();
  const connB = f.transport.registerConnection(socketB, "test", true);
  const badClient = appClient(f, { signKey: keypair() });
  const offer = badClient.offer();
  receive(connB, offer);
  const challenge = await socketB.next("platform/challenge");
  const hello = await badClient.handleChallenge(challenge);
  assert.equal(hello.kind, "hello");
  receive(connB, hello.frame);
  const rejected = await socketB.next("platform/rejected");
  assert.equal(rejected.code, "auth/invalid");
  assert.notEqual(connB.state, "ready");
  // The legal connection A must survive untouched (supersede never ran).
  assert.equal(connA.state, "ready");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.platformReady.length, 1, "onPlatformReady fired only for the legal handshake");
});

test("production default (no verified provider) leaves the v3 handshake unavailable", { timeout: 5000 }, async (t) => {
  const f = fixture();
  t.after(() => f.transport.stop());
  // A plane with no verifiedProvider: resolveBinding always undefined.
  const createSession = () => new PlatformHandshakeSession({
    hostId: HOST_ID,
    hostSigner: { fingerprint: f.host.fingerprint, publicKey: f.host.b64,
      sign: (m) => new Uint8Array(sign(null, m, f.host.pair.privateKey)) },
    trust: f.trust, authority: f.authority,
    resolveBinding: () => undefined,
    time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    verify: verifyEd25519, origin: ORIGIN,
  });
  const admission = new PlatformAdmissionGate({ authority: f.authority, hostId: HOST_ID, time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }), halted: () => false, verified: () => true });
  const transport = new MobileTransport({
    store: { current: { devices: {}, bindings: {} } },
    hostIdentity: { publicKey: f.host.raw, privateKey: Buffer.from(f.host.pair.privateKey.export({ format: "der", type: "pkcs8" })) },
    hostId: HOST_ID, hostName: "test", platform: "win32", dshVersion: "test", bridgeVersion: "test", tls: {},
    caps: ["account/context/v2", "platform/lease/v1", "session/access/v1"], hostBootId: "boot",
    bindHost: "127.0.0.1", port: 0, adminHost: "127.0.0.1", adminPort: 0, pairingHandler: async () => {},
    platformRequired: true, isPlatformAvailable: () => false,
    platformTransport: { origin: ORIGIN, createSession, admission },
  }, { onReady() {}, onRequest() {}, onClose() {} }, () => Date.now());
  t.after(() => transport.stop());
  const socket = new Socket();
  const connection = transport.registerConnection(socket, "test", true);
  receive(connection, appClient(f).offer());
  const rejected = await socket.next("platform/rejected");
  assert.equal(rejected.code, "auth/invalid");
  assert.notEqual(connection.state, "ready");
});

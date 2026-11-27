import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MobileConnection, MobileTransport } from "../src/transport.ts";
import { AuthorityStore } from "../src/platform-authority.ts";
import { PlatformAdmissionGate } from "../src/platform-admission.ts";
import { PlatformHandshakeSession } from "../src/platform-handshake.ts";
import { PlatformTrustStore } from "../src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import { SessionService } from "../src/sessions.ts";
import {
  PLATFORM_REQUIRED_CAPABILITIES,
  platformCanonicalJson,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { createPlatformBusinessHandshakeClient } from "../../../apps/mobile/src/contracts/platform-handshake.ts";

const MIB = 1024 * 1024;
const id = (prefix) => `${prefix}${randomBytes(16).toString("base64url")}`;
const PLATFORM = "plat_hist";
const ORIGIN = "https://platform.example.com";
const HOST_ID = `h_${"1".repeat(32)}`;
const DEVICE_ID = `d_${"2".repeat(32)}`;
const BINDING_ID = `b_${"3".repeat(32)}`;
const DAY = 86_400_000;

function keypair() {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { pair, raw, b64: raw.toString("base64url"), fingerprint: sha256Hex(raw) };
}

function signEnvelope(unsigned, privateKey) {
  return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), privateKey).toString("base64url") };
}

async function connect(t, onRequest, maxFrameBytes = MIB) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-hist-v3-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const platform = keypair();
  const host = keypair();
  const device = keypair();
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

  const binding = {
    bindingId: BINDING_ID, deviceId: DEVICE_ID, devicePublicKey: device.b64,
    deviceKeyFingerprint: device.fingerprint, certificateExpiresAt: now + 2 * DAY,
  };
  const resolveBinding = (value) => (value === BINDING_ID ? binding : undefined);
  const trustedTime = () => ({ now, lastTrustedNow: now - 1000, trusted: true });
  const hostSigner = { fingerprint: host.fingerprint, publicKey: host.b64, sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)) };
  const admission = new PlatformAdmissionGate({ authority, hostId: HOST_ID, time: trustedTime, halted: () => false, verified: () => true, resolveBinding });
  const createSession = () => new PlatformHandshakeSession({
    hostId: HOST_ID, hostSigner, trust, authority, resolveBinding,
    time: trustedTime, verify: verifyEd25519, origin: ORIGIN, now: () => now,
  });

  const frames = [], closes = [], listeners = new Map(), waiters = new Map();
  const next = (type) => new Promise((resolve) => waiters.set(type, resolve));
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    on(name, handler) { listeners.set(name, handler); return this; },
    send(text, callback) {
      const frame = JSON.parse(text);
      frames.push(frame);
      waiters.get(frame.t)?.(frame);
      waiters.delete(frame.t);
      callback?.();
    },
    close(code, reason) { closes.push({ code, reason }); this.readyState = 3; },
  };
  const ready = Promise.withResolvers();
  const transport = new MobileTransport({
    store: { current: { devices: {}, bindings: {} } },
    hostIdentity: { publicKey: host.raw, privateKey: Buffer.from(host.pair.privateKey.export({ format: "der", type: "pkcs8" })) },
    hostId: HOST_ID, hostName: "test", platform: "win32",
    dshVersion: "test", bridgeVersion: "test", tls: {}, caps: [], hostBootId: "boot",
    bindHost: "100.101.102.103", port: 0, maxFrameBytes,
    platformRequired: true, isPlatformAvailable: () => true,
    platformTransport: { origin: ORIGIN, createSession, admission },
  }, { onPlatformReady: ready.resolve, onRequest, onClose() {} }, () => {});

  const connection = new MobileConnection(transport, socket, "127.0.0.1", () => now);
  t.after(() => connection.close(1000, "test"));
  const receive = (text) => listeners.get("message")(Buffer.from(text), false);

  const client = createPlatformBusinessHandshakeClient({
    lease: signEnvelope({
      schemaVersion: 1, purpose: "business-lease", issuer: PLATFORM,
      audience: { kind: "host", hostId: HOST_ID }, kid: platform.fingerprint,
      payload: {
        schemaVersion: 1, accountId, hostId: HOST_ID, registrationId, deviceId: DEVICE_ID,
        leaseId: id("lease_"), loginSessionId: id("ls_"), deviceKeyFingerprint: device.fingerprint,
        authEpoch, policyRevision: 1, issuedAt: now, expiresAt: now + DAY, loginAbsoluteExpiresAt: now + 2 * DAY,
      },
    }, platform.pair.privateKey),
    bindingId: BINDING_ID,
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
    sign: async (bytes) => sign(null, bytes, device.pair.privateKey).toString("base64url"),
    verify: verifyEd25519,
    sha256Hex: (bytes) => sha256Hex(Buffer.from(bytes)),
    time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    isCurrent: () => true,
  });

  const challenged = next("platform/challenge");
  receive(platformCanonicalJson(client.offer()));
  const challenge = await challenged;
  const hello = await client.handleChallenge(challenge);
  assert.equal(hello.kind, "hello");
  const accepted = next("platform/accepted");
  receive(platformCanonicalJson(hello.frame));
  await accepted;
  await ready.promise;
  return { connection, frames, closes, next, receive };
}

for (const maxFrameBytes of [MIB, 64 * 1024]) {
  test(`tailnet history fits the ${maxFrameBytes}-byte wire ceiling and stays connected`, { timeout: 5000 }, async (t) => {
    const records = Array.from({ length: 100 }, (_, index) => ({ type: "event", event: {
      type: "assistant/message", seq: index + 1, time: 1, data: { text: "历史🙂".repeat(1100) },
    } }));
    const service = new SessionService({ page: async () => ({ records, hasMore: false }) }, { maxFrameBytes });
    t.after(() => service.dispose());
    const h = await connect(t, async (_connection, request) => ({ t: "res", id: request.id, ok: true,
      value: await service.page(request.args) }), maxFrameBytes);
    const response = h.next("res");
    h.receive(platformCanonicalJson({ t: "req", id: "c_history", method: "session/history",
      args: { sessionId: "s1", throughSeq: 100, beforeSeq: 101 } }));
    const wire = await response;
    assert.equal(wire.ok, true);
    assert.ok(wire.value.records.length > 0);
    assert.ok(wire.value.records.length < records.length);
    assert.equal(wire.value.records.at(-1).event.seq, 100);
    assert.equal(wire.value.hasMore, true);
    assert.ok(Buffer.byteLength(JSON.stringify(wire)) <= maxFrameBytes);
    assert.equal(h.connection.state, "ready");
    assert.deepEqual(h.closes, []);
  });
}

test("oversized response closes with frame-too-large", { timeout: 5000 }, async (t) => {
  const h = await connect(t, () => {});
  assert.equal(h.connection.send({ t: "res", id: "large", ok: true, value: "x".repeat(MIB) }), false);
  assert.equal(h.frames.find(frame => frame.t === "error").error.code, "transport/frame-too-large");
  assert.deepEqual(h.closes, [{ code: 4007, reason: "transport/frame-too-large" }]);
});

test("a tailnet peer receives a response under its wire limit", { timeout: 5000 }, async (t) => {
  const h = await connect(t, () => {}, MIB);
  const response = { t: "res", id: "plain", ok: true, value: "x".repeat(800000) };
  assert.equal(h.connection.send(response), true);
  assert.deepEqual(h.frames.at(-1), response);
  assert.equal(h.connection.state, "ready");
});

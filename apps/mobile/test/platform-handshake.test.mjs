/**
 * App ↔ bridge mobile/v3 business-handshake integration (Phase C, work item 17).
 *
 * Drives the REAL app-side client (`apps/mobile/src/contracts/platform-handshake.ts`)
 * against the REAL bridge session (`packages/dsh-mobile-bridge/src/platform-handshake.ts`)
 * over the real shared protocol, with in-process Ed25519 keys and no network. This
 * proves the "App 新握手" half of the item-17 flow (offer → host-proof challenge →
 * app-proof hello → accepted/AccountContextV2) that the bridge-side test only
 * exercised from the server end with an inlined client.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, randomBytes, createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { platformSigningBytes } from "@dsh-mobile/protocol";
import { createPlatformBusinessHandshakeClient } from "../src/contracts/platform-handshake.ts";
import { connectPlatformBusiness } from "../src/transport/platform-business.ts";
import { assertBusinessRoute } from "../src/native/business-route.ts";
import { AuthorityStore } from "../../../packages/dsh-mobile-bridge/src/platform-authority.ts";
import { PlatformHandshakeSession } from "../../../packages/dsh-mobile-bridge/src/platform-handshake.ts";
import { PlatformTrustStore } from "../../../packages/dsh-mobile-bridge/src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../../../packages/dsh-mobile-bridge/src/platform-http.ts";

const ORIGIN = "https://gateway.fixture.example.com";
const PLATFORM = "plat_fixture";
const HOST_ID = `h_${"1".repeat(32)}`;
const BINDING_ID = `b_${"3".repeat(32)}`;
const DAY = 24 * 3600 * 1000;
const id = (prefix) => `${prefix}${randomBytes(16).toString("base64url")}`;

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

function fixture({ mode = "exclusive" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "app-handshake-"));
  const platform = keypair();
  const host = keypair();
  const device = keypair();
  const now = Date.now();
  const accountId = id("acc_");
  const registrationId = id("reg_");
  const deviceId = `d_${"2".repeat(32)}`;
  const leaseId = id("lease_");
  const loginSessionId = id("ls_");
  const authEpoch = { account: 1, host: 1, registration: 1, membership: 1, grant: 1 };
  const policy = {
    schemaVersion: 1, hostId: HOST_ID, policyRevision: 5, mode, hostEpoch: 1,
    hostStatus: "enabled", hostApproval: "approved",
    exclusiveOwnerAccountId: mode === "exclusive" ? accountId : null,
    issuedAt: now - 1000, expiresAt: now + 12 * 3600 * 1000,
    members: [{ accountId, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId, hostId: HOST_ID, registrationId, deviceId, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [{ accountId, hostId: HOST_ID, registrationId, deviceId, authEpoch,
      accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" }],
    revokedLoginSessions: [],
  };
  const leasePayload = { schemaVersion: 1, accountId, hostId: HOST_ID, registrationId, deviceId,
    leaseId, loginSessionId, deviceKeyFingerprint: device.fingerprint, authEpoch, policyRevision: 5,
    issuedAt: now, expiresAt: now + DAY, loginAbsoluteExpiresAt: now + 2 * DAY };
  const leaseEnvelope = signEnvelope({ schemaVersion: 1, purpose: "business-lease", issuer: PLATFORM,
    audience: { kind: "host", hostId: HOST_ID }, kid: platform.fingerprint, payload: leasePayload }, platform.pair.privateKey);

  const trust = trustStore(dir, platform);
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId: HOST_ID });
  authority.load({ freshOk: true });
  authority.mutate((draft) => { draft.policy = policy; draft.policyRevision = policy.policyRevision; });
  const binding = { bindingId: BINDING_ID, deviceId, devicePublicKey: device.b64,
    deviceKeyFingerprint: device.fingerprint, certificateExpiresAt: now + 2 * DAY };

  const session = new PlatformHandshakeSession({
    hostId: HOST_ID, hostSigner: { fingerprint: host.fingerprint, publicKey: host.b64,
      sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)) },
    trust, authority, resolveBinding: (a) => (a === BINDING_ID ? binding : undefined),
    time: () => ({ now, lastTrustedNow: now - 1000, trusted: true }),
    verify: verifyEd25519, origin: ORIGIN, now: () => now,
  });

  const connectionNonce = randomBytes(32).toString("base64url");
  const mkDeps = (overrides = {}) => ({
    lease: leaseEnvelope, bindingId: BINDING_ID, connectionNonce,
    deviceId, deviceKeyFingerprint: device.fingerprint,
    hostId: HOST_ID, hostKeyFingerprint: host.fingerprint, hostPublicKey: host.b64,
    origin: ORIGIN, platformId: PLATFORM, keyset: () => trust.keyset,
    time: () => ({ now, lastTrustedNow: now, trusted: true }), isCurrent: () => true,
    sign: (m) => Buffer.from(sign(null, m, device.pair.privateKey)).toString("base64url"),
    verify: verifyEd25519, sha256Hex, ...overrides,
  });
  return {
    session, mkClient: (overrides) => createPlatformBusinessHandshakeClient(mkDeps(overrides)), mkDeps,
    signHost: (unsigned) => signEnvelope(unsigned, host.pair.privateKey),
    accountId, deviceId, registrationId, now,
  };
}

test("app client drives offer → challenge → hello → accepted against the real bridge session", async () => {
  const f = fixture();
  const client = f.mkClient();
  const offer = client.offer();
  assert.equal(offer.t, "platform/offer");

  const challengeStep = await f.session.offer(offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(challengeStep.ok, true, JSON.stringify(challengeStep));
  assert.equal(challengeStep.frame.t, "platform/challenge");

  const helloOutcome = await client.handleChallenge(challengeStep.frame);
  assert.equal(helloOutcome.kind, "hello");

  const accepted = f.session.hello(helloOutcome.frame);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.principal.accountId, f.accountId);

  const resp = client.handleResponse(accepted.frame);
  assert.equal(resp.kind, "accepted");
  assert.equal(resp.context.capability, "account/context/v2");
  assert.equal(resp.context.scope.accountId, f.accountId);
  assert.equal(resp.context.scope.hostId, HOST_ID);
  assert.equal(resp.context.scope.bindingId, BINDING_ID);
  assert.equal(client.settled, true);
});

test("client refuses session sharing in an exclusive acceptance", async () => {
  const f = fixture();
  const client = f.mkClient();
  const challenge = await f.session.offer(client.offer(), { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  const hello = await client.handleChallenge(challenge.frame);
  const accepted = f.session.hello(hello.frame);
  assert.equal(accepted.ok, true);
  const frame = { ...accepted.frame, context: { ...accepted.frame.context, mode: "exclusive", actions: ["session.read", "session.share"] } };
  assert.throws(() => client.handleResponse(frame), { code: "permission/denied" });
});

test("client rejects a host-proof whose body digest does not match the offer", async () => {
  const f = fixture();
  const client = f.mkClient();
  const offer = client.offer();
  const challengeStep = await f.session.offer(offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  const { signature: _, ...proof } = challengeStep.frame.proof;
  const mismatched = f.signHost({ ...proof, payload: { ...proof.payload,
    challenge: { ...proof.payload.challenge, bodyDigest: "00".repeat(32) } } });
  await assert.rejects(client.handleChallenge({ t: "platform/challenge", proof: mismatched }), { code: "auth/invalid" });
});

test("client rejects a valid host signature for a different challenge purpose", async () => {
  const f = fixture();
  const client = f.mkClient();
  const { frame } = await f.session.offer(client.offer(), { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  const { signature: _, ...proof } = frame.proof;
  const otherPurpose = f.signHost({ ...proof, payload: { ...proof.payload,
    challenge: { ...proof.payload.challenge, purpose: "host-register" } } });
  await assert.rejects(client.handleChallenge({ t: "platform/challenge", proof: otherPurpose }), { code: "protocol/incompatible" });
});

test("client rejects a host-proof signed by the wrong host key", async () => {
  const f = fixture();
  const wrong = keypair();
  const client = f.mkClient({ hostPublicKey: wrong.b64, hostKeyFingerprint: wrong.fingerprint });
  const offer = client.offer();
  const challengeStep = await f.session.offer(offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  await assert.rejects(client.handleChallenge(challengeStep.frame), { code: "auth/invalid" });
});

test("client maps a platform/rejected frame to a permission/denied outcome", () => {
  const f = fixture();
  const client = f.mkClient();
  client.offer();
  const resp = client.handleResponse({ t: "platform/rejected", code: "permission/denied" });
  assert.equal(resp.kind, "rejected");
  assert.equal(resp.code, "permission/denied");
  assert.equal(client.settled, true);
});

test("offer fails closed on an untrusted clock or a lease signed by the wrong key", () => {
  const f = fixture();
  const untrusted = f.mkClient({ time: () => ({ now: f.now, lastTrustedNow: 0, trusted: false }) });
  assert.throws(() => untrusted.offer(), { code: "authority/unavailable" });
  const lease = f.mkDeps().lease;
  const tampered = f.mkClient({ lease: { ...lease, payload: { ...lease.payload, policyRevision: 4 } } });
  assert.throws(() => tampered.offer(), { code: "auth/invalid" });
});

test("an accepted frame cannot skip app proof or be replayed", async () => {
  const f = fixture();
  const client = f.mkClient();
  const { frame } = await f.session.offer(client.offer(), { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  const hello = await client.handleChallenge(frame);
  const accepted = f.session.hello(hello.frame);
  assert.equal(accepted.ok, true);
  const early = f.mkClient();
  early.offer();
  assert.throws(() => early.handleResponse(accepted.frame), { code: "auth/invalid" });
  assert.equal(client.handleResponse(accepted.frame).kind, "accepted");
  assert.throws(() => client.handleResponse(accepted.frame), { code: "auth/invalid" });
});

test("account retirement while native signing is in flight never sends an app proof", async () => {
  const f = fixture();
  const deps = f.mkDeps();
  let current = true;
  let finishSigning;
  const client = f.mkClient({
    isCurrent: () => current,
    sign: (m) => new Promise((resolve) => { finishSigning = () => resolve(deps.sign(m)); }),
  });
  const challenge = await f.session.offer(client.offer(), { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  const pending = client.handleChallenge(challenge.frame);
  current = false;
  finishSigning();
  await assert.rejects(pending, { code: "authority/unavailable" });
});

for (const reason of ["abort", "policy expiry", "untrusted clock"]) {
  test(`business dialer uses exact pinned v3 and fences both directions on ${reason}`, async () => {
  const f = fixture();
  const abort = new AbortController();
  let now = f.now;
  let trusted = true;
  const seen = [];
  let handlers;
  let socketClosed = false;
  const client = await connectPlatformBusiness({
    transport: { kind: "node", openSocket(url, pin, events) {
      assert.equal(url, "wss://100.64.0.8/mobile/v3");
      assert.equal(pin, "fixture-pin");
      handlers = events;
      events.onOpen();
      return {
        close() { socketClosed = true; },
        send(text) {
          const incoming = JSON.parse(text);
          if (incoming.t === "platform/offer") {
            void f.session.offer(incoming, { origin: ORIGIN, method: "POST", path: "/mobile/v3" })
              .then((reply) => events.onText(JSON.stringify(reply.frame)));
          } else if (incoming.t === "platform/hello") {
            const reply = f.session.hello(incoming);
            events.onText(JSON.stringify(reply.frame));
          } else seen.push(text);
        },
      };
    } },
    url: "wss://100.64.0.8/mobile/v3", expectedSpkiB64: "fixture-pin",
    handshake: f.mkDeps({ time: () => ({ now, lastTrustedNow: f.now, trusted }) }),
    signal: abort.signal, onText: (text) => seen.push(text), onClosed: () => seen.push("closed"),
  });
  assert.equal(client.context.principal.accountId, f.accountId);
  client.socket.send("{}");
  handlers.onText("active");
  if (reason === "abort") abort.abort();
  if (reason === "policy expiry") now = client.context.policyExpiresAt;
  if (reason === "untrusted clock") trusted = false;
  assert.throws(() => client.socket.send("{}"), { code: reason === "policy expiry" ? "auth/expired" : "authority/unavailable" });
  handlers.onText("stale");
  assert.equal(socketClosed, true);
  assert.deepEqual(seen, ["{}", "active", "closed"]);
  });
}

test("route guard allows only exact pinned business paths", () => {
  assertBusinessRoute("wss://100.64.0.8/mobile/v3", "socket");
  for (const path of ["/mobile/v2", "/mobile/v3/", "/mobile/v3?", "/x/../mobile/v3", "/%2e/mobile/v3", "/mobile/v3/pair/claim"]) {
    assert.throws(() => assertBusinessRoute(`wss://100.64.0.8${path}`, "socket"));
  }
  assert.throws(() => assertBusinessRoute("https://100.64.0.8/mobile/v3", "socket"));
});

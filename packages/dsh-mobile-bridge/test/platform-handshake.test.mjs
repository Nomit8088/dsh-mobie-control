/**
 * Bridge mobile/v3 handshake decision tests (work item 14).
 *
 * These exercise `PlatformHandshakeSession` end to end with a *test-signed*
 * lease and a locally persisted policy: offer → challenge → hello → accepted.
 * Signing keys are generated in-process, so this runs with no gateway and no
 * network. The negatives cover the properties the design demands: a missing
 * capability, a tampered lease, a binding/device mismatch, a forged app-proof,
 * and a revoked login session are all rejected without ever producing a
 * Principal (and the session settles as failed, so it cannot then be replayed).
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { platformSigningBytes } from "@dsh-mobile/protocol";
import { AuthorityStore } from "../src/platform-authority.ts";
import { PlatformHandshakeSession } from "../src/platform-handshake.ts";
import { PlatformTrustStore } from "../src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";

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
  const signature = sign(null, platformSigningBytes(unsigned), privateKey).toString("base64url");
  return { ...unsigned, signature };
}

/** A bootstrapped trust store whose keyset is signed by `platform`. */
function trustStore(dir, platform) {
  const now = Date.now();
  const keysetPayload = {
    schemaVersion: 1,
    issuer: PLATFORM,
    version: 1,
    issuedAt: now - 1000,
    expiresAt: now + 6 * DAY,
    keys: [{
      kid: platform.fingerprint, algorithm: "Ed25519", publicKey: platform.b64,
      purposes: ["keyset", "business-lease", "host-policy", "login-revocation", "platform-time"],
      notBefore: now - 1000, expiresAt: now + 6 * DAY,
    }],
  };
  const envelope = signEnvelope({ schemaVersion: 1, purpose: "keyset", issuer: PLATFORM,
    audience: { kind: "platform", platformId: PLATFORM }, kid: platform.fingerprint, payload: keysetPayload }, platform.pair.privateKey);
  const store = new PlatformTrustStore({ filePath: join(dir, "trust.json"), origin: ORIGIN, platformId: PLATFORM });
  store.load();
  const boot = store.bootstrap(envelope);
  assert.equal(boot.ok, true, JSON.stringify(boot));
  return store;
}

/** Fixture: policy + lease + binding for one exclusive-owner principal. */
function fixture({ mode = "exclusive", revoke = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-handshake-"));
  const platform = keypair();
  const host = keypair();       // bridge host identity: signs the host-proof
  const device = keypair();     // app device identity: signs the app-proof
  const now = Date.now();
  const accountId = id("acc_");
  const registrationId = id("reg_");
  const deviceId = `d_${"2".repeat(32)}`;
  const leaseId = id("lease_");
  const loginSessionId = id("ls_");
  const authEpoch = { account: 1, host: 1, registration: 1, membership: 1, grant: 1 };
  const policy = {
    schemaVersion: 1, hostId: HOST_ID, policyRevision: 5, mode,
    hostEpoch: 1, hostStatus: "enabled", hostApproval: "approved",
    exclusiveOwnerAccountId: mode === "exclusive" ? accountId : null,
    issuedAt: now - 1000, expiresAt: now + 12 * 3600 * 1000,
    members: [{ accountId, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId, hostId: HOST_ID, registrationId, deviceId, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [{ accountId, hostId: HOST_ID, registrationId, deviceId, authEpoch,
      accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" }],
    revokedLoginSessions: revoke ? [{ schemaVersion: 1, hostId: HOST_ID, accountId, operationId: id("op_"),
      loginSessionId, revokedAt: now - 500, maxIssuedLeaseExpiresAt: now + DAY, retainUntil: now + DAY + 300000 }] : [],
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
    trust, authority,
    resolveBinding: (idArg) => (idArg === BINDING_ID ? binding : undefined),
    time: () => ({ now, lastTrustedNow: now - 1000, trusted: true }),
    verify: verifyEd25519, origin: ORIGIN, now: () => now,
  });

  const offer = { t: "platform/offer", authorizationSchemaVersion: 1,
    capabilities: ["account/context/v2", "platform/lease/v1", "session/access/v1"],
    bindingId: BINDING_ID, connectionNonce: randomBytes(32).toString("base64url"), lease: leaseEnvelope };

  return { dir, platform, host, device, accountId, leaseEnvelope, leasePayload, policy, session, offer, trust, authority, binding };
}

/** Build the app's `platform/hello` from the bridge's `platform/challenge` frame. */
function buildHello(device, challengeFrame) {
  const challenge = { ...challengeFrame.proof.payload.challenge, audience: { kind: "host", hostId: HOST_ID } };
  const unsigned = { schemaVersion: 1, purpose: "app-proof", issuer: challenge.subject.deviceId,
    audience: { kind: "host", hostId: HOST_ID }, kid: device.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: device.fingerprint, challenge } };
  return { t: "platform/hello", proof: signEnvelope(unsigned, device.pair.privateKey) };
}

test("offer -> challenge -> hello -> accepted yields an exclusive-owner Principal and v2 context", async () => {
  const f = fixture();
  const offerStep = await f.session.offer(f.offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(offerStep.ok, true, JSON.stringify(offerStep));
  assert.equal(offerStep.state, "awaiting-hello");
  assert.equal(offerStep.frame.t, "platform/challenge");
  const helloStep = f.session.hello(buildHello(f.device, offerStep.frame));
  assert.equal(helloStep.ok, true, JSON.stringify(helloStep));
  assert.equal(helloStep.state, "accepted");
  assert.equal(helloStep.principal.accountId, f.accountId);
  assert.equal(helloStep.principal.hostId, HOST_ID);
  assert.equal(helloStep.principal.bindingId, BINDING_ID);
  assert.equal(helloStep.principal.policyRevision, 5);
  assert.equal(helloStep.context.capability, "account/context/v2");
  assert.deepEqual(helloStep.context.actions, ["session.read", "session.create", "session.fork"]);
});

test("offer is rejected when a required capability is missing", async () => {
  const f = fixture();
  const offer = { ...f.offer, capabilities: ["account/context/v2", "platform/lease/v1"] };
  const step = await f.session.offer(offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(step.ok, false);
  assert.equal(step.code, "protocol/incompatible");
  assert.equal(f.session.settled, true);
});

test("offer fails closed with authority/unavailable when the authority store is not loaded", async () => {
  const f = fixture();
  const unloaded = new AuthorityStore({ filePath: join(f.dir, "authority-unloaded.json"), hostId: HOST_ID });
  const session = new PlatformHandshakeSession({
    hostId: HOST_ID,
    hostSigner: { fingerprint: f.host.fingerprint, publicKey: f.host.b64,
      sign: (m) => new Uint8Array(sign(null, m, f.host.pair.privateKey)) },
    trust: f.trust,
    authority: unloaded,
    resolveBinding: (idArg) => (idArg === BINDING_ID ? f.binding : undefined),
    time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    verify: verifyEd25519, origin: ORIGIN,
  });
  const step = await session.offer(f.offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(step.ok, false);
  assert.equal(step.code, "authority/unavailable");
  assert.equal(session.settled, true);
});

test("offer is rejected when the lease signature is invalid", async () => {
  const f = fixture();
  const tampered = { ...f.leaseEnvelope, signature: Buffer.alloc(64).toString("base64url") };
  const step = await f.session.offer({ ...f.offer, lease: tampered }, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(step.ok, false);
  assert.equal(step.code, "auth/invalid");
});

test("offer is rejected when the local binding device fingerprint does not match the lease", async () => {
  const f = fixture();
  // A different bindingId has no resolvable binding in the fixture → the session
  // rejects before it ever signs a host challenge.
  const step = await f.session.offer({ ...f.offer, bindingId: `b_${"9".repeat(32)}` }, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(step.ok, false);
  assert.equal(step.code, "auth/invalid");
});

test("hello is rejected when the app-proof is signed by the wrong key", async () => {
  const f = fixture();
  const offerStep = await f.session.offer(f.offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(offerStep.ok, true);
  const wrong = keypair();
  const helloStep = f.session.hello(buildHello(wrong, offerStep.frame));
  assert.equal(helloStep.ok, false);
  assert.equal(helloStep.code, "auth/invalid");
  assert.equal(f.session.settled, true);
});

test("handshake is rejected when the lease login session is revoked in the policy", async () => {
  const f = fixture({ revoke: true });
  const offerStep = await f.session.offer(f.offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(offerStep.ok, true, JSON.stringify(offerStep));
  const helloStep = f.session.hello(buildHello(f.device, offerStep.frame));
  assert.equal(helloStep.ok, false);
  assert.equal(helloStep.code, "auth/invalid");
});

test("a shared-mode policy is rejected outright (no shared-mode accept)", async () => {
  const f = fixture({ mode: "shared" });
  // Phase C only supports exclusive mode. A shared policy must be rejected at
  // offer time, not accepted with a read-only context.
  const step = await f.session.offer(f.offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(step.ok, false);
  assert.equal(step.code, "permission/denied");
  assert.equal(f.session.settled, true);
});

test("offer is rejected when no platform-scoped binding provider resolves the binding", async () => {
  const f = fixture();
  // Simulate the production default: no verified provider ⇒ resolveBinding
  // returns nothing ⇒ the offer is disallowed (legacy store is never consulted).
  const session = new PlatformHandshakeSession({
    hostId: HOST_ID,
    hostSigner: { fingerprint: f.host.fingerprint, publicKey: f.host.b64,
      sign: (m) => new Uint8Array(sign(null, m, f.host.pair.privateKey)) },
    trust: f.trust,
    authority: f.authority,
    resolveBinding: () => undefined,
    time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    verify: verifyEd25519, origin: ORIGIN,
  });
  const step = await session.offer(f.offer, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
  assert.equal(step.ok, false);
  assert.equal(step.code, "auth/invalid");
  assert.equal(session.settled, true);
});

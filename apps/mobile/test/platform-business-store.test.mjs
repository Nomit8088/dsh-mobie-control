/**
 * Phase C item 17 / review C-07: the App's REAL main-business consumer.
 *
 * `PlatformBusinessStore` is what SettingsScreen / the business panel actually drive. It must:
 *  - refuse to open business without an independently authenticated, non-expired binding;
 *  - require a verified trusted-time anchor;
 *  - complete the real mobile/v3 handshake against the REAL bridge session before anything is
 *    accepted, and only then persist the account scope;
 *  - re-check the accepted scope before publishing `active`, so a logout/switch racing the
 *    accept never exposes a stale connection.
 *
 * Everything runs in-process with real Ed25519 keys and no network (the fake PinnedTransport
 * carries canonical wire frames into the real bridge PlatformHandshakeSession).
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, randomBytes, createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { platformBindingIdFromDigest, platformBindingIdInput, platformCanonicalJson, platformSigningBytes } from "@dsh-mobile/protocol";
import { PlatformBusinessStore } from "../src/store/platform-business.ts";
import { AuthorityStore } from "../../../packages/dsh-mobile-bridge/src/platform-authority.ts";
import { PlatformHandshakeSession } from "../../../packages/dsh-mobile-bridge/src/platform-handshake.ts";
import { PlatformTrustStore } from "../../../packages/dsh-mobile-bridge/src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../../../packages/dsh-mobile-bridge/src/platform-http.ts";
import { platformEd25519Verify } from "../src/agent/platform-verify.ts";

const ORIGIN = "https://gateway.fixture.ts.net";
const SOCKET_URL = "wss://gateway.fixture.ts.net/mobile/v3";
const PLATFORM = "plat_fixture";
const HOST_ID = `h_${"1".repeat(32)}`;
const DAY = 24 * 3600 * 1000;
const id = (prefix) => `${prefix}${randomBytes(16).toString("base64url")}`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest();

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

/** Real bridge-side handshake session + a producer-shaped device binding. */
function fixture(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "app-business-"));
  const platform = keypair();
  const host = keypair();
  const device = keypair();
  const now = Date.now();
  const accountId = id("acc_");
  const registrationId = id("reg_");
  const deviceId = `d_${"2".repeat(32)}`;
  const leaseId = id("lease_");
  const loginSessionId = id("ls_");
  // Production gateways and the App both derive the id from this exact subject tuple.
  const bindingId = platformBindingIdFromDigest(sha256(platformBindingIdInput({ platformId: PLATFORM,
    platformOrigin: ORIGIN, accountId, hostId: HOST_ID, registrationId, deviceId,
    deviceKeyFingerprint: device.fingerprint })).toString("hex"));
  const authEpoch = { account: 1, host: 1, registration: 1, membership: 1, grant: 1 };
  const policy = {
    schemaVersion: 1, hostId: HOST_ID, policyRevision: 5, mode: "exclusive", hostEpoch: 1,
    hostStatus: "enabled", hostApproval: "approved", exclusiveOwnerAccountId: accountId,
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
  const binding = { bindingId, deviceId, devicePublicKey: device.b64,
    deviceKeyFingerprint: device.fingerprint, certificateExpiresAt: now + 2 * DAY };

  const session = new PlatformHandshakeSession({
    hostId: HOST_ID, hostSigner: { fingerprint: host.fingerprint, publicKey: host.b64,
      sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)) },
    trust, authority,
    resolveBinding: (a) => (options.bindingResolvable === false ? undefined : (a === bindingId ? binding : undefined)),
    time: () => ({ now, lastTrustedNow: now - 1000, trusted: true }),
    verify: verifyEd25519, origin: ORIGIN, now: () => now,
  });

  const pinBytes = randomBytes(32);
  const verifiedBinding = {
    platformId: PLATFORM, platformOrigin: ORIGIN, accountId, hostId: HOST_ID, registrationId,
    deviceId, deviceKeyFingerprint: device.fingerprint, bindingId, socketUrl: SOCKET_URL,
    tlsSpkiSha256B64: pinBytes.toString("base64"),
    hostPublicKey: host.b64, hostKeyFingerprint: host.fingerprint, expiresAt: now + 2 * DAY,
  };
  return { session, trust, leaseEnvelope, leasePayload, verifiedBinding, bindingId, accountId, registrationId,
    deviceId, deviceFingerprint: device.fingerprint, devicePublicKey: device.b64,
    loginSessionId, devicePair: device.pair, now };
}

function fakeAccount(f, options = {}) {
  const calls = [];
  let generation = { bootId: "boot-1", connectionGeneration: 0, taskGeneration: 0 };
  let scope = options.initialScope ?? null;
  let trusted = options.trusted !== false;
  const account = {
    calls,
    getSession: () => ({ accountId: f.accountId, deviceId: f.deviceId,
      deviceKeyFingerprint: f.deviceFingerprint, loginSessionId: f.loginSessionId }),
    getScope: () => (options.scopeOnGet ? options.scopeOnGet(scope) : scope),
    getDeviceId: () => f.deviceId,
    getDeviceKeyFingerprint: () => f.deviceFingerprint,
    currentGeneration: () => generation,
    bumpConnection: () => {
      generation = { ...generation, connectionGeneration: generation.connectionGeneration + 1 };
      return generation;
    },
    getTrust: () => ({ keyset: f.trust.keyset }),
    sampleTrustedTime: () => ({ now: f.now, lastTrustedNow: f.now - 1000, trusted }),
    syncTime: async () => { calls.push("syncTime"); return { ok: true, value: {} }; },
    getBusinessBinding: async (input) => {
      calls.push("getBusinessBinding");
      if (options.binding) return options.binding(input);
      return { ok: true, value: f.verifiedBinding };
    },
    activate: async () => {
      calls.push("activate");
      return { ok: true, value: { signedLease: f.leaseEnvelope, lease: f.leasePayload } };
    },
    acceptScope: async (next) => {
      calls.push("acceptScope");
      if (options.failAcceptScope) return options.failAcceptScope(next);
      scope = next;
      return { ok: true, value: undefined };
    },
    setTrusted(value) { trusted = value; },
  };
  return account;
}

/** A PinnedTransport whose sockets are wired to the REAL bridge handshake session. */
function fakeTransport(f) {
  const opened = [];
  const sockets = [];
  return {
    kind: "android",
    opened,
    sockets,
    async request() { throw new Error("the business store must not use HTTPS requests"); },
    openSocket(url, spki, handlers) {
      opened.push({ url, spki });
      const state = { closed: false, sent: [] };
      sockets.push(state);
      const socket = {
        send(text) {
          state.sent.push(text);
          const frame = JSON.parse(text);
          queueMicrotask(async () => {
            if (state.closed) return;
            try {
              if (frame.t === "platform/offer") {
                const step = await f.session.offer(frame, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
                assert.equal(step.ok, true, JSON.stringify(step));
                if (!state.closed) handlers.onText(platformCanonicalJson(step.frame));
                return;
              }
              if (frame.t === "platform/hello") {
                const step = f.session.hello(frame);
                assert.equal(step.ok, true, JSON.stringify(step));
                if (!state.closed) handlers.onText(platformCanonicalJson(step.frame));
                return;
              }
            } catch (error) {
              handlers.onError(String(error));
            }
          });
        },
        close() { state.closed = true; handlers.onClose(1000, "closed"); },
      };
      queueMicrotask(() => { if (!state.closed) handlers.onOpen?.(); });
      return socket;
    },
  };
}

function makeStore(f, overrides = {}) {
  const account = overrides.account ?? fakeAccount(f, overrides.accountOptions);
  const transport = overrides.transport ?? fakeTransport(f);
  const store = new PlatformBusinessStore({
    account, platformId: PLATFORM, platformOrigin: ORIGIN, transport,
    crypto: {
      ensureIdentity: async () => ({ deviceId: f.deviceId, publicKeyB64url: f.devicePublicKey }),
      getIdentity: async () => ({ deviceId: f.deviceId, publicKeyB64url: f.devicePublicKey }),
      deleteIdentity: async () => {},
      signText: async (context) =>
        Buffer.from(sign(null, Buffer.from(context, "utf8"), f.devicePair.privateKey)).toString("base64url"),
      verifyText: async () => false,
      randomBytes: async (length) => new Uint8Array(randomBytes(length)),
    },
  });
  return { store, account, transport };
}

test("business store accepts only after the real mobile/v3 handshake + durable scope, then publishes active", async () => {
  const f = fixture();
  const { store, account, transport } = makeStore(f);
  assert.equal(store.getSnapshot().active, null);

  const result = await store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(account.calls, ["syncTime", "getBusinessBinding", "activate", "acceptScope"]);
  assert.equal(transport.opened.length, 1);
  assert.equal(transport.opened[0].url, SOCKET_URL);
  assert.equal(transport.opened[0].spki, f.verifiedBinding.tlsSpkiSha256B64);
  // The offer + hello went out as canonical wire frames and only the accepted connection is live.
  assert.equal(transport.sockets[0].sent.length, 2);
  assert.deepEqual(JSON.parse(transport.sockets[0].sent[0]).t, "platform/offer");
  assert.deepEqual(JSON.parse(transport.sockets[0].sent[1]).t, "platform/hello");
  const active = store.getSnapshot().active;
  assert.ok(active);
  assert.equal(active.accountId, f.accountId);
  assert.equal(active.hostId, HOST_ID);
  assert.equal(active.registrationId, f.registrationId);
  assert.equal(active.bindingId, f.bindingId);
  assert.equal(active.bootId, "boot-1");

  store.disconnect();
  assert.equal(store.getSnapshot().active, null);
  assert.equal(transport.sockets[0].closed, true);
});

test("business store refuses an untrusted clock before it activates or opens a socket", async () => {
  const f = fixture();
  const { store, account, transport } = makeStore(f, { accountOptions: { trusted: false } });
  const result = await store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.deepEqual(result, { ok: false, error: "connection-unavailable" });
  assert.deepEqual(account.calls, ["syncTime"]);
  assert.equal(transport.opened.length, 0);
  assert.equal(store.getSnapshot().active, null);
});

test("business store refuses a missing, mismatched, or tampered producer binding", async () => {
  const f = fixture();
  const missing = makeStore(f, {
    accountOptions: { binding: async () => ({ ok: false, error: "resource/not-found", recoverable: true }) },
  });
  assert.deepEqual(await missing.store.connect({ hostId: HOST_ID, registrationId: f.registrationId }),
    { ok: false, error: "resource/not-found", recoverable: true });
  assert.deepEqual(missing.account.calls, ["syncTime", "getBusinessBinding"]);
  assert.equal(missing.transport.opened.length, 0);

  // A descriptor for a different host cannot be bound to this subject: refused before activation.
  const f2 = fixture();
  const mismatched = makeStore(f2, {
    accountOptions: { binding: async () => ({ ok: true, value: { ...f2.verifiedBinding, hostId: `h_${"9".repeat(32)}` } }) },
  });
  assert.deepEqual(await mismatched.store.connect({ hostId: HOST_ID, registrationId: f2.registrationId }),
    { ok: false, error: "binding-invalid" });
  assert.deepEqual(mismatched.account.calls, ["syncTime", "getBusinessBinding"]);
  assert.equal(mismatched.transport.opened.length, 0);

  // The id is derived from the subject tuple, so a producer cannot re-label the enrollment.
  const f3 = fixture();
  const tampered = makeStore(f3, {
    accountOptions: { binding: async () => ({ ok: true, value: { ...f3.verifiedBinding, bindingId: `b_${"9".repeat(32)}` } }) },
  });
  assert.deepEqual(await tampered.store.connect({ hostId: HOST_ID, registrationId: f3.registrationId }),
    { ok: false, error: "binding-invalid" });
  assert.equal(tampered.transport.opened.length, 0);

  // An already-revoked/unknown enrollment is refused by the bridge handshake itself, so nothing is
  // accepted locally either (the store never persists a scope for a rejected connection).
  const f4 = fixture({ bindingResolvable: false });
  const revoked = makeStore(f4);
  assert.deepEqual(await revoked.store.connect({ hostId: HOST_ID, registrationId: f4.registrationId }),
    { ok: false, error: "connection-unavailable" });
  assert.deepEqual(revoked.account.calls, ["syncTime", "getBusinessBinding", "activate"]);
  assert.equal(revoked.store.getSnapshot().active, null);
});

test("business store never publishes active when a logout races the scope acceptance", async () => {
  const f = fixture();
  const { store, account } = makeStore(f, {
    // acceptScope succeeds, but by the time the store re-reads the scope the session is gone.
    accountOptions: { scopeOnGet: () => null },
  });
  const result = await store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.deepEqual(result, { ok: false, error: "connection-unavailable" });
  assert.deepEqual(account.calls, ["syncTime", "getBusinessBinding", "activate", "acceptScope"]);
  assert.equal(store.getSnapshot().active, null);
});

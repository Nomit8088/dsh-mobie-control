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

import { parsePlatformCanonicalWire, platformBindingIdFromDigest, platformBindingIdInput, platformCanonicalJson, platformSigningBytes } from "@dsh-mobile/protocol";
import { PlatformBusinessStore, visiblePlatformSessions } from "../src/store/platform-business.ts";
import { PlatformRecentSessions } from "../src/store/platform-recent.ts";
import { AuthorityStore } from "../../../packages/dsh-mobile-bridge/src/platform-authority.ts";
import { PlatformHandshakeSession } from "../../../packages/dsh-mobile-bridge/src/platform-handshake.ts";
import { PlatformTrustStore } from "../../../packages/dsh-mobile-bridge/src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../../../packages/dsh-mobile-bridge/src/platform-http.ts";
import { platformEd25519Verify } from "../src/agent/platform-verify.ts";
import { trustBundleFor } from "../../../packages/dsh-mobile-bridge/test/trust-fixture.mjs";

const ORIGIN = "https://gateway.fixture.example.com";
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
  const store = new PlatformTrustStore({ filePath: join(dir, "trust.json"), origin: ORIGIN, platformId: PLATFORM });
  store.load();
  assert.equal(store.bootstrap(trustBundleFor(PLATFORM, platform.b64), verifyEd25519).ok, true);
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
    schemaVersion: 1, hostId: HOST_ID, policyRevision: 5, mode: options.shared ? "shared" : "exclusive", hostEpoch: 1,
    hostStatus: "enabled", hostApproval: "approved", exclusiveOwnerAccountId: options.shared ? null : accountId,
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
    deviceKeyFingerprint: device.fingerprint, certificateExpiresAt: now + 2 * DAY,
    ...(options.shared ? { accountId, registrationId } : {}) };

  const newHandshake = () => new PlatformHandshakeSession({
    hostId: HOST_ID, hostSigner: { fingerprint: host.fingerprint, publicKey: host.b64,
      sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)) },
    trust, authority,
    sharedVerified: () => options.shared === true,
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
  return { newHandshake, trust, leaseEnvelope, leasePayload, verifiedBinding, pinBytes, bindingId, accountId, registrationId,
    deviceId, deviceFingerprint: device.fingerprint, devicePublicKey: device.b64,
    loginSessionId, devicePair: device.pair, now };
}

function fakeAccount(f, options = {}) {
  const calls = [];
  const diagnostics = [];
  let generation = { bootId: options.bootId ?? "boot-1", connectionGeneration: 0, taskGeneration: 0 };
  let scope = options.initialScope ?? null;
  let trusted = options.trusted !== false;
  const account = {
    calls,
    getSession: () => ({ accountId: f.accountId, deviceId: f.deviceId,
      deviceKeyFingerprint: f.deviceFingerprint, loginSessionId: f.loginSessionId }),
    getAuthorizedSession: () => account.getSession(),
    getScope: () => (options.scopeOnGet ? options.scopeOnGet(scope) : scope),
    getDeviceId: () => f.deviceId,
    getDeviceKeyFingerprint: () => f.deviceFingerprint,
    currentGeneration: () => generation,
    bumpConnection: () => {
      generation = { ...generation, connectionGeneration: generation.connectionGeneration + 1 };
      return generation;
    },
    getTrust: () => ({ keyset: f.trust.keyset }),
    getEffectiveKeyset: () => f.trust.keyset,
    sampleTrustedTime: () => ({ now: f.now, lastTrustedNow: f.now - 1000, trusted }),
    ensureBusinessTime: async () => { calls.push("ensureBusinessTime"); return { ok: true, value: "reused" }; },
    diagnostics,
    recordConnectionDiagnostic: (entry) => diagnostics.push(entry),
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
function fakeTransport(f, rpcHandler = async () => { throw new Error("unexpected RPC"); }) {
  const opened = [];
  const sockets = [];
  return {
    kind: "android",
    opened,
    sockets,
    async request() { throw new Error("the business store must not use HTTPS requests"); },
    openSocket(url, spki, handlers) {
      // Mirrors the real native pinned transport: PinnedTransport.validatePin rejects anything that
      // is not exactly 43 base64url characters (sha256 of the TLS SPKI) before it dials.
      assert.match(spki, /^[A-Za-z0-9_-]{43}$/, "native pinned transport requires a 43-character base64url SPKI pin");
      opened.push({ url, spki });
      const handshake = f.newHandshake();
      const state = { closed: false, sent: [], push: (frame) => handlers.onText(JSON.stringify(frame)) };
      sockets.push(state);
      const socket = {
        send(text) {
          state.sent.push(text);
          const decoded = parsePlatformCanonicalWire(Buffer.from(text, "utf8"));
          assert.equal(decoded.ok, true, `noncanonical wire frame on the actual App sender: ${text}`);
          const frame = decoded.value;
          queueMicrotask(async () => {
            if (state.closed) return;
            try {
              if (frame.t === "platform/offer") {
                const step = await handshake.offer(frame, { origin: ORIGIN, method: "POST", path: "/mobile/v3" });
                assert.equal(step.ok, true, JSON.stringify(step));
                if (!state.closed) handlers.onText(platformCanonicalJson(step.frame));
                return;
              }
              if (frame.t === "platform/hello") {
                const step = handshake.hello(frame);
                assert.equal(step.ok, true, JSON.stringify(step));
                if (!state.closed) handlers.onText(platformCanonicalJson(step.frame));
                return;
              }
              if (frame.t === "req") {
                const result = await rpcHandler(frame);
                if (!state.closed) state.push({ t: "res", id: frame.id, ...result });
              }
            } catch (error) {
              state.error = String(error);
              handlers.onError(state.error);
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
  const transport = overrides.transport ?? fakeTransport(f, overrides.rpc);
  const store = new PlatformBusinessStore({
    account, platformId: PLATFORM, platformOrigin: ORIGIN, transport, notifications: overrides.notifications, recent: overrides.recent,
    onHostAccessChecked: overrides.onHostAccessChecked,
    resolveNotificationPresentation: overrides.resolveNotificationPresentation,
    onNotificationSignal: overrides.onNotificationSignal,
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

test("management checks do not switch the current computer and disconnect only on explicit loss of access", async (t) => {
  const f = fixture();
  let currentFailure;
  const access = [];
  const unbound = [];
  const otherId = `h_${"3".repeat(32)}`;
  const { store, account, transport } = makeStore(f, {
    accountOptions: { binding: ({ hostId }) => hostId === otherId
      ? { ok: false, error: "server", code: "permission/denied", detail: "missing-phone-grant" }
      : currentFailure ?? { ok: true, value: f.verifiedBinding } },
    onHostAccessChecked: (event) => access.push(event),
    notifications: { retire: async () => ({ completed: true }), unbindScope: async (scope) => { unbound.push(scope.hostId); } },
  });
  t.after(() => store.disconnect());
  assert.equal((await store.connect({ hostId: HOST_ID, registrationId: f.registrationId })).ok, true);
  const active = store.getSnapshot().active;
  const scope = account.getScope();
  const { signal } = new AbortController();
  await store.verifyHostAccess(otherId, f.registrationId, signal);
  assert.equal(store.getSnapshot().active, active);
  assert.equal(account.getScope(), scope);
  assert.equal(transport.opened.length, 1);
  assert.equal(access.at(-1).failure.detail, "missing-phone-grant");
  currentFailure = { ok: false, error: "network", recoverable: true };
  await store.verifyHostAccess(HOST_ID, f.registrationId, signal);
  assert.equal(store.getSnapshot().active, active);
  currentFailure = { ok: false, error: "server", code: "auth/binding-revoked" };
  await store.verifyHostAccess(HOST_ID, f.registrationId, signal);
  assert.equal(store.getSnapshot().active, null);
  assert.deepEqual(unbound, [HOST_ID]);
  assert.equal(transport.sockets[0].closed, true);
});

test("a verified list retires a dial racing removal without opening a socket", async () => {
  const f = fixture();
  const binding = Promise.withResolvers();
  const checking = Promise.withResolvers();
  const { store, transport } = makeStore(f, { accountOptions: { binding: () => {
    checking.resolve();
    return binding.promise;
  } } });
  const pending = store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  await checking.promise;
  store.reconcileHosts([]);
  binding.resolve({ ok: true, value: f.verifiedBinding });
  assert.equal((await pending).ok, false);
  assert.equal(store.getSnapshot().active, null);
  assert.equal(transport.opened.length, 0);
});

test("business store accepts only after the real mobile/v3 handshake + durable scope, then publishes active", async () => {
  const f = fixture();
  const { store, account, transport } = makeStore(f);
  assert.equal(store.getSnapshot().active, null);

  const result = await store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(account.calls, ["ensureBusinessTime", "getBusinessBinding", "activate", "acceptScope"]);
  const [diagnostic, attached] = account.diagnostics;
  assert.equal(diagnostic.path, "mobile/v3 connect");
  assert.equal(diagnostic.outcome, "connected");
  assert.equal(diagnostic.trust, "reused");
  assert.deepEqual(Object.keys(diagnostic.stages), ["syncTime", "binding", "activate", "ws", "handshake"]);
  assert.ok(Object.values(diagnostic.stages).every(duration => Number.isSafeInteger(duration) && duration >= 0));
  assert.equal(attached.path, "mobile/v3 attach");
  assert.equal(attached.outcome, "connected");
  assert.deepEqual(Object.keys(attached.stages), ["acquire", "acceptScope"]);
  assert.equal(transport.opened.length, 1);
  assert.equal(transport.opened[0].url, SOCKET_URL);
  // The platform binding carries the pin in standard padded base64, while the pinned transport takes
  // unpadded base64url (native PinnedTransport.validatePin).
  assert.match(f.verifiedBinding.tlsSpkiSha256B64, /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);
  assert.equal(transport.opened[0].spki, Buffer.from(f.pinBytes).toString("base64url"));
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

test("business store normalizes the platform TLS SPKI pin to the native base64url form", async () => {
  const f = fixture();
  const { store, transport } = makeStore(f);
  const result = await store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.equal(result.ok, true, JSON.stringify(result));
  const spki = transport.opened[0].spki;
  // The binding wire form is standard padded base64; the native pinned transport needs 43 base64url chars.
  assert.match(f.verifiedBinding.tlsSpkiSha256B64, /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);
  assert.match(spki, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(spki, Buffer.from(f.pinBytes).toString("base64url"));
  assert.notEqual(f.verifiedBinding.tlsSpkiSha256B64, spki, "the store must not pass the wire base64 form through");
  store.disconnect();
});

test("business store refuses an untrusted clock before it activates or opens a socket", async () => {
  const f = fixture();
  const { store, account, transport } = makeStore(f, { accountOptions: { trusted: false } });
  const result = await store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.deepEqual(result, { ok: false, error: "connection-unavailable", stage: "syncTime", code: "time-untrusted" });
  assert.deepEqual(account.calls, ["ensureBusinessTime"]);
  assert.equal(transport.opened.length, 0);
  assert.equal(store.getSnapshot().active, null);
});

test("business store refuses a missing, mismatched, or tampered producer binding", async () => {
  const f = fixture();
  const missing = makeStore(f, {
    accountOptions: { binding: async () => ({ ok: false, error: "resource/not-found", recoverable: true }) },
  });
  assert.deepEqual(await missing.store.connect({ hostId: HOST_ID, registrationId: f.registrationId }),
    { ok: false, error: "resource/not-found", recoverable: true, stage: "binding" });
  assert.deepEqual(missing.account.calls, ["ensureBusinessTime", "getBusinessBinding", "activate"]);
  assert.equal(missing.transport.opened.length, 0);

  // A descriptor for a different host cannot be bound to this subject: refused before opening a socket.
  const f2 = fixture();
  const mismatched = makeStore(f2, {
    accountOptions: { binding: async () => ({ ok: true, value: { ...f2.verifiedBinding, hostId: `h_${"9".repeat(32)}` } }) },
  });
  assert.deepEqual(await mismatched.store.connect({ hostId: HOST_ID, registrationId: f2.registrationId }),
    { ok: false, error: "binding-invalid", stage: "binding" });
  assert.deepEqual(mismatched.account.calls, ["ensureBusinessTime", "getBusinessBinding", "activate"]);
  assert.equal(mismatched.transport.opened.length, 0);

  // The id is derived from the subject tuple, so a producer cannot re-label the enrollment.
  const f3 = fixture();
  const tampered = makeStore(f3, {
    accountOptions: { binding: async () => ({ ok: true, value: { ...f3.verifiedBinding, bindingId: `b_${"9".repeat(32)}` } }) },
  });
  assert.deepEqual(await tampered.store.connect({ hostId: HOST_ID, registrationId: f3.registrationId }),
    { ok: false, error: "binding-invalid", stage: "binding" });
  assert.equal(tampered.transport.opened.length, 0);

  // An already-revoked/unknown enrollment is refused by the bridge handshake itself, so nothing is
  // accepted locally either (the store never persists a scope for a rejected connection).
  const f4 = fixture({ bindingResolvable: false });
  const revoked = makeStore(f4);
  assert.deepEqual(await revoked.store.connect({ hostId: HOST_ID, registrationId: f4.registrationId }),
    { ok: false, error: "connection-unavailable", stage: "handshake", code: "authority/unavailable" });
  assert.equal(revoked.account.diagnostics.at(-1).outcome, "failed");
  assert.ok(Object.hasOwn(revoked.account.diagnostics.at(-1).stages, "handshake"));
  assert.deepEqual(revoked.account.calls, ["ensureBusinessTime", "getBusinessBinding", "activate"]);
  assert.equal(revoked.store.getSnapshot().active, null);
});

test("business store never publishes active when a logout races the scope acceptance", async () => {
  const f = fixture();
  const { store, account } = makeStore(f, {
    // acceptScope succeeds, but by the time the store re-reads the scope the session is gone.
    accountOptions: { scopeOnGet: () => null },
  });
  const result = await store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.deepEqual(result, { ok: false, error: "connection-unavailable", stage: "acceptScope", code: "stale-generation" });
  assert.deepEqual(account.calls, ["ensureBusinessTime", "getBusinessBinding", "activate", "acceptScope"]);
  assert.equal(store.getSnapshot().active, null);
});

const ok = (value) => ({ ok: true, value });
const error = (code) => ({ ok: false, error: { code } });
const HISTORY = { records: [], hasMore: false };

test("authorized session lists and durable history survive a cold start without creating live business authority", async t => {
  const f = fixture({ shared: true });
  const account = fakeAccount(f);
  const owner = { ...account.getSession(), platformId: PLATFORM, platformOrigin: ORIGIN };
  const records = new Map();
  const storage = {
    get: async key => records.get(key) ?? null,
    set: async (key, value) => { records.set(key, value); },
    delete: async key => { records.delete(key); },
  };
  const recent = new PlatformRecentSessions(storage, () => f.now);
  await recent.init(owner);
  recent.confirmRegistration({ registrationId: f.registrationId, epoch: 1 });
  const { store, transport } = makeStore(f, { account, recent, rpc: async ({ method, args }) => {
    if (method === "host/info") return ok({ caps: ["session/list", "session/history", "workspace/list"] });
    if (method === "workspace/list") return ok({ items: [{ workspaceId: "W", title: "Workspace", sessionCount: 1 }] });
    if (method === "session/list") return ok({ items: [{ sessionId: "A", title: "Already opened", updatedAt: f.now - 1000, workspaceId: "W" },
      { sessionId: "B", title: "Never opened successfully" }] });
    if (method === "session/history") return args.sessionId === "A" ? ok({ hasMore: true, records: [{ type: "event", event: {
      type: "assistant/message", seq: 10, time: f.now, data: { content: "Durable answer" },
    } }] }) : error("resource/not-found");
    throw new Error(`Unexpected method ${method}`);
  } });
  t.after(() => store.disconnect());
  assert.equal((await store.connect({ hostId: HOST_ID, registrationId: f.registrationId, displayName: "Computer" })).ok, true);
  await store.loadCapabilities();
  await store.listSessions();
  assert.deepEqual(recent.getSnapshot().hosts[0].sessions, []);
  await store.openHistory("A");
  await assert.rejects(store.openHistory("B"));
  await new Promise(resolve => setImmediate(resolve));

  const restored = new PlatformRecentSessions(storage);
  await restored.init(owner);
  assert.equal(restored.getSnapshot().preferredHostId, HOST_ID);
  assert.deepEqual(restored.getSnapshot().hosts[0].sessions, [{
    sessionId: "A", title: "Already opened", updatedAt: f.now - 1000, openedAt: f.now, workspaceId: "W",
  }]);
  assert.deepEqual(restored.getSnapshot().hosts[0].sessionList, [{
    sessionId: "A", title: "Already opened", updatedAt: f.now - 1000, workspaceId: "W",
  }]);
  assert.deepEqual(restored.getSnapshot().hosts[0].workspaces, [{ workspaceId: "W", title: "Workspace", sessionCount: 1 }]);
  assert.deepEqual(restored.getHistory(HOST_ID, "A", f.verifiedBinding.bindingId), {
    savedAt: f.now, partial: true, messages: [{ role: "assistant", text: "Durable answer", time: f.now }],
  });
  const offlineStore = makeStore(f, { recent: restored }).store;
  assert.equal(offlineStore.getSnapshot().active, null);
  assert.equal(offlineStore.getSnapshot().sessions, null);
  await assert.rejects(offlineStore.openHistory("A"));

  transport.sockets[0].push({ t: "session/access/revoked", sessionId: "A" });
  assert.deepEqual(recent.getSnapshot().hosts[0].sessions, []);
  assert.deepEqual(recent.getSnapshot().hosts[0].sessionList, []);
  assert.equal(recent.getHistory(HOST_ID, "A"), null);
  restored.confirmRegistration({ registrationId: f.registrationId, epoch: 2 });
  assert.deepEqual(restored.getSnapshot().hosts, []);
  recent.setSession(null);
  await recent.retireLogin();
  assert.equal(records.size, 0);
});
test("subscribed cache follows accepted durable messages and excludes transient assistant chunks", async t => {
  const f = fixture({ shared: true });
  const account = fakeAccount(f);
  const owner = { ...account.getSession(), platformId: PLATFORM, platformOrigin: ORIGIN };
  const records = new Map();
  const storage = {
    get: async key => records.get(key) ?? null,
    set: async (key, value) => { records.set(key, value); },
    delete: async key => { records.delete(key); },
  };
  const recent = new PlatformRecentSessions(storage, () => f.now);
  await recent.init(owner);
  recent.confirmRegistration({ registrationId: f.registrationId, epoch: 1 });
  const user = { type: "user/message", seq: 1, time: f.now, data: { source: { kind: "user" }, content: "First prompt" } };
  const answer = { type: "assistant/message", seq: 2, time: f.now + 1, data: { content: "Committed answer" } };
  const { store, transport } = makeStore(f, { account, recent, rpc: async ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/subscribe"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "E" }] });
      case "session/subscribe": return ok({ subId: `sub-${args.sessionId}`, snapshot: args.sessionId === "E"
        ? { cursor: -1, records: [], hasMore: false, projections: {} } : {
        cursor: 1, records: [{ type: "event", event: user }], hasMore: false, projections: { inbox: "pending" },
      } });
      case "session/unsubscribe": return ok({});
      default: throw new Error(method);
    }
  } });
  t.after(() => store.disconnect());
  assert.equal((await store.connect({ hostId: HOST_ID, registrationId: f.registrationId })).ok, true);
  await store.loadCapabilities();
  await store.listSessions();
  await store.openHistory("S");
  const history = () => recent.getHistory(HOST_ID, "S");
  assert.deepEqual(history().messages, [{ role: "user", text: "First prompt", time: f.now }]);

  const push = transport.sockets[0].push;
  const envelope = { subId: "sub-S", sessionId: "S" };
  push({ ...envelope, t: "assistant", frame: { type: "chunk", text: "Transient text" } });
  push({ ...envelope, t: "event", subId: "wrong-sub", seq: 2, event: answer });
  assert.equal(history().messages.length, 1);
  push({ ...envelope, t: "event", seq: 2, event: answer, truncated: true });
  assert.deepEqual(history(), { savedAt: f.now, partial: true, messages: [
    { role: "user", text: "First prompt", time: f.now },
    { role: "assistant", text: "Committed answer", time: f.now + 1, truncated: true, truncatedBy: "source" },
  ] });
  push({ ...envelope, t: "event", seq: 99, event: { ...answer, seq: 99, data: { content: "Gap text" } } });
  assert.equal(history().messages.length, 2);
  await store.openHistory("E");
  assert.deepEqual(recent.getHistory(HOST_ID, "E"), { savedAt: f.now, partial: false, messages: [] });
  push({ t: "event", subId: "sub-E", sessionId: "E", seq: 0, event: { ...user, seq: 0 } });
  store.disconnect();
  await new Promise(resolve => setImmediate(resolve));

  const restored = new PlatformRecentSessions(storage);
  await restored.init(owner);
  assert.deepEqual(restored.getHistory(HOST_ID, "S"), history());
  assert.deepEqual(restored.getHistory(HOST_ID, "E").messages, [{ role: "user", text: "First prompt", time: f.now }]);
});

const operationId = /^bop_[A-Za-z0-9_-]{21}[AQgw]$/;

async function connectShared(t, f, options) {
  const result = makeStore(f, options);
  t.after(() => result.store.disconnect());
  const connected = await result.store.connect({ hostId: HOST_ID, registrationId: f.registrationId });
  assert.deepEqual(connected, { ok: true }, result.transport.sockets[0]?.error);
  assert.equal(result.store.getSnapshot().mode, "shared");
  await result.store.loadCapabilities();
  await result.store.listSessions();
  return result;
}

test("first-send creates in an empty workspace and sends before the new session appears in the list", async (t) => {
  const f = fixture({ shared: true });
  const requests = [];
  const items = [{ sessionId: "one", workspaceId: "used" }, { sessionId: "unassigned" }];
  let created;
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    requests.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: ["workspace/list", "session/list", "session/history", "session/create", "session/send"] });
      case "workspace/list": return ok({ items: [
        { workspaceId: "used", title: "One", sessionCount: 1 },
        { workspaceId: "empty", title: "Two", sessionCount: items.filter((row) => row.workspaceId === "empty").length },
      ] });
      case "session/list": return ok({ items });
      case "session/create": created = { sessionId: "new", workspaceId: args.workspaceId }; return ok({ sessionId: created.sessionId });
      case "session/history": return ok(HISTORY);
      case "session/send":
        assert.equal(args.sessionId, created.sessionId);
        items.push(created);
        return ok({ accepted: true });
    }
  } });
  assert.equal(store.getSnapshot().workspaces[1].sessionCount, 0);
  store.selectWorkspace("used");
  assert.deepEqual(visiblePlatformSessions(store.getSnapshot()).map((row) => row.sessionId), ["one"]);
  await store.openHistory("one");
  store.selectWorkspace("empty");
  assert.equal(store.getSnapshot().sessionId, null);
  assert.deepEqual(visiblePlatformSessions(store.getSnapshot()), []);
  assert.throws(() => store.selectWorkspace("missing"), { code: "permission/denied" });
  await assert.rejects(store.sendFirstMessage("  "), { code: "permission/denied" });
  assert.deepEqual(requests.filter(({ args }) => args.operationId), []);
  assert.equal(await store.sendFirstMessage(" hello "), "opened");
  const fromCreate = requests.findIndex(({ method }) => method === "session/create");
  assert.deepEqual(requests.slice(fromCreate).map(({ method }) => method), [
    "session/create", "session/send", "session/list", "workspace/list", "session/history",
  ]);
  const writes = requests.filter(({ args }) => args.operationId);
  assert.deepEqual(writes.map((r) => r.method), ["session/create", "session/send"]);
  assert.deepEqual(writes[0].args, { workspaceId: "empty", operationId: writes[0].args.operationId });
  assert.equal(writes[1].args.sessionId, "new");
  assert.deepEqual(writes[1].args.content, [{ type: "text", text: "hello" }]);
  assert.equal(store.getSnapshot().sessionId, "new");
  assert.equal(store.getSnapshot().workspaces[1].sessionCount, 1);
  store.selectWorkspace(null);
  assert.equal(visiblePlatformSessions(store.getSnapshot()).length, 3);
  store.disconnect();
  assert.equal(store.getSnapshot().workspaces, null);
  await assert.rejects(store.sendFirstMessage("offline"), { code: "authority/unavailable" });
});

test("an accepted ungrouped first message stays sent when the session list refresh fails", async (t) => {
  const requests = [];
  let accepted = false;
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    requests.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/create", "session/send"] });
      case "session/list": return accepted ? error("authority/unavailable") : ok({ items: [] });
      case "session/create": return ok({ sessionId: "new" });
      case "session/send": accepted = true; return ok({ accepted: true });
    }
  } });
  assert.equal(await store.sendFirstMessage("first message"), "sent");
  const writes = requests.filter(({ args }) => args.operationId);
  assert.deepEqual(writes.map(({ method }) => method), ["session/create", "session/send"]);
  assert.equal(writes[0].args.allowUngrouped, true);
  assert.equal(writes[1].args.sessionId, "new");
  assert.equal(store.getSnapshot().sessionId, null);
});

test("changing workspace while creation is in flight prevents the first message from sending", async (t) => {
  const creating = Promise.withResolvers();
  const created = Promise.withResolvers();
  const methods = [];
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method }) => {
    methods.push(method);
    switch (method) {
      case "host/info": return ok({ caps: ["workspace/list", "session/list", "session/history", "session/create", "session/send"] });
      case "workspace/list": return ok({ items: [{ workspaceId: "A", title: "A", sessionCount: 0 }] });
      case "session/list": return ok({ items: [] });
      case "session/create": creating.resolve(); return created.promise;
    }
  } });
  store.selectWorkspace("A");
  const stopped = assert.rejects(store.sendFirstMessage("scoped text"), { code: "resource/not-found" });
  await creating.promise;
  store.selectWorkspace(null);
  created.resolve(ok({ sessionId: "new" }));
  await stopped;
  assert.equal(methods.includes("session/send"), false);
  assert.equal(store.getSnapshot().sessionId, null);
});

test("flat hosts keep ungrouped creation and send no unavailable workspace or message requests", async (t) => {
  const calls = [];
  let caps = ["session/list", "session/create"];
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    calls.push({ method, args });
    if (method === "host/info") return ok({ caps });
    if (method === "session/create") return ok({ sessionId: "ungrouped" });
    return ok({ items: [] });
  } });
  assert.equal(store.getSnapshot().workspaces, null);
  assert.throws(() => store.selectWorkspace("workspace"), { code: "permission/denied" });
  await assert.rejects(store.sendFirstMessage("text"), { code: "permission/denied" });
  assert.equal(await store.createSession(), "ungrouped");
  assert.equal(calls.at(-1).args.allowUngrouped, true);
  caps = [];
  await store.loadCapabilities();
  await store.listSessions();
  assert.equal(store.getSnapshot().canCreate, false);
  await assert.rejects(store.createSession(), { code: "permission/denied" });
  assert.deepEqual(calls.map(({ method }) => method), ["host/info", "session/list", "session/create", "host/info"]);
});

test("shared owner uses revision and a canonical original operation ID for sharing, create and fork", async (t) => {
  const f = fixture({ shared: true });
  const recipient = id("acc_");
  const requests = [];
  const view = { sessionId: "S", ownerAccountId: f.accountId, sharedWith: [], accessRevision: 2, canManageSharing: true };
  let saveError;
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    requests.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/access/v1", "session/create", "session/fork"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/history": return ok(HISTORY);
      case "session/access/get": return ok(view);
      case "session/access/set": return saveError ? error(saveError) : ok({ ...view, sharedWith: [recipient], accessRevision: 3 });
      case "session/create": return ok({ sessionId: "N" });
      case "session/fork": return ok({ sessionId: "F" });
    }
  } });
  await store.openHistory("S");
  assert.deepEqual(await store.getSessionAccess(), view);
  await assert.rejects(store.setSessionAccess([recipient], 1), { code: "revision/conflict" });
  assert.equal(requests.filter(({ method }) => method === "session/access/set").length, 0);
  assert.equal((await store.setSessionAccess([recipient], 2)).accessRevision, 3);
  assert.deepEqual(store.getSnapshot().access.sharedWith, [recipient]);
  saveError = "authority/unavailable";
  await assert.rejects(store.setSessionAccess([], 3), { code: "authority/unavailable" });
  assert.equal(store.getSnapshot().access.accessRevision, 3);
  assert.equal(await store.createSession(), "N");
  assert.equal(await store.forkSession("S"), "F");
  const writes = requests.filter(({ args }) => args.operationId);
  assert.equal(writes.length, 4);
  for (const { args } of writes) assert.match(args.operationId, operationId);
  assert.equal(new Set(writes.map(({ args }) => args.operationId)).size, writes.length);
  assert.deepEqual(writes[0].args, { sessionId: "S", sharedWith: [recipient], expectedRevision: 2, operationId: writes[0].args.operationId });
  assert.deepEqual(writes[3].args, { sessionId: "S", operationId: writes[3].args.operationId });
});

test("a historical fork sends the exact inclusive seq and requires the chat selection", async (t) => {
  const writes = [];
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/fork"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "other" }] });
      case "session/history": return ok(HISTORY);
      case "session/fork": writes.push(args); return ok({ sessionId: "F" });
    }
  } });
  await store.openHistory("S");
  await assert.rejects(store.forkSession("other", "chat", 7), { code: "resource/not-found" });
  for (const invalid of [-1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(store.forkSession("S", "chat", invalid), { code: "protocol/bad-frame" });
  }
  assert.equal(await store.forkSession("S", "chat", 7), "F");
  assert.equal(await store.forkSession("S", "chat", 0), "F");
  assert.equal(writes.length, 2);
  for (const [index, atSeq] of [7, 0].entries()) {
    assert.match(writes[index].operationId, operationId);
    assert.deepEqual(writes[index], { sessionId: "S", atSeq, operationId: writes[index].operationId });
  }
});

test("recipient revoke gates live and replay notifications, pending, and late file results, while other sessions stay active", async (t) => {
  const f = fixture({ shared: true });
  const owner = id("acc_");
  const pending = (sessionId) => ({ sessionId, pendingId: `pending-${sessionId}`, kind: "approval", answerable: true,
    toolName: "fixture", agentId: "agent", createdAt: f.now });
  const file = { name: "preview.txt", kind: "text", previewable: true, inWorkspace: true, seq: 1, index: 0 };
  let releaseRead, startRead, releasePending, holdPending = false;
  const reading = new Promise((resolve) => { startRead = resolve; });
  const recorded = [];
  const retired = [];
  const event = (sessionId, seq) => ({ sessionId, id: `event-${seq}`, cursor: { hostBootId: "fixture-boot", seq }, kind: "session/turn-ended", seq, turn: 0, at: f.now, outcome: "succeeded", reason: "done" });
  const notifications = {
    bindScope: async () => true,
    unbindScope: async () => {},
    retireSession: async (scope, fence, sessionId) => { retired.push([scope.accountId, fence.connectionGeneration, sessionId]); },
    record: async (record, scope, fence, alert) => { recorded.push([scope.accountId, fence.connectionGeneration, record.sessionId, alert]); },
  };
  const both = [{ sessionId: "S" }, { sessionId: "T" }];
  const { store, transport } = await connectShared(t, f, { notifications, rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/access/v1", "file", "pending/list", "notification/subscribe"] });
      case "session/list": return ok({ items: both });
      case "session/history": return ok(HISTORY);
      case "session/access/get": return ok({ sessionId: args.sessionId, ownerAccountId: owner, sharedWith: [f.accountId], accessRevision: 3, canManageSharing: false });
      case "pending/list": return holdPending ? new Promise((resolve) => { releasePending = resolve; }) : ok({ items: [pending("S"), pending("T")] });
      case "notification/subscribe": return ok({ events: [event("S", 1), event("T", 2)] });
      case "file/list": return ok({ sessionId: args.sessionId, items: [file], truncated: true });
      case "file/stat": return ok({ ...file, version: "v1" });
      case "file/read": return new Promise((resolve) => { releaseRead = resolve; startRead(); });
    }
  } });
  await store.openHistory("S");
  await store.refreshPending();
  await store.subscribeNotifications();
  const active = store.getSnapshot().active;
  assert.equal((await store.getSessionAccess()).canManageSharing, false);
  await assert.rejects(store.setSessionAccess([], 3), { code: "permission/denied" });
  await store.loadFiles();
  const read = assert.rejects(store.previewText(file), { code: "resource/not-found" });
  await reading;
  holdPending = true;
  const latePending = store.refreshPending();
  const push = transport.sockets[0].push;
  push({ t: "notification/event", event: event("S", 3) });
  push({ t: "session/access/revoked", sessionId: "S" });
  push({ t: "notification/event", event: event("S", 4) });
  push({ t: "notification/event", event: event("T", 5) });
  releaseRead(ok({ kind: "text", offset: 0, version: "v1", eof: true, length: 6, data: "c2VjcmV0" }));
  await read;
  releasePending(ok({ items: [pending("S"), pending("T")] }));
  await latePending;
  await store.listSessions();
  assert.equal(store.getSnapshot().active, active);
  assert.equal(store.getSnapshot().accessLost, true);
  for (const key of ["sessionId", "access", "history", "files", "preview"]) assert.equal(store.getSnapshot()[key], null);
  assert.equal(store.getSnapshot().filesTruncated, false);
  assert.deepEqual(store.getSnapshot().sessions.map(({ sessionId }) => sessionId), ["T"]);
  assert.deepEqual(store.getSnapshot().pending.map(({ sessionId }) => sessionId), ["T"]);
  assert.deepEqual(retired, [[f.accountId, active.connectionGeneration, "S"]]);
  assert.deepEqual(recorded.map(([, , sessionId, alert]) => [sessionId, alert]), [["S", false], ["T", false], ["T", true]]);
  await store.openHistory("T");
  assert.deepEqual(store.getSnapshot().history, HISTORY);
  assert.equal(store.getSnapshot().accessLost, false);
});

test("an exclusive host's not-found reply never retires a listed session", async (t) => {
  const f = fixture();
  const { store } = makeStore(f, { rpc: ({ method }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/access/v1"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/history": return ok(HISTORY);
      case "session/access/get": return error("resource/not-found");
    }
  } });
  t.after(() => store.disconnect());
  assert.equal((await store.connect({ hostId: HOST_ID, registrationId: f.registrationId })).ok, true);
  assert.equal(store.getSnapshot().mode, "exclusive");
  await store.loadCapabilities();
  await store.listSessions();
  await store.openHistory("S");
  await assert.rejects(store.getSessionAccess(), { code: "resource/not-found" });
  assert.equal(store.getSnapshot().accessLost, false);
  assert.equal(store.getSnapshot().sessionId, "S");
  await store.listSessions();
  assert.deepEqual(store.getSnapshot().sessions.map(({ sessionId }) => sessionId), ["S", "T"]);
});

test("regrant on the same store cannot publish a history response from the retired connection", async (t) => {
  const f = fixture({ shared: true });
  let oldRequest;
  let awaitHistory;
  const historyRequested = new Promise((resolve) => { awaitHistory = resolve; });
  const oldHistory = { records: [], hasMore: true };
  const { store, transport } = await connectShared(t, f, { rpc: (frame) => {
    switch (frame.method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/access/v1"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/history":
        if (frame.args.sessionId !== "S" || transport.sockets.length > 1) return ok(HISTORY);
        oldRequest = frame.id;
        awaitHistory();
        // The test delivers the reply independently of this transport handler.
        return new Promise(() => {});
    }
  } });
  const oldActive = store.getSnapshot().active;
  const late = assert.rejects(store.openHistory("S"), { code: "resource/not-found" });
  await historyRequested;
  const oldSocket = transport.sockets[0];
  oldSocket.push({ t: "res", id: oldRequest, ...ok(oldHistory) });
  oldSocket.push({ t: "session/access/revoked", sessionId: "S" });
  await late;
  assert.equal(store.getSnapshot().history, null);
  await assert.rejects(store.openHistory("S"), { code: "resource/not-found" });
  await store.openHistory("T");
  assert.deepEqual(store.getSnapshot().history, HISTORY);

  store.disconnect();
  assert.deepEqual(await store.connect({ hostId: HOST_ID, registrationId: f.registrationId }), { ok: true });
  assert.notEqual(store.getSnapshot().active.connectionGeneration, oldActive.connectionGeneration);
  await store.loadCapabilities();
  await store.listSessions();
  await store.openHistory("S");
  oldSocket.push({ t: "res", id: oldRequest, ...ok(oldHistory) });
  oldSocket.push({ t: "session/access/revoked", sessionId: "S" });
  assert.equal(store.getSnapshot().sessionId, "S");
  assert.deepEqual(store.getSnapshot().history, HISTORY);
});

test("live questions and closure take precedence over pending reconciliation and revocation fences old cards", async (t) => {
  const f = fixture({ shared: true });
  const answers = [{ id: "choice", selected: ["Yes"] }];
  const question = (sessionId, pendingId) => ({ t: "question/request", sessionId, pendingId, agentId: "agent", callId: "call",
    phase: "open", answerPath: "answer", questions: [{ id: "choice", question: "Proceed?", options: [{ label: "Yes" }] }],
    createdAt: f.now, answerable: true });
  const requests = [];
  let finishList;
  const { store, transport } = await connectShared(t, f, { rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "pending/list", "question"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/history": return ok(HISTORY);
      case "pending/list": return new Promise((resolve) => { finishList = resolve; });
      case "question/respond": requests.push(args); return ok({ submitted: true, settleState: "settled" });
    }
  } });
  await store.openHistory("S");
  const loading = store.refreshPending();
  await Promise.resolve();
  const push = transport.sockets[0].push;
  push(question("S", "current"));
  push({ t: "interaction/closed", kind: "question", pendingId: "closed" });
  finishList(ok({ items: [{ ...question("S", "closed"), kind: "question" }] }));
  await loading;
  assert.deepEqual(store.getSnapshot().pending.map((row) => row.pendingId), ["current"]);
  await store.respondPending("S", "current", { kind: "question", answers });
  assert.deepEqual(requests, [{ sessionId: "S", pendingId: "current", answers, operationId: requests[0].operationId }]);
  assert.match(requests[0].operationId, /^bop_[A-Za-z0-9_-]{22}$/);
  push(question("S", "stale"));
  push(question("T", "other"));
  push({ t: "session/access/revoked", sessionId: "S" });
  await assert.rejects(store.respondPending("S", "stale", { kind: "question", answers }), { code: "resource/not-found" });
  assert.deepEqual(store.getSnapshot().pending.map((row) => row.pendingId), ["other"]);
  assert.equal(requests.length, 1);
});

test("same account reconnect carries a notification checkpoint and silently recovers eligible events", async (t) => {
  const f = fixture({ shared: true });
  const event = (sessionId, seq) => ({ id: `event-${seq}`, sessionId, cursor: { hostBootId: "boot", seq }, kind: "session/turn-ended",
    turn: 1, seq, outcome: "succeeded", at: f.now, reason: "completed" });
  const calls = [], records = [];
  let disconnected = false;
  const notifications = {
    bindScope: async () => true, unbindScope: async () => {}, retireSession: async () => {},
    record: async (row, scope, fence, alert) => records.push([row.sessionId, alert, fence.connectionGeneration]),
  };
  const { store } = await connectShared(t, f, { notifications, rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "notification/subscribe"] });
      case "session/list": return ok({ items: disconnected ? [{ sessionId: "T" }] : [{ sessionId: "S" }, { sessionId: "T" }] });
      case "notification/subscribe":
        calls.push(args);
        return disconnected ? ok({ cursor: { hostBootId: "boot", seq: 12 }, events: [event("S", 11), event("T", 12)], reset: false })
          : ok({ cursor: { hostBootId: "boot", seq: 10 }, events: [], reset: true });
    }
  } });
  await store.subscribeNotifications();
  store.disconnect();
  disconnected = true;
  assert.deepEqual(await store.connect({ hostId: HOST_ID, registrationId: f.registrationId }), { ok: true });
  await store.loadCapabilities();
  await store.listSessions();
  await store.subscribeNotifications();
  assert.deepEqual(calls, [{}, { cursor: { hostBootId: "boot", seq: 10 } }]);
  assert.deepEqual(records, [["T", false, 2]]);
});

test("cold notification opens only after the real handshake and matching shared access revision", async (t) => {
  const f = fixture({ shared: true });
  const scope = { schemaVersion: 1, accountId: f.accountId, hostId: HOST_ID, registrationId: f.registrationId, bindingId: f.bindingId };
  const target = { scope, fence: { bootId: "prior-process", connectionGeneration: 1, taskGeneration: 0 },
    sessionId: "S", accessRevision: 2, expiresAt: Date.now() + 60_000 };
  let allowed = true;
  let revision = 2;
  let reads = 0;
  const clients = [];
  const create = () => {
    const instance = makeStore(f, { accountOptions: { initialScope: scope }, rpc: ({ method, args }) => {
      switch (method) {
        case "host/info": return ok({ caps: ["session/list", "session/history", "session/access/v1"] });
        case "session/list": return ok({ items: allowed ? [{ sessionId: "S" }] : [] });
        case "session/access/get": return ok({ sessionId: args.sessionId, ownerAccountId: alternateOwner, sharedWith: [f.accountId], accessRevision: revision, canManageSharing: false });
        case "session/history": reads++; return ok(HISTORY);
      }
    } });
    clients.push(instance);
    return instance;
  };
  const alternateOwner = id("acc_");
  t.after(() => clients.forEach(({ store }) => store.disconnect()));
  const matching = create();
  assert.equal(await matching.store.openFromNotification(target, () => true), matching.store.getSnapshot().active);
  assert.equal(matching.store.getSnapshot().sessionId, "S");
  assert.deepEqual(matching.account.calls, ["ensureBusinessTime", "getBusinessBinding", "activate", "acceptScope"]);
  const warm = matching.store.getSnapshot().active;
  assert.equal(await matching.store.openFromNotification({ ...target, fence: warm }, () => true), warm);
  assert.equal(await matching.store.openFromNotification(target, () => true), undefined);
  assert.equal(matching.transport.sockets.length, 1);
  revision = 3;
  assert.equal(await create().store.openFromNotification(target, () => true), undefined, "old token after regrant");
  allowed = false;
  assert.equal(await create().store.openFromNotification(target, () => true), undefined, "session no longer listed");
  const stale = create();
  assert.equal(await stale.store.openFromNotification({ ...target, scope: { ...scope, accountId: alternateOwner } }, () => true), undefined);
  assert.equal(await stale.store.openFromNotification({ ...target, fence: { ...target.fence, bootId: "boot-1" } }, () => true), undefined);
  assert.equal(await stale.store.openFromNotification({ ...target, expiresAt: Date.now() - 1 }, () => true), undefined);
  assert.equal(stale.transport.sockets.length, 0);
  assert.equal(reads, 2);
});

test("ordinary session follow and full file/PDF reads keep exact session and version boundaries", async (t) => {
  const f = fixture({ shared: true });
  const pdf = { name: "report.pdf", kind: "binary", inWorkspace: true, seq: 1, index: 0 };
  const office = { ...pdf, name: "memo.docx", index: 1 };
  const files = [pdf, office];
  const requests = [];
  let afterWindow;
  const { store, transport } = await connectShared(t, f, { rpc: ({ method, args }) => {
    requests.push({ method, args });
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/subscribe", "file", "file/preview"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/subscribe": return ok({ subId: `sub-${args.sessionId}`, snapshot: { ...HISTORY, cursor: 1, projections: {} } });
      case "session/unsubscribe": return ok({});
      case "file/list": return ok({ sessionId: args.sessionId, items: files, truncated: false });
      case "file/stat": return ok({ ...files[args.target.index], version: "source-v1", bytes: 6 });
      case "file/read": return ok({ kind: "binary", offset: args.offset, length: 3, bytes: 6,
        data: args.offset === 0 ? "YWJj" : "ZGVm", version: "source-v1", eof: args.offset === 3 });
      case "file/preview/stat": return ok({ name: "memo.pdf", bytes: 3, version: "pdf-v1", sourceVersion: "source-v1", missingFonts: [] });
      case "file/preview/read": return afterWindow ? afterWindow() : ok({ offset: 0, length: 3, bytes: 3, data: "cGRm", version: "pdf-v1", sourceVersion: "source-v1", eof: true });
    }
  } });
  const push = transport.sockets[0].push;
  const live = (sessionId, subId, seq) => push({ t: "event", seq, sessionId, subId, event: { type: "assistant message", seq, time: f.now, data: {} } });
  await store.openHistory("S");
  assert.equal(store.getSnapshot().following, true);
  live("S", "sub-S", 2);
  live("S", "sub-S", 2);
  live("T", "sub-S", 3);
  assert.deepEqual(store.getSnapshot().history.records.map((row) => row.event.seq), [2]);
  await store.loadFiles();
  await store.readFile(pdf, "download");
  assert.equal(Buffer.from(store.getSnapshot().fileBytes.bytes).toString(), "abcdef");
  assert.equal(store.getSnapshot().fileBytes.derived, undefined);
  assert.deepEqual(requests.filter(({ method }) => method === "file/read").map(({ args }) => [args.target.seq, args.offset, args.purpose, args.expectedVersion]),
    [[1, 0, "download", "source-v1"], [1, 3, "download", "source-v1"]]);
  await store.readFile(pdf, "pdf");
  assert.equal(Buffer.from(store.getSnapshot().fileBytes.bytes).toString(), "abcdef");
  assert.equal(store.getSnapshot().fileBytes.derived, undefined);
  await store.readFile(office, "pdf");
  assert.equal(Buffer.from(store.getSnapshot().fileBytes.bytes).toString(), "pdf");
  assert.equal(store.getSnapshot().fileBytes.derived, true);
  assert.deepEqual(requests.find(({ method }) => method === "file/preview/read").args, {
    sessionId: "S", target: { seq: 1, index: 1 }, format: "pdf", expectedVersion: "pdf-v1", expectedSourceVersion: "source-v1", offset: 0, length: 3,
  });
  afterWindow = () => {
    push({ t: "session/access/revoked", sessionId: "S" });
    return ok({ offset: 0, length: 3, bytes: 3, data: "cGRm", version: "pdf-v1", sourceVersion: "source-v1", eof: true });
  };
  await assert.rejects(store.readFile(office, "pdf"), { code: "resource/not-found" });
  assert.equal(store.getSnapshot().fileBytes, null);
  assert.equal(store.getSnapshot().following, false);
  await store.openHistory("T");
  live("S", "sub-S", 4);
  live("T", "sub-T", 2);
  assert.deepEqual(store.getSnapshot().history.records.map((row) => row.event.seq), [2]);
});


test("historical deliverable opens by stat with no list, an empty list, or a truncated list", async (t) => {
  const f = fixture({ shared: true });
  const note = { name: "notes.md", kind: "text", inWorkspace: true, seq: 4, index: 0 };
  const image = { name: "shot.png", kind: "binary", inWorkspace: true, seq: 4, index: 1 };
  const archive = { name: "bundle.zip", kind: "binary", inWorkspace: true, seq: 4, index: 2 };
  const huge = { name: "huge.md", kind: "text", inWorkspace: true, seq: 4, index: 3 };
  const files = [note, image, archive, huge];
  const markdown = Buffer.from("# Hi\n".repeat(60_000));
  const png = Buffer.from("png!");
  const requests = [];
  let listing = { items: [], truncated: false };
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    requests.push({ method, args });
    const item = files.find((file) => file.index === args.target?.index) ?? note;
    const body = item.name === "shot.png" ? png : markdown;
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "session/subscribe", "file", "file/preview", "file/resource"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/subscribe": return ok({ subId: "sub-S", snapshot: { ...HISTORY, cursor: 1, projections: {} } });
      case "session/unsubscribe": return ok({});
      case "file/list": return ok({ sessionId: args.sessionId, ...listing });
      case "file/stat": return ok({ ...item, version: "source-v1", bytes: item.name === "huge.md" ? 9 * 1024 * 1024 : body.length });
      case "file/read": {
        const slice = body.subarray(args.offset, args.offset + args.length);
        return ok({ kind: item.kind, offset: args.offset, length: slice.length, bytes: body.length,
          data: slice.toString("base64"), version: "source-v1", eof: args.offset + slice.length === body.length });
      }
      case "file/resource/stat": return ok({ name: "a.png", bytes: png.length, version: "res-v1", sourceVersion: "source-v1" });
      case "file/resource/read": return ok({ offset: args.offset, length: png.length, bytes: png.length,
        data: png.toString("base64"), version: "res-v1", sourceVersion: "source-v1", eof: true });
      case "file/resource/abort": return ok({});
    }
  } });
  await store.openHistory("S");
  for (const list of [null, { items: [], truncated: false }, { items: [{ ...note, seq: 19 }], truncated: true }, { items: [], truncated: true }]) {
    if (list !== null) {
      listing = list;
      await store.loadFiles();
      assert.deepEqual(store.getSnapshot().files, list.items);
      assert.equal(store.getSnapshot().filesTruncated, list.truncated);
    }
    const before = requests.length;
    await store.readFile(note);
    assert.deepEqual(requests[before], { method: "file/stat", args: { sessionId: "S", target: { seq: 4, index: 0 } } });
    const windows = requests.slice(before + 1);
    assert.equal(windows.length, 2);
    for (const [index, { method, args }] of windows.entries()) {
      assert.equal(method, "file/read");
      assert.deepEqual(args, { sessionId: "S", target: { seq: 4, index: 0 }, offset: index * 256 * 1024,
        length: 256 * 1024, purpose: "download", expectedVersion: "source-v1" });
    }
    const viewed = store.getSnapshot().fileBytes;
    assert.equal(viewed.mode, "markdown");
    assert.deepEqual(Buffer.from(viewed.bytes), markdown);
    assert.equal(viewed.sourceVersion, "source-v1");
    assert.deepEqual(viewed.target, { seq: 4, index: 0 });
  }
  const loaded = await store.readPreviewResources(["images/a b.png"]);
  assert.equal(loaded["images/a b.png"].mime, "image/png");
  assert.equal(Buffer.from(loaded["images/a b.png"].base64, "base64").toString(), "png!");
  assert.equal(requests.find((entry) => entry.method === "file/resource/stat").args.relativePath, "images/a%20b.png");
  assert.equal(requests.find((entry) => entry.method === "file/resource/stat").args.expectedSourceVersion, "source-v1");
  await assert.rejects(store.readPreviewResources(["../secret.png"]), { code: "permission/denied" });
  const readsBefore = requests.filter((entry) => entry.method === "file/read").length;
  await assert.rejects(store.readFile(archive), { code: "file/preview-unsupported" });
  await assert.rejects(store.readFile(huge), { code: "file/preview-too-large" });
  assert.equal(requests.filter((entry) => entry.method === "file/read").length, readsBefore);
  await store.readFile(archive, "download");
  assert.equal(store.getSnapshot().fileBytes.mode, "download");
  assert.deepEqual(Buffer.from(store.getSnapshot().fileBytes.bytes), markdown);
  await store.readFile(image);
  assert.equal(store.getSnapshot().fileBytes.mode, "image");
  assert.equal(Buffer.from(store.getSnapshot().fileBytes.bytes).toString(), "png!");
});

test("historical deliverable fails closed on unavailable sources, workspace, versions, and session authority", async (t) => {
  const f = fixture({ shared: true });
  const target = { seq: 12, index: 0 };
  const available = { name: "note.md", kind: "text", inWorkspace: true, bytes: 6, version: "v1" };
  let stat = ok(available);
  let readResult = () => error("file/not-found");
  let stats = 0;
  let reads = 0;
  const { store } = await connectShared(t, f, { rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "file"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/history": return ok(HISTORY);
      case "file/stat": stats++; return stat;
      case "file/read": reads++; return readResult(args);
    }
  } });
  await store.openHistory("S");
  for (const invalid of [{ seq: -1, index: 0 }, { seq: 1, index: 0.5 }, { seq: Number.MAX_SAFE_INTEGER + 1, index: 0 }]) {
    await assert.rejects(store.readFile(invalid), { code: "request/invalid" });
  }
  assert.equal(stats, 0);
  for (const [reply, code] of [
    [error("file/not-found"), "file/not-found"],
    [ok({ absent: true }), "file/not-found"],
    [error("file/not-regular-file"), "file/not-regular-file"],
    [ok({ ...available, inWorkspace: false }), "file/workspace-unverified"],
    [ok({ name: "note.md", kind: "text", bytes: 6, version: "v1" }), "file/workspace-unverified"],
    [ok({ name: "note.md", kind: "text", inWorkspace: true, bytes: 6 }), "file/unavailable"],
    [ok({ ...available, bytes: 65 * 1024 * 1024 }), "file/too-large"],
  ]) {
    stat = reply;
    await assert.rejects(store.readFile(target), { code });
    assert.equal(store.getSnapshot().fileBytes, null);
  }
  assert.equal(reads, 0);
  stat = ok(available);
  await assert.rejects(store.readFile(target), { code: "file/not-found" }, "source moved after stat");
  readResult = ({ offset }) => ok({ offset, length: 3, bytes: 6, data: "YWJj", kind: "text",
    version: offset === 0 ? "v1" : "v2", eof: offset === 3 });
  await assert.rejects(store.readFile(target), { code: "file/conflict" });
  assert.equal(reads, 3);
  assert.equal(store.getSnapshot().fileBytes, null);
  stat = error("resource/not-found");
  await assert.rejects(store.readFile(target), { code: "resource/not-found" });
  assert.equal(store.getSnapshot().accessLost, true);
  assert.deepEqual(store.getSnapshot().sessions, [{ sessionId: "T" }]);
});

test("an exclusive host previews a deliverable outside the session workspace", async (t) => {
  const f = fixture();
  const outside = { name: "note.md", kind: "text", inWorkspace: false, previewable: true, bytes: 6, version: "v1" };
  const { store } = makeStore(f, { rpc: ({ method, args }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "file"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }] });
      case "session/history": return ok(HISTORY);
      case "file/stat": return ok(outside);
      case "file/read": return ok({ offset: args.offset, length: 6, bytes: 6, data: "YWJjZGVm", kind: "text", version: "v1", eof: true });
    }
  } });
  t.after(() => store.disconnect());
  assert.equal((await store.connect({ hostId: HOST_ID, registrationId: f.registrationId })).ok, true);
  await store.loadCapabilities();
  await store.listSessions();
  await store.openHistory("S");
  await store.previewText({ seq: 1, index: 0 });
  assert.equal(store.getSnapshot().preview.text, "abcdef");
});

test("historical deliverable discards late windows after sheet close, session switch, and disconnect", async (t) => {
  const f = fixture({ shared: true });
  const target = { seq: 12, index: 0 };
  let start;
  const { store } = await connectShared(t, f, { rpc: ({ method }) => {
    switch (method) {
      case "host/info": return ok({ caps: ["session/list", "session/history", "file"] });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/history": return ok(HISTORY);
      case "file/stat": return ok({ name: "note.md", kind: "text", inWorkspace: true, bytes: 3, version: "v1" });
      case "file/read": return new Promise((resolve) => start(resolve));
      case "file/read/abort": return ok({});
    }
  } });
  await store.openHistory("S");
  for (const [retire, expectedCode, sessionId] of [
    [() => store.closeFile(), "resource/not-found", "S"],
    [() => store.openHistory("T"), "resource/not-found", "T"],
    [() => store.disconnect(), "authority/unavailable", null],
  ]) {
    const reading = new Promise((resolve) => { start = resolve; });
    const failed = assert.rejects(store.readFile(target), { code: expectedCode });
    const release = await reading;
    await retire();
    release(ok({ offset: 0, length: 3, bytes: 3, data: "YWJj", kind: "text", version: "v1", eof: true }));
    await failed;
    assert.equal(store.getSnapshot().sessionId, sessionId);
    assert.equal(store.getSnapshot().fileBytes, null);
    assert.equal(store.getSnapshot().accessLost, false);
  }
});

test("platform dial failures preserve only allowlisted native codes", async () => {
  for (const [nativeCode, code] of [["ERR_TLS_PIN_MISMATCH", "ERR_TLS_PIN_MISMATCH"], ["secret-account", "authority/unavailable"]]) {
    const f = fixture();
    const transport = fakeTransport(f);
    transport.openSocket = (_url, _pin, handlers) => {
      queueMicrotask(() => handlers.onError("sensitive socket address", nativeCode));
      return { close() {}, send() {} };
    };
    const { store } = makeStore(f, { transport });
    assert.deepEqual(await store.connect({ hostId: HOST_ID, registrationId: f.registrationId }),
      { ok: false, error: "connection-unavailable", stage: "ws", code });
  }
});


test("lease and scope failures preserve their actionable details", async () => {
  const f = fixture();
  const denied = { ok: false, error: "server", recoverable: false, status: 403, code: "permission/denied", detail: "missing-phone-grant" };
  const storage = { ok: false, error: "storage", recoverable: true, code: "storage/invalid-key" };
  for (const [stage, failure] of [["activate", denied], ["acceptScope", storage]]) {
    const account = fakeAccount(f);
    account[stage] = async () => failure;
    const { store } = makeStore(f, { account });
    assert.deepEqual(await store.connect({ hostId: HOST_ID, registrationId: f.registrationId }), { ...failure, stage });
    assert.equal(store.getSnapshot().active, null);
  }
});

test("recent session cache only reconciles when archivedFilter is hide", async (t) => {
  const f = fixture({ shared: true });
  const account = fakeAccount(f);
  const owner = { ...account.getSession(), platformId: PLATFORM, platformOrigin: ORIGIN };
  const records = new Map();
  const storage = {
    get: async (key) => records.get(key) ?? null,
    set: async (key, value) => { records.set(key, value); },
    delete: async (key) => { records.delete(key); },
  };
  const recent = new PlatformRecentSessions(storage, () => f.now);
  await recent.init(owner);
  recent.confirmRegistration({ registrationId: f.registrationId, epoch: 1 });
  let activeRows = [{ sessionId: "active-1" }];
  const { store } = await connectShared(t, f, {
    account,
    recent,
    rpc: ({ method, args }) => {
      switch (method) {
        case "host/info": return ok({ caps: ["session/list"] });
        case "session/list":
          return ok({
            items: args.archived === "only"
              ? [{ sessionId: "arch-1", archived: true }]
              : args.archived === "show"
                ? [...activeRows, { sessionId: "arch-1", archived: true }]
                : activeRows,
          });
        default: throw new Error(method);
      }
    },
  });
  const cachedIds = () => recent.getSnapshot().hosts[0]?.sessionList?.map((row) => row.sessionId);
  assert.deepEqual(cachedIds(), ["active-1"]);
  await store.setArchivedFilter("show");
  assert.deepEqual(cachedIds(), ["active-1"]);
  await store.setArchivedFilter("only");
  assert.deepEqual(cachedIds(), ["active-1"]);
  activeRows = [{ sessionId: "active-1" }, { sessionId: "active-2" }];
  await store.setArchivedFilter("hide");
  assert.deepEqual(cachedIds(), ["active-1", "active-2"]);
});

test("openFromNotificationWithOutcome and openResolvedPushWithOutcome downgrade settled pending while keeping scope and accessRevision checks", async (t) => {
  const f = fixture({ shared: true });
  const owner = id("acc_");
  const scope = { schemaVersion: 1, accountId: f.accountId, hostId: HOST_ID, registrationId: f.registrationId, bindingId: f.bindingId };
  let listedSessions = [{ sessionId: "S" }];
  let revision = 2;
  let pendingItems = [];
  let reads = 0;
  const stores = [];
  const create = () => {
    const instance = makeStore(f, {
      accountOptions: { initialScope: scope },
      rpc: ({ method, args }) => {
        switch (method) {
          case "host/info": return ok({ caps: ["session/list", "session/history", "session/access/v1", "pending/list"] });
          case "session/list": return ok({ items: listedSessions });
          case "session/access/get":
            return ok({ sessionId: args.sessionId, ownerAccountId: owner, sharedWith: [f.accountId], accessRevision: revision, canManageSharing: false });
          case "pending/list": return ok({ items: pendingItems });
          case "session/history": reads++; return ok(HISTORY);
        }
      },
    });
    stores.push(instance);
    return instance;
  };
  t.after(() => stores.forEach(({ store }) => store.disconnect()));

  const notification = {
    scope,
    fence: { bootId: "prior-process", connectionGeneration: 1, taskGeneration: 0 },
    sessionId: "S",
    accessRevision: 2,
    pending: { kind: "approval", pendingId: "p-settled" },
    expiresAt: Date.now() + 60_000,
  };
  const resolvedPush = {
    schemaVersion: 1,
    hostId: HOST_ID,
    sessionId: "S",
    kind: "approval/request",
    eventId: `pe_${"a".repeat(64)}`,
    pendingId: "p-settled",
    expiresAt: Date.now() + 60_000,
  };

  // Settled pending with valid session + matching shared accessRevision opens the original session with pendingSettled: true.
  const settledFromNotif = create();
  const notifOutcome = await settledFromNotif.store.openFromNotificationWithOutcome(notification, () => true);
  assert.equal(notifOutcome.status, "opened");
  assert.equal(notifOutcome.pendingSettled, true);
  assert.equal(notifOutcome.active, settledFromNotif.store.getSnapshot().active);
  assert.equal(settledFromNotif.store.getSnapshot().sessionId, "S");
  assert.equal(settledFromNotif.store.getSnapshot().pendingFocus, null);

  const settledFromPush = create();
  const pushOutcome = await settledFromPush.store.openResolvedPushWithOutcome(resolvedPush, f.registrationId, () => true);
  assert.equal(pushOutcome.status, "opened");
  assert.equal(pushOutcome.pendingSettled, true);
  assert.equal(pushOutcome.active, settledFromPush.store.getSnapshot().active);
  assert.equal(settledFromPush.store.getSnapshot().sessionId, "S");
  assert.equal(settledFromPush.store.getSnapshot().pendingFocus, null);

  // Active answerable pending keeps focus and omits pendingSettled.
  pendingItems = [{ sessionId: "S", pendingId: "p-settled", kind: "approval", answerable: true, toolName: "bash", agentId: "a1", createdAt: f.now }];
  const livePending = create();
  const liveOutcome = await livePending.store.openResolvedPushWithOutcome(resolvedPush, f.registrationId, () => true);
  assert.equal(liveOutcome.status, "opened");
  assert.equal(liveOutcome.pendingSettled, undefined);
  assert.deepEqual(livePending.store.getSnapshot().pendingFocus, { kind: "approval", pendingId: "p-settled", sessionId: "S" });

  // Shared mode accessRevision mismatch still denies even when pending is settled.
  pendingItems = [];
  revision = 3;
  const mismatch = create();
  assert.deepEqual(await mismatch.store.openFromNotificationWithOutcome(notification, () => true), { status: "denied" });
  assert.equal(mismatch.store.getSnapshot().sessionId, null);

  // Deleted session returns session-deleted with active identity, while legacy wrapper returns undefined.
  revision = 2;
  listedSessions = [{ sessionId: "OTHER" }];
  const deletedNotif = create();
  const deletedNotifOutcome = await deletedNotif.store.openFromNotificationWithOutcome(notification, () => true);
  assert.equal(deletedNotifOutcome.status, "session-deleted");
  assert.equal(deletedNotifOutcome.active, deletedNotif.store.getSnapshot().active);
  assert.equal(await deletedNotif.store.openFromNotification({ ...notification, fence: deletedNotif.store.getSnapshot().active }, () => true), undefined);

  const deletedPush = create();
  const deletedPushOutcome = await deletedPush.store.openResolvedPushWithOutcome(resolvedPush, f.registrationId, () => true);
  assert.equal(deletedPushOutcome.status, "session-deleted");
  assert.equal(deletedPushOutcome.active, deletedPush.store.getSnapshot().active);
  assert.equal(await deletedPush.store.openResolvedPush(resolvedPush, f.registrationId, () => true), undefined);

  // Expired targets never dial.
  const expired = create();
  assert.deepEqual(await expired.store.openFromNotificationWithOutcome({ ...notification, expiresAt: Date.now() - 1 }, () => true), { status: "expired" });
  assert.deepEqual(await expired.store.openResolvedPushWithOutcome({ ...resolvedPush, expiresAt: Date.now() - 1 }, f.registrationId, () => true), { status: "expired" });
  assert.equal(expired.transport.sockets.length, 0);
  assert.equal(reads, 3);
});

test("notification presentation suppresses system alert and emits live and revoke signals without leaking replay", async (t) => {
  const f = fixture({ shared: true });
  const owner = id("acc_");
  const pushTurnId = `pe_${"b".repeat(64)}`;
  const pushPendingId = `pe_${"c".repeat(64)}`;
  const recorded = [];
  const cancelled = [];
  const signals = [];
  const presentationInputs = [];
  let accessRevision = 4;
  let suppressAlert = true;
  let throwPresentation = false;
  let throwSignal = false;
  const notifications = {
    bindScope: async () => true,
    unbindScope: async () => {},
    retireSession: async () => {},
    cancel: async (_scope, _fence, id) => { cancelled.push(id); return true; },
    record: async (row, _scope, _fence, alert) => { recorded.push({ row, alert }); },
  };
  const { store, transport } = await connectShared(t, f, {
    notifications,
    resolveNotificationPresentation: (input) => {
      presentationInputs.push(input);
      if (throwPresentation) throw new Error("presentation failure");
      return {
        suppressSystemAlert: suppressAlert,
        title: input.kind === "approval" ? "Mac mini · 待审批" : "Mac mini · 回复已完成",
        body: "打开应用查看",
        conceal: false,
      };
    },
    onNotificationSignal: (event) => {
      signals.push(event);
      if (throwSignal) throw new Error("signal failure");
    },
    rpc: ({ method, args }) => {
      switch (method) {
        case "host/info": return ok({ caps: ["session/list", "notification/subscribe", "notification/pending", "pending/list", "session/access/v1"] });
        case "session/list": return ok({ items: [{ sessionId: "S" }] });
        case "session/access/get": return ok({ sessionId: args.sessionId, ownerAccountId: owner, sharedWith: [f.accountId], accessRevision, canManageSharing: false });
        case "notification/subscribe":
          return ok({
            cursor: { hostBootId: "boot-1", seq: 1 },
            events: [{ id: "evt-replay", pushEventId: `pe_${"0".repeat(64)}`, sessionId: "S", cursor: { hostBootId: "boot-1", seq: 1 },
              kind: "session/turn-ended", turn: 1, seq: 1, at: f.now, outcome: "succeeded", reason: "done" }],
            reset: true,
          });
        case "pending/list":
          return ok({ items: [{ sessionId: "S", pendingId: "p-1", kind: "approval", answerable: true, toolName: "bash", agentId: "a1", createdAt: f.now }] });
      }
    },
  });
  await store.subscribeNotifications();
  await Promise.resolve();
  // Replay event does not consult presentation or emit live signal.
  assert.equal(presentationInputs.length, 0);
  assert.equal(signals.length, 0);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].alert, false);

  const push = transport.sockets[0].push;
  // Live turn-result with suppressSystemAlert: true emits signal and forwards alert=false + title/body/conceal.
  push({
    t: "notification/event",
    event: { id: "evt-live", pushEventId: pushTurnId, sessionId: "S", cursor: { hostBootId: "boot-1", seq: 2 },
      kind: "session/turn-ended", turn: 2, seq: 2, at: f.now + 1000, outcome: "succeeded", reason: "done" },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(recorded.length, 2);
  assert.equal(recorded[1].alert, false);
  assert.equal(recorded[1].row.title, "Mac mini · 回复已完成");
  assert.equal(recorded[1].row.body, "打开应用查看");
  assert.equal(recorded[1].row.conceal, false);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].action, "signal");
  assert.equal(signals[0].eventId, pushTurnId);
  assert.equal(signals[0].kind, "turn-result");
  assert.equal(signals[0].hostId, HOST_ID);
  assert.equal(signals[0].sessionId, "S");

  // Live pending opened with suppressSystemAlert: false sends alert=true and presentation metadata.
  suppressAlert = false;
  push({
    t: "notification/pending",
    event: { id: pushPendingId, kind: "approval", state: "opened", sessionId: "S", pendingId: "p-1", at: f.now + 2000, expiresAt: f.now + 60_000 },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(recorded.length, 3);
  assert.equal(recorded[2].alert, true);
  assert.equal(recorded[2].row.title, "Mac mini · 待审批");
  assert.equal(recorded[2].row.conceal, false);
  assert.equal(signals.length, 2);
  assert.equal(signals[1].action, "signal");
  assert.equal(signals[1].eventId, pushPendingId);
  assert.equal(signals[1].kind, "approval");
  assert.equal(signals[1].pendingId, "p-1");

  // Throwing callbacks still allow pending close revocation and cancellation.
  throwPresentation = true;
  throwSignal = true;
  push({
    t: "notification/pending",
    event: { id: pushPendingId, kind: "approval", state: "closed", sessionId: "S", pendingId: "p-1", at: f.now + 3000, expiresAt: f.now + 60_000 },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(signals.length, 3);
  assert.equal(signals[2].action, "revoke");
  assert.equal(signals[2].eventId, pushPendingId);
  assert.deepEqual(cancelled, [pushPendingId]);

  // Failing shared accessRevision blocks both signal and record.
  throwPresentation = false;
  throwSignal = false;
  accessRevision = undefined;
  const beforeCount = recorded.length;
  const beforeSignals = signals.length;
  push({
    t: "notification/event",
    event: { id: "evt-denied", sessionId: "S", cursor: { hostBootId: "boot-1", seq: 3 },
      kind: "session/turn-ended", turn: 3, seq: 3, at: f.now + 4000, outcome: "succeeded", reason: "done" },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(recorded.length, beforeCount);
  assert.equal(signals.length, beforeSignals);
});

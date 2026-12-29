/**
 * Shared handshake fixture for platform-business store tests.
 * Not a test file: `node --test apps/mobile/test/*.test.mjs` must not load it twice.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, randomBytes, createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parsePlatformCanonicalWire, platformBindingIdFromDigest, platformBindingIdInput, platformCanonicalJson, platformSigningBytes } from "@dsh-mobile/protocol";
import { PlatformBusinessStore } from "../src/store/platform-business.ts";
import { PendingOperations } from "../src/store/pending-operations.ts";
import { AuthorityStore } from "../../../packages/dsh-mobile-bridge/src/platform-authority.ts";
import { PlatformHandshakeSession } from "../../../packages/dsh-mobile-bridge/src/platform-handshake.ts";
import { PlatformTrustStore } from "../../../packages/dsh-mobile-bridge/src/platform-trust.ts";
import { sha256Hex, verifyEd25519 } from "../../../packages/dsh-mobile-bridge/src/platform-http.ts";
import { trustBundleFor } from "../../../packages/dsh-mobile-bridge/test/trust-fixture.mjs";

export const ORIGIN = "https://gateway.fixture.example.com";
export const SOCKET_URL = "wss://gateway.fixture.ts.net/mobile/v3";
export const PLATFORM = "plat_fixture";
export const HOST_ID = `h_${"1".repeat(32)}`;
const DAY = 24 * 3600 * 1000;
export const id = (prefix) => `${prefix}${randomBytes(16).toString("base64url")}`;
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
export function fixture(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "app-business-"));
  const hostId = options.hostId ?? HOST_ID;
  const socketUrl = options.socketUrl ?? SOCKET_URL;
  const platform = options.identity?.platform ?? keypair();
  const host = keypair();
  const device = options.identity?.device ?? keypair();
  const now = options.identity?.now ?? Date.now();
  const accountId = options.identity?.accountId ?? id("acc_");
  const registrationId = options.identity?.registrationId ?? id("reg_");
  const deviceId = `d_${"2".repeat(32)}`;
  const leaseId = id("lease_");
  const loginSessionId = options.identity?.loginSessionId ?? id("ls_");
  const bindingId = platformBindingIdFromDigest(sha256(platformBindingIdInput({ platformId: PLATFORM,
    platformOrigin: ORIGIN, accountId, hostId, registrationId, deviceId,
    deviceKeyFingerprint: device.fingerprint })).toString("hex"));
  const authEpoch = { account: 1, host: 1, registration: 1, membership: 1, grant: 1 };
  const policy = {
    schemaVersion: 1, hostId, policyRevision: 5, mode: options.shared ? "shared" : "exclusive", hostEpoch: 1,
    hostStatus: "enabled", hostApproval: "approved", exclusiveOwnerAccountId: options.shared ? null : accountId,
    issuedAt: now - 1000, expiresAt: now + 12 * 3600 * 1000,
    members: [{ accountId, status: "enabled", membershipEpoch: 1 }],
    phoneGrants: [{ accountId, hostId, registrationId, deviceId, status: "enabled", grantEpoch: 1 }],
    subjectEpochs: [{ accountId, hostId, registrationId, deviceId, authEpoch,
      accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" }],
    revokedLoginSessions: [],
  };
  const leasePayload = { schemaVersion: 1, accountId, hostId, registrationId, deviceId,
    leaseId, loginSessionId, deviceKeyFingerprint: device.fingerprint, authEpoch, policyRevision: 5,
    issuedAt: now, expiresAt: now + DAY, loginAbsoluteExpiresAt: now + 2 * DAY };
  const leaseEnvelope = signEnvelope({ schemaVersion: 1, purpose: "business-lease", issuer: PLATFORM,
    audience: { kind: "host", hostId }, kid: platform.fingerprint, payload: leasePayload }, platform.pair.privateKey);

  const trust = trustStore(dir, platform);
  const authority = new AuthorityStore({ filePath: join(dir, "authority.json"), hostId });
  authority.load({ freshOk: true });
  authority.mutate((draft) => { draft.policy = policy; draft.policyRevision = policy.policyRevision; });
  const binding = { bindingId, deviceId, devicePublicKey: device.b64,
    deviceKeyFingerprint: device.fingerprint, certificateExpiresAt: now + 2 * DAY,
    ...(options.shared ? { accountId, registrationId } : {}) };

  const newHandshake = () => new PlatformHandshakeSession({
    hostId, hostSigner: { fingerprint: host.fingerprint, publicKey: host.b64,
      sign: (m) => new Uint8Array(sign(null, m, host.pair.privateKey)) },
    trust, authority,
    sharedVerified: () => options.shared === true,
    resolveBinding: (a) => (options.bindingResolvable === false ? undefined : (a === bindingId ? binding : undefined)),
    time: () => ({ now, lastTrustedNow: now - 1000, trusted: true }),
    verify: verifyEd25519, origin: ORIGIN, now: () => now,
  });

  const pinBytes = randomBytes(32);
  const verifiedBinding = {
    platformId: PLATFORM, platformOrigin: ORIGIN, accountId, hostId, registrationId,
    deviceId, deviceKeyFingerprint: device.fingerprint, bindingId, socketUrl,
    tlsSpkiSha256B64: pinBytes.toString("base64"),
    hostPublicKey: host.b64, hostKeyFingerprint: host.fingerprint, expiresAt: now + 2 * DAY,
  };
  return { newHandshake, trust, leaseEnvelope, leasePayload, verifiedBinding, pinBytes, bindingId, accountId, registrationId,
    deviceId, deviceFingerprint: device.fingerprint, devicePublicKey: device.b64,
    loginSessionId, devicePair: device.pair, now, identity: { platform, device, accountId, registrationId, loginSessionId, now } };
}

export function fakeAccount(f, options = {}) {
  const calls = [];
  const diagnostics = [];
  let generation = { bootId: options.bootId ?? "boot-1", connectionGeneration: 0, taskGeneration: 0 };
  let scope = options.initialScope ?? null;
  let trusted = options.trusted !== false;
  const session = { accountId: f.accountId, deviceId: f.deviceId,
    deviceKeyFingerprint: f.deviceFingerprint, loginSessionId: f.loginSessionId };
  const bindingFor = input => options.binding ? options.binding(input) : ok(f.verifiedBinding);
  return {
    calls, diagnostics,
    getSession: () => session,
    getAuthorizedSession: () => options.authorizedSession ? options.authorizedSession(session) : session,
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
    ensureBusinessTime: async () => { calls.push("ensureBusinessTime"); return ok("reused"); },
    recordConnectionDiagnostic: entry => diagnostics.push(entry),
    getBusinessBinding: async (input) => {
      calls.push("getBusinessBinding");
      return bindingFor(input);
    },
    prepareBusinessConnect: async input => {
      calls.push("prepareBusinessConnect");
      const binding = await bindingFor(input);
      if (!binding.ok) return binding;
      const activation = options.activation ? await options.activation(input) : ok({ signedLease: f.leaseEnvelope, lease: f.leasePayload });
      if (!activation.ok) return { ...activation, stage: "activate" };
      return ok({ binding: binding.value, activation: activation.value, presence: null });
    },
    acceptScope: async (next) => {
      calls.push("acceptScope");
      if (options.failAcceptScope) return options.failAcceptScope(next);
      scope = next;
      return { ok: true, value: undefined };
    },
    setTrusted(value) { trusted = value; },
  };
}

export function fakeTransport(f, rpcHandler = async () => { throw new Error("unexpected RPC"); }) {
  const opened = [];
  const sockets = [];
  return {
    kind: "android",
    opened,
    sockets,
    async request() { throw new Error("the business store must not use HTTPS requests"); },
    openSocket(url, spki, handlers) {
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

export function pendingStorage() {
  const rows = new Map();
  return { rows, get: async key => rows.get(key) ?? null, set: async (key, value) => { rows.set(key, value); },
    keys: async prefix => [...rows.keys()].filter(key => key.startsWith(prefix)), delete: async key => { rows.delete(key); } };
}

export function makeStore(f, overrides = {}) {
  const account = overrides.account ?? fakeAccount(f, overrides.accountOptions);
  const transport = overrides.transport ?? fakeTransport(f, overrides.rpc);
  const store = new PlatformBusinessStore({
    account, platformId: PLATFORM, platformOrigin: ORIGIN, transport, notifications: overrides.notifications,
    settings: overrides.settings,
    pendingOperations: overrides.pendingOperations ?? new PendingOperations(pendingStorage()),
    workspaceOperations: overrides.workspaceOperations,
    recent: overrides.recent,
    onHostAccessChecked: overrides.onHostAccessChecked,
    resolveNotificationPresentation: overrides.resolveNotificationPresentation,
    onNotificationSignal: overrides.onNotificationSignal,
    verifiedRegistration: overrides.verifiedRegistration,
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

export const ok = (value) => ({ ok: true, value });
export const HISTORY = { records: [], hasMore: false };

export async function connectShared(t, f, options) {
  const result = makeStore(f, options);
  t.after(() => result.store.disconnect());
  const connected = await result.store.connect({ hostId: f.verifiedBinding.hostId, registrationId: f.registrationId });
  assert.deepEqual(connected, { ok: true }, result.transport.sockets[0]?.error);
  assert.equal(result.store.getSnapshot().mode, "shared");
  await result.store.loadCapabilities();
  await result.store.listSessions();
  return result;
}

export async function connectExclusive(t, f, options) {
  const result = makeStore(f, options);
  t.after(() => result.store.disconnect());
  const connected = await result.store.connect({ hostId: f.verifiedBinding.hostId, registrationId: f.registrationId });
  assert.deepEqual(connected, { ok: true }, result.transport.sockets[0]?.error);
  assert.equal(result.store.getSnapshot().mode, "exclusive");
  await result.store.loadCapabilities();
  await result.store.listSessions();
  return result;
}

/**
 * Platform plane production wiring:
 *  - the business endpoint is only known after `transport.start()`, so a
 *    fixed-owner host registration must not carry `fixedOwnerDomainId` before it
 *    is reported (the gateway rejects a domain without the endpoint it fences);
 *  - `reportBusinessEndpoint` validates the endpoint strictly and re-registers an
 *    already-registered fixed-owner host with domain + standard-base64 pin;
 *  - the poll's new `fixedOwnerCheckpoint`/`phoneBindings` fields are validated
 *    fail-closed instead of being trusted half-parsed.
 * All fixtures are local fakes; no network and no real history root is touched
 * (the provider row is a structural fake over an empty temp directory).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateEd25519Identity, platformSigningBytes, PLATFORM_BRIDGE_OBSERVATION_PATH } from "@dsh-mobile/protocol";
import { bridgeObservation } from "../src/upgrade-observation.ts";
import { createHash } from "node:crypto";
import { PlatformPlane } from "../src/platform-plane.ts";
import { platformBusinessEndpointReport } from "../src/bridge.ts";
import { verifyEd25519 } from "../src/platform-http.ts";

const ORIGIN = "https://gateway.fixture.example.com";
const PLATFORM = "plat_fixture";
const HOST_ID = `h_${"1".repeat(32)}`;
const SOCKET_URL = "wss://100.64.1.2:8443/mobile/v3";
const PIN = Buffer.alloc(32, 7).toString("base64");
const ENDPOINT = { socketUrl: SOCKET_URL, tlsSpkiSha256B64: PIN };
const OWNER = "acc_" + Buffer.alloc(16, 1).toString("base64url");
const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);

const CHALLENGE = {
  schemaVersion: 1,
  challengeId: "ch_" + Buffer.alloc(16).toString("base64url"),
  nonce: Buffer.alloc(32).toString("base64url"),
  purpose: "host-register",
  issuer: PLATFORM,
  audience: { kind: "platform", platformId: PLATFORM },
  subject: null,
  loginSessionId: null,
  leaseId: null,
  bindingId: null,
  origin: ORIGIN,
  method: "POST",
  path: "/api/v1/bridge/registrations",
  bodyDigest: "a".repeat(64),
  connectionNonce: null,
  issuedAt: NOW - 1000,
  expiresAt: NOW + 30_000,
};

function emptyPoll() {
  return { desiredRevision: 0, appliedRevision: 0, controlCursor: 0, deliveries: [], reconciliation: [] };
}

/** Serve the proof challenge, capture registration bodies, answer the poll. */
function fakeTransport(poll) {
  const registrations = [];
  return {
    origin: ORIGIN,
    registrations,
    async send(request) {
      if (request.path === "/api/v1/auth/challenges") {
        return { status: 201, headers: {}, text: "", json: () => CHALLENGE };
      }
      if (request.path === "/api/v1/bridge/registrations") {
        registrations.push(JSON.parse(request.body));
        return { status: 202, headers: {}, text: "", json: () => ({ approval: "pending", hostId: HOST_ID }) };
      }
      if (request.path === "/api/v1/bridge/control") {
        return { status: 200, headers: {}, text: "", json: () => poll };
      }
      return { status: 404, headers: {}, text: "", json: () => ({}) };
    },
  };
}

/** Structural provider row whose (stable) identity points at an empty root. */
function fakeProvider(root) {
  const identity = {
    hostId: HOST_ID,
    bootId: "boot-1",
    canonicalRoot: root,
    physicalDomain: "fixture",
    providerGeneration: 1,
    bridgeVersion: "test",
    providerSha256: "0".repeat(64),
    backendVersion: "test",
    backendSha256: "0".repeat(64),
  };
  return { identity: () => identity, list: async () => [], unattributedChange() {}, close() {} };
}

async function makePlane({ withProvider = true, poll = emptyPoll() } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "plane-fixture-")));
  const root = join(base, "history");
  mkdirSync(root);
  const dataDir = join(base, "state");
  mkdirSync(dataDir);
  const provider = withProvider ? fakeProvider(root) : undefined;
  const transport = fakeTransport(poll);
  const hostIdentity = await generateEd25519Identity();
  const plane = new PlatformPlane({
    hostId: HOST_ID,
    hostName: "fixture",
    hostIdentity,
    origin: ORIGIN,
    platformId: PLATFORM,
    dataDir,
    ...(provider ? { provider } : {}),
    dshVersion: "test",
    bridgeVersion: "test",
    transport,
    clock: () => ({ bootId: "boot-1", monotonicMs: 1000, wallClockMs: NOW }),
    now: () => NOW,
    verify: verifyEd25519,
  });
  // pollOnce reads the persisted authority cursor before it receives the poll;
  // loading the store mirrors what start()/the control loop do in production.
  await plane.authority.load({ freshOk: true });
  return { plane, transport, provider, root, dataDir };
}

test("registration omits the fixed-owner domain fields until the business endpoint is known", async () => {
  const { plane, transport } = await makePlane();
  await plane.observeCatalog();
  assert.equal(plane.observedCatalogRevision, 1, "an empty root still yields a catalog revision");
  await plane.registerHost();
  assert.equal(transport.registrations.length, 1);
  const body = transport.registrations[0];
  // The gateway refuses a fixed domain without the endpoint it fences, so
  // neither field may be sent before the transport advertises the WS URL.
  assert.equal(Object.hasOwn(body, "fixedOwnerDomainId"), false);
  assert.equal(Object.hasOwn(body, "endpoint"), false);
  assert.equal(body.hostId, HOST_ID);
});

test("refresh retries the existing signed version registration after startup failure", async (t) => {
  const { plane, transport } = await makePlane({ withProvider: false });
  t.after(() => plane.stop());
  plane.bootstrapKeyset = async () => {};
  plane.refreshKeyset = async () => {};
  plane.refreshTime = async () => {};
  const send = transport.send;
  const registrations = [];
  transport.send = async (request) => {
    if (request.path === "/api/v1/auth/challenges") {
      const { bodyDigest } = JSON.parse(request.body);
      return { status: 201, headers: {}, text: "", json: () => ({ ...CHALLENGE, bodyDigest }) };
    }
    if (request.path === CHALLENGE.path) {
      registrations.push(request);
      if (registrations.length === 1) return { status: 503, headers: {}, text: "offline" };
    }
    return send(request);
  };
  await plane.start();
  assert.equal(registrations.length, 1);
  await plane.refreshOnce();
  assert.equal(registrations.length, 2);
  const { body, headers } = registrations[1];
  const { publicKey } = JSON.parse(Buffer.from(headers["X-Platform-Identity"], "base64url"));
  const { signature, ...unsigned } = JSON.parse(Buffer.from(headers["X-Platform-Proof"], "base64url"));
  assert.equal(verifyEd25519(Buffer.from(publicKey, "base64url"), platformSigningBytes(unsigned), Buffer.from(signature, "base64url")), true);
  assert.equal(unsigned.payload.challenge.bodyDigest, createHash("sha256").update(body).digest("hex"));
  assert.deepEqual(JSON.parse(body), JSON.parse(registrations[0].body));
  assert.equal(JSON.parse(body).dshVersion, "test");
  assert.equal(JSON.parse(body).bridgeVersion, "test");
});

test('observation is independently host-signed, single-flight and optional across Gateway versions', async t => {
  const { plane, transport } = await makePlane({ withProvider: false });
  t.after(() => plane.stop());
  plane.time = () => ({ now: NOW, lastTrustedNow: NOW, trusted: true });
  plane.bootstrapKeyset = plane.refreshTime = async () => {};
  await plane.start();
  assert.equal(transport.registrations.length, 1);
  assert.equal('busy' in transport.registrations[0], false);
  const posts = [], challenges = [];
  let failure = 400, override = {}, mobile = false;
  const snapshot = health => bridgeObservation({ health, mobile, ownerReady: true, capabilities: ['host/info'],
    pending: [], agents: () => [], claims: () => false });
  transport.send = async request => {
    if (request.path === '/api/v1/auth/challenges') {
      const challenge = JSON.parse(request.body);
      challenges.push(challenge);
      if (failure) return { status: failure, text: 'request/invalid' };
      return { status: 201, json: () => ({ ...CHALLENGE, issuer: HOST_ID, purpose: 'host-control',
        path: challenge.path, bodyDigest: challenge.bodyDigest, ...override }) };
    }
    posts.push(request);
    return { status: 200, json: () => ({ reportedAt: NOW }) };
  };
  plane.startObservations(snapshot);
  await plane.drain();
  assert.equal(plane.available, true);
  failure = 0;
  for (override of [{ issuer: 'another-host' }, { purpose: 'host-register' }, { bodyDigest: 'a'.repeat(64) },
    { path: CHALLENGE.path }, { origin: 'https://another.example.com' }, { expiresAt: NOW }]) await plane.reportObservation();
  assert.equal(posts.length, 0);
  override = {};
  await Promise.all([plane.reportObservation(), plane.reportObservation()]);
  assert.equal(posts.length, 1);
  assert.equal(JSON.parse(posts[0].body).health, 'degraded');
  assert.equal(JSON.parse(posts[0].body).busy, false);
  plane.currentBusinessPolicy = () => ({});
  mobile = true;
  plane.control.registerHost = async () => ({ approval: 'approved', hostId: HOST_ID });
  await plane.registerHost();
  await plane.drain();
  assert.equal(posts.length, 2);
  const { body, path, headers } = posts[1];
  assert.equal(path, PLATFORM_BRIDGE_OBSERVATION_PATH);
  assert.equal(JSON.parse(body).health, 'healthy');
  assert.deepEqual(JSON.parse(body).busyReasons, ['mobile-v3']);
  const decode = key => JSON.parse(Buffer.from(headers[key], 'base64url'));
  assert.deepEqual(decode('X-Platform-Identity'), { hostId: HOST_ID, publicKey: null, deviceId: null, registrationId: null });
  const { signature, ...unsigned } = decode('X-Platform-Proof');
  assert.equal(unsigned.purpose, 'host-proof');
  assert.equal(unsigned.payload.challenge.bodyDigest, createHash('sha256').update(body).digest('hex'));
  assert.equal(verifyEd25519(Buffer.from(transport.registrations[0].publicKey, 'base64url'), platformSigningBytes(unsigned), Buffer.from(signature, 'base64url')), true);
  assert.equal(challenges.length, 9);
});

test("a late business endpoint re-registers with the fixed-owner domain and a standard-base64 pin", async () => {
  const { plane, transport } = await makePlane();
  await plane.observeCatalog();
  await plane.registerHost();
  assert.equal(transport.registrations.length, 1);
  await plane.reportBusinessEndpoint(ENDPOINT);
  assert.equal(transport.registrations.length, 2, "an already-registered fixed-owner host is registered again");
  const body = transport.registrations[1];
  assert.match(body.fixedOwnerDomainId, /^[0-9a-f]{64}$/);
  assert.deepEqual(body.endpoint, ENDPOINT, "the registration carries the reported endpoint");
  // The TLS material's pin is base64url; the gateway stores standard base64.
  assert.equal(Buffer.from(body.endpoint.tlsSpkiSha256B64, "base64").length, 32);
  assert.equal(body.endpoint.tlsSpkiSha256B64, PIN);
  assert.equal(body.endpoint.tlsSpkiSha256B64.includes("-"), false);
  assert.equal(body.endpoint.tlsSpkiSha256B64.includes("_"), false);
});

test("reportBusinessEndpoint rejects malformed endpoints and stores nothing", async () => {
  const { plane } = await makePlane({ withProvider: false });
  const invalidEndpoints = [
    { socketUrl: "https://100.64.1.2:8443/mobile/v3", tlsSpkiSha256B64: PIN },
    { socketUrl: "wss://100.64.1.2:8443/mobile/v2", tlsSpkiSha256B64: PIN },
    { socketUrl: "wss://100.64.1.2:8443/mobile/v3?x=1", tlsSpkiSha256B64: PIN },
    { socketUrl: "wss://100.64.1.2:8443/mobile/v3#fragment", tlsSpkiSha256B64: PIN },
    { socketUrl: "wss://user:pass@100.64.1.2:8443/mobile/v3", tlsSpkiSha256B64: PIN },
    { socketUrl: SOCKET_URL, tlsSpkiSha256B64: Buffer.alloc(32, 7).toString("base64url") },
    { socketUrl: SOCKET_URL, tlsSpkiSha256B64: Buffer.alloc(31, 7).toString("base64") },
    { socketUrl: SOCKET_URL, tlsSpkiSha256B64: PIN, extra: true },
    null,
    "wss://100.64.1.2:8443/mobile/v3",
  ];
  for (const endpoint of invalidEndpoints) {
    await assert.rejects(() => plane.reportBusinessEndpoint(endpoint), /platform: invalid business endpoint/);
  }
  // The last valid value still wins; a rejected endpoint never replaces it.
  await plane.reportBusinessEndpoint(ENDPOINT);
});

test("reporting an endpoint without a verified provider identity only records it (no registration)", async () => {
  // platformProviderEnabled=false (or a failed provider bind) means this plane has
  // no providerIdentity; the late report must be a no-op beyond remembering the
  // endpoint, and a later registration must not invent fixed-owner fields.
  const { plane, transport } = await makePlane({ withProvider: false });
  await plane.reportBusinessEndpoint(ENDPOINT);
  assert.equal(transport.registrations.length, 0);
  await plane.registerHost();
  assert.equal(transport.registrations.length, 1);
  assert.equal(Object.hasOwn(transport.registrations[0], "fixedOwnerDomainId"), false);
  assert.equal(Object.hasOwn(transport.registrations[0], "endpoint"), false);
});

test("the late endpoint report is skipped when the transport advertised no WS URL", () => {
  const spki = Buffer.alloc(32, 3).toString("base64url");
  // platformProviderEnabled=false ⇒ available=false (no verified provider row).
  assert.equal(platformBusinessEndpointReport({ available: false, wsUrl: SOCKET_URL, spkiFingerprint: spki }), null);
  // The transport returns wsUrl="" when the platform business path was not advertised.
  assert.equal(platformBusinessEndpointReport({ available: true, wsUrl: "", spkiFingerprint: spki }), null);
  const report = platformBusinessEndpointReport({ available: true, wsUrl: SOCKET_URL, spkiFingerprint: spki });
  assert.deepEqual(report, { socketUrl: SOCKET_URL, tlsSpkiSha256B64: Buffer.from(spki, "base64url").toString("base64") });
  assert.equal(Buffer.from(report.tlsSpkiSha256B64, "base64").toString("base64url"), spki);
});

test("an invalid fixed-owner checkpoint fails the poll round instead of being trusted", async () => {
  const invalidCheckpoints = [
    { domainId: undefined, ownerId: OWNER, policyRevision: 1, controlCursor: 1 },
    { domainId: "a".repeat(63), ownerId: OWNER, policyRevision: 1, controlCursor: 1 },
    { domainId: "A".repeat(64), ownerId: OWNER, policyRevision: 1, controlCursor: 1 },
    { domainId: "a".repeat(64), ownerId: "owner-1", policyRevision: 1, controlCursor: 1 },
    { domainId: "a".repeat(64), ownerId: OWNER, policyRevision: -1, controlCursor: 1 },
    { domainId: "a".repeat(64), ownerId: OWNER, policyRevision: 1.5, controlCursor: 1 },
    { domainId: "a".repeat(64), ownerId: OWNER, policyRevision: 1, controlCursor: -1 },
    { domainId: "a".repeat(64), ownerId: OWNER, policyRevision: "1", controlCursor: 1 },
    "checkpoint",
    42,
  ];
  for (const checkpoint of invalidCheckpoints) {
    const { plane } = await makePlane({ withProvider: false, poll: { ...emptyPoll(), fixedOwnerCheckpoint: checkpoint } });
    await assert.rejects(() => plane.pollOnce(), /platform: invalid fixed-owner checkpoint/);
    assert.equal(plane.checkpoint, undefined, "a malformed checkpoint is never stored");
    assert.equal(plane.available, false, "the round fails and the plane is marked unhealthy");
    assert.equal(plane.hasDomainAuthority(), false);
  }
});

test("a valid or absent fixed-owner checkpoint is accepted", async () => {
  const checkpoint = { domainId: "b".repeat(64), ownerId: OWNER, policyRevision: 2, controlCursor: 0 };
  const { plane } = await makePlane({ withProvider: false, poll: { ...emptyPoll(), fixedOwnerCheckpoint: checkpoint } });
  await plane.pollOnce();
  assert.deepEqual(plane.checkpoint, checkpoint);
  const { plane: absent } = await makePlane({ withProvider: false, poll: emptyPoll() });
  await absent.pollOnce();
  assert.equal(absent.checkpoint, undefined, "an absent checkpoint means no claim yet, not an error");
  const { plane: nullCheckpoint } = await makePlane({ withProvider: false, poll: { ...emptyPoll(), fixedOwnerCheckpoint: null } });
  await nullCheckpoint.pollOnce();
  assert.equal(nullCheckpoint.checkpoint, undefined);
});

test("malformed phone binding entries are skipped, never mapped into admission", async () => {
  const goodBindingId = "b_" + "1".repeat(32);
  const goodRegistrationId = "reg_" + Buffer.alloc(16).toString("base64url");
  const goodDeviceId = "d_" + "2".repeat(32);
  const goodKey = Buffer.alloc(32).toString("base64url");
  const poll = {
    ...emptyPoll(),
    phoneBindings: [
      null,
      42,
      "binding",
      { bindingId: goodBindingId, accountId: "acc_short", registrationId: goodRegistrationId, deviceId: goodDeviceId, publicKey: goodKey },
      { bindingId: goodBindingId, accountId: OWNER, registrationId: "reg_bad", deviceId: goodDeviceId, publicKey: goodKey },
      { bindingId: goodBindingId, accountId: OWNER, registrationId: goodRegistrationId, deviceId: "device", publicKey: goodKey },
      { bindingId: goodBindingId, accountId: OWNER, registrationId: goodRegistrationId, deviceId: goodDeviceId, publicKey: "not-a-key" },
      { bindingId: "binding", accountId: OWNER, registrationId: goodRegistrationId, deviceId: goodDeviceId, publicKey: goodKey },
      { bindingId: goodBindingId, accountId: OWNER, registrationId: goodRegistrationId, deviceId: goodDeviceId, publicKey: Buffer.alloc(32).toString("base64") },
    ],
  };
  const { plane } = await makePlane({ withProvider: false, poll });
  await plane.pollOnce();
  assert.equal(plane.bindings.size, 0, "invalid entries are skipped rather than trusted");
});

test("observeCatalog retries transient disk-changed without closing provider, while integrity errors close it", async () => {
  const { plane, provider, root } = await makePlane();
  let closed = 0;
  let active = true;
  const origClose = provider.close;
  const fixedIdentity = fakeProvider(root).identity();
  provider.identity = () => (active ? fixedIdentity : undefined);
  provider.close = () => { closed += 1; active = false; origClose(); };

  let calls = 0;
  const sessDir = join(root, "proj", "sess-1");
  const sessFile = join(sessDir, "session.v4.jsonl");
  mkdirSync(sessDir, { recursive: true });
  writeFileSync(sessFile, '{"type":"header"}\n');
  provider.list = async () => {
    calls += 1;
    if (calls === 1) {
      // Simulate active session write during scan (first!==second fingerprint -> disk-changed only).
      writeFileSync(sessFile, '{"type":"header"}\n{"seq":1}\n');
    }
    return [{ header: { id: "sess-1" }, location: { path: sessFile } }];
  };

  await plane.observeCatalog();
  assert.equal(calls, 2, "retried after transient disk-changed");
  assert.equal(closed, 0, "transient disk-changed must not close provider");
  assert.ok(plane.providerIdentity, "providerIdentity remains intact");
  assert.equal(plane.observedCatalogRevision, 1);

  // Repeated transient disk-changed exhausts retries and throws, still WITHOUT closing provider.
  let stormCalls = 0;
  provider.list = async () => {
    stormCalls += 1;
    writeFileSync(sessFile, `{"n":${stormCalls}}\n`);
    return [{ header: { id: "sess-1" }, location: { path: sessFile } }];
  };
  await assert.rejects(() => plane.observeCatalog(), /disk-changed/);
  assert.equal(stormCalls, 3);
  assert.equal(closed, 0, "persistent disk-changed still does not permanently kill provider");
  assert.ok(plane.providerIdentity);

  // Non-transient integrity failure (unsupported artifact) DOES close the provider.
  writeFileSync(join(sessDir, "session.v99.jsonl"), "bad");
  provider.list = async () => [{ header: { id: "sess-1" }, location: { path: sessFile } }];
  await assert.rejects(() => plane.observeCatalog(), /unsupported-artifact/);
  assert.equal(closed, 1);
  assert.equal(plane.providerIdentity, undefined);
});

test("tryRecoverProvider rebinds a lost provider and businessAvailabilityDiagnostics reports exact sub-conditions", async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "plane-recover-")));
  const root = join(base, "history");
  mkdirSync(root);
  const dataDir = join(base, "state");
  mkdirSync(dataDir);
  const hostIdentity = await generateEd25519Identity();
  const transport = fakeTransport(emptyPoll());
  let rebinds = 0;
  const plane = new PlatformPlane({
    hostId: HOST_ID,
    hostName: "fixture",
    hostIdentity,
    origin: ORIGIN,
    platformId: PLATFORM,
    dataDir,
    rebindProvider: async () => {
      rebinds += 1;
      return fakeProvider(root);
    },
    dshVersion: "test",
    bridgeVersion: "test",
    transport,
    clock: () => ({ bootId: "boot-1", monotonicMs: 10_000, wallClockMs: NOW }),
    now: () => NOW,
    verify: verifyEd25519,
  });
  await plane.authority.load({ freshOk: true });
  plane.bootstrapKeyset = async () => {};
  plane.refreshTime = async () => {};
  await plane.start({ registerHost: false });

  const initialDiag = plane.businessAvailabilityDiagnostics();
  assert.equal(initialDiag.available, false);
  assert.equal(initialDiag.reason, "provider-missing");
  assert.equal(initialDiag.subConditions.healthy, true);
  assert.equal(initialDiag.subConditions.providerIdentity, false);

  const recovered = await plane.tryRecoverProvider();
  assert.equal(recovered, true);
  assert.equal(rebinds, 1);
  assert.ok(plane.providerIdentity);
  assert.equal(plane.observedCatalogRevision, 1);

  const afterRecover = plane.businessAvailabilityDiagnostics();
  assert.equal(afterRecover.available, false);
  assert.equal(afterRecover.reason, "policy-missing");
  assert.equal(afterRecover.subConditions.providerIdentity, true);
  assert.equal(afterRecover.subConditions.domain, true);
});

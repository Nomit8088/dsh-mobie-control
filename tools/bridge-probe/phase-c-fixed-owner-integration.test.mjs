// Cross-product probe: fixed-owner (whole-domain consent) path end to end.
//
// ISOLATED verification, NOT real-environment acceptance:
//  - the gateway is a REAL `startPlatform` HTTP server on loopback (the transport
//    still sends `Host: <Serve origin>`, which the gateway re-checks);
//  - the bridge consumer is the REAL `PlatformPlane` (control client, durable
//    authority, fixed-owner record, admission gate);
//  - the phone consumer is the REAL `createPlatformBusinessHandshakeClient` from
//    the App package;
//  - ONLY the session-persistence provider is a test fixture object (the mounted
//    host plugin identity is verified separately by the W1 tests). Its history
//    root is an empty temporary directory, so the domain catalog, the fixed-owner
//    marker and the authority file are exercised for real.
//
// What it proves (isolated): reporting the business endpoint, registering a host
// with a fixed domain, whole-domain consent claim, the initial exclusive
// mode.set ACK gate, the center checkpoint, phone grant delivery, the
// center-derived business binding equality across gateway/bridge/App, the
// business lease, a full mobile/v3 handshake, admission, restart recovery, and
// invalidation when the provider disappears.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
// `tools/` is not a workspace consumer of @dsh-mobile/protocol, so the probe
// imports the protocol sources directly (Node strips the types).
import {
  PLATFORM_BUSINESS_BINDINGS_PATH, bootstrapTrust, parsePlatformBusinessBinding, platformBindingIdFromDigest,
  platformBindingIdInput, platformCanonicalJson, platformSigningBytes, verifyPlatformSigned,
} from '../../packages/mobile-protocol/src/index.ts';
import { wholeDomainConsent } from '../../packages/gateway/src/platform-fixed-domain.ts';
import { platformServices, startPlatform } from '../../packages/gateway/src/platform-server.ts';
import { PlatformSigning } from '../../packages/gateway/src/platform-signing.ts';
import { PlatformStore } from '../../packages/gateway/src/platform-store.ts';
import { createNodePlatformTransport, sha256Hex, verifyEd25519 } from '../../packages/dsh-mobile-bridge/src/platform-http.ts';
import { PlatformPlane } from '../../packages/dsh-mobile-bridge/src/platform-plane.ts';
import { createPlatformBusinessHandshakeClient } from '../../apps/mobile/src/contracts/platform-handshake.ts';
import { attachPlatformApp } from './platform-app-rpc-fixture.mjs';

const origin = 'https://gateway.fixture.example.com';
const host = new URL(origin).host;
const username = 'fixture.admin';
const password = ' fixture password ';
const hostId = `h_${'1'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;

const digest = value => createHash('sha256').update(value).digest('hex');
const operationId = () => `op_${randomBytes(16).toString('base64url')}`;

function identityKey() {
  const pair = generateKeyPairSync('ed25519');
  const raw = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { ...pair, raw: raw.toString('base64url'), fingerprint: digest(raw) };
}

function request(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, agent: false,
      headers: { Host: host, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }), ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) });
      });
    });
    req.on('error', reject);
    req.setTimeout(5_000, () => req.destroy(new Error(`${method} ${path} timed out`)));
    req.end(body);
  });
}

function post(call, path, payload, headers = {}) {
  return call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: platformCanonicalJson(payload) });
}

function expectJson(response, status) {
  assert.equal(response.status, status, `${response.status}: ${response.text}`);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  return response.json();
}

function pickCookie(response, maxAge) {
  const line = (response.headers['set-cookie'] ?? []).find(cookie => cookie.split('; ').includes(`Max-Age=${maxAge}`));
  assert.ok(line, `missing Set-Cookie with Max-Age=${maxAge}`);
  return line.split('; ')[0];
}

async function webCsrf(call, session) {
  const response = await call('/api/v1/auth/web-csrf', { headers: session ? { Cookie: session } : {} });
  const { csrf } = expectJson(response, 200);
  const cookie = session ?? pickCookie(response, 600);
  return { Origin: origin, Cookie: cookie, 'X-CSRF-Token': csrf };
}

async function activate(call, token) {
  const preauth = await webCsrf(call);
  assert.deepEqual(expectJson(await post(call, '/api/v1/auth/activate', { token, password }, preauth), 200), { completed: true });
}

async function webLogin(call) {
  const preauth = await webCsrf(call);
  const response = await post(call, '/api/v1/auth/login', { clientType: 'web', username, password }, preauth);
  const principal = expectJson(response, 200);
  const session = pickCookie(response, 43_200);
  return { principal, headers: await webCsrf(call, session) };
}

async function prepareProof(call, { path, body, identity, key, token }) {
  const context = { deviceId: null, publicKey: null, hostId: null, registrationId: null, ...identity };
  const bodyDigest = digest(platformCanonicalJson(body));
  const headers = token === undefined ? {} : { Authorization: `Bearer ${token}` };
  const challenge = expectJson(await post(call, '/api/v1/auth/challenges', { path, bodyDigest, ...context }, headers), 201);
  const unsigned = { schemaVersion: 1, purpose: context.deviceId ? 'app-proof' : 'host-proof',
    issuer: challenge.issuer, audience: challenge.audience, kid: key.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge } };
  const encodeHeader = value => Buffer.from(platformCanonicalJson(value)).toString('base64url');
  return () => {
    const signature = sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url');
    return post(call, path, body, { ...headers, 'X-Platform-Proof': encodeHeader({ ...unsigned, signature }),
      'X-Platform-Identity': encodeHeader(context) });
  };
}

function prepareAppLogin(call, key) {
  return prepareProof(call, { path: '/api/v1/auth/login', body: { clientType: 'app', username, password },
    identity: { deviceId, publicKey: key.raw }, key });
}

async function gateway(t, dir) {
  const dbPath = join(dir, 'authority', 'platform.sqlite');
  const witnessPath = join(dir, 'witness', 'platform.sqlite');
  const signing = identityKey();
  const signingKey = signing.privateKey.export({ format: 'pem', type: 'pkcs8' });
  const options = { dbPath, witnessPath, origin };
  const store = new PlatformStore({ ...options, initialize: true });
  try { new PlatformSigning(store, signingKey).initialize(); } finally { store.close(); }
  const live = await startPlatform({ ...options, port: 0, signingKey });
  t.after(async () => { await live.close(); });
  const meta = new PlatformStore(options);
  let issuer;
  try { issuer = meta.issuer; } finally { meta.close(); }
  return {
    call: (path, input) => request(live.port, path, input),
    meta: options, port: live.port, issuer, signing,
    bootstrap() {
      const local = new PlatformStore(options);
      try { return platformServices(local).auth.bootstrap(username, 'Fixture Admin'); } finally { local.close(); }
    },
  };
}

function verifyEnvelope(envelope, purpose, { issuer, keyset, time }) {
  const result = verifyPlatformSigned(envelope, { purpose, issuer, audience: { kind: 'host', hostId },
    keyset, time, verify: verifyEd25519 });
  assert.ok(result.ok, `invalid ${purpose} envelope: ${result.error}`);
  return result.value.payload;
}

/** Test-only provider fixture: a mounted host plugin reporting one physical domain. */
function providerFixture(root, bootId, hostId) {
  let closed = false;
  const identity = Object.freeze({ hostId, bootId, canonicalRoot: root, physicalDomain: 'fixture:1',
    providerGeneration: `gen-${randomBytes(8).toString('hex')}`, bridgeVersion: 'fixture',
    providerSha256: 'a'.repeat(64), backendVersion: 'fixture', backendSha256: 'b'.repeat(64) });
  return {
    provider: {
      identity: () => closed ? undefined : identity,
      list: async () => [],
      unattributedChange() {},
      close() { closed = true; },
    },
    close() { closed = true; },
  };
}

/** Sibling rollback witness, mirroring FixedOwnerDomain's anchor filename. */
function anchorPath(historyRoot) {
  const name = basename(historyRoot);
  const key = digest(process.platform === 'win32' ? name.toLowerCase() : name);
  return join(dirname(historyRoot), `.cetus-domain-${key}.sqlite`);
}

function reportedDomain(options, hostId) {
  const store = new PlatformStore(options);
  try {
    const row = store.db.prepare('SELECT domain_id FROM platform_fixed_hosts WHERE host_id=?').get(hostId);
    assert.ok(row && typeof row.domain_id === 'string', 'gateway did not store the reported fixed domain');
    return row.domain_id;
  } finally { store.close(); }
}

function makePlane({ env, provider, dataDir, bridge }) {
  return new PlatformPlane({
    hostId, hostName: 'Fixture Host',
    hostIdentity: {
      publicKey: new Uint8Array(bridge.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)),
      privateKey: new Uint8Array(bridge.privateKey.export({ format: 'der', type: 'pkcs8' })),
    },
    origin, platformId: env.issuer, dataDir, dshVersion: 'fixture', bridgeVersion: 'fixture',
    provider: provider.provider,
    transport: createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${env.port}`, origin }),
  });
}

function appClient({ lease, binding, keyset, phone, bridge, hostId }) {
  return createPlatformBusinessHandshakeClient({
    lease, bindingId: binding.bindingId, connectionNonce: randomBytes(32).toString('base64url'),
    deviceId, deviceKeyFingerprint: phone.fingerprint, hostId,
    hostKeyFingerprint: bridge.fingerprint, hostPublicKey: bridge.raw, platformId: binding.platformId,
    keyset: () => keyset, origin,
    sign: message => sign(null, message, phone.privateKey).toString('base64url'),
    verify: verifyEd25519, sha256Hex,
    time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
    isCurrent: () => true,
  });
}

async function runHandshake(plane, client) {
  const offerFrame = client.offer();
  const session = plane.createHandshakeSession();
  const challengeStep = await session.offer(offerFrame, { origin, method: 'POST', path: '/mobile/v3' });
  if (!challengeStep.ok) return client.handleResponse({ t: 'platform/rejected', code: challengeStep.code });
  const challengeOutcome = await client.handleChallenge(challengeStep.frame);
  if (challengeOutcome.kind === 'rejected') return challengeOutcome;
  const helloStep = session.hello(challengeOutcome.frame);
  if (!helloStep.ok) return client.handleResponse({ t: 'platform/rejected', code: helloStep.code });
  return client.handleResponse(helloStep.frame);
}

test('fixed owner: whole-domain consent claim, checkpoint, phone binding, business lease and admission survive a restart and die with the provider', { timeout: 30_000 }, async t => {
  // A symlinked temp root (for example, /var on macOS) is unsuitable for the
  // catalog, which requires canonical paths for both history and state.
  const canonicalTemp = realpathSync(tmpdir());
  const gatewayDir = mkdtempSync(join(canonicalTemp, 'phase-c-fixed-owner-gateway-'));
  const env = await gateway(t, gatewayDir);
  // Registered after the gateway server hook so Windows closes every SQLite
  // handle before the temporary directory is removed.
  t.after(() => rmSync(gatewayDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  // --- admin bootstrap -------------------------------------------------------
  await activate(env.call, env.bootstrap().token);
  const web = await webLogin(env.call);
  const { accountId } = web.principal.account;
  const submit = async (type, payload, expectedRevision, status = 202) => {
    const operation = expectJson(await post(env.call, '/api/v1/admin/control-operations',
      { type, payload, expectedRevision, operationId: operationId() }, web.headers), status);
    assert.equal(operation.requestedBy, accountId);
    return operation;
  };

  // --- bridge identity, fixed-domain provider fixture, real plane ------------
  const bridge = identityKey();
  const historyRoot = mkdtempSync(join(canonicalTemp, 'phase-c-fixed-owner-history-'));
  const planeDir = mkdtempSync(join(canonicalTemp, 'phase-c-fixed-owner-plane-'));
  const anchor = anchorPath(historyRoot);
  let activePlane;
  t.after(async () => {
    try {
      await activePlane?.stop();
    } finally {
      rmSync(historyRoot, { recursive: true, force: true });
      rmSync(anchor, { force: true });
      rmSync(planeDir, { recursive: true, force: true });
    }
  });
  const pin = randomBytes(32).toString('base64');
  const endpoint = { socketUrl: 'wss://100.64.1.2:8443/mobile/v3', tlsSpkiSha256B64: pin };
  const provider1 = providerFixture(historyRoot, 'boot-1', hostId);
  const plane = makePlane({ env, provider: provider1, dataDir: planeDir, bridge });
  activePlane = plane;
  await plane.start({ registerHost: false });
  assert.equal(plane.durabilityReport().authority.fileFsync, true);
  assert.equal(plane.observedCatalogRevision, 1, JSON.stringify(plane.businessAvailabilityDiagnostics()));

  // Trust the independently fetched keyset only after checking the fixture root.
  const trust = bootstrapTrust(expectJson(await env.call('/api/v1/trust/keys'), 200),
    { issuer: env.issuer, verify: verifyEd25519 });
  assert.ok(trust.ok, `trust bootstrap failed: ${trust.error}`);
  assert.equal(trust.value.genesisRoot.publicKey, env.signing.raw);
  const platformKeyset = trust.value.keyset;
  const verification = () => ({ issuer: env.issuer, keyset: platformKeyset, time: plane.time() });

  // The endpoint is reported first (transport is up in production before the
  // control loop), then the host registers with BOTH the pinned endpoint and the
  // fixed domain derived from the canonical history root.
  await plane.reportBusinessEndpoint(endpoint);
  const registration = await plane.registerHost();
  assert.equal(registration.approval, 'pending');
  const domainId = reportedDomain(env.meta, hostId);
  assert.match(domainId, /^[0-9a-f]{64}$/);

  // Capture what the gateway actually stored for the endpoint: the fixed domain
  // must be re-served with every subsequent fixed path, not just claimed locally.
  const stored = new PlatformStore(env.meta);
  try {
    const row = stored.db.prepare('SELECT endpoint FROM platform_fixed_hosts WHERE host_id=?').get(hostId);
    assert.deepEqual(JSON.parse(row.endpoint), endpoint);
  } finally { stored.close(); }

  // --- unclaimed host: no checkpoint, no center-derived binding yet ----------
  const unclaimedPoll = await plane.pollOnce(0);
  assert.deepEqual(unclaimedPoll.deliveries, []);
  assert.equal(unclaimedPoll.fixedOwnerCheckpoint, undefined);
  assert.equal(unclaimedPoll.phoneBindings, undefined);

  // --- a wrong whole-domain consent is rejected before anything is recorded --
  const wrongConsent = expectJson(await post(env.call, '/api/v1/admin/control-operations', {
    type: 'fixed-owner.claim', operationId: operationId(), expectedRevision: 1, hostId, domainId,
    ownerAccountId: accountId, consent: 'all-existing-history', }, web.headers), 400);
  assert.equal(wrongConsent.error, 'request/invalid');
  const unclaimed = await plane.pollOnce(0);
  assert.equal(unclaimed.fixedOwnerCheckpoint, undefined);

  // --- approve the host, then claim the whole domain as exclusive owner ------
  const approval = expectJson(await post(env.call, '/api/v1/admin/control-operations',
    { type: 'instance.approval.set', payload: { hostId, approved: true }, expectedRevision: 0, operationId: operationId() }, web.headers), 200);
  assert.equal(approval.status, 'applied');
  const claim = expectJson(await post(env.call, '/api/v1/admin/control-operations', {
    type: 'fixed-owner.claim', operationId: operationId(), expectedRevision: 1, hostId, domainId,
    ownerAccountId: accountId, consent: wholeDomainConsent }, web.headers), 202);
  assert.equal(claim.type, 'instance.mode.set');
  assert.equal(claim.status, 'pending_sync');

  // --- round 1: the initial mode delivery carries the center target snapshot --
  const firstPoll = await plane.pollOnce(0);
  assert.equal(firstPoll.deliveries.length, 1);
  const modeDelivery = firstPoll.deliveries[0];
  assert.equal(modeDelivery.kind, 'operation');
  assert.equal(modeDelivery.operation.type, 'instance.mode.set');
  // The delivery snapshot is the center-signed *target* policy: the host can
  // only ACK bytes it has durably claimed as its own fixed-owner domain.
  const target = verifyEnvelope(modeDelivery.snapshot, 'host-policy', verification());
  assert.equal(target.fixedOwnerDomainId, domainId);
  assert.equal(target.mode, 'exclusive');
  assert.equal(target.exclusiveOwnerAccountId, accountId);
  assert.equal(target.policyRevision, modeDelivery.desiredRevision);
  // The claim (whole-domain consent) was recorded durably on the bridge side too.
  assert.equal(existsSync(join(historyRoot, '.cetus-fixed-owner.v1')), true);
  assert.equal(existsSync(anchor), true);
  assert.equal(plane.authority.current.policy.mode, 'exclusive');
  assert.equal(plane.authority.current.policy.fixedOwnerDomainId, domainId);
  assert.equal(plane.authority.current.policy.exclusiveOwnerAccountId, accountId);
  assert.equal(plane.authority.current.policyRevision, modeDelivery.desiredRevision);
  // A second claim cannot replace the recorded owner/domain.
  const duplicate = expectJson(await post(env.call, '/api/v1/admin/control-operations', {
    type: 'fixed-owner.claim', operationId: operationId(), expectedRevision: plane.authority.current.policyRevision,
    hostId, domainId, ownerAccountId: accountId, consent: wholeDomainConsent }, web.headers), 409);
  assert.equal(duplicate.error, 'instance/mode-blocked');

  // --- round 2: the center checkpoint catches up with the applied revision ---
  await plane.pollOnce(0);
  assert.equal(plane.businessAvailable, true);

  // --- owner membership, then the phone registration/approval/grant ---------
  const member = await submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
  const memberPoll = await plane.pollOnce(0);
  assert.equal(memberPoll.deliveries[0].operationId, member.operationId);
  await plane.pollOnce(0);
  assert.equal(plane.authority.current.policy.members.some(m => m.accountId === accountId && m.status === 'enabled'), true);

  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(env.call, phone))(), 200);
  const requestedRegistration = await prepareProof(env.call, { path: '/api/v1/registrations/phones', key: phone,
    token: login.accessToken, identity: { deviceId }, body: { deviceId, publicKey: phone.raw } });
  const { registrationId } = expectJson(await requestedRegistration(), 202);
  await submit('registration.approval.set', { registrationId, approved: true }, 0, 200);
  const grant = await submit('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'enabled' },
    plane.authority.current.policyRevision);

  // --- round 3/4: grant delivery, then the checkpoint + phone binding -------
  const grantPoll = await plane.pollOnce(0);
  assert.equal(grantPoll.deliveries[0].operationId, grant.operationId);
  const ready = await plane.pollOnce(0);
  assert.equal(ready.fixedOwnerCheckpoint.domainId, domainId);
  assert.equal(ready.fixedOwnerCheckpoint.ownerId, accountId);
  assert.equal(ready.fixedOwnerCheckpoint.policyRevision, plane.authority.current.policyRevision);
  assert.equal(ready.phoneBindings.length, 1);
  const subject = { accountId, hostId, registrationId, deviceId, platformId: env.issuer, platformOrigin: origin,
    deviceKeyFingerprint: phone.fingerprint };
  const expectedBindingId = platformBindingIdFromDigest(digest(platformBindingIdInput(subject)));
  assert.equal(ready.phoneBindings[0].bindingId, expectedBindingId);
  assert.equal(ready.phoneBindings[0].publicKey, phone.raw);
  assert.equal(plane.businessAvailable, true);

  // --- the center-derived binding is identical to the polled one ------------
  const bindProof = await prepareProof(env.call, { path: PLATFORM_BUSINESS_BINDINGS_PATH, key: phone, token: login.accessToken,
    identity: { deviceId, hostId, registrationId }, body: { hostId, registrationId } });
  const { binding } = expectJson(await bindProof(), 200);
  assert.ok(parsePlatformBusinessBinding(binding), 'binding must be a canonical protocol value');
  assert.equal(binding.bindingId, expectedBindingId);
  assert.equal(binding.socketUrl, endpoint.socketUrl);
  assert.equal(binding.tlsSpkiSha256B64, pin);
  assert.equal(binding.hostPublicKey, bridge.raw);
  assert.equal(binding.hostKeyFingerprint, bridge.fingerprint);
  assert.equal(binding.accountId, accountId);
  assert.equal(binding.registrationId, registrationId);
  assert.equal(binding.deviceId, deviceId);
  assert.equal(binding.platformId, env.issuer);
  assert.equal(binding.platformOrigin, origin);
  assert.ok(binding.expiresAt > Date.now());

  // --- center-issued business lease, on the same applied policy ------------
  const leaseProof = await prepareProof(env.call, { path: '/api/v1/business-leases', key: phone, token: login.accessToken,
    identity: { deviceId, hostId, registrationId }, body: { hostId, registrationId } });
  const leaseEnvelope = expectJson(await leaseProof(), 200);
  const lease = verifyEnvelope(leaseEnvelope, 'business-lease', verification());
  assert.equal(lease.accountId, accountId);
  assert.equal(lease.deviceId, deviceId);
  assert.equal(lease.deviceKeyFingerprint, phone.fingerprint);
  assert.equal(lease.policyRevision, plane.authority.current.policyRevision);

  // --- REAL App consumer completes the REAL bridge mobile/v3 handshake ------
  const client = appClient({ lease: leaseEnvelope, binding, keyset: platformKeyset, phone, bridge, hostId });
  const accepted = await runHandshake(plane, client);
  assert.equal(accepted.kind, 'accepted', JSON.stringify(accepted));
  assert.equal(accepted.context.mode, 'exclusive');
  assert.equal(accepted.context.principal.accountId, accountId);
  assert.equal(accepted.context.principal.deviceId, deviceId);
  assert.equal(accepted.context.principal.bindingId, expectedBindingId);
  assert.deepEqual([...accepted.context.actions].sort(), ['session.create', 'session.fork', 'session.read']);
  assert.equal(plane.admission.admit(accepted.context.principal).admit, true);

  const app = attachPlatformApp(t, { plane, dataDir: planeDir, binding, lease: leaseEnvelope, sessionId: 'fixed-owner-fixture-session',
    signText: async text => sign(null, Buffer.from(text), phone.privateKey).toString('base64url') });
  assert.deepEqual(await app.store.connect({ hostId, registrationId }), { ok: true });
  assert.equal(app.store.getSnapshot().mode, 'exclusive');
  await app.store.loadCapabilities();
  await app.store.listSessions();
  const [row] = app.store.getSnapshot().sessions;
  assert.equal(row.sessionId, 'fixed-owner-fixture-session');
  await app.store.openHistory(row.sessionId);
  await app.store.refreshHistory();
  assert.deepEqual(app.historyRequests, [{ address: { kind: 'session', sessionId: row.sessionId }, maxMessages: 40 }]);
  await app.store.sendMessage('exclusive fixture message');
  assert.equal(app.prompts.length, 1);
  await app.rejectNoncanonicalRequest();

  // --- restart: a new plane over the SAME history + data dirs recovers ------
  await plane.stop();
  const provider2 = providerFixture(historyRoot, 'boot-2', hostId);
  const plane2 = makePlane({ env, provider: provider2, dataDir: planeDir, bridge });
  activePlane = plane2;
  await plane2.start({ registerHost: false });
  // The claim is read back from the durable fixed-owner marker/anchor and the
  // authority generation must still match its floor.
  assert.equal(existsSync(join(historyRoot, '.cetus-fixed-owner.v1')), true);
  assert.equal(plane2.businessAvailable, false, 'a restarted plane must obtain a fresh checkpoint');
  await plane2.pollOnce(0);
  assert.equal(plane2.businessAvailable, true, JSON.stringify(plane2.businessAvailabilityDiagnostics()));
  const recovered = await runHandshake(plane2, appClient({
    lease: leaseEnvelope, binding, keyset: platformKeyset, phone, bridge, hostId }));
  assert.equal(recovered.kind, 'accepted', JSON.stringify(recovered));
  assert.equal(plane2.admission.admit(recovered.context.principal).admit, true);

  // --- provider loss: the same plane must stop vouching for the domain ------
  provider2.close();
  assert.equal(plane2.businessAvailable, false);
  const lost = await runHandshake(plane2, appClient({
    lease: leaseEnvelope, binding, keyset: platformKeyset, phone, bridge, hostId }));
  assert.equal(lost.kind, 'rejected', JSON.stringify(lost));
  assert.equal(plane2.admission.admit(recovered.context.principal).admit, false);
  await plane2.pollOnce(0);
  assert.equal(plane2.businessAvailable, false);
});

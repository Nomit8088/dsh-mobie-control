import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { CONTROL_STREAM_PATH, CONTROL_STREAM_VERSION, CONTROL_STREAM_HELLO, PLATFORM_BRIDGE_OBSERVATION_PATH } from '@dsh-mobile/protocol';
import { bridgeObservation } from '../src/upgrade-observation.ts';
import { signPlatformRequest } from '../src/platform-http.ts';
import {
  PLATFORM_REQUIRED_CAPABILITIES, PLATFORM_REPLAY_RETENTION_MS, parseControlOperation, platformCanonicalJson, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../../gateway/src/platform-control-test-capability.ts';
import { platformServices, startPlatform } from '../../gateway/src/platform-server.ts';
import { PlatformSigning } from '../../gateway/src/platform-signing.ts';
import { PlatformStore } from '../../gateway/src/platform-store.ts';
import { createNodePlatformTransport, sha256Hex, verifyEd25519 } from '../src/platform-http.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { PlatformPlane } from '../src/platform-plane.ts';
import { createPlatformBusinessHandshakeClient } from '../../../apps/mobile/src/contracts/platform-handshake.ts';

// ---------------------------------------------------------------------------
// This is a *cross-product* test: the REAL bridge control-plane consumer
// (`PlatformPlane` → `PlatformControlClient`) is run against a REAL gateway
// control plane (`startPlatform` on 127.0.0.1). Nothing about the control client
// or the gateway is stubbed; only the transport base URL is a loopback http URL
// while it still sends `Host: <the configured Serve origin>` (the gateway's own
// loopback guard re-checks the Host header).
// ---------------------------------------------------------------------------

// Positive control only: production Plane has no authority injection option.
class FixturePlane extends PlatformPlane {
  constructor(options, resolve = () => undefined) { super(options); this.resolve = resolve; }
  hasDomainAuthority() { return true; }
  claimProposal() { return true; }
  resolvePlatformBinding(id) { return this.resolve(id); }
}

function emptyCoordinatedInventory(dataDir, inventoryAvailable = () => true) {
  const sessionRoot = join(dataDir, 'sessions');
  mkdirSync(sessionRoot);
  return { sessionRoot, adapter: {
    kind: 'coordinated-test', root: sessionRoot,
    acquireCreationFence() {
      const complete = inventoryAvailable();
      return { scope: { root: sessionRoot, watermark: 'fixture-empty', allWritersFenced: complete,
        completeInventory: complete, sessions: [], creationEvidence: () => null }, release() {} };
    },
  } };
}

const origin = 'https://gateway.fixture.example.com';
const host = new URL(origin).host;
const username = 'fixture.admin';
const password = ' fixture password ';
const sessionCookie = 'fixture_session';
const csrfCookie = 'fixture_csrf';
const hostId = `h_${'1'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;
const bindingId = `b_${'3'.repeat(32)}`;

const digest = value => createHash('sha256').update(value).digest('hex');
const operationId = () => `op_${randomBytes(16).toString('base64url')}`;
const bearer = token => ({ Authorization: `Bearer ${token}` });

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

function expectError(response, status, error) {
  assert.deepEqual(expectJson(response, status), { error });
}

function pickCookie(response, maxAge) {
  const line = (response.headers['set-cookie'] ?? []).find(cookie => cookie.split('; ').includes(`Max-Age=${maxAge}`));
  assert.ok(line, `missing Set-Cookie with Max-Age=${maxAge}`);
  return line.split('; ')[0];
}

async function setup(t, fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-platform-control-'));
  const dbPath = join(dir, 'authority', 'platform.sqlite');
  const witnessPath = join(dir, 'witness', 'platform.sqlite');
  const signing = identityKey();
  const signingKey = signing.privateKey.export({ format: 'pem', type: 'pkcs8' });
  const options = { dbPath, witnessPath, origin };
  let live;
  t.after(async () => {
    try { await live?.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const store = new PlatformStore({ ...options, initialize: true });
  try { new PlatformSigning(store, signingKey).initialize(); } finally { store.close(); }
  live = await startPlatform({ ...options, port: 0, signingKey, fixture });
  const meta = new PlatformStore(options);
  let issuer;
  try { issuer = meta.issuer; } finally { meta.close(); }
  const port = live.port;
  return {
    call: (path, input) => request(port, path, input),
    dir, signing, issuer, port,
    bootstrap() {
      const local = new PlatformStore(options);
      try { return platformServices(local).auth.bootstrap(username, 'Fixture Admin'); } finally { local.close(); }
    },
  };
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

async function prepareProof(call, { path, body, identity, key, token, method = 'POST' }) {
  const context = { deviceId: null, publicKey: null, hostId: null, registrationId: null, ...identity };
  const bodyDigest = digest(platformCanonicalJson(body));
  const headers = token === undefined ? {} : bearer(token);
  const challenge = expectJson(await post(call, '/api/v1/auth/challenges', { path, bodyDigest, ...context }, headers), 201);
  const unsigned = { schemaVersion: 1, purpose: context.deviceId ? 'app-proof' : 'host-proof',
    issuer: challenge.issuer, audience: challenge.audience, kid: key.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge } };
  const send = ({ signer = key, payload = body, target = path } = {}) => {
    const signature = sign(null, platformSigningBytes(unsigned), signer.privateKey).toString('base64url');
    const encodeHeader = value => Buffer.from(platformCanonicalJson(value)).toString('base64url');
    const proofHeaders = { ...headers, 'X-Platform-Proof': encodeHeader({ ...unsigned, signature }),
      'X-Platform-Identity': encodeHeader(context) };
    return method === 'GET' ? call(target, { headers: { ...proofHeaders, 'X-Platform-Poll': encodeHeader(payload) } })
      : post(call, target, payload, proofHeaders);
  };
  return { send, challenge };
}

function prepareAppLogin(call, key) {
  return prepareProof(call, { path: '/api/v1/auth/login', body: { clientType: 'app', username, password },
    identity: { deviceId, publicKey: key.raw }, key });
}

/** App-side hello: take the host challenge and swap only the audience to the host. */
function appHello(hostChallenge, key) {
  const appChallenge = { ...hostChallenge, audience: { kind: 'host', hostId } };
  const unsigned = { schemaVersion: 1, purpose: 'app-proof', issuer: deviceId,
    audience: { kind: 'host', hostId }, kid: key.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge: appChallenge } };
  const signature = sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url');
  return { t: 'platform/hello', proof: { ...unsigned, signature } };
}

test('Gateway accepts fresh observations across HTTP and negotiated control stream rounds', async t => {
  const env = await setup(t), key = identityKey();
  const transport = createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${env.port}`, origin });
  const send = transport.send.bind(transport), reports = [];
  transport.send = async request => {
    const response = await send(request);
    if (request.path === PLATFORM_BRIDGE_OBSERVATION_PATH) reports.push([response.status, JSON.parse(request.body).busy]);
    return response;
  };
  const plane = new PlatformPlane({ hostId, hostName: 'Observation Host', hostIdentity: {
    publicKey: Buffer.from(key.raw, 'base64url'), privateKey: key.privateKey.export({ format: 'der', type: 'pkcs8' }),
  }, origin, platformId: env.issuer, dataDir: env.dir, dshVersion: 'fixture', bridgeVersion: 'fixture', transport });
  t.after(async () => { await plane.stop(); transport.close(); });
  await plane.start();
  await activate(env.call, env.bootstrap().token);
  const admin = await webLogin(env.call);
  expectJson(await post(env.call, '/api/v1/admin/control-operations',
    { type: 'instance.approval.set', payload: { hostId, approved: true }, expectedRevision: 0, operationId: operationId() }, admin.headers), 200);
  const first = await plane.control.poll(0);
  let mobile = false;
  plane.startObservations(health => bridgeObservation({ health, mobile, ownerReady: true, capabilities: ['host/info'],
    pending: [], agents: () => [], claims: () => false }));
  await plane.drain();
  await plane.control.poll(first.controlCursor, [], 20);
  assert.equal(plane.control.streamDiagnostics.connected, true);
  mobile = true;
  await plane.reportObservation();
  assert.deepEqual(reports, [[200, false], [200, true]]);
});

test('negotiated host stream authenticates, reuses, rejects replay and resumes over HTTP', async t => {
  const key = identityKey();
  const env = await setup(t);
  const baseUrl = `http://127.0.0.1:${env.port}`;
  const transport = createNodePlatformTransport({ baseUrl, origin });
  const plane = new PlatformPlane({ hostId, hostName: 'Stream Host', hostIdentity: {
    publicKey: Buffer.from(key.raw, 'base64url'), privateKey: key.privateKey.export({ format: 'der', type: 'pkcs8' }),
  }, origin, platformId: env.issuer, dataDir: env.dir, dshVersion: 'fixture', bridgeVersion: 'fixture', transport });
  t.after(async () => { await plane.stop(); transport.close(); });
  await plane.start({ registerHost: false });
  await plane.registerHost();
  const client = plane.control;
  const first = await client.poll(0);
  assert.equal(client.streamDiagnostics.negotiated, true);
  const read = () => client.poll(first.controlCursor, [], 20);
  await read();
  assert.equal(client.streamDiagnostics.connected, true, JSON.stringify(client.streamDiagnostics));
  const socket = client.stream.ws;
  await read();
  assert.equal(client.stream.ws, socket);
  assert.equal(client.streamDiagnostics.fallbacks, 0);
  const health = '/api/v1/admin/control-health';
  assert.equal((await env.call(health)).status, 401);
  await activate(env.call, env.bootstrap().token);
  const admin = await webLogin(env.call);
  const stats = expectJson(await env.call(health, { headers: admin.headers }), 200);
  assert.equal(stats.streams, 1);
  assert.equal(stats.streamReplies, 2);
  assert.equal(stats.httpReplies, 1);
  assert.ok(!JSON.stringify(stats).includes(hostId));
  const interrupted = client.poll(first.controlCursor, [], 10_000);
  socket.terminate();
  assert.deepEqual(await interrupted, first);
  assert.equal(client.streamDiagnostics.fallbacks, 1);
  assert.equal(client.streamDiagnostics.connected, false);
  assert.ok(client.streamDiagnostics.cooldownMs > 0);
  // A legacy reverse proxy rejects the upgrade. The same round must resume without a long wait.
  const legacy = createServer((_, res) => res.writeHead(404).end());
  await new Promise(resolve => legacy.listen(0, '127.0.0.1', resolve));
  const realURL = transport.baseUrl;
  client.stream.retryAt = 0;
  transport.baseUrl = `http://127.0.0.1:${legacy.address().port}`;
  try { assert.deepEqual(await client.poll(0, [], 25_000), first); }
  finally { transport.baseUrl = realURL; legacy.close(); }
  assert.equal(client.streamDiagnostics.lastFailure, 'upgrade');
  assert.ok(client.streamDiagnostics.cooldownMs > 200_000);
  const { headers } = await signPlatformRequest(transport, client.signer, {
    method: 'GET', path: CONTROL_STREAM_PATH, payload: CONTROL_STREAM_HELLO, identity: client.identity,
  });
  const upgrade = proof => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${env.port}${CONTROL_STREAM_PATH}`, CONTROL_STREAM_VERSION,
      { headers: { Host: host, ...proof }, handshakeTimeout: 2000 });
    ws.on('error', reject);
    ws.once('unexpected-response', (_, res) => { res.destroy(); resolve(res.statusCode); ws.terminate(); });
    ws.once('open', () => resolve(ws));
  });
  assert.ok((await upgrade({})) >= 400);
  assert.ok((await upgrade({ ...headers, Origin: origin })) >= 400);
  assert.ok((await upgrade({ ...headers, Host: 'wrong.invalid' })) >= 400);
  const accepted = await upgrade(headers);
  assert.equal(accepted.readyState, WebSocket.OPEN);
  assert.equal(await upgrade(headers), 401);
  const closed = new Promise(resolve => accepted.once('close', resolve));
  accepted.send(JSON.stringify({ seq: 2, afterCursor: 0, waitMs: 0, reconcileOperationIds: [] }));
  await closed;
  client.closeStream();
  await assert.rejects(() => read(), /abort/i);
});

test('real bridge control client persists-then-ACKs a signed control op, survives a lost ACK, applies a login revocation, and completes a gateway-issued-lease mobile/v3 handshake', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url') };
  const env = await setup(t, verifyPlatformControlFixtures([pin], [evidence]));

  // --- gateway admin bootstrap ------------------------------------------------
  await activate(env.call, env.bootstrap().token);
  const web = await webLogin(env.call);
  const { accountId } = web.principal.account;
  const submit = async (type, payload, expectedRevision, status = 202) => {
    const response = await post(env.call, '/api/v1/admin/control-operations',
      { type, payload, expectedRevision, operationId: operationId() }, web.headers);
    const operation = expectJson(response, status);
    assert.equal(operation.requestedBy, accountId);
    return operation;
  };

  // --- construct the REAL bridge platform plane on a loopback transport ------
  const planeDir = mkdtempSync(join(tmpdir(), 'bridge-plane-'));
  t.after(() => rmSync(planeDir, { recursive: true, force: true }));
  const baseTransport = createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${env.port}`, origin });
  let ackFault;
  const transport = {
    origin, baseUrl: baseTransport.baseUrl,
    async send(req) {
      const fault = req.path === '/api/v1/bridge/control-acks' ? ackFault : undefined;
      if (fault === 'unsent') throw new Error('simulated ACK send failure');
      const response = await baseTransport.send(req);
      if (fault === 'lost') {
        assert.equal(response.status, 200);
        throw new Error('simulated ACK response loss');
      }
      if (fault === 'missing-delivery') {
        assert.equal(response.status, 200);
        const body = response.json();
        delete body.delivery;
        return { ...response, json: () => body };
      }
      return response;
    },
  };
  let binding; // resolved once the phone is registered
  const hostIdentity = {
    publicKey: new Uint8Array(bridge.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)),
    privateKey: new Uint8Array(bridge.privateKey.export({ format: 'der', type: 'pkcs8' })),
  };
  const coordinatedTest = emptyCoordinatedInventory(planeDir);
  const makePlane = () => new FixturePlane({
    hostId, hostName: 'Fixture Host', hostIdentity, origin, platformId: env.issuer, dataDir: planeDir,
    dshVersion: 'fixture', bridgeVersion: 'fixture', transport, coordinatedTest,
  }, id => binding?.bindingId === id ? binding : undefined);
  let plane = makePlane();
  t.after(() => plane.stop());
  await plane.start({ registerHost: false });
  const registration = await plane.registerHost();
  assert.equal(registration.approval, 'pending');
  assert.ok(plane.durabilityReport().authority.fileFsync);
  assert.ok(plane.durabilityReport().authority.atomicRename);

  // --- approve the host and start a mode operation ---------------------------
  const approval = expectJson(await post(env.call, '/api/v1/admin/control-operations',
    { type: 'instance.approval.set', payload: { hostId, approved: true }, expectedRevision: 0, operationId: operationId() }, web.headers), 200);
  assert.equal(approval.status, 'applied');
  await plane.control.poll(0, []);
  const pendingMode = plane.control.poll(0, [], 12_000);
  const mode = await submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  assert.equal(mode.status, 'pending_sync');

  const [modeDelivery] = (await pendingMode).deliveries;
  assert.equal(plane.control.streamDiagnostics.connected, true);
  // The real Gateway commits the ACK; dropping its frozen delivery cannot advance the host cursor.
  ackFault = 'missing-delivery';
  await assert.rejects(() => plane.control.applyAndAck(modeDelivery), /ACK frozen proposal mismatch/);
  assert.equal(plane.authority.current.controlCursor, 0);
  const [reconciliation] = (await plane.control.poll(0, [mode.operationId])).reconciliation;
  await assert.rejects(() => plane.control.acceptReconciled({ ...reconciliation, delivery: {
    ...reconciliation.delivery, snapshot: { ...modeDelivery.snapshot, signature: 'wrong' },
  } }), /original delivery mismatch/);
  assert.equal(plane.authority.current.controlCursor, 0);
  ackFault = undefined;
  await plane.pollOnce(0);
  assert.equal(modeDelivery.operationId, mode.operationId);
  assert.equal(modeDelivery.kind, 'operation');
  const modeStored = plane.authority.operationResult(mode.operationId);
  assert.equal(modeStored.status, 'applied');
  assert.equal(modeStored.resultRevision, modeDelivery.desiredRevision);
  assert.equal(modeStored.resultDigest, controlAckResultDigest(hostId, modeDelivery, {
    operationId: mode.operationId, status: 'applied', resultRevision: modeDelivery.desiredRevision,
    controlCursor: modeDelivery.cursor, error: null,
  }));
  assert.equal(plane.authority.current.policyRevision, modeDelivery.desiredRevision);
  assert.equal(plane.authority.current.policy.mode, 'shared');
  assert.equal(plane.authority.current.policy.exclusiveOwnerAccountId, null);
  assert.equal(modeStored.frozenPolicyDigest, digest(platformCanonicalJson(modeDelivery.snapshot)));
  // It really hit the durable file, not just memory.
  const disk1 = JSON.parse(readFileSync(join(planeDir, 'platform-authority.json'), 'utf8'));
  assert.equal(disk1.operationResults[mode.operationId].status, 'applied');
  assert.equal(disk1.controlCursor, modeDelivery.cursor);

  // --- ACK loss: commit durably, fail the ACK transport, then reconcile ------
  const member = await submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
  const memberPoll = await plane.control.poll(plane.authority.current.controlCursor, []);
  const memberDelivery = memberPoll.deliveries[0];
  assert.equal(memberDelivery.operationId, member.operationId);
  // The last cursor the gateway actually consumed (its consumed_cursor lags our
  // local durable cursor once the ACK is lost), so reconciliation must start
  // from a cursor the center has consumed.
  const cursorBeforeMember = plane.authority.current.controlCursor;
  ackFault = 'unsent';
  await assert.rejects(() => plane.control.applyAndAck(memberDelivery), /simulated ACK send failure/);
  // The durable commit happened BEFORE the ACK: on-disk result exists while the
  // gateway never received the ACK (so it must not be treated as success yet).
  const memberStored = plane.authority.operationResult(member.operationId);
  const memberDigest = controlAckResultDigest(hostId, memberDelivery, {
    operationId: member.operationId, status: 'applied', resultRevision: memberDelivery.desiredRevision,
    controlCursor: memberDelivery.cursor, error: null,
  });
  assert.equal(memberStored.status, 'applied');
  assert.equal(memberStored.resultDigest, memberDigest);
  const disk2 = JSON.parse(readFileSync(join(planeDir, 'platform-authority.json'), 'utf8'));
  assert.equal(disk2.operationResults[member.operationId].status, 'applied');
  // Reconcile by the ORIGINAL operationId while the ACK is still missing: the
  // center holds no durable result for the op yet (ack IS NULL), so it returns
  // nothing — the bridge must not synthesize success from a local high-water.
  const pendingReconcile = await plane.control.reconcile(member.operationId, cursorBeforeMember);
  assert.equal(pendingReconcile, null);

  // Redelivery of the SAME delivery reuses the stored terminal result verbatim
  // (identical digest) and posts the ACK — no second conversion/operation.
  ackFault = undefined;
  const replay = await plane.control.applyAndAck(memberDelivery);
  assert.equal(replay.ack.operationId, member.operationId);
  assert.equal(replay.ack.status, 'applied');
  assert.equal(replay.ack.resultDigest, memberDigest);
  const settled = await plane.control.reconcile(member.operationId, cursorBeforeMember);
  assert.equal(settled.operation.status, 'applied');
  assert.equal(settled.operation.resultRevision, memberDelivery.desiredRevision);

  // --- phone registration + grant to reach policy revision 4 -----------------
  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(env.call, phone)).send(), 200);
  const registerPhone = await prepareProof(env.call, { path: '/api/v1/registrations/phones', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { deviceId, publicKey: phone.raw } });
  const registration4 = expectJson(await registerPhone.send(), 202);
  const { registrationId } = registration4;
  await submit('registration.approval.set', { registrationId, approved: true }, 0, 200);
  const grant = await submit('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'enabled' }, 3);
  const grantPoll = await plane.pollOnce(0);
  const grantDelivery = grantPoll.deliveries[0];
  assert.equal(grantDelivery.operationId, grant.operationId);
  assert.equal(plane.authority.current.policyRevision, 4);
  assert.ok(plane.authority.current.policy.phoneGrants.some(g => g.deviceId === deviceId && g.registrationId === registrationId));

  // --- gateway-issued business lease → REAL App mobile/v3 handshake --------
  const leaseEnvelope = expectJson(await (await prepareProof(env.call, { path: '/api/v1/business-leases', key: phone,
    token: login.accessToken, identity: { deviceId, hostId, registrationId }, body: { hostId, registrationId } })).send(), 200);
  // The bridge verifies the lease against its TRUSTED keyset (bootstrapped live).
  // The operator key is the trust root; objects are signed by the gateway's dsh leaf key.
  const trustBundle = expectJson(await env.call('/api/v1/trust/keys'), 200);
  assert.equal(trustBundle.keyset.kid, env.signing.fingerprint);
  function verifyEnvelope(envelope, purpose, audience = { kind: 'host', hostId }) {
    assert.equal(envelope.purpose, purpose);
    assert.equal(envelope.issuer, env.issuer);
    const leaf = trustBundle.keyset.payload.keys.find(key => key.kid === envelope.kid);
    assert.equal(leaf?.domain, 'dsh');
    assert.notEqual(envelope.kid, env.signing.fingerprint);
    assert.deepEqual(envelope.audience, audience);
    assert.ok(verifyEd25519(Buffer.from(leaf.publicKey, 'base64url'), platformSigningBytes(envelope), Buffer.from(envelope.signature, 'base64url')));
    return envelope.payload;
  }
  const lease = verifyEnvelope(leaseEnvelope, 'business-lease');
  assert.equal(lease.accountId, accountId);
  assert.equal(lease.deviceId, deviceId);
  assert.equal(lease.deviceKeyFingerprint, phone.fingerprint);
  assert.equal(lease.policyRevision, 4);

  // The App consumer independently verifies the same lease against this keyset.
  // /trust/keys returns the SIGNED keyset envelope; the consumer verifies against
  // the keyset PAYLOAD (the object with `.keys`).
  const platformKeyset = trustBundle.keyset.payload;
  assert.equal(platformKeyset.issuer, env.issuer);

  binding = { bindingId, accountId, registrationId, deviceId, devicePublicKey: phone.raw, deviceKeyFingerprint: phone.fingerprint,
    certificateExpiresAt: Date.now() + 3_600_000, revoked: false };

  // Drive the REAL bridge handshake session with the REAL App consumer
  // (createPlatformBusinessHandshakeClient) — no hand-rolled appHello. Returns
  // the consumer's final outcome: {kind:'accepted',context,lease} | {kind:'rejected',code}.
  let established;
  async function runAppHandshake() {
    const client = createPlatformBusinessHandshakeClient({
      lease: leaseEnvelope, bindingId, connectionNonce: randomBytes(32).toString('base64url'),
      deviceId, deviceKeyFingerprint: phone.fingerprint, hostId,
      hostKeyFingerprint: bridge.fingerprint, hostPublicKey: bridge.raw, platformId: env.issuer,
      keyset: () => platformKeyset, origin,
      sign: message => sign(null, message, phone.privateKey).toString('base64url'),
      verify: verifyEd25519, sha256Hex,
      time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
      isCurrent: () => true,
    });
    const offerFrame = client.offer();
    const session = plane.createHandshakeSession();
    const challengeStep = await session.offer(offerFrame, { origin, method: 'POST', path: '/mobile/v3' });
    if (!challengeStep.ok) return client.handleResponse({ t: 'platform/rejected', code: challengeStep.code });
    const challengeOutcome = await client.handleChallenge(challengeStep.frame);
    if (challengeOutcome.kind === 'rejected') return challengeOutcome;
    const helloStep = session.hello(challengeOutcome.frame);
    if (!helloStep.ok) return client.handleResponse({ t: 'platform/rejected', code: helloStep.code });
    established = helloStep.authorization;
    return client.handleResponse(helloStep.frame);
  }

  // Initial: the REAL App consumer completes offer → challenge → hello → accepted.
  const accepted = await runAppHandshake();
  assert.equal(accepted.kind, 'accepted', JSON.stringify(accepted));
  assert.equal(accepted.context.mode, 'shared');
  assert.equal(accepted.context.principal.accountId, accountId);
  assert.equal(accepted.context.principal.deviceId, deviceId);
  assert.equal(accepted.context.principal.bindingId, bindingId);
  assert.deepEqual([...accepted.context.actions].sort(), ['session.create', 'session.fork', 'session.read', 'session.share']);
  // The admission gate admits the live member before any restrictive change.
  assert.equal(plane.admission.admit(accepted.context.principal).admit, true);

  assert.equal(plane.admission.recheckConnection(established).admit, true);

  // Use a distinct account so this gain cannot change the current phone's membership epoch.
  const invited = expectJson(await post(env.call, '/api/v1/admin/users', {
    username: 'fixture.other', displayName: 'Fixture Other', role: 'user', operationId: operationId(),
  }, web.headers), 201);
  await activate(env.call, invited.token);
  // Logout arrives while a prior gain is committed locally but its ACK is unsent.
  const prior = await submit('instance.member.set', { hostId, accountId: invited.account.accountId, status: 'enabled' }, 4);
  const cursorBeforePrior = plane.authority.current.controlCursor;
  ackFault = 'unsent';
  await assert.rejects(() => plane.pollOnce(0), /simulated ACK send failure/);
  assert.equal(plane.authority.operationResult(prior.operationId).status, 'applied');
  assert.equal(plane.authority.current.controlCursor, cursorBeforePrior);
  assert.equal(plane.admission.recheckConnection(established).admit, true);

  const logout = await prepareProof(env.call, { path: '/api/v1/auth/logout', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  assert.deepEqual(expectJson(await logout.send(), 200), { revoked: true });
  await assert.rejects(() => plane.pollOnce(0), /simulated ACK send failure/);
  const fencedDisk = JSON.parse(readFileSync(join(planeDir, 'platform-authority.json'), 'utf8'));
  assert.equal(fencedDisk.pendingRestrictionRevision, prior.desiredRevision + 1);
  assert.equal(fencedDisk.controlCursor, cursorBeforePrior);
  assert.equal(plane.admission.recheckConnection(established).admit, false);
  const fencedHandshake = await runAppHandshake();
  assert.equal(fencedHandshake.kind, 'rejected');

  // The original ACK arrives late, commits at the center, and its response is lost.
  ackFault = 'lost';
  await assert.rejects(() => plane.pollOnce(0), /simulated ACK response loss/);
  assert.equal(plane.authority.current.controlCursor, cursorBeforePrior);
  assert.equal(plane.admission.recheckConnection(established).admit, false);
  await plane.stop();
  plane = makePlane();
  await plane.start({ registerHost: false });
  assert.equal(plane.authority.current.pendingRestrictionRevision, prior.desiredRevision + 1);
  assert.equal(plane.admission.recheckConnection(established).admit, false);
  assert.equal((await runAppHandshake()).kind, 'rejected');

  // Lose the restrictive ACK response as well. Only its exact reconciliation can clear the fence.
  ackFault = 'lost';
  await assert.rejects(() => plane.pollOnce(0), /simulated ACK response loss/);
  const afterRestriction = JSON.parse(readFileSync(join(planeDir, 'platform-authority.json'), 'utf8'));
  assert.equal(afterRestriction.controlCursor, fencedDisk.operationResults[prior.operationId].controlCursor);
  assert.equal(afterRestriction.operationResults[prior.operationId].resultDigest, fencedDisk.operationResults[prior.operationId].resultDigest);
  assert.equal(afterRestriction.pendingRestrictionRevision, prior.desiredRevision + 1);
  assert.equal(plane.admission.recheckConnection(established).admit, false);

  ackFault = undefined;
  const revPoll = await plane.pollOnce(0);
  assert.equal(revPoll.reconciliation[0].ack.status, 'applied');
  assert.equal(revPoll.reconciliation[0].delivery.kind, 'login-revocation');
  assert.equal(plane.authority.current.pendingRestrictionRevision, undefined);
  assert.equal(plane.admission.recheckConnection(established).admit, false);
  assert.equal(plane.authority.loginRevoked(login.principal.loginSessionId), true);
  // The signed policy payload stays pristine; the revocation lives in the separate
  // overlay and is folded in only for authorization decisions.
  assert.equal(plane.authority.current.policy.revokedLoginSessions.some(r => r.loginSessionId === login.principal.loginSessionId), false);
  assert.ok(plane.authority.effectivePolicy().revokedLoginSessions.some(r => r.loginSessionId === login.principal.loginSessionId));

  // A fresh App handshake presenting the SAME lease is REJECTED via the real
  // consumer (rejection, not eviction) because the login session is now revoked.
  const rejected = await runAppHandshake();
  assert.equal(rejected.kind, 'rejected', JSON.stringify(rejected));
  assert.equal(rejected.code, 'auth/invalid');

  // No further deliveries: the cursor advanced past the revocation.
  const done = await plane.control.poll(plane.authority.current.controlCursor, []);
  assert.deepEqual(done.deliveries, []);
});

test('bridge recovers a mode snapshot from durable state after the center accepted the ACK but the response was lost and the process restarted', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url') };
  const env = await setup(t, verifyPlatformControlFixtures([pin], [evidence]));

  await activate(env.call, env.bootstrap().token);
  const web = await webLogin(env.call);
  const { accountId } = web.principal.account;
  const submit = async (type, payload, expectedRevision, status = 202) =>
    expectJson(await post(env.call, '/api/v1/admin/control-operations',
      { type, payload, expectedRevision, operationId: operationId() }, web.headers), status);

  const planeDir = mkdtempSync(join(tmpdir(), 'bridge-plane-restart-'));
  t.after(() => rmSync(planeDir, { recursive: true, force: true }));
  const baseTransport = createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${env.port}`, origin });
  // Forward the ACK to the REAL gateway (which durably stores it) and only THEN
  // throw: this is exactly "the center accepted the ACK, but the response never
  // reached the bridge". We must NOT advance the local cursor / install the
  // snapshot, and after a restart the op must be recovered from durable state.
  const lossyTransport = {
    origin,
    async send(req) {
      const response = await baseTransport.send(req);
      if (req.path === '/api/v1/bridge/control-acks') {
        throw new Error('simulated ACK response loss after center commit');
      }
      return response;
    },
  };
  const hostIdentity = {
    publicKey: new Uint8Array(bridge.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)),
    privateKey: new Uint8Array(bridge.privateKey.export({ format: 'der', type: 'pkcs8' })),
  };
  const makePlane = transport => new FixturePlane({
    hostId, hostName: 'Fixture Host', hostIdentity, origin, platformId: env.issuer, dataDir: planeDir,
    dshVersion: 'fixture', bridgeVersion: 'fixture', transport,
  });

  // --- first plane: register the host, then request the mode change ----------
  const plane1 = makePlane(lossyTransport);
  await plane1.start({ registerHost: false });
  await plane1.registerHost();

  // --- gateway: approve host + request an exclusive mode change --------------
  const approval = expectJson(await post(env.call, '/api/v1/admin/control-operations',
    { type: 'instance.approval.set', payload: { hostId, approved: true }, expectedRevision: 0, operationId: operationId() }, web.headers), 200);
  assert.equal(approval.status, 'applied');
  const mode = await submit('instance.mode.set', { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId }, 1);
  assert.equal(mode.status, 'pending_sync');

  const modePoll = await plane1.control.poll(0, []);
  const modeDelivery = modePoll.deliveries[0];
  assert.equal(modeDelivery.operationId, mode.operationId);
  const deliveredCursor = modeDelivery.cursor;
  assert.equal(modeDelivery.kind, 'operation');
  // applyAndAck commits durably, then the ACK forwards to the gateway (stored) and
  // we get the simulated response loss here.
  await assert.rejects(() => plane1.control.applyAndAck(modeDelivery), /simulated ACK response loss/);

  // C-02: the ACK may only be sent once the FULL target host authority (mode +
  // owner + policy revision) is durably committed. After the simulated ACK
  // response loss the on-disk authority therefore already holds the exclusive
  // mode even though the consumed cursor was deliberately NOT advanced (it only
  // advances once the center accepted the ACK).
  const diskBefore = JSON.parse(readFileSync(join(planeDir, 'platform-authority.json'), 'utf8'));
  assert.equal(diskBefore.operationResults[mode.operationId].status, 'applied');
  assert.equal(diskBefore.controlCursor, 0);
  assert.equal(diskBefore.policy.mode, 'exclusive');
  assert.equal(diskBefore.policy.exclusiveOwnerAccountId, accountId);
  assert.equal(diskBefore.policy.policyRevision, mode.desiredRevision);
  assert.equal(plane1.authority.current.controlCursor, 0);
  assert.equal(plane1.authority.current.policy.mode, 'exclusive');
  assert.equal(plane1.authority.current.policy.exclusiveOwnerAccountId, accountId);

  // --- simulate a crash + restart: a brand-new plane over the SAME data dir ---
  const plane2 = makePlane(baseTransport);
  await plane2.start({ registerHost: false });
  // Recovered from DURABLE state, not the (now empty) in-memory pending set.
  assert.deepEqual(plane2.control.pendingReconciliations(), [mode.operationId]);
  assert.equal(plane2.authority.current.controlCursor, 0);
  assert.equal(plane2.authority.operationResult(mode.operationId).status, 'applied');

  // The center already consumed the ACK, so it will NOT redeliver the op — only
  // an explicit reconcile by the original id can recover it.
  const redelivered = await plane2.control.poll(0, []);
  assert.deepEqual(redelivered.deliveries, []);

  // pollOnce now derives the pending id from disk, reconciles against the real B
  // route (which returns the stored ACK + the signed confirmation snapshot), and
  // finalizes: cursor advances AND the mode snapshot is installed — in one
  // durable commit.
  await plane2.pollOnce(0);
  assert.equal(plane2.authority.current.controlCursor, deliveredCursor);
  assert.equal(plane2.authority.current.policyRevision, mode.desiredRevision);
  assert.equal(plane2.authority.current.policy.mode, 'exclusive');
  assert.equal(plane2.authority.current.policy.exclusiveOwnerAccountId, accountId);
  assert.deepEqual(plane2.control.pendingReconciliations(), []);
  const diskAfter = JSON.parse(readFileSync(join(planeDir, 'platform-authority.json'), 'utf8'));
  assert.equal(diskAfter.controlCursor, deliveredCursor);
  assert.equal(diskAfter.policy.mode, 'exclusive');

  // Nothing left to reconcile or deliver.
  const settled = await plane2.pollOnce(0);
  assert.deepEqual(settled.reconciliation, []);
  assert.deepEqual(settled.deliveries, []);
});

test('normal polling settles an exact consumed unknown only with current durable evidence', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const proof = sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url');
  const env = await setup(t, verifyPlatformControlFixtures([pin], [{ ...pin, signature: proof }]));
  await activate(env.call, env.bootstrap().token);
  const web = await webLogin(env.call);
  const { accountId } = web.principal.account;
  const submit = async (type, fields, expectedRevision, status = 202) => expectJson(await post(env.call,
    '/api/v1/admin/control-operations', { type, payload: { hostId, ...fields }, expectedRevision, operationId: operationId() }, web.headers), status);

  const dataDir = join(env.dir, 'bridge');
  mkdirSync(dataDir);
  const statePath = join(dataDir, 'platform-authority.json');
  const readDisk = () => JSON.parse(readFileSync(statePath, 'utf8'));
  let inventoryAvailable = false;
  const coordinatedTest = emptyCoordinatedInventory(dataDir, () => inventoryAvailable);
  const hostIdentity = {
    publicKey: new Uint8Array(bridge.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)),
    privateKey: new Uint8Array(bridge.privateKey.export({ format: 'der', type: 'pkcs8' })),
  };
  const baseTransport = createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${env.port}`, origin });
  let dropResponse = false;
  const transport = { origin, async send(req) {
    const response = await baseTransport.send(req);
    if (dropResponse && req.path === '/api/v1/bridge/control-acks') {
      assert.equal(response.status, 200, response.text);
      throw new Error('replacement ACK response lost');
    }
    return response;
  } };
  const makePlane = () => new PlatformPlane({ hostId, hostName: 'Fixture Host', hostIdentity, origin,
    platformId: env.issuer, dataDir, dshVersion: 'fixture', bridgeVersion: 'fixture', transport, coordinatedTest });
  let plane = makePlane();
  t.after(() => plane.stop());
  await plane.start({ registerHost: false });
  await plane.registerHost();
  await submit('instance.approval.set', { approved: true }, 0, 200);

  async function consumeUnknown(operation) {
    const [delivery] = (await plane.control.poll(plane.authority.current.controlCursor, [])).deliveries;
    assert.equal(delivery.operationId, operation.operationId);
    const { cursor, operationId, desiredRevision, baseAppliedRevision, kind, snapshot } = delivery;
    const { type, payload, expectedRevision, payloadHash, requestedBy } = parseControlOperation(delivery.operation);
    const deliveryDigest = digest(platformCanonicalJson({ cursor, operationId, desiredRevision, baseAppliedRevision, kind,
      operation: { operationId, type, payload, expectedRevision, desiredRevision, payloadHash, requestedBy }, revocation: null, snapshot }));
    const result = { operationId, status: 'unknown', resultRevision: null, controlCursor: cursor, error: null };
    const ack = { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) };
    // Seed the historical unknown outcome at both durable endpoints, with the exact signed delivery digest.
    plane.authority.mutate(draft => { draft.operationResults[operationId] = { ...ack,
      type: kind, desiredRevision, at: plane.time().now, deliveryDigest }; });
    const response = await prepareProof(env.call, { key: bridge, path: '/api/v1/bridge/control-acks', identity: { hostId }, body: ack });
    assert.deepEqual(expectJson(await response.send(), 200).ack, ack);
    return delivery;
  }

  const initial = await submit('instance.mode.set', { mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  const original = await consumeUnknown(initial);
  const unresolved = await plane.pollOnce(0);
  assert.equal(unresolved.reconciliation[0].ack.status, 'unknown');
  assert.equal(readDisk().controlCursor, original.cursor);
  assert.equal(readDisk().operationResults[initial.operationId].status, 'unknown');
  assert.equal(readDisk().policy, null);

  inventoryAvailable = true;
  dropResponse = true;
  await assert.rejects(() => plane.pollOnce(0), /replacement ACK response lost/);
  assert.equal(readDisk().operationResults[initial.operationId].reconcilesUnknown, true);
  assert.equal(readDisk().operationResults[initial.operationId].frozenPolicyDigest, digest(platformCanonicalJson(original.snapshot)));
  assert.equal(readDisk().policy.mode, 'shared');
  assert.equal(readDisk().signedPolicy.signature, original.snapshot.signature);

  await plane.stop();
  plane = makePlane();
  await plane.start({ registerHost: false });
  dropResponse = false;
  const recovered = await plane.pollOnce(0);
  assert.equal(recovered.reconciliation[0].ack.operationId, initial.operationId);
  assert.equal(recovered.reconciliation[0].ack.status, 'applied');
  assert.equal(readDisk().operationResults[initial.operationId].reconcilesUnknown, undefined);
  assert.deepEqual(plane.control.pendingReconciliations(), []);

  const member = await submit('instance.member.set', { accountId, status: 'enabled' }, initial.desiredRevision);
  await plane.pollOnce(0);
  const older = await submit('instance.mode.set', { mode: 'exclusive', exclusiveOwnerAccountId: accountId }, member.desiredRevision);
  await consumeUnknown(older);
  const disabled = await submit('instance.status.set', { status: 'disabled' }, older.desiredRevision);
  await plane.pollOnce(0);
  assert.equal(readDisk().policy.hostStatus, 'disabled');
  assert.equal(readDisk().policyRevision, disabled.desiredRevision);
  const superseded = await plane.pollOnce(0);
  assert.equal(superseded.reconciliation[0].ack.operationId, older.operationId);
  assert.equal(superseded.reconciliation[0].ack.status, 'unknown');
  assert.equal(readDisk().operationResults[older.operationId].status, 'unknown');
  assert.equal(readDisk().policyRevision, disabled.desiredRevision);
  assert.equal(readDisk().policy.mode, 'shared');
});

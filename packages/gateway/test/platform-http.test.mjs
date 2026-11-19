import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  PLATFORM_BRIDGE_SESSION_REPORTS_PATH, PLATFORM_MAX_HTTP_BODY_BYTES, PLATFORM_REPLAY_RETENTION_MS,
  PLATFORM_SHARE_AUTHORIZATIONS_PATH, platformCanonicalJson, platformShareTargetBytes, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { loadOrCreateAdminToken } from '../src/credentials.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../src/platform-control-test-capability.ts';
import { platformServices, startPlatform } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';

const origin = 'https://gateway.fixture.ts.net';
const host = new URL(origin).host;
const username = 'fixture.admin';
const password = ' fixtüre 密码 ';
const sessionCookie = '__Host-cetus-platform';
const csrfCookie = '__Host-cetus-csrf';
const hostId = `h_${'1'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;
const digest = value => createHash('sha256').update(value).digest('hex');
const operationId = () => `op_${randomBytes(16).toString('base64url')}`;
const encodeHeader = value => Buffer.from(platformCanonicalJson(value)).toString('base64url');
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

function readCookie(response, name, maxAge) {
  const raw = response.headers['set-cookie']?.find(line => line.startsWith(`${name}=`));
  assert.ok(raw, `missing ${name} Set-Cookie`);
  const [cookie, ...flags] = raw.split('; ');
  assert.deepEqual(flags.sort(), [`Max-Age=${maxAge}`, 'HttpOnly', 'Path=/', 'SameSite=Strict', 'Secure'].sort());
  return cookie;
}

async function setup(t, fixture, clock) {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-platform-http-'));
  const dbPath = join(dir, 'authority', 'platform.sqlite');
  const witnessPath = join(dir, 'witness', 'platform.sqlite');
  const signing = identityKey();
  const signingKey = signing.privateKey.export({ format: 'pem', type: 'pkcs8' });
  const options = { dbPath, witnessPath, origin, clock };
  let live;
  let failAfterWitness;
  t.after(async () => {
    try { await live?.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const store = new PlatformStore({ ...options, initialize: true });
  try { new PlatformSigning(store, signingKey).initialize(); } finally { store.close(); }
  const restart = async (capability = fixture) => {
    await live?.close();
    live = await startPlatform({ ...options, port: 0, signingKey, fixture: capability,
      fault(point) {
        if (point !== 'after-witness' || failAfterWitness === undefined) return;
        if (failAfterWitness === 0) {
          failAfterWitness = undefined;
          throw new Error('fixture: committed response unavailable');
        }
        failAfterWitness -= 1;
      },
    });
  };
  await restart();
  return {
    call: (path, input) => request(live.port, path, input), restart, dir, signing,
    audit: () => PlatformStore.inspect(dbPath, 100).audit,
    loseCommittedResponse: () => { failAfterWitness = 1; },
    readDb(query, ...params) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try { return db.prepare(query).all(...params); } finally { db.close(); }
    },
    bootstrap() {
      const local = new PlatformStore(options);
      try { return platformServices(local).auth.bootstrap(username, 'Fixture Admin'); } finally { local.close(); }
    },
  };
}

async function webCsrf(call, session) {
  const response = await call('/api/v1/auth/web-csrf', { headers: session ? { Cookie: session } : {} });
  const { csrf } = expectJson(response, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(csrf, /^[A-Za-z0-9_-]{43}$/);
  const cookie = session ?? readCookie(response, csrfCookie, 600);
  return { Origin: origin, Cookie: cookie, 'X-CSRF-Token': csrf };
}

async function activate(call, token) {
  const preauth = await webCsrf(call);
  assert.deepEqual(expectJson(await post(call, '/api/v1/auth/activate', { token, password }, preauth), 200), { completed: true });
}

async function webLogin(call, loginUsername = username) {
  const preauth = await webCsrf(call);
  const response = await post(call, '/api/v1/auth/login', { clientType: 'web', username: loginUsername, password }, preauth);
  const principal = expectJson(response, 200);
  assert.equal(principal.clientType, 'web');
  assert.ok(!Object.hasOwn(principal, 'accessToken') && !Object.hasOwn(principal, 'refreshToken'));
  const session = readCookie(response, sessionCookie, 43_200);
  assert.equal(readCookie(response, csrfCookie, 0), `${csrfCookie}=`);
  return { principal, headers: await webCsrf(call, session) };
}

async function prepareProof(call, { path, body, identity, key, token, method = 'POST' }) {
  const context = { deviceId: null, publicKey: null, hostId: null, registrationId: null, ...identity };
  const bodyDigest = digest(platformCanonicalJson(body));
  const headers = token === undefined ? {} : bearer(token);
  const challenge = expectJson(await post(call, '/api/v1/auth/challenges', { path, bodyDigest, ...context }, headers), 201);
  assert.equal(challenge.path, path);
  assert.equal(challenge.method, method);
  assert.equal(challenge.bodyDigest, bodyDigest);
  assert.equal(challenge.origin, origin);
  assert.equal(challenge.issuer, context.deviceId ?? context.hostId);
  const unsigned = { schemaVersion: 1, purpose: context.deviceId ? 'app-proof' : 'host-proof',
    issuer: challenge.issuer, audience: challenge.audience, kid: key.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge } };
  const send = ({ signer = key, payload = body, target = path } = {}) => {
    const signature = sign(null, platformSigningBytes(unsigned), signer.privateKey).toString('base64url');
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

function prepareRefresh(call, key, token, requestId) {
  return prepareProof(call, { path: '/api/v1/auth/refresh', body: { requestId }, identity: { deviceId }, key, token });
}

test('Web auth requires an exact Serve Host, Origin and session CSRF and audits the real actor', async t => {
  const env = await setup(t);
  const { call } = env;
  const preauth = await webCsrf(call);
  expectError(await post(call, '/api/v1/auth/bootstrap', { username, password }, preauth), 404, 'resource/not-found');
  assert.deepEqual(env.readDb('SELECT account_id FROM platform_users'), []);

  const admin = env.bootstrap();
  await activate(call, admin.token);
  const credentials = { clientType: 'web', username, password };
  expectError(await post(call, '/api/v1/auth/login', credentials, { ...preauth, Host: `${host}:443`, 'X-Forwarded-Host': host }), 403, 'permission/denied');
  for (const invalidOrigin of [undefined, `http://${host}`, `${origin}/`]) {
    const headers = { ...preauth, 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': host };
    if (invalidOrigin === undefined) delete headers.Origin;
    else headers.Origin = invalidOrigin;
    expectError(await post(call, '/api/v1/auth/login', credentials, headers), 403, 'permission/denied');
  }
  expectError(await post(call, '/api/v1/auth/login', credentials, { ...preauth, 'X-CSRF-Token': randomBytes(32).toString('base64url') }), 403, 'permission/denied');
  const { value: legacyToken } = await loadOrCreateAdminToken(join(env.dir, 'legacy-distribution'));
  expectError(await call('/api/v1/admin/users', { headers: bearer(legacyToken) }), 401, 'auth/invalid');
  expectError(await post(call, '/api/v1/auth/login', credentials, { ...preauth, ...bearer(legacyToken) }), 403, 'permission/denied');

  const web = await webLogin(call);
  assert.equal(web.principal.account.accountId, admin.account.accountId);
  assert.deepEqual(expectJson(await call('/api/v1/me', { headers: { Cookie: web.headers.Cookie } }), 200).account, web.principal.account);
  const consolePage = await call('/', { headers: { Cookie: web.headers.Cookie } });
  assert.equal(consolePage.status, 200);
  assert.match(consolePage.headers['content-type'], /^text\/html\b/);
  assert.match(consolePage.text, /Fixture Admin/);

  const path = '/api/v1/admin/users';
  const input = { username: 'fixture.user', displayName: 'Fixture User', role: 'user', operationId: operationId() };
  expectError(await post(call, path, input, preauth), 401, 'auth/invalid');
  expectError(await post(call, path, input, { ...web.headers, Origin: `${origin}/` }), 403, 'permission/denied');
  expectError(await post(call, path, input, { ...web.headers, 'X-CSRF-Token': preauth['X-CSRF-Token'] }), 403, 'permission/denied');
  expectError(await post(call, path, { ...input, actorId: 'local' }, web.headers), 400, 'request/invalid');
  const raw = body => call(path, { method: 'POST', headers: { ...web.headers, 'Content-Type': 'application/json' }, body });
  const canonical = platformCanonicalJson(input);
  expectError(await raw(`{"displayName":"Duplicate",${canonical.slice(1)}`), 400, 'request/invalid');
  expectError(await raw(` ${canonical}`), 400, 'request/invalid');
  expectError(await raw(platformCanonicalJson({ ...input, displayName: 'x'.repeat(PLATFORM_MAX_HTTP_BODY_BYTES) })), 413, 'request/too-large');

  const invited = expectJson(await post(call, path, input, web.headers), 201);
  await activate(call, invited.token);
  const user = await webLogin(call, input.username);
  assert.equal(user.principal.account.accountId, invited.account.accountId);
  expectError(await post(call, path, { ...input, username: 'other.user', operationId: operationId() }, user.headers), 403, 'permission/denied');
  const mutations = env.audit().filter(row => row.event === 'account.create');
  assert.deepEqual(mutations.map(({ actor, subject }) => [actor, subject]), [[admin.account.accountId, invited.account.accountId]]);

  const logout = await post(call, '/api/v1/auth/logout', { clientType: 'web' }, web.headers);
  assert.deepEqual(expectJson(logout, 200), { revoked: true });
  assert.equal(readCookie(logout, sessionCookie, 0), `${sessionCookie}=`);
  expectError(await call('/api/v1/me', { headers: { Cookie: web.headers.Cookie } }), 401, 'auth/invalid');
  assert.equal(expectJson(await call('/api/v1/me', { headers: { Cookie: user.headers.Cookie } }), 200).loginSessionId, user.principal.loginSessionId);

  const freshAdmin = await webLogin(call);
  const controlPath = '/api/v1/admin/control-operations';
  const role = (account, desiredRole) => ({ operationId: operationId(), expectedRevision: account.accountRevision,
    type: 'user.role.set', payload: { accountId: account.accountId, role: desiredRole } });
  expectJson(await post(call, controlPath, role(user.principal.account, 'admin'), freshAdmin.headers), 200);
  const secondAdmin = await webLogin(call, input.username);
  const race = await Promise.all([
    post(call, controlPath, role(secondAdmin.principal.account, 'user'), freshAdmin.headers),
    post(call, controlPath, role(freshAdmin.principal.account, 'user'), secondAdmin.headers),
  ]);
  assert.deepEqual(race.map(response => response.status).sort(), [200, 401]);
  assert.equal(env.readDb("SELECT count(*) AS n FROM platform_users WHERE role='admin' AND status='active'")[0].n, 1);
});

test('App proof is bound to its body and Ed25519 key, consumed once and stays consumed after restart', async t => {
  const env = await setup(t);
  const { call } = env;
  const admin = env.bootstrap();
  await activate(call, admin.token);
  const phone = identityKey();
  const proof = await prepareAppLogin(call, phone);
  expectError(await proof.send({ signer: identityKey() }), 401, 'auth/invalid');
  expectError(await proof.send({ payload: { clientType: 'app', username, password: `${password}changed` } }), 401, 'auth/invalid');

  const results = await Promise.all([proof.send(), proof.send()]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 401]);
  const login = expectJson(results.find(response => response.status === 200), 200);
  expectError(results.find(response => response.status === 401), 401, 'auth/replay');
  assert.equal(login.principal.account.accountId, admin.account.accountId);
  assert.equal(login.principal.deviceKeyFingerprint, phone.fingerprint);
  assert.equal(login.rotation, 1);
  assert.equal(env.audit().filter(row => row.event === 'login.app.open').length, 1);
  const [{ consumed_at: consumedAt }] = env.readDb('SELECT consumed_at FROM platform_challenges WHERE id=?', proof.challenge.challengeId);
  assert.ok(Number.isSafeInteger(consumedAt));

  const unused = await prepareAppLogin(call, phone);
  await env.restart();
  expectError(await proof.send(), 401, 'auth/replay');
  const next = expectJson(await unused.send(), 200);
  assert.notEqual(next.principal.loginSessionId, login.principal.loginSessionId);
});

test('App refresh rotates once for concurrent retries and recovers a committed response loss only before restart', async t => {
  const env = await setup(t);
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const requestId = operationId();
  const [first, concurrent] = await Promise.all([
    prepareRefresh(call, phone, login.refreshToken, requestId), prepareRefresh(call, phone, login.refreshToken, requestId),
  ]);
  assert.notEqual(first.challenge.challengeId, concurrent.challenge.challengeId);
  const replies = await Promise.all([first.send(), concurrent.send()]);
  const rotated = expectJson(replies[0], 200);
  assert.deepEqual(expectJson(replies[1], 200), rotated);
  assert.equal(rotated.rotation, 2);
  assert.equal(rotated.principal.loginSessionId, login.principal.loginSessionId);
  assert.equal(rotated.principal.absoluteExpiresAt, login.principal.absoluteExpiresAt);
  assert.notEqual(rotated.accessToken, login.accessToken);
  assert.notEqual(rotated.refreshToken, login.refreshToken);
  const changedRequest = await prepareRefresh(call, phone, login.refreshToken, operationId());
  expectError(await changedRequest.send(), 409, 'operation/conflict');

  const lostRequestId = operationId();
  const lost = await prepareRefresh(call, phone, rotated.refreshToken, lostRequestId);
  // Skip the proof rate-counter commit, then fault after the refresh and witness have committed.
  env.loseCommittedResponse();
  expectError(await lost.send(), 503, 'authority/unavailable');
  const stored = env.readDb('SELECT rotation, access_token_hash, refresh_token_hash FROM platform_login_sessions WHERE login_session_id=?', login.principal.loginSessionId);
  assert.equal(stored[0].rotation, 3);
  expectError(await lost.send(), 401, 'auth/replay');

  const retry = await prepareRefresh(call, phone, rotated.refreshToken, lostRequestId);
  const recovered = expectJson(await retry.send(), 200);
  assert.equal(recovered.rotation, 3);
  assert.equal(recovered.principal.absoluteExpiresAt, login.principal.absoluteExpiresAt);
  assert.equal(stored[0].access_token_hash, digest(recovered.accessToken));
  assert.equal(stored[0].refresh_token_hash, digest(recovered.refreshToken));
  assert.equal(env.audit().filter(row => row.event === 'login.refresh').length, 2);

  const pendingRetry = await prepareRefresh(call, phone, rotated.refreshToken, lostRequestId);
  await env.restart();
  expectError(await pendingRetry.send(), 401, 'auth/invalid');
  const next = expectJson(await (await prepareRefresh(call, phone, recovered.refreshToken, operationId())).send(), 200);
  assert.equal(next.rotation, 4);
  assert.equal(next.principal.absoluteExpiresAt, login.principal.absoluteExpiresAt);
});

test('without a verified host capability, Gateway records initial exclusive as blocked and never delivers it', async t => {
  const env = await setup(t);
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const { accountId } = web.principal.account;
  const bridge = identityKey();
  const registration = await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge,
    identity: { hostId, publicKey: bridge.raw },
    body: { hostId, publicKey: bridge.raw, displayName: 'Approved host', description: 'Isolated HTTP test',
      osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  assert.equal(expectJson(await registration.send(), 202).approval, 'pending');

  const submit = (input) => post(call, '/api/v1/admin/control-operations', input, web.headers);
  const approval = await submit({ operationId: operationId(), type: 'instance.approval.set', expectedRevision: 0,
    payload: { hostId, approved: true } });
  assert.equal(expectJson(approval, 200).status, 'applied');
  const intent = { operationId: operationId(), type: 'instance.mode.set', expectedRevision: 1,
    payload: { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId } };
  const blocked = expectJson(await submit(intent), 200);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.error, 'instance/mode-blocked');
  assert.equal(blocked.resultRevision, null);

  await env.restart();
  assert.deepEqual(expectJson(await submit(intent), 200), blocked);
  const [instance] = expectJson(await call('/api/v1/admin/instances', { headers: web.headers }), 200);
  assert.equal(instance.approval, 'approved');
  assert.equal(instance.mode, null);
  assert.equal(instance.exclusiveOwnerAccountId, null);
  assert.equal(instance.appliedRevision, 0);
  const poll = await prepareProof(call, { method: 'GET', path: '/api/v1/bridge/control', key: bridge,
    identity: { hostId }, body: { afterCursor: 0, reconcileOperationIds: [intent.operationId], waitMs: 0 } });
  const result = expectJson(await poll.send(), 200);
  assert.equal(result.controlCursor, 0);
  assert.deepEqual(result.deliveries, []);
});

test('approved fixture host applies signed control and a phone lease and receives a signed login revocation', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url') };
  const env = await setup(t, verifyPlatformControlFixtures([pin], [evidence]));
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const { accountId } = web.principal.account;
  const registerHost = await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge, identity: pin,
    body: { ...pin, displayName: 'Fixture Host', description: 'Loopback test host', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  assert.equal(expectJson(await registerHost.send(), 202).approval, 'pending');

  const submit = async (type, payload, expectedRevision, status = 202) => {
    const response = await post(call, '/api/v1/admin/control-operations', { type, payload, expectedRevision, operationId: operationId() }, web.headers);
    const operation = expectJson(response, status);
    assert.equal(operation.requestedBy, accountId);
    return operation;
  };
  const approvalIntent = { type: 'instance.approval.set', payload: { hostId, approved: true }, expectedRevision: 0, operationId: operationId() };
  for (const extra of [{ status: 'applied' }, { requestedBy: accountId }, { desiredRevision: 999 }, { unknownField: null }]) {
    expectError(await post(call, '/api/v1/admin/control-operations', { ...approvalIntent, ...extra }, web.headers), 400, 'request/invalid');
  }
  const approval = expectJson(await post(call, '/api/v1/admin/control-operations', approvalIntent, web.headers), 200);
  assert.equal(approval.status, 'applied');
  assert.equal(approval.requestedBy, accountId);
  const [approvedHost] = expectJson(await call('/api/v1/admin/instances', { headers: web.headers }), 200);
  assert.equal(approvedHost.hostId, hostId);
  assert.equal(approvedHost.approval, 'approved');
  assert.equal(approvedHost.hostKeyFingerprint, bridge.fingerprint);

  const keyset = expectJson(await call('/api/v1/trust/keys'), 200).keyset;
  assert.deepEqual(keyset.audience, { kind: 'platform', platformId: keyset.issuer });
  function verifyEnvelope(envelope, purpose, audience = { kind: 'host', hostId }) {
    assert.equal(envelope.purpose, purpose);
    assert.equal(envelope.issuer, keyset.issuer);
    assert.equal(envelope.kid, env.signing.fingerprint);
    assert.deepEqual(envelope.audience, audience);
    assert.ok(verify(null, platformSigningBytes(envelope), env.signing.publicKey, Buffer.from(envelope.signature, 'base64url')));
    return envelope.payload;
  }
  assert.equal(verifyEnvelope(keyset, 'keyset', keyset.audience).keys[0].publicKey, env.signing.raw);

  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const registerPhone = await prepareProof(call, { path: '/api/v1/registrations/phones', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { deviceId, publicKey: phone.raw } });
  const registration = expectJson(await registerPhone.send(), 202);
  assert.equal(registration.approval, 'pending');
  assert.equal(registration.accountId, accountId);
  const { registrationId } = registration;

  const poll = (afterCursor = 0, reconcileOperationIds = []) => prepareProof(call, { method: 'GET', path: '/api/v1/bridge/control', key: bridge,
    identity: { hostId }, body: { afterCursor, reconcileOperationIds, waitMs: 0 } });
  const ack = delivery => {
    const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    return prepareProof(call, { path: '/api/v1/bridge/control-acks', key: bridge, identity: { hostId },
      body: { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) } });
  };
  const acknowledge = async (delivery, operation) => {
    assert.equal(delivery.operationId, operation.operationId);
    const result = expectJson(await (await ack(delivery)).send(), 200);
    assert.equal(result.operation.status, 'applied');
    assert.equal(result.operation.resultRevision, delivery.desiredRevision);
    return result.delivery.snapshot;
  };
  const leaseProof = (token, targetHost = hostId) => prepareProof(call, { path: '/api/v1/business-leases', key: phone, token,
    identity: { deviceId, hostId: targetHost, registrationId }, body: { hostId: targetHost, registrationId } });

  const mode = await submit('instance.mode.set', { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId }, 1);
  assert.equal(mode.status, 'pending_sync');
  const bridgeProof = await poll();
  expectError(await bridgeProof.send({ signer: identityKey() }), 401, 'auth/invalid');
  expectError(await bridgeProof.send({ payload: { afterCursor: 0, reconcileOperationIds: [], waitMs: 1 } }), 401, 'auth/invalid');
  const [modeDelivery] = expectJson(await bridgeProof.send(), 200).deliveries;
  expectError(await bridgeProof.send(), 401, 'auth/replay');
  // The delivery carries the exact signed proposal the host must durably commit before it
  // ACKs, so the ACK can never confirm bytes the host does not already hold.
  const proposed = verifyEnvelope(modeDelivery.snapshot, 'host-policy');
  assert.equal(proposed.policyRevision, modeDelivery.desiredRevision);
  assert.equal(proposed.mode, 'exclusive');
  assert.equal(proposed.exclusiveOwnerAccountId, accountId);
  assert.deepEqual(proposed.members, []);
  const modeEnvelope = await acknowledge(modeDelivery, mode);
  await env.restart();
  const reconciled = expectJson(await (await poll(modeDelivery.cursor, [mode.operationId])).send(), 200).reconciliation;
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].operation.status, 'applied');
  assert.deepEqual(reconciled[0].delivery.snapshot, modeEnvelope);
  const modeSnapshot = verifyEnvelope(modeEnvelope, 'host-policy');
  assert.equal(modeSnapshot.policyRevision, modeDelivery.desiredRevision);
  assert.equal(modeSnapshot.mode, 'exclusive');
  assert.equal(modeSnapshot.exclusiveOwnerAccountId, accountId);
  const [appliedHost] = expectJson(await call('/api/v1/admin/instances', { headers: web.headers }), 200);
  assert.equal(appliedHost.mode, 'exclusive');
  assert.equal(appliedHost.exclusiveOwnerAccountId, accountId);
  assert.equal(appliedHost.appliedRevision, modeDelivery.desiredRevision);
  expectError(await (await leaseProof(login.accessToken)).send(), 403, 'device/not-approved');

  await submit('registration.approval.set', { registrationId, approved: true }, 0, 200);
  const missingMember = { error: 'permission/denied', reason: 'missing-member' };
  assert.deepEqual(expectJson(await (await leaseProof(login.accessToken)).send(), 403), missingMember);
  assert.deepEqual(expectJson(await (await leaseProof(login.accessToken, `h_${'f'.repeat(32)}`)).send(), 403), missingMember);
  const member = await submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
  const [memberDelivery] = expectJson(await (await poll(modeDelivery.cursor)).send(), 200).deliveries;
  const memberSnapshot = verifyEnvelope(await acknowledge(memberDelivery, member), 'host-policy');
  assert.equal(memberSnapshot.mode, 'exclusive');
  assert.equal(memberSnapshot.exclusiveOwnerAccountId, accountId);
  assert.deepEqual(expectJson(await (await leaseProof(login.accessToken)).send(), 403),
    { error: 'permission/denied', reason: 'missing-phone-grant' });
  const grant = await submit('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'enabled' }, 3);
  const [grantDelivery] = expectJson(await (await poll(memberDelivery.cursor)).send(), 200).deliveries;
  expectError(await (await leaseProof(login.accessToken)).send(), 403, 'permission/denied');
  const policy = verifyEnvelope(await acknowledge(grantDelivery, grant), 'host-policy');
  assert.equal(policy.policyRevision, 4);

  const lease = verifyEnvelope(expectJson(await (await leaseProof(login.accessToken)).send(), 200), 'business-lease');
  assert.equal(lease.accountId, accountId);
  assert.equal(lease.deviceId, deviceId);
  assert.equal(lease.hostId, hostId);
  assert.equal(lease.registrationId, registrationId);
  assert.equal(lease.deviceKeyFingerprint, phone.fingerprint);
  assert.equal(lease.policyRevision, policy.policyRevision);
  assert.equal(lease.loginSessionId, login.principal.loginSessionId);
  assert.equal(lease.loginAbsoluteExpiresAt, login.principal.absoluteExpiresAt);
  assert.ok(lease.issuedAt < lease.expiresAt && lease.expiresAt <= lease.loginAbsoluteExpiresAt);

  const other = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const racingLeaseProof = await leaseProof(login.accessToken);
  const staleLeaseProof = await leaseProof(login.accessToken);
  const logout = await prepareProof(call, { path: '/api/v1/auth/logout', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  const [logoutResponse, leaseResponse] = await Promise.all([logout.send(), racingLeaseProof.send()]);
  assert.deepEqual(expectJson(logoutResponse, 200), { revoked: true });
  let maxIssuedLeaseExpiresAt = lease.expiresAt;
  if (leaseResponse.status === 200) {
    const racingLease = verifyEnvelope(expectJson(leaseResponse, 200), 'business-lease');
    assert.equal(racingLease.loginSessionId, login.principal.loginSessionId);
    maxIssuedLeaseExpiresAt = Math.max(maxIssuedLeaseExpiresAt, racingLease.expiresAt);
  } else {
    expectError(leaseResponse, 401, 'auth/invalid');
  }
  expectError(await staleLeaseProof.send(), 401, 'auth/invalid');

  const [revocationDelivery] = expectJson(await (await poll(grantDelivery.cursor)).send(), 200).deliveries;
  assert.equal(revocationDelivery.kind, 'login-revocation');
  const revocation = verifyEnvelope(revocationDelivery.revocation, 'login-revocation');
  assert.equal(revocation.loginSessionId, login.principal.loginSessionId);
  assert.equal(revocation.maxIssuedLeaseExpiresAt, maxIssuedLeaseExpiresAt);
  assert.equal(revocation.retainUntil, Math.max(maxIssuedLeaseExpiresAt, revocation.revokedAt) + PLATFORM_REPLAY_RETENTION_MS);
  const result = expectJson(await (await ack(revocationDelivery)).send(), 200);
  assert.equal(result.operation, null);
  assert.deepEqual(result.delivery.revocation, revocationDelivery.revocation);
  const settled = expectJson(await (await poll(revocationDelivery.cursor)).send(), 200);
  assert.equal(settled.controlCursor, revocationDelivery.cursor);
  assert.deepEqual(settled.deliveries, []);
  const unaffected = verifyEnvelope(expectJson(await (await leaseProof(other.accessToken)).send(), 200), 'business-lease');
  assert.equal(unaffected.loginSessionId, other.principal.loginSessionId);

  const modeRaceLogin = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const modeRaceLease = verifyEnvelope(expectJson(await (await leaseProof(modeRaceLogin.accessToken)).send(), 200), 'business-lease');
  const switching = await submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, revocationDelivery.desiredRevision);
  const [switchDelivery] = expectJson(await (await poll(revocationDelivery.cursor)).send(), 200).deliveries;
  const modeRaceLogout = await prepareProof(call, { path: '/api/v1/auth/logout', key: phone, token: modeRaceLogin.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  assert.deepEqual(expectJson(await modeRaceLogout.send(), 200), { revoked: true });
  const switched = verifyEnvelope(await acknowledge(switchDelivery, switching), 'host-policy');
  assert.equal(switched.mode, 'shared');
  assert.equal(switched.exclusiveOwnerAccountId, null);
  assert.ok(switched.revokedLoginSessions.some(r => r.loginSessionId === login.principal.loginSessionId));
  // The confirmed bytes are exactly the signed switch proposal; the logout that raced the
  // ACK keeps its own standalone revocation delivery at the next cursor.
  assert.ok(!switched.revokedLoginSessions.some(r => r.loginSessionId === modeRaceLease.loginSessionId));
  const [nextRevocation] = expectJson(await (await poll(switchDelivery.cursor)).send(), 200).deliveries;
  assert.equal(nextRevocation.cursor, switchDelivery.cursor + 1);
  assert.equal(verifyEnvelope(nextRevocation.revocation, 'login-revocation').loginSessionId, modeRaceLease.loginSessionId);
  assert.equal(expectJson(await (await ack(nextRevocation)).send(), 200).ack.status, 'applied');

  await env.restart(null);
  expectError(await (await leaseProof(other.accessToken)).send(), 409, 'instance/mode-blocked');
});

test('shared fixture signs exact online share metadata and freezes only reported unassigned ACL assignments', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url') };
  const start = Date.now();
  let elapsed = 0;
  const env = await setup(t, verifyPlatformControlFixtures([pin], [evidence]), {
    wall: () => start + elapsed, monotonic: () => elapsed,
  });
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const accountId = web.principal.account.accountId;
  const invited = expectJson(await post(call, '/api/v1/admin/users', {
    username: 'fixture.receiver', displayName: 'Fixture Receiver', role: 'user', operationId: operationId(),
  }, web.headers), 201);
  const targetId = invited.account.accountId;
  await activate(call, invited.token);
  const recipient = await webLogin(call, 'fixture.receiver');
  const registerHost = await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge, identity: pin,
    body: { ...pin, displayName: 'Shared Fixture', description: 'Isolated', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  expectJson(await registerHost.send(), 202);

  const submit = (type, payload, expectedRevision, id = operationId()) => post(call, '/api/v1/admin/control-operations', {
    type, payload, expectedRevision, operationId: id,
  }, web.headers);
  let cursor = 0;
  const controlPoll = async (reconcileOperationIds = []) => expectJson(await (await prepareProof(call, {
    method: 'GET', path: '/api/v1/bridge/control', key: bridge, identity: { hostId },
    body: { afterCursor: cursor, waitMs: 0, reconcileOperationIds },
  })).send(), 200);
  const ack = async delivery => {
    const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    const response = await (await prepareProof(call, { path: '/api/v1/bridge/control-acks', key: bridge, identity: { hostId },
      body: { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) } })).send();
    cursor = delivery.cursor;
    return expectJson(response, 200);
  };
  const apply = async (type, payload, expectedRevision) => {
    const operation = expectJson(await submit(type, payload, expectedRevision), 202);
    const [delivery] = (await controlPoll()).deliveries;
    assert.equal(delivery.operationId, operation.operationId);
    assert.deepEqual((await ack(delivery)).delivery.snapshot, delivery.snapshot);
    return delivery;
  };
  expectJson(await submit('instance.approval.set', { hostId, approved: true }, 0), 200);
  await apply('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const { registrationId } = expectJson(await (await prepareProof(call, { path: '/api/v1/registrations/phones',
    key: phone, token: login.accessToken, identity: { deviceId }, body: { deviceId, publicKey: phone.raw } })).send(), 202);
  expectJson(await submit('registration.approval.set', { registrationId, approved: true }, 0), 200);
  await apply('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
  await apply('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'enabled' }, 3);
  const bindingPoll = await controlPoll();
  assert.deepEqual(bindingPoll.phoneBindings.map(({ accountId, registrationId, deviceId, publicKey }) =>
    ({ accountId, registrationId, deviceId, publicKey })), [{ accountId, registrationId, deviceId, publicKey: phone.raw }]);
  const ownerLease = expectJson(await (await prepareProof(call, { path: '/api/v1/business-leases',
    key: phone, token: login.accessToken, identity: { deviceId, hostId, registrationId }, body: { hostId, registrationId } })).send(), 200);
  const share = { ownerLease, sessionId: 'session-owned-in-bridge', operationId: `b${operationId()}`,
    expectedAclRevision: 6, sharedWithAccountIds: [targetId] };
  const shareProof = body => prepareProof(call, { path: PLATFORM_SHARE_AUTHORIZATIONS_PATH, key: bridge, identity: { hostId }, body });
  expectError(await post(call, PLATFORM_SHARE_AUTHORIZATIONS_PATH, share), 401, 'auth/invalid');
  expectError(await (await shareProof(share)).send(), 403, 'permission/denied');
  await apply('instance.member.set', { hostId, accountId: targetId, status: 'enabled' }, 4);
  expectError(await (await shareProof({ ...share, transcript: 'never-upload-content' })).send(), 400, 'request/invalid');
  expectError(await (await shareProof({ ...share, sharedWithAccountIds: [targetId, targetId] })).send(), 400, 'request/invalid');
  expectError(await (await shareProof({ ...share, ownerLease: { ...ownerLease,
    signature: randomBytes(64).toString('base64url') } })).send(), 401, 'auth/invalid');
  const proof = await shareProof(share);
  assert.equal(proof.challenge.purpose, 'session-share');
  expectError(await proof.send({ signer: identityKey() }), 401, 'auth/invalid');
  expectError(await proof.send({ payload: { ...share, sharedWithAccountIds: [] } }), 401, 'auth/invalid');
  const { receipt } = expectJson(await proof.send(), 200);
  assert.equal(receipt.purpose, 'session-share-receipt');
  assert.equal(receipt.issuer, ownerLease.issuer);
  assert.deepEqual(receipt.audience, { kind: 'host', hostId });
  assert.ok(verify(null, platformSigningBytes(receipt), env.signing.publicKey, Buffer.from(receipt.signature, 'base64url')));
  const { nonce, issuedAt, expiresAt } = receipt.payload;
  assert.equal(Buffer.from(nonce, 'base64url').length, 32);
  assert.ok(issuedAt < expiresAt && expiresAt - issuedAt <= 60_000 && expiresAt <= ownerLease.payload.expiresAt);
  assert.deepEqual(receipt.payload, { schemaVersion: 1, hostId, ownerAccountId: accountId, sessionId: share.sessionId,
    operationId: share.operationId, expectedAclRevision: 6, sharedWithDigest: digest(platformShareTargetBytes([targetId])),
    nonce, issuedAt, expiresAt });
  expectError(await proof.send(), 401, 'auth/replay');
  assert.deepEqual(expectJson(await (await shareProof(share)).send(), 200), { receipt });
  expectError(await (await shareProof({ ...share, sharedWithAccountIds: [] })).send(), 409, 'operation/conflict');
  assert.equal(env.audit().filter(row => row.event === 'session-share.issue').length, 1);

  const listing = `/api/v1/admin/instances/${hostId}/unassigned-sessions`;
  const inventory = { policyRevision: 5, sessions: [
    { sessionId: 'session-unassigned', workspaceId: 'workspace-opaque', createdAt: 17, status: 'unassigned', aclRevision: 3 },
    { sessionId: 'session-unknown', workspaceId: null, createdAt: null, status: 'unknown', aclRevision: null },
  ] };
  const report = body => prepareProof(call, { path: PLATFORM_BRIDGE_SESSION_REPORTS_PATH, key: bridge, identity: { hostId }, body });
  const assign = (sessionId, expectedAclRevision) => submit('session.owner.assign', { hostId, sessionId,
    ownerAccountId: targetId, ...(expectedAclRevision === undefined ? {} : { expectedAclRevision }) }, 5);
  expectError(await call(listing), 401, 'auth/invalid');
  expectError(await call(listing, { headers: recipient.headers }), 403, 'permission/denied');
  expectError(await assign('session-unassigned', 3), 409, 'revision/conflict');
  expectError(await (await report({ ...inventory, policyRevision: 4 })).send(), 409, 'revision/conflict');
  expectError(await (await report({ ...inventory, sessions: [{ ...inventory.sessions[0], title: 'never-upload-content' }] })).send(), 400, 'request/invalid');
  const reportProof = await report(inventory);
  const { observedAt } = expectJson(await reportProof.send(), 200);
  expectError(await reportProof.send(), 401, 'auth/replay');
  assert.deepEqual(expectJson(await call(listing, { headers: web.headers }), 200), { hostId, policyRevision: 5,
    observedAt, fresh: true, sessions: inventory.sessions });
  expectError(await assign('session-unknown', 3), 409, 'revision/conflict');
  expectError(await assign('session-unassigned', 4), 409, 'revision/conflict');
  expectError(await assign('session-unassigned', undefined), 400, 'request/invalid');
  const assignment = expectJson(await assign('session-unassigned', 3), 202);
  const [firstDelivery] = (await controlPoll()).deliveries;
  assert.equal(firstDelivery.operationId, assignment.operationId);
  assert.equal(firstDelivery.snapshot.payload.policyRevision, assignment.desiredRevision);
  assert.equal(firstDelivery.snapshot.payload.mode, 'shared');
  assert.equal(firstDelivery.operation.payload.expectedAclRevision, 3);
  assert.equal(expectJson(await call(listing, { headers: web.headers }), 200).fresh, false);
  await env.restart();
  assert.deepEqual(expectJson(await (await shareProof(share)).send(), 200), { receipt });
  const [retriedDelivery] = (await controlPoll()).deliveries;
  assert.deepEqual(retriedDelivery, firstDelivery);
  assert.deepEqual((await ack(retriedDelivery)).delivery, firstDelivery);
  assert.deepEqual((await controlPoll([assignment.operationId])).reconciliation[0].delivery, firstDelivery);
  assert.deepEqual(expectJson(await call(listing, { headers: web.headers }), 200), { hostId, policyRevision: null,
    observedAt: null, fresh: false, sessions: [] });
  const newInventory = { policyRevision: 6, sessions: [{ ...inventory.sessions[0], sessionId: 'session-still-unassigned' }] };
  const freshReport = expectJson(await (await report(newInventory)).send(), 200);
  elapsed += 60_000;
  assert.deepEqual(expectJson(await call(listing, { headers: web.headers }), 200), { hostId, policyRevision: 6,
    observedAt: freshReport.observedAt, fresh: false, sessions: [] });
  expectError(await submit('session.owner.assign', { hostId, sessionId: newInventory.sessions[0].sessionId,
    ownerAccountId: targetId, expectedAclRevision: 3 }, 6), 409, 'revision/conflict');
  expectError(await (await shareProof(share)).send(), 401, 'auth/expired');

  const grantRestriction = expectJson(await submit('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'revoked' }, 6), 202);
  const denied = expectJson(await (await shareProof(share)).send(), 403);
  assert.deepEqual(denied, { error: 'permission/denied' });
  const [restrictionDelivery] = (await controlPoll()).deliveries;
  assert.equal(restrictionDelivery.operationId, grantRestriction.operationId);
  await ack(restrictionDelivery);
  const logout = await prepareProof(call, { path: '/api/v1/auth/logout', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  expectJson(await logout.send(), 200);
  expectError(await (await shareProof(share)).send(), 401, 'auth/invalid');
  await env.restart(null);
  expectError(await (await shareProof(share)).send(), 409, 'instance/mode-blocked');
  expectError(await (await report({ ...inventory, sessions: [] })).send(), 409, 'instance/mode-blocked');
});

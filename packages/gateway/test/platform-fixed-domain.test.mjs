import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  PLATFORM_BUSINESS_BINDINGS_PATH, PLATFORM_BUSINESS_CONNECT_PATH, PLATFORM_MAX_LIFETIME_MS,
  parsePlatformBusinessBinding, parsePlatformBusinessConnectResponse,
  platformBindingIdFromDigest, platformBindingIdInput, platformCanonicalJson, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { platformId } from '../src/platform-common.ts';
import { controlAckResultDigest, PlatformControl } from '../src/platform-control.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../src/platform-control-test-capability.ts';
import { businessBindingId, wholeDomainConsent } from '../src/platform-fixed-domain.ts';
import { platformServices, startPlatform } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';

const NOW = 1_800_000_000_000;
const origin = 'https://gateway.fixture.example.com';
const host = new URL(origin).host;
const username = 'fixture.admin';
const password = ' fixtüre 密码 ';
const hostId = `h_${'1'.repeat(32)}`;
const otherHostId = `h_${'3'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;
const secondDeviceId = `d_${'4'.repeat(32)}`;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const rawKey = key => key.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const fingerprint = publicKey => digest(Buffer.from(publicKey, 'base64url'));
const domainId = digest('fixed-domain-fixture');
const otherDomainId = digest('other-domain-fixture');
const endpoint = { socketUrl: 'wss://fixed.fixture.ts.net/mobile/v3', tlsSpkiSha256B64: Buffer.alloc(32, 7).toString('base64') };

function bindingSubject({ accountId, registrationId, deviceId, deviceKeyFingerprint, issuer }) {
  return {
    platformId: issuer, platformOrigin: origin, accountId, hostId, registrationId, deviceId, deviceKeyFingerprint,
  };
}

function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-fixed-domain-'));
  let now = NOW;
  let fail;
  const store = new PlatformStore({ dbPath: join(dir, 'authority.sqlite'), witnessPath: join(dir, 'witness.sqlite'),
    origin, initialize: true, clock: { wall: () => now, monotonic: () => now - NOW },
    fault(point) { if (point === fail) throw new Error(`fixture fault: ${point}`); } });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const admin = platformId('acc_');
  const person = platformId('acc_');
  store.transaction(at => {
    const insert = store.db.prepare(`INSERT INTO platform_users(account_id,username,display_name,role,status,account_epoch,
      password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`);
    insert.run(admin, 'fixed.admin', 'Fixed Admin', 'admin', 'active', 1, 'fixture-hash', at, at);
    insert.run(person, 'fixed.person', 'Fixed Person', 'user', 'active', 1, 'fixture-hash', at, at);
  });
  const hostKey = generateKeyPairSync('ed25519');
  const hostPublicKey = rawKey(hostKey);
  const pin = { hostId, publicKey: hostPublicKey };
  const fixture = options.verifiedFixture ? verifyPlatformControlFixtures([pin], [{ ...pin,
    signature: sign(null, platformControlFixtureBytes(pin), hostKey.privateKey).toString('base64url'),
  }]) : undefined;
  const control = new PlatformControl(store, fixture);
  control.registerHost({ hostId, publicKey: hostPublicKey, displayName: 'Fixed host', description: 'Fixed domain fixture',
    osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture',
    fixedOwnerDomainId: options.domainId ?? domainId, endpoint: options.endpoint === null ? undefined : (options.endpoint ?? endpoint) });
  const phoneKey = generateKeyPairSync('ed25519');
  const phonePublicKey = rawKey(phoneKey);
  const registration = control.registerPhone(admin, { deviceId, publicKey: phonePublicKey });
  const submit = (type, payload, expectedRevision, operationId = platformId('op_')) =>
    control.submit(admin, { type, payload, expectedRevision, operationId });
  const ackFor = (delivery, status = 'applied', error = null) => {
    const result = { operationId: delivery.operationId, status,
      resultRevision: status === 'applied' ? delivery.desiredRevision : null, controlCursor: delivery.cursor, error };
    return { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) };
  };
  const applyNext = () => {
    const delivery = control.poll(hostId).deliveries[0];
    assert.ok(delivery, 'expected a pending control delivery');
    control.ack(hostId, ackFor(delivery));
    return delivery;
  };
  const claim = (input = {}) => control.claimFixedOwner(admin, { hostId, domainId,
    ownerAccountId: admin, operationId: platformId('op_'), expectedRevision: 1, consent: wholeDomainConsent, ...input });
  return { store, control, admin, person, hostKey, hostPublicKey, phoneKey, phonePublicKey, hostId, registration,
    submit, ackFor, applyNext, claim, now: () => now, advance: ms => { now += ms; }, fault: point => { fail = point; } };
}

function registerHost(env, targetHostId, { domain = domainId, endpoint: reported = endpoint } = {}) {
  const key = generateKeyPairSync('ed25519');
  env.control.registerHost({ hostId: targetHostId, publicKey: rawKey(key), displayName: 'Additional host',
    description: 'Fixed domain fixture host', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture',
    fixedOwnerDomainId: domain ?? undefined, endpoint: domain === null ? undefined : (reported ?? undefined) });
  return rawKey(key);
}

function applyFixedOwner(env) {
  const approval = env.submit('instance.approval.set', { hostId: env.hostId, approved: true }, 0);
  assert.equal(approval.status, 'applied');
  assert.equal(approval.desiredRevision, 1);
  const claim = env.claim();
  assert.equal(claim.status, 'pending_sync');
  assert.equal(claim.desiredRevision, 2);
  assert.equal(env.control.snapshot(env.hostId), null);
  const proposal = env.applyNext().snapshot;
  assert.equal(proposal.policyRevision, 2);
  assert.equal(proposal.mode, 'exclusive');
  assert.equal(proposal.exclusiveOwnerAccountId, env.admin);
  assert.equal(proposal.fixedOwnerDomainId, domainId);
  const checkpoint = env.control.poll(env.hostId);
  assert.deepEqual(checkpoint.fixedOwnerCheckpoint,
    { domainId, ownerId: env.admin, policyRevision: 2, controlCursor: 1 });
  env.submit('instance.member.set', { hostId: env.hostId, accountId: env.admin, status: 'enabled' }, 2);
  env.applyNext();
  env.submit('registration.approval.set', { registrationId: env.registration.registrationId, approved: true }, 0);
  const grant = env.submit('instance.phone-grant.set', { hostId: env.hostId, accountId: env.admin,
    registrationId: env.registration.registrationId, deviceId: env.registration.deviceId, status: 'enabled' }, 3);
  assert.equal(grant.status, 'pending_sync');
  env.applyNext();
}

function approvePhone(env, registration) {
  return env.submit('registration.approval.set', { registrationId: registration.registrationId, approved: true }, 0);
}

test('whole-domain consent claims one domain for one fixed owner and refuses conflicting claims', t => {
  const env = setup(t);
  const { control, admin, person } = env;
  assert.throws(() => control.claimFixedOwner(person, { hostId, domainId, ownerAccountId: person,
    operationId: platformId('op_'), expectedRevision: 0, consent: wholeDomainConsent }), { code: 'permission/denied' });
  assert.throws(() => env.claim({ consent: 'all-existing-history' }), { code: 'request/invalid' });
  assert.throws(() => env.claim({ domainId: 'not-a-domain' }), { code: 'request/invalid' });

  // A host that never reported the domain cannot reserve it.
  registerHost(env, `h_${'5'.repeat(32)}`, { domain: null });
  assert.throws(() => control.claimFixedOwner(admin, { hostId: `h_${'5'.repeat(32)}`, domainId,
    ownerAccountId: admin, operationId: platformId('op_'), expectedRevision: 0, consent: wholeDomainConsent }),
  { code: 'instance/mode-blocked' });

  const operationId = platformId('op_');
  assert.equal(env.submit('instance.approval.set', { hostId, approved: true }, 0).status, 'applied');
  const first = env.claim({ operationId });
  assert.equal(first.status, 'pending_sync');
  env.applyNext();
  assert.equal(control.snapshot(hostId).fixedOwnerDomainId, domainId);
  // The exact same consent replay is idempotent.
  const replay = env.claim({ operationId });
  assert.equal(replay.status, 'applied');
  assert.equal(replay.operationId, operationId);
  assert.throws(() => env.claim({ operationId, ownerAccountId: person }), { code: 'operation/conflict' });
  assert.throws(() => env.claim({ operationId, domainId: otherDomainId, expectedRevision: 2 }), { code: 'operation/conflict' });
  // Once applied the host can never be claimed again.
  assert.throws(() => env.claim({ expectedRevision: 2 }), { code: 'instance/mode-blocked' });

  // A second host cannot claim the same domain.
  registerHost(env, otherHostId);
  assert.throws(() => control.claimFixedOwner(admin, { hostId: otherHostId, domainId, ownerAccountId: admin,
    operationId: platformId('op_'), expectedRevision: 0, consent: wholeDomainConsent }), { code: 'instance/mode-blocked' });
  // A host may only claim the domain it reported.
  const otherDomainHost = `h_${'6'.repeat(32)}`;
  registerHost(env, otherDomainHost, { domain: otherDomainId });
  assert.throws(() => control.claimFixedOwner(admin, { hostId: otherDomainHost, domainId, ownerAccountId: admin,
    operationId: platformId('op_'), expectedRevision: 1, consent: wholeDomainConsent }), { code: 'instance/mode-blocked' });

  // Endpoints are validated before they can ever be pinned.
  const invalidEndpoints = [
    { socketUrl: 'wss://example.com/mobile/v3', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64 },
    { socketUrl: 'http://fixed.fixture.ts.net/mobile/v3', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64 },
    { socketUrl: 'wss://fixed.fixture.ts.net/other/v3', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64 },
    { socketUrl: 'wss://fixed.fixture.ts.net/mobile/v3?x=1', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64 },
    { socketUrl: 'wss://fixed.fixture.ts.net/mobile/v3', tlsSpkiSha256B64: Buffer.alloc(31, 7).toString('base64') },
    { socketUrl: 'wss://fixed.fixture.ts.net/mobile/v3', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64, extra: true },
  ];
  for (const [index, invalid] of invalidEndpoints.entries()) {
    const key = generateKeyPairSync('ed25519');
    const suffix = '789abc'[index];
    assert.throws(() => control.registerHost({ hostId: `h_${suffix.repeat(32)}`, publicKey: rawKey(key),
      displayName: 'Invalid endpoint', description: 'Invalid endpoint', osVersion: 'fixture', dshVersion: 'fixture',
      bridgeVersion: 'fixture', fixedOwnerDomainId: otherDomainId, endpoint: invalid }), { code: 'request/invalid' });
  }
});

test('poll exposes the fixed owner checkpoint and a deterministic owner-scoped phone binding list', t => {
  const env = setup(t);
  applyFixedOwner(env);
  const phoneKey = env.phonePublicKey;
  const single = env.control.poll(hostId);
  assert.deepEqual(single.fixedOwnerCheckpoint,
    { domainId, ownerId: env.admin, policyRevision: 4, controlCursor: 3 });
  assert.deepEqual(single.deliveries, []);
  assert.equal(single.phoneBindings.length, 1);
  const expectedSubject = bindingSubject({ accountId: env.admin, registrationId: env.registration.registrationId,
    deviceId, deviceKeyFingerprint: fingerprint(phoneKey), issuer: env.store.issuer });
  assert.deepEqual(single.phoneBindings[0], { bindingId: businessBindingId(expectedSubject),
    accountId: env.admin, registrationId: env.registration.registrationId, deviceId, publicKey: phoneKey });

  // A second approved phone with an applied grant is listed, ordered by registration id.
  const secondKey = generateKeyPairSync('ed25519');
  const second = env.control.registerPhone(env.admin, { deviceId: secondDeviceId, publicKey: rawKey(secondKey) });
  approvePhone(env, second);
  const grant = env.submit('instance.phone-grant.set', { hostId, accountId: env.admin,
    registrationId: second.registrationId, deviceId: secondDeviceId, status: 'enabled' }, 4);
  assert.equal(grant.status, 'pending_sync');
  env.applyNext();
  const both = env.control.poll(hostId);
  assert.equal(both.fixedOwnerCheckpoint.policyRevision, 5);
  assert.equal(both.fixedOwnerCheckpoint.controlCursor, 4);
  const sorted = [env.registration.registrationId, second.registrationId].sort();
  assert.deepEqual(both.phoneBindings.map(item => item.registrationId), sorted);
  const expected = new Map([
    [env.registration.registrationId, { phoneKey, deviceId }],
    [second.registrationId, { phoneKey: rawKey(secondKey), deviceId: secondDeviceId }],
  ]);
  for (const item of both.phoneBindings) {
    const known = expected.get(item.registrationId);
    assert.deepEqual(item, { bindingId: businessBindingId(bindingSubject({ accountId: env.admin,
      registrationId: item.registrationId, deviceId: known.deviceId,
      deviceKeyFingerprint: fingerprint(known.phoneKey), issuer: env.store.issuer })),
    accountId: env.admin, registrationId: item.registrationId, deviceId: known.deviceId, publicKey: known.phoneKey });
  }
  // A registration whose enabled grant is not applied yet never leaks into the binding list.
  const third = env.control.registerPhone(env.admin, { deviceId: `d_${'7'.repeat(32)}`, publicKey: rawKey(generateKeyPairSync('ed25519')) });
  approvePhone(env, third);
  env.submit('instance.phone-grant.set', { hostId, accountId: env.admin, registrationId: third.registrationId,
    deviceId: third.deviceId, status: 'enabled' }, 5);
  assert.equal(env.control.poll(hostId).phoneBindings.length, 2);

  // Hosts without a claim expose neither key.
  const unclaimed = `h_${'8'.repeat(32)}`;
  registerHost(env, unclaimed);
  const plain = env.control.poll(unclaimed);
  assert.deepEqual(plain.deliveries, []);
  assert.equal(Object.hasOwn(plain, 'fixedOwnerCheckpoint'), false);
  assert.equal(Object.hasOwn(plain, 'phoneBindings'), false);
});

test('business binding requires the applied fixed owner state and the snapshot approved phone grant', t => {
  const env = setup(t);
  applyFixedOwner(env);
  const subject = bindingSubject({ accountId: env.admin, registrationId: env.registration.registrationId,
    deviceId, deviceKeyFingerprint: fingerprint(env.phonePublicKey), issuer: env.store.issuer });
  const binding = env.control.businessBinding({ accountId: env.admin, hostId, registrationId: env.registration.registrationId,
    deviceId, now: env.now() });
  assert.deepEqual(parsePlatformBusinessBinding(binding), binding);
  assert.deepEqual(binding, { ...subject, bindingId: businessBindingId(subject), socketUrl: endpoint.socketUrl,
    tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64, hostPublicKey: env.hostPublicKey,
    hostKeyFingerprint: fingerprint(env.hostPublicKey), expiresAt: env.control.snapshot(hostId).expiresAt });
  assert.deepEqual(parsePlatformBusinessBinding(binding),
    parsePlatformBusinessBinding({ ...binding }));
  assert.throws(() => env.control.businessBinding({ accountId: env.admin, hostId,
    registrationId: env.registration.registrationId, deviceId, now: env.now() + 1 }), { code: 'authority/unavailable' });
  assert.throws(() => env.control.businessBinding({ accountId: env.person, hostId,
    registrationId: env.registration.registrationId, deviceId, now: env.now() }), { code: 'permission/denied' });

  // A host without any claim has no business binding.
  const unclaimed = `h_${'8'.repeat(32)}`;
  registerHost(env, unclaimed);
  env.submit('instance.approval.set', { hostId: unclaimed, approved: true }, 0);
  assert.throws(() => env.control.businessBinding({ accountId: env.admin, hostId: unclaimed,
    registrationId: env.registration.registrationId, deviceId, now: env.now() }), { code: 'instance/mode-blocked' });

  // A registration without a grant is denied; a grant that the applied snapshot does not carry
  // as enabled is not approved on the device path.
  const secondKey = generateKeyPairSync('ed25519');
  const second = env.control.registerPhone(env.admin, { deviceId: secondDeviceId, publicKey: rawKey(secondKey) });
  approvePhone(env, second);
  assert.throws(() => env.control.businessBinding({ accountId: env.admin, hostId, registrationId: second.registrationId,
    deviceId: secondDeviceId, now: env.now() }), { code: 'permission/denied' });
  env.submit('instance.phone-grant.set', { hostId, accountId: env.admin, registrationId: second.registrationId,
    deviceId: secondDeviceId, status: 'enabled' }, 4);
  assert.throws(() => env.control.businessBinding({ accountId: env.admin, hostId, registrationId: second.registrationId,
    deviceId: secondDeviceId, now: env.now() }), { code: 'device/not-approved' });

  // The applied policy must still be alive.
  env.advance(PLATFORM_MAX_LIFETIME_MS + 1);
  assert.throws(() => env.control.businessBinding({ accountId: env.admin, hostId,
    registrationId: env.registration.registrationId, deviceId, now: env.now() }), { code: 'auth/expired' });

  // The reported endpoint is part of the contract.
  const noEndpoint = setup(t, { endpoint: null });
  applyFixedOwner(noEndpoint);
  assert.throws(() => noEndpoint.control.businessBinding({ accountId: noEndpoint.admin, hostId: noEndpoint.hostId,
    registrationId: noEndpoint.registration.registrationId, deviceId, now: noEndpoint.now() }),
  { code: 'instance/mode-blocked' });
});

test('verified shared fixture binds a live phone subject to the reported host endpoint and control roster', t => {
  const env = setup(t, { verifiedFixture: true });
  const { admin, control, registration, store, submit, applyNext } = env;
  submit('instance.approval.set', { hostId, approved: true }, 0);
  submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  applyNext();
  submit('instance.member.set', { hostId, accountId: admin, status: 'enabled' }, 2);
  applyNext();
  approvePhone(env, registration);
  const registrationId = registration.registrationId;
  const grant = { hostId, accountId: admin, registrationId, deviceId, status: 'enabled' };
  submit('instance.phone-grant.set', grant, 3);
  applyNext();
  const loginSessionId = platformId('ls_');
  store.transaction(now => {
    store.db.prepare(`INSERT INTO platform_login_sessions VALUES(?,?,'app',?,?,?,1,?,?,?,?,NULL)`)
      .run(loginSessionId, admin, registration.deviceKeyFingerprint, loginSessionId + 'a', loginSessionId + 'r',
        now, now, now + 60_000, now + 3_600_000);
  });
  const input = { accountId: admin, hostId, registrationId, deviceId, loginSessionId, now: env.now() };
  const binding = control.businessBinding(input);
  assert.deepEqual(parsePlatformBusinessBinding(binding), binding);
  assert.equal(binding.socketUrl, endpoint.socketUrl);
  assert.equal(binding.hostPublicKey, env.hostPublicKey);
  assert.deepEqual(control.poll(hostId).phoneBindings, [{ bindingId: binding.bindingId,
    accountId: admin, registrationId, deviceId, publicKey: env.phonePublicKey }]);
  assert.throws(() => new PlatformControl(store).businessBinding(input), { code: 'instance/mode-blocked' });
  submit('instance.phone-grant.set', { ...grant, status: 'revoked' }, 4);
  assert.throws(() => control.businessBinding(input), { code: 'permission/denied' });
});

// ---------------------------------------------------------------------------------------------
// HTTP route fixture: the claim itself has no public route, so the fixed owner state is produced
// through the production control service while the loopback server is stopped.

const sessionCookie = '__Host-cetus-platform';
const csrfCookie = '__Host-cetus-csrf';

function identityKey() {
  const pair = generateKeyPairSync('ed25519');
  const raw = rawKey(pair);
  return { ...pair, raw, fingerprint: fingerprint(raw) };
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

async function httpSetup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-fixed-domain-http-'));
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
  const restart = async () => {
    await live?.close();
    live = await startPlatform({ ...options, port: 0, signingKey });
  };
  const stop = async () => { await live?.close(); live = undefined; };
  const withControl = fn => {
    const local = new PlatformStore(options);
    try { return fn(new PlatformControl(local), local); } finally { local.close(); }
  };
  await restart();
  return {
    call: (path, input) => request(live.port, path, input), restart, stop, withControl, signing, dir,
    bootstrap() {
      const local = new PlatformStore(options);
      try { return platformServices(local).auth.bootstrap(username, 'Fixture Admin'); } finally { local.close(); }
    },
  };
}

async function webCsrf(call, session) {
  const response = await call('/api/v1/auth/web-csrf', { headers: session ? { Cookie: session } : {} });
  const { csrf } = expectJson(response, 200);
  const cookie = session ?? readCookie(response, csrfCookie, 600);
  return { Origin: origin, Cookie: cookie, 'X-CSRF-Token': csrf };
}

async function activate(call, token) {
  const preauth = await webCsrf(call);
  expectJson(await post(call, '/api/v1/auth/activate', { token, password }, preauth), 200);
}

async function webLogin(call, loginUsername = username) {
  const preauth = await webCsrf(call);
  const response = await post(call, '/api/v1/auth/login', { clientType: 'web', username: loginUsername, password }, preauth);
  expectJson(response, 200);
  const session = readCookie(response, sessionCookie, 43_200);
  assert.equal(readCookie(response, csrfCookie, 0), `${csrfCookie}=`);
  return { headers: await webCsrf(call, session) };
}

async function prepareProof(call, { path, body, identity, key, token, method = 'POST' }) {
  const context = { deviceId: null, publicKey: null, hostId: null, registrationId: null, ...identity };
  const bodyDigest = digest(platformCanonicalJson(body));
  const headers = token === undefined ? {} : { Authorization: `Bearer ${token}` };
  const challenge = expectJson(await post(call, '/api/v1/auth/challenges', { path, bodyDigest, ...context }, headers), 201);
  assert.equal(challenge.path, path);
  assert.equal(challenge.method, method);
  assert.equal(challenge.bodyDigest, bodyDigest);
  const unsigned = { schemaVersion: 1, purpose: context.deviceId ? 'app-proof' : 'host-proof',
    issuer: challenge.issuer, audience: challenge.audience, kid: key.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge } };
  const signature = sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url');
  const proofHeaders = { ...headers, 'X-Platform-Proof': Buffer.from(platformCanonicalJson({ ...unsigned, signature })).toString('base64url'),
    'X-Platform-Identity': Buffer.from(platformCanonicalJson(context)).toString('base64url') };
  const send = payload => method === 'GET'
    ? call(path, { headers: { ...proofHeaders, 'X-Platform-Poll': Buffer.from(platformCanonicalJson(payload)).toString('base64url') } })
    : post(call, path, payload, proofHeaders);
  return { send: () => send(body), challenge };
}

test('POST business-bindings requires a bound phone proof and returns the center-authorized binding', async t => {
  const env = await httpSetup(t);
  const admin = env.bootstrap();
  await activate(env.call, admin.token);
  const accountId = admin.account.accountId;
  const phone = identityKey();
  const login = expectJson(await (async () => {
    const headers = {};
    const identity = { deviceId, publicKey: phone.raw };
    const bodyDigest = digest(platformCanonicalJson({ clientType: 'app', username, password }));
    const challenge = expectJson(await post(env.call, '/api/v1/auth/challenges',
      { path: '/api/v1/auth/login', bodyDigest, ...identity, hostId: null, registrationId: null }, headers), 201);
    const unsigned = { schemaVersion: 1, purpose: 'app-proof', issuer: challenge.issuer, audience: challenge.audience,
      kid: phone.fingerprint, payload: { schemaVersion: 1, keyFingerprint: phone.fingerprint, challenge } };
    const signature = sign(null, platformSigningBytes(unsigned), phone.privateKey).toString('base64url');
    return post(env.call, '/api/v1/auth/login', { clientType: 'app', username, password }, {
      'X-Platform-Proof': Buffer.from(platformCanonicalJson({ ...unsigned, signature })).toString('base64url'),
      'X-Platform-Identity': Buffer.from(platformCanonicalJson({ deviceId, publicKey: phone.raw, hostId: null, registrationId: null })).toString('base64url'),
    });
  })(), 200);
  const registerPhone = await prepareProof(env.call, { path: '/api/v1/registrations/phones', key: phone,
    token: login.accessToken, identity: { deviceId }, body: { deviceId, publicKey: phone.raw } });
  const registration = expectJson(await registerPhone.send(), 202);

  const bridge = identityKey();
  await env.stop();
  env.withControl(control => {
    control.registerHost({ hostId, publicKey: bridge.raw, displayName: 'Fixed http host',
      description: 'Fixed domain http fixture', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture',
      fixedOwnerDomainId: domainId, endpoint });
    const submit = (type, payload, expectedRevision) =>
      control.submit(accountId, { type, payload, expectedRevision, operationId: platformId('op_') });
    const ackFor = delivery => {
      const result = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision,
        controlCursor: delivery.cursor, error: null };
      return { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) };
    };
    const applyNext = () => {
      const delivery = control.poll(hostId).deliveries[0];
      assert.ok(delivery, 'expected a pending control delivery');
      control.ack(hostId, ackFor(delivery));
    };
    submit('instance.approval.set', { hostId, approved: true }, 0);
    control.claimFixedOwner(accountId, { hostId, domainId, ownerAccountId: accountId,
      operationId: platformId('op_'), expectedRevision: 1, consent: wholeDomainConsent });
    applyNext();
    submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
    applyNext();
    submit('registration.approval.set', { registrationId: registration.registrationId, approved: true }, 0);
    submit('instance.phone-grant.set', { hostId, accountId, registrationId: registration.registrationId,
      deviceId, status: 'enabled' }, 3);
    applyNext();
    assert.equal(control.poll(hostId).fixedOwnerCheckpoint.policyRevision, 4);
  });
  await env.restart();

  const issuer = expectJson(await env.call('/api/v1/trust/keys'), 200).keyset.issuer;
  const proof = await prepareProof(env.call, { path: PLATFORM_BUSINESS_BINDINGS_PATH, key: phone, token: login.accessToken,
    identity: { deviceId, hostId, registrationId: registration.registrationId }, body: { hostId, registrationId: registration.registrationId } });
  const { binding } = expectJson(await proof.send(), 200);
  assert.deepEqual(parsePlatformBusinessBinding(binding), binding);
  const subject = bindingSubject({ accountId, registrationId: registration.registrationId, deviceId,
    deviceKeyFingerprint: phone.fingerprint, issuer });
  assert.deepEqual(binding, { ...subject, bindingId: platformBindingIdFromDigest(digest(platformBindingIdInput(subject))),
    socketUrl: endpoint.socketUrl, tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64, hostPublicKey: bridge.raw,
    hostKeyFingerprint: bridge.fingerprint, expiresAt: binding.expiresAt });
  assert.equal(binding.bindingId, businessBindingId(subject));
  assert.ok(Number.isSafeInteger(binding.expiresAt) && binding.expiresAt > Date.now());

  // The route is proof-only.
  expectError(await post(env.call, PLATFORM_BUSINESS_BINDINGS_PATH, { hostId, registrationId: registration.registrationId }),
    401, 'auth/invalid');
  // A host outside the claim fails inside the same signed transaction.
  const unknownHost = `h_${'9'.repeat(32)}`;
  const unknown = await prepareProof(env.call, { path: PLATFORM_BUSINESS_BINDINGS_PATH, key: phone, token: login.accessToken,
    identity: { deviceId, hostId: unknownHost, registrationId: registration.registrationId },
    body: { hostId: unknownHost, registrationId: registration.registrationId } });
  expectError(await unknown.send(), 409, 'instance/mode-blocked');
  assert.equal(sessionCookie, '__Host-cetus-platform');
});

test('admin control operations expose the whole-domain consent claim over JSON', async t => {
  const env = await httpSetup(t);
  const admin = env.bootstrap();
  await activate(env.call, admin.token);
  const accountId = admin.account.accountId;
  const unreported = `h_${'5'.repeat(32)}`;
  const bridge = identityKey();
  await env.stop();
  env.withControl(control => {
    control.registerHost({ hostId, publicKey: bridge.raw, displayName: 'Fixed web host',
      description: 'Fixed domain web fixture', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture',
      fixedOwnerDomainId: domainId, endpoint });
    control.submit(accountId, { type: 'instance.approval.set', payload: { hostId, approved: true },
      expectedRevision: 0, operationId: platformId('op_') });
    control.registerHost({ hostId: unreported, publicKey: identityKey().raw, displayName: 'Unreported host',
      description: 'No fixed domain reported', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' });
  });
  await env.restart();
  const web = await webLogin(env.call);
  const controlPath = '/api/v1/admin/control-operations';
  const claim = { type: 'fixed-owner.claim', operationId: platformId('op_'), expectedRevision: 1,
    hostId, domainId, ownerAccountId: accountId, consent: wholeDomainConsent };
  const claimed = expectJson(await post(env.call, controlPath, claim, web.headers), 202);
  assert.equal(claimed.status, 'pending_sync');
  assert.equal(claimed.type, 'instance.mode.set');
  assert.equal(claimed.desiredRevision, 2);

  const { consent: ignored, ...withoutConsent } = claim;
  expectError(await post(env.call, controlPath, { ...claim, operationId: platformId('op_'),
    consent: 'all-existing-history' }, web.headers), 400, 'request/invalid');
  expectError(await post(env.call, controlPath, withoutConsent, web.headers), 400, 'request/invalid');
  expectError(await post(env.call, controlPath, { ...claim, operationId: platformId('op_'), domainId: 'bad' },
    web.headers), 400, 'request/invalid');
  expectError(await post(env.call, controlPath, { ...claim, operationId: platformId('op_'), expectedRevision: 1,
    hostId: unreported }, web.headers), 409, 'instance/mode-blocked');
  expectError(await post(env.call, controlPath, claim, {}), 401, 'auth/invalid');

  const invited = expectJson(await post(env.call, '/api/v1/admin/users', { operationId: platformId('op_'),
    username: 'fixture.operator', displayName: 'Fixture Operator', role: 'user' }, web.headers), 201);
  await activate(env.call, invited.token);
  const operator = await webLogin(env.call, 'fixture.operator');
  expectError(await post(env.call, controlPath, claim, operator.headers), 403, 'permission/denied');
});

test('bridge registrations transport the whole-domain endpoint and reject malformed optional fields', async t => {
  const env = await httpSetup(t);
  const registrationBody = (id, key) => ({ hostId: id, publicKey: key.raw, displayName: 'Fixed bridge host',
    description: 'Fixed domain registration', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture',
    fixedOwnerDomainId: domainId, endpoint });
  const bridge = identityKey();
  const registration = await prepareProof(env.call, { path: '/api/v1/bridge/registrations', key: bridge,
    identity: { hostId, publicKey: bridge.raw }, body: registrationBody(hostId, bridge) });
  const registered = expectJson(await registration.send(), 202);
  assert.equal(registered.hostId, hostId);
  assert.equal(registered.approval, 'pending');
  const reported = env.withControl((control, local) =>
    local.db.prepare('SELECT domain_id,endpoint FROM platform_fixed_hosts WHERE host_id=?').get(hostId));
  assert.equal(reported.domain_id, domainId);
  assert.deepEqual(JSON.parse(reported.endpoint), endpoint);

  // The legacy registration shape (no fixed-domain fields) stays byte-compatible.
  const legacy = identityKey();
  const legacyHost = `h_${'6'.repeat(32)}`;
  const legacyRegistration = await prepareProof(env.call, { path: '/api/v1/bridge/registrations', key: legacy,
    identity: { hostId: legacyHost, publicKey: legacy.raw }, body: { hostId: legacyHost, publicKey: legacy.raw,
      displayName: 'Legacy host', description: 'No fixed domain', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  expectJson(await legacyRegistration.send(), 202);
  assert.equal(env.withControl((control, local) =>
    local.db.prepare('SELECT 1 AS present FROM platform_fixed_hosts WHERE host_id=?').get(legacyHost)), undefined);

  const invalidEndpoints = [
    { socketUrl: 'https://fixed.fixture.ts.net/mobile/v3', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64 },
    { socketUrl: 'wss://example.com/mobile/v3', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64 },
    { socketUrl: 'wss://fixed.fixture.ts.net/mobile/v2', tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64 },
    { socketUrl: endpoint.socketUrl, tlsSpkiSha256B64: Buffer.alloc(31, 7).toString('base64') },
  ];
  for (const [index, invalid] of invalidEndpoints.entries()) {
    const key = identityKey();
    const badHost = `h_${'abcd'[index].repeat(32)}`;
    const registrationProof = await prepareProof(env.call, { path: '/api/v1/bridge/registrations', key,
      identity: { hostId: badHost, publicKey: key.raw }, body: { ...registrationBody(badHost, key), endpoint: invalid } });
    expectError(await registrationProof.send(), 400, 'request/invalid');
  }

  // An endpoint without the domain it reports is a malformed registration, not a silent drop.
  const lonelyKey = identityKey();
  const lonelyHost = `h_${'e'.repeat(32)}`;
  const lonely = await prepareProof(env.call, { path: '/api/v1/bridge/registrations', key: lonelyKey,
    identity: { hostId: lonelyHost, publicKey: lonelyKey.raw },
    body: { hostId: lonelyHost, publicKey: lonelyKey.raw, displayName: 'Endpoint only', description: 'No domain',
      osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture', endpoint } });
  expectError(await lonely.send(), 400, 'request/invalid');

  // Widening the shape did not weaken the exact-key rule.
  const strayKey = identityKey();
  const strayHost = `h_${'7'.repeat(32)}`;
  const stray = await prepareProof(env.call, { path: '/api/v1/bridge/registrations', key: strayKey,
    identity: { hostId: strayHost, publicKey: strayKey.raw },
    body: { hostId: strayHost, publicKey: strayKey.raw, displayName: 'Stray', description: 'Unknown field',
      osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture', unexpected: true } });
  expectError(await stray.send(), 400, 'request/invalid');
});

test('POST business-connect atomically returns binding, signed lease, and presence with full proof and policy enforcement', async t => {
  const env = await httpSetup(t);
  const admin = env.bootstrap();
  await activate(env.call, admin.token);
  const accountId = admin.account.accountId;
  const phone = identityKey();
  const login = expectJson(await (async () => {
    const identity = { deviceId, publicKey: phone.raw };
    const bodyDigest = digest(platformCanonicalJson({ clientType: 'app', username, password }));
    const challenge = expectJson(await post(env.call, '/api/v1/auth/challenges',
      { path: '/api/v1/auth/login', bodyDigest, ...identity, hostId: null, registrationId: null }, {}), 201);
    const unsigned = { schemaVersion: 1, purpose: 'app-proof', issuer: challenge.issuer, audience: challenge.audience,
      kid: phone.fingerprint, payload: { schemaVersion: 1, keyFingerprint: phone.fingerprint, challenge } };
    const signature = sign(null, platformSigningBytes(unsigned), phone.privateKey).toString('base64url');
    return post(env.call, '/api/v1/auth/login', { clientType: 'app', username, password }, {
      'X-Platform-Proof': Buffer.from(platformCanonicalJson({ ...unsigned, signature })).toString('base64url'),
      'X-Platform-Identity': Buffer.from(platformCanonicalJson({ deviceId, publicKey: phone.raw, hostId: null, registrationId: null })).toString('base64url'),
    });
  })(), 200);
  const registerPhone = await prepareProof(env.call, { path: '/api/v1/registrations/phones', key: phone,
    token: login.accessToken, identity: { deviceId }, body: { deviceId, publicKey: phone.raw } });
  const registration = expectJson(await registerPhone.send(), 202);

  const bridge = identityKey();
  await env.stop();
  env.withControl(control => {
    control.registerHost({ hostId, publicKey: bridge.raw, displayName: 'Connect host',
      description: 'Connect fixture', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture',
      fixedOwnerDomainId: domainId, endpoint });
    const submit = (type, payload, expectedRevision) =>
      control.submit(accountId, { type, payload, expectedRevision, operationId: platformId('op_') });
    const ackFor = delivery => {
      const result = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision,
        controlCursor: delivery.cursor, error: null };
      return { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) };
    };
    const applyNext = () => {
      const delivery = control.poll(hostId).deliveries[0];
      assert.ok(delivery);
      control.ack(hostId, ackFor(delivery));
    };
    submit('instance.approval.set', { hostId, approved: true }, 0);
    control.claimFixedOwner(accountId, { hostId, domainId, ownerAccountId: accountId,
      operationId: platformId('op_'), expectedRevision: 1, consent: wholeDomainConsent });
    applyNext();
    submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
    applyNext();
    submit('registration.approval.set', { registrationId: registration.registrationId, approved: true }, 0);
    submit('instance.phone-grant.set', { hostId, accountId, registrationId: registration.registrationId,
      deviceId, status: 'enabled' }, 3);
    applyNext();
  });
  await env.restart();

  // Before any bridge contact, presence is null (unobserved).
  const firstProof = await prepareProof(env.call, { path: PLATFORM_BUSINESS_CONNECT_PATH, key: phone, token: login.accessToken,
    identity: { deviceId, hostId, registrationId: registration.registrationId },
    body: { hostId, registrationId: registration.registrationId } });
  const first = expectJson(await firstProof.send(), 200);
  const parsedFirst = parsePlatformBusinessConnectResponse(first);
  assert.ok(parsedFirst);
  assert.equal(parsedFirst.binding.hostId, hostId);
  assert.equal(parsedFirst.lease.payload.hostId, hostId);
  assert.equal(parsedFirst.lease.payload.loginSessionId, login.principal.loginSessionId);
  assert.equal(parsedFirst.presence, null);

  // Proof replay must be rejected.
  expectError(await firstProof.send(), 401, 'auth/replay');

  // Lease was recorded in lease_max and audit log.
  const recorded = env.withControl((_, local) => ({
    leaseMax: local.db.prepare('SELECT expires_at FROM platform_control_lease_max WHERE host_id=? AND login_session_id=?')
      .get(hostId, login.principal.loginSessionId),
    audit: local.db.prepare("SELECT subject FROM platform_audit WHERE event='lease.issue' AND actor=? ORDER BY id DESC LIMIT 1")
      .get(accountId),
  }));
  assert.equal(recorded.leaseMax?.expires_at, parsedFirst.lease.payload.expiresAt);
  assert.equal(recorded.audit?.subject, hostId);

  // After bridge polls control, presence becomes online.
  const bridgePoll = await prepareProof(env.call, { path: '/api/v1/bridge/control', method: 'GET', key: bridge,
    identity: { hostId }, body: { afterCursor: 3, reconcileOperationIds: [], waitMs: 0 } });
  expectJson(await bridgePoll.send(), 200);

  const secondProof = await prepareProof(env.call, { path: PLATFORM_BUSINESS_CONNECT_PATH, key: phone, token: login.accessToken,
    identity: { deviceId, hostId, registrationId: registration.registrationId },
    body: { hostId, registrationId: registration.registrationId } });
  const second = parsePlatformBusinessConnectResponse(expectJson(await secondProof.send(), 200));
  assert.ok(second);
  assert.equal(second.presence?.hostId, hostId);
  assert.equal(second.presence?.state, 'online');
  assert.ok((second.presence?.validForMs ?? 0) > 0);

  // Unauthenticated request is rejected.
  expectError(await post(env.call, PLATFORM_BUSINESS_CONNECT_PATH, { hostId, registrationId: registration.registrationId }),
    401, 'auth/invalid');

  // Unknown host returns non-oracle 403 permission/denied + missing-member and records no lease.
  const unknownHost = `h_${'9'.repeat(32)}`;
  const deniedProof = await prepareProof(env.call, { path: PLATFORM_BUSINESS_CONNECT_PATH, key: phone, token: login.accessToken,
    identity: { deviceId, hostId: unknownHost, registrationId: registration.registrationId },
    body: { hostId: unknownHost, registrationId: registration.registrationId } });
  const deniedRes = await deniedProof.send();
  assert.equal(deniedRes.status, 403);
  assert.deepEqual(deniedRes.json(), { error: 'permission/denied', reason: 'missing-member' });

  // Older clients request only the envelope. Both routes record each accepted lease exactly once.
  const legacyProof = await prepareProof(env.call, { path: '/api/v1/business-leases', key: phone, token: login.accessToken,
    identity: { deviceId, hostId, registrationId: registration.registrationId },
    body: { hostId, registrationId: registration.registrationId } });
  const legacy = expectJson(await legacyProof.send(), 200);
  assert.equal(legacy.purpose, 'business-lease');
  assert.equal(legacy.payload.loginSessionId, login.principal.loginSessionId);
  assert.equal(legacy.payload.hostId, hostId);
  assert.equal(legacy.binding, undefined);
  expectError(await legacyProof.send(), 401, 'auth/replay');
  const leases = [parsedFirst.lease.payload, second.lease.payload, legacy.payload];
  env.withControl((_, local) => {
    const issued = local.db.prepare("SELECT detail FROM platform_audit WHERE event='lease.issue' AND actor=? ORDER BY id").all(accountId);
    assert.deepEqual(issued.map(row => row.detail), leases.map(lease => lease.leaseId));
    const max = local.db.prepare('SELECT expires_at FROM platform_control_lease_max WHERE host_id=? AND login_session_id=?')
      .get(hostId, login.principal.loginSessionId);
    assert.equal(max.expires_at, Math.max(...leases.map(lease => lease.expiresAt)));
  });
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CAP_RESOURCES_V1, SKILL_MAX_CHUNK_BYTES, isSkillStatus, platformCanonicalJson, platformSigningBytes } from '@dsh-mobile/protocol';
import { PlatformApi } from '../src/platform-api.ts';
import { PlatformHttpError, platformId, sha256 } from '../src/platform-common.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { packSkillBundle, verifySkillBundle } from '../lib/skill-bundle.js';

const hostname = 'skills.fixture.example.com';
const origin = `https://${hostname}`;
const cap = 'x-cetus-resources';
const operationId = () => `operation_${randomBytes(16).toString('hex')}`;
const encode = value => Buffer.from(platformCanonicalJson(value)).toString('base64url');
const path = (channel, method) => `/api/v1/${channel}/resources/skills/${method}`;
function key() {
  const pair = generateKeyPairSync('ed25519');
  const raw = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { privateKey: pair.privateKey, publicKey: raw.toString('base64url'), fingerprint: sha256(raw) };
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-skill-https-'));
  const store = new PlatformStore({ origin, dbPath: join(root, 'data/platform.sqlite'), witnessPath: join(root, 'witness.sqlite'), initialize: true });
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const signing = new PlatformSigning(store, key().privateKey.export({ type: 'pkcs8', format: 'pem' }));
  signing.initialize();
  const { auth, control } = platformServices(store, undefined, signing);
  const api = new PlatformApi(store, auth, control, signing);
  const accountId = platformId('acc_'), hostId = `h_${'1'.repeat(32)}`, deviceId = `d_${'2'.repeat(32)}`;
  const host = key(), phone = key(), appLogin = platformId('ls_');
  const token = () => randomBytes(32).toString('base64url');
  const webToken = token(), appToken = token();
  const { db } = store;
  store.transaction(now => {
    db.prepare(`INSERT INTO platform_users VALUES (?,'fixture','Fixture','admin','active',1,1,'fixture',?,?)`).run(accountId, now, now);
    const login = db.prepare('INSERT INTO platform_login_sessions VALUES (?,?,?,?,?,?,1,?,?,?,?,NULL)');
    login.run(appLogin, accountId, 'app', phone.fingerprint, sha256(appToken), sha256(token()), now, now, now + 600000, now + 700000);
    login.run(platformId('ls_'), accountId, 'web', null, sha256(webToken), null, now, now, now + 600000, now + 700000);
    db.prepare('INSERT INTO platform_login_devices VALUES (?,?,?,?)').run(appLogin, deviceId, phone.publicKey, phone.fingerprint);
    const registered = control.registerHost({ hostId, publicKey: host.publicKey, displayName: 'Fixture', description: 'Fixture host',
      osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' });
    db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(platformCanonicalJson({ ...registered,
      approval: 'approved', mode: 'exclusive', exclusiveOwnerAccountId: accountId, desiredRevision: 1, appliedRevision: 1,
      policyIssuedAt: now, policyExpiresAt: now + 600000 }), hostId);
    db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(hostId, hostId, accountId, hostId, accountId);
    db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId, accountId, JSON.stringify({ status: 'enabled', membershipEpoch: 1 }));
  });
  const { registrationId } = control.registerPhone(accountId, { deviceId, publicKey: phone.publicKey });
  control.submit(accountId, { type: 'registration.approval.set', payload: { registrationId, approved: true }, operationId: platformId('op_'), expectedRevision: 0 });

  const pem = join(root, 'tls.pem');
  const cert = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${hostname}`, '-keyout', pem],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  server = createServer({ cert, key: readFileSync(pem) }, (req, res) => {
    api.handle(req, res, req.url).catch(error => {
      res.writeHead(error instanceof PlatformHttpError ? error.status : 500);
      res.end(JSON.stringify({ error: error.code ?? error.message }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const post = (url, body, headers = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', servername: hostname, port: server.address().port, ca: cert, agent: false,
      method: 'POST', path: url, headers: { host: hostname, 'content-type': 'application/json', [cap]: CAP_RESOURCES_V1, ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject).end(platformCanonicalJson(body));
  });
  const admin = { cookie: `__Host-cetus-platform=${webToken}`, origin,
    'x-csrf-token': Buffer.from(sha256(`cetus-web-csrf-v1:${webToken}`), 'hex').toString('base64url') };
  async function prepare(channel, method, body) {
    const app = channel === 'app', signer = app ? phone : host;
    const identity = { hostId: app ? null : hostId, deviceId: app ? deviceId : null, registrationId: app ? registrationId : null, publicKey: null };
    const headers = app ? { authorization: `Bearer ${appToken}` } : {};
    const url = path(channel, method);
    const challenge = ok(await post('/api/v1/auth/challenges', { ...identity, path: url, bodyDigest: sha256(platformCanonicalJson(body)) }, headers), 201);
    assert.equal(challenge.purpose, app ? 'app-register' : 'host-control');
    const unsigned = { schemaVersion: 1, purpose: app ? 'app-proof' : 'host-proof', issuer: challenge.issuer, audience: challenge.audience,
      kid: signer.fingerprint, payload: { schemaVersion: 1, keyFingerprint: signer.fingerprint, challenge } };
    const signature = sign(null, platformSigningBytes(unsigned), signer.privateKey).toString('base64url');
    return (extra = {}, payload = body) => post(url, payload, { ...headers, 'x-platform-proof': encode({ ...unsigned, signature }),
      'x-platform-identity': encode(identity), ...extra });
  }
  return { root, accountId, hostId, registrationId, post, prepare, admin, control, api };
}
function ok(response, status = 200) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.headers[cap], CAP_RESOURCES_V1);
  return JSON.parse(response.text);
}

test('HTTPS host upload uses fresh proofs, preserves receipts and rechecks the pinned key', async t => {
  const { root, hostId, accountId, prepare, control, api } = await fixture(t);
  const dir = join(root, 'bundle');
  mkdirSync(dir);
  const metadata = { name: 'review-commit', slug: 'review-commit', description: 'fixture' };
  writeFileSync(join(dir, 'SKILL.md'), '# Fixture\n'.repeat(3000));
  writeFileSync(join(dir, 'manifest.yaml'), JSON.stringify({ ...metadata, schema: 1, version: '1.0.0', executors: ['dsh'], platforms: ['darwin'],
    requiredConnectors: [], requiresSkills: [], resources: [], modelInvocable: false }));
  const bytes = await packSkillBundle(dir);
  const { manifest, manifestDigest, bundleDigest } = verifySkillBundle(bytes);
  const begin = { operationId: operationId(), expectedRevision: 0, totalBytes: bytes.length, bundleDigest,
    newSkill: { ...metadata, ownerKind: 'personal', ownerId: accountId, targets: [{ targetKind: 'host', targetId: hostId, accountId }] } };
  const send = await prepare('bridge', 'begin', begin);
  assert.equal((await send({ cookie: 'mixed=1' })).status, 400);
  assert.equal((await send({}, { ...begin, totalBytes: 1 })).status, 401);
  const started = ok(await send());
  assert.deepEqual(JSON.parse((await send()).text), { error: 'auth/replay' });
  const call = async (method, body) => ok(await (await prepare('bridge', method, body))());
  assert.deepEqual(await call('begin', begin), started);
  const { uploadId } = started;
  assert.equal(started.maxChunkBytes, SKILL_MAX_CHUNK_BYTES);
  assert.ok(bytes.length > started.maxChunkBytes);
  for (let offset = 0; offset < bytes.length; offset += started.maxChunkBytes) {
    const part = bytes.subarray(offset, offset + started.maxChunkBytes);
    const body = { operationId: operationId(), uploadId, offset, chunk: part.toString('base64url'), chunkDigest: sha256(part) };
    assert.ok(Buffer.byteLength(platformCanonicalJson(body)) <= 65536);
    const chunk = await call('upload', body);
    assert.equal(chunk.nextOffset, offset + part.length);
  }
  const candidate = { operationId: operationId(), expectedRevision: started.revision, uploadId, manifest, manifestDigest };
  const result = await call('candidate', candidate);
  assert.equal(result.state, 'pending');
  const query = { method: 'candidate', operationId: candidate.operationId };
  const status = await call('status', query);
  assert.ok(isSkillStatus(status, query));
  assert.deepEqual(status.receipt.result, result);
  const pending = await prepare('bridge', 'status', query);
  const replacement = key();
  // Rotate only after successful proof consumption, just before the service's transaction.
  const execute = api.skillUploads.execute.bind(api.skillUploads);
  const dispatch = t.mock.method(api.skillUploads, 'execute', (...args) => {
    t.mock.method(control, 'hostShareKey', () => ({ publicKey: replacement.publicKey, keyFingerprint: replacement.fingerprint }));
    return execute(...args);
  });
  assert.equal((await pending()).status, 401);
  assert.equal(dispatch.mock.callCount(), 1);
});

test('HTTPS skill endpoints separate approved App, admin, host and node identities', async t => {
  const { accountId, admin, post, prepare, registrationId, control } = await fixture(t);
  const begin = { operationId: operationId(), expectedRevision: 0, totalBytes: 1, bundleDigest: sha256('x'),
    newSkill: { name: 'fixture', slug: 'fixture', description: 'fixture', ownerId: accountId, ownerKind: 'personal', targets: [] } };
  const app = await prepare('app', 'begin', begin);
  assert.equal((await app({ cookie: admin.cookie })).status, 401);
  assert.equal((await app({ 'x-bot-node-proof': 'mixed' })).status, 400);
  assert.ok(ok(await app()).uploadId);
  const pending = await prepare('app', 'status', { method: 'begin', operationId: begin.operationId });
  control.submit(accountId, { type: 'registration.status.set', payload: { registrationId, status: 'revoked' },
    operationId: platformId('op_'), expectedRevision: 1 });
  assert.equal((await pending()).status, 403);
  const url = path('admin', 'begin');
  const builtin = { ...begin, operationId: operationId(), newSkill: { ...begin.newSkill, ownerKind: 'builtin', ownerId: 'platform' } };
  for (const extra of [{ origin: 'https://other.example.com' }, { 'x-csrf-token': 'wrong' }, { authorization: 'Bearer mixed' }]) {
    assert.equal((await post(url, builtin, { ...admin, ...extra })).status, 403);
  }
  assert.equal((await post(url, builtin, { ...admin, [cap]: 'resources/v2' })).status, 400);
  assert.equal((await post(url, builtin, { ...admin, 'x-platform-proof': 'mixed' })).status, 400);
  assert.equal((await post(url, { padding: 'x'.repeat(65536) }, admin)).status, 413);
  assert.ok(ok(await post(url, builtin, admin)).uploadId);
  assert.equal((await post(path('bridge', 'begin'), begin, admin)).status, 401);
  assert.equal((await post(path('bot-nodes', 'begin'), begin)).status, 404);
  assert.equal((await post(path('bridge', 'review'), {})).status, 404);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BOT_NODE_IDENTITY_HEADER, BOT_NODE_PROOF_HEADER, CAP_RESOURCES_V1, PLATFORM_BOT_NODE_CHALLENGES_PATH,
  SKILL_MAX_CHUNK_BYTES, botNodeHttpProofSigningBytes, isSkillStatus, platformCanonicalJson, platformSigningBytes,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS, parseBotNodePolicySnapshot, parseHostPolicySnapshot,
  verifySkillDelivery, verifySkillRelease,
} from '@dsh-mobile/protocol';
import { PlatformApi } from '../src/platform-api.ts';
import { PlatformHttpError, platformId, sha256 } from '../src/platform-common.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformSigning, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { packSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';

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

async function fixture(t, withNode = false) {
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
  const hosts = new Map([[hostId, key()], [`h_${'3'.repeat(32)}`, key()]]);
  const targets = [...hosts.keys()].map(targetId => ({ targetKind: 'host', targetId, accountId }));
  const nodeId = `bn_${'4'.repeat(32)}`, node = key(), adminId = platformId('acc_');
  const nodeTarget = { targetKind: 'node', targetId: nodeId, accountId, botId: 'demo', spaceId: `space_${'5'.repeat(32)}` };
  const phone = key(), appLogin = platformId('ls_');
  const token = () => randomBytes(32).toString('base64url');
  const webToken = token(), appToken = token();
  const { db } = store;
  store.transaction(now => {
    db.prepare(`INSERT INTO platform_users VALUES (?,'fixture','Fixture','admin','active',1,1,'fixture',?,?)`).run(accountId, now, now);
    const login = db.prepare('INSERT INTO platform_login_sessions VALUES (?,?,?,?,?,?,1,?,?,?,?,NULL)');
    login.run(appLogin, accountId, 'app', phone.fingerprint, sha256(appToken), sha256(token()), now, now, now + 600000, now + 700000);
    db.prepare(`INSERT INTO platform_users VALUES (?,'manager','Manager','admin','active',1,1,'fixture',?,?)`).run(adminId, now, now);
    login.run(platformId('ls_'), adminId, 'web', null, sha256(webToken), null, now, now, now + 600000, now + 700000);
    db.prepare('INSERT INTO platform_login_devices VALUES (?,?,?,?)').run(appLogin, deviceId, phone.publicKey, phone.fingerprint);
    for (const [hostId, host] of hosts) {
      const registered = control.registerHost({ hostId, publicKey: host.publicKey, displayName: 'Fixture', description: 'Fixture host',
        osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' });
      db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(platformCanonicalJson({ ...registered,
        approval: 'approved', mode: 'exclusive', exclusiveOwnerAccountId: accountId, desiredRevision: 1, appliedRevision: 1,
        policyIssuedAt: now, policyExpiresAt: now + 600000 }), hostId);
      db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(sha256(hostId), hostId, accountId, hostId, accountId);
      const snapshot = parseHostPolicySnapshot({ schemaVersion: 1, hostId, policyRevision: 1, mode: 'exclusive', hostEpoch: 1,
        hostStatus: 'enabled', hostApproval: 'approved', exclusiveOwnerAccountId: accountId, issuedAt: now, expiresAt: now + 600000,
        members: [{ accountId, status: 'enabled', membershipEpoch: 1 }], phoneGrants: [], subjectEpochs: [],
        revokedLoginSessions: [], fixedOwnerDomainId: sha256(hostId) });
      assert.ok(snapshot);
      db.prepare('INSERT INTO platform_control_policies(host_id,revision,body) VALUES (?,1,?)').run(hostId, platformCanonicalJson(snapshot));
      db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId, accountId, JSON.stringify({ status: 'enabled', membershipEpoch: 1 }));
    }
  });
  const { registrationId } = control.registerPhone(accountId, { deviceId, publicKey: phone.publicKey });
  control.submit(accountId, { type: 'registration.approval.set', payload: { registrationId, approved: true }, operationId: platformId('op_'), expectedRevision: 0 });

  if (withNode) store.transaction(now => {
    db.prepare(`INSERT INTO platform_bot_nodes(node_id,public_key,key_fingerprint,transport,endpoint,display_name,approval,status,
      node_epoch,runtime_version,created_at,updated_at,desired_revision,applied_revision,policy_expires_at)
      VALUES (?,?,?,'public-wss','wss://example.com','node','approved','enabled',1,'test',?,?,1,1,?)`)
      .run(nodeId, node.publicKey, node.fingerprint, now, now, now + 600000);
    const permissions = DEFAULT_BOT_ACCOUNT_PERMISSIONS, quotas = DEFAULT_BOT_ACCOUNT_QUOTAS;
    const snapshot = parseBotNodePolicySnapshot({ schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: 'enabled',
      nodeApproval: 'approved', issuedAt: now, expiresAt: now + 600000, subjectEpochs: [], revokedLoginSessions: [],
      bots: [{ botId: 'demo', status: 'enabled', definitionRevision: 1, allowedModels: [], capabilityPacks: [] }],
      grants: [{ botId: 'demo', accountId, role: 'user', status: 'enabled', grantEpoch: 1 }],
      accountPolicies: [{ accountId, status: 'enabled', permissions, allowedModels: [], defaultModel: null, quotas, policyRevision: 1 }] });
    assert.ok(snapshot);
    db.prepare('INSERT INTO platform_bot_node_policies(node_id,revision,body) VALUES (?,1,?)').run(nodeId, platformCanonicalJson(snapshot));
    db.prepare(`INSERT INTO platform_bot_account_policies VALUES (?,?,'enabled',1,1,?,'[]',NULL,?,1,1)`)
      .run(accountId, nodeId, platformCanonicalJson(permissions), platformCanonicalJson(quotas));
    db.prepare(`INSERT INTO platform_bot_personal_items VALUES (?,'demo',?,'bot','icon','op','ready',1,1,1,1)`).run(nodeId, accountId);
    db.prepare(`INSERT INTO platform_bot_registrations VALUES (?,'demo','bot','',NULL,'{}','[]','enabled',1,1,1)`).run(nodeId);
    db.prepare(`INSERT INTO platform_bot_grants VALUES (?,'demo',?,'user','enabled',1,1,?,1)`).run(nodeId, accountId, accountId);
  });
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
  async function prepare(channel, method, body, targetId = hostId) {
    const app = channel === 'app', signer = app ? phone : hosts.get(targetId);
    const identity = { hostId: app ? null : targetId, deviceId: app ? deviceId : null, registrationId: app ? registrationId : null, publicKey: null };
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
  async function prepareNode(method, body) {
    const url = path('bot-nodes', method), identity = { nodeId, publicKey: null };
    const challenge = ok(await post(PLATFORM_BOT_NODE_CHALLENGES_PATH,
      { ...identity, path: url, bodyDigest: sha256(platformCanonicalJson(body)) }), 201);
    assert.equal(challenge.purpose, 'bot-node-control');
    const unsigned = { schemaVersion: 1, purpose: 'bot-node-http-proof', issuer: nodeId, audience: challenge.audience,
      kid: node.fingerprint, payload: { schemaVersion: 1, keyFingerprint: node.fingerprint, challenge } };
    const signature = sign(null, botNodeHttpProofSigningBytes(unsigned), node.privateKey).toString('base64url');
    return (extra = {}, payload = body) => post(url, payload, { [BOT_NODE_PROOF_HEADER]: encode({ ...unsigned, signature }),
      [BOT_NODE_IDENTITY_HEADER]: encode(identity), ...extra });
  }
  const app = async (method, body) => (await prepare('app', method, body))();
  const endpoint = async (target, method, body) => target.targetKind === 'node'
    ? (await prepareNode(method, body))() : (await prepare('bridge', method, body, target.targetId))();
  return { root, accountId, hostId, registrationId, post, prepare, admin, control, api, store, signing,
    targets, nodeTarget, prepareNode, app, endpoint };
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

test('HTTPS node challenges require capability, approved key and unmixed proof bound to the exact request', async t => {
  const { post, nodeTarget, prepareNode, store, admin, api } = await fixture(t, true);
  const nodeId = nodeTarget.targetId;
  const plan = { targetId: nodeId, sinceRevision: 0 };
  const challenge = { nodeId, publicKey: null, path: path('bot-nodes', 'plan'), bodyDigest: sha256(platformCanonicalJson(plan)) };
  for (const headers of [{ [cap]: 'resources/v2' }, { 'x-platform-identity': 'mixed' }, { [BOT_NODE_PROOF_HEADER]: 'mixed' }]) {
    assert.equal((await post(PLATFORM_BOT_NODE_CHALLENGES_PATH, challenge, headers)).status, 400);
  }
  const send = await prepareNode('plan', plan);
  for (const headers of [{ [cap]: 'resources/v2' }, { 'x-platform-proof': 'mixed' }, { 'x-platform-poll': 'mixed' }]) {
    assert.equal((await send(headers)).status, 400);
  }
  assert.equal((await send(admin)).status, 401);
  assert.equal((await send({ authorization: 'Bearer mixed' })).status, 401);
  assert.equal((await send({}, { ...plan, sinceRevision: 1 })).status, 401);
  assert.deepEqual(ok(await send()).signedChanges, []);
  assert.deepEqual(JSON.parse((await send()).text), { error: 'auth/replay' });
  const pending = await prepareNode('plan', plan);
  const rotating = await prepareNode('plan', plan);
  const pinned = store.db.prepare('SELECT public_key,key_fingerprint FROM platform_bot_nodes WHERE node_id=?').get(nodeId);
  const execute = api.skillUploads.execute.bind(api.skillUploads);
  t.mock.method(api.skillUploads, 'execute', (...args) => {
    const replacement = key();
    store.db.prepare('UPDATE platform_bot_nodes SET public_key=?,key_fingerprint=? WHERE node_id=?')
      .run(replacement.publicKey, replacement.fingerprint, nodeId);
    return execute(...args);
  }, { times: 1 });
  assert.equal((await rotating()).status, 401);
  store.db.prepare(`UPDATE platform_bot_nodes SET status='disabled',public_key=?,key_fingerprint=? WHERE node_id=?`)
    .run(pinned.public_key, pinned.key_fingerprint, nodeId);
  assert.equal((await pending()).status, 401);
  assert.equal((await post(PLATFORM_BOT_NODE_CHALLENGES_PATH, challenge)).status, 401);
});

async function candidate(root, call, ownership, slug = 'sample') {
  const dir = join(root, slug);
  mkdirSync(dir);
  if (slug === 'cw-design') {
    mkdirSync(join(dir,'templates'));
    writeFileSync(join(dir,'templates','design.md'),'synthetic design fixture\n'.repeat(1100));
  }
  const metadata = { name: slug, slug, description: 'fixture' };
  writeFileSync(join(dir, 'SKILL.md'), '# Synthetic fixture\n');
  writeFileSync(join(dir, 'manifest.yaml'), JSON.stringify({ ...metadata, schema: 1, version: '1.0.0', executors: ['bot', 'dsh'],
    platforms: ['darwin', 'windows'], requiredConnectors: [], requiresSkills: [], resources: [], modelInvocable: true }));
  const bytes = await packSkillBundle(dir);
  const { manifest, manifestDigest, bundleDigest, treeDigest } = verifySkillBundle(bytes);
  const started = ok(await call('begin', { operationId: operationId(), expectedRevision: 0, totalBytes: bytes.length, bundleDigest,
    newSkill: { ...metadata, ...ownership } }));
  const { uploadId } = started;
  for (let offset = 0; offset < bytes.length; offset += started.maxChunkBytes) {
    const part = bytes.subarray(offset,offset + started.maxChunkBytes);
    assert.equal(ok(await call('upload', { operationId: operationId(), uploadId, offset,
      chunk: part.toString('base64url'), chunkDigest: sha256(part) })).nextOffset, offset + part.length);
  }
  const { skillId, candidateId, revision } = ok(await call('candidate', { operationId: operationId(), expectedRevision: started.revision,
    uploadId, manifest, manifestDigest }));
  return { skillId, candidateId, revision, bytes, manifestDigest, bundleDigest, treeDigest };
}

test('HTTPS admin maintains builtins without granting the phone administrative rights', async t => {
  const { root, app, admin, post } = await fixture(t);
  const manage = (method, data) => post(path('admin', method), data, admin);
  const { skillId, candidateId, revision } = await candidate(root, manage, { ownerKind: 'builtin', ownerId: 'platform', targets: [] });
  const preview = { operationId: operationId(), expectedRevision: revision, action: 'publish', change: { candidateId } };
  assert.equal((await app('preview', preview)).status, 403);
  const { changeDigest, confirmationId } = ok(await manage('preview', preview));
  const review = { operationId: operationId(), expectedRevision: revision, candidateId, action: 'publish', changeDigest, confirmationId };
  assert.equal((await app('review', review)).status, 403);
  const published = ok(await manage('review', review));
  assert.equal(published.state, 'published');
  const query = { method: 'review', operationId: review.operationId };
  assert.deepEqual(ok(await manage('status', query)).receipt.result, published);
  assert.equal(ok(await manage('list', { ownerKind: 'builtin' })).items[0].skillId, skillId);
  assert.deepEqual(ok(await app('list', { ownerKind: 'builtin' })).items, []);
});

test('HTTPS phone publishes to two hosts and one Bot, recipients verify each release and stop on revocation', async t => {
  const { root, accountId, app, admin, post, targets, nodeTarget, endpoint, signing, store } = await fixture(t, true);
  const [first, second] = targets;
  const recipients = [...targets, nodeTarget];
  const { skillId, candidateId, revision, bytes, manifestDigest, bundleDigest, treeDigest } = await candidate(root, app,
    { ownerKind: 'personal', ownerId: accountId, targets: recipients }, 'cw-design');
  const plan = target => ({ targetId: target.targetId, sinceRevision: 0, limit: 1 });
  assert.deepEqual(ok(await endpoint(first, 'plan', plan(first))).signedChanges, []);
  const preview = { action: 'publish', change: { candidateId }, operationId: operationId(), expectedRevision: revision };
  assert.deepEqual(ok(await post(path('admin', 'list'), {}, admin)).items, []);
  assert.equal((await post(path('admin', 'preview'), preview, admin)).status, 403);
  const { changeDigest, confirmationId } = ok(await app('preview', preview));
  const review = { action: 'publish', candidateId, operationId: operationId(), expectedRevision: revision, changeDigest, confirmationId };
  const published = ok(await app('review', review));
  assert.equal(published.state, 'published');
  assert.deepEqual(ok(await app('review', review)), published);
  const { releaseId } = published;
  assert.equal(ok(await app('list', { ownerKind: 'personal' })).items[0].currentReleaseId, releaseId);
  assert.deepEqual(ok(await app('diff', { skillId, fromId: candidateId, toId: releaseId })).files, []);
  const extra = await candidate(root, app, { ownerKind: 'personal', ownerId: accountId, targets: [second, nodeTarget] }, 'extra');
  const confirm = ok(await app('preview', { ...preview, change: { candidateId: extra.candidateId }, operationId: operationId(),
    expectedRevision: extra.revision }));
  const more = ok(await app('review', { action: 'publish', candidateId: extra.candidateId, operationId: operationId(),
    expectedRevision: extra.revision, changeDigest: confirm.changeDigest, confirmationId: confirm.confirmationId }));
  assert.equal((await endpoint(first, 'plan', plan(second))).status, 403);
  assert.equal((await endpoint(first, 'plan', { ...plan(first), limit: 21 })).status, 400);
  assert.equal((await endpoint(nodeTarget, 'plan', { ...plan(nodeTarget), targetId: `bn_${'8'.repeat(32)}` })).status, 403);
  const deliveries = new Set();
  const pending = [];
  for (const target of recipients) {
    const page = ok(await endpoint(target, 'plan', plan(target)));
    assert.equal(page.hasMore, target !== first);
    assert.equal(page.signedChanges.length, 1);
    assert.equal(page.releases.length, 1);
    const now = Date.now();
    const context = { issuer: store.issuer, keyset: signing.trust.currentKeyset(), verify: verifyEd25519,
      time: { now, lastTrustedNow: now, trusted: true }, target, grantEpoch: 1, policyRevision: 1 };
    const release = verifySkillRelease(page.releases[0], context);
    assert.ok(release.ok);
    const signed = page.signedChanges[0];
    const delivery = verifySkillDelivery(signed, context);
    assert.ok(delivery.ok);
    const other = target === first ? second : target === second ? nodeTarget : first;
    assert.equal(verifySkillDelivery(signed, { ...context, target: other }).ok, false);
    const { deliveryId, desiredRevision } = delivery.value;
    deliveries.add(deliveryId);
    for (const [field, value] of Object.entries({ skillId, releaseId, bundleDigest, manifestDigest, treeDigest, bytes: bytes.length })) {
      assert.equal(release.value[field], value);
      assert.equal(delivery.value[field], value);
    }
    const request = { deliveryId, releaseId, offset: 0, length: SKILL_MAX_CHUNK_BYTES };
    assert.equal((await endpoint(other, 'download', request)).status, 403);
    const start = ok(await endpoint(target, 'download', request));
    assert.equal(start.eof, false);
    assert.equal(Buffer.from(start.bytes,'base64url').length,SKILL_MAX_CHUNK_BYTES);
    assert.deepEqual(ok(await endpoint(target,'download',request)),start);
    assert.equal((await endpoint(target,'download',{ ...request,length:SKILL_MAX_CHUNK_BYTES+1 })).status,400);
    assert.equal((await endpoint(target,'download',{ ...request,offset:bytes.length })).status,400);
    const next = { ...request, offset: SKILL_MAX_CHUNK_BYTES };
    const end = ok(await endpoint(target, 'download', next));
    assert.equal(end.eof, true);
    const downloaded = Buffer.concat([start, end].map(chunk => Buffer.from(chunk.bytes, 'base64url')));
    assert.deepEqual(downloaded, bytes);
    assert.equal(sha256(downloaded),delivery.value.bundleDigest);
    const report = { operationId: operationId(), deliveryId, desiredRevision, releaseId, state: 'applied',
      observedDigest: verifySkillBundle(downloaded).treeDigest };
    assert.equal((await endpoint(other, 'report', report)).status, 403);
    for (const patch of [{ observedDigest:sha256('bad') }, { desiredRevision:desiredRevision+1 }, { releaseId:more.releaseId }]) {
      assert.equal((await endpoint(target,'report',{ ...report,...patch })).status,409);
    }
    const receipt = ok(await endpoint(target, 'report', report));
    assert.deepEqual(ok(await endpoint(target, 'report', report)), receipt);
    const status = { method: 'report', operationId: report.operationId };
    assert.deepEqual(ok(await endpoint(target, 'status', status)).receipt.result, receipt);
    assert.equal((await endpoint(target, 'download', request)).status, 403);
    if (target === first) continue;
    const nextPage = ok(await endpoint(target, 'plan', { ...plan(target), sinceRevision: page.nextRevision }));
    assert.equal(nextPage.hasMore, false);
    assert.ok(nextPage.nextRevision > page.nextRevision);
    const pendingDelivery = verifySkillDelivery(nextPage.signedChanges[0], context);
    assert.ok(pendingDelivery.ok);
    assert.equal(pendingDelivery.value.releaseId, more.releaseId);
    const partial = { ...request, length: 32, deliveryId: pendingDelivery.value.deliveryId, releaseId: more.releaseId };
    assert.equal(ok(await endpoint(target, 'download', partial)).eof, false);
    pending.push({ target, partial, desiredRevision: pendingDelivery.value.desiredRevision });
  }
  assert.equal(deliveries.size, 3);
  const change = { skillId: extra.skillId, targets: [], grants: [], publishMode: 'confirm' };
  const config = ok(await app('preview', { operationId: operationId(), expectedRevision: more.revision, action: 'configure', change }));
  ok(await app('configure', { operationId: operationId(), expectedRevision: more.revision, ...change,
    confirmationId: config.confirmationId, changeDigest: config.changeDigest }));
  for (const { target, partial, desiredRevision } of pending) {
    assert.equal((await endpoint(target, 'download', { ...partial, offset: 32 })).status, 403);
    assert.equal((await endpoint(target, 'report', { operationId: operationId(), deliveryId: partial.deliveryId,
      releaseId: more.releaseId, desiredRevision, state: 'applied', observedDigest: extra.treeDigest })).status, 403);
    const page = ok(await endpoint(target, 'plan', plan(target)));
    assert.deepEqual(page.releases, []);
    assert.ok(page.signedChanges.every(change => change.payload.action === 'remove'));
  }
});

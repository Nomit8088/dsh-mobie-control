import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_APP_BOT_DSH_GRANTS_PATH,
  PLATFORM_APP_BOT_SPACES_LIST_PATH,
  PLATFORM_APP_BOT_SPACES_POLICY_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_SPACES_POLICY_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  bootstrapTrust,
  parseBotAccountPolicyEntry,
  parseBotNodePolicySnapshot,
  parsePlatformBotSpaceListResponse,
  parsePlatformBotSpacePolicyResponse,
  platformCanonicalJson,
  platformSigningBytes,
  trustEffectiveKeyset,
  verifyBotSigned,
} from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { wholeDomainConsent } from '../src/platform-fixed-domain.ts';
import { platformServices, startPlatform } from '../src/platform-server.ts';
import { ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';

const origin = 'https://spaces-platform.fixture.example.com';
const hostHeader = new URL(origin).host;
const NOW = 1_800_000_000_000;
const rawKey = key => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const pemKey = key => key.privateKey.export({ type: 'pkcs8', format: 'pem' });
const b64Header = value => Buffer.from(botCanonicalJson(value), 'utf8').toString('base64url');

function sendHttp(port, method, path, body = undefined, headers = {}) {
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : botCanonicalJson(body);
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path,
      headers: {
        Host: hostHeader,
        ...(payload === undefined ? {} : {
          'Content-Type': headers['Content-Type'] ?? 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
        }),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function appRequest(port, method, path, { accessToken, deviceId, deviceKey, publicKey = null, hostId = null, registrationId = null, body = undefined }) {
  const bodyStr = method === 'GET' ? '' : platformCanonicalJson(body ?? {});
  const authHeaders = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const chRes = await sendHttp(port, 'POST', '/api/v1/auth/challenges', {
    path, bodyDigest: sha256(bodyStr), deviceId, publicKey, hostId, registrationId,
  }, authHeaders);
  if (chRes.status !== 201) return chRes;
  const keyFp = ed25519Fingerprint(rawKey(deviceKey.publicKey));
  const unsigned = { schemaVersion: 1, purpose: 'app-proof', issuer: deviceId, audience: chRes.json.audience, kid: keyFp,
    payload: { schemaVersion: 1, challenge: chRes.json, keyFingerprint: keyFp } };
  const proof = { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), deviceKey.privateKey).toString('base64url') };
  return sendHttp(port, method, path, method === 'GET' ? undefined : bodyStr, {
    ...authHeaders,
    'X-Platform-Proof': Buffer.from(platformCanonicalJson(proof), 'utf8').toString('base64url'),
    'X-Platform-Identity': Buffer.from(platformCanonicalJson({ deviceId, publicKey, hostId, registrationId }), 'utf8').toString('base64url'),
  });
}

async function botNodeRequest(port, method, path, { nodeId, nodeKey, includePublicKey = false, body = undefined, poll = undefined }) {
  const pubB64 = rawKey(nodeKey.publicKey);
  const fp = ed25519Fingerprint(pubB64);
  const payloadStr = method === 'GET' ? botCanonicalJson(poll) : botCanonicalJson(body);
  const chRes = await sendHttp(port, 'POST', PLATFORM_BOT_NODE_CHALLENGES_PATH, {
    path, bodyDigest: sha256(payloadStr), nodeId, publicKey: includePublicKey ? pubB64 : null,
  });
  if (chRes.status !== 201) return chRes;
  const unsigned = { schemaVersion: 1, purpose: 'bot-node-http-proof', issuer: nodeId, audience: chRes.json.audience, kid: fp,
    payload: { schemaVersion: 1, challenge: chRes.json, keyFingerprint: fp } };
  const proof = { ...unsigned, signature: sign(null, botNodeHttpProofSigningBytes(unsigned), nodeKey.privateKey).toString('base64url') };
  return sendHttp(port, method, path, method === 'GET' ? undefined : payloadStr, {
    [BOT_NODE_PROOF_HEADER]: b64Header(proof),
    [BOT_NODE_IDENTITY_HEADER]: b64Header({ nodeId, publicKey: includePublicKey ? pubB64 : null }),
    ...(method === 'GET' ? { [BOT_NODE_POLL_HEADER]: b64Header(poll) } : {}),
  });
}

async function loginWeb(port, username, password) {
  const csrfRes = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  const loginRes = await sendHttp(port, 'POST', '/api/v1/auth/login', { clientType: 'web', username, password }, {
    Origin: origin, Cookie: csrfRes.headers['set-cookie'][0].split(';')[0], 'X-CSRF-Token': csrfRes.json.csrf,
  });
  assert.equal(loginRes.status, 200, loginRes.text);
  const cookie = loginRes.headers['set-cookie'][0].split(';')[0];
  const sessionCsrf = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf', undefined, { Cookie: cookie });
  return { cookie, csrf: sessionCsrf.json.csrf, accountId: loginRes.json.account.accountId,
    headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': sessionCsrf.json.csrf } };
}

async function createAppUser(port, admin, username, password) {
  const createRes = await sendHttp(port, 'POST', '/api/v1/admin/users', {
    operationId: platformId('op_'), username, displayName: username, role: 'user',
  }, admin.headers);
  assert.equal(createRes.status, 201, createRes.text);
  const csrfRes = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  assert.equal((await sendHttp(port, 'POST', '/api/v1/auth/activate', { token: createRes.json.token, password }, {
    Origin: origin, Cookie: csrfRes.headers['set-cookie'][0].split(';')[0], 'X-CSRF-Token': csrfRes.json.csrf,
  })).status, 200);
  const deviceKey = generateKeyPairSync('ed25519');
  const deviceId = `d_${randomBytes(16).toString('hex')}`;
  const loginRes = await appRequest(port, 'POST', '/api/v1/auth/login', {
    deviceId, deviceKey, publicKey: rawKey(deviceKey.publicKey), body: { clientType: 'app', username, password },
  });
  assert.equal(loginRes.status, 200, loginRes.text);
  const accessToken = loginRes.json.accessToken;
  const regRes = await appRequest(port, 'POST', '/api/v1/registrations/phones', {
    accessToken, deviceId, deviceKey, body: { deviceId, publicKey: rawKey(deviceKey.publicKey) },
  });
  assert.equal(regRes.status, 202, regRes.text);
  const registrationId = regRes.json.registrationId;
  assert.equal((await sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'), type: 'registration.approval.set', expectedRevision: 0,
    payload: { registrationId, approved: true },
  }, admin.headers)).status, 200);
  return { accountId: createRes.json.account.accountId, deviceId, deviceKey, accessToken, registrationId, password, username };
}

/** A DSH host exclusively owned by `owner`, approved and applied, with a Bot endpoint (the opt-in path). */
async function makeHost(port, admin, owner) {
  const key = generateKeyPairSync('ed25519');
  const publicKey = rawKey(key.publicKey);
  const hostId = `h_${ed25519Fingerprint(publicKey).slice(0, 32)}`;
  const domainId = randomBytes(32).toString('hex');
  const pin = Buffer.alloc(32, 255);
  const botDshEndpoint = 'wss://host.tailnet.ts.net:8443/mobile/bot-v1';
  const registration = { hostId, publicKey, displayName: 'Space Host', description: '', osVersion: 'Linux', dshVersion: '1.0.0',
    bridgeVersion: '1.0.0', fixedOwnerDomainId: domainId, botDshEndpoint,
    endpoint: { socketUrl: 'wss://100.64.0.10:8443/mobile/v3', tlsSpkiSha256B64: pin.toString('base64') } };
  async function hostCall(method, path, body, includeKey = false) {
    const wire = platformCanonicalJson(body);
    const identity = { deviceId: null, publicKey: includeKey ? publicKey : null, hostId, registrationId: null };
    const ch = await sendHttp(port, 'POST', '/api/v1/auth/challenges', { ...identity, path, bodyDigest: sha256(wire) });
    assert.equal(ch.status, 201, ch.text);
    const kid = ed25519Fingerprint(publicKey);
    const unsigned = { schemaVersion: 1, purpose: 'host-proof', issuer: hostId, audience: ch.json.audience, kid,
      payload: { schemaVersion: 1, challenge: ch.json, keyFingerprint: kid } };
    const proof = { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url') };
    return sendHttp(port, method, path, method === 'GET' ? undefined : wire, {
      'X-Platform-Proof': b64Header(proof), 'X-Platform-Identity': b64Header(identity),
      ...(method === 'GET' ? { 'X-Platform-Poll': b64Header(body) } : {}),
    });
  }
  let cursor = 0;
  async function nextHostPolicy() {
    const poll = await hostCall('GET', '/api/v1/bridge/control', { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 });
    assert.equal(poll.status, 200, poll.text);
    const delivery = poll.json.deliveries[0];
    assert.ok(delivery, poll.text);
    const result = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision, controlCursor: delivery.cursor, error: null };
    assert.equal((await hostCall('POST', '/api/v1/bridge/control-acks', { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) })).status, 200);
    cursor = delivery.cursor;
    return delivery;
  }
  assert.equal((await hostCall('POST', '/api/v1/bridge/registrations', registration, true)).status, 202);
  const adminControl = (type, expectedRevision, payload) => sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'), type, expectedRevision, payload: { hostId, ...payload },
  }, admin.headers);
  assert.equal((await adminControl('instance.approval.set', 0, { approved: true })).status, 200);
  assert.equal((await sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'), type: 'fixed-owner.claim', expectedRevision: 1,
    hostId, ownerAccountId: owner.accountId, domainId, consent: wholeDomainConsent,
  }, admin.headers)).status, 202);
  await nextHostPolicy();
  assert.equal((await adminControl('instance.member.set', 2, { accountId: owner.accountId, status: 'enabled' })).status, 202);
  await nextHostPolicy();
  assert.equal((await adminControl('instance.phone-grant.set', 3, {
    accountId: owner.accountId, registrationId: owner.registrationId, deviceId: owner.deviceId, status: 'enabled',
  })).status, 202);
  await nextHostPolicy();
  return { hostId, nextHostPolicy };
}

test('space policy: owner CAS, authorization, tombstones, capability-gated signed projection, and no content at rest', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-spaces-'));
  let server;
  t.after(async () => {
    await server?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  let now = NOW;
  const options = { dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'witness.sqlite'),
    origin, clock: { wall: () => now, monotonic: () => now - NOW }, signingKey: pemKey(generateKeyPairSync('ed25519')) };
  const bootstrap = new PlatformStore({ ...options, initialize: true });
  const { token } = platformServices(bootstrap).auth.bootstrap('admin', 'Admin');
  bootstrap.close();
  server = await startPlatform({ ...options, port: 0, trustPlannerIntervalMs: 0 });
  const { port } = server;
  const csrfPre = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  assert.equal((await sendHttp(port, 'POST', '/api/v1/auth/activate', { token, password: 'AdminPass123!' }, {
    Origin: origin, Cookie: csrfPre.headers['set-cookie'][0].split(';')[0], 'X-CSRF-Token': csrfPre.json.csrf,
  })).status, 200);
  const admin = await loginWeb(port, 'admin', 'AdminPass123!');
  const alice = await createAppUser(port, admin, 'alice', 'AlicePass123!');
  const bob = await createAppUser(port, admin, 'bob', 'BobPass123!');
  const host = await makeHost(port, admin, alice);

  // Node without the spaces capability first.
  const nodeId = `bn_${randomBytes(16).toString('hex')}`;
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeCall = (method, path, extra) => botNodeRequest(port, method, path, { nodeId, nodeKey, ...extra });
  assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_REGISTER_PATH, { includePublicKey: true, body: {
    schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'Spaces Node', transport: 'public-wss',
    endpoint: 'wss://bots.example.com/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '1.0.0',
  } })).status, 202);
  assert.equal((await sendHttp(port, 'POST', '/api/v1/admin/bot-operations', { type: 'bot.node.approval.set',
    operationId: platformId('op_'), nodeId, approved: true, expectedRevision: 0 }, admin.headers)).status, 202);
  const capabilities = { webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false,
    gitlabConnector: false, cteamConnector: false, dshDispatch: true };
  const models = [{ id: 'mock/model', displayName: 'Mock', providerId: 'mock', inputModalities: ['text'], source: 'config' }];
  const catalog = (reportRevision, extra = {}) => nodeCall('POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    body: { schemaVersion: 1, reportRevision, capabilities: { ...capabilities, ...extra }, models },
  });
  assert.equal((await catalog(1)).status, 200);
  const policyRevisions = new Map();
  const setAccount = async (user, permissions) => {
    const expectedRevision = policyRevisions.get(user.accountId) ?? 0;
    const res = await sendHttp(port, 'POST', `/api/v1/admin/bot-accounts/${user.accountId}`, {
      nodeId, expectedRevision, status: 'enabled', canCreate: true, limit: 1, allowedModels: ['mock/model'], defaultModel: 'mock/model',
      permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, ...permissions }, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    }, admin.headers);
    assert.equal(res.status, 200, res.text);
    policyRevisions.set(user.accountId, expectedRevision + 1);
  };
  await setAccount(alice, { connectors: true, dshDispatch: true });
  await setAccount(bob, { connectors: false });

  let nodeCursor = 0;
  async function drainNode() {
    let last = null;
    for (;;) {
      const poll = await nodeCall('GET', PLATFORM_BOT_NODE_CONTROL_PATH, { poll: { afterCursor: nodeCursor, reconcileOperationIds: [], waitMs: 0 } });
      assert.equal(poll.status, 200, poll.text);
      const delivery = poll.json.deliveries[0];
      if (!delivery) return last;
      last = delivery.snapshot;
      const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied', resultRevision: delivery.desiredRevision, error: null };
      assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
        { body: { ...result, resultDigest: sha256(botNodeControlAckDigestBytes(nodeId, delivery.desiredRevision, result)) } })).status, 200);
      nodeCursor = delivery.cursor;
    }
  }
  const entryOf = (signed, user) => signed.payload.accountPolicies.find(entry => entry.accountId === user.accountId);

  // Alice's personal Bot, applied by the node.
  const app = (user, path, body) => appRequest(port, 'POST', path, {
    accessToken: user.accessToken, deviceId: user.deviceId, deviceKey: user.deviceKey, registrationId: user.registrationId, body,
  });
  const operationId = platformId('op_');
  const created = await app(alice, PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, { operationId, type: 'create', displayName: 'Research', avatar: 'star:teal' });
  assert.equal(created.status, 200, created.text);
  const botId = created.json.botId;
  assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, { body: { schemaVersion: 1, acknowledgements: [] } })).json.commands.length, 1);
  const ack = await nodeCall('POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, { body: { schemaVersion: 1, acknowledgements: [{
    operationId, botId, revision: 1, status: 'applied', error: null, descriptor: {
      botId, displayName: 'Research', description: '', avatar: 'star:teal', status: 'enabled',
      definitionRevision: 1, allowedModels: ['mock/model'], capabilityPacks: ['core', 'search'],
    } }] } });
  assert.equal(ack.status, 200, ack.text);
  await drainNode();

  const list = user => app(user, PLATFORM_APP_BOT_SPACES_LIST_PATH, { nodeId, botId, registrationId: user.registrationId });
  const policy = (user, body) => app(user, PLATFORM_APP_BOT_SPACES_POLICY_PATH, { nodeId, botId, spaceId: 'notes', kind: 'personal',
    enabled: true, egress: false, registrationId: user.registrationId, ...body });
  const notion = { resourceType: 'knowledge-library', resourceId: 'lib_alpha', provider: 'notion', actions: ['write', 'read'] };
  const google = { resourceType: 'connector', resourceId: 'google', actions: ['read'] };

  const empty = await list(alice);
  assert.equal(empty.status, 200, empty.text);
  assert.deepEqual(parsePlatformBotSpaceListResponse(empty.json), { policyRevision: 0, items: [] });

  // Only the owner of the personal Bot may read or configure it.
  assert.equal((await list(bob)).status, 403);
  const foreign = await policy(bob, { resources: [], expectedRevision: 0 });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.json.error, 'permission/denied');
  assert.equal((await policy(alice, { resources: [], expectedRevision: 0, registrationId: bob.registrationId })).status, 401);

  // Create, then compare-and-set.
  const first = await policy(alice, { resources: [notion, google], expectedRevision: 0 });
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(parsePlatformBotSpacePolicyResponse(first.json), { spaceId: 'notes', revision: 1, policyRevision: 1 });
  const stale = await policy(alice, { resources: [notion], expectedRevision: 0 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error, 'revision/conflict');
  const noop = await policy(alice, { resources: [google, notion], expectedRevision: 1 });
  assert.deepEqual(noop.json, { spaceId: 'notes', revision: 1, policyRevision: 1 }, 'an unchanged request does not bump revisions');
  const listed = parsePlatformBotSpaceListResponse((await list(alice)).json);
  assert.deepEqual(listed.items[0].resources, [
    { resourceType: 'connector', resourceId: 'google', actions: ['read'], revision: 1 },
    { resourceType: 'knowledge-library', resourceId: 'lib_alpha', provider: 'notion', actions: ['read', 'write'], revision: 1 },
  ]);

  // Strict parsing and authorization of resources.
  assert.equal((await policy(alice, { resources: [{ ...notion, provider: 'obsidian' }], expectedRevision: 1 })).status, 400);
  assert.equal((await policy(alice, { resources: [{ ...notion, revision: 9 }], expectedRevision: 1 })).status, 400);
  const cteam = await policy(alice, { resources: [notion, { resourceType: 'connector', resourceId: 'cteam', actions: ['read'] }], expectedRevision: 1 });
  assert.equal(cteam.status, 403, 'cteam requires enterpriseConnectors');
  const dshHost = { resourceType: 'dsh-host', resourceId: host.hostId, actions: ['dispatch'] };
  assert.equal((await policy(alice, { resources: [notion, dshHost], expectedRevision: 1 })).status, 403, 'host not yet granted to the node');
  assert.equal((await policy(alice, { resources: [{ ...dshHost, resourceId: `h_${'0'.repeat(32)}` }], expectedRevision: 1 })).status, 403);

  // Without the connectors permission a knowledge library cannot be bound.
  await setAccount(alice, { connectors: false, dshDispatch: true });
  assert.equal((await policy(alice, { resources: [notion], expectedRevision: 1 })).status, 403);
  await setAccount(alice, { connectors: true, dshDispatch: true });

  // Grant the DSH host to the node; now it may be bound.
  const grant = await app(alice, PLATFORM_APP_BOT_DSH_GRANTS_PATH, { nodeId, hostId: host.hostId, enabled: true, expectedRevision: 0, registrationId: alice.registrationId });
  assert.equal(grant.status, 200, grant.text);
  await host.nextHostPolicy();
  const withHost = await policy(alice, { resources: [notion, google, dshHost], expectedRevision: 1 });
  assert.equal(withHost.status, 200, withHost.text);
  assert.deepEqual(withHost.json, { spaceId: 'notes', revision: 2, policyRevision: 2 });

  // Revoke then re-grant keeps a tombstone: the library comes back with a larger revision.
  const revoked = await policy(alice, { resources: [google, dshHost], expectedRevision: 2 });
  assert.deepEqual(revoked.json, { spaceId: 'notes', revision: 3, policyRevision: 3 });
  const regranted = await policy(alice, { resources: [notion, google, dshHost], expectedRevision: 3 });
  assert.deepEqual(regranted.json, { spaceId: 'notes', revision: 4, policyRevision: 4 });
  const relisted = parsePlatformBotSpaceListResponse((await list(alice)).json);
  assert.equal(relisted.items[0].resources.find(r => r.resourceType === 'knowledge-library').revision, 3);

  // An old node never sees the new key.
  const oldSigned = await drainNode();
  assert.ok(oldSigned);
  assert.equal(Object.hasOwn(entryOf(oldSigned, alice), 'spaces'), false);
  assert.ok(entryOf(oldSigned, alice).dshHosts?.length);

  // After the capability report, the section is signed, verifiable and exactly parsed.
  assert.equal((await catalog(2, { spaces: true })).status, 200);
  const signed = await drainNode();
  const bundle = (await sendHttp(port, 'GET', PLATFORM_TRUST_KEYS_PATH)).json;
  const keyset = trustEffectiveKeyset(bootstrapTrust(bundle, { issuer: bundle.keyset.issuer, verify: verifyEd25519 }).value);
  const verified = verifyBotSigned(signed, { purpose: 'bot-policy', issuer: keyset.issuer, audience: { kind: 'bot-node', nodeId }, keyset,
    time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519 });
  assert.equal(verified.ok, true);
  assert.ok(parseBotNodePolicySnapshot(verified.value.payload));
  const aliceEntry = entryOf(signed, alice);
  assert.ok(parseBotAccountPolicyEntry(aliceEntry));
  assert.deepEqual(aliceEntry.spaces, { revision: 4, items: [{
    botId, spaceId: 'notes', kind: 'personal', revision: 4, enabled: true, egress: false, resources: [
      { resourceType: 'connector', resourceId: 'google', actions: ['read'], revision: 1 },
      { resourceType: 'dsh-host', resourceId: host.hostId, actions: ['dispatch'], revision: 1 },
      { resourceType: 'knowledge-library', resourceId: 'lib_alpha', provider: 'notion', actions: ['read', 'write'], revision: 3 },
    ],
  }] });
  assert.equal(Object.hasOwn(entryOf(signed, bob), 'spaces'), false, 'an account without spaces gets no section');

  // Withdrawing the connectors permission removes the knowledge and connector resources and bumps revisions.
  await setAccount(alice, { connectors: false, dshDispatch: true });
  const narrowed = entryOf(await drainNode(), alice).spaces;
  assert.equal(narrowed.revision, 5);
  assert.equal(narrowed.items[0].revision, 5);
  assert.deepEqual(narrowed.items[0].resources.map(r => r.resourceType), ['dsh-host']);
  await setAccount(alice, { connectors: true, dshDispatch: true });
  const restored = entryOf(await drainNode(), alice).spaces;
  assert.equal(restored.revision, 6);
  assert.equal(restored.items[0].revision, 6);
  assert.deepEqual(restored.items[0].resources.map(r => [r.resourceId, r.revision]),
    [['google', 2], [host.hostId, 1], ['lib_alpha', 4]], 'a withheld resource returns under a new revision');

  // Revoking the DSH grant drops the host from the space as well.
  assert.equal((await app(alice, PLATFORM_APP_BOT_DSH_GRANTS_PATH, { nodeId, hostId: host.hostId, enabled: false, expectedRevision: 1,
    registrationId: alice.registrationId })).status, 200);
  const hostless = entryOf(await drainNode(), alice);
  assert.ok(parseBotAccountPolicyEntry(hostless));
  assert.equal(hostless.dshHosts, undefined);
  assert.deepEqual(hostless.spaces.items[0].resources.map(r => r.resourceType), ['connector', 'knowledge-library']);
  assert.equal(hostless.spaces.revision, 7);

  // Web console: an admin may only switch another account's space off.
  const current = parsePlatformBotSpaceListResponse((await list(alice)).json).items[0];
  const webBody = {
    nodeId, botId, spaceId: 'notes', kind: 'personal', egress: false, expectedRevision: current.revision,
    resources: current.resources.filter(r => r.resourceType !== 'dsh-host').map(({ revision: _r, ...rest }) => rest),
  };
  const web = (body, headers = admin.headers) => sendHttp(port, 'POST', PLATFORM_SPACES_POLICY_PATH, body, headers);
  assert.equal((await web({ ...webBody, enabled: false }, { Origin: origin, Cookie: admin.cookie })).status, 403, 'CSRF required');
  assert.equal((await web({ ...webBody, enabled: false }, { ...admin.headers, Origin: 'https://other.example.com' })).status, 403);
  assert.equal((await web({ ...webBody, enabled: true })).status, 403, 'admin cannot widen');
  assert.equal((await web({ ...webBody, enabled: false, egress: true })).status, 403, 'admin cannot widen egress');
  assert.equal((await web({ ...webBody, enabled: false, resources: [...webBody.resources, { resourceType: 'connector', resourceId: 'mail', actions: ['read'] }] })).status, 403);
  const disabled = await web({ ...webBody, enabled: false });
  assert.equal(disabled.status, 200, disabled.text);
  assert.ok(parsePlatformBotSpacePolicyResponse(disabled.json));
  const off = entryOf(await drainNode(), alice).spaces.items[0];
  assert.equal(off.enabled, false);
  const bobWeb = await loginWeb(port, 'bob', 'BobPass123!');
  assert.equal((await web({ ...webBody, enabled: false, expectedRevision: disabled.json.revision }, bobWeb.headers)).status, 403);

  // CET-046: a pre-hub node may not receive or enable new Obsidian actions. Downgrading
  // narrows the signed projection and keeps the owner's configuration available for removal.
  const vault = { resourceType: 'knowledge-library', resourceId: 'lib_git', provider: 'obsidian', actions: ['read', 'sync', 'manage', 'write'] };
  const createVault = () => policy(alice, { spaceId: 'vault', resources: [vault], expectedRevision: 0 });
  assert.equal((await createVault()).status, 403);
  await setAccount(alice, { connectors: true, dshDispatch: true, intranetConnectors: true });
  delete capabilities.gitlabConnector;
  delete capabilities.cteamConnector;
  assert.equal((await catalog(3, { spaces: true, knowledgeHub: true })).status, 200);
  assert.equal((await createVault()).status, 200);
  const vaultOf = snapshot => entryOf(snapshot, alice).spaces.items.find(space => space.spaceId === 'vault');
  const upgraded = await drainNode();
  assert.equal(entryOf(upgraded, alice).permissions.intranetConnectors, true);
  const full = vaultOf(upgraded);
  assert.deepEqual(new Set(full.resources[0].actions), new Set(vault.actions));
  assert.equal((await catalog(4, { spaces: true })).status, 200);
  const downgraded = await drainNode();
  assert.equal(entryOf(downgraded, alice).permissions.intranetConnectors, undefined);
  const limited = vaultOf(downgraded);
  assert.deepEqual(limited.resources[0].actions, ['read', 'sync']);
  assert.ok(limited.revision > full.revision);
  assert.equal((await policy(alice, { spaceId: 'vault', resources: [], expectedRevision: limited.revision })).status, 200);
  assert.deepEqual(vaultOf(await drainNode()).resources, []);

  // A removed Bot is no longer projected.
  assert.equal((await sendHttp(port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, new URLSearchParams({
    csrf: admin.csrf, type: 'disable', nodeId, botId, expectedRevision: '1', operationId: platformId('op_'),
  }).toString(), { ...admin.headers, 'Content-Type': 'application/x-www-form-urlencoded' })).status, 303);
  const gone = entryOf(await drainNode(), alice);
  assert.deepEqual(gone.spaces.items, []);
  assert.ok(gone.spaces.revision > disabled.json.policyRevision);

  // A node that stops reporting spaces gets no queued snapshot carrying the key, then a fresh one without it.
  const projected = parsePlatformBotSpaceListResponse((await list(alice)).json).items[0];
  assert.ok(projected.revision > disabled.json.revision, 'removing the Bot from the projection bumps the space');
  assert.equal((await policy(alice, { resources: [google], expectedRevision: projected.revision })).status, 200);
  assert.equal((await catalog(5)).status, 200);
  const deliveries = [];
  for (;;) {
    const poll = await nodeCall('GET', PLATFORM_BOT_NODE_CONTROL_PATH, { poll: { afterCursor: nodeCursor, reconcileOperationIds: [], waitMs: 0 } });
    const delivery = poll.json.deliveries[0];
    if (!delivery) break;
    deliveries.push(delivery.snapshot);
    const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied', resultRevision: delivery.desiredRevision, error: null };
    assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
      { body: { ...result, resultDigest: sha256(botNodeControlAckDigestBytes(nodeId, delivery.desiredRevision, result)) } })).status, 200);
    nodeCursor = delivery.cursor;
  }
  assert.deepEqual(deliveries.map(snapshot => snapshot === null), [true, false]);
  assert.equal(Object.hasOwn(entryOf(deliveries[1], alice), 'spaces'), false);

  // Titles, bodies, tokens and repository locations are rejected and never reach the database.
  const marker = `MARK${randomBytes(12).toString('hex')}`;
  for (const extra of [{ title: marker }, { body: marker }, { token: marker }, { remoteUrl: `https://git.example.com/${marker}.git` }]) {
    assert.equal((await policy(alice, { resources: [], expectedRevision: disabled.json.revision, ...extra })).status, 400);
    assert.equal((await web({ ...webBody, enabled: false, expectedRevision: disabled.json.revision, ...extra })).status, 400);
  }
  assert.equal((await policy(alice, { resources: [{ ...notion, title: marker }], expectedRevision: disabled.json.revision })).status, 400);
  assert.equal((await policy(alice, { resources: [{ ...notion, resourceId: `bad id ${marker}` }], expectedRevision: disabled.json.revision })).status, 400);
  const db = new DatabaseSync(options.dbPath, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'platform_bot_space%'").all().map(row => row.name).sort();
    assert.deepEqual(tables, ['platform_bot_space_accounts', 'platform_bot_space_resources', 'platform_bot_spaces']);
    const columns = new Set(tables.flatMap(name => db.prepare(`PRAGMA table_info(${name})`).all().map(row => row.name)));
    for (const forbidden of ['title', 'body', 'content', 'token', 'remote_url', 'url']) assert.equal(columns.has(forbidden), false, forbidden);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 24, 'additive tables do not move the schema number');
  } finally { db.close(); }
  for (const dir of [join(root, 'authority'), join(root, 'witness')]) {
    for (const name of readdirSync(dir)) assert.equal(readFileSync(join(dir, name)).includes(marker), false, `${name} contains the marker`);
  }
});

test('space tables are additive and idempotent on reopen', t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-spaces-schema-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const options = { dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'witness.sqlite'), origin };
  new PlatformStore({ ...options, initialize: true }).close();
  const reopened = new PlatformStore(options);
  try {
    assert.equal(reopened.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name LIKE 'platform_bot_space%'").get().n, 3);
  } finally { reopened.close(); }
});

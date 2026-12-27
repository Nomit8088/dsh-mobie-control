import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  BOT_GROUP_PUSH_MAX_ACCOUNTS,
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  BOT_SHARED_GROUP_ANCHOR,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH,
  PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_APP_PUSH_CHANNEL_PATH,
  PLATFORM_APP_PUSH_RESOLVE_PATH,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  b64urlEncode,
  bootstrapTrust,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  makeBotGroupPushEventId,
  parseBotGroupPushPreferencesResponse,
  parseBotGroupPushStatusResponse,
  parseBotNodeControlPollResponse,
  parseBotPushResolveResponse,
  platformCanonicalJson,
  platformSigningBytes,
  trustEffectiveKeyset,
  verifyBotSigned,
} from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { startPlatform } from '../src/platform-server.ts';
import { ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { BOT_GROUP_PUSH_TABLES } from '../src/platform-bot-schema.ts';

const origin = 'https://group-push.fixture.example.com';
const hostHeader = new URL(origin).host;
const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const rawKey = key => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const pemKey = key => key.privateKey.export({ type: 'pkcs8', format: 'pem' });
const b64Header = value => Buffer.from(botCanonicalJson(value), 'utf8').toString('base64url');
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

function runCli(root, label, args) {
  const stdoutPath = join(root, `${label}.stdout`);
  const stderrPath = join(root, `${label}.stderr`);
  const stdout = openSync(stdoutPath, 'wx', 0o600);
  const stderr = openSync(stderrPath, 'wx', 0o600);
  let child;
  try {
    child = spawn(process.execPath, [cliPath, ...args], { stdio: ['ignore', stdout, stderr] });
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      resolve({
        code,
        stdout: readFileSync(stdoutPath, 'utf8'),
        stderr: readFileSync(stderrPath, 'utf8'),
      });
    });
  });
}

function sendHttp(port, method, path, body = undefined, headers = {}) {
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : botCanonicalJson(body);
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1',
      port,
      method,
      path,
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
  const bodyDigest = sha256(bodyStr);
  const authHeaders = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const chRes = await sendHttp(port, 'POST', '/api/v1/auth/challenges', {
    path, bodyDigest, deviceId, publicKey, hostId, registrationId,
  }, authHeaders);
  if (chRes.status !== 201) return chRes;
  const challenge = chRes.json;
  const keyFp = ed25519Fingerprint(rawKey(deviceKey.publicKey));
  const unsigned = {
    schemaVersion: 1,
    purpose: 'app-proof',
    issuer: deviceId,
    audience: challenge.audience,
    kid: keyFp,
    payload: { schemaVersion: 1, challenge, keyFingerprint: keyFp },
  };
  const signature = sign(null, platformSigningBytes(unsigned), deviceKey.privateKey).toString('base64url');
  const proof = { ...unsigned, signature };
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
  const bodyDigest = sha256(payloadStr);
  const chRes = await sendHttp(port, 'POST', PLATFORM_BOT_NODE_CHALLENGES_PATH, {
    path, bodyDigest, nodeId, publicKey: includePublicKey ? pubB64 : null,
  });
  if (chRes.status !== 201) return chRes;
  const challenge = chRes.json;
  const unsigned = {
    schemaVersion: 1,
    purpose: 'bot-node-http-proof',
    issuer: nodeId,
    audience: challenge.audience,
    kid: fp,
    payload: { schemaVersion: 1, challenge, keyFingerprint: fp },
  };
  const signature = sign(null, botNodeHttpProofSigningBytes(unsigned), nodeKey.privateKey).toString('base64url');
  const proof = { ...unsigned, signature };
  return sendHttp(port, method, path, method === 'GET' ? undefined : payloadStr, {
    [BOT_NODE_PROOF_HEADER]: b64Header(proof),
    [BOT_NODE_IDENTITY_HEADER]: b64Header({ nodeId, publicKey: includePublicKey ? pubB64 : null }),
    ...(method === 'GET' ? { [BOT_NODE_POLL_HEADER]: b64Header(poll) } : {}),
  });
}

async function loginWebAdmin(port, username, password) {
  const csrfRes = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  const preCookie = csrfRes.headers['set-cookie'][0].split(';')[0];
  const loginRes = await sendHttp(port, 'POST', '/api/v1/auth/login', {
    clientType: 'web', username, password,
  }, { Origin: origin, Cookie: preCookie, 'X-CSRF-Token': csrfRes.json.csrf });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers['set-cookie'][0].split(';')[0];
  const sessionCsrf = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf', undefined, { Cookie: cookie });
  return { cookie, csrf: sessionCsrf.json.csrf, headers: { Origin: origin, Cookie: cookie, 'X-CSRF-Token': sessionCsrf.json.csrf } };
}

async function createAndActivateUser(port, adminWeb, username, password, tokenPrefix) {
  const createRes = await sendHttp(port, 'POST', '/api/v1/admin/users', {
    operationId: platformId('op_'), username, displayName: username, role: 'user',
  }, adminWeb.headers);
  assert.equal(createRes.status, 201);
  const csrfRes = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  const preCookie = csrfRes.headers['set-cookie'][0].split(';')[0];
  const actRes = await sendHttp(port, 'POST', '/api/v1/auth/activate', {
    token: createRes.json.token, password,
  }, { Origin: origin, Cookie: preCookie, 'X-CSRF-Token': csrfRes.json.csrf });
  assert.equal(actRes.status, 200);
  const deviceKey = generateKeyPairSync('ed25519');
  const deviceId = `d_${randomBytes(16).toString('hex')}`;
  const loginRes = await appRequest(port, 'POST', '/api/v1/auth/login', {
    deviceId, deviceKey, publicKey: rawKey(deviceKey.publicKey),
    body: { clientType: 'app', username, password },
  });
  assert.equal(loginRes.status, 200);
  const accessToken = loginRes.json.accessToken;
  const regRes = await appRequest(port, 'POST', '/api/v1/registrations/phones', {
    accessToken, deviceId, deviceKey, body: { deviceId, publicKey: rawKey(deviceKey.publicKey) },
  });
  assert.equal(regRes.status, 202);
  const registrationId = regRes.json.registrationId;
  const approveRes = await sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'), type: 'registration.approval.set', expectedRevision: 0,
    payload: { registrationId, approved: true },
  }, adminWeb.headers);
  assert.equal(approveRes.status, 200);
  const chanRes = await appRequest(port, 'POST', PLATFORM_APP_PUSH_CHANNEL_PATH, {
    accessToken, deviceId, deviceKey, registrationId,
    body: {
      schemaVersion: 1,
      requestId: `req_${b64urlEncode(randomBytes(12))}`,
      registrationId,
      channelGeneration: 1,
      action: 'bind',
      provider: 'fcm',
      token: `${tokenPrefix}-token-${username}-0001`,
    },
  });
  assert.equal(chanRes.status, 200);
  return { accountId: createRes.json.account.accountId, username, deviceId, deviceKey, accessToken, registrationId };
}

test('group push: personal owner-only, shared fanout excludes sender, mention intersection, 16-member cap, leave/dissolve invalidation, and 3-track prefix isolation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-group-push-'));
  let server;
  t.after(async () => {
    try { await server?.close(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  const dataDir = join(root, 'authority');
  const dbPath = join(dataDir, 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const signingKey = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pemKey(signingKey), { mode: 0o600 });
  const initRes = await runCli(root, 'init', ['platform-init', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath, '--signing-key-file', keyPath]);
  assert.equal(initRes.code, 0, initRes.stderr);
  const bootRes = await runCli(root, 'bootstrap', ['platform-bootstrap', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath, '--username', 'admin', '--display-name', 'Admin']);
  assert.equal(bootRes.code, 0, bootRes.stderr);
  const { token: adminToken } = JSON.parse(bootRes.stdout);

  const baseNow = Date.now();
  let now = baseNow;
  const clock = { wall: () => now, monotonic: () => now - baseNow };

  const sentFcm = [];
  const pushProvider = {
    name: 'fcm',
    prepare: async () => ({
      send: async message => {
        sentFcm.push(message);
        return { status: 'accepted' };
      },
    }),
  };

  server = await startPlatform({
    dbPath, witnessPath, origin, signingKey: pemKey(signingKey), port: 0, clock,
    pushProvider, trustPlannerIntervalMs: 0,
  });

  const csrfPre = await sendHttp(server.port, 'GET', '/api/v1/auth/web-csrf');
  const preCookie = csrfPre.headers['set-cookie'][0].split(';')[0];
  assert.equal((await sendHttp(server.port, 'POST', '/api/v1/auth/activate', {
    token: adminToken, password: 'AdminPassword123!',
  }, { Origin: origin, Cookie: preCookie, 'X-CSRF-Token': csrfPre.json.csrf })).status, 200);
  const adminWeb = await loginWebAdmin(server.port, 'admin', 'AdminPassword123!');

  // Create Alice (owner), Bob (member), Carol (member), Outsider (not in shared group)
  const alice = await createAndActivateUser(server.port, adminWeb, 'alice', 'AlicePass123!', 'fcm');
  const bob = await createAndActivateUser(server.port, adminWeb, 'bob', 'BobPass123!', 'fcm');
  const carol = await createAndActivateUser(server.port, adminWeb, 'carol', 'CarolPass123!', 'fcm');
  const outsider = await createAndActivateUser(server.port, adminWeb, 'outsider', 'OutPass123!', 'fcm');

  // Register and approve a node with multiUserGroups
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'2'.repeat(32)}`;
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REGISTER_PATH, {
    nodeId, nodeKey, includePublicKey: true,
    body: {
      schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'Group Push Node',
      transport: 'public-wss', endpoint: 'wss://bots.example.com/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '0.1.0',
    },
  })).status, 202);
  assert.equal((await sendHttp(server.port, 'POST', '/api/v1/admin/bot-operations', {
    operationId: platformId('op_'), type: 'bot.node.approval.set', nodeId, approved: true, expectedRevision: 0,
  }, adminWeb.headers)).status, 202);

  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, reportRevision: 1,
      capabilities: { webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, multiUserGroups: true },
      models: [{ id: 'mock/m1', displayName: 'M1', providerId: 'mock', inputModalities: ['text'], source: 'config' }],
    },
  })).status, 200);

  // Assign bot account policies (multiUserGroups=true)
  for (const user of [alice, bob, carol, outsider]) {
    const res = await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${user.accountId}`, {
      nodeId, status: 'enabled', canCreate: true, limit: 3, expectedRevision: 0,
      permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, multiUserGroups: true },
      allowedModels: ['mock/m1'], defaultModel: 'mock/m1', quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    }, adminWeb.headers);
    assert.equal(res.status, 200, res.text);
  }

  // Alice creates a Bot and syncs it
  const createOpId = platformId('op_');
  const createBot = await appRequest(server.port, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { operationId: createOpId, type: 'create', displayName: 'Shared Bot', avatar: 'star:teal' },
  });
  assert.equal(createBot.status, 200, createBot.text);
  const botId = createBot.json.botId;
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1,
      acknowledgements: [{
        operationId: createOpId, botId, revision: 1, status: 'applied',
        descriptor: { botId, displayName: 'Shared Bot', description: '', avatar: 'star:teal', status: 'enabled', definitionRevision: 1, allowedModels: ['mock/m1'], capabilityPacks: ['core'] },
        error: null,
      }],
    },
  })).status, 200);

  const botKeysetRes = await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH);
  const botKeyset = trustEffectiveKeyset(bootstrapTrust(botKeysetRes.json, { issuer: botKeysetRes.json.keyset.issuer, verify: verifyEd25519 }).value);

  let cursor = 0;
  let appliedSnapshot = null;
  const drainPolicy = async () => {
    for (let i = 0; i < 12; i++) {
      const pollRes = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
        nodeId, nodeKey, poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
      });
      assert.equal(pollRes.status, 200);
      const parsed = parseBotNodeControlPollResponse(pollRes.json);
      if (parsed.deliveries.length === 0) break;
      const d = parsed.deliveries[0];
      if (d.snapshot) {
        const verified = verifyBotSigned(d.snapshot, {
          purpose: 'bot-policy', issuer: botKeyset.issuer, audience: { kind: 'bot-node', nodeId },
          keyset: botKeyset, time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519,
        });
        assert.equal(verified.ok, true);
        appliedSnapshot = verified.value.payload;
      }
      const ackFields = { operationId: d.operationId, status: 'applied', resultRevision: d.desiredRevision, controlCursor: d.cursor, error: null };
      assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
        nodeId, nodeKey,
        body: { ...ackFields, resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, d.desiredRevision, ackFields)) },
      })).status, 200);
      cursor = d.cursor;
    }
  };
  await drainPolicy();

  // Create a shared group owned by Alice; invite Bob & Carol
  const createGrp = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { registrationId: alice.registrationId, nodeId, title: 'SECRET_GROUP_TITLE', botIds: [botId] },
  });
  assert.equal(createGrp.status, 200, createGrp.text);
  const sharedGroupId = createGrp.json.group.groupId;

  const invite = await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/invites`, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { registrationId: alice.registrationId, groupId: sharedGroupId, expectedRevision: createGrp.json.group.revision, action: 'create', maxUses: 5 },
  });
  assert.equal(invite.status, 200, invite.text);
  for (const user of [bob, carol]) {
    const joined = await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/join`, {
      accessToken: user.accessToken, deviceId: user.deviceId, deviceKey: user.deviceKey, registrationId: user.registrationId,
      body: { registrationId: user.registrationId, token: invite.json.token },
    });
    assert.equal(joined.status, 200, joined.text);
  }
  await drainPolicy();

  const subscribe = (user, groupId, shared, kinds, revision = 1) =>
    appRequest(server.port, 'POST', PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH, {
      accessToken: user.accessToken, deviceId: user.deviceId, deviceKey: user.deviceKey, registrationId: user.registrationId,
      body: {
        schemaVersion: 1, requestId: `req_${b64urlEncode(randomBytes(12))}`,
        registrationId: user.registrationId, channelGeneration: 1, nodeId, groupId, shared, revision, kinds,
      },
    });

  // Outsider cannot subscribe or query status for Alice's shared group.
  assert.equal((await subscribe(outsider, sharedGroupId, true, ['bot/group-message'])).status, 403);
  assert.equal((await appRequest(server.port, 'POST', PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH, {
    accessToken: outsider.accessToken, deviceId: outsider.deviceId, deviceKey: outsider.deviceKey, registrationId: outsider.registrationId,
    body: { schemaVersion: 1, registrationId: outsider.registrationId, nodeId, groupId: sharedGroupId, shared: true },
  })).status, 403);

  // Confirm request forbidden on shared group (rejected at protocol parser with 400).
  assert.equal((await subscribe(alice, sharedGroupId, true, ['bot/group-confirm-request'])).status, 400);

  // Alice, Bob, Carol subscribe to shared group message + mention.
  for (const user of [alice, bob, carol]) {
    const res = await subscribe(user, sharedGroupId, true, ['bot/group-message', 'bot/group-mention']);
    assert.equal(res.status, 200, res.text);
    const parsed = parseBotGroupPushPreferencesResponse(res.json);
    assert.ok(parsed);
    assert.ok(parsed.subscriptions.every(s => s.subscriptionId.startsWith('bgs_')));
  }
  const aliceStatus = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { schemaVersion: 1, registrationId: alice.registrationId, nodeId, groupId: sharedGroupId, shared: true },
  });
  assert.equal(parseBotGroupPushStatusResponse(aliceStatus.json)?.channelState, 'active');

  // Shared group message sent by Alice mentioning Bob:
  // - bot/group-mention hits ONLY Bob (NOT Alice, NOT Carol)
  // - bot/group-message hits ONLY Carol (excludes sender Alice AND already-mentioned Bob)
  const mentionEvt = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-mention', 'msg:m1', sha256Hex);
  const msgEvt = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-message', 'msg:m1', sha256Hex);
  const pubMention = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: mentionEvt, groupId: sharedGroupId, groupKind: 'shared', kind: 'bot/group-mention',
      senderAccountId: alice.accountId, mentionedAccountIds: [bob.accountId, outsider.accountId],
      policyRevision: appliedSnapshot.policyRevision, occurredAt: now, expiresAt: now + 300_000,
    },
  });
  assert.equal(pubMention.status, 200, pubMention.text);
  assert.equal(pubMention.json.queued, 1);

  const pubMsg = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: msgEvt, groupId: sharedGroupId, groupKind: 'shared', kind: 'bot/group-message',
      senderAccountId: alice.accountId, mentionedAccountIds: [bob.accountId],
      policyRevision: appliedSnapshot.policyRevision, occurredAt: now, expiresAt: now + 300_000,
    },
  });
  assert.equal(pubMsg.status, 200, pubMsg.text);
  assert.equal(pubMsg.json.queued, 1);

  for (let i = 0; i < 80 && sentFcm.length < 2; i++) await delay(25);
  assert.equal(sentFcm.length, 2);
  const bobFcm = sentFcm.find(m => m.token === 'fcm-token-bob-0001');
  const carolFcm = sentFcm.find(m => m.token === 'fcm-token-carol-0001');
  assert.ok(bobFcm && carolFcm);
  assert.equal(sentFcm.some(m => m.token === 'fcm-token-alice-0001'), false, 'sender must never be notified');
  assert.match(bobFcm.data.deliveryId, /^bgd_/);
  assert.match(bobFcm.data.subscriptionId, /^bgs_/);
  assert.equal(bobFcm.data.eventId, mentionEvt);
  assert.equal(JSON.stringify(bobFcm).includes('SECRET_GROUP_TITLE'), false);

  // Bob resolves bgd_ cleanly; DSH resolve rejects bgd_; Carol cannot resolve Bob's bgd_.
  const bobResolve = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
    body: { schemaVersion: 1, registrationId: bob.registrationId, deliveryId: bobFcm.data.deliveryId },
  });
  assert.equal(bobResolve.status, 200);
  const parsedResolve = parseBotPushResolveResponse(bobResolve.json);
  assert.ok(parsedResolve && parsedResolve.targetKind === 'group');
  assert.equal(parsedResolve.groupId, sharedGroupId);
  assert.equal(parsedResolve.shared, true);
  assert.equal(parsedResolve.kind, 'bot/group-mention');

  assert.equal((await appRequest(server.port, 'POST', PLATFORM_APP_PUSH_RESOLVE_PATH, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
    body: { schemaVersion: 1, registrationId: bob.registrationId, deliveryId: bobFcm.data.deliveryId },
  })).status, 400);
  assert.equal((await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
    accessToken: carol.accessToken, deviceId: carol.deviceId, deviceKey: carol.deviceKey, registrationId: carol.registrationId,
    body: { schemaVersion: 1, registrationId: carol.registrationId, deliveryId: bobFcm.data.deliveryId },
  })).status, 404);

  // Personal group: Alice subscribes; Bob subscribes too (must NOT receive Alice's personal group push!)
  const personalGroupId = 'grp_personal_001';
  assert.equal((await subscribe(alice, personalGroupId, false, ['bot/group-message', 'bot/group-confirm-request'])).status, 200);
  assert.equal((await subscribe(bob, personalGroupId, false, ['bot/group-message'])).status, 200);
  const pEvt = makeBotGroupPushEventId(nodeId, personalGroupId, 'bot/group-message', 'chain:c1', sha256Hex);
  const pubPersonal = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: pEvt, groupId: personalGroupId, groupKind: 'personal', kind: 'bot/group-message',
      senderAccountId: alice.accountId, policyRevision: appliedSnapshot.policyRevision, occurredAt: now, expiresAt: now + 300_000,
    },
  });
  assert.equal(pubPersonal.status, 200);
  assert.equal(pubPersonal.json.queued, 1, 'personal group must fan out strictly to owner only');

  // Bob leaves shared group -> previous bgd_ immediately unresolvable & future fanout excludes Bob
  const curGroup = await appRequest(server.port, 'GET', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
  });
  const revBeforeLeave = curGroup.json.groups[0].revision;
  assert.equal((await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/leave`, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
    body: { registrationId: bob.registrationId, groupId: sharedGroupId, expectedRevision: revBeforeLeave },
  })).status, 200);
  await drainPolicy();
  assert.equal((await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
    body: { schemaVersion: 1, registrationId: bob.registrationId, deliveryId: bobFcm.data.deliveryId },
  })).status, 404);

  // Alice dissolves shared group -> Carol's bgd_ immediately unresolvable and new publish rejected
  const ownerGroup = await appRequest(server.port, 'GET', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
  });
  assert.equal((await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/dissolve`, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { registrationId: alice.registrationId, groupId: sharedGroupId, expectedRevision: ownerGroup.json.groups[0].revision },
  })).status, 200);
  await drainPolicy();
  assert.equal((await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
    accessToken: carol.accessToken, deviceId: carol.deviceId, deviceKey: carol.deviceKey, registrationId: carol.registrationId,
    body: { schemaVersion: 1, registrationId: carol.registrationId, deliveryId: carolFcm.data.deliveryId },
  })).status, 404);
  const afterDissolve = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-message', 'msg:after', sha256Hex),
      groupId: sharedGroupId, groupKind: 'shared', kind: 'bot/group-message',
      senderAccountId: alice.accountId, policyRevision: appliedSnapshot.policyRevision, occurredAt: now, expiresAt: now + 300_000,
    },
  });
  assert.equal(afterDissolve.status, 403);

  // Additive schema check: dropping group push tables and reopening PlatformStore recreates them cleanly.
  assert.equal(BOT_GROUP_PUSH_MAX_ACCOUNTS, 16);
  const rawDb = new DatabaseSync(dbPath);
  for (const table of [...BOT_GROUP_PUSH_TABLES].reverse()) rawDb.exec(`DROP TABLE IF EXISTS ${table}`);
  rawDb.close();
  const reopened = new PlatformStore({ dbPath, witnessPath, origin, clock });
  try {
    for (const table of BOT_GROUP_PUSH_TABLES) {
      assert.ok(reopened.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table), `missing ${table}`);
    }
  } finally {
    reopened.close();
  }
});

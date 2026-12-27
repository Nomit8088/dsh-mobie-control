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
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH,
  PLATFORM_APP_PUSH_WEBHOOKS_PATH,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  bootstrapTrust,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  makeBotGroupPushEventId,
  makeBotPushEventId,
  parseBotNodeControlPollResponse,
  parseWebhookListResponse,
  platformCanonicalJson,
  platformSigningBytes,
  trustEffectiveKeyset,
  verifyBotSigned,
} from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { startPlatform } from '../src/platform-server.ts';
import { ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { buildBotGroupWebhookRequest } from '../src/platform-webhook-format.ts';

const origin = 'https://webhook-bot-group.fixture.example.com';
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

async function createAndActivateUser(port, adminWeb, username, password) {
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
  return { accountId: createRes.json.account.accountId, username, deviceId, deviceKey, accessToken, registrationId };
}

async function eventually(predicate, label, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(25);
  }
  assert.fail(`timed out waiting for ${label}`);
}

test('buildBotGroupWebhookRequest supports all 6 channels with strict zero-body payloads', () => {
  const now = 1_700_000_000_000;
  const sharedCtx = {
    kind: 'bot/group-mention',
    nodeId: `bn_${'1'.repeat(32)}`,
    groupId: 'grp_shared_1',
    shared: true,
    groupDisplayName: '研发协作群\n\u0000',
    occurredAt: now,
    expiresAt: now + 60_000,
    deliveryId: 'gwd_testdelivery0001',
  };
  const personalCtx = {
    ...sharedCtx,
    kind: 'bot/group-confirm-request',
    shared: false,
    groupDisplayName: '不应该泄露的个人群私密标题',
  };

  for (const channel of ['feishu', 'wecom', 'dingtalk', 'bark', 'gotify', 'generic']) {
    const req = buildBotGroupWebhookRequest(channel, 'https://hooks.example.com/notify', 'top-secret', sharedCtx, now);
    assert.ok(req.body.includes('协作群'));
    assert.ok(!req.body.includes('\u0000'));
    assert.ok(!req.body.includes('top-secret'));
    assert.ok(!req.body.includes('acc_'));
    if (channel === 'generic') {
      const parsed = JSON.parse(req.body);
      assert.equal(parsed.targetKind, 'group');
      assert.equal(parsed.event, 'bot/group-mention');
      assert.equal(parsed.group.shared, true);
      assert.ok(req.headers['x-cetus-signature-256']?.startsWith('sha256='));
    }
    if (channel === 'bark') {
      assert.equal(JSON.parse(req.body).level, 'timeSensitive');
    }
    if (channel === 'gotify') {
      assert.equal(JSON.parse(req.body).priority, 8);
      assert.equal(req.headers['x-gotify-key'], 'top-secret');
    }

    const personalReq = buildBotGroupWebhookRequest(channel, 'https://hooks.example.com/notify', 'top-secret', personalCtx, now);
    assert.ok(personalReq.body.includes('个人群聊'));
    assert.ok(!personalReq.body.includes('不应该泄露的个人群私密标题'));
  }
});

test('additive migration upgrades pre-Stage-4 webhook table seamlessly without data loss', t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-wh-mig-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dataDir = join(root, 'authority');
  const dbPath = join(dataDir, 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const initial = new PlatformStore({ dbPath, witnessPath, origin, initialize: true });
  initial.close();

  // Recreate a legacy platform_push_webhooks table missing the 4 additive columns and drop the new delivery table.
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA foreign_keys = OFF;');
  raw.exec('DROP TABLE IF EXISTS platform_bot_group_webhook_deliveries;');
  raw.exec(`
    CREATE TABLE platform_push_webhooks_legacy (
      webhook_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      name TEXT NOT NULL,
      channel TEXT NOT NULL,
      url TEXT NOT NULL,
      url_mask TEXT NOT NULL,
      secret TEXT,
      enabled INTEGER NOT NULL,
      host_ids TEXT NOT NULL,
      kinds TEXT NOT NULL,
      when_offline_only INTEGER NOT NULL,
      cooldown_seconds INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      enabled_at INTEGER NOT NULL,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      circuit_open_until INTEGER,
      last_delivered_at INTEGER,
      last_failed_at INTEGER,
      last_error_code TEXT
    ) STRICT;
    INSERT INTO platform_push_webhooks_legacy VALUES(
      'wh_legacy000000000001', 'acc_legacy', 'Legacy', 'generic', 'https://hooks.example.com/a',
      'https://hooks.example.com/***', NULL, 1, '[]', '["approval/request"]', 1, 0,
      1000, 1000, 1000, 0, NULL, NULL, NULL, NULL
    );
    DROP TABLE platform_push_webhooks;
    ALTER TABLE platform_push_webhooks_legacy RENAME TO platform_push_webhooks;
    PRAGMA foreign_keys = ON;
  `);
  raw.close();

  const reopened = new PlatformStore({ dbPath, witnessPath, origin, initialize: false });
  const cols = new Set(reopened.db.prepare('PRAGMA table_info(platform_push_webhooks)').all().map(r => r.name));
  assert.ok(cols.has('include_bots'));
  assert.ok(cols.has('bot_kinds'));
  assert.ok(cols.has('include_groups'));
  assert.ok(cols.has('group_kinds'));
  const row = reopened.db.prepare('SELECT include_bots, bot_kinds, include_groups, group_kinds FROM platform_push_webhooks WHERE webhook_id=?').get('wh_legacy000000000001');
  assert.equal(row.include_bots, null);
  assert.equal(row.bot_kinds, null);
  assert.equal(row.include_groups, null);
  assert.equal(row.group_kinds, null);
  const tableExists = reopened.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='platform_bot_group_webhook_deliveries'").get();
  assert.ok(tableExists);
  reopened.close();
});

test('Bot independent filtering, group webhooks, shared sender exclusion, revocation, and legacy compatibility work end-to-end', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-wh-e2e-'));
  const hold = Promise.withResolvers();
  let server;
  t.after(async () => {
    hold.resolve();
    try { await server?.close(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  const dataDir = join(root, 'authority');
  const dbPath = join(dataDir, 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const signingKey = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pemKey(signingKey), { mode: 0o600 });
  assert.equal((await runCli(root, 'init', ['platform-init', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath, '--signing-key-file', keyPath])).code, 0);
  const bootRes = await runCli(root, 'bootstrap', ['platform-bootstrap', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath, '--username', 'admin', '--display-name', 'Admin']);
  assert.equal(bootRes.code, 0, bootRes.stderr);
  const { token: adminToken } = JSON.parse(bootRes.stdout);

  const baseNow = Date.now();
  let now = baseNow;
  const clock = { wall: () => now, monotonic: () => now - baseNow };
  const delivered = [];
  let holdDelivery = null;
  const webhookTransport = {
    async send(req) {
      delivered.push({ url: req.url, headers: req.headers, body: JSON.parse(req.body) });
      if (holdDelivery) await holdDelivery;
      return { ok: true, status: 200, body: '{}' };
    },
  };

  server = await startPlatform({
    dbPath, witnessPath, origin, signingKey: pemKey(signingKey), port: 0, clock,
    trustPlannerIntervalMs: 0,
    webhookPush: { enabled: true, transport: webhookTransport },
  });

  const csrfPre = await sendHttp(server.port, 'GET', '/api/v1/auth/web-csrf');
  const preCookie = csrfPre.headers['set-cookie'][0].split(';')[0];
  assert.equal((await sendHttp(server.port, 'POST', '/api/v1/auth/activate', {
    token: adminToken, password: 'AdminPassword123!',
  }, { Origin: origin, Cookie: preCookie, 'X-CSRF-Token': csrfPre.json.csrf })).status, 200);
  const adminWeb = await loginWebAdmin(server.port, 'admin', 'AdminPassword123!');

  const alice = await createAndActivateUser(server.port, adminWeb, 'alice', 'AlicePass123!');
  const bob = await createAndActivateUser(server.port, adminWeb, 'bob', 'BobPass123!');
  const carol = await createAndActivateUser(server.port, adminWeb, 'carol', 'CarolPass123!');

  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'4'.repeat(32)}`;
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REGISTER_PATH, {
    nodeId, nodeKey, includePublicKey: true,
    body: {
      schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'Webhook Node',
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

  for (const user of [alice, bob, carol]) {
    assert.equal((await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${user.accountId}`, {
      nodeId, status: 'enabled', canCreate: true, limit: 3, expectedRevision: 0,
      permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, multiUserGroups: true },
      allowedModels: ['mock/m1'], defaultModel: 'mock/m1', quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    }, adminWeb.headers)).status, 200);
  }

  const createOpId = platformId('op_');
  const createBot = await appRequest(server.port, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { operationId: createOpId, type: 'create', displayName: 'Coder Bot', avatar: 'star:teal' },
  });
  assert.equal(createBot.status, 200, createBot.text);
  const botId = createBot.json.botId;
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1,
      acknowledgements: [{
        operationId: createOpId, botId, revision: 1, status: 'applied',
        descriptor: { botId, displayName: 'Coder Bot', description: '', avatar: 'star:teal', status: 'enabled', definitionRevision: 1, allowedModels: ['mock/m1'], capabilityPacks: ['core'] },
        error: null,
      }],
    },
  })).status, 200);

  const botKeysetRes = await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH);
  const botKeyset = trustEffectiveKeyset(bootstrapTrust(botKeysetRes.json, { issuer: botKeysetRes.json.keyset.issuer, verify: verifyEd25519 }).value);
  let cursor = 0;
  let policyRevision = 0;
  const drainPolicy = async () => {
    for (let i = 0; i < 12; i++) {
      const pollRes = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
        nodeId, nodeKey, poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
      });
      const parsed = parseBotNodeControlPollResponse(pollRes.json);
      if (parsed.deliveries.length === 0) break;
      const d = parsed.deliveries[0];
      if (d.snapshot) {
        const verified = verifyBotSigned(d.snapshot, {
          purpose: 'bot-policy', issuer: botKeyset.issuer, audience: { kind: 'bot-node', nodeId },
          keyset: botKeyset, time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519,
        });
        assert.equal(verified.ok, true);
        policyRevision = verified.value.payload.policyRevision;
      }
      const ackFields = { operationId: d.operationId, status: 'applied', resultRevision: d.desiredRevision, controlCursor: d.cursor, error: null };
      await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
        nodeId, nodeKey,
        body: { ...ackFields, resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, d.desiredRevision, ackFields)) },
      });
      cursor = d.cursor;
    }
  };
  await drainPolicy();

  // Shared group: Alice (owner), Bob, Carol
  const createGrp = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { registrationId: alice.registrationId, nodeId, title: '工程协作组', botIds: [botId] },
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

  const saveHook = (user, payload) => appRequest(server.port, 'POST', PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, {
    accessToken: user.accessToken, deviceId: user.deviceId, deviceKey: user.deviceKey, registrationId: null,
    body: { schemaVersion: 1, webhookId: null, secret: null, clearSecret: false, enabled: true, cooldownSeconds: 0, ...payload },
  });

  // 1. Alice configures:
  //    - legacyHook (no includeBots/includeGroups -> omitted on view, matches Bot via hostIds: [])
  //    - botConfirmOnlyHook (pure Bot, kinds: [], includeBots: true, botKinds: ['bot/confirm-request'])
  //    - botsDisabledHook (hostIds: [], includeBots: false -> must NOT receive Bot events!)
  const legacyRes = await saveHook(alice, {
    name: 'Legacy Global', channel: 'generic', url: 'https://hooks.example.com/alice-legacy',
    hostIds: [], kinds: ['approval/request'], whenOfflineOnly: true,
  });
  assert.equal(legacyRes.status, 200, legacyRes.text);
  assert.equal('includeBots' in legacyRes.json.webhook, false);
  assert.equal('includeGroups' in legacyRes.json.webhook, false);

  const botOnlyRes = await saveHook(alice, {
    name: 'Bot Confirm Only', channel: 'generic', url: 'https://hooks.example.com/alice-bot-confirm',
    hostIds: [], kinds: [], includeBots: true, botKinds: ['bot/confirm-request'],
    includeGroups: false, groupKinds: [], whenOfflineOnly: true,
  });
  assert.equal(botOnlyRes.status, 200, botOnlyRes.text);

  const botOffRes = await saveHook(alice, {
    name: 'Bot Disabled', channel: 'generic', url: 'https://hooks.example.com/alice-bot-off',
    hostIds: [], kinds: ['approval/request'], includeBots: false, botKinds: [],
    whenOfflineOnly: false,
  });
  assert.equal(botOffRes.status, 200, botOffRes.text);

  // Alice also configures a personal+shared group webhook (always send)
  const aliceGrpRes = await saveHook(alice, {
    name: 'Alice Group', channel: 'generic', url: 'https://hooks.example.com/alice-group',
    hostIds: [], kinds: [], includeGroups: true, groupKinds: ['bot/group-message', 'bot/group-mention', 'bot/group-confirm-request'],
    whenOfflineOnly: false,
  });
  assert.equal(aliceGrpRes.status, 200, aliceGrpRes.text);

  // Bob subscribes to mention only (whenOfflineOnly: true); Carol subscribes to message only (whenOfflineOnly: false)
  assert.equal((await saveHook(bob, {
    name: 'Bob Mention', channel: 'generic', url: 'https://hooks.example.com/bob-mention',
    hostIds: [], kinds: [], includeGroups: true, groupKinds: ['bot/group-mention'],
    whenOfflineOnly: true,
  })).status, 200);
  assert.equal((await saveHook(carol, {
    name: 'Carol Msg', channel: 'generic', url: 'https://hooks.example.com/carol-msg',
    hostIds: [], kinds: [], includeGroups: true, groupKinds: ['bot/group-message'],
    whenOfflineOnly: false,
  })).status, 200);

  // Confirm list API returns valid WebhookListResponse preserving omitted legacy fields
  const aliceList = await appRequest(server.port, 'GET', PLATFORM_APP_PUSH_WEBHOOKS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: null,
  });
  assert.ok(parseWebhookListResponse(aliceList.json));

  // Publish Bot confirm-request for Alice (offline) -> hits alice-legacy & alice-bot-confirm, NOT alice-bot-off
  const confirmEventId = makeBotPushEventId(nodeId, botId, 'bot/confirm-request', 'thread_1', 'cfm_1', sha256Hex);
  const pubBot = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: confirmEventId, botId, accountId: alice.accountId, threadId: 'thread_1',
      kind: 'bot/confirm-request', confirmId: 'cfm_1', policyRevision,
      occurredAt: now, expiresAt: now + 120_000, online: false,
    },
  });
  assert.equal(pubBot.status, 200, pubBot.text);
  await eventually(() => delivered.filter(d => d.url.startsWith('https://hooks.example.com/alice-')).length >= 2, 'bot webhooks');
  const botUrls = delivered.filter(d => d.body.event === 'bot/confirm-request').map(d => d.url).sort();
  assert.deepEqual(botUrls, [
    'https://hooks.example.com/alice-bot-confirm',
    'https://hooks.example.com/alice-legacy',
  ]);

  // Publish shared group mention from Alice mentioning Bob -> excludes Alice (sender), sends mention to Bob, NOT Carol
  const mentionEventId = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-mention', 'msg_1', sha256Hex);
  const pubMention = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: mentionEventId, groupId: sharedGroupId, groupKind: 'shared',
      kind: 'bot/group-mention', senderAccountId: alice.accountId,
      mentionedAccountIds: [bob.accountId], policyRevision,
      occurredAt: now, expiresAt: now + 120_000, onlineAccountIds: [],
    },
  });
  assert.equal(pubMention.status, 200, pubMention.text);
  await eventually(() => delivered.some(d => d.url === 'https://hooks.example.com/bob-mention'), 'bob mention webhook');
  assert.equal(delivered.some(d => d.url === 'https://hooks.example.com/alice-group'), false);
  assert.equal(delivered.some(d => d.url === 'https://hooks.example.com/carol-msg'), false);

  // onlineAccountIds suppresses Bob's whenOfflineOnly mention webhook
  const mentionOnlineEventId = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-mention', 'msg_online', sha256Hex);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: mentionOnlineEventId, groupId: sharedGroupId, groupKind: 'shared',
      kind: 'bot/group-mention', senderAccountId: alice.accountId,
      mentionedAccountIds: [bob.accountId], policyRevision,
      occurredAt: now, expiresAt: now + 120_000, onlineAccountIds: [bob.accountId],
    },
  })).json.queued, 0);

  // Shared group ordinary message from Alice -> Carol receives (Alice excluded as sender)
  const msgEventId = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-message', 'msg_2', sha256Hex);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: msgEventId, groupId: sharedGroupId, groupKind: 'shared',
      kind: 'bot/group-message', senderAccountId: alice.accountId, policyRevision,
      occurredAt: now, expiresAt: now + 120_000, onlineAccountIds: [],
    },
  })).status, 200);
  await eventually(() => delivered.some(d => d.url === 'https://hooks.example.com/carol-msg'), 'carol message webhook');
  assert.equal(delivered.some(d => d.url === 'https://hooks.example.com/alice-group'), false);

  // Personal group confirm-request for Alice -> Alice receives, zero private title leaked
  // Keep this dispatch in flight so the next event is still queued at revocation.
  holdDelivery = hold.promise;
  const personalConfirmEventId = makeBotGroupPushEventId(nodeId, 'grp_secret_99', 'bot/group-confirm-request', 'cfm_pg', sha256Hex);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: personalConfirmEventId, groupId: 'grp_secret_99', groupKind: 'personal',
      kind: 'bot/group-confirm-request', senderAccountId: alice.accountId, confirmId: 'cfm_pg',
      policyRevision, occurredAt: now, expiresAt: now + 120_000, onlineAccountIds: [],
    },
  })).status, 200);
  await eventually(() => delivered.some(d => d.url === 'https://hooks.example.com/alice-group'), 'alice personal group webhook');
  const pgBody = delivered.find(d => d.url === 'https://hooks.example.com/alice-group').body;
  assert.equal(pgBody.targetKind, 'group');
  assert.equal(pgBody.group.shared, false);
  assert.equal(pgBody.group.displayName, '个人群聊');

  // Revoking a queued group webhook invalidates it before dispatch
  const beforeCount = delivered.length;
  const revokedEventId = makeBotGroupPushEventId(nodeId, 'grp_secret_99', 'bot/group-confirm-request', 'cfm_revoke', sha256Hex);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: revokedEventId, groupId: 'grp_secret_99', groupKind: 'personal',
      kind: 'bot/group-confirm-request', senderAccountId: alice.accountId, confirmId: 'cfm_revoke',
      policyRevision, occurredAt: now, expiresAt: now + 120_000, onlineAccountIds: [],
    },
  })).status, 200);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'revoke', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: revokedEventId, expiresAt: now + 120_000,
    },
  })).json.state, 'revoked');
  holdDelivery = null;
  hold.resolve();
  const ledger = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = ledger.prepare('SELECT state,attempts,dispatched_at FROM platform_bot_group_webhook_deliveries WHERE event_id=?').get(revokedEventId);
    assert.equal(row.state, 'invalidated');
    assert.equal(row.attempts, 0);
    assert.equal(row.dispatched_at, null);
  } finally { ledger.close(); }
  assert.equal(delivered.length, beforeCount);

  // Removing Carol from the shared group stops future deliveries and invalidates any pending webhook row.
  const carolGroup = await appRequest(server.port, 'GET', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: carol.accessToken, deviceId: carol.deviceId, deviceKey: carol.deviceKey, registrationId: carol.registrationId,
  });
  const rmRes = await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/leave`, {
    accessToken: carol.accessToken, deviceId: carol.deviceId, deviceKey: carol.deviceKey, registrationId: carol.registrationId,
    body: { registrationId: carol.registrationId, groupId: sharedGroupId, expectedRevision: carolGroup.json.groups[0].revision },
  });
  assert.equal(rmRes.status, 200, rmRes.text);
  await drainPolicy();
  const afterLeaveEventId = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-message', 'msg_after_leave', sha256Hex);
  const afterLeave = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: afterLeaveEventId, groupId: sharedGroupId, groupKind: 'shared',
      kind: 'bot/group-message', senderAccountId: alice.accountId, policyRevision,
      occurredAt: now, expiresAt: now + 120_000, onlineAccountIds: [],
    },
  });
  assert.equal(afterLeave.status, 200, afterLeave.text);
  assert.equal(afterLeave.json.queued, 0);

  // Dissolving the shared group stops future webhooks and rejects new publish with 403.
  const ownerGroup = await appRequest(server.port, 'GET', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
  });
  const dissolveRes = await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/dissolve`, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { registrationId: alice.registrationId, groupId: sharedGroupId, expectedRevision: ownerGroup.json.groups[0].revision },
  });
  assert.equal(dissolveRes.status, 200, dissolveRes.text);
  await drainPolicy();
  const afterDissolveEventId = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-mention', 'msg_after_dissolve', sha256Hex);
  const afterDissolve = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${b64urlEncode(randomBytes(12))}`,
      eventId: afterDissolveEventId, groupId: sharedGroupId, groupKind: 'shared',
      kind: 'bot/group-mention', senderAccountId: alice.accountId, mentionedAccountIds: [bob.accountId], policyRevision,
      occurredAt: now, expiresAt: now + 120_000, onlineAccountIds: [],
    },
  });
  assert.equal(afterDissolve.status, 403);
});

function b64urlEncode(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

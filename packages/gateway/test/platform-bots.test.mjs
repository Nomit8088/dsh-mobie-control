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
  BOT_MIN_APP_VERSION,
  BOT_TAILNET_HEADER,
  BOT_TAILNET_VERSION,
  BOT_TASK_PUSH_KINDS,
  BOT_SHARED_GROUP_ANCHOR,
  BOT_SHARED_GROUP_INVITE_TTL_MS,
  BOT_SHARED_GROUP_POLICY_TTL_MS,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_APP_PROFILE_NAME_PATH,
  PLATFORM_APP_PROFILE_AVATAR_PATH,
  PLATFORM_APP_ACCOUNT_AVATAR_PATH,
  PLATFORM_BOT_GROUP_CONNECT_PATH,
  parseAppBotGroupsResponse,
  parseBotSharedGroupInvitesResponse,
  parseBotSharedGroupResult,
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  PLATFORM_APP_BOTS_PATH,
  PLATFORM_APP_BOT_DSH_HOSTS_PATH,
  PLATFORM_APP_BOT_DSH_GRANTS_PATH,
  PLATFORM_BOT_NODE_DSH_LEASES_PATH,
  PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH, PLATFORM_BOT_NODE_TASK_LEASES_PATH, verifyBotTaskDirectory, verifyBotTaskLease,
  BOT_DSH_LEASE_MAX_MS,
  PLATFORM_APP_PERSONAL_BOTS_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
  PLATFORM_APP_BOT_PUSH_STATUS_PATH,
  PLATFORM_APP_PUSH_CHANNEL_PATH,
  PLATFORM_APP_PUSH_RESOLVE_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH,
  PLATFORM_BOT_CONNECT_PATH,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_BOT_NODE_OBSERVATION_PATH, PLATFORM_BRIDGE_OBSERVATION_PATH, CAP_UPGRADE_OBSERVATION,
  PLATFORM_BOT_NODE_USAGE_PATH,
  PLATFORM_BUSINESS_CONNECT_PATH,
  PLATFORM_KEY_PREPUBLISH_MS,
  b64urlDecode,
  b64urlEncode,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  botPersonalCommandSigningBytes,
  makeBotPushEventId,
  parseBotPersonalAppDirectory,
  parseBotPersonalNodeSyncResponse,
  parseAppBotsResponse,
  parseBotConnectResponse,
  parseBotNodeControlPollResponse,
  parseBotPushPreferencesResponse,
  parseBotPushResolveResponse,
  parseBotPushStatusResponse,
  parseBotSigned,
  parsePlatformSigned,
  platformCanonicalJson,
  platformSigningBytes,
  verifyBotSigned,
  verifyPlatformSigned,
  bootstrapTrust,
  trustDomainOf,
  trustEffectiveKeyset,
  PLATFORM_TRUST_KEYS_PATH,
} from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { wholeDomainConsent } from '../src/platform-fixed-domain.ts';
import { parseBotTailnetRoutes, platformServices, startPlatform } from '../src/platform-server.ts';
import { PlatformSigning, ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { removeBotDshSchema, removeBotGroupsSchema, removeBotSchema } from './push-schema-fixture.mjs';

const origin = 'https://bot-platform.fixture.example.com';
const hostHeader = new URL(origin).host;
const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const NOW = 1_800_000_000_000;

const rawKey = key => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const pemKey = key => key.privateKey.export({ type: 'pkcs8', format: 'pem' });
const b64Header = value => Buffer.from(botCanonicalJson(value), 'utf8').toString('base64url');
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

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

function runCli(root, label, args) {
  const stdoutPath = join(root, `${label}.stdout`);
  const stderrPath = join(root, `${label}.stderr`);
  const stdout = openSync(stdoutPath, 'wx', 0o600);
  const stderr = openSync(stderrPath, 'wx', 0o600);
  const flags = process.execArgv.filter(arg => arg === '--experimental-transform-types');
  let child;
  try {
    child = spawn(process.execPath, [...flags, cliPath, ...args], { stdio: ['ignore', stdout, stderr] });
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

async function appRequest(port, method, path, { accessToken, deviceId, deviceKey, publicKey = null, hostId = null, registrationId = null, body = undefined, headers }) {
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
    ...headers,
    ...authHeaders,
    'X-Platform-Proof': Buffer.from(platformCanonicalJson(proof), 'utf8').toString('base64url'),
    'X-Platform-Identity': Buffer.from(platformCanonicalJson({ deviceId, publicKey, hostId, registrationId }), 'utf8').toString('base64url'),
  });
}

async function botNodeRequest(port, method, path, { nodeId, nodeKey, includePublicKey = false, body = undefined, poll = undefined, tampered }) {
  const pubB64 = rawKey(nodeKey.publicKey);
  const fp = ed25519Fingerprint(pubB64);
  const payloadStr = method === 'GET' ? botCanonicalJson(poll) : botCanonicalJson(body);
  const bodyDigest = sha256(payloadStr);
  const chRes = await sendHttp(port, 'POST', PLATFORM_BOT_NODE_CHALLENGES_PATH, {
    path,
    bodyDigest,
    nodeId,
    publicKey: includePublicKey ? pubB64 : null,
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
  return sendHttp(port, method, path, method === 'GET' ? undefined : tampered ? botCanonicalJson(tampered) : payloadStr, {
    [BOT_NODE_PROOF_HEADER]: b64Header(proof),
    [BOT_NODE_IDENTITY_HEADER]: b64Header({ nodeId, publicKey: includePublicKey ? pubB64 : null }),
    ...(method === 'GET' ? { [BOT_NODE_POLL_HEADER]: b64Header(poll) } : {}),
  });
}

async function loginWebAdmin(port, username, password) {
  const csrfRes = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  assert.equal(csrfRes.status, 200);
  const preauthCookie = csrfRes.headers['set-cookie'][0].split(';')[0];
  const loginRes = await sendHttp(port, 'POST', '/api/v1/auth/login', {
    clientType: 'web', username, password,
  }, {
    Origin: origin,
    Cookie: preauthCookie,
    'X-CSRF-Token': csrfRes.json.csrf,
  });
  assert.equal(loginRes.status, 200);
  const sessionCookie = loginRes.headers['set-cookie'][0].split(';')[0];
  const sessionCsrfRes = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf', undefined, { Cookie: sessionCookie });
  assert.equal(sessionCsrfRes.status, 200);
  return {
    cookie: sessionCookie,
    csrf: sessionCsrfRes.json.csrf,
    accountId: loginRes.json.account.accountId,
    headers: { Origin: origin, Cookie: sessionCookie, 'X-CSRF-Token': sessionCsrfRes.json.csrf },
  };
}

async function createAndActivateAppUser(port, adminWeb, username, password) {
  const createRes = await sendHttp(port, 'POST', '/api/v1/admin/users', {
    operationId: platformId('op_'),
    username,
    displayName: username,
    role: 'user',
  }, adminWeb.headers);
  assert.equal(createRes.status, 201);
  const csrfRes = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  const preauthCookie = csrfRes.headers['set-cookie'][0].split(';')[0];
  const actRes = await sendHttp(port, 'POST', '/api/v1/auth/activate', {
    token: createRes.json.token,
    password,
  }, {
    Origin: origin,
    Cookie: preauthCookie,
    'X-CSRF-Token': csrfRes.json.csrf,
  });
  assert.equal(actRes.status, 200);
  const deviceKey = generateKeyPairSync('ed25519');
  const deviceId = `d_${randomBytes(16).toString('hex')}`;
  const loginRes = await appRequest(port, 'POST', '/api/v1/auth/login', {
    deviceId,
    deviceKey,
    publicKey: rawKey(deviceKey.publicKey),
    body: { clientType: 'app', username, password },
  });
  assert.equal(loginRes.status, 200);
  const accessToken = loginRes.json.accessToken;
  const regRes = await appRequest(port, 'POST', '/api/v1/registrations/phones', {
    accessToken,
    deviceId,
    deviceKey,
    body: { deviceId, publicKey: rawKey(deviceKey.publicKey) },
  });
  assert.equal(regRes.status, 202);
  const registrationId = regRes.json.registrationId;
  const approveRes = await sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'),
    type: 'registration.approval.set',
    expectedRevision: 0,
    payload: { registrationId, approved: true },
  }, adminWeb.headers);
  assert.equal(approveRes.status, 200);
  return {
    accountId: createRes.json.account.accountId,
    username,
    deviceId,
    deviceKey,
    accessToken,
    registrationId,
    loginSessionId: loginRes.json.principal.loginSessionId,
  };
}

test('Schema v11->v19 migration preserves accounts, drops single-key keysets and legacy connection tables', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-bot-v15-migrate-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

  const dataDir = join(root, 'authority');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const key = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pemKey(key), { mode: 0o600 });

  const initArgs = ['--data-dir', dataDir, '--origin', origin, '--witness', witnessPath, '--signing-key-file', keyPath];
  const initRes = await runCli(root, 'init', ['platform-init', ...initArgs]);
  assert.equal(initRes.code, 0, initRes.stderr);
  const initJson = JSON.parse(initRes.stdout);
  assert.equal(initJson.keysetVersion, 1);
  assert.equal(initJson.root, ed25519Fingerprint(rawKey(key.publicKey)));
  const bootArgs = ['--data-dir', dataDir, '--origin', origin, '--witness', witnessPath];
  const bootRes = await runCli(root, 'bootstrap', ['platform-bootstrap', ...bootArgs, '--username', 'root', '--display-name', 'Root']);
  assert.equal(bootRes.code, 0, bootRes.stderr);

  // Rebuild a pre-M3 (v11) authority: no Bot schema, no leaf trust, legacy single-key keyset tables and a cached signed object.
  const dbPath = join(dataDir, 'platform.sqlite');
  const rawDb = new DatabaseSync(dbPath);
  try {
    removeBotSchema(rawDb);
    rawDb.exec(`DROP TABLE trust_planner; DROP TABLE trust_keysets; DROP TABLE trust_keys; DROP TABLE trust_root;
      CREATE TABLE platform_trust (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), state TEXT NOT NULL, envelope TEXT NOT NULL) STRICT;
      CREATE TABLE platform_keysets (version INTEGER PRIMARY KEY, envelope TEXT NOT NULL) STRICT;
      INSERT INTO platform_trust VALUES (1, '{}', '{}'); INSERT INTO platform_keysets VALUES (1, '{}');
      INSERT INTO platform_signed_delivery VALUES ('host-policy', 'legacy', '{}');
      PRAGMA user_version=11;`);
  } finally {
    rawDb.close();
  }

  const server = await startPlatform({ dbPath, witnessPath, origin, signingKey: pemKey(key), port: 0, trustPlannerIntervalMs: 0 });
  try {
    const keysRes = await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH);
    assert.equal(keysRes.status, 200);
    const trust = bootstrapTrust(keysRes.json, { issuer: keysRes.json.keyset.issuer, verify: verifyEd25519 });
    assert.equal(trust.ok, true);
    assert.equal(trust.value.root.kid, initJson.root);
    const domains = trust.value.keyset.keys.map(k => k.domain).sort();
    assert.deepEqual(domains, ['bot', 'dsh']);
    for (const k of trust.value.keyset.keys) {
      assert.equal(k.purposes.every(purpose => trustDomainOf(purpose) === k.domain), true, 'leaf keys are domain-scoped');
      assert.notEqual(k.kid, initJson.root, 'the root never signs objects');
    }
    assert.equal((await sendHttp(server.port, 'GET', '/api/v1/trust/bot-keys')).status, 404);
    const health = await sendHttp(server.port, 'GET', '/healthz/trust');
    assert.equal(health.status, 200);
    assert.deepEqual(Object.keys(health.json).sort(), ['reason', 'status', 'timeToImpactMs']);
    assert.equal(health.json.status, 'green');
  } finally {
    await server.close();
  }

  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(checkDb.prepare('PRAGMA user_version').get().user_version, 24);
    assert.equal(checkDb.prepare('SELECT count(*) AS n FROM platform_users').get().n, 1);
    assert.equal(checkDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('platform_trust','platform_keysets','platform_bot_trust','platform_bot_keysets','platform_bot_personal_nodes','platform_bot_personal_accounts','platform_connections','platform_connection_grants','platform_connection_attempts')").get().n, 0);
    assert.equal(checkDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('platform_bot_node_catalogs','platform_bot_account_policies','platform_bot_account_usage')").get().n, 3);
    assert.equal(checkDb.prepare("SELECT count(*) AS n FROM platform_signed_delivery WHERE object_id='legacy'").get().n, 0);
  } finally {
    checkDb.close();
  }
});

test('Bot control plane, Console Relationships UI, orthogonal DSH/Bot isolation, and desensitized FCM+Webhook push', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-bot-control-e2e-'));
  let server;
  t.after(async () => {
    await server?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const dataDir = join(root, 'authority');
  const dbPath = join(dataDir, 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const signingKeyPair = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pemKey(signingKeyPair), { mode: 0o600 });

  const initRes = await runCli(root, 'init', [
    'platform-init', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath,
    '--signing-key-file', keyPath,
  ]);
  assert.equal(initRes.code, 0, initRes.stderr);
  const bootRes = await runCli(root, 'bootstrap', [
    'platform-bootstrap', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath,
    '--username', 'admin', '--display-name', 'Admin',
  ]);
  assert.equal(bootRes.code, 0, bootRes.stderr);
  const { token: adminToken } = JSON.parse(bootRes.stdout);

  // Mock FCM provider + captured Webhook transport (zero external network!)
  const sentFcm = [];
  const mockFcmProvider = {
    name: 'fcm',
    async prepare() {
      return {
        async send(message) {
          sentFcm.push(message);
          return { status: 'accepted' };
        },
      };
    },
  };
  const sentWebhooks = [];
  const mockWebhookTransport = {
    async send(req) {
      sentWebhooks.push(req);
      return { ok: true, status: 200, body: JSON.stringify({ code: 0 }) };
    },
  };

  const baseNow = Date.now();
  let now = baseNow;
  const clock = { wall: () => now, monotonic: () => now - baseNow };
  server = await startPlatform({
    dbPath,
    witnessPath,
    origin,
    signingKey: pemKey(signingKeyPair),
    port: 0,
    clock,
    pushProvider: mockFcmProvider,
    webhookPush: {
      enabled: true,
      transport: mockWebhookTransport,
      resolveUrl: async () => ['93.184.216.34'],
    },
  });

  // Activate admin & login web session
  const csrfPre = await sendHttp(server.port, 'GET', '/api/v1/auth/web-csrf');
  const preCookie = csrfPre.headers['set-cookie'][0].split(';')[0];
  const actAdmin = await sendHttp(server.port, 'POST', '/api/v1/auth/activate', {
    token: adminToken, password: 'AdminPassword123!',
  }, { Origin: origin, Cookie: preCookie, 'X-CSRF-Token': csrfPre.json.csrf });
  assert.equal(actAdmin.status, 200);
  const adminWeb = await loginWebAdmin(server.port, 'admin', 'AdminPassword123!');

  // Create pure Bot user (Alice) & pure DSH user (Bob)
  const alice = await createAndActivateAppUser(server.port, adminWeb, 'alice', 'AlicePass123!');
  const bob = await createAndActivateAppUser(server.port, adminWeb, 'bob', 'BobPass123!');

  // Register and activate a live fixed-owner DSH host owned by Bob (so we can verify pure Bot user Alice gets 403 permission/denied on /api/v1/business-connect!)
  const dshHostKey = generateKeyPairSync('ed25519');
  const dshHostId = `h_${'a'.repeat(32)}`;
  const observation = { capability: CAP_UPGRADE_OBSERVATION, protocol: 'mobile/v3', capabilities: [], databaseVersion: null,
    actualReference: null, health: 'healthy', busy: false, busyReasons: [], upgradeCapabilities: [] };
  const dshDomainId = 'b'.repeat(64);
  {
    const dshHostCall = async (method, path, body, includePub = false) => {
      const payloadStr = method === 'GET' ? platformCanonicalJson(body) : platformCanonicalJson(body);
      const bodyDigest = sha256(payloadStr);
      const pub = includePub ? rawKey(dshHostKey.publicKey) : null;
      const ch = await sendHttp(server.port, 'POST', '/api/v1/auth/challenges', {
        path, bodyDigest, deviceId: null, publicKey: pub, hostId: dshHostId, registrationId: null,
      });
      assert.equal(ch.status, 201, JSON.stringify(ch.json));
      const fp = ed25519Fingerprint(rawKey(dshHostKey.publicKey));
      const unsigned = {
        schemaVersion: 1, purpose: 'host-proof', issuer: dshHostId,
        audience: ch.json.audience, kid: fp, payload: { schemaVersion: 1, challenge: ch.json, keyFingerprint: fp },
      };
      const proof = { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), dshHostKey.privateKey).toString('base64url') };
      return sendHttp(server.port, method, path, method === 'GET' ? undefined : payloadStr, {
        'X-Platform-Proof': Buffer.from(platformCanonicalJson(proof), 'utf8').toString('base64url'),
        'X-Platform-Identity': Buffer.from(platformCanonicalJson({
          deviceId: null, publicKey: pub, hostId: dshHostId, registrationId: null,
        }), 'utf8').toString('base64url'),
        ...(method === 'GET' ? { 'X-Platform-Poll': Buffer.from(payloadStr, 'utf8').toString('base64url') } : {}),
      });
    };
    const regHost = await dshHostCall('POST', '/api/v1/bridge/registrations', {
      hostId: dshHostId, publicKey: rawKey(dshHostKey.publicKey), displayName: 'DSH Host',
      description: 'DSH', osVersion: 'Linux', dshVersion: '0.4.0-rc.1', bridgeVersion: '0.2.0',
      fixedOwnerDomainId: dshDomainId,
      endpoint: { socketUrl: 'wss://100.64.0.10:8443/mobile/v3', tlsSpkiSha256B64: Buffer.alloc(32, 7).toString('base64') },
    }, true);
    assert.equal(regHost.status, 202);
    assert.equal((await sendHttp(server.port, 'POST', '/api/v1/auth/challenges', {
      path: PLATFORM_BRIDGE_OBSERVATION_PATH, bodyDigest: sha256(platformCanonicalJson(observation)),
      deviceId: null, publicKey: null, hostId: dshHostId, registrationId: null,
    })).status, 401);
    assert.equal((await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
      operationId: platformId('op_'), type: 'instance.approval.set', expectedRevision: 0,
      payload: { hostId: dshHostId, approved: true },
    }, adminWeb.headers)).status, 200);
    assert.equal((await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
      operationId: platformId('op_'), type: 'fixed-owner.claim', expectedRevision: 1,
      hostId: dshHostId, ownerAccountId: bob.accountId, domainId: dshDomainId, consent: wholeDomainConsent,
    }, adminWeb.headers)).status, 202);
    assert.equal((await dshHostCall('POST', PLATFORM_BRIDGE_OBSERVATION_PATH, { ...observation, hostId: dshHostId })).status, 400);
    assert.equal((await dshHostCall('POST', PLATFORM_BRIDGE_OBSERVATION_PATH, observation)).status, 200);
    let dshCursor = 0;
    for (let i = 0; i < 3; i++) {
      const p = await dshHostCall('GET', '/api/v1/bridge/control', { afterCursor: dshCursor, reconcileOperationIds: [], waitMs: 0 });
      assert.equal(p.status, 200);
      if (!p.json.deliveries.length) break;
      const d = p.json.deliveries[0];
      const result = { operationId: d.operationId, status: 'applied', resultRevision: d.desiredRevision, controlCursor: d.cursor, error: null };
      const ackRes = await dshHostCall('POST', '/api/v1/bridge/control-acks', {
        ...result, resultDigest: controlAckResultDigest(dshHostId, d, result),
      });
      assert.equal(ackRes.status, 200, JSON.stringify(ackRes.json));
      dshCursor = d.cursor;
    }

    // Regression: after trust is rebuilt (the schema 15 migration clears the signature cache), the
    // host's current policy is unverifiable. A drained poll must reissue it under a current dsh leaf.
    const trustBundle = await sendHttp(server.port, 'GET', '/api/v1/trust/keys');
    const dshKids = trustBundle.json.keyset.payload.keys.filter(key => key.domain === 'dsh').map(key => key.kid);
    const idleBefore = await dshHostCall('GET', '/api/v1/bridge/control', { afterCursor: dshCursor, reconcileOperationIds: [], waitMs: 0 });
    assert.equal(idleBefore.json.deliveries.length, 0, 'a host with a cached current policy stays idle');
    const db = new DatabaseSync(dbPath);
    db.exec("DELETE FROM platform_signed_delivery WHERE purpose='host-policy'");
    db.close();
    const reissue = await dshHostCall('GET', '/api/v1/bridge/control', { afterCursor: dshCursor, reconcileOperationIds: [], waitMs: 0 });
    assert.equal(reissue.status, 200, JSON.stringify(reissue.json));
    const fresh = reissue.json.deliveries[0];
    assert.ok(fresh?.snapshot, 'a drained host with an uncached current policy gets a fresh policy');
    assert.ok(dshKids.includes(fresh.snapshot.kid));
    const freshResult = { operationId: fresh.operationId, status: 'applied', resultRevision: fresh.desiredRevision, controlCursor: fresh.cursor, error: null };
    assert.equal((await dshHostCall('POST', '/api/v1/bridge/control-acks', {
      ...freshResult, resultDigest: controlAckResultDigest(dshHostId, fresh, freshResult),
    })).status, 200);
    dshCursor = fresh.cursor;
    const idleAfter = await dshHostCall('GET', '/api/v1/bridge/control', { afterCursor: dshCursor, reconcileOperationIds: [], waitMs: 0 });
    assert.equal(idleAfter.json.deliveries.length, 0, 'once the reissued policy is cached the host stays idle');
  }

  // 1. Bot node registers itself (pending)
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'1'.repeat(32)}`;
  const regNodeRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REGISTER_PATH, {
    nodeId,
    nodeKey,
    includePublicKey: true,
    body: {
      schemaVersion: 1,
      nodeId,
      publicKey: rawKey(nodeKey.publicKey),
      displayName: 'Home Bot Node',
      transport: 'public-wss',
      endpoint: 'wss://bots.example.com/bot/v1',
      tlsSpkiSha256B64: null,
      runtimeVersion: '0.1.0-m3',
    },
  });
  assert.equal(regNodeRes.status, 202);
  assert.equal(regNodeRes.json.approval, 'pending');

  // Pending node cannot report catalog yet
  const sampleCapabilities = {
    webSearch: true,
    webRead: true,
    browser: true,
    schedules: true,
    googleConnector: false,
  };
  const sampleModels = [
    {
      id: 'magpie/gpt-4o-mini',
      displayName: 'GPT-4o Mini',
      providerId: 'magpie',
      inputModalities: ['text', 'image'],
      source: 'discovered',
    },
    {
      id: 'magpie/deepseek-r1',
      displayName: 'DeepSeek R1',
      providerId: 'magpie',
      inputModalities: ['text'],
      reasoningEfforts: ['low', 'medium', 'high'],
      source: 'config',
    },
  ];
  const unapprovedReport = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      reportRevision: 1,
      capabilities: sampleCapabilities,
      models: sampleModels,
    },
  });
  assert.equal(unapprovedReport.status, 401);
  const botObservation = { ...observation, protocol: 'bot/v1', busy: true, busyReasons: ['chat'] };
  const observe = (params = {}) => botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_OBSERVATION_PATH,
    { nodeId, nodeKey, body: botObservation, ...params });
  assert.equal((await observe()).status, 401);

  // 2. Admin approves Bot node via Console Relationships HTML form (with Origin + CSRF)
  const relPage1 = await sendHttp(server.port, 'GET', `/console/relationships/${alice.accountId}`, undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(relPage1.status, 200);
  assert.match(relPage1.text, /Bot 访问/);
  assert.match(relPage1.text, /Home Bot Node/);

  const approveForm = new URLSearchParams({
    csrf: adminWeb.csrf,
    workspaceAccount: alice.accountId,
    type: 'bot.node.approval.set',
    nodeId,
    approval: 'yes',
    expectedRevision: '0',
    operationId: platformId('op_'),
  }).toString();
  const approveNodeRes = await sendHttp(server.port, 'POST', '/admin/relationships', approveForm, {
    Origin: origin,
    Cookie: adminWeb.cookie,
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(approveNodeRes.status, 303);
  assert.equal(approveNodeRes.headers.location, `/console/relationships/${alice.accountId}/bot-saved#${nodeId}`);
  assert.equal((await observe({ nodeKey: generateKeyPairSync('ed25519') })).status, 401);
  assert.equal((await observe({ body: { ...botObservation, nodeId } })).status, 400);
  assert.equal((await observe({ tampered: { ...botObservation, actualReference: `sha256:${'a'.repeat(64)}` } })).status, 401);
  assert.equal((await observe()).status, 200);

  // 3. Node catalog report strictly rejects sensitive fields (apiKey / systemPrompt)
  const leakyReport = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      reportRevision: 1,
      capabilities: sampleCapabilities,
      models: [{ ...sampleModels[0], apiKey: 'TOP_SECRET_PROMPT_NEVER_UPLOAD' }],
    },
  });
  assert.equal(leakyReport.status, 400);

  // Clean sanitized catalog report succeeds
  const cleanReport = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      reportRevision: 1,
      capabilities: sampleCapabilities,
      models: sampleModels,
    },
  });
  assert.equal(cleanReport.status, 200);
  assert.equal(cleanReport.json.acceptedCount, 2);

  // 4. Admin assigns Alice her FIRST account-level Bot policy via Console HTML form (multi-model checkboxes + permissions + quotas)
  const policyForm = new URLSearchParams({
    csrf: adminWeb.csrf,
    type: 'policy',
    nodeId,
    status: 'enabled',
    canCreate: 'yes',
    limit: '3',
    expectedRevision: '0',
    permSearch: 'yes',
    permBrowser: 'yes',
    permSchedules: 'yes',
    model0x0: 'magpie/gpt-4o-mini',
    model0x1: 'magpie/deepseek-r1',
    defaultModel: 'magpie/gpt-4o-mini',
    maxDailyTokens: '500000',
    maxDailyTurns: '150',
    maxDailySearches: '80',
    maxDailyBrowserPages: '60',
    maxBrowserMinutesPerTurn: '6',
    maxActiveSchedules: '4',
    minScheduleIntervalSec: '900',
    returnTo: '/console/bots',
  }).toString();
  const policyRes = await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, policyForm, {
    Origin: origin,
    Cookie: adminWeb.cookie,
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(policyRes.status, 303, policyRes.text);
  assert.equal(policyRes.headers.location, '/console/bots/saved-first');

  // Node reports sanitized UTC usage counters for Alice -> displayed on /console/bots and /console/users/:id
  const todayUtc = new Date(now).toISOString().slice(0, 10);
  const usageRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_USAGE_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      dayKey: todayUtc,
      accounts: [{
        accountId: alice.accountId,
        turnsCount: 12,
        tokensUsed: 12345,
        searchCalls: 7,
        browserPages: 4,
        activeSchedules: 2,
        updatedAt: now,
      }],
    },
  });
  assert.equal(usageRes.status, 200, usageRes.text);
  assert.equal(usageRes.json.acceptedCount, 1);

  const botsCatalogPage = await sendHttp(server.port, 'GET', '/console/bots/saved-first', undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(botsCatalogPage.status, 200);
  assert.ok(botsCatalogPage.text.includes(BOT_MIN_APP_VERSION), 'First account policy notice must display minimum App version');
  assert.match(botsCatalogPage.text, /Bot 与节点/);
  assert.match(botsCatalogPage.text, /Home Bot Node/);
  assert.match(botsCatalogPage.text, /magpie\/gpt-4o-mini/);
  assert.match(botsCatalogPage.text, /账号 Bot 策略与今日用量/);
  assert.match(botsCatalogPage.text, /12\.3k/);
  assert.match(botsCatalogPage.text, /搜索 7\/80/);
  assert.match(botsCatalogPage.headers['content-security-policy'], /script-src 'sha256-/);

  const aliceUserPage = await sendHttp(server.port, 'GET', `/console/users/${alice.accountId}`, undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(aliceUserPage.status, 200);
  assert.match(aliceUserPage.text, /账号 Bot 权限、模型与配额/);
  assert.match(aliceUserPage.text, /12,345 \/ 500,000/);
  assert.match(aliceUserPage.text, /magpie\/deepseek-r1/);

  // 5. Alice creates her own Bot, node syncs & ACKs it, and node polls & ACKs all signed policies
  const createOpId = platformId('op_');
  const createBotRes = await appRequest(server.port, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: { operationId: createOpId, type: 'create', displayName: 'Research Bot', avatar: 'star:teal' },
  });
  assert.equal(createBotRes.status, 200, createBotRes.text);
  const botId = createBotRes.json.botId;

  const list = (scope, session = adminWeb) => sendHttp(server.port, 'GET', `/console/bots/list/${scope}/1`, undefined, { Cookie: session.cookie });
  assert.ok(botsCatalogPage.text.includes(`/console/bots/list/${alice.accountId}/1#tab-bots`));
  assert.match((await list(alice.accountId)).text, /Research Bot/);
  assert.match((await list(nodeId)).text, /Research Bot/);
  const other = await list(bob.accountId);
  assert.equal(other.status, 200);
  assert.doesNotMatch(other.text, /Research Bot/);
  const ordinary = await loginWebAdmin(server.port, 'bob', 'BobPass123!');
  assert.equal((await list(alice.accountId, ordinary)).status, 403);

  const syncRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId,
    nodeKey,
    body: { schemaVersion: 1, acknowledgements: [] },
  });
  assert.equal(syncRes.status, 200, syncRes.text);
  assert.equal(syncRes.json.commands.length, 1);
  assert.equal(syncRes.json.commands[0].payload.botId, botId);

  const ackPersonalRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      acknowledgements: [{
        operationId: createOpId,
        botId,
        revision: 1,
        status: 'applied',
        descriptor: {
          botId,
          displayName: 'Research Bot',
          description: '',
          avatar: 'star:teal',
          status: 'enabled',
          definitionRevision: 1,
          allowedModels: ['magpie/gpt-4o-mini', 'magpie/deepseek-r1'],
          capabilityPacks: ['core', 'search', 'browser'],
        },
        error: null,
      }],
    },
  });
  assert.equal(ackPersonalRes.status, 200, ackPersonalRes.text);

  const botKeysetRes = await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH);
  assert.equal(botKeysetRes.status, 200);
  const botKeyset = trustEffectiveKeyset(bootstrapTrust(botKeysetRes.json, { issuer: botKeysetRes.json.keyset.issuer, verify: verifyEd25519 }).value);

  let cursor = 0;
  let appliedSnapshot = null;
  for (let i = 0; i < 8; i++) {
    const pollRes = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
      nodeId, nodeKey, poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
    });
    assert.equal(pollRes.status, 200);
    const parsedPoll = parseBotNodeControlPollResponse(pollRes.json);
    assert.ok(parsedPoll);
    if (parsedPoll.deliveries.length === 0) break;
    const delivery = parsedPoll.deliveries[0];
    assert.ok(delivery.snapshot);
    const verifiedSnap = verifyBotSigned(delivery.snapshot, {
      purpose: 'bot-policy',
      issuer: botKeyset.issuer,
      audience: { kind: 'bot-node', nodeId },
      keyset: botKeyset,
      time: { now, lastTrustedNow: now, trusted: true },
      verify: verifyEd25519,
    });
    assert.equal(verifiedSnap.ok, true);
    appliedSnapshot = verifiedSnap.value.payload;
    const ackFields = {
      operationId: delivery.operationId,
      status: 'applied',
      resultRevision: delivery.desiredRevision,
      controlCursor: delivery.cursor,
      error: null,
    };
    const ackRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
      nodeId,
      nodeKey,
      body: {
        ...ackFields,
        resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, delivery.desiredRevision, ackFields)),
      },
    });
    assert.equal(ackRes.status, 200);
    cursor = delivery.cursor;
  }
  assert.ok(appliedSnapshot);
  assert.ok(appliedSnapshot.accountPolicies.some(p =>
    p.accountId === alice.accountId && p.status === 'enabled' && p.quotas.maxDailyTokens === 500_000 && p.defaultModel === 'magpie/gpt-4o-mini'));
  assert.ok(appliedSnapshot.grants.some(g => g.botId === botId && g.accountId === alice.accountId && g.status === 'enabled'));

  // 6. Orthogonal DSH / Bot isolation
  // Alice (pure Bot user) sees her Bot and connects cleanly via /api/v1/bot-connect
  const aliceBotsRes = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
  });
  assert.equal(aliceBotsRes.status, 200);
  const parsedAliceBots = parseAppBotsResponse(aliceBotsRes.json);
  assert.ok(parsedAliceBots);
  assert.equal(parsedAliceBots.bots.length, 1);
  assert.equal(parsedAliceBots.bots[0].bot.botId, botId);
  assert.equal(parsedAliceBots.bots[0].presence, 'online');

  const aliceConnectRes = await appRequest(server.port, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: { nodeId, botId, registrationId: alice.registrationId },
  });
  assert.equal(aliceConnectRes.status, 200);
  const parsedConnect = parseBotConnectResponse(aliceConnectRes.json);
  assert.ok(parsedConnect);
  assert.equal(parsedConnect.binding.botId, botId);
  assert.equal(parsedConnect.binding.socketUrl, 'wss://bots.example.com/bot/v1');
  const verifiedLease = verifyBotSigned(parsedConnect.lease, {
    purpose: 'bot-lease',
    issuer: botKeyset.issuer,
    audience: { kind: 'bot-node', nodeId },
    keyset: botKeyset,
    time: { now, lastTrustedNow: now, trusted: true },
    verify: verifyEd25519,
  });
  assert.equal(verifiedLease.ok, true);

  // Pure Bot user Alice calling DSH /api/v1/business-connect MUST be rejected (permission/denied)
  const aliceDshConnect = await appRequest(server.port, 'POST', PLATFORM_BUSINESS_CONNECT_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    hostId: dshHostId,
    registrationId: alice.registrationId,
    body: { hostId: dshHostId, registrationId: alice.registrationId },
  });
  assert.equal(aliceDshConnect.status, 403);
  assert.equal(aliceDshConnect.json.error, 'permission/denied');

  // Bob (no Bot policy) gets empty /api/v1/app/bots and 403 on /api/v1/bot-connect
  const bobBotsRes = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey,
  });
  assert.equal(bobBotsRes.status, 200);
  assert.deepEqual(bobBotsRes.json.bots, []);
  const bobConnectRes = await appRequest(server.port, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    accessToken: bob.accessToken,
    deviceId: bob.deviceId,
    deviceKey: bob.deviceKey,
    registrationId: bob.registrationId,
    body: { nodeId, botId, registrationId: bob.registrationId },
  });
  assert.equal(bobConnectRes.status, 403);
  assert.equal(bobConnectRes.json.error, 'permission/denied');

  // 7. Bot Push & Webhook (opaque bpd_/bps_/bpe_ FCM + desensitized Webhook + resolve + DSH pd_ isolation)
  const chanRes = await appRequest(server.port, 'POST', PLATFORM_APP_PUSH_CHANNEL_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: {
      schemaVersion: 1,
      requestId: `req_${b64urlEncode(randomBytes(12))}`,
      registrationId: alice.registrationId,
      channelGeneration: 1,
      action: 'bind',
      provider: 'fcm',
      token: 'fcm-token-alice-001',
    },
  });
  assert.equal(chanRes.status, 200);

  const prefRes = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: {
      schemaVersion: 1,
      requestId: `req_${b64urlEncode(randomBytes(12))}`,
      registrationId: alice.registrationId,
      channelGeneration: 1,
      nodeId,
      botId,
      revision: 1,
      kinds: ['bot/turn-ended', 'bot/confirm-request', 'bot/schedule-fired'],
    },
  });
  assert.equal(prefRes.status, 200);
  assert.ok(parseBotPushPreferencesResponse(prefRes.json));

  const statusRes = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_STATUS_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: { schemaVersion: 1, registrationId: alice.registrationId, nodeId, botId },
  });
  assert.equal(statusRes.status, 200);
  const parsedStatus = parseBotPushStatusResponse(statusRes.json);
  assert.equal(parsedStatus.channelState, 'active');
  assert.equal(parsedStatus.channelActive, true);
  assert.equal(parsedStatus.nodeAvailable, true);
  assert.equal(Object.hasOwn(parsedStatus, 'taskPush'), false);

  // Configure an account-level Generic Webhook for Alice
  const whSaveRes = await appRequest(server.port, 'POST', PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    body: {
      schemaVersion: 1,
      webhookId: null,
      name: 'Alice Bot Webhook',
      channel: 'generic',
      url: 'https://hooks.example.com/bot-alert',
      secret: 'hook-secret-123',
      clearSecret: false,
      enabled: true,
      hostIds: [],
      kinds: ['approval/request', 'session/turn-ended'],
      whenOfflineOnly: false,
      cooldownSeconds: 0,
    },
  });
  assert.equal(whSaveRes.status, 200);
  const webhookId = whSaveRes.json.webhook.webhookId;
  // Model a channel whose shared budget is already used by DSH deliveries.
  const rateStore = new PlatformStore({ dbPath, witnessPath, origin, clock });
  try {
    rateStore.transaction(time => rateStore.db.prepare('INSERT INTO platform_rate VALUES(?,?,?)')
      .run(`webhook:send:${webhookId}`, time - 59_999, 20));
  } finally { rateStore.close(); }

  // Node publishes a sanitized bot/confirm-request push event
  const confirmId = 'cfm_test001';
  const threadId = `main:${botId}:${alice.accountId}`;
  const eventId = makeBotPushEventId(nodeId, botId, 'bot/confirm-request', threadId, confirmId, sha256Hex);
  const pubEvtRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      action: 'publish',
      requestId: `req_${b64urlEncode(randomBytes(16))}`,
      eventId,
      botId,
      accountId: alice.accountId,
      threadId,
      kind: 'bot/confirm-request',
      confirmId,
      policyRevision: appliedSnapshot.policyRevision,
      occurredAt: now,
      expiresAt: now + 300_000,
    },
  });
  assert.equal(pubEvtRes.status, 200);
  assert.equal(pubEvtRes.json.state, 'recorded');
  assert.equal(pubEvtRes.json.queued, 2);

  const readDelivery = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return db.prepare(`SELECT state, attempts, next_at AS nextAt, dispatched_at AS dispatchedAt
        FROM platform_bot_webhook_deliveries WHERE webhook_id=? AND event_id=?`).get(webhookId, eventId);
    } finally { db.close(); }
  };
  for (let i = 0; i < 80 && (readDelivery()?.nextAt ?? 0) <= now; i++) await delay(25);
  const deferred = readDelivery();
  assert.deepEqual({ ...deferred }, { state: 'queued', attempts: 0, nextAt: now + 5_000, dispatchedAt: null });
  assert.equal(sentWebhooks.length, 0);
  now = deferred.nextAt;
  for (let i = 0; i < 80 && readDelivery()?.state !== 'accepted'; i++) await delay(25);
  assert.equal(sentFcm.length, 1);
  assert.equal(sentWebhooks.length, 1);
  assert.equal(readDelivery()?.attempts, 1);
  assert.equal(readDelivery()?.state, 'accepted');

  // Verify FCM payload is strictly opaque bpd_/bps_/bpe_ data-only
  const fcmMsg = sentFcm[0];
  assert.match(fcmMsg.data.deliveryId, /^bpd_/);
  assert.match(fcmMsg.data.subscriptionId, /^bps_/);
  assert.equal(fcmMsg.data.eventId, eventId);
  assert.deepEqual(Object.keys(fcmMsg.data).sort(), ['channelGeneration', 'deliveryId', 'eventId', 'expiresAt', 'subscriptionId', 'v']);

  // Verify Webhook payload is strictly desensitized (zero chat/prompt/path content)
  const whBody = JSON.parse(sentWebhooks[0].body);
  assert.equal(whBody.targetKind, 'bot');
  assert.equal(whBody.event, 'bot/confirm-request');
  assert.equal(whBody.bot.displayName, 'Research Bot');
  assert.equal(whBody.bot.nodeId, nodeId);
  assert.equal(whBody.bot.botId, botId);
  assert.equal(sentWebhooks[0].body.includes('TOP_SECRET_PROMPT'), false);

  // Alice resolves bpd_ via /api/v1/app/bot-push/resolve
  const resolveRes = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: { schemaVersion: 1, registrationId: alice.registrationId, deliveryId: fcmMsg.data.deliveryId },
  });
  assert.equal(resolveRes.status, 200);
  const resolved = parseBotPushResolveResponse(resolveRes.json);
  assert.ok(resolved);
  assert.equal(resolved.targetKind, 'bot');
  assert.equal(resolved.nodeId, nodeId);
  assert.equal(resolved.botId, botId);
  assert.equal(resolved.threadId, threadId);
  assert.equal(resolved.confirmId, confirmId);

  // Legacy DSH /api/v1/app/push/resolve MUST reject bpd_ cleanly (unchanged pd_ contract)
  const dshResolveBpd = await appRequest(server.port, 'POST', PLATFORM_APP_PUSH_RESOLVE_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: { schemaVersion: 1, registrationId: alice.registrationId, deliveryId: fcmMsg.data.deliveryId },
  });
  assert.equal(dshResolveBpd.status, 400);

  // Bob cannot resolve Alice's bpd_
  const bobResolve = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, {
    accessToken: bob.accessToken,
    deviceId: bob.deviceId,
    deviceKey: bob.deviceKey,
    registrationId: bob.registrationId,
    body: { schemaVersion: 1, registrationId: bob.registrationId, deliveryId: fcmMsg.data.deliveryId },
  });
  assert.equal(bobResolve.status, 404);

  await t.test('task push needs a live subscription, probes reveal no recipients, rotation invalidates deliveries', async () => {
    const app = (path, fields) => appRequest(server.port, 'POST', path, {
      accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
      body: { schemaVersion: 1, registrationId: alice.registrationId, ...fields },
    });
    const push = fields => botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
      nodeId, nodeKey, body: { schemaVersion: 1, ...fields },
    });
    const requestId = () => `req_${b64urlEncode(randomBytes(16))}`;
    const scope = { botId, accountId: alice.accountId, policyRevision: appliedSnapshot.policyRevision };
    const probe = () => push({ ...scope, action: 'capabilities' });
    const status = await app(PLATFORM_APP_BOT_PUSH_STATUS_PATH, { nodeId, botId, taskPush: true });
    assert.equal(parseBotPushStatusResponse(status.json).taskPush, true);
    assert.deepEqual((await probe()).json, { schemaVersion: 1, action: 'capabilities', kinds: [] });
    assert.equal((await push({ ...scope, action: 'capabilities', accountId: bob.accountId })).status, 403);
    const subscribe = channelGeneration => app(PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH, {
      nodeId, botId, channelGeneration, revision: channelGeneration + 1, requestId: requestId(),
      kinds: [...prefRes.json.subscriptions.map(s => s.kind), ...BOT_TASK_PUSH_KINDS],
    });
    const subscriptions = parseBotPushPreferencesResponse((await subscribe(1)).json).subscriptions;
    assert.deepEqual(subscriptions.slice(0, 3), prefRes.json.subscriptions);
    assert.deepEqual((await probe()).json, { schemaVersion: 1, action: 'capabilities', kinds: BOT_TASK_PUSH_KINDS });
    const kind = 'bot/task-milestone';
    const taskId = makeBotPushEventId(nodeId, botId, kind, threadId, 'task1', sha256Hex);
    const publish = () => push({ ...scope, action: 'publish', requestId: requestId(), eventId: taskId,
      threadId, kind, occurredAt: now, expiresAt: now + 300_000 });
    assert.equal((await publish()).json.queued, 1);
    assert.equal((await publish()).status, 200);
    for (let i = 0; i < 80 && sentFcm.length < 2; i++) await delay(25);
    const data = sentFcm[1].data;
    assert.deepEqual(Object.keys(data).sort(), Object.keys(fcmMsg.data).sort());
    assert.equal(data.eventId, taskId);
    assert.equal(data.subscriptionId, subscriptions.find(s => s.kind === kind).subscriptionId);
    const resolve = () => app(PLATFORM_APP_BOT_PUSH_RESOLVE_PATH, { deliveryId: data.deliveryId });
    assert.equal(parseBotPushResolveResponse((await resolve()).json).kind, kind);
    assert.equal((await app(PLATFORM_APP_PUSH_CHANNEL_PATH, { requestId: requestId(), action: 'bind',
      channelGeneration: 2, provider: 'fcm', token: 'fcm-token-alice-002' })).status, 200);
    assert.deepEqual((await probe()).json.kinds, []);
    assert.equal((await resolve()).status, 404);
    const renewed = parseBotPushPreferencesResponse((await subscribe(2)).json).subscriptions;
    assert.notEqual(renewed.find(s => s.kind === kind).subscriptionId, data.subscriptionId);
    assert.equal((await publish()).json.queued, 0);
    assert.equal(sentWebhooks.length, 1);
  });

  // 8. Disabling Alice's account-level Bot policy via JSON API activates revocation fence (subsequent push delivers 0 notifications)
  const revokeRes = await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${alice.accountId}`, {
    nodeId,
    status: 'disabled',
    canCreate: false,
    limit: 3,
    permissions: DEFAULT_BOT_ACCOUNT_PERMISSIONS,
    allowedModels: ['magpie/gpt-4o-mini'],
    defaultModel: 'magpie/gpt-4o-mini',
    quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    expectedRevision: 1,
  }, adminWeb.headers);
  assert.equal(revokeRes.status, 200, revokeRes.text);

  // Node applies revocation snapshot
  const revPoll = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
    nodeId, nodeKey, poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
  });
  assert.equal(revPoll.status, 200);
  const revDel = revPoll.json.deliveries[0];
  const revAckFields = {
    operationId: revDel.operationId, status: 'applied', resultRevision: revDel.desiredRevision,
    controlCursor: revDel.cursor, error: null,
  };
  await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
    nodeId,
    nodeKey,
    body: {
      ...revAckFields,
      resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, revDel.desiredRevision, revAckFields)),
    },
  });
  cursor = revDel.cursor;

  const postRevokeEvt = makeBotPushEventId(nodeId, botId, 'bot/turn-ended', threadId, 'turn_after_revoke', sha256Hex);
  const postRevokePub = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      action: 'publish',
      requestId: `req_${b64urlEncode(randomBytes(16))}`,
      eventId: postRevokeEvt,
      botId,
      accountId: alice.accountId,
      threadId,
      kind: 'bot/turn-ended',
      policyRevision: revDel.desiredRevision,
      occurredAt: now,
      expiresAt: now + 300_000,
    },
  });
  assert.equal(postRevokePub.status, 403);
  assert.equal(postRevokePub.json.error, 'permission/denied');
  await delay(100);
  assert.equal(sentFcm.length, 2, 'Revoked account must receive zero further FCM deliveries');
  assert.equal(sentWebhooks.length, 1, 'Revoked account must receive zero further Webhook deliveries');

  // 9. Admin rotates Bot node key -> old key is immediately rejected, new key authenticates cleanly
  const newNodeKey = generateKeyPairSync('ed25519');
  const rotateOpRes = await sendHttp(server.port, 'POST', '/api/v1/admin/bot-operations', {
    type: 'bot.node.key.rotate',
    operationId: platformId('op_'),
    nodeId,
    publicKey: rawKey(newNodeKey.publicKey),
    expectedRevision: revDel.desiredRevision,
  }, adminWeb.headers);
  assert.equal(rotateOpRes.status, 202);

  const oldKeyPoll = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
    nodeId, nodeKey, poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
  });
  assert.equal(oldKeyPoll.status, 401);

  const newKeyPoll = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
    nodeId, nodeKey: newNodeKey, poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
  });
  assert.equal(newKeyPoll.status, 200);
  assert.equal(newKeyPoll.json.deliveries.length, 1);
});

test('Schema v16->v17 drops legacy Gateway connector tables and keeps connectors permission toggle', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-v17-drop-connectors-'));
  let server;
  t.after(async () => {
    await server?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const dbPath = join(root, 'authority', 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'platform.sqlite');
  const signingKey = pemKey(generateKeyPairSync('ed25519'));
  const setupStore = new PlatformStore({ dbPath, witnessPath, origin, initialize: true });
  setupStore.close();

  const rawDb = new DatabaseSync(dbPath);
  try {
    removeBotDshSchema(rawDb);
    rawDb.exec(`
      CREATE TABLE platform_connections (account_id TEXT NOT NULL, connection_id TEXT NOT NULL) STRICT;
      CREATE TABLE platform_connection_grants (account_id TEXT NOT NULL, connection_id TEXT NOT NULL) STRICT;
      CREATE TABLE platform_connection_attempts (attempt_id TEXT PRIMARY KEY) STRICT;
      PRAGMA user_version=16;
    `);
  } finally {
    rawDb.close();
  }

  server = await startPlatform({ dbPath, witnessPath, origin, signingKey, port: 0, trustPlannerIntervalMs: 0 });

  for (const [method, path, expectedStatus] of [
    ['GET', '/api/v1/connectors/github/callback?state=x&code=y', 400],
    ['POST', '/api/v1/app/connections', 404],
    ['POST', '/api/v1/bot-nodes/connections/search', 404],
  ]) {
    const res = await sendHttp(server.port, method, path);
    assert.equal(res.status, expectedStatus, `${method} ${path} should not exist on Gateway`);
  }

  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(checkDb.prepare('PRAGMA user_version').get().user_version, 24);
    assert.equal(checkDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('platform_connections','platform_connection_grants','platform_connection_attempts')").get().n, 0);
  } finally {
    checkDb.close();
  }
});

test('personal Bot creation: eligibility, signed node apply, owner-only access, quota, disable, and replay', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-personal-bots-'));
  let server;
  t.after(async () => {
    await server?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const dataDir = join(root, 'authority');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const signingKeyPair = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pemKey(signingKeyPair), { mode: 0o600 });
  const initialized = await runCli(root, 'init', ['platform-init', '--data-dir', dataDir, '--origin', origin,
    '--witness', witnessPath, '--signing-key-file', keyPath]);
  assert.equal(initialized.code, 0, initialized.stderr);
  const boot = await runCli(root, 'bootstrap', ['platform-bootstrap', '--data-dir', dataDir, '--origin', origin,
    '--witness', witnessPath, '--username', 'admin', '--display-name', 'Admin']);
  assert.equal(boot.code, 0, boot.stderr);
  const { token: adminToken } = JSON.parse(boot.stdout);
  const baseNow = Date.now();
  let now = baseNow;
  server = await startPlatform({
    dbPath: join(dataDir, 'platform.sqlite'), witnessPath, origin, signingKey: pemKey(signingKeyPair), port: 0,
    clock: { wall: () => now, monotonic: () => now - baseNow },
  });

  const csrfPre = await sendHttp(server.port, 'GET', '/api/v1/auth/web-csrf');
  await sendHttp(server.port, 'POST', '/api/v1/auth/activate', { token: adminToken, password: 'AdminPassword123!' }, {
    Origin: origin, Cookie: csrfPre.headers['set-cookie'][0].split(';')[0], 'X-CSRF-Token': csrfPre.json.csrf,
  });
  const adminWeb = await loginWebAdmin(server.port, 'admin', 'AdminPassword123!');
  const alice = await createAndActivateAppUser(server.port, adminWeb, 'alice', 'AlicePass123!');
  const bob = await createAndActivateAppUser(server.port, adminWeb, 'bob', 'BobPass123!');

  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'2'.repeat(32)}`;
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REGISTER_PATH, {
    nodeId, nodeKey, includePublicKey: true,
    body: { schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'Personal Node',
      transport: 'public-wss', endpoint: 'wss://bots.example.com/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '0.1.0' },
  })).status, 202);
  const approve = new URLSearchParams({
    csrf: adminWeb.csrf, workspaceAccount: alice.accountId, type: 'bot.node.approval.set', nodeId,
    approval: 'yes', expectedRevision: '0', operationId: platformId('op_'),
  }).toString();
  assert.equal((await sendHttp(server.port, 'POST', '/admin/relationships', approve, {
    Origin: origin, Cookie: adminWeb.cookie, 'Content-Type': 'application/x-www-form-urlencoded',
  })).status, 303);
  const reportBrowser = (reportRevision, browser) => botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, reportRevision,
      capabilities: { webSearch: true, webRead: true, browser, schedules: true, googleConnector: false },
      models: [{ id: 'mock/model', displayName: 'Mock', providerId: 'mock', inputModalities: ['text'], source: 'config' }],
    },
  });
  assert.equal((await reportBrowser(1, false)).status, 200);

  // Template-free personal sync works immediately once the node is approved and enabled.
  const attest = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey, body: { schemaVersion: 1, acknowledgements: [] },
  });
  assert.equal(attest.status, 200, attest.text);
  assert.deepEqual(attest.json.commands, []);

  const personalSettings = new URLSearchParams({
    csrf: adminWeb.csrf,
    type: 'policy',
    nodeId,
    status: 'enabled',
    canCreate: 'yes',
    limit: '1',
    expectedRevision: '0',
    permSearch: 'yes',
    permBrowser: 'yes',
    permSchedules: 'yes',
    model0x0: 'mock/model',
    defaultModel: 'mock/model',
    maxDailyTokens: '200000',
    maxDailyTurns: '100',
    maxDailySearches: '50',
    maxDailyBrowserPages: '100',
    maxBrowserMinutesPerTurn: '5',
    maxActiveSchedules: '5',
    minScheduleIntervalSec: '1800',
  }).toString();
  const settingsRes = await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, personalSettings, {
    ...adminWeb.headers, 'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(settingsRes.status, 303, settingsRes.text);
  const accountPage = await sendHttp(server.port, 'GET', `/console/users/${alice.accountId}`, undefined, { Cookie: adminWeb.cookie });
  assert.equal(accountPage.status, 200);
  assert.match(accountPage.text, /账号 Bot 权限、模型与配额/);
  assert.match(accountPage.text, /Bot 0 \/ 1/);

  const personalCall = (user, method, path, body) => appRequest(server.port, method, path, {
    accessToken: user.accessToken, deviceId: user.deviceId, deviceKey: user.deviceKey,
    registrationId: user.registrationId, body,
  });
  const emptyList = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(emptyList.status, 200, emptyList.text);
  const emptyDirectory = parseBotPersonalAppDirectory(emptyList.json);
  assert.ok(emptyDirectory);
  assert.deepEqual(emptyDirectory.creation, { limit: 1, used: 0, available: true });
  assert.deepEqual(emptyDirectory.bots, []);

  const operationId = platformId('op_');
  const created = await personalCall(alice, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId, type: 'create', displayName: 'Private Research', avatar: 'star:teal',
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.state, 'preparing');
  assert.equal(created.json.displayName, 'Private Research');
  const personalBotId = created.json.botId;

  // A fresh personal Bot has no authorization visible to anyone, and a second account cannot modify it.
  assert.equal((await personalCall(bob, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH)).json.bots.length, 0);
  const bobUpdate = await personalCall(bob, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: platformId('op_'), type: 'update', nodeId, botId: personalBotId, expectedRevision: 1,
    displayName: 'Hijacked', avatar: 'star:teal',
  });
  assert.equal(bobUpdate.status, 404);
  const aliceBotsBefore = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
  });
  assert.equal(aliceBotsBefore.status, 200, aliceBotsBefore.text);
  assert.equal(aliceBotsBefore.json.bots.length, 0);

  // Retrying a create with the same operation ID returns the original Bot, never a second one.
  const replayed = await personalCall(alice, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId, type: 'create', displayName: 'Private Research', avatar: 'star:teal',
  });
  assert.equal(replayed.status, 200, replayed.text);
  assert.equal(replayed.json.botId, personalBotId);
  assert.equal(replayed.json.state, 'preparing');
  const limit = await personalCall(alice, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: platformId('op_'), type: 'create', displayName: 'Second', avatar: 'moon:violet',
  });
  assert.equal(limit.status, 409);
  assert.equal(limit.json.error, 'bot/personal-limit');

  // Node fetches the signed upsert, applies it to Mastra, and ACKs with a sanitized descriptor.
  const sync = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey, body: { schemaVersion: 1, acknowledgements: [] },
  });
  assert.equal(sync.status, 200, sync.text);
  const syncBody = parseBotPersonalNodeSyncResponse(sync.json);
  assert.ok(syncBody);
  assert.equal(syncBody.commands.length, 1);
  const command = syncBody.commands[0];
  assert.equal(command.payload.botId, personalBotId);
  assert.equal(command.payload.ownerAccountId, alice.accountId);
  assert.equal(command.payload.change.type, 'upsert');
  const bundle = (await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH)).json;
  const keyset = trustEffectiveKeyset(bootstrapTrust(bundle, { issuer: bundle.keyset.issuer, verify: verifyEd25519 }).value);
  const key = keyset.keys.find(candidate => candidate.kid === command.keyId);
  assert.ok(key);
  assert.ok(verifyEd25519(b64urlDecode(key.publicKey), botPersonalCommandSigningBytes(command.payload), b64urlDecode(command.signature)));

  const descriptor = {
    botId: personalBotId, displayName: 'Private Research', description: '', avatar: 'star:teal', status: 'enabled',
    definitionRevision: 1, allowedModels: ['mock/model'], capabilityPacks: ['core', 'search'],
  };
  const ack = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey,
    body: { schemaVersion: 1, acknowledgements: [{
      operationId, botId: personalBotId, revision: 1, status: 'applied', descriptor, error: null,
    }] },
  });
  assert.equal(ack.status, 200, ack.text);
  assert.equal(ack.json.commands.length, 0);
  const preparing = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(preparing.json.bots[0].state, 'preparing');

  // The owner grant reaches the node through the normal signed policy; only then does it become usable.
  const drainPolicy = async () => {
    let lastSnap = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const policyPoll = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
        nodeId, nodeKey, poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
      });
      assert.equal(policyPoll.status, 200, policyPoll.text);
      const policyDelivery = policyPoll.json.deliveries[0];
      if (!policyDelivery) break;
      const policySnapshot = verifyBotSigned(policyDelivery.snapshot, {
        purpose: 'bot-policy', issuer: keyset.issuer, audience: { kind: 'bot-node', nodeId }, keyset,
        time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519,
      });
      assert.equal(policySnapshot.ok, true);
      lastSnap = policySnapshot.value.payload;
      const ackFields = {
        operationId: policyDelivery.operationId, status: 'applied', resultRevision: policyDelivery.desiredRevision,
        controlCursor: policyDelivery.cursor, error: null,
      };
      assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
        nodeId, nodeKey, body: { ...ackFields, resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, policyDelivery.desiredRevision, ackFields)) },
      })).status, 200);
      cursor = policyDelivery.cursor;
    }
    return lastSnap;
  };
  let cursor = 0;
  const lastSnap = await drainPolicy();
  assert.ok(lastSnap);
  assert.equal(
    lastSnap.bots.some(bot => bot.botId === personalBotId && bot.status === 'enabled')
      && lastSnap.grants.some(grant => grant.botId === personalBotId && grant.accountId === alice.accountId
        && grant.role === 'user' && grant.status === 'enabled'),
    true,
    'personal Bot definition and owner grant must reach the node policy',
  );

  const ready = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(ready.json.bots[0].state, 'ready');
  const directory = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
  });
  assert.equal(directory.status, 200);
  assert.deepEqual(directory.json.bots.map(item => [item.bot.botId, item.role]), [[personalBotId, 'user']]);
  const checkAccess = (bot, models, packs) => {
    assert.equal(bot.botId, personalBotId);
    assert.deepEqual(bot.allowedModels, models);
    assert.deepEqual(bot.capabilityPacks, packs);
  };
  const directoryBot = async () => {
    const result = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
      accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
    });
    assert.equal(result.status, 200, result.text);
    return result.json.bots[0].bot;
  };
  checkAccess(directory.json.bots[0].bot, ['mock/model'], ['core', 'search']);
  checkAccess(lastSnap.bots[0], ['mock/model'], ['core', 'search']);
  // The directory reflects the new report before ACK. The signed policy must project the same access.
  assert.equal((await reportBrowser(2, true)).status, 200);
  checkAccess(await directoryBot(), ['mock/model'], ['core', 'search', 'browser']);
  checkAccess((await drainPolicy()).bots[0], ['mock/model'], ['core', 'search', 'browser']);
  now += 60_000;
  const connect = await personalCall(alice, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    nodeId, botId: personalBotId, registrationId: alice.registrationId,
  });
  assert.equal(connect.status, 200, connect.text);
  assert.equal(connect.json.lease.payload.expiresAt, connect.json.binding.expiresAt);
  assert.equal((await personalCall(bob, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    nodeId, botId: personalBotId, registrationId: bob.registrationId,
  })).status, 403);

  // Admin can stop a single user Bot; access and the directory entry disappear while the quota is retained.
  const disableRes = await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, new URLSearchParams({
    csrf: adminWeb.csrf, type: 'disable', nodeId, botId: personalBotId, expectedRevision: '1', operationId: platformId('op_'),
  }).toString(), { ...adminWeb.headers, 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(disableRes.status, 303, disableRes.text);
  const disabled = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(disabled.json.bots[0].state, 'disabled');
  const aliceBotsAfter = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
  });
  assert.equal(aliceBotsAfter.status, 200, aliceBotsAfter.text);
  assert.equal(aliceBotsAfter.json.bots.length, 0);
  assert.equal((await personalCall(alice, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    nodeId, botId: personalBotId, registrationId: alice.registrationId,
  })).status, 403);
  const deniedCreate = await personalCall(alice, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: platformId('op_'), type: 'create', displayName: 'After disable', avatar: 'leaf:teal',
  });
  assert.equal(deniedCreate.status, 409);
  assert.equal(deniedCreate.json.error, 'bot/personal-limit');

  // Admin can re-enable the disabled user Bot and once policy is ACKed, access returns.
  await drainPolicy();
  const enableRes = await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, new URLSearchParams({
    csrf: adminWeb.csrf, type: 'enable', nodeId, botId: personalBotId, expectedRevision: '2', operationId: platformId('op_'),
  }).toString(), { ...adminWeb.headers, 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(enableRes.status, 303, enableRes.text);
  await drainPolicy();
  const reenabled = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(reenabled.json.bots[0].state, 'ready');
  checkAccess(await directoryBot(), ['mock/model'], ['core', 'search', 'browser']);
  assert.equal((await personalCall(alice, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    nodeId, botId: personalBotId, registrationId: alice.registrationId,
  })).status, 200);

  // Disabling self-creation leaves existing Bots usable, but blocks new ones once the quota is raised.
  assert.equal((await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, new URLSearchParams({
    csrf: adminWeb.csrf,
    type: 'policy',
    nodeId,
    status: 'enabled',
    canCreate: 'no',
    limit: '2',
    expectedRevision: '1',
    permSearch: 'yes',
    model0x0: 'mock/model',
    defaultModel: 'mock/model',
    maxDailyTokens: '200000',
    maxDailyTurns: '100',
    maxDailySearches: '50',
    maxDailyBrowserPages: '100',
    maxBrowserMinutesPerTurn: '5',
    maxActiveSchedules: '5',
    minScheduleIntervalSec: '1800',
  }).toString(), { ...adminWeb.headers, 'Content-Type': 'application/x-www-form-urlencoded' })).status, 303);
  const closed = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(closed.json.creation, null);
  assert.equal((await personalCall(alice, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: platformId('op_'), type: 'create', displayName: 'No eligibility', avatar: 'wave:blue',
  })).status, 403);
  checkAccess(await directoryBot(), ['mock/model'], ['core', 'search']);
  checkAccess((await drainPolicy()).bots[0], ['mock/model'], ['core', 'search']);
  const narrowed = await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${alice.accountId}`, {
    nodeId, expectedRevision: 2, status: 'enabled', canCreate: false, limit: 2, allowedModels: [], defaultModel: null,
    permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, search: false }, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  }, adminWeb.headers);
  assert.equal(narrowed.status, 200, narrowed.text);
  checkAccess(await directoryBot(), [], ['core']);
  checkAccess((await drainPolicy()).bots[0], [], ['core']);
});

test('Bot DSH grants use owner device PoP and CAS, project only approved hosts, and issue short node-PoP leases', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-bot-dsh-'));
  let server;
  t.after(async () => {
    // Windows keeps the SQLite files locked until the platform closes.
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
  const admin = await loginWebAdmin(port, 'admin', 'AdminPass123!');
  const owner = await createAndActivateAppUser(port, admin, 'owner', 'OwnerPass123!');
  const outsider = await createAndActivateAppUser(port, admin, 'outsider', 'OutsiderPass123!');

  async function makeWorkbench(optIn) {
    const key = generateKeyPairSync('ed25519');
    const publicKey = rawKey(key.publicKey);
    const hostId = `h_${ed25519Fingerprint(publicKey).slice(0, 32)}`;
    const domainId = randomBytes(32).toString('hex');
    const pin = Buffer.alloc(32, 255);
    const botDshEndpoint = 'wss://host.tailnet.ts.net:8443/mobile/bot-v1';
    const registration = { hostId, publicKey, displayName: optIn ? 'Dispatch Host' : 'Legacy Host', description: '',
      osVersion: 'Linux', dshVersion: '1.0.0', bridgeVersion: '1.0.0', fixedOwnerDomainId: domainId,
      endpoint: { socketUrl: 'wss://100.64.0.10:8443/mobile/v3', tlsSpkiSha256B64: pin.toString('base64') } };
    async function hostCall(method, path, body, includeKey = false) {
      const wire = platformCanonicalJson(body);
      const identity = { deviceId: null, publicKey: includeKey ? publicKey : null, hostId, registrationId: null };
      const ch = await sendHttp(port, 'POST', '/api/v1/auth/challenges', { ...identity, path, bodyDigest: sha256(wire) });
      assert.equal(ch.status, 201, ch.text);
      const kid = ed25519Fingerprint(publicKey);
      const unsigned = { schemaVersion: 1, purpose: 'host-proof', issuer: hostId, audience: ch.json.audience,
        kid, payload: { schemaVersion: 1, challenge: ch.json, keyFingerprint: kid } };
      const proof = { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url') };
      return sendHttp(port, method, path, method === 'GET' ? undefined : wire, {
        'X-Platform-Proof': b64Header(proof), 'X-Platform-Identity': b64Header(identity),
        ...(method === 'GET' ? { 'X-Platform-Poll': b64Header(body) } : {}),
      });
    }
    const register = (endpoint, task = {}) => hostCall('POST', '/api/v1/bridge/registrations',
      { ...registration, ...(endpoint ? { botDshEndpoint: endpoint } : {}), ...task }, true);
    const { fixedOwnerDomainId: _domain, endpoint: _endpoint, ...metadata } = registration;
    const registerMetadata = () => hostCall('POST', '/api/v1/bridge/registrations', metadata, true);
    let cursor = 0;
    let revision = 0;
    async function nextHostPolicy() {
      const poll = await hostCall('GET', '/api/v1/bridge/control', { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 });
      assert.equal(poll.status, 200, poll.text);
      const delivery = poll.json.deliveries[0];
      assert.ok(delivery, poll.text);
      const result = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision, controlCursor: delivery.cursor, error: null };
      const ack = await hostCall('POST', '/api/v1/bridge/control-acks', { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) });
      assert.equal(ack.status, 200, ack.text);
      cursor = delivery.cursor;
      revision = delivery.desiredRevision;
      return { policy: delivery.snapshot, poll: poll.json };
    }
    if (optIn) assert.equal((await register(botDshEndpoint.replace(':8443', ':9443'))).status, 400);
    else {
      assert.equal((await register(botDshEndpoint, { botTaskEndpoint: botDshEndpoint.replace('bot-v1', 'bot-v2'),
        botTaskCapabilities: ['task/discover'] })).status, 202);
      const db = new DatabaseSync(options.dbPath, { readOnly: true });
      try {
        assert.equal(db.prepare('PRAGMA user_version').get().user_version, 24);
        assert.equal(db.prepare('SELECT 1 FROM platform_bot_dsh_endpoints WHERE host_id=?').get(hostId), undefined);
      } finally { db.close(); }
    }
    assert.equal((await register(optIn ? botDshEndpoint : undefined)).status, 202);
    const adminControl = (type, expectedRevision, payload) => sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
      operationId: platformId('op_'), type, expectedRevision, payload: { hostId, ...payload },
    }, admin.headers);
    assert.equal((await adminControl('instance.approval.set', 0, { approved: true })).status, 200);
    if (!optIn) assert.equal((await register(botDshEndpoint, { botTaskEndpoint: botDshEndpoint.replace('bot-v1', 'bot-v2'),
      botTaskCapabilities: ['task/discover'] })).status, 202, 'approval alone does not confer a fixed owner');
    assert.equal((await sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
      operationId: platformId('op_'), type: 'fixed-owner.claim', expectedRevision: 1,
      hostId, ownerAccountId: owner.accountId, domainId, consent: wholeDomainConsent,
    }, admin.headers)).status, 202);
    const claim = await nextHostPolicy();
    assert.equal(claim.policy.payload.botHostGrants, undefined);
    assert.equal((await adminControl('instance.member.set', 2, { accountId: owner.accountId, status: 'enabled' })).status, 202);
    const membership = await nextHostPolicy();
    assert.equal(membership.policy.payload.botHostGrants, undefined);
    assert.equal((await adminControl('instance.phone-grant.set', 3, {
      accountId: owner.accountId, registrationId: owner.registrationId, deviceId: owner.deviceId, status: 'enabled',
    })).status, 202);
    const phoneGrant = await nextHostPolicy();
    return { hostId, publicKey, nextHostPolicy, botDshEndpoint, pin, register, registerMetadata,
      setMembership: status => adminControl('instance.member.set', revision, { accountId: owner.accountId, status }),
      originalPhoneGrants: phoneGrant.policy.payload.phoneGrants };
  }
  const host = await makeWorkbench(true);
  await makeWorkbench(false);
  const nodeId = `bn_${randomBytes(16).toString('hex')}`;
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeCall = (method, path, extra) => botNodeRequest(port, method, path, { nodeId, nodeKey, ...extra });
  assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_REGISTER_PATH, { includePublicKey: true, body: {
    schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'DSH Bot Node', transport: 'public-wss',
    endpoint: 'wss://bots.example.com/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '1.0.0',
  } })).status, 202);
  assert.equal((await sendHttp(port, 'POST', '/api/v1/admin/bot-operations', { type: 'bot.node.approval.set',
    operationId: platformId('op_'), nodeId, approved: true, expectedRevision: 0 }, admin.headers)).status, 202);
  const capabilities = { webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false };
  const catalog = (reportRevision, dshDispatch) => nodeCall('POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    body: { schemaVersion: 1, reportRevision, capabilities: { ...capabilities, ...(dshDispatch === undefined ? {} : { dshDispatch }) }, models: [] },
  });
  assert.equal((await catalog(1)).status, 200);
  const setPolicy = (accountId, expectedRevision, dshDispatch, status = 'enabled') => sendHttp(port, 'POST', `/api/v1/admin/bot-accounts/${accountId}`, {
    nodeId, expectedRevision, status, canCreate: true, limit: 1, allowedModels: [], defaultModel: null,
    permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, dshDispatch }, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  }, admin.headers);
  assert.equal((await setPolicy(owner.accountId, 0, true)).status, 200);
  assert.equal((await setPolicy(outsider.accountId, 0, true)).status, 200);
  let nodeCursor = 0;
  async function drainNode() {
    let policy;
    for (;;) {
      const poll = await nodeCall('GET', PLATFORM_BOT_NODE_CONTROL_PATH,
        { poll: { afterCursor: nodeCursor, reconcileOperationIds: [], waitMs: 0 } });
      assert.equal(poll.status, 200, poll.text);
      const delivery = poll.json.deliveries[0];
      if (!delivery) return policy;
      policy = delivery.snapshot.payload;
      const result = { operationId: delivery.operationId, controlCursor: delivery.cursor,
        status: 'applied', resultRevision: delivery.desiredRevision, error: null };
      const ack = await nodeCall('POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
        { body: { ...result, resultDigest: sha256(botNodeControlAckDigestBytes(nodeId, delivery.desiredRevision, result)) } });
      assert.equal(ack.status, 200, ack.text);
      nodeCursor = delivery.cursor;
    }
  }
  const appDirectory = user => appRequest(port, 'GET', PLATFORM_APP_BOT_DSH_HOSTS_PATH, user);
  assert.equal((await appDirectory(owner)).status, 403);
  const oldNode = await drainNode();
  assert.equal(oldNode.accountPolicies.find(x => x.accountId === owner.accountId).permissions.dshDispatch, undefined);
  assert.equal((await catalog(2, true)).status, 200);
  const ungrantedPolicy = await drainNode();
  const ungranted = ungrantedPolicy.accountPolicies.find(x => x.accountId === owner.accountId);
  assert.equal(ungranted.permissions.dshDispatch, true);
  assert.equal(ungranted.dshHosts, undefined);
  assert.equal(ungrantedPolicy.accountPolicies.find(x => x.accountId === outsider.accountId).permissions.dshDispatch, undefined);
  const initial = await appDirectory(owner);
  const hostLabel = { hostId: host.hostId, displayName: 'Dispatch Host', displayAlias: null };
  assert.deepEqual(initial.json, { nodeId, hosts: [{ ...hostLabel, status: 'revoked', grantEpoch: 0, revision: 0 }] });
  assert.deepEqual((await appDirectory(outsider)).json, { nodeId, hosts: [] });
  assert.equal((await appDirectory({ ...owner, registrationId: outsider.registrationId })).status, 403);
  const appGrant = (user, enabled, expectedRevision, overrides = {}) => appRequest(port, 'POST', PLATFORM_APP_BOT_DSH_GRANTS_PATH, {
    ...user, body: { nodeId, hostId: host.hostId, enabled, expectedRevision, registrationId: user.registrationId, ...overrides },
  });
  assert.equal((await appGrant(outsider, true, 0)).status, 403);
  assert.equal((await appGrant(owner, true, 0, { registrationId: outsider.registrationId })).status, 401);
  const lease = (accountId, grantEpoch, extra = {}) => nodeCall('POST', PLATFORM_BOT_NODE_DSH_LEASES_PATH,
    { body: { accountId, hostId: host.hostId, grantEpoch }, ...extra });
  assert.equal((await lease(owner.accountId, 1)).status, 403);
  const granted = await appGrant(owner, true, 0);
  assert.equal(granted.status, 200, granted.text);
  assert.deepEqual(granted.json, { ...hostLabel, status: 'enabled', grantEpoch: 1, revision: 1 });
  function recordedGrantActor() {
    const db = new DatabaseSync(options.dbPath, { readOnly: true });
    try {
      return { ...db.prepare(`SELECT actor_id,updated_at FROM platform_bot_host_grants
        WHERE account_id=? AND node_id=? AND host_id=?`).get(owner.accountId, nodeId, host.hostId) };
    } finally { db.close(); }
  }
  assert.deepEqual(recordedGrantActor(), { actor_id: owner.accountId, updated_at: now });
  assert.equal((await appGrant(owner, true, 0)).status, 409);
  assert.equal((await lease(owner.accountId, 1)).status, 403, 'host must ACK its grant before a lease can be issued');
  const grantPolicy = await host.nextHostPolicy();
  assert.deepEqual(grantPolicy.policy.payload.phoneGrants, host.originalPhoneGrants);
  const grant = grantPolicy.policy.payload.botHostGrants[0];
  assert.equal(grantPolicy.policy.payload.botHostGrants.length, 1);
  assert.equal(grant.accountId, owner.accountId);
  assert.equal(grant.nodePublicKey, rawKey(nodeKey.publicKey));
  assert.equal(grant.grantEpoch, 1);
  assert.deepEqual((await drainNode()).accountPolicies.find(x => x.accountId === owner.accountId).dshHosts, [{
    ...hostLabel, grantEpoch: 1, tailnetEndpoint: host.botDshEndpoint, tlsSpkiSha256B64: host.pin.toString('base64url'),
  }]);

  now += 65_000;
  assert.equal((await appDirectory(owner)).json.hosts[0].status, 'enabled');
  const issued = await lease(owner.accountId, 1);
  assert.equal(issued.status, 200, issued.text);
  assert.deepEqual(issued.json.audience, { kind: 'host', hostId: host.hostId });
  assert.deepEqual(issued.json.payload.authEpoch, grant.authEpoch);
  assert.equal(issued.json.payload.botHostGrantEpoch, 1);
  assert.equal(issued.json.payload.hostPublicKey, host.publicKey);
  assert.equal(issued.json.payload.expiresAt - issued.json.payload.issuedAt, BOT_DSH_LEASE_MAX_MS);
  const trust = (await sendHttp(port, 'GET', PLATFORM_TRUST_KEYS_PATH)).json.keyset.payload;
  const verifyLease = at => verifyPlatformSigned(issued.json, { purpose: 'bot-dsh-lease', issuer: trust.issuer,
    audience: issued.json.audience, keyset: trust, time: { now: at, lastTrustedNow: at, trusted: true }, verify: verifyEd25519 });
  assert.equal(verifyLease(now).ok, true);
  assert.equal(verifyLease(now + 30_000).ok, false);
  assert.equal((await lease(outsider.accountId, 1)).status, 403);
  assert.equal((await lease(owner.accountId, 1, { nodeKey: generateKeyPairSync('ed25519') })).status, 401);

  const formPath = `/admin/users/${owner.accountId}/personal-bots`;
  const console = await sendHttp(port, 'GET', `/console/users/${owner.accountId}`, undefined, { Cookie: admin.cookie });
  assert.match(console.text, /name="permDshDispatch"[^>]* checked/);
  assert.match(console.text, /name="type" value="dsh-revoke"/);
  assert.match(console.text, /name="type" value="dsh-config"/);
  assert.match(console.text, /Bridge 支持配对租约/);
  assert.match(console.text, /策略版本 0 · 主机已确认生效/);
  const adminForm = new URLSearchParams({ type: 'dsh-revoke', nodeId, hostId: host.hostId, expectedRevision: '1', csrf: admin.csrf });
  const formHeaders = { Cookie: admin.cookie, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' };
  const policyUrl = `/api/v1/admin/bot-accounts/${owner.accountId}/dsh-config-policies`;
  const getPolicies = () => sendHttp(port, 'GET', policyUrl, undefined, admin.headers);
  const viewPolicy = async () => (await getPolicies()).json.grants[0].configPolicy;
  const change = { nodeId, hostId: host.hostId, mandatory: true, expectedRevision: 0, expectedGrantRevision: 1 };
  const updatePolicy = (changes = {}, headers = admin.headers) => sendHttp(port, 'POST', policyUrl, { ...change, ...changes }, headers);
  assert.deepEqual(await viewPolicy(), { mandatory: false, revision: 0, acknowledged: true });
  const ownerWeb = await loginWebAdmin(port, 'owner', 'OwnerPass123!');
  assert.equal((await sendHttp(port, 'GET', policyUrl, undefined, ownerWeb.headers)).status, 403);
  assert.equal((await updatePolicy({}, ownerWeb.headers)).status, 403);
  assert.equal((await updatePolicy({}, { ...admin.headers, 'X-CSRF-Token': 'wrong' })).status, 403);
  assert.equal((await updatePolicy({ mandatory: 'yes' })).status, 400);
  assert.equal((await updatePolicy({ accountId: outsider.accountId })).status, 400);
  assert.equal((await updatePolicy({ nodeId: `bn_${'1'.repeat(32)}` })).status, 403);
  assert.equal((await updatePolicy({ hostId: `h_${'1'.repeat(32)}` })).status, 403);
  assert.equal((await sendHttp(port, 'POST', policyUrl.replace(owner.accountId, outsider.accountId), change, admin.headers)).status, 403);
  assert.equal((await updatePolicy({ expectedGrantRevision: 2 })).status, 409);
  assert.deepEqual((await updatePolicy()).json, { mandatory: true, revision: 1 });
  assert.equal((await updatePolicy()).status, 409);
  assert.deepEqual(await viewPolicy(), { mandatory: true, revision: 1, acknowledged: false });
  assert.match((await sendHttp(port, 'GET', `/console/users/${owner.accountId}`, undefined, admin.headers)).text, /策略版本 1 · 已提交，待主机确认/);
  assert.equal((await lease(owner.accountId, 1)).status, 403);
  assert.deepEqual((await host.nextHostPolicy()).policy.payload.botHostGrants[0].configPolicy, { mandatory: true, revision: 1 });
  assert.deepEqual(await viewPolicy(), { mandatory: true, revision: 1, acknowledged: true });
  assert.equal((await lease(owner.accountId, 1)).status, 403);
  const restore = new URLSearchParams({ ...change, type: 'dsh-config', csrf: admin.csrf, expectedRevision: '1', mandatory: 'no' });
  assert.equal((await sendHttp(port, 'POST', formPath, restore.toString(), formHeaders)).status, 303);
  assert.equal((await sendHttp(port, 'POST', formPath, restore.toString(), formHeaders)).status, 409);
  assert.deepEqual(await viewPolicy(), { mandatory: false, revision: 2, acknowledged: false });
  assert.equal((await lease(owner.accountId, 1)).status, 403);
  await host.nextHostPolicy();
  assert.deepEqual(await viewPolicy(), { mandatory: false, revision: 2, acknowledged: true });
  assert.equal((await lease(owner.accountId, 1)).status, 200);
  const logs = (await sendHttp(port, 'GET', '/api/v1/admin/audit', undefined, admin.headers)).json;
  const policyLogs = logs.filter(row => row.event === 'bot.dsh.config-policy.set');
  assert.equal(policyLogs.length, 2);
  assert.ok(policyLogs.every(row => row.actor === admin.accountId && row.subject === host.hostId));
  assert.equal((await sendHttp(port, 'POST', formPath, adminForm.toString(), { ...formHeaders, Origin: 'https://other.example.com' })).status, 403);
  assert.equal((await sendHttp(port, 'POST', formPath, adminForm.toString(), formHeaders)).status, 303);
  assert.deepEqual((await getPolicies()).json.grants, []);
  assert.equal((await updatePolicy({ expectedRevision: 2 })).status, 403);
  assert.deepEqual(recordedGrantActor(), { actor_id: admin.accountId, updated_at: now });
  assert.equal((await lease(owner.accountId, 1)).status, 403, 'revoke denies before either consumer polls');
  const revoked = await host.nextHostPolicy();
  assert.equal(revoked.policy.payload.botHostGrants, undefined);
  assert.ok(revoked.poll.restrictionPendingRevision);
  assert.deepEqual(revoked.policy.payload.phoneGrants, host.originalPhoneGrants);
  assert.equal((await drainNode()).accountPolicies.find(x => x.accountId === owner.accountId).dshHosts, undefined);
  assert.deepEqual((await appDirectory(owner)).json.hosts[0], { ...hostLabel, status: 'revoked', grantEpoch: 2, revision: 2 });
  assert.equal((await appGrant(owner, true, 2)).status, 200);
  await host.nextHostPolicy();
  assert.equal((await updatePolicy({ expectedRevision: 2 })).status, 409, 'stale form from before re-grant');

  now += 1_000;
  assert.equal((await setPolicy(owner.accountId, 1, false)).status, 200);
  assert.deepEqual(recordedGrantActor(), { actor_id: 'local:bot-dsh-authority', updated_at: now });
  assert.equal((await lease(owner.accountId, 3)).status, 403);
  const dispatchOff = (await drainNode()).accountPolicies.find(x => x.accountId === owner.accountId);
  assert.equal(dispatchOff.permissions.dshDispatch, undefined);
  assert.equal(dispatchOff.dshHosts, undefined);
  assert.equal((await setPolicy(owner.accountId, 2, true)).status, 200);
  assert.deepEqual((await appDirectory(owner)).json.hosts[0], { ...hostLabel, status: 'revoked', grantEpoch: 4, revision: 4 });
  assert.equal((await host.nextHostPolicy()).policy.payload.botHostGrants, undefined);
  assert.equal((await appGrant(owner, true, 4)).status, 200);
  await host.nextHostPolicy();
  assert.equal((await catalog(3, false)).status, 200);
  assert.equal((await catalog(4, true)).status, 200);
  assert.equal((await lease(owner.accountId, 5)).status, 403);
  assert.deepEqual((await appDirectory(owner)).json.hosts[0], { ...hostLabel, status: 'revoked', grantEpoch: 6, revision: 6 });
  assert.equal((await host.nextHostPolicy()).policy.payload.botHostGrants, undefined);
  assert.equal((await appGrant(owner, true, 6)).status, 200);
  await host.nextHostPolicy();
  assert.equal((await host.registerMetadata()).status, 202);
  assert.equal((await lease(owner.accountId, 7)).status, 200);
  assert.equal((await host.register()).status, 202);
  assert.equal((await lease(owner.accountId, 7)).status, 403);
  assert.deepEqual((await appDirectory(owner)).json.hosts, []);
  assert.equal((await host.nextHostPolicy()).policy.payload.botHostGrants, undefined);
  assert.equal((await host.register(host.botDshEndpoint)).status, 202);
  assert.deepEqual((await appDirectory(owner)).json.hosts[0], { ...hostLabel, status: 'revoked', grantEpoch: 8, revision: 8 });
  assert.equal((await appGrant(owner, true, 8)).status, 200);
  await host.nextHostPolicy();
  assert.deepEqual((await appGrant(owner, false, 9)).json, { ...hostLabel, status: 'revoked', grantEpoch: 10, revision: 10 });
  assert.deepEqual(recordedGrantActor(), { actor_id: owner.accountId, updated_at: now });
  assert.equal((await lease(owner.accountId, 9)).status, 403);
  await host.nextHostPolicy();
  assert.equal((await appGrant(owner, true, 10)).status, 200);
  await host.nextHostPolicy();
  const taskTarget = { hostId: host.hostId, accountId: owner.accountId, grantEpoch: 11 };
  const directory = () => nodeCall('POST', PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH, { body: taskTarget });
  const taskLease = body => nodeCall('POST', PLATFORM_BOT_NODE_TASK_LEASES_PATH, { body });
  const taskReport = { botTaskEndpoint: host.botDshEndpoint.replace('bot-v1', 'bot-v2'), botTaskCapabilities: ['task/discover', 'task/bind'] };
  const schema = () => {
    const db = new DatabaseSync(options.dbPath, { readOnly: true });
    try { return db.prepare('PRAGMA user_version').get().user_version; } finally { db.close(); }
  };
  assert.equal((await directory()).status, 403, 'no implicit upgrade from a v1 grant');
  assert.equal((await host.register(host.botDshEndpoint, { ...taskReport, botTaskEndpoint: taskReport.botTaskEndpoint.replace('host.', 'other.') })).status, 400);
  assert.equal(schema(), 24);
  assert.equal((await host.register(host.botDshEndpoint, taskReport)).status, 202);
  assert.equal(schema(), 25);
  assert.equal((await lease(owner.accountId, 11)).status, 403);
  const listing = await directory();
  assert.equal(listing.status, 200, listing.text);
  const verifyCtx = { ...taskTarget, issuer: trust.issuer, nodeId, keyset: trust, verify: verifyEd25519,
    time: { now, lastTrustedNow: now, trusted: true }, nodeKeyFingerprint: ed25519Fingerprint(rawKey(nodeKey.publicKey)) };
  const d = verifyBotTaskDirectory(listing.json, verifyCtx);
  assert.equal(d.tailnetEndpoint, taskReport.botTaskEndpoint);
  assert.deepEqual(d.capabilities, taskReport.botTaskCapabilities);
  const discover = { ...taskTarget, tailnetEndpoint: d.tailnetEndpoint, tlsSpkiSha256B64: d.tlsSpkiSha256B64,
    policyRevision: d.policyRevision, scopeDigest: 'e'.repeat(64), purpose: 'discover', requestedCaps: ['task/discover'] };
  const bind = { ...discover, purpose: 'task', taskId: 'task_1', requestedCaps: ['task/bind'] };
  for (const request of [discover, bind]) {
    const response = await taskLease(request);
    assert.equal(response.status, 200, response.text);
    const verified = verifyBotTaskLease(response.json, verifyCtx);
    assert.equal(verified.purpose, request.purpose);
    assert.equal(verified.taskId, request.taskId);
    assert.equal(verified.scopeDigest, request.scopeDigest);
    assert.ok(verified.expiresAt - verified.issuedAt <= BOT_DSH_LEASE_MAX_MS);
    assert.equal(verifyPlatformSigned(response.json, { ...verifyCtx, purpose: 'bot-dsh-lease', audience: response.json.audience }).ok, false);
  }
  assert.equal((await taskLease({ ...discover, taskId: bind.taskId })).status, 400);
  assert.equal((await taskLease({ ...discover, requestedCaps: ['task/bind'] })).status, 400);
  for (const change of [{ requestedCaps: ['task/submit'] }, { accountId: outsider.accountId }, { grantEpoch: 10 },
    { policyRevision: d.policyRevision + 1 }, { tlsSpkiSha256B64: 'A'.repeat(43) }, { tailnetEndpoint: d.tailnetEndpoint.replace('host.', 'other.') }]) {
    assert.equal((await taskLease({ ...bind, ...change })).status, 403);
  }
  assert.equal((await host.register(host.botDshEndpoint)).status, 202);
  assert.equal((await directory()).status, 403);
  assert.equal((await taskLease(bind)).status, 403);
  assert.equal((await lease(owner.accountId, 11)).status, 403, 'downgrading the Bridge cannot restore unrestricted v1');
  const reopened = new PlatformStore(options);
  try {
    assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, 25);
    assert.equal(reopened.db.prepare('SELECT endpoint FROM platform_bot_task_hosts WHERE host_id=?').get(host.hostId).endpoint, null);
    assert.throws(() => platformServices(reopened).control.botDsh.lease(nodeId, verifyCtx.nodeKeyFingerprint, taskTarget, now),
      error => error.code === 'permission/denied');
  } finally { reopened.close(); }
  assert.equal((await host.register(host.botDshEndpoint, taskReport)).status, 202);
  assert.equal((await host.setMembership('disabled')).status, 202);
  assert.equal((await taskLease(bind)).status, 403, 'pending restriction blocks v2 before host ACK');
  assert.equal((await lease(owner.accountId, 11)).status, 403);
  assert.deepEqual((await appDirectory(owner)).json.hosts, []);
  await host.nextHostPolicy();
  assert.equal((await host.setMembership('enabled')).status, 202);
  assert.deepEqual((await appDirectory(owner)).json.hosts, [], 'restored membership needs the host ACK');
  await host.nextHostPolicy();
  assert.deepEqual((await appDirectory(owner)).json.hosts[0], { ...hostLabel, status: 'revoked', grantEpoch: 12, revision: 12 });
  assert.equal((await appGrant(owner, true, 12)).status, 200);
  await host.nextHostPolicy();
  const currentNode = await drainNode();
  const setNodeStatus = (status, expectedRevision) => sendHttp(port, 'POST', '/api/v1/admin/bot-operations', {
    type: 'bot.node.status.set', operationId: platformId('op_'), nodeId, status, expectedRevision,
  }, admin.headers);
  const stopped = await setNodeStatus('disabled', currentNode.policyRevision);
  assert.equal(stopped.status, 202, stopped.text);
  assert.equal((await lease(owner.accountId, 13)).status, 401);
  assert.equal((await setNodeStatus('enabled', stopped.json.operation.desiredRevision)).status, 202);
  assert.equal((await lease(owner.accountId, 13)).status, 403);
  assert.deepEqual((await appDirectory(owner)).json.hosts[0], { ...hostLabel, status: 'revoked', grantEpoch: 14, revision: 14 });
  assert.equal((await host.nextHostPolicy()).policy.payload.botHostGrants, undefined);
  assert.equal((await drainNode()).accountPolicies.find(x => x.accountId === owner.accountId).dshHosts, undefined);
  assert.equal((await setPolicy(owner.accountId, 3, true, 'disabled')).status, 200);
  const disabledOwner = (await drainNode()).accountPolicies.find(x => x.accountId === owner.accountId);
  assert.equal(disabledOwner.status, 'disabled');
  assert.equal(disabledOwner.permissions.dshDispatch, undefined);
  assert.equal(disabledOwner.dshHosts, undefined);
});


test('Bot Tailnet route configuration is opt-in and rejects malformed or ambiguous targets', () => {
  const route = { nodeId: `bn_${'7'.repeat(32)}`, nodeKeyFingerprint: 'a'.repeat(64),
    socketUrl: 'wss://100.64.12.13/bot/v1', tlsSpkiSha256B64: randomBytes(32).toString('base64') };
  assert.equal(parseBotTailnetRoutes().size, 0);
  assert.deepEqual(parseBotTailnetRoutes(JSON.stringify([route])).get(route.nodeId), route);
  for (const value of ['invalid', '{}', '[null]', JSON.stringify([route, route]), JSON.stringify([{ ...route, socketUrl: 'wss://public.example.com/bot/v1' }]),
    JSON.stringify([{ ...route, tlsSpkiSha256B64: null }]), JSON.stringify([{ ...route, nodeKeyFingerprint: '' }])]) {
    assert.throws(() => parseBotTailnetRoutes(value), /CETUS_BOT_TAILNET_ROUTES/);
  }
});

test('shared Bot groups enforce membership, one-time invitations, moderation, and rolling signed policy', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-shared-bots-'));
  const dbPath = join(root, 'authority', 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'platform.sqlite');
  const signingKey = pemKey(generateKeyPairSync('ed25519'));
  const baseNow = Date.now();
  let now = baseNow;
  const options = { dbPath, witnessPath, origin, clock: { wall: () => now, monotonic: () => now - baseNow } };
  const initial = new PlatformStore({ ...options, initialize: true });
  const { auth, bots } = platformServices(initial, undefined, new PlatformSigning(initial, signingKey));
  const adminToken = auth.bootstrap('admin', 'Fixture Admin').token;
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'4'.repeat(32)}`;
  bots.registerNode({ schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'Shared Node',
    transport: 'public-wss', endpoint: 'wss://bots.example.com/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '0.1.0' });
  const legacyAccounts = initial.db.prepare('SELECT * FROM platform_users').all();
  const legacyNodes = initial.db.prepare('SELECT * FROM platform_bot_nodes').all();
  const legacyIssuer = initial.issuer;
  removeBotGroupsSchema(initial.db);
  initial.db.exec('PRAGMA user_version=18');
  initial.close();
  const migrated = new PlatformStore(options);
  assert.equal(migrated.issuer, legacyIssuer);
  assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 24);
  assert.deepEqual(migrated.db.prepare('SELECT * FROM platform_users').all(), legacyAccounts);
  assert.deepEqual(migrated.db.prepare('SELECT * FROM platform_bot_nodes').all(), legacyNodes);
  for (const table of ['platform_bot_groups', 'platform_bot_group_members', 'platform_bot_group_bots', 'platform_bot_group_invites']) {
    assert.equal(migrated.db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, 0);
  }
  migrated.close();

  const tailnetRoute = { nodeId, nodeKeyFingerprint: ed25519Fingerprint(rawKey(nodeKey.publicKey)),
    socketUrl: 'wss://bot.tail123.ts.net:8443/bot/v1', tlsSpkiSha256B64: randomBytes(32).toString('base64') };
  const server = await startPlatform({ ...options, signingKey, port: 0, trustPlannerIntervalMs: 0,
    botTailnetRoutes: JSON.stringify([tailnetRoute]) });
  const db = new DatabaseSync(dbPath);
  t.after(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const csrfPre = await sendHttp(server.port, 'GET', '/api/v1/auth/web-csrf');
  assert.equal((await sendHttp(server.port, 'POST', '/api/v1/auth/activate', { token: adminToken, password: 'AdminPassword123!' }, {
    Origin: origin, Cookie: csrfPre.headers['set-cookie'][0].split(';')[0], 'X-CSRF-Token': csrfPre.json.csrf,
  })).status, 200);
  const admin = await loginWebAdmin(server.port, 'admin', 'AdminPassword123!');
  const alice = await createAndActivateAppUser(server.port, admin, 'alice', 'AliceFixture123!');
  const bob = await createAndActivateAppUser(server.port, admin, 'bob', 'BobFixture123!');
  const carol = await createAndActivateAppUser(server.port, admin, 'carol', 'CarolFixture123!');
  const carolWeb = await loginWebAdmin(server.port, carol.username, 'CarolFixture123!');
  const app = (user, method, path, body) => appRequest(server.port, method, path, { ...user, body });
  const groupPath = PLATFORM_APP_BOT_GROUPS_PATH;
  const mutate = (user, suffix, body) => app(user, 'POST', groupPath + suffix, { ...body, registrationId: user.registrationId });
  const list = async user => {
    const response = await app(user, 'GET', groupPath);
    assert.equal(response.status, 200, response.text);
    const parsed = parseAppBotGroupsResponse(response.json);
    assert.ok(parsed);
    return parsed;
  };
  const connect = (user, groupId) => app(user, 'POST', PLATFORM_BOT_GROUP_CONNECT_PATH, { groupId, registrationId: user.registrationId });
  const node = (method, path, options) => botNodeRequest(server.port, method, path, { nodeId, nodeKey, ...options });
  const adminNode = (type, details) => sendHttp(server.port, 'POST', '/api/v1/admin/bot-operations', {
    type, operationId: platformId('op_'), nodeId, ...details,
  }, admin.headers);
  assert.equal((await adminNode('bot.node.approval.set', { approved: true, expectedRevision: 0 })).status, 202);
  const models = [{ id: 'mock/model', displayName: 'Mock', providerId: 'mock', inputModalities: ['text'], source: 'config' }];
  const capabilities = { webSearch: true, webRead: true, browser: false, schedules: false, googleConnector: false };
  const report = (reportRevision, supported) => node('POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    body: { schemaVersion: 1, reportRevision, capabilities: { ...capabilities, ...(supported ? { multiUserGroups: true } : {}) }, models },
  });
  const policy = (user, expectedRevision, multiUserGroups, status = 'enabled') => sendHttp(server.port, 'POST',
    `/api/v1/admin/bot-accounts/${user.accountId}`, { nodeId, status, canCreate: user === alice, limit: 1,
      permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, multiUserGroups }, allowedModels: ['mock/model'], defaultModel: 'mock/model',
      quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, expectedRevision }, admin.headers);
  assert.equal((await report(1, false)).status, 200);
  assert.equal((await policy(alice, 0, true)).status, 200);
  assert.equal((await policy(bob, 0, true)).status, 200);
  assert.equal((await policy(carol, 0, false)).status, 200);
  const bundle = (await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH)).json;
  const keyset = trustEffectiveKeyset(bootstrapTrust(bundle, { issuer: bundle.keyset.issuer, verify: verifyEd25519 }).value);
  let cursor = 0;
  const poll = (waitMs = 0) => node('GET', PLATFORM_BOT_NODE_CONTROL_PATH, { poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs } });
  const apply = async response => {
    assert.equal(response.status, 200, response.text);
    const delivery = response.json.deliveries[0];
    if (!delivery) return null;
    let snapshot = null;
    if (delivery.snapshot) {
      const signed = verifyBotSigned(delivery.snapshot, { purpose: 'bot-policy', issuer: keyset.issuer,
        audience: { kind: 'bot-node', nodeId }, keyset, time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519 });
      assert.equal(signed.ok, true, JSON.stringify(signed));
      snapshot = signed.value.payload;
    }
    const ackFields = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision,
      controlCursor: delivery.cursor, error: null };
    const ack = await node('POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
      body: { ...ackFields, resultDigest: sha256(botNodeControlAckDigestBytes(nodeId, delivery.desiredRevision, ackFields)) },
    });
    assert.equal(ack.status, 200, ack.text);
    cursor = delivery.cursor;
    return snapshot;
  };
  const drain = async () => {
    let latest;
    for (let counter = 0; counter < 16; counter++) {
      const response = await poll();
      assert.equal(response.status, 200, response.text);
      if (!response.json.deliveries.length) return latest;
      latest = await apply(response) ?? latest;
    }
    assert.fail('Bot outbox failed to drain');
  };
  const unsupported = await drain();
  assert.ok(unsupported.accountPolicies.every(item => !Object.hasOwn(item.permissions, 'multiUserGroups')));
  assert.equal(unsupported.sharedGroups, undefined);
  assert.deepEqual(await list(alice), { schemaVersion: 1, canCreate: false, canJoin: false, groups: [] });
  assert.equal((await report(2, true)).status, 200);
  const botOperation = platformId('op_');
  const createBot = await app(alice, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: botOperation, type: 'create', displayName: 'Owner Bot', avatar: 'star:teal',
  });
  assert.equal(createBot.status, 200, createBot.text);
  const botId = createBot.json.botId;
  assert.equal((await node('POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, { body: { schemaVersion: 1, acknowledgements: [{
    operationId: botOperation, botId, revision: 1, status: 'applied', error: null,
    descriptor: { botId, displayName: 'Owner Bot', description: '', avatar: 'star:teal', status: 'enabled',
      definitionRevision: 1, allowedModels: ['mock/model'], capabilityPacks: ['core'] },
  }] } })).status, 200);
  await drain();
  assert.equal((await list(alice)).canCreate, true);
  assert.deepEqual(await list(bob), { schemaVersion: 1, canCreate: false, canJoin: true, groups: [] });
  assert.equal((await mutate(bob, '', { nodeId, title: 'Out of scope', botIds: [botId] })).status, 403);
  assert.equal((await mutate(alice, '', { nodeId, title: 'Private title', botIds: [BOT_SHARED_GROUP_ANCHOR] })).status, 400);
  const created = await mutate(alice, '', { nodeId, title: 'Private title', botIds: [botId] });
  assert.equal(created.status, 200, created.text);
  const { group: { groupId } } = parseBotSharedGroupResult(created.json);
  assert.equal((await connect(bob, groupId)).status, 403);
  const invite = await mutate(alice, '/invites', { groupId, action: 'create', expectedRevision: 1, maxUses: 2 });
  assert.equal(invite.status, 200, invite.text);
  const { token, revision, invites: [inviteMeta] } = parseBotSharedGroupInvitesResponse(invite.json);
  assert.ok(token);
  assert.deepEqual({ ...db.prepare('SELECT token_hash,status FROM platform_bot_group_invites').get() }, { token_hash: sha256(token), status: 'active' });
  assert.equal((await mutate(alice, '/update', { groupId, expectedRevision: 1, title: 'Stale' })).json.error, 'revision/conflict');
  const noLeak = await mutate(carol, '/join', { token });
  const badToken = await mutate(carol, '/join', { token: 'not a token' });
  assert.deepEqual(noLeak.json, badToken.json);
  assert.equal(noLeak.json.error, 'group/invite-invalid');
  assert.equal((await mutate(bob, '/invites', { groupId, action: 'list' })).status, 403);
  const joined = await mutate(bob, '/join', { token });
  assert.equal(joined.status, 200, joined.text);
  const joinedGroup = parseBotSharedGroupResult(joined.json).group;
  const memberEpoch = joinedGroup.members.find(member => member.accountId === bob.accountId).memberEpoch;
  assert.equal(joinedGroup.revision, revision + 1);
  assert.equal((await mutate(alice, '/leave', { groupId, expectedRevision: joinedGroup.revision })).json.error, 'group/owner-must-dissolve');
  assert.equal((await mutate(bob, '/dissolve', { groupId, expectedRevision: joinedGroup.revision })).status, 403);
  const firstSnapshot = await drain();
  assert.equal(firstSnapshot.sharedGroupsExpiresAt - firstSnapshot.issuedAt, BOT_SHARED_GROUP_POLICY_TTL_MS);
  assert.ok(firstSnapshot.expiresAt > firstSnapshot.sharedGroupsExpiresAt);
  assert.equal(firstSnapshot.sharedGroups[0].members.length, 2);
  assert.equal(firstSnapshot.subjectEpochs.filter(subject => subject.botId === BOT_SHARED_GROUP_ANCHOR).length, 2);
  assert.ok(firstSnapshot.subjectEpochs.filter(subject => subject.botId === BOT_SHARED_GROUP_ANCHOR).every(subject => subject.authEpoch.botGrant === 1));
  assert.ok(firstSnapshot.bots.every(bot => bot.botId !== BOT_SHARED_GROUP_ANCHOR));
  assert.ok(firstSnapshot.grants.every(grant => grant.botId !== BOT_SHARED_GROUP_ANCHOR));
  const session = await connect(bob, groupId);
  assert.equal(session.status, 200, session.text);
  const scoped = parseBotConnectResponse(session.json);
  assert.ok(scoped);
  assert.equal(scoped.binding.botId, BOT_SHARED_GROUP_ANCHOR);
  assert.deepEqual(scoped.binding.groupScope, { groupId, groupEpoch: 1, memberEpoch });
  assert.deepEqual(scoped.lease.payload.groupScope, scoped.binding.groupScope);
  assert.ok(scoped.lease.payload.expiresAt > firstSnapshot.sharedGroupsExpiresAt);
  const personal = await app(alice, 'POST', PLATFORM_BOT_CONNECT_PATH, { nodeId, botId, registrationId: alice.registrationId });
  assert.ok(parseBotConnectResponse(personal.json));
  assert.equal(personal.json.binding.groupScope, undefined);
  assert.equal((await app(bob, 'POST', PLATFORM_BOT_CONNECT_PATH, { nodeId, botId, registrationId: bob.registrationId })).status, 403);
  const routed = { ...alice, headers: { [BOT_TAILNET_HEADER]: BOT_TAILNET_VERSION } };
  const request = { nodeId, botId, registrationId: alice.registrationId };
  assert.equal((await app(routed, 'POST', PLATFORM_BOT_CONNECT_PATH, request)).json.tailnetRoute, undefined);
  db.prepare(`INSERT INTO platform_overlay_nodes(registration_id,marker,hostname,status,tailscale_device_id,expires_at,updated_at)
    VALUES (?, 'fixture', 'fixture', 'enrolled', 'fixture', ?, ?)`).run(alice.registrationId, now + 60_000, now);
  assert.equal((await app(alice, 'POST', PLATFORM_BOT_CONNECT_PATH, request)).json.tailnetRoute, undefined);
  const withRoute = parseBotConnectResponse((await app(routed, 'POST', PLATFORM_BOT_CONNECT_PATH, request)).json);
  assert.deepEqual(withRoute.tailnetRoute, tailnetRoute);
  assert.equal(withRoute.binding.transport, 'public-wss');
  assert.equal(withRoute.binding.socketUrl, personal.json.binding.socketUrl);
  assert.equal(withRoute.binding.bindingId, personal.json.binding.bindingId);
  assert.deepEqual(parseBotConnectResponse((await connect(routed, groupId)).json).tailnetRoute, tailnetRoute);
  assert.equal((await app(routed, 'POST', PLATFORM_BOT_CONNECT_PATH, { ...request, tailnetRoute })).status, 400);
  assert.equal((await app({ ...bob, headers: routed.headers }, 'POST', PLATFORM_BOT_CONNECT_PATH,
    { ...request, registrationId: bob.registrationId })).status, 403);
  const setKeyFingerprint = db.prepare('UPDATE platform_bot_nodes SET key_fingerprint = ? WHERE node_id = ?');
  setKeyFingerprint.run('f'.repeat(64), nodeId);
  const staleRoute = await app(routed, 'POST', PLATFORM_BOT_CONNECT_PATH, request);
  assert.equal(staleRoute.json.error, 'trust/key-conflict');
  assert.equal(staleRoute.json.tailnetRoute, undefined);
  setKeyFingerprint.run(tailnetRoute.nodeKeyFingerprint, nodeId);
  db.prepare("UPDATE platform_overlay_nodes SET status='revoke_pending' WHERE registration_id=?").run(alice.registrationId);
  assert.equal((await app(routed, 'POST', PLATFORM_BOT_CONNECT_PATH, request)).json.tailnetRoute, undefined);
  now += 10_000;
  const renewal = await apply(await poll());
  assert.equal(renewal.issuedAt, now);
  assert.deepEqual(renewal.sharedGroups, firstSnapshot.sharedGroups);
  assert.ok(renewal.policyRevision > firstSnapshot.policyRevision);
  assert.equal((await poll()).json.deliveries.length, 0);
  now += BOT_SHARED_GROUP_POLICY_TTL_MS + 1;
  assert.equal((await connect(bob, groupId)).json.error, 'auth/expired');
  assert.equal((await app(alice, 'POST', PLATFORM_BOT_CONNECT_PATH, { nodeId, botId, registrationId: alice.registrationId })).status, 200);
  await drain();
  const rename = await app(bob, 'POST', PLATFORM_APP_PROFILE_NAME_PATH, { displayName: 'Bob Renamed' });
  assert.equal(rename.status, 400, rename.text);
  const renamed = await appRequest(server.port, 'POST', PLATFORM_APP_PROFILE_NAME_PATH, {
    ...bob, registrationId: null, body: { displayName: 'Bob Renamed' },
  });
  assert.equal(renamed.status, 200, renamed.text);
  const renamedPolicy = await drain();
  assert.equal(renamedPolicy.sharedGroups[0].members.find(member => member.accountId === bob.accountId).displayName, 'Bob Renamed');
  assert.equal(renamedPolicy.sharedGroups[0].membershipRevision, joinedGroup.membershipRevision);
  const profileCall = (who, path, body) => appRequest(server.port, 'POST', path, { ...who, registrationId: null, body });
  const readAvatar = (who, accountId) => profileCall(who, PLATFORM_APP_ACCOUNT_AVATAR_PATH, { accountId });
  const unset = await readAvatar(bob, bob.accountId);
  assert.equal(unset.status, 200, unset.text);
  assert.deepEqual(unset.json, { schemaVersion: 1, accountId: bob.accountId, avatar: null, updatedAt: null });
  assert.equal((await profileCall(bob, PLATFORM_APP_PROFILE_AVATAR_PATH, { avatar: { kind: 'preset', preset: 'nope:blue' } })).status, 400);
  assert.equal((await profileCall(bob, PLATFORM_APP_PROFILE_AVATAR_PATH, {
    avatar: { kind: 'image', dataUri: `data:image/png;base64,${Buffer.from('not really a png image').toString('base64')}` },
  })).status, 400);
  const preset = await profileCall(bob, PLATFORM_APP_PROFILE_AVATAR_PATH, { avatar: { kind: 'preset', preset: 'gemini:violet' } });
  assert.equal(preset.status, 200, preset.text);
  assert.deepEqual(preset.json.avatar, { kind: 'preset', preset: 'gemini:violet' });
  assert.deepEqual((await readAvatar(alice, bob.accountId)).json, preset.json);
  const outsider = await readAvatar(carol, bob.accountId);
  assert.equal(outsider.json.error, 'resource/not-found');
  assert.deepEqual((await readAvatar(alice, `acc_${randomBytes(16).toString('base64url')}`)).json, outsider.json);
  const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]).toString('base64')}`;
  const image = await profileCall(bob, PLATFORM_APP_PROFILE_AVATAR_PATH, { avatar: { kind: 'image', dataUri: jpeg } });
  assert.equal(image.status, 200, image.text);
  assert.deepEqual((await readAvatar(alice, bob.accountId)).json.avatar, { kind: 'image', dataUri: jpeg });
  assert.doesNotMatch(JSON.stringify(db.prepare("SELECT detail FROM platform_audit WHERE event='account.avatar'").all()), /base64/);
  const wait = poll(25_000);
  await delay(50);
  const removed = await mutate(alice, '/members/remove', { groupId, accountId: bob.accountId, expectedRevision: joinedGroup.revision });
  assert.equal(removed.status, 200, removed.text);
  const restriction = await wait;
  assert.ok(restriction.json.restrictionPendingRevision);
  assert.equal((await readAvatar(alice, bob.accountId)).json.error, 'resource/not-found');
  assert.equal((await readAvatar(bob, bob.accountId)).status, 200);
  assert.equal((await connect(bob, groupId)).status, 403);
  const restrictedSnapshot = await apply(restriction);
  assert.equal(restrictedSnapshot.sharedGroups[0].members.length, 1);
  assert.equal((await mutate(bob, '/join', { token })).json.error, 'group/invite-invalid');
  const newInvite = await mutate(alice, '/invites', { groupId, action: 'create', expectedRevision: removed.json.group.revision });
  assert.equal(newInvite.status, 200, newInvite.text);
  const rejoined = await mutate(bob, '/join', { token: newInvite.json.token });
  assert.equal(rejoined.status, 200, rejoined.text);
  const newMemberEpoch = rejoined.json.group.members.find(member => member.accountId === bob.accountId).memberEpoch;
  assert.ok(newMemberEpoch > memberEpoch);
  await drain();
  assert.notEqual((await connect(bob, groupId)).json.binding.bindingId, scoped.binding.bindingId);
  assert.equal((await mutate(bob, '/join', { token: newInvite.json.token })).json.error, 'group/invite-invalid');
  const inviteState = await mutate(alice, '/invites', { groupId, action: 'list' });
  assert.equal(inviteState.json.token, undefined);
  assert.deepEqual(inviteState.json.invites.find(invite => invite.inviteId === inviteMeta.inviteId), { ...inviteMeta, usedCount: 1 });
  assert.deepEqual(inviteState.json.invites.find(invite => invite.inviteId !== inviteMeta.inviteId), {
    ...newInvite.json.invites.find(invite => invite.inviteId !== inviteMeta.inviteId), usedCount: 1, status: 'expired',
  });
  assert.equal((await policy(bob, 1, false)).status, 200);
  assert.equal((await connect(bob, groupId)).status, 403);
  assert.equal(db.prepare('SELECT status FROM platform_bot_group_members WHERE account_id=?').get(bob.accountId).status, 'removed');
  assert.equal((await policy(bob, 2, true)).status, 200);
  assert.deepEqual((await list(bob)).groups, []);
  const enabled = await drain();

  now += 301_000;
  const retainedRenewal = await apply(await poll());
  assert.equal(retainedRenewal.issuedAt, now);
  assert.equal(db.prepare('SELECT count(*) AS count FROM platform_bot_group_policy_renewals').get().count, 1,
    'obsolete renewal history is pruned after the current policy has superseded it');
  assert.equal(db.prepare('SELECT count(*) AS count FROM platform_bot_node_policies WHERE revision=?').get(renewal.policyRevision).count, 0);
  assert.equal((await adminNode('bot.node.status.set', { status: 'disabled', expectedRevision: enabled.policyRevision })).status, 202);
  assert.equal((await connect(alice, groupId)).status, 403);
  const pausedDirectory = await list(alice);
  assert.deepEqual(pausedDirectory.groups.map(group => group.groupId), [groupId]);
  assert.equal(pausedDirectory.canCreate, false);
  assert.equal(pausedDirectory.canJoin, false);
  const pausedTitle = await mutate(alice, '/update', { groupId, expectedRevision: pausedDirectory.groups[0].revision, title: 'Private title while paused' });
  assert.equal(pausedTitle.status, 200, pausedTitle.text);
  const pausedInvite = await mutate(alice, '/invites', { groupId, action: 'create', expectedRevision: pausedTitle.json.group.revision });
  assert.equal(pausedInvite.status, 200, pausedInvite.text);
  assert.equal((await mutate(bob, '/join', { token: pausedInvite.json.token })).json.error, 'group/invite-invalid');
  const paused = await drain();
  assert.equal(paused.nodeStatus, 'disabled');
  assert.equal(paused.sharedGroups, undefined);
  assert.equal((await adminNode('bot.node.status.set', { status: 'enabled', expectedRevision: paused.policyRevision })).status, 202);
  assert.equal((await drain()).sharedGroups[0].groupId, groupId);
  assert.equal((await connect(alice, groupId)).status, 200);

  // A legacy report can arrive while a new-format snapshot is queued. Its cursor still drains,
  // and the old node sees neither the extension nor the permissions until it reports support again.
  now += 10_000;
  assert.equal((await poll()).json.deliveries.length, 1);
  assert.equal((await report(3, false)).status, 200);
  assert.equal((await poll()).json.deliveries[0].snapshot, null);
  const downgraded = await drain();
  assert.equal(downgraded.sharedGroups, undefined);
  assert.ok(downgraded.accountPolicies.every(policy => !Object.hasOwn(policy.permissions, 'multiUserGroups')));
  const downgradedDirectory = await list(alice);
  assert.deepEqual(downgradedDirectory.groups.map(group => group.groupId), [groupId]);
  assert.equal(downgradedDirectory.canCreate, false);
  assert.equal(downgradedDirectory.canJoin, false);
  assert.equal((await connect(alice, groupId)).status, 403);
  assert.equal((await report(4, true)).status, 200);
  assert.equal((await drain()).sharedGroups[0].groupId, groupId);
  assert.equal((await connect(alice, groupId)).status, 200);
  const secondGroup = await mutate(alice, '', { nodeId, title: 'Another private title', botIds: [botId] });
  assert.equal(secondGroup.status, 200, secondGroup.text);
  const anotherGroupId = secondGroup.json.group.groupId;
  const twoGroups = await drain();
  assert.equal(twoGroups.sharedGroups.length, 2);
  assert.equal(twoGroups.subjectEpochs.filter(subject => subject.botId === BOT_SHARED_GROUP_ANCHOR).length, 1,
    'members sharing multiple groups have one synthetic subject per device');

  const issued = await mutate(alice, '/invites', { groupId: anotherGroupId, action: 'create', expectedRevision: 1 });
  assert.equal(issued.status, 200, issued.text);
  const expiring = issued.json.invites[0];
  assert.equal(expiring.expiresAt, now + BOT_SHARED_GROUP_INVITE_TTL_MS);
  const toRevoke = await mutate(alice, '/invites', { groupId: anotherGroupId, action: 'create', expectedRevision: issued.json.revision });
  assert.equal(toRevoke.status, 200, toRevoke.text);
  const revokedId = toRevoke.json.invites.find(invite => invite.inviteId !== expiring.inviteId).inviteId;
  const revoked = await mutate(alice, '/invites', { groupId: anotherGroupId, action: 'revoke', expectedRevision: toRevoke.json.revision, inviteId: revokedId });
  assert.equal(revoked.status, 200, revoked.text);
  assert.equal((await mutate(bob, '/join', { token: toRevoke.json.token })).json.error, 'group/invite-invalid');
  // Bring the expiry boundary into the current login window without changing normal TTL issuance.
  db.prepare('UPDATE platform_bot_group_invites SET expires_at=? WHERE invite_id=?').run(now + 1, expiring.inviteId);
  now++;
  assert.equal((await mutate(bob, '/join', { token: issued.json.token })).json.error, 'group/invite-invalid');
  const invites = await mutate(alice, '/invites', { groupId: anotherGroupId, action: 'list' });
  assert.equal(invites.json.invites.find(invite => invite.inviteId === expiring.inviteId).status, 'expired');
  assert.equal(invites.json.invites.find(invite => invite.inviteId === revokedId).status, 'revoked');

  const phoneTemplate = JSON.parse(db.prepare('SELECT entity FROM platform_control_phones WHERE registration_id=?').get(alice.registrationId).entity);
  const addPhone = db.prepare('INSERT INTO platform_control_phones(registration_id,account_id,device_id,status,entity) VALUES(?,?,?,?,?)');
  const addedPhones = [];
  db.exec('BEGIN');
  for (let index = 0; index < 1_600; index++) {
    const registrationId = platformId('reg_');
    const deviceId = `d_${index.toString(16).padStart(32, '0')}`;
    addedPhones.push(registrationId);
    addPhone.run(registrationId, alice.accountId, deviceId, 'enabled', platformCanonicalJson({ ...phoneTemplate, registrationId, deviceId }));
  }
  db.exec('COMMIT');
  const blockedCreate = await mutate(alice, '', { nodeId, title: 'Exceeds policy budget', botIds: [botId] });
  assert.equal(blockedCreate.status, 503, blockedCreate.text);
  assert.equal((await list(alice)).groups.length, 2);
  const restrictionCommit = await policy(bob, 3, false, 'disabled');
  assert.equal(restrictionCommit.status, 200, restrictionCommit.text);
  const fallback = await drain();
  assert.equal(fallback.sharedGroups, undefined);
  assert.equal(fallback.sharedGroupsExpiresAt, undefined);
  assert.ok(fallback.subjectEpochs.every(subject => subject.botId !== BOT_SHARED_GROUP_ANCHOR));
  assert.equal((await connect(alice, groupId)).json.error, 'auth/expired');
  const deletePhone = db.prepare('DELETE FROM platform_control_phones WHERE registration_id=?');
  db.exec('BEGIN');
  for (const registrationId of addedPhones) deletePhone.run(registrationId);
  db.exec('COMMIT');
  now += 10_000;
  assert.equal((await drain()).sharedGroups.length, 2);
  assert.equal((await connect(alice, groupId)).status, 200);

  const botDisable = await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, new URLSearchParams({
    csrf: admin.csrf, type: 'disable', nodeId, botId, expectedRevision: '1', operationId: platformId('op_'),
  }).toString(), { ...admin.headers, 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(botDisable.status, 303, botDisable.text);
  assert.deepEqual((await list(alice)).groups[0].botIds, []);
  assert.equal(db.prepare('SELECT status FROM platform_bot_group_bots WHERE bot_id=?').get(botId).status, 'removed');
  assert.deepEqual((await drain()).sharedGroups[0].botIds, []);
  assert.equal((await connect(alice, groupId)).status, 200);
  const adminPage = await sendHttp(server.port, 'GET', '/console/bots', undefined, { Cookie: admin.cookie });
  assert.match(adminPage.text, new RegExp(groupId));
  assert.doesNotMatch(adminPage.text, /Private title|bgi_/);
  const dissolvePath = '/api/v1/admin/bot-groups/dissolve';
  const retirement = { groupId, expectedRevision: (await list(alice)).groups.find(group => group.groupId === groupId).revision };
  assert.equal((await sendHttp(server.port, 'POST', dissolvePath, retirement, { ...admin.headers, Origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await sendHttp(server.port, 'POST', dissolvePath, retirement, { Origin: origin, Cookie: admin.cookie })).status, 403);
  assert.equal((await sendHttp(server.port, 'POST', dissolvePath, retirement, carolWeb.headers)).status, 403);
  assert.equal((await sendHttp(server.port, 'POST', dissolvePath, retirement, admin.headers)).status, 200);
  assert.deepEqual((await drain()).sharedGroups.map(group => group.groupId), [anotherGroupId]);
  assert.equal((await connect(alice, groupId)).status, 403);
  assert.equal(db.prepare('SELECT status FROM platform_bot_groups WHERE group_id=?').get(groupId).status, 'dissolved');
  assert.equal((await policy(alice, 1, false)).status, 200);
  assert.equal((await connect(alice, anotherGroupId)).status, 403);
  assert.deepEqual((await drain()).sharedGroups, []);
  assert.equal(db.prepare('SELECT status FROM platform_bot_groups WHERE group_id=?').get(anotherGroupId).status, 'dissolved');
  assert.equal(db.prepare('SELECT count(*) AS count FROM platform_audit WHERE detail LIKE ? OR subject LIKE ?').get(`%${token}%`, `%${token}%`).count, 0);
});

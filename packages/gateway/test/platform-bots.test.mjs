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
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  PLATFORM_APP_BOTS_PATH,
  PLATFORM_APP_CONNECTIONS_PATH,
  PLATFORM_BOT_NODE_CONNECTIONS_PATH,
  PLATFORM_GITHUB_CONNECT_CALLBACK_PATH,
  parseAppConnectionResponse,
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
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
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
  bootstrapTrust,
  trustDomainOf,
  trustEffectiveKeyset,
  PLATFORM_TRUST_KEYS_PATH,
} from '@dsh-mobile/protocol';
import { GitHubConnectorError } from '../src/github-connector.ts';
import { platformId, sha256 } from '../src/platform-common.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { wholeDomainConsent } from '../src/platform-fixed-domain.ts';
import { startPlatform } from '../src/platform-server.ts';
import { PlatformSigning, ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { removeBotSchema } from './push-schema-fixture.mjs';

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
  return sendHttp(port, method, path, method === 'GET' ? undefined : payloadStr, {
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

test('Schema v11->v15 migration preserves accounts, drops single-key keysets and serves one root-signed bundle with dsh and bot leaves', async t => {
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
    assert.equal(checkDb.prepare('PRAGMA user_version').get().user_version, 15);
    assert.equal(checkDb.prepare('SELECT count(*) AS n FROM platform_users').get().n, 1);
    assert.equal(checkDb.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('platform_trust','platform_keysets','platform_bot_trust','platform_bot_keysets')").get().n, 0);
    assert.equal(checkDb.prepare("SELECT count(*) AS n FROM platform_signed_delivery WHERE object_id='legacy'").get().n, 0);
  } finally {
    checkDb.close();
  }
});

test('Bot control plane, Console Relationships UI, orthogonal DSH/Bot isolation, and desensitized FCM+Webhook push', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-bot-control-e2e-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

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
  const server = await startPlatform({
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
  t.after(() => server.close());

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
      description: 'DSH', osVersion: 'Linux', dshVersion: '0.3.0', bridgeVersion: '0.2.0',
      fixedOwnerDomainId: dshDomainId,
      endpoint: { socketUrl: 'wss://100.64.0.10:8443/mobile/v3', tlsSpkiSha256B64: Buffer.alloc(32, 7).toString('base64') },
    }, true);
    assert.equal(regHost.status, 202);
    assert.equal((await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
      operationId: platformId('op_'), type: 'instance.approval.set', expectedRevision: 0,
      payload: { hostId: dshHostId, approved: true },
    }, adminWeb.headers)).status, 200);
    assert.equal((await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
      operationId: platformId('op_'), type: 'fixed-owner.claim', expectedRevision: 1,
      hostId: dshHostId, ownerAccountId: bob.accountId, domainId: dshDomainId, consent: wholeDomainConsent,
    }, adminWeb.headers)).status, 202);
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
  const unapprovedReport = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      reportRevision: 1,
      bots: [{
        botId: 'researcher',
        displayName: 'Research Bot',
        description: 'Helps search public web docs',
        avatar: null,
        status: 'enabled',
        definitionRevision: 1,
        allowedModels: ['openai/gpt-4o-mini'],
        capabilityPacks: ['core', 'search'],
      }],
    },
  });
  assert.equal(unapprovedReport.status, 401);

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

  // 3. Node catalog report strictly rejects sensitive fields (systemPrompt / apiKey)
  const leakyReport = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      reportRevision: 1,
      bots: [{
        botId: 'researcher',
        displayName: 'Research Bot',
        description: 'Helps search',
        avatar: null,
        status: 'enabled',
        definitionRevision: 1,
        allowedModels: ['openai/gpt-4o-mini'],
        capabilityPacks: ['core', 'search'],
        systemPrompt: 'TOP_SECRET_PROMPT_NEVER_UPLOAD',
      }],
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
      bots: [{
        botId: 'researcher',
        displayName: 'Research Bot',
        description: 'Helps search public web docs',
        avatar: null,
        status: 'enabled',
        definitionRevision: 1,
        allowedModels: ['openai/gpt-4o-mini'],
        capabilityPacks: ['core', 'search'],
      }],
    },
  });
  assert.equal(cleanReport.status, 200);
  assert.equal(cleanReport.json.acceptedCount, 1);

  // 4. Admin grants Alice her FIRST BotGrant via Console form -> redirects to bot-saved-first with min App version notice
  const grantForm = new URLSearchParams({
    csrf: adminWeb.csrf,
    workspaceAccount: alice.accountId,
    type: 'bot.grant.set',
    nodeId,
    botId: 'researcher',
    accountId: alice.accountId,
    status: 'enabled',
    role: 'user',
    operationId: platformId('op_'),
  }).toString();
  const grantRes = await sendHttp(server.port, 'POST', '/admin/relationships', grantForm, {
    Origin: origin,
    Cookie: adminWeb.cookie,
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(grantRes.status, 303);
  assert.equal(grantRes.headers.location, `/console/relationships/${alice.accountId}/bot-saved-first#${nodeId}_researcher`);

  const firstGrantPage = await sendHttp(server.port, 'GET', `/console/relationships/${alice.accountId}/bot-saved-first`, undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(firstGrantPage.status, 200);
  assert.ok(firstGrantPage.text.includes(BOT_MIN_APP_VERSION), 'First BotGrant notice must display minimum App version');

  const botsCatalogPage = await sendHttp(server.port, 'GET', '/console/bots', undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(botsCatalogPage.status, 200);
  assert.match(botsCatalogPage.text, /Bot 与节点/);
  assert.match(botsCatalogPage.text, /Home Bot Node/);
  assert.match(botsCatalogPage.text, /Research Bot/);
  assert.match(botsCatalogPage.text, /个人 Bot 自建配额总览/);
  assert.match(botsCatalogPage.headers['content-security-policy'], /script-src 'sha256-/);
  assert.ok(botsCatalogPage.text.includes(`href="/console/bots/${nodeId}/researcher"`));

  // Verify Bot multi-account authorization drawer opens directly on /console/bots/<nodeId>/<botId>
  const botDrawerPage = await sendHttp(server.port, 'GET', `/console/bots/${nodeId}/researcher`, undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(botDrawerPage.status, 200);
  assert.match(botDrawerPage.text, /<dialog class="drawer"/);
  assert.match(botDrawerPage.text, /管理官方 Bot 授权/);
  assert.match(botDrawerPage.text, /@alice/);

  // 5. Node long-polls & ACKs all queued control deliveries until caught up
  const botKeysetRes = await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH);
  assert.equal(botKeysetRes.status, 200);
  const botKeyset = trustEffectiveKeyset(bootstrapTrust(botKeysetRes.json, { issuer: botKeysetRes.json.keyset.issuer, verify: verifyEd25519 }).value);

  let cursor = 0;
  let appliedSnapshot = null;
  for (let i = 0; i < 6; i++) {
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
  assert.ok(appliedSnapshot && appliedSnapshot.grants.some(g => g.accountId === alice.accountId && g.status === 'enabled'));

  // 6. Orthogonal DSH / Bot isolation
  // Alice (pure Bot user) sees her Bot and connects cleanly via /api/v1/bot-connect
  const aliceBotsRes = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
  });
  assert.equal(aliceBotsRes.status, 200);
  const parsedAliceBots = parseAppBotsResponse(aliceBotsRes.json);
  assert.ok(parsedAliceBots);
  assert.equal(parsedAliceBots.bots.length, 1);
  assert.equal(parsedAliceBots.bots[0].bot.botId, 'researcher');
  assert.equal(parsedAliceBots.bots[0].presence, 'online');

  const aliceConnectRes = await appRequest(server.port, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    accessToken: alice.accessToken,
    deviceId: alice.deviceId,
    deviceKey: alice.deviceKey,
    registrationId: alice.registrationId,
    body: { nodeId, botId: 'researcher', registrationId: alice.registrationId },
  });
  assert.equal(aliceConnectRes.status, 200);
  const parsedConnect = parseBotConnectResponse(aliceConnectRes.json);
  assert.ok(parsedConnect);
  assert.equal(parsedConnect.binding.botId, 'researcher');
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

  // Bob (no BotGrant) gets empty /api/v1/app/bots and 403 on /api/v1/bot-connect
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
    body: { nodeId, botId: 'researcher', registrationId: bob.registrationId },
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
      botId: 'researcher',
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
    body: { schemaVersion: 1, registrationId: alice.registrationId, nodeId, botId: 'researcher' },
  });
  assert.equal(statusRes.status, 200);
  const parsedStatus = parseBotPushStatusResponse(statusRes.json);
  assert.equal(parsedStatus.channelState, 'active');
  assert.equal(parsedStatus.channelActive, true);
  assert.equal(parsedStatus.nodeAvailable, true);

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
  const threadId = `main:researcher:${alice.accountId}`;
  const eventId = makeBotPushEventId(nodeId, 'researcher', 'bot/confirm-request', threadId, confirmId, sha256Hex);
  const pubEvtRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      action: 'publish',
      requestId: `req_${b64urlEncode(randomBytes(16))}`,
      eventId,
      botId: 'researcher',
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
  assert.equal(whBody.bot.botId, 'researcher');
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
  assert.equal(resolved.botId, 'researcher');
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

  // 8. Revoking Alice's BotGrant activates revocation fence (subsequent push delivers 0 notifications)
  const revokeRes = await sendHttp(server.port, 'POST', '/api/v1/admin/bot-operations', {
    type: 'bot.grant.set',
    operationId: platformId('op_'),
    nodeId,
    botId: 'researcher',
    accountId: alice.accountId,
    status: 'revoked',
  }, adminWeb.headers);
  assert.equal(revokeRes.status, 202);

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

  const postRevokeEvt = makeBotPushEventId(nodeId, 'researcher', 'bot/turn-ended', threadId, 'turn_after_revoke', sha256Hex);
  const postRevokePub = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId,
    nodeKey,
    body: {
      schemaVersion: 1,
      action: 'publish',
      requestId: `req_${b64urlEncode(randomBytes(16))}`,
      eventId: postRevokeEvt,
      botId: 'researcher',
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
  assert.equal(sentFcm.length, 1, 'Revoked account must receive zero further FCM deliveries');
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

test('GitHub connection callback, shared Bot grants, encrypted credentials and revocation through signed Gateway routes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-connector-http-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dbPath = join(root, 'authority', 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'platform.sqlite');
  const signingKey = pemKey(generateKeyPairSync('ed25519'));
  const setupStore = new PlatformStore({ dbPath, witnessPath, origin, initialize: true });
  const { platformServices } = await import('../src/platform-server.ts');
  const { token: adminToken } = platformServices(setupStore).auth.bootstrap('admin', 'Admin');
  setupStore.close();

  const challenges = new Map();
  let selectedChallenge;
  let now = Date.now();
  const baseTime = now;
  let refreshCalls = 0;
  let bobTokenRevoked = false;
  const userLookups = [];
  let releaseExchange;
  let enteredExchange;
  const exchangeStarted = new Promise(resolve => { enteredExchange = resolve; });
  let exchangePaused;
  const reads = [];
  let blockRead;
  let releaseRead;
  let readEntered;
  const signalReadEntered = new Promise(resolve => { readEntered = resolve; });
  const githubRepositories = {
    alice: [{ installationId: '1', id: '11', fullName: 'alice/project', private: true },
      { installationId: '1', id: '12', fullName: 'alice/notes', private: true }],
    bob: [{ installationId: '2', id: '21', fullName: 'bob/project', private: true }],
  };
  const provider = {
    authorizeUrl({ state, codeChallenge }) {
      challenges.set(state, codeChallenge);
      return new URL(`https://github.com/login/oauth/authorize?state=${state}`);
    },
    async exchangeCode({ code, codeVerifier }) {
      assert.equal(createHash('sha256').update(codeVerifier).digest('base64url'), selectedChallenge);
      if (exchangePaused) { enteredExchange(); await exchangePaused; }
      return { accessToken: `ghu_fixture_${code}`, refreshToken: `ghr_fixture_${code}`,
        expiresAt: now + 90_000, refreshExpiresAt: now + 86_400_000 };
    },
    async refreshToken(token) {
      assert.equal(token, 'ghr_fixture_bob');
      ++refreshCalls;
      return { accessToken: 'ghu_rotated_bob', refreshToken: 'ghr_rotated_bob', expiresAt: now + 3_600_000, refreshExpiresAt: now + 86_400_000 };
    },
    async getUser(token) {
      userLookups.push(token);
      const login = token.split('_').at(-1);
      return { id: login === 'alice' ? '10' : '20', login };
    },
    async listRepositories(token) {
      if (bobTokenRevoked && token === 'ghu_rotated_bob') throw new GitHubConnectorError('unauthorized');
      return githubRepositories[token.split('_').at(-1)];
    },
    async listRepositoryItems(token, repo, query) {
      assert.ok(githubRepositories[token.split('_').at(-1)].includes(repo));
      reads.push([repo.fullName, query]);
      if (blockRead) { readEntered(); await blockRead; }
      return [{ title: repo.fullName, url: `https://github.com/${repo.fullName}/issues/1`, excerpt: 'test issue' }];
    },
  };
  const server = await startPlatform({ dbPath, witnessPath, origin, signingKey, port: 0,
    clock: { wall: () => now, monotonic: () => now - baseTime },
    githubConnection: { provider, encryptionKey: randomBytes(32), appSlug: 'cetus-fixture' } });
  t.after(() => server.close());
  const { port } = server;
  const csrfPre = await sendHttp(port, 'GET', '/api/v1/auth/web-csrf');
  const password = 'AdminPassword123!';
  const activated = await sendHttp(port, 'POST', '/api/v1/auth/activate', { token: adminToken, password }, {
    Origin: origin, Cookie: csrfPre.headers['set-cookie'][0].split(';')[0], 'X-CSRF-Token': csrfPre.json.csrf,
  });
  assert.equal(activated.status, 200, activated.text);
  const admin = await loginWebAdmin(port, 'admin', password);
  const alice = await createAndActivateAppUser(port, admin, 'alice', 'AlicePass123!');
  const bob = await createAndActivateAppUser(port, admin, 'bob', 'BobPass123!');
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'3'.repeat(32)}`;
  const nodeCall = (method, path, options) => botNodeRequest(port, method, path, { nodeId, nodeKey, ...options });
  assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_REGISTER_PATH, {
    includePublicKey: true, body: { schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'Shared Node',
      transport: 'public-wss', endpoint: 'wss://bots.example.com/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '0.1.0' },
  })).status, 202);
  const relationship = data => sendHttp(port, 'POST', '/admin/relationships', new URLSearchParams({
    csrf: admin.csrf, workspaceAccount: alice.accountId, nodeId, operationId: platformId('op_'), ...data,
  }).toString(), { Origin: origin, Cookie: admin.cookie, 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal((await relationship({ type: 'bot.node.approval.set', approval: 'yes', expectedRevision: '0' })).status, 303);
  const botIds = ['researcher', 'reviewer'];
  assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    body: { schemaVersion: 1, reportRevision: 1, bots: botIds.map(botId => ({ botId, displayName: botId, description: '',
      avatar: null, status: 'enabled', definitionRevision: 1, allowedModels: ['mock/model'], capabilityPacks: ['core', 'search'] })) },
  })).status, 200);
  for (const [accountId, botId] of [[alice.accountId, 'researcher'], [alice.accountId, 'reviewer'], [bob.accountId, 'researcher']]) {
    assert.equal((await relationship({ type: 'bot.grant.set', workspaceAccount: accountId, accountId, botId, status: 'enabled', role: 'user' })).status, 303);
  }
  let cursor = 0;
  for (let index = 0; index < 12; index++) {
    const response = await nodeCall('GET', PLATFORM_BOT_NODE_CONTROL_PATH, { poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 } });
    assert.equal(response.status, 200, response.text);
    const delivery = response.json.deliveries[0];
    if (!delivery) break;
    const ack = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision, controlCursor: delivery.cursor, error: null };
    assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, { body: { ...ack,
      resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, delivery.desiredRevision, ack)) } })).status, 200);
    cursor = delivery.cursor;
  }

  // Regression: after trust is rebuilt (the signature cache is cleared, as the schema 15
  // migration does), the node's applied policy is unverifiable. A drained poll must issue a
  // fresh revision signed by a current bot leaf instead of waiting for the old one to expire.
  {
    const trustBundle = await sendHttp(port, 'GET', '/api/v1/trust/keys');
    const botKids = trustBundle.json.keyset.payload.keys.filter(key => key.domain === 'bot').map(key => key.kid);
    const db = new DatabaseSync(dbPath);
    const appliedBefore = db.prepare('SELECT applied_revision FROM platform_bot_nodes WHERE node_id=?').get(nodeId).applied_revision;
    db.exec('DELETE FROM platform_bot_signed_delivery');
    db.close();
    const response = await nodeCall('GET', PLATFORM_BOT_NODE_CONTROL_PATH, { poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 } });
    assert.equal(response.status, 200, response.text);
    const delivery = response.json.deliveries[0];
    assert.ok(delivery?.snapshot, 'a drained node with an uncached applied policy gets a fresh policy');
    assert.ok(delivery.desiredRevision > appliedBefore);
    assert.ok(botKids.includes(delivery.snapshot.kid));
    const ack = { operationId: delivery.operationId, status: 'applied', resultRevision: delivery.desiredRevision, controlCursor: delivery.cursor, error: null };
    assert.equal((await nodeCall('POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, { body: { ...ack,
      resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, delivery.desiredRevision, ack)) } })).status, 200);
    cursor = delivery.cursor;
    const idle = await nodeCall('GET', PLATFORM_BOT_NODE_CONTROL_PATH, { poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 } });
    assert.equal(idle.json.deliveries.length, 0, 'once the reissued policy is cached the node stays idle');
  }

  const appCall = (user, path, body) => appRequest(port, 'POST', path, { ...user, body });
  const call = (user, body) => appCall(user, PLATFORM_APP_CONNECTIONS_PATH, body);
  const ok = async promise => {
    const result = await promise;
    assert.equal(result.status, 200, result.text);
    assert.ok(parseAppConnectionResponse(result.json));
    assert.doesNotMatch(result.text, /ghu_fixture|ghr_fixture|code_verifier/);
    return result.json;
  };
  const start = user => ok(call(user, { action: 'start', connectorId: 'github' }));
  const status = (user, attempt) => call(user, { action: 'status', attemptId: attempt.attemptId });
  const callback = (attempt, code) => {
    const state = new URL(attempt.authorizationUrl).searchParams.get('state');
    selectedChallenge = challenges.get(state);
    return sendHttp(port, 'GET', `${PLATFORM_GITHUB_CONNECT_CALLBACK_PATH}?${new URLSearchParams({ state, code })}`);
  };
  assert.deepEqual((await ok(call(alice, { action: 'list' }))).enabledConnectors, ['github']);
  const installation = { action: 'installation', connectorId: 'github' };
  assert.deepEqual(await ok(call(alice, installation)), {
    action: 'installation', installationUrl: 'https://github.com/apps/cetus-fixture/installations/new',
  });
  assert.equal((await call({ ...bob, registrationId: alice.registrationId }, installation)).status, 403);
  assert.equal((await call(alice, { ...installation, installationUrl: 'https://other.example' })).status, 400);
  assert.deepEqual((await ok(call(bob, { action: 'list' }))).bots.map(bot => bot.botId), ['researcher']);
  assert.equal((await call(bob, { action: 'list', accountId: alice.accountId })).status, 400);
  assert.equal((await call({ ...bob, registrationId: alice.registrationId }, { action: 'list' })).status, 403);
  const aliceAttempt = await start(alice);
  assert.equal((await ok(status(alice, aliceAttempt))).state, 'pending');
  assert.equal((await status(bob, aliceAttempt)).status, 404);
  const browser = await callback(aliceAttempt, 'alice');
  assert.equal(browser.status, 200, browser.text);
  assert.equal(browser.headers['referrer-policy'], 'no-referrer');
  assert.equal(browser.headers['cache-control'], 'no-store');
  assert.doesNotMatch(browser.text, /alice|state=/);
  assert.equal((await callback(aliceAttempt, 'bob')).status, 400);
  const aliceId = (await ok(status(alice, aliceAttempt))).connectionId;
  assert.deepEqual((await ok(call(bob, { action: 'list' }))).connections, []);
  assert.equal((await call(bob, { action: 'resources', connectionId: aliceId })).status, 404);
  const bobAttempt = await start(bob);
  assert.equal((await callback(bobAttempt, 'bob')).status, 200);
  const bobId = (await ok(status(bob, bobAttempt))).connectionId;
  assert.notEqual(aliceId, bobId);

  const grant = (user, connectionId, revision, botId, resourceIds) => call(user, { action: 'grant', connectionId, revision, nodeId, botId, resourceIds });
  const resources = (user, connectionId) => ok(call(user, { action: 'resources', connectionId }));
  const aliceRepos = await resources(alice, aliceId);
  assert.deepEqual(aliceRepos.resources.map(item => item.id), ['1:11', '1:12']);
  assert.equal((await grant(alice, aliceId, 1, 'researcher', ['2:21'])).status, 403);
  assert.equal((await grant(bob, bobId, 1, 'reviewer', ['2:21'])).status, 403);
  assert.deepEqual((await ok(grant(alice, aliceId, 1, 'researcher', ['1:11']))).connection.grants[0].resourceIds, ['1:11']);
  assert.equal((await grant(alice, aliceId, 1, 'researcher', ['1:12'])).status, 409);
  assert.equal((await ok(grant(alice, aliceId, 2, 'reviewer', ['1:12']))).connection.revision, 3);
  assert.equal((await ok(grant(bob, bobId, 1, 'researcher', ['2:21']))).connection.revision, 2);

  const lease = async (user, botId) => {
    const result = await appCall(user, PLATFORM_BOT_CONNECT_PATH, { nodeId, botId, registrationId: user.registrationId });
    assert.equal(result.status, 200, result.text);
    return result.json.lease;
  };
  const [aliceLease, reviewerLease, bobLease] = await Promise.all([lease(alice, 'researcher'), lease(alice, 'reviewer'), lease(bob, 'researcher')]);
  const search = lease => nodeCall('POST', PLATFORM_BOT_NODE_CONNECTIONS_PATH, { body: { lease, query: 'test' } });
  assert.equal((await search({ ...aliceLease, signature: bobLease.signature })).status, 401);
  for (const [lease, fullName] of [[aliceLease, 'alice/project'], [reviewerLease, 'alice/notes'], [bobLease, 'bob/project']]) {
    const result = await search(lease);
    assert.equal(result.status, 200, result.text);
    assert.deepEqual(result.json.items.map(item => item.title), [fullName]);
  }
  assert.deepEqual(reads, [['alice/project', 'test'], ['alice/notes', 'test'], ['bob/project', 'test']]);

  blockRead = new Promise(resolve => { releaseRead = resolve; });
  const inFlight = search(aliceLease);
  await signalReadEntered;
  try {
    assert.equal((await ok(grant(alice, aliceId, 3, 'researcher', []))).connection.grants.length, 1);
  } finally { releaseRead(); blockRead = undefined; }
  const dropped = await inFlight;
  assert.equal(dropped.status, 409);
  assert.deepEqual(dropped.json, { error: 'revision/conflict' });
  assert.deepEqual((await search(aliceLease)).json, { items: [] });
  assert.equal((await search(reviewerLease)).json.items[0].title, 'alice/notes');
  assert.equal((await search(bobLease)).json.items[0].title, 'bob/project');
  await ok(call(alice, { action: 'disconnect', connectionId: aliceId, revision: 4 }));
  assert.deepEqual((await search(reviewerLease)).json, { items: [] });
  assert.equal((await search(bobLease)).json.items[0].title, 'bob/project');

  const canceled = await start(alice);
  exchangePaused = new Promise(resolve => { releaseExchange = resolve; });
  const lateCallback = callback(canceled, 'alice');
  await exchangeStarted;
  try {
    const logout = await appCall({ ...alice, registrationId: null }, '/api/v1/auth/logout', { clientType: 'app' });
    assert.equal(logout.status, 200, logout.text);
  } finally { releaseExchange(); exchangePaused = undefined; }
  assert.equal((await lateCallback).status, 400);
  assert.deepEqual(userLookups, ['ghu_fixture_alice', 'ghu_fixture_bob']);
  assert.equal((await callback(canceled, 'alice')).status, 400);
  assert.equal((await search(aliceLease)).status, 401);
  now += 75_000;
  assert.deepEqual((await resources(bob, bobId)).resources.map(item => item.id), ['2:21']);
  assert.deepEqual((await resources(bob, bobId)).resources.map(item => item.id), ['2:21']);
  assert.equal(refreshCalls, 1, 'the rotated access token must be persisted with the refresh token');

  const bobConnection = async () => (await ok(call(bob, { action: 'list' }))).connections[0];
  const beforeReauthorization = await bobConnection();
  bobTokenRevoked = true;
  assert.equal((await call(bob, { action: 'resources', connectionId: bobId })).status, 503);
  const reauthorizationRequired = await bobConnection();
  assert.equal(reauthorizationRequired.state, 'reauthorize');
  assert.equal(reauthorizationRequired.revision, beforeReauthorization.revision + 1);
  assert.deepEqual(reauthorizationRequired.grants, beforeReauthorization.grants);
  const wrongIdentity = await start(bob);
  assert.equal((await callback(wrongIdentity, 'alice')).status, 400);
  assert.equal((await ok(status(bob, wrongIdentity))).state, 'failed');
  assert.deepEqual(await bobConnection(), reauthorizationRequired);
  const sameIdentity = await start(bob);
  assert.equal((await callback(sameIdentity, 'new_bob')).status, 200);
  assert.equal((await ok(status(bob, sameIdentity))).connectionId, bobId);
  const restored = await bobConnection();
  assert.equal(restored.state, 'connected');
  assert.equal(restored.revision, reauthorizationRequired.revision + 1);
  assert.deepEqual(restored.grants, beforeReauthorization.grants);
  const newBobLease = await lease(bob, 'researcher');
  assert.equal((await search(newBobLease)).json.items[0].title, 'bob/project');
  githubRepositories.bob = [{ installationId: '2', id: '22', fullName: 'bob/other', private: true }];
  assert.deepEqual((await resources(bob, bobId)).resources.map(item => item.id), ['2:22']);
  const readCount = reads.length;
  assert.deepEqual((await search(newBobLease)).json, { items: [] });
  assert.equal(reads.length, readCount, 'losing provider access must stop reads without widening the Bot grant');

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stored = db.prepare('SELECT account_id, credential FROM platform_connections').all();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].account_id, bob.accountId);
    assert.doesNotMatch(stored[0].credential, /ghu_fixture|ghr_fixture/);
    assert.equal(db.prepare('SELECT count(*) AS count FROM platform_connection_grants').get().count, 1);
    assert.equal(db.prepare('SELECT count(*) AS count FROM platform_connection_attempts WHERE verifier IS NOT NULL').get().count, 0);
  } finally { db.close(); }
});

test('personal Bot creation: eligibility, signed node apply, owner-only access, quota, disable, and replay', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-personal-bots-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dataDir = join(root, 'authority');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const signingKeyPair = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pemKey(signingKeyPair), { mode: 0o600 });
  assert.equal((await runCli(root, 'init', ['platform-init', '--data-dir', dataDir, '--origin', origin,
    '--witness', witnessPath, '--signing-key-file', keyPath])).code, 0);
  const boot = await runCli(root, 'bootstrap', ['platform-bootstrap', '--data-dir', dataDir, '--origin', origin,
    '--witness', witnessPath, '--username', 'admin', '--display-name', 'Admin']);
  assert.equal(boot.code, 0, boot.stderr);
  const { token: adminToken } = JSON.parse(boot.stdout);
  const baseNow = Date.now();
  let now = baseNow;
  const server = await startPlatform({
    dbPath: join(dataDir, 'platform.sqlite'), witnessPath, origin, signingKey: pemKey(signingKeyPair), port: 0,
    clock: { wall: () => now, monotonic: () => now - baseNow },
  });
  t.after(() => server.close());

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
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
    nodeId, nodeKey,
    body: { schemaVersion: 1, reportRevision: 1, bots: [{
      botId: 'researcher', displayName: 'Research Template', description: 'Template', avatar: null,
      status: 'enabled', definitionRevision: 1, allowedModels: ['mock/model'], capabilityPacks: ['core', 'search'],
    }] },
  })).status, 200);

  // The node attests that it supports personal templates before an account can be enabled.
  const attest = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey, body: { schemaVersion: 1, templateId: 'researcher', acknowledgements: [] },
  });
  assert.equal(attest.status, 200, attest.text);
  assert.deepEqual(attest.json.commands, []);

  const personalSettings = new URLSearchParams({
    csrf: adminWeb.csrf, type: 'settings', target: `${nodeId}/researcher`, expectedRevision: '0', limit: '1', enabled: 'yes',
  }).toString();
  const settingsRes = await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, personalSettings, {
    ...adminWeb.headers, 'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(settingsRes.status, 303, settingsRes.text);
  const accountPage = await sendHttp(server.port, 'GET', `/console/users/${alice.accountId}`, undefined, { Cookie: adminWeb.cookie });
  assert.equal(accountPage.status, 200);
  assert.match(accountPage.text, /个人 Bot/);
  assert.match(accountPage.text, /已占用 0 \/ 1/);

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
    nodeId, nodeKey, body: { schemaVersion: 1, templateId: 'researcher', acknowledgements: [] },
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
    body: { schemaVersion: 1, templateId: 'researcher', acknowledgements: [{
      operationId, botId: personalBotId, revision: 1, status: 'applied', descriptor, error: null,
    }] },
  });
  assert.equal(ack.status, 200, ack.text);
  assert.equal(ack.json.commands.length, 0);
  const preparing = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(preparing.json.bots[0].state, 'preparing');

  // The owner grant reaches the node through the normal signed policy; only then does it become usable.
  let cursor = 0;
  let granted = false;
  for (let attempt = 0; attempt < 8 && !granted; attempt++) {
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
    const bots = policySnapshot.value.payload.bots;
    const grants = policySnapshot.value.payload.grants;
    granted = bots.some(bot => bot.botId === personalBotId && bot.status === 'enabled')
      && grants.some(grant => grant.botId === personalBotId && grant.accountId === alice.accountId
        && grant.role === 'user' && grant.status === 'enabled');
    const ackFields = {
      operationId: policyDelivery.operationId, status: 'applied', resultRevision: policyDelivery.desiredRevision,
      controlCursor: policyDelivery.cursor, error: null,
    };
    assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
      nodeId, nodeKey, body: { ...ackFields, resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, policyDelivery.desiredRevision, ackFields)) },
    })).status, 200);
    cursor = policyDelivery.cursor;
  }
  assert.equal(granted, true, 'personal Bot definition and owner grant must reach the node policy');

  const ready = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(ready.json.bots[0].state, 'ready');
  const directory = await appRequest(server.port, 'GET', PLATFORM_APP_BOTS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
  });
  assert.equal(directory.status, 200);
  assert.deepEqual(directory.json.bots.map(item => [item.bot.botId, item.role]), [[personalBotId, 'user']]);
  now += 60_000;
  const connect = await personalCall(alice, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    nodeId, botId: personalBotId, registrationId: alice.registrationId,
  });
  assert.equal(connect.status, 200, connect.text);
  assert.equal(connect.json.lease.payload.expiresAt, connect.json.binding.expiresAt);
  assert.equal((await personalCall(bob, 'POST', PLATFORM_BOT_CONNECT_PATH, {
    nodeId, botId: personalBotId, registrationId: bob.registrationId,
  })).status, 403);

  // Admin can stop a single personal Bot; access and the directory entry disappear while the quota is retained.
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

  // Disabling self-creation leaves existing Bots usable, but blocks new ones once the quota is raised.
  assert.equal((await sendHttp(server.port, 'POST', `/admin/users/${alice.accountId}/personal-bots`, new URLSearchParams({
    csrf: adminWeb.csrf, type: 'settings', target: `${nodeId}/researcher`, expectedRevision: '1', limit: '2', enabled: 'no',
  }).toString(), { ...adminWeb.headers, 'Content-Type': 'application/x-www-form-urlencoded' })).status, 303);
  const closed = await personalCall(alice, 'GET', PLATFORM_APP_PERSONAL_BOTS_PATH);
  assert.equal(closed.json.creation, null);
  assert.equal((await personalCall(alice, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    operationId: platformId('op_'), type: 'create', displayName: 'No eligibility', avatar: 'wave:blue',
  })).status, 403);
});

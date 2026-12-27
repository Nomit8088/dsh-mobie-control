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
import WebSocket from 'ws';
import {
  APP_EVENTS_CAPABILITY,
  APP_EVENTS_CAPABILITY_HEADER,
  APP_EVENT_STREAM_CLOSE_CODES,
  APP_EVENT_STREAM_HELLO,
  APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT,
  APP_EVENT_STREAM_PATH,
  APP_EVENT_STREAM_PROTOCOL,
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  CONTROL_STREAM_HELLO,
  CONTROL_STREAM_PATH,
  CONTROL_STREAM_VERSION,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  PLATFORM_APP_PROFILE_PASSWORD_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH,
  PLATFORM_BOT_NODE_PUSH_EVENTS_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_BRIDGE_PUSH_EVENTS_PATH,
  PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH,
  PLATFORM_PUSH_CAPABILITIES_PATH,
  PLATFORM_PUSH_CAPABILITIES_VERSION,
  PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER,
  PLATFORM_TRUST_KEYS_PATH,
  PUSH_CAPABILITY,
  b64urlEncode,
  bootstrapTrust,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  makeBotGroupPushEventId,
  makeBotPushEventId,
  makePushEventId,
  parseAppEventServerFrame,
  parseBotNodeControlPollResponse,
  platformCanonicalJson,
  platformSigningBytes,
  trustEffectiveKeyset,
  verifyBotSigned,
} from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { startPlatform } from '../src/platform-server.ts';
import { ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformAppEvents } from '../src/platform-app-events.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { wholeDomainConsent } from '../src/platform-fixed-domain.ts';

const origin = 'https://app-events.fixture.example.com';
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

async function hostRequest(port, method, path, { hostId, hostKey, includePublicKey = false, body = undefined, extraHeaders = {} }) {
  const bodyStr = method === 'GET' ? '' : platformCanonicalJson(body ?? {});
  const bodyDigest = sha256(bodyStr);
  const chRes = await sendHttp(port, 'POST', '/api/v1/auth/challenges', {
    path, bodyDigest, deviceId: null, publicKey: includePublicKey ? rawKey(hostKey.publicKey) : null, hostId, registrationId: null,
  });
  if (chRes.status !== 201) return chRes;
  const challenge = chRes.json;
  const keyFp = ed25519Fingerprint(rawKey(hostKey.publicKey));
  const unsigned = {
    schemaVersion: 1,
    purpose: 'host-proof',
    issuer: hostId,
    audience: challenge.audience,
    kid: keyFp,
    payload: { schemaVersion: 1, challenge, keyFingerprint: keyFp },
  };
  const signature = sign(null, platformSigningBytes(unsigned), hostKey.privateKey).toString('base64url');
  const proof = { ...unsigned, signature };
  return sendHttp(port, method, path, method === 'GET' ? undefined : bodyStr, {
    ...extraHeaders,
    'X-Platform-Proof': Buffer.from(platformCanonicalJson(proof), 'utf8').toString('base64url'),
    'X-Platform-Identity': Buffer.from(platformCanonicalJson({
      deviceId: null, publicKey: includePublicKey ? rawKey(hostKey.publicKey) : null, hostId, registrationId: null,
    }), 'utf8').toString('base64url'),
  });
}

async function buildEventAuthFrame(port, user, { afterSeq, clientState } = {}) {
  const bodyDigest = sha256(platformCanonicalJson(APP_EVENT_STREAM_HELLO));
  const chRes = await sendHttp(port, 'POST', '/api/v1/auth/challenges', {
    path: APP_EVENT_STREAM_PATH,
    bodyDigest,
    deviceId: user.deviceId,
    publicKey: null,
    hostId: null,
    registrationId: user.registrationId,
  }, { Authorization: `Bearer ${user.accessToken}` });
  assert.equal(chRes.status, 201, chRes.text);
  const challenge = chRes.json;
  const keyFp = ed25519Fingerprint(rawKey(user.deviceKey.publicKey));
  const unsigned = {
    schemaVersion: 1,
    purpose: 'app-proof',
    issuer: user.deviceId,
    audience: challenge.audience,
    kid: keyFp,
    payload: { schemaVersion: 1, challenge, keyFingerprint: keyFp },
  };
  const signature = sign(null, platformSigningBytes(unsigned), user.deviceKey.privateKey).toString('base64url');
  return {
    t: 'event/auth',
    schemaVersion: 1,
    deviceId: user.deviceId,
    registrationId: user.registrationId,
    loginToken: user.accessToken,
    proof: { ...unsigned, signature },
    ...(afterSeq !== undefined ? { afterSeq } : {}),
    ...(clientState !== undefined ? { clientState } : {}),
  };
}

function openEventStream(port, { path = APP_EVENT_STREAM_PATH, host = hostHeader, protocols = undefined } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, protocols, {
    headers: { Host: host },
    followRedirects: false,
  });
  const frames = [];
  const waiters = [];
  const closedPromise = new Promise(resolve => {
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const parsed = parseAppEventServerFrame(JSON.parse(data.toString('utf8')));
    assert.ok(parsed, `invalid server frame: ${data.toString('utf8')}`);
    frames.push(parsed);
    while (waiters.length > 0) {
      const waiter = waiters.shift();
      waiter();
    }
  });
  const openPromise = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
  const waitForFrame = async (predicate, timeoutMs = 3_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = frames.find(predicate);
      if (hit) return hit;
      await Promise.race([
        new Promise(r => waiters.push(r)),
        delay(Math.min(50, Math.max(1, deadline - Date.now()))),
      ]);
    }
    throw new Error(`timed out waiting for frame; seen=${JSON.stringify(frames.map(f => f.t))}`);
  };
  return { ws, frames, openPromise, closedPromise, waitForFrame };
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
  const regRes = await appRequest(port, 'POST', '/api/v1/registrations/phones', {
    accessToken: loginRes.json.accessToken, deviceId, deviceKey,
    body: { deviceId, publicKey: rawKey(deviceKey.publicKey) },
  });
  assert.equal(regRes.status, 202);
  const registrationId = regRes.json.registrationId;
  const approveRes = await sendHttp(port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'), type: 'registration.approval.set', expectedRevision: 0,
    payload: { registrationId, approved: true },
  }, adminWeb.headers);
  assert.equal(approveRes.status, 200);
  return {
    accountId: createRes.json.account.accountId,
    loginSessionId: loginRes.json.principal.loginSessionId,
    username,
    password,
    deviceId,
    deviceKey,
    accessToken: loginRes.json.accessToken,
    registrationId,
    registrationRevision: approveRes.json.resultRevision ?? 1,
  };
}

test('app-events/v1: upgrade coexistence, capability negotiation, zero-content 3-domain fanout, replay filtering, webhook suppression, and immediate revocation disconnect', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-app-events-'));
  let server;
  t.after(() => server?.close());
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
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
  const webhookDeliveries = [];
  const webhookTransport = {
    send: async req => {
      webhookDeliveries.push(req);
      return { ok: true, status: 200, body: '{"code":0}' };
    },
  };

  server = await startPlatform({
    dbPath, witnessPath, origin, signingKey: pemKey(signingKey), port: 0, clock,
    pushProvider: null,
    webhookPush: { enabled: true, transport: webhookTransport },
    trustPlannerIntervalMs: 0,
  });

  // 1. Backward-compatible capability negotiation
  assert.deepEqual((await sendHttp(server.port, 'GET', PLATFORM_PUSH_CAPABILITIES_PATH)).json, {
    schemaVersion: 1, capabilities: [], providers: [],
  });
  assert.deepEqual((await sendHttp(server.port, 'GET', PLATFORM_PUSH_CAPABILITIES_PATH, undefined, {
    [PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER]: PLATFORM_PUSH_CAPABILITIES_VERSION,
  })).json, {
    schemaVersion: 1, capabilities: [PUSH_CAPABILITY], providers: ['webhook'],
  });
  const capEvents = await sendHttp(server.port, 'GET', PLATFORM_PUSH_CAPABILITIES_PATH, undefined, {
    [APP_EVENTS_CAPABILITY_HEADER]: APP_EVENTS_CAPABILITY,
  });
  assert.deepEqual(capEvents.json, {
    schemaVersion: 1, capabilities: [], providers: [], appEvents: [APP_EVENTS_CAPABILITY],
  });
  assert.equal(capEvents.headers[APP_EVENTS_CAPABILITY_HEADER], APP_EVENTS_CAPABILITY);
  const privateCap = await sendHttp(server.port, 'GET', PLATFORM_PUSH_CAPABILITIES_PATH, undefined, {
    [APP_EVENTS_CAPABILITY_HEADER]: APP_EVENTS_CAPABILITY, 'x-cetus-private-approval': '1',
  });
  assert.deepEqual(privateCap.json, { ...capEvents.json, privateApproval: true });

  // 2. Reject query-token upgrades, unknown paths, wrong Host, and plain HTTP GET
  assert.equal((await sendHttp(server.port, 'GET', APP_EVENT_STREAM_PATH)).status, 404);
  await assert.rejects(
    openEventStream(server.port, { path: `${APP_EVENT_STREAM_PATH}?token=secret` }).openPromise,
    /HTTP 404/,
  );
  await assert.rejects(
    openEventStream(server.port, { path: '/api/v1/other' }).openPromise,
    /HTTP 404/,
  );
  await assert.rejects(
    openEventStream(server.port, { host: 'evil.example.com' }).openPromise,
    /HTTP 403/,
  );

  // Setup admin, alice, bob, DSH host, and Bot node
  const csrfPre = await sendHttp(server.port, 'GET', '/api/v1/auth/web-csrf');
  const preCookie = csrfPre.headers['set-cookie'][0].split(';')[0];
  assert.equal((await sendHttp(server.port, 'POST', '/api/v1/auth/activate', {
    token: adminToken, password: 'AdminPassword123!',
  }, { Origin: origin, Cookie: preCookie, 'X-CSRF-Token': csrfPre.json.csrf })).status, 200);
  const adminWeb = await loginWebAdmin(server.port, 'admin', 'AdminPassword123!');

  const alice = await createAndActivateUser(server.port, adminWeb, 'alice', 'AlicePass123!');
  const bob = await createAndActivateUser(server.port, adminWeb, 'bob', 'BobPass123!');

  // Register & approve exclusive DSH host for Alice + test Bridge control-stream upgrade coexistence
  const hostKey = generateKeyPairSync('ed25519');
  const hostId = `h_${'1'.repeat(32)}`;
  const domainId = 'a'.repeat(64);
  assert.equal((await hostRequest(server.port, 'POST', '/api/v1/bridge/registrations', {
    hostId, hostKey, includePublicKey: true,
    body: {
      hostId, publicKey: rawKey(hostKey.publicKey), displayName: 'Secret Mac Mini', description: '',
      osVersion: '15.0', dshVersion: '0.3.0-rc.4', bridgeVersion: '0.2.0',
      fixedOwnerDomainId: domainId,
    },
  })).status, 202);
  assert.equal((await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'), type: 'instance.approval.set', expectedRevision: 0,
    payload: { hostId, approved: true },
  }, adminWeb.headers)).status, 200);
  const claimRes = await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
    type: 'fixed-owner.claim',
    operationId: platformId('op_'),
    expectedRevision: 1,
    hostId,
    domainId,
    ownerAccountId: alice.accountId,
    consent: wholeDomainConsent,
  }, adminWeb.headers);
  assert.equal(claimRes.status, 202, claimRes.text);

  // Verify Bridge control-stream upgrade still works alongside /api/v1/app/events!
  const csDigest = sha256(platformCanonicalJson(CONTROL_STREAM_HELLO));
  const csCh = await sendHttp(server.port, 'POST', '/api/v1/auth/challenges', {
    path: CONTROL_STREAM_PATH, bodyDigest: csDigest, deviceId: null, publicKey: null, hostId, registrationId: null,
  });
  assert.equal(csCh.status, 201);
  const csFp = ed25519Fingerprint(rawKey(hostKey.publicKey));
  const csUnsigned = {
    schemaVersion: 1, purpose: 'host-proof', issuer: hostId, audience: csCh.json.audience, kid: csFp,
    payload: { schemaVersion: 1, challenge: csCh.json, keyFingerprint: csFp },
  };
  const csProof = { ...csUnsigned, signature: sign(null, platformSigningBytes(csUnsigned), hostKey.privateKey).toString('base64url') };
  const controlWs = new WebSocket(`ws://127.0.0.1:${server.port}${CONTROL_STREAM_PATH}`, CONTROL_STREAM_VERSION, {
    headers: {
      Host: hostHeader,
      'X-Platform-Proof': Buffer.from(platformCanonicalJson(csProof), 'utf8').toString('base64url'),
      'X-Platform-Identity': Buffer.from(platformCanonicalJson({ deviceId: null, publicKey: null, hostId, registrationId: null }), 'utf8').toString('base64url'),
      'X-Platform-Poll': Buffer.from(platformCanonicalJson(CONTROL_STREAM_HELLO), 'utf8').toString('base64url'),
    },
  });
  let hostPolicyRev = 0;
  await new Promise((resolve, reject) => {
    controlWs.once('open', resolve);
    controlWs.once('error', reject);
  });
  const csReply = await new Promise((resolve, reject) => {
    controlWs.once('message', d => resolve(JSON.parse(d.toString('utf8'))));
    controlWs.once('error', reject);
    controlWs.send(JSON.stringify({ seq: 1, afterCursor: 0, reconcileOperationIds: [], waitMs: 0 }));
  });
  assert.equal(csReply.seq, 1);
  assert.equal(csReply.poll.deliveries.length, 1);
  const hostDelivery = csReply.poll.deliveries[0];
  hostPolicyRev = hostDelivery.desiredRevision;
  const ackBase = {
    operationId: hostDelivery.operationId,
    controlCursor: hostDelivery.cursor,
    status: 'applied',
    resultRevision: hostDelivery.desiredRevision,
    error: null,
  };
  const hostAck = await hostRequest(server.port, 'POST', '/api/v1/bridge/control-acks', {
    hostId, hostKey,
    body: { ...ackBase, resultDigest: controlAckResultDigest(hostId, hostDelivery, ackBase) },
  });
  assert.equal(hostAck.status, 200, hostAck.text);
  // Enable Alice's host membership (required after fixed-owner.claim) and ack policy snapshot.
  const memberOpRes = await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'),
    type: 'instance.member.set',
    expectedRevision: hostPolicyRev,
    payload: { hostId, accountId: alice.accountId, status: 'enabled' },
  }, adminWeb.headers);
  assert.equal(memberOpRes.status, 202, memberOpRes.text);
  const memberCsReply = await new Promise((resolve, reject) => {
    controlWs.once('message', d => resolve(JSON.parse(d.toString('utf8'))));
    controlWs.once('error', reject);
    controlWs.send(JSON.stringify({ seq: 2, afterCursor: hostDelivery.cursor, reconcileOperationIds: [], waitMs: 0 }));
  });
  assert.equal(memberCsReply.seq, 2);
  assert.equal(memberCsReply.poll.deliveries.length, 1);
  const memberDelivery = memberCsReply.poll.deliveries[0];
  hostPolicyRev = memberDelivery.desiredRevision;
  const memberAckBase = {
    operationId: memberDelivery.operationId,
    controlCursor: memberDelivery.cursor,
    status: 'applied',
    resultRevision: hostPolicyRev,
    error: null,
  };
  const memberAck = await hostRequest(server.port, 'POST', '/api/v1/bridge/control-acks', {
    hostId, hostKey,
    body: { ...memberAckBase, resultDigest: controlAckResultDigest(hostId, memberDelivery, memberAckBase) },
  });
  assert.equal(memberAck.status, 200, memberAck.text);
  controlWs.close();

  // Register and approve Bot node with multiUserGroups
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'2'.repeat(32)}`;
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REGISTER_PATH, {
    nodeId, nodeKey, includePublicKey: true,
    body: {
      schemaVersion: 1, nodeId, publicKey: rawKey(nodeKey.publicKey), displayName: 'Secret Node Name',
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
  for (const user of [alice, bob]) {
    assert.equal((await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${user.accountId}`, {
      nodeId, status: 'enabled', canCreate: true, limit: 3, expectedRevision: 0,
      permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, multiUserGroups: true },
      allowedModels: ['mock/m1'], defaultModel: 'mock/m1', quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    }, adminWeb.headers)).status, 200);
  }
  const createOpId = platformId('op_');
  const createBot = await appRequest(server.port, 'POST', PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { operationId: createOpId, type: 'create', displayName: 'Secret Bot Name', avatar: 'star:teal' },
  });
  assert.equal(createBot.status, 200);
  const botId = createBot.json.botId;
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PERSONAL_SYNC_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1,
      acknowledgements: [{
        operationId: createOpId, botId, revision: 1, status: 'applied',
        descriptor: { botId, displayName: 'Secret Bot Name', description: '', avatar: 'star:teal', status: 'enabled', definitionRevision: 1, allowedModels: ['mock/m1'], capabilityPacks: ['core'] },
        error: null,
      }],
    },
  })).status, 200);

  const botKeysetRes = await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH);
  const botKeyset = trustEffectiveKeyset(bootstrapTrust(botKeysetRes.json, { issuer: botKeysetRes.json.keyset.issuer, verify: verifyEd25519 }).value);
  let nodeCursor = 0;
  let botPolicyRev = 0;
  const drainBotPolicy = async () => {
    for (let i = 0; i < 12; i++) {
      const pollRes = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
        nodeId, nodeKey, poll: { afterCursor: nodeCursor, reconcileOperationIds: [], waitMs: 0 },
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
        botPolicyRev = verified.value.payload.policyRevision;
      }
      const ackFields = { operationId: d.operationId, status: 'applied', resultRevision: d.desiredRevision, controlCursor: d.cursor, error: null };
      assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
        nodeId, nodeKey,
        body: { ...ackFields, resultDigest: sha256Hex(botNodeControlAckDigestBytes(nodeId, d.desiredRevision, ackFields)) },
      })).status, 200);
      nodeCursor = d.cursor;
    }
  };
  await drainBotPolicy();

  // Create shared group with Alice (owner) and Bob (member)
  const grpRes = await appRequest(server.port, 'POST', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { registrationId: alice.registrationId, nodeId, title: 'Secret Shared Group', botIds: [botId] },
  });
  assert.equal(grpRes.status, 200, grpRes.text);
  const sharedGroupId = grpRes.json.group.groupId;
  const invRes = await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/invites`, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey, registrationId: alice.registrationId,
    body: { registrationId: alice.registrationId, groupId: sharedGroupId, expectedRevision: grpRes.json.group.revision, action: 'create', maxUses: 2 },
  });
  assert.equal(invRes.status, 200);
  const joinRes = await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/join`, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
    body: { registrationId: bob.registrationId, token: invRes.json.token },
  });
  assert.equal(joinRes.status, 200);
  await drainBotPolicy();

  // 3. Reject non-auth first frame & binary frame
  const badAuthStream = openEventStream(server.port);
  await badAuthStream.openPromise;
  badAuthStream.ws.send(JSON.stringify({ t: 'event/state', clientState: 'foreground' }));
  const badClose = await badAuthStream.closedPromise;
  assert.equal(badClose.code, APP_EVENT_STREAM_CLOSE_CODES.AUTH_FAILED);

  // Configure whenOfflineOnly webhook for Alice
  assert.equal((await appRequest(server.port, 'POST', PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
    body: {
      schemaVersion: 1, webhookId: null, name: 'Offline Hook', channel: 'generic',
      url: 'https://hooks.example.com/notify', secret: null, clearSecret: false,
      enabled: true, hostIds: [], kinds: ['approval/request', 'session/turn-ended'],
      whenOfflineOnly: true, cooldownSeconds: 0,
    },
  })).status, 200);

  // 4. Open valid Alice & Bob event streams (without subprotocol header, matching Android!)
  const aliceStream = openEventStream(server.port);
  await aliceStream.openPromise;
  const aliceAuth = await buildEventAuthFrame(server.port, alice, { clientState: 'foreground' });
  aliceStream.ws.send(JSON.stringify(aliceAuth));
  const aliceReady = await aliceStream.waitForFrame(f => f.t === 'event/ready');
  assert.equal(aliceReady.latestSeq, 0);
  assert.equal(aliceReady.truncated, false);

  // Replay of single-use auth proof is rejected!
  const replayProofStream = openEventStream(server.port);
  await replayProofStream.openPromise;
  replayProofStream.ws.send(JSON.stringify(aliceAuth));
  assert.equal((await replayProofStream.closedPromise).code, APP_EVENT_STREAM_CLOSE_CODES.AUTH_FAILED);

  const bobStream = openEventStream(server.port, { protocols: APP_EVENT_STREAM_PROTOCOL });
  await bobStream.openPromise;
  bobStream.ws.send(JSON.stringify(await buildEventAuthFrame(server.port, bob, { clientState: 'foreground' })));
  await bobStream.waitForFrame(f => f.t === 'event/ready');

  // Ping / Pong & State update
  bobStream.ws.send(JSON.stringify({ t: 'event/state', clientState: 'background' }));
  bobStream.ws.send(JSON.stringify({ t: 'event/pong', at: now }));

  // 5. Emit DSH, Bot 1:1, Personal Group, and Shared Group events (no FCM!)
  const dshEventId = await makePushEventId(hostId, 'approval/request', 'sess_dsh_1', 'pend_1');
  const dshPub = await hostRequest(server.port, 'POST', PLATFORM_BRIDGE_PUSH_EVENTS_PATH, {
    hostId, hostKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${randomBytes(8).toString('hex')}`,
      eventId: dshEventId, kind: 'approval/request', sessionId: 'sess_dsh_1', pendingId: 'pend_1',
      occurredAt: now, expiresAt: now + 120_000,
      authorization: {
        revision: 1, policyRevision: hostPolicyRev, aclRevision: null, checkedAt: now, expiresAt: now + 30_000,
        subscriptionIds: [], accountAuthorizations: [{ accountId: alice.accountId, online: false }],
      },
    },
  });
  assert.equal(dshPub.status, 200, dshPub.text);
  // whenOfflineOnly webhook MUST be suppressed because Alice's app-events stream is online!
  assert.equal(dshPub.json.queued, 0);

  const botEventId = makeBotPushEventId(nodeId, botId, 'bot/turn-ended', 'main:1', 1, sha256Hex);
  const botPub = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${randomBytes(8).toString('hex')}`,
      eventId: botEventId, botId, accountId: alice.accountId, threadId: 'main:1',
      kind: 'bot/turn-ended', policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
      online: false,
    },
  });
  assert.equal(botPub.status, 200, botPub.text);
  assert.equal(botPub.json.queued, 0, 'Bot whenOfflineOnly webhook suppressed when app stream online');

  const personalGroupId = 'grp_personal_01';
  const pgEventId = makeBotGroupPushEventId(nodeId, personalGroupId, 'bot/group-confirm-request', 'cfm:g1', sha256Hex);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${randomBytes(8).toString('hex')}`,
      eventId: pgEventId, groupId: personalGroupId, groupKind: 'personal',
      kind: 'bot/group-confirm-request', senderAccountId: alice.accountId, confirmId: 'cfm_g1',
      policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
    },
  })).status, 200);

  const sgEventId = makeBotGroupPushEventId(nodeId, sharedGroupId, 'bot/group-mention', 'msg:m1', sha256Hex);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_GROUP_PUSH_EVENTS_PATH, {
    nodeId, nodeKey,
    body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${randomBytes(8).toString('hex')}`,
      eventId: sgEventId, groupId: sharedGroupId, groupKind: 'shared',
      kind: 'bot/group-mention', senderAccountId: alice.accountId, mentionedAccountIds: [bob.accountId],
      policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
    },
  })).status, 200);

  await aliceStream.waitForFrame(f => f.t === 'event/signal' && f.eventId === dshEventId);
  await aliceStream.waitForFrame(f => f.t === 'event/signal' && f.eventId === botEventId);
  await aliceStream.waitForFrame(f => f.t === 'event/signal' && f.eventId === pgEventId);
  await bobStream.waitForFrame(f => f.t === 'event/signal' && f.eventId === sgEventId);
  await delay(50);

  // Sender Alice must NOT receive shared group event!
  assert.equal(aliceStream.frames.some(f => f.t === 'event/signal' && f.eventId === sgEventId), false);
  // Zero content check across all frames and SQLite table!
  const allWire = JSON.stringify([...aliceStream.frames, ...bobStream.frames]);
  for (const forbidden of ['Secret Mac Mini', 'Secret Bot Name', 'Secret Shared Group', 'Secret Node Name', alice.accessToken]) {
    assert.equal(allWire.includes(forbidden), false, `wire leaked ${forbidden}`);
  }
  const dbCheck = new DatabaseSync(dbPath, { readOnly: true });
  const dbRows = JSON.stringify(dbCheck.prepare('SELECT * FROM platform_app_events').all());
  dbCheck.close();
  for (const forbidden of ['Secret Mac Mini', 'Secret Bot Name', 'Secret Shared Group', 'Secret Node Name']) {
    assert.equal(dbRows.includes(forbidden), false, `db leaked ${forbidden}`);
  }

  // The same login + registration replaces its previous stream on reconnect.
  const approvalStream = openEventStream(server.port);
  await approvalStream.openPromise;
  approvalStream.ws.send(JSON.stringify({ ...await buildEventAuthFrame(server.port, alice), privateApproval: true }));
  await approvalStream.waitForFrame(f => f.t === 'event/ready');
  const privateId = makeBotPushEventId(nodeId, botId, 'bot/confirm-request', 'main:1', 'cfm_private', sha256Hex);
  const privatePub = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId, nodeKey, body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${randomBytes(8).toString('hex')}`,
      eventId: privateId, botId, accountId: alice.accountId, threadId: 'main:1', confirmId: 'cfm_private',
      kind: 'bot/confirm-request', policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
      privateApproval: true, online: false,
    },
  });
  assert.equal(privatePub.status, 200, privatePub.text);
  assert.equal(privatePub.json.queued, 0);
  const signal = await approvalStream.waitForFrame(f => f.t === 'event/signal' && f.eventId === privateId);
  assert.deepEqual(signal.target, { nodeId, botId, threadId: 'main:1', confirmId: 'cfm_private' });
  // Another phone clears the topic while the original publish is still in flight.
  const delayedId = makeBotPushEventId(nodeId, botId, 'bot/confirm-request', 'main:1', `${botId}:${alice.accountId}:cfm_late`, sha256Hex);
  for (const action of ['revoke', 'publish']) {
    const late = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
      nodeId, nodeKey, body: {
        schemaVersion: 1, action, requestId: `req_${randomBytes(8).toString('hex')}`, eventId: delayedId, expiresAt: now + 120_000,
        ...(action === 'publish' && { botId, accountId: alice.accountId, threadId: 'main:1', confirmId: 'cfm_late',
          kind: 'bot/confirm-request', policyRevision: botPolicyRev, occurredAt: now, privateApproval: true, online: false }),
      },
    });
    assert.equal(late.status, 200, late.text);
    assert.equal(late.json.state, 'revoked');
  }
  assert.ok(!approvalStream.frames.some(f => f.eventId === delayedId));
  approvalStream.ws.close();
  for (const supported of [false, true]) {
    const stream = openEventStream(server.port);
    await stream.openPromise;
    stream.ws.send(JSON.stringify({ ...await buildEventAuthFrame(server.port, alice, { afterSeq: 0 }), ...(supported && { privateApproval: true }) }));
    await stream.waitForFrame(f => f.t === 'event/replay-end');
    assert.equal(stream.frames.some(f => f.eventId === privateId), supported);
    assert.ok(!stream.frames.some(f => f.eventId === delayedId));
    stream.ws.close();
  }
  const reconnected = openEventStream(server.port);
  await reconnected.openPromise;
  reconnected.ws.send(JSON.stringify(await buildEventAuthFrame(server.port, alice)));
  assert.ok((await reconnected.waitForFrame(f => f.t === 'event/ready')).latestSeq > 0);
  const secondId = makeBotPushEventId(nodeId, botId, 'bot/confirm-request', 'main:1', 'cfm_new', sha256Hex);
  assert.equal((await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, {
    nodeId, nodeKey, body: {
      schemaVersion: 1, action: 'publish', requestId: `req_${randomBytes(8).toString('hex')}`,
      eventId: secondId, botId, accountId: alice.accountId, threadId: 'main:1', confirmId: 'cfm_new',
      kind: 'bot/confirm-request', policyRevision: botPolicyRev, occurredAt: now, expiresAt: now + 120_000,
      privateApproval: true, online: false,
    },
  })).status, 200);
  // 6. Revoke DSH event -> emits event/revoked live
  assert.equal((await hostRequest(server.port, 'POST', PLATFORM_BRIDGE_PUSH_EVENTS_PATH, {
    hostId, hostKey,
    body: {
      schemaVersion: 1, action: 'revoke', requestId: `req_${randomBytes(8).toString('hex')}`,
      eventId: dshEventId, expiresAt: now + 120_000,
    },
  })).status, 200);
  await reconnected.waitForFrame(f => f.t === 'event/revoked' && f.eventId === dshEventId);
  assert(!reconnected.frames.some(f => f.replay || f.t === 'event/replay-end'), 'a missing cursor requests only live frames');
  assert.equal(reconnected.frames.some(f => f.eventId === secondId), false);

  // 7. Bob leaves shared group -> emits event/revoked and filters replay!
  bobStream.ws.close(1000, 'bye');
  await bobStream.closedPromise;
  const grpState = (await appRequest(server.port, 'GET', PLATFORM_APP_BOT_GROUPS_PATH, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
  })).json;
  const grpRev = grpState.groups.find(g => g.groupId === sharedGroupId).revision;
  assert.equal((await appRequest(server.port, 'POST', `${PLATFORM_APP_BOT_GROUPS_PATH}/leave`, {
    accessToken: bob.accessToken, deviceId: bob.deviceId, deviceKey: bob.deviceKey, registrationId: bob.registrationId,
    body: { registrationId: bob.registrationId, groupId: sharedGroupId, expectedRevision: grpRev },
  })).status, 200);
  await drainBotPolicy();

  const bobReplay = openEventStream(server.port);
  await bobReplay.openPromise;
  bobReplay.ws.send(JSON.stringify(await buildEventAuthFrame(server.port, bob, { afterSeq: 0 })));
  await bobReplay.waitForFrame(f => f.t === 'event/replay-end');
  assert.equal(bobReplay.frames.some(f => f.t === 'event/signal' && f.eventId === sgEventId), false);
  bobReplay.ws.close(1000, 'done');
  await bobReplay.closedPromise;

  // 8. Immediate disconnect on logout, phone disable, and password change
  assert.equal((await appRequest(server.port, 'POST', '/api/v1/auth/logout', {
    accessToken: alice.accessToken, deviceId: alice.deviceId, deviceKey: alice.deviceKey,
    body: { clientType: 'app' },
  })).status, 200);
  assert.equal((await reconnected.closedPromise).code, APP_EVENT_STREAM_CLOSE_CODES.REVOKED);

  // Expire Bob's retained window, leaving its sequence high-water mark intact.
  const retention = new DatabaseSync(dbPath);
  try { assert.ok(retention.prepare('UPDATE platform_app_events SET retain_until=? WHERE account_id=?').run(now, bob.accountId).changes); }
  finally { retention.close(); }
  const bobLive = openEventStream(server.port);
  await bobLive.openPromise;
  bobLive.ws.send(JSON.stringify(await buildEventAuthFrame(server.port, bob, { afterSeq: 0 })));
  assert.equal((await bobLive.waitForFrame(f => f.t === 'event/ready')).truncated, true);
  assert.equal((await bobLive.waitForFrame(f => f.t === 'event/replay-end')).replayedCount, 0);
  const beforeDisable = await buildEventAuthFrame(server.port, bob, { afterSeq: 0 });
  assert.equal((await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'), type: 'registration.status.set', expectedRevision: bob.registrationRevision,
    payload: { registrationId: bob.registrationId, status: 'disabled' },
  }, adminWeb.headers)).status, 200);
  assert.equal((await bobLive.closedPromise).code, APP_EVENT_STREAM_CLOSE_CODES.REVOKED);
  const stale = openEventStream(server.port);
  await stale.openPromise;
  stale.ws.send(JSON.stringify(beforeDisable));
  assert.equal((await stale.closedPromise).code, APP_EVENT_STREAM_CLOSE_CODES.AUTH_FAILED);
  assert(!stale.frames.some(f => f.t === 'event/ready' || f.t === 'event/signal'));

  // Create Charlie -> password change -> immediate disconnect!
  const charlie = await createAndActivateUser(server.port, adminWeb, 'charlie', 'CharliePass123!');
  const charlieLive = openEventStream(server.port);
  await charlieLive.openPromise;
  charlieLive.ws.send(JSON.stringify(await buildEventAuthFrame(server.port, charlie)));
  await charlieLive.waitForFrame(f => f.t === 'event/ready');
  assert.equal((await appRequest(server.port, 'POST', PLATFORM_APP_PROFILE_PASSWORD_PATH, {
    accessToken: charlie.accessToken, deviceId: charlie.deviceId, deviceKey: charlie.deviceKey,
    body: { currentPassword: charlie.password, newPassword: 'CharlieNewPass456!' },
  })).status, 200);
  assert.equal((await charlieLive.closedPromise).code, APP_EVENT_STREAM_CLOSE_CODES.REVOKED);
});

test('app-events/v1: retains at most 500 events per account and keeps monotonic seq', t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-app-events-cap-'));
  let events, store;
  t.after(() => events?.close());
  t.after(() => store?.close());
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  store = new PlatformStore({
    dbPath: join(root, 'authority', 'platform.sqlite'),
    witnessPath: join(root, 'witness', 'witness.sqlite'),
    origin,
    initialize: true,
  });
  const signingKey = generateKeyPairSync('ed25519');
  const signing = new PlatformSigning(store, pemKey(signingKey));
  signing.initialize();
  const { auth, control, bots } = platformServices(store, undefined, signing);
  events = new PlatformAppEvents(store, auth, control, bots, { expectedHost: hostHeader });

  const accountId = platformId('acc_');
  const hostId = `h_${'a'.repeat(32)}`;
  const total = APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT + 25;
  store.transaction(now => {
    for (let i = 1; i <= total; i++) {
      const eventId = `pe_${sha256Hex(Buffer.from(`evt:${i}`))}`;
      events.recordSignal({
        accountId,
        eventId,
        domain: 'dsh',
        kind: 'session/turn-ended',
        target: { hostId, sessionId: `sess_${i}` },
        occurredAt: now,
        expiresAt: now + 120_000,
      }, now);
    }
  });
  const stats = store.db.prepare('SELECT count(*) AS cnt, min(seq) AS min_seq, max(seq) AS max_seq FROM platform_app_events WHERE account_id=?').get(accountId);
  assert.equal(stats.cnt, APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT);
  assert.equal(stats.min_seq, 26);
  assert.equal(stats.max_seq, total);
  const seqRow = store.db.prepare('SELECT last_seq FROM platform_app_event_seq WHERE account_id=?').get(accountId);
  assert.equal(seqRow.last_seq, total);
});

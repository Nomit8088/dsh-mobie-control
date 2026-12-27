import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BOT_NODE_IDENTITY_HEADER,
  BOT_NODE_POLL_HEADER,
  BOT_NODE_PROOF_HEADER,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_CONTROL_ACKS_PATH,
  PLATFORM_BOT_NODE_CONTROL_PATH,
  PLATFORM_BOT_NODE_REGISTER_PATH,
  PLATFORM_BOT_NODE_REPORT_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  botNodeHttpProofSigningBytes,
  bootstrapTrust,
  parseBotNodeControlPollResponse,
  trustEffectiveKeyset,
  verifyBotSigned,
} from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { startPlatform } from '../src/platform-server.ts';
import { ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';

const origin = 'https://bot-computer.fixture.example.com';
const hostHeader = new URL(origin).host;
const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

const rawKey = key => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const pemKey = key => key.privateKey.export({ type: 'pkcs8', format: 'pem' });
const b64Header = value => Buffer.from(botCanonicalJson(value), 'utf8').toString('base64url');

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
    clientType: 'web',
    username,
    password,
  }, {
    Origin: origin,
    Cookie: preauthCookie,
    'X-CSRF-Token': csrfRes.json.csrf,
  });
  assert.equal(loginRes.status, 200, loginRes.text);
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

async function createAccount(port, adminWeb, username, password, role = 'user') {
  const createRes = await sendHttp(port, 'POST', '/api/v1/admin/users', {
    operationId: platformId('op_'),
    username,
    displayName: username,
    role,
  }, adminWeb.headers);
  assert.equal(createRes.status, 201, createRes.text);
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
  assert.equal(actRes.status, 200, actRes.text);
  return createRes.json.account.accountId;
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

test('Gateway projects optional Bot permissions, enforces the admin-only computer grant, and displays node capabilities', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-gw-bot-computer-'));
  let server;
  t.after(async () => {
    await server?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const dataDir = join(root, 'authority');
  const dbPath = join(dataDir, 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const signingKey = generateKeyPairSync('ed25519');
  const keyPath = join(root, 'signer.pem');
  writeFileSync(keyPath, pemKey(signingKey), { mode: 0o600 });

  const initRes = await runCli(root, 'init', [
    'platform-init', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath,
    '--signing-key-file', keyPath,
  ]);
  assert.equal(initRes.code, 0, initRes.stderr);
  const bootRes = await runCli(root, 'bootstrap', [
    'platform-bootstrap', '--data-dir', dataDir, '--origin', origin, '--witness', witnessPath,
    '--username', 'root', '--display-name', 'Root Admin',
  ]);
  assert.equal(bootRes.code, 0, bootRes.stderr);
  const { token: adminToken } = JSON.parse(bootRes.stdout);

  const baseNow = Date.now();
  const now = baseNow;
  const clock = { wall: () => now, monotonic: () => now - baseNow };

  server = await startPlatform({
    dbPath,
    witnessPath,
    origin,
    signingKey: pemKey(signingKey),
    port: 0,
    clock,
    trustPlannerIntervalMs: 0,
  });

  const csrfPre = await sendHttp(server.port, 'GET', '/api/v1/auth/web-csrf');
  const preCookie = csrfPre.headers['set-cookie'][0].split(';')[0];
  const actAdmin = await sendHttp(server.port, 'POST', '/api/v1/auth/activate', {
    token: adminToken,
    password: 'root-password-123456',
  }, { Origin: origin, Cookie: preCookie, 'X-CSRF-Token': csrfPre.json.csrf });
  assert.equal(actAdmin.status, 200, actAdmin.text);

  const adminWeb = await loginWebAdmin(server.port, 'root', 'root-password-123456');
  const aliceId = await createAccount(server.port, adminWeb, 'alice', 'alice-password-123456', 'user');
  const bobAdminId = await createAccount(server.port, adminWeb, 'bobadmin', 'bob-password-123456', 'admin');

  // Register and approve a Bot node
  const nodeKey = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'a'.repeat(32)}`;
  const regRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REGISTER_PATH, {
    nodeId,
    nodeKey,
    includePublicKey: true,
    body: {
      schemaVersion: 1,
      nodeId,
      publicKey: rawKey(nodeKey.publicKey),
      displayName: 'Mac Mini Node',
      transport: 'public-wss',
      endpoint: 'wss://bots.example.com/bot/v1',
      tlsSpkiSha256B64: null,
      runtimeVersion: '0.2.0-m2',
    },
  });
  assert.equal(regRes.status, 202, regRes.text);

  const approveForm = new URLSearchParams({
    csrf: adminWeb.csrf,
    workspaceAccount: adminWeb.accountId,
    type: 'bot.node.approval.set',
    nodeId,
    approval: 'yes',
    expectedRevision: '0',
    operationId: platformId('op_'),
  }).toString();
  const approveRes = await sendHttp(server.port, 'POST', '/admin/relationships', approveForm, {
    Origin: origin,
    Cookie: adminWeb.cookie,
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(approveRes.status, 303, approveRes.text);

  const sampleModels = [
    {
      id: 'openai/gpt-4.1',
      displayName: 'GPT-4.1',
      providerId: 'openai',
      inputModalities: ['text', 'image'],
      source: 'config',
    },
  ];

  const baseCapabilities = {
    webSearch: true,
    webRead: true,
    browser: false,
    schedules: true,
    googleConnector: false,
  };
  const reportCapabilities = (reportRevision, capabilities) =>
    botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_REPORT_PATH, {
      nodeId,
      nodeKey,
      body: { schemaVersion: 1, reportRevision, capabilities: { ...baseCapabilities, ...capabilities }, models: sampleModels },
    });

  // A legacy report omits all optional fields.
  const legacyReport = await reportCapabilities(1, {});
  assert.equal(legacyReport.status, 200, legacyReport.text);

  const adminPageBefore = await sendHttp(server.port, 'GET', `/console/users/${adminWeb.accountId}`, undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(adminPageBefore.status, 200);
  assert.doesNotMatch(adminPageBefore.text, /name="permComputer"/);
  assert.doesNotMatch(adminPageBefore.text, /电脑控制（仅 Admin）/);

  assert.doesNotMatch(adminPageBefore.text, /(?:GitLab|CTeam|Obsidian) 连接器：/);
  for (const field of ['gitlabConnector', 'cteamConnector', 'obsidianConnector']) {
    const invalid = await reportCapabilities(2, { [field]: 'true' });
    assert.equal(invalid.status, 400, invalid.text);
  }
  const fullCapabilities = { computer: true, gitlabConnector: true, cteamConnector: true, obsidianConnector: true };
  const fullReport = await reportCapabilities(2, fullCapabilities);
  assert.equal(fullReport.status, 200, fullReport.text);

  const adminPageAfter = await sendHttp(server.port, 'GET', `/console/users/${adminWeb.accountId}`, undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(adminPageAfter.status, 200);
  assert.match(adminPageAfter.text, /name="permComputer"/);
  assert.match(adminPageAfter.text, /电脑控制（仅 Admin）/);

  const alicePage = await sendHttp(server.port, 'GET', `/console/users/${aliceId}`, undefined, {
    Cookie: adminWeb.cookie,
  });
  assert.equal(alicePage.status, 200);
  assert.doesNotMatch(alicePage.text, /name="permComputer"/);
  assert.doesNotMatch(alicePage.text, /电脑控制（仅 Admin）/);
  for (const connector of ['GitLab', 'CTeam', 'Obsidian']) {
    assert.ok(alicePage.text.includes(`${connector} 连接器：就绪`));
  }
  assert.match(alicePage.text, /name="permEnterpriseConnectors" value="yes">/);
  assert.match(alicePage.text, /name="permIntranetConnectors" value="yes">/);

  // 3. Non-admin account 100% hard-rejected on JSON API AND forged Console HTML form POST
  const aliceJsonAttempt = await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${aliceId}`, {
    nodeId,
    status: 'enabled',
    canCreate: true,
    limit: 2,
    allowedModels: ['openai/gpt-4.1'],
    defaultModel: 'openai/gpt-4.1',
    permissions: {
      search: true,
      browser: false,
      schedules: true,
      connectors: false,
      computer: true,
    },
    quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
    expectedRevision: 0,
  }, adminWeb.headers);
  assert.equal(aliceJsonAttempt.status, 403, aliceJsonAttempt.text);
  assert.equal(aliceJsonAttempt.json?.error, 'permission/denied');

  const aliceFormAttempt = new URLSearchParams({
    csrf: adminWeb.csrf,
    type: 'policy',
    nodeId,
    status: 'enabled',
    canCreate: 'yes',
    limit: '2',
    expectedRevision: '0',
    permSearch: 'yes',
    permComputer: 'yes',
    model0x0: 'openai/gpt-4.1',
    defaultModel: 'openai/gpt-4.1',
    maxDailyTokens: String(DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailyTokens),
    maxDailyTurns: String(DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailyTurns),
    maxDailySearches: String(DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailySearches),
    maxDailyBrowserPages: String(DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailyBrowserPages),
    maxBrowserMinutesPerTurn: String(DEFAULT_BOT_ACCOUNT_QUOTAS.maxBrowserMinutesPerTurn),
    maxActiveSchedules: String(DEFAULT_BOT_ACCOUNT_QUOTAS.maxActiveSchedules),
    minScheduleIntervalSec: String(DEFAULT_BOT_ACCOUNT_QUOTAS.minScheduleIntervalSec),
    returnTo: `/console/users/${aliceId}`,
  }).toString();
  const aliceFormRes = await sendHttp(server.port, 'POST', `/admin/users/${aliceId}/personal-bots`, aliceFormAttempt, {
    Origin: origin,
    Cookie: adminWeb.cookie,
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(aliceFormRes.status, 403, aliceFormRes.text);

  const alicePolicyPath = `/api/v1/admin/bot-accounts/${aliceId}`;
  const basePermissions = { search: true, browser: false, schedules: false, connectors: false };
  const setAlicePolicy = (expectedRevision, connectorPermissions = {}) =>
    sendHttp(server.port, 'POST', alicePolicyPath, {
      nodeId,
      status: 'enabled',
      canCreate: true,
      limit: 2,
      allowedModels: ['openai/gpt-4.1'],
      defaultModel: 'openai/gpt-4.1',
      permissions: { ...basePermissions, ...connectorPermissions },
      quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
      expectedRevision,
    }, adminWeb.headers);

  for (const field of ['enterpriseConnectors', 'intranetConnectors']) {
    const invalid = await setAlicePolicy(0, { [field]: 1 });
    assert.equal(invalid.status, 400, invalid.text);
  }
  const aliceNormal = await setAlicePolicy(0);
  assert.equal(aliceNormal.status, 200, aliceNormal.text);
  assert.deepEqual(aliceNormal.json.policy.permissions, basePermissions);

  const aliceConnectorForm = new URLSearchParams(aliceFormAttempt);
  aliceConnectorForm.delete('permComputer');
  aliceConnectorForm.set('expectedRevision', '1');
  aliceConnectorForm.set('permEnterpriseConnectors', 'yes');
  aliceConnectorForm.set('permIntranetConnectors', 'yes');
  const aliceConnectorSave = await sendHttp(server.port, 'POST', `/admin/users/${aliceId}/personal-bots`, aliceConnectorForm.toString(), {
    Origin: origin,
    Cookie: adminWeb.cookie,
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(aliceConnectorSave.status, 303, aliceConnectorSave.text);
  const aliceGrantedPermissions = { ...basePermissions, enterpriseConnectors: true, intranetConnectors: true };
  const alicePolicy = await sendHttp(server.port, 'GET', alicePolicyPath, undefined, adminWeb.headers);
  assert.equal(alicePolicy.status, 200, alicePolicy.text);
  assert.deepEqual(alicePolicy.json.policy.permissions, aliceGrantedPermissions);

  const alicePolicyPage = await sendHttp(server.port, 'GET', `/console/users/${aliceId}`, undefined, adminWeb.headers);
  assert.equal(alicePolicyPage.status, 200, alicePolicyPage.text);
  assert.match(alicePolicyPage.text, /name="permEnterpriseConnectors" value="yes" checked>/);
  assert.match(alicePolicyPage.text, /name="permIntranetConnectors" value="yes" checked>/);

  const botsPage = await sendHttp(server.port, 'GET', '/console/bots', undefined, adminWeb.headers);
  assert.equal(botsPage.status, 200, botsPage.text);
  for (const capability of ['GitLab', 'CTeam', 'Obsidian', '企业连接器', '内网连接器']) {
    assert.ok(botsPage.text.includes(`<li>${capability}</li>`));
  }

  // 4. Admin account CAN enable permissions.computer = true (both root and bobadmin)
  const rootEnable = await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${adminWeb.accountId}`, {
    nodeId,
    status: 'enabled',
    canCreate: true,
    limit: 3,
    allowedModels: ['openai/gpt-4.1'],
    defaultModel: 'openai/gpt-4.1',
    permissions: {
      search: true,
      browser: false,
      schedules: true,
      connectors: false,
      computer: true,
    },
    quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
    expectedRevision: 0,
  }, adminWeb.headers);
  assert.equal(rootEnable.status, 200, rootEnable.text);
  assert.equal(rootEnable.json.policy.permissions.computer, true);

  const bobEnable = await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${bobAdminId}`, {
    nodeId,
    status: 'enabled',
    canCreate: true,
    limit: 2,
    allowedModels: ['openai/gpt-4.1'],
    defaultModel: 'openai/gpt-4.1',
    permissions: {
      search: true,
      browser: false,
      schedules: true,
      connectors: false,
      computer: true,
    },
    quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
    expectedRevision: 0,
  }, adminWeb.headers);
  assert.equal(bobEnable.status, 200, bobEnable.text);
  assert.equal(bobEnable.json.policy.permissions.computer, true);

  // Poll signed BotNodePolicySnapshot and verify signature + exact projection compatibility
  const keysRes = await sendHttp(server.port, 'GET', PLATFORM_TRUST_KEYS_PATH);
  assert.equal(keysRes.status, 200);
  const trust = bootstrapTrust(keysRes.json, { issuer: keysRes.json.keyset.issuer, verify: verifyEd25519 });
  assert.equal(trust.ok, true);
  const keyset = trustEffectiveKeyset(trust.value, { now, lastTrustedNow: now, trusted: true });

  async function pollLatestPolicy(afterCursor) {
    let cursor = afterCursor;
    let latestPolicy = null;
    let restrictionPendingRevision = null;
    for (let i = 0; i < 12; i++) {
      const pollRes = await botNodeRequest(server.port, 'GET', PLATFORM_BOT_NODE_CONTROL_PATH, {
        nodeId,
        nodeKey,
        poll: { afterCursor: cursor, reconcileOperationIds: [], waitMs: 0 },
      });
      assert.equal(pollRes.status, 200, pollRes.text);
      const parsed = parseBotNodeControlPollResponse(pollRes.json);
      assert.ok(parsed, 'control poll response must parse cleanly');
      if (parsed.deliveries.length === 0) break;
      const d = parsed.deliveries[0];
      restrictionPendingRevision = parsed.restrictionPendingRevision;
      if (d.snapshot) {
        const verified = verifyBotSigned(d.snapshot, {
          purpose: 'bot-policy',
          issuer: keysRes.json.keyset.issuer,
          audience: { kind: 'bot-node', nodeId },
          keyset,
          time: { now, lastTrustedNow: now, trusted: true },
          verify: verifyEd25519,
        });
        assert.equal(verified.ok, true, 'signed policy snapshot must verify');
        latestPolicy = verified.value.payload;
      }
      const ackFields = {
        operationId: d.operationId,
        status: 'applied',
        resultRevision: d.desiredRevision,
        controlCursor: d.cursor,
        error: null,
      };
      const ackRes = await botNodeRequest(server.port, 'POST', PLATFORM_BOT_NODE_CONTROL_ACKS_PATH, {
        nodeId,
        nodeKey,
        body: {
          ...ackFields,
          resultDigest: createHash('sha256').update(botNodeControlAckDigestBytes(nodeId, d.desiredRevision, ackFields)).digest('hex'),
        },
      });
      assert.equal(ackRes.status, 200, ackRes.text);
      cursor = d.cursor;
    }
    assert.ok(latestPolicy, 'expected at least one policy snapshot delivery');
    return { cursor, policy: latestPolicy, restrictionPendingRevision };
  }

  const snap1 = await pollLatestPolicy(0);
  const aliceSnap1 = snap1.policy.accountPolicies.find(a => a.accountId === aliceId);
  const rootSnap1 = snap1.policy.accountPolicies.find(a => a.accountId === adminWeb.accountId);
  const bobSnap1 = snap1.policy.accountPolicies.find(a => a.accountId === bobAdminId);
  assert.ok(aliceSnap1 && rootSnap1 && bobSnap1);
  assert.deepEqual(aliceSnap1.permissions, aliceGrantedPermissions);
  assert.equal(rootSnap1.permissions.computer, true);
  assert.equal(bobSnap1.permissions.computer, true);

  // 5. Turning permissions.computer OFF for root advances policyRevision and omits `computer` key
  const rootDisable = await sendHttp(server.port, 'POST', `/api/v1/admin/bot-accounts/${adminWeb.accountId}`, {
    nodeId,
    status: 'enabled',
    canCreate: true,
    limit: 3,
    allowedModels: ['openai/gpt-4.1'],
    defaultModel: 'openai/gpt-4.1',
    permissions: {
      search: true,
      browser: false,
      schedules: true,
      connectors: false,
      computer: false,
    },
    quotas: { ...DEFAULT_BOT_ACCOUNT_QUOTAS },
    expectedRevision: 1,
  }, adminWeb.headers);
  assert.equal(rootDisable.status, 200, rootDisable.text);
  assert.equal(Object.hasOwn(rootDisable.json.policy.permissions, 'computer'), false);

  const snap2 = await pollLatestPolicy(snap1.cursor);
  assert.ok(snap2.policy.policyRevision > snap1.policy.policyRevision);
  const rootSnap2 = snap2.policy.accountPolicies.find(a => a.accountId === adminWeb.accountId);
  assert.equal(Object.hasOwn(rootSnap2.permissions, 'computer'), false);

  // 6. Demoting bobadmin from admin -> user automatically strips computer from signed policy snapshot
  const demoteRes = await sendHttp(server.port, 'POST', '/api/v1/admin/control-operations', {
    operationId: platformId('op_'),
    type: 'user.role.set',
    expectedRevision: 2,
    payload: { accountId: bobAdminId, role: 'user' },
  }, adminWeb.headers);
  assert.equal(demoteRes.status, 200, demoteRes.text);

  const snap3 = await pollLatestPolicy(snap2.cursor);
  const bobSnap3 = snap3.policy.accountPolicies.find(a => a.accountId === bobAdminId);
  assert.ok(bobSnap3);
  assert.equal(Object.hasOwn(bobSnap3.permissions, 'computer'), false);

  const enterpriseOff = await setAlicePolicy(2, { enterpriseConnectors: false, intranetConnectors: true });
  assert.equal(enterpriseOff.status, 200, enterpriseOff.text);
  const intranetOnly = { ...basePermissions, intranetConnectors: true };
  assert.deepEqual(enterpriseOff.json.policy.permissions, intranetOnly);
  const snap4 = await pollLatestPolicy(snap3.cursor);
  assert.equal(snap4.restrictionPendingRevision, snap4.policy.policyRevision);
  assert.deepEqual(snap4.policy.accountPolicies.find(a => a.accountId === aliceId)?.permissions, intranetOnly);

  const intranetOff = await setAlicePolicy(3);
  assert.equal(intranetOff.status, 200, intranetOff.text);
  assert.deepEqual(intranetOff.json.policy.permissions, basePermissions);
  const snap5 = await pollLatestPolicy(snap4.cursor);
  assert.equal(snap5.restrictionPendingRevision, snap5.policy.policyRevision);
  assert.deepEqual(snap5.policy.accountPolicies.find(a => a.accountId === aliceId)?.permissions, basePermissions);

  const reportDisabled = await reportCapabilities(3, { ...fullCapabilities, obsidianConnector: false });
  assert.equal(reportDisabled.status, 200, reportDisabled.text);
  const disabledCapabilityPage = await sendHttp(server.port, 'GET', `/console/users/${aliceId}`, undefined, adminWeb.headers);
  assert.equal(disabledCapabilityPage.status, 200, disabledCapabilityPage.text);
  assert.ok(disabledCapabilityPage.text.includes('Obsidian 连接器：未启用'));

  const snap6 = await pollLatestPolicy(snap5.cursor);
  const legacyAgain = await reportCapabilities(4, { computer: true });
  assert.equal(legacyAgain.status, 200, legacyAgain.text);
  const newGrants = await setAlicePolicy(4, { enterpriseConnectors: true, intranetConnectors: true });
  assert.equal(newGrants.status, 200, newGrants.text);
  assert.deepEqual(newGrants.json.policy.permissions, aliceGrantedPermissions);
  const snap7 = await pollLatestPolicy(snap6.cursor);
  assert.deepEqual(snap7.policy.accountPolicies.find(a => a.accountId === aliceId)?.permissions, basePermissions);
  const upgraded = await reportCapabilities(5, { cteamConnector: true });
  assert.equal(upgraded.status, 200, upgraded.text);
  const snap8 = await pollLatestPolicy(snap7.cursor);
  assert.deepEqual(snap8.policy.accountPolicies.find(a => a.accountId === aliceId)?.permissions, aliceGrantedPermissions);

  // An explicit false means the node understands these keys but has no ready connector.
  const notReady = await reportCapabilities(6, { cteamConnector: false });
  assert.equal(notReady.status, 200, notReady.text);
  const snap9 = await pollLatestPolicy(snap8.cursor);
  assert.deepEqual(snap9.policy.accountPolicies.find(a => a.accountId === aliceId)?.permissions, aliceGrantedPermissions);
});

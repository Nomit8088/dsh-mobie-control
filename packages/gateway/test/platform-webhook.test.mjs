import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign as edSign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  PLATFORM_APP_PUSH_WEBHOOKS_PATH, PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH,
  PLATFORM_BRIDGE_PUSH_EVENTS_PATH, PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH,
  PLATFORM_PUSH_CAPABILITIES_PATH, PLATFORM_PUSH_CAPABILITIES_VERSION, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER,
  PLATFORM_WEB_WEBHOOKS_PATH, PUSH_CAPABILITY, makePushEventId, platformCanonicalJson, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { PlatformSigning, ed25519Fingerprint } from '../src/platform-signing.ts';
import { startPlatform, platformServices } from '../src/platform-server.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { createSecureWebhookTransport, isPublicUnicastIp, maskWebhookUrl, parseWebhookUrl } from '../src/platform-webhook-net.ts';
import { buildWebhookRequest, evaluateWebhookResponse } from '../src/platform-webhook-format.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../src/platform-control-test-capability.ts';

const origin = 'https://platform.example.com';
const hostHeader = 'platform.example.com';
const digest = value => createHash('sha256').update(value).digest('hex');

function identityKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  return { raw, privateKey, fingerprint: ed25519Fingerprint(raw) };
}

function controlAckResultDigest(hostId, delivery, ack) {
  return digest(platformCanonicalJson({
    hostId, desiredRevision: delivery.desiredRevision, operationId: ack.operationId,
    status: ack.status, resultRevision: ack.resultRevision, controlCursor: ack.controlCursor, error: ack.error,
  }));
}

async function rawCall(port, method, path, body, headers = {}) {
  return await new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : platformCanonicalJson(body);
    const req = httpRequest({
      host: '127.0.0.1', port, method, path,
      headers: {
        host: hostHeader,
        ...(payload !== undefined && !headers['content-type'] ? { 'content-type': 'application/json; charset=utf-8' } : {}),
        ...(payload !== undefined ? { 'content-length': String(Buffer.byteLength(payload)) } : {}),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
        json() { return JSON.parse(this.text); },
      }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function eventually(predicate, label, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(25);
  }
  assert.fail(`timed out waiting for ${label}`);
}

test('SSRF URL validator and IP filter enforce strict public HTTPS boundaries', async () => {
  for (const good of [
    'https://open.feishu.cn/open-apis/bot/v2/hook/secret-id-123456',
    'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc-123',
    'https://oapi.dingtalk.com/robot/send?access_token=tok123',
    'https://api.day.app/myDeviceKey1234',
    'https://gotify.example.org:8443/message',
    'https://hooks.example.com:9443/notify',
  ]) {
    assert.ok(parseWebhookUrl(good), `expected valid URL: ${good}`);
  }

  for (const bad of [
    'http://open.feishu.cn/open-apis/bot/v2/hook/abc',
    'https://user:pass@open.feishu.cn/hook',
    'https://open.feishu.cn/hook#frag',
    'https://127.0.0.1/hook',
    'https://[::1]/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.1/hook',
    'https://100.64.0.1/hook',
    'https://localhost/hook',
    'https://service.localhost/hook',
    'https://printer.local/hook',
    'https://db.internal/hook',
    'https://node.tail123.ts.net/hook',
    'https://hooks.example.com:22/hook',
    'https://hooks.example.com:80/hook',
    'https://hooks.example.com:3306/hook',
    'https://hooks.example.com:6379/hook',
    'https://hooks.example.com:5432/hook',
    'https://2130706433/hook',
  ]) {
    assert.equal(parseWebhookUrl(bad), null, `expected blocked URL: ${bad}`);
  }

  for (const pub of ['1.1.1.1', '8.8.8.8', '183.2.172.185', '2606:4700:4700::1111', '2400:3200::1']) {
    assert.equal(isPublicUnicastIp(pub), true, `expected public IP: ${pub}`);
  }
  for (const priv of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.0.1.1',
    '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '192.0.2.1',
    '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:10.0.0.1',
    '64:ff9b::1.1.1.1', 'fc00::1', 'fd7a:115c:a1e0::1', 'fe80::1', 'ff02::1',
    '2001:db8::1', '2001::1', '2002:0808:0808::1',
  ]) {
    assert.equal(isPublicUnicastIp(priv), false, `expected blocked IP: ${priv}`);
  }

  // DNS rebinding / mixed-record protection: if ANY resolved record is non-public, fail closed before dialing.
  const transport = createSecureWebhookTransport({
    resolve: async () => [
      { address: '1.1.1.1', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ],
  });
  const blocked = await transport.send({
    url: 'https://hooks.example.com/notify',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }, new AbortController().signal);
  assert.deepEqual(blocked, { ok: false, errorCode: 'ssrf_blocked' });

  // Masking hides hook tokens and query values
  assert.equal(
    maskWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abcdef1234567890'),
    'https://open.feishu.cn/open-apis/bot/v2/hook/****7890',
  );
  assert.equal(
    maskWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=super-secret-key'),
    'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=****',
  );
});

test('all six webhook formatters sign properly and leak zero session content', () => {
  const now = 1_790_000_000_000;
  const ctx = {
    kind: 'approval/request',
    hostId: `h_${'a'.repeat(32)}`,
    hostDisplayName: '书房 PC',
    occurredAt: now,
    expiresAt: now + 60_000,
    deliveryId: `wd_${'x'.repeat(32)}`,
  };

  // Feishu
  const feishu = buildWebhookRequest('feishu', 'https://open.feishu.cn/open-apis/bot/v2/hook/abc', 'feishu-sec', ctx, now);
  const feishuJson = JSON.parse(feishu.body);
  assert.equal(feishuJson.msg_type, 'text');
  assert.equal(feishuJson.timestamp, String(Math.floor(now / 1000)));
  assert.equal(feishuJson.sign, createHmac('sha256', `${feishuJson.timestamp}\nfeishu-sec`).digest('base64'));
  assert.ok(feishuJson.content.text.includes('书房 PC'));
  assert.ok(feishuJson.content.text.includes('待审批提醒'));
  assert.equal(evaluateWebhookResponse('feishu', { ok: true, status: 200, body: '{"code":0}' }).outcome, 'accepted');
  assert.equal(evaluateWebhookResponse('feishu', { ok: true, status: 200, body: '{"code":19021}' }).errorCode, 'provider_rejected');

  // WeCom
  const wecom = buildWebhookRequest('wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k', null, ctx, now);
  assert.equal(JSON.parse(wecom.body).msgtype, 'text');
  assert.equal(evaluateWebhookResponse('wecom', { ok: true, status: 200, body: '{"errcode":0}' }).outcome, 'accepted');
  assert.equal(evaluateWebhookResponse('wecom', { ok: true, status: 200, body: '{"errcode":93000}' }).errorCode, 'provider_rejected');

  // DingTalk
  const ding = buildWebhookRequest('dingtalk', 'https://oapi.dingtalk.com/robot/send?access_token=t', 'dt-sec', ctx, now);
  const dingUrl = new URL(ding.url);
  assert.equal(dingUrl.searchParams.get('timestamp'), String(now));
  assert.equal(dingUrl.searchParams.get('sign'), createHmac('sha256', 'dt-sec').update(`${now}\ndt-sec`).digest('base64'));
  assert.equal(evaluateWebhookResponse('dingtalk', { ok: true, status: 200, body: '{"errcode":0}' }).outcome, 'accepted');
  assert.equal(evaluateWebhookResponse('dingtalk', { ok: true, status: 200, body: '{"errcode":310000}' }).errorCode, 'provider_rejected');

  // Bark
  const bark = buildWebhookRequest('bark', 'https://api.day.app/devkey1234', 'bark-tok', ctx, now);
  assert.equal(bark.headers.authorization, 'Bearer bark-tok');
  assert.equal(JSON.parse(bark.body).level, 'timeSensitive');
  assert.equal(evaluateWebhookResponse('bark', { ok: true, status: 200, body: '{"code":200}' }).outcome, 'accepted');
  assert.equal(evaluateWebhookResponse('bark', { ok: true, status: 200, body: '{"code":400}' }).errorCode, 'provider_rejected');

  // Gotify
  const gotify = buildWebhookRequest('gotify', 'https://gotify.example.org/message', 'gotify-app-token', ctx, now);
  assert.equal(gotify.headers['x-gotify-key'], 'gotify-app-token');
  assert.equal(JSON.parse(gotify.body).priority, 8);
  assert.equal(evaluateWebhookResponse('gotify', { ok: true, status: 200, body: '{"id":1}' }).outcome, 'accepted');

  // Generic
  const generic = buildWebhookRequest('generic', 'https://hooks.example.org/cetus', 'gen-sec', ctx, now);
  assert.equal(generic.headers['x-cetus-event'], 'approval/request');
  assert.equal(generic.headers['x-cetus-delivery'], ctx.deliveryId);
  const ts = generic.headers['x-cetus-timestamp'];
  assert.equal(
    generic.headers['x-cetus-signature-256'],
    `sha256=${createHmac('sha256', 'gen-sec').update(`${ts}.${generic.body}`).digest('hex')}`,
  );
  const genericJson = JSON.parse(generic.body);
  assert.deepEqual(Object.keys(genericJson).sort(), ['event', 'expiresAt', 'host', 'occurredAt', 'schemaVersion', 'summary', 'title']);

  // Redirect & retry classifications
  assert.deepEqual(evaluateWebhookResponse('generic', { ok: false, errorCode: 'redirect_blocked', status: 302 }),
    { outcome: 'failed', errorCode: 'redirect_blocked', httpStatus: 302, retryAfterMs: undefined });
  assert.equal(evaluateWebhookResponse('generic', { ok: true, status: 503, body: '' }).outcome, 'retry');
  assert.equal(evaluateWebhookResponse('generic', { ok: true, status: 429, body: '', retryAfterMs: 45_000 }).retryAfterMs, 45_000);
});

test('webhook push bridge works without FCM: CRUD, test send, online suppression, revoke, retry, and circuit breaker', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-webhook-'));
  let live, initStore;
  t.after(async () => {
    try { initStore?.close(); await live?.close(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  const dbPath = join(root, 'authority', 'platform.sqlite');
  const witnessPath = join(root, 'witness', 'witness.sqlite');
  const signingKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });

  let wall = 1_790_000_000_000;
  let mono = 10_000;
  const clock = { wall: () => wall, monotonic: () => mono };
  const bridgeKey = identityKey();
  const hostId = `h_${bridgeKey.fingerprint.slice(0, 32)}`;
  const pin = { hostId, publicKey: bridgeKey.raw };
  const fixture = verifyPlatformControlFixtures([pin], [{
    ...pin,
    signature: edSign(null, platformControlFixtureBytes(pin), bridgeKey.privateKey).toString('base64url'),
  }]);

  initStore = new PlatformStore({ dbPath, witnessPath, origin, initialize: true, clock });
  new PlatformSigning(initStore, signingKey).initialize();
  const { auth } = platformServices(initStore, fixture);
  const adminBoot = auth.bootstrap('admin', 'Admin User');
  await auth.completeCredential(adminBoot.token, 'AdminPass#1234', 'test', 'activate');
  const adminAccountId = adminBoot.account.accountId;
  const adminSession = auth.openWeb(await auth.authenticate('admin', 'AdminPass#1234', 'test'));
  const userAccount = auth.createAccount(adminSession.principal,
    { username: 'alice', displayName: 'Alice', role: 'user', requestId: `op_${randomBytes(16).toString('base64url')}` });
  await auth.completeCredential(userAccount.token, 'AlicePass#1234', 'test', 'activate');
  initStore.close();
  initStore = undefined;

  const deliveries = [];
  const nextResponses = [];
  const webhookTransport = {
    async send(req) {
      deliveries.push(req);
      const next = nextResponses.shift();
      return next ? next(req) : { ok: true, status: 200, body: '{"code":0}' };
    },
  };

  // Start WITHOUT pushProvider (no FCM!) — webhook push is enabled by default.
  live = await startPlatform({
    dbPath, witnessPath, origin, signingKey, port: 0, clock, fixture,
    webhookPush: { enabled: true, transport: webhookTransport },
  });

  const call = (method, path, body, headers) => rawCall(live.port, method, path, body, headers);

  // 1. Capabilities negotiation: legacy v1 returns empty; v2 returns push/v1 + webhook
  assert.deepEqual((await call('GET', PLATFORM_PUSH_CAPABILITIES_PATH)).json(), {
    schemaVersion: 1, capabilities: [], providers: [],
  });
  assert.deepEqual((await call('GET', PLATFORM_PUSH_CAPABILITIES_PATH, undefined, {
    [PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER]: PLATFORM_PUSH_CAPABILITIES_VERSION,
  })).json(), {
    schemaVersion: 1, capabilities: [PUSH_CAPABILITY], providers: ['webhook'],
  });

  // 2. Web login for admin and alice
  async function webLogin(username, password) {
    const csrfRes = await call('GET', '/api/v1/auth/web-csrf');
    const preCookie = csrfRes.headers['set-cookie'][0].split(';')[0];
    const loginRes = await call('POST', '/api/v1/auth/login', { clientType: 'web', username, password }, {
      origin, cookie: preCookie, 'x-csrf-token': csrfRes.json().csrf,
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers['set-cookie'][0].split(';')[0];
    const sessionCsrf = (await call('GET', '/api/v1/auth/web-csrf', undefined, { cookie })).json().csrf;
    return { cookie, csrf: sessionCsrf };
  }
  const adminWeb = await webLogin('admin', 'AdminPass#1234');
  const aliceWeb = await webLogin('alice', 'AlicePass#1234');

  // 3. Register and approve a Bridge host + enable admin as member
  async function hostPost(path, payload, extraHeaders = {}) {
    const bodyDigest = digest(platformCanonicalJson(payload));
    const ch = (await call('POST', '/api/v1/auth/challenges', {
      path, bodyDigest, deviceId: null, publicKey: path === '/api/v1/bridge/registrations' ? bridgeKey.raw : null, hostId, registrationId: null,
    })).json();
    const env = { schemaVersion: 1, purpose: 'host-proof', issuer: hostId, audience: ch.audience, kid: bridgeKey.fingerprint,
      payload: { schemaVersion: 1, keyFingerprint: bridgeKey.fingerprint, challenge: ch } };
    const sig = edSign(null, platformSigningBytes(env), bridgeKey.privateKey).toString('base64url');
    const proof = Buffer.from(platformCanonicalJson({ ...env, signature: sig })).toString('base64url');
    const idHdr = Buffer.from(platformCanonicalJson({
      deviceId: null, publicKey: path === '/api/v1/bridge/registrations' ? bridgeKey.raw : null, hostId, registrationId: null,
    })).toString('base64url');
    return await call('POST', path, payload, { 'x-platform-proof': proof, 'x-platform-identity': idHdr, ...extraHeaders });
  }
  async function hostPoll(afterCursor) {
    const poll = { afterCursor, waitMs: 0, reconcileOperationIds: [] };
    const bodyDigest = digest(platformCanonicalJson(poll));
    const ch = (await call('POST', '/api/v1/auth/challenges', {
      path: '/api/v1/bridge/control', bodyDigest, deviceId: null, publicKey: null, hostId, registrationId: null,
    })).json();
    const env = { schemaVersion: 1, purpose: 'host-proof', issuer: hostId, audience: ch.audience, kid: bridgeKey.fingerprint,
      payload: { schemaVersion: 1, keyFingerprint: bridgeKey.fingerprint, challenge: ch } };
    const sig = edSign(null, platformSigningBytes(env), bridgeKey.privateKey).toString('base64url');
    const proof = Buffer.from(platformCanonicalJson({ ...env, signature: sig })).toString('base64url');
    const idHdr = Buffer.from(platformCanonicalJson({ deviceId: null, publicKey: null, hostId, registrationId: null })).toString('base64url');
    const pollHdr = Buffer.from(platformCanonicalJson(poll)).toString('base64url');
    return (await call('GET', '/api/v1/bridge/control', undefined, {
      'x-platform-proof': proof, 'x-platform-identity': idHdr, 'x-platform-poll': pollHdr,
    })).json();
  }
  let cursor = 0;
  async function applyOp(type, payload, expectedRevision) {
    const op = (await call('POST', '/api/v1/admin/control-operations', {
      operationId: `op_${randomBytes(16).toString('base64url')}`, type, expectedRevision, payload: { hostId, ...payload },
    }, { origin, cookie: adminWeb.cookie, 'x-csrf-token': adminWeb.csrf })).json();
    const [delivery] = (await hostPoll(cursor)).deliveries;
    assert.equal(delivery.operationId, op.operationId);
    const ack = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    assert.equal((await hostPost('/api/v1/bridge/control-acks', { ...ack, resultDigest: controlAckResultDigest(hostId, delivery, ack) })).status, 200);
    cursor = delivery.cursor;
  }

  assert.equal((await hostPost('/api/v1/bridge/registrations', {
    hostId, publicKey: bridgeKey.raw, displayName: '工作室 Mac', description: 'test', osVersion: 'macOS', dshVersion: '0.4.0-rc.1', bridgeVersion: '0.2.0',
  })).status, 202);
  assert.equal((await call('POST', '/api/v1/admin/control-operations', {
    operationId: `op_${randomBytes(16).toString('base64url')}`, type: 'instance.approval.set', expectedRevision: 0, payload: { hostId, approved: true },
  }, { origin, cookie: adminWeb.cookie, 'x-csrf-token': adminWeb.csrf })).status, 200);
  await applyOp('instance.mode.set', { mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  await applyOp('instance.member.set', { accountId: adminAccountId, status: 'enabled' }, 2);

  // 4. Web API CRUD + SSRF rejection + account isolation + HTML page render
  const badUrlRes = await call('POST', PLATFORM_WEB_WEBHOOKS_PATH, {
    schemaVersion: 1, webhookId: null, name: 'Bad', channel: 'feishu',
    url: 'https://127.0.0.1/hook', secret: null, clearSecret: false, enabled: true,
    hostIds: [], kinds: ['approval/request'], whenOfflineOnly: true, cooldownSeconds: 0,
  }, { origin, cookie: adminWeb.cookie, 'x-csrf-token': adminWeb.csrf });
  assert.equal(badUrlRes.status, 400);

  const created = (await call('POST', PLATFORM_WEB_WEBHOOKS_PATH, {
    schemaVersion: 1, webhookId: null, name: '飞书审批提醒', channel: 'feishu',
    url: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-9988', secret: 'top-secret-sign', clearSecret: false,
    enabled: true, hostIds: [hostId], kinds: ['approval/request', 'question/request'], whenOfflineOnly: true, cooldownSeconds: 0,
  }, { origin, cookie: adminWeb.cookie, 'x-csrf-token': adminWeb.csrf })).json();
  const whId = created.webhook.webhookId;
  assert.equal(created.webhook.urlMask, 'https://open.feishu.cn/open-apis/bot/v2/hook/****9988');
  assert.equal(created.webhook.hasSecret, true);
  assert.equal(JSON.stringify(created).includes('secret-token-9988'), false);
  assert.equal(JSON.stringify(created).includes('top-secret-sign'), false);

  // Alice cannot see, edit, delete, or test Admin's webhook
  assert.equal((await call('GET', PLATFORM_WEB_WEBHOOKS_PATH, undefined, { cookie: aliceWeb.cookie })).json().webhooks.length, 0);
  assert.equal((await call('POST', `${PLATFORM_WEB_WEBHOOKS_PATH}/${whId}/delete`, {}, {
    origin, cookie: aliceWeb.cookie, 'x-csrf-token': aliceWeb.csrf,
  })).status, 404);

  // HTML page /me/webhooks renders cleanly without leaking raw URL/secret
  const htmlPage = await call('GET', '/me/webhooks', undefined, { cookie: adminWeb.cookie });
  assert.equal(htmlPage.status, 200);
  assert.ok(htmlPage.text.includes('飞书审批提醒'));
  assert.ok(htmlPage.text.includes('****9988'));
  assert.equal(htmlPage.text.includes('secret-token-9988'), false);

  // 5. Test send endpoint
  const testRes = (await call('POST', `${PLATFORM_WEB_WEBHOOKS_PATH}/${whId}/test`, {}, {
    origin, cookie: adminWeb.cookie, 'x-csrf-token': adminWeb.csrf,
  })).json();
  assert.equal(testRes.ok, true);
  assert.equal(testRes.httpStatus, 200);
  assert.equal(deliveries.length, 1);
  assert.ok(deliveries[0].body.includes('工作室 Mac'));
  assert.ok(deliveries[0].body.includes('测试'));

  // 6. App proof API: list + create + delete
  const phoneKey = identityKey();
  const deviceId = `d_${phoneKey.fingerprint.slice(0, 32)}`;
  async function appProofCall(method, path, body, token, publicKey = null) {
    const bodyDigest = digest(method === 'GET' ? '' : platformCanonicalJson(body));
    const ch = (await call('POST', '/api/v1/auth/challenges', {
      path, bodyDigest, deviceId, publicKey, hostId: null, registrationId: null,
    }, token ? { authorization: `Bearer ${token}` } : {})).json();
    const env = { schemaVersion: 1, purpose: 'app-proof', issuer: deviceId, audience: ch.audience, kid: phoneKey.fingerprint,
      payload: { schemaVersion: 1, keyFingerprint: phoneKey.fingerprint, challenge: ch } };
    const sig = edSign(null, platformSigningBytes(env), phoneKey.privateKey).toString('base64url');
    const proof = Buffer.from(platformCanonicalJson({ ...env, signature: sig })).toString('base64url');
    const idHdr = Buffer.from(platformCanonicalJson({ deviceId, publicKey, hostId: null, registrationId: null })).toString('base64url');
    return await call(method, path, method === 'GET' ? undefined : body, {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-platform-proof': proof, 'x-platform-identity': idHdr,
    });
  }
  const appLogin = (await appProofCall('POST', '/api/v1/auth/login', {
    clientType: 'app', username: 'admin', password: 'AdminPass#1234',
  }, null, phoneKey.raw)).json();
  const appList = (await appProofCall('GET', PLATFORM_APP_PUSH_WEBHOOKS_PATH, null, appLogin.accessToken)).json();
  assert.equal(appList.webhooks.length, 1);
  assert.equal(appList.webhooks[0].webhookId, whId);
  const appSaved = (await appProofCall('POST', PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, {
    schemaVersion: 1, webhookId: null, name: 'Bark 备用', channel: 'bark',
    url: 'https://api.day.app/barkkey123456', secret: null, clearSecret: false,
    enabled: true, hostIds: [], kinds: ['approval/request'], whenOfflineOnly: false, cooldownSeconds: 0,
  }, appLogin.accessToken)).json();
  const barkId = appSaved.webhook.webhookId;
  assert.equal((await appProofCall('POST', PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH, { schemaVersion: 1, webhookId: barkId }, appLogin.accessToken)).status, 200);
  assert.equal((await appProofCall('POST', PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH, { schemaVersion: 1, webhookId: barkId }, appLogin.accessToken)).json().deleted, true);

  // 7. End-to-end Bridge v2 event dispatch: online suppression -> offline delivery -> zero content leak
  const v2Hdr = { [PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER]: PLATFORM_PUSH_CAPABILITIES_VERSION };
  const roster = (await hostPost(PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH, { schemaVersion: 1, kind: 'approval/request' }, v2Hdr)).json();
  assert.deepEqual(roster.recipients, []);
  assert.deepEqual(roster.accountRecipients, [{ accountId: adminAccountId }]);

  // Online=true suppresses whenOfflineOnly webhook
  const onlineEventId = await makePushEventId(hostId, 'approval/request', 'secret-session-name', 'pending-online-1');
  const onlinePub = (await hostPost(PLATFORM_BRIDGE_PUSH_EVENTS_PATH, {
    schemaVersion: 1, action: 'publish', requestId: randomUUID(), eventId: onlineEventId,
    kind: 'approval/request', sessionId: 'secret-session-name', pendingId: 'pending-online-1',
    occurredAt: wall, expiresAt: wall + 120_000,
    authorization: {
      revision: 1, policyRevision: roster.policyRevision, aclRevision: 1, checkedAt: wall, expiresAt: wall + 30_000,
      subscriptionIds: [], accountAuthorizations: [{ accountId: adminAccountId, online: true }],
    },
  })).json();
  assert.equal(onlinePub.queued, 0);

  // Offline=false delivers via webhook and retries on transient 503
  nextResponses.push(() => ({ ok: true, status: 503, body: 'unavailable' }));
  nextResponses.push(() => ({ ok: true, status: 200, body: '{"code":0}' }));
  const beforeCount = deliveries.length;
  const offlineEventId = await makePushEventId(hostId, 'approval/request', 'super-secret-session', 'pending-offline-1');
  const offlinePub = (await hostPost(PLATFORM_BRIDGE_PUSH_EVENTS_PATH, {
    schemaVersion: 1, action: 'publish', requestId: randomUUID(), eventId: offlineEventId,
    kind: 'approval/request', sessionId: 'super-secret-session', pendingId: 'pending-offline-1',
    occurredAt: wall, expiresAt: wall + 120_000,
    authorization: {
      revision: 1, policyRevision: roster.policyRevision, aclRevision: 1, checkedAt: wall, expiresAt: wall + 30_000,
      subscriptionIds: [], accountAuthorizations: [{ accountId: adminAccountId, online: false }],
    },
  })).json();
  assert.equal(offlinePub.queued, 1);
  await eventually(() => deliveries.length >= beforeCount + 1, 'initial webhook attempt');
  wall += 3_000;
  mono += 3_000;
  await eventually(() => deliveries.length >= beforeCount + 2, 'retry webhook attempt');
  const deliveredBody = deliveries[beforeCount + 1].body;
  assert.ok(deliveredBody.includes('工作室 Mac'));
  assert.ok(deliveredBody.includes('待审批提醒'));
  assert.equal(deliveredBody.includes('super-secret-session'), false);
  assert.equal(deliveredBody.includes('pending-offline-1'), false);

  // 8. Circuit breaker trips after 5 permanent failures and resets on successful manual test
  for (let i = 0; i < 5; i++) {
    nextResponses.push(() => ({ ok: true, status: 400, body: 'bad' }));
    const evId = await makePushEventId(hostId, 'question/request', 's-cb', `cb-${i}`);
    await hostPost(PLATFORM_BRIDGE_PUSH_EVENTS_PATH, {
      schemaVersion: 1, action: 'publish', requestId: randomUUID(), eventId: evId,
      kind: 'question/request', sessionId: 's-cb', pendingId: `cb-${i}`,
      occurredAt: wall, expiresAt: wall + 120_000,
      authorization: {
        revision: 1, policyRevision: roster.policyRevision, aclRevision: 1, checkedAt: wall, expiresAt: wall + 30_000,
        subscriptionIds: [], accountAuthorizations: [{ accountId: adminAccountId, online: false }],
      },
    });
  }
  const readHook = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { return db.prepare('SELECT consecutive_failures,circuit_open_until,last_error_code FROM platform_push_webhooks WHERE webhook_id=?').get(whId); }
    finally { db.close(); }
  };
  await eventually(() => readHook().consecutive_failures >= 5, 'circuit breaker open');
  assert.ok(readHook().circuit_open_until > wall);
  assert.equal(readHook().last_error_code, 'circuit_open');

  // While circuit is open, roster omits the broken account
  const rosterBroken = (await hostPost(PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH, { schemaVersion: 1, kind: 'question/request' }, v2Hdr)).json();
  assert.deepEqual(rosterBroken.accountRecipients, []);

  // Successful manual test (after 11s cooldown) resets the circuit breaker
  wall += 15_000;
  mono += 15_000;
  nextResponses.push(() => ({ ok: true, status: 200, body: '{"code":0}' }));
  const recover = (await call('POST', `${PLATFORM_WEB_WEBHOOKS_PATH}/${whId}/test`, {}, {
    origin, cookie: adminWeb.cookie, 'x-csrf-token': adminWeb.csrf,
  })).json();
  assert.equal(recover.ok, true);
  assert.equal(recover.webhook.consecutiveFailures, 0);
  assert.equal(recover.webhook.circuitOpenUntil, null);
});

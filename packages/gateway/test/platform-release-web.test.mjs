import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apkUpdateContext, b64urlEncode, generateEd25519Identity, signReleaseManifest, UPDATE_MANIFEST_VERSION } from '@dsh-mobile/protocol';
import { platformServices, startPlatform } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { GatewayServer } from '../src/server.ts';
import { getOrCreateGatewayTls, spkiFingerprint } from '../src/tls.ts';
import { checkServerIdentity } from 'node:tls';
import { findApkSignatureConfig, sdkSetupHint, signedApkFixture } from './fixtures/sdk-apk.mjs';

const origin = 'https://gateway.e-fixture.example.com';
const password = 'Isolated fixture password';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function request(port, path, { method = 'GET', headers = {}, body, cert } = {}) {
  return new Promise((resolve, reject) => {
    const send = cert ? httpsRequest : httpRequest;
    const req = send({ hostname: '127.0.0.1', port, path, method, agent: false, ...(cert && { ca: cert, servername: 'localhost',
      checkServerIdentity: (host, peer) => checkServerIdentity(host, peer)
        ?? (createHash('sha256').update(peer.pubkey).digest('base64url') === spkiFingerprint(cert) ? undefined : new Error('SPKI pin mismatch')),
    }),
      headers: { Host: new URL(origin).host, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }), ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString('utf8') });
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error(`${method} ${path} timed out`)));
    req.on('error', reject);
    req.end(body);
  });
}

function fields(html) {
  return Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^" ]+)" value="([^" ]*)">/g)]
    .map(([, name, value]) => [name, value]));
}

function cookie(response) {
  assert.ok(response.headers['set-cookie']?.length);
  return response.headers['set-cookie'][0].split('; ')[0];
}

function form(path, payload, auth = {}) {
  return request(auth.port, path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', ...auth.headers },
    body: new URLSearchParams(payload).toString() });
}

async function login(port, username, invitation) {
  const activationPage = await request(port, '/activate');
  assert.equal(activationPage.status, 200);
  const preauth = { Cookie: cookie(activationPage) };
  const activate = await form('/activate', { ...fields(activationPage.text), token: invitation, password }, { port, headers: preauth });
  assert.equal(activate.status, 200, activate.text);
  const loginPage = await request(port, '/login');
  const response = await form('/login', { ...fields(loginPage.text), username, password }, { port, headers: { Cookie: cookie(loginPage) } });
  assert.equal(response.status, 303, response.text);
  const headers = { Cookie: cookie(response) };
  const who = await request(port, '/api/v1/me', { headers });
  assert.equal(who.status, 200, who.text);
  const csrf = await request(port, '/api/v1/auth/web-csrf', { headers });
  assert.equal(csrf.status, 200, csrf.text);
  return { port, headers, csrf: JSON.parse(csrf.text).csrf };
}

const appApkPath = '/api/v1/releases/app/apk';

function stageApk(port, body, version, versionCode, headers) {
  return request(port, appApkPath, { method: 'POST', body, headers: {
    'Content-Type': 'application/vnd.android.package-archive', 'X-Cetus-Version': version,
    'X-Cetus-Version-Code': String(versionCode), 'X-Cetus-Apk-Sha256': sha256(body), ...headers,
  } });
}

test('optional APK upload key stages only App APKs and can create or reuse drafts', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-release-upload-key-'));
  let live;
  t.after(async () => {
    try { await live?.close(); } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  const options = { origin, dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'platform.sqlite') };
  const signingKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const authority = new PlatformStore({ ...options, initialize: true });
  let adminToken;
  try {
    new PlatformSigning(authority, signingKey).initialize();
    adminToken = platformServices(authority).auth.bootstrap('release.admin', 'Release Admin').token;
  } finally { authority.close(); }
  const distribution = { root: join(root, 'catalog') };
  const start = apkUploadKey => startPlatform({ ...options, signingKey, port: 0, distribution: { ...distribution, apkUploadKey } });
  const key = randomBytes(32).toString('base64url');
  const headers = { Authorization: `Bearer ${key}` };
  const body = Buffer.from('unvalidated APK fixture');
  const upload = (item, options) => request(live.port, `${item}/apk`, { method: 'POST', body, ...options });
  const absent = '/api/v1/releases/items/absent';
  await assert.rejects(start('invalid-configured-key'), /APK upload key must be/);
  await assert.rejects(startPlatform({ ...options, signingKey, port: 0, distribution: { ...distribution, apkUploadKey: key, appReleaseKey: key } }),
    /App release key must differ/);
  live = await start();
  assert.equal((await upload(absent, { headers })).status, 404);
  assert.equal((await stageApk(live.port, body, '8.0.1', 901, headers)).status, 404);
  await live.close();
  live = await start(key);
  assert.equal((await upload(absent)).status, 401);
  assert.equal((await upload(absent, { headers })).status, 404);
  assert.equal((await upload(absent, { method: 'GET', headers, body: undefined })).status, 404);
  const admin = await login(live.port, 'release.admin', adminToken);
  const newDraft = payload => form('/console/releases/draft', { csrf: admin.csrf, ...payload }, admin);
  const draft = await newDraft({ product: 'app', version: '8.0.0', versionCode: '900', protocol: 'mobile/v3' });
  assert.equal(draft.status, 303, draft.text);
  const consoleItem = draft.headers.location;
  const apiItem = consoleItem.replace('/console/', '/api/v1/');
  const wrongKey = randomBytes(32).toString('base64url');
  for (const invalidHeaders of [{}, admin.headers, { Authorization: `Bearer ${wrongKey}` }]) {
    const denied = await upload(apiItem, { headers: invalidHeaders });
    assert.equal(denied.status, 401, denied.text);
    assert.deepEqual(JSON.parse(denied.text), { error: 'auth/invalid' });
  }
  assert.equal((await upload(consoleItem, { headers })).status, 401);
  assert.equal((await request(live.port, `${apiItem}/manifest`, { method: 'POST', headers, body })).status, 404);
  for (let attempt = 0; attempt < 2; attempt++) {
    const stored = await upload(apiItem, { headers });
    assert.equal(stored.status, 200, stored.text);
    assert.deepEqual(JSON.parse(stored.text), { stored: true });
  }
  assert.equal((await upload(apiItem, { headers, body: Buffer.from('different bytes') })).status, 409);
  const bridge = await newDraft({ product: 'bridge', version: '8.0.0', protocol: 'mobile/v3', dsh: '0.4.0-rc.1', instructions: 'Test upgrade instructions' });
  assert.equal(bridge.status, 303, bridge.text);
  assert.equal((await upload(bridge.headers.location.replace('/console/', '/api/v1/'), { headers })).status, 400);
  const discard = `${bridge.headers.location}/discard-draft`;
  const discardData = { expectedRevision: '1', csrf: admin.csrf };
  assert.equal((await form(discard, { expectedRevision: '1' }, admin)).status, 403);
  assert.equal((await form(discard, discardData, { ...admin, headers: { ...admin.headers, Origin: `${origin}.invalid` } })).status, 403);
  assert.equal((await form(discard, { ...discardData, expectedRevision: '2' }, admin)).status, 409);
  assert.equal((await form(discard, discardData, admin)).status, 303);
  assert.equal((await request(live.port, bridge.headers.location, { headers: admin.headers })).status, 404);
  assert.match((await request(live.port, consoleItem, { headers: admin.headers })).text, new RegExp(sha256(body)));

  for (const invalidHeaders of [{}, admin.headers, { Authorization: `Bearer ${wrongKey}` }]) {
    assert.equal((await stageApk(live.port, body, '8.0.1', 901, invalidHeaders)).status, 401);
  }
  assert.equal((await request(live.port, appApkPath, { headers })).status, 404);
  assert.equal((await stageApk(live.port, body, '8.0.1', 901, { ...headers, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await stageApk(live.port, body, '8.0.1', '9e2', headers)).status, 400);
  assert.equal((await stageApk(live.port, body, '../bad', 901, headers)).status, 400);
  const invalidDigest = await stageApk(live.port, body, '8.0.1', 901, { ...headers, 'X-Cetus-Apk-Sha256': sha256(Buffer.from('incorrect')) });
  assert.equal(invalidDigest.status, 400);
  assert.deepEqual(JSON.parse(invalidDigest.text), { error: 'release/upload-digest-mismatch' });
  assert.doesNotMatch((await request(live.port, '/console/releases', { headers: admin.headers })).text, /8\.0\.1/);

  const existing = await stageApk(live.port, body, '8.0.0', 900, headers);
  assert.equal(existing.status, 200, existing.text);
  assert.equal(JSON.parse(existing.text).releaseId, apiItem.split('/').at(-1));
  const newBody = Buffer.from('new APK fixture');
  const submit = (apk = newBody, versionCode = 901) => stageApk(live.port, apk, '8.0.1', versionCode, headers);
  const [first, retry] = await Promise.all([submit(), submit()]);
  assert.equal(first.status, 200, first.text);
  assert.equal(retry.status, 200, retry.text);
  const receipt = JSON.parse(first.text);
  assert.match(receipt.releaseId, /^release_/);
  assert.deepEqual(receipt, { stored: true, releaseId: receipt.releaseId, version: '8.0.1', versionCode: 901,
    sha256: sha256(newBody), sizeBytes: newBody.length });
  assert.deepEqual(JSON.parse(retry.text), receipt);
  assert.equal((await submit(Buffer.from('other APK bytes'))).status, 409);
  assert.equal((await submit(newBody, 902)).status, 409);
  const newItem = `/console/releases/items/${receipt.releaseId}`;
  const created = await request(live.port, newItem, { headers: admin.headers });
  assert.equal(created.status, 200, created.text);
  assert.match(created.text, new RegExp(receipt.sha256));
  assert.match(created.text, /mobile\/v3/);
  assert.equal((await form(`${newItem}/validate`, { csrf: admin.csrf }, { port: live.port, headers })).status, 401);
  assert.equal((await request(live.port, '/v1/updates/apk/manifest')).status, 404);
});

test('the independent App release key can stage, upload, validate, publish and query one idempotent operation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-app-release-key-'));
  let live;
  t.after(async () => {
    try { await live?.close(); } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  const apkSignature = findApkSignatureConfig();
  if (!apkSignature) {
    t.skip(`Android SDK apksigner is unavailable. ${sdkSetupHint}`);
    return;
  }
  const options = { origin, dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'platform.sqlite') };
  const signingKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const updateKey = generateKeyPairSync('ed25519');
  const updatePublicKey = updateKey.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url');
  const appReleaseKey = randomBytes(32).toString('base64url');
  const authority = new PlatformStore({ ...options, initialize: true });
  try { new PlatformSigning(authority, signingKey).initialize(); }
  finally { authority.close(); }
  live = await startPlatform({ ...options, signingKey, port: 0, distribution: {
    root: join(root, 'catalog'), updatePublicKey, apkSignature, appReleaseKey,
  } });
  const headers = { Authorization: `Bearer ${appReleaseKey}` };
  const apk = signedApkFixture(900);
  const staged = await stageApk(live.port, apk, '8.0.0', 900, headers);
  assert.equal(staged.status, 200, staged.text);
  const receipt = JSON.parse(staged.text);
  const operationId = `op_${Buffer.alloc(16, 0x42).toString('base64url')}`;
  const manifestBody = { v: UPDATE_MANIFEST_VERSION, kind: 'apk-update', versionName: '8.0.0', versionCode: 900,
    fileUrl: '/v1/updates/apk/dsh-mobile-900.apk', sha256: sha256(apk), sizeBytes: apk.length,
    notes: 'service key fixture', issuedAt: Date.now() - 1000, expiresAt: Date.now() + 60_000 };
  const manifest = Buffer.from(JSON.stringify({ ...manifestBody, sig: { alg: 'Ed25519',
    sig: sign(null, apkUpdateContext(manifestBody), updateKey.privateKey).toString('base64url') } }) + '\n');
  const upload = await request(live.port, `/api/v1/releases/items/${receipt.releaseId}/manifest`, { method: 'POST', body: manifest,
    headers: { ...headers, 'Content-Type': 'application/octet-stream' } });
  assert.equal(upload.status, 200, upload.text);
  const publish = await request(live.port, '/api/v1/releases/app/publish', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId, releaseId: receipt.releaseId }) });
  assert.equal(publish.status, 200, publish.text);
  const operation = JSON.parse(publish.text);
  assert.deepEqual({ operationId: operation.operationId, releaseId: operation.releaseId, phase: operation.phase },
    { operationId, releaseId: receipt.releaseId, phase: 'reconciled' });
  const repeated = await request(live.port, '/api/v1/releases/app/publish', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId, releaseId: receipt.releaseId }) });
  assert.equal(repeated.status, 200, repeated.text);
  assert.equal(JSON.parse(repeated.text).phase, 'reconciled');
  const status = await request(live.port, `/api/v1/releases/app/operations/${operationId}`, { headers });
  assert.equal(status.status, 200, status.text);
  assert.equal(JSON.parse(status.text).phase, 'reconciled');
  assert.equal((await request(live.port, '/console/releases', { headers })).status, 401);
  assert.equal((await request(live.port, `/api/v1/releases/app/operations/${operationId}`, {
    headers: { Authorization: `Bearer ${randomBytes(32).toString('base64url')}` },
  })).status, 401);
});

test('normal Web release forms, permission fences and pinned read-only HTTPS use the same live bytes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-release-web-'));
  let live;
  let legacy;
  t.after(async () => {
    try { await Promise.all([live?.close(), legacy?.close()]); } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  const baseline = Date.now();
  let elapsed = 0;
  const options = { origin, dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'platform.sqlite'),
    clock: { wall: () => baseline + elapsed, monotonic: () => elapsed } };
  const signingKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const apkKey = generateKeyPairSync('ed25519');
  const updatePublicKey = apkKey.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url');
  const authority = new PlatformStore({ ...options, initialize: true });
  let adminToken;
  try {
    new PlatformSigning(authority, signingKey).initialize();
    adminToken = platformServices(authority).auth.bootstrap('release.admin', 'Release Admin').token;
  } finally { authority.close(); }
  const tls = await getOrCreateGatewayTls(join(root, 'tls'));
  const apkSignature = findApkSignatureConfig();
  const apkUploadKey = randomBytes(32).toString('base64url');
  const uploadHeaders = { Authorization: `Bearer ${apkUploadKey}` };
  const distribution = { root: join(root, 'catalog'), updatePublicKey, apkSignature, apkUploadKey,
    https: { host: '127.0.0.1', port: 0, tls: { cert: tls.certPem, key: tls.keyPem } } };
  const start = (publicPort = 0) => startPlatform({ ...options, signingKey, port: 0,
    distribution: { ...distribution, https: { ...distribution.https, port: publicPort } } });
  const offlineKey = await generateEd25519Identity();
  const previousKey = process.env.CETUS_RELEASE_PUBLIC_KEY;
  process.env.CETUS_RELEASE_PUBLIC_KEY = b64urlEncode(offlineKey.publicKey);
  try { live = await start(); }
  finally {
    if (previousKey === undefined) delete process.env.CETUS_RELEASE_PUBLIC_KEY;
    else process.env.CETUS_RELEASE_PUBLIC_KEY = previousKey;
  }
  const post = (path, payload, auth) => form(path, { csrf: auth.csrf, ...payload }, auth);
  const get = (path, auth) => request(live.port, path, { headers: auth?.headers });
  const download = (path, options) => request(live.distributionPort, path, { cert: tls.certPem, ...options });
  const admin = await login(live.port, 'release.admin', adminToken);
  assert.match((await get('/console', admin)).text, /\/console\/releases/);
  const userInvite = await request(live.port, '/api/v1/admin/users', { method: 'POST', headers: { ...admin.headers, Origin: origin,
    'Content-Type': 'application/json', 'X-CSRF-Token': admin.csrf }, body: '{"displayName":"Ordinary User","operationId":"op_AAAAAAAAAAAAAAAAAAAAAA","role":"user","username":"release.user"}' });
  assert.equal(userInvite.status, 201, userInvite.text);
  const user = await login(live.port, 'release.user', JSON.parse(userInvite.text).token);
  assert.equal((await get('/me/versions', user)).status, 200);
  assert.equal((await get('/console/versions', user)).status, 403);
  const upgrades = '/api/v1/admin/upgrades';
  const center = '/console/upgrades';
  const snapshot = async () => {
    const response = await get(upgrades, admin);
    assert.equal(response.status, 200, response.text);
    return JSON.parse(response.text);
  };
  await t.test('upgrade center requires an admin Web session and rejects untyped form submissions', async () => {
    assert.ok((await get('/console', admin)).text.includes(`href="${center}"`));
    assert.ok(!(await get('/me/versions', user)).text.includes(`href="${center}"`));
    assert.equal((await get(upgrades)).status, 401);
    for (const path of [upgrades, center]) {
      assert.equal((await get(path, user)).status, 403);
      assert.equal((await get(path, { headers: { ...admin.headers, ...uploadHeaders } })).status, 403);
      assert.equal((await post(path, {}, admin)).status, path === center ? 404 : 403);
    }
    assert.equal((await post(`${upgrades}/preflight`, {}, admin)).status, 403);
    assert.equal((await download(upgrades)).status, 404);
    const health = JSON.parse((await get('/healthz/trust')).text);
    assert.deepEqual((await snapshot()).gateway.trust, health);
  });
  await t.test('admin Bridge form verifies omitted, empty and nonempty capabilities without rewriting signatures', async () => {
    const compatibility = { protocol: 'mobile/v3', dsh: '0.4.0-rc.1' };
    assert.ok((await get('/console/releases', admin)).text.includes(`placeholder="${compatibility.dsh}"`));
    assert.equal((await post('/console/releases/draft', { product: 'bridge', version: '1.0.0', protocol: compatibility.protocol,
      dsh: '0.3.0-rc.4', instructions: 'Old target' }, admin)).status, 400);
    for (const [version, capabilities] of [['1.0.0', []], ['1.0.1', undefined], ['1.0.2', ['tasks', 'files']]]) {
      const draft = await post('/console/releases/draft', { product: 'bridge', version, ...compatibility,
        capabilities: capabilities?.join(',') ?? '', instructions: 'Git 市场已验证 https://untrusted.invalid/' }, admin);
      assert.equal(draft.status, 303, draft.text);
      const item = draft.headers.location;
      const detail = await get(item, admin);
      assert.ok(detail.text.includes(`action="${item}/register"`));
      assert.match(detail.text, /<textarea name="manifest"/);
      const register = manifest => post(`${item}/register`, { manifest: JSON.stringify(manifest) }, admin);
      const signed = caps => signReleaseManifest(offlineKey, { v: 'dshmobile/release-manifest/v1', product: 'bridge',
        version, target: 'npm', reference: `@dsh-mobile/bridge@${version}`, sizeBytes: 512, sha256: sha256(version),
        issuedAt: baseline, expiresAt: baseline + 60000,
        compatibility: caps === undefined ? compatibility : { ...compatibility, capabilities: caps } });
      const manifest = await signed(capabilities);
      assert.equal((await register(await signed(['tasks']))).status, 400);
      assert.equal((await register({ ...manifest, compatibility: capabilities === undefined
        ? { ...compatibility, capabilities: [] } : compatibility })).status, 400);
      const registered = await register(manifest);
      assert.equal(registered.status, 303, registered.text);
      assert.equal((await post(`${item}/validate`, {}, admin)).status, 303);
      const publish = fields((await get(item, admin)).text);
      assert.equal(publish.action, 'publish');
      const published = await post('/console/releases/operations', publish, admin);
      assert.equal(published.status, 303, published.text);
      const { candidate } = (await snapshot()).bridge;
      assert.equal(candidate.version, version);
      assert.equal(candidate.signature, 'verified');
      const page = (await get(center, admin)).text;
      assert.ok(page.includes(`@dsh-mobile/bridge@${version}`));
      assert.match(page, /Git 来源和实际安装需在本机核对/);
      assert.doesNotMatch(page, /Git 市场已验证|untrusted\.invalid|name="targetProduct" value="bridge"/);
    }
    const { candidate } = (await snapshot()).bridge;
    const refused = await request(live.port, `${upgrades}/preflight`, { method: 'POST',
      headers: { ...admin.headers, Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ targetProduct: 'bridge', targetId: `bn_${'1'.repeat(32)}`, releaseId: candidate.releaseId }) });
    assert.equal(refused.status, 400, refused.text);
    assert.deepEqual((await snapshot()).operations, []);
  });
  assert.equal((await download('/console/releases')).status, 404);
  assert.equal((await request(live.port, '/console/releases/draft', { method: 'POST', headers: { Authorization: 'Bearer legacy-token' } })).status, 401);
  const draftData = { product: 'app', version: '8.0.0', versionCode: '900', protocol: 'mobile/v3' };
  assert.equal((await post('/console/releases/draft', draftData, user)).status, 403);
  assert.equal((await form('/console/releases/draft', draftData, admin)).status, 403);
  assert.equal((await post('/console/releases/draft', draftData, { ...admin, headers: { ...admin.headers, Origin: 'https://other.invalid' } })).status, 403);
  const draft = await post('/console/releases/draft', draftData, admin);
  assert.equal(draft.status, 303, draft.text);
  const item = draft.headers.location;
  assert.equal((await post(`${item}/discard-draft`, { expectedRevision: '1' }, user)).status, 403);
  assert.equal((await snapshot()).app.drafts[0].versionCode, 900);
  const draftView = await get(center, admin);
  assert.equal(draftView.status, 200, draftView.text);
  assert.ok(draftView.text.includes(`href="${item}"`));
  assert.match(draftView.text, /未校验/);
  assert.doesNotMatch(draftView.text, /<form\b|发起升级|确认升级|重启 Gateway/);
  const detail = await get(item, admin);
  assert.match(detail.text, /type="file"/);
  const policy = detail.headers['content-security-policy'];
  const styleBytes = detail.text.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.ok(policy.includes(`style-src 'sha256-${createHash('sha256').update(styleBytes).digest('base64')}'`));
  const scriptNonce = detail.text.match(/<script nonce="([^"]+)">/)[1];
  assert.ok(policy.includes(`script-src 'nonce-${scriptNonce}'`));
  assert.match(policy, /require-trusted-types-for 'script'/);
  assert.match(detail.text, /<html lang="zh-CN">/);
  assert.equal((await post(`${item}/validate`, {}, admin)).status, 409);
  if (!apkSignature) {
    t.skip(`Android SDK apksigner is unavailable. ${sdkSetupHint}`);
    return;
  }
  const manifestPath = '/v1/updates/apk/manifest';
  const fileUrl = '/v1/updates/apk/isolated-900.apk';
  const apk = signedApkFixture(900);
  const manifest = { v: UPDATE_MANIFEST_VERSION, kind: 'apk-update', versionName: '8.0.0', versionCode: 900,
    fileUrl, sha256: sha256(apk), sizeBytes: apk.length, notes: 'test fixture', issuedAt: Date.now() - 1000, expiresAt: Date.now() + 60000 };
  const signManifest = body => Buffer.from(JSON.stringify({ ...body, sig: { alg: 'Ed25519',
    sig: sign(null, apkUpdateContext(body), apkKey.privateKey).toString('base64url') } }, null, 2) + '\r\n');
  const signed = signManifest(manifest);
  // Keep an approved old snapshot readable while the new authority prepares its own feed.
  const oldRoot = join(root, 'legacy');
  const updatesDir = join(oldRoot, 'updates');
  mkdirSync(updatesDir, { recursive: true });
  writeFileSync(join(updatesDir, 'manifest'), signed);
  writeFileSync(join(updatesDir, 'isolated-900.apk'), apk);
  const oldToken = randomBytes(32).toString('base64url');
  legacy = new GatewayServer({ host: '127.0.0.1', port: 0, adminPort: 0, dataDir: oldRoot,
    updatesDir, adminToken: oldToken, updatePublicKey, tls });
  const old = await legacy.start();
  const originalDownload = (path, options) => request(old.port, path, { cert: tls.certPem, ...options });
  assert.deepEqual((await originalDownload(manifestPath)).bytes, signed);
  assert.deepEqual((await originalDownload(fileUrl)).bytes, apk);
  const oldWrite = await request(old.adminPort, '/admin/updates/stage?artifact=isolated-900.apk&overwrite=1', {
    method: 'POST', headers: { Authorization: `Bearer ${oldToken}` }, body: Buffer.from('changed bytes'),
  });
  assert.equal(oldWrite.status, 410);
  assert.equal((await request(live.port, '/console/releases/draft', { method: 'POST',
    headers: { Authorization: `Bearer ${oldToken}` }, body: 'product=app' })).status, 401);
  assert.equal((await download(manifestPath)).status, 404);
  const upload = (kind, body, auth = admin) => request(live.port, `${item}/${kind}`, { method: 'POST', body,
    headers: { ...auth.headers, Origin: origin, 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': auth.csrf } });
  assert.equal((await upload('apk', apk, user)).status, 403);
  assert.equal((await upload('apk', apk)).status, 200);
  assert.equal((await upload('manifest', signed)).status, 200);
  assert.equal((await download(fileUrl)).status, 404);
  assert.equal((await post(`${item}/validate`, {}, admin)).status, 303);
  elapsed = manifest.expiresAt - baseline + 1;
  assert.match((await get(item, admin)).text, /请为同一 APK 和下载文件名重新签署清单/);
  assert.equal((await upload('manifest', signManifest({ ...manifest, fileUrl: `${fileUrl}-other.apk`,
    expiresAt: baseline + elapsed + 60000 }))).status, 400);
  const renewed = signManifest({ ...manifest, issuedAt: baseline + elapsed, expiresAt: baseline + elapsed + 60000 });
  assert.equal((await upload('manifest', renewed)).status, 200);
  assert.equal((await upload('manifest', renewed)).status, 200);
  assert.equal((await upload('apk', signedApkFixture(901))).status, 409);
  const publish = fields((await get(item, admin)).text);
  assert.equal(publish.action, 'publish');
  const published = await post('/console/releases/operations', publish, admin);
  assert.equal(published.status, 303, published.text);
  const originalResult = published.headers.location;
  const { app } = await snapshot();
  assert.equal(app.live.versionCode, 900);
  assert.equal(app.operations.length, 1);
  assert.equal(app.operations[0].operationId, publish.operationId);
  assert.equal(app.operations[0].phase, 'reconciled');
  const publishedView = (await get(center, admin)).text;
  assert.ok(publishedView.includes(`href="${originalResult}"`));
  assert.match(publishedView, /Gateway 更新源已发布并对账/);
  assert.match(publishedView, /不代表设备已安装/);
  assert.match((await get(originalResult, admin)).text, /已核对 · 已生效/);
  assert.deepEqual((await download(manifestPath)).bytes, renewed);
  assert.deepEqual((await download(fileUrl)).bytes, apk);
  const range = await download(fileUrl, { headers: { Range: 'bytes=1-3' } });
  assert.equal(range.status, 206);
  assert.deepEqual(range.bytes, apk.subarray(1, 4));
  assert.deepEqual(readFileSync(join(updatesDir, 'manifest')), signed);
  assert.deepEqual(readFileSync(join(updatesDir, 'isolated-900.apk')), apk);
  await legacy.close();
  legacy = undefined;
  await live.close();
  live = await start(old.port);
  assert.equal(live.distributionPort, old.port);
  assert.deepEqual((await originalDownload(manifestPath)).bytes, renewed);
  assert.deepEqual((await originalDownload(fileUrl)).bytes, apk);
  // The caller did not receive the original response. Retry the same validated form values.
  const resumed = { ...admin, port: live.port };
  assert.equal((await post('/console/releases/operations', publish, resumed)).headers.location, originalResult);
  assert.match((await get('/console/versions', resumed)).text, /8\.0\.0/);
  const secondInvite = await request(live.port, '/api/v1/admin/users', { method: 'POST', headers: { ...resumed.headers, Origin: origin,
    'Content-Type': 'application/json', 'X-CSRF-Token': resumed.csrf }, body: '{"displayName":"Second Administrator","operationId":"op_BBBBBBBBBBBBBBBBBBBBBA","role":"admin","username":"release.second"}' });
  assert.equal(secondInvite.status, 201, secondInvite.text);
  const second = await login(live.port, 'release.second', JSON.parse(secondInvite.text).token);
  assert.equal((await stageApk(live.port, apk, '8.0.0', 900, uploadHeaders)).status, 409);
  const nextUrl = '/v1/updates/apk/isolated-901.apk';
  const nextApk = signedApkFixture(901);
  const nextDraft = await stageApk(live.port, nextApk, '8.0.1', 901, uploadHeaders);
  assert.equal(nextDraft.status, 200, nextDraft.text);
  const nextItem = `/console/releases/items/${JSON.parse(nextDraft.text).releaseId}`;
  const nextManifest = signManifest({ ...manifest, versionName: '8.0.1', versionCode: 901, fileUrl: nextUrl,
    sha256: sha256(nextApk), sizeBytes: nextApk.length, issuedAt: baseline + elapsed, expiresAt: baseline + elapsed + 60000 });
  const manifestUpload = await request(live.port, `${nextItem}/manifest`, { method: 'POST', body: nextManifest,
    headers: { ...second.headers, Origin: origin, 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': second.csrf } });
  assert.equal(manifestUpload.status, 200, manifestUpload.text);
  assert.equal((await post(`${nextItem}/validate`, {}, second)).status, 303);
  const withdraw = fields((await get(item, resumed)).text);
  const nextPublish = fields((await get(nextItem, second)).text);
  assert.equal(withdraw.action, 'withdraw');
  assert.equal(nextPublish.action, 'publish');
  assert.equal(withdraw.expectedFeedRevision, nextPublish.expectedFeedRevision);
  const [withdrawn, nextPublished] = await Promise.all([
    post('/console/releases/operations', withdraw, resumed),
    post('/console/releases/operations', nextPublish, second),
  ]);
  assert.deepEqual([withdrawn.status, nextPublished.status].sort(), [303, 409]);
  const winner = withdrawn.status === 303 ? { response: withdrawn, auth: resumed } : { response: nextPublished, auth: second };
  assert.match((await get(winner.response.headers.location, winner.auth)).text, /已核对 · 已生效/);
  assert.equal((await download(fileUrl)).status, 404);
  if (nextPublished.status === 303) {
    assert.deepEqual((await download(manifestPath)).bytes, nextManifest);
    assert.deepEqual((await download(nextUrl)).bytes, nextApk);
    const nextWithdrawal = fields((await get(nextItem, second)).text);
    assert.equal((await post('/console/releases/operations', nextWithdrawal, second)).status, 303);
  }
  assert.equal((await originalDownload(manifestPath)).status, 404);
  assert.equal((await originalDownload(fileUrl)).status, 404);
  assert.equal((await originalDownload(nextUrl)).status, 404);
  const finalApp = (await snapshot()).app;
  assert.equal(finalApp.live, null);
  assert.ok(finalApp.operations.some(op => op.action === 'withdraw' && op.phase === 'reconciled'));
  assert.match((await get(center, resumed)).text, /Gateway 更新源已撤回并对账/);
});

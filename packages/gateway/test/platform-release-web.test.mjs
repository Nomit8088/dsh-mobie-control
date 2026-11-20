import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apkUpdateContext, UPDATE_MANIFEST_VERSION } from '@dsh-mobile/protocol';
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
  const distribution = { root: join(root, 'catalog'), updatePublicKey, apkSignature,
    https: { host: '127.0.0.1', port: 0, tls: { cert: tls.certPem, key: tls.keyPem } } };
  const start = (publicPort = 0) => startPlatform({ ...options, signingKey, port: 0,
    distribution: { ...distribution, https: { ...distribution.https, port: publicPort } } });
  live = await start();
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
  assert.equal((await download('/console/releases')).status, 404);
  assert.equal((await request(live.port, '/console/releases/draft', { method: 'POST', headers: { Authorization: 'Bearer legacy-token' } })).status, 401);
  const draftData = { product: 'app', version: '8.0.0', versionCode: '900', protocol: 'mobile/v3' };
  assert.equal((await post('/console/releases/draft', draftData, user)).status, 403);
  assert.equal((await form('/console/releases/draft', draftData, admin)).status, 403);
  assert.equal((await post('/console/releases/draft', draftData, { ...admin, headers: { ...admin.headers, Origin: 'https://other.invalid' } })).status, 403);
  const draft = await post('/console/releases/draft', draftData, admin);
  assert.equal(draft.status, 303, draft.text);
  const item = draft.headers.location;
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
  const nextDraft = await post('/console/releases/draft', { ...draftData, version: '8.0.1', versionCode: '901' }, second);
  assert.equal(nextDraft.status, 303, nextDraft.text);
  const nextItem = nextDraft.headers.location;
  const nextUrl = '/v1/updates/apk/isolated-901.apk';
  const nextApk = signedApkFixture(901);
  const nextManifest = signManifest({ ...manifest, versionName: '8.0.1', versionCode: 901, fileUrl: nextUrl,
    sha256: sha256(nextApk), sizeBytes: nextApk.length, issuedAt: baseline + elapsed, expiresAt: baseline + elapsed + 60000 });
  for (const [target, body] of [['apk', nextApk], ['manifest', nextManifest]]) {
    const result = await request(live.port, `${nextItem}/${target}`, { method: 'POST', body,
      headers: { ...second.headers, Origin: origin, 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': second.csrf } });
    assert.equal(result.status, 200, result.text);
  }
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
});

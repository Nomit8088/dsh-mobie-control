import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:https';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generate } from 'selfsigned';
import { b64urlEncode, generateEd25519Identity } from '../../packages/mobile-protocol/src/index.ts';

const CLI = fileURLToPath(new URL('./app-release.mjs', import.meta.url));
const KEY = Buffer.alloc(32, 0x27).toString('base64url');
const APK = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x11, 0x22, 0x33]);
const SHA256 = createHash('sha256').update(APK).digest('hex');

function runAppRelease(data, origin) {
  return new Promise(resolve => execFile(process.execPath, [CLI, '--origin', origin, '--apk', data.apkPath,
    '--aapt', process.execPath, '--secrets', data.secrets], {
    cwd: data.dir,
    env: { ...data.env, CETUS_APP_RELEASE_KEY: KEY },
    timeout: 20_000,
  }, (error, stdout, stderr) => resolve({ code: error?.code ?? (error ? error.signal : 0), stdout, stderr })));
}

function runCli(args, env = {}) {
  const childEnv = { ...process.env, ...env };
  for (const name of ['CETUS_APP_RELEASE_KEY', 'CETUS_APP_RELEASE_KEY_FILE', 'CETUS_PLATFORM_ORIGIN']) {
    if (!(name in env)) delete childEnv[name];
  }
  return new Promise(resolve => execFile(process.execPath, [CLI, ...args], { env: childEnv, timeout: 20_000 },
    (error, stdout, stderr) => resolve({ code: error?.code ?? (error ? error.signal : 0), stdout, stderr })));
}

async function fixture(t, handler) {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-app-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const apkPath = join(dir, 'release.apk');
  writeFileSync(apkPath, APK);
  writeFileSync(join(dir, 'dump'), `
const { readFileSync } = require('node:fs');
if (process.argv[2] !== 'badging' || readFileSync(process.argv[3]).length !== ${APK.length}) process.exit(1);
console.log("package: name='dev.cetus.fixture' versionCode='20' versionName='0.6.6'");
`);
  const secrets = join(dir, 'secrets');
  const identity = await generateEd25519Identity();
  await import('node:fs/promises').then(fs => fs.mkdir(secrets));
  writeFileSync(join(secrets, 'update-sign-public.txt'), `${b64urlEncode(identity.publicKey)}\n`);
  writeFileSync(join(secrets, 'update-sign-private.b64url.txt'), `${b64urlEncode(identity.privateKey)}\n`);
  const tls = await generate([{ name: 'commonName', value: '127.0.0.1' }], {
    keyType: 'ec', curve: 'P-256', algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }],
  });
  const caPath = join(dir, 'fixture-ca.pem');
  writeFileSync(caPath, tls.cert);
  const requests = [];
  const server = createServer({ key: tls.private, cert: tls.cert }, (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      requests.push({ method: req.method, path: req.url, headers: req.headers, body });
      handler(req, res, body, requests);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { dir, apkPath, secrets, env: { NODE_EXTRA_CA_CERTS: caPath }, origin: `https://127.0.0.1:${server.address().port}`, requests };
}

function json(res, value, status = 200) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length });
  res.end(body);
}

test('release:app help and local preflight failures stop before network access', async () => {
  const help = await runCli(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /release:app/);
  const missingKey = await runCli(['--origin', 'https://platform.example.com', '--apk', '/missing.apk']);
  assert.equal(missingKey.code, 1);
  assert.match(missingKey.stderr, /CETUS_APP_RELEASE_KEY is required/);
  const missingApk = await runCli(['--origin', 'https://platform.example.com', '--apk', '/missing.apk'], { CETUS_APP_RELEASE_KEY: KEY });
  assert.equal(missingApk.code, 1);
  assert.match(missingApk.stderr, /APK not found/);
});

test('release:app publishes the prepared APK with the independent key', async t => {
  const data = await fixture(t, (req, res, body, requests) => {
    assert.equal(req.headers.authorization, `Bearer ${KEY}`);
    if (req.url === '/api/v1/releases/app/apk') {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers['x-cetus-version'], '0.6.6');
      assert.equal(req.headers['x-cetus-version-code'], '20');
      assert.equal(req.headers['x-cetus-apk-sha256'], SHA256);
      assert.deepEqual(body, APK);
      json(res, { stored: true, releaseId: 'release_fixture', version: '0.6.6', versionCode: 20, sha256: SHA256, sizeBytes: APK.length });
      return;
    }
    if (req.url === '/api/v1/releases/items/release_fixture/manifest') {
      assert.equal(req.headers['content-type'], 'application/octet-stream');
      assert.match(body.toString('utf8'), /"kind":"apk-update"/);
      json(res, { stored: true });
      return;
    }
    if (req.url === '/api/v1/releases/app/publish') {
      const raw = body.toString('utf8');
      const input = JSON.parse(raw);
      assert.equal(raw, JSON.stringify({ operationId: input.operationId, releaseId: input.releaseId }));
      assert.equal(input.releaseId, 'release_fixture');
      assert.match(input.operationId, /^op_[A-Za-z0-9_-]{22}$/);
      json(res, { operationId: input.operationId, releaseId: input.releaseId, action: 'publish', phase: 'reconciled' });
      return;
    }
    assert.fail(`unexpected ${req.method} ${req.url}`);
  });
  const result = await runAppRelease(data, data.origin);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { published: true, releaseId: 'release_fixture', version: '0.6.6',
    versionCode: 20, sha256: SHA256, operationId: JSON.parse(result.stdout).operationId, phase: 'reconciled' });
  assert.deepEqual(data.requests.map(item => item.path), [
    '/api/v1/releases/app/apk', '/api/v1/releases/items/release_fixture/manifest', '/api/v1/releases/app/publish',
  ]);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(KEY));
});

test('release:app recovers a lost publish response by querying the same operation ID', async t => {
  let operationId;
  const data = await fixture(t, (req, res, body) => {
    if (req.url === '/api/v1/releases/app/apk') {
      json(res, { stored: true, releaseId: 'release_fixture', version: '0.6.6', versionCode: 20, sha256: SHA256, sizeBytes: APK.length });
    } else if (req.url === '/api/v1/releases/items/release_fixture/manifest') {
      json(res, { stored: true });
    } else if (req.url === '/api/v1/releases/app/publish') {
      operationId = JSON.parse(body.toString()).operationId;
      json(res, { error: 'release/unknown', operationId, phase: 'unknown' }, 503);
    } else if (req.url?.startsWith('/api/v1/releases/app/operations/')) {
      json(res, { operationId: req.url.split('/').at(-1), releaseId: 'release_fixture', action: 'publish', phase: 'reconciled' });
    } else {
      json(res, { error: 'not-found' }, 404);
    }
  });
  const result = await runAppRelease(data, data.origin);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"phase":"reconciled"/);
  assert.ok(data.requests.some(item => item.path.startsWith('/api/v1/releases/app/operations/op_')));
});

test('release:app stops when the APK staging receipt differs from the prepared manifest', async t => {
  const data = await fixture(t, (req, res) => {
    assert.equal(req.url, '/api/v1/releases/app/apk');
    json(res, { stored: true, releaseId: 'release_fixture', version: '0.6.6', versionCode: 20,
      sha256: '0'.repeat(64), sizeBytes: APK.length });
  });
  const result = await runAppRelease(data, data.origin);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /receipt does not match/);
  assert.deepEqual(data.requests.map(item => item.path), ['/api/v1/releases/app/apk']);
});

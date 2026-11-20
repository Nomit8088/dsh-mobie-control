import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from 'selfsigned';
import { main } from './upload.mjs';

const CLI = fileURLToPath(new URL('./upload.mjs', import.meta.url));
const KEY_ENV = 'CETUS_APK_UPLOAD_KEY';
const ENV_KEY = Buffer.alloc(32, 0x56).toString('base64url');
const FILE_KEY = Buffer.alloc(32, 0x71).toString('base64url');
const APK = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x80, 0xff]);
const SHA256 = createHash('sha256').update(APK).digest('hex');
const RECEIPT = { stored: true, releaseId: 'release_fixture', version: '0.6.6', versionCode: 20,
  sha256: SHA256, sizeBytes: APK.length };

const cert = () => generate([{ name: 'commonName', value: '127.0.0.1' }], {
  keyType: 'ec', curve: 'P-256', algorithm: 'sha256',
  extensions: [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }],
});

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-upload-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const apkPath = join(dir, 'local release.apk');
  writeFileSync(apkPath, APK);
  // The Node executable runs this fixture as `node dump badging <apk>` on any OS.
  writeFileSync(join(dir, 'dump'), `
const { readFileSync } = require('node:fs');
if (process.env.CETUS_APK_UPLOAD_KEY || process.argv[2] !== 'badging' || readFileSync(process.argv[3]).length !== ${APK.length}) process.exit(1);
console.log("package: name='dev.cetus.fixture' versionCode='20' versionName='0.6.6'");
`);
  const tls = await cert();
  const caPath = join(dir, 'fixture-ca.pem');
  writeFileSync(caPath, tls.cert);
  const env = Object.fromEntries(Object.keys(process.env).filter(name => name.toUpperCase() !== KEY_ENV)
    .map(name => [name, process.env[name]]));
  return { dir, apkPath, tls, env: { ...env, LOCALAPPDATA: dir, NODE_EXTRA_CA_CERTS: caPath } };
}

async function peer(t, tls, handle) {
  const requests = [];
  const server = createServer({ key: tls.private, cert: tls.cert }, (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      handle(req, res);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { origin: `https://127.0.0.1:${server.address().port}`, requests };
}

function runUpload(fixture, origin, extraArgs = [], env = {}) {
  const args = [CLI, '--origin', origin, '--apk', fixture.apkPath, '--aapt', process.execPath, ...extraArgs];
  return new Promise(resolve => {
    execFile(process.execPath, args, {
      cwd: fixture.dir, env: { ...fixture.env, ...env }, timeout: 20_000, windowsHide: true,
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? (error ? error.signal : 0), stdout, stderr }));
  });
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

function assertFailure(result, message) {
  assert.equal(result.code, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, message);
  assert.ok(!result.stderr.includes(ENV_KEY));
  assert.ok(!result.stderr.includes(FILE_KEY));
}

test('help documents explicit origin and the environment and DPAPI credential sources', async () => {
  let message = '';
  assert.equal(await main(['--help'], { stderr: { write: assert.fail }, stdout: { write: value => { message = value; } } }), 0);
  assert.match(message, /pnpm release:upload --origin <https origin> --apk <path>/);
  assert.match(message, /CETUS_APK_UPLOAD_KEY/);
  assert.match(message, /--key-file/);
});

test('rejects legacy arguments and invalid origins before reading files or keys', async () => {
  const args = ['--apk', 'missing.apk', '--origin', 'https://127.0.0.1:1'];
  const fakeKey = 'legacy-fixture-secret';
  const cases = [
    [['--apk', 'missing.apk'], /--origin is required/],
    ...['--overwrite', '--stage-only', '--deactivate', '--remove', '--status', '--admin-url', '--token',
      '--version-code', '--version-name', '--release-id', '--no-aapt'].map(flag => [[...args, flag, fakeKey], /unsupported argument/]),
    ...['http://example.test', `https://user:${fakeKey}@example.test`, 'https://example.test/path', 'https://example.test/?',
      'https://example.test/#', 'https://example.test/a/..', 'https://example.test\\', 'https://example.test\n'].map(origin => [
      ['--origin', origin, '--apk', 'missing.apk'], /--origin must be an HTTPS origin/,
    ]),
  ];
  for (const [argv, pattern] of cases) {
    let message = '';
    const io = { get env() { assert.fail('invalid arguments reached credential handling'); },
      stderr: { write: value => { message = value; } }, stdout: { write: assert.fail } };
    assert.equal(await main(argv, io), 1);
    assert.match(message, pattern);
    assert.ok(!message.includes(fakeKey));
  }
});

test('uploads the original APK bytes and validates the receipt over HTTPS using the environment key first', async t => {
  const data = await fixture(t);
  const server = await peer(t, data.tls, (_req, res) => json(res, { ...RECEIPT, echoed: ENV_KEY }));
  const result = await runUpload(data, `${server.origin}/`, ['--key-file', join(data.dir, 'missing.dpapi')], {
    [KEY_ENV]: ENV_KEY, NODE_DEBUG: 'http,https',
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), RECEIPT);
  assert.ok(!`${result.stdout}${result.stderr}`.includes(ENV_KEY));
  assert.equal(server.requests.length, 1);
  const [{ method, path, headers, body }] = server.requests;
  assert.equal(method, 'POST');
  assert.equal(path, '/api/v1/releases/app/apk');
  assert.equal(headers.authorization, `Bearer ${ENV_KEY}`);
  assert.equal(headers['content-type'], 'application/vnd.android.package-archive');
  assert.equal(headers['content-length'], String(APK.length));
  assert.equal(headers['x-cetus-version'], RECEIPT.version);
  assert.equal(headers['x-cetus-version-code'], String(RECEIPT.versionCode));
  assert.equal(headers['x-cetus-apk-sha256'], SHA256);
  assert.deepEqual(body, APK);
});

test('blocks a cross-origin redirect and keeps the location and response body out of diagnostics', async t => {
  const data = await fixture(t);
  const redirected = await peer(t, data.tls, (_req, res) => json(res, RECEIPT));
  const server = await peer(t, data.tls, (_req, res) => {
    res.writeHead(307, { Location: `${redirected.origin}/${ENV_KEY}` });
    res.end(ENV_KEY);
  });
  const result = await runUpload(data, server.origin, [], { [KEY_ENV]: ENV_KEY });
  assertFailure(result, /redirected the upload \(HTTP 307\)/);
  assert.equal(server.requests.length, 1);
  assert.equal(redirected.requests.length, 0);
});

test('rejects an untrusted HTTPS Gateway even when the TLS environment would disable verification', async t => {
  const data = await fixture(t);
  const server = await peer(t, data.tls, (_req, res) => json(res, RECEIPT));
  const result = await runUpload(data, server.origin, [], {
    [KEY_ENV]: ENV_KEY, NODE_EXTRA_CA_CERTS: '', NODE_TLS_REJECT_UNAUTHORIZED: '0',
  });
  assertFailure(result, /HTTPS upload failed/);
  assert.equal(server.requests.length, 0);
});

test('rejects HTTP failures, malformed receipts, mismatched fields and a credential echoed as releaseId', async t => {
  const data = await fixture(t);
  let reply;
  const server = await peer(t, data.tls, (req, res) => reply(req, res));
  const cases = [
    [(_req, res) => json(res, { error: ENV_KEY }, 401), /Gateway rejected the upload \(HTTP 401\)/],
    [(_req, res) => res.end(ENV_KEY), /invalid upload receipt/],
    ...[{ stored: false }, { releaseId: '' }, { version: '0.6.5' }, { versionCode: '20' }, { sha256: '0'.repeat(64) },
      { sizeBytes: APK.length + 1 }].map(patch => [(_req, res) => json(res, { ...RECEIPT, ...patch }), /receipt does not match/]),
    [(_req, res) => json(res, { ...RECEIPT, releaseId: ENV_KEY }), /invalid upload receipt/],
    [(_req, res) => json(res, { ...RECEIPT, extra: 'x'.repeat(9 * 1024) }), /receipt is too large/],
  ];
  for (const [handler, message] of cases) {
    reply = handler;
    const result = await runUpload(data, server.origin, [], { [KEY_ENV]: ENV_KEY });
    assertFailure(result, message);
  }
});

test('rejects an invalid environment key before making a request', async t => {
  const data = await fixture(t);
  const result = await runUpload(data, 'https://127.0.0.1:1', [], { [KEY_ENV]: 'fixture-invalid-secret' });
  assertFailure(result, /must be a base64url-encoded 32-byte token/);
  assert.ok(!result.stderr.includes('fixture-invalid-secret'));
});

test('Windows reads only DPAPI ciphertext from the current user default path or --key-file', {
  skip: process.platform !== 'win32',
}, async t => {
  const data = await fixture(t);
  const powershellDir = join(data.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0');
  const powershellEnv = Object.fromEntries(Object.entries(data.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'));
  const ciphertext = execFileSync(join(powershellDir, 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    'ConvertTo-SecureString -String $env:CETUS_FIXTURE_KEY -AsPlainText -Force | ConvertFrom-SecureString'], {
    env: { ...powershellEnv, PSModulePath: join(powershellDir, 'Modules'), CETUS_FIXTURE_KEY: FILE_KEY },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const explicit = join(data.dir, "fixture's [custom] key.dpapi");
  const credentials = join(data.env.LOCALAPPDATA, 'Cetus', 'Credentials');
  mkdirSync(credentials, { recursive: true });
  writeFileSync(join(credentials, `${KEY_ENV}.dpapi`), ciphertext);
  writeFileSync(explicit, ciphertext);
  const server = await peer(t, data.tls, (_req, res) => json(res, RECEIPT));
  for (const args of [[], ['--key-file', explicit]]) {
    const result = await runUpload(data, server.origin, args);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), RECEIPT);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(FILE_KEY));
    assert.ok(!`${result.stdout}${result.stderr}`.includes(ciphertext.trim()));
  }
  assert.deepEqual(server.requests.map(req => req.headers.authorization), [`Bearer ${FILE_KEY}`, `Bearer ${FILE_KEY}`]);
  writeFileSync(explicit, FILE_KEY);
  const rejected = await runUpload(data, server.origin, ['--key-file', explicit]);
  assertFailure(rejected, /could not unlock the Windows DPAPI upload key/);
  assert.equal(server.requests.length, 2);
});

test('non-Windows requires the environment key even when --key-file is present', {
  skip: process.platform === 'win32',
}, async t => {
  const data = await fixture(t);
  const path = join(data.dir, 'fixture.key');
  writeFileSync(path, FILE_KEY);
  const result = await runUpload(data, 'https://127.0.0.1:1', ['--key-file', path]);
  assertFailure(result, /CETUS_APK_UPLOAD_KEY is required/);
});

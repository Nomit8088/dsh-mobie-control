import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { FcmPushProvider } from '../src/platform-push-provider.ts';
import {
  PLATFORM_APP_VERSION_REPORT_PATH, PLATFORM_BRIDGE_SESSION_REPORTS_PATH, PLATFORM_MAX_HTTP_BODY_BYTES, PLATFORM_REPLAY_RETENTION_MS,
  PLATFORM_INSTANCE_PRESENCE_HEADER, PLATFORM_INSTANCE_PRESENCE_MS, PLATFORM_INSTANCE_PRESENCE_VERSION,
  PLATFORM_APP_PROFILE_PATH, PLATFORM_APP_PROFILE_NAME_PATH, PLATFORM_APP_PROFILE_PASSWORD_PATH, PLATFORM_WEB_PROFILE_PATH,
  PLATFORM_NAS_REPORT_PATH, PLATFORM_NAS_AUTHORIZE_PATH,
  PLATFORM_SHARE_AUTHORIZATIONS_PATH, parsePlatformComputerDirectory, parsePlatformInstance, platformCanonicalJson, platformShareTargetBytes, platformSigningBytes,
  PLATFORM_APP_PUSH_CHANNEL_PATH as pushChannel, PLATFORM_APP_PUSH_PREFERENCES_PATH as pushPreferences,
  PLATFORM_APP_PUSH_RESOLVE_PATH as pushResolve, PLATFORM_APP_PUSH_STATUS_PATH as pushStatus,
  PLATFORM_BRIDGE_PUSH_EVENTS_PATH as pushEvents, PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH as pushRecipients,
  PLATFORM_PUSH_CAPABILITIES_PATH as pushCapabilities, makePushEventId, parsePushProviderData, PUSH_CAPABILITY,
} from '@dsh-mobile/protocol';
import { loadOrCreateAdminToken } from '../src/credentials.ts';
import { controlAckResultDigest } from '../src/platform-control.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../src/platform-control-test-capability.ts';
import { platformServices, startPlatform } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { bootstrapTrust } from '@dsh-mobile/protocol';
import { verifyEd25519 } from '../src/platform-signing.ts';

/** Signed objects come from generated leaf keys; look the key up in the authority and verify. */
function verifyLeaf(env, envelope) {
  const [row] = env.readDb('SELECT public_key FROM trust_keys WHERE kid=?', envelope.kid);
  return !!row && envelope.kid !== env.signing.fingerprint
    && verifyEd25519(Buffer.from(row.public_key, 'base64url'), platformSigningBytes(envelope), Buffer.from(envelope.signature, 'base64url'));
}

const origin = 'https://gateway.fixture.example.com';
const host = new URL(origin).host;
const username = 'fixture.admin';
const password = ' fixtüre 密码 ';
const sessionCookie = '__Host-cetus-platform';
const csrfCookie = '__Host-cetus-csrf';
const hostId = `h_${'1'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;
const digest = value => createHash('sha256').update(value).digest('hex');
const operationId = () => `op_${randomBytes(16).toString('base64url')}`;
const encodeHeader = value => Buffer.from(platformCanonicalJson(value)).toString('base64url');
const bearer = token => ({ Authorization: `Bearer ${token}` });

function identityKey() {
  const pair = generateKeyPairSync('ed25519');
  const raw = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { ...pair, raw: raw.toString('base64url'), fingerprint: digest(raw) };
}

function request(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, agent: false,
      headers: { Host: host, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }), ...headers },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) });
      });
    });
    req.on('error', reject);
    req.setTimeout(5_000, () => req.destroy(new Error(`${method} ${path} timed out`)));
    req.end(body);
  });
}

function post(call, path, payload, headers = {}) {
  return call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: platformCanonicalJson(payload) });
}

function postForm(call, path, headers, fields, overrides = {}) {
  return call(path, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded', ...overrides },
    body: new URLSearchParams({ csrf: headers['X-CSRF-Token'], ...fields }).toString() });
}

function expectHtml(response, status = 200) {
  assert.equal(response.status, status, response.text);
  assert.match(response.headers['content-type'], /^text\/html\b/);
  assert.equal(response.headers['cache-control'], 'no-store');
  return response.text;
}

function controlForm(html, type, accountId) {
  const variant = [...html.matchAll(/<form method="post" action="\/admin\/control"[^>]*>([\s\S]*?)<\/form>/g)]
    .find(([, fields]) => fields.includes(`name="type" value="${type}"`) && (!accountId || fields.includes(`name="accountId" value="${accountId}"`)));
  assert.ok(variant, `missing ${type} form`);
  return Object.fromEntries([...variant[1].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
    .map(([, key, value]) => [key, value]));
}

function expectJson(response, status) {
  assert.equal(response.status, status, `${response.status}: ${response.text}`);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  return response.json();
}

function expectError(response, status, error) {
  assert.deepEqual(expectJson(response, status), { error });
}

function readCookie(response, name, maxAge) {
  const raw = response.headers['set-cookie']?.find(line => line.startsWith(`${name}=`));
  assert.ok(raw, `missing ${name} Set-Cookie`);
  const [cookie, ...flags] = raw.split('; ');
  assert.deepEqual(flags.sort(), [`Max-Age=${maxAge}`, 'HttpOnly', 'Path=/', 'SameSite=Strict', 'Secure'].sort());
  return cookie;
}

async function setup(t, fixture, clock, overlayCloud, pushProvider) {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-platform-http-'));
  const dbPath = join(dir, 'authority', 'platform.sqlite');
  const witnessPath = join(dir, 'witness', 'platform.sqlite');
  const signing = identityKey();
  const signingKey = signing.privateKey.export({ format: 'pem', type: 'pkcs8' });
  const options = { dbPath, witnessPath, origin, clock };
  let live;
  let failAfterWitness;
  t.after(async () => {
    try { await live?.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const store = new PlatformStore({ ...options, initialize: true });
  try { new PlatformSigning(store, signingKey).initialize(); } finally { store.close(); }
  const restart = async (capability = fixture, provider = pushProvider) => {
    await live?.close();
    live = await startPlatform({ ...options, port: 0, signingKey, fixture: capability, overlayCloud, pushProvider: provider,
      fault(point) {
        if (point !== 'after-witness' || failAfterWitness === undefined) return;
        if (failAfterWitness === 0) {
          failAfterWitness = undefined;
          throw new Error('fixture: committed response unavailable');
        }
        failAfterWitness -= 1;
      },
    });
  };
  await restart();
  return {
    call: (path, input) => request(live.port, path, input), restart, dir, signing,
    audit: () => PlatformStore.inspect(dbPath, 100).audit,
    loseCommittedResponse: () => { failAfterWitness = 1; },
    readDb(query, ...params) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try { return db.prepare(query).all(...params); } finally { db.close(); }
    },
    bootstrap() {
      const local = new PlatformStore(options);
      try { return platformServices(local).auth.bootstrap(username, 'Fixture Admin'); } finally { local.close(); }
    },
  };
}

test('platform CLI and deployment entry apply and validate all four HTTP timeout options', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-platform-timeouts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../lib/cli.js', import.meta.url));
  const deploy = fileURLToPath(new URL('../../../deploy/platform.mjs', import.meta.url));
  const authority = join(dir, 'authority');
  const witness = join(dir, 'witness', 'witness.sqlite');
  const signingKey = join(dir, 'root.pem');
  writeFileSync(signingKey, identityKey().privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CETUS_')));
  const deployEnv = {
    ...cleanEnv,
    CETUS_PLATFORM_DATA_DIR: authority,
    CETUS_PLATFORM_WITNESS: witness,
    CETUS_PLATFORM_SIGNING_KEY_FILE: signingKey,
    CETUS_PLATFORM_ORIGIN: origin,
    CETUS_PLATFORM_PORT: '0',
  };
  const common = ['--witness', witness, '--origin', origin, '--signing-key-file', signingKey];
  const defaults = { headersMs: 10_000, requestMs: 35_000, uploadMs: 600_000, downloadMs: 600_000 };
  const flags = [['headers', '0'], ['request', 'nope'], ['upload', '1.5'], ['download', '9007199254740992']];

  const invoke = (script, args, env = cleanEnv) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      env, encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL',
    });
    if (result.error) throw result.error;
    return result;
  };
  const help = invoke(cli, ['--help']);
  assert.equal(help.status, 0, help.stderr);
  const unusedDir = join(dir, 'must-not-open');
  for (const [name, invalid] of flags) {
    const flag = `--${name}-timeout-ms`;
    const variable = `CETUS_PLATFORM_${name.toUpperCase()}_TIMEOUT_MS`;
    assert.ok(help.stdout.split('\n').some(line => line.includes(flag) && line.includes(variable)), flag);
    const result = invoke(cli, ['platform-start', '--data-dir', unusedDir, ...common, '--port', '0', `${flag}=${invalid}`]);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(`invalid ${flag} (expected positive integer milliseconds)`), result.stderr);
  }
  const invalidEnv = invoke(deploy, ['start'], {
    ...deployEnv, CETUS_PLATFORM_DATA_DIR: unusedDir, CETUS_PLATFORM_HEADERS_TIMEOUT_MS: '-1',
  });
  assert.equal(invalidEnv.status, 1, invalidEnv.stderr);
  assert.match(invalidEnv.stderr, /invalid --headers-timeout-ms.*CETUS_PLATFORM_HEADERS_TIMEOUT_MS/);
  assert.equal(existsSync(unusedDir), false);

  const init = invoke(cli, ['platform-init', '--data-dir', authority, ...common]);
  assert.equal(init.status, 0, init.stderr);
  async function checkLaunch(script, args, env, timeouts) {
    const child = spawn(process.execPath, [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await Promise.race([
        once(lines, 'line', { signal: AbortSignal.timeout(10_000) }),
        closed.then(([code]) => { throw new Error(`${script} exited before listening (${code})\n${stderr}`); }),
      ]);
      const listener = JSON.parse(line);
      assert.equal(listener.host, '127.0.0.1');
      assert.deepEqual(listener.timeouts, timeouts);
      assert.equal((await request(listener.port, '/api/v1/auth/web-csrf')).status, 200);
    } finally {
      lines.close();
      child.kill();
      await closed;
    }
  }
  const start = ['platform-start', '--data-dir', authority, ...common, '--port', '0'];
  await checkLaunch(cli, start, cleanEnv, defaults);
  await checkLaunch(cli, [...start, '--headers-timeout-ms', '12000', '--request-timeout-ms', '36000',
    '--upload-timeout-ms', '610000', '--download-timeout-ms', '620000'], cleanEnv,
  { headersMs: 12_000, requestMs: 36_000, uploadMs: 610_000, downloadMs: 620_000 });
  await checkLaunch(deploy, ['start'], {
    ...deployEnv,
    CETUS_PLATFORM_HEADERS_TIMEOUT_MS: '13000',
    CETUS_PLATFORM_REQUEST_TIMEOUT_MS: '37000',
    CETUS_PLATFORM_UPLOAD_TIMEOUT_MS: '630000',
    CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS: '640000',
  }, { headersMs: 13_000, requestMs: 37_000, uploadMs: 630_000, downloadMs: 640_000 });
});

test('signed overlay lifecycle fences concurrent issue and reconciles a failed delete after restart', async t => {
  const nodes = new Map();
  let marker, mintCount = 0, failDelete = true;
  const deleted = [];
  const cloud = {
    async mint(value) { marker = value; mintCount++; return { keyId: 'key1', authKey: 'tskey-auth-once', expiresAt: Date.now() + 300000 }; },
    async owned(value, id) { return [...nodes.values()].filter(node => node.hostname === value && (!id || node.id === id)); },
    async revokeKey(id) { assert.equal(id, 'key1'); },
    async remove(id) { if (failDelete) throw Error('cloud offline'); deleted.push(id); nodes.delete(id); },
  };
  let now = Date.now();
  const start = now;
  const env = await setup(t, undefined, { wall: () => now, monotonic: () => now - start }, cloud);
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const proof = (path, body, identity = { deviceId }) => prepareProof(call, { path, body, key: phone, token: login.accessToken, identity });
  const { registrationId } = expectJson(await (await proof('/api/v1/registrations/phones', { deviceId, publicKey: phone.raw })).send(), 202);
  const subject = { deviceId, registrationId };
  const enroll = () => proof('/api/v1/overlay/enroll', subject);
  const control = (type, fields, expectedRevision) => post(call, '/api/v1/admin/control-operations', { type, operationId: operationId(), expectedRevision, payload: { registrationId, ...fields } }, web.headers);
  expectError(await (await enroll()).send(), 403, 'device/not-approved');
  // The App binds its own registrationId into the overlay proof identity. That must reach the handler and be
  // rejected only on approval state, not fail challenge validation with request/invalid.
  expectError(await (await proof('/api/v1/overlay/enroll', subject, { deviceId, registrationId })).send(), 403, 'device/not-approved');
  expectError(await (await proof('/api/v1/overlay/nodes', { ...subject, hostname: 'cetus-phone-abcdefgh', tailscaleDeviceId: 'n1' }, { deviceId, registrationId })).send(), 403, 'device/not-approved');
  expectJson(await control('registration.approval.set', { approved: true }, 0), 200);
  const requests = await Promise.all([enroll(), enroll()]);
  const replies = await Promise.all(requests.map(p => p.send()));
  assert.equal(mintCount, 1);
  const { hostname, authKey } = expectJson(replies.find(r => r.status === 200), 200);
  assert.equal(authKey, 'tskey-auth-once');
  expectError(replies.find(r => r.status === 503), 503, 'overlay/unavailable');
  nodes.set('host', { hostname: 'cetus-phone-other', marker: 'other-registration', id: 'host' });
  nodes.set('phone', { hostname, marker, id: 'phone' });
  const report = id => proof('/api/v1/overlay/nodes', { ...subject, hostname, tailscaleDeviceId: id });
  expectError(await (await report('host')).send(), 409, 'overlay/mismatch');
  for (let i = 0; i < 2; i++) assert.deepEqual(expectJson(await (await report('phone')).send(), 200), { status: 'enrolled' });
  expectError(await (await enroll()).send(), 409, 'overlay/already-enrolled');
  expectJson(await control('registration.status.set', { status: 'disabled' }, 1), 200);
  expectError(await (await enroll()).send(), 403, 'device/not-approved');
  const status = () => env.readDb('SELECT status FROM platform_overlay_nodes')[0].status;
  assert.equal(status(), 'revoke_pending');
  assert.ok(!JSON.stringify([...env.readDb('SELECT * FROM platform_overlay_nodes'), ...env.audit()]).includes(authKey));
  failDelete = false; now += 20_000;
  await env.restart();
  for (let i = 0; i < 100 && status() !== 'revoked'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(status(), 'revoked');
  assert.deepEqual(deleted, ['phone']);
  assert.ok(nodes.has('host'));
});

async function webCsrf(call, session) {
  const response = await call('/api/v1/auth/web-csrf', { headers: session ? { Cookie: session } : {} });
  const { csrf } = expectJson(response, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(csrf, /^[A-Za-z0-9_-]{43}$/);
  const cookie = session ?? readCookie(response, csrfCookie, 600);
  return { Origin: origin, Cookie: cookie, 'X-CSRF-Token': csrf };
}

async function activate(call, token) {
  const preauth = await webCsrf(call);
  assert.deepEqual(expectJson(await post(call, '/api/v1/auth/activate', { token, password }, preauth), 200), { completed: true });
}

async function webLogin(call, loginUsername = username) {
  const preauth = await webCsrf(call);
  const response = await post(call, '/api/v1/auth/login', { clientType: 'web', username: loginUsername, password }, preauth);
  const principal = expectJson(response, 200);
  assert.equal(principal.clientType, 'web');
  assert.ok(!Object.hasOwn(principal, 'accessToken') && !Object.hasOwn(principal, 'refreshToken'));
  const session = readCookie(response, sessionCookie, 43_200);
  assert.equal(readCookie(response, csrfCookie, 0), `${csrfCookie}=`);
  return { principal, headers: await webCsrf(call, session) };
}

async function prepareProof(call, { path, body, identity, key, token, method = 'POST' }) {
  const context = { deviceId: null, publicKey: null, hostId: null, registrationId: null, ...identity };
  const bodyDigest = digest(body === undefined ? '' : platformCanonicalJson(body));
  const headers = token === undefined ? {} : bearer(token);
  const challenge = expectJson(await post(call, '/api/v1/auth/challenges', { path, bodyDigest, ...context }, headers), 201);
  assert.equal(challenge.path, path);
  assert.equal(challenge.method, method);
  assert.equal(challenge.bodyDigest, bodyDigest);
  assert.equal(challenge.origin, origin);
  assert.equal(challenge.issuer, context.deviceId ?? context.hostId);
  const unsigned = { schemaVersion: 1, purpose: context.deviceId ? 'app-proof' : 'host-proof',
    issuer: challenge.issuer, audience: challenge.audience, kid: key.fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge } };
  const send = ({ signer = key, payload = body, target = path, extraHeaders = {} } = {}) => {
    const signature = sign(null, platformSigningBytes(unsigned), signer.privateKey).toString('base64url');
    const proofHeaders = { ...extraHeaders, ...headers, 'X-Platform-Proof': encodeHeader({ ...unsigned, signature }),
      'X-Platform-Identity': encodeHeader(context) };
    if (method !== 'GET') return post(call, target, payload, proofHeaders);
    if (payload !== undefined) proofHeaders['X-Platform-Poll'] = encodeHeader(payload);
    return call(target, { headers: proofHeaders });
  };
  return { send, challenge };
}

function prepareAppLogin(call, key, loginUsername = username) {
  return prepareProof(call, { path: '/api/v1/auth/login', body: { clientType: 'app', username: loginUsername, password },
    identity: { deviceId, publicKey: key.raw }, key });
}

function prepareRefresh(call, key, token, requestId) {
  return prepareProof(call, { path: '/api/v1/auth/refresh', body: { requestId }, identity: { deviceId }, key, token });
}

test('L01–09 L16 L21 M04–05 M07 HTML forms protect one-use codes, show safe retry links and isolate logout', async t => {
  const env = await setup(t);
  const { call } = env;
  const pre = await webCsrf(call);
  const { token } = env.bootstrap();
  for (const path of ['/me', '/console', '/console/users', '/me/webhooks', '/console/versions', '/me/environments']) {
    const response = await call(path);
    assert.equal(response.status, 303, path);
    assert.equal(response.headers.location, '/login');
  }
  for (const path of ['/activate', '/reset']) {
    const html = expectHtml(await call(path));
    assert.match(html, /name="token" type="password" autocomplete="off"/);
    assert.ok(html.includes('UTF-8') && html.includes('返回登录'));
    assert.ok(!html.includes(token));
  }
  const wrong = await postForm(call, '/reset', pre, { token, password });
  assert.ok([400, 401].includes(wrong.status));
  assert.ok(!wrong.text.includes(token) && !wrong.text.includes(password));
  assert.match(wrong.text, /href="\/reset">返回重填/);
  const short = expectHtml(await postForm(call, '/activate', pre, { token, password: 'short' }), 400);
  assert.ok(short.includes('返回重填') && !short.includes(token));
  const complete = expectHtml(await postForm(call, '/activate', pre, { token, password }));
  assert.ok(complete.includes('账号已激活') && complete.includes('action="/login"') && !complete.includes(token));
  const retry = await postForm(call, '/activate', pre, { token, password });
  assert.ok([400, 401].includes(retry.status) && !retry.text.includes(token));
  const logged = await postForm(call, '/login', pre, { username, password });
  assert.equal(logged.status, 303);
  assert.equal(logged.headers.location, '/');
  const headers = await webCsrf(call, readCookie(logged, sessionCookie, 43_200));
  const second = await webLogin(call);
  const changed = await postForm(call, '/me/password', headers, { currentPassword: 'wrong-password', newPassword: 'another-test-password' });
  const error = expectHtml(changed, 401);
  assert.match(error, /href="\/me#change-password">返回重填/);
  assert.ok(!error.includes('wrong-password') && !error.includes('another-test-password'));
  const out = await postForm(call, '/logout', headers, {});
  assert.equal(out.headers.location, '/login');
  assert.equal((await call('/me', { headers })).status, 303);
  assert.ok(expectHtml(await call('/me', { headers: second.headers })).includes('当前浏览器'));
  for (let i = 0; i <= 8; i++) {
    const denied = await postForm(call, '/login', pre, { username: 'unknown.member', password: 'bad' });
    const page = expectHtml(denied, i === 8 ? 429 : 401);
    assert.match(page, /href="\/login">返回重填/);
    assert.ok(!page.includes('unknown.member'));
    if (i === 8) { assert.equal(denied.headers['retry-after'], '60'); assert.match(page, /60 秒/); }
  }
});

test('Web auth requires an exact public Host, Origin and session CSRF and audits the real actor', async t => {
  const env = await setup(t);
  const { call } = env;
  const preauth = await webCsrf(call);
  expectError(await post(call, '/api/v1/auth/bootstrap', { username, password }, preauth), 404, 'resource/not-found');
  assert.deepEqual(env.readDb('SELECT account_id FROM platform_users'), []);

  const admin = env.bootstrap();
  await activate(call, admin.token);
  const credentials = { clientType: 'web', username, password };
  expectError(await post(call, '/api/v1/auth/login', credentials, { ...preauth, Host: `${host}:443`, 'X-Forwarded-Host': host }), 403, 'permission/denied');
  for (const invalidOrigin of [undefined, 'null', `http://${host}`, `${origin}/`]) {
    const headers = { ...preauth, 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': host };
    if (invalidOrigin === undefined) delete headers.Origin;
    else headers.Origin = invalidOrigin;
    expectError(await post(call, '/api/v1/auth/login', credentials, headers), 403, 'permission/denied');
  }
  expectError(await post(call, '/api/v1/auth/login', credentials, { ...preauth, 'X-CSRF-Token': randomBytes(32).toString('base64url') }), 403, 'permission/denied');
  const { value: legacyToken } = await loadOrCreateAdminToken(join(env.dir, 'legacy-distribution'));
  expectError(await call('/api/v1/admin/users', { headers: bearer(legacyToken) }), 401, 'auth/invalid');
  expectError(await post(call, '/api/v1/auth/login', credentials, { ...preauth, ...bearer(legacyToken) }), 403, 'permission/denied');

  const web = await webLogin(call);
  assert.equal(web.principal.account.accountId, admin.account.accountId);
  assert.deepEqual(expectJson(await call('/api/v1/me', { headers: { Cookie: web.headers.Cookie } }), 200).account, web.principal.account);
  const consolePage = await call('/', { headers: { Cookie: web.headers.Cookie } });
  assert.equal(consolePage.status, 200);
  assert.match(consolePage.headers['content-type'], /^text\/html\b/);
  assert.equal(consolePage.headers['referrer-policy'], 'same-origin');
  assert.match(consolePage.text, /Fixture Admin/);

  const path = '/api/v1/admin/users';
  const input = { username: 'fixture.user', displayName: 'Fixture User', role: 'user', operationId: operationId() };
  expectError(await post(call, path, input, preauth), 401, 'auth/invalid');
  expectError(await post(call, path, input, { ...web.headers, Origin: `${origin}/` }), 403, 'permission/denied');
  expectError(await post(call, path, input, { ...web.headers, 'X-CSRF-Token': preauth['X-CSRF-Token'] }), 403, 'permission/denied');
  expectError(await post(call, path, { ...input, actorId: 'local' }, web.headers), 400, 'request/invalid');
  const raw = body => call(path, { method: 'POST', headers: { ...web.headers, 'Content-Type': 'application/json' }, body });
  const canonical = platformCanonicalJson(input);
  expectError(await raw(`{"displayName":"Duplicate",${canonical.slice(1)}`), 400, 'request/invalid');
  expectError(await raw(` ${canonical}`), 400, 'request/invalid');
  expectError(await raw(platformCanonicalJson({ ...input, displayName: 'x'.repeat(PLATFORM_MAX_HTTP_BODY_BYTES) })), 413, 'request/too-large');

  const invited = expectJson(await post(call, path, input, web.headers), 201);
  await activate(call, invited.token);
  const user = await webLogin(call, input.username);
  assert.equal(user.principal.account.accountId, invited.account.accountId);
  expectError(await post(call, path, { ...input, username: 'other.user', operationId: operationId() }, user.headers), 403, 'permission/denied');
  const overview = expectHtml(await call('/console', { headers: web.headers }));
  for (const route of ['users', 'devices', 'instances', 'operations', 'releases']) assert.ok(overview.includes(`href="/console/${route}"`));
  assert.ok(overview.includes('href="/console/versions"'));
  const mascotPath = '/assets/cetus-whale-maid.svg';
  assert.ok(overview.includes(`src="${mascotPath}"`));
  const mascot = await call(mascotPath);
  assert.equal(mascot.status, 200);
  assert.equal(mascot.headers['content-type'], 'image/svg+xml');
  assert.match(mascot.text, /<svg\b/);
  assert.equal((await call(mascotPath, { method: 'HEAD' })).text, '');
  assert.ok(expectHtml(await call('/console/operations', { headers: web.headers })).includes('href="/console/audit"'));

  const accountPath = `/console/users/${invited.account.accountId}`;
  const directory = await call('/console/users', { headers: web.headers });
  const directoryHtml = expectHtml(directory);
  assert.ok(directoryHtml.includes(`href="${accountPath}#name-editor"`));
  const [filterScript] = [...directoryHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.ok(filterScript);
  assert.ok(directory.headers['content-security-policy'].includes(`'sha256-${createHash('sha256').update(filterScript).digest('base64')}'`));
  const renamed = await postForm(call, '/admin/control', web.headers, {
    ...controlForm(expectHtml(await call(accountPath, { headers: web.headers })), 'user.profile.set'), displayName: '研发 <值班>',
  });
  assert.equal(renamed.status, 303);
  assert.equal(renamed.headers.location, `${accountPath}#name-saved`);
  assert.match(expectHtml(await call(accountPath, { headers: web.headers })), /研发 &lt;值班&gt;/);
  const renamedMember = (await webLogin(call, input.username)).principal.account;
  assert.equal(renamedMember.displayName, '研发 <值班>');
  const personal = expectHtml(await call('/me', { headers: user.headers }));
  assert.ok(personal.includes(user.principal.loginSessionId));
  assert.ok(personal.includes('href="/me/versions"'));
  assert.doesNotMatch(personal, /Fixture Admin|\/admin\/control|href="\/console/);
  assert.match(expectHtml(await call('/console/users', { headers: user.headers }), 403), /permission\/denied/);
  assert.match(expectHtml(await call(`/console/audit/${admin.account.accountId}`, { headers: user.headers }), 403), /permission\/denied/);

  const accountDetail = expectHtml(await call(`/console/users/${admin.account.accountId}`, { headers: web.headers }));
  const demote = { ...controlForm(accountDetail, 'user.role.set'), role: 'user' };
  assert.match(expectHtml(await postForm(call, '/admin/control', web.headers, demote, { Origin: `${origin}/` }), 403), /permission\/denied/);
  assert.match(expectHtml(await postForm(call, '/admin/control', web.headers, { ...demote, csrf: preauth['X-CSRF-Token'] }), 403), /permission\/denied/);
  const spoofed = expectHtml(await postForm(call, '/admin/control', web.headers, { ...demote, actor: invited.account.accountId }), 400);
  assert.match(spoofed, /request\/invalid/);
  const protectedAdmin = expectHtml(await postForm(call, '/admin/control', web.headers, demote), 409);
  assert.match(protectedAdmin, /account\/last-admin/);
  const search = await postForm(call, '/console/audit', web.headers, { subject: demote.operationId });
  assert.equal(search.status, 303);
  assert.equal(search.headers.location, `/console/audit/${demote.operationId}`);
  const rejectedAudit = expectHtml(await call(search.headers.location, { headers: web.headers }));
  assert.match(rejectedAudit, /control\.rejected/);
  assert.ok(rejectedAudit.includes(admin.account.accountId));
  assert.ok(!rejectedAudit.includes(invited.token));
  const mutations = env.audit().filter(row => row.event === 'account.create');
  assert.deepEqual(mutations.map(({ actor, subject }) => [actor, subject]), [[admin.account.accountId, invited.account.accountId]]);

  const logout = await post(call, '/api/v1/auth/logout', { clientType: 'web' }, web.headers);
  assert.deepEqual(expectJson(logout, 200), { revoked: true });
  assert.equal(readCookie(logout, sessionCookie, 0), `${sessionCookie}=`);
  expectError(await call('/api/v1/me', { headers: { Cookie: web.headers.Cookie } }), 401, 'auth/invalid');
  assert.equal(expectJson(await call('/api/v1/me', { headers: { Cookie: user.headers.Cookie } }), 200).loginSessionId, user.principal.loginSessionId);

  const freshAdmin = await webLogin(call);
  const controlPath = '/api/v1/admin/control-operations';
  const role = (account, desiredRole) => ({ operationId: operationId(), expectedRevision: account.accountRevision,
    type: 'user.role.set', payload: { accountId: account.accountId, role: desiredRole } });
  expectJson(await post(call, controlPath, role(renamedMember, 'admin'), freshAdmin.headers), 200);
  const secondAdmin = await webLogin(call, input.username);
  const race = await Promise.all([
    post(call, controlPath, role(secondAdmin.principal.account, 'user'), freshAdmin.headers),
    post(call, controlPath, role(freshAdmin.principal.account, 'user'), secondAdmin.headers),
  ]);
  assert.deepEqual(race.map(response => response.status).sort(), [200, 401]);
  assert.equal(env.readDb("SELECT count(*) AS n FROM platform_users WHERE role='admin' AND status='active'")[0].n, 1);
});

test('self profile serves both web roles and App PoP, and password change retires only that account', async t => {
  const env = await setup(t);
  const { call } = env;
  const bootstrap = env.bootstrap();
  await activate(call, bootstrap.token);
  const admin = await webLogin(call);
  const memberName = 'profile.member';
  const invitation = expectJson(await post(call, '/api/v1/admin/users', {
    username: memberName, displayName: 'Initial Member', role: 'user', operationId: operationId(),
  }, admin.headers), 201);
  await activate(call, invitation.token);
  const member = await webLogin(call, memberName);
  for (const login of [admin, member]) {
    const page = expectHtml(await call('/me', { headers: login.headers }));
    assert.match(page, /action="\/me\/profile"/);
    assert.match(page, /action="\/me\/password"/);
    assert.match(page, /创建时间/);
  }
  const adminRename = await postForm(call, '/me/profile', admin.headers, { displayName: '负责人' });
  assert.equal(adminRename.status, 303);
  assert.equal(adminRename.headers.location, '/me#name-saved');
  expectError(await post(call, PLATFORM_WEB_PROFILE_PATH, { displayName: '拒绝' }, { ...member.headers, Origin: `${origin}/` }), 403, 'permission/denied');
  expectError(await post(call, PLATFORM_WEB_PROFILE_PATH, { displayName: '拒绝' }, { ...member.headers, 'X-CSRF-Token': admin.headers['X-CSRF-Token'] }), 403, 'permission/denied');
  expectError(await post(call, PLATFORM_WEB_PROFILE_PATH, { displayName: '拒绝', accountId: bootstrap.account.accountId }, member.headers), 400, 'request/invalid');
  assert.match(expectHtml(await postForm(call, '/me/profile', member.headers, { displayName: '  ' }), 400), /role="alert"/);
  const webProfile = expectJson(await post(call, PLATFORM_WEB_PROFILE_PATH, { displayName: ' 研发 <值班> ' }, member.headers), 200);
  assert.equal(webProfile.displayName, '研发 <值班>');
  assert.equal(webProfile.accountRevision, member.principal.account.accountRevision + 1);
  assert.equal(webProfile.username, memberName);
  assert.equal(webProfile.role, 'user');
  assert.doesNotMatch(JSON.stringify(webProfile), /accountEpoch|password|token/i);
  assert.match(expectHtml(await call('/me', { headers: member.headers })), /研发 &lt;值班&gt;/);

  const key = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, key, memberName)).send(), 200);
  const anotherKey = identityKey();
  const another = expectJson(await (await prepareAppLogin(call, anotherKey, memberName)).send(), 200);
  const prep = (path, body) => prepareProof(call, { path, body, key, identity: { deviceId }, token: login.accessToken,
    method: body === undefined ? 'GET' : 'POST' });
  expectError(await call(PLATFORM_APP_PROFILE_PATH, { headers: bearer(login.accessToken) }), 401, 'auth/invalid');
  const read = await prep(PLATFORM_APP_PROFILE_PATH);
  expectError(await read.send({ signer: anotherKey }), 401, 'auth/invalid');
  expectError(await read.send({ extraHeaders: { Cookie: member.headers.Cookie } }), 401, 'auth/invalid');
  assert.deepEqual(expectJson(await read.send(), 200), webProfile);
  expectError(await read.send(), 401, 'auth/replay');
  expectError(await (await prep(PLATFORM_APP_PROFILE_NAME_PATH, { displayName: '越权', role: 'admin' })).send(), 400, 'request/invalid');
  expectError(await (await prep(PLATFORM_APP_PROFILE_NAME_PATH, { displayName: `bad\u0000name` })).send(), 400, 'request/invalid');
  const rename = await prep(PLATFORM_APP_PROFILE_NAME_PATH, { displayName: ' 手机名称 ' });
  expectError(await rename.send({ payload: { displayName: '篡改' } }), 401, 'auth/invalid');
  const appProfile = expectJson(await rename.send(), 200);
  assert.equal(appProfile.displayName, '手机名称');
  assert.equal(appProfile.accountRevision, webProfile.accountRevision + 1);
  const sameName = expectJson(await (await prep(PLATFORM_APP_PROFILE_NAME_PATH, { displayName: '手机名称' })).send(), 200);
  assert.deepEqual(sameName, appProfile);
  const webAfterRename = expectJson(await call('/api/v1/me', { headers: member.headers }), 200);
  assert.equal(webAfterRename.loginSessionId, member.principal.loginSessionId);
  assert.equal(webAfterRename.account.accountEpoch, member.principal.account.accountEpoch);
  assert.equal(webAfterRename.account.displayName, appProfile.displayName);

  const newPassword = ' 新 密 码 🐋 ';
  const bad = await prep(PLATFORM_APP_PROFILE_PASSWORD_PATH, { currentPassword: 'incorrect-password', newPassword });
  expectError(await bad.send(), 403, 'auth/invalid');
  expectError(await bad.send(), 401, 'auth/replay');
  const candidate = await prep(PLATFORM_APP_PROFILE_PASSWORD_PATH, { currentPassword: password, newPassword });
  expectError(await candidate.send({ payload: { currentPassword: password, newPassword: `${newPassword} altered` } }), 401, 'auth/invalid');
  assert.deepEqual(expectJson(await candidate.send(), 200), { changed: true });
  expectError(await candidate.send(), 401, 'auth/invalid');
  expectError(await call('/api/v1/me', { headers: member.headers }), 401, 'auth/invalid');
  for (const token of [login.accessToken, another.accessToken]) expectError(await post(call, '/api/v1/auth/challenges', {
    path: PLATFORM_APP_PROFILE_PATH, bodyDigest: digest(''), deviceId, publicKey: null, registrationId: null, hostId: null,
  }, bearer(token)), 401, 'auth/invalid');
  for (const token of [login.refreshToken, another.refreshToken]) expectError(await post(call, '/api/v1/auth/challenges', {
    path: '/api/v1/auth/refresh', bodyDigest: digest('{}'), deviceId, publicKey: null, registrationId: null, hostId: null,
  }, bearer(token)), 401, 'auth/invalid');
  const preauth = await webCsrf(call);
  expectError(await post(call, '/api/v1/auth/login', { clientType: 'web', username: memberName, password }, preauth), 401, 'auth/invalid');
  const after = expectJson(await post(call, '/api/v1/auth/login', { clientType: 'web', username: memberName, password: newPassword }, preauth), 200);
  assert.equal(after.account.accountEpoch, member.principal.account.accountEpoch + 1);
  assert.equal(after.account.displayName, appProfile.displayName);
  assert.equal(expectJson(await call('/api/v1/me', { headers: admin.headers }), 200).account.displayName, '负责人');
  const passwordAudit = env.audit().filter(row => row.event === 'account.password-change');
  assert.deepEqual(passwordAudit.map(({ actor, subject }) => [actor, subject]), [[invitation.account.accountId, invitation.account.accountId]]);
  assert.doesNotMatch(JSON.stringify(env.audit()), /incorrect-password|新 密 码/);
});

test('App proof is bound to its body and Ed25519 key, consumed once and stays consumed after restart', async t => {
  const env = await setup(t);
  const { call } = env;
  const admin = env.bootstrap();
  await activate(call, admin.token);
  const phone = identityKey();
  const proof = await prepareAppLogin(call, phone);
  expectError(await proof.send({ signer: identityKey() }), 401, 'auth/invalid');
  expectError(await proof.send({ payload: { clientType: 'app', username, password: `${password}changed` } }), 401, 'auth/invalid');

  const results = await Promise.all([proof.send(), proof.send()]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 401]);
  const login = expectJson(results.find(response => response.status === 200), 200);
  expectError(results.find(response => response.status === 401), 401, 'auth/replay');
  assert.equal(login.principal.account.accountId, admin.account.accountId);
  assert.equal(login.principal.deviceKeyFingerprint, phone.fingerprint);
  assert.equal(login.rotation, 1);
  assert.equal(env.audit().filter(row => row.event === 'login.app.open').length, 1);
  const [{ consumed_at: consumedAt }] = env.readDb('SELECT consumed_at FROM platform_challenges WHERE id=?', proof.challenge.challengeId);
  assert.ok(Number.isSafeInteger(consumedAt));

  const unused = await prepareAppLogin(call, phone);
  await env.restart();
  expectError(await proof.send(), 401, 'auth/replay');
  const next = expectJson(await unused.send(), 200);
  assert.notEqual(next.principal.loginSessionId, login.principal.loginSessionId);
});

test('App refresh rotates once for concurrent retries and recovers a committed response loss only before restart', async t => {
  const env = await setup(t);
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const requestId = operationId();
  const [first, concurrent] = await Promise.all([
    prepareRefresh(call, phone, login.refreshToken, requestId), prepareRefresh(call, phone, login.refreshToken, requestId),
  ]);
  assert.notEqual(first.challenge.challengeId, concurrent.challenge.challengeId);
  const replies = await Promise.all([first.send(), concurrent.send()]);
  const rotated = expectJson(replies[0], 200);
  assert.deepEqual(expectJson(replies[1], 200), rotated);
  assert.equal(rotated.rotation, 2);
  assert.equal(rotated.principal.loginSessionId, login.principal.loginSessionId);
  assert.equal(rotated.principal.absoluteExpiresAt, login.principal.absoluteExpiresAt);
  assert.notEqual(rotated.accessToken, login.accessToken);
  assert.notEqual(rotated.refreshToken, login.refreshToken);
  const changedRequest = await prepareRefresh(call, phone, login.refreshToken, operationId());
  expectError(await changedRequest.send(), 409, 'operation/conflict');

  const lostRequestId = operationId();
  const lost = await prepareRefresh(call, phone, rotated.refreshToken, lostRequestId);
  // Skip the proof rate-counter commit, then fault after the refresh and witness have committed.
  env.loseCommittedResponse();
  expectError(await lost.send(), 503, 'authority/unavailable');
  const stored = env.readDb('SELECT rotation, access_token_hash, refresh_token_hash FROM platform_login_sessions WHERE login_session_id=?', login.principal.loginSessionId);
  assert.equal(stored[0].rotation, 3);
  expectError(await lost.send(), 401, 'auth/replay');

  const retry = await prepareRefresh(call, phone, rotated.refreshToken, lostRequestId);
  const recovered = expectJson(await retry.send(), 200);
  assert.equal(recovered.rotation, 3);
  assert.equal(recovered.principal.absoluteExpiresAt, login.principal.absoluteExpiresAt);
  assert.equal(stored[0].access_token_hash, digest(recovered.accessToken));
  assert.equal(stored[0].refresh_token_hash, digest(recovered.refreshToken));
  assert.equal(env.audit().filter(row => row.event === 'login.refresh').length, 2);

  const pendingRetry = await prepareRefresh(call, phone, rotated.refreshToken, lostRequestId);
  await env.restart();
  expectError(await pendingRetry.send(), 401, 'auth/invalid');
  const next = expectJson(await (await prepareRefresh(call, phone, recovered.refreshToken, operationId())).send(), 200);
  assert.equal(next.rotation, 4);
  assert.equal(next.principal.absoluteExpiresAt, login.principal.absoluteExpiresAt);
});

test('without a verified host capability, Gateway records initial exclusive as blocked and never delivers it', async t => {
  const env = await setup(t);
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const { accountId } = web.principal.account;
  const bridge = identityKey();
  const registration = await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge,
    identity: { hostId, publicKey: bridge.raw },
    body: { hostId, publicKey: bridge.raw, displayName: 'Approved host', description: 'Isolated HTTP test',
      osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  assert.equal(expectJson(await registration.send(), 202).approval, 'pending');

  const submit = (input) => post(call, '/api/v1/admin/control-operations', input, web.headers);
  const approval = await submit({ operationId: operationId(), type: 'instance.approval.set', expectedRevision: 0,
    payload: { hostId, approved: true } });
  assert.equal(expectJson(approval, 200).status, 'applied');
  const intent = { operationId: operationId(), type: 'instance.mode.set', expectedRevision: 1,
    payload: { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId } };
  const blocked = expectJson(await submit(intent), 200);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.error, 'instance/mode-blocked');
  assert.equal(blocked.resultRevision, null);

  await env.restart();
  assert.deepEqual(expectJson(await submit(intent), 200), blocked);
  const [instance] = expectJson(await call('/api/v1/admin/instances', { headers: web.headers }), 200);
  assert.equal(instance.approval, 'approved');
  assert.equal(instance.mode, null);
  assert.equal(instance.exclusiveOwnerAccountId, null);
  assert.equal(instance.appliedRevision, 0);
  const poll = await prepareProof(call, { method: 'GET', path: '/api/v1/bridge/control', key: bridge,
    identity: { hostId }, body: { afterCursor: 0, reconcileOperationIds: [intent.operationId], waitMs: 0 } });
  const result = expectJson(await poll.send(), 200);
  assert.equal(result.controlCursor, 0);
  assert.deepEqual(result.deliveries, []);
});

test('trust rebuild rejects prior authority state while preserving local project and session bytes', async t => {
  const before = await setup(t);
  const project = join(before.dir, 'host', 'project');
  const sessions = join(before.dir, 'host', 'sessions');
  mkdirSync(project, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  const localFiles = [[join(project, 'work.txt'), 'local project bytes\r\n'],
    [join(sessions, 'session.v4.jsonl'), '{"local":"session bytes"}\n']];
  for (const [file, bytes] of localFiles) writeFileSync(file, bytes);

  const bridge = identityKey();
  const phone = identityKey();
  const hostBody = { hostId, publicKey: bridge.raw, displayName: 'Re-registered test host', description: '',
    osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' };
  const registerHost = call => prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge,
    identity: { hostId, publicKey: bridge.raw }, body: hostBody });
  const registerPhone = (call, token) => prepareProof(call, { path: '/api/v1/registrations/phones', key: phone,
    token, identity: { deviceId }, body: { deviceId, publicKey: phone.raw } });
  const phoneLogin = async call => expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  await activate(before.call, before.bootstrap().token);
  const originalAdmin = await webLogin(before.call);
  const originalApp = await phoneLogin(before.call);
  const originalHostRegistration = await registerHost(before.call);
  assert.equal(expectJson(await originalHostRegistration.send(), 202).approval, 'pending');
  const approval = { operationId: operationId(), type: 'instance.approval.set', expectedRevision: 0,
    payload: { hostId, approved: true } };
  const controlPath = '/api/v1/admin/control-operations';
  assert.equal(expectJson(await post(before.call, controlPath, approval, originalAdmin.headers), 200).status, 'applied');
  const originalPhone = expectJson(await (await registerPhone(before.call, originalApp.accessToken)).send(), 202);
  const originalTrust = expectJson(await before.call('/api/v1/trust/keys'), 200).keyset;

  const rebuilt = await setup(t);
  const rebuiltTrust = expectJson(await rebuilt.call('/api/v1/trust/keys'), 200).keyset;
  assert.notEqual(rebuiltTrust.issuer, originalTrust.issuer);
  assert.notEqual(rebuiltTrust.kid, originalTrust.kid);
  expectError(await rebuilt.call('/api/v1/me', { headers: originalAdmin.headers }), 401, 'auth/invalid');
  expectError(await post(rebuilt.call, '/api/v1/auth/challenges', { path: '/api/v1/registrations/phones',
    bodyDigest: digest(platformCanonicalJson({ deviceId, publicKey: phone.raw })), deviceId, hostId: null,
    registrationId: null, publicKey: null }, bearer(originalApp.accessToken)), 401, 'auth/invalid');
  await activate(rebuilt.call, rebuilt.bootstrap().token);
  const rebuiltAdmin = await webLogin(rebuilt.call);
  assert.notEqual(rebuiltAdmin.principal.account.accountId, originalAdmin.principal.account.accountId);
  assert.deepEqual(expectJson(await rebuilt.call('/api/v1/admin/instances', { headers: rebuiltAdmin.headers }), 200), []);
  assert.deepEqual(rebuilt.readDb('SELECT operation_id FROM platform_control_operations'), []);
  assert.equal(expectJson(await (await registerHost(rebuilt.call)).send(), 202).approval, 'pending');
  const rebuiltApp = await phoneLogin(rebuilt.call);
  const rebuiltPhone = expectJson(await (await registerPhone(rebuilt.call, rebuiltApp.accessToken)).send(), 202);
  assert.equal(rebuiltPhone.approval, 'pending');
  assert.notEqual(rebuiltPhone.registrationId, originalPhone.registrationId);
  const [hostState] = expectJson(await rebuilt.call('/api/v1/admin/instances', { headers: rebuiltAdmin.headers }), 200);
  assert.equal(hostState.exclusiveOwnerAccountId, null);
  assert.equal(hostState.appliedRevision, 0);
  for (const [file, bytes] of localFiles) assert.deepEqual(readFileSync(file), Buffer.from(bytes));
});

test('approved fixture host applies signed control and a phone lease and receives a signed login revocation', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url') };
  const env = await setup(t, verifyPlatformControlFixtures([pin], [evidence]));
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const { accountId } = web.principal.account;
  const registerHost = await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge, identity: pin,
    body: { ...pin, displayName: 'Fixture Host', description: 'Loopback test host', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  assert.equal(expectJson(await registerHost.send(), 202).approval, 'pending');

  const submit = async (type, payload, expectedRevision, status = 202) => {
    const response = await post(call, '/api/v1/admin/control-operations', { type, payload, expectedRevision, operationId: operationId() }, web.headers);
    const operation = expectJson(response, status);
    assert.equal(operation.requestedBy, accountId);
    return operation;
  };
  const approvalIntent = { type: 'instance.approval.set', payload: { hostId, approved: true }, expectedRevision: 0, operationId: operationId() };
  for (const extra of [{ status: 'applied' }, { requestedBy: accountId }, { desiredRevision: 999 }, { unknownField: null }]) {
    expectError(await post(call, '/api/v1/admin/control-operations', { ...approvalIntent, ...extra }, web.headers), 400, 'request/invalid');
  }
  const approval = expectJson(await post(call, '/api/v1/admin/control-operations', approvalIntent, web.headers), 200);
  assert.equal(approval.status, 'applied');
  assert.equal(approval.requestedBy, accountId);
  const [approvedHost] = expectJson(await call('/api/v1/admin/instances', { headers: web.headers }), 200);
  assert.equal(approvedHost.hostId, hostId);
  assert.equal(approvedHost.approval, 'approved');
  assert.equal(approvedHost.hostKeyFingerprint, bridge.fingerprint);

  const bundle = expectJson(await call('/api/v1/trust/keys'), 200);
  const keyset = bundle.keyset;
  // The operator key is the root: it signs only the document; objects come from the dsh leaf.
  assert.equal(keyset.kid, env.signing.fingerprint);
  assert.equal(keyset.payload.root.publicKey, env.signing.raw);
  assert.equal(bootstrapTrust(bundle, { issuer: keyset.issuer, verify: verifyEd25519 }).ok, true);
  const dshLeaf = keyset.payload.keys.find(key => key.domain === 'dsh');
  function verifyEnvelope(envelope, purpose, audience = { kind: 'host', hostId }) {
    assert.equal(envelope.purpose, purpose);
    assert.equal(envelope.issuer, keyset.issuer);
    assert.equal(envelope.kid, dshLeaf.kid);
    assert.deepEqual(envelope.audience, audience);
    assert.ok(verifyLeaf(env, envelope));
    return envelope.payload;
  }

  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const registerPhone = await prepareProof(call, { path: '/api/v1/registrations/phones', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { deviceId, publicKey: phone.raw } });
  const registration = expectJson(await registerPhone.send(), 202);
  assert.equal(registration.approval, 'pending');
  assert.equal(registration.accountId, accountId);
  const { registrationId } = registration;

  const poll = (afterCursor = 0, reconcileOperationIds = []) => prepareProof(call, { method: 'GET', path: '/api/v1/bridge/control', key: bridge,
    identity: { hostId }, body: { afterCursor, reconcileOperationIds, waitMs: 0 } });
  const ack = delivery => {
    const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    return prepareProof(call, { path: '/api/v1/bridge/control-acks', key: bridge, identity: { hostId },
      body: { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) } });
  };
  const acknowledge = async (delivery, operation) => {
    assert.equal(delivery.operationId, operation.operationId);
    const result = expectJson(await (await ack(delivery)).send(), 200);
    assert.equal(result.operation.status, 'applied');
    assert.equal(result.operation.resultRevision, delivery.desiredRevision);
    return result.delivery.snapshot;
  };
  const leaseProof = (token, targetHost = hostId) => prepareProof(call, { path: '/api/v1/business-leases', key: phone, token,
    identity: { deviceId, hostId: targetHost, registrationId }, body: { hostId: targetHost, registrationId } });

  const mode = await submit('instance.mode.set', { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId }, 1);
  assert.equal(mode.status, 'pending_sync');
  const bridgeProof = await poll();
  expectError(await bridgeProof.send({ signer: identityKey() }), 401, 'auth/invalid');
  expectError(await bridgeProof.send({ payload: { afterCursor: 0, reconcileOperationIds: [], waitMs: 1 } }), 401, 'auth/invalid');
  const [modeDelivery] = expectJson(await bridgeProof.send(), 200).deliveries;
  expectError(await bridgeProof.send(), 401, 'auth/replay');
  // The delivery carries the exact signed proposal the host must durably commit before it
  // ACKs, so the ACK can never confirm bytes the host does not already hold.
  const proposed = verifyEnvelope(modeDelivery.snapshot, 'host-policy');
  assert.equal(proposed.policyRevision, modeDelivery.desiredRevision);
  assert.equal(proposed.mode, 'exclusive');
  assert.equal(proposed.exclusiveOwnerAccountId, accountId);
  assert.deepEqual(proposed.members, []);
  const modeEnvelope = await acknowledge(modeDelivery, mode);
  await env.restart();
  const reconciled = expectJson(await (await poll(modeDelivery.cursor, [mode.operationId])).send(), 200).reconciliation;
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].operation.status, 'applied');
  assert.deepEqual(reconciled[0].delivery.snapshot, modeEnvelope);
  const modeSnapshot = verifyEnvelope(modeEnvelope, 'host-policy');
  assert.equal(modeSnapshot.policyRevision, modeDelivery.desiredRevision);
  assert.equal(modeSnapshot.mode, 'exclusive');
  assert.equal(modeSnapshot.exclusiveOwnerAccountId, accountId);
  const [appliedHost] = expectJson(await call('/api/v1/admin/instances', { headers: web.headers }), 200);
  assert.equal(appliedHost.mode, 'exclusive');
  assert.equal(appliedHost.exclusiveOwnerAccountId, accountId);
  assert.equal(appliedHost.appliedRevision, modeDelivery.desiredRevision);
  expectError(await (await leaseProof(login.accessToken)).send(), 403, 'device/not-approved');

  await submit('registration.approval.set', { registrationId, approved: true }, 0, 200);
  const missingMember = { error: 'permission/denied', reason: 'missing-member' };
  assert.deepEqual(expectJson(await (await leaseProof(login.accessToken)).send(), 403), missingMember);
  assert.deepEqual(expectJson(await (await leaseProof(login.accessToken, `h_${'f'.repeat(32)}`)).send(), 403), missingMember);
  const member = await submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
  const [memberDelivery] = expectJson(await (await poll(modeDelivery.cursor)).send(), 200).deliveries;
  const memberSnapshot = verifyEnvelope(await acknowledge(memberDelivery, member), 'host-policy');
  assert.equal(memberSnapshot.mode, 'exclusive');
  assert.equal(memberSnapshot.exclusiveOwnerAccountId, accountId);
  assert.deepEqual(expectJson(await (await leaseProof(login.accessToken)).send(), 403),
    { error: 'permission/denied', reason: 'missing-phone-grant' });
  const grant = await submit('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'enabled' }, 3);
  const [grantDelivery] = expectJson(await (await poll(memberDelivery.cursor)).send(), 200).deliveries;
  expectError(await (await leaseProof(login.accessToken)).send(), 403, 'permission/denied');
  const policy = verifyEnvelope(await acknowledge(grantDelivery, grant), 'host-policy');
  assert.equal(policy.policyRevision, 4);

  const lease = verifyEnvelope(expectJson(await (await leaseProof(login.accessToken)).send(), 200), 'business-lease');
  assert.equal(lease.accountId, accountId);
  assert.equal(lease.deviceId, deviceId);
  assert.equal(lease.hostId, hostId);
  assert.equal(lease.registrationId, registrationId);
  assert.equal(lease.deviceKeyFingerprint, phone.fingerprint);
  assert.equal(lease.policyRevision, policy.policyRevision);
  assert.equal(lease.loginSessionId, login.principal.loginSessionId);
  assert.equal(lease.loginAbsoluteExpiresAt, login.principal.absoluteExpiresAt);
  assert.ok(lease.issuedAt < lease.expiresAt && lease.expiresAt <= lease.loginAbsoluteExpiresAt);

  const other = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const racingLeaseProof = await leaseProof(login.accessToken);
  const staleLeaseProof = await leaseProof(login.accessToken);
  const logout = await prepareProof(call, { path: '/api/v1/auth/logout', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  const [logoutResponse, leaseResponse] = await Promise.all([logout.send(), racingLeaseProof.send()]);
  assert.deepEqual(expectJson(logoutResponse, 200), { revoked: true });
  let maxIssuedLeaseExpiresAt = lease.expiresAt;
  if (leaseResponse.status === 200) {
    const racingLease = verifyEnvelope(expectJson(leaseResponse, 200), 'business-lease');
    assert.equal(racingLease.loginSessionId, login.principal.loginSessionId);
    maxIssuedLeaseExpiresAt = Math.max(maxIssuedLeaseExpiresAt, racingLease.expiresAt);
  } else {
    expectError(leaseResponse, 401, 'auth/invalid');
  }
  expectError(await staleLeaseProof.send(), 401, 'auth/invalid');

  const [revocationDelivery] = expectJson(await (await poll(grantDelivery.cursor)).send(), 200).deliveries;
  assert.equal(revocationDelivery.kind, 'login-revocation');
  const revocation = verifyEnvelope(revocationDelivery.revocation, 'login-revocation');
  assert.equal(revocation.loginSessionId, login.principal.loginSessionId);
  assert.equal(revocation.maxIssuedLeaseExpiresAt, maxIssuedLeaseExpiresAt);
  assert.equal(revocation.retainUntil, Math.max(maxIssuedLeaseExpiresAt, revocation.revokedAt) + PLATFORM_REPLAY_RETENTION_MS);
  const result = expectJson(await (await ack(revocationDelivery)).send(), 200);
  assert.equal(result.operation, null);
  assert.deepEqual(result.delivery.revocation, revocationDelivery.revocation);
  const settled = expectJson(await (await poll(revocationDelivery.cursor)).send(), 200);
  assert.equal(settled.controlCursor, revocationDelivery.cursor);
  assert.deepEqual(settled.deliveries, []);
  const unaffected = verifyEnvelope(expectJson(await (await leaseProof(other.accessToken)).send(), 200), 'business-lease');
  assert.equal(unaffected.loginSessionId, other.principal.loginSessionId);

  const modeRaceLogin = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const modeRaceLease = verifyEnvelope(expectJson(await (await leaseProof(modeRaceLogin.accessToken)).send(), 200), 'business-lease');
  const switching = await submit('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, revocationDelivery.desiredRevision);
  const [switchDelivery] = expectJson(await (await poll(revocationDelivery.cursor)).send(), 200).deliveries;
  const modeRaceLogout = await prepareProof(call, { path: '/api/v1/auth/logout', key: phone, token: modeRaceLogin.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  assert.deepEqual(expectJson(await modeRaceLogout.send(), 200), { revoked: true });
  const switched = verifyEnvelope(await acknowledge(switchDelivery, switching), 'host-policy');
  assert.equal(switched.mode, 'shared');
  assert.equal(switched.exclusiveOwnerAccountId, null);
  assert.ok(switched.revokedLoginSessions.some(r => r.loginSessionId === login.principal.loginSessionId));
  // The confirmed bytes are exactly the signed switch proposal; the logout that raced the
  // ACK keeps its own standalone revocation delivery at the next cursor.
  assert.ok(!switched.revokedLoginSessions.some(r => r.loginSessionId === modeRaceLease.loginSessionId));
  const [nextRevocation] = expectJson(await (await poll(switchDelivery.cursor)).send(), 200).deliveries;
  assert.equal(nextRevocation.cursor, switchDelivery.cursor + 1);
  assert.equal(verifyEnvelope(nextRevocation.revocation, 'login-revocation').loginSessionId, modeRaceLease.loginSessionId);
  assert.equal(expectJson(await (await ack(nextRevocation)).send(), 200).ack.status, 'applied');

  await env.restart(null);
  expectError(await (await leaseProof(other.accessToken)).send(), 409, 'instance/mode-blocked');
});

test('relationship edits distinguish pending delivery from stale revisions and sign full-lifetime policies', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const signature = sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url');
  const start = Date.now();
  let elapsed = 0;
  const env = await setup(t, verifyPlatformControlFixtures([pin], [{ ...pin, signature }]), {
    wall: () => start + elapsed, monotonic: () => elapsed,
  });
  const { call } = env;
  await activate(call, env.bootstrap().token);
  let admin = await webLogin(call);
  const { accountId } = admin.principal.account;
  const board = `/console/relationships/${accountId}`;
  const edit = (type, expectedRevision, fields) => postForm(call, '/admin/control', admin.headers, {
    type, target: hostId, workspaceAccount: accountId, operationId: operationId(), expectedRevision, ...fields,
  });
  const proof = (path, body, method) => prepareProof(call, { path, body, method, key: bridge,
    identity: path === '/api/v1/bridge/registrations' ? pin : { hostId } });
  const poll = async afterCursor => expectJson(await (await proof('/api/v1/bridge/control', {
    afterCursor, waitMs: 0, reconcileOperationIds: [],
  }, 'GET')).send(), 200);
  const ack = async delivery => {
    const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    return expectJson(await (await proof('/api/v1/bridge/control-acks', {
      ...result, resultDigest: controlAckResultDigest(hostId, delivery, result),
    })).send(), 200);
  };
  expectJson(await (await proof('/api/v1/bridge/registrations', { ...pin, displayName: 'Expiry fixture',
    description: 'Isolated', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' })).send(), 202);
  assert.equal((await edit('instance.approval.set', 0, { approval: 'yes' })).status, 303);
  const mode = expectJson(await post(call, '/api/v1/admin/control-operations', {
    type: 'instance.mode.set', payload: { hostId, mode: 'shared', exclusiveOwnerAccountId: null },
    operationId: operationId(), expectedRevision: 1,
  }, admin.headers), 202);
  const first = (await poll(0)).deliveries[0];
  assert.equal(first.operationId, mode.operationId);
  await ack(first);

  admin = await webLogin(call);
  const fields = { accountId, status: 'enabled' };
  const membership = await edit('instance.member.set', 2, fields);
  assert.equal(membership.status, 303, membership.text);
  const id = membership.headers.location.split('/').at(-1).split('#')[0];
  assert.equal(membership.headers.location, `${board}/${id}#${hostId}`);
  const repeated = await edit('instance.approval.set', 3, { approval: 'yes' });
  assert.equal(repeated.headers.location, `${board}/review-unchanged#${hostId}`);
  assert.match(expectHtml(await call(`${board}/review-unchanged`, { headers: admin.headers })), /该审核决定已记录/);
  assert.match(expectHtml(await edit('instance.member.set', 3, fields), 409), /仍有操作等待 Bridge 回执/);
  const stale = expectHtml(await edit('instance.member.set', 2, fields), 409);
  assert.match(stale, /页面已载入最新状态/);
  assert.ok(stale.includes(`"selectedNode":"${hostId}"`));
  assert.ok(stale.includes(`href="${board}#${hostId}"`));

  const [{ body }] = env.readDb('SELECT body FROM platform_control_outbox WHERE operation_id=?', id);
  const queued = JSON.parse(body);
  // Policies always get the full protocol lifetime: the active leaf key covers it by construction.
  assert.equal(queued.snapshot.expiresAt, queued.snapshot.issuedAt + 86_400_000);
  const applied = (await poll(first.cursor)).deliveries[0];
  assert.equal(applied.operationId, id);
  assert.deepEqual(applied.snapshot.payload, queued.snapshot);
  assert.ok(verifyLeaf(env, applied.snapshot));
  assert.deepEqual((await poll(first.cursor)).deliveries[0], applied);
  assert.equal((await ack(applied)).ack.status, 'applied');
  assert.match(expectHtml(await call(`${board}/${id}`, { headers: admin.headers })), /关联操作已提交 · 已生效/);
});

test('shared fixtures sign exact online share metadata, freeze ACL assignments and expose partial account restriction', async t => {
  const bridge = identityKey();
  const secondBridge = identityKey();
  const secondHostId = `h_${'3'.repeat(32)}`;
  const pin = { hostId, publicKey: bridge.raw };
  const secondPin = { hostId: secondHostId, publicKey: secondBridge.raw };
  const pins = [pin, secondPin];
  const signedFixture = (entry, key) => ({ ...entry,
    signature: sign(null, platformControlFixtureBytes(entry), key.privateKey).toString('base64url'),
  });
  const evidence = [signedFixture(pin, bridge), signedFixture(secondPin, secondBridge)];
  const start = Date.now();
  let elapsed = 0;
  const env = await setup(t, verifyPlatformControlFixtures(pins, evidence), {
    wall: () => start + elapsed, monotonic: () => elapsed,
  });
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const accountId = web.principal.account.accountId;
  const invited = expectJson(await post(call, '/api/v1/admin/users', {
    username: 'fixture.receiver', displayName: 'Fixture Admin', role: 'user', operationId: operationId(),
  }, web.headers), 201);
  const targetId = invited.account.accountId;
  await activate(call, invited.token);
  const recipient = await webLogin(call, 'fixture.receiver');
  const registerHost = await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge, identity: pin,
    body: { ...pin, displayName: 'Shared Fixture', description: 'Isolated', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  expectJson(await registerHost.send(), 202);

  const submit = (type, payload, expectedRevision, id = operationId()) => post(call, '/api/v1/admin/control-operations', {
    type, payload, expectedRevision, operationId: id,
  }, web.headers);
  const cursors = new Map();
  const bridgeKeys = new Map([[hostId, bridge], [secondHostId, secondBridge]]);
  const controlPoll = async (reconcileOperationIds = [], id = hostId) => expectJson(await (await prepareProof(call, {
    method: 'GET', path: '/api/v1/bridge/control', key: bridgeKeys.get(id), identity: { hostId: id },
    body: { afterCursor: cursors.get(id) ?? 0, waitMs: 0, reconcileOperationIds },
  })).send(), 200);
  const ack = async (delivery, id = hostId) => {
    const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    const response = await (await prepareProof(call, { path: '/api/v1/bridge/control-acks', key: bridgeKeys.get(id), identity: { hostId: id },
      body: { ...result, resultDigest: controlAckResultDigest(id, delivery, result) } })).send();
    cursors.set(id, delivery.cursor);
    return expectJson(response, 200);
  };
  const apply = async (type, payload, expectedRevision) => {
    const operation = expectJson(await submit(type, payload, expectedRevision), 202);
    const [delivery] = (await controlPoll([], payload.hostId)).deliveries;
    assert.equal(delivery.operationId, operation.operationId);
    assert.deepEqual((await ack(delivery, payload.hostId)).delivery.snapshot, delivery.snapshot);
    return delivery;
  };
  const instancePage = `/console/instances/${hostId}`;
  const versionsPage = async () => expectHtml(await call('/console/versions', { headers: web.headers }));
  const initialOverview = expectHtml(await call('/console', { headers: web.headers }));
  assert.ok(initialOverview.includes(`href="${instancePage}"`));
  const initialDetail = expectHtml(await call(instancePage, { headers: web.headers }));
  await t.test('only an administrator with session CSRF can change the console alias', async () => {
    assert.ok(initialDetail.includes(`action="${instancePage}"`));
    assert.match(initialDetail, /name="alias"/);
    const alias = 'Lab <east>';
    assert.equal((await postForm(call, instancePage, recipient.headers, { alias })).status, 403);
    assert.equal((await postForm(call, instancePage, web.headers, { alias, csrf: 'invalid' })).status, 403);
    for (const invalid of ['x'.repeat(129), 'one\ntwo']) {
      assert.equal((await postForm(call, instancePage, web.headers, { alias: invalid })).status, 400);
    }
    assert.equal((await postForm(call, instancePage, web.headers, {})).status, 400);
    const response = await postForm(call, instancePage, web.headers, { alias });
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, `${instancePage}#name-saved`);
    for (const page of ['/console', '/console/instances', instancePage, `${instancePage}/members`, `${instancePage}/resources`]) {
      assert.match(expectHtml(await call(page, { headers: web.headers })), /Lab &lt;east&gt;/);
    }
    assert.match(expectHtml(await call(instancePage, { headers: web.headers })), /Bridge 上报名称<\/dt><dd>Shared Fixture/);
    assert.equal((await postForm(call, instancePage, web.headers, { alias: '' })).status, 303);
    assert.doesNotMatch(expectHtml(await call(instancePage, { headers: web.headers })), /Lab &lt;east&gt;/);
  });
  const approve = controlForm(initialDetail, 'instance.approval.set');
  const hostReview = await postForm(call, '/admin/control', web.headers, { ...approve, approval: 'yes' });
  assert.equal(hostReview.status, 303);
  assert.equal(hostReview.headers.location, `${instancePage}/review/${approve.operationId}#review-receipt`);
  const hostReceipt = expectHtml(await call(hostReview.headers.location.split('#')[0], { headers: web.headers }));
  assert.match(hostReceipt, /审核操作已提交 · Gateway 已记录/);
  assert.ok(hostReceipt.includes(`href="/console/operations/${approve.operationId}"`));
  await apply('instance.mode.set', { hostId, mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  await t.test('resource drawer submits one nonmember grant and confirms revocation against signed Bridge receipts', async () => {
    const get = async (path, headers = web.headers) => expectHtml(await call(path, { headers }));
    const resourceId = `res_${randomBytes(16).toString('base64url')}`;
    const drawer = `${instancePage}/resources/${resourceId}`;
    const details = `/console/users/${targetId}`;
    const signed = async (action, body) => expectJson(await (await prepareProof(call, {
      path: `/api/v1/bridge/resources/${action}`, key: bridge, identity: { hostId }, body,
    })).send(), 200);
    assert.match(await get(`${instancePage}/resources`), /尚未上报接入资源/);
    await signed('report', { resources: [] });
    assert.match(await get(`${instancePage}/resources`), /实例已上报空清单/);
    assert.equal((await call(drawer, { headers: web.headers })).status, 404);
    await signed('report', { resourceId, reportRevision: 1, status: 'online', displayName: '归档 <NAS>', resourceType: 'NAS' });
    assert.match(await get(`${instancePage}/members`), /启用成员/);
    assert.ok((await get(`${instancePage}/resources`)).includes(`href="${drawer}"`));
    assert.equal((await call(drawer, { headers: recipient.headers })).status, 403);
    const drawerPage = await get(drawer);
    assert.match(drawerPage, /<dialog class="drawer"/);
    assert.match(drawerPage, /归档 &lt;NAS&gt;/);
    assert.match(drawerPage, /仅资源访问/);
    const grant = controlForm(drawerPage, 'resource.grant.set', targetId);
    const submitGrant = form => postForm(call, '/admin/control', web.headers, form);
    assert.equal((await submitGrant({ ...grant, csrf: 'invalid-token' })).status, 403);
    const response = await submitGrant(grant);
    assert.equal(response.status, 303);
    assert.match(await get(response.headers.location), /待实例同步/);
    assert.match(await get(details), /暂无已生效的资源授权/);
    const acknowledge = async (form, granted) => {
      const { operations } = await signed('poll', {});
      const delivery = operations.find(op => op.operationId === form.operationId);
      assert.equal(delivery.accountId, targetId);
      assert.equal(delivery.granted, granted);
      await signed('ack', { operationId: form.operationId, accountId: targetId, resourceId, granted, revision: delivery.revision, status: 'applied' });
    };
    await acknowledge(grant, true);
    assert.ok((await get(details)).includes(`href="${drawer}"`));
    assert.match(await get('/me', recipient.headers), /归档 &lt;NAS&gt;/);
    const grantedPage = await get(drawer);
    assert.match(grantedPage, /<details><summary>撤销访问<\/summary>/);
    const revoke = controlForm(grantedPage, 'resource.grant.set', targetId);
    assert.equal(revoke.granted, 'no');
    assert.equal((await submitGrant(revoke)).status, 303);
    assert.ok((await get(details)).includes(drawer));
    await acknowledge(revoke, false);
    assert.match(await get(details), /暂无已生效的资源授权/);
    assert.ok((await get(`${instancePage}/operations`)).includes(revoke.operationId));
  });
  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const { registrationId } = expectJson(await (await prepareProof(call, { path: '/api/v1/registrations/phones',
    key: phone, token: login.accessToken, identity: { deviceId }, body: { deviceId, publicKey: phone.raw } })).send(), 202);
  const peerPhone = identityKey();
  const peerLogin = expectJson(await (await prepareAppLogin(call, peerPhone, 'fixture.receiver')).send(), 200);
  const { registrationId: peerRegistrationId } = expectJson(await (await prepareProof(call, { path: '/api/v1/registrations/phones',
    key: peerPhone, token: peerLogin.accessToken, identity: { deviceId }, body: { deviceId, publicKey: peerPhone.raw } })).send(), 202);
  assert.notEqual(peerRegistrationId, registrationId);
  const reportAppVersion = (key, token, versionName, versionCode) => prepareProof(call, {
    path: PLATFORM_APP_VERSION_REPORT_PATH, key, token, identity: { deviceId }, body: { versionName, versionCode },
  });
  expectJson(await (await reportAppVersion(phone, login.accessToken, '2.1.0', 210)).send(), 200);
  expectJson(await (await reportAppVersion(peerPhone, peerLogin.accessToken, '2.2.0', 220)).send(), 200);
  const reportedOverview = expectHtml(await call('/console', { headers: web.headers }));
  assert.match(reportedOverview, /App 2\.1\.0 · 构建 210 · 1/);
  assert.match(reportedOverview, /App 2\.2\.0 · 构建 220 · 1/);
  const devicePath = `/console/devices/${registrationId}`;
  await t.test('phone aliases are admin-only and scoped to one registration', async () => {
    const alias = '  值班 <手机>  ';
    const save = (fields, headers = web.headers, overrides) => postForm(call, devicePath, headers, fields, overrides);
    assert.equal((await save({ alias }, recipient.headers)).status, 403);
    assert.equal((await save({ alias, csrf: 'invalid' })).status, 403);
    assert.equal((await save({ alias }, web.headers, { Origin: 'https://other.example' })).status, 403);
    for (const fields of [{ alias: 'x'.repeat(129) }, { alias: '一\n二' }, {}]) {
      assert.match(expectHtml(await save(fields), 400), /无法保存手机显示名称/);
    }
    const response = await save({ alias });
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, `${devicePath}#name-saved`);
    assert.match(expectHtml(await call('/console/devices', { headers: web.headers })), /值班 &lt;手机&gt;/);
    assert.match(expectHtml(await call(devicePath, { headers: web.headers })), /id="name-saved"/);
    assert.doesNotMatch(expectHtml(await call(`/console/devices/${peerRegistrationId}`, { headers: web.headers })), /<h1>值班 &lt;手机&gt;/);
    const registration = expectJson(await call('/api/v1/admin/registrations', { headers: web.headers }), 200)
      .find(item => item.registrationId === registrationId);
    assert.equal(registration.revision, 0);
    assert.equal(Object.hasOwn(registration, 'alias'), false);
    const [event] = env.audit().filter(item => item.event === 'registration.alias.set');
    assert.deepEqual([event.actor, event.subject], [accountId, registrationId]);
    const auditPath = `/console/audit/${registrationId}`;
    assert.match(expectHtml(await call(auditPath, { headers: web.headers })), /registration\.alias\.set/);
    assert.equal((await save({ alias: '' })).status, 303);
    assert.doesNotMatch(expectHtml(await call(devicePath, { headers: web.headers })), /值班 &lt;手机&gt;/);
  });
  const devicePage = expectHtml(await call(devicePath, { headers: web.headers }));
  assert.match(devicePage, /已上报 App 版本<\/dt><dd>2\.1\.0 · 构建 210/);
  assert.doesNotMatch(devicePage, /2\.2\.0 · 构建 220/);
  assert.ok(devicePage.includes(phone.fingerprint));
  assert.ok(devicePage.includes(peerPhone.fingerprint));
  assert.ok(devicePage.includes(`/console/devices/${peerRegistrationId}`));
  assert.ok(devicePage.includes(`/console/users/${targetId}`));
  assert.match(devicePage, /同一设备 ID 的其他登记/);
  assert.doesNotMatch(devicePage, /此账号的同一设备 ID 已更换密钥指纹/);
  const phoneDecision = controlForm(devicePage, 'registration.approval.set');
  const phoneReview = await postForm(call, '/admin/control', web.headers, { ...phoneDecision, approval: 'yes' });
  assert.equal(phoneReview.status, 303);
  assert.equal(phoneReview.headers.location, `${devicePath}/review/${phoneDecision.operationId}#review-receipt`);
  assert.match(expectHtml(await call(phoneReview.headers.location.split('#')[0], { headers: web.headers })), /审核操作已提交/);
  await apply('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
  await apply('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'enabled' }, 3);
  const ownPhone = expectHtml(await call('/me', { headers: web.headers }));
  assert.ok(ownPhone.includes(registrationId));
  assert.match(ownPhone, /策略授权有效/);
  const otherAccount = expectHtml(await call('/me', { headers: recipient.headers }));
  assert.ok(otherAccount.includes(peerRegistrationId));
  assert.ok(otherAccount.includes(peerPhone.fingerprint));
  assert.match(otherAccount, /已上报 App 版本<\/dt><dd>2\.2\.0 · 构建 220/);
  assert.doesNotMatch(otherAccount, /2\.1\.0 · 构建 210/);
  assert.ok(!otherAccount.includes(registrationId));
  assert.ok(!otherAccount.includes(phone.fingerprint));
  assert.ok(!otherAccount.includes(hostId));
  const bindingPoll = await controlPoll();
  assert.deepEqual(bindingPoll.phoneBindings.map(({ accountId, registrationId, deviceId, publicKey }) =>
    ({ accountId, registrationId, deviceId, publicKey })), [{ accountId, registrationId, deviceId, publicKey: phone.raw }]);
  const ownerLease = expectJson(await (await prepareProof(call, { path: '/api/v1/business-leases',
    key: phone, token: login.accessToken, identity: { deviceId, hostId, registrationId }, body: { hostId, registrationId } })).send(), 200);
  const share = { ownerLease, sessionId: 'session-owned-in-bridge', operationId: `b${operationId()}`,
    expectedAclRevision: 6, sharedWithAccountIds: [targetId] };
  const shareProof = body => prepareProof(call, { path: PLATFORM_SHARE_AUTHORIZATIONS_PATH, key: bridge, identity: { hostId }, body });
  expectError(await post(call, PLATFORM_SHARE_AUTHORIZATIONS_PATH, share), 401, 'auth/invalid');
  expectError(await (await shareProof(share)).send(), 403, 'permission/denied');
  await apply('instance.member.set', { hostId, accountId: targetId, status: 'enabled' }, 4);
  expectError(await (await shareProof({ ...share, transcript: 'never-upload-content' })).send(), 400, 'request/invalid');
  expectError(await (await shareProof({ ...share, sharedWithAccountIds: [targetId, targetId] })).send(), 400, 'request/invalid');
  expectError(await (await shareProof({ ...share, ownerLease: { ...ownerLease,
    signature: randomBytes(64).toString('base64url') } })).send(), 401, 'auth/invalid');
  const proof = await shareProof(share);
  assert.equal(proof.challenge.purpose, 'session-share');
  expectError(await proof.send({ signer: identityKey() }), 401, 'auth/invalid');
  expectError(await proof.send({ payload: { ...share, sharedWithAccountIds: [] } }), 401, 'auth/invalid');
  const { receipt } = expectJson(await proof.send(), 200);
  assert.equal(receipt.purpose, 'session-share-receipt');
  assert.equal(receipt.issuer, ownerLease.issuer);
  assert.deepEqual(receipt.audience, { kind: 'host', hostId });
  assert.ok(verifyLeaf(env, receipt));
  const { nonce, issuedAt, expiresAt } = receipt.payload;
  assert.equal(Buffer.from(nonce, 'base64url').length, 32);
  assert.ok(issuedAt < expiresAt && expiresAt - issuedAt <= 60_000 && expiresAt <= ownerLease.payload.expiresAt);
  assert.deepEqual(receipt.payload, { schemaVersion: 1, hostId, ownerAccountId: accountId, sessionId: share.sessionId,
    operationId: share.operationId, expectedAclRevision: 6, sharedWithDigest: digest(platformShareTargetBytes([targetId])),
    nonce, issuedAt, expiresAt });
  expectError(await proof.send(), 401, 'auth/replay');
  assert.deepEqual(expectJson(await (await shareProof(share)).send(), 200), { receipt });
  expectError(await (await shareProof({ ...share, sharedWithAccountIds: [] })).send(), 409, 'operation/conflict');
  assert.equal(env.audit().filter(row => row.event === 'session-share.issue').length, 1);

  const listing = `/api/v1/admin/instances/${hostId}/unassigned-sessions`;
  const inventory = { policyRevision: 5, sessions: [
    { sessionId: 'session-unassigned', workspaceId: 'workspace-opaque', createdAt: 17, status: 'unassigned', aclRevision: 3 },
    { sessionId: 'session-unknown', workspaceId: null, createdAt: null, status: 'unknown', aclRevision: null },
  ] };
  const report = body => prepareProof(call, { path: PLATFORM_BRIDGE_SESSION_REPORTS_PATH, key: bridge, identity: { hostId }, body });
  const assign = (sessionId, expectedAclRevision) => submit('session.owner.assign', { hostId, sessionId,
    ownerAccountId: targetId, ...(expectedAclRevision === undefined ? {} : { expectedAclRevision }) }, 5);
  expectError(await call(listing), 401, 'auth/invalid');
  expectError(await call(listing, { headers: recipient.headers }), 403, 'permission/denied');
  expectError(await assign('session-unassigned', 3), 409, 'revision/conflict');
  expectError(await (await report({ ...inventory, policyRevision: 4 })).send(), 409, 'revision/conflict');
  expectError(await (await report({ ...inventory, sessions: [{ ...inventory.sessions[0], title: 'never-upload-content' }] })).send(), 400, 'request/invalid');
  const reportProof = await report(inventory);
  const { observedAt } = expectJson(await reportProof.send(), 200);
  expectError(await reportProof.send(), 401, 'auth/replay');
  assert.deepEqual(expectJson(await call(listing, { headers: web.headers }), 200), { hostId, policyRevision: 5,
    observedAt, fresh: true, sessions: inventory.sessions });
  expectError(await assign('session-unknown', 3), 409, 'revision/conflict');
  expectError(await assign('session-unassigned', 4), 409, 'revision/conflict');
  expectError(await assign('session-unassigned', undefined), 400, 'request/invalid');
  const freshPage = expectHtml(await call(instancePage, { headers: web.headers }));
  assert.match(freshPage, /签名清单有效/);
  assert.match(freshPage, /session-unassigned[\s\S]*workspace-opaque[\s\S]*session-unknown/);
  assert.doesNotMatch(freshPage, /never-upload-content|session-owned-in-bridge/);
  const assignment = controlForm(freshPage, 'session.owner.assign');
  assert.equal(assignment.sessionId, 'session-unassigned');
  assert.equal(assignment.aclRevision, '3');
  assert.equal(assignment.expectedRevision, '5');
  assert.equal((freshPage.match(/name="type" value="session.owner.assign"/g) ?? []).length, 1);
  const conflict = expectHtml(await postForm(call, '/admin/control', web.headers, { ...assignment, accountId: targetId, aclRevision: '4' }), 409);
  assert.match(conflict, /revision\/conflict/);
  assert.ok(conflict.includes(`${instancePage}#first-assignment`));
  const request = await postForm(call, '/admin/control', web.headers, { ...assignment, accountId: targetId });
  assert.equal(request.status, 303);
  const resultPath = `/console/operations/${assignment.operationId}`;
  assert.equal(request.headers.location, resultPath);
  const awaiting = expectHtml(await call(resultPath, { headers: web.headers }));
  assert.match(awaiting, /等待实例同步/);
  assert.doesNotMatch(awaiting, /<dt>结果摘要<\/dt>/);
  const accountAudit = expectHtml(await call(`/console/audit/${targetId}`, { headers: web.headers }));
  assert.ok(accountAudit.includes(resultPath));
  const [firstDelivery] = (await controlPoll()).deliveries;
  assert.equal(firstDelivery.operationId, assignment.operationId);
  assert.equal(firstDelivery.snapshot.payload.policyRevision, Number(assignment.expectedRevision) + 1);
  assert.equal(firstDelivery.snapshot.payload.mode, 'shared');
  assert.equal(firstDelivery.operation.payload.expectedAclRevision, 3);
  assert.equal(expectJson(await call(listing, { headers: web.headers }), 200).fresh, false);
  await env.restart();
  const unobserved = expectHtml(await call(instancePage, { headers: web.headers }));
  assert.match(unobserved, /Gateway 启动后尚未收到联系/);
  assert.match(unobserved, /Gateway 启动后尚未收到签名清单/);
  const restartedVersions = await versionsPage();
  assert.match(restartedVersions, /Gateway 启动后尚未联系/);
  assert.doesNotMatch(restartedVersions, /主机在线|主机离线/);
  assert.doesNotMatch(unobserved, /申请首次分配/);
  assert.match(expectHtml(await call(resultPath, { headers: web.headers })), /等待核实/);
  assert.deepEqual(expectJson(await (await shareProof(share)).send(), 200), { receipt });
  const [retriedDelivery] = (await controlPoll()).deliveries;
  assert.deepEqual(retriedDelivery, firstDelivery);
  const unknown = { operationId: retriedDelivery.operationId, controlCursor: retriedDelivery.cursor, status: 'unknown',
    resultRevision: null, error: null };
  const unknownDigest = controlAckResultDigest(hostId, retriedDelivery, unknown);
  expectJson(await (await prepareProof(call, { path: '/api/v1/bridge/control-acks', key: bridge, identity: { hostId },
    body: { ...unknown, resultDigest: unknownDigest } })).send(), 200);
  cursors.set(hostId, retriedDelivery.cursor);
  const uncertain = expectHtml(await call(resultPath, { headers: web.headers }));
  assert.match(uncertain, /等待核实/);
  assert.match(uncertain, /ACK 状态<\/dt><dd><code>unknown<\/code>/);
  assert.ok(uncertain.includes(unknownDigest));
  const [reconciliation] = (await controlPoll([assignment.operationId])).reconciliation;
  assert.deepEqual(reconciliation.delivery, retriedDelivery);
  const confirmed = await ack(reconciliation.delivery);
  assert.deepEqual(confirmed.delivery, firstDelivery);
  const resolved = expectHtml(await call(resultPath, { headers: web.headers }));
  assert.match(resolved, /Bridge 最终确认/);
  assert.ok(resolved.includes(confirmed.ack.resultDigest));
  assert.match(resolved, /查询原操作 ID/);
  const lookup = await postForm(call, '/console/operations', web.headers, { operationId: assignment.operationId });
  assert.equal(lookup.status, 303);
  assert.equal(lookup.headers.location, resultPath);
  const auditPage = expectHtml(await call(`/console/audit/${assignment.operationId}`, { headers: web.headers }));
  assert.match(auditPage, /control\.submit/);
  assert.match(auditPage, /control\.ack/);
  assert.match(auditPage, /Bridge 已生效/);
  assert.deepEqual((await controlPoll([assignment.operationId])).reconciliation[0].delivery, firstDelivery);
  assert.deepEqual(expectJson(await call(listing, { headers: web.headers }), 200), { hostId, policyRevision: null,
    observedAt: null, fresh: false, sessions: [] });
  const newInventory = { policyRevision: 6, sessions: [{ ...inventory.sessions[0], sessionId: 'session-still-unassigned' }] };
  elapsed += 59_000;
  const freshReport = expectJson(await (await report(newInventory)).send(), 200);
  elapsed += 59_999;
  assert.match(expectHtml(await call(instancePage, { headers: web.headers })), /在线 · 最近收到签名联系/);
  const recentlyOnline = await versionsPage();
  assert.match(recentlyOnline, /主机在线/);
  assert.ok(recentlyOnline.includes(new Date(freshReport.observedAt).toISOString()));
  elapsed += 1;
  assert.deepEqual(expectJson(await call(listing, { headers: web.headers }), 200), { hostId, policyRevision: 6,
    observedAt: freshReport.observedAt, fresh: false, sessions: [] });
  const stalePage = expectHtml(await call(instancePage, { headers: web.headers }));
  assert.match(stalePage, /离线 · 近期未收到签名联系/);
  assert.match(stalePage, /清单已过期/);
  assert.doesNotMatch(stalePage, /申请首次分配|session-still-unassigned/);
  assert.match(await versionsPage(), /主机离线/);
  elapsed += 30_000;
  assert.match(expectHtml(await call(instancePage, { headers: web.headers })), /离线 · 近期未收到签名联系/);
  assert.match(await versionsPage(), /主机离线/);
  expectError(await submit('session.owner.assign', { hostId, sessionId: newInventory.sessions[0].sessionId,
    ownerAccountId: targetId, expectedAclRevision: 3 }, 6), 409, 'revision/conflict');
  expectError(await (await shareProof(share)).send(), 401, 'auth/expired');

  const grantRestriction = expectJson(await submit('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'revoked' }, 6), 202);
  const denied = expectJson(await (await shareProof(share)).send(), 403);
  assert.deepEqual(denied, { error: 'permission/denied' });
  const [restrictionDelivery] = (await controlPoll()).deliveries;
  assert.equal(restrictionDelivery.operationId, grantRestriction.operationId);
  await ack(restrictionDelivery);
  const historical = expectHtml(await call(resultPath, { headers: web.headers }));
  assert.match(historical, /操作结果修订<\/dt><dd><code>6<\/code>/);
  assert.match(historical, /实例当前生效修订<\/dt><dd><code>7<\/code>/);
  assert.ok(historical.includes(confirmed.ack.resultDigest));

  const conflictInventory = { ...newInventory, policyRevision: 7 };
  expectJson(await (await report(conflictInventory)).send(), 200);
  const conflictForm = controlForm(expectHtml(await call(instancePage, { headers: web.headers })), 'session.owner.assign');
  const secondRequest = await postForm(call, '/admin/control', web.headers, { ...conflictForm, accountId: targetId });
  assert.equal(secondRequest.status, 303);
  const [raceDelivery] = (await controlPoll()).deliveries;
  assert.equal(raceDelivery.operationId, conflictForm.operationId);
  const blocked = { operationId: raceDelivery.operationId, controlCursor: raceDelivery.cursor, status: 'blocked',
    resultRevision: null, error: 'revision/conflict' };
  const blockedDigest = controlAckResultDigest(hostId, raceDelivery, blocked);
  expectJson(await (await prepareProof(call, { path: '/api/v1/bridge/control-acks', key: bridge, identity: { hostId },
    body: { ...blocked, resultDigest: blockedDigest } })).send(), 200);
  const blockedPage = expectHtml(await call(secondRequest.headers.location, { headers: web.headers }));
  assert.match(blockedPage, /已阻止/);
  assert.match(blockedPage, /revision\/conflict/);
  assert.ok(blockedPage.includes(blockedDigest));
  assert.ok(blockedPage.includes(`${instancePage}#first-assignment`));
  const logout = await prepareProof(call, { path: '/api/v1/auth/logout', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  expectJson(await logout.send(), 200);
  expectError(await (await shareProof(share)).send(), 401, 'auth/invalid');

  const peerPath = `/console/devices/${peerRegistrationId}`;
  const revokePeer = controlForm(expectHtml(await call(peerPath, { headers: web.headers })), 'registration.status.set');
  const revokedPeer = await postForm(call, '/admin/control', web.headers, { ...revokePeer, status: 'revoked' });
  assert.equal(revokedPeer.status, 303);
  const replacement = identityKey();
  const replacementLogin = expectJson(await (await prepareAppLogin(call, replacement, 'fixture.receiver')).send(), 200);
  const { registrationId: replacementId } = expectJson(await (await prepareProof(call, { path: '/api/v1/registrations/phones',
    key: replacement, token: replacementLogin.accessToken, identity: { deviceId }, body: { deviceId, publicKey: replacement.raw } })).send(), 202);
  const replacementPage = expectHtml(await call(`/console/devices/${replacementId}`, { headers: web.headers }));
  assert.match(replacementPage, /此账号的同一设备 ID 已更换密钥指纹/);
  assert.ok(replacementPage.includes(peerPhone.fingerprint));
  assert.ok(replacementPage.includes(replacement.fingerprint));
  assert.ok(replacementPage.includes(peerPath));

  expectJson(await (await prepareProof(call, { path: '/api/v1/bridge/registrations', key: secondBridge, identity: secondPin,
    body: { ...secondPin, displayName: 'Second shared fixture', description: 'Isolated', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } })).send(), 202);
  expectJson(await submit('instance.approval.set', { hostId: secondHostId, approved: true }, 0), 200);
  await apply('instance.mode.set', { hostId: secondHostId, mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  const secondMembership = await apply('instance.member.set', { hostId: secondHostId, accountId: targetId, status: 'enabled' }, 2);
  assert.ok(secondMembership.snapshot.payload.members.some(member => member.accountId === targetId && member.status === 'enabled'));
  const userDetail = expectHtml(await call(`/console/users/${targetId}`, { headers: web.headers }));
  assert.ok(userDetail.includes(`/console/instances/${hostId}`));
  assert.ok(userDetail.includes(`/console/instances/${secondHostId}`));
  const disable = controlForm(userDetail, 'user.status.set');
  const disableRequest = await postForm(call, '/admin/control', web.headers, { ...disable, status: 'disabled' });
  const disableResult = `/console/operations/${disable.operationId}`;
  assert.equal(disableRequest.status, 303);
  assert.equal(disableRequest.headers.location, `/console/users/${targetId}/receipt/${disable.operationId}#review-receipt`);
  assert.ok(expectHtml(await call(disableRequest.headers.location.split('#')[0], { headers: web.headers })).includes(`href="${disableResult}"`));
  expectError(await call('/api/v1/me', { headers: recipient.headers }), 401, 'auth/invalid');
  const disablePending = expectHtml(await call(disableResult, { headers: web.headers }));
  assert.match(disablePending, /Gateway 已记录/);
  assert.match(disablePending, /Gateway 租约签发<\/dt><dd>已停止对此目标签发于/);
  assert.match(disablePending, /策略投递/);
  assert.match(disablePending, /等待实例同步/);
  assert.doesNotMatch(disablePending, /<dt>结果摘要<\/dt>/);
  const [priorLogoutDelivery] = (await controlPoll()).deliveries;
  assert.equal(priorLogoutDelivery.kind, 'login-revocation');
  const priorLogoutResult = await ack(priorLogoutDelivery);
  const stillPending = expectHtml(await call(disableResult, { headers: web.headers }));
  assert.match(stillPending, /等待实例同步/);
  assert.ok(!stillPending.includes(priorLogoutResult.ack.resultDigest));
  const [accountPolicyDelivery] = (await controlPoll()).deliveries;
  assert.equal(accountPolicyDelivery.kind, 'policy');
  assert.notEqual(accountPolicyDelivery.operationId, disable.operationId);
  assert.ok(disablePending.includes(accountPolicyDelivery.operationId));
  const accountPolicyResult = await ack(accountPolicyDelivery);
  const [secondPolicy] = (await controlPoll([], secondHostId)).deliveries;
  assert.equal(secondPolicy.kind, 'policy');
  assert.notEqual(secondPolicy.operationId, disable.operationId);
  assert.notEqual(secondPolicy.operationId, accountPolicyDelivery.operationId);
  assert.ok(disablePending.includes(secondPolicy.operationId));
  const deliveryCard = (page, id) => {
    const card = page.match(new RegExp(`<article><h3>投递 ${id}</h3>[\\s\\S]*?</article>`))?.[0];
    assert.ok(card, `missing card for ${id}`);
    return card;
  };
  const disableConfirmed = expectHtml(await call(disableResult, { headers: web.headers }));
  const confirmedCard = deliveryCard(disableConfirmed, accountPolicyDelivery.operationId);
  assert.match(confirmedCard, new RegExp(hostId));
  assert.match(confirmedCard, /Gateway 确认生效时间/);
  assert.ok(confirmedCard.includes(accountPolicyResult.ack.resultDigest));
  assert.ok(confirmedCard.includes(`<dt>结果修订</dt><dd><code>${accountPolicyResult.ack.resultRevision}</code>`));
  const pendingCard = deliveryCard(disableConfirmed, secondPolicy.operationId);
  assert.match(pendingCard, new RegExp(secondHostId));
  assert.match(pendingCard, /等待实例同步/);
  assert.ok(pendingCard.includes(`<dt>实例当前期望修订</dt><dd><code>${secondPolicy.desiredRevision}</code>`));
  assert.ok(pendingCard.includes(`<dt>实例当前生效修订</dt><dd><code>${secondMembership.desiredRevision}</code>`));
  assert.doesNotMatch(pendingCard, /Bridge 最终确认|Gateway 确认生效时间/);
  assert.match(expectHtml(await call('/console', { headers: web.headers })), new RegExp(disable.operationId));
  elapsed += 60_000;
  const offline = deliveryCard(expectHtml(await call(disableResult, { headers: web.headers })), secondPolicy.operationId);
  assert.match(offline, /离线 · 近期未收到签名联系/);
  assert.match(offline, /等待核实/);
  assert.doesNotMatch(offline, /Bridge 最终确认|Gateway 确认生效时间/);
  const disableAudit = expectHtml(await call(`/console/audit/${disable.operationId}`, { headers: web.headers }));
  assert.ok(disableAudit.includes(accountPolicyDelivery.operationId));
  assert.match(disableAudit, /control\.ack/);
  assert.match(disableAudit, /Bridge 已生效/);

  await env.restart(null);
  expectError(await (await shareProof(share)).send(), 409, 'instance/mode-blocked');
  expectError(await (await report({ ...inventory, sessions: [] })).send(), 409, 'instance/mode-blocked');
});

test('App computer directory exposes only current account presence from authenticated Bridge contact', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const signedPin = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url') };
  const start = Date.now();
  let elapsed = 0;
  const env = await setup(t, verifyPlatformControlFixtures([pin], [signedPin]), {
    wall: () => start + elapsed, monotonic: () => elapsed,
  });
  const { call } = env;
  await activate(call, env.bootstrap().token);
  const admin = await webLogin(call);
  const accountId = admin.principal.account.accountId;
  const otherUsername = 'fixture.other-presence';
  const other = expectJson(await post(call, '/api/v1/admin/users', {
    username: otherUsername, displayName: 'Other account', role: 'user', operationId: operationId(),
  }, admin.headers), 201);
  await activate(call, other.token);
  const appAccess = async (key, loginUsername) => expectJson(await (await prepareAppLogin(call, key, loginUsername)).send(), 200).accessToken;
  const phone = identityKey(), otherPhone = identityKey();
  const token = await appAccess(phone, username), otherToken = await appAccess(otherPhone, otherUsername);
  const path = '/api/v1/app/instances';
  const extraHeaders = { [PLATFORM_INSTANCE_PRESENCE_HEADER]: PLATFORM_INSTANCE_PRESENCE_VERSION };
  const proof = (key, token) => prepareProof(call, { path, method: 'GET', key, token, identity: { deviceId } });
  const directory = async (key = phone, access = token) => {
    const response = await (await proof(key, access)).send({ extraHeaders });
    assert.equal(response.headers['cache-control'], 'no-store');
    const data = expectJson(response, 200);
    assert.deepEqual(parsePlatformComputerDirectory(data), data);
    return data;
  };
  expectError(await call(path, { headers: { ...extraHeaders, ...bearer(token) } }), 401, 'auth/invalid');
  expectError(await (await proof(phone, token)).send({ extraHeaders, signer: otherPhone }), 401, 'auth/invalid');

  expectJson(await (await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge, identity: pin,
    body: { ...pin, displayName: 'Presence fixture', description: 'Isolated', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } })).send(), 202);
  const submit = async (type, expectedRevision, payload, status) => expectJson(await post(call, '/api/v1/admin/control-operations', {
    type, expectedRevision, payload: { hostId, ...payload }, operationId: operationId(),
  }, admin.headers), status);
  let cursor = 0;
  const hostProof = (path, body, method) => prepareProof(call, { path, body, method, key: bridge, identity: { hostId } });
  const poll = () => hostProof('/api/v1/bridge/control', { afterCursor: cursor, waitMs: 0, reconcileOperationIds: [] }, 'GET');
  const apply = async (type, revision, payload) => {
    const operation = await submit(type, revision, payload, 202);
    const [delivery] = expectJson(await (await poll()).send(), 200).deliveries;
    assert.equal(delivery.operationId, operation.operationId);
    const ack = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    expectJson(await (await hostProof('/api/v1/bridge/control-acks', { ...ack, resultDigest: controlAckResultDigest(hostId, delivery, ack) })).send(), 200);
    cursor = delivery.cursor;
  };
  await submit('instance.approval.set', 0, { approved: true }, 200);
  await apply('instance.mode.set', 1, { mode: 'shared', exclusiveOwnerAccountId: null });
  await apply('instance.member.set', 2, { accountId, status: 'enabled' });

  const observed = await directory();
  assert.deepEqual(observed.rows.map(row => row.hostId), [hostId]);
  assert.deepEqual(observed.presence, [{ hostId, state: 'online', validForMs: PLATFORM_INSTANCE_PRESENCE_MS }]);
  const legacy = expectJson(await (await proof(phone, token)).send(), 200);
  assert.deepEqual(legacy, observed.rows);
  assert.deepEqual(legacy.map(parsePlatformInstance), legacy);
  const unsupported = expectJson(await (await proof(phone, token)).send({ extraHeaders: { [PLATFORM_INSTANCE_PRESENCE_HEADER]: '2' } }), 200);
  assert.deepEqual(unsupported, legacy);
  assert.deepEqual(await directory(otherPhone, otherToken), { schemaVersion: 1, rows: [], presence: [] });

  elapsed += PLATFORM_INSTANCE_PRESENCE_MS - 1;
  assert.deepEqual((await directory()).presence, [{ hostId, state: 'online', validForMs: 1 }]);
  elapsed++;
  expectError(await (await poll()).send({ signer: identityKey() }), 401, 'auth/invalid');
  assert.deepEqual((await directory()).presence, [{ hostId, state: 'offline', validForMs: PLATFORM_INSTANCE_PRESENCE_MS }]);
  await env.restart();
  assert.deepEqual((await directory()).presence, []);
  expectJson(await (await poll()).send(), 200);
  assert.deepEqual((await directory()).presence, observed.presence);

  await submit('instance.member.set', 3, { accountId, status: 'disabled' }, 202);
  assert.deepEqual((await directory()).presence, [], 'restriction hides presence before the Bridge acknowledges it');
});

test('E-01 and E-02: signed dual-host logout evidence and cross-account phone audit survive restart', async t => {
  const hosts = [hostId, `h_${'3'.repeat(32)}`].map(hostId => {
    const key = identityKey();
    const pin = { hostId, publicKey: key.raw };
    const evidence = { ...pin, signature: sign(null, platformControlFixtureBytes(pin), key.privateKey).toString('base64url') };
    return { hostId, key, pin, evidence, cursor: 0, revision: 0 };
  });
  const start = Date.now();
  let elapsed = 0;
  const env = await setup(t, verifyPlatformControlFixtures(hosts.map(host => host.pin), hosts.map(host => host.evidence)), {
    wall: () => start + elapsed, monotonic: () => elapsed,
  });
  const { call } = env;
  const clockTime = () => new Date(start + elapsed).toISOString();
  await activate(call, env.bootstrap().token);
  const admin = await webLogin(call);
  const adminId = admin.principal.account.accountId;
  const loginUsername = 'fixture.phone-owner';
  const invited = expectJson(await post(call, '/api/v1/admin/users', {
    username: loginUsername, displayName: 'Fixture phone owner', role: 'user', operationId: operationId(),
  }, admin.headers), 201);
  await activate(call, invited.token);
  const owner = await webLogin(call, loginUsername);
  const accountId = owner.principal.account.accountId;
  const phone = identityKey();
  const appLogin = async () => expectJson(await (await prepareAppLogin(call, phone, loginUsername)).send(), 200);
  const login = await appLogin();
  const survivor = await appLogin();
  assert.notEqual(login.principal.loginSessionId, survivor.principal.loginSessionId);
  const { registrationId } = expectJson(await (await prepareProof(call, { path: '/api/v1/registrations/phones',
    key: phone, token: login.accessToken, identity: { deviceId }, body: { deviceId, publicKey: phone.raw } })).send(), 202);

  const hostRequest = (host, path, body, method) => prepareProof(call, {
    path, body, method, key: host.key, identity: { hostId: host.hostId },
  });
  const poll = async host => {
    const response = expectJson(await (await hostRequest(host, '/api/v1/bridge/control', {
      afterCursor: host.cursor, waitMs: 0, reconcileOperationIds: [],
    }, 'GET')).send(), 200);
    assert.equal(response.deliveries.length, 1);
    return response.deliveries[0];
  };
  const ack = async (host, delivery, status = 'applied') => {
    const result = { operationId: delivery.operationId, controlCursor: delivery.cursor, status,
      resultRevision: status === 'applied' ? delivery.desiredRevision : null, error: null };
    const resultDigest = controlAckResultDigest(host.hostId, delivery, result);
    const { ack: recorded } = expectJson(await (await hostRequest(host, '/api/v1/bridge/control-acks', { ...result, resultDigest })).send(), 200);
    assert.deepEqual(recorded, { ...result, resultDigest });
    host.cursor = Math.max(host.cursor, delivery.cursor);
    host.revision = Math.max(host.revision, delivery.desiredRevision);
    return { delivery, resultDigest, at: clockTime(), status };
  };
  const submit = async (host, type, payload, status = 202) => expectJson(await post(call, '/api/v1/admin/control-operations', {
    type, payload: { hostId: host.hostId, ...payload }, expectedRevision: host.revision, operationId: operationId(),
  }, admin.headers), status);
  const apply = async (host, type, payload) => {
    const operation = await submit(host, type, payload);
    const delivery = await poll(host);
    assert.equal(delivery.operationId, operation.operationId);
    return ack(host, delivery);
  };
  for (const host of hosts) {
    expectJson(await (await prepareProof(call, { path: '/api/v1/bridge/registrations', key: host.key, identity: host.pin,
      body: { ...host.pin, displayName: 'Audit fixture host', description: 'Isolated', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' },
    })).send(), 202);
    host.revision = (await submit(host, 'instance.approval.set', { approved: true }, 200)).desiredRevision;
    await apply(host, 'instance.mode.set', { mode: 'shared', exclusiveOwnerAccountId: null });
    await apply(host, 'instance.member.set', { accountId, status: 'enabled' });
    await apply(host, 'instance.phone-grant.set', { accountId, registrationId, deviceId, status: 'disabled' });
  }
  const assertSigned = (envelope, purpose) => {
    assert.equal(envelope.purpose, purpose);
    assert.ok(verifyLeaf(env, envelope));
    return envelope.payload;
  };
  const getPage = async path => expectHtml(await call(path, { headers: admin.headers }));
  const reviewPhone = async (type, fields) => {
    const form = controlForm(await getPage(`/console/devices/${registrationId}`), type);
    const response = await postForm(call, '/admin/control', admin.headers, { ...form, ...fields });
    assert.equal(response.status, 303, response.text);
    assert.equal(response.headers.location, type === 'registration.approval.set'
      ? `/console/devices/${registrationId}/review/${form.operationId}#review-receipt`
      : `/console/devices/${registrationId}/receipt/${form.operationId}#review-receipt`);
    const results = [];
    for (const host of hosts) {
      elapsed += 100;
      const delivery = await poll(host);
      assert.equal(delivery.kind, 'policy');
      const snapshot = assertSigned(delivery.snapshot, 'host-policy');
      assert.equal(snapshot.hostId, host.hostId);
      assert.equal(snapshot.policyRevision, delivery.desiredRevision);
      results.push(await ack(host, delivery));
    }
    return { operationId: form.operationId, results };
  };
  const approved = await reviewPhone('registration.approval.set', { approval: 'yes' });
  for (const host of hosts) await apply(host, 'instance.phone-grant.set', { accountId, registrationId, deviceId, status: 'enabled' });
  const leaseProof = (host, app) => prepareProof(call, { path: '/api/v1/business-leases', key: phone, token: app.accessToken,
    identity: { deviceId, hostId: host.hostId, registrationId }, body: { hostId: host.hostId, registrationId } });
  const lease = async (host, app) => assertSigned(expectJson(await (await leaseProof(host, app)).send(), 200), 'business-lease');
  const leases = [];
  for (const host of hosts) leases.push(await lease(host, login));
  const survivorLease = await lease(hosts[0], survivor);
  assert.equal(survivorLease.loginSessionId, survivor.principal.loginSessionId);
  const nasId = `nas_${randomBytes(16).toString('base64url')}`;
  const nasName = '项目归档 </script><script>示例</script>';
  const nasEdit = (fields, headers = admin.headers) => postForm(call, '/admin/relationships', headers, { workspaceAccount: accountId, resourceId: nasId, ...fields });
  const nasHost = async (host, path, body) => (await prepareProof(call, { path, key: host.key, identity: { hostId: host.hostId }, body })).send();
  await t.test('one NAS catalog entry needs the specific host path, account grant, and a valid mobile lease', async () => {
    const definition = { type: 'nas.create', displayName: nasName };
    assert.equal((await nasEdit(definition, owner.headers)).status, 403);
    assert.equal((await nasEdit({ ...definition, csrf: 'invalid' })).status, 403);
    assert.equal((await nasEdit(definition)).headers.location, `/console/relationships/${accountId}/saved#${nasId}`);
    const page = await call(`/console/relationships/${accountId}`, { headers: admin.headers });
    const html = expectHtml(page);
    assert.match(page.headers['content-security-policy'], /script-src 'sha256-/);
    assert.match(html, /项目归档 \\u003c\/script>/);
    assert.doesNotMatch(html, /项目归档 <\/script>/);
    assert.equal((await call(`/console/relationships/${accountId}`, { headers: owner.headers })).status, 403);

    const [first, second] = hosts;
    const [leaseFirst, leaseSecond] = await Promise.all(hosts.map(async host => expectJson(await (await leaseProof(host, login)).send(), 200)));
    const report = (host, resources = [{ resourceId: nasId, readable: true }]) => nasHost(host, PLATFORM_NAS_REPORT_PATH, { resources });
    const authorize = (host, lease, resourceId = nasId) => nasHost(host, PLATFORM_NAS_AUTHORIZE_PATH, { lease, resourceId });
    const currentRevision = async () => {
      const html = expectHtml(await call(`/console/relationships/${accountId}`, { headers: admin.headers }));
      return JSON.parse(html.match(/id="relationship-data">([\s\S]+?)<\/script>/)[1]).nas.find(r => r.id === nasId).revision;
    };
    const setPath = async (host, enabled = 'yes') => nasEdit({ type: 'nas.path.set', hostId: host.hostId, enabled, expectedRevision: await currentRevision() });
    const setGrant = async granted => nasEdit({ type: 'nas.grant.set', accountId, granted, expectedRevision: await currentRevision() });
    const allowed = { resources: [{ resourceId: nasId, displayName: nasName }] };

    assert.equal((await setPath(first)).status, 303);
    assert.equal((await nasEdit({ type: 'nas.grant.set', accountId, granted: 'yes', expectedRevision: 0 })).status, 409);
    assert.deepEqual(expectJson(await report(first), 200), { reported: true });
    expectError(await authorize(first, leaseFirst), 403, 'permission/denied');
    assert.equal((await setGrant('yes')).status, 303);
    assert.deepEqual(expectJson(await authorize(first, leaseFirst, null), 200), allowed);
    assert.deepEqual(expectJson(await authorize(first, leaseFirst), 200), allowed);
    expectError(await authorize(second, leaseFirst), 401, 'auth/invalid');
    assert.deepEqual(expectJson(await report(second), 200), { reported: true });
    assert.deepEqual(expectJson(await authorize(second, leaseSecond, null), 200), { resources: [] });
    assert.equal((await setPath(second)).status, 303);
    expectError(await authorize(second, leaseSecond), 403, 'permission/denied');
    await report(second);
    assert.deepEqual(expectJson(await authorize(second, leaseSecond), 200), allowed);
    await report(first, []);
    expectError(await authorize(first, leaseFirst), 403, 'permission/denied');
    await report(first);
    elapsed += 90_000;
    expectError(await authorize(first, leaseFirst), 403, 'permission/denied');
    await report(second);
    assert.equal((await setGrant('no')).status, 303);
    expectError(await authorize(second, leaseSecond), 403, 'permission/denied');
    assert.equal((await setGrant('yes')).status, 303);
    assert.equal((await setPath(second, 'no')).status, 303);
    expectError(await authorize(second, leaseSecond), 403, 'permission/denied');
    assert.match(await getPage(`/console/audit/${nasId}`), /nas\.path\.remove/);
    await report(first);
    assert.deepEqual(expectJson(await authorize(first, leaseFirst), 200), allowed);
  });
  const nasLeaseBeforeLogout = expectJson(await (await leaseProof(hosts[0], login)).send(), 200);
  leases[0] = assertSigned(nasLeaseBeforeLogout, 'business-lease');
  const preLogoutLeaseProof = await leaseProof(hosts[0], login);
  elapsed += 100;
  const logoutAt = clockTime();
  const logout = await prepareProof(call, { path: '/api/v1/auth/logout', key: phone, token: login.accessToken,
    identity: { deviceId }, body: { clientType: 'app' } });
  assert.deepEqual(expectJson(await logout.send(), 200), { revoked: true });
  expectError(await preLogoutLeaseProof.send(), 401, 'auth/invalid');
  expectError(await nasHost(hosts[0], PLATFORM_NAS_AUTHORIZE_PATH, { lease: nasLeaseBeforeLogout, resourceId: nasId }), 401, 'auth/invalid');
  const logoutAcks = [];
  for (const [index, host] of hosts.entries()) {
    elapsed += 100;
    const delivery = await poll(host);
    assert.equal(delivery.kind, 'login-revocation');
    const revoked = assertSigned(delivery.revocation, 'login-revocation');
    assert.equal(revoked.operationId, delivery.operationId);
    assert.equal(revoked.loginSessionId, login.principal.loginSessionId);
    assert.equal(revoked.hostId, host.hostId);
    assert.equal(revoked.accountId, accountId);
    assert.equal(revoked.maxIssuedLeaseExpiresAt, leases[index].expiresAt);
    logoutAcks.push(await ack(host, delivery, index === 0 ? 'applied' : 'unknown'));
  }
  assert.notEqual(logoutAcks[0].delivery.operationId, logoutAcks[1].delivery.operationId);
  t.diagnostic(`App logout deliveries: ${logoutAcks.map(result =>
    `${result.delivery.operationId} ${result.status} ${result.resultDigest}`).join(', ')}`);
  elapsed += 100;
  const unrelated = await apply(hosts[1], 'instance.member.set', { accountId: adminId, status: 'disabled' });
  assert.ok(unrelated.delivery.desiredRevision > logoutAcks[1].delivery.desiredRevision);
  const auditEvents = async id => [...(await getPage(`/console/audit/${id}`)).matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
    .map(match => match[1]).filter(row => row.includes('<code>control.'));
  const field = (label, value) => `<dt>${label}</dt><dd><code>${value}</code>`;
  const time = value => `<time datetime="${value}">${value}</time>`;
  const assertLogoutEvidence = async () => {
    for (const source of logoutAcks) {
      const id = source.delivery.operationId;
      const resultPath = `/console/operations/${id}`;
      const detail = await getPage(resultPath);
      assert.ok(detail.includes(field('原投递 ID', id)));
      assert.ok(detail.includes(time(logoutAt)));
      assert.ok(!detail.includes(login.principal.loginSessionId));
      assert.ok(!detail.includes(unrelated.resultDigest));
      for (const [index, result] of logoutAcks.entries()) {
        const { delivery, status, resultDigest, at } = result;
        const card = detail.match(new RegExp(`<article><h3>投递 ${delivery.operationId}</h3>[\\s\\S]*?</article>`))?.[0];
        assert.ok(card, `missing delivery ${delivery.operationId} on ${resultPath}`);
        assert.ok(card.includes(hosts[index].hostId));
        assert.ok(card.includes(field('投递目标修订', delivery.desiredRevision)));
        assert.ok(card.includes(field('投递基础生效修订', delivery.baseAppliedRevision)));
        assert.ok(card.includes(field('ACK 状态', status)));
        assert.ok(card.includes(field('结果摘要', resultDigest)));
        if (status === 'applied') {
          assert.ok(card.includes(field('结果修订', delivery.desiredRevision)));
          assert.ok(card.includes(`<dt>Gateway 确认生效时间</dt><dd>${time(at)}`));
        } else {
          assert.ok(card.includes(`<dt>临时 ACK 记录时间</dt><dd>${time(at)}`));
          assert.doesNotMatch(card, /Gateway 确认生效时间/);
        }
      }
      const events = await auditEvents(id);
      assert.ok(events.some(event => event.includes('control.login-revocation') && event.includes(`href="${resultPath}"`)));
      const exact = events.find(event => event.includes(`Bridge ${source.status === 'applied' ? '已生效' : '结果未知'}`));
      assert.ok(exact.includes(source.resultDigest) && exact.includes(time(source.at)) && exact.includes(`href="${resultPath}"`));
      assert.ok(!events.some(event => event.includes(unrelated.resultDigest)));
    }
  };
  await assertLogoutEvidence();
  await env.restart();
  await assertLogoutEvidence();
  assert.equal((await call(`/console/operations/${logoutAcks[0].delivery.operationId}`, { headers: owner.headers })).status, 403);
  assert.equal((await call(`/console/audit/${accountId}`, { headers: owner.headers })).status, 403);
  assert.equal((await lease(hosts[0], survivor)).loginSessionId, survivor.principal.loginSessionId);

  // A late exact confirmation can replace the provisional result for that same delivery only.
  elapsed += 100;
  const late = await ack(hosts[1], logoutAcks[1].delivery);
  const priorEvents = await auditEvents(late.delivery.operationId);
  assert.ok(priorEvents.some(event => event.includes('Bridge 结果未知') && !event.includes(late.resultDigest)));
  assert.ok(priorEvents.some(event => event.includes('Bridge 已生效') && event.includes(late.resultDigest) && event.includes(time(late.at))));

  const beforeRevoke = await leaseProof(hosts[0], survivor);
  const revoked = await reviewPhone('registration.status.set', { status: 'revoked' });
  expectError(await beforeRevoke.send(), 403, 'device/not-approved');
  await env.restart();
  logoutAcks[1] = late;
  await assertLogoutEvidence();
  for (const [id, hostIndex] of [[accountId], [adminId], ...hosts.map((host, index) => [host.hostId, index]),
    [approved.operationId], [revoked.operationId]]) {
    const events = await auditEvents(id);
    for (const review of [approved, revoked]) {
      if ([approved.operationId, revoked.operationId].includes(id) && id !== review.operationId) {
        assert.ok(!events.some(event => event.includes(review.operationId)));
        continue;
      }
      const linked = events.filter(event => event.includes(`href="/console/operations/${review.operationId}"`));
      assert.equal(linked.length, hostIndex === undefined ? 3 : 2);
      const submitEvent = linked.find(event => event.includes('control.submit'));
      assert.ok(submitEvent.includes(`操作者 <code>${adminId}</code>`));
      assert.ok(submitEvent.includes(`受影响账号 <code>${accountId}</code>`));
      for (const [index, { delivery, resultDigest, at }] of review.results.entries()) {
        const ackEvent = linked.find(event => event.includes(delivery.operationId));
        if (hostIndex !== undefined && hostIndex !== index) {
          assert.equal(ackEvent, undefined);
          continue;
        }
        assert.ok(ackEvent.includes(`操作者 <code>${hosts[index].hostId}</code>`));
        assert.ok(ackEvent.includes(`受影响账号 <code>${accountId}</code>`));
        assert.ok(ackEvent.includes(resultDigest) && ackEvent.includes(time(at)));
      }
      for (const value of [phone.raw, phone.fingerprint, registrationId, deviceId, login.accessToken, survivor.refreshToken]) {
        assert.ok(!linked.some(event => event.includes(value)), 'control audit rows must contain only review metadata');
      }
    }
  }
});

async function eventually(check, label) {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await delay(20);
  }
  assert.fail(`timed out: ${label}`);
}

test('proof-bound offline push recovers the same delivery, rechecks eligibility and fences token rotation', async t => {
  const bridge = identityKey();
  const pin = { hostId, publicKey: bridge.raw };
  const fixture = verifyPlatformControlFixtures([pin], [{ ...pin,
    signature: sign(null, platformControlFixtureBytes(pin), bridge.privateKey).toString('base64url') }]);
  const start = Date.now();
  let elapsed = 0;
  const now = () => start + elapsed;
  const attempts = [];
  let respond;
  const responses = [];
  const provider = { name: 'fcm', async prepare() {
    return { async send(message, signal) {
      attempts.push(message);
      const handler = responses.shift();
      return typeof handler === 'function' ? handler(signal) : handler ?? { status: 'accepted' };
    } };
  } };
  const env = await setup(t, fixture, { wall: now, monotonic: () => elapsed }, undefined, provider);
  const { call, readDb } = env;
  assert.deepEqual(expectJson(await call(pushCapabilities), 200), { schemaVersion: 1, capabilities: [PUSH_CAPABILITY], providers: ['fcm'] });
  await activate(call, env.bootstrap().token);
  const web = await webLogin(call);
  const accountId = web.principal.account.accountId;
  const hostProof = (path, body, key = bridge) => prepareProof(call, { path, body, key, identity: { hostId } });
  const hostPost = async (path, body, status = 200) => expectJson(await (await hostProof(path, body)).send(), status);
  const register = await prepareProof(call, { path: '/api/v1/bridge/registrations', key: bridge, identity: pin,
    body: { ...pin, displayName: 'Push fixture', description: '', osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' } });
  expectJson(await register.send(), 202);
  const submit = (type, payload, expectedRevision) => post(call, '/api/v1/admin/control-operations', {
    type, payload, expectedRevision, operationId: operationId(),
  }, web.headers);
  let cursor = 0;
  async function apply(type, payload, expectedRevision) {
    const operation = expectJson(await submit(type, { hostId, ...payload }, expectedRevision), 202);
    const poll = await prepareProof(call, { method: 'GET', path: '/api/v1/bridge/control', key: bridge, identity: { hostId },
      body: { afterCursor: cursor, waitMs: 0, reconcileOperationIds: [] } });
    const [delivery] = expectJson(await poll.send(), 200).deliveries;
    assert.equal(delivery.operationId, operation.operationId);
    const ack = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied',
      resultRevision: delivery.desiredRevision, error: null };
    await hostPost('/api/v1/bridge/control-acks', { ...ack, resultDigest: controlAckResultDigest(hostId, delivery, ack) });
    cursor = delivery.cursor;
  }
  expectJson(await submit('instance.approval.set', { hostId, approved: true }, 0), 200);
  await apply('instance.mode.set', { mode: 'shared', exclusiveOwnerAccountId: null }, 1);
  const phone = identityKey();
  const login = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  const phoneProof = async (path, body, identity = { deviceId }, accessToken = login.accessToken) =>
    prepareProof(call, { path, body, key: phone, token: accessToken, identity });
  const { registrationId } = expectJson(await (await phoneProof('/api/v1/registrations/phones', { deviceId, publicKey: phone.raw })).send(), 202);
  const bind = { schemaVersion: 1, action: 'bind', requestId: randomUUID(), registrationId, channelGeneration: 1,
    provider: 'fcm', token: 'fixture-token-one' };
  const appProof = (path, body, accessToken) => phoneProof(path, body, { deviceId, registrationId }, accessToken);
  const appPost = async (path, body, status = 200, accessToken) => expectJson(await (await appProof(path, body, accessToken)).send(), status);
  const challengeInput = { path: pushChannel, bodyDigest: digest(platformCanonicalJson(bind)), deviceId, publicKey: null, hostId: null, registrationId };
  expectError(await post(call, '/api/v1/auth/challenges', challengeInput, bearer(login.accessToken)), 403, 'device/not-approved');
  expectJson(await submit('registration.approval.set', { registrationId, approved: true }, 0), 200);
  await apply('instance.member.set', { accountId, status: 'enabled' }, 2);
  await apply('instance.phone-grant.set', { accountId, registrationId, deviceId, status: 'enabled' }, 3);

  const kind = 'question/request';
  const status = { schemaVersion: 1, registrationId, hostId };
  const preference = { ...status, channelGeneration: 1, revision: 1, requestId: randomUUID(), kinds: [kind] };
  const roster = () => hostPost(pushRecipients, { schemaVersion: 1, kind });
  async function event(seq, rosterValue, aclRevision = 1) {
    const sessionId = 'fixture-session';
    const pendingId = `fixture-pending-${seq}`;
    const eventId = await makePushEventId(hostId, kind, sessionId, pendingId);
    return { schemaVersion: 1, action: 'publish', requestId: randomUUID(), eventId, kind, sessionId, pendingId,
      occurredAt: now(), expiresAt: now() + 120_000,
      authorization: { revision: 1, policyRevision: rosterValue.policyRevision, aclRevision, checkedAt: now(), expiresAt: now() + 30_000,
        subscriptionIds: rosterValue.recipients.map(row => row.subscriptionId) } };
  }
  const update = (publication, revision, subscriptionIds = publication.authorization.subscriptionIds) => ({ ...publication,
    requestId: randomUUID(), authorization: { ...publication.authorization, revision, checkedAt: now(), expiresAt: now() + 30_000, subscriptionIds } });
  const delivery = eventId => readDb('SELECT * FROM platform_push_deliveries WHERE event_id=?', eventId)[0];
  const resolve = async (id, statusCode = 200, accessToken) => appPost(pushResolve, { schemaVersion: 1, registrationId, deliveryId: id }, statusCode, accessToken);

  expectError(await post(call, pushChannel, bind, bearer(login.accessToken)), 401, 'auth/invalid');
  const channelRequest = await appProof(pushChannel, bind);
  const wrongPath = await appProof(pushChannel, preference);
  expectError(await wrongPath.send({ target: pushPreferences }), 401, 'auth/invalid');
  const wrongRegistration = await appProof(pushChannel, { ...bind, registrationId: `reg_${randomBytes(16).toString('base64url')}` });
  expectError(await wrongRegistration.send(), 401, 'auth/invalid');
  expectError(await channelRequest.send({ payload: { ...bind, token: 'fixture-token-other' } }), 401, 'auth/invalid');
  assert.equal(expectJson(await channelRequest.send(), 200).active, true);
  expectError(await channelRequest.send(), 401, 'auth/replay');
  assert.deepEqual(await appPost(pushChannel, bind), { schemaVersion: 1, channelGeneration: 1, active: true });
  assert.equal((await appPost(pushStatus, status)).hostAvailable, false);
  assert.deepEqual(await appPost(pushPreferences, preference, 503), { error: 'authority/unavailable' });
  expectError(await (await hostProof(pushRecipients, { schemaVersion: 1, kind }, identityKey())).send(), 401, 'auth/unknown-kid');
  assert.deepEqual((await roster()).recipients, []);
  assert.equal((await appPost(pushStatus, status)).hostAvailable, true);
  const subscribed = await appPost(pushPreferences, preference);
  assert.deepEqual(await appPost(pushPreferences, preference), subscribed);
  assert.deepEqual(await appPost(pushPreferences, { ...preference, requestId: randomUUID(), kinds: [] }, 409), { error: 'revision/conflict' });
  const subscriptionId = subscribed.subscriptions[0].subscriptionId;
  const registered = await roster();
  assert.deepEqual(registered.recipients, [{ accountId, registrationId, subscriptionId }]);
  const unknownSubscription = `ps_${randomBytes(24).toString('base64url')}`;
  const ignored = await event(0, { ...registered, recipients: [{ subscriptionId: unknownSubscription }] });
  assert.equal((await hostPost(pushEvents, ignored)).queued, 0);
  assert.deepEqual((await hostPost(pushRecipients, { schemaVersion: 1, kind: 'approval/request' })).recipients, []);

  // Stop with a provider call already dispatched, then restart after its SQLite claim becomes eligible.
  responses.push(signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const first = await event(1, registered);
  const stale = { ...first, requestId: randomUUID(), authorization: { ...first.authorization,
    checkedAt: now() - 30_001, expiresAt: now() - 1 } };
  assert.deepEqual(await hostPost(pushEvents, stale, 401), { error: 'auth/expired' });
  const accepted = await hostPost(pushEvents, first);
  assert.equal(accepted.queued, 1);
  assert.deepEqual(await hostPost(pushEvents, first), accepted);
  assert.deepEqual(await hostPost(pushEvents, { ...first, expiresAt: first.expiresAt + 1 }, 409), { error: 'operation/conflict' });
  await eventually(() => attempts.length === 1, 'first dispatch');
  const sent = attempts[0];
  assert.deepEqual(parsePushProviderData(sent.data), sent.data);
  assert.equal(sent.token, bind.token);
  assert.equal(sent.data.subscriptionId, subscriptionId);
  assert.equal(sent.data.eventId, first.eventId);
  assert.equal(sent.ttlMs, 30_000);
  assert.equal(JSON.stringify(sent.data).includes('fixture-'), false);
  elapsed += 16_000;
  await env.restart();
  await eventually(() => delivery(first.eventId)?.state === 'accepted', 'durable in-flight claim recovery');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].data.deliveryId, sent.data.deliveryId);
  assert.equal(delivery(first.eventId).attempts, 2);
  assert.deepEqual(await resolve(sent.data.deliveryId), { schemaVersion: 1, eventId: first.eventId, kind,
    hostId, sessionId: first.sessionId, pendingId: first.pendingId, expiresAt: first.authorization.expiresAt });
  const empty = update(first, 2, []);
  assert.equal((await hostPost(pushEvents, empty)).invalidated, 1);
  assert.deepEqual(await resolve(sent.data.deliveryId, 404), { error: 'resource/not-found' });
  assert.deepEqual(await hostPost(pushEvents, { ...first, requestId: randomUUID() }, 409), { error: 'revision/conflict' });

  // Provider retry waits for refreshed host evidence; a later approval is never inferred by the Gateway.
  responses.push({ status: 'retry', retryAfterMs: 40_000 });
  const second = await event(2, registered);
  await hostPost(pushEvents, second);
  await eventually(() => delivery(second.eventId)?.state === 'queued' && delivery(second.eventId)?.attempts === 1, 'saved retry delay');
  elapsed += 41_000;
  await env.restart();
  assert.equal(attempts.length, 3);
  assert.deepEqual(await resolve(attempts[2].data.deliveryId, 404), { error: 'resource/not-found' });
  await hostPost(pushEvents, update(second, 2));
  await eventually(() => delivery(second.eventId)?.state === 'accepted', 'retry under refreshed host evidence');
  assert.equal(attempts.length, 4);
  assert.equal(attempts[2].data.deliveryId, attempts[3].data.deliveryId);
  const revoke = { schemaVersion: 1, action: 'revoke', requestId: randomUUID(), eventId: second.eventId, expiresAt: second.expiresAt };
  assert.equal((await hostPost(pushEvents, revoke)).state, 'revoked');
  assert.equal((await hostPost(pushEvents, update(second, 3))).state, 'revoked');
  assert.deepEqual(await resolve(attempts[3].data.deliveryId, 404), { error: 'resource/not-found' });

  responses.push(() => new Promise(resolve => { respond = resolve; }));
  const third = await event(3, registered, 2);
  await hostPost(pushEvents, third);
  await eventually(() => !!respond, 'old token in flight');
  const rotated = { ...bind, requestId: randomUUID(), channelGeneration: 2, token: 'fixture-token-two' };
  await appPost(pushChannel, rotated);
  respond({ status: 'invalid-token' });
  assert.equal((await appPost(pushStatus, status)).channelState, 'active');
  assert.deepEqual(await resolve(attempts[4].data.deliveryId, 404), { error: 'resource/not-found' });
  const fourth = await event(4, registered, 2);
  responses.push({ status: 'invalid-token' });
  await hostPost(pushEvents, fourth);
  await eventually(() => delivery(fourth.eventId)?.state === 'invalidated', 'provider-declared invalid token');
  assert.deepEqual(await appPost(pushStatus, status), { schemaVersion: 1, hostAvailable: true,
    channelGeneration: 2, channelActive: false, channelState: 'invalid-token' });
  assert.deepEqual(await appPost(pushChannel, { ...rotated, requestId: randomUUID(), channelGeneration: 3 }, 409), { error: 'revision/conflict' });
  assert.deepEqual((await roster()).recipients, []);
  assert.equal(readDb('SELECT token FROM platform_push_channels')[0].token, null);
  assert.equal(JSON.stringify(env.audit()).includes(rotated.token), false);

  const nextLogin = expectJson(await (await prepareAppLogin(call, phone)).send(), 200);
  assert.deepEqual(await appPost(pushStatus, status, 401), { error: 'auth/invalid' });
  assert.equal((await appPost(pushStatus, status, 200, nextLogin.accessToken)).channelState, 'missing');
  await appPost(pushChannel, { ...rotated, requestId: randomUUID(), channelGeneration: 1, token: 'fixture-token-three' }, 200, nextLogin.accessToken);
  assert.deepEqual((await roster()).recipients, []);
  assert.deepEqual(await resolve(attempts[4].data.deliveryId, 404, nextLogin.accessToken), { error: 'resource/not-found' });
  await env.restart(fixture, null);
  assert.deepEqual(expectJson(await call(pushCapabilities), 200), { schemaVersion: 1, capabilities: [], providers: [] });
  assert.equal((await appPost(pushStatus, status, 200, nextLogin.accessToken)).hostAvailable, false);
  assert.deepEqual(await hostPost(pushRecipients, { schemaVersion: 1, kind }, 503), { error: 'authority/unavailable' });
});

test('FCM HTTP v1 sends only opaque data and distinguishes rate limits from invalid tokens', async () => {
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const accessToken = 'fixture-oauth-token';
  const tokenUrl = 'https://oauth2.googleapis.com/token';
  const fcmUrl = 'https://fcm.googleapis.com/v1/projects/fixture-project/messages:send';
  const email = 'cetus@fixture-project.iam.gserviceaccount.com';
  const calls = [];
  const responses = [Response.json({ name: 'projects/fixture-project/messages/opaque' }),
    Response.json({ error: { details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } }, { status: 404 }),
    Response.json({ error: {} }, { status: 429, headers: { 'Retry-After': '80' } }),
    Response.json({ error: {} }, { status: 404 })];
  const provider = new FcmPushProvider({ type: 'service_account', project_id: 'fixture-project', client_email: email,
    private_key: key.privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: tokenUrl }, async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === tokenUrl) {
      const assertion = options.body.get('assertion');
      const [header, claims, signature] = assertion.split('.');
      const json = JSON.parse(Buffer.from(claims, 'base64url').toString());
      assert.equal(json.iss, email);
      assert.equal(json.aud, tokenUrl);
      assert.equal(json.scope, 'https://www.googleapis.com/auth/firebase.messaging');
      assert.ok(verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), key.publicKey, Buffer.from(signature, 'base64url')));
      return Response.json({ access_token: accessToken, expires_in: 3600, token_type: 'Bearer' });
    }
    assert.equal(url, fcmUrl);
    assert.equal(options.headers.authorization, `Bearer ${accessToken}`);
    assert.deepEqual(JSON.parse(options.body), { message: { token: 'fixture-provider-token', data,
      android: { priority: 'HIGH', ttl: '24s' } } });
    return responses.shift();
  });
  const data = { v: '1', deliveryId: `pd_${'a'.repeat(32)}`, subscriptionId: `ps_${'b'.repeat(32)}`,
    eventId: `pe_${'c'.repeat(64)}`, channelGeneration: '2', expiresAt: String(Date.now() + 24_999) };
  const signal = new AbortController().signal;
  for (const expected of [{ status: 'accepted' }, { status: 'invalid-token' }, { status: 'retry', retryAfterMs: 80_000 }, { status: 'failed' }]) {
    const sender = await provider.prepare(signal);
    assert.deepEqual(await sender.send({ token: 'fixture-provider-token', data, ttlMs: 24_999 }, signal), expected);
  }
  assert.deepEqual(calls, [tokenUrl, fcmUrl, fcmUrl, fcmUrl, fcmUrl]);
});

test('admin console trust page shows schedule only; actions are CSRF-bound, revocation re-verifies the password', async t => {
  const env = await setup(t);
  const { call } = env;
  assert.equal((await call('/console/trust')).status, 303);
  await activate(call, env.bootstrap().token);
  const admin = await webLogin(call);
  const pageHtml = expectHtml(await call('/console/trust', { headers: admin.headers }));
  assert.match(pageHtml, /签名与信任/);
  assert.match(pageHtml, /DSH 电脑 叶子密钥/);
  assert.match(pageHtml, /Bot 叶子密钥/);
  assert.match(pageHtml, /<details class="danger-fold trust-revoke"><summary>紧急撤销/);
  assert.match(pageHtml, /<option value="">请选择签名域和密钥/);
  assert.match(pageHtml, /<textarea id="trust-revoke-reason"[^>]+required/);
  for (const { private_key: sealed } of env.readDb('SELECT private_key FROM trust_keys')) assert.equal(pageHtml.includes(sealed), false);
  assert.equal(pageHtml.includes('PRIVATE KEY'), false);
  const latestVersion = () => env.readDb('SELECT max(version) AS v FROM trust_keysets')[0].v;

  // CSRF is mandatory.
  const noCsrf = await call('/admin/trust', { method: 'POST', headers: { ...admin.headers, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'resign' }).toString() });
  assert.notEqual(noCsrf.status, 200);

  const before = latestVersion();
  assert.match(expectHtml(await postForm(call, '/admin/trust', admin.headers, { action: 'resign' })), /已重签密钥集/);
  assert.equal(latestVersion(), before + 1);

  expectHtml(await postForm(call, '/admin/trust', admin.headers, { action: 'rotate', domain: 'dsh' }), 400);
  assert.match(expectHtml(await postForm(call, '/admin/trust', admin.headers, { action: 'rotate', domain: 'dsh', confirm: 'yes' })), /已生成并预发布/);
  assert.equal(env.readDb("SELECT count(*) AS n FROM trust_keys WHERE domain='dsh'")[0].n, 2);

  const [{ kid }] = env.readDb("SELECT kid FROM trust_keys WHERE domain='bot' ORDER BY published_at LIMIT 1");
  const revoke = { action: 'revoke', kid, kidPrefix: kid.slice(0, 12), reason: 'drill' };
  assert.match(expectHtml(await postForm(call, '/admin/trust', admin.headers, { ...revoke, password: 'wrong-password-1' }), 401), /管理员密码不正确/);
  assert.equal(env.readDb('SELECT revoked_at FROM trust_keys WHERE kid=?', kid)[0].revoked_at, null);
  expectHtml(await postForm(call, '/admin/trust', admin.headers, { ...revoke, kidPrefix: 'x'.repeat(12), password }), 400);
  assert.match(expectHtml(await postForm(call, '/admin/trust', admin.headers, { ...revoke, password })), /密钥已撤销/);
  assert.notEqual(env.readDb('SELECT revoked_at FROM trust_keys WHERE kid=?', kid)[0].revoked_at, null);
  const bundle = expectJson(await call('/api/v1/trust/keys'), 200);
  assert.deepEqual(bundle.keyset.payload.revokedKeys, [kid]);
  assert.equal(bundle.keyset.payload.keys.filter(key => key.domain === 'bot' && !bundle.keyset.payload.revokedKeys.includes(key.kid)).length, 1);
  const events = env.audit().map(row => row.event);
  assert.ok(events.includes('trust.key.revoked') && events.includes('account.password-confirm-failed'));

  const health = await call('/healthz/trust');
  assert.equal(health.status, 200);
  assert.deepEqual(Object.keys(health.json()).sort(), ['reason', 'status', 'timeToImpactMs']);
  assert.equal(health.text.includes(kid), false);
});

test('redesigned console defaults to overview inbox, keeps account resets/edits in place, enforces returnTo whitelist, and exposes NAS & wizard flows', async t => {
  const env = await setup(t);
  const { call } = env;
  const bootstrap = env.bootstrap();
  await activate(call, bootstrap.token);
  const admin = await webLogin(call);
  const invited = expectJson(await post(call, '/api/v1/admin/users', {
    username: 'ux.member', displayName: '林栖', role: 'user', operationId: operationId(),
  }, admin.headers), 201);
  await activate(call, invited.token);
  const memberId = invited.account.accountId;

  // Register a pending phone and a pending fixed-domain host (production mode, no shared fixture).
  const phoneKey = identityKey();
  const appLogin = expectJson(await (await prepareAppLogin(call, phoneKey, 'ux.member')).send(), 200);
  const reg = expectJson(await (await prepareProof(call, {
    path: '/api/v1/registrations/phones', key: phoneKey, token: appLogin.accessToken,
    identity: { deviceId }, body: { deviceId, publicKey: phoneKey.raw },
  })).send(), 202);
  const bridge = identityKey();
  const domainId = digest('ux-fixed-domain');
  const endpoint = { socketUrl: 'wss://ux-host.ts.net/mobile/v3', tlsSpkiSha256B64: Buffer.alloc(32, 9).toString('base64') };
  expectJson(await (await prepareProof(call, {
    path: '/api/v1/bridge/registrations', key: bridge, identity: { hostId, publicKey: bridge.raw },
    body: { hostId, publicKey: bridge.raw, displayName: 'Workstation-UX', description: 'UX test',
      osVersion: 'macOS 15', dshVersion: '1.14.3', bridgeVersion: '0.2.0', fixedOwnerDomainId: domainId, endpoint },
  })).send(), 202);

  // 1. Admin root `/` renders Overview with Actionable Inbox & new navigation links.
  const home = expectHtml(await call('/', { headers: admin.headers }));
  assert.match(home, /运行概览/);
  assert.match(home, /待办中心/);
  assert.match(home, /Workstation-UX/);
  assert.ok(home.includes('href="/console/nas"'));
  assert.ok(home.includes('href="/me/webhooks"'));

  // 2. Reject invalid/open-redirect returnTo values on /admin/control and /admin/relationships.
  const pendingPhoneApprove = controlForm(home, 'registration.approval.set');
  for (const badReturn of ['https://evil.example/console', '//evil.example', '/console/users?x=1', '/api/v1/me']) {
    expectHtml(await postForm(call, '/admin/control', admin.headers, { ...pendingPhoneApprove, returnTo: badReturn }), 400);
  }
  const approveFromInbox = await postForm(call, '/admin/control', admin.headers, pendingPhoneApprove);
  assert.equal(approveFromInbox.status, 303);
  assert.equal(approveFromInbox.headers.location, `/console/receipt/${pendingPhoneApprove.operationId}#review-receipt`);
  assert.match(expectHtml(await call(approveFromInbox.headers.location.split('#')[0], { headers: admin.headers })), /审核操作已提交/);

  // 3. Instance page shows 4-step wizard, hides unsupported shared blocks in production, and guides fixed-owner claim.
  const hostUrl = `/console/instances/${hostId}`;
  const initialHost = expectHtml(await call(hostUrl, { headers: admin.headers }));
  assert.match(initialHost, /DSH 电脑接入向导/);
  assert.doesNotMatch(initialHost, /会话首次分配/);
  const approveHost = controlForm(initialHost, 'instance.approval.set');
  assert.equal((await postForm(call, '/admin/control', admin.headers, approveHost)).status, 303);
  const step2Host = expectHtml(await call(hostUrl, { headers: admin.headers }));
  assert.match(step2Host, /确认绑定固定所有者/);
  const claimForm = controlForm(step2Host, 'fixed-owner.claim');
  const claimed = await postForm(call, '/admin/control', admin.headers, {
    ...claimForm, accountId: memberId, consent: 'all-existing-history-and-future-desktop-business',
  });
  assert.equal(claimed.status, 303);
  assert.equal(claimed.headers.location, `${hostUrl}/receipt/${claimForm.operationId}#auto-member`);
  const step3Host = expectHtml(await call(claimed.headers.location.split('#')[0], { headers: admin.headers }));
  assert.match(step3Host, /data-poll-op=/);

  // 4. Account detail renders 5-tab view and keeps password reset credential in place on the account page.
  const memberPage = expectHtml(await call(`/console/users/${memberId}`, { headers: admin.headers }));
  assert.match(memberPage, /data-tab-group/);
  assert.match(memberPage, /data-tab-panel="phones"/);
  assert.match(memberPage, /data-tab-panel="hosts"/);
  assert.match(memberPage, /data-tab-panel="bots"/);
  assert.match(memberPage, /data-tab-panel="resources"/);
  const resetRes = await postForm(call, `/admin/users/${memberId}/reset`, admin.headers, { requestId: operationId() });
  const resetHtml = expectHtml(resetRes, 200);
  assert.match(resetHtml, /密码重置码已签发/);
  assert.match(resetHtml, /林栖/);
  assert.match(resetHtml, /data-tab-group/);

  // 5. Dedicated NAS page creates directory and stays on /console/nas/saved.
  const nasPage = expectHtml(await call('/console/nas', { headers: admin.headers }));
  assert.match(nasPage, /NAS 共享目录/);
  const nasId = `nas_${randomBytes(16).toString('base64url')}`;
  const nasCreate = await postForm(call, '/admin/relationships', admin.headers, {
    type: 'nas.create', workspaceAccount: bootstrap.account.accountId, returnTo: '/console/nas',
    resourceId: nasId, displayName: '团队资产库',
  });
  assert.equal(nasCreate.status, 303);
  assert.equal(nasCreate.headers.location, '/console/nas/saved');
  const nasSaved = expectHtml(await call('/console/nas/saved', { headers: admin.headers }));
  assert.match(nasSaved, /团队资产库/);
  assert.match(nasSaved, /NAS 共享目录设置已保存/);

  // 6. Audit page resolves friendly account/host names and provides quick picker + list filter.
  const auditHtml = expectHtml(await call('/console/audit', { headers: admin.headers }));
  assert.match(auditHtml, /data-audit-picker/);
  assert.match(auditHtml, /data-table-filter/);
  assert.match(auditHtml, /林栖/);
  assert.match(auditHtml, /Workstation-UX/);
});

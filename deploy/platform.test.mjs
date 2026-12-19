import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import selfsigned from 'selfsigned';
import { WebSocket } from 'ws';
import { CONTROL_STREAM_HELLO, CONTROL_STREAM_PATH, CONTROL_STREAM_VERSION } from '../packages/mobile-protocol/src/control-stream.ts';
import { createNodePlatformTransport, ed25519SignerFromIdentity, signPlatformRequest } from '../packages/dsh-mobile-bridge/src/platform-http.ts';
import { PlatformPlane } from '../packages/dsh-mobile-bridge/src/platform-plane.ts';
import { PlatformStore } from '../packages/gateway/src/platform-store.ts';

const host = 'platform.fixture.example.com';
const origin = `https://${host}`;
async function platform(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cetus-deploy-'));
  const children = [];
  function track(child) {
    const done = new Promise(resolve => child.once('close', resolve));
    children.unshift(async () => { child.kill(); await done; });
    return done;
  }
  t.after(async () => {
    for (const stop of children) await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('CETUS_')) delete env[key];
  Object.assign(env, {
    CETUS_PLATFORM_ORIGIN: origin, CETUS_PLATFORM_PORT: '0',
    CETUS_PLATFORM_DATA_DIR: join(dir, 'authority'), CETUS_PLATFORM_WITNESS: join(dir, 'witness', 'w.sqlite'),
    CETUS_PLATFORM_SIGNING_KEY_FILE: join(dir, 'signing.pem'),
  });
  await writeFile(env.CETUS_PLATFORM_SIGNING_KEY_FILE, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, ['deploy/platform.mjs', ...args], { env, encoding: 'utf8' }));
  cli('init');
  const { token } = cli('bootstrap', '--username', 'admin');
  const proc = spawn(process.execPath, ['deploy/platform.mjs', 'start'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const done = track(proc);
  await once(proc, 'spawn');
  const lines = createInterface({ input: proc.stdout });
  const [line] = await Promise.race([once(lines, 'line'), done.then(() => { throw Error('Gateway exited before listen'); })]);
  lines.close();
  const listener = JSON.parse(line);
  assert.equal(listener.host, '127.0.0.1');
  assert.equal(listener.origin, origin);
  return { env, dir, port: listener.port, track, token };
}
function request(port, path, { ca, headers, body, hostname = '127.0.0.1', method = body ? 'POST' : 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = (ca ? https : http).request({ hostname, port, path, ca, servername: host, agent: false,
      method, headers: { Host: host, ...(body && { 'Content-Type': 'application/json' }), ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => { text += chunk; });
      res.once('end', () => resolve({ status: res.statusCode, text, cookies: res.headers['set-cookie'] }));
      res.once('error', reject);
    });
    req.once('error', reject);
    req.setTimeout(3000, () => req.destroy(Error('request timeout')));
    req.end(body && JSON.stringify(body));
  });
}

test('service entry initializes, bootstraps and serves only the configured Host', async t => {
  const { port } = await platform(t);
  assert.equal((await request(port, '/api/v1/auth/web-csrf')).status, 200);
  assert.equal((await request(port, '/api/v1/auth/web-csrf', { headers: { Host: 'wrong.example.com', 'X-Forwarded-Host': host } })).status, 403);
});

test('Caddy serves the console and enforces APK quotas over verified TLS', async t => {
  const caddyBin = process.env.CADDY_BIN || 'caddy';
  const version = spawnSync(caddyBin, ['version'], { encoding: 'utf8', timeout: 5_000 });
  if (!process.env.CADDY_BIN && version.error?.code === 'ENOENT') {
    t.skip('Caddy 2 is unavailable on PATH and CADDY_BIN is unset');
    return;
  }
  if (version.error) throw version.error;
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^v2\./);
  const { env, dir, port, token, track } = await platform(t);
  await mkdir(join(dir, 'caddy', 'locks'), { recursive: true });
  const cert = await selfsigned.generate([{ name: 'commonName', value: host }], { extensions: [
    { name: 'basicConstraints', cA: true }, { name: 'subjectAltName', altNames: [{ type: 2, value: host }] },
  ] });
  await writeFile(join(dir, 'cert.pem'), cert.cert);
  await writeFile(join(dir, 'key.pem'), cert.private);
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const tlsPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const production = await readFile(new URL('./Caddyfile', import.meta.url), 'utf8');
  const config = production.replace('{$CETUS_PLATFORM_ORIGIN} {', '{$CETUS_PLATFORM_ORIGIN} {\n\tbind 127.0.0.1 ::1\n\ttls cert.pem key.pem');
  await writeFile(join(dir, 'Caddyfile'), `{\n admin off\n auto_https disable_redirects\n https_port ${tlsPort}\n persist_config off\n}\n${config}`);
  const proxy = spawn(caddyBin, ['run', '--config', 'Caddyfile'], { cwd: dir,
    env: { ...env, APPDATA: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir, CETUS_PLATFORM_PORT: String(port) }, stdio: ['ignore', 'ignore', 'inherit'] });
  track(proxy);
  await once(proxy, 'spawn');
  const call = (path, options = {}) => request(tlsPort, path, { ca: cert.cert, ...options });
  async function csrf() {
    const response = await call('/api/v1/auth/web-csrf');
    assert.equal(response.status, 200);
    return { Origin: origin, Cookie: response.cookies[0].split(';')[0], 'X-CSRF-Token': JSON.parse(response.text).csrf };
  }
  let headers;
  for (let i = 0; i < 100; i++) {
    try { headers = await csrf(); break; } catch (err) {
      if (proxy.exitCode !== null || err.code !== 'ECONNREFUSED' || i === 99) throw err;
      await delay(50);
    }
  }
  const password = randomBytes(24).toString('hex');
  assert.equal((await call('/api/v1/auth/activate', { headers, body: { password, token } })).status, 200);
  const body = { clientType: 'web', password, username: 'admin' };
  headers = await csrf();
  assert.equal((await call('/api/v1/auth/login', { headers: { ...headers, Origin: 'https://wrong.example.com' }, body })).status, 403);
  const login = await call('/api/v1/auth/login', { headers, body });
  assert.equal(login.status, 200);
  const session = login.cookies.find(cookie => !cookie.includes('Max-Age=0'));
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(session.includes(flag));
  assert.equal((await call('/console', { headers: { Cookie: session.split(';')[0] } })).status, 200);
  assert.equal((await call('/mobile/v3', { headers: { Upgrade: 'websocket', Connection: 'Upgrade' } })).status, 404);

  const keys = generateKeyPairSync('ed25519');
  const hostIdentity = { publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
    privateKey: keys.privateKey.export({ format: 'der', type: 'pkcs8' }) };
  const hostId = `h_${randomBytes(16).toString('hex')}`;
  const transport = createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${port}`, origin });
  const store = new PlatformStore({ origin, dbPath: join(env.CETUS_PLATFORM_DATA_DIR, 'platform.sqlite'), witnessPath: env.CETUS_PLATFORM_WITNESS });
  const platformId = store.issuer;
  store.close();
  const plane = new PlatformPlane({ hostId, hostIdentity, hostName: 'TLS test', origin, platformId, transport,
    dataDir: dir, dshVersion: 'fixture', bridgeVersion: 'fixture' });
  try {
    await plane.start({ registerHost: false });
    await plane.registerHost();
    const proof = await signPlatformRequest(transport, ed25519SignerFromIdentity(hostIdentity), {
      method: 'GET', path: CONTROL_STREAM_PATH, payload: CONTROL_STREAM_HELLO,
      identity: { hostId, deviceId: null, registrationId: null, publicKey: null },
    });
    const ws = new WebSocket(`wss://127.0.0.1:${tlsPort}${CONTROL_STREAM_PATH}`, CONTROL_STREAM_VERSION,
      { headers: { ...proof.headers, Host: host }, ca: cert.cert, servername: host, handshakeTimeout: 3000 });
    try {
      await once(ws, 'open');
      ws.send(JSON.stringify({ seq: 1, waitMs: 0, afterCursor: 0, reconcileOperationIds: [] }));
      const [message] = await once(ws, 'message', { signal: AbortSignal.timeout(3000) });
      assert.equal(JSON.parse(message).poll.controlCursor, 0);
    } finally { ws.terminate(); }
  } finally { await plane.stop(); transport.close(); }

  const manifest = '/v1/updates/apk/manifest';
  for (let i = 0; i < 30; i++) assert.equal((await request(port, manifest)).status, 404);
  assert.equal((await call(manifest, { method: 'HEAD' })).status, 429);
  for (let i = 0; i < 31; i++) {
    const response = await call(manifest, {
      hostname: '::1', method: i % 2 === 0 ? 'HEAD' : 'GET',
      headers: { 'X-Cetus-Apk-Rate-Client': `192.0.2.${i + 1}` },
    });
    assert.equal(response.status, i < 30 ? 404 : 429);
  }
});

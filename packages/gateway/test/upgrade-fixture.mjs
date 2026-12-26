import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { platformCanonicalJson } from '@dsh-mobile/protocol';
import { platformId } from '../src/platform-common.ts';
import { platformServices, startPlatform } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';

export async function upgradeFixture({ origin = 'https://upgrade.example.org', releasePublicKey, botRepositories, clock } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-upgrade-'));
  const dbPath = join(root, 'authority', 'platform.sqlite');
  const signing = generateKeyPairSync('ed25519');
  const signingKey = signing.privateKey.export({ format: 'pem', type: 'pkcs8' });
  const options = { dbPath, witnessPath: join(root, 'witness', 'platform.sqlite'), origin, clock };
  const start = () => startPlatform({ ...options, signingKey, port: 0, trustPlannerIntervalMs: 0,
    distribution: { root: join(root, 'catalog'), releasePublicKey, botRepositories } });
  const node = generateKeyPairSync('ed25519');
  const nodeId = `bn_${'1'.repeat(32)}`;
  const password = 'TestUpgradePass123!';
  let server, db;
  async function close() {
    db?.close();
    await server?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  function send(path, body, headers = {}) {
    const form = body instanceof URLSearchParams;
    const bytes = body === undefined ? undefined : form ? body.toString() : platformCanonicalJson(body);
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: server.port, method: bytes === undefined ? 'GET' : 'POST', path,
        headers: { Host: new URL(origin).host, ...(bytes === undefined ? {} : { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }), ...headers } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            resolve({ status: res.statusCode, headers: res.headers, text,
              json: res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : null });
          } catch (error) { reject(error); }
        });
      });
      req.on('error', reject);
      req.end(bytes);
    });
  }
  async function login(username, token) {
    const csrfPath = '/api/v1/auth/web-csrf';
    const csrf = await send(csrfPath);
    const pre = { Origin: origin, Cookie: csrf.headers['set-cookie'][0].split(';')[0], 'X-CSRF-Token': csrf.json.csrf };
    const activate = await send('/api/v1/auth/activate', { token, password }, pre);
    assert.equal(activate.status, 200, activate.text);
    const session = await send('/api/v1/auth/login', { clientType: 'web', username, password }, pre);
    assert.equal(session.status, 200, session.text);
    const Cookie = session.headers['set-cookie'][0].split(';')[0];
    const headers = { Origin: origin, Cookie, 'X-CSRF-Token': (await send(csrfPath, undefined, { Cookie })).json.csrf };
    return (path, body, extra) => send(path, body, { ...headers, ...extra });
  }
  try {
    const store = new PlatformStore({ ...options, initialize: true });
    const issuer = store.issuer;
    let token;
    try {
      const authority = new PlatformSigning(store, signingKey);
      authority.initialize();
      const { auth, bots } = platformServices(store, undefined, authority);
      token = auth.bootstrap('admin', 'Upgrade Admin').token;
      bots.registerNode({ schemaVersion: 1, nodeId, publicKey: node.publicKey.export({ format: 'jwk' }).x, displayName: 'Upgrade Node',
        transport: 'public-wss', endpoint: 'wss://bots.example.org/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '1.0.0' });
    } finally { store.close(); }
    server = await start();
    db = new DatabaseSync(dbPath, { readOnly: true });
    const admin = await login('admin', token);
    const approved = await admin('/api/v1/admin/bot-operations', { type: 'bot.node.approval.set', nodeId,
      operationId: platformId('op_'), expectedRevision: 0, approved: true });
    assert.equal(approved.status, 202, approved.text);
    async function publish(manifest) {
      const csrf = (await admin('/api/v1/auth/web-csrf')).json.csrf;
      const form = async (path, fields) => {
        const response = await admin(path, new URLSearchParams({ csrf, ...fields }));
        assert.equal(response.status, 303, response.text);
        return response.headers.location;
      };
      const { product, version, target, reference, sha256, compatibility } = manifest;
      const detail = await form('/console/releases/draft', { product, version, protocol: compatibility.protocol,
        capabilities: compatibility.capabilities.join(','), minDatabaseVersion: compatibility.minDatabaseVersion, instructions: 'Isolated upgrade test',
        artifacts: JSON.stringify([{ kind: 'image', target, reference, sha256, manifest }]) });
      await form(`${detail}/validate`, {});
      const releaseId = detail.split('/').at(-1);
      const revision = db.prepare('SELECT revision FROM platform_releases WHERE release_id=?').get(releaseId).revision;
      const feed = db.prepare('SELECT revision FROM platform_release_feeds WHERE product=?').get(product);
      await form('/console/releases/operations', { action: 'publish', releaseId, operationId: platformId('op_'),
        expectedRevision: revision, expectedFeedRevision: feed.revision });
      return { releaseId, version, reference, sha256 };
    }
    return { get port() { return server.port; }, nodeId, nodeKey: node.privateKey, rootPublicKey: signing.publicKey.export({ format: 'jwk' }).x,
      issuer, origin, admin, login, password, send, publish, close, db, async restart() { await server.close(); server = await start(); } };
  } catch (error) { await close(); throw error; }
}

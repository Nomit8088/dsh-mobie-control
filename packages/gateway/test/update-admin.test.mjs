import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { b64urlEncode, generateEd25519Identity, signApkUpdate, UPDATE_MANIFEST_VERSION } from '@dsh-mobile/protocol';
import { GatewayServer } from '../src/server.ts';
import { getOrCreateGatewayTls } from '../src/tls.ts';

const token = 'legacy-read-only-fixture';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function getPublic(port, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, rejectUnauthorized: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, bytes: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

test('legacy bearer routes cannot alter the remaining read-only APK service', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-read-only-'));
  const updatesDir = join(root, 'updates');
  mkdirSync(updatesDir);
  const apk = Buffer.from('previously distributed fixture');
  const fileUrl = '/v1/updates/apk/legacy.apk';
  const signing = await generateEd25519Identity();
  const now = Date.now();
  const manifest = Buffer.from(JSON.stringify(await signApkUpdate(signing, {
    v: UPDATE_MANIFEST_VERSION, kind: 'apk-update', versionCode: 7, versionName: '0.0.7', fileUrl,
    sha256: hash(apk), sizeBytes: apk.length, issuedAt: now - 1, expiresAt: now + 3_600_000, notes: '',
  })) + '\n');
  writeFileSync(join(updatesDir, 'legacy.apk'), apk);
  writeFileSync(join(updatesDir, 'manifest'), manifest);
  let gateway;
  try {
    gateway = new GatewayServer({ dataDir: ':memory:', host: '127.0.0.1', port: 0, adminPort: 0,
      updatesDir, adminToken: token, updatePublicKey: b64urlEncode(signing.publicKey), tls: await getOrCreateGatewayTls(root) });
    const { port, adminPort } = await gateway.start();
    const base = `http://127.0.0.1:${adminPort}/admin/updates`;
    const headers = { Authorization: `Bearer ${token}` };
    const inventory = await fetch(base, { headers });
    assert.equal(inventory.status, 200);
    const live = (await inventory.json()).live;
    assert.equal(live.manifestSha256, hash(manifest));
    assert.equal(live.verification.ok, true);
    const artifact = await fetch(base + '/artifact?name=legacy.apk', { headers });
    assert.equal(artifact.status, 200);
    assert.equal((await artifact.json()).sha256, hash(apk));
    const outside = await fetch(base + '/artifact?name=..%2Fgateway.key', { headers });
    assert.equal(outside.status, 400);
    await outside.arrayBuffer();
    for (const [suffix, body] of [
      ['/stage?artifact=legacy.apk&overwrite=1', Buffer.from('overwrite')],
      ['/stage?artifact=new.apk', Buffer.from('upload')],
      ['/activate?allowDowngrade=1', manifest], ['/deactivate', ''], ['/remove', '{"artifact":"legacy.apk"}'],
    ]) {
      const unauthed = await fetch(base + suffix, { method: 'POST', body });
      assert.equal(unauthed.status, 401);
      await unauthed.arrayBuffer();
      const retired = await fetch(base + suffix, { method: 'POST', headers, body });
      assert.equal(retired.status, 410);
      assert.equal((await retired.json()).error, 'update-writes-retired');
      assert.deepEqual(readdirSync(updatesDir).sort(), ['legacy.apk', 'manifest']);
      assert.deepEqual(readFileSync(join(updatesDir, 'manifest')), manifest);
      assert.deepEqual(await getPublic(port, '/v1/updates/apk/manifest'), { status: 200, bytes: manifest });
      assert.deepEqual(await getPublic(port, fileUrl), { status: 200, bytes: apk });
    }
    assert.equal((await getPublic(port, '/admin/updates')).status, 404);
    assert.equal((await getPublic(port, '/v1/updates/apk/new.apk')).status, 404);
    assert.equal(gateway.db.listUpdateReleases(10).length, 0);
  } finally {
    await gateway?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

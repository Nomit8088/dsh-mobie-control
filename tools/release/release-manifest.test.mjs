import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { b64urlEncode, generateEd25519Identity } from '../../packages/mobile-protocol/src/index.ts';
import { runReleaseManifest } from './release-manifest.mjs';

function tarball(pkg, copies = 1) {
  const data = Buffer.from(JSON.stringify(pkg));
  const header = Buffer.alloc(512);
  header.write('package/package.json');
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write('ustar', 257);
  header.write(header.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
  const entry = Buffer.concat([header, data, Buffer.alloc(512 - data.length)]);
  return gzipSync(Buffer.concat([...Array(copies).fill(entry), Buffer.alloc(1024)]));
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'release-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = name => join(root, name);
  const key = await generateEd25519Identity();
  writeFileSync(path('private'), b64urlEncode(key.privateKey), { mode: 0o600 });
  writeFileSync(path('public'), b64urlEncode(key.publicKey));
  const args = ['--public-key-file', path('public')];
  const sign = (body, ...policy) => {
    writeFileSync(path('body'), JSON.stringify(body));
    return runReleaseManifest(['sign', ...args, '--input', path('body'), '--private-key-file', path('private'), '--out', path('signed'), ...policy]);
  };
  const verify = (...policy) => runReleaseManifest(['verify', ...args, '--input', path('signed'), ...policy]);
  // Keep the real CLI clock inside the test window even if the VM adjusts wall time.
  const now = Date.now();
  const common = { v: 'dshmobile/release-manifest/v1', version: '1.2.3', issuedAt: now - 30000, expiresAt: now + 30000 };
  return { path, sign, verify, common };
}

test('offline Bridge signing and verification bind the actual package, size, digest, version and engines.dsh', async t => {
  const { path, sign, verify, common } = await fixture(t);
  const pkg = { name: '@dsh-mobile/bridge', version: common.version, engines: { dsh: '0.4.0-rc.1' } };
  const policy = ['--bridge-package', path('bridge.tgz')];
  const body = bytes => {
    writeFileSync(path('bridge.tgz'), bytes);
    return { ...common, product: 'bridge', target: 'npm', reference: `@dsh-mobile/bridge@${pkg.version}`,
      compatibility: { protocol: 'mobile/v3', dsh: pkg.engines.dsh }, sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') };
  };
  for (const bad of [tarball({ ...pkg, name: 'other' }), tarball({ ...pkg, version: '1.2.4' }), tarball({ ...pkg, engines: { dsh: '0.3.0' } }),
    tarball(pkg, 2), Buffer.from('invalid')]) await assert.rejects(sign(body(bad), ...policy));
  const old = { dsh: '0.3.0-rc.4' };
  await assert.rejects(sign({ ...body(tarball({ ...pkg, engines: old })), compatibility: { protocol: 'mobile/v3', ...old } }, ...policy));
  const input = body(tarball(pkg));
  await assert.rejects(sign({ ...input, sha256: 'f'.repeat(64) }, ...policy));
  await assert.rejects(sign({ ...input, sizeBytes: 1 }, ...policy));
  assert.equal(existsSync(path('signed')), false);
  const signed = await sign(input, ...policy);
  assert.deepEqual(await verify(...policy), signed);
  const empty = await fixture(t);
  const explicit = await empty.sign({ ...input, compatibility: { ...input.compatibility, capabilities: [] } }, ...policy);
  assert.deepEqual((await empty.verify(...policy)).compatibility.capabilities, []);
  writeFileSync(empty.path('signed'), JSON.stringify({ ...explicit, compatibility: input.compatibility }));
  await assert.rejects(empty.verify(...policy));
  await assert.rejects(sign(input, ...policy), { code: 'EEXIST' });
  writeFileSync(path('bridge.tgz'), tarball({ ...pkg, extra: true }));
  await assert.rejects(verify(...policy));
});

test('offline Bot signing and verification require independent repository and public key pins', async t => {
  const { path, sign, verify, common } = await fixture(t);
  const repo = 'ghcr.io/example/bot';
  const policy = ['--bot-repository', repo];
  const sha256 = 'a'.repeat(64);
  const input = { ...common, product: 'bot-runtime', target: 'linux', reference: `${repo}@sha256:${sha256}`, sha256,
    compatibility: { protocol: 'bot/v1', capabilities: [], minDatabaseVersion: 1 } };
  await assert.rejects(sign(input));
  await assert.rejects(sign(input, '--bot-repository', 'ghcr.io/example'));
  await assert.rejects(sign({ ...input, issuedAt: common.expiresAt - 10000 }, ...policy), /Invalid release reference or time/);
  await assert.rejects(sign({ ...input, expiresAt: common.issuedAt + 10000 }, ...policy), /Invalid release reference or time/);
  assert.equal(existsSync(path('signed')), false);
  const signed = await sign(input, ...policy);
  assert.deepEqual(JSON.parse(readFileSync(path('signed'), 'utf8')), signed);
  assert.deepEqual(await verify(...policy), signed);
  await assert.rejects(verify());
  await assert.rejects(verify(...policy, '--private-key-file', path('private')));
  writeFileSync(path('public'), b64urlEncode((await generateEd25519Identity()).publicKey));
  await assert.rejects(verify(...policy));
});

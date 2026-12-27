import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { BRIDGE_RELEASE_DSH, generateEd25519Identity, signReleaseManifest } from '../../packages/mobile-protocol/src/index.ts';
import { bridgeMarketIndex, runBridgeMarket } from './bridge-market.mjs';
import { runReleaseManifest } from './release-manifest.mjs';
import bridge from '../../packages/dsh-mobile-bridge/package.json' with { type: 'json' };
import { supportedDsh } from '../../packages/dsh-mobile-bridge/src/host-version.ts';

const dsh = '0.4.0-rc.1', version = '0.2.0';
const pkg = {
  name: '@dsh-mobile/bridge', version, type: 'module', main: './lib/index.js', engines: { dsh },
  dsh: { manifestVersion: 1, bundle: { patch: ['./cordis.patch.yml'] }, client: { platform: 'web' } },
  exports: { '.': { default: './lib/index.js' }, './client': './client/index.js' },
  imports: { '#protocol': './lib/protocol/index.js', '#protocol/*': './lib/protocol/*.js' },
  dependencies: { ws: '8.22.0' },
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const cli = (script, args) => JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, script), ...args], { env }));

// All mutations, including Git refs and ephemeral keys, stay in this disposable fixture.
async function fixture(t) {
  const base = realpathSync(tmpdir());
  const root = mkdtempSync(join(base, 'bridge-market-'));
  t.after(() => {
    assert.equal(realpathSync(root), root);
    assert.equal(dirname(root), base);
    assert.ok(basename(root).startsWith('bridge-market-'));
    rmSync(root, { recursive: true, force: true });
  });
  const path = file => join(root, file);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'core.hooksPath=.git/no-hooks', '-c', 'commit.gpgSign=false',
    '-c', 'core.autocrlf=false', '-c', 'user.name=Market Fixture', '-c', 'user.email=market@example.invalid', ...args],
  { env, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '--template=', '--object-format=sha1');
  assert.equal(realpathSync(git('rev-parse', '--show-toplevel')), root);
  const write = (file, data) => {
    mkdirSync(dirname(path(file)), { recursive: true });
    writeFileSync(path(file), data, { mode: 0o600 });
  };
  write('bridge/package.json', JSON.stringify(pkg));
  write('bridge/cordis.patch.yml', '- insert: []\n');
  write('bridge/client/index.js', 'export default {};');
  write('bridge/lib/index.js', 'import "#protocol";');
  write('bridge/lib/index.d.ts', Buffer.alloc(512, 32));
  write('bridge/lib/types.js', `export const BRIDGE_VERSION = "${version}";\n`);
  write('bridge/lib/host-version.js', `export const supportedDsh = "${dsh}";\n`);
  write('bridge/lib/protocol/index.js', 'export {};');
  const commit = () => {
    git('commit', '-qm', 'isolated Bridge fixture');
    return git('rev-parse', 'HEAD');
  };
  git('add', '--', 'bridge');
  const id = commit();
  const now = Date.now();
  const prepare = (hash = id, dir = 'out') => ['prepare', '--repo', root, '--commit', hash,
    '--issued-at', String(now - 30000), '--expires-at', String(now + 600000), '--out-dir', path(dir)];
  const key = await generateEd25519Identity();
  for (const field of ['publicKey', 'privateKey']) write(field, Buffer.from(key[field]).toString('base64url'));
  return { path, git, write, prepare, id, commit, key };
}

async function signedFixture(t) {
  const f = await fixture(t);
  const { path, prepare } = f;
  const result = cli('bridge-market.mjs', prepare());
  const policy = ['--public-key-file', path('publicKey'), '--bridge-package', path(`out/${result.filename}`)];
  const signed = cli('release-manifest.mjs', ['sign', ...policy, '--input', path('out/body.json'),
    '--private-key-file', path('privateKey'), '--out', path('signed.json')]);
  assert.equal(signed.verified, true);
  const verify = ['verify', '--repo', path('.'), '--input', path('signed.json'), '--index', path('out/index.json'), ...policy];
  return { ...f, result, verify, policy, body: JSON.parse(readFileSync(path('out/body.json'))) };
}

test('the Bridge package, runtime guard, market and signed release policy use one exact target', () => {
  assert.equal(bridge.engines.dsh, dsh);
  assert.equal(supportedDsh, dsh);
  assert.equal(BRIDGE_RELEASE_DSH, dsh);
});

test('one stable market version pins an HTTPS repository, the bridge subdirectory and a full commit', () => {
  const commit = 'a'.repeat(40);
  const input = { version, dsh, commit, issuedAt: 1234567890123 };
  const index = bridgeMarketIndex(input);
  assert.equal(index.format, 1);
  assert.equal(index.plugins.length, 1);
  assert.equal(index.plugins[0].name, pkg.name);
  assert.deepEqual(index.plugins[0].versions, [{ version, engines: { dsh }, publishTimestamp: 1234567890,
    source: { type: 'git', url: 'https://github.com/Nomit8088/dsh-mobie-control', path: 'bridge', commit } }]);
  for (const invalid of [{ commit: 'master' }, { commit: 'abc1234' }, { commit: commit.toUpperCase() },
    { version: '0.2.0-beta' }, { dsh: '*' }, { dsh: '0.3.0-rc.4' }, { dsh: '0.4.0-rc.2' }, { issuedAt: 1e14 }]) {
    assert.throws(() => bridgeMarketIndex({ ...input, ...invalid }));
  }
});

test('CLI round trip signs a reproducible release from committed bytes, ignoring checkout changes and replacement refs', async t => {
  const { result, verify, body, path, write, git, id, commit, prepare } = await signedFixture(t);
  assert.equal(result.verified, false);
  assert.equal(result.commit, id);
  assert.equal(result.indexSha256, sha(readFileSync(path('out/index.json'))));
  assert.equal(body.reference, `https://github.com/Nomit8088/dsh-mobie-control/releases/download/bridge%2Fv${version}/bridge-${id}-${result.indexSha256}.tgz`);
  assert.equal(body.sha256, sha(readFileSync(path(`out/${result.filename}`))));
  await assert.rejects(runBridgeMarket(prepare()), { code: 'EEXIST' });
  const checked = cli('bridge-market.mjs', [...verify, '--commit', id, '--installed-dir', path('bridge')]);
  assert.deepEqual(checked, { ...result, verified: true, installedVerified: true, externalDependenciesVerified: false });
  write('bridge/lib/index.js', 'throw Error("not imported");');
  git('add', '--', 'bridge');
  git('replace', id, commit());
  assert.deepEqual(await runBridgeMarket(prepare(id, 'again')), result);
  assert.equal((await runBridgeMarket(verify)).installedVerified, false);
  await assert.rejects(runBridgeMarket([...verify, '--commit', 'f'.repeat(40)]));
});

test('unsigned, expired, tampered, wrongly keyed or mislabeled materials fail offline verification', async t => {
  const { verify, path, key, write, body, result } = await signedFixture(t);
  const original = readFileSync(path('signed.json'));
  const signed = JSON.parse(original);
  const expired = await signReleaseManifest(key, { ...body, expiresAt: body.issuedAt + 10 });
  for (const invalid of [body, expired, { ...signed, reference: signed.reference.replace(result.commit, 'd'.repeat(40)) },
    { ...signed, reference: signed.reference.replace(result.indexSha256, 'd'.repeat(64)) },
    await signReleaseManifest(key, { ...body, target: 'other' })]) {
    write('signed.json', JSON.stringify(invalid));
    await assert.rejects(runBridgeMarket(verify));
  }
  write('signed.json', original);
  write('publicKey', Buffer.from((await generateEd25519Identity()).publicKey).toString('base64url'));
  await assert.rejects(runBridgeMarket(verify));
  write('publicKey', Buffer.from(key.publicKey).toString('base64url'));
  const index = readFileSync(path('out/index.json'), 'utf8');
  for (const modified of [index + ' ', index.replace('"bridge"', '"wrong1"'), index.replace(result.commit, 'e'.repeat(40))]) {
    write('out/index.json', modified);
    await assert.rejects(runBridgeMarket(verify), /index mismatch/);
  }
  write('out/index.json', index);
  const file = `out/${result.filename}`;
  const bytes = readFileSync(path(file));
  bytes[4] ^= 1; // A changed gzip timestamp keeps the decompressed tar valid.
  write(file, bytes);
  await assert.rejects(runBridgeMarket(verify), /artifact mismatch/);
});

test('a valid v1 signature on a different tree of the same version cannot attest the indexed commit', async t => {
  const { verify, path, write, git, body, policy, commit, prepare, result } = await signedFixture(t);
  write('bridge/lib/protocol/index.js', 'export const changed = true;');
  git('add', '--', 'bridge');
  const other = await runBridgeMarket(prepare(commit(), 'other'));
  write(`out/${result.filename}`, readFileSync(path(`other/${other.filename}`)));
  write('mixed.json', JSON.stringify({ ...body, sizeBytes: other.sizeBytes, sha256: other.sha256 }));
  await runReleaseManifest(['sign', ...policy, '--input', path('mixed.json'), '--private-key-file', path('privateKey'), '--out', path('mixed-signed.json')]);
  write('signed.json', readFileSync(path('mixed-signed.json')));
  await assert.rejects(runBridgeMarket(verify), /Git tree mismatch/);
});

test('installed comparison rejects extra files, empty directories, missing bytes, and root or nested links', async t => {
  const { verify, path, write } = await signedFixture(t);
  const check = dir => runBridgeMarket([...verify, '--installed-dir', path(dir)]);
  const link = (target, dir) => symlinkSync(path(target), path(dir), 'junction');
  link('bridge', 'root-link');
  await assert.rejects(check('root-link'), /physical installation/);
  cpSync(path('bridge'), path('copy'), { recursive: true, filter: from => basename(from) !== 'protocol' });
  await assert.rejects(check('copy'), /Missing installed/);
  link('bridge/lib/protocol', 'copy/lib/protocol');
  await assert.rejects(check('copy'), /Unexpected installed/);
  cpSync(path('bridge'), path('extra'), { recursive: true });
  mkdirSync(path('extra/empty'));
  await assert.rejects(check('extra'), /Unexpected installed/);
  write('bridge/lib/index.js', 'import "#protocoL";');
  await assert.rejects(check('bridge'), /Unexpected installed/);
  write('bridge/lib/index.js', 'import "#protocol";');
  write('bridge/lib/extra.js', 'export {};');
  await assert.rejects(check('bridge'), /Unexpected installed/);
});

test('a correct market declaration cannot mask stale Bridge runtime code', async t => {
  const { write, git, commit, prepare, path } = await fixture(t);
  write('bridge/lib/host-version.js', 'export const supportedDsh = "0.3.0-rc.4";\n');
  git('add', '--', 'bridge');
  await assert.rejects(runBridgeMarket(prepare(commit())), /standalone Bridge/);
  assert.equal(existsSync(path('out')), false);
});

test('prepare rejects unpinned Git inputs, invalid package layouts, executable hooks and symlinks without writing', async t => {
  const { path, write, git, commit, prepare, id } = await fixture(t);
  for (const bad of ['HEAD', id.slice(0, 8), git('rev-parse', 'HEAD^{tree}')]) await assert.rejects(runBridgeMarket(prepare(bad)));
  write('pnpm-workspace.yaml', 'packages: ["bridge"]');
  git('add', '--', 'pnpm-workspace.yaml');
  await assert.rejects(runBridgeMarket(prepare(commit())), /standalone release root/);
  git('read-tree', id);
  for (const change of [{ engines: { dsh: '0.3.0-rc.4' } }, { scripts: { preinstall: 'anything' } }, { dependencies: { private: 'workspace:*' } },
    { optionalDependencies: { other: 'file:../other' } }, { pnpm: { overrides: { ws: '*' } } },
    { imports: { '#protocol': './elsewhere.js' } }, { version: '0.2.1' }, { exports: { ...pkg.exports, './src/*': './src/*' } }]) {
    write('bridge/package.json', JSON.stringify({ ...pkg, ...change }));
    git('add', '--', 'bridge');
    await assert.rejects(runBridgeMarket(prepare(commit())), /standalone Bridge/);
  }
  write('bridge/package.json', JSON.stringify(pkg));
  write('bridge/lib/index.js', 'import "@dsh-mobile/protocol";');
  git('add', '--', 'bridge');
  await assert.rejects(runBridgeMarket(prepare(commit())), /workspace import/);
  git('read-tree', id);
  git('update-index', '--add', '--cacheinfo', `120000,${git('rev-parse', `${id}:bridge/lib/index.js`)},bridge/lib/link.js`);
  await assert.rejects(runBridgeMarket(prepare(commit())), /tree entry/);
  assert.equal(existsSync(path('out')), false);
});

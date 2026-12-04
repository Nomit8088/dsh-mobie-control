import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { apkUpdateContext, UPDATE_MANIFEST_VERSION } from '@dsh-mobile/protocol';
import { PlatformReleaseCatalog } from '../src/platform-release.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { binaryManifest, fakeApk } from './fixtures/apk-zip.mjs';
import { findApkSignatureConfig, sdkSetupHint, signedApkFixture, unsignedApkFixture } from './fixtures/sdk-apk.mjs';

const actor = 'account_fixture';
const authorize = () => {};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const prefix = '/v1/updates/apk/';
const storeUrl = new URL('../src/platform-store.ts', import.meta.url).href;
const releaseUrl = new URL('../src/platform-release.ts', import.meta.url).href;
const apk = fakeApk('isolated fixture APK bytes', { manifest: binaryManifest('manifest', 12) });
const manifestPath = prefix + 'manifest';
const codeIs = code => error => error.code === code;
const fixturePin = 'a'.repeat(64);
const fixtureSignature = { javaPath: process.execPath, apksignerJarPath: process.execPath, certificateSha256: fixturePin };
const fixtureAdmission = {
  apkSignature: fixtureSignature,
  // Catalog lifecycle tests exercise ZIP admission, without requiring Java or the Android SDK.
  async verifyApkSignature(path) {
    assert.match(path, /[/\\]\.apk-verify-[0-9a-f-]+\.apk$/);
    assert.equal(readFileSync(path).readUInt32LE(0), 0x04034b50);
    return [fixturePin];
  },
};

function fixture(t, admission = fixtureAdmission) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-release-'));
  const feedRoot = join(root, 'distribution');
  const settings = {
    origin: 'https://platform.release-fixture.example.com',
    dbPath: join(root, 'data', 'platform.sqlite'), witnessPath: join(root, 'witness', 'witness.sqlite'), initialize: true,
  };
  const key = generateKeyPairSync('ed25519');
  const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url');
  let store;
  let catalog;
  function close() {
    catalog?.close();
    store?.close();
    catalog = store = undefined;
  }
  function start(fault, storeFault, verifyKey = publicKey, clock) {
    close();
    store = new PlatformStore({ ...settings, fault: storeFault, clock });
    catalog = new PlatformReleaseCatalog(store, feedRoot, verifyKey, { ...admission, fault });
    catalog.recover();
    return catalog;
  }
  t.after(() => {
    close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { root, feedRoot, settings, key, publicKey, start, close, store: () => store };
}

function registerBridge(target = 'universal', version = '1.2.3') {
  return { kind: 'package', reference: `@dsh-mobile/bridge@${version}`, target, sha256: digest('fixture'), sizeBytes: 7 };
}

function bridgeInput(version = '1.2.3', artifacts = [registerBridge('universal', version)]) {
  return { product: 'bridge', version, artifacts, compatibility: { protocol: 'mobile/v3', dsh: '>=0.48.0 <1.0.0' },
    upgradeInstructions: 'Install the pinned package from the local administrator tool.' };
}

function appInput(versionCode = 12, version = '1.2.3') {
  return { product: 'app', version, versionCode, compatibility: { protocol: 'mobile/v3', capabilities: ['mobile-update'] } };
}

function makeOperation(release, action = 'publish', expectedFeedRevision = 0, operationId = 'operation_fixture') {
  return { operationId, releaseId: release.releaseId, action, expectedRevision: release.revision, expectedFeedRevision };
}

function request(bytes) {
  return Object.assign(Readable.from([bytes]), { headers: { 'content-length': String(bytes.length) }, complete: true });
}

function makeManifest(f, release, artifact, apkBytes, overrides) {
  const body = { v: UPDATE_MANIFEST_VERSION, kind: 'apk-update', versionName: release.version, versionCode: release.versionCode,
    fileUrl: prefix + artifact, sha256: digest(apkBytes), sizeBytes: apkBytes.length, notes: 'Offline fixture',
    issuedAt: Date.now() - 1000, expiresAt: Date.now() + 60_000, ...overrides };
  const signature = sign(null, apkUpdateContext(body), f.key.privateKey).toString('base64url');
  // Keep deliberate whitespace to verify that the public handler returns the uploaded bytes.
  return Buffer.from(JSON.stringify({ ...body, sig: { alg: 'Ed25519', sig: signature } }, null, 2) + '\r\n');
}

async function stagedApp(f, catalog, input = appInput(), artifact = 'fixture-12.apk', apkBytes = apk, overrides) {
  const release = catalog.createDraft(input, actor, authorize);
  const signed = makeManifest(f, release, artifact, apkBytes, overrides);
  await catalog.upload(release.releaseId, 'manifest', request(signed), actor, authorize);
  const staged = await catalog.upload(release.releaseId, 'apk', request(apkBytes), actor, authorize);
  return { release: staged, signed, artifact };
}

async function publicServer(t, getCatalog, mode) {
  const listener = createServer((req, res) => {
    if (!getCatalog().handlePublic(req, res, req.url, mode)) res.writeHead(404).end();
  });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { listener.close(resolve); listener.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + listener.address().port;
  return (pathname, options) => fetch(origin + pathname, options);
}

function audit(store, event, id) {
  return store.db.prepare('SELECT actor, detail FROM platform_audit WHERE event=? AND subject=? ORDER BY id').all(event, id);
}

function child(f, label, source, data) {
  const path = join(f.root, `${label}.log`);
  const output = openSync(path, 'wx', 0o600);
  let result;
  try {
    result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
      env: { ...process.env, RELEASE_FIXTURE: JSON.stringify(data) }, stdio: ['ignore', output, output], timeout: 10_000,
    });
  } finally { closeSync(output); }
  assert.ifError(result.error);
  return { status: result.status, log: readFileSync(path, 'utf8') };
}

const CHILD_SETUP = `
  import { PlatformStore } from ${JSON.stringify(storeUrl)};
  import { PlatformReleaseCatalog } from ${JSON.stringify(releaseUrl)};
  const input = JSON.parse(process.env.RELEASE_FIXTURE);
  const store = new PlatformStore(input.settings);
`;

test('a signed digest still requires a consistent ZIP and a binary Android manifest', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const wrongName = Buffer.from(apk);
  wrongName[30] ^= 1;
  const badCrc = Buffer.from(apk);
  badCrc[30 + 'AndroidManifest.xml'.length] ^= 1;
  const brokenXml = binaryManifest();
  brokenXml.writeUInt32LE(0, brokenXml.length - 20); // zero-size end element
  const invalid = [
    ['non-ZIP', Buffer.from('not a ZIP')],
    ['truncated ZIP', apk.subarray(0, apk.length - 1)],
    ['local and central names disagree', wrongName],
    ['manifest CRC does not match', badCrc],
    ['plain XML', fakeApk('plain XML', { manifest: Buffer.from('<manifest/>') })],
    ['wrong binary XML root', fakeApk('wrong root', { manifest: binaryManifest('resources') })],
    ['broken binary XML framing', fakeApk('broken framing', { manifest: brokenXml, deflated: true })],
  ];
  for (const [index, [label, bytes]] of invalid.entries()) {
    const { release } = await stagedApp(f, catalog, appInput(12 + index, `1.2.${index}`), `invalid-${index}.apk`, bytes);
    await assert.rejects(catalog.validate(release.releaseId, actor, authorize), codeIs('release/apk-format'), label);
    assert.equal(catalog.getRelease(release.releaseId).validatedAt, null, label);
  }
});

test('APK validation requires the exact Android version code before inspecting a signature', async t => {
  let signerCalls = 0;
  const f = fixture(t, { ...fixtureAdmission, async verifyApkSignature(...args) {
    signerCalls++;
    return fixtureAdmission.verifyApkSignature(...args);
  } });
  const catalog = f.start();
  const cases = [
    [binaryManifest(), 'release/apk-version-mismatch'],
    [binaryManifest('manifest', 10), 'release/apk-version-mismatch'],
    [binaryManifest('manifest', 92, { major: 1 }), 'release/apk-version-mismatch'],
    [binaryManifest('manifest', 93, { versionCodeId: 0 }), 'release/apk-format'],
  ];
  for (const [index, [manifest, code]] of cases.entries()) {
    const bytes = fakeApk(`invalid version fixture ${index}`, { manifest });
    const { release } = await stagedApp(f, catalog, appInput(90 + index, `2.0.${index}`), `bad-code-${index}.apk`, bytes);
    await assert.rejects(catalog.validate(release.releaseId, actor, authorize), codeIs(code));
    assert.equal(catalog.getRelease(release.releaseId).validatedAt, null);
    assert.throws(() => catalog.operate(makeOperation(release), actor, authorize), codeIs('release/not-validated-draft'));
  }
  assert.equal(signerCalls, 0);
  const { release } = await stagedApp(f, catalog);
  const validated = await catalog.validate(release.releaseId, actor, authorize);
  assert.equal(signerCalls, 1);
  assert.equal(catalog.operate(makeOperation(validated), actor, authorize).phase, 'reconciled');
});

test('SDK-signed APK admission rejects unsigned, tampered and other-signer APKs without changing high water', async t => {
  const apkSignature = findApkSignatureConfig();
  if (!apkSignature) return t.skip(`Android SDK apksigner is unavailable. ${sdkSetupHint}`);
  const f = fixture(t, { apkSignature });
  const catalog = f.start();
  const get = await publicServer(t, () => catalog);
  const bytes = signedApkFixture(900);
  const initial = await stagedApp(f, catalog, appInput(900, '8.0.0'), 'sdk-900.apk', bytes);
  const app = await catalog.validate(initial.release.releaseId, actor, authorize);
  assert.equal(catalog.operate(makeOperation(app), actor, authorize).phase, 'reconciled');
  const priorFeed = catalog.list().feeds.find(feed => feed.product === 'app');
  const highWater = () => f.store().db.prepare("SELECT max(version_code) AS code FROM platform_releases WHERE product='app' AND published_at IS NOT NULL").get().code;
  assert.equal(highWater(), 900);
  const tampered = signedApkFixture(901);
  // The local ZIP timestamp is covered by the APK signature and immaterial to ZIP and Android manifest parsing.
  tampered[10] ^= 1;
  const invalid = [
    [901, '8.0.2', tampered, 'release/apk-signature-invalid'],
    [9900, '8.9.0', signedApkFixture(9900), 'release/apk-signer-mismatch'],
    [9901, '8.9.1', unsignedApkFixture(), 'release/apk-signature-invalid'],
    [9902, '8.9.2', bytes, 'release/apk-version-mismatch'],
  ];
  for (const [claimed, version, apkBytes, code] of invalid) {
    const { release } = await stagedApp(f, catalog, appInput(claimed, version), `sdk-${claimed}.apk`, apkBytes);
    await assert.rejects(catalog.validate(release.releaseId, actor, authorize), codeIs(code));
    assert.equal(catalog.getRelease(release.releaseId).validatedAt, null);
    assert.throws(() => catalog.operate(makeOperation(release, 'publish', 1, `bad_sdk_${claimed}`), actor, authorize),
      codeIs('release/not-validated-draft'));
    assert.equal((await get(prefix + `sdk-${claimed}.apk`)).status, 404);
  }
  assert.equal(highWater(), 900);
  assert.deepEqual(catalog.list().feeds.find(feed => feed.product === 'app'), priorFeed);
  assert.deepEqual(Buffer.from(await (await get(manifestPath)).arrayBuffer()), initial.signed);
  assert.deepEqual(Buffer.from(await (await get(prefix + initial.artifact)).arrayBuffer()), bytes);
  const next = await stagedApp(f, catalog, appInput(901, '8.0.1'), 'sdk-901.apk', signedApkFixture(901));
  const validated = await catalog.validate(next.release.releaseId, actor, authorize);
  assert.equal(catalog.operate(makeOperation(validated, 'publish', 1, 'next_sdk_app'), actor, authorize).phase, 'reconciled');
  assert.equal(highWater(), 901);
});

test('App validation without verifier configuration fails closed', async t => {
  const f = fixture(t, {});
  const catalog = f.start();
  const { release } = await stagedApp(f, catalog);
  await assert.rejects(catalog.validate(release.releaseId, actor, authorize), codeIs('release/apk-verifier-unconfigured'));
  assert.equal(catalog.getRelease(release.releaseId).validatedAt, null);
});

test('legacy validated App drafts require explicit revalidation before publish', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const { release: staged } = await stagedApp(f, catalog);
  const original = await catalog.validate(staged.releaseId, actor, authorize);
  f.store().db.exec('DELETE FROM platform_release_apk_admission');
  assert.throws(() => catalog.operate(makeOperation(original), actor, authorize), codeIs('release/apk-admission-required'));
  const rechecked = await catalog.validate(staged.releaseId, actor, authorize);
  assert.equal(rechecked.revision, original.revision + 1);
  assert.equal(catalog.operate(makeOperation(rechecked), actor, authorize).phase, 'reconciled');
});

test('legacy App releases cannot activate or serve without APK admission evidence', async t => {
  for (const cut of ['before-switch', 'after-switch', 'reconciled']) await t.test(cut, async sub => {
    const f = fixture(sub);
    let catalog = f.start(point => { if (point === cut) throw new Error('fixture interruption'); });
    const { release: staged } = await stagedApp(f, catalog);
    const release = await catalog.validate(staged.releaseId, actor, authorize);
    const op = makeOperation(release);
    if (cut === 'reconciled') assert.equal(catalog.operate(op, actor, authorize).phase, 'reconciled');
    else assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
    f.store().db.exec('DELETE FROM platform_release_apk_admission');
    catalog = f.start();
    const appFeed = catalog.list().feeds.find(feed => feed.product === 'app');
    const get = await publicServer(sub, () => catalog);
    if (cut === 'before-switch') {
      assert.equal(catalog.getOperation(op.operationId).phase, 'failed');
      assert.equal(catalog.getOperation(op.operationId).error, 'release/apk-admission-required');
      assert.equal(appFeed.revision, 0);
      assert.equal((await get(manifestPath)).status, 404);
    } else {
      assert.equal(appFeed.frozen, true);
      assert.equal((await get(manifestPath)).status, 503);
      assert.equal(catalog.getOperation(op.operationId).phase, cut === 'after-switch' ? 'unknown' : 'reconciled');
    }
  });
});

test('only the active App release serves exact signed bytes and APK byte ranges', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const get = await publicServer(t, () => catalog);
  const { release: staged, signed, artifact } = await stagedApp(f, catalog);
  const apkPath = prefix + artifact;
  assert.equal((await get(manifestPath)).status, 404);
  assert.equal((await get(apkPath)).status, 404);
  assert.equal((await get(prefix + '%2Foutside')).status, 400);
  const validated = await catalog.validate(staged.releaseId, actor, authorize);
  assert.equal(validated.artifacts.find(item => item.kind === 'apk').reference, apkPath);
  await assert.rejects(catalog.upload(staged.releaseId, 'apk', request(Buffer.from('different')), actor, authorize), codeIs('release/target-exists'));
  const publish = makeOperation(validated);
  assert.equal(catalog.operate(publish, actor, authorize).phase, 'reconciled');
  assert.equal(catalog.operate(publish, actor, authorize).phase, 'reconciled');
  assert.throws(() => catalog.operate({ ...publish, expectedFeedRevision: 1 }, actor, authorize), codeIs('release/operation-conflict'));
  assert.equal(audit(f.store(), 'release/published', staged.releaseId).length, 1);
  const manifest = await get(manifestPath, { headers: { Range: 'bytes=0-1' } });
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await manifest.arrayBuffer()), signed);
  const head = await get(apkPath, { method: 'HEAD', headers: { Range: 'bytes=0-1' } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(apk.length));
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const range = await get(apkPath, { headers: { Range: 'bytes=1-4', 'If-Range': head.headers.get('etag') } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 1-4/${apk.length}`);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), apk.subarray(1, 5));
  const full = await get(apkPath, { headers: { Range: 'bytes=1-4', 'If-Range': '"older"' } });
  assert.equal(full.status, 200);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), apk);
  assert.equal((await get(apkPath, { headers: { Range: 'bytes=999999-' } })).status, 416);
  const bump = await stagedApp(f, catalog, appInput(13, '1.2.4'), 'fixture-13.apk', fakeApk('newer bytes', {
    manifest: binaryManifest('manifest', 13), deflated: true, dataDescriptor: true,
  }));
  const newer = await catalog.validate(bump.release.releaseId, actor, authorize);
  assert.equal(catalog.operate(makeOperation(newer, 'publish', 1, 'second_publish'), actor, authorize).phase, 'reconciled');
  assert.equal((await get(apkPath)).status, 404);
  assert.equal((await get(prefix + bump.artifact)).status, 200);
  const old = catalog.getRelease(staged.releaseId);
  assert.equal(catalog.operate(makeOperation(old, 'withdraw', 2, 'historic_withdraw'), actor, authorize).phase, 'reconciled');
  assert.equal((await get(prefix + bump.artifact)).status, 200);
  const active = catalog.getRelease(newer.releaseId);
  assert.equal(catalog.operate(makeOperation(active, 'withdraw', 3, 'withdraw_fixture'), actor, authorize).phase, 'reconciled');
  assert.equal((await get(manifestPath)).status, 404);
  assert.equal((await get(prefix + bump.artifact)).status, 404);
  const older = await stagedApp(f, catalog, appInput(12, '1.2.5'), 'fixture-older.apk');
  const rollback = await catalog.validate(older.release.releaseId, actor, authorize);
  assert.throws(() => catalog.operate(makeOperation(rollback, 'publish', 4, 'rollback'), actor, authorize), codeIs('release/version-code-not-newer'));
});

test('published App objects are independent of staging and reject same-size corruption over HTTP', async t => {
  const f = fixture(t);
  let catalog = f.start();
  const { release: staged, signed, artifact } = await stagedApp(f, catalog);
  const release = await catalog.validate(staged.releaseId, actor, authorize);
  catalog.operate(makeOperation(release), actor, authorize);

  const apkDigest = digest(apk);
  const object = join(f.feedRoot, 'objects', apkDigest);
  const staging = join(f.feedRoot, 'staging', apkDigest);
  const stagedStat = statSync(staging);
  assert.notEqual(statSync(object).ino, stagedStat.ino);
  // Simulate a legacy store and confirm recovery separates the verified hard link.
  f.close();
  unlinkSync(object);
  linkSync(staging, object);
  assert.equal(statSync(object).ino, stagedStat.ino);
  catalog = f.start();
  assert.notEqual(statSync(object).ino, stagedStat.ino);

  const get = await publicServer(t, () => catalog);
  const artifactPath = prefix + artifact;
  const original = await get(artifactPath);
  const etag = original.headers.get('etag');
  assert.equal(etag, `"${apkDigest}"`);
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), apk);
  const changed = Buffer.from(apk);
  changed[0] ^= 1;
  writeFileSync(staging, changed);
  assert.deepEqual(Buffer.from(await (await get(artifactPath)).arrayBuffer()), apk);
  writeFileSync(object, changed);
  for (const options of [{}, { method: 'HEAD' }, { headers: { Range: 'bytes=0-0', 'If-Range': etag } }]) {
    const unavailable = await get(artifactPath, options);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get('etag'), null);
    if (options.method === 'HEAD') assert.equal((await unavailable.arrayBuffer()).byteLength, 0);
    else assert.deepEqual(await unavailable.json(), { error: 'updates-unavailable' });
  }
  assert.deepEqual(Buffer.from(await (await get(manifestPath)).arrayBuffer()), signed);
  const manifest = Buffer.from(signed);
  manifest[0] ^= 1;
  writeFileSync(join(f.feedRoot, 'objects', digest(signed)), manifest);
  const unavailable = await get(manifestPath);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('etag'), null);
  assert.deepEqual(await unavailable.json(), { error: 'updates-unavailable' });
});

test('direct distribution limits by transport peer, ignores proxy headers, and bounds audit frequency', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const get = await publicServer(t, () => catalog);
  for (let index = 0; index < 33; index++) {
    const ip = `192.0.2.${index + 1}`;
    const response = await get(manifestPath, { headers: { 'X-Forwarded-For': ip, 'X-Cetus-Apk-Rate-Client': ip } });
    if (index < 30) {
      assert.equal(response.status, 404);
      await response.arrayBuffer();
    } else {
      assert.equal(response.status, 429);
      assert.equal(response.headers.get('retry-after'), '60');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), { error: 'rate-limited' });
    }
  }
  const [entry, duplicate] = audit(f.store(), 'release/public-rate-limited', 'app');
  assert.equal(duplicate, undefined);
  assert.equal(entry.actor, 'system:release');
  assert.deepEqual(JSON.parse(entry.detail), { listener: 'distribution', scope: 'client', peer: '127.0.0.1' });
});

test('loopback APK proxy keeps separate client budgets and an independent aggregate cap', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const proxy = await publicServer(t, () => catalog, 'platform');
  const direct = await publicServer(t, () => catalog, 'distribution');
  const use = ip => proxy(manifestPath, { method: 'HEAD', headers: { 'X-Cetus-Apk-Rate-Client': ip } });
  for (let client = 1; client <= 20; client++) {
    const ip = `2001:db8::${client}`;
    for (let request = 0; request < 30; request++) assert.equal((await use(ip)).status, 404);
    if (client === 1) assert.equal((await use('2001:0db8:0:0:0:0:0:1')).status, 429);
  }
  assert.equal((await use('192.0.2.1')).status, 429);
  assert.equal((await use('192.0.2.2')).status, 429);
  assert.equal((await direct(manifestPath, { method: 'HEAD' })).status, 404);
  const audits = audit(f.store(), 'release/public-rate-limited', 'app');
  assert.deepEqual(audits.map(entry => JSON.parse(entry.detail)), [
    { listener: 'platform', scope: 'client', peer: '127.0.0.1' },
    { listener: 'platform', scope: 'aggregate', peer: '127.0.0.1' },
  ]);
});

test('loopback APK proxy falls back to the transport peer for absent or invalid client metadata', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const get = await publicServer(t, () => catalog, 'platform');
  const invalid = [undefined, '192.0.2.1, 192.0.2.2', '192.0.2.1:443', 'fe80::1%en0'];
  const request = (value, index) => get(manifestPath, { method: 'HEAD', headers: {
    ...(value === undefined ? {} : { 'X-Cetus-Apk-Rate-Client': value }),
    'X-Forwarded-For': `198.51.100.${index + 1}`,
  } });
  for (let index = 0; index < 30; index++) assert.equal((await request(invalid[index % invalid.length], index)).status, 404);
  assert.equal((await request(['192.0.2.1', '192.0.2.2'], 30)).status, 429);
  assert.equal((await request('192.0.2.1', 31)).status, 404);
});

test('draft registration controls references, target identity, product independence and CAS', async t => {
  const f = fixture(t);
  const catalog = f.start();
  assert.throws(() => catalog.createDraft(bridgeInput('1.2.3', [{ ...registerBridge(), reference: 'https://outside.invalid/pkg' }]), actor, authorize), codeIs('release/invalid-artifact'));
  assert.throws(() => catalog.createDraft(bridgeInput('1.2.3', [registerBridge(), registerBridge()]), actor, authorize), codeIs('release/target-exists'));
  const draft = catalog.createDraft(bridgeInput('1.2.3', []), actor, authorize);
  assert.throws(() => catalog.createDraft(bridgeInput(), actor, authorize), codeIs('release/version-exists'));
  await assert.rejects(catalog.validate(draft.releaseId, actor, authorize), codeIs('release/artifacts-required'));
  const first = catalog.registerArtifact(draft.releaseId, registerBridge('linux-x64'), actor, authorize);
  assert.equal(catalog.registerArtifact(draft.releaseId, registerBridge('linux-x64'), actor, authorize).revision, first.revision);
  assert.throws(() => catalog.registerArtifact(draft.releaseId, { ...registerBridge('linux-x64'), sha256: digest('wrong') }, actor, authorize), codeIs('release/target-exists'));
  const second = catalog.registerArtifact(draft.releaseId, registerBridge('win32-x64'), actor, authorize);
  const bridge = await catalog.validate(second.releaseId, actor, authorize);
  const app = catalog.createDraft(appInput(), actor, authorize);
  assert.equal(app.version, bridge.version);
  const gatewayInput = { ...bridgeInput(), product: 'gateway', compatibility: { protocol: 'mobile/v3' }, artifacts: [
    { target: 'linux-arm64', kind: 'image', reference: `ghcr.io/nomit8088/dsh-gateway@sha256:${digest('arm')}` },
    { target: 'linux-amd64', kind: 'image', reference: `ghcr.io/nomit8088/dsh-gateway@sha256:${digest('amd')}` },
  ] };
  assert.throws(() => catalog.createDraft({ ...gatewayInput, artifacts: [{ ...gatewayInput.artifacts[0], reference: 'ghcr.io/nomit8088/dsh-gateway:latest' }] }, actor, authorize), codeIs('release/invalid-artifact'));
  const gateway = await catalog.validate(catalog.createDraft(gatewayInput, actor, authorize).releaseId, actor, authorize);
  assert.throws(() => catalog.operate(makeOperation(second), actor, authorize), codeIs('release/revision-conflict'));
  assert.throws(() => catalog.operate(makeOperation(bridge, 'publish', 3), actor, authorize), codeIs('release/revision-conflict'));
  catalog.operate(makeOperation(bridge, 'publish', 0, 'publish_bridge'), actor, authorize);
  catalog.operate(makeOperation(gateway, 'publish', 0, 'publish_gateway'), actor, authorize);
  assert.deepEqual(catalog.list().feeds.map(feed => [feed.product, feed.revision]), [['app', 0], ['bridge', 1], ['gateway', 1]]);
  assert.throws(() => catalog.registerArtifact(bridge.releaseId, registerBridge('darwin-arm64'), actor, authorize), codeIs('release/draft-immutable'));
});

test('App validation refuses signature, version, digest and size mismatches after upload', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const app = catalog.createDraft(appInput(), actor, authorize);
  const bad = JSON.parse(makeManifest(f, app, 'fixture.apk', apk));
  bad.notes += ' tampered';
  await catalog.upload(app.releaseId, 'manifest', request(Buffer.from(JSON.stringify(bad))), actor, authorize);
  await catalog.upload(app.releaseId, 'apk', request(apk), actor, authorize);
  await assert.rejects(catalog.validate(app.releaseId, actor, authorize), codeIs('release/manifest-signature'));
  for (const [index, overrides, error] of [
    [1, { versionCode: 333 }, 'release/manifest-version-mismatch'],
    [2, { sha256: digest('other') }, 'release/manifest-artifact-mismatch'],
    [3, { sizeBytes: apk.length + 1 }, 'release/manifest-artifact-mismatch'],
    [4, {}, 'release/apk-version-mismatch'],
  ]) {
    const { release } = await stagedApp(f, catalog, appInput(12 + index, `1.2.${index + 3}`), `fixture-${index}.apk`, apk, overrides);
    await assert.rejects(catalog.validate(release.releaseId, actor, authorize), codeIs(error));
    assert.equal(catalog.getRelease(release.releaseId).validatedAt, null);
  }
});

test('upload and validation recheck authority after async work before adding durable references', async t => {
  const f = fixture(t);
  const catalog = f.start();
  const release = catalog.createDraft(appInput(), actor, authorize);
  const denied = () => { throw new Error('fixture authorization revoked'); };
  let calls = 0;
  const revoke = () => { if (calls++ > 0) denied(); };
  await assert.rejects(catalog.upload(release.releaseId, 'apk', request(apk), actor, revoke), /fixture authorization revoked/);
  assert.deepEqual(catalog.getRelease(release.releaseId).artifacts, []);
  await catalog.upload(release.releaseId, 'apk', request(apk), actor, authorize);
  const signed = makeManifest(f, release, 'fixture.apk', apk);
  await catalog.upload(release.releaseId, 'manifest', request(signed), actor, authorize);
  calls = 0;
  await assert.rejects(catalog.validate(release.releaseId, actor, revoke), /fixture authorization revoked/);
  assert.equal(catalog.getRelease(release.releaseId).validatedAt, null);
});

test('every durable cut resumes under the same operation ID and audits once', async t => {
  for (const point of ['after-prepared', 'after-candidate', 'after-materialized', 'before-switch', 'after-switch', 'after-activated', 'before-reconcile', 'after-reconciled']) {
    await t.test(point, async sub => {
      const f = fixture(sub);
      let catalog = f.start(where => { if (where === point) throw new Error('fixture interruption'); });
      const release = await catalog.validate(catalog.createDraft(bridgeInput(), actor, authorize).releaseId, actor, authorize);
      const op = makeOperation(release);
      assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
      const interrupted = catalog.getOperation(op.operationId);
      assert.equal(catalog.getRelease(release.releaseId).status, point === 'after-reconciled' ? 'published' : 'draft');
      if (interrupted.phase !== 'reconciled') {
        assert.throws(() => catalog.operate({ ...op, operationId: 'new_id' }, actor, authorize), codeIs('release/operation-pending'));
      }
      catalog = f.start();
      assert.equal(catalog.operate(op, actor, authorize).phase, 'reconciled');
      assert.equal(catalog.getRelease(release.releaseId).status, 'published');
      assert.equal(catalog.list().feeds[1].digest, digest(readFileSync(join(f.feedRoot, 'live-bridge'))));
      assert.equal(audit(f.store(), 'release/published', release.releaseId).length, 1);
    });
  }
});

test('restart prunes abandoned staging, preserves all release references and repairs the pending candidate', async t => {
  const f = fixture(t);
  let stop = false;
  let catalog = f.start(point => { if (stop && point === 'after-candidate') throw new Error('fixture interruption'); });
  const first = await stagedApp(f, catalog);
  const one = await catalog.validate(first.release.releaseId, actor, authorize);
  catalog.operate(makeOperation(one, 'publish', 0, 'first_publish'), actor, authorize);
  const nextApk = fakeApk('newer fixture', { manifest: binaryManifest('manifest', 13) });
  const next = await stagedApp(f, catalog, appInput(13, '1.2.4'), 'fixture-13.apk', nextApk);
  const two = await catalog.validate(next.release.releaseId, actor, authorize);
  const operation = makeOperation(two, 'publish', 1, 'repair_publish');
  const draft = catalog.createDraft(appInput(14, '1.2.5'), actor, authorize);
  const draftApk = fakeApk('later draft', { manifest: binaryManifest('manifest', 14) });
  await catalog.upload(draft.releaseId, 'apk', request(draftApk), actor, authorize);
  const staging = join(f.feedRoot, 'staging');
  const abandonedPartial = join(staging, '.incoming-00000000-0000-0000-0000-000000000000');
  const abandonedBlob = join(staging, digest('unreferenced test upload'));
  writeFileSync(abandonedPartial, 'partial test upload');
  writeFileSync(abandonedBlob, 'unreferenced test upload');
  stop = true;
  assert.throws(() => catalog.operate(operation, actor, authorize), codeIs('release/unknown'));
  const pending = catalog.getOperation(operation.operationId);
  assert.equal(pending.phase, 'prepared');
  const file = join(f.feedRoot, 'candidates', pending.targetFeedDigest);
  const candidate = readFileSync(file);
  assert.equal(digest(candidate), pending.targetFeedDigest);
  writeFileSync(file, Buffer.alloc(candidate.length, 0x20));
  const get = await publicServer(t, () => catalog);
  assert.deepEqual(Buffer.from(await (await get(manifestPath)).arrayBuffer()), first.signed);
  assert.equal((await get(prefix + next.artifact)).status, 404);

  catalog = f.start();
  assert.equal(existsSync(abandonedPartial), false);
  assert.equal(existsSync(abandonedBlob), false);
  for (const bytes of [apk, first.signed, nextApk, next.signed, draftApk]) {
    assert.deepEqual(readFileSync(join(staging, digest(bytes))), bytes);
  }
  assert.equal(catalog.operate(operation, actor, authorize).phase, 'reconciled');
  assert.deepEqual(readFileSync(file), candidate);
  assert.deepEqual(readFileSync(join(f.feedRoot, 'live-app')), candidate);
  assert.deepEqual(Buffer.from(await (await get(manifestPath)).arrayBuffer()), next.signed);
  assert.deepEqual(Buffer.from(await (await get(prefix + next.artifact)).arrayBuffer()), nextApk);
  assert.equal((await get(prefix + first.artifact)).status, 404);
  assert.equal(audit(f.store(), 'release/published', two.releaseId).length, 1);
});

test('an unrepairable candidate reaches a terminal failure and other feeds can still recover', async t => {
  const f = fixture(t);
  let catalog = f.start(point => { if (point === 'after-candidate') throw new Error('fixture interruption'); });
  const staged = await stagedApp(f, catalog);
  const app = await catalog.validate(staged.release.releaseId, actor, authorize);
  const appOp = makeOperation(app, 'publish', 0, 'blocked_app');
  assert.throws(() => catalog.operate(appOp, actor, authorize), codeIs('release/unknown'));
  const candidate = join(f.feedRoot, 'candidates', catalog.getOperation(appOp.operationId).targetFeedDigest);
  unlinkSync(candidate);
  mkdirSync(candidate);
  const bridge = await catalog.validate(catalog.createDraft(bridgeInput(), actor, authorize).releaseId, actor, authorize);
  const bridgeOp = makeOperation(bridge, 'publish', 0, 'pending_bridge');
  assert.throws(() => catalog.operate(bridgeOp, actor, authorize), codeIs('release/unknown'));

  catalog = f.start();
  const failed = catalog.getOperation(appOp.operationId);
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.error, 'release/candidate-mismatch');
  assert.equal(catalog.list().feeds[0].frozen, false);
  assert.equal(catalog.getOperation(bridgeOp.operationId).phase, 'reconciled');
  const get = await publicServer(t, () => catalog);
  assert.equal((await get(manifestPath)).status, 404);
  catalog = f.start();
  assert.equal(catalog.getOperation(appOp.operationId).phase, 'failed');
  const [entry, duplicate] = audit(f.store(), 'release/operation-failed', app.releaseId);
  assert.equal(duplicate, undefined);
  assert.equal(entry.actor, actor);
  assert.deepEqual(JSON.parse(entry.detail), { operationId: appOp.operationId, error: failed.error });
});

test('an expired App manifest prevents a pending switch but preserves an already switched operation', async t => {
  for (const point of ['after-candidate', 'after-switch']) {
    await t.test(point, async sub => {
      const f = fixture(sub);
      let now = Date.now();
      const clock = { wall: () => now, monotonic: () => 0 };
      const catalog = f.start(where => { if (where === point) throw new Error('fixture interruption'); }, undefined, f.publicKey, clock);
      const staged = await stagedApp(f, catalog);
      const app = await catalog.validate(staged.release.releaseId, actor, authorize);
      const operation = makeOperation(app);
      assert.throws(() => catalog.operate(operation, actor, authorize), codeIs('release/unknown'));
      now = JSON.parse(staged.signed).expiresAt + 1;
      const recovered = f.start(undefined, undefined, f.publicKey, clock);
      const result = recovered.getOperation(operation.operationId);
      const get = await publicServer(sub, () => recovered);
      const manifest = await get(manifestPath);
      if (point === 'after-candidate') {
        assert.equal(result.phase, 'failed');
        assert.equal(result.error, 'release/manifest-expired');
        assert.equal(manifest.status, 404);
        const [entry] = audit(f.store(), 'release/operation-failed', app.releaseId);
        assert.equal(entry.actor, actor);
        assert.deepEqual(JSON.parse(entry.detail), { operationId: operation.operationId, error: result.error });
      } else {
        assert.equal(result.phase, 'reconciled');
        assert.equal(manifest.status, 200);
        assert.deepEqual(Buffer.from(await manifest.arrayBuffer()), staged.signed);
      }
    });
  }
});

test('the exact App target is public immediately after the live switch and can survive process exit', async t => {
  const f = fixture(t);
  let catalog = f.start();
  const { release: staged, signed, artifact } = await stagedApp(f, catalog);
  const release = await catalog.validate(staged.releaseId, actor, authorize);
  const operation = makeOperation(release);
  f.close();
  const interrupted = child(f, 'crash', CHILD_SETUP + `
    const catalog = new PlatformReleaseCatalog(store, input.feedRoot, input.publicKey, {
      apkSignature: input.fixtureSignature,
      fault(point) { if (point === 'after-switch') process.exit(77); },
    });
    catalog.recover();
    catalog.operate(input.operation, 'account_fixture', () => {});
  `, { ...f, operation, fixtureSignature });
  assert.equal(interrupted.status, 77, interrupted.log);
  catalog = f.start(where => { if (where === 'after-switch') throw new Error('withdrawal interrupted'); });
  assert.equal(catalog.getOperation(operation.operationId).phase, 'reconciled');
  const get = await publicServer(t, () => catalog);
  assert.deepEqual(Buffer.from(await (await get(manifestPath)).arrayBuffer()), signed);
  assert.deepEqual(Buffer.from(await (await get(prefix + artifact)).arrayBuffer()), apk);
  const withdrawal = makeOperation(catalog.getRelease(staged.releaseId), 'withdraw', 1, 'crash_withdrawal');
  assert.throws(() => catalog.operate(withdrawal, actor, authorize), codeIs('release/unknown'));
  assert.equal(catalog.getRelease(staged.releaseId).status, 'published');
  assert.equal((await get(manifestPath)).status, 404);
  assert.equal((await get(prefix + artifact)).status, 404);
  catalog = f.start();
  assert.equal(catalog.getOperation(withdrawal.operationId).phase, 'reconciled');
  assert.equal(catalog.getRelease(staged.releaseId).status, 'withdrawn');
  assert.equal(audit(f.store(), 'release/published', staged.releaseId).length, 1);
  assert.equal(audit(f.store(), 'release/withdrawn', staged.releaseId).length, 1);
});

test('SQLite final commit failure or missing ACK preserves target downloads and one audit record', async t => {
  for (const commitPoint of ['before-commit', 'after-commit', 'after-witness']) {
    await t.test(commitPoint, async sub => {
      const f = fixture(sub);
      let armed = false;
      let faultDelivered = false;
      const catalog = f.start(point => { if (point === 'before-reconcile' && !faultDelivered) armed = true; }, point => {
        if (armed && point === commitPoint) {
          armed = false;
          faultDelivered = true;
          throw new Error('fixture SQLite cut');
        }
      });
      const { release: staged, signed } = await stagedApp(f, catalog);
      const release = await catalog.validate(staged.releaseId, actor, authorize);
      const op = makeOperation(release);
      assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
      const get = await publicServer(sub, () => catalog);
      assert.deepEqual(Buffer.from(await (await get(manifestPath)).arrayBuffer()), signed);
      assert.equal(catalog.operate(op, actor, authorize).phase, 'reconciled');
      assert.equal(audit(f.store(), 'release/published', release.releaseId).length, 1);
    });
  }
});

test('a failed file switch can resume when live still equals previous', async t => {
  const f = fixture(t);
  const live = join(f.feedRoot, 'live-bridge');
  let catalog = f.start(point => { if (point === 'before-replace') mkdirSync(live); });
  const release = await catalog.validate(catalog.createDraft(bridgeInput(), actor, authorize).releaseId, actor, authorize);
  const op = makeOperation(release);
  assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
  rmSync(live, { recursive: true });
  catalog = f.start();
  assert.equal(catalog.getOperation(op.operationId).phase, 'reconciled');
  assert.equal(audit(f.store(), 'release/published', release.releaseId).length, 1);
});

test('divergent live bytes persist a freeze and other product feeds still function', async t => {
  const f = fixture(t);
  let catalog = f.start(point => { if (point === 'after-materialized') throw new Error('fixture interruption'); });
  const { release: staged } = await stagedApp(f, catalog);
  const release = await catalog.validate(staged.releaseId, actor, authorize);
  const op = makeOperation(release);
  assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
  const live = join(f.feedRoot, 'live-app');
  writeFileSync(live, 'external unexpected publication');
  catalog = f.start();
  assert.equal(catalog.getOperation(op.operationId).phase, 'unknown');
  assert.equal(catalog.getOperation(op.operationId).error, 'release/live-diverged');
  assert.equal(catalog.list().feeds[0].frozen, true);
  assert.equal(readFileSync(live, 'utf8'), 'external unexpected publication');
  assert.equal((await (await publicServer(t, () => catalog))(manifestPath)).status, 503);
  assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
  assert.throws(() => catalog.operate({ ...op, operationId: 'new_operation' }, actor, authorize), codeIs('release/feed-frozen'));
  const bridge = await catalog.validate(catalog.createDraft(bridgeInput(), actor, authorize).releaseId, actor, authorize);
  assert.equal(catalog.operate(makeOperation(bridge, 'publish', 0, 'bridge_independent'), actor, authorize).phase, 'reconciled');
  unlinkSync(live);
  catalog = f.start();
  assert.equal(catalog.list().feeds[0].frozen, true);
  assert.equal(audit(f.store(), 'release/feed-frozen', 'app').length, 1);
});

test('a canonical release root is locked across processes and reserved to one authority', t => {
  const f = fixture(t);
  f.start();
  const alternate = { ...f.settings, dbPath: join(f.root, 'other', 'platform.sqlite'), witnessPath: join(f.root, 'other-witness', 'witness.sqlite') };
  const result = child(f, 'busy', CHILD_SETUP + `
    try { new PlatformReleaseCatalog(store, input.feedRoot, input.publicKey); }
    catch (error) { console.log(error.code); process.exit(12); }
    process.exit(13);
  `, { settings: alternate, feedRoot: f.feedRoot, publicKey: f.publicKey });
  assert.equal(result.status, 12, result.log);
  assert.match(result.log, /release\/root-busy/);
  const otherRoot = join(f.root, 'other-root');
  assert.throws(() => new PlatformReleaseCatalog(f.store(), otherRoot, f.publicKey), codeIs('release/root-mismatch'));
  assert.equal(existsSync(otherRoot), false);
  f.close();
  const other = new PlatformStore(alternate);
  try { assert.throws(() => new PlatformReleaseCatalog(other, f.feedRoot, f.publicKey), codeIs('release/root-owned')); }
  finally { other.close(); }
});

function removeUpdateTrustPin(feedRoot, DatabaseSync) {
  const owner = new DatabaseSync(join(feedRoot, '.owner.sqlite'));
  try { owner.exec('DROP TABLE update_manifest_trust'); }
  finally { owner.close(); }
}

test('manifest signing trust survives restart for validated, live, and pending App releases', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  for (const legacy of [false, true]) {
    for (const state of ['validated', 'live', 'before-switch', 'after-switch']) {
      await t.test(`${legacy ? 'legacy' : 'pinned'} ${state}`, async sub => {
        const f = fixture(sub);
        const otherKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url');
        let catalog = f.start(point => { if (point === state) throw new Error('fixture interruption'); });
        const { release: staged, signed } = await stagedApp(f, catalog);
        const validated = await catalog.validate(staged.releaseId, actor, authorize);
        const op = makeOperation(validated);
        const live = join(f.feedRoot, 'live-app');
        if (state === 'live') catalog.operate(op, actor, authorize);
        else if (state !== 'validated') assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
        const selected = existsSync(live) ? readFileSync(live) : null;
        assert.equal(selected !== null, state === 'live' || state === 'after-switch');
        f.close();
        if (legacy) removeUpdateTrustPin(f.feedRoot, DatabaseSync);

        assert.throws(() => f.start(undefined, undefined, otherKey), codeIs('release/update-key-mismatch'));
        assert.throws(() => f.start(undefined, undefined, null), codeIs('release/update-key-unavailable'));
        assert.deepEqual(existsSync(live) ? readFileSync(live) : null, selected);

        catalog = f.start();
        assert.equal(catalog.getRelease(staged.releaseId).status, state === 'validated' ? 'draft' : 'published');
        assert.equal(catalog.operate(op, actor, authorize).phase, 'reconciled');
        assert.equal(audit(f.store(), 'release/published', staged.releaseId).length, 1);
        assert.deepEqual(Buffer.from(await (await (await publicServer(sub, () => catalog))(manifestPath)).arrayBuffer()), signed);
        f.close();
        const owner = new DatabaseSync(join(f.feedRoot, '.owner.sqlite'), { readOnly: true });
        try {
          assert.equal(owner.prepare('SELECT fingerprint FROM update_manifest_trust WHERE singleton=1').get().fingerprint,
            digest(Buffer.from(f.publicKey, 'base64url')));
        } finally { owner.close(); }
      });
    }
  }
});

test('legacy manifest trust verifies expired withdrawal history under its original key', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = fixture(t);
  let now = Date.now();
  const clock = { wall: () => now, monotonic: () => 0 };
  let catalog = f.start(undefined, undefined, f.publicKey, clock);
  const { release: staged, signed } = await stagedApp(f, catalog);
  const validated = await catalog.validate(staged.releaseId, actor, authorize);
  catalog.operate(makeOperation(validated), actor, authorize);
  const withdrawal = makeOperation(catalog.getRelease(staged.releaseId), 'withdraw', 1, 'legacy_withdrawn');
  catalog.operate(withdrawal, actor, authorize);
  f.close();
  removeUpdateTrustPin(f.feedRoot, DatabaseSync);
  unlinkSync(join(f.feedRoot, 'staging', digest(signed)));
  now = JSON.parse(signed).expiresAt + 1;

  const otherKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url');
  assert.throws(() => f.start(undefined, undefined, otherKey, clock), codeIs('release/update-key-mismatch'));
  catalog = f.start(undefined, undefined, f.publicKey, clock);
  assert.equal(catalog.getOperation(withdrawal.operationId).phase, 'reconciled');
  assert.equal(catalog.getRelease(staged.releaseId).status, 'withdrawn');
  assert.equal((await (await publicServer(t, () => catalog))(manifestPath)).status, 404);
});

test('an unreadable live marker blocks App reads and writes until the original operation can be reconciled', async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  for (const [recovery, faultCode] of [['retry', 'EBUSY'], ['restart', 'EBUSY'], ['settled', 'EBUSY'], ['open-race', 'ENOENT']]) {
    await t.test(recovery, async sub => {
      const f = fixture(sub);
      let catalog = f.start(point => {
        if (recovery !== 'settled' && point === 'after-switch') throw new Error('interrupted publication');
      });
      const { release: staged, signed, artifact } = await stagedApp(f, catalog);
      const validated = await catalog.validate(staged.releaseId, actor, authorize);
      const op = makeOperation(validated);
      if (recovery === 'settled') catalog.operate(op, actor, authorize);
      else assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
      const prior = catalog.getOperation(op.operationId);
      const live = join(f.feedRoot, 'live-app');
      const bytes = readFileSync(live);
      const { canonicalPath } = await import('../src/platform-store.ts');
      const marker = canonicalPath(live);
      const open = fs.openSync;
      let hits = 0;
      const fault = sub.mock.method(fs, 'openSync', (path, ...args) => {
        if (path === marker) {
          hits++;
          throw Object.assign(new Error('fixture live read interrupted'), { code: faultCode });
        }
        return open(path, ...args);
      });
      syncBuiltinESMExports();
      try {
        catalog = f.start();
        assert.ok(hits > 0, 'the restart read the live marker');
        assert.deepEqual(catalog.getOperation(op.operationId), prior);
        assert.equal(catalog.list().feeds[0].frozen, false);
        const get = await publicServer(sub, () => catalog);
        for (const [path, options] of [[manifestPath], [prefix + artifact, { method: 'HEAD' }]]) {
          const unavailable = await get(path, options);
          assert.equal(unavailable.status, 503);
          assert.equal(unavailable.headers.get('etag'), null);
        }
        if (recovery === 'settled') {
          const withdraw = makeOperation(catalog.getRelease(staged.releaseId), 'withdraw', 1, 'live_read_fault_withdraw');
          assert.throws(() => catalog.operate(withdraw, actor, authorize), codeIs('release/live-unreadable'));
          assert.throws(() => catalog.getOperation(withdraw.operationId), codeIs('release/operation-not-found'));
        } else {
          assert.throws(() => catalog.operate(op, actor, authorize), codeIs('release/unknown'));
          assert.throws(() => catalog.operate({ ...op, operationId: 'another_publish' }, actor, authorize), codeIs('release/operation-pending'));
        }
        assert.deepEqual(catalog.getOperation(op.operationId), prior);
        assert.equal(audit(f.store(), 'release/feed-frozen', 'app').length, 0);
      } finally { fault.mock.restore(); syncBuiltinESMExports(); }

      if (recovery === 'restart') catalog = f.start();
      assert.equal(catalog.operate(op, actor, authorize).phase, 'reconciled');
      assert.equal(catalog.list().feeds[0].frozen, false);
      assert.deepEqual(readFileSync(live), bytes);
      assert.equal(audit(f.store(), 'release/published', staged.releaseId).length, 1);
      const response = await (await publicServer(sub, () => catalog))(manifestPath);
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), signed);
    });
  }
});

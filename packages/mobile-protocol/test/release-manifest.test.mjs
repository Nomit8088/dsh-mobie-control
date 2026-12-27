import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import {
  b64urlEncode, generateEd25519Identity, isBotReleaseRepository, isReleaseReferenceAllowed, parseReleaseManifest,
  platformCanonicalJson, releaseManifestContext, signBytes, signReleaseManifest, verifyReleaseManifest,
} from '../src/index.ts';

const identity = await generateEd25519Identity();
const repo = 'ghcr.io/example/bot';
const sha256 = 'a'.repeat(64);
const dsh = '0.4.0-rc.1';
const trust = {
  publicKey: b64urlEncode(identity.publicKey), now: 1000, botRepositories: [repo], dsh,
  verify(raw, data, signature) {
    const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: b64urlEncode(raw) } });
    return verify(null, data, key, signature);
  },
};
const bot = {
  v: 'dshmobile/release-manifest/v1', product: 'bot-runtime', version: '1.2.3', target: 'linux-amd64',
  reference: `${repo}@sha256:${sha256}`, sha256, issuedAt: 1000, expiresAt: 2000,
  compatibility: { protocol: 'bot/v1', capabilities: ['tasks', 'sync'], minDatabaseVersion: 2 },
};
const bridge = { ...bot, product: 'bridge', reference: '@dsh-mobile/bridge@1.2.3', sizeBytes: 512,
  compatibility: { protocol: 'mobile/v3', dsh } };

test('release v1 canonical signing domain, round trip, independent key and half-open time window', async () => {
  for (const body of [bot, bridge]) {
    const signed = await signReleaseManifest(identity, body);
    const wire = JSON.parse(platformCanonicalJson(signed));
    assert.deepEqual(verifyReleaseManifest(wire, trust), signed);
    assert.equal(Buffer.from(releaseManifestContext(body)).toString(), `DSHMOBILE-RELEASE-MANIFEST-V1\n${platformCanonicalJson(body)}`);
    assert.equal(verifyReleaseManifest(body, trust), null);
    for (const changes of [{ publicKey: b64urlEncode((await generateEd25519Identity()).publicKey) }, { publicKey: '' },
      { now: 999 }, { now: 2000 }, { now: NaN }, { verify: async () => false }, { verify() { throw Error(); } }]) {
      assert.equal(verifyReleaseManifest(wire, { ...trust, ...changes }), null);
    }
    const wrongDomain = await signBytes(identity.privateKey, Buffer.from(`DSHMOBILE-APK-UPDATE-V1\n${platformCanonicalJson(body)}`));
    for (const sig of [{ ...wire.sig, alg: 'none' }, { ...wire.sig, sig: b64urlEncode(wrongDomain) },
      { ...wire.sig, sig: wire.sig.sig + '=' }, { ...wire.sig, extra: true }]) {
      assert.equal(verifyReleaseManifest({ ...wire, sig }, trust), null);
    }
  }
});

test('Bridge rejects non-RC1 manifests even with a matching caller policy and a genuine signature', async () => {
  for (const unsupported of ['0.3.0-rc.4', '0.4.0-rc.2', '0.4.0', '^0.4.0-rc.1', '0.4.0-rc.1+build']) {
    const body = { ...bridge, compatibility: { ...bridge.compatibility, dsh: unsupported } };
    const sig = b64urlEncode(await signBytes(identity.privateKey, releaseManifestContext(body)));
    const signed = { ...body, sig: { alg: 'Ed25519', sig } };
    assert.equal(verifyReleaseManifest(signed, { ...trust, dsh: unsupported }), null, unsupported);
    assert.equal(parseReleaseManifest(signed), null, unsupported);
    await assert.rejects(signReleaseManifest(identity, body), /Invalid release manifest/);
  }
});

test('Bridge omitted and empty capabilities both verify but have distinct signed bytes', async () => {
  const omitted = await signReleaseManifest(identity, bridge);
  const empty = await signReleaseManifest(identity, { ...bridge, compatibility: { ...bridge.compatibility, capabilities: [] } });
  for (const [signed, other] of [[omitted, empty], [empty, omitted]]) {
    assert.deepEqual(verifyReleaseManifest(signed, trust), signed);
    assert.equal(verifyReleaseManifest({ ...signed, compatibility: other.compatibility }, trust), null);
  }
});

test('every field, optional fields, ordering and product are signed', async () => {
  const signed = await signReleaseManifest(identity, bot);
  const digest = 'b'.repeat(64);
  for (const change of [{ v: 'dshmobile/update-apk/v1' }, { product: 'bridge' }, bridge, { target: 'linux' },
    { version: '1.2.4' }, { reference: `ghcr.io/other/bot@sha256:${sha256}` }, { sizeBytes: 1 }, { sha256: digest },
    { reference: `${repo}@sha256:${digest}`, sha256: digest }, { issuedAt: 999 }, { expiresAt: 2001 }, { extra: 1 },
    ...[{ protocol: 'bot/v2' }, { capabilities: ['sync', 'tasks'] }, { minDatabaseVersion: 1 }]
      .map(update => ({ compatibility: { ...bot.compatibility, ...update } }))]) {
    assert.equal(verifyReleaseManifest({ ...signed, ...change }, { ...trust, botRepositories: [repo, 'ghcr.io/other/bot'] }), null);
  }
  const pkg = await signReleaseManifest(identity, bridge);
  assert.equal(verifyReleaseManifest({ ...pkg, sizeBytes: 513 }, trust), null);
  assert.equal(verifyReleaseManifest(pkg, { ...trust, dsh: '0.3.0' }), null);
  assert.equal(verifyReleaseManifest(pkg, { ...trust, dsh: undefined }), null);
  assert.equal(verifyReleaseManifest({ ...pkg, compatibility: { ...bridge.compatibility, dsh: '0.3.0' } }, { ...trust, dsh: '0.3.0' }), null);
});

test('reject invalid shape before signing, including untrusted data descriptors', async () => {
  for (const change of [{ expiresAt: 1000 }, { expiresAt: Number.MAX_SAFE_INTEGER }, { issuedAt: 0 }, { issuedAt: -1 },
    { issuedAt: 0.5 }, { target: '..' }, { product: 'app' }, { sizeBytes: 0 }, { version: '01.2.3' },
    ...[{ minDatabaseVersion: 0 }, { capabilities: null }, { capabilities: ['a', 'a'] }, { protocol: '' }, { dsh }]
      .map(update => ({ compatibility: { ...bot.compatibility, ...update } }))]) {
    await assert.rejects(signReleaseManifest(identity, { ...bot, ...change }));
  }
  for (const key of Object.keys(bot.compatibility)) {
    const body = structuredClone(bot);
    delete body.compatibility[key];
    await assert.rejects(signReleaseManifest(identity, body));
  }
  let reads = 0;
  assert.equal(parseReleaseManifest({ ...await signReleaseManifest(identity, bot), get target() { reads++; return bot.target; } }), null);
  assert.equal(reads, 0);
});

test('only exact trusted repository names and matching immutable digest are allowed', async () => {
  const signed = await signReleaseManifest(identity, bot);
  for (const botRepositories of [[], undefined, ['ghcr.io'], ['ghcr.io/example'], [repo + '-suffix'], ['ghcr.io/example/bo']]) {
    assert.equal(verifyReleaseManifest(signed, { ...trust, botRepositories }), null);
  }
  for (const bad of ['ghcr.io.evil/example/bot', repo + '/other', repo + ':latest', repo + '@evil', repo + '/../x']) {
    assert.equal(isReleaseReferenceAllowed('bot-runtime', bot.version, `${bad}@sha256:${sha256}`, sha256, [repo]), false);
  }
  for (const ref of [`${repo}:latest`, `${repo}:v1@sha256:${sha256}`, `${repo}@sha256:${'b'.repeat(64)}`]) {
    await assert.rejects(signReleaseManifest(identity, { ...bot, reference: ref }));
  }
  assert.ok(isBotReleaseRepository('registry.example:5000/group/my-image'));
  for (const bad of ['https://ghcr.io/bot', 'ghcr.io:65536/bot', 'ghcr.io//bot', 'ghcr.io/bot/', 'user@ghcr.io/bot', 'org/bot']) {
    assert.equal(isBotReleaseRepository(bad), false);
  }
});

test('bridge pins package or exact GitHub release, tarball, size and DSH', async () => {
  const url = 'https://github.com/Nomit8088/dsh-mobie-control/releases/download/bridge%2Fv1.2.3/bridge.tgz';
  assert.ok(verifyReleaseManifest(await signReleaseManifest(identity, { ...bridge, reference: url }), trust));
  for (const reference of ['@dsh-mobile/bridge@latest', '@dsh-mobile/bridge@1.2.2', url.replace('1.2.3', '1.2.4'),
    url.replace('github.com', 'github.com.evil'), url.replace('bridge.tgz', '../bridge.tgz'), url + '?q', url + '.exe']) {
    await assert.rejects(signReleaseManifest(identity, { ...bridge, reference }));
  }
  const { sizeBytes, ...missing } = bridge;
  await assert.rejects(signReleaseManifest(identity, missing));
  await assert.rejects(signReleaseManifest(identity, { ...bridge, compatibility: { protocol: 'mobile/v3' } }));
});

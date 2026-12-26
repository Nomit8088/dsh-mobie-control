import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bootstrapTrust, trustEffectiveKeyset, verifyBotUpgradeIntent } from '@dsh-mobile/protocol';
import { PlatformSigning, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';

const id = prefix => prefix + randomBytes(16).toString('base64url');
const now = 1_800_000_000_000;
const image = hex => `ghcr.io/test/bot@sha256:${hex.repeat(64)}`;

test('Bot leaf signs only valid fresh upgrade intents and binds the observed build and both OCI references', t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-upgrade-signing-'));
  const store = new PlatformStore({ initialize: true, origin: 'https://platform.fixture.example.com',
    dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'witness.sqlite'),
    clock: { wall: () => now, monotonic: () => 0 } });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
  const signing = new PlatformSigning(store, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const issuer = store.issuer, verify = verifyEd25519;
  const trusted = bootstrapTrust(signing.initialize(), { issuer, verify });
  assert.equal(trusted.ok, true);
  const keyset = trustEffectiveKeyset(trusted.value);
  const expected = { executorId: id('uag_'), targetId: `bn_${'a'.repeat(32)}`, expectedAuthEpoch: 3,
    currentVersion: '0.1.9', currentReference: image('1'), buildReference: `sha256:${'a'.repeat(64)}` };
  const payload = { ...expected, operationId: id('uop_'), targetProduct: 'bot-runtime', releaseId: 'release_bot_2',
    targetVersion: '0.1.10', targetSha256: '2'.repeat(64), targetReference: image('2'), issuedAt: now, expiresAt: now + 900_000 };
  const signed = signing.signBotUpgradeIntent(payload);
  const time = { trusted: true, now, lastTrustedNow: now };
  const context = { ...expected, issuer, verify, keyset, time };
  assert.equal(keyset.keys.find(k => k.kid === signed.kid).domain, 'bot');
  assert.deepEqual(verifyBotUpgradeIntent(signed, context), payload);
  for (const change of [{ issuedAt: now - 1, expiresAt: now + 1 }, { issuedAt: now + 1 }, { expiresAt: now + 900_001 },
    { targetVersion: '0.1.8' }, { targetReference: image('1'), targetSha256: '1'.repeat(64) }, { targetProduct: 'bridge' }]) {
    assert.throws(() => signing.signBotUpgradeIntent({ ...payload, ...change }));
  }
  for (const change of [{ currentVersion: '0.1.8' }, { currentReference: image('3') }, { buildReference: `sha256:${'4'.repeat(64)}` },
    { targetId: `bn_${'b'.repeat(32)}` }, { executorId: id('uag_') }, { expectedAuthEpoch: 4 }]) {
    assert.equal(verifyBotUpgradeIntent(signed, { ...context, ...change }), null);
    assert.equal(verifyBotUpgradeIntent({ ...signed, payload: { ...payload, ...change } }, { ...context, ...change }), null);
  }
  for (const change of [{ releaseId: 'release_bot_3' }, { operationId: id('uop_') }, { targetVersion: '0.1.11' },
    { targetReference: image('3'), targetSha256: '3'.repeat(64) }, { expiresAt: now + 10 }]) {
    assert.equal(verifyBotUpgradeIntent({ ...signed, payload: { ...payload, ...change } }, context), null);
  }
  for (const change of [{ issuer: 'other' }, { time: { ...time, trusted: false } }, { time: { ...time, now: payload.expiresAt } },
    { time: { ...time, now: now - 1, lastTrustedNow: now - 1 } }, { keyset: { ...keyset, revokedKeys: [signed.kid] } },
    { keyset: { ...keyset, keys: keyset.keys.map(k => ({ ...k, purposes: ['bot-policy'] })) } },
    { verify: async () => true }, { verify() { throw Error(); } }]) {
    assert.equal(verifyBotUpgradeIntent(signed, { ...context, ...change }), null);
  }
});

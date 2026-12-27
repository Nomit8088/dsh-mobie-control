import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  PLATFORM_KEYSET_FRESHNESS_MS, applyTrustBundle, bootstrapTrust, platformCanonicalJson,
  trustEffectiveKeyset, trustSigningBytes, verifyPlatformSigned,
} from '@dsh-mobile/protocol';
import { PlatformSigning, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { SigningUnavailableError } from '../src/trust-authority.ts';
import { platformId } from '../src/platform-common.ts';
import { removeBotDshSchema } from './push-schema-fixture.mjs';

const origin = 'https://platform.fixture.example.com';
const epoch = 1_800_000_000_000;
const H = 3_600_000, D = 24 * H;
const pem = key => key.privateKey.export({ type: 'pkcs8', format: 'pem' });

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-trust-authority-'));
  let store;
  t.after(() => {
    try { if (store?.db.isOpen) store.close(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  let wall = epoch, mono = 0;
  const clock = { wall: () => wall, monotonic: () => mono };
  const options = { dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'witness.sqlite'), origin, clock };
  store = new PlatformStore({ ...options, initialize: true });
  const rootKey = generateKeyPairSync('ed25519');
  const signing = new PlatformSigning(store, pem(rootKey));
  return {
    get store() { return store; }, signing, rootKey,
    reopen() { store.close(); store = new PlatformStore(options); return store; },
    at(ms) { wall = epoch + ms; mono = ms; },
    get now() { return wall; },
  };
}
const timeRequest = issuer => ({ schemaVersion: 1, challengeId: `ch_${randomBytes(16).toString('base64url')}`,
  nonce: randomBytes(32).toString('base64url'), origin, audience: { kind: 'platform', platformId: issuer } });
const verifyTime = (signed, keyset, now) => verifyPlatformSigned(signed, { purpose: 'platform-time', issuer: keyset.issuer,
  audience: signed.audience, keyset, time: { trusted: true, now, lastTrustedNow: now }, verify: verifyEd25519 });

test('the planner rotates leaf keys with no operator action; a consumer refreshing every 6h verifies every object', t => {
  const f = setup(t);
  let consumer = bootstrapTrust(f.signing.initialize(), { issuer: f.store.issuer, verify: verifyEd25519 }).value;
  const kids = new Set(), levels = new Set();
  for (let ms = 0; ms <= 60 * D; ms += H) {
    f.at(ms);
    const run = f.signing.trust.run();
    levels.add(run.status.level);
    if (ms % (6 * H) === 0) {
      const applied = applyTrustBundle(consumer, f.signing.bundle(), { verify: verifyEd25519 });
      assert.equal(applied.ok, true);
      consumer = applied.value;
    }
    const signed = f.signing.time(timeRequest(f.store.issuer));
    kids.add(signed.kid);
    const result = verifyTime(signed, trustEffectiveKeyset(consumer), f.now);
    assert.equal(result.ok, true, `t=${ms / H}h ${result.error}`);
  }
  assert.ok(kids.size >= 5, `rotated ${kids.size} dsh keys`);
  assert.deepEqual([...levels], ['green']);
  // Retired keys leave the document; the document stays bounded.
  assert.ok(f.signing.bundle().keyset.payload.keys.length <= 6);
  const versions = f.store.db.prepare('SELECT count(*) AS n FROM trust_keysets').get().n;
  assert.ok(versions <= PLATFORM_KEYSET_FRESHNESS_MS / H + 2, `kept ${versions} documents`);
});

test('schema 17 upgrades without changing the legacy DSH key descriptor or existing signed objects', t => {
  const f = setup(t);
  const current = f.signing.initialize();
  const oldKey = current.keyset.payload.keys.find(key => key.domain === 'dsh');
  const legacyKey = { ...oldKey, purposes: oldKey.purposes.filter(purpose => purpose !== 'bot-dsh-lease') };
  const { signature: ignored, ...unsigned } = current.keyset;
  unsigned.payload = { ...unsigned.payload, keys: unsigned.payload.keys.map(key => key.kid === legacyKey.kid ? legacyKey : key) };
  const legacyEnvelope = { ...unsigned, signature: sign(null, trustSigningBytes(unsigned), f.rootKey.privateKey).toString('base64url') };
  f.store.transaction(() => {
    f.store.db.prepare('UPDATE trust_keys SET purposes=? WHERE kid=?').run(JSON.stringify(legacyKey.purposes), legacyKey.kid);
    f.store.db.prepare('UPDATE trust_keysets SET envelope=? WHERE version=1').run(platformCanonicalJson(legacyEnvelope));
  });
  const oldConsumer = bootstrapTrust(f.signing.bundle(), { issuer: f.store.issuer, verify: verifyEd25519 });
  assert.equal(oldConsumer.ok, true);
  const oldSigned = f.signing.issue({ schemaVersion: 1, purpose: 'platform-time', payload: {
    schemaVersion: 1, request: timeRequest(f.store.issuer), serverTime: f.now, issuedAt: f.now, expiresAt: f.now + 30_000,
  } }, { kind: 'platform', platformId: f.store.issuer }, 'pre-upgrade');
  assert.equal(oldSigned.kid, legacyKey.kid);
  const cached = f.store.db.prepare("SELECT envelope FROM platform_signed_delivery WHERE object_id='pre-upgrade'").get().envelope;
  const account = platformId('acc_');
  f.store.transaction(now => f.store.db.prepare(`INSERT INTO platform_users(account_id, username, display_name, role, status, account_epoch, password_hash, created_at, updated_at)
    VALUES (?, 'legacy', 'Legacy', 'admin', 'active', 4, 'fixture', ?, ?)`).run(account, now, now));
  removeBotDshSchema(f.store.db);
  f.store.db.exec('PRAGMA user_version=17');
  f.at(100);
  const migrated = f.reopen();
  assert.equal(migrated.issuer, oldConsumer.value.keyset.issuer);
  assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 24);
  assert.equal(migrated.db.prepare('SELECT account_epoch FROM platform_users WHERE account_id=?').get(account).account_epoch, 4);
  assert.equal(migrated.db.prepare('SELECT count(*) AS total FROM platform_bot_host_grants').get().total, 0);
  const grantColumns = migrated.db.prepare('PRAGMA table_info(platform_bot_host_grants)').all();
  assert.deepEqual(grantColumns.filter(column => column.pk > 0).map(column => [column.name, column.pk]), [
    ['account_id', 1], ['node_id', 2], ['host_id', 3],
  ]);
  assert.deepEqual(grantColumns.filter(column => ['actor_id', 'updated_at'].includes(column.name))
    .map(column => [column.name, column.type, column.notnull]), [['actor_id', 'TEXT', 1], ['updated_at', 'INTEGER', 1]]);
  assert.equal(migrated.db.prepare('SELECT count(*) AS total FROM platform_bot_dsh_endpoints').get().total, 0);
  assert.equal(migrated.db.prepare("SELECT envelope FROM platform_signed_delivery WHERE object_id='pre-upgrade'").get().envelope, cached);
  const signer = new PlatformSigning(migrated, pem(f.rootKey));
  const hostId = `h_${'1'.repeat(32)}`;
  const payload = { schemaVersion: 1, leaseId: platformId('lease_'), accountId: account, nodeId: `bn_${'2'.repeat(32)}`,
    nodeKeyFingerprint: '3'.repeat(64), hostId, hostPublicKey: randomBytes(32).toString('base64url'),
    authEpoch: { account: 4, host: 1, membership: 1, node: 1 }, botHostGrantEpoch: 1, issuedAt: f.now, expiresAt: f.now + 25_000 };
  const audience = { kind: 'host', hostId };
  const issueLease = () => signer.issue({ schemaVersion: 1, purpose: 'bot-dsh-lease', payload }, audience);
  assert.throws(issueLease, error => error instanceof SigningUnavailableError && error.reason === 'no-active-key');
  const upgraded = signer.initialize();
  assert.equal(upgraded.keyset.payload.version, current.keyset.payload.version + 1);
  assert.deepEqual(upgraded.keyset.payload.keys.find(key => key.kid === legacyKey.kid), legacyKey);
  assert.deepEqual(upgraded.keyset.payload.revokedKeys, []);
  const nextConsumer = applyTrustBundle(oldConsumer.value, upgraded, { verify: verifyEd25519 });
  assert.equal(nextConsumer.ok, true);
  const keyset = trustEffectiveKeyset(nextConsumer.value);
  assert.equal(verifyTime(oldSigned, keyset, f.now).ok, true);
  const issued = issueLease();
  assert.notEqual(issued.kid, legacyKey.kid);
  assert.equal(verifyPlatformSigned(issued, { purpose: 'bot-dsh-lease', issuer: keyset.issuer, audience, keyset,
    time: { trusted: true, now: f.now, lastTrustedNow: f.now }, verify: verifyEd25519 }).ok, true);
  assert.equal(signer.initialize().keyset.payload.version, upgraded.keyset.payload.version);
});

test('a planner outage turns yellow two days and red one day before impact; recovery is automatic; signing failure has an explicit reason', t => {
  const f = setup(t);
  f.signing.initialize();
  // No planner runs: the document still verifies but approaches its 72h freshness end.
  f.at(25 * H);
  assert.equal(f.signing.trust.status().level, 'yellow');
  f.at(50 * H);
  const status = f.signing.trust.status();
  assert.equal(status.level, 'red');
  assert.equal(status.impactReason, 'keyset-freshness');
  // Recovery is automatic on the next run.
  assert.equal(f.signing.trust.run().status.level, 'green');
  // No usable leaf: explicit 503 reason, never generic authority/unavailable.
  f.store.transaction(() => f.store.db.prepare("UPDATE trust_keys SET private_key='v1.AAAA.AAAA.AAAA'").run());
  const fresh = new PlatformSigning(f.store, pem(f.rootKey));
  assert.throws(() => fresh.time(timeRequest(f.store.issuer)), error => error instanceof SigningUnavailableError
    && error.code === 'authority/signing-unavailable' && error.status === 503 && error.reason === 'keystore');
});

test('explicit revocation replaces the active key immediately and consumers reject the revoked kid', t => {
  const f = setup(t);
  const bundle = f.signing.initialize();
  let consumer = bootstrapTrust(bundle, { issuer: f.store.issuer, verify: verifyEd25519 }).value;
  f.at(H);
  const before = f.signing.time(timeRequest(f.store.issuer));
  const result = f.signing.trust.revoke(before.kid, 'suspected leak', 'test:admin');
  assert.equal(result.status.level, 'green');
  assert.equal(result.status.keys.find(k => k.kid === before.kid).state, 'revoked');
  const after = f.signing.time(timeRequest(f.store.issuer));
  assert.notEqual(after.kid, before.kid);
  consumer = applyTrustBundle(consumer, f.signing.bundle(), { verify: verifyEd25519 }).value;
  assert.equal(verifyTime(before, trustEffectiveKeyset(consumer), f.now).error, 'auth/key-revoked');
  assert.equal(verifyTime(after, trustEffectiveKeyset(consumer), f.now).ok, true);
  assert.throws(() => f.signing.trust.revoke(before.kid, 'again', 'test:admin'), { code: 'operation/conflict' });
  const audit = f.store.db.prepare("SELECT event, subject FROM platform_audit WHERE event='trust.key.revoked'").all();
  assert.deepEqual(audit.map(row => ({ ...row })), [{ event: 'trust.key.revoked', subject: before.kid }]);
});

test('rotate-now pre-publishes a successor without interrupting signing; only one pending key at a time', t => {
  const f = setup(t);
  f.signing.initialize();
  const active = f.signing.time(timeRequest(f.store.issuer)).kid;
  const result = f.signing.trust.rotateNow('dsh', 'test:admin');
  const pending = result.status.keys.filter(k => k.domain === 'dsh' && k.state === 'pending');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].notBefore, f.now + D);
  assert.equal(f.signing.time(timeRequest(f.store.issuer)).kid, active);
  assert.throws(() => f.signing.trust.rotateNow('dsh', 'test:admin'), { code: 'operation/conflict' });
  f.at(D);
  f.signing.trust.run();
  assert.equal(f.signing.time(timeRequest(f.store.issuer)).kid, pending[0].kid);
});

test('root rotation: the old root signs the link, consumers follow it, and the old key file can no longer sign', t => {
  const f = setup(t);
  let consumer = bootstrapTrust(f.signing.initialize(), { issuer: f.store.issuer, verify: verifyEd25519 }).value;
  const nextRoot = generateKeyPairSync('ed25519');
  f.at(H);
  const root = f.signing.trust.rotateRoot(pem(nextRoot), 'local:operator');
  const bundle = f.signing.bundle();
  assert.equal(bundle.rootChain.length, 1);
  assert.equal(bundle.keyset.kid, root.kid);
  const applied = applyTrustBundle(consumer, bundle, { verify: verifyEd25519 });
  assert.equal(applied.ok, true);
  consumer = applied.value;
  assert.deepEqual(consumer.root, root);
  // Leaf keys were re-sealed for the new root and keep signing.
  assert.equal(verifyTime(f.signing.time(timeRequest(f.store.issuer)), trustEffectiveKeyset(consumer), f.now).ok, true);
  const stale = new PlatformSigning(f.store, pem(f.rootKey));
  assert.throws(() => stale.time(timeRequest(f.store.issuer)), error => error instanceof SigningUnavailableError && error.reason === 'root-unavailable');
  assert.equal(stale.trust.run().status.level, 'red');
  // A fresh consumer accepts the whole chain from the genesis root.
  assert.equal(bootstrapTrust(bundle, { issuer: f.store.issuer, verify: verifyEd25519 }).ok, true);
});

test('system/trust alerts reach enabled webhooks of active admins only and carry no key material', async t => {
  const f = setup(t);
  f.signing.initialize();
  const { PlatformWebhook } = await import('../src/platform-webhook.ts');
  const sent = [];
  const transport = { async send(request) { sent.push(request); return { status: 200, headers: {}, body: '{}' }; } };
  const webhook = new PlatformWebhook(f.store, /** control unused here */ {}, { enabled: true, transport });
  f.store.transaction(now => {
    const user = f.store.db.prepare(`INSERT INTO platform_users(account_id, username, display_name, role, status, account_epoch, password_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`);
    user.run('acc_admin', 'admin', 'Admin', 'admin', 'active', 'x', now, now);
    user.run('acc_user', 'user', 'User', 'user', 'active', 'x', now, now);
    user.run('acc_off', 'off', 'Off', 'admin', 'disabled', 'x', now, now);
    const hook = f.store.db.prepare(`INSERT INTO platform_push_webhooks(webhook_id, account_id, name, channel, url, url_mask, secret, enabled, host_ids, kinds,
      when_offline_only, cooldown_seconds, created_at, updated_at, enabled_at) VALUES (?, ?, 'n', 'generic', ?, 'm', NULL, ?, '[]', '[]', 0, 0, ?, ?, ?)`);
    hook.run('wh_admin', 'acc_admin', 'https://hooks.example.com/admin', 1, now, now, now);
    hook.run('wh_admin_disabled', 'acc_admin', 'https://hooks.example.com/disabled', 0, now, now, now);
    hook.run('wh_user', 'acc_user', 'https://hooks.example.com/user', 1, now, now, now);
    hook.run('wh_off', 'acc_off', 'https://hooks.example.com/off', 1, now, now, now);
  });
  f.at(50 * H);
  const status = f.signing.trust.status();
  webhook.notifyTrustHealth('green', status);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(sent.map(request => request.url), ['https://hooks.example.com/admin']);
  const body = sent[0].body;
  assert.match(body, /red/);
  for (const key of status.keys) assert.equal(body.includes(key.kid), false);
  assert.equal(body.includes(status.root.kid), false);
});

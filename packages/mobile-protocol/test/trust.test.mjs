import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import * as p from '../src/index.ts';
import { newKey, signTrust, testRoot, testRootPrivateKey, trustBundle, trustKey, trustKeyset, verifyRaw } from './trust-fixtures.mjs';

const H = 3_600_000, D = 24 * H;
const issuer = 'platform_trust-test';
const time = now => ({ trusted: true, now, lastTrustedNow: now });

test('fingerprint is SHA-256 of the raw public key (matches node:crypto)', () => {
  for (const bytes of [new Uint8Array(0), new Uint8Array(32).fill(7), new Uint8Array(55).fill(1), new Uint8Array(64).fill(2), new Uint8Array(1000).fill(3)]) {
    assert.equal(p.trustSha256Hex(bytes), createHash('sha256').update(bytes).digest('hex'));
  }
  const key = newKey();
  assert.equal(key.kid, createHash('sha256').update(Buffer.from(key.publicKey, 'base64url')).digest('hex'));
});

test('keyset wire contract: freshness bound, self-certifying kids, open purposes, root separate from leaves', () => {
  const k = trustKey(newKey().publicKey, { notBefore: 10 });
  const ks = trustKeyset(issuer, [k], { issuedAt: 10 });
  assert.deepEqual(p.parseTrustKeyset(ks), ks);
  assert.equal(p.parseTrustKeyset({ ...ks, expiresAt: ks.issuedAt + p.PLATFORM_KEYSET_FRESHNESS_MS + 1 }), null);
  assert.equal(p.parseTrustKeyset({ ...ks, keys: [{ ...k, kid: '0'.repeat(64) }] }), null);
  assert.equal(p.parseTrustKeyset({ ...ks, keys: [{ ...k, verifyUntil: k.signUntil + p.PLATFORM_KEY_VERIFY_GRACE_MS - 1 }] }), null);
  assert.equal(p.parseTrustKeyset({ ...ks, keys: [{ ...k, signUntil: k.notBefore + p.PLATFORM_KEY_MAX_SIGNING_PERIOD_MS + 1, verifyUntil: Number.MAX_SAFE_INTEGER - 1 }] }), null);
  assert.equal(p.parseTrustKeyset({ ...ks, keys: [{ ...k, kid: testRoot.kid, publicKey: testRoot.publicKey }] }), null);
  assert.equal(p.parseTrustKeyset({ ...ks, surprise: 1 }), null);
  // Forward compatible values: unknown purpose/domain/algorithm parse, but are never authorized.
  const future = { ...k, kid: 'future-key-1', algorithm: 'ML-DSA-65', publicKey: 'opaque', domain: 'robot', purposes: ['robot-lease'] };
  const withFuture = trustKeyset(issuer, [k, future], { issuedAt: 10 });
  assert.ok(p.parseTrustKeyset(withFuture));
  assert.equal(p.authorizeTrustKey(withFuture, 'future-key-1', 'robot-lease', { issuedAt: 20, expiresAt: 30 }, time(20)).error, 'auth/unknown-kid');
});

test('key authorization: object lifetime bound by key windows, never by keyset expiry', () => {
  const k = trustKey(newKey().publicKey, { notBefore: 1000 * D });
  // Document expires one hour after issuance: a 24h lease issued now is still fully valid while the document is fresh.
  const ks = trustKeyset(issuer, [k], { issuedAt: 1000 * D, expiresAt: 1000 * D + H });
  const lease = { issuedAt: 1000 * D, expiresAt: 1001 * D };
  assert.equal(p.authorizeTrustKey(ks, k.kid, 'business-lease', lease, time(1000 * D)).ok, true);
  assert.equal(p.authorizeTrustKey(ks, k.kid, 'business-lease', lease, time(1000 * D + H)).error, 'trust/stale');
  assert.equal(p.authorizeTrustKey(ks, k.kid, 'business-lease', lease, { ...time(1000 * D), trusted: false }).error, 'auth/time-untrusted');
  assert.equal(p.authorizeTrustKey(ks, 'nope', 'business-lease', lease, time(1000 * D)).error, 'auth/unknown-kid');
  assert.equal(p.authorizeTrustKey({ ...ks, revokedKeys: [k.kid] }, k.kid, 'business-lease', lease, time(1000 * D)).error, 'auth/key-revoked');
  assert.equal(p.authorizeTrustKey(ks, k.kid, 'bot-lease', lease, time(1000 * D)).error, 'auth/purpose');
  assert.equal(p.authorizeTrustKey(ks, k.kid, 'keyset', lease, time(1000 * D)).error, 'auth/purpose');
  assert.equal(p.authorizeTrustKey(ks, k.kid, 'business-lease', { issuedAt: k.notBefore - 1, expiresAt: k.notBefore + D }, time(1000 * D)).error, 'auth/expired');
  // Revocations may carry a past revokedAt.
  assert.equal(p.authorizeTrustKey(ks, k.kid, 'login-revocation', { issuedAt: k.notBefore - D, expiresAt: k.notBefore + D }, time(1000 * D)).ok, true);
  // Last instant of the signing period still covers a full lease plus retention.
  const late = trustKeyset(issuer, [k], { issuedAt: k.signUntil, expiresAt: k.signUntil + D });
  const lastLease = { issuedAt: k.signUntil, expiresAt: k.signUntil + p.PLATFORM_MAX_LIFETIME_MS };
  assert.equal(p.authorizeTrustKey(late, k.kid, 'business-lease', lastLease, time(k.signUntil)).ok, true);
  assert.equal(p.authorizeTrustKey(late, k.kid, 'login-revocation', { issuedAt: k.signUntil, expiresAt: lastLease.expiresAt + p.PLATFORM_REPLAY_RETENTION_MS }, time(k.signUntil)).ok, true);
  assert.equal(p.authorizeTrustKey(late, k.kid, 'business-lease', { issuedAt: k.signUntil + 5001, expiresAt: k.signUntil + D }, time(k.signUntil + 5001)).error, 'auth/expired');
});

test('bootstrap pins the genesis root; apply verifies root signatures, rejects rollback and key rewrites', () => {
  const leaf = newKey();
  const k = trustKey(leaf.publicKey, { notBefore: 0 });
  const v1 = trustKeyset(issuer, [k], { issuedAt: 0 });
  const boot = p.bootstrapTrust(trustBundle(v1), { issuer, verify: verifyRaw });
  assert.equal(boot.ok, true);
  const state = boot.value;
  assert.deepEqual(state.genesisRoot, testRoot);
  assert.equal(p.bootstrapTrust(trustBundle(v1), { issuer: 'other', verify: verifyRaw }).error, 'auth/issuer');
  const tampered = trustBundle(v1); tampered.keyset.payload = { ...v1, version: 9 };
  assert.equal(p.bootstrapTrust(tampered, { issuer, verify: verifyRaw }).error, 'trust/signature');
  const apply = (ks, s = state, opts) => p.applyTrustBundle(s, trustBundle(ks, opts), { verify: verifyRaw });
  const k2 = trustKey(newKey().publicKey, { notBefore: 5 * D });
  const v2 = trustKeyset(issuer, [k, k2], { issuedAt: H, version: 2 });
  const applied = apply(v2);
  assert.equal(applied.ok && applied.changed, true);
  assert.equal(apply(v1, applied.value).changed, false); // older: ignored, never a downgrade
  assert.equal(apply(v2, applied.value).changed, false);
  assert.equal(apply({ ...v2, expiresAt: v2.expiresAt - 1 }, applied.value).error, 'trust/key-conflict');
  assert.equal(apply({ ...v2, version: 3, keys: [{ ...k2, signUntil: k2.signUntil + 1, verifyUntil: k2.verifyUntil + 1 }] }, applied.value).error, 'trust/key-conflict');
  assert.equal(apply(trustKeyset(issuer, [k, k2], { issuedAt: 0, version: 3 }), applied.value).error, 'trust/rollback');
  const other = newKey();
  const forged = trustBundle(trustKeyset(issuer, [k], { issuedAt: 2 * H, version: 3, root: { kid: other.kid, publicKey: other.publicKey } }), { rootPrivateKey: other.privateKey });
  assert.equal(p.applyTrustBundle(applied.value, forged, { verify: verifyRaw }).error, 'trust/signature');
});

test('a consumer offline far past its document expiry recovers by itself', () => {
  const k = trustKey(newKey().publicKey, { notBefore: 0 });
  const state = p.bootstrapTrust(trustBundle(trustKeyset(issuer, [k], { issuedAt: 0 })), { issuer, verify: verifyRaw }).value;
  const later = 90 * D, k9 = trustKey(newKey().publicKey, { notBefore: later - D });
  const fresh = trustKeyset(issuer, [k9], { issuedAt: later, version: 2000 });
  const result = p.applyTrustBundle(state, trustBundle(fresh), { verify: verifyRaw });
  assert.equal(result.ok && result.changed, true);
  assert.equal(p.authorizeTrustKey(p.trustEffectiveKeyset(result.value), k9.kid, 'business-lease', { issuedAt: later, expiresAt: later + D }, time(later)).ok, true);
});

test('explicit revocation is permanent on the consumer even if a later document omits it', () => {
  const k = trustKey(newKey().publicKey, { notBefore: 0 });
  const s1 = p.bootstrapTrust(trustBundle(trustKeyset(issuer, [k], { issuedAt: 0, revokedKeys: [k.kid] })), { issuer, verify: verifyRaw }).value;
  const s2 = p.applyTrustBundle(s1, trustBundle(trustKeyset(issuer, [k], { issuedAt: H, version: 2 })), { verify: verifyRaw }).value;
  assert.deepEqual(s2.keyset.revokedKeys, []);
  assert.equal(p.authorizeTrustKey(p.trustEffectiveKeyset(s2), k.kid, 'business-lease', { issuedAt: H, expiresAt: 2 * H }, time(H)).error, 'auth/key-revoked');
});

test('root rotation chain: old root authorizes the new root; forks and rollbacks are rejected', () => {
  const k = trustKey(newKey().publicKey, { notBefore: 0 });
  const s1 = p.bootstrapTrust(trustBundle(trustKeyset(issuer, [k], { issuedAt: 0 })), { issuer, verify: verifyRaw }).value;
  const r2 = newKey();
  const root2 = { kid: r2.kid, publicKey: r2.publicKey };
  const link = signTrust({ schemaVersion: 1, purpose: 'trust-root-rotation', issuer, kid: testRoot.kid,
    payload: p.trustRootRotationPayload(issuer, 1, testRoot, root2, H) });
  const v2 = trustKeyset(issuer, [k], { issuedAt: 2 * H, version: 2, root: root2 });
  const rotated = p.applyTrustBundle(s1, trustBundle(v2, { rootPrivateKey: r2.privateKey, rootChain: [link] }), { verify: verifyRaw });
  assert.equal(rotated.ok, true);
  assert.deepEqual(rotated.value.root, root2);
  assert.equal(rotated.value.rootSequence, 1);
  // A first-contact consumer accepts the full chain and pins the genesis root.
  const fresh = p.bootstrapTrust(trustBundle(v2, { rootPrivateKey: r2.privateKey, rootChain: [link] }), { issuer, verify: verifyRaw });
  assert.deepEqual(fresh.value.genesisRoot, testRoot);
  // After rotation the old root alone is not accepted (rollback).
  const back = p.applyTrustBundle(rotated.value, trustBundle(trustKeyset(issuer, [k], { issuedAt: 3 * H, version: 3 })), { verify: verifyRaw });
  assert.equal(back.error, 'trust/rollback');
  // A link not signed by the previous root is rejected.
  const evil = newKey();
  const badLink = signTrust({ schemaVersion: 1, purpose: 'trust-root-rotation', issuer, kid: testRoot.kid,
    payload: p.trustRootRotationPayload(issuer, 1, testRoot, { kid: evil.kid, publicKey: evil.publicKey }, H) }, evil.privateKey);
  const bad = trustBundle(trustKeyset(issuer, [k], { issuedAt: 2 * H, version: 2, root: { kid: evil.kid, publicKey: evil.publicKey } }), { rootPrivateKey: evil.privateKey, rootChain: [badLink] });
  assert.equal(p.applyTrustBundle(s1, bad, { verify: verifyRaw }).error, 'trust/signature');
});

/**
 * Deterministic simulation: a Gateway executing the planner every 10 minutes for
 * two years, plus a consumer that refreshes only every 6 hours.
 */
function simulate({ days, failures = [], stepMs = 10 * 60_000, consumerRefreshMs = 6 * H }) {
  const start = 1_800_000_000_000;
  const keys = [];
  let doc = null, published = null, consumerDoc = null, consumerAt = -Infinity;
  const gaps = [], consumerRejects = [], health = [];
  const down = t => failures.some(([a, b]) => t >= start + a && t < start + b);
  for (let t = start; t < start + days * D; t += stepMs) {
    const plan = p.planTrustRotation({ now: t, keys, keysetIssuedAt: doc?.issuedAt ?? null, keysetExpiresAt: doc?.expiresAt ?? null, documentStale: false });
    health.push({ t, level: p.trustHealth(plan.impactAt, t, down(t)), impactAt: plan.impactAt });
    if (!down(t)) {
      for (const g of plan.generate) keys.push({ kid: `k${keys.length}`, domain: g.domain, publishedAt: t, notBefore: g.notBefore, signUntil: g.signUntil, verifyUntil: g.verifyUntil, revoked: false });
      for (const kid of plan.retire) keys.splice(keys.findIndex(k => k.kid === kid), 1);
      if (plan.resign) doc = { issuedAt: t, expiresAt: t + p.PLATFORM_KEYSET_FRESHNESS_MS, keys: keys.map(k => ({ ...k })) };
      published = doc;
    }
    if (t - consumerAt >= consumerRefreshMs && published) { consumerDoc = published; consumerAt = t; }
    for (const domain of p.TRUST_DOMAINS) {
      const active = p.selectTrustSigningKey(keys, domain, t);
      if (!active) { gaps.push({ t, domain }); continue; }
      // The consumer verifies an object signed now with its (possibly hours-old) document.
      const known = consumerDoc && t < consumerDoc.expiresAt && consumerDoc.keys.some(k => k.kid === active.kid && t + D <= k.verifyUntil);
      if (t > start + D && !known) consumerRejects.push({ t, domain });
    }
  }
  return { gaps, consumerRejects, health, start, generated: keys.length };
}

test('simulation: two years of automatic rotation never leaves a signing gap or an unverifiable object', () => {
  const { gaps, consumerRejects, health, start } = simulate({ days: 730 });
  assert.equal(health.length, 730 * 144);
  assert.deepEqual(gaps, []);
  assert.deepEqual(consumerRejects, []);
  assert.equal(health.filter(h => h.t > start + D && h.level !== 'green').length, 0);
});

test('simulation: a planner outage inside the buffer is invisible to consumers; a long outage turns red before impact', () => {
  // Two-day outage straddling a scheduled rotation: no gap, consumers keep verifying.
  const short = simulate({ days: 60, failures: [[10 * D, 12 * D]] });
  assert.deepEqual(short.gaps, []);
  assert.deepEqual(short.consumerRejects, []);
  assert.ok(short.health.some(h => h.level === 'yellow'), 'failing planner is reported');
  // Ten-day outage: signing eventually stops, but health is red at least 24h before.
  const long = simulate({ days: 40, failures: [[5 * D, 15 * D]] });
  const firstGap = long.gaps[0];
  assert.ok(firstGap, 'long outage exhausts the keys');
  const firstRed = long.health.find(h => h.level === 'red');
  assert.ok(firstRed && firstGap.t - firstRed.t >= p.TRUST_HEALTH_RED_MS - 10 * 60_000);
  const firstYellow = long.health.find(h => h.t >= long.start + 5 * D && h.level === 'yellow');
  assert.ok(firstYellow && firstYellow.t <= long.start + 5 * D + 10 * 60_000, 'yellow as soon as the planner fails');
});

test('planner: emergency revocation activates a replacement immediately', () => {
  const now = 2_000_000_000_000;
  const k = { kid: 'a', domain: 'dsh', publishedAt: now - 2 * D, notBefore: now - D, ...p.trustKeyWindows(now - D), revoked: true };
  const bot = { kid: 'b', domain: 'bot', publishedAt: now - 2 * D, ...p.trustKeyWindows(now - D), revoked: false };
  const plan = p.planTrustRotation({ now, keys: [k, bot], keysetIssuedAt: now - H, keysetExpiresAt: now + 2 * D, documentStale: true });
  assert.deepEqual(plan.generate.map(g => [g.domain, g.notBefore]), [['dsh', now]]);
  assert.equal(plan.resign, true);
  assert.equal(plan.impactReason, 'dsh-signing');
  assert.equal(p.trustHealth(plan.impactAt, now, false), 'red');
});

test('signing bytes are domain separated from platform and bot envelopes', () => {
  const k = trustKey(newKey().publicKey);
  const ks = trustKeyset(issuer, [k]);
  const unsigned = { schemaVersion: 1, purpose: 'trust-keyset', issuer, kid: testRoot.kid, payload: ks };
  assert.ok(Buffer.from(p.trustSigningBytes(unsigned)).toString('utf8').startsWith('dsh-mobile/trust/v1\n'));
  const signature = sign(null, p.trustSigningBytes(unsigned), testRootPrivateKey).toString('base64url');
  assert.ok(p.parseTrustSigned({ ...unsigned, signature }));
  assert.equal(p.parseTrustSigned({ ...unsigned, kid: k.kid, signature }), null);
});

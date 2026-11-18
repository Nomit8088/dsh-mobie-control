import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, createHash, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as p from '../src/index.ts';
const id = (prefix, n = 0) => prefix + Buffer.alloc(16, n).toString('base64url');
const nonce = n => Buffer.alloc(32, n).toString('base64url');
const hostId = 'h_' + '0'.repeat(32), deviceId = 'd_' + '1'.repeat(32), accountId = id('acc_'), now = 1_000_001_000;
const audience = { kind: 'host', hostId }, origin = 'https://platform.example.ts.net', issuer = 'platform-test';
const privateKey = createPrivateKey({ key: Buffer.from('302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex'), format: 'der', type: 'pkcs8' });
const raw = Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex');
const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), type: 'spki', format: 'der' });
const verifyRaw = (key, bytes, signature) => verify(null, bytes, createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key]), type: 'spki', format: 'der' }), signature);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const key = { kid: 'test-k1', algorithm: 'Ed25519', publicKey: raw.toString('base64url'), purposes: ['business-lease', 'host-policy', 'login-revocation', 'keyset', 'platform-time', 'session-share-receipt'], notBefore: now - 10_000, expiresAt: now + 604_800_000 };
const keyset = { schemaVersion: 1, issuer, version: 1, issuedAt: now - 1000, expiresAt: now + 604_799_000, keys: [key] };
const signed = (purpose, payload, patch = {}) => { const unsigned = { schemaVersion: 1, purpose, issuer, audience, kid: key.kid, payload, ...patch }; return { ...unsigned, signature: sign(null, p.platformSigningBytes(unsigned), privateKey).toString('base64url') }; };
const time = { trusted: true, now, lastTrustedNow: now - 1000 };
const verification = { issuer, keyset, time, verify: verifyRaw };
const request = { schemaVersion: 1, challengeId: id('ch_', 5), nonce: nonce(6), origin, audience };
const timeResponse = signed('platform-time', { schemaVersion: 1, request, serverTime: now, issuedAt: now, expiresAt: now + 60_000 });
const clock = { bootId: 'boot-a', monotonicMs: 100, wallClockMs: now - 500_000 };
const timeContext = { issuer, keyset, expected: request, consumedChallengeIds: [], transport: { authenticatedHttps: true, origin, redirected: false }, started: clock,
  received: { ...clock, monotonicMs: 200 }, lastTrustedNow: now - 1000, verify: verifyRaw };
const leaseVector = JSON.parse(readFileSync(new URL('./platform-vector.json', import.meta.url), 'utf8'));
const lease = leaseVector.signed.payload;
const principal = { schemaVersion: 1, accountId, hostId, deviceId, registrationId: id('reg_'), loginSessionId: id('ls_'), leaseId: id('lease_'), bindingId: 'b_' + '2'.repeat(32),
  authEpoch: lease.authEpoch, policyRevision: 7, deviceKeyFingerprint: '3'.repeat(64) };
const acl = { schemaVersion: 1, hostId, sessionId: 'host-session-1', ownerAccountId: accountId, visibility: 'private', sharedWithAccountIds: [], aclRevision: 7 };
const targets = [id('acc_', 2), id('acc_', 1)];
const intent = { operationId: id('bop_', 4), hostId, sessionId: acl.sessionId, ownerAccountId: accountId, sharedWithAccountIds: targets, expectedAclRevision: 7, nonce: nonce(9) };
const receipt = signed('session-share-receipt', { schemaVersion: 1, operationId: intent.operationId, hostId, sessionId: acl.sessionId, ownerAccountId: accountId,
  sharedWithDigest: digest(p.platformShareTargetBytes(targets)), expectedAclRevision: 7, nonce: intent.nonce, issuedAt: now, expiresAt: now + 60_000 });
const shareContext = { queryAuthorized: true, principal, intent, existing: null, currentAcl: acl, consumedNonces: [], verification, sha256: digest };
const vector = value => { const bytes = p.platformSigningBytes(value); return { publicKeyRawBase64url: key.publicKey, canonicalUtf8: Buffer.from(bytes).toString('utf8'), signingBytesBase64url: Buffer.from(bytes).toString('base64url'), signingBytesSha256: digest(bytes), signatureBase64url: value.signature, signed: value }; };
export const AUTHORITY_VECTORS = { schemaVersion: 1, testOnly: true, vectors: [vector(timeResponse), vector(receipt)] };
if (process.argv.includes('--vectors')) console.log(JSON.stringify(AUTHORITY_VECTORS, null, 2));
else {
  test('new public fixed time/share vectors verify exact canonical bytes with independent Node crypto', () => {
    const stored = JSON.parse(readFileSync(new URL('./platform-authority-vectors.json', import.meta.url), 'utf8'));
    assert.deepEqual(stored, AUTHORITY_VECTORS);
    for (const v of stored.vectors) {
      const bytes = Buffer.from(v.signingBytesBase64url, 'base64url');
      assert.equal(bytes.toString('utf8'), v.canonicalUtf8); assert.equal(digest(bytes), v.signingBytesSha256);
      assert.equal(verify(null, bytes, publicKey, Buffer.from(v.signatureBase64url, 'base64url')), true);
      assert.equal(p.verifyPlatformSigned(v.signed, { ...verification, purpose: v.signed.purpose, audience }).ok, true);
    }
    assert.equal(leaseVector.signingBytesSha256, '845bfcc3864b84b768e71fcf4fdaf009886d375c66216c0365b370823683de32');
  });
  test('descriptor snapshot never invokes source get/toJSON, including canonical and signing paths', () => {
    const fixtures = [[p.parseBusinessLease, lease], [p.parsePlatformSigned, timeResponse], [p.parseSessionShareReceipt, receipt.payload],
      [p.parsePlatformTimeRequest, request], [p.parsePlatformTimeResponse, timeResponse.payload],
      [p.parsePlatformBusinessHandshake, { t: 'platform/offer', authorizationSchemaVersion: 1, capabilities: [...p.PLATFORM_REQUIRED_CAPABILITIES], bindingId: principal.bindingId, connectionNonce: nonce(1), lease: leaseVector.signed }],
      [p.parsePlatformUser, { schemaVersion: 1, accountId, username: 'alice', displayName: 'Alice', role: 'user', status: 'invited', accountEpoch: 1, passwordHash: null, createdAt: now, updatedAt: now }]];
    for (const [parse, fixture] of fixtures) {
      let gets = 0;
      const proxy = new Proxy(fixture, { get() { gets++; throw Error('Get forbidden'); } });
      assert.deepEqual(parse(proxy), fixture); assert.equal(gets, 0);
      assert.equal(p.platformCanonicalJson(proxy), p.platformCanonicalJson(fixture)); assert.equal(gets, 0);
      const poisoned = new Proxy(fixture, { get(target, name) { gets++; return name === 'toJSON' ? () => ({ injected: true }) : Reflect.get(target, name); } });
      assert.deepEqual(parse(poisoned), fixture); assert.equal(gets, 0);
    }
    let gets = 0;
    const hostile = new Proxy(timeResponse, { get() { gets++; throw Error('Get forbidden'); } });
    assert.deepEqual(p.platformSigningBytes(hostile), p.platformSigningBytes(timeResponse)); assert.equal(gets, 0);
    let calls = 0;
    const accessor = { ...request }; Object.defineProperty(accessor, 'nonce', { enumerable: true, get() { calls++; return nonce(1); } });
    assert.equal(p.parsePlatformTimeRequest(accessor), null); assert.equal(calls, 0);
    assert.equal(p.parsePlatformTimeRequest(new Proxy(request, { ownKeys() { throw Error('reflection failure'); } })), null);
  });
  test('one snapshot prevents descriptor-then-Get substitution and isolates later source mutation', () => {
    let reads = 0;
    const target = { ...request };
    const proxy = new Proxy(target, { get() { throw Error('Get forbidden'); }, getOwnPropertyDescriptor(t, k) { reads++; return Reflect.getOwnPropertyDescriptor(t, k); } });
    const parsed = p.parsePlatformTimeRequest(proxy); assert.deepEqual(parsed, request); assert.equal(reads, Object.keys(request).length);
    target.audience.hostId = 'h_' + 'f'.repeat(32); assert.equal(parsed.audience.hostId, hostId); target.audience.hostId = hostId;
    assert.equal(p.parsePlatformTimeRequest({ ...request, audience: new Proxy(audience, { get() { throw Error('Get forbidden'); } }) })?.audience.hostId, hostId);
    assert.deepEqual(p.platformShareTargetBytes(new Proxy(targets, { get() { throw Error('array Get forbidden'); } })), p.platformShareTargetBytes(targets));
  });
  const operation = { schemaVersion: 1, operationId: id('op_'), type: 'instance.mode.set', payload: { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId },
    status: 'submitted', requestedBy: accountId, requestedAt: now, updatedAt: now, expectedRevision: 7, desiredRevision: 8, resultRevision: null, controlCursor: 0, payloadHash: '0'.repeat(64), lastReconciledAt: null, error: null };
  test('mode target owner is mandatory, participates in dedup/recovery and only applied targets advance owner', () => {
    assert.ok(p.parseControlOperation(operation));
    for (const payload of [{ hostId, mode: 'exclusive' }, { hostId, mode: 'exclusive', exclusiveOwnerAccountId: null }, { hostId, mode: 'shared', exclusiveOwnerAccountId: accountId }]) assert.equal(p.parseControlOperation({ ...operation, payload }), null);
    assert.ok(p.parseControlOperation({ ...operation, payload: { hostId, mode: 'shared', exclusiveOwnerAccountId: null } }));
    const changed = { ...operation, payload: { ...operation.payload, exclusiveOwnerAccountId: id('acc_', 1) } };
    for (const status of ['submitted', 'unknown', 'applying', 'applied']) assert.equal(p.decideControlOperation({ ...operation, status }, changed), 'conflict');
    const policy = { ...lease, mode: 'shared', exclusiveOwnerAccountId: null, policyRevision: 7, hostId };
    assert.deepEqual(p.decidePolicyAdvance(policy, { ...operation, status: 'applied', resultRevision: 8 }).value, { policyRevision: 8, mode: 'exclusive', exclusiveOwnerAccountId: accountId, applyRestriction: false });
    for (const status of ['blocked', 'unknown']) assert.equal(p.decidePolicyAdvance(policy, { ...operation, status }).ok, false);
    const restriction = { ...operation, status: 'applied', resultRevision: 9, desiredRevision: 9, type: 'registration.status.set', payload: { registrationId: id('reg_'), status: 'revoked' } };
    assert.equal(p.decidePolicyAdvance(policy, restriction).value.exclusiveOwnerAccountId, null);
    assert.equal(p.decidePolicyAdvance({ ...policy, mode: 'exclusive', exclusiveOwnerAccountId: id('acc_', 2) }, restriction).value.exclusiveOwnerAccountId, id('acc_', 2));
    assert.equal(p.decidePolicyAdvance(policy, { ...operation, status: 'applied', resultRevision: 8, payload: { ...operation.payload, hostId: 'h_' + 'f'.repeat(32) } }).error, 'permission/denied');
  });
  test('first verification rejects short key/keyset, full 24h lease remains valid through exact expiry', () => {
    const ctx = { ...verification, time: { ...time, now: lease.issuedAt + 1000 }, keyset: { ...keyset, issuedAt: lease.issuedAt, keys: [{ ...key, notBefore: lease.issuedAt - 1 }] }, purpose: 'business-lease', audience };
    assert.equal(p.verifyPlatformSigned(leaseVector.signed, ctx).ok, true);
    for (const expiry of [lease.issuedAt + 3_600_000, lease.expiresAt - 1]) {
      assert.equal(p.verifyPlatformSigned(leaseVector.signed, { ...ctx, keyset: { ...ctx.keyset, keys: [{ ...ctx.keyset.keys[0], expiresAt: expiry }] } }).error, 'auth/expired');
      assert.equal(p.verifyPlatformSigned(leaseVector.signed, { ...ctx, keyset: { ...ctx.keyset, expiresAt: expiry } }).error, 'auth/expired');
    }
    const exact = { ...ctx, keyset: { ...ctx.keyset, expiresAt: lease.expiresAt, keys: [{ ...ctx.keyset.keys[0], expiresAt: lease.expiresAt }] } };
    assert.equal(p.verifyPlatformSigned(leaseVector.signed, { ...exact, time: { ...time, now: lease.expiresAt - 1 } }).ok, true);
    assert.equal(p.verifyPlatformSigned(leaseVector.signed, { ...exact, time: { ...time, now: lease.expiresAt } }).error, 'auth/expired');
    const signingKey = { ...key, expiresAt: now + 86_400_000 };
    assert.equal(p.canIssuePlatformLease(signingKey, { ...keyset, keys: [signingKey] }, now), true);
    assert.equal(p.canIssuePlatformLease({ ...signingKey, expiresAt: signingKey.expiresAt - 1 }, { ...keyset, keys: [{ ...signingKey, expiresAt: signingKey.expiresAt - 1 }] }, now), false);
    for (const patch of [{ kid: 'unpublished' }, { publicKey: nonce(9) }, { purposes: ['business-lease'] }, { notBefore: key.notBefore - 1 }, { expiresAt: key.expiresAt - 1 }]) assert.equal(p.canIssuePlatformLease({ ...key, ...patch }, keyset, now), false);
    assert.equal(p.canIssuePlatformLease(key, { ...keyset, expiresAt: now + 86_400_000 - 1 }, now), false);
    assert.equal(p.parseBusinessLease({ ...lease, expiresAt: lease.expiresAt - 1 }), null);
  });
  test('real signed rotation cannot shorten an accepted lease through keyset expiry', () => {
    const current = { ...keyset, issuedAt: lease.issuedAt, keys: [{ ...key, notBefore: lease.issuedAt - 1 }] };
    const state = p.recordPlatformSignedLifetime(p.bootstrapPlatformTrust(current), leaseVector.signed);
    const next = { ...current, version: current.version + 1, expiresAt: lease.expiresAt - 1 };
    const audience = { kind: 'platform', platformId: issuer }, ctx = { ...verification, audience, time: { ...time, now: lease.issuedAt + 1000 } };
    assert.equal(p.rotatePlatformKeyset(state, signed('keyset', next, { audience }), ctx).error, 'trust/key-conflict');
    const covers = p.rotatePlatformKeyset(state, signed('keyset', { ...next, expiresAt: lease.expiresAt }, { audience }), ctx);
    assert.equal(covers.ok, true);
    assert.equal(covers.value.keyHistory[0].maxSignedExpiresAt, lease.expiresAt);
    assert.equal(p.verifyPlatformSigned(leaseVector.signed, { ...ctx, audience: { kind: 'host', hostId }, purpose: 'business-lease', keyset: covers.value.keyset, time: { ...time, now: lease.expiresAt - 1 } }).ok, true);
  });
  test('revocation coverage uses revokedAt/retainUntil with no expiry grace', () => {
    const revocation = { schemaVersion: 1, hostId, accountId, operationId: id('op_'), loginSessionId: id('ls_'), revokedAt: now, maxIssuedLeaseExpiresAt: now + 1000, retainUntil: now + 301_000 };
    const value = signed('login-revocation', revocation), ctx = { ...verification, purpose: 'login-revocation', audience };
    assert.equal(p.verifyPlatformSigned(value, ctx).ok, true);
    assert.equal(p.verifyPlatformSigned(value, { ...ctx, keyset: { ...keyset, keys: [{ ...key, expiresAt: revocation.retainUntil - 1 }] } }).error, 'auth/expired');
    assert.equal(p.verifyPlatformSigned(value, { ...ctx, time: { ...time, now: revocation.retainUntil } }).error, 'auth/expired');
  });
  test('rotation retains persisted per-key lifetime high water and tombstones across deletion/restart', () => {
    const old = { ...key, kid: 'old', notBefore: now - 600_000, expiresAt: now - 300_000 }, live = { ...key, purposes: ['keyset'] };
    const keys = { ...keyset, keys: [old, live] }, initial = p.bootstrapPlatformTrust(keys);
    initial.keyHistory.find(k => k.kid === old.kid).maxSignedExpiresAt = now + 10_000; // persisted outstanding trust/delegation evidence
    const next = { ...keys, version: 2, keys: [live] }, value = signed('keyset', next, { audience: { kind: 'platform', platformId: issuer } });
    const ctx = { ...verification, audience: value.audience };
    assert.equal(p.rotatePlatformKeyset(initial, value, ctx).error, 'trust/key-conflict');
    const corrupt = JSON.parse(JSON.stringify(initial)); delete corrupt.keyHistory[0].maxSignedExpiresAt;
    assert.equal(p.parsePlatformTrustState(corrupt), null); assert.equal(p.rotatePlatformKeyset(corrupt, value, ctx).error, 'trust/key-conflict');
    const regressed = JSON.parse(JSON.stringify(initial)); regressed.keyHistory[0].expiresAt--;
    assert.equal(p.parsePlatformTrustState(regressed), null);
    const retired = now + 310_000, restored = JSON.parse(JSON.stringify(initial));
    assert.equal(p.rotatePlatformKeyset(restored, value, { ...ctx, time: { ...time, now: retired - 1 } }).ok, false);
    const rotated = p.rotatePlatformKeyset(restored, value, { ...ctx, time: { ...time, now: retired } }); assert.equal(rotated.ok, true);
    assert.equal(rotated.value.keyHistory.find(k => k.kid === old.kid).maxSignedExpiresAt, now + 10_000);
    const conflict = { ...next, version: 3, keys: [live, { ...old, publicKey: nonce(1) }] };
    assert.equal(p.rotatePlatformKeyset(rotated.value, signed('keyset', conflict, { audience: value.audience }), { ...ctx, time: { ...time, now: retired } }).error, 'trust/key-conflict');
    const recorded = p.recordPlatformSignedLifetime(p.bootstrapPlatformTrust(keyset), receipt);
    assert.equal(recorded.keyHistory[0].maxSignedExpiresAt, receipt.payload.expiresAt);
    assert.equal(p.recordPlatformSignedLifetime(recorded, { ...receipt, payload: { ...receipt.payload, expiresAt: now + 1000 } }).keyHistory[0].maxSignedExpiresAt, receipt.payload.expiresAt);
  });
  test('identity proof accepts future issuance through 5000ms while authority key activation has zero tolerance', () => {
    for (const purpose of ['app-proof', 'host-proof']) for (const delta of [1, 1000, 4999, 5000, 5001]) {
      const ch = { schemaVersion: 1, challengeId: id('ch_'), nonce: nonce(1), purpose: 'business-handshake', issuer: hostId, audience,
        subject: { accountId, hostId, deviceId, registrationId: id('reg_') }, loginSessionId: id('ls_'), leaseId: id('lease_'), bindingId: principal.bindingId,
        connectionNonce: nonce(2), origin, method: 'GET', path: '/mobile/v3', bodyDigest: '0'.repeat(64), issuedAt: now + delta, expiresAt: now + delta + 60_000 };
      const identity = purpose === 'app-proof' ? deviceId : hostId, fingerprint = '3'.repeat(64);
      const proof = signed(purpose, { schemaVersion: 1, challenge: ch, keyFingerprint: fingerprint }, { issuer: identity, kid: fingerprint });
      assert.equal(p.verifyPlatformProof(proof, { purpose, issuer: identity, audience, publicKey: key.publicKey, keyFingerprint: fingerprint, challenge: ch, consumedChallengeIds: [], time, verify: verifyRaw }).ok, delta <= 5000);
    }
    const future = signed('platform-time', { ...timeResponse.payload, serverTime: now + 1, issuedAt: now + 1, expiresAt: now + 60_001 });
    assert.equal(p.verifyPlatformSigned(future, { ...verification, purpose: 'platform-time', audience, keyset: { ...keyset, keys: [{ ...key, notBefore: now + 1 }] } }).error, 'auth/expired');
  });
  test('time bootstrap works without trusted local time, binds request/origin/audience and verifies real key', () => {
    const result = p.verifyPlatformTimeResponse(timeResponse, timeContext); assert.equal(result.ok, true); assert.equal(result.value.time.now, now + 100);
    const verifyTime = patch => p.verifyPlatformTimeResponse(timeResponse, { ...timeContext, ...patch });
    for (const patch of [{ nonce: nonce(7) }, { challengeId: id('ch_', 1) }, { origin: 'https://other.example.ts.net' }, { audience: { kind: 'host', hostId: 'h_' + 'f'.repeat(32) } }]) assert.equal(verifyTime({ expected: { ...request, ...patch } }).ok, false);
    assert.equal(verifyTime({ consumedChallengeIds: [request.challengeId] }).error, 'auth/replay');
    for (const transport of [{ authenticatedHttps: false }, { redirected: true }, { origin: 'https://evil.example.ts.net' }]) assert.equal(verifyTime({ transport: { ...timeContext.transport, ...transport } }).ok, false);
    assert.equal(verifyTime({ keyset: { ...keyset, keys: [{ ...key, publicKey: nonce(1) }] } }).error, 'auth/invalid');
    assert.equal(verifyTime({ keyset: { ...keyset, keys: [{ ...key, purposes: ['host-policy'] }] } }).error, 'auth/purpose');
    assert.equal(p.verifyPlatformTimeResponse({ ...timeResponse, signature: nonce(4) }, timeContext).ok, false);
  });
  test('time cannot replay after delayed response, reboot, wall rollback or lost/regressed persisted high water', () => {
    const verifyTime = patch => p.verifyPlatformTimeResponse(timeResponse, { ...timeContext, ...patch });
    assert.equal(verifyTime({ received: { ...clock, monotonicMs: 10_100 } }).ok, true);
    for (const received of [{ ...clock, monotonicMs: 10_101 }, { ...clock, bootId: 'reboot' }, { ...clock, monotonicMs: 99 }, { ...clock, wallClockMs: clock.wallClockMs - 5001 }]) assert.equal(verifyTime({ received }).error, 'auth/time-untrusted');
    assert.equal(verifyTime({ lastTrustedNow: now + 1 }).error, 'auth/time-untrusted');
    const anchor = verifyTime({}).value.anchor, sample = { bootId: anchor.bootId, monotonicMs: anchor.monotonicMs + 50, wallClockMs: anchor.wallClockMs };
    assert.equal(p.advancePlatformTime(anchor, sample, anchor.trustedNow).value.time.now, anchor.trustedNow + 50);
    for (const highwater of [anchor.trustedNow - 1, anchor.trustedNow + 1, undefined]) assert.equal(p.advancePlatformTime(anchor, sample, highwater).error, 'auth/time-untrusted');
    for (const bad of [{ ...sample, bootId: 'reboot' }, { ...sample, monotonicMs: anchor.monotonicMs - 1 }, { ...sample, wallClockMs: anchor.wallClockMs - 5001 }]) assert.equal(p.advancePlatformTime(anchor, bad, anchor.trustedNow).error, 'auth/time-untrusted');
    assert.equal(p.advancePlatformTime(null, sample, anchor.trustedNow).ok, false);
  });
  test('share target canonicalization is portable, order-independent and duplicate-independent', () => {
    assert.deepEqual(p.platformShareTargetBytes(targets), p.platformShareTargetBytes([...targets].reverse()));
    assert.deepEqual(p.platformShareTargetBytes(targets), p.platformShareTargetBytes([...targets, targets[0]]));
    assert.throws(() => p.platformShareTargetBytes(['acc_bad']));
    assert.equal(p.decideSessionShareReceipt(receipt, { ...shareContext, intent: { ...intent, sharedWithAccountIds: [...targets, targets[0]] } }).ok, true);
  });
  test('share receipt binds every operation/scope/owner/list/revision/nonce field and proof purpose', () => {
    const result = p.decideSessionShareReceipt(receipt, shareContext); assert.equal(result.ok, true); assert.equal(result.value.kind, 'commit-share'); assert.equal(result.value.nextAcl.aclRevision, 8);
    for (const patch of [{ operationId: id('bop_', 2) }, { sessionId: 'other' }, { ownerAccountId: id('acc_', 3) }, { sharedWithDigest: 'a'.repeat(64) }, { expectedAclRevision: 8 }, { nonce: nonce(2) }]) assert.equal(p.decideSessionShareReceipt(signed('session-share-receipt', { ...receipt.payload, ...patch }), shareContext).ok, false);
    const otherHost = 'h_' + 'f'.repeat(32);
    assert.equal(p.decideSessionShareReceipt(signed('session-share-receipt', { ...receipt.payload, hostId: otherHost }, { audience: { kind: 'host', hostId: otherHost } }), shareContext).error, 'auth/audience');
    assert.equal(p.decideSessionShareReceipt(timeResponse, shareContext).error, 'auth/purpose');
    assert.equal(p.decideSessionShareReceipt(receipt, { ...shareContext, currentAcl: { ...acl, aclRevision: 8 } }).error, 'revision/conflict');
    assert.equal(p.decideSessionShareReceipt(receipt, { ...shareContext, currentAcl: { ...acl, ownerAccountId: id('acc_', 3) } }).error, 'permission/denied');
    assert.equal(p.decideSessionShareReceipt(receipt, { ...shareContext, consumedNonces: [issuer + ':' + intent.nonce] }).error, 'auth/replay');
    assert.equal(p.decideSessionShareReceipt(receipt, { ...shareContext, verification: { ...verification, time: { ...time, now: receipt.payload.expiresAt } } }).error, 'auth/expired');
  });
  test('share CAS admits one concurrent effect; expired retries reuse result and unknown only reconcile original', () => {
    let commits = 0, stored = null, revision = 7, used = false;
    const cas = proposal => { if (stored || used || proposal.expectedAclRevision !== revision) return false; used = true; revision++; stored = proposal.record; commits++; return true; };
    assert.equal(p.consumeSessionShareReceipt(receipt, shareContext, cas).ok, true);
    assert.equal(p.consumeSessionShareReceipt(receipt, shareContext, cas).error, 'revision/conflict'); assert.equal(commits, 1);
    const expired = { ...shareContext, existing: stored, currentAcl: stored.resultAcl, verification: { ...verification, time: { ...time, now: now + 120_000 } } };
    const reuse = p.consumeSessionShareReceipt(receipt, expired, () => { throw Error('must never apply twice'); }); assert.equal(reuse.value.kind, 'reuse-result');
    assert.equal(p.decideSessionShareReceipt(receipt, { ...expired, queryAuthorized: false }).error, 'permission/denied');
    assert.equal(p.decideSessionShareReceipt(receipt, { ...expired, intent: { ...intent, sharedWithAccountIds: [targets[0]] } }).error, 'operation/conflict');
    const unknown = { ...stored, status: 'unknown', resultAcl: null };
    assert.equal(p.consumeSessionShareReceipt(receipt, { ...expired, existing: unknown }, () => { throw Error('unknown must not replay'); }).value.kind, 'reconcile-original');
    assert.equal(p.decideSessionShareReceipt(receipt, { ...expired, existing: { ...stored, status: 'failed', resultAcl: null } }).value.kind, 'reuse-result');
  });
}

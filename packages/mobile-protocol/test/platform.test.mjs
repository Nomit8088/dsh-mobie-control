import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign, verify, createHash } from 'node:crypto';
import * as p from '../src/index.ts';

test('App version reports accept only installed-build values and safe integer build codes', () => {
  const build = { versionName: '2.1.0-beta.2', versionCode: 123 };
  assert.deepEqual(p.parsePlatformAppVersionReport(build), build);
  for (const invalid of [
    { ...build, accountId: 'acc_other' }, { ...build, hostId: 'h_other' },
    { ...build, versionName: '' }, { ...build, versionName: ' 2.1.0' }, { ...build, versionName: '2.1\n.0' },
    { ...build, versionCode: '123' }, { ...build, versionCode: 0 }, { ...build, versionCode: 2.1 },
    { ...build, versionCode: Number.MAX_SAFE_INTEGER + 1 },
  ]) assert.equal(p.parsePlatformAppVersionReport(invalid), null);
});

const id = (prefix, n = 0) => prefix + Buffer.alloc(16, n).toString('base64url');
const subject = { accountId: id('acc_'), hostId: 'h_' + '0'.repeat(32), registrationId: id('reg_'), deviceId: 'd_' + '1'.repeat(32) };
test('public platform origins have one canonical wire identity', () => {
  assert.equal(p.parsePublicPlatformOrigin('HTTPS://Platform.Example.com:443'), 'https://platform.example.com');
  for (const origin of ['http://platform.example.com', 'https://one', 'https://10.0.0.1', 'https://[::1]',
    'https://host.tail.ts.net', 'https://ts.net', 'https://user@platform.example.com', 'https://platform.example.com:8443',
    'https://platform.example.com/', 'https://platform.example.com?', 'https://platform.example.com#', 'https://a..test']) {
    assert.equal(p.parsePublicPlatformOrigin(origin), null, origin);
  }
});

test('overlay requests and responses validate exact fields without echoing secrets in node responses', () => {
  const request = { registrationId: subject.registrationId, deviceId: subject.deviceId };
  const hostname = 'cetus-phone-abcdefgh';
  const credentials = { authKey: 'tskey-auth-example', hostname, expiresAt: 123456, keyId: 'id-123' };
  const report = { ...request, tailscaleDeviceId: 'device123', hostname };
  for (const [parse, valid, invalid] of [
    [p.parseOverlayEnrollRequest, request, { ...request, deviceId: 'unknown' }],
    [p.parseOverlayEnrollResponse, credentials, { ...credentials, expiresAt: -1 }],
    [p.parseOverlayNodeRequest, report, { ...report, hostname: 'arbitrary' }],
    [p.parseOverlayNodeResponse, { status: 'enrolled' }, { status: 'pending' }],
  ]) {
    assert.deepEqual(parse(valid), valid);
    assert.equal(parse(invalid), null);
    assert.equal(parse({ ...valid, secret: 'extra' }), null);
  }
});

const bindingId = 'b_' + '2'.repeat(32), issuedAt = 1_000_000_000;
const time = { trusted: true, now: issuedAt + 1000, lastTrustedNow: issuedAt };
const authEpoch = { account: 1, host: 2, registration: 3, membership: 4, grant: 5 };
const fingerprint = '3'.repeat(64);
const lease = { schemaVersion: 1, ...subject, leaseId: id('lease_'), loginSessionId: id('ls_'), deviceKeyFingerprint: fingerprint,
  authEpoch, policyRevision: 7, issuedAt, expiresAt: issuedAt + 86_400_000, loginAbsoluteExpiresAt: issuedAt + 2 * 86_400_000 };
const principal = { schemaVersion: 1, ...subject, leaseId: lease.leaseId, loginSessionId: lease.loginSessionId,
  bindingId, deviceKeyFingerprint: fingerprint, authEpoch, policyRevision: 7 };
const revocation = { schemaVersion: 1, hostId: subject.hostId, accountId: subject.accountId, operationId: id('op_'), loginSessionId: lease.loginSessionId,
  revokedAt: issuedAt, maxIssuedLeaseExpiresAt: lease.expiresAt, retainUntil: lease.expiresAt + 300_000 };
const policy = { schemaVersion: 1, hostId: subject.hostId, policyRevision: 7, mode: 'shared', hostEpoch: 2,
  hostStatus: 'enabled', hostApproval: 'approved', exclusiveOwnerAccountId: null, issuedAt, expiresAt: lease.expiresAt,
  members: [{ accountId: subject.accountId, status: 'enabled', membershipEpoch: 4 }],
  phoneGrants: [{ ...subject, status: 'enabled', grantEpoch: 5 }],
  subjectEpochs: [{ ...subject, authEpoch, accountStatus: 'active', registrationStatus: 'enabled', registrationApproval: 'approved' }], revokedLoginSessions: [] };
const challenge = { schemaVersion: 1, challengeId: id('ch_'), nonce: Buffer.alloc(32, 7).toString('base64url'), purpose: 'business-handshake',
  issuer: 'platform-test', audience: { kind: 'host', hostId: subject.hostId }, subject, loginSessionId: lease.loginSessionId,
  leaseId: lease.leaseId, bindingId, origin: 'https://platform.example.com', method: 'GET', path: '/mobile/ws',
  bodyDigest: '0'.repeat(64), connectionNonce: Buffer.alloc(32, 8).toString('base64url'), issuedAt, expiresAt: issuedAt + 60_000 };
const control = { schemaVersion: 1, operationId: id('op_'), type: 'instance.mode.set', payload: { hostId: subject.hostId, mode: 'exclusive', exclusiveOwnerAccountId: subject.accountId },
  status: 'submitted', requestedBy: subject.accountId, requestedAt: issuedAt, updatedAt: issuedAt, expectedRevision: 7,
  desiredRevision: 8, resultRevision: null, controlCursor: 0, payloadHash: '0'.repeat(64), lastReconciledAt: null, error: null };
const business = { schemaVersion: 1, operationId: id('bop_'), hostId: subject.hostId, accountId: subject.accountId, type: 'session.create',
  sourceSessionId: null, requestDigest: '0'.repeat(64), principal, admittedPolicyRevision: 7, sourceAclRevision: null,
  status: 'intent', evidence: { requestId: null, messageId: null, sequence: null }, sessionId: null, createdAt: issuedAt, updatedAt: issuedAt };
const acl = { schemaVersion: 1, hostId: subject.hostId, sessionId: 'host-session-1', ownerAccountId: subject.accountId,
  visibility: 'private', sharedWithAccountIds: [], aclRevision: 1 };
const context = { schemaVersion: 1, version: 2, capability: 'account/context/v2', principal,
  account: { accountId: subject.accountId, displayName: '测试用户 😀' }, scope: { accountId: subject.accountId, hostId: subject.hostId,
    registrationId: subject.registrationId, bindingId }, mode: 'shared', actions: ['session.read', 'session.create'],
  leaseExpiresAt: lease.expiresAt, policyExpiresAt: policy.expiresAt };
// Public RFC 8032 test-only seed. This is never a production signing identity.
const privateKey = createPrivateKey({ key: Buffer.from('302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex'), format: 'der', type: 'pkcs8' });
const publicKey = Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex');
const purposes = ['business-lease', 'host-policy', 'login-revocation', 'keyset', 'app-proof', 'host-proof'];
const key = { kid: 'test-k1', algorithm: 'Ed25519', publicKey: publicKey.toString('base64url'), purposes, notBefore: issuedAt - 1, expiresAt: issuedAt + 604_800_000 };
const keyset = { schemaVersion: 1, issuer: 'platform-test', version: 1, issuedAt, expiresAt: issuedAt + 604_800_000, keys: [key] };
const verifyRaw = (raw, bytes, signature) => verify(null, bytes,
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), type: 'spki', format: 'der' }), signature);
const envelope = (purpose, payload, audience = { kind: 'host', hostId: subject.hostId }) => ({ schemaVersion: 1, purpose, issuer: 'platform-test', audience, kid: key.kid, payload });
const signed = unsigned => ({ ...unsigned, signature: sign(null, p.platformSigningBytes(unsigned), privateKey).toString('base64url') });
const signedLease = signed(envelope('business-lease', lease));
const verifyContext = { purpose: 'business-lease', issuer: 'platform-test', audience: signedLease.audience, keyset, time, verify: verifyRaw };
const bytes = p.platformSigningBytes(signedLease);
export const PLATFORM_TEST_VECTOR = Object.freeze({ name: 'platform-business-lease-ed25519-v1', publicKeyRawBase64url: key.publicKey,
  canonicalUtf8: Buffer.from(bytes).toString('utf8'), signingBytesBase64url: Buffer.from(bytes).toString('base64url'),
  signingBytesSha256: createHash('sha256').update(bytes).digest('hex'), signatureBase64url: signedLease.signature, signed: signedLease });

if (process.argv.includes('--vectors')) {
  // node packages/mobile-protocol/test/platform.test.mjs --vectors > platform-vector.json
  // Export contains public key, complete canonical input, digest and signature; no private key/seed.
  console.log(JSON.stringify(PLATFORM_TEST_VECTOR, null, 2));
} else {
  test('all core strict contracts parse, copy data, and reject extensions/unsafe structures', () => {
    for (const [parser, fixture] of [[p.parsePrincipal, principal], [p.parseBusinessLease, lease], [p.parseLoginRevocation, revocation],
      [p.parseHostPolicySnapshot, policy], [p.parseControlOperation, control], [p.parseBusinessOperation, business],
      [p.parseSessionAccess, acl], [p.parseAccountContextV2, context], [p.parsePlatformChallenge, challenge], [p.parsePlatformKeyset, keyset],
      [p.parsePlatformSigned, signedLease]]) {
      assert.deepEqual(parser(fixture), fixture); assert.notEqual(parser(fixture), fixture);
      assert.equal(parser({ ...fixture, surprise: true }), null);
      assert.equal(parser(Object.assign(Object.create(fixture), fixture)), null);
      const accessor = { ...fixture }; let reads = 0;
      Object.defineProperty(accessor, Object.keys(fixture)[0], { enumerable: true, get() { reads++; throw Error('must not call'); } });
      assert.equal(parser(accessor), null); assert.equal(reads, 0);
      const missing = { ...fixture }; delete missing[Object.keys(fixture)[0]]; assert.equal(parser(missing), null);
    }
    assert.equal(p.parsePrincipal({ ...principal, authEpoch: { ...authEpoch, account: 0 } }), null);
    assert.equal(p.parseBusinessLease({ ...lease, policyRevision: 0 }), null);
    assert.equal(p.parseAccountContextV2({ ...context, version: 1 }), null);
    assert.equal(p.parseAccountContextV2({ ...context, scope: { ...context.scope, accountId: id('acc_', 1) } }), null);
    assert.equal(p.parseAccountContextV2({ ...context, account: { ...context.account, displayName: '\ud800' } }), null);
  });
  test('array projections reject inherited serialization hooks, hidden elements and sparse entries', () => {
    let hooks = 0;
    const inherited = ['session.read'];
    Object.setPrototypeOf(inherited, Object.assign(Object.create(Array.prototype), { toJSON() { hooks++; return ['unexpected/privileged']; } }));
    const hidden = ['session.read']; Object.defineProperty(hidden, '0', { enumerable: false });
    const sparse = new Array(1);
    for (const actions of [inherited, hidden, sparse]) {
      assert.equal(p.parseAccountContextV2({ ...context, actions }), null);
      assert.equal(p.parsePlatformBusinessHandshake({ t: 'platform/accepted', context: { ...context, actions } }), null);
      assert.throws(() => p.platformCanonicalJson(actions), TypeError);
    }
    assert.equal(hooks, 0);
  });
  test('every control type has a separate exact payload validator', () => {
    const payloads = {
      'user.profile.set': { accountId: subject.accountId, displayName: 'A' },
      'user.status.set': { accountId: subject.accountId, status: 'active' },
      'user.role.set': { accountId: subject.accountId, role: 'admin' },
      'registration.approval.set': { registrationId: subject.registrationId, approved: true },
      'registration.status.set': { registrationId: subject.registrationId, status: 'revoked' },
      'instance.approval.set': { hostId: subject.hostId, approved: false },
      'instance.status.set': { hostId: subject.hostId, status: 'disabled' },
      'instance.member.set': { hostId: subject.hostId, accountId: subject.accountId, status: 'enabled' },
      'instance.phone-grant.set': { ...subject, status: 'enabled' },
      'instance.mode.set': control.payload,
      'session.owner.assign': { hostId: subject.hostId, sessionId: 's', ownerAccountId: subject.accountId },
    };
    assert.deepEqual(Object.keys(payloads), [...p.CONTROL_OPERATION_TYPES]);
    for (const [type, payload] of Object.entries(payloads)) {
      assert.ok(p.parseControlOperation({ ...control, type, payload }), type);
      assert.equal(p.parseControlOperation({ ...control, type, payload: { ...payload, command: 'arbitrary rpc' } }), null, type);
      assert.equal(p.parseControlOperation({ ...control, type, payload: {} }), null, type);
    }
    assert.equal(p.parseControlOperation({ ...control, type: 'session.owner.transfer' }), null);
    assert.equal(p.parseControlOperation({ ...control, type: 'instance.member.set', payload: { ...payloads['instance.member.set'], role: 'admin' } }), null);
  });
  test('canonical encoding fixes ASCII key order and rejects lossy or executable values', () => {
    assert.equal(p.platformCanonicalJson({ z: [null, '中', true], a: 1 }), '{"a":1,"z":[null,"中",true]}');
    for (const invalid of [NaN, Infinity, -0, -1, 1.2, undefined, 2n, '\ud800', [undefined], [, 1], new Date(), { a: undefined }, JSON.parse('{"__proto__":1}')]) {
      assert.throws(() => p.platformCanonicalJson(invalid), TypeError);
    }
    const cyclic = {}; cyclic.a = cyclic; assert.throws(() => p.platformCanonicalJson(cyclic));
    let reads = 0; const getter = { get a() { reads++; return 1; } }; assert.throws(() => p.platformCanonicalJson(getter)); assert.equal(reads, 0);
    assert.deepEqual(p.platformSigningBytes({ ...signedLease, payload: { ...lease, authEpoch: { grant: 5, account: 1, registration: 3, host: 2, membership: 4 } } }), bytes);
    assert.throws(() => p.platformSigningBytes({ ...signedLease, unsignedExtension: true }));
  });
  test('real Ed25519 vector, purpose/audience/issuer/kid and key purpose boundaries', () => {
    assert.equal(PLATFORM_TEST_VECTOR.signingBytesSha256, '845bfcc3864b84b768e71fcf4fdaf009886d375c66216c0365b370823683de32');
    assert.equal(signedLease.signature, 'asDrXCgFUtEHq5jK8QdRdEwcYK30b1MsgZMRGpRCmMQzoGm00KcU_a1ctie4V10xn-6cPjmwigxEeAzbybePCg');
    assert.equal(verifyRaw(publicKey, bytes, Buffer.from(signedLease.signature, 'base64url')), true);
    assert.equal(p.verifyPlatformSigned(signedLease, verifyContext).ok, true);
    for (const [patch, error] of [[{ purpose: 'host-policy' }, 'auth/purpose'], [{ issuer: 'other' }, 'auth/issuer'],
      [{ audience: { kind: 'host', hostId: 'h_' + 'f'.repeat(32) } }, 'auth/audience']]) {
      assert.equal(p.verifyPlatformSigned(signedLease, { ...verifyContext, ...patch }).error, error);
    }
    assert.equal(p.verifyPlatformSigned({ ...signedLease, kid: 'unknown' }, verifyContext).error, 'auth/unknown-kid');
    assert.equal(p.verifyPlatformSigned(signedLease, { ...verifyContext, keyset: { ...keyset, keys: [{ ...key, purposes: ['host-proof'] }] } }).error, 'auth/purpose');
    assert.equal(p.verifyPlatformSigned({ ...signedLease, signature: 'A'.repeat(86) }, verifyContext).error, 'auth/invalid');
    assert.equal(p.parsePlatformSigned({ ...signedLease, signature: signedLease.signature + '=' }), null);
    assert.equal(p.parsePlatformKeyset({ ...keyset, keys: [{ ...key, publicKey: key.publicKey.slice(0, -1) + 'B' }] }), null);
  });
  test('keyset rotation requires old trusted signature, strictly increasing revision and permanent kid identity', () => {
    const state = p.bootstrapPlatformTrust(keyset);
    const rotationContext = { issuer: 'platform-test', audience: { kind: 'platform', platformId: 'platform-test' }, time, verify: verifyRaw };
    const rotate = (next, trust = state, now = time.now) => p.rotatePlatformKeyset(trust, signed(envelope('keyset', next, rotationContext.audience)), { ...rotationContext, time: { ...time, now } });
    const k2 = { ...key, kid: 'test-k2', notBefore: issuedAt + 86_400_000, expiresAt: issuedAt + 172_800_000 };
    const next = { ...keyset, version: 2, keys: [...keyset.keys, k2] };
    assert.equal(rotate(next).ok, true);
    assert.equal(rotate(keyset).error, 'trust/rollback');
    assert.equal(rotate({ ...next, keys: [{ ...key, publicKey: Buffer.alloc(32, 1).toString('base64url') }] }).error, 'trust/key-conflict');
    assert.equal(rotate({ ...next, keys: [{ ...key, purposes: ['business-lease'] }] }).error, 'trust/key-conflict');
    assert.equal(rotate({ ...next, keys: [key, { ...k2, notBefore: issuedAt }] }).error, 'trust/key-conflict');
    assert.equal(rotate({ ...next, keys: [{ ...key, expiresAt: key.expiresAt - 1 }, k2] }).error, 'trust/key-conflict');
    const trusted2 = rotate(next).value;
    assert.equal(rotate({ ...next, version: 3, keys: [key] }, trusted2).error, 'trust/key-conflict');
    const retiredAt = k2.expiresAt + 300_000;
    const trusted3 = rotate({ ...next, version: 3, keys: [key] }, trusted2, retiredAt).value;
    assert.ok(trusted3);
    assert.equal(rotate({ ...next, version: 4, keys: [key, { ...k2, publicKey: Buffer.alloc(32, 2).toString('base64url') }] }, trusted3, retiredAt).error, 'trust/key-conflict');
    assert.equal(p.canActivatePlatformKey(issuedAt, k2.notBefore, { ...time, now: k2.notBefore }), true);
    assert.equal(p.canActivatePlatformKey(issuedAt, k2.notBefore - 1, { ...time, now: k2.notBefore }), false);
    assert.equal(p.canRetirePlatformKey(k2.expiresAt, { ...time, now: retiredAt - 1 }), false);
  });
  test('identity proofs use the bound raw key independently of platform authority keys', () => {
    const proofEnvelope = signed({ schemaVersion: 1, purpose: 'app-proof', issuer: subject.deviceId,
      audience: challenge.audience, kid: fingerprint, payload: { schemaVersion: 1, challenge, keyFingerprint: fingerprint } });
    const proofContext = { purpose: 'app-proof', issuer: subject.deviceId, audience: challenge.audience,
      publicKey: key.publicKey, keyFingerprint: fingerprint, challenge, consumedChallengeIds: [], time, verify: verifyRaw };
    assert.equal(p.verifyPlatformProof(proofEnvelope, proofContext).ok, true);
    assert.equal(p.verifyPlatformProof(proofEnvelope, { ...proofContext, publicKey: Buffer.alloc(32, 1).toString('base64url') }).ok, false);
    assert.equal(p.verifyPlatformProof(proofEnvelope, { ...proofContext, consumedChallengeIds: [challenge.challengeId] }).error, 'auth/replay');
    assert.equal(p.verifyPlatformProof(proofEnvelope, { ...proofContext, challenge: { ...challenge, method: 'POST' } }).ok, false);
    assert.equal(p.verifyPlatformSigned(proofEnvelope, verifyContext).ok, false);
  });
  test('trusted time is monotonic and hard expiry has zero grace', () => {
    assert.equal(p.checkPlatformTime({ ...time, trusted: false }).error, 'auth/time-untrusted');
    assert.equal(p.checkPlatformTime({ ...time, lastTrustedNow: time.now + 1 }).error, 'auth/time-untrusted');
    assert.equal(p.checkPlatformWindow(issuedAt, time.now, time).error, 'auth/expired');
    assert.equal(p.checkPlatformWindow(time.now + 5001, time.now + 6000, time).error, 'auth/expired');
    assert.equal(p.checkPlatformWindow(time.now + 5000, time.now + 6000, time).ok, true);
    assert.equal(p.platformLeaseExpiresAt(issuedAt, issuedAt + 1000), issuedAt + 1000);
    assert.equal(p.parseBusinessLease({ ...lease, expiresAt: lease.expiresAt - 1 }), null);
    assert.throws(() => p.platformLeaseExpiresAt(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));
    assert.equal(p.verifyPlatformSigned(signedLease, { ...verifyContext, time: { ...time, now: lease.expiresAt } }).error, 'auth/expired');
  });
  test('challenge binds each request/connection field and rejects replay or reused lease challenge', () => {
    const check = received => p.checkPlatformChallenge({ expected: challenge, received, time, consumedChallengeIds: [] });
    assert.equal(check(challenge).ok, true);
    for (const patch of [{ nonce: Buffer.alloc(32, 9).toString('base64url') }, { method: 'POST' }, { path: '/api/v1/other' },
      { bodyDigest: '1'.repeat(64) }, { connectionNonce: Buffer.alloc(32, 9).toString('base64url') }, { bindingId: 'b_' + 'a'.repeat(32) },
      { leaseId: id('lease_', 1) }, { loginSessionId: id('ls_', 1) }, { subject: { ...subject, registrationId: id('reg_', 1) } }]) assert.equal(check({ ...challenge, ...patch }).ok, false);
    assert.equal(p.checkPlatformChallenge({ expected: challenge, received: challenge, time, consumedChallengeIds: [challenge.challengeId] }).error, 'auth/replay');
    assert.equal(p.parsePlatformChallenge({ ...challenge, purpose: 'app-login', subject: null, leaseId: null, loginSessionId: null, bindingId: null, connectionNonce: null })?.purpose, 'app-login');
    assert.equal(check({ ...challenge, origin: 'https://other.example' }).ok, false);
    assert.equal(p.parsePlatformChallenge({ ...challenge, origin: 'https://legacy.fixture.ts.net' }), null);
    assert.equal(p.parsePlatformChallenge({ ...challenge, path: '/api/v1/../login' }), null);
  });
  const handshake = patch => p.decidePlatformHandshake({ lease, policy, proofChallenge: challenge,
    leaseSignatureVerified: true, policySignatureVerified: true, proofVerifiedAndConsumed: true,
    bindingId, boundDeviceId: subject.deviceId, boundDeviceKeyFingerprint: fingerprint, time, ...patch });
  test('handshake rejects before business on missing authority, stale policy, host/account/registration disable or epoch drift', () => {
    assert.deepEqual(handshake({}), { ok: true, value: principal });
    for (const patch of [{ leaseSignatureVerified: false }, { policySignatureVerified: false }, { proofVerifiedAndConsumed: false },
      { policy: { ...policy, hostStatus: 'disabled' } }, { policy: { ...policy, hostApproval: 'pending' } },
      { policy: { ...policy, policyRevision: 6 } }, { policy: { ...policy, expiresAt: time.now } },
      { policy: { ...policy, subjectEpochs: [{ ...policy.subjectEpochs[0], accountStatus: 'disabled' }] } },
      { policy: { ...policy, subjectEpochs: [{ ...policy.subjectEpochs[0], registrationStatus: 'revoked' }] } },
      { policy: { ...policy, subjectEpochs: [{ ...policy.subjectEpochs[0], registrationApproval: 'pending' }] } },
      { policy: { ...policy, subjectEpochs: [{ ...policy.subjectEpochs[0], authEpoch: { ...authEpoch, account: 2 } }] } },
      { policy: { ...policy, mode: 'exclusive', exclusiveOwnerAccountId: id('acc_', 1) } }]) assert.equal(handshake(patch).ok, false, JSON.stringify(patch));
    assert.equal(p.decidePlatformNegotiation(['account/context/v1'], 1).ok, false);
    assert.equal(p.decidePlatformNegotiation(p.PLATFORM_REQUIRED_CAPABILITIES, 2).ok, false);
    assert.equal(p.decidePlatformNegotiation(p.PLATFORM_REQUIRED_CAPABILITIES, 1).ok, true);
  });
  test('L1 revocation does not damage L2 or any other host and cannot prune early', () => {
    const revokedPolicy = { ...policy, revokedLoginSessions: [revocation] };
    assert.equal(handshake({ policy: revokedPolicy }).ok, false);
    const l2 = id('ls_', 2);
    assert.equal(handshake({ policy: revokedPolicy, lease: { ...lease, loginSessionId: l2 }, proofChallenge: { ...challenge, loginSessionId: l2 } }).ok, true);
    assert.equal(p.platformLoginIsRevoked([revocation], 'h_' + 'f'.repeat(32), lease.loginSessionId), false);
    assert.equal(p.canPrunePlatformRevocation(revocation, { ...time, now: revocation.retainUntil - 1 }), false);
    assert.equal(p.canPrunePlatformRevocation(revocation, { ...time, now: revocation.retainUntil }), true);
    assert.equal(p.canPrunePlatformRevocation(revocation, { ...time, now: revocation.retainUntil, trusted: false }), false);
    assert.equal(p.platformRevocationRetainUntil(issuedAt, issuedAt + 1), issuedAt + 300_001);
    assert.equal(p.parseLoginRevocation({ ...revocation, retainUntil: lease.expiresAt + 299_999 }), null);
  });
  test('same operation ID+same parameters reuses original; different parameters conflict, terminal does not replay', () => {
    assert.equal(p.decideControlOperation(control, { ...control, status: 'applied', resultRevision: 8 }), 'reuse');
    assert.equal(p.decideControlOperation(control, { ...control, payload: { ...control.payload, mode: 'shared' } }), 'conflict');
    assert.equal(p.decideControlOperation(control, { ...control, expectedRevision: 8 }), 'conflict');
    assert.deepEqual(p.decideControlAdmission(control, control, 99), { ok: true, value: 'reuse' });
    assert.equal(p.decideControlAdmission(null, control, 99).error, 'revision/conflict');
    for (const status of ['blocked', 'failed', 'applied']) assert.equal(p.decideControlRecovery({ ...control, status }), 'terminal');
    assert.equal(p.decideControlRecovery({ ...control, status: 'unknown' }), 'reconcile-original');
    assert.equal(p.decideBusinessAdmission(null, business), 'persist-intent');
    assert.equal(p.decideBusinessAdmission(business, { ...business, status: 'unknown' }), 'reuse');
    assert.equal(p.decideBusinessAdmission(business, { ...business, requestDigest: '1'.repeat(64) }), 'conflict');
  });
  test('r8 blocked/unknown mode cannot enter r9 restriction policy or block exact revocations', () => {
    const r9 = { ...control, operationId: id('op_', 1), type: 'registration.status.set', payload: { registrationId: subject.registrationId, status: 'revoked' },
      desiredRevision: 9, status: 'applied', resultRevision: 9 };
    assert.deepEqual(p.decidePolicyAdvance(policy, r9), { ok: true, value: { policyRevision: 9, mode: 'shared', exclusiveOwnerAccountId: null, applyRestriction: true } });
    for (const status of ['blocked', 'unknown']) {
      const r8 = { ...control, status, error: status === 'blocked' ? 'instance/mode-blocked' : null };
      assert.equal(p.decidePolicyAdvance(policy, r8).ok, false);
      assert.equal(p.decideControlWhileModeUnsettled(r9, r8).ok, true);
      if (status === 'unknown') assert.equal(p.decideControlWhileModeUnsettled(control, r8).error, 'instance/mode-blocked');
    }
    assert.equal(p.decidePlatformPolicyInstall(policy, { ...policy, policyRevision: 6 }, time).error, 'revision/conflict');
    assert.equal(p.decidePlatformPolicyInstall(policy, { ...policy, hostStatus: 'disabled' }, time).error, 'revision/conflict');
    assert.equal(p.decidePlatformPolicyInstall({ ...policy, revokedLoginSessions: [revocation] }, { ...policy, policyRevision: 9 }, time).error, 'revision/conflict');
  });
  test('fixed-owner policies pin the original domain and account for all subsequent revisions', () => {
    const fixed = { ...policy, mode: 'exclusive', exclusiveOwnerAccountId: subject.accountId, fixedOwnerDomainId: 'a'.repeat(64) };
    const next = { ...fixed, policyRevision: fixed.policyRevision + 1 };
    const { fixedOwnerDomainId, ...legacy } = next;
    assert.ok(p.parseHostPolicySnapshot(fixed));
    assert.deepEqual(p.decidePlatformPolicyInstall(fixed, next, time), { ok: true, value: 'install' });
    for (const changed of [legacy, { ...next, fixedOwnerDomainId: 'b'.repeat(64) },
      { ...next, exclusiveOwnerAccountId: id('acc_', 3), members: [], subjectEpochs: [], phoneGrants: [] }]) {
      assert.equal(p.decidePlatformPolicyInstall(fixed, changed, time).ok, false);
    }
    assert.equal(p.decidePlatformPolicyInstall(policy, next, time).ok, false);
    for (const invalid of [{ ...fixed, fixedOwnerDomainId: 'bad' }, { ...fixed, exclusiveOwnerAccountId: id('acc_', 3) },
      { ...fixed, mode: 'shared', exclusiveOwnerAccountId: null }]) assert.equal(p.parseHostPolicySnapshot(invalid), null);
  });
  test('unknown create/fork never replays; trusted host record cannot overwrite existing or empty ACL', () => {
    const record = { kind: 'host-record', operationId: business.operationId, hostId: subject.hostId, sessionId: acl.sessionId, creatorAccountId: subject.accountId };
    for (const status of ['intent', 'host_dispatched', 'unknown', 'host_recorded']) assert.equal(p.decideBusinessRecovery({ ...business, status }, { kind: 'none' }, null), 'reconcile-original');
    assert.equal(p.decideBusinessRecovery(business, record, null), 'assign-new-private');
    assert.equal(p.decideBusinessRecovery(business, record, { ...acl, ownerAccountId: id('acc_', 1) }), 'preserve-acl');
    assert.equal(p.decideBusinessRecovery(business, record, { ...acl, ownerAccountId: null }), 'preserve-acl');
    assert.equal(p.decideBusinessRecovery(business, { ...record, operationId: id('bop_', 1) }, null), 'quarantine');
    assert.equal(p.decideBusinessRecovery({ ...business, status: 'committed', sessionId: acl.sessionId }, record, acl), 'publish-committed');
    assert.equal(p.decideSessionOwnerAssignment(acl, id('acc_', 1), 'unclaimed'), 'conflict');
    assert.equal(p.decideSessionOwnerAssignment({ ...acl, ownerAccountId: null }, subject.accountId, 'unknown'), 'conflict');
    assert.equal(p.decideSessionOwnerAssignment({ ...acl, ownerAccountId: null }, subject.accountId, 'unclaimed'), 'assign-unowned');
    assert.equal(p.parseSessionAccess({ ...acl, sharedWithAccountIds: [subject.accountId], visibility: 'shared' }), null);
    assert.equal(p.parseSessionAccess({ ...acl, ownerAccountId: null, visibility: 'shared' }), null);
    assert.equal(p.parseHostPolicySnapshot({ ...policy, members: [...policy.members, ...policy.members] }), null);
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePlatformUser, parsePhoneRegistration, parsePlatformInstance, parseInstanceMembership, parsePhoneInstanceGrant,
  parseLoginSession, parseOneTimeCredential, PLATFORM_APP_ABSOLUTE_MS, PLATFORM_APP_ACCESS_MS,
  PLATFORM_WEB_ABSOLUTE_MS, PLATFORM_WEB_IDLE_MS,
} from '../src/index.ts';
const accountId = `acc_${'A'.repeat(22)}`;
const registrationId = `reg_${'A'.repeat(22)}`;
const hostId = `h_${'1'.repeat(32)}`;
const deviceId = `d_${'2'.repeat(32)}`;
const digest = '3'.repeat(64);
const publicKey = 'A'.repeat(43);
const times = { createdAt: 1000, updatedAt: 1000 };

test('invitation has no usable password; user view rejects unnormalized names and secret aliases', () => {
  const user = { schemaVersion: 1, accountId, username: 'alice', displayName: 'Alice 😀', role: 'user', status: 'invited',
    accountEpoch: 1, passwordHash: null, ...times };
  assert.deepEqual(parsePlatformUser(user), user);
  for (const mutation of [{ status: 'active' }, { role: 'owner' }, { username: 'Alice' }, { displayName: '\ud800' },
    { displayName: ' Alice ' }, { accountEpoch: 0 }, { password: 'do not serialize' }, { updatedAt: 999 }]) {
    assert.equal(parsePlatformUser({ ...user, ...mutation }), null);
  }
  assert.ok(parsePlatformUser({ ...user, status: 'disabled' })); // even an unactivated invite can be disabled
  let getterRan = false;
  Object.defineProperty(user, 'passwordHash', { enumerable: true, get() { getterRan = true; return null; } });
  assert.equal(parsePlatformUser(user), null);
  assert.equal(getterRan, false);
});
test('review approval requires a recorded reviewer; grants preserve independent subjects and positive epochs', () => {
  const reg = { schemaVersion: 1, registrationId, accountId, deviceId, publicKey, deviceKeyFingerprint: digest,
    approval: 'pending', status: 'enabled', registrationEpoch: 1, reviewedBy: null, reviewedAt: null, ...times };
  assert.deepEqual(parsePhoneRegistration(reg), reg);
  assert.equal(parsePhoneRegistration({ ...reg, approval: 'approved' }), null);
  assert.ok(parsePhoneRegistration({ ...reg, approval: 'approved', reviewedBy: accountId, reviewedAt: 1000 }));
  assert.equal(parsePhoneRegistration({ ...reg, publicKey: `${publicKey}=` }), null);
  const member = { schemaVersion: 1, accountId, hostId, status: 'revoked', membershipEpoch: 2, ...times };
  assert.ok(parseInstanceMembership(member));
  assert.equal(parseInstanceMembership({ ...member, role: 'admin' }), null);
  const grant = { schemaVersion: 1, accountId, registrationId, hostId, status: 'disabled', grantEpoch: 1, ...times };
  assert.ok(parsePhoneInstanceGrant(grant));
  assert.equal(parsePhoneInstanceGrant({ ...grant, grantEpoch: 0 }), null);
});
test('unconfirmed initial mode cannot pretend to have applied policy; high water never exceeds desired', () => {
  const instance = { schemaVersion: 1, hostId, publicKey, hostKeyFingerprint: digest, displayName: 'Lab', description: '',
    osVersion: 'test', dshVersion: '0.2.2-rc.1', bridgeVersion: '0.2.0', approval: 'pending', status: 'enabled', hostEpoch: 1,
    mode: null, exclusiveOwnerAccountId: null, desiredRevision: 0, appliedRevision: 0, policyIssuedAt: null, policyExpiresAt: null,
    pendingModeOperationId: null, ...times };
  assert.ok(parsePlatformInstance(instance));
  assert.equal(parsePlatformInstance({ ...instance, appliedRevision: 1 }), null);
  assert.equal(parsePlatformInstance({ ...instance, mode: 'exclusive' }), null);
  const confirmed = { ...instance, approval: 'approved', mode: 'exclusive', exclusiveOwnerAccountId: accountId,
    desiredRevision: 9, appliedRevision: 7, policyIssuedAt: 1000, policyExpiresAt: 2000 };
  assert.ok(parsePlatformInstance(confirmed));
  assert.equal(parsePlatformInstance({ ...confirmed, mode: 'shared' }), null);
  assert.equal(parsePlatformInstance({ ...confirmed, desiredRevision: 6 }), null);
});
test('refresh does not extend login absolute expiry; 15-minute token is distinct from 30-day login', () => {
  const createdAt = 1000;
  const lastActiveAt = createdAt + 10 * 86_400_000;
  const login = { schemaVersion: 1, loginSessionId: `ls_${'A'.repeat(22)}`, accountId, clientType: 'app',
    deviceKeyFingerprint: digest, accessTokenHash: digest, refreshTokenHash: digest, rotation: 10,
    previousRefreshTokenHash: null, previousRefreshValidUntil: null, createdAt, lastActiveAt,
    accessExpiresAt: lastActiveAt + PLATFORM_APP_ACCESS_MS, absoluteExpiresAt: createdAt + PLATFORM_APP_ABSOLUTE_MS, revokedAt: null };
  assert.ok(parseLoginSession(login));
  assert.equal(parseLoginSession({ ...login, absoluteExpiresAt: lastActiveAt + PLATFORM_APP_ABSOLUTE_MS }), null);
  assert.equal(parseLoginSession({ ...login, deviceKeyFingerprint: null }), null);
  assert.equal(parseLoginSession({ ...login, accessExpiresAt: lastActiveAt + PLATFORM_APP_ACCESS_MS + 1 }), null);
  assert.equal(parseLoginSession({ ...login, previousRefreshTokenHash: digest, previousRefreshValidUntil: lastActiveAt + 30_001 }), null);
  const web = { ...login, clientType: 'web', deviceKeyFingerprint: null, refreshTokenHash: null, createdAt, lastActiveAt: createdAt,
    accessExpiresAt: createdAt + PLATFORM_WEB_IDLE_MS, absoluteExpiresAt: createdAt + PLATFORM_WEB_ABSOLUTE_MS };
  assert.ok(parseLoginSession(web));
  assert.equal(parseLoginSession({ ...web, refreshTokenHash: digest }), null);
});
test('one-time credentials have purpose-specific exact lifetime and mutually exclusive final states', () => {
  const credential = { schemaVersion: 1, credentialId: `cred_${'A'.repeat(22)}`, accountId, purpose: 'activate', tokenHash: digest,
    issuedAt: 1000, expiresAt: 1000 + 86_400_000, consumedAt: null, invalidatedAt: null };
  assert.ok(parseOneTimeCredential(credential));
  assert.equal(parseOneTimeCredential({ ...credential, purpose: 'password-reset' }), null);
  assert.equal(parseOneTimeCredential({ ...credential, consumedAt: credential.expiresAt }), null);
  assert.equal(parseOneTimeCredential({ ...credential, consumedAt: 1500, invalidatedAt: 1600 }), null);
  assert.ok(parseOneTimeCredential({ ...credential, purpose: 'local-recovery', expiresAt: 1000 + 1_800_000 }));
});

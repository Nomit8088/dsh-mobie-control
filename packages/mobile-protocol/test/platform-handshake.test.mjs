import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePlatformBusinessHandshake, PLATFORM_REQUIRED_CAPABILITIES } from '../src/index.ts';
const vector = JSON.parse(readFileSync(new URL('./platform-vector.json', import.meta.url), 'utf8'));
const offer = { t: 'platform/offer', authorizationSchemaVersion: 1, capabilities: [...PLATFORM_REQUIRED_CAPABILITIES],
  bindingId: 'b_' + '2'.repeat(32), connectionNonce: Buffer.alloc(32, 4).toString('base64url'), lease: vector.signed };
test('new handshake has its own exact contract and cannot accept a legacy or ambiguous offer', () => {
  assert.deepEqual(parsePlatformBusinessHandshake(offer), offer);
  for (const patch of [{ t: 'hello' }, { authorizationSchemaVersion: 2 }, { capabilities: ['account/context/v1'] },
    { capabilities: [...offer.capabilities, offer.capabilities[0]] }, { connectionNonce: 'bad' }, { bindingId: 'user-chosen' }, { ready: true }]) {
    assert.equal(parsePlatformBusinessHandshake({ ...offer, ...patch }), null);
  }
  let reads = 0;
  const accessor = { ...offer };
  Object.defineProperty(accessor, 'lease', { enumerable: true, get() { reads++; throw Error('unexpected read'); } });
  assert.equal(parsePlatformBusinessHandshake(accessor), null); assert.equal(reads, 0);
  const inheritedCaps = [...offer.capabilities];
  Object.setPrototypeOf(inheritedCaps, Object.create(Array.prototype, { toJSON: { value() { reads++; return []; } } }));
  assert.equal(parsePlatformBusinessHandshake({ ...offer, capabilities: inheritedCaps }), null); assert.equal(reads, 0);
  assert.deepEqual(parsePlatformBusinessHandshake({ t: 'platform/rejected', code: 'protocol/incompatible' }), { t: 'platform/rejected', code: 'protocol/incompatible' });
  assert.equal(parsePlatformBusinessHandshake({ t: 'platform/rejected', code: 'arbitrary secret exception' }), null);
});
test('host and app proof frame domains are distinct and only business-handshake challenges belong here', () => {
  const lease = vector.signed.payload;
  const challenge = { schemaVersion: 1, challengeId: 'ch_' + Buffer.alloc(16).toString('base64url'), nonce: offer.connectionNonce,
    purpose: 'business-handshake', issuer: lease.hostId, audience: { kind: 'host', hostId: lease.hostId },
    subject: { accountId: lease.accountId, hostId: lease.hostId, registrationId: lease.registrationId, deviceId: lease.deviceId },
    loginSessionId: lease.loginSessionId, leaseId: lease.leaseId, bindingId: offer.bindingId, connectionNonce: offer.connectionNonce,
    origin: 'https://platform.example.ts.net', method: 'GET', path: '/mobile/v3', bodyDigest: '0'.repeat(64), issuedAt: lease.issuedAt, expiresAt: lease.issuedAt + 60_000 };
  const proof = purpose => ({ schemaVersion: 1, purpose, issuer: purpose === 'host-proof' ? lease.hostId : lease.deviceId,
    audience: purpose === 'host-proof' ? { kind: 'device', deviceId: lease.deviceId } : { kind: 'host', hostId: lease.hostId },
    kid: lease.deviceKeyFingerprint, payload: { schemaVersion: 1, keyFingerprint: lease.deviceKeyFingerprint,
      challenge: { ...challenge, audience: purpose === 'host-proof' ? { kind: 'device', deviceId: lease.deviceId } : { kind: 'host', hostId: lease.hostId } } }, signature: vector.signatureBase64url });
  const hostProof = proof('host-proof'), appProof = proof('app-proof');
  assert.deepEqual(parsePlatformBusinessHandshake({ t: 'platform/challenge', proof: hostProof }), { t: 'platform/challenge', proof: hostProof });
  assert.deepEqual(parsePlatformBusinessHandshake({ t: 'platform/hello', proof: appProof }), { t: 'platform/hello', proof: appProof });
  assert.equal(parsePlatformBusinessHandshake({ t: 'platform/challenge', proof: appProof }), null);
  assert.equal(parsePlatformBusinessHandshake({ t: 'platform/hello', proof: { ...appProof, payload: { ...appProof.payload, challenge: { ...challenge, purpose: 'lease-request' } } } }), null);
  // Shape parsing never asserts that this intentionally unrelated signature is valid.
});

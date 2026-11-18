import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify, createPublicKey, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as p from '../src/index.ts';

const vector = JSON.parse(readFileSync(new URL('./platform-vector.json', import.meta.url), 'utf8'));
const lease = vector.signed.payload;
const bindingId = 'b_' + '2'.repeat(32);
const connectionNonce = Buffer.alloc(32, 4).toString('base64url');
const offer = { t: 'platform/offer', authorizationSchemaVersion: 1, capabilities: [...p.PLATFORM_REQUIRED_CAPABILITIES], bindingId, connectionNonce, lease: vector.signed };
const hostAudience = { kind: 'host', hostId: lease.hostId };
const deviceAudience = { kind: 'device', deviceId: lease.deviceId };
const challenge = { schemaVersion: 1, challengeId: 'ch_' + Buffer.alloc(16).toString('base64url'),
  nonce: Buffer.alloc(32, 5).toString('base64url'), purpose: 'business-handshake', issuer: lease.hostId, audience: deviceAudience,
  subject: { accountId: lease.accountId, hostId: lease.hostId, registrationId: lease.registrationId, deviceId: lease.deviceId },
  loginSessionId: lease.loginSessionId, leaseId: lease.leaseId, bindingId, connectionNonce,
  origin: 'https://platform.example.ts.net', method: 'GET', path: '/mobile/v3',
  bodyDigest: createHash('sha256').update(p.platformCanonicalJson(offer)).digest('hex'), issuedAt: lease.issuedAt, expiresAt: lease.issuedAt + 60_000 };
const time = { trusted: true, now: lease.issuedAt + 1000, lastTrustedNow: lease.issuedAt };
const verifyRaw = (raw, message, signature) => verify(null, message,
  createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' }), signature);

function identityProof(purpose, issuer, audience) {
  // Ephemeral keys exercise each independent identity; no private fixture is written.
  const pair = generateKeyPairSync('ed25519');
  const raw = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const fingerprint = createHash('sha256').update(raw).digest('hex');
  const expected = { ...challenge, audience };
  const unsigned = { schemaVersion: 1, purpose, issuer, audience, kid: fingerprint,
    payload: { schemaVersion: 1, keyFingerprint: fingerprint, challenge: expected } };
  return { proof: { ...unsigned, signature: sign(null, p.platformSigningBytes(unsigned), pair.privateKey).toString('base64url') },
    context: { purpose, issuer, audience, publicKey: raw.toString('base64url'), keyFingerprint: fingerprint,
      challenge: expected, consumedChallengeIds: [], time, verify: verifyRaw } };
}

test('real host and App proofs preserve one challenge with the documented audience conversion', () => {
  assert.deepEqual(p.parsePlatformBusinessHandshake(offer), offer);
  const host = identityProof('host-proof', lease.hostId, deviceAudience);
  const app = identityProof('app-proof', lease.deviceId, hostAudience);
  assert.deepEqual(p.parsePlatformBusinessHandshake({ t: 'platform/challenge', proof: host.proof }), { t: 'platform/challenge', proof: host.proof });
  assert.deepEqual(p.parsePlatformBusinessHandshake({ t: 'platform/hello', proof: app.proof }), { t: 'platform/hello', proof: app.proof });
  assert.equal(p.verifyPlatformProof(host.proof, host.context).ok, true);
  assert.equal(p.verifyPlatformProof(app.proof, app.context).ok, true);
  assert.deepEqual({ ...host.proof.payload.challenge, audience: hostAudience }, app.proof.payload.challenge);
  assert.notEqual(host.context.keyFingerprint, app.context.keyFingerprint);
  assert.equal(p.verifyPlatformProof(host.proof, { ...app.context, purpose: 'host-proof', issuer: lease.hostId, audience: deviceAudience }).ok, false);
  for (const { proof, context } of [host, app]) {
    const changedOffer = { ...offer, connectionNonce: Buffer.alloc(32, 6).toString('base64url') };
    const changedDigest = createHash('sha256').update(p.platformCanonicalJson(changedOffer)).digest('hex');
    for (const patch of [{ bodyDigest: changedDigest }, { connectionNonce: changedOffer.connectionNonce }, { path: '/mobile/v2' }, { bindingId: 'b_' + 'f'.repeat(32) }]) {
      assert.equal(p.verifyPlatformProof(proof, { ...context, challenge: { ...context.challenge, ...patch } }).ok, false);
    }
    assert.equal(p.verifyPlatformProof(proof, { ...context, consumedChallengeIds: [challenge.challengeId] }).error, 'auth/replay');
    assert.equal(p.verifyPlatformProof(proof, { ...context, time: { ...time, now: challenge.expiresAt } }).error, 'auth/expired');
  }
});

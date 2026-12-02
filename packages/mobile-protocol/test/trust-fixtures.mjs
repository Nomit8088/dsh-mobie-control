// Shared trust fixtures for protocol tests. Test-only keys; never production identities.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import * as p from '../src/index.ts';

const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
export const verifyRaw = (raw, bytes, signature) => verify(null, bytes,
  createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(raw)]), type: 'spki', format: 'der' }), signature);
export function rawPublicKey(privateKey) {
  return createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(SPKI.length).toString('base64url');
}
export function newKey() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const publicKey = rawPublicKey(privateKey);
  return { privateKey, publicKey, kid: p.trustKeyFingerprint(publicKey) };
}
// RFC 8032 test 2 seed, used as the default test root.
export const testRootPrivateKey = createPrivateKey({ key: Buffer.from('302e020100300506032b657004220420' + '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', 'hex'), format: 'der', type: 'pkcs8' });
export const testRoot = (() => { const publicKey = rawPublicKey(testRootPrivateKey); return { kid: p.trustKeyFingerprint(publicKey), publicKey }; })();

export function trustKey(publicKey, { domain = 'dsh', purposes = p.TRUST_DOMAIN_PURPOSES[domain], notBefore = 0, signingPeriodMs = p.PLATFORM_KEY_SIGNING_PERIOD_MS } = {}) {
  return { kid: p.trustKeyFingerprint(publicKey), algorithm: 'Ed25519', publicKey, domain, purposes: [...purposes], ...p.trustKeyWindows(notBefore, signingPeriodMs) };
}
export function trustKeyset(issuer, keys, { issuedAt = 0, version = 1, root = testRoot, revokedKeys = [], expiresAt = issuedAt + p.PLATFORM_KEYSET_FRESHNESS_MS } = {}) {
  return { schemaVersion: 2, issuer, version, issuedAt, expiresAt, root, keys, revokedKeys };
}
export function signTrust(unsigned, privateKey = testRootPrivateKey) {
  return { ...unsigned, signature: sign(null, p.trustSigningBytes(unsigned), privateKey).toString('base64url') };
}
export function trustBundle(keyset, { rootPrivateKey = testRootPrivateKey, rootChain = [] } = {}) {
  return { keyset: signTrust({ schemaVersion: 1, purpose: 'trust-keyset', issuer: keyset.issuer, kid: keyset.root.kid, payload: keyset }, rootPrivateKey), rootChain };
}

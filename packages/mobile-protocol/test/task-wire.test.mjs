import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import test from 'node:test';
import * as p from '../src/index.ts';
import { newKey, trustKey, trustKeyset, verifyRaw } from './trust-fixtures.mjs';

const authority = newKey(), host = newKey(), issuer = 'platform-fixture';
const accountId = `acc_${'A'.repeat(22)}`, hostId = `h_${host.kid.slice(0, 32)}`, nodeId = `bn_${'b'.repeat(32)}`;
const base = { accountId, hostId, grantEpoch: 2 };
const target = { tailnetEndpoint: `wss://host.test.ts.net:8123${p.BOT_TASK_PATH}`, tlsSpkiSha256B64: 'A'.repeat(43), policyRevision: 3 };
const directory = { ...target, schemaVersion: 1, accountId, hostId, nodeId, nodeKeyFingerprint: 'b'.repeat(64),
  hostPublicKey: host.publicKey, authEpoch: { account: 1, host: 2, membership: 3, node: 4 }, botHostGrantEpoch: 2, policyRevision: 1,
  issuedAt: 1000, expiresAt: 26000, capabilities: ['task/discover', 'task/bind'] };
const discover = { scopeDigest: 'e'.repeat(64), purpose: 'discover', requestedCaps: ['task/discover'] };
const task = { ...discover, purpose: 'task', taskId: 'task_123', requestedCaps: ['task/bind'] };
const ctx = { ...base, issuer, nodeId, verify: verifyRaw, time: { now: 1000, lastTrustedNow: 1000, trusted: true },
  keyset: trustKeyset(issuer, [trustKey(authority.publicKey)]) };
function signed(scope) {
  const input = { schemaVersion: 1, issuer, kid: authority.kid, ...(scope
    ? { purpose: 'bot-task-lease', payload: { ...directory, ...scope, leaseId: `lease_${'A'.repeat(22)}` }, audience: { kind: 'host', hostId } }
    : { purpose: 'bot-task-directory', payload: directory, audience: { kind: 'node', nodeId } }) };
  return { ...input, signature: sign(null, p.botTaskSigningBytes(input), authority.privateKey).toString('base64url') };
}

test('v2 directory and leases bind identity, roles, pin, capabilities, task scope, TTL and independent trust purposes', () => {
  const dir = signed();
  assert.deepEqual(p.verifyBotTaskDirectory(dir, ctx), directory);
  assert.equal(p.verifyBotTaskDirectory(dir, { ...ctx, nodeId: `bn_${'d'.repeat(32)}` }), null);
  assert.equal(p.verifyBotTaskLease(dir, ctx), null);
  for (const scope of [discover, task]) {
    const lease = signed(scope);
    assert.deepEqual(p.verifyBotTaskLease(lease, ctx), lease.payload);
    assert.equal(p.parseBotDshSignedLease(lease), null);
    assert.equal(p.verifyBotTaskDirectory(lease, ctx), null);
    for (const patch of [{ issuer: 'another' }, { grantEpoch: 1 }, { accountId: 'other' }, { hostId: 'other' }, { nodeKeyFingerprint: 'c'.repeat(64) },
      { time: { ...ctx.time, now: 26000 } }, { time: { ...ctx.time, trusted: false } },
      { keyset: trustKeyset(issuer, [trustKey(authority.publicKey, { purposes: ['bot-dsh-lease'] })]) }]) {
      assert.equal(p.verifyBotTaskLease(lease, { ...ctx, ...patch }), null);
    }
    for (const patch of [{ scopeDigest: 'f'.repeat(64) }, { tlsSpkiSha256B64: newKey().publicKey }, { policyRevision: 4 },
      { requestedCaps: ['task/submit'] }, { expiresAt: 26001 }, { hostPublicKey: newKey().publicKey }, { tailnetEndpoint: `${target.tailnetEndpoint}?` }]) {
      assert.equal(p.verifyBotTaskLease({ ...lease, payload: { ...lease.payload, ...patch } }, ctx), null);
    }
    assert.equal(p.parseBotTaskSignedLease({ ...lease, audience: dir.audience }), null);
    assert.equal(p.parseBotTaskSignedLease({ ...lease, payload: { ...lease.payload, expiresAt: 26001 } }), null);
    assert.equal(p.parseBotTaskSignedLease({ ...lease, payload: { ...lease.payload, requestedCaps: ['task/submit'] } }), null);
  }
});

test('v2 exact requests reject cross-purpose methods, extra content and noncanonical targets', () => {
  for (const scope of [discover, task]) assert.deepEqual(p.parseBotTaskLeaseRequest({ ...base, ...target, ...scope }), { ...base, ...target, ...scope });
  for (const scope of [{ ...discover, taskId: 'x' }, { ...discover, purpose: 'task' }, { ...discover, requestedCaps: ['task/bind'] },
    { ...task, requestedCaps: [] }, { ...task, requestedCaps: ['task/bind', 'task/bind'] }, { ...task, requestedCaps: ['session/send'] },
    { ...task, text: 'not allowed' }]) assert.equal(p.parseBotTaskLeaseRequest({ ...base, ...target, ...scope }), null);
  const url = target.tailnetEndpoint;
  for (const bad of [`${url}?`, `${url}#`, `${url}/`, url.replace('host.', 'HOST.'), url.replace('host.', 'user@host.'),
    url.replace('8123', '0'), url.replace('8123', '443'), url.replace('/mobile/', '/a/../mobile/'), url.replace('bot-v2', 'bot-v1'),
    url.replace('host.test.ts.net', '127.0.0.1')]) assert.equal(p.parseBotTaskEndpoint(bad), null);
});

test('offer and handshake transcript bind both nonces, role, protocol and exact signed lease', () => {
  const nonce = newKey().publicKey;
  const offer = { t: 'platform/task-offer', schemaVersion: 2, lease: signed(discover), connectionNonce: newKey().publicKey };
  assert.deepEqual(p.parseBotTaskOffer(offer), offer);
  assert.equal(p.parseBotDshOffer(offer), null);
  assert.equal(p.parseBotTaskOffer({ ...offer, schemaVersion: 1 }), null);
  const digest = x => p.trustSha256Hex(Buffer.from(p.platformCanonicalJson(x)));
  const transcript = p.botTaskProofSigningBytes('host-proof', digest(offer), nonce);
  const proof = sign(null, transcript, host.privateKey);
  for (const bytes of [p.botTaskProofSigningBytes('bot-node-proof', digest(offer), nonce),
    p.botTaskProofSigningBytes('host-proof', digest({ ...offer, connectionNonce: newKey().publicKey }), nonce),
    p.botTaskProofSigningBytes('host-proof', digest({ ...offer, lease: signed(task) }), nonce),
    p.botTaskProofSigningBytes('host-proof', digest(offer), newKey().publicKey), p.botDshProofSigningBytes('host-proof', digest(offer), nonce)]) {
    assert.equal(verifyRaw(p.b64urlDecode(host.publicKey), bytes, proof), false);
  }
});

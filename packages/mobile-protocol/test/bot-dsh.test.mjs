import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import { test } from 'node:test';
import * as p from '../src/index.ts';
import { newKey, trustKey, trustKeyset, verifyRaw } from './trust-fixtures.mjs';

const accountId = `acc_${'A'.repeat(22)}`;
const hostId = `h_${'a'.repeat(32)}`;
const nodeId = `bn_${'b'.repeat(32)}`;
const epoch = { account: 1, host: 2, membership: 3, node: 4 };
const hostLabel = { hostId, displayName: 'Development host', displayAlias: null };
const endpoint = `wss://host.example.ts.net:3780${p.BOT_DSH_PATH}`;
const spki = 'A'.repeat(43);

test('Bot DSH lease has its own purpose, host audience and 25-second upper bound', () => {
  const authority = newKey();
  const issuer = 'platform-fixture';
  const unsigned = { schemaVersion: 1, purpose: 'bot-dsh-lease', issuer,
    audience: { kind: 'host', hostId }, kid: authority.kid,
    payload: { schemaVersion: 1, leaseId: `lease_${'A'.repeat(22)}`, accountId, hostId,
      hostPublicKey: newKey().publicKey, nodeId, nodeKeyFingerprint: 'b'.repeat(64),
      authEpoch: epoch, botHostGrantEpoch: 1, policyRevision: 1, issuedAt: 1000, expiresAt: 26_000 } };
  const lease = { ...unsigned, signature: sign(null, p.platformSigningBytes(unsigned), authority.privateKey).toString('base64url') };
  const context = { purpose: lease.purpose, issuer, audience: lease.audience, verify: verifyRaw,
    time: { now: 1000, lastTrustedNow: 1000, trusted: true },
    keyset: trustKeyset(issuer, [trustKey(authority.publicKey)]) };
  assert.equal(p.verifyPlatformSigned(lease, context).ok, true);
  assert.equal(p.verifyPlatformSigned(lease, { ...context, purpose: 'business-lease' }).error, 'auth/purpose');
  assert.equal(p.verifyPlatformSigned(lease, { ...context, time: { ...context.time, now: 26_000 } }).error, 'auth/expired');
  assert.equal(p.parseBotDshSignedLease({ ...lease, audience: { kind: 'host', hostId: `h_${'c'.repeat(32)}` } }), null);
  assert.equal(p.parseBotDshSignedLease({ ...lease, payload: { ...lease.payload, expiresAt: 26_001 } }), null);
  const oldPurposes = p.TRUST_DOMAIN_PURPOSES.dsh.filter(purpose => purpose !== lease.purpose);
  assert.equal(p.verifyPlatformSigned(lease, { ...context,
    keyset: trustKeyset(issuer, [trustKey(authority.publicKey, { purposes: oldPurposes })]) }).error, 'auth/purpose');

  const nonce = 'A'.repeat(43);
  const offer = { t: 'platform/bot-offer', schemaVersion: 1, lease, connectionNonce: nonce };
  assert.deepEqual(p.parseBotDshOffer(offer), offer);
  assert.equal(p.parseBotDshOffer({ ...offer, schemaVersion: 2 }), null);
  assert.equal(p.parseBotDshOffer({ ...offer, requestedCaps: ['dsh/tasks/v1'] }), null);
  const timelineOffer = { ...offer, timeline: { capability: p.BOT_CAP_DSH_TIMELINE_READ, scopeDigest: 'c'.repeat(64) } };
  assert.deepEqual(p.parseBotDshOffer(timelineOffer), timelineOffer);
  assert.equal(p.isBotDshAccepted({ t: 'platform/bot-accepted', schemaVersion: 1, timeline: p.BOT_CAP_DSH_TIMELINE_READ }, false, true), true);
  assert.equal(p.isBotDshAccepted({ t: 'platform/bot-accepted', schemaVersion: 1 }, false, true), false);
  const request = { accountId, hostId, grantEpoch: 1 };
  assert.deepEqual(p.parseBotDshLeaseRequest(request), request);
  assert.equal(p.parseBotDshLeaseRequest({ ...request, purpose: 'discover' }), null);
  assert.equal(p.parseBotDshSignedLease({ ...lease, payload: { ...lease.payload, taskId: 'fixture' } }), null);
  const digest = createHash('sha256').update(p.platformCanonicalJson(offer)).digest('hex');
  assert.notDeepEqual(p.botDshProofSigningBytes('host-proof', digest, nonce), p.botDshProofSigningBytes('bot-node-proof', digest, nonce));

  const { policyRevision: _omitted, ...legacyPayload } = unsigned.payload;
  const legacyUnsigned = { ...unsigned, payload: legacyPayload };
  const legacyLease = { ...legacyUnsigned, signature: sign(null, p.platformSigningBytes(legacyUnsigned), authority.privateKey).toString('base64url') };
  assert.equal(p.verifyPlatformSigned(legacyLease, context).ok, true);
  assert.equal(p.parseBotDshSignedLease({ ...legacyLease, payload: { ...legacyPayload, policyRevision: 0 } }), null);
});

test('Host policy cannot project a Bot grant outside its current enabled exclusive owner', () => {
  const grant = { accountId, nodeId, nodePublicKey: newKey().publicKey, nodeKeyFingerprint: 'b'.repeat(64),
    grantEpoch: 1, authEpoch: epoch };
  const policy = { schemaVersion: 1, hostId, policyRevision: 1, mode: 'exclusive', hostEpoch: epoch.host,
    hostStatus: 'enabled', hostApproval: 'approved', exclusiveOwnerAccountId: accountId, issuedAt: 1000, expiresAt: 2000,
    members: [{ accountId, status: 'enabled', membershipEpoch: epoch.membership }], phoneGrants: [], subjectEpochs: [], revokedLoginSessions: [] };
  assert.deepEqual(p.parseHostPolicySnapshot(policy), policy);
  assert.deepEqual(p.parseHostPolicySnapshot({ ...policy, botHostGrants: [grant] }).botHostGrants, [grant]);
  assert.equal(p.parseHostPolicySnapshot({ ...policy, botHostGrants: [grant, grant] }), null);
  assert.equal(p.parseHostPolicySnapshot({ ...policy, botHostGrants: [grant], members: [] }), null);
  assert.equal(p.parseHostPolicySnapshot({ ...policy, botHostGrants: [grant], mode: 'shared', exclusiveOwnerAccountId: null }), null);
  assert.equal(p.parseHostPolicySnapshot({ ...policy, botHostGrants: [grant], hostEpoch: policy.hostEpoch + 1 }), null);
});

test('Node policy and app responses carry only the agreed scoped DSH coordinates', () => {
  assert.equal(p.parseBotDshEndpoint(endpoint), endpoint);
  for (const candidate of [endpoint.replace('host.example', 'HOST.example'), `${endpoint}?token=x`,
    endpoint.replace('host.example.ts.net', 'example.com'), endpoint.replace('host.example.ts.net', '127.0.0.1'),
    endpoint.replace(p.BOT_DSH_PATH, '/mobile/bot-v2'), endpoint.replace(p.BOT_DSH_PATH, '/mobile/v3')]) assert.equal(p.parseBotDshEndpoint(candidate), null);
  const dshHosts = [{ ...hostLabel, grantEpoch: 1, tailnetEndpoint: endpoint, tlsSpkiSha256B64: spki }];
  const policy = { accountId, status: 'enabled', permissions: { ...p.DEFAULT_BOT_ACCOUNT_PERMISSIONS, dshDispatch: true },
    allowedModels: [], defaultModel: null, quotas: p.DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1, dshHosts };
  assert.deepEqual(p.parseBotAccountPolicyEntry(policy), policy);
  assert.equal(p.parseBotAccountPolicyEntry({ ...policy, permissions: p.DEFAULT_BOT_ACCOUNT_PERMISSIONS }), null);
  assert.equal(p.parseBotAccountPolicyEntry({ ...policy, dshHosts: [...dshHosts, ...dshHosts] }), null);
  assert.equal(p.parseBotDshConnectionView({ botEnabled: true, hosts: [{ ...hostLabel, online: true, tailnetEndpoint: endpoint }] }), null);
  assert.deepEqual(p.parseBotDshConnectionView({ botEnabled: false, hosts: [] }), { botEnabled: false, hosts: [] });
  assert.equal(p.parseBotDshConnectionRequest({ action: 'toggle', botEnabled: true, accountId }), null);
  assert.equal(p.parseBotDshDispatches([{ hostId, hostName: 'Host', sessionId: 's_test', workspaceName: 'A', cwd: '/tmp' }]), null);
});

import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import { test } from 'node:test';
import * as p from '../src/index.ts';
import { newKey, trustKey, trustKeyset, verifyRaw } from './trust-fixtures.mjs';

const accountId = `acc_${'A'.repeat(22)}`;
const hostId = `h_${'a'.repeat(32)}`;
const nodeId = `bn_${'b'.repeat(32)}`;
const epoch = { account: 1, host: 2, membership: 3, node: 4 };
const nonce = 'A'.repeat(43);
const digest = '0'.repeat(64);
const opId = `op_${'A'.repeat(22)}`;
const sendReqId = `bot_${'1'.repeat(32)}`;

test('C02: paired bot-dsh-config-lease binds ordinary lease, bot, route, policy and methods', () => {
  const authority = newKey();
  const hostKey = newKey();
  const issuer = 'platform-fixture';
  const ordUnsigned = {
    schemaVersion: 1, purpose: 'bot-dsh-lease', issuer,
    audience: { kind: 'host', hostId }, kid: authority.kid,
    payload: {
      schemaVersion: 1, leaseId: `lease_${'A'.repeat(22)}`, accountId, hostId,
      hostPublicKey: hostKey.publicKey, nodeId, nodeKeyFingerprint: 'b'.repeat(64),
      authEpoch: epoch, botHostGrantEpoch: 1, policyRevision: 7, issuedAt: 1000, expiresAt: 25_000,
    },
  };
  const ordLease = { ...ordUnsigned, signature: sign(null, p.platformSigningBytes(ordUnsigned), authority.privateKey).toString('base64url') };
  const ordDigest = createHash('sha256').update(p.platformCanonicalJson(ordLease)).digest('hex');

  const cfgUnsigned = {
    schemaVersion: 1, purpose: 'bot-dsh-config-lease', issuer,
    audience: { kind: 'host', hostId }, kid: authority.kid,
    payload: {
      schemaVersion: 1, leaseId: `lease_${'Q'.repeat(22)}`, pairedLeaseId: ordLease.payload.leaseId,
      pairedLeaseDigest: ordDigest, accountId, nodeId, nodeKeyFingerprint: 'b'.repeat(64),
      botId: 'bot_1', hostId, hostPublicKey: hostKey.publicKey, route: 'ordinary',
      authEpoch: epoch, botHostGrantEpoch: 1, policyRevision: 7,
      allowedMethods: [...p.BOT_DSH_CONFIG_ORDINARY_METHODS], enforcementMode: 'mandatory',
      issuedAt: 1000, expiresAt: 24_000,
    },
  };
  const cfgLease = { ...cfgUnsigned, signature: sign(null, p.platformSigningBytes(cfgUnsigned), authority.privateKey).toString('base64url') };

  const keyset = trustKeyset(issuer, [trustKey(authority.publicKey)]);
  const time = { now: 1000, lastTrustedNow: 1000, trusted: true };
  assert.equal(p.verifyPlatformSigned(cfgLease, { purpose: 'bot-dsh-config-lease', issuer, audience: { kind: 'host', hostId }, keyset, time, verify: verifyRaw }).ok, true);
  assert.equal(p.verifyPlatformSigned(cfgLease, { purpose: 'bot-dsh-lease', issuer, audience: { kind: 'host', hostId }, keyset, time, verify: verifyRaw }).error, 'auth/purpose');

  assert.equal(p.parseBotDshConfigLeasePair({ schemaVersion: 1, lease: ordLease, configLease: cfgLease }) !== null, true);
  assert.equal(p.checkConfigLeaseMatchesOrdinary(ordLease, cfgLease, ordDigest), true);
  assert.equal(p.checkConfigLeaseMatchesOrdinary(ordLease, cfgLease, 'f'.repeat(64)), false);

  // Expiry later than ordinary lease is rejected even when configLease alone fits BOT_DSH_LEASE_MAX_MS.
  const laterCfg = { ...cfgUnsigned, payload: { ...cfgUnsigned.payload, expiresAt: 25_500 } };
  const laterSigned = { ...laterCfg, signature: sign(null, p.platformSigningBytes(laterCfg), authority.privateKey).toString('base64url') };
  assert.equal(p.parseBotDshConfigLeasePair({ schemaVersion: 1, lease: ordLease, configLease: laterSigned }), null);

  // Policy revision mismatch rejected.
  const driftCfg = { ...cfgUnsigned, payload: { ...cfgUnsigned.payload, policyRevision: 8 } };
  const driftSigned = { ...driftCfg, signature: sign(null, p.platformSigningBytes(driftCfg), authority.privateKey).toString('base64url') };
  assert.equal(p.parseBotDshConfigLeasePair({ schemaVersion: 1, lease: ordLease, configLease: driftSigned }), null);

  // Full offer includes config & configLease; proofs cover entire offer.
  const scopeDigest = p.botDshConfigScopeDigest({
    leaseId: cfgLease.payload.leaseId, pairedLeaseDigest: ordDigest, accountId, nodeId, botId: 'bot_1',
    hostId, route: 'ordinary', grantEpoch: 1, policyRevision: 7, authEpoch: epoch,
    allowedMethods: cfgLease.payload.allowedMethods, enforcementMode: 'mandatory',
  }, s => createHash('sha256').update(s).digest('hex'));
  const offer = { t: 'platform/bot-offer', schemaVersion: 1, lease: ordLease, connectionNonce: nonce,
    config: { capability: p.BOT_DSH_CONFIG, configLease: cfgLease, scopeDigest } };
  assert.deepEqual(p.parseBotDshOffer(offer), offer);
  assert.equal(p.isBotDshAccepted({ t: 'platform/bot-accepted', schemaVersion: 1, config: p.BOT_DSH_CONFIG }, false, false, true), true);
  assert.equal(p.isBotDshAccepted({ t: 'platform/bot-accepted', schemaVersion: 1 }, false, false, true), false);

  // Tampering with configLease changes offer digest.
  const offer2 = { ...offer, config: { ...offer.config, scopeDigest: 'c'.repeat(64) } };
  assert.notEqual(
    createHash('sha256').update(p.platformCanonicalJson(offer)).digest('hex'),
    createHash('sha256').update(p.platformCanonicalJson(offer2)).digest('hex'),
  );

  // Unknown method or extra fields rejected in lease request.
  assert.equal(p.parseBotDshConfigLeaseRequest({
    schemaVersion: 1, accountId, botId: 'bot_1', hostId, grantEpoch: 1, route: 'ordinary', requestedCaps: ['session/send'],
  }), null);
  assert.ok(p.parseBotDshConfigLeaseRequest({
    schemaVersion: 1, accountId, botId: 'bot_1', hostId, grantEpoch: 1, route: 'personal', requestedCaps: ['dispatch/catalog', 'dispatch/send'],
  }));
});

test('C02: exact dispatch-config RPC methods never fall back to legacy coord or private parsers', () => {
  for (const m of p.BOT_DISPATCH_CONFIG_RPC_METHODS) {
    assert.equal(p.isBotDispatchConfigMethod(m), true);
    assert.equal(p.isBotCoordMethod(m), false);
    assert.equal(p.isBotPrivateMethod(m), false);
  }
  // Invalid bot/dispatch/confirm must throw protocol/args-invalid, not hit coord parser.
  assert.throws(() => p.parseBotRpcArgs('bot/dispatch/confirm', { schemaVersion: 1, threadId: 'topic_a' }), e => e.code === 'protocol/args-invalid');
  assert.throws(() => p.parseBotRpcArgs('bot/dispatch/origin', { schemaVersion: 1, threadId: 'topic_a', operationId: opId, kind: 'bogus' }), e => e.code === 'protocol/args-invalid');
  assert.throws(() => p.parseBotRpcArgs('bot/private/lookup', { schemaVersion: 1, threadId: 'topic_a', namespace: 'confirm', operationId: 'bad' }), e => e.code === 'protocol/args-invalid');

  // Valid lookup for dispatch namespaces parses cleanly.
  assert.deepEqual(
    p.parseBotRpcArgs('bot/private/lookup', { schemaVersion: 1, threadId: 'topic_a', namespace: 'confirm', operationId: opId }),
    { schemaVersion: 1, threadId: 'topic_a', namespace: 'confirm', operationId: opId },
  );

  // Valid confirm parses cleanly.
  const confirmArgs = {
    schemaVersion: 1, threadId: 'topic_a', previewId: 'pv_4', confirmId: 'cf_8', operationId: opId,
    expectedRevision: 4, bindingDigest: digest, scope: 'session',
    choice: { provider: 'provider_a', model: 'model_b', effortMode: 'explicit', reasoningEffort: 'low' },
  };
  assert.deepEqual(p.parseBotRpcArgs('bot/dispatch/confirm', confirmArgs), confirmArgs);

  // Default mode rejects reasoningEffort field.
  assert.equal(p.checkDispatchModelChoice({ provider: 'a', model: 'b', effortMode: 'default', effectiveDefault: 'medium', reasoningEffort: 'low' }), false);
  assert.equal(p.checkDispatchModelChoice({ provider: 'a', model: 'b', effortMode: 'default', effectiveDefault: 'medium' }), true);
  assert.equal(p.checkDispatchModelChoice({ provider: 'a', model: 'b', effortMode: 'unsupported' }), true);

  // Dismiss requires exactly one of previewId or originRef.
  assert.equal(p.parseBotDispatchConfigRpcArgs('bot/dispatch/dismiss', { schemaVersion: 1, threadId: 'topic_a', operationId: opId, expectedRevision: 1, previewId: 'pv_1', originRef: 'og_1' }), null);
  assert.ok(p.parseBotDispatchConfigRpcArgs('bot/dispatch/dismiss', { schemaVersion: 1, threadId: 'topic_a', operationId: opId, expectedRevision: 1, originRef: 'og_1' }));

  // Personal preview requires humanSource & executeBy; ordinary rejects them.
  const basePreview = {
    previewId: 'pv_1', originRef: 'og_1',
    source: { threadId: 'topic_a', requestId: 'r1', turnId: 't1', sourceMessageId: 'user:t1', sourceKind: 'user', sourceRevision: 1 },
    confirmId: 'cf_1', hostName: 'Mac', workspaceName: 'Repo',
    instruction: '  keep leading space\nand newline  ', instructionDigest: digest,
    catalog: {
      catalogRevision: digest, configRevision: digest, origin: 'host_default', partial: false, busy: false, expiresAt: 5000,
      models: [{ provider: 'p', model: 'm', name: 'M', efforts: ['low', 'high'], defaultEffort: 'low', effortSupport: 'selectable' }],
      selected: { provider: 'p', model: 'm', effortMode: 'default', effectiveDefault: 'low' },
    },
    choice: { provider: 'p', model: 'm', effortMode: 'explicit', reasoningEffort: 'high' },
    scope: 'session', revision: 1, bindingDigest: digest, expiresAt: 5000, ready: true,
  };
  assert.ok(p.parseBotDispatchConfigResult('bot/dispatch/revise', { schemaVersion: 1, preview: { ...basePreview, target: { hostId, workspaceId: 'w1', route: 'ordinary', mode: 'create' } } }));
  assert.equal(p.parseBotDispatchConfigResult('bot/dispatch/revise', {
    schemaVersion: 1,
    preview: { ...basePreview, target: { hostId, workspaceId: 'w1', route: 'personal', mode: 'create' } },
  }), null);
  assert.ok(p.parseBotDispatchConfigResult('bot/dispatch/revise', {
    schemaVersion: 1,
    preview: {
      ...basePreview, target: { hostId, workspaceId: 'w1', route: 'personal', mode: 'create' },
      executeBy: 5000,
      humanSource: { threadId: 'topic_a', turnId: 't1', userMessageId: 'u1', textDigest: digest, origin: 'user_message', revision: 1 },
    },
  }));

  // Task WireTask invariants: succeeded requires accepted + matched + runId + evidenceRef.
  const baseTask = {
    dispatchId: 'dp_1', attemptId: 'att_1', sendRequestId: sendReqId,
    source: basePreview.source,
    target: { hostId, workspaceId: 'w1', route: 'ordinary', mode: 'create' },
    boundSessionId: 's_1', runId: 'run_1', revision: 2, title: 'Task',
    hostName: 'Mac', workspaceName: 'Repo', origin: 'host_default',
    statusText: '完成', actualTruncated: false,
    requested: basePreview.choice, applied: basePreview.choice,
    verification: 'matched', delivery: 'accepted', result: 'succeeded',
    freshness: 'current', updatedAt: 2000, verifiedAt: 2000, evidenceRef: 'ev_1',
    files: [{ ref: 'f_1', name: 'out.md' }], canOpenWorkbench: true,
  };
  assert.ok(p.parseBotDispatchConfigResult('bot/dispatch/inspect', { schemaVersion: 1, task: baseTask }));
  assert.equal(p.parseBotDispatchConfigResult('bot/dispatch/inspect', { schemaVersion: 1, task: { ...baseTask, verification: 'pending' } }), null);
  assert.equal(p.parseBotDispatchConfigResult('bot/dispatch/inspect', { schemaVersion: 1, task: { ...baseTask, evidenceRef: undefined } }), null);

  // `bot/private/changed` kind='task' validates strictly.
  assert.equal(p.isBotDispatchTaskChanged({ schemaVersion: 1, t: 'bot/private/changed', threadId: 'topic_a', kind: 'task', id: 'att_1', revision: 3 }), true);
  assert.equal(p.isBotDispatchTaskChanged({ schemaVersion: 1, t: 'bot/private/changed', threadId: 'topic_a', kind: 'task', id: 'att_1', revision: 3, extra: 1 }), false);

  // Bridge dispatch/send enforces cursor for personal and boundConfigRevision for create.
  const bound = {
    dispatchId: 'dp_1', attemptId: 'att_1', sendRequestId: sendReqId,
    target: { hostId, workspaceId: 'w1', route: 'personal', mode: 'create' },
    choice: basePreview.choice, catalogRevision: digest, configRevision: digest,
    instructionDigest: digest, bindingDigest: digest, executeBy: 9000, originRevision: 1, sourceRevision: 1,
  };
  assert.equal(p.parseDshConfigSendArgs({ schemaVersion: 1, bound, sessionId: 's_1', text: 'hi' }), null);
  assert.ok(p.parseDshConfigSendArgs({ schemaVersion: 1, bound, sessionId: 's_1', text: 'hi', cursor: 'cur_1', boundConfigRevision: digest }));
});

test('C02: host policy botHostGrants carries optional configPolicy strictly', () => {
  const grant = {
    accountId, nodeId, nodePublicKey: newKey().publicKey, nodeKeyFingerprint: 'b'.repeat(64),
    grantEpoch: 1, authEpoch: epoch, configPolicy: { mandatory: true, revision: 2 },
  };
  const policy = {
    schemaVersion: 1, hostId, policyRevision: 1, mode: 'exclusive', hostEpoch: epoch.host,
    hostStatus: 'enabled', hostApproval: 'approved', exclusiveOwnerAccountId: accountId,
    issuedAt: 1000, expiresAt: 2000,
    members: [{ accountId, status: 'enabled', membershipEpoch: epoch.membership }],
    phoneGrants: [], subjectEpochs: [], revokedLoginSessions: [], botHostGrants: [grant],
  };
  assert.deepEqual(p.parseHostPolicySnapshot(policy).botHostGrants[0].configPolicy, { mandatory: true, revision: 2 });
  assert.equal(p.parseHostPolicySnapshot({ ...policy, botHostGrants: [{ ...grant, configPolicy: { mandatory: true, revision: 0 } }] }), null);
});

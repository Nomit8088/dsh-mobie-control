import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import test from 'node:test';
import {
  UPGRADE_AGENT_PULL_PATH, UPGRADE_AGENT_REGISTER_PATH, UPGRADE_CAPABILITIES, CAP_UPGRADE_OBSERVATION,
  isBotUpgradeCompatible, parseUpgradeAgentAccept, parseUpgradeAgentChallengeRequest, parseUpgradeAgentPull,
  parseUpgradeAgentPullResult, parseUpgradeAgentRegister, parseUpgradeAgentReport, classifyUpgradeAgentReport, parseBotUpgradeIntent,
  platformCanonicalJson, upgradeAgentAcceptPath, upgradeAgentProofPurpose, upgradeAgentProofSigningBytes,
  upgradeAgentReportPath, upgradeAgentResultDigest, verifyUpgradeAgentProof,
} from '../src/index.ts';

const sha = data => createHash('sha256').update(data).digest('hex');
const key = generateKeyPairSync('ed25519');
const publicKey = key.publicKey.export({ format: 'jwk' }).x;
const identity = { executorId: `uag_${'A'.repeat(22)}`, targetId: `bn_${'a'.repeat(32)}` };
const image = hex => `ghcr.io/test/bot@sha256:${hex.repeat(64)}`;
const pull = { currentReference: image('1'), currentVersion: '1.0.0', buildReference: `sha256:${'a'.repeat(64)}` };
const accept = { ...identity, operationId: `uop_${'A'.repeat(22)}`, releaseId: 'release_bot', expectedAuthEpoch: 3,
  targetVersion: '1.0.1', targetReference: image('2'), targetSha256: '2'.repeat(64) };
const payload = { ...accept, ...pull, targetProduct: 'bot-runtime', issuedAt: 1000, expiresAt: 901000 };
const manifest = { v: 'dshmobile/release-manifest/v1', product: 'bot-runtime', target: 'linux-amd64',
  version: accept.targetVersion, reference: accept.targetReference, sha256: accept.targetSha256,
  compatibility: { protocol: 'bot/v1', capabilities: ['tasks'], minDatabaseVersion: 2 },
  issuedAt: 1000, expiresAt: 901000, sig: { alg: 'Ed25519', sig: 'A'.repeat(86) } };

function verifyRaw(raw, bytes, sig) {
  const jwk = { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(raw).toString('base64url') };
  return verify(null, bytes, createPublicKey({ key: jwk, format: 'jwk' }), sig);
}

test('agent proof binds method, path, purpose, node, identity, digest and current build in the GET challenge', () => {
  const register = { ...identity, publicKey };
  assert.deepEqual(parseUpgradeAgentRegister(register), register);
  assert.equal(parseUpgradeAgentRegister({ ...register, publicKey: publicKey + '=' }), null);
  for (const [path, purpose] of [[UPGRADE_AGENT_REGISTER_PATH, 'upgrade-agent-register'],
    [UPGRADE_AGENT_PULL_PATH, 'upgrade-agent-control'], [upgradeAgentAcceptPath(accept.operationId), 'upgrade-agent-control'],
    [upgradeAgentReportPath(accept.operationId), 'upgrade-agent-report']]) {
    assert.equal(upgradeAgentProofPurpose(path), purpose);
    assert.equal(upgradeAgentProofPurpose(path + '/'), null);
    const get = path === UPGRADE_AGENT_PULL_PATH;
    const request = { ...identity, path, bodyDigest: sha(get ? '' : '{}'), pull: get ? pull : null,
      publicKey: path === UPGRADE_AGENT_REGISTER_PATH ? publicKey : null };
    assert.deepEqual(parseUpgradeAgentChallengeRequest(request), request);
    assert.equal(parseUpgradeAgentChallengeRequest({ ...request, pull: get ? null : pull }), null);
    const challenge = { ...request, schemaVersion: 1, challengeId: `ch_${'A'.repeat(22)}`, nonce: 'A'.repeat(43),
      origin: 'https://example.com', platformId: 'fixture', method: get ? 'GET' : 'POST', purpose, issuedAt: 1000, expiresAt: 61000 };
    const bytes = upgradeAgentProofSigningBytes(challenge);
    assert.equal(Buffer.from(bytes).toString(), `DSHMOBILE-UPGRADE-AGENT-PROOF-V1\n${platformCanonicalJson(challenge)}`);
    const proof = { challenge, signature: sign(null, bytes, key.privateKey).toString('base64url') };
    const ctx = { expectedChallenge: challenge, publicKey, now: 1000, verify: verifyRaw };
    assert.equal(verifyUpgradeAgentProof(proof, ctx), true);
    for (const change of [{ now: 999 }, { now: 61000 }, { now: NaN }, { publicKey: 'A'.repeat(43) },
      { verify: async () => true }, { verify() { throw Error(); } }]) {
      assert.equal(verifyUpgradeAgentProof(proof, { ...ctx, ...change }), false);
    }
    for (const change of [{ method: get ? 'POST' : 'GET' }, { expiresAt: 61001 }, { purpose: 'bot-node-control' },
      { origin: 'https://other.example.com' }, { targetId: `bn_${'b'.repeat(32)}` }, { bodyDigest: sha('other') },
      { executorId: `uag_${'B'.repeat(21)}A` }, { path: `${path}?other=1` }, { pull: { ...pull, currentReference: image('3') } }]) {
      const altered = { ...challenge, ...change };
      assert.equal(verifyUpgradeAgentProof({ ...proof, challenge: altered }, { ...ctx, expectedChallenge: altered }), false);
      assert.equal(verifyUpgradeAgentProof(proof, { ...ctx, expectedChallenge: altered }), false);
    }
  }
});

test('pull and acceptance reject floating tags, cross-product references and conflicting cancellation', () => {
  assert.deepEqual(parseUpgradeAgentPull(pull), pull);
  assert.deepEqual(parseUpgradeAgentAccept(accept), accept);
  assert.equal(parseUpgradeAgentAccept({ ...accept, targetSha256: 'b'.repeat(64) }), null);
  assert.deepEqual(parseBotUpgradeIntent(payload), payload);
  for (const change of [{ targetReference: 'ghcr.io/test/bot:latest' }, { targetProduct: 'bridge' }, { currentVersion: '1.0.1' },
    { expectedAuthEpoch: -1 }, { currentReference: image('2') }, { buildReference: image('3') }, { expiresAt: 901001 },
    { targetVersion: '1.0.01' }, { operationId: 'uop_bad' }, { extra: true }]) {
    assert.equal(parseBotUpgradeIntent({ ...payload, ...change }), null);
  }
  const intent = { schemaVersion: 1, purpose: 'bot-upgrade-intent', issuer: 'fixture', kid: 'a'.repeat(64), payload, signature: 'A'.repeat(86) };
  for (const result of [{ intent, manifest, cancel: null }, { intent: null, manifest: null, cancel: accept },
    { intent: null, manifest: null, cancel: null }]) assert.deepEqual(parseUpgradeAgentPullResult(result), result);
  for (const bad of [{ intent, manifest, cancel: accept }, { intent: null, manifest, cancel: null },
    { intent, manifest: { ...manifest, version: '1.0.2' }, cancel: null }, { intent, manifest: null, cancel: null }]) {
    assert.equal(parseUpgradeAgentPullResult(bad), null);
  }
});

test('Bot upgrade compatibility fails closed for missing observation, busy state, capabilities or database floor', () => {
  const observation = { capability: CAP_UPGRADE_OBSERVATION, actualReference: pull.buildReference, health: 'healthy',
    busy: false, busyReasons: [], upgradeCapabilities: UPGRADE_CAPABILITIES['bot-runtime'], protocol: 'bot/v1',
    capabilities: ['tasks', 'sync'], databaseVersion: 2 };
  assert.equal(isBotUpgradeCompatible(manifest, observation), true);
  assert.equal(isBotUpgradeCompatible(manifest, null), false);
  for (const change of [{ actualReference: null }, { health: 'degraded' }, { busy: null }, { busy: true, busyReasons: ['chat'] },
    { upgradeCapabilities: ['upgrade/v1/drain'] }, { protocol: 'bot/v2' }, { capabilities: [] }, { databaseVersion: null }, { databaseVersion: 1 }]) {
    assert.equal(isBotUpgradeCompatible(manifest, { ...observation, ...change }), false);
  }
});

test('heartbeats, cancellation and terminal reports require consistent execution and recovery evidence', () => {
  const report = { ...accept, phase: 'draining', seq: 1, reportedAt: 2000, executionStarted: false, actualVersion: null,
    actualReference: null, buildReference: null, health: 'unknown', rollbackReference: null, rollbackEvidence: null,
    resultDigest: null, errorCode: null };
  const running = { ...report, phase: 'running', executionStarted: true, rollbackReference: 'rp_123' };
  const done = { ...running, phase: 'reconciled', health: 'healthy', actualVersion: accept.targetVersion,
    actualReference: accept.targetReference, buildReference: `sha256:${'d'.repeat(64)}` };
  done.resultDigest = upgradeAgentResultDigest(done);
  assert.equal(done.resultDigest, sha(platformCanonicalJson({ ...done, resultDigest: null })));
  for (const phase of ['cancelled', 'failed', 'draining']) {
    const clean = { ...report, phase, errorCode: phase === 'failed' ? 'upgrade/busy' : null };
    assert.deepEqual(classifyUpgradeAgentReport(clean), { report: clean, conflict: false });
    for (const change of [{ actualVersion: done.actualVersion }, { actualReference: done.actualReference },
      { buildReference: done.buildReference }, { health: 'healthy' }, { health: 'degraded' }, { health: 'unhealthy' },
      { actualVersion: pull.currentVersion, actualReference: pull.currentReference, buildReference: pull.buildReference },
      { executionStarted: true }, { rollbackReference: 'rp_123' }, { rollbackEvidence: 'verified' },
      { resultDigest: done.resultDigest }, { errorCode: 'upgrade/disconnected' }, { errorCode: clean.errorCode ? null : 'upgrade/busy' }]) {
      const inconsistent = { ...clean, ...change };
      assert.equal(parseUpgradeAgentReport(inconsistent), null);
      assert.deepEqual(classifyUpgradeAgentReport(inconsistent), { report: inconsistent, conflict: true });
    }
    for (const change of [{ seq: 0 }, { actualReference: 'other:latest' }, { health: 'ok' }, { extra: true }]) {
      assert.equal(classifyUpgradeAgentReport({ ...clean, ...change }), null);
    }
  }
  const rollback = { ...done, phase: 'rolled-back', actualVersion: pull.currentVersion, actualReference: pull.currentReference,
    buildReference: pull.buildReference, rollbackEvidence: 'verified', errorCode: 'upgrade/rolled-back' };
  rollback.resultDigest = upgradeAgentResultDigest(rollback);
  for (const valid of [report, running, { ...running, phase: 'verifying' }, { ...report, phase: 'cancelled' }, done, rollback,
    { ...report, phase: 'failed', errorCode: 'upgrade/busy' }, { ...report, phase: 'failed', errorCode: 'upgrade/busy-or-changed' },
    { ...running, phase: 'unknown', errorCode: 'upgrade/disconnected' }]) {
    assert.deepEqual(parseUpgradeAgentReport(valid), valid);
  }
  for (const bad of [{ ...report, seq: 0 }, { ...running, phase: 'cancelled' }, { ...running, rollbackReference: null },
    { ...report, phase: 'cancelled', rollbackReference: 'rp_123' }, { ...running, rollbackReference: 'path' },
    { ...running, resultDigest: done.resultDigest },
    { ...done, resultDigest: null }, { ...done, buildReference: null }, { ...done, health: 'unknown' },
    { ...rollback, rollbackEvidence: null }, { ...report, phase: 'resolved' }, { ...report, phase: 'unknown' }]) {
    assert.equal(parseUpgradeAgentReport(bad), null);
  }
});

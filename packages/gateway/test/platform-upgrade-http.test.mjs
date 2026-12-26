import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import {
  BOT_NODE_IDENTITY_HEADER, BOT_NODE_PROOF_HEADER, CAP_UPGRADE_OBSERVATION, PLATFORM_BOT_NODE_CHALLENGES_PATH,
  PLATFORM_BOT_NODE_OBSERVATION_PATH, PLATFORM_BOT_NODE_REGISTER_PATH, RELEASE_MANIFEST_VERSION,
  UPGRADE_AGENT_CHALLENGE_PATH, UPGRADE_AGENT_PROOF_HEADER, UPGRADE_AGENT_PULL_PATH, UPGRADE_AGENT_REGISTER_PATH,
  UPGRADE_CAPABILITIES, botNodeHttpProofSigningBytes, parseUpgradeAgentPullResult, platformCanonicalJson,
  releaseManifestContext, upgradeAgentAcceptPath, upgradeAgentProofSigningBytes, upgradeAgentReportPath, upgradeAgentResultDigest,
} from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { ed25519Fingerprint } from '../src/platform-signing.ts';
import { upgradeFixture } from './upgrade-fixture.mjs';

const api = '/api/v1/admin/upgrades';
const repo = 'registry.example.org/cetus/bot';
const current = { currentVersion: '1.0.0', currentReference: `${repo}@sha256:${'1'.repeat(64)}`, buildReference: `sha256:${'2'.repeat(64)}` };
const encode = data => Buffer.from(platformCanonicalJson(data)).toString('base64url');
const raw = key => createPublicKey(key).export({ format: 'jwk' }).x;
const ok = (response, status = 200) => {
  assert.equal(response.status, status, response.text.slice(-500));
  return response.json;
};

async function setup(t) {
  const offline = generateKeyPairSync('ed25519').privateKey;
  const base = Date.now();
  let now = base;
  const f = await upgradeFixture({ releasePublicKey: raw(offline), botRepositories: [repo],
    clock: { wall: () => now, monotonic: () => now - base } });
  t.after(f.close);
  const { admin, password, send, nodeId, nodeKey } = f;
  const key = generateKeyPairSync('ed25519').privateKey;
  const executorId = platformId('uag_');
  const registration = { executorId, targetId: nodeId, publicKey: raw(key) };
  const binding = { agentId: executorId, nodeId, fingerprint: ed25519Fingerprint(raw(key)), password };
  async function challenge(path, body, override = {}) {
    return send(UPGRADE_AGENT_CHALLENGE_PATH, { path, executorId, targetId: nodeId,
      publicKey: path === UPGRADE_AGENT_REGISTER_PATH ? raw(key) : null, pull: path === UPGRADE_AGENT_PULL_PATH ? current : null,
      bodyDigest: sha256(body === undefined ? '' : platformCanonicalJson(body)), ...override });
  }
  function prove(challenge, body, signer = key, path = challenge.path) {
    const signature = sign(null, upgradeAgentProofSigningBytes(challenge), signer).toString('base64url');
    return send(path, body, { [UPGRADE_AGENT_PROOF_HEADER]: encode({ challenge, signature }) });
  }
  const agent = async (path, body) => prove(ok(await challenge(path, body), 201), body);
  async function node(path, body) {
    const publicKey = path === PLATFORM_BOT_NODE_REGISTER_PATH ? raw(nodeKey) : null;
    const keyFingerprint = ed25519Fingerprint(raw(nodeKey));
    const challenge = ok(await send(PLATFORM_BOT_NODE_CHALLENGES_PATH, { nodeId, path, publicKey, bodyDigest: sha256(platformCanonicalJson(body)) }), 201);
    const unsigned = { schemaVersion: 1, purpose: 'bot-node-http-proof', issuer: nodeId, audience: challenge.audience,
      kid: keyFingerprint, payload: { schemaVersion: 1, challenge, keyFingerprint } };
    const signature = sign(null, botNodeHttpProofSigningBytes(unsigned), nodeKey).toString('base64url');
    return send(path, body, { [BOT_NODE_IDENTITY_HEADER]: encode({ nodeId, publicKey }), [BOT_NODE_PROOF_HEADER]: encode({ ...unsigned, signature }) });
  }
  async function observe(actualReference = current.buildReference, busy = false) {
    now++;
    ok(await node(PLATFORM_BOT_NODE_OBSERVATION_PATH, { capability: CAP_UPGRADE_OBSERVATION, protocol: 'bot/v1', capabilities: [],
      databaseVersion: 4, actualReference, health: 'healthy', busy, busyReasons: busy ? ['chat'] : [], upgradeCapabilities: UPGRADE_CAPABILITIES['bot-runtime'] }));
  }
  async function ready() {
    ok(await agent(UPGRADE_AGENT_REGISTER_PATH, registration));
    ok(await admin(`${api}/agents/approve`, binding));
    await observe();
    assert.equal(ok(await agent(UPGRADE_AGENT_PULL_PATH)).intent, null);
    const sha256 = '3'.repeat(64);
    const data = { v: RELEASE_MANIFEST_VERSION, product: 'bot-runtime', version: '1.1.0', compatibility: { protocol: 'bot/v1', capabilities: [], minDatabaseVersion: 2 },
      target: 'linux-amd64', reference: `${repo}@sha256:${sha256}`, sha256, issuedAt: now - 1, expiresAt: now + 3600000 };
    const sig = sign(null, releaseManifestContext(data), offline).toString('base64url');
    const { releaseId } = await f.publish({ ...data, sig: { alg: 'Ed25519', sig } });
    return { targetProduct: data.product, targetId: nodeId, releaseId };
  }
  async function queue(target) {
    const { operationId, confirmationDigest } = ok(await admin(`${api}/preflight`, target));
    const confirmed = ok(await admin(api, { ...target, operationId, confirmationDigest, password }));
    assert.equal(confirmed.phase, 'queued');
    const pulled = parseUpgradeAgentPullResult(ok(await agent(UPGRADE_AGENT_PULL_PATH)));
    assert.equal(pulled?.intent?.payload.operationId, operationId);
    const { executorId, targetId, releaseId, expectedAuthEpoch, targetVersion, targetReference, targetSha256 } = pulled.intent.payload;
    return { operationId, executorId, targetId, releaseId, expectedAuthEpoch, targetVersion, targetReference, targetSha256 };
  }
  function report(input, phase, seq, extra) {
    const body = { ...input, phase, seq, reportedAt: now,
      executionStarted: false, actualVersion: null, actualReference: null, buildReference: null, health: 'unknown',
      rollbackReference: null, rollbackEvidence: null, resultDigest: null, errorCode: null, ...extra };
    if (phase === 'reconciled' || phase === 'rolled-back') body.resultDigest = upgradeAgentResultDigest(body);
    return agent(upgradeAgentReportPath(input.operationId), body);
  }
  return { ...f, challenge, prove, agent, node, observe, binding, registration, ready, queue, report, advance(ms) { now += ms; } };
}

test('upgrade HTTP isolates Web sessions and one-shot proofs, including pending, expired, cross-target and revoked identities', async t => {
  const f = await setup(t);
  const { admin, challenge, prove, registration, binding } = f;
  const invite = ok(await admin('/api/v1/admin/users', { username: 'upgrade.user', displayName: 'Reader', role: 'user', operationId: platformId('op_') }), 201);
  const user = await f.login('upgrade.user', invite.token);
  for (const path of [api, `${api}/agents`, `${api}/${platformId('uop_')}`]) ok(await user(path), 403);
  for (const suffix of ['', '/preflight', '/agents/approve', '/agents/revoke', `/${platformId('uop_')}/resolve`, `/${platformId('uop_')}/cancel`]) {
    ok(await user(api + suffix, {}), 403);
    ok(await admin(api + suffix, {}, { Origin: `${f.origin}/` }), 403);
    ok(await admin(api + suffix, {}, { 'X-CSRF-Token': '' }), 403);
  }
  ok(await f.send(api), 401);
  ok(await admin(api, undefined, { Authorization: 'Bearer invalid' }), 403);
  const register = UPGRADE_AGENT_REGISTER_PATH;
  const issue = ok(await challenge(register, registration), 201);
  ok(await admin(register, registration), 403);
  ok(await f.send(register, registration), 401);
  ok(await prove(issue, registration, f.nodeKey), 401);
  ok(await prove(issue, { ...registration, targetId: `bn_${'9'.repeat(32)}` }), 401);
  assert.equal(ok(await prove(issue, registration)).status, 'pending');
  assert.equal(ok(await prove(issue, registration), 401).error, 'auth/replay');
  ok(await challenge(UPGRADE_AGENT_PULL_PATH), 403);
  const agents = ok(await admin(`${api}/agents`));
  assert.equal(agents[0].fingerprint, binding.fingerprint);
  assert.equal(agents[0].publicKey, undefined);
  ok(await admin(`${api}/agents/approve`, binding));
  const pull = UPGRADE_AGENT_PULL_PATH;
  const mixed = { ...registration, executorId: platformId('uag_') };
  const mismatch = ok(await challenge(register, mixed), 201);
  ok(await prove(mismatch, mixed), 400);
  assert.equal(ok(await prove(mismatch, mixed), 401).error, 'auth/replay');
  ok(await challenge(pull, undefined, { targetId: `bn_${'9'.repeat(32)}` }), 403);
  const expired = ok(await challenge(pull), 201);
  f.advance(expired.expiresAt - expired.issuedAt + 1);
  ok(await prove(expired), 401);
  const revoked = ok(await challenge(pull), 201);
  ok(await admin(`${api}/agents/revoke`, binding));
  ok(await prove(revoked), 403);
  ok(await challenge(pull), 403);
});

test('upgrade HTTP checks live generation on consumption and rejects a stale preflight after busy → idle', async t => {
  const f = await setup(t);
  const target = await f.ready();
  const { operationId, confirmationDigest } = ok(await f.admin(`${api}/preflight`, target));
  const confirm = { ...target, operationId, confirmationDigest, password: f.password };
  const wrong = 'WrongUpgradePass123!';
  assert.deepEqual(ok(await f.admin(api, { ...confirm, password: wrong }), 401), { error: 'auth/invalid' });
  assert.ok(!(await f.admin('/api/v1/admin/audit')).text.includes(wrong));
  ok(await f.admin(api, { ...confirm, confirmationDigest: '0'.repeat(64) }), 409);
  await f.observe(undefined, true);
  await f.observe();
  ok(await f.admin(api, confirm), 409);
  assert.equal(ok(await f.admin(`${api}/${operationId}/cancel`, {})).phase, 'cancelled');
  const stale = ok(await f.challenge(UPGRADE_AGENT_PULL_PATH), 201);
  ok(await f.admin('/api/v1/admin/bot-operations', { type: 'bot.node.approval.set', nodeId: f.nodeId,
    operationId: platformId('op_'), expectedRevision: 1, approved: true }), 202);
  ok(await f.prove(stale), 403);
  ok(await f.challenge(UPGRADE_AGENT_PULL_PATH), 403);
});

test('concurrent Web preflights create one operation, and pull/cancel never free an unacknowledged delivery', async t => {
  const f = await setup(t);
  const target = await f.ready();
  const page = async () => {
    const response = await f.admin('/console/upgrades');
    assert.equal(response.status, 200);
    assert(!response.text.includes(f.password));
    return response.text;
  };
  assert.match(await page(), /action="\/api\/v1\/admin\/upgrades\/preflight"/);
  const results = await Promise.all(Array.from({ length: 4 }, () => f.admin(`${api}/preflight`, target)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409, 409, 409]);
  const { operationId, confirmationDigest } = ok(results.find(r => r.status === 200));
  const preview = await page();
  assert(preview.includes(confirmationDigest) && preview.includes(operationId));
  const body = { ...target, operationId, confirmationDigest, password: f.password };
  const confirmed = await Promise.all([f.admin(api, body), f.admin(api, body)]);
  for (const response of confirmed) assert.equal(ok(response).phase, 'queued');
  const detail = `${api}/${operationId}`;
  const challenge = ok(await f.challenge(UPGRADE_AGENT_PULL_PATH), 201);
  const [pull, cancel] = await Promise.all([f.prove(challenge), f.admin(`${detail}/cancel`, {})]);
  const delivered = ok(pull).intent;
  assert.equal(ok(cancel).phase, delivered ? 'cancel-requested' : 'cancelled');
  assert.equal(ok(await f.agent(UPGRADE_AGENT_PULL_PATH)).intent, null);
  assert.equal(ok(await f.admin(detail)).events.filter(e => e.detail === 'intent-delivered').length, delivered ? 1 : 0);
});

test('accept racing cancellation has a single winner before draining', async t => {
  const f = await setup(t);
  const input = await f.queue(await f.ready());
  const detail = `${api}/${input.operationId}`;
  const challenge = ok(await f.challenge(upgradeAgentAcceptPath(input.operationId), input), 201);
  const [cancel, accept] = await Promise.all([f.admin(`${detail}/cancel`, {}), f.prove(challenge, input)]);
  const phase = ok(accept).phase;
  if (phase === 'accepted') {
    ok(cancel, 409);
    assert.equal(ok(await f.report(input, 'draining', 1)).phase, 'draining');
    ok(await f.report(input, 'cancelled', 2), 409);
  } else {
    assert.equal(phase, 'cancel-requested');
    assert.equal(ok(cancel).phase, phase);
    ok(await f.report(input, 'draining', 1), 409);
    assert.equal(ok(await f.report(input, 'cancelled', 1)).phase, 'cancelled');
  }
});

test('upgrade HTTP distinguishes delivered cancellation, timeout on restart and manual resolution with evidence', async t => {
  const f = await setup(t);
  const target = await f.ready();
  const first = await f.queue(target);
  assert.equal(ok(await f.admin(`${api}/${first.operationId}/cancel`, {})).phase, 'cancel-requested');
  assert.deepEqual(ok(await f.agent(UPGRADE_AGENT_PULL_PATH)).cancel, first);
  assert.equal(ok(await f.agent(upgradeAgentAcceptPath(first.operationId), first)).phase, 'cancel-requested');
  assert.equal(ok(await f.report(first, 'cancelled', 1)).phase, 'cancelled');
  const second = await f.queue(target);
  const detail = `${api}/${second.operationId}`;
  ok(await f.agent(upgradeAgentAcceptPath(second.operationId), second));
  f.advance(600001);
  await f.restart();
  assert.equal(ok(await f.admin(detail)).phase, 'unknown');
  await f.observe();
  const evidence = { password: f.password, observedVersion: current.currentVersion, observedReference: current.buildReference,
    note: 'Verified original container and database on host', evidenceDigest: '9'.repeat(64) };
  ok(await f.admin(`${detail}/resolve`, { ...evidence, note: ' ' }), 400);
  ok(await f.admin(`${detail}/resolve`, { ...evidence, evidenceDigest: '' }), 400);
  ok(await f.admin(`${detail}/resolve`, { ...evidence, observedVersion: '9.9.9' }), 409);
  ok(await f.admin(`${detail}/resolve`, { ...evidence, password: 'InvalidPassword123!' }), 401);
  assert.equal(ok(await f.admin(`${detail}/resolve`, evidence)).phase, 'resolved');
  const resolved = ok(await f.admin(detail));
  assert.equal(resolved.events.at(-1).phase, 'resolved');
  assert.equal(resolved.evidenceDigest, evidence.evidenceDigest);
  assert.equal(resolved.node.hostContact, 'online');
});

for (const phase of ['cancelled', 'failed']) test(`signed ${phase} with target evidence stays locked until manual resolution`, async t => {
  const f = await setup(t);
  const target = await f.ready();
  const input = await f.queue(target);
  const detail = `${api}/${input.operationId}`;
  const cancelled = phase === 'cancelled';
  if (cancelled) assert.equal(ok(await f.admin(`${detail}/cancel`, {})).phase, 'cancel-requested');
  else {
    ok(await f.agent(upgradeAgentAcceptPath(input.operationId), input));
    ok(await f.report(input, 'draining', 1));
  }
  const seq = cancelled ? 1 : 2;
  const clean = { errorCode: cancelled ? null : 'upgrade/busy' };
  const facts = { ...clean, actualVersion: input.targetVersion, actualReference: input.targetReference,
    buildReference: `sha256:${'7'.repeat(64)}`, health: 'healthy' };
  ok(await f.report(input, phase, seq, { ...facts, actualReference: 'invalid:latest' }), 400);
  assert.equal(ok(await f.admin(detail)).phase, cancelled ? 'cancel-requested' : 'draining');
  assert.equal(ok(await f.report(input, phase, seq, facts)).phase, 'unknown');
  const frozen = ok(await f.admin(detail));
  assert.equal(frozen.errorCode, 'upgrade/evidence-mismatch');
  const evidence = JSON.parse(frozen.events.at(-1).detail);
  assert.equal(evidence.phase, phase);
  assert.equal(evidence.executionStarted, false);
  assert.equal(evidence.rollbackReference, null);
  for (const [field, value] of Object.entries(facts)) assert.equal(evidence[field], value);
  assert.equal(frozen.evidenceDigest, evidence.digest);
  ok(await f.admin(`${api}/preflight`, target), 409);
  await f.restart();
  ok(await f.report(input, phase, seq + 1, clean), 409);
  await f.observe();
  ok(await f.admin(`${api}/preflight`, target), 409);
  const resolution = { password: f.password, observedVersion: current.currentVersion, observedReference: current.buildReference,
    note: 'Checked original image and volume after stopping the agent', evidenceDigest: '9'.repeat(64) };
  assert.equal(ok(await f.admin(`${detail}/resolve`, resolution)).phase, 'resolved');
  assert.equal(ok(await f.admin(`${api}/preflight`, target)).phase, 'awaiting-confirmation');
});

test('signed busy abort while draining explicitly reports no execution and releases the target', async t => {
  const f = await setup(t);
  const target = await f.ready();
  const input = await f.queue(target);
  ok(await f.agent(upgradeAgentAcceptPath(input.operationId), input));
  ok(await f.report(input, 'draining', 1));
  assert.equal(ok(await f.report(input, 'failed', 2, { errorCode: 'upgrade/busy' })).phase, 'failed');
  assert.equal(ok(await f.admin(`${api}/preflight`, target)).phase, 'awaiting-confirmation');
});

for (const phase of ['reconciled', 'rolled-back']) test(`upgrade HTTP cross-checks ${phase} with fresh signed Bot evidence`, async t => {
  const f = await setup(t);
  const input = await f.queue(await f.ready());
  const accept = upgradeAgentAcceptPath(input.operationId);
  const challenge = ok(await f.challenge(accept, input), 201);
  ok(await f.prove(challenge, input, undefined, upgradeAgentAcceptPath(platformId('uop_'))), 401);
  ok(await f.prove(challenge, input));
  ok(await f.report(input, 'draining', 1));
  const started = { executionStarted: true, rollbackReference: 'rp_123' };
  ok(await f.report(input, 'running', 2, started));
  ok(await f.report(input, 'verifying', 3, started));
  ok(await f.report(input, 'running', 2, started), 409);
  ok(await f.admin(`${api}/${input.operationId}/cancel`, {}), 409);
  f.advance(100);
  const rollback = phase === 'rolled-back';
  const actualVersion = rollback ? current.currentVersion : input.targetVersion;
  const actualReference = rollback ? current.currentReference : input.targetReference;
  ok(await f.node(PLATFORM_BOT_NODE_REGISTER_PATH, { schemaVersion: 1, nodeId: f.nodeId, publicKey: raw(f.nodeKey), displayName: 'Upgrade Node',
    transport: 'public-wss', endpoint: 'wss://bots.example.org/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: actualVersion }), 202);
  const buildReference = rollback ? current.buildReference : `sha256:${'7'.repeat(64)}`;
  await f.observe(buildReference);
  const receipt = ok(await f.report(input, phase, 4, { ...started, actualVersion, actualReference, buildReference,
    health: 'healthy', ...(rollback ? { rollbackEvidence: 'verified', errorCode: 'upgrade/startup-failed' } : {}) }));
  assert.equal(receipt.phase, phase);
  const detail = ok(await f.admin(`${api}/${input.operationId}`));
  assert.equal(detail.lastReportSeq, 4);
  assert.equal(detail.signedIntent, undefined);
});

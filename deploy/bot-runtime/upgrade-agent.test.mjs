import assert from 'node:assert/strict';
import { createHash, randomBytes, sign } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import * as p from '../../packages/mobile-protocol/lib/index.js';
import { newKey, trustBundle, trustKey, trustKeyset, verifyRaw } from '../../packages/mobile-protocol/test/trust-fixtures.mjs';
import { createUpgradeAgent, loadAgentConfig } from './upgrade-agent.mjs';

const random = bytes => randomBytes(bytes).toString('base64url');
const signature = (key, bytes) => sign(null, bytes, key.privateKey).toString('base64url');
const repository = 'ghcr.io/nomit8088/cetus-bot';
const issuer = 'platform-test', origin = 'https://gateway.example.com', targetId = `bn_${'a'.repeat(32)}`;

function fixture(t) {
  const stateDir = mkdtempSync(join(tmpdir(), 'upgrade-agent-'));
  const agent = newKey(), bot = newKey(), dsh = newKey(), release = newKey();
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ platformOrigin: origin, platformId: issuer, targetId,
    releaseTarget: 'linux-amd64', allowedRepositories: ['untrusted.example/image'], releaseKey: agent.publicKey }));
  writeFileSync(join(stateDir, 'agent-ed25519.pem'), agent.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  writeFileSync(join(stateDir, 'release-public.key'), release.publicKey + '\n');
  const config = { ...loadAgentConfig(stateDir), stateDir };
  assert.deepEqual(config.allowedRepositories, [repository]);
  assert.equal(config.releaseKey, release.publicKey);
  const { executorId } = config;
  const issuedAt = Date.now() - 1000, expiresAt = issuedAt + 300_000;
  const bundle = trustBundle(trustKeyset(issuer, [trustKey(bot.publicKey, { domain: 'bot', notBefore: issuedAt - 1000 }),
    trustKey(dsh.publicKey, { notBefore: issuedAt - 1000 })], { issuedAt }));
  const current = { currentReference: `${repository}@sha256:${'1'.repeat(64)}`, currentVersion: '1.0.0', buildReference: `sha256:${'2'.repeat(64)}` };
  const live = { ...current, capability: p.CAP_UPGRADE_OBSERVATION, authEpoch: 3, nodeId: targetId, busy: false, busyReasons: [], health: 'healthy',
    protocol: 'bot/v1', capabilities: ['bot/v1/core'], databaseVersion: 7, upgradeCapabilities: p.UPGRADE_CAPABILITIES['bot-runtime'] };
  const operationId = `uop_${random(16)}`, targetSha256 = '3'.repeat(64);
  const acceptance = { operationId, executorId, targetId, expectedAuthEpoch: live.authEpoch, releaseId: 'rel_123',
    targetVersion: '1.0.1', targetSha256, targetReference: `${repository}@sha256:${targetSha256}` };
  const unsigned = { schemaVersion: 1, purpose: 'bot-upgrade-intent', issuer, kid: bot.kid,
    payload: { ...acceptance, ...current, targetProduct: 'bot-runtime', issuedAt, expiresAt } };
  const manifest = { product: 'bot-runtime', v: p.RELEASE_MANIFEST_VERSION, issuedAt, expiresAt, target: config.releaseTarget,
    compatibility: { protocol: live.protocol, capabilities: live.capabilities, minDatabaseVersion: 7 },
    reference: acceptance.targetReference, version: acceptance.targetVersion, sha256: targetSha256 };
  const result = { intent: { ...unsigned, signature: signature(bot, p.botUpgradeIntentSigningBytes(unsigned)) }, cancel: null,
    manifest: { ...manifest, sig: { alg: 'Ed25519', sig: signature(release, p.releaseManifestContext(manifest)) } } };
  const state = { live, acceptance, result, reports: [], accepts: 0, runs: 0, challenges: 0, proofs: 0, config, bundle };
  state.resign = (payloadChanges, manifestChanges = {}) => {
    const payload = { ...unsigned.payload, ...payloadChanges }, body = { ...manifest, ...manifestChanges };
    result.intent = { ...unsigned, payload, signature: signature(bot, p.botUpgradeIntentSigningBytes({ ...unsigned, payload })) };
    result.manifest = { ...body, sig: { alg: 'Ed25519', sig: signature(release, p.releaseManifestContext(body)) } };
  };
  const outstanding = new Map();
  async function send(host, path, body, proof) {
    assert.equal(host, origin);
    const data = body && JSON.parse(body), now = Date.now();
    if (path === p.PLATFORM_TRUST_KEYS_PATH) return state.bundle;
    if (path === p.PLATFORM_TIME_PATH) {
      const time = { schemaVersion: 1, issuer, kid: dsh.kid, purpose: 'platform-time', audience: data.audience,
        payload: { schemaVersion: 1, request: data, serverTime: now, issuedAt: now, expiresAt: now + p.PLATFORM_CHALLENGE_LIFETIME_MS } };
      return { ...time, signature: signature(dsh, p.platformSigningBytes(time)) };
    }
    if (path === p.UPGRADE_AGENT_CHALLENGE_PATH) {
      assert.ok(p.parseUpgradeAgentChallengeRequest(data));
      state.challenges++;
      const challenge = { ...data, schemaVersion: 1, challengeId: `ch_${random(16)}`, nonce: random(32), issuedAt: now,
        expiresAt: now + p.PLATFORM_CHALLENGE_LIFETIME_MS, purpose: p.upgradeAgentProofPurpose(data.path),
        method: data.pull ? 'GET' : 'POST', platformId: issuer, origin };
      outstanding.set(challenge.challengeId, challenge);
      return state.tamper ? { ...challenge, bodyDigest: '0'.repeat(64) } : challenge;
    }
    const challenge = outstanding.get(proof.challenge.challengeId);
    assert.ok(p.verifyUpgradeAgentProof(proof, { expectedChallenge: challenge, publicKey: agent.publicKey, now, verify: verifyRaw }));
    outstanding.delete(challenge.challengeId);
    assert.equal(challenge.path, path);
    assert.equal(challenge.bodyDigest, createHash('sha256').update(body ?? '').digest('hex'));
    state.proofs++;
    if (path === p.UPGRADE_AGENT_REGISTER_PATH) {
      assert.deepEqual(data, { executorId, targetId, publicKey: agent.publicKey });
      return { executorId, targetId, status: state.pending ? 'pending' : 'approved', authEpoch: state.pending ? null : 3 };
    }
    if (path === p.UPGRADE_AGENT_PULL_PATH) {
      assert.equal(body, undefined);
      assert.deepEqual(challenge.pull, current);
      return state.result;
    }
    if (path === p.upgradeAgentAcceptPath(operationId)) {
      state.accepts++;
      assert.deepEqual(data, acceptance);
      return { operationId, phase: state.cancelRace ? 'cancel-requested' : 'accepted', lastReportSeq: 0 };
    }
    assert.equal(path, p.upgradeAgentReportPath(operationId));
    assert.ok(p.parseUpgradeAgentReport(data));
    state.reports.push(data);
    if (state.disconnect === data.phase || (state.dropHeartbeat && data.phase === 'running' && data.seq > 2)) throw new Error('offline');
    return { operationId, phase: data.phase, lastReportSeq: data.seq };
  }
  async function execute(local, intent, { report }) {
    state.runs++;
    assert.ok(!local.privateKey);
    assert.equal(intent.toReference, acceptance.targetReference);
    await report('draining');
    await report('running', { rollbackReference: 'rp_123' });
    if (state.slow) await sleep(40);
    await report('verifying');
    if (state.rollback) return { phase: 'rolled-back', rollbackEvidence: state.unverified ? null : 'verified', health: 'healthy',
      actualReference: current.currentReference, actualVersion: current.currentVersion, buildReference: current.buildReference,
      errorCode: 'upgrade/start-failed' };
    return { phase: 'reconciled', actualReference: acceptance.targetReference, actualVersion: acceptance.targetVersion,
      buildReference: `sha256:${'4'.repeat(64)}`, health: 'healthy' };
  }
  state.respond = send;
  state.open = (overrides = {}) => createUpgradeAgent(config, { send, inspect: () => state.live, execute, heartbeatMs: 5, ...overrides });
  state.agent = state.open();
  t.after(() => { state.agent.close(); rmSync(stateDir, { recursive: true }); });
  return state;
}

test('approved independent proof, ordered heartbeats, OCI/build evidence, exclusive writer and durable replay refusal', async t => {
  const f = fixture(t);
  assert.throws(f.open, /locked/);
  f.pending = true;
  assert.equal(await f.agent.poll(), 'pending');
  f.pending = false;
  f.slow = true;
  const run = f.agent.poll();
  await assert.rejects(f.agent.poll(), /already active/);
  assert.equal(await run, 'reconciled');
  assert.ok(f.reports.filter(x => x.phase === 'running').length > 1);
  assert.ok(f.reports.every((x, i) => x.seq === i + 1));
  const final = f.reports.at(-1);
  assert.equal(final.actualReference, f.acceptance.targetReference);
  assert.equal(final.buildReference, `sha256:${'4'.repeat(64)}`);
  assert.equal(f.challenges, f.proofs);
  f.agent.close();
  f.agent = f.open();
  assert.equal(await f.agent.poll(), 'duplicate');
  assert.equal(f.runs, 1);
});

test('HTTPS uses the configured origin, refuses redirects and signs the exact GET/POST resources', async t => {
  const f = fixture(t);
  f.agent.close();
  t.mock.method(globalThis, 'fetch', async (url, { method, body, headers, redirect, signal }) => {
    const { origin: host, pathname } = new URL(url);
    assert.equal(host, origin);
    assert.equal(redirect, 'error');
    assert.ok(signal instanceof AbortSignal);
    assert.equal(method, [p.UPGRADE_AGENT_PULL_PATH, p.PLATFORM_TRUST_KEYS_PATH].includes(pathname) ? 'GET' : 'POST');
    const encoded = headers[p.UPGRADE_AGENT_PROOF_HEADER];
    const proof = encoded && JSON.parse(Buffer.from(encoded, 'base64url'));
    return Response.json(await f.respond(host, pathname, body, proof));
  });
  f.agent = f.open({ send: undefined, heartbeatMs: 30_000 });
  assert.equal(await f.agent.poll(), 'reconciled');
  assert.equal(f.proofs, 7);
});

test('example defaults to full backup and rejects invalid restore-point exemptions before polling', t => {
  const { config: { stateDir } } = fixture(t);
  const example = JSON.parse(readFileSync(new URL('./upgrade-agent.config.example.json', import.meta.url), 'utf8'));
  assert.deepEqual(example.allowAbsent, []);
  for (const allowAbsent of [['ledger.sqlite'], ['typo'], 'knowledge.sqlite', null]) {
    writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ ...example, allowAbsent }));
    assert.throws(() => loadAgentConfig(stateDir), /invalid restore-point/);
  }
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ ...example, allowAbsent: ['knowledge.sqlite'] }));
  assert.deepEqual(loadAgentConfig(stateDir).allowAbsent, ['knowledge.sqlite']);
});

test('fixed key files reject malformed offline data and insecure private-key permissions', t => {
  const { config: { stateDir } } = fixture(t);
  if (process.platform !== 'win32') {
    const path = join(stateDir, 'agent-ed25519.pem');
    chmodSync(path, 0o644);
    assert.throws(() => loadAgentConfig(stateDir), /unsafe agent file/);
    chmodSync(path, 0o600);
  }
  writeFileSync(join(stateDir, 'release-public.key'), `${random(32)}=`);
  assert.throws(() => loadAgentConfig(stateDir), /invalid offline key/);
});

test('cancel signal and accept/cancel race both require explicit no-execution report', async t => {
  for (const race of [true, false]) {
    const f = fixture(t);
    if (race) f.cancelRace = true;
    else f.result = { intent: null, manifest: null, cancel: f.acceptance };
    assert.equal(await f.agent.poll(), 'cancelled');
    assert.equal(f.reports[0].executionStarted, false);
    assert.equal(f.runs, 0);
    assert.equal(f.accepts, Number(race));
  }
});

test('untrusted challenges, wrong signer, source, evidence, authorization and busy nodes cannot reach accept', async t => {
  for (const mutate of [
    f => { f.tamper = true; }, f => { f.result.intent.signature = random(64); },
    f => { f.result.manifest.sig.sig = random(64); }, f => { f.bundle.keyset.signature = random(64); },
    f => { f.config.releaseTarget = 'linux-arm64'; }, f => { f.live.databaseVersion = null; },
    f => { f.live.busy = true; f.live.busyReasons = ['chat']; }, f => { f.live.authEpoch++; },
    f => { f.live.currentReference = 'local:latest'; }, f => { f.live.upgradeCapabilities = []; },
    f => { f.result.manifest.reference = `${repository}:latest`; }, f => { f.result.manifest.publicKey = random(32); },
    f => f.resign({ buildReference: `sha256:${'5'.repeat(64)}` }), f => f.resign({ expectedAuthEpoch: 4 }),
    f => f.resign({ expiresAt: Date.now() - 1 }), f => f.resign({ targetId: `bn_${'c'.repeat(32)}` }),
    f => f.resign({ executorId: `uag_${random(16)}` }), f => f.resign({}, { expiresAt: Date.now() - 1 }),
    f => {
      const reference = `ghcr.io/nomit8088/cetus-bot-copy@sha256:${f.acceptance.targetSha256}`;
      f.resign({ targetReference: reference }, { reference });
    },
  ]) {
    const f = fixture(t);
    mutate(f);
    await assert.rejects(f.agent.poll(), /invalid|untrusted|unverifiable|not authorized/);
    assert.equal(f.accepts + f.runs, 0);
  }
});

test('a missed heartbeat blocks the next transition and yields unknown', async t => {
  const f = fixture(t);
  f.slow = f.dropHeartbeat = true;
  assert.equal(await f.agent.poll(), 'unknown');
  assert.deepEqual(f.reports.map(report => report.phase), ['draining', 'running', 'running', 'unknown']);
});

test('a changed trust root is rejected even after an agent restart', async t => {
  const f = fixture(t);
  f.live.databaseVersion = null;
  await assert.rejects(f.agent.poll(), /not authorized/);
  f.live.databaseVersion = 7;
  const { privateKey, ...root } = newKey();
  f.bundle = trustBundle({ ...f.bundle.keyset.payload, root, version: 2 }, { rootPrivateKey: privateKey });
  f.agent.close();
  f.agent = f.open();
  await assert.rejects(f.agent.poll(), /untrusted keyset/);
  assert.equal(f.accepts, 0);
});

test('only a verified rollback is reported as rolled-back', async t => {
  const f = fixture(t);
  f.rollback = true;
  assert.equal(await f.agent.poll(), 'rolled-back');
  assert.equal(f.reports.at(-1).rollbackReference, 'rp_123');
  assert.equal(f.reports.at(-1).rollbackEvidence, 'verified');
  const missing = fixture(t);
  missing.rollback = missing.unverified = true;
  assert.equal(await missing.agent.poll(), 'unknown');
  assert.equal(missing.reports.at(-1).errorCode, 'upgrade/evidence-mismatch');
});

test('lost report ack survives restart, advances seq, reports unknown even with stopped container, never switches again', async t => {
  const f = fixture(t);
  f.disconnect = 'reconciled';
  await assert.rejects(f.agent.poll(), /offline/);
  const last = f.reports.at(-1);
  f.agent.close();
  f.agent = f.open();
  const live = f.live;
  f.live = null;
  assert.equal(await f.agent.poll(), 'unknown');
  assert.equal(f.reports.at(-1).seq, last.seq + 1);
  assert.equal(f.reports.at(-1).executionStarted, true);
  f.live = live;
  assert.equal(await f.agent.poll(), 'duplicate');
  assert.equal(f.runs, 1);
});

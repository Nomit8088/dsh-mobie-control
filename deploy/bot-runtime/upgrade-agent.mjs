import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import * as protocol from '../../packages/mobile-protocol/lib/index.js';
import { REQUIRED_COMPONENTS } from './restore-point.mjs';
import { executeUpgrade, inspectCurrent } from './upgrade-switch.mjs';

const { platformCanonicalJson: canonical } = protocol;
const sha256 = input => createHash('sha256').update(input).digest('hex');
const nonce = bytes => randomBytes(bytes).toString('base64url');
const bootId = nonce(16);
const clock = () => ({ bootId, monotonicMs: Math.floor(performance.now()), wallClockMs: Date.now() });
const verifyEd25519 = (raw, message, signature) => verify(null, message, createPublicKey({
  format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(raw).toString('base64url') },
}), signature);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function loadAgentConfig(directory = '/etc/cetus-upgrade-agent') {
  const local = name => {
    const path = join(directory, name);
    const stat = lstatSync(path);
    check(stat.isFile() && stat.nlink === 1 && (process.platform === 'win32' || (name.endsWith('.pem')
      ? (stat.mode & 0o777) === 0o600 && stat.uid === process.getuid()
      : !(stat.mode & 0o022))), 'unsafe agent file');
    return readFileSync(path, 'utf8');
  };
  const config = JSON.parse(local('config.json'));
  const { allowAbsent = [] } = config;
  check(Array.isArray(allowAbsent) && allowAbsent.every(name => name !== 'ledger.sqlite' && REQUIRED_COMPONENTS.includes(name)),
    'invalid restore-point exemptions');
  check(protocol.isPublicPlatformOrigin(config.platformOrigin) && protocol.isBotNodeId(config.targetId)
    && typeof config.platformId === 'string' && config.platformId.length > 0
    && typeof config.releaseTarget === 'string' && config.releaseTarget.length > 0, 'invalid platform binding');
  const privateKey = createPrivateKey(local('agent-ed25519.pem'));
  check(privateKey.asymmetricKeyType === 'ed25519', 'invalid agent key');
  const publicKey = createPublicKey(privateKey).export({ format: 'jwk' }).x;
  const releaseKey = local('release-public.key').replace(/\r?\n$/, '');
  check(protocol.isPlatformBase64url(releaseKey, 32) && releaseKey !== publicKey, 'invalid offline key');
  const executorId = `uag_${createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest().subarray(0, 16).toString('base64url')}`;
  return { ...config, privateKey, publicKey, executorId, releaseKey, stateDir: '/var/lib/cetus-upgrade-agent',
    allowedRepositories: ['ghcr.io/nomit8088/cetus-bot'] };
}

// Exclusive locking survives commits but releases on process death. Commit before each network or host effect.
function openJournal(config) {
  const db = new DatabaseSync(join(config.stateDir, 'agent.sqlite'));
  try {
    db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS state (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, acceptance TEXT NOT NULL, seq INTEGER DEFAULT 0,
        pending INTEGER DEFAULT 1, rollback TEXT);
      COMMIT;`);
    const get = name => JSON.parse(db.prepare('SELECT value FROM state WHERE name=?').get(name)?.value ?? 'null');
    const put = (name, value) => db.prepare('INSERT OR REPLACE INTO state VALUES (?,?)').run(name, JSON.stringify(value));
    const binding = [config.platformOrigin, config.platformId, config.targetId, config.executorId];
    if (!get('binding')) put('binding', binding);
    check(canonical(get('binding')) === canonical(binding), 'agent binding changed');
    return { db, get, put };
  } catch (error) {
    db.close();
    throw error;
  }
}

async function request(origin, path, body, proof) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(proof ? { [protocol.UPGRADE_AGENT_PROOF_HEADER]: Buffer.from(canonical(proof)).toString('base64url') } : {}) },
    body,
  });
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    check(size <= 1024 * 1024, 'oversized gateway response');
    chunks.push(chunk);
  }
  if (!response.ok) throw Object.assign(new Error('gateway rejected request'), { status: response.status });
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function freshTrust({ platformId: issuer, platformOrigin: origin }, journal, send) {
  const bundle = await send(origin, protocol.PLATFORM_TRUST_KEYS_PATH);
  const prior = journal.get('trust');
  const applied = prior ? protocol.applyTrustBundle(prior, bundle, { verify: verifyEd25519 })
    : protocol.bootstrapTrust(bundle, { issuer, verify: verifyEd25519 });
  check(applied.ok, 'untrusted keyset');
  if (applied.changed) journal.put('trust', applied.value);
  const keyset = protocol.trustEffectiveKeyset(applied.value);
  const expected = { schemaVersion: 1, challengeId: `ch_${nonce(16)}`, nonce: nonce(32), origin,
    audience: { kind: 'platform', platformId: issuer } };
  const started = clock();
  const response = await send(origin, protocol.PLATFORM_TIME_PATH, canonical(expected));
  const received = clock();
  const verified = protocol.verifyPlatformTimeResponse(response, {
    keyset, issuer, expected, consumedChallengeIds: [], started, received,
    transport: { authenticatedHttps: true, origin, redirected: false },
    lastTrustedNow: journal.get('time') ?? 0, verify: verifyEd25519,
  });
  check(verified.ok, 'untrusted time');
  journal.put('time', verified.value.time.now);
  return { issuer, keyset, verify: verifyEd25519, time: verified.value.time, anchor: verified.value.anchor };
}

function gateway(config, send) {
  const { executorId, targetId, publicKey, platformId, platformOrigin: origin } = config;
  return async (path, data) => {
    const get = path === protocol.UPGRADE_AGENT_PULL_PATH;
    const body = get ? undefined : canonical(data);
    const expected = { path, bodyDigest: sha256(body ?? ''), executorId, targetId,
      publicKey: path === protocol.UPGRADE_AGENT_REGISTER_PATH ? publicKey : null, pull: get ? data : null };
    const challenge = protocol.parseUpgradeAgentChallenge(await send(origin, protocol.UPGRADE_AGENT_CHALLENGE_PATH, canonical(expected)));
    check(challenge && challenge.platformId === platformId && challenge.origin === origin
      && challenge.purpose === protocol.upgradeAgentProofPurpose(path) && challenge.method === (get ? 'GET' : 'POST')
      && challenge.issuedAt <= Date.now() + protocol.PLATFORM_CLOCK_TOLERANCE_MS && challenge.expiresAt > Date.now()
      && Object.keys(expected).every(key => canonical(challenge[key]) === canonical(expected[key])), 'invalid agent challenge');
    const signature = sign(null, protocol.upgradeAgentProofSigningBytes(challenge), config.privateKey).toString('base64url');
    return send(origin, path, body, { challenge, signature });
  };
}

function pullEvidence({ currentReference, currentVersion, buildReference }) {
  return { currentReference, currentVersion, buildReference };
}

function authorize(config, live, result, trust) {
  const { targetId, executorId, allowedRepositories: botRepositories } = config;
  const intent = protocol.verifyBotUpgradeIntent(result.intent, { ...trust, targetId, executorId,
    expectedAuthEpoch: live.authEpoch, ...pullEvidence(live) });
  const manifest = protocol.verifyReleaseManifest(result.manifest, {
    publicKey: config.releaseKey, verify: verifyEd25519, now: trust.time.now, botRepositories,
  });
  const observation = { capability: live.capability, actualReference: live.buildReference,
    health: live.health, busy: live.busy, busyReasons: live.busyReasons, upgradeCapabilities: live.upgradeCapabilities,
    protocol: live.protocol, capabilities: live.capabilities, databaseVersion: live.databaseVersion };
  check(intent && manifest && !trust.keyset.keys.some(key => key.publicKey === config.releaseKey)
    && trust.keyset.root.publicKey !== config.releaseKey && manifest.product === intent.targetProduct && manifest.version === intent.targetVersion
    && manifest.reference === intent.targetReference && manifest.sha256 === intent.targetSha256 && manifest.target === config.releaseTarget
    && intent.currentReference !== intent.targetReference && live.nodeId === targetId && live.health === 'healthy'
    && live.busy === false && protocol.isBotUpgradeCompatible(manifest, observation), 'upgrade not authorized');
  const { operationId, releaseId, expectedAuthEpoch, targetVersion, targetReference, targetSha256 } = intent;
  return { operationId, executorId, targetId, releaseId, expectedAuthEpoch, targetVersion, targetReference, targetSha256 };
}

function reporter(db, call, acceptance) {
  const { operationId } = acceptance;
  return async (phase, details = {}) => {
    const { seq, rollback } = db.prepare(`UPDATE operations SET seq=seq+1, rollback=coalesce(rollback,?)
      WHERE id=? AND pending=1 RETURNING seq,rollback`).get(details.rollbackReference ?? null, operationId);
    const report = { ...acceptance, seq, phase, reportedAt: Date.now(), executionStarted: rollback !== null,
      actualVersion: details.actualVersion ?? null, actualReference: details.actualReference ?? null,
      buildReference: details.buildReference ?? null, health: details.health ?? 'unknown', rollbackReference: rollback,
      rollbackEvidence: details.rollbackEvidence ?? null, resultDigest: null, errorCode: details.errorCode ?? null };
    if (phase === 'reconciled' || phase === 'rolled-back') report.resultDigest = protocol.upgradeAgentResultDigest(report);
    check(protocol.parseUpgradeAgentReport(report), 'invalid local report');
    const ack = await call(protocol.upgradeAgentReportPath(operationId), report);
    check(ack.operationId === operationId && ack.phase === phase && ack.lastReportSeq === seq, 'unconfirmed report');
  };
}

// One ordered stream for heartbeats and stage changes. A failed acknowledgement poisons all later steps.
async function runSwitch(config, { intent: { payload: intent }, manifest }, trust, execute, sendReport, heartbeatMs) {
  let stage, fault, queued = 0;
  let tail = Promise.resolve();
  function progress(phase, details) {
    queued++;
    const sent = tail.then(async () => {
      if (fault) throw fault;
      check(['draining', 'running', 'verifying'].includes(phase), 'invalid switch stage');
      const advanced = protocol.advancePlatformTime(trust.anchor, clock(), trust.time.now);
      check(advanced.ok && (stage === 'running' || stage === 'verifying'
        || advanced.value.time.now < Math.min(intent.expiresAt, manifest.expiresAt)), 'expired authorization');
      await sendReport(phase, details);
      stage = phase;
    });
    tail = sent.catch(error => { fault = error; }).finally(() => { queued--; });
    return sent;
  }
  const timer = setInterval(() => {
    if (stage && !queued && !fault) void progress(stage);
  }, heartbeatMs);
  // Dispatch synchronously with the last successful acknowledgement. In particular, a
  // heartbeat already in flight must settle before a subsequent host mutation starts.
  async function guard(action, renew) {
    if (renew) await progress(stage);
    while (queued) await tail;
    if (fault) throw fault;
    return action();
  }
  let result;
  try {
    result = await execute(config, { operationId: intent.operationId, fromVersion: intent.currentVersion,
      fromReference: intent.currentReference, buildReference: intent.buildReference, expectedAuthEpoch: intent.expectedAuthEpoch,
      toVersion: intent.targetVersion, toReference: intent.targetReference }, { report: progress, guard });
  } finally {
    clearInterval(timer);
    await tail;
  }
  if (fault || !['reconciled', 'failed', 'rolled-back', 'unknown'].includes(result?.phase)) {
    return { phase: 'unknown', errorCode: 'upgrade/disconnected' };
  }
  const rollback = result.phase === 'rolled-back';
  if ((rollback || result.phase === 'reconciled') && (result.health !== 'healthy'
    || result.actualReference !== (rollback ? intent.currentReference : intent.targetReference)
    || result.actualVersion !== (rollback ? intent.currentVersion : intent.targetVersion)
    || (rollback && (result.rollbackEvidence !== 'verified' || result.buildReference !== intent.buildReference)))) {
    return { phase: 'unknown', errorCode: 'upgrade/evidence-mismatch' };
  }
  return result;
}

export function createUpgradeAgent(config, { send = request, inspect = inspectCurrent, execute = executeUpgrade,
  heartbeatMs = 30_000 } = {}) {
  const { publicKey, executorId, targetId, privateKey: _secret, ...local } = config;
  const host = { ...local, targetId };
  const journal = openJournal(config);
  const { db } = journal;
  const call = gateway(config, send);
  const finish = id => db.prepare('UPDATE operations SET pending=0 WHERE id=?').run(id);
  let approvedEpoch, polling = false;

  async function poll() {
    if (approvedEpoch === undefined) {
      const registration = await call(protocol.UPGRADE_AGENT_REGISTER_PATH, { executorId, targetId, publicKey });
      check(registration.executorId === executorId && registration.targetId === targetId, 'wrong binding');
      if (registration.status === 'pending') return 'pending';
      check(registration.status === 'approved' && protocol.platformInteger(registration.authEpoch), 'agent not approved');
      approvedEpoch = registration.authEpoch;
    }
    // A crash can leave the container stopped. Reconcile before inspecting it or pulling another operation.
    const pending = db.prepare('SELECT * FROM operations WHERE pending=1').get();
    if (pending) {
      try {
        await reporter(db, call, JSON.parse(pending.acceptance))('unknown', { errorCode: 'upgrade/disconnected' });
      } catch (error) {
        if (error.status !== 409) throw error;
      }
      finish(pending.id);
      return 'unknown';
    }
    const live = await inspect(host);
    const evidence = protocol.parseUpgradeAgentPull(pullEvidence(live));
    check(evidence && config.allowedRepositories.includes(live.currentReference.split('@')[0])
      && live.nodeId === targetId && live.authEpoch === approvedEpoch, 'unverifiable current image or node');
    const result = protocol.parseUpgradeAgentPullResult(await call(protocol.UPGRADE_AGENT_PULL_PATH, evidence));
    check(result, 'invalid pull result');
    if (!result.intent && !result.cancel) return 'idle';
    const { operationId } = result.cancel ?? result.intent.payload;
    if (db.prepare('SELECT 1 FROM operations WHERE id=?').get(operationId)) return 'duplicate';
    const trust = result.intent ? await freshTrust(config, journal, send) : null;
    const acceptance = result.cancel ?? authorize(config, live, result, trust);
    check(acceptance.expectedAuthEpoch === approvedEpoch && acceptance.executorId === executorId
      && acceptance.targetId === targetId, 'wrong operation binding');
    db.prepare('INSERT INTO operations(id,acceptance) VALUES (?,?)').run(operationId, canonical(acceptance));
    const report = reporter(db, call, acceptance);
    const ack = result.cancel ? null : await call(protocol.upgradeAgentAcceptPath(operationId), acceptance);
    if (ack) check(ack.operationId === operationId && ack.lastReportSeq === 0, 'wrong acceptance');
    let outcome;
    if (result.cancel || ack?.phase === 'cancel-requested') {
      outcome = { phase: 'cancelled' };
    } else {
      check(ack?.phase === 'accepted', 'acceptance required');
      try {
        outcome = await runSwitch(host, result, trust, execute, report, heartbeatMs);
      } catch {
        outcome = { phase: 'unknown', errorCode: 'upgrade/interrupted' };
      }
    }
    await report(outcome.phase, outcome);
    finish(operationId);
    return outcome.phase;
  }
  return {
    async poll() {
      check(!polling, 'poll already active');
      polling = true;
      try { return await poll(); } finally { polling = false; }
    },
    close: () => db.close(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The isolated bot must be able to read the atomically replaced 0644 gate file.
  process.umask(0o022);
  const config = loadAgentConfig();
  const agent = createUpgradeAgent(config);
  console.info('Upgrade agent', config.executorId, config.targetId, sha256(Buffer.from(config.publicKey, 'base64url')));
  while (true) {
    try {
      const phase = await agent.poll();
      if (phase !== 'idle') console.info('Upgrade agent', phase);
    } catch (error) {
      console.warn('Upgrade agent poll failed', error.status ?? error.code ?? 'validation');
    }
    await sleep(15_000);
  }
}

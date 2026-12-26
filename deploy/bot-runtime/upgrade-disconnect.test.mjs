import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { upgradeFixture } from '../../packages/gateway/test/upgrade-fixture.mjs';
import * as p from '../../packages/mobile-protocol/lib/index.js';
import { createUpgradeAgent, loadAgentConfig } from './upgrade-agent.mjs';
import { executeUpgrade, inspectCurrent } from './upgrade-switch.mjs';

const repo = 'registry.example.org/cetus/bot';
const old = `${repo}@sha256:${'1'.repeat(64)}`, next = `${repo}@sha256:${'2'.repeat(64)}`;
const build = ref => `sha256:${(ref === old ? 'a' : 'b').repeat(64)}`;
const hash = data => createHash('sha256').update(data).digest('hex');
const encode = data => Buffer.from(p.platformCanonicalJson(data)).toString('base64url');
const raw = key => key.export({ format: 'jwk' }).x;
const signature = (key, data) => sign(null, data, key).toString('base64url');
const observation = { capability: p.CAP_UPGRADE_OBSERVATION, protocol: 'bot/v1', capabilities: [], databaseVersion: 1,
  actualReference: build(old), health: 'healthy', busy: false, busyReasons: [], upgradeCapabilities: p.UPGRADE_CAPABILITIES['bot-runtime'] };

async function observe(f) {
  const path = p.PLATFORM_BOT_NODE_OBSERVATION_PATH, nodeId = f.nodeId;
  const keyFingerprint = hash(Buffer.from(raw(f.nodeKey), 'base64url'));
  const challenge = await f.send(p.PLATFORM_BOT_NODE_CHALLENGES_PATH, { nodeId, path, publicKey: null,
    bodyDigest: hash(p.platformCanonicalJson(observation)) });
  assert.equal(challenge.status, 201);
  const unsigned = { schemaVersion: 1, purpose: 'bot-node-http-proof', issuer: nodeId, audience: challenge.json.audience,
    kid: keyFingerprint, payload: { schemaVersion: 1, challenge: challenge.json, keyFingerprint } };
  const proof = { ...unsigned, signature: signature(f.nodeKey, p.botNodeHttpProofSigningBytes(unsigned)) };
  const response = await f.send(path, observation, { [p.BOT_NODE_IDENTITY_HEADER]: encode({ nodeId, publicKey: null }),
    [p.BOT_NODE_PROOF_HEADER]: encode(proof) });
  assert.equal(response.status, 200, response.text);
}

// Only the Docker CLI and Bot loopback are simulated. Keep the real deployment checks, gate and override writes.
function host(config, fault, interrupt) {
  const { gateDir, composeFiles, stateDir, targetId: nodeId } = config;
  const gate = () => readFileSync(join(gateDir, 'gate'), 'utf8').trim();
  const effects = [], commands = [];
  const point = { id: `rp_${'c'.repeat(24)}`, manifestSha256: 'd'.repeat(64), versions: { runtime: '1.0.0' } };
  const bindings = Object.fromEntries([8788, 17991].map(port => [`${port}/tcp`, [{ HostIp: '127.0.0.1', HostPort: String(port) }]]));
  const mounts = [
    { Type: 'volume', Source: join(gateDir, '..', 'volume'), Name: 'data', Destination: '/var/lib/cetus-bot', RW: true },
    { Type: 'bind', Source: join(gateDir, '..', 'config'), Destination: '/etc/cetus-bot', RW: false },
    { Type: 'bind', Source: gateDir, Destination: '/run/cetus-upgrade', RW: false },
  ];
  const model = { environment: {}, ports: [8788, 17991].map(port => ({ target: port, published: String(port), host_ip: '127.0.0.1' })),
    volumes: mounts.map(m => ({ type: m.Type, source: m.Name ?? m.Source, target: m.Destination, read_only: !m.RW })) };
  const override = join(stateDir, 'docker-compose.upgrade.override.yml');
  let state = 'running', ref = old, files = composeFiles, id = 'a'.repeat(64), mode = 'serving';
  let beforeRestore = false, beforeRelease = false;
  async function command(args) {
    const [cmd, arg] = args;
    commands.push(cmd);
    if (cmd === 'ps') {
      if (arg === '-aq') return id;
      // Last writer enumeration inside snapshot('restore') or container(candidate), after earlier phase acknowledgements.
      if (beforeRestore || beforeRelease) {
        const location = beforeRestore ? 'restore' : 'final-inspect';
        beforeRestore = beforeRelease = false;
        await interrupt(location);
      }
      return state === 'running' ? id : '';
    }
    if (cmd === 'image') return JSON.stringify([{ Id: build(args.at(-1)), RepoDigests: [args.at(-1)], Config: {
      Labels: { 'io.cetus.upgrade-gate': 'v1' }, User: '10001:10001', Entrypoint: ['node', '/opt/cetus-bot/deploy/bot-runtime/entrypoint.mjs'] } }]);
    if (cmd === 'container') return JSON.stringify([{ Id: id, Image: build(ref), State: { Status: state, Running: state === 'running' },
      Config: { Image: ref, User: '10001:10001', Labels: { 'com.docker.compose.project.config_files': files.join(',') },
        Env: ['BOT_DATA_DIR=/var/lib/cetus-bot', 'BOT_CONFIG_PATH=/etc/cetus-bot/bots.json', 'BOT_UPGRADE_GATE_FILE=/run/cetus-upgrade/gate'] },
      HostConfig: { ReadonlyRootfs: true, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'], PortBindings: bindings },
      NetworkSettings: { Ports: bindings }, Mounts: mounts }]);
    if (cmd === 'compose') {
      const image = args.includes(override) ? JSON.parse(readFileSync(override, 'utf8')).services['bot-runtime'].image : old;
      if (args.includes('config')) return JSON.stringify({ services: { 'bot-runtime': { ...model, image } }, volumes: { data: { name: 'data' } } });
      effects.push(image === next ? 'create-new' : 'create-old');
      ref = image; files = [...composeFiles, override]; state = 'created'; id = 'b'.repeat(64);
    } else if (cmd === 'run') {
      if (args.includes('-e')) {
        if (fault === 'restore' && effects.includes('pull')) beforeRestore = true;
        if (mode === 'isolated') beforeRelease = true;
        return JSON.stringify({ nodeId, version: '1.0.0', ready: true, digest: 'a'.repeat(64) });
      }
      const action = args.find(a => ['create', 'verify', 'restore'].includes(a));
      effects.push(action);
      return JSON.stringify(action === 'restore' ? { restorePointId: point.id, state: 'complete' } : point);
    } else {
      effects.push(cmd);
      if (cmd === 'pull' && fault === 'restore') throw Object.assign(new Error('pull failed'), { code: 'upgrade/docker-failed' });
      if (cmd === 'stop') state = 'exited';
      if (cmd === 'start') { state = 'running'; mode = 'isolated'; }
    }
    return '';
  }
  async function request(url, options) {
    if (url.endsWith('/healthz')) return Response.json({ nodeId, ok: true });
    if (url.endsWith('/drain')) {
      effects.push('drain');
      await interrupt('drain');
      mode = 'drained';
    } else if (url.endsWith('/resume')) {
      effects.push('resume'); mode = 'serving';
      if (fault === 'resume') throw new Error('resume committed but response lost');
    }
    return Response.json({ ...observation, nodeId, operationId: options.body && JSON.parse(options.body).operationId,
      state: mode, version: ref === old ? '1.0.0' : '1.1.0', authEpoch: 2, reported: mode === 'serving',
      actualReference: build(ref), buildReference: build(ref) });
  }
  return { effects, commands, gate, command, request };
}

async function scenario(t, fault) {
  const root = mkdtempSync(join(tmpdir(), 'upgrade-disconnect-'));
  const dir = name => { const path = join(root, name); mkdirSync(path); return path; };
  const gateDir = dir('gate'), stateDir = dir('state'), restoreDir = dir('points');
  const offline = generateKeyPairSync('ed25519');
  const releasePublicKey = raw(offline.publicKey);
  const f = await upgradeFixture({ releasePublicKey, botRepositories: [repo] });
  let agent;
  t.after(async () => { agent?.close(); await f.close(); rmSync(root, { recursive: true, force: true }); });
  writeFileSync(join(gateDir, 'gate'), 'serving\n');
  writeFileSync(join(gateDir, 'token'), randomBytes(32).toString('base64url'), { mode: 0o640 });
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ platformId: f.issuer, platformOrigin: f.origin, targetId: f.nodeId,
    project: 'disconnect', composeFiles: [join(root, 'compose.yml')], gateDir, restoreDir, releaseTarget: 'linux-amd64' }));
  writeFileSync(join(stateDir, 'agent-ed25519.pem'), generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  writeFileSync(join(stateDir, 'release-public.key'), releasePublicKey);
  const config = { ...loadAgentConfig(stateDir), stateDir, allowedRepositories: [repo] };
  const binding = { agentId: config.executorId, nodeId: f.nodeId, password: f.password, fingerprint: hash(Buffer.from(config.publicKey, 'base64url')) };
  async function admin(path, body) {
    const response = await f.admin('/api/v1/admin/upgrades' + path, body);
    assert.equal(response.status, 200, response.text);
    return response.json;
  }
  // Hold the selected host operation open until a real periodic report fails. No timing assumptions about the HTTP round trip.
  const heartbeat = Promise.withResolvers();
  let armed = false, failure, lastAck, phaseAtFault, effectsAtFault, commandCount;
  async function send(origin, path, body, proof) {
    const data = body && JSON.parse(body);
    const report = (path === p.UPGRADE_AGENT_CHALLENGE_PATH ? data.path : path).endsWith('/report');
    if (armed && report && !failure && fault !== 'revoke') {
      failure = 'disconnect'; heartbeat.resolve();
      throw new Error('heartbeat connection lost');
    }
    const response = await f.send(path, data, proof ? { [p.UPGRADE_AGENT_PROOF_HEADER]: encode(proof) } : {});
    if (response.status >= 400) {
      if (armed && report && !failure) { failure = response.status; heartbeat.resolve(); }
      throw Object.assign(new Error('gateway rejected request'), { status: response.status });
    }
    if (proof && report) lastAck = response.json.phase;
    return response.json;
  }
  const io = host(config, fault, async location => {
    if (location !== (fault === 'revoke' ? 'final-inspect' : fault) || armed) return;
    armed = true; phaseAtFault = lastAck; effectsAtFault = [...io.effects];
    commandCount = io.commands.length;
    if (fault === 'revoke') await admin('/agents/revoke', binding);
    await heartbeat.promise;
    await setImmediate(); // Let the agent consume the failure before the blocked host operation returns.
  });
  agent = createUpgradeAgent(config, { send, heartbeatMs: 25, inspect: host => inspectCurrent(host, io),
    execute: (host, intent, callbacks) => executeUpgrade(host, intent, { ...callbacks, ...io }) });
  assert.equal(await agent.poll(), 'pending');
  await admin('/agents/approve', binding);
  await observe(f);
  assert.equal(await agent.poll(), 'idle');
  const data = { v: p.RELEASE_MANIFEST_VERSION, product: 'bot-runtime', version: '1.1.0', target: config.releaseTarget,
    reference: next, sha256: next.split(':').at(-1), compatibility: { protocol: 'bot/v1', capabilities: [], minDatabaseVersion: 1 },
    issuedAt: Date.now() - 1000, expiresAt: Date.now() + 3600_000 };
  const { releaseId } = await f.publish({ ...data, sig: { alg: 'Ed25519', sig: signature(offline.privateKey, p.releaseManifestContext(data)) } });
  const target = { targetProduct: 'bot-runtime', targetId: f.nodeId, releaseId };
  const { operationId, confirmationDigest } = await admin('/preflight', target);
  await admin('', { ...target, operationId, confirmationDigest, password: f.password });
  const outcome = await agent.poll().catch(error => error.status ?? Promise.reject(error));
  const detail = await admin('/' + operationId);
  const switched = ['drain', 'stop', 'create', 'verify', 'pull', 'create-new', 'start'];
  if (fault === 'resume') {
    assert.deepEqual(io.effects, [...switched, 'resume'], 'lost resume must not stop, restore or restart the candidate');
    assert.equal(io.gate(), 'serving');
  } else {
    assert.equal(failure, fault === 'revoke' ? 403 : 'disconnect');
    assert.equal(phaseAtFault, fault === 'drain' ? 'draining' : fault === 'restore' ? 'running' : 'verifying');
    assert.deepEqual(effectsAtFault, fault === 'drain' ? ['drain'] : fault === 'restore' ? [...switched.slice(0, 5), 'verify'] : switched);
    assert.deepEqual(io.effects.slice(effectsAtFault.length), [], 'no stop, snapshot, pull, restore, recreate, start or resume after heartbeat failure');
    assert.deepEqual(io.commands.slice(commandCount), [], 'no further Docker CLI calls once the heartbeat failed');
    assert.equal(io.gate(), fault === 'drain' ? 'draining' : 'isolated');
  }
  assert.equal(detail.phase, 'unknown');
  assert.equal(detail.events.at(-1).phase, 'unknown');
  if (fault === 'revoke') assert.equal(detail.errorCode, 'upgrade/agent-revoked');
  assert.equal(outcome, fault === 'revoke' ? 403 : 'unknown');
}

for (const [fault, description] of Object.entries({
  revoke: 'HTTP revocation during final container check denies heartbeat and keeps candidate isolated',
  drain: 'heartbeat lost during drain forbids stopping the old container',
  restore: 'heartbeat lost at the final rollback writer check forbids data restore and restart',
  'final-inspect': 'heartbeat lost during final container check forbids serving and resume',
  resume: 'lost resume acknowledgement cannot trigger a rollback after release',
})) test(description, { timeout: 30_000 }, t => scenario(t, fault));

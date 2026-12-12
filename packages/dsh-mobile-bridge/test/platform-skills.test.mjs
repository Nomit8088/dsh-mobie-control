import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { CAP_RESOURCES_V1, platformSigningBytes } from '@dsh-mobile/protocol';
import { PlatformPlane } from '../src/platform-plane.ts';
import { sha256Hex } from '../src/platform-http.ts';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HostSkillProvider, hostIdle } from '../src/platform-skills.ts';

const origin = 'https://skills.fixture.example.com';
const hostId = `h_${'1'.repeat(32)}`;
const accountId = `a_${'2'.repeat(32)}`;
const target = { targetKind: 'host', targetId: hostId, accountId };
const plan = { targetId: hostId, sinceRevision: 0 };
const cap = 'x-cetus-resources';

function fixture(t) {
  const keys = generateKeyPairSync('ed25519');
  const policy = { hostId, mode: 'exclusive', exclusiveOwnerAccountId: accountId, policyRevision: 8,
    members: [{ accountId, status: 'enabled', membershipEpoch: 3 }] };
  const state = { policy, challenges: 0, calls: 0, challengeCap: CAP_RESOURCES_V1, responseCap: CAP_RESOURCES_V1 };
  const transport = { origin, async send(req) {
    assert.equal(req.method, 'POST');
    assert.equal(req.headers[cap], CAP_RESOURCES_V1);
    if (req.path === '/api/v1/auth/challenges') {
      const { path, bodyDigest, ...identity } = JSON.parse(req.body);
      assert.deepEqual(identity, { hostId, deviceId: null, publicKey: null, registrationId: null });
      const issuedAt = Date.now();
      const challenge = { schemaVersion: 1, challengeId: `ch_${Buffer.alloc(16, ++state.challenges).toString('base64url')}`,
        nonce: Buffer.alloc(32).toString('base64url'), purpose: 'host-control', issuer: hostId,
        audience: { kind: 'platform', platformId: 'fixture' }, subject: null, loginSessionId: null,
        leaseId: null, bindingId: null, connectionNonce: null, origin, method: 'POST', path, bodyDigest,
        issuedAt, expiresAt: issuedAt + 30_000, ...state.tamper };
      state.onChallenge?.();
      return { status: 201, headers: { [cap]: state.challengeCap }, json: () => challenge };
    }
    const { signature, ...proof } = JSON.parse(Buffer.from(req.headers['X-Platform-Proof'], 'base64url'));
    assert.equal(proof.purpose, 'host-proof');
    assert.equal(proof.issuer, hostId);
    assert.equal(proof.payload.challenge.path, req.path);
    assert.equal(req.path, '/api/v1/bridge/resources/skills/plan');
    assert.equal(proof.payload.challenge.bodyDigest, sha256Hex(req.body));
    assert.ok(verify(null, platformSigningBytes(proof), keys.publicKey, Buffer.from(signature, 'base64url')));
    state.calls++;
    state.onResponse?.();
    return { status: 200, headers: { [cap]: state.responseCap }, json: () => ({ signedChanges: [] }) };
  } };
  const plane = new PlatformPlane({ hostId, hostName: 'fixture', platformId: 'fixture', origin, transport,
    hostIdentity: { publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
      privateKey: keys.privateKey.export({ format: 'der', type: 'pkcs8' }) }, dataDir: '.', dshVersion: 'test', bridgeVersion: 'test' });
  plane.time = () => ({ trusted: true, now: Date.now(), lastTrustedNow: 0 });
  plane.claim = { ownerId: accountId };
  plane.currentBusinessPolicy = () => state.policy && { policy: state.policy, checkedAt: Date.now() };
  t.after(() => plane.stop());
  return { channel: plane.skillChannel(), state };
}

test('host skill requests bind fresh proof to exact target, negotiated capability and body', async t => {
  const { channel, state } = fixture(t);
  assert.deepEqual(channel.authority(target), { grantEpoch: 3, policyRevision: 8 });
  assert.equal(channel.authority({ ...target, accountId: 'other' }), undefined);
  await assert.rejects(channel.request('plan', { ...plan, targetId: `h_${'2'.repeat(32)}` }));
  await assert.rejects(channel.request('plan', { ...plan, extra: true }));
  assert.equal(state.challenges, 0);
  for (let i = 0; i < 2; i++) assert.deepEqual(await channel.request('plan', plan), { signedChanges: [] });
  assert.equal(state.challenges, 2);
  state.challengeCap = undefined;
  await assert.rejects(channel.request('plan', plan));
  state.challengeCap = CAP_RESOURCES_V1;
  for (state.tamper of [{ purpose: 'host-control-ack' }, { path: '/api/v1/bridge/control' }, { bodyDigest: '0'.repeat(64) }]) {
    await assert.rejects(channel.request('plan', plan));
  }
  assert.equal(state.calls, 2);
  state.tamper = undefined;
  state.responseCap = undefined;
  await assert.rejects(channel.request('plan', plan));
  assert.equal(state.calls, 3);
});

test('host skills drop proofs and replies when owner authorization changes during transport', async t => {
  const { channel, state } = fixture(t);
  state.onChallenge = () => state.policy.policyRevision++;
  await assert.rejects(channel.request('plan', plan), /authority changed/);
  assert.equal(state.calls, 0);
  state.onChallenge = undefined;
  state.onResponse = () => { state.policy.members[0].status = 'disabled'; };
  await assert.rejects(channel.request('plan', plan), /unavailable/);
  assert.equal(state.calls, 1);
  assert.deepEqual(channel.capabilities(), []);
  assert.equal(channel.authority(target), undefined);
  await assert.rejects(channel.request('plan', plan));
  assert.equal(state.challenges, 2);
});

const skill = { manifest: { slug: 'fixture', description: 'Synthetic', modelInvocable: false },
  body: 'Inert fixture.', delivery: { deliveryId: 'fixture-delivery', skillId: 'fixture-skill' }, directory: '/synthetic' };

test('a missing registry, unknown status, live turn or queued prompt never confirms idle', async () => {
  const agents = [];
  const ctx = { get: name => name === 'agents' ? { list: () => agents } : undefined };
  assert.equal(hostIdle({ get() {} }), undefined);
  assert.equal(hostIdle(ctx), true);
  assert.equal(await new HostSkillProvider(ctx, () => true).idle(), undefined);
  agents.push({ status: 'unknown' });
  assert.equal(hostIdle(ctx), undefined);
  agents[0].status = 'running';
  assert.equal(hostIdle(ctx), false);
  agents[0].status = 'idle';
  assert.equal(hostIdle(ctx), undefined);
  agents[0].inbox = { nextStep: [], nextTurn: [{}] };
  assert.equal(hostIdle(ctx), false);
  agents[0].inbox.nextTurn.pop();
  assert.equal(hostIdle(ctx), true);
});

async function exerciseRegistry(registry) {
  let allowed = false;
  const services = { agents: { list: () => [] }, skills: registry };
  const provider = new HostSkillProvider({ get: name => services[name] }, () => allowed);
  try {
    assert.equal(await provider.idle(), true);
    assert.equal(await provider.discover(skill), true);
    allowed = true;
    const current = await registry.get('fixture');
    assert.equal(current.content, skill.body);
    assert.equal(current.invocation.modelInvocable, false);
    assert.equal(current.invocation.userInvocable, true);
    allowed = false;
    assert.equal(await registry.get('fixture'), undefined);
    allowed = true;
    const update = { ...skill, body: 'Updated', delivery: { ...skill.delivery, deliveryId: 'second' } };
    assert.equal(await provider.discover(update), true);
    await provider.restore(skill, update);
    assert.equal((await registry.get('fixture')).content, skill.body);
    // A removal retires only this exact skill. Another skill of the same name is left alone.
    provider.retire({ ...skill, delivery: { ...skill.delivery, skillId: `skill_${'f'.repeat(32)}` } });
    assert.equal((await registry.get('fixture')).content, skill.body);
    provider.retire(skill);
    assert.equal(await registry.get('fixture'), undefined, 'removed at once, although the consumer still allows it');
  } finally { provider.stop(); }
  assert.equal(await registry.get('fixture'), undefined);
}

test('managed discovery validates the winner and gates direct reads after revocation', async () => {
  let registered;
  const registry = {
    registerProvider(create) {
      registered = create({ invalidate() {}, signal: new AbortController().signal });
      return () => { registered = undefined; };
    },
    async snapshot(options) { return { complete: true, skills: await registered.list(options) }; },
    async get(name, options = {}) {
      if (!registered) return;
      const item = (await registered.list(options)).find(item => item.name === name);
      return item && registered.get(item, options);
    },
  };
  await exerciseRegistry(registry);
  const ctx = { get: name => name === 'skills' ? registry : { list: () => [] } };
  const adapter = new HostSkillProvider(ctx, () => true);
  registry.snapshot = async () => ({ complete: false, skills: [] });
  assert.equal(await adapter.discover(skill), false);
  await adapter.restore(undefined, skill);
  registry.snapshot = async () => ({ complete: true, skills: [{ name: 'fixture', provider: 'other' }] });
  assert.equal(await adapter.discover(skill), false);
  adapter.stop();
});

const root = process.env.DSH_SKILL_RUNTIME_ROOT;
test('installed DSH registry rediscovers synthetic provider with no profile or filesystem skills', { skip: !root }, async () => {
  const load = name => import(pathToFileURL(join(root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')).href);
  const { Context } = await load('cordis');
  const { SkillRegistry } = await load('dsh-skill');
  await exerciseRegistry(new SkillRegistry(new Context()));
});

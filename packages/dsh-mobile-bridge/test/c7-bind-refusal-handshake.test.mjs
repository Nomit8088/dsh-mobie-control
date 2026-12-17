// Real Bridge handshake and route code with synthetic keys, leases and gateway policy fixtures.
import assert from 'node:assert/strict';
import { randomBytes, sign, verify } from 'node:crypto';
import test from 'node:test';
import { BOT_DSH_PATH, BOT_TASK_PATH, botTaskSigningBytes, botTaskProofSigningBytes } from '@dsh-mobile/protocol';
import {
  bindRefusalProofSigningBytes, parseBindRefusalChallenge, taskHash, BIND_REFUSAL_VERSION,
} from '@dsh-mobile/protocol/task-journal';
import { Bridge } from '../src/bridge.ts';
import { fixture, issuer, listener, nonce, rpc, send } from './bot-dsh-fixture.mjs';

const methods = ['task/bind', 'task/submit', 'task/status'];
async function setup(t, enabled = true) {
  const f = await fixture(t, true, enabled);
  const pin = randomBytes(32), origin = 'wss://fixture.ts.net:8877';
  await f.plane.reportBusinessEndpoint({ socketUrl: origin + '/mobile/v3', tlsSpkiSha256B64: pin.toString('base64') }, origin + BOT_DSH_PATH);
  f.plane.hasCoordinatedTestAuthority = () => true;
  f.plane.control.registerHost = async () => ({});
  await f.plane.registerHost();
  const actor = { platformId: issuer, nodeId: `bn_${f.node.fingerprint.slice(0, 32)}`, accountId: f.accountId, threadId: 'main',
    botId: 'demo', spaceId: 'space', deviceId: 'device', deviceEpoch: 1, accountEpoch: f.authEpoch.account,
    nodeEpoch: f.authEpoch.node, botGrantEpoch: 1 };
  const payload = { scope: actor, target: { grantEpoch: 8 }, text: '  demo\r\n' };
  const command = { platformId: actor.platformId, nodeId: actor.nodeId, accountId: actor.accountId, botId: actor.botId,
    spaceId: actor.spaceId, hostId: f.hostId, taskId: 'task_1', commandId: 'cmd_1', kind: 'bind', revision: 0,
    payloadDigest: taskHash(payload) };
  const offer = (requestedCaps, patch = {}) => {
    const { signature, ...base } = f.lease(patch);
    const unsigned = { ...base, purpose: 'bot-task-lease', payload: { ...base.payload, policyRevision: 1,
      tlsSpkiSha256B64: pin.toString('base64url'), tailnetEndpoint: origin + BOT_TASK_PATH, capabilities: [...methods, 'task/context/put'],
      requestedCaps, purpose: 'task', taskId: command.taskId, scopeDigest: taskHash(actor) } };
    return { t: 'platform/task-offer', schemaVersion: 2, connectionNonce: nonce(), lease: { ...unsigned,
      signature: sign(null, botTaskSigningBytes(unsigned), f.gateway.privateKey).toString('base64url') } };
  };
  return { f, actor, payload, command, offer };
}
function challengeProof(f, offer, challenge, bytes) {
  const digest = taskHash(offer);
  assert.equal(verify(null, bytes('host-proof', digest, challenge.nonce), f.host.publicKey,
    Buffer.from(challenge.hostProof, 'base64url')), true);
  return sign(null, bytes('bot-node-proof', digest, challenge.nonce), f.node.privateKey).toString('base64url');
}

test('v3 handshake negotiates bind refusal only with both authenticated sides', async t => {
  const { f, offer } = await setup(t);
  const v2 = offer(['task/bind']);
  const v3 = { ...v2, schemaVersion: 3, bindRefusal: BIND_REFUSAL_VERSION };
  const h = f.plane.createBotDshHandshake(true, true);
  assert.equal(h.channel, undefined);
  const challenge = h.offer(v3);
  assert.equal(challenge.t, 'platform/task-challenge');
  assert.equal(challenge.schemaVersion, 3);
  assert.equal(challenge.bindRefusal, BIND_REFUSAL_VERSION);
  assert.deepEqual(parseBindRefusalChallenge(challenge), challenge);
  const nodeProof = challengeProof(f, v3, challenge, bindRefusalProofSigningBytes);
  assert.equal(typeof nodeProof, 'string');
  assert.equal(h.channel, undefined);
  // A proof made in the v2 transcript domain cannot complete the v3 handshake.
  const digest = taskHash(v3);
  const wrong = sign(null, (await import('@dsh-mobile/protocol')).botTaskProofSigningBytes('bot-node-proof', digest, challenge.nonce),
    f.node.privateKey).toString('base64url');
  assert.deepEqual(h.hello({ t: 'platform/task-hello', schemaVersion: 3, botNodeProof: wrong }), { code: 'auth/invalid' });
  assert.equal(h.channel, undefined);
  const h2 = f.plane.createBotDshHandshake(true, true);
  const c2 = h2.offer(v3);
  assert.equal(c2.schemaVersion, 3);
  assert.deepEqual(h2.hello({ t: 'platform/task-hello', schemaVersion: 3, botNodeProof: challengeProof(f, v3, c2, bindRefusalProofSigningBytes) }), { lease: v3.lease });
  assert.deepEqual(h2.channel, { authenticated: true, hostVersion: BIND_REFUSAL_VERSION, nodeVersion: BIND_REFUSAL_VERSION });
  assert.equal(h2.version, 3);
  // v2 endpoints keep the original transcript and never obtain a channel.
  const legacy = f.plane.createBotDshHandshake(true, true);
  const legacyChallenge = legacy.offer(v2);
  assert.equal(legacyChallenge.schemaVersion, 2);
  assert.equal('bindRefusal' in legacyChallenge, false);
  assert.deepEqual(legacy.hello({ t: 'platform/task-hello', schemaVersion: 2, botNodeProof: challengeProof(f, v2, legacyChallenge, (await import('@dsh-mobile/protocol')).botTaskProofSigningBytes) }), { lease: v2.lease });
  assert.equal(legacy.version, 2);
  assert.equal(legacy.channel, undefined);
});

test('bind refusal stays unadvertised unless the task writer enables it; malformed v3 never negotiates', async t => {
  const { f, offer } = await setup(t);
  const v2 = offer(['task/bind']);
  const v3 = { ...v2, schemaVersion: 3, bindRefusal: BIND_REFUSAL_VERSION };
  // New plane with taskWrites enabled but the optional capability left off (the default).
  assert.equal(f.plane.createBotDshHandshake(true).offer(v3).code, 'protocol/bad-frame');
  assert.equal(f.plane.createBotDshHandshake(true, false).offer(v3).code, 'protocol/bad-frame');
  for (const bad of [{ ...v3, bindRefusal: undefined }, { ...v3, bindRefusal: 'task.bindRefusal/v2' }, { ...v3, extra: 1 },
    { ...v3, schemaVersion: 2 }]) {
    assert.equal(f.plane.createBotDshHandshake(true, true).offer(bad).code, 'protocol/bad-frame');
  }
  // Default plane (no taskWrites) refuses v3 even if the caller asks for it.
  const off = await setup(t, false);
  assert.equal(off.f.plane.createBotDshHandshake(true, true).offer({ ...off.offer(['task/bind']), schemaVersion: 3, bindRefusal: BIND_REFUSAL_VERSION }).code,
    'protocol/bad-frame');
});

test('Bridge routes bind and bind status through the negotiated adapter, never the legacy run', async t => {
  const { actor, payload, command, offer } = await setup(t);
  const calls = [];
  const adapter = {
    async run(c, p, status, recheck, a) { recheck(); calls.push(['run', c.kind, status, p === undefined]); return null; },
    async runNegotiatedBind(c, p, status, recheck, a, channel) {
      recheck(); calls.push(['bind', c.kind, status, p === undefined, channel.hostVersion]); return null;
    },
  };
  const bridge = new Bridge({ get: () => undefined }, {}, { taskWrites: true, now: () => 1700000000000 }, undefined, adapter);
  const channel = { authenticated: true, hostVersion: BIND_REFUSAL_VERSION, nodeVersion: BIND_REFUSAL_VERSION };
  const scope = (method, withChannel) => ({ taskWrites: true, accountId: actor.accountId, nodeId: actor.nodeId,
    taskLease: offer([method]).lease, authorize() {}, ...(withChannel ? { bindChannel: channel } : {}) });
  await bridge.handleTaskRequest(scope('task/bind', true), { id: 'r1', method: 'task/bind', args: { scope: actor, command, payload } });
  assert.deepEqual(calls.pop(), ['bind', 'bind', false, false, BIND_REFUSAL_VERSION]);
  await bridge.handleTaskRequest(scope('task/status', true), { id: 'r2', method: 'task/status', args: { scope: actor, command } });
  assert.deepEqual(calls.pop(), ['bind', 'bind', true, true, BIND_REFUSAL_VERSION]);
  await bridge.handleTaskRequest(scope('task/bind', false), { id: 'r3', method: 'task/bind', args: { scope: actor, command, payload } });
  assert.deepEqual(calls.pop(), ['run', 'bind', false, false]);
  const message = { ...command, kind: 'message' };
  await bridge.handleTaskRequest(scope('task/submit', true), { id: 'r4', method: 'task/submit', args: { scope: actor, command: { ...message, payloadDigest: taskHash(payload) }, payload } });
  assert.deepEqual(calls.pop(), ['run', 'message', false, false]);
  // An adapter without the negotiated entry keeps the legacy path even with a channel.
  const legacy = new Bridge({ get: () => undefined }, {}, { taskWrites: true }, undefined,
    { async run(c, p, status) { calls.push(['legacy', c.kind, status]); return null; } });
  await legacy.handleTaskRequest(scope('task/bind', true), { id: 'r5', method: 'task/bind', args: { scope: actor, command, payload } });
  assert.deepEqual(calls.pop(), ['legacy', 'bind', false]);
  // A channel is not a write switch.
  await assert.rejects(bridge.handleTaskRequest({ ...scope('task/bind', true), taskWrites: false },
    { id: 'r6', method: 'task/bind', args: { scope: actor, command, payload } }), { code: 'permission/denied' });
});


test('the authenticated v3 transport exposes its channel to the Bridge route; v2 never does', async t => {
  const { f, actor, payload, command, offer } = await setup(t);
  const original = f.plane.createBotDshHandshake.bind(f.plane);
  f.plane.createBotDshHandshake = (tasks, bindRefusal) => original(tasks, bindRefusal ?? true);
  const calls = [];
  const adapter = {
    async run(c, p, status) { calls.push(['run', c.kind]); return null; },
    async runNegotiatedBind(c, p, status, recheck, a, channel) {
      recheck(); calls.push(['bind', c.kind, channel.hostVersion]); return null;
    },
  };
  const bridge = new Bridge({ get: () => undefined }, {}, { taskWrites: true }, undefined, adapter);
  const { open } = await listener(t, f, { tasks: true, onRequest: (scope, frame) => bridge.handleTaskRequest(scope, frame) });
  const v3 = { ...offer(['task/bind']), schemaVersion: 3, bindRefusal: BIND_REFUSAL_VERSION };
  const socket = await open(BOT_TASK_PATH);
  const challenge = await send(socket, v3);
  assert.equal(challenge.schemaVersion, 3);
  const proof = sign(null, bindRefusalProofSigningBytes('bot-node-proof', taskHash(v3), challenge.nonce), f.node.privateKey).toString('base64url');
  assert.deepEqual(await send(socket, { t: 'platform/task-hello', schemaVersion: 3, botNodeProof: proof }),
    { t: 'platform/task-accepted', schemaVersion: 3, bindRefusal: BIND_REFUSAL_VERSION });
  const created = await rpc(socket, 'task/bind', { scope: actor, command, payload });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.deepEqual(calls.pop(), ['bind', 'bind', BIND_REFUSAL_VERSION]);
  await socket.close?.();

  const legacy = await open(BOT_TASK_PATH);
  const v2 = offer(['task/bind']);
  const c2 = await send(legacy, v2);
  assert.equal(c2.schemaVersion, 2);
  const p2 = sign(null, botTaskProofSigningBytes('bot-node-proof', taskHash(v2), c2.nonce), f.node.privateKey).toString('base64url');
  assert.deepEqual(await send(legacy, { t: 'platform/task-hello', schemaVersion: 2, botNodeProof: p2 }),
    { t: 'platform/task-accepted', schemaVersion: 2 });
  const legacyCreated = await rpc(legacy, 'task/bind', { scope: actor, command, payload });
  assert.equal(legacyCreated.ok, true);
  assert.deepEqual(calls.pop(), ['run', 'bind']);
});

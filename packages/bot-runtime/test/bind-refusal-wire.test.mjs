// Synthetic task host speaking the real v3/v2 wire with synthetic keys. No network, no real host.
import assert from 'node:assert/strict';
import { randomBytes, sign, verify } from 'node:crypto';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import * as p from '@dsh-mobile/protocol';
import { platformCanonicalJson } from '@dsh-mobile/protocol';
import {
  BIND_REFUSAL_VERSION, bindRefusalProof, bindRefusalProofSigningBytes, parseBindRefusalChallenge, parseBindRefusalHello,
  parseBindRefusalOffer, taskHash, TaskJournal,
} from '@dsh-mobile/protocol/task-journal';
import { generateBotEd25519KeyPair, nodeSha256Hex } from '../lib/admission.js';
import { createDshTaskCall, createDshTaskLookup } from '../lib/dsh-task-call.js';

function hostFixture(state) {

  const nodeKeyPair = generateBotEd25519KeyPair(), host = generateBotEd25519KeyPair();
  const nodeId = `bn_${nodeKeyPair.fingerprint.slice(0, 32)}`, hostId = `h_${host.fingerprint.slice(0, 32)}`;
  const accountId = `acc_${'A'.repeat(22)}`;
  const directory = { schemaVersion: 1, accountId, hostId, nodeId, nodeKeyFingerprint: nodeKeyPair.fingerprint,
    hostPublicKey: host.publicKeyB64Url, authEpoch: { account: 1, host: 2, membership: 3, node: 4 }, botHostGrantEpoch: 1,
    policyRevision: 4, issuedAt: 1000, expiresAt: 26000, capabilities: ['task/bind', 'task/status'],
    tailnetEndpoint: 'wss://host.ts.net:8888/mobile/bot-v2', tlsSpkiSha256B64: 'A'.repeat(43) };
  const metrics = { dial: 0, sent: 0, versions: [], offers: [] };
  const sync = {
    getTrustedTime: () => ({ now: 1000, trusted: true, lastTrustedNow: 1000 }),
    taskDirectory: async () => ({ payload: directory }),
    issueTaskLease: async (request) => {
      const payload = { ...directory, leaseId: `lease_${'A'.repeat(22)}`, purpose: request.purpose, taskId: request.taskId,
        requestedCaps: request.requestedCaps, scopeDigest: request.scopeDigest };
      const unsigned = { schemaVersion: 1, issuer: 'fixture', kid: 'b'.repeat(64), purpose: 'bot-task-lease',
        audience: { kind: 'host', hostId }, payload };
      return { ...unsigned, signature: sign(null, p.botTaskSigningBytes(unsigned), host.privateKey).toString('base64url') };
    },
  };
  const dial = async () => {
    const v3 = state.versions?.[metrics.dial] ?? state.v3;
    metrics.dial++;
    let version = 2; let nonce; let digest; let sessionNonce;
    const queue = [];
    const respond = (request) => {
      if (request.t === 'platform/task-offer') {
        const offeredV3 = request.schemaVersion === 3;
        metrics.offers.push(request.schemaVersion);
        if (offeredV3) {
          if (!v3 || !parseBindRefusalOffer(request)) {
            queue.push(JSON.stringify({ t: 'platform/bot-rejected', schemaVersion: 1, code: 'protocol/bad-frame' }));
            return;
          }
          version = 3;
        } else {
          assert.ok(p.parseBotTaskOffer(request));
          version = 2;
        }
        digest = nodeSha256Hex(Buffer.from(platformCanonicalJson(request)));
        sessionNonce = randomBytes(32).toString('base64url');
        const bytes = version === 3 ? bindRefusalProofSigningBytes : p.botTaskProofSigningBytes;
        const hostProof = sign(null, bytes('host-proof', digest, sessionNonce), host.privateKey).toString('base64url');
        metrics.versions.push(version);
        queue.push(JSON.stringify(version === 3
          ? { t: 'platform/task-challenge', schemaVersion: 3, nonce: sessionNonce, hostProof, bindRefusal: BIND_REFUSAL_VERSION }
          : { t: 'platform/task-challenge', schemaVersion: 2, nonce: sessionNonce, hostProof }));
        return;
      }
      if (request.t === 'platform/task-hello') {
        const bytes = version === 3 ? bindRefusalProofSigningBytes : p.botTaskProofSigningBytes;
        const hello = version === 3 ? parseBindRefusalHello(request) : p.parseBotTaskHello(request);
        assert.ok(hello);
        assert.equal(verify(null, bytes('bot-node-proof', digest, sessionNonce),
          nodeKeyPair.publicKey, Buffer.from(request.botNodeProof, 'base64url')), true);
        queue.push(JSON.stringify(version === 3
          ? { t: 'platform/task-accepted', schemaVersion: 3, bindRefusal: BIND_REFUSAL_VERSION }
          : { t: 'platform/task-accepted', schemaVersion: 2 }));
        return;
      }
      metrics.sent++;
      queue.push(JSON.stringify({ t: 'res', id: request.id, ok: true, value: version === 3 ? state.proof : state.fallbackReceipt }));
    };
    return { send(text) { respond(JSON.parse(text)); }, async next() { return queue.shift(); }, close() {} };
  };
  return { nodeKeyPair, host, hostId, nodeId, accountId, metrics, sync, dial };
}

function commandFor(f, payload) {
  return { platformId: 'platform', accountId: f.accountId, nodeId: f.nodeId, botId: 'bot', spaceId: 'space',
    hostId: f.hostId, taskId: 'task_1', kind: 'bind', revision: 1,
    commandId: taskHash(['task_1', 'bind', 'initial']), payloadDigest: taskHash(payload) };
}
function scopeFor(f) {
  return { platformId: 'platform', accountId: f.accountId, nodeId: f.nodeId, botId: 'bot', spaceId: 'space', deviceId: 'device' };
}
function payloadFor(f) {
  return { scope: scopeFor(f),
    target: { hostId: f.hostId, workspaceId: 'repo', projectId: 'demo', versionFamily: 'v1', grantEpoch: 1 },
    grantId: 'g', actions: ['inspect'], contextId: 'ctx', contextDigest: taskHash([]), expiresAt: 100000 };
}
function buildProof(f, payload) {
  const command = commandFor(f, payload);
  const db = new DatabaseSync(':memory:');
  const journal = new TaskJournal(db);
  const { receipt } = journal.begin(command, undefined, { side: 'node', nodeVersion: BIND_REFUSAL_VERSION, payload });
  db.close();
  const requestId = receipt.requestId, targetDigest = taskHash(payload.target);
  const ctx = { command, original: { taskId: command.taskId, commandId: command.commandId, requestId }, targetDigest, payload,
    hostVersion: BIND_REFUSAL_VERSION, nodeVersion: BIND_REFUSAL_VERSION };
  const proof = bindRefusalProof(ctx, { taskId: command.taskId, commandId: command.commandId, requestId,
    payloadDigest: command.payloadDigest, targetDigest, stage: 'refused-before-create', sourceSeq: 1, refusal: 'busy' });
  assert.ok(proof);
  return { command, requestId, proof };
}
const options = (f) => ({ sync: f.sync, nodeKeyPair: f.nodeKeyPair, dial: f.dial, scope: scopeFor(f),
  authorize() {}, signal: new AbortController().signal });

test('node negotiates v3 only when opted in; old host falls back to v2 with no channel', async () => {
  const v3State = { v3: true, proof: null, fallbackReceipt: null };
  const v3Host = hostFixture(v3State);
  const v3Payload = payloadFor(v3Host);
  const built = buildProof(v3Host, v3Payload);
  v3State.proof = built.proof;
  const call = createDshTaskCall({ ...options(v3Host), bindRefusal: true, verifyHostGrant() {} });
  let reported;
  const result = await call(built.command, v3Payload, false, c => { reported = c; });
  assert.deepEqual(result, built.proof);
  assert.equal(call.bindChannel, undefined);
  assert.deepEqual(reported, { authenticated: true, hostVersion: BIND_REFUSAL_VERSION, nodeVersion: BIND_REFUSAL_VERSION });
  assert.equal(call.bindRefusal, true);
  assert.equal(v3Host.metrics.dial, 1);
  assert.deepEqual(v3Host.metrics.versions, [3]);

  // Old host rejects v3 unparsed; the node redials once with v2 and surfaces no bind refusal channel.
  const legacyState = { v3: false, proof: null, fallbackReceipt: null };
  const legacy = hostFixture(legacyState);
  const legacyPayload = payloadFor(legacy);
  const legacyCommand = commandFor(legacy, legacyPayload);
  const legacyReceipt = { requestId: buildProof(legacy, legacyPayload).requestId, phase: 'unknown' };
  legacyState.fallbackReceipt = legacyReceipt;
  const oldCall = createDshTaskCall({ ...options(legacy), bindRefusal: true, verifyHostGrant() {} });
  assert.deepEqual(await oldCall(legacyCommand, legacyPayload, false), legacyReceipt);
  assert.equal(oldCall.bindChannel, undefined);
  assert.deepEqual(legacy.metrics.versions, [2]);
  assert.deepEqual(legacy.metrics.offers, [3, 2]);
  assert.equal(legacy.metrics.dial, 2);

  // Default off: this node does not even offer v3 to a capable host.
  const offState = { v3: true, proof: null, fallbackReceipt: null };
  const off = hostFixture(offState);
  const offPayload = payloadFor(off);
  const offCall = createDshTaskCall({ ...options(off), verifyHostGrant() {} });
  await offCall(buildProof(off, offPayload).command, offPayload, false);
  assert.deepEqual(off.metrics.versions, [2]);
  assert.deepEqual(off.metrics.offers, [2]);
  assert.equal(offCall.bindChannel, undefined);
  assert.equal(offCall.bindRefusal, false);
});

test('lookup consumes a negotiated bind refusal from the proof reply on the same connection', async () => {
  const state = { v3: true, proof: null, fallbackReceipt: null };
  const host = hostFixture(state);
  const payload = payloadFor(host);
  const built = buildProof(host, payload);
  state.proof = built.proof;
  const lookup = createDshTaskLookup({ ...options(host), bindRefusal: true, resolveGrantEpoch: () => 1 });
  let reported;
  assert.deepEqual(await lookup(built.command, built.requestId, 1, c => { reported = c; }), built.proof);
  assert.equal(lookup.bindChannel, undefined);
  assert.deepEqual(reported, { authenticated: true, hostVersion: BIND_REFUSAL_VERSION, nodeVersion: BIND_REFUSAL_VERSION });
  assert.deepEqual(host.metrics.versions, [3]);
});

for (const mode of ['send','lookup']) test(`${mode}: overlapping v3/v2, fallback and forged v2 proof stay isolated`, async () => {
  const state = { versions: [true,false,false,false,false], v3:false };
  const f = hostFixture(state), payload = payloadFor(f);
  const {command,requestId,proof} = buildProof(f,payload);
  state.proof = proof;
  state.fallbackReceipt = {requestId,phase:'unknown'};
  const send = mode === 'send';
  const client = send ? createDshTaskCall({...options(f),bindRefusal:true,verifyHostGrant(){}})
    : createDshTaskLookup({...options(f),bindRefusal:true,resolveGrantEpoch:()=>1});
  const channels = [];
  const run = i => client(command,send ? payload : requestId,send ? false : 1,c => channels.push([i,c.authenticated]));
  assert.deepEqual(await Promise.all([run(0),run(1)]),[proof,state.fallbackReceipt]);
  assert.deepEqual(await run(2),state.fallbackReceipt);
  state.fallbackReceipt = proof;
  await assert.rejects(run(3));
  assert.deepEqual(channels,[[0,true]]);
  assert.equal(client.bindChannel,undefined);
  const forged = createDshTaskLookup({...options(f),resolveGrantEpoch:()=>1,
    bindChannel:{authenticated:true,nodeVersion:BIND_REFUSAL_VERSION,hostVersion:BIND_REFUSAL_VERSION}});
  await assert.rejects(forged(command,requestId,1));
});

import { appClientFor, connectWs, createTaskServerFixture } from './p456-transport-fixture.mjs';
for (const mode of ['off','client-only','missing-view','revoked','authorized']) test(`bind refusal admission: ${mode}`,async t => {
  const f = await createTaskServerFixture(t,{taskWrites:mode !== 'off', taskBindRefusalEnabled:mode !== 'client-only'});
  if (mode === 'revoked') f.revokeDsh();
  const ws = connectWs(f.url);
  t.after(()=>ws.close());
  await ws.waitOpen();
  const caps = [p.BOT_CAP_CORE,p.BOT_CAP_THREADS,p.BOT_CAP_SKILLS,p.BOT_CAP_MANAGED_SKILLS,p.BOT_CAP_DSH_DISPATCH,
    p.BOT_CAP_TASKS,p.BOT_CAP_TASKS_EXECUTE,p.BOT_CAP_TASK_BIND_REFUSAL];
  if (mode !== 'missing-view') caps.push(p.BOT_CAP_TASKS_VIEW);
  const accepted = await ws.handshake(appClientFor(f),caps);
  assert.equal(accepted.t,'bot/accepted');
  assert.equal(accepted.context.negotiatedCaps.includes(p.BOT_CAP_TASK_BIND_REFUSAL),mode === 'authorized');
});

for (const mode of ['off', 'old-app', 'no-anchors', 'no-view', 'no-execute', 'revoked', 'authorized']) {
  test(`original task anchors admission: ${mode}`, async t => {
    const f = await createTaskServerFixture(t, { taskWrites: mode !== 'off', taskBindRefusalEnabled: false });
    if (mode === 'revoked') f.revokeDsh();
    const ws = connectWs(f.url);
    t.after(() => ws.close());
    await ws.waitOpen();
    const caps = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_SKILLS, p.BOT_CAP_MANAGED_SKILLS,
      p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_TASKS];
    if (!['old-app', 'no-anchors'].includes(mode)) caps.push(p.BOT_CAP_TASK_ANCHORS);
    if (mode !== 'old-app') caps.push(p.BOT_CAP_TASK_COMMAND_READ);
    if (mode !== 'no-view') caps.push(p.BOT_CAP_TASKS_VIEW);
    if (mode !== 'no-execute') caps.push(p.BOT_CAP_TASKS_EXECUTE);
    const accepted = await ws.handshake(appClientFor(f), caps);
    assert.equal(accepted.t, 'bot/accepted');
    const context = p.parseBotContextV1(accepted.context);
    assert.ok(context);
    assert.equal(context.negotiatedCaps.includes(p.BOT_CAP_TASK_ANCHORS), mode === 'authorized');
    assert.equal(context.negotiatedCaps.includes(p.BOT_CAP_TASK_COMMAND_READ), mode === 'authorized');
    assert.equal(context.taskCommandRead, mode === 'authorized' ? true : undefined);
    assert.equal(context.taskAnchors, mode === 'authorized' ? true : undefined);
    assert.equal(context.tasksExecute, ['off', 'no-execute', 'revoked'].includes(mode) ? undefined : true);
  });
}

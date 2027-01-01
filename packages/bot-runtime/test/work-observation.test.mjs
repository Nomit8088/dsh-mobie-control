import assert from 'node:assert/strict';
import { randomBytes, sign } from 'node:crypto';
import test from 'node:test';
import { botDshProofSigningBytes } from '@dsh-mobile/protocol';
import { generateBotEd25519KeyPair, nodeSha256Hex } from '../lib/admission.js';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';

const actor = { accountId: 'account', botId: 'bot', nodeId: 'node', context: { dshDispatch: true, managedSkillSpaceId: 'space' },
  scope: { threadId: 'thread', botGrantEpoch: 4, permissions: { dshDispatch: true } } };
const target = { hostId: 'h_' + '1'.repeat(32), grantEpoch: 3, switchRevision: 2, workspaceId: 'ws', sessionId: 's', requestId: 'bot_' + '1'.repeat(32) };
const base = { sourceId: 'a'.repeat(64), runId: 'b'.repeat(64), requestId: target.requestId, at: 27, revision: 8, kind: 'turn_end' };
const checklist = { passed: 2, total: 2, truncated: false };
const signal = new AbortController().signal;

function fixture({ work = true, timeline = true, observe = true, policy = true, response, deny = false, revoke = false } = {}) {
  const host = { hostId: target.hostId, grantEpoch: target.grantEpoch };
  const key = generateBotEd25519KeyPair();
  const calls = [];
  const service = new BotDshDispatch({
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      getAccountPolicy: () => ({ status: 'enabled', permissions: actor.scope.permissions, dshHosts: [{ ...host }] }) },
    ledger: { getDshDispatchSettings: () => ({ enabled: true, revision: 2 }) }, nodeKeyPair: generateBotEd25519KeyPair(),
    issueLease: async () => ({ payload: { leaseId: 'lease', hostPublicKey: key.publicKeyB64Url,
      authEpoch: { account: 1, host: 2, membership: 1, node: 1 }, ...(policy && { policyRevision: 4 }) } }),
    dial: async () => {
      let reply, offer;
      return { observeAdvertised: observe, timelineAdvertised: timeline, workObserveAdvertised: work,
        send(text) {
          const frame = JSON.parse(text);
          if (frame.t === 'platform/bot-offer') {
            offer = frame;
            const nonce = randomBytes(32).toString('base64url');
            const proof = botDshProofSigningBytes('host-proof', nodeSha256Hex(Buffer.from(text)), nonce);
            reply = { t: 'platform/bot-challenge', schemaVersion: 1, nonce, hostProof: sign(null, proof, key.privateKey).toString('base64url') };
          } else if (frame.t === 'platform/bot-hello') {
            reply = { t: 'platform/bot-accepted', schemaVersion: 1, ...(offer.observe && { observe: offer.observe.capability }),
              ...(offer.timeline && { timeline: offer.timeline.capability }) };
          } else {
            calls.push([frame.method, frame.args, !!offer.timeline]);
            if (revoke) host.grantEpoch++;
            const record = response ?? { ...base, ...(frame.args.work && { checklist }) };
            reply = { t: 'res', id: frame.id, ok: !deny, ...(deny ? { error: { code: 'permission/denied' } } : { value: { records: [record], resetRequired: false } }) };
          }
        }, async next() { return JSON.stringify(reply); }, close() {} };
    },
  });
  return { calls, service };
}

test('observeWork uses both negotiated scopes on one connection, and never upgrades observe', async () => {
  const { service, calls } = fixture();
  assert.deepEqual(await service.observeWork(actor, target, signal), { ...base, checklist });
  assert.deepEqual(await service.observe(actor, target, signal), base);
  const args = { requestId: target.requestId, sessionId: 's' };
  assert.deepEqual(calls, [['coord/observe', { ...args, work: { workspaceId: 'ws', botId: 'bot', spaceId: 'space', threadId: 'thread', botGrantEpoch: 4, switchRevision: 2 } }, true],
    ['coord/observe', args, false]]);
});

test('legacy peers, unknown policy or missing workspace only get the legacy request', async () => {
  for (const options of [{ work: false }, { timeline: false }, { policy: false }, { noWorkspace: true }]) {
    const { service, calls } = fixture(options);
    assert.deepEqual(await service.observeWork(actor, options.noWorkspace ? { ...target, workspaceId: undefined } : target, signal), base);
    assert.deepEqual(calls, [['coord/observe', { requestId: target.requestId, sessionId: 's' }, false]]);
  }
  const { service, calls } = fixture({ observe: false });
  assert.equal(await service.observeWork(actor, target, signal), null);
  assert.deepEqual(calls, []);
});

test('no broader retry after malformed proof, denial, in-flight revocation or a mismatched request', async () => {
  for (const [options, code] of [[{ deny: true }, 'permission/denied'], [{ revoke: true }, 'dsh/target-changed'],
    [{ work: false, response: { ...base, checklist } }, 'dsh/result-unknown'],
    [{ response: { ...base, requestId: 'bot_' + '2'.repeat(32), checklist } }, 'dsh/result-unknown']]) {
    const { service, calls } = fixture(options);
    await assert.rejects(service.observeWork(actor, target, signal), { code });
    assert.equal(calls.length, 1);
  }
});

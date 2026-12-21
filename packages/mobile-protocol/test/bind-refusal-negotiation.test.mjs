import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import * as p from '../src/index.ts';
import * as j from '../src/task-journal.ts';
import { newKey, trustKey, trustKeyset, verifyRaw } from './trust-fixtures.mjs';

const authority = newKey(), host = newKey(), issuer = 'platform-fixture';
const accountId = `acc_${'A'.repeat(22)}`, hostId = `h_${host.kid.slice(0, 32)}`, nodeId = `bn_${'b'.repeat(32)}`;
const target = { tailnetEndpoint: `wss://host.test.ts.net:8123${p.BOT_TASK_PATH}`, tlsSpkiSha256B64: 'A'.repeat(43), policyRevision: 3 };
const directory = { ...target, schemaVersion: 1, accountId, hostId, nodeId, nodeKeyFingerprint: 'b'.repeat(64),
  hostPublicKey: host.publicKey, authEpoch: { account: 1, host: 2, membership: 3, node: 4 }, botHostGrantEpoch: 2, policyRevision: 1,
  issuedAt: 1000, expiresAt: 26000, capabilities: ['task/bind', 'task/status'] };
const lease = (() => {
  const input = { schemaVersion: 1, issuer, kid: authority.kid, purpose: 'bot-task-lease', audience: { kind: 'host', hostId },
    payload: { ...directory, leaseId: `lease_${'A'.repeat(22)}`, scopeDigest: 'e'.repeat(64), purpose: 'task', taskId: 'task_123',
      requestedCaps: ['task/bind'] } };
  return { ...input, signature: sign(null, p.botTaskSigningBytes(input), authority.privateKey).toString('base64url') };
})();
const nonce = newKey().publicKey;
const proof64 = Buffer.alloc(64, 1).toString('base64url');
const v2 = { t: 'platform/task-offer', schemaVersion: 2, lease, connectionNonce: nonce };
const v3 = { ...v2, schemaVersion: 3, bindRefusal: j.BIND_REFUSAL_VERSION };
const v2Challenge = { t: 'platform/task-challenge', schemaVersion: 2, nonce, hostProof: proof64 };
const v3Challenge = { ...v2Challenge, schemaVersion: 3, bindRefusal: j.BIND_REFUSAL_VERSION };
const v2Hello = { t: 'platform/task-hello', schemaVersion: 2, botNodeProof: proof64 };
const v3Hello = { ...v2Hello, schemaVersion: 3 };
const v3Accepted = { t: 'platform/task-accepted', schemaVersion: 3, bindRefusal: j.BIND_REFUSAL_VERSION };

test('dual authenticated matching capability only', () => {
  const channel = j.agreeBindRefusal({ authenticated: true, version: j.BIND_REFUSAL_VERSION },
    { authenticated: true, version: j.BIND_REFUSAL_VERSION });
  assert.deepEqual(channel, { authenticated: true, hostVersion: j.BIND_REFUSAL_VERSION, nodeVersion: j.BIND_REFUSAL_VERSION });
  assert.equal(Object.isFrozen(channel), true);
  assert.equal(j.negotiatedBind(channel), true);
  const bad = [
    [{ authenticated: false, version: j.BIND_REFUSAL_VERSION }, { authenticated: true, version: j.BIND_REFUSAL_VERSION }],
    [{ authenticated: true, version: j.BIND_REFUSAL_VERSION }, { authenticated: false, version: j.BIND_REFUSAL_VERSION }],
    [{ authenticated: true, version: 'task.bindRefusal/v2' }, { authenticated: true, version: j.BIND_REFUSAL_VERSION }],
    [{ authenticated: true, version: j.BIND_REFUSAL_VERSION }, { authenticated: true, version: 'task.bindRefusal/v2' }],
    [{ authenticated: true }, { authenticated: true, version: j.BIND_REFUSAL_VERSION }],
    [{}, {}],
    [undefined, undefined],
  ];
  for (const [node, hostClaim] of bad) assert.equal(j.agreeBindRefusal(node, hostClaim), undefined);
});

test('v3 is a separate strict handshake, old v2 parsers never accept it and v3 never accepts v2', () => {
  assert.deepEqual(j.parseBindRefusalOffer(v3), v3);
  assert.deepEqual(j.parseBindRefusalChallenge(v3Challenge), v3Challenge);
  assert.deepEqual(j.parseBindRefusalHello(v3Hello), v3Hello);
  assert.deepEqual(j.parseBindRefusalAccepted(v3Accepted), v3Accepted);
  for (const value of [v2, { ...v3, schemaVersion: 2 }, { ...v3, bindRefusal: 'task.bindRefusal/v2' },
    { ...v3, extra: 1 }, { t: v3.t, schemaVersion: 3, lease, connectionNonce: nonce }]) {
    assert.equal(j.parseBindRefusalOffer(value), null);
  }
  assert.equal(j.parseBindRefusalChallenge(v2Challenge), null);
  assert.equal(j.parseBindRefusalChallenge({ ...v3Challenge, extra: 1 }), null);
  assert.equal(j.parseBindRefusalHello(v2Hello), null);
  assert.equal(j.parseBindRefusalHello({ ...v3Hello, extra: 1 }), null);
  assert.equal(j.parseBindRefusalAccepted({ t: 'platform/task-accepted', schemaVersion: 2 }), null);
  assert.equal(j.parseBindRefusalAccepted({ ...v3Accepted, bindRefusal: 'other' }), null);
  // The unchanged v2 parser still rejects the v3 envelope (strict old endpoint behaviour).
  assert.equal(p.parseBotTaskOffer(v3), null);
  assert.equal(p.parseBotTaskChallenge(v3Challenge), null);
  assert.equal(p.parseBotTaskHello(v3Hello), null);
  assert.deepEqual(p.parseBotTaskOffer(v2), v2);
});

test('v3 transcript domain is distinct from v2 and binds role, digest and host nonce', () => {
  const digest = p.platformCanonicalJson(v3);
  const canonical = p.trustSha256Hex(Buffer.from(digest));
  const key = sign(null, j.bindRefusalProofSigningBytes('host-proof', canonical, nonce), host.privateKey);
  assert.equal(verifyRaw(p.b64urlDecode(host.publicKey), j.bindRefusalProofSigningBytes('host-proof', canonical, nonce), key), true);
  for (const bytes of [j.bindRefusalProofSigningBytes('bot-node-proof', canonical, nonce),
    j.bindRefusalProofSigningBytes('host-proof', p.trustSha256Hex(Buffer.from(p.platformCanonicalJson(v2))), nonce),
    j.bindRefusalProofSigningBytes('host-proof', canonical, newKey().publicKey),
    p.botTaskProofSigningBytes('host-proof', canonical, nonce)]) {
    assert.equal(verifyRaw(p.b64urlDecode(host.publicKey), bytes, key), false);
  }
  assert.throws(() => j.bindRefusalProofSigningBytes('other', canonical, nonce), TypeError);
  assert.throws(() => j.bindRefusalProofSigningBytes('host-proof', 'bad', nonce), TypeError);
  assert.throws(() => j.bindRefusalProofSigningBytes('host-proof', canonical, 'bad'), TypeError);
});

const scope = { platformId: 'platform', accountId: 'owner', nodeId: 'node', botId: 'bot', spaceId: 'space', deviceEpoch: 1 };
const payload = { scope, target: { hostId: 'mac', workspaceId: 'repo', projectId: 'demo', versionFamily: 'v1', grantEpoch: 1 },
  grantId: 'g', actions: ['inspect'], contextId: 'ctx', contextDigest: j.taskHash([]), expiresAt: 1000 };
const command = { platformId: 'platform', accountId: 'owner', nodeId: 'node', botId: 'bot', spaceId: 'space', hostId: 'mac',
  kind: 'bind', taskId: 't', commandId: j.taskHash(['t', 'bind', 'initial']), revision: 1, payloadDigest: j.taskHash(payload) };
const channel = { authenticated: true, hostVersion: j.BIND_REFUSAL_VERSION, nodeVersion: j.BIND_REFUSAL_VERSION };

test('node intent without a connection never publishes a refusal; only an observed negotiated proof does', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const journal = new j.TaskJournal(db);
  // Node-local intent: records the node's own version only, no authenticated host capability.
  const { receipt } = journal.begin(command, undefined, { side: 'node', nodeVersion: j.BIND_REFUSAL_VERSION, payload });
  const id = receipt.requestId;
  assert.equal(journal.bindDecisions.confirmed(command, id), undefined);
  // A forged or old receipt cannot become a refusal.
  for (const forged of [{ ...payload, target: { ...payload.target, workspaceId: 'other' } }, {}, null]) {
    assert.equal(journal.bindDecisions.observe(command, id, payload, undefined, forged), undefined);
  }
  assert.equal(journal.bindDecisions.confirmed(command, id), undefined);
  // The host decision and its proof use the same negotiated channel on the host side.
  const hostDb = new DatabaseSync(':memory:');
  t.after(() => hostDb.close());
  const hostJournal = new j.TaskJournal(hostDb);
  hostJournal.begin(command, undefined, { side: 'host', channel, payload });
  assert.equal(hostJournal.bindDecisions.decide(command, id, 'busy'), false);
  const proof = hostJournal.bindDecisions.proof(command, id, channel);
  assert.equal(j.isBindCandidate(command, proof, channel), true);
  // The node records the proof only with the negotiated channel and the original payload.
  assert.equal(journal.bindDecisions.observe(command, id, payload, channel, proof), proof);
  assert.deepEqual(journal.bindDecisions.confirmed(command, id), proof);
  // A different valid refusal freezes rather than replacing the first evidence.
  const other = j.bindRefusalProof({ ...channel, command, original: proof, payload, targetDigest: j.taskHash(payload.target) },
    { ...proof, sourceSeq: 2, refusal: 'unverified' });
  assert.equal(journal.bindDecisions.observe(command, id, payload, channel, other), undefined);
  assert.equal(journal.bindDecisions.confirmed(command, id), undefined);
  // No legacy or unnegotiated intent is confirmed retroactively.
  const otherCommand = { ...command, commandId: 'other' };
  journal.begin(otherCommand);
  assert.equal(journal.bindDecisions.confirmed(otherCommand, receipt.requestId), undefined);
});

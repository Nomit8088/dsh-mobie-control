import assert from 'node:assert/strict';
import { randomBytes, sign, verify } from 'node:crypto';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { generateBotEd25519KeyPair, nodeSha256Hex } from '../lib/admission.js';
import { BotPlatformSync } from '../lib/platform-sync.js';
import { requestDshTask } from '../lib/dsh-task-client.js';

function fixture(fault) {
  const issuer = 'fixture', nodeKeyPair = generateBotEd25519KeyPair(), host = generateBotEd25519KeyPair(), leaf = generateBotEd25519KeyPair();
  const key = { ...p.trustKeyWindows(0), kid: leaf.fingerprint, algorithm: 'Ed25519', publicKey: leaf.publicKeyB64Url,
    domain: 'dsh', purposes: ['bot-task-lease', 'bot-task-directory'] };
  const keyset = { issuer, schemaVersion: 2, version: 1, root: { kid: host.fingerprint, publicKey: host.publicKeyB64Url },
    keys: [key], issuedAt: 0, expiresAt: 100_000, revokedKeys: [] };
  const nodeId = `bn_${nodeKeyPair.fingerprint.slice(0, 32)}`, hostId = `h_${host.fingerprint.slice(0, 32)}`, accountId = `acc_${'A'.repeat(22)}`;
  const sync = new BotPlatformSync({ config: { platformId: issuer, nodeId }, ledger: { getKeyset: () => keyset }, nodeKeyPair, admission: {} });
  const scope = { nodeId, accountId, botId: 'demo', spaceId: 'private' }, taskId = 'task_01';
  const scopeDigest = nodeSha256Hex(Buffer.from(p.platformCanonicalJson(scope)));
  const request = { accountId, hostId, grantEpoch: 1, purpose: 'task', taskId, scopeDigest };
  const args = { scope, command: { taskId, commandId: 'cmd_1' }, payload: { text: '  不要改动\r\n' } };
  const target = { tailnetEndpoint: `wss://host.ts.net:8888${p.BOT_TASK_PATH}`, tlsSpkiSha256B64: 'A'.repeat(43) };
  const directory = { ...target, schemaVersion: 1, accountId, hostId, nodeId, nodeKeyFingerprint: nodeKeyPair.fingerprint,
    hostPublicKey: host.publicKeyB64Url, authEpoch: { account: 1, host: 2, membership: 3, node: 4 }, botHostGrantEpoch: 1,
    policyRevision: 4, issuedAt: 1000, expiresAt: 26000, capabilities: ['task/discover', 'task/submit'] };
  const metrics = { http: 0, dial: 0, sent: 0, closed: 0 };
  let now = 1000;
  sync.getTrustedTime = () => ({ now, trusted: true, lastTrustedNow: 1000 });
  sync.authenticatedNodeRequest = async ({ path, body, reauthorize }) => {
    reauthorize();
    metrics.http++;
    assert.equal(JSON.stringify(body).includes(args.payload.text.trim()), false);
    const lease = path === p.PLATFORM_BOT_NODE_TASK_LEASES_PATH;
    if (!lease) assert.equal(path, p.PLATFORM_BOT_NODE_TASK_DIRECTORY_PATH);
    const unsigned = { schemaVersion: 1, issuer, kid: key.kid, ...(lease ? {
      purpose: 'bot-task-lease', audience: { kind: 'host', hostId }, payload: { ...directory, leaseId: `lease_${'A'.repeat(22)}`,
        requestedCaps: body.requestedCaps, purpose: 'task', taskId, scopeDigest: fault === 'scope' ? 'f'.repeat(64) : scopeDigest,
        ...(fault === 'changed' ? { capabilities: ['task/submit'] } : {}) },
    } : { purpose: 'bot-task-directory', audience: { kind: 'node', nodeId }, payload: directory }) };
    const signature = sign(null, p.botTaskSigningBytes(unsigned), leaf.privateKey).toString('base64url');
    if (!lease && fault === 'tamper') unsigned.payload.policyRevision++;
    return { status: 200, body: { ...unsigned, signature } };
  };
  const dial = async actual => {
    metrics.dial++;
    assert.deepEqual(actual, { ...target, taskVersion: 2 });
    const nonce = randomBytes(32).toString('base64url');
    let digest, reply;
    return {
      send(text) {
        const frame = JSON.parse(text);
        if (p.parseBotTaskOffer(frame)) {
          digest = nodeSha256Hex(Buffer.from(text));
          const transcript = (fault === 'v1' ? p.botDshProofSigningBytes : p.botTaskProofSigningBytes)('host-proof', digest, nonce);
          reply = { t: 'platform/task-challenge', schemaVersion: 2, nonce, hostProof: sign(null, transcript, host.privateKey).toString('base64url') };
        } else if (p.parseBotTaskHello(frame)) {
          assert.ok(verify(null, p.botTaskProofSigningBytes('bot-node-proof', digest, nonce), nodeKeyPair.publicKey, Buffer.from(frame.botNodeProof, 'base64url')));
          reply = { t: 'platform/task-accepted', schemaVersion: 2 };
          if (fault === 'expired') now = 26000;
        } else {
          metrics.sent++;
          assert.equal(frame.method, 'task/submit');
          assert.deepEqual(frame.args, args);
          reply = { t: 'res', id: frame.id, ok: true, value: { status: 'queued' } };
        }
      },
      async next() {
        if (fault === 'lost' && metrics.sent) throw new Error('connection closed');
        return JSON.stringify(reply);
      },
      close() { metrics.closed++; },
    };
  };
  const authorize = () => { if (fault === 'revoked' && metrics.dial) throw new p.BotError('permission/denied'); };
  return { metrics, run: () => requestDshTask({ sync, dial, nodeKeyPair, request, authorize, args,
    signal: new AbortController().signal, method: 'task/submit' }) };
}

test('one verified v2 transcript submits once and retains exact command bytes', async () => {
  const { metrics, run } = fixture();
  assert.deepEqual(await run(), { status: 'queued' });
  assert.deepEqual(metrics, { http: 2, dial: 1, sent: 1, closed: 1 });
});

test('tampering, scope substitution, directory drift, v1 proofs, revocation and expiry cannot submit', async () => {
  for (const fault of ['tamper', 'scope', 'changed', 'v1', 'revoked', 'expired']) {
    const { metrics, run } = fixture(fault);
    await assert.rejects(run, error => error instanceof p.BotError);
    assert.equal(metrics.sent, 0, fault);
    assert.equal(metrics.dial, ['tamper', 'scope', 'changed'].includes(fault) ? 0 : 1, fault);
    assert.equal(metrics.closed, metrics.dial);
  }
});

test('lost write receipt reports unknown without reissuing a lease or reconnecting', async () => {
  const { metrics, run } = fixture('lost');
  await assert.rejects(run, error => error.code === 'dsh/result-unknown');
  assert.deepEqual(metrics, { http: 2, dial: 1, sent: 1, closed: 1 });
});

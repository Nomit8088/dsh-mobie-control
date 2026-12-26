import assert from 'node:assert/strict';
import { createHash, randomBytes, sign } from 'node:crypto';
import { test } from 'node:test';
import {
  BOT_DSH_CONFIG, BOT_DSH_CONFIG_ORDINARY_METHODS, BOT_DSH_CONFIG_PERSONAL_METHODS, BOT_CAP_PERSONAL,
  botDshConfigScopeDigest, botDshProofSigningBytes, platformCanonicalJson, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { generateBotEd25519KeyPair, nodeSha256Hex } from '../lib/admission.js';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const key = generateBotEd25519KeyPair();
const unsigned = value => ({ ...value, signature: sign(null, platformSigningBytes(value), key.privateKey).toString('base64url') });
function makePair(route, { hostId, nodeId, accountId, hostPublicKey }) {
  const epoch = { account: 1, host: 1, membership: 1, node: 1 };
  const lease = unsigned({ schemaVersion: 1, purpose: 'bot-dsh-lease', issuer: 'plat', audience: { kind: 'host', hostId }, kid: 'auth',
    payload: { schemaVersion: 1, leaseId: `lease_${'A'.repeat(22)}`, accountId, nodeId, nodeKeyFingerprint: 'f'.repeat(64),
      hostId, hostPublicKey, authEpoch: epoch, botHostGrantEpoch: 1, policyRevision: 2, issuedAt: 1000000, expiresAt: 1020000 } });
  const allowedMethods = [...(route === 'personal' ? BOT_DSH_CONFIG_PERSONAL_METHODS : BOT_DSH_CONFIG_ORDINARY_METHODS)];
  const configLease = unsigned({ schemaVersion: 1, purpose: 'bot-dsh-config-lease', issuer: 'plat', audience: { kind: 'host', hostId }, kid: 'auth',
    payload: { schemaVersion: 1, leaseId: `lease_${'Q'.repeat(22)}`, pairedLeaseId: lease.payload.leaseId,
      pairedLeaseDigest: hash(platformCanonicalJson(lease)), accountId, nodeId, nodeKeyFingerprint: 'f'.repeat(64), botId: 'bot',
      hostId, hostPublicKey, route, authEpoch: epoch, botHostGrantEpoch: 1, policyRevision: 2, allowedMethods,
      enforcementMode: 'mandatory', issuedAt: 1000000, expiresAt: 1018000 } });
  return { lease, configLease };
}

// Exercise the actual Runtime handshake and RPC selection with a local test signer.
function fixture(route, canDispatch) {
  const hostId = `h_${'a'.repeat(32)}`;
  const nodeId = `bn_${'b'.repeat(32)}`;
  const accountId = `acc_${'A'.repeat(22)}`;
  const hostPublicKey = key.publicKeyB64Url;
  const grant = { hostId, displayName: 'Host', grantEpoch: 1, tailnetEndpoint: '100.64.0.1:443', tlsSpkiSha256B64: 'e'.repeat(64) };
  const permissions = { dshDispatch: true };
  const actor = { accountId, botId: 'bot', nodeId, scope: { permissions },
    context: { personal: true, dshDispatch: true, dispatchConfig: true, negotiatedCaps: [BOT_CAP_PERSONAL] } };
  const pairs = [], calls = [];
  let bare = 0;
  const service = new BotDshDispatch({
    canDispatch,
    admission: {
      checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      checkPersonalQueueAccess: () => assert.fail('foreground request borrowed queue authority'),
      getAccountPolicy: () => ({ status: 'enabled', permissions, dshHosts: [grant] }),
    },
    ledger: { getDshDispatchSettings: () => ({ enabled: true, revision: 1 }) },
    nodeKeyPair: generateBotEd25519KeyPair(),
    issueLease: async () => { bare++; throw new Error('mandatory policy'); },
    issueConfigLeasePair: async body => {
      pairs.push([body.route, ...body.requestedCaps]);
      return makePair(route, { hostId, nodeId, accountId, hostPublicKey });
    },
    dial: async () => {
      let response;
      return {
        configAdvertised: true, configRoute: route,
        send(text) {
          const frame = JSON.parse(text);
          if (frame.t === 'platform/bot-offer') {
            assert.equal(frame.config.configLease.payload.route, route);
            const nonce = randomBytes(32).toString('base64url');
            const proof = botDshProofSigningBytes('host-proof', nodeSha256Hex(Buffer.from(text)), nonce);
            response = { t: 'platform/bot-challenge', schemaVersion: 1, nonce, hostProof: sign(null, proof, key.privateKey).toString('base64url') };
          } else if (frame.t === 'platform/bot-hello') {
            response = { t: 'platform/bot-accepted', schemaVersion: 1, config: BOT_DSH_CONFIG };
          } else {
            calls.push(frame.method);
            const value = {
              'workspace/list': { items: [{ workspaceId: 'ws', title: 'Test', path: '/test' }] },
              'session/list/page': { items: [], hasMore: false, total: 0 },
              'pending/snapshot': { items: [] },
              'personal/control': { observation: { state: 'idle', nativePending: false, cursor: 'c' } },
              'dispatch/inspect': { delivery: 'accepted', verification: 'pending', revision: 1, observedAt: 1 },
            }[frame.method];
            response = { t: 'res', id: frame.id, ok: true, value };
          }
        },
        async next() { return JSON.stringify(response); }, close() {},
      };
    },
  });
  const signal = AbortSignal.timeout(5000);
  const read = action => service.read(actor, { action, hostId }, signal, undefined, false, true);
  return { actor, service, hostId, pairs, calls, read, signal, bare: () => bare };
}

for (const route of ['ordinary', 'personal']) test(`mandatory ${route} discovery uses only paired reads`, async () => {
  const f = fixture(route);
  assert.equal((await f.read('list_workspaces')).workspaces[0].workspaceId, 'ws');
  assert.equal((await f.read('list_sessions')).configRoute, route);
  assert.deepEqual(f.pairs, [[route, 'dispatch/catalog'], [route, 'dispatch/catalog']]);
  assert.deepEqual(f.calls, ['workspace/list', 'session/list/page', 'pending/snapshot']);
  assert.equal(f.bare(), 0);
});

test('draining blocks discovery and watch leases until serving resumes', async () => {
  let serving = false;
  const f = fixture('ordinary', () => serving);
  await assert.rejects(f.read('list_workspaces'), { code: 'turn/busy' });
  await assert.rejects(f.service.openDispatchWatch(f.actor, f.hostId, 'ordinary', f.signal, assert.fail), { code: 'turn/busy' });
  assert.deepEqual(f.pairs, []);
  assert.equal(f.bare(), 0);
  assert.equal(f.service.hasActiveOperation, false);
  serving = true;
  await f.read('list_workspaces');
  assert.deepEqual(f.pairs, [['ordinary', 'dispatch/catalog']]);
});

test('personal observation and foreground receipt use paired reads without a queue grant', async () => {
  const f = fixture('personal');
  await f.service.personal(f.actor, f.hostId, { action: 'observe', botId: 'bot', sessionId: 'sess' }, f.signal);
  await f.service.configInspect(f.actor, f.hostId, 'personal', {
    schemaVersion: 1, dispatchId: 'dp', attemptId: 'att', sendRequestId: `bot_${'a'.repeat(32)}`,
  }, f.signal, true);
  assert.deepEqual(f.calls, ['personal/control', 'dispatch/inspect']);
  assert.deepEqual(f.pairs, [['personal', 'dispatch/inspect'], ['personal', 'dispatch/inspect']]);
  assert.equal(f.bare(), 0);
});

test('discovery fails closed on missing route or unavailable personal scope', async () => {
  const f = fixture(undefined);
  await assert.rejects(f.read('list_workspaces'), { code: 'capability/unavailable' });
  const g = fixture('personal');
  g.actor.context.personal = false;
  await assert.rejects(g.read('list_sessions'), { code: 'permission/denied' });
  for (const x of [f, g]) {
    assert.equal(x.bare(), 0);
    assert.deepEqual(x.pairs, []);
    assert.deepEqual(x.calls, []);
  }
});

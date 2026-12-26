import assert from 'node:assert/strict';
import { randomBytes, sign, verify } from 'node:crypto';
import { test } from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { generateBotEd25519KeyPair, nodeSha256Hex } from '../lib/admission.js';
import { BotPlatformSync } from '../lib/platform-sync.js';
import { BotDshDispatch, DSH_TASK_WRITE_METHODS, enforceableTaskActions } from '../lib/dsh-dispatch.js';
import { dshTaskWritesEnabled, validateBotRuntimeConfig } from '../lib/config.js';

const WRITES = ['task/discover', 'task/bind', 'task/submit', 'task/status', 'task/context/put'];

/** Signed directory and lease from a fixture issuer, and an in-memory Bridge that answers one task/discover page. */
function fixture({ capabilities = WRITES, reported = ['inspect'], taskWrites, taskActions } = {}) {
  const issuer = 'fixture', nodeKeyPair = generateBotEd25519KeyPair(), host = generateBotEd25519KeyPair(), leaf = generateBotEd25519KeyPair();
  const key = { ...p.trustKeyWindows(0), kid: leaf.fingerprint, algorithm: 'Ed25519', publicKey: leaf.publicKeyB64Url,
    domain: 'dsh', purposes: ['bot-task-lease', 'bot-task-directory'] };
  const keyset = { issuer, schemaVersion: 2, version: 1, root: { kid: host.fingerprint, publicKey: host.publicKeyB64Url },
    keys: [key], issuedAt: 0, expiresAt: 100_000, revokedKeys: [] };
  const nodeId = `bn_${nodeKeyPair.fingerprint.slice(0, 32)}`, hostId = `h_${host.fingerprint.slice(0, 32)}`, accountId = `acc_${'A'.repeat(22)}`;
  const sync = new BotPlatformSync({ config: { platformId: issuer, nodeId }, ledger: { getKeyset: () => keyset }, nodeKeyPair, admission: {} });
  const endpoint = { tailnetEndpoint: `wss://host.ts.net:8888${p.BOT_TASK_PATH}`, tlsSpkiSha256B64: 'A'.repeat(43) };
  const directory = { ...endpoint, schemaVersion: 1, accountId, hostId, nodeId, nodeKeyFingerprint: nodeKeyPair.fingerprint,
    hostPublicKey: host.publicKeyB64Url, authEpoch: { account: 1, host: 2, membership: 3, node: 4 }, botHostGrantEpoch: 1,
    policyRevision: 4, issuedAt: 1000, expiresAt: 26000, capabilities };
  sync.getTrustedTime = () => ({ now: 1000, trusted: true, lastTrustedNow: 1000 });
  const metrics = { http: 0, dial: 0, frames: [] };
  sync.authenticatedNodeRequest = async ({ path, body, reauthorize }) => {
    reauthorize(); metrics.http++;
    const lease = path === p.PLATFORM_BOT_NODE_TASK_LEASES_PATH;
    const unsigned = { schemaVersion: 1, issuer, kid: key.kid, ...(lease ? {
      purpose: 'bot-task-lease', audience: { kind: 'host', hostId }, payload: { ...directory, leaseId: `lease_${'A'.repeat(22)}`,
        requestedCaps: body.requestedCaps, purpose: 'discover', scopeDigest: body.scopeDigest },
    } : { purpose: 'bot-task-directory', audience: { kind: 'node', nodeId }, payload: directory }) };
    return { status: 200, body: { ...unsigned, signature: sign(null, p.botTaskSigningBytes(unsigned), leaf.privateKey).toString('base64url') } };
  };
  const candidate = { hostId, projectId: 'demo', versionFamily: '4.5.x', workspaceId: 'w1', title: 'R7', registered: true, archived: false,
    online: true, environmentRevision: 1, catalogRevision: 1, grantEpoch: 1, policyRevision: 4, switchRevision: 99,
    enforceableActions: reported, skillIds: [], connectorRevisions: {}, expiresAt: 20000 };
  const dial = async actual => {
    metrics.dial++;
    assert.deepEqual(actual, { ...endpoint, taskVersion: 2 });
    const nonce = randomBytes(32).toString('base64url');
    let digest, reply;
    return {
      send(text) {
        const frame = JSON.parse(text);
        if (p.parseBotTaskOffer(frame)) {
          digest = nodeSha256Hex(Buffer.from(text));
          reply = { t: 'platform/task-challenge', schemaVersion: 2, nonce,
            hostProof: sign(null, p.botTaskProofSigningBytes('host-proof', digest, nonce), host.privateKey).toString('base64url') };
        } else if (p.parseBotTaskHello(frame)) {
          assert.ok(verify(null, p.botTaskProofSigningBytes('bot-node-proof', digest, nonce), nodeKeyPair.publicKey, Buffer.from(frame.botNodeProof, 'base64url')));
          reply = { t: 'platform/task-accepted', schemaVersion: 2 };
        } else {
          metrics.frames.push(frame.method);
          reply = { t: 'res', id: frame.id, ok: true, value: { items: [candidate] } };
        }
      },
      async next() { return JSON.stringify(reply); },
      close() {},
    };
  };
  const session = { accountId, botId: 'demo', nodeId, context: { tasks: true, managedSkillSpaceId: 'private', dshDispatch: true },
    scope: { permissions: { dshDispatch: true } } };
  const admission = {
    checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
    getAccountPolicy: () => ({ status: 'enabled', permissions: { dshDispatch: true }, dshHosts: [{ hostId, grantEpoch: 1 }] }),
  };
  const ledger = { getDshDispatchSettings: () => ({ enabled: true, revision: 3 }) };
  const options = { admission, ledger, nodeKeyPair, dial, issueLease: () => assert.fail('legacy lease'), taskSync: () => sync,
    ...(taskWrites === undefined ? {} : { taskWrites }), ...(taskActions ? { taskActions } : {}) };
  const scope = { platformId: issuer, nodeId, accountId, botId: 'demo', spaceId: 'private', threadId: 'main', deviceId: 'phone',
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 4, botGrantEpoch: 1 };
  const dispatch = new BotDshDispatch(options);
  return { metrics, candidate, dispatch, session, sync, ledger, admission, discover: () => dispatch.discoverTasks(session, scope, {}, () => {}), scopeDigest: taskHash(scope) };
}

test('task writes default off: even a directory with every write method yields no enforceable action', async () => {
  for (const taskWrites of [undefined, false]) {
    const f = fixture({ taskWrites, reported: ['inspect', 'writeCode'] });
    const [item] = await f.discover();
    // Exactly the value the pre-switch implementation pushed: parsed candidate, local switch revision, no actions.
    assert.deepEqual(item, { ...f.candidate, switchRevision: 3, enforceableActions: [] });
    assert.deepEqual(f.metrics.frames, ['task/discover']);
  }
});

test('switch off keeps the original strict parse: an unknown reported action still rejects the page', async () => {
  for (const taskWrites of [undefined, false]) {
    await assert.rejects(fixture({ taskWrites, reported: ['inspect', 'rm-rf'] }).discover(), { code: 'dsh/target-changed' });
  }
});

test('switch on without every signed write method yields no enforceable action', async () => {
  assert.equal(DSH_TASK_WRITE_METHODS.includes('task/context/put'), true);
  for (const missing of DSH_TASK_WRITE_METHODS) {
    const [item] = await fixture({ taskWrites: true, capabilities: WRITES.filter(m => m !== missing) }).discover();
    assert.deepEqual(item.enforceableActions, [], missing);
  }
});

test('r8 U5: matchesAuthorizedTarget fails closed on scope, missing sync, missing/expired expiresAt, revision, grant epoch or untrusted time', async () => {
  const f = fixture({ taskWrites: true, reported: ['inspect'] });
  const [item] = await f.discover();
  assert.equal(f.dispatch.matchesAuthorizedTarget(f.session, item), true);
  assert.equal(f.dispatch.matchesAuthorizedTarget(f.session, { ...item, switchRevision: item.switchRevision + 1 }), false);
  assert.equal(f.dispatch.matchesAuthorizedTarget(f.session, { ...item, grantEpoch: item.grantEpoch + 1 }), false);
  assert.equal(f.dispatch.matchesAuthorizedTarget(f.session, { ...item, hostId: 'h_' + '0'.repeat(32) }), false);
  assert.equal(f.dispatch.matchesAuthorizedTarget(f.session, { ...item, expiresAt: 1000 }), false);
  assert.equal(f.dispatch.matchesAuthorizedTarget(f.session, { ...item, expiresAt: undefined }), false);
  // Group scope or missing tasks capability fails closed.
  assert.equal(f.dispatch.matchesAuthorizedTarget({ ...f.session, groupScope: { groupId: 'g1' } }, item), false);
  assert.equal(f.dispatch.matchesAuthorizedTarget({ ...f.session, context: { ...f.session.context, tasks: false } }, item), false);
  // Untrusted time fails closed.
  f.sync.getTrustedTime = () => ({ now: 1000, trusted: false, lastTrustedNow: 1000 });
  assert.equal(f.dispatch.matchesAuthorizedTarget(f.session, item), false);
  // Missing taskSync fails closed (never fail-open).
  const noSync = new BotDshDispatch({
    admission: f.admission, ledger: f.ledger, nodeKeyPair: undefined, issueLease: () => { throw new Error('unused'); },
    dial: () => { throw new Error('unused'); }, taskWrites: true,
  });
  assert.equal(noSync.matchesAuthorizedTarget(f.session, item), false);
});

test('switch on with every write method keeps the intersection with the node allowance', async () => {
  const [inspectOnly] = await fixture({ taskWrites: true, reported: ['writeCode', 'inspect', 'test'] }).discover();
  assert.deepEqual(inspectOnly.enforceableActions, ['inspect']);
  const [wider] = await fixture({ taskWrites: true, reported: ['test', 'writeCode', 'inspect'], taskActions: ['inspect', 'test'] }).discover();
  assert.deepEqual(wider.enforceableActions, ['test', 'inspect']);
  const [none] = await fixture({ taskWrites: true, reported: ['writeCode'] }).discover();
  assert.deepEqual(none.enforceableActions, []);
});

test('switch on filters unknown, duplicate and disallowed reported actions', async () => {
  const [item] = await fixture({ taskWrites: true, reported: ['rm-rf', 'inspect', 'inspect', 'publishMR', 42, null] }).discover();
  assert.deepEqual(item.enforceableActions, ['inspect']);
  const [odd] = await fixture({ taskWrites: true, reported: 'inspect' }).discover();
  assert.deepEqual(odd.enforceableActions, []);
});

test('enforceableTaskActions requires an exact true switch and all write methods', () => {
  for (const enabled of [undefined, false, 'true', 1, {}]) assert.deepEqual(enforceableTaskActions(enabled, WRITES, ['inspect']), []);
  assert.deepEqual(enforceableTaskActions(true, undefined, ['inspect']), []);
  assert.deepEqual(enforceableTaskActions(true, ['task/bind', 'task/submit'], ['inspect']), []);
  assert.deepEqual(enforceableTaskActions(true, WRITES, ['inspect', 'test'], ['test']), ['test']);
});

test('node configuration: taskWrites stays off unless dispatch is enabled and taskWrites is exactly true', () => {
  const base = { nodeId: 'bn_0123456789abcdef0123456789abcdef', platformId: 'plat_test', platformOrigin: 'https://platform.example.com',
    dataDir: '/tmp/unused', listenPort: 8788 };
  assert.equal(dshTaskWritesEnabled(validateBotRuntimeConfig({ ...base })), false);
  assert.equal(dshTaskWritesEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true } })), false);
  assert.equal(dshTaskWritesEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskWrites: false } })), false);
  assert.equal(dshTaskWritesEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: false, taskWrites: true } })), false);
  assert.equal(dshTaskWritesEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskWrites: true } })), true);
  for (const taskWrites of ['true', 1, null, {}]) {
    assert.throws(() => validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskWrites } }), { code: 'protocol/args-invalid' });
  }
  // Unrelated invalid dispatch settings keep their original message.
  assert.throws(() => validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, mode: 'other' } }),
    /dshDispatch requires a boolean enabled flag if supplied and a direct or relay mode/);
});

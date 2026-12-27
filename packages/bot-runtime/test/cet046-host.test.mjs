import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import test from 'node:test';
import { connect } from 'node:tls';
import {
  BOT_CAP_DSH_DISPATCH, BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB, BOT_CAP_SPACES,
  BOT_DSH_KNOWLEDGE_METHOD, BotError, platformCanonicalJson, platformSigningBytes,
} from '@dsh-mobile/protocol';
import { fixture, id, listener } from '../../dsh-mobile-bridge/test/bot-dsh-fixture.mjs';
import { repository } from '../../dsh-mobile-bridge/test/cet046-fixture.mjs';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';
import { openDirectDshSocket } from '../lib/dsh-transport.js';

const digest = value => createHash('sha256').update(platformCanonicalJson(value)).digest('hex');

test('licensed owner uses pinned TLS, paired leases, exact knowledge proof and real Git, with no legacy fallback', async t => {
  const f = await fixture(t);
  const { hostId, accountId } = f;
  const { nodeId } = f.lease().payload;
  const { target, note, baseVersion, bridge, git, bare } = repository(t, { accountId, nodeId, hostId });
  const instance = bridge();
  const calls = [], requested = [];
  const { port, pin } = await listener(t, f, { allowConfig: true, allowKnowledge: true, configRoute: 'ordinary',
    async onRequest(scope, frame) {
      calls.push(frame.method);
      assert.equal(frame.method, BOT_DSH_KNOWLEDGE_METHOD);
      assert.equal(scope.knowledgeScope, digest(frame.args));
      return instance.handleBotDshRequest(scope, frame);
    },
  });
  const grant = { hostId, grantEpoch: 8, displayName: 'Host', displayAlias: null,
    tailnetEndpoint: `wss://100.64.0.1:${port}/mobile/bot-v1`, tlsSpkiSha256B64: pin };
  const permissions = { dshDispatch: true, connectors: true };
  const actor = { nodeId, accountId, botId: 'bot', scope: { permissions }, context: { dshDispatch: true,
    spaces: true, knowledge: true, knowledgeHub: true,
    negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_SPACES, BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB] } };
  const library = { resourceType: 'knowledge-library', resourceId: 'vault', revision: 1, provider: 'obsidian', actions: ['read'] };
  const space = { botId: 'bot', enabled: true, spaceId: 'space', revision: 1, resources: [library] };
  const settings = { enabled: true, revision: 1 };
  let dials = 0, advertised = true, onAccepted, tamper;
  const service = new BotDshDispatch({
    admission: {
      checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      getAccountPolicy: () => ({ status: 'enabled', permissions, dshHosts: [grant], spaces: { items: [space] } }),
      getBotConfig: () => ({ ownerAccountId: accountId }),
    },
    ledger: { getDshDispatchSettings: () => settings }, nodeKeyPair: f.node,
    issueLease: async () => assert.fail('no fallback to an unpaired lease'),
    issueConfigLeasePair: async request => {
      requested.push(request.requestedCaps);
      const lease = f.lease();
      const { signature, ...base } = lease;
      const cfg = { ...base, purpose: 'bot-dsh-config-lease', payload: { ...lease.payload, leaseId: id('lease_'),
        pairedLeaseId: lease.payload.leaseId, pairedLeaseDigest: digest(lease), botId: request.botId,
        route: request.route, allowedMethods: request.requestedCaps, enforcementMode: 'mandatory' } };
      return { lease, configLease: { ...cfg, signature: sign(null, platformSigningBytes(cfg), f.gateway.privateKey).toString('base64url') } };
    },
    dial: async (host, signal) => {
      dials++;
      const ws = await openDirectDshSocket(host, signal, { connectTls: options => connect({ ...options, host: '127.0.0.1' }) });
      assert.equal(ws.knowledgeAdvertised, true);
      if (!advertised) ws.knowledgeAdvertised = false;
      const next = ws.next.bind(ws);
      ws.next = async signal => {
        const text = await next(signal);
        const frame = JSON.parse(text);
        if (frame.t === 'platform/bot-accepted') onAccepted?.();
        return frame.t === 'res' && tamper ? JSON.stringify({ ...frame, value: tamper }) : text;
      };
      return ws;
    },
  });
  t.after(() => service.close());
  const call = (args, check) => service.knowledgeHost(actor, hostId, args, undefined, check);
  const status = { ...target, action: 'status' };
  const prepare = { ...note, action: 'prepare' };
  const confirm = { ...note, action: 'confirm' };
  await assert.rejects(call(status), { code: 'permission/denied' });
  space.resources.push({ resourceType: 'dsh-host', resourceId: hostId, revision: 1, actions: ['dispatch'] });
  await assert.rejects(call(prepare), { code: 'permission/denied' });
  await assert.rejects(call({ ...status, botId: 'another' }), { code: 'permission/denied' });
  library.actions.push('write', 'manage');
  await assert.rejects(call({ ...status, action: 'pull', baseVersion }), { code: 'permission/denied' });
  library.actions.push('sync');
  settings.enabled = false;
  await assert.rejects(call(status), { code: 'dsh/target-changed' });
  settings.enabled = true;
  assert.equal(dials, 0);
  advertised = false;
  await assert.rejects(call(prepare), { code: 'capability/unavailable' });
  assert.deepEqual(requested, []);
  advertised = true;
  assert.deepEqual(await call(status), { state: 'clean', commit: baseVersion, remoteCommit: baseVersion });
  assert.deepEqual(await call(prepare), { state: 'ready', commit: baseVersion });
  assert.deepEqual(requested, [['dispatch/inspect'], ['dispatch/send']]);
  let expired = false;
  onAccepted = () => { expired = true; };
  await assert.rejects(call(confirm, () => { if (expired) throw new BotError('permission/denied'); }), { code: 'permission/denied' });
  onAccepted = () => { library.revision++; };
  await assert.rejects(call(confirm), { code: 'dsh/target-changed' });
  assert.equal(calls.length, 2);
  assert.equal(git(bare, 'rev-parse', 'main').trim(), baseVersion);
  onAccepted = undefined;
  const result = await call(confirm);
  assert.equal(result.state, 'pushed');
  assert.deepEqual(await call({ ...note, action: 'receipt' }), result);
  assert.equal(git(bare, 'rev-parse', 'main').trim(), result.commit);
  tamper = { state: 'pushed', commit: result.commit };
  await assert.rejects(call(status), { code: 'dsh/result-unknown' });
  assert.equal(service.hasActiveOperation, false);
});

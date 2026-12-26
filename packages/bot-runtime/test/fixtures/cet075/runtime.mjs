import assert from 'node:assert/strict';
import { nodeSha256Hex } from '../../../lib/admission.js';
import { setup } from '../cet057/runtime.mjs';
import { fixture } from './proxy.mjs';

export const nodeId = 'bn_0123456789abcdef0123456789abcdef';

export async function connected(t, stage, path, settings, privateName) {
  const f = await setup(t, stage, { path, settings });
  // Keep real node signatures, durable settings, HTTP inference, WSS and decision transactions.
  // The control peer supplies an applied cursor for the signed test policy.
  const sync = f.runtime.platformSync;
  sync.authenticatedNodeRequest = async ({ body, path }) => {
    if (path.endsWith('/register')) return { body: { ...body, keyFingerprint: nodeSha256Hex(Buffer.from(body.publicKey, 'base64url')),
      approval: 'approved', status: 'enabled', nodeEpoch: 1, desiredRevision: 1, appliedRevision: 1, createdAt: 1, updatedAt: 1 } };
    if (path.endsWith('/report')) {
      assert.equal(body.capabilities.localReview, true);
      assert.ok(!JSON.stringify(body).includes(privateName));
      return { body: { nodeId, schemaVersion: 1, reportRevision: 1, acceptedCount: body.models.length, reportedAt: 1 } };
    }
    assert.ok(path.endsWith('/control'));
    const revision = f.ledger.getSignedPolicy().payload.policyRevision;
    return { body: { nodeId, schemaVersion: 1, desiredRevision: revision, appliedRevision: revision, controlCursor: 0,
      restrictionPendingRevision: null, deliveries: [], reconciliation: [] } };
  };
  await sync.registerNode();
  await sync.reportCatalog();
  await sync.pollOnce(0);
  const client = await f.connect('routing');
  const change = async (revision, patch) => {
    f.apply(undefined, { ...settings(f.owner.accountId), revision, ...patch });
    await sync.pollOnce(0);
  };
  return { ...f, client, change };
}

export async function local(t, stage = 'enforce') {
  const service = await fixture(t, nodeId, false);
  service.install();
  const settings = id => ({ enabled: true, revision: 1, reviewerKey: service.a.key, accountIds: [id] });
  const f = await connected(t, stage, service.configPath, settings, service.a.model);
  const { client } = f;
  await t.waitFor(async () => assert.equal((await client.rpc('bot/computer/settings/get')).value.localReviewState, 'ready'), { timeout: 5000 });
  const smart = { mode: 'smart', route: 'node' };
  const updated = await client.rpc('bot/computer/settings/set', { expectedRevision: 1, autoReview: smart });
  assert.deepEqual(updated.value?.autoReview, smart, JSON.stringify(updated.error));
  return { ...f, service, calls: () => service.calls.filter(c => typeof c === 'object') };
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateBotEd25519KeyPair } from '../lib/admission.js';
import { BotLedger } from '../lib/ledger.js';
import { BotPlatformSync, PlatformSyncHttpError } from '../lib/platform-sync.js';
import { LocalReviewAccess } from '../lib/review-access.js';

const nodeId = `bn_${'1'.repeat(32)}`;
const key = `lr_${'a'.repeat(32)}`;
const account = `acc_${'A'.repeat(22)}`;
const capabilities = { webSearch: false, webRead: true, browser: false, schedules: true, googleConnector: false,
  computer: true, multiUserGroups: true, localReview: true };

function platform(t) {
  const pair = generateBotEd25519KeyPair();
  const ledger = new BotLedger(':memory:');
  const state = { now: 100, restriction: null, requests: [], reports: [] };
  const sync = new BotPlatformSync({
    config: { nodeId, platformId: 'plat_test', platformOrigin: 'https://platform.example.org' },
    nodeKeyPair: pair, ledger, getMonotonicMs: () => state.now,
    admission: { modelCatalog: { listModels: () => [] }, getNodeCapabilities: () => capabilities, observeSharedRestriction() {} },
    getReviewStatus: (nodeEpoch, sampledAt) => ({ schemaVersion: 1, nodeEpoch, sampledAt, stage: 'shadow', state: 'absent',
      engine: null, models: [], latencyMs: null, stats: { calls: 0, timeouts: 0, manual: 0 } }),
  });
  t.after(async () => { await sync.stop(); ledger.close(); });
  sync.getTrustedTime = () => ({ trusted: true, now: state.now, lastTrustedNow: state.now });
  sync.authenticatedNodeRequest = async ({ path, body, purpose }) => {
    if (path.endsWith('/register')) return { body: { ...body, keyFingerprint: pair.fingerprint, approval: 'approved', status: 'enabled',
      nodeEpoch: 1, desiredRevision: 1, appliedRevision: 1, createdAt: 1, updatedAt: 1 } };
    assert.equal(purpose, 'bot-node-control');
    if (path.endsWith('/report')) {
      state.requests.push(body);
      if (state.reject?.(body.capabilities)) throw state.error;
      return { body: { schemaVersion: 1, nodeId, reportRevision: body.reportRevision, acceptedCount: 0, reportedAt: 1 } };
    }
    if (path.endsWith('/review-status')) {
      state.reports.push(body);
      return { body: { accepted: true, receivedAt: state.now } };
    }
    assert.ok(path.endsWith('/control'));
    return { body: { schemaVersion: 1, nodeId, appliedRevision: 1, desiredRevision: state.restriction ?? 1,
      restrictionPendingRevision: state.restriction, deliveries: [], reconciliation: [], controlCursor: 0 } };
  };
  return { state, sync, ledger };
}

test('CET-075 strict old Gateway fallback removes only unsupported extensions, never on auth or network failures', async t => {
  const { sync, state, ledger } = platform(t);
  await sync.registerNode();
  state.reject = caps => caps.localReview;
  for (const error of [new PlatformSyncHttpError(403, 'permission/denied'), new Error('network')]) {
    state.error = error;
    await assert.rejects(sync.reportCatalog(), error);
    assert.equal(state.requests.length, 1);
    state.requests.length = 0;
    assert.equal(ledger.getLastReportRevision(), 0);
  }
  state.error = new PlatformSyncHttpError(400, 'request/invalid');
  await sync.reportCatalog();
  const { localReview, ...legacy } = capabilities;
  assert.deepEqual(state.requests.map(r => r.capabilities), [capabilities, legacy]);
  assert.deepEqual(state.requests.map(r => r.reportRevision), [1, 1]);
  await sync.pollOnce(0);
  assert.equal(sync.reviewControlCurrent({ nodeId, nodeEpoch: 1, policyRevision: 1 }), false);
  await sync.reportReviewStatus();
  assert.deepEqual(state.reports, []);
  state.reject = undefined;
  assert.equal(await sync.reportCatalog(), null);
  state.now += 15 * 60_000;
  await sync.reportCatalog();
  await sync.pollOnce(0);
  assert.equal(sync.reviewControlCurrent({ nodeId, nodeEpoch: 1, policyRevision: 1 }), true);
});

test('CET-075 reports neither change the catalog nor renew a stale, wrong epoch or restricted control lease', async t => {
  const { sync, state } = platform(t);
  const policy = { nodeId, nodeEpoch: 1, policyRevision: 1 };
  await sync.registerNode();
  await sync.reportCatalog();
  await sync.reportReviewStatus();
  assert.equal(sync.reviewControlCurrent(policy), false);
  await sync.pollOnce(0);
  assert.equal(sync.reviewControlCurrent(policy), true);
  assert.equal(sync.reviewControlCurrent({ ...policy, nodeEpoch: 2 }), false);
  state.now += 60_000;
  await sync.reportReviewStatus();
  assert.equal(state.reports.length, 2);
  assert.equal(sync.reviewControlCurrent(policy), false);
  assert.equal(await sync.reportCatalog(), null);
  assert.equal(state.requests.length, 1);
  state.restriction = 2;
  await sync.pollOnce(0);
  assert.equal(sync.reviewControlCurrent(policy), false);
  state.restriction = null;
  await sync.pollOnce(0);
  assert.equal(sync.reviewControlCurrent(policy), false);
});

test('CET-075 control cursor recovery only uses an explicit revision conflict and never rewinds the ledger', async t => {
  const { sync, ledger } = platform(t);
  ledger.setControlCursor(7);
  const request = sync.authenticatedNodeRequest;
  for (const [failure, retry] of [[new Error('offline'), false], [new PlatformSyncHttpError(409, 'operation/conflict'), false],
    [new PlatformSyncHttpError(403, 'permission/denied'), false], [new PlatformSyncHttpError(409, 'revision/conflict'), true]]) {
    const cursors = [];
    sync.authenticatedNodeRequest = async options => {
      cursors.push(options.poll.afterCursor);
      if (cursors.length === 1) throw failure;
      return request(options);
    };
    if (retry) await sync.pollOnce(0);
    else await assert.rejects(sync.pollOnce(0), failure);
    assert.deepEqual(cursors, retry ? [7, 0] : [7]);
    assert.equal(ledger.getControlCursor(), 7);
  }
});

test('CET-075 bound handle loses authority permanently before dispatch, even on recovery', () => {
  const localReview = { enabled: true, revision: 1, reviewerKey: key, accountIds: [account] };
  const policy = { nodeId, nodeStatus: 'enabled', nodeApproval: 'approved', nodeEpoch: 1, policyRevision: 2, localReview };
  let synced = true, healthy = true;
  const access = new LocalReviewAccess({ loadFreshPolicy: () => ({ ok: true, policy }), autoReviewStage: () => 'shadow' },
    () => synced, { ready: () => healthy, bind: () => ({ valid: () => healthy, key, version: 'v1', generate: assert.fail }) });
  const bound = access.bind(account, 'worker');
  assert.equal(access.state('other'), 'unauthorized');
  assert.equal(access.bind('other', 'worker'), undefined);
  assert.equal(bound.valid(), true);
  synced = false;
  assert.equal(access.state(account), 'unknown');
  assert.equal(bound.valid(), false);
  synced = true;
  assert.equal(bound.valid(), false);
  assert.throws(() => bound.generate({}), /expired/);
  const next = access.bind(account, 'worker');
  policy.policyRevision++;
  assert.equal(next.valid(), false);
  healthy = false;
  assert.equal(access.state(account), 'unavailable');
  localReview.enabled = false;
  assert.equal(access.state(account), 'disabled');
});

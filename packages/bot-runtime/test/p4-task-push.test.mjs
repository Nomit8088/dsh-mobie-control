import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_TASK_PUSH_KINDS, PLATFORM_BOT_NODE_PUSH_EVENTS_PATH, parseBotPushEventRequest } from '@dsh-mobile/protocol';
import { BotNotificationPublisher } from '../lib/notifications.js';
import { BotPlatformSync, PlatformSyncHttpError } from '../lib/platform-sync.js';

const input = {
  botId: 'bot_research', accountId: `acc_${'A'.repeat(22)}`, policyRevision: 3,
  threadId: 'topic_1', eventId: `bpe_${'a'.repeat(64)}`, kind: 'bot/task-result',
  occurredAt: 5000, expiresAt: 10000,
};

function fixture() {
  const state = { allowed: true, now: 6000, probes: [], sent: [] };
  const options = {
    nodeId: `bn_${'1'.repeat(32)}`, now: () => state.now,
    admission: { checkAccountBotAccess: () => ({ allowed: state.allowed, policy: { policyRevision: 3 } }) },
    taskPushCapabilities: async probe => {
      state.probes.push(probe);
      return { schemaVersion: 1, action: 'capabilities', kinds: BOT_TASK_PUSH_KINDS };
    },
    publishEvent: async request => {
      assert.deepEqual(parseBotPushEventRequest(request), request);
      state.sent.push(request);
      const result = { schemaVersion: 1, eventId: request.eventId };
      return request.action === 'revoke' ? { ...result, state: 'revoked' }
        : { ...result, state: 'recorded', queued: 1, accepted: 0, invalidated: 0 };
    },
  };
  return { state, options };
}

test('legacy gateway or missing current subscription sees no task publish', async () => {
  const { state, options } = fixture();
  for (const taskPushCapabilities of [undefined, async () => ({ schemaVersion: 1, action: 'capabilities', kinds: ['bot/task-attention'] })]) {
    const publisher = new BotNotificationPublisher({ ...options, taskPushCapabilities });
    assert.equal(await publisher.publishTaskOnce(input), 'unsupported');
  }
  assert.equal(state.sent.length, 0);
});

test('signed probe sends no task enum to an old Gateway and does not mask auth failures', async () => {
  const { state, options } = fixture();
  const sync = Object.create(BotPlatformSync.prototype);
  sync.authenticatedNodeRequest = async request => {
    assert.equal(request.path, PLATFORM_BOT_NODE_PUSH_EVENTS_PATH);
    assert.equal(request.purpose, 'bot-node-push');
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.body, { schemaVersion: 1, action: 'capabilities',
      botId: input.botId, accountId: input.accountId, policyRevision: input.policyRevision });
    throw new PlatformSyncHttpError(400, 'request/invalid');
  };
  const publisher = new BotNotificationPublisher({ ...options, taskPushCapabilities: sync.taskPushCapabilities.bind(sync) });
  assert.equal(await publisher.publishTaskOnce(input), 'unsupported');
  sync.authenticatedNodeRequest = async () => { throw new PlatformSyncHttpError(403, 'permission/denied'); };
  await assert.rejects(publisher.publishTaskOnce(input), { status: 403 });
  sync.authenticatedNodeRequest = async () => ({ body: { schemaVersion: 1, action: 'capabilities', kinds: ['unknown'] } });
  await assert.rejects(publisher.publishTaskOnce(input), /invalid bot-push capabilities/);
  assert.equal(state.sent.length, 0);
});

test('outbox controls retries, stable event time, zero content and revocation after access loss', async () => {
  const { state, options } = fixture();
  const publisher = new BotNotificationPublisher(options);
  assert.equal(await publisher.publishTaskOnce({ ...input, text: 'private', confirmId: 'fake' }), 'recorded');
  assert.deepEqual(state.probes, [{ action: 'capabilities', schemaVersion: 1, botId: input.botId,
    accountId: input.accountId, policyRevision: input.policyRevision }]);
  assert.deepEqual(state.sent[0], { ...input, schemaVersion: 1, action: 'publish', requestId: state.sent[0].requestId });
  state.allowed = false;
  assert.equal(await publisher.publishTaskOnce(input), 'denied');
  await publisher.revokeTaskOnce(input);
  assert.deepEqual(state.sent[1], { schemaVersion: 1, action: 'revoke', requestId: state.sent[1].requestId,
    eventId: input.eventId, expiresAt: input.expiresAt });
  let attempts = 0;
  state.allowed = true;
  const offline = new BotNotificationPublisher({ ...options, publishEvent: async () => { attempts++; throw new Error('offline'); } });
  await assert.rejects(offline.publishTaskOnce(input), /offline/);
  await offline.flush();
  assert.equal(attempts, 1);
});

test('stale policy, revocation, expiry and task scope changes stop publication across the probe', async () => {
  const { state, options } = fixture();
  const publisher = new BotNotificationPublisher(options);
  assert.equal(await publisher.publishTaskOnce({ ...input, policyRevision: 2 }), 'denied');
  assert.equal(state.probes.length, 0);
  const revoked = publisher.publishTaskOnce(input);
  state.allowed = false;
  assert.equal(await revoked, 'denied');
  state.allowed = true;
  let valid = true;
  const detached = publisher.publishTaskOnce({ ...input, reauthorize: () => valid });
  valid = false;
  assert.equal(await detached, 'denied');
  const expired = publisher.publishTaskOnce(input);
  state.now = input.expiresAt;
  assert.equal(await expired, 'denied');
  assert.equal(state.sent.length, 0);
});

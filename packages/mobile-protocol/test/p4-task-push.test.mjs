import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOT_TASK_PUSH_KINDS, parseBotPushEventRequest, parseBotPushPreferencesRequest,
  parseBotPushResolveResponse, parseBotPushStatusRequest, parseBotPushStatusResponse,
  parseBotTaskPushCapabilitiesRequest, parseBotTaskPushCapabilitiesResponse,
} from '../lib/index.js';

const target = { schemaVersion: 1, botId: 'bot_research', nodeId: `bn_${'1'.repeat(32)}` };
const status = { ...target, registrationId: `reg_${'A'.repeat(22)}` };
const scope = { schemaVersion: 1, botId: target.botId, accountId: `acc_${'A'.repeat(22)}`, policyRevision: 1 };

test('task support is opt-in and legacy status shapes stay exact', () => {
  const missing = { schemaVersion: 1, nodeAvailable: false, channelActive: false, channelGeneration: null, channelState: 'missing' };
  for (const [parse, data] of [[parseBotPushStatusRequest, status], [parseBotPushStatusResponse, missing]]) {
    assert.deepEqual(parse(data), data);
    assert.equal(parse({ ...data, taskPush: true }).taskPush, true);
    assert.equal(parse({ ...data, taskPush: false }), null);
    assert.equal(parse({ ...data, taskPush: true, detail: 'text' }), null);
  }
  const probe = { ...scope, action: 'capabilities' };
  assert.deepEqual(parseBotTaskPushCapabilitiesRequest(probe), probe);
  assert.equal(parseBotPushEventRequest(probe), null);
  assert.equal(parseBotTaskPushCapabilitiesRequest({ ...probe, kinds: BOT_TASK_PUSH_KINDS }), null);
  const answer = { schemaVersion: 1, action: 'capabilities', kinds: BOT_TASK_PUSH_KINDS };
  assert.deepEqual(parseBotTaskPushCapabilitiesResponse(answer), answer);
  for (const kinds of [['bot/confirm-request'], ['unknown'], ['bot/task-result', 'bot/task-result']]) {
    assert.equal(parseBotTaskPushCapabilitiesResponse({ ...answer, kinds }), null);
  }
  assert.equal(parseBotTaskPushCapabilitiesResponse({ ...answer, registrationId: status.registrationId }), null);
});

test('task kinds have no confirmation or message content', () => {
  const requestId = 'req_0123456789';
  const prefs = { ...status, requestId, channelGeneration: 2, revision: 4, kinds: ['bot/turn-ended', ...BOT_TASK_PUSH_KINDS] };
  assert.deepEqual(parseBotPushPreferencesRequest(prefs), prefs);
  assert.equal(parseBotPushPreferencesRequest({ ...prefs, kinds: [...prefs.kinds, 'bot/task-next'] }), null);
  for (const kind of BOT_TASK_PUSH_KINDS) {
    const event = { kind, threadId: 'topic_1', eventId: `bpe_${'a'.repeat(64)}`, expiresAt: 2000 };
    const publish = { ...scope, ...event, requestId, action: 'publish', occurredAt: 1000 };
    const resolve = { ...target, ...event, targetKind: 'bot' };
    for (const [parse, data] of [[parseBotPushEventRequest, publish], [parseBotPushResolveResponse, resolve]]) {
      assert.deepEqual(parse(data), data);
      assert.equal(parse({ ...data, confirmId: 'fake' }), null);
      assert.equal(parse({ ...data, text: 'secret' }), null);
    }
  }
});

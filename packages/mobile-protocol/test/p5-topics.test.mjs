import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const threadId = 'main:bot_1:acc_1';
const goalId = 'goal_1';
const topicThreadId = p.botCustomThreadId('bot_1', 'acc_1', `ct_${'a'.repeat(32)}`);

test('T09 关联查询仅接受私聊与目标，未绑定回原话题，返回不得附带历史或动作', () => {
  const method = 'bot/coord/topic';
  const args = { threadId, goalId };
  assert.equal(p.BOT_CAP_COORD_TOPICS, 'bot/v1/coord-topics');
  assert.deepEqual(p.parseBotRpcArgs(method, args), args);
  for (const bad of [{ goalId }, { ...args, create: true }, { ...args, threadId: 'group:abc' }, { ...args, accountId: 'a' }]) {
    assert.throws(() => p.parseBotRpcArgs(method, bad));
  }
  const origin = { goalId, originThreadId: threadId, revision: 0 };
  const bound = { ...origin, topicThreadId, archived: false, revision: 1 };
  for (const result of [origin, bound, { ...bound, archived: true }]) assert.deepEqual(p.parseBotCoordResult(method, result), result);
  for (const patch of [{ topicThreadId }, { archived: true }, { revision: -1 }, { history: [] }, { topicThreadId: threadId, archived: false }]) {
    assert.equal(p.parseBotCoordResult(method, { ...origin, ...patch }), null);
  }
});

test('T09 列表只有显式跨话题读取可指定建立日期范围或任务话题', () => {
  const across = { threadId, across: true };
  for (const args of [across, { ...across, since: 0, until: 1000 }, { ...across, topicThreadId }]) {
    assert.deepEqual(p.parseBotRpcArgs('bot/coord/list', args), args);
    assert.throws(() => p.parseBotRpcArgs('bot/dispatch/pending', args));
  }
  for (const patch of [{ across: false }, { since: 1 }, { until: 2 }, { since: 2, until: 2 }, { since: 1, until: 3, topicThreadId },
    { topicThreadId: threadId }, { spaceId: 'other' }]) assert.throws(() => p.parseBotRpcArgs('bot/coord/list', { ...across, ...patch }));
  assert.throws(() => p.parseBotRpcArgs('bot/coord/list', { threadId, topicThreadId }));
});

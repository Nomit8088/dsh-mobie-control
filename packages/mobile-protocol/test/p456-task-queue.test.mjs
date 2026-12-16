/**
 * P4 × P5 protocol contracts: node offline queue (`bot/task/queue/*`), `queue_item_updated` events
 * and the `taskQueue` context marker. Queue views carry identifiers only, never message text or paths.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const SPACE = `space_${'a'.repeat(32)}`;
const T = 'thr_main';

function baseContext(extra = {}) {
  return {
    schemaVersion: 1, protocolVersion: p.BOT_PROTOCOL_VERSION, nodeId: `bn_${'1'.repeat(32)}`, botId: 'bot_1',
    accountId: `acc_${'A'.repeat(22)}`, registrationId: `reg_${'A'.repeat(22)}`, deviceId: `d_${'2'.repeat(32)}`,
    leaseId: `lease_${'A'.repeat(22)}`, bindingId: `bb_${'d'.repeat(32)}`, threadId: 'main:bot_1:acc_1',
    negotiatedCaps: [p.BOT_CAP_CORE], limits: {
      maxFrameBytes: p.BOT_DEFAULT_LIMITS.maxFrameBytes, maxAttachmentBytes: p.BOT_DEFAULT_LIMITS.maxAttachmentBytes,
      maxAttachmentChunkBytes: p.BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
      maxDeliverableChunkBytes: p.BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes, confirmationTtlMs: p.BOT_DEFAULT_LIMITS.confirmationTtlMs,
    },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 }, policyRevision: 1,
    leaseExpiresAt: 2000, policyExpiresAt: 2000, selectedModel: 'mock/a', modelCatalog: ['mock/a'], capabilityPacks: ['core'],
    activeTurn: null, pendingConfirmations: [], ...extra,
  };
}

function item(extra = {}) {
  return {
    taskId: 'task_1', itemId: 'qi_1', ordinal: 1, queueRevision: 1, state: 'staged', reason: 'await-host',
    messageId: 'msg_1', taskRevision: 2, contextRevision: 1, expiresAt: 2000, recordedAt: 1000, ...extra,
  };
}

function event(extra = {}) {
  return {
    taskId: 'task_1', seq: 3, kind: 'queue_item_updated', source: 'human', revision: 2, recordedAt: 1000,
    summary: '已暂存后续消息', itemId: 'qi_1', ordinal: 1, queueRevision: 1, queueState: 'staged', ...extra,
  };
}

test('taskQueue marker requires BOT_CAP_TASK_QUEUE, tasksView and tasks', () => {
  const caps = [p.BOT_CAP_CORE, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_MANAGED_SKILLS, p.BOT_CAP_TASKS, p.BOT_CAP_TASKS_VIEW];
  const ok = baseContext({
    negotiatedCaps: [...caps, p.BOT_CAP_TASK_QUEUE], dshDispatch: true, managedSkillSpaceId: SPACE,
    tasks: true, tasksView: true, taskQueue: true,
  });
  assert.equal(p.parseBotContextV1(ok)?.taskQueue, true);
  assert.equal(p.parseBotContextV1({ ...ok, negotiatedCaps: caps }), null);
  assert.equal(p.parseBotContextV1({ ...ok, tasksView: undefined, negotiatedCaps: ok.negotiatedCaps.filter(c => c !== p.BOT_CAP_TASKS_VIEW) }), null);
  assert.equal(p.parseBotContextV1({ ...ok, taskQueue: false }), null);
  const { taskQueue: _omit, ...legacy } = ok;
  assert.equal(p.parseBotContextV1(legacy)?.taskQueue, undefined);
});

test('bot/task/queue/* args: private thread, explicit revisions, no body or path parameters', () => {
  for (const m of p.TASK_QUEUE_RPC_METHODS) {
    assert.ok(p.isTaskRpcMethod(m));
    assert.ok(p.isTaskQueueRpcMethod(m));
    assert.equal(p.isTaskViewRpcMethod(m), false);
    assert.equal(p.isTaskExecuteRpcMethod(m), false);
    assert.equal(p.isTaskFileRpcMethod(m), false);
  }
  assert.ok(p.checkTaskArgs('bot/task/queue/list', { threadId: T, taskId: 'task_1' }));
  assert.equal(p.checkTaskArgs('bot/task/queue/list', { threadId: T }), false);
  assert.equal(p.checkTaskArgs('bot/task/queue/list', { threadId: 'group:g1', taskId: 'task_1' }), false);
  const stage = { threadId: T, operationId: 'op_1', taskId: 'task_1', expectedRevision: 2, messageId: 'msg_1', expiresAt: 2000 };
  assert.ok(p.checkTaskArgs('bot/task/queue/stage', stage));
  assert.equal(p.checkTaskArgs('bot/task/queue/stage', { ...stage, expiresAt: 0 }), false);
  assert.equal(p.checkTaskArgs('bot/task/queue/stage', { ...stage, text: '原文' }), false);
  assert.equal(p.checkTaskArgs('bot/task/queue/stage', { ...stage, messageId: undefined }), false);
  const edit = { threadId: T, operationId: 'op_2', taskId: 'task_1', itemId: 'qi_1', expectedRevision: 1, messageId: 'msg_2' };
  assert.ok(p.checkTaskArgs('bot/task/queue/edit', edit));
  assert.equal(p.checkTaskArgs('bot/task/queue/edit', { ...edit, expectedRevision: 0 }), false);
  assert.ok(p.checkTaskArgs('bot/task/queue/withdraw', { threadId: T, operationId: 'op_3', taskId: 'task_1', itemId: 'qi_1', expectedRevision: 2 }));
  assert.equal(p.checkTaskArgs('bot/task/queue/withdraw', { threadId: T, operationId: 'op_3', taskId: 'task_1', itemId: 'qi_1' }), false);
  assert.ok(p.checkTaskArgs('bot/task/queue/review', { threadId: T, taskId: 'task_1', itemId: 'qi_1' }));
  assert.equal(p.checkTaskArgs('bot/task/queue/review', { threadId: T, taskId: 'task_1', itemId: 'qi_1', operationId: 'op_4' }), false);
  assert.ok(p.checkTaskArgs('bot/task/queue/submit', { threadId: T, operationId: 'op_5', taskId: 'task_1', itemId: 'qi_1', expectedRevision: 3 }));
  assert.equal(p.checkTaskArgs('bot/task/queue/submit', { threadId: T, taskId: 'task_1', itemId: 'qi_1', expectedRevision: 3 }), false);
});

test('queue item view: reason only while live, commandId iff submitted, original only for verify-original', () => {
  assert.deepEqual(p.parseBotTaskQueueItemView(item()), item());
  for (const reason of p.BOT_TASK_QUEUE_REASONS) assert.equal(p.parseBotTaskQueueItemView(item({ reason }))?.reason, reason);
  assert.equal(p.parseBotTaskQueueItemView(item({ reason: undefined })), null);
  assert.equal(p.parseBotTaskQueueItemView(item({ reason: 'ready' })), null);
  assert.equal(p.parseBotTaskQueueItemView(item({ state: 'claimed', reason: 'confirm' }))?.state, 'claimed');
  for (const state of ['withdrawn', 'expired']) {
    const { reason: _r, ...rest } = item({ state });
    assert.equal(p.parseBotTaskQueueItemView(rest)?.state, state);
    assert.equal(p.parseBotTaskQueueItemView({ ...rest, reason: 'confirm' }), null);
    assert.equal(p.parseBotTaskQueueItemView({ ...rest, commandId: 'cmd_1' }), null);
  }
  const { reason: _r, ...submitted } = item({ state: 'submitted', commandId: 'cmd_1' });
  assert.equal(p.parseBotTaskQueueItemView(submitted)?.commandId, 'cmd_1');
  const { commandId: _c, ...noCommand } = submitted;
  assert.equal(p.parseBotTaskQueueItemView(noCommand), null);
  const original = { requestId: 'req_1', phase: 'running', sessionId: 's_1', turnId: 'turn_1', sourceSeq: 4 };
  assert.deepEqual(p.parseBotTaskQueueItemView(item({ reason: 'verify-original', original }))?.original, original);
  assert.equal(p.parseBotTaskQueueItemView(item({ reason: 'confirm', original })), null);
  assert.equal(p.parseBotTaskQueueItemView(item({ reason: 'verify-original', original: { requestId: 'req_1', phase: 'running' } })), null);
  assert.equal(p.parseBotTaskQueueItemView(item({ text: '原文' })), null);
  assert.equal(p.parseBotTaskQueueItemView(item({ path: '/repo/a' })), null);
  assert.equal(p.parseBotTaskQueueItemView(item({ contentDigest: 'a'.repeat(64) })), null);
  assert.equal(p.parseBotTaskQueueItemView(item({ state: 'running' })), null);
});

test('queue list and item responses: ordinal strictly ascending, same task, bounded', () => {
  const list = { taskId: 'task_1', items: [item(), item({ itemId: 'qi_2', ordinal: 2 })], syncedAt: 1 };
  assert.equal(p.parseBotTaskQueueListResponse(list)?.items.length, 2);
  assert.equal(p.parseBotTaskQueueListResponse({ ...list, items: [item({ ordinal: 2 }), item({ itemId: 'qi_2', ordinal: 1 })] }), null);
  assert.equal(p.parseBotTaskQueueListResponse({ ...list, items: [item(), item({ ordinal: 2 })] }), null);
  assert.equal(p.parseBotTaskQueueListResponse({ ...list, items: [item({ taskId: 'task_2' })] }), null);
  const many = Array.from({ length: p.BOT_TASK_QUEUE_MAX_ITEMS + 1 }, (_, i) => item({ itemId: `qi_${i}`, ordinal: i + 1 }));
  assert.equal(p.parseBotTaskQueueListResponse({ ...list, items: many }), null);
  assert.ok(p.parseBotTaskQueueItemResponse({ item: item(), syncedAt: 1 }));
  assert.equal(p.parseBotTaskQueueItemResponse({ item: item(), syncedAt: 1, task: {} }), null);
  const { reason: _r, ...submitted } = item({ state: 'submitted', commandId: 'cmd_1' });
  const receipt = { requestId: 'req_1', phase: 'accepted', sessionId: 's_1' };
  assert.deepEqual(p.parseBotTaskQueueSubmitResponse({ item: submitted, receipt, syncedAt: 1 })?.receipt, receipt);
  assert.ok(p.parseBotTaskQueueSubmitResponse({ item: item({ state: 'claimed', reason: 'confirm' }), syncedAt: 1 }));
  assert.equal(p.parseBotTaskQueueSubmitResponse({ item: submitted, receipt: { phase: 'accepted' }, syncedAt: 1 }), null);
});

test('queue_item_updated events: queue fields required for that kind and rejected elsewhere', () => {
  assert.deepEqual(p.parseBotTaskEventItem(event()), event());
  for (const key of ['itemId', 'ordinal', 'queueRevision', 'queueState']) {
    assert.equal(p.parseBotTaskEventItem(event({ [key]: undefined })), null, key);
  }
  assert.equal(p.parseBotTaskEventItem(event({ queueState: 'running' })), null);
  assert.equal(p.parseBotTaskEventItem(event({ text: '原文' })), null);
  const generic = { taskId: 'task_1', seq: 2, kind: 'task_confirmed', source: 'human', revision: 2, recordedAt: 1, summary: '用户已确认授权' };
  assert.ok(p.parseBotTaskEventItem(generic));
  assert.equal(p.parseBotTaskEventItem({ ...generic, itemId: 'qi_1' }), null);
  assert.equal(p.parseBotTaskEventItem({ ...generic, queueState: 'staged' }), null);
  const page = { taskId: 'task_1', revision: 2, events: [generic, event()], nextSeq: 3, hasMore: false, resetRequired: false, syncedAt: 1 };
  assert.equal(p.parseBotTaskEventsResponse(page)?.events[1].queueState, 'staged');
  // A cursor may move past events the server filtered out for an old client.
  assert.ok(p.parseBotTaskEventsResponse({ ...page, events: [generic], nextSeq: 9 }));
});

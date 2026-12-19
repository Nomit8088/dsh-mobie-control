import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const threadId = 'main:bot_1:acc_1';
const goalId = 'goal_1';
const binding = { confirmId: 'c1', turnId: 'turn1', toolCallId: 'tool1', argsDigest: 'a'.repeat(64) };
const decision = { threadId, ...binding, operationId: 'op1', approved: false, expectedRevision: 1 };
const preview = { title: '确认', summary: '继续任务', action: 'send_to_session', hostId: 'h1', hostName: '电脑',
  workspaceName: '项目', sessionId: 's1', instruction: '运行测试' };
const pending = { ...binding, revision: 1, expiresAt: 2000, preview };
const event = { eventId: 'e1', itemId: 'i1', seq: 1, kind: 'pending', occurredAt: 1000, revision: 1 };
const page = { goalId, events: [event], nextSeq: 1, hasMore: true, resetRequired: false };

test('T12/T30 旧端可回显能力，独立开关须协商并启用私聊调度', () => {
  const { maxFrameBytes, maxAttachmentBytes, maxAttachmentChunkBytes, maxDeliverableChunkBytes, confirmationTtlMs } = p.BOT_DEFAULT_LIMITS;
  const legacy = {
    schemaVersion: 1, protocolVersion: p.BOT_PROTOCOL_VERSION, threadId,
    nodeId: `bn_${'1'.repeat(32)}`, botId: 'bot_1', accountId: `acc_${'A'.repeat(22)}`,
    registrationId: `reg_${'A'.repeat(22)}`, deviceId: `d_${'2'.repeat(32)}`,
    leaseId: `lease_${'A'.repeat(22)}`, bindingId: `bb_${'d'.repeat(32)}`,
    negotiatedCaps: [p.BOT_CAP_CORE, p.BOT_CAP_DSH_DISPATCH], dshDispatch: true,
    limits: { maxFrameBytes, maxAttachmentBytes, maxAttachmentChunkBytes, maxDeliverableChunkBytes, confirmationTtlMs },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    policyRevision: 1, leaseExpiresAt: 2000, policyExpiresAt: 2000,
    selectedModel: 'mock/a', modelCatalog: ['mock/a'], capabilityPacks: ['core'], activeTurn: null, pendingConfirmations: [],
  };
  assert.deepEqual(p.parseBotContextV1(legacy), legacy);
  const topics = { ...legacy, coordView: true, coordTopics: true, threadsSummary: { activeThreadId: threadId, totalCount: 1 },
    negotiatedCaps: [...legacy.negotiatedCaps, p.BOT_CAP_COORD_VIEW, p.BOT_CAP_THREADS, p.BOT_CAP_COORD_TOPICS] };
  assert.deepEqual(p.parseBotContextV1(topics), topics);
  for (const cap of [p.BOT_CAP_COORD_VIEW, p.BOT_CAP_THREADS, p.BOT_CAP_COORD_TOPICS]) {
    assert.equal(p.parseBotContextV1({ ...topics, negotiatedCaps: topics.negotiatedCaps.filter(c => c !== cap) }), null);
  }
  for (const k of ['coordView', 'threadsSummary', 'dshDispatch']) {
    const copy = { ...topics };
    delete copy[k];
    assert.equal(p.parseBotContextV1(copy), null);
  }
  for (const [flag, cap] of Object.entries({ pendingDispatch: 'bot/v1/pending-dispatch', coordView: 'bot/v1/coord-view', taskPush: 'bot/v1/task-push' })) {
    const echo = { ...legacy, negotiatedCaps: [...legacy.negotiatedCaps, cap] };
    const active = { ...echo, [flag]: true };
    assert.deepEqual(p.parseBotContextV1(echo), echo);
    assert.deepEqual(p.parseBotContextV1(active), active);
    const { dshDispatch, ...noDsh } = active;
    for (const invalid of [noDsh, { ...legacy, [flag]: true }, { ...echo, [flag]: false }, { ...active, botId: 'shared-group' }]) {
      assert.equal(p.parseBotContextV1(invalid), null);
    }
  }
});

for (const [method, args, bad] of [
  ['bot/dispatch/pending', { threadId }, [{ limit: 51 }, { cursor: '' }]],
  ['bot/dispatch/decide', decision, [{ approved: 1 }, { expectedRevision: -1 }, { operationId: '' }, { argsDigest: 'a'.repeat(63) }, { instruction: '覆盖' }]],
  ['bot/coord/list', { threadId, filter: 'active' }, [{ filter: 'all' }, { limit: 0 }]],
  ['bot/coord/get', { threadId, goalId }, [{ goalId: 'a'.repeat(65) }]],
  ['bot/coord/events', { threadId, goalId, afterSeq: 0 }, [{ afterSeq: -1 }, { limit: 1.5 }]],
  ['bot/coord/watch', { threadId, enabled: true }, [{ enabled: 'true' }]],
]) test(`T30 ${method} 严格绑定私聊及参数`, () => {
  assert.equal(p.isBotRpcMethod(method), true);
  assert.deepEqual(p.parseBotRpcArgs(method, args), args);
  for (const patch of [...bad, { threadId: 'group:other' }, { accountId: 'other' }]) {
    assert.throws(() => p.parseBotRpcArgs(method, { ...args, ...patch }));
  }
  if (method === 'bot/dispatch/decide') for (const field of Object.keys(args)) {
    const copy = { ...args };
    delete copy[field];
    assert.throws(() => p.parseBotRpcArgs(method, copy));
  }
});

test('T30 待办预览拒绝会话缺失、身份重复、泄露参数或超字节页', () => {
  const parse = items => p.parseBotCoordResult('bot/dispatch/pending', { items });
  assert.deepEqual(parse([pending]), { items: [pending] });
  const { sessionId, ...missing } = preview;
  for (const invalid of [missing, { ...preview, action: 'create_and_send' }, { ...preview, path: '/private' }]) {
    assert.equal(parse([{ ...pending, preview: invalid }]), null);
  }
  assert.equal(parse([pending, pending]), null);
  const large = Array.from({ length: 50 }, (_, i) => ({ ...pending, confirmId: `c${i}`, preview: { ...preview, summary: '读'.repeat(2048) } }));
  assert.ok(parse(large.slice(0, 1)));
  assert.equal(parse(large), null);
});

test('T31 增量事件须连续，游标重置不能夹带事件，提示不带正文', () => {
  const parse = patch => p.parseBotCoordResult('bot/coord/events', { ...page, ...patch });
  assert.deepEqual(parse({}), page);
  assert.ok(parse({ resetRequired: true, events: [], hasMore: false }));
  for (const patch of [{ resetRequired: true }, { events: [] }, { nextSeq: 2 },
    { events: [event, { ...event, seq: 2 }], nextSeq: 2 },
    { events: [event, { ...event, eventId: 'e3', seq: 3 }], nextSeq: 3 }]) assert.equal(parse(patch), null);
  const changed = { t: 'bot/coord/changed', goalId, revision: 1, lastSeq: 1 };
  assert.deepEqual(p.parseBotServerFrame(JSON.stringify(changed)), changed);
  assert.throws(() => p.parseBotServerFrame(JSON.stringify({ ...changed, summary: '正文' })));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const threadId = 'main:bot_1:acc_1';
const intentId = 'intent_1';
const cap = 'bot/v1/route-options';
const current = { threadId, sourceMessageId: 'message_1' };
const list = { threadId, intentId };
const select = { ...list, optionId: 'option_1', operationId: 'op_1', expectedRevision: 1 };
const metadata = { revision: 1, expiresAt: 2000 };
const option = { optionId: 'option_1', hostLabel: '电脑', workspaceLabel: '工作区', mode: 'new', available: true };
const continuation = { ...option, optionId: 'option_2', mode: 'continue', sessionLabel: '会话 · 1234', available: false };
const page = { ...metadata, options: [option, continuation], complete: false, nextCursor: 'cursor_1' };

test('T12 旧节点可回显能力，显式启用必须同时协商原调度与候选能力', () => {
  const { maxFrameBytes, maxAttachmentBytes, maxAttachmentChunkBytes, maxDeliverableChunkBytes, confirmationTtlMs } = p.BOT_DEFAULT_LIMITS;
  const context = {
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
  const echo = { ...context, negotiatedCaps: [...context.negotiatedCaps, cap] };
  const active = { ...echo, routeOptions: true };
  for (const legacy of [context, echo]) assert.deepEqual(p.parseBotContextV1(legacy), legacy);
  assert.deepEqual(p.parseBotHandshakeFrame({ t: 'bot/accepted', context: active })?.context, active);
  const { dshDispatch, ...noDsh } = active;
  for (const invalid of [noDsh, { ...context, routeOptions: true }, { ...echo, routeOptions: false },
    { ...active, negotiatedCaps: [p.BOT_CAP_CORE, cap] }, { ...active, botId: 'shared-group' }]) {
    assert.equal(p.parseBotContextV1(invalid), null);
  }
  assert.equal(p.BOT_CAP_ROUTE_OPTIONS, cap);
});

test('T12 新路由仅在 Bot RPC 白名单内，历史关联回执不带新字段', () => {
  const receipt = { hostId: `h_${'b'.repeat(32)}`, hostName: '电脑', sessionId: 's1', workspaceName: '工作区' };
  assert.deepEqual(p.parseBotDshDispatches([receipt]), [receipt]);
  assert.equal(p.parseBotDshDispatches([{ ...receipt, selectionRef: 'ref' }]), null);
  const methods = ['bot/route/current', 'bot/route/list', 'bot/route/select'];
  assert.deepEqual(p.BOT_RPC_METHODS.filter(x => x.startsWith('bot/route/')), methods);
  assert.deepEqual(p.BOT_ROUTE_RPC_METHODS, methods);
  for (const name of methods) {
    assert.equal(p.isBotRouteRpcMethod(name), true);
    assert.equal(p.isTaskRpcMethod(name), false);
    assert.equal(p.BOT_DSH_METHODS.includes(name), false);
  }
});

for (const [method, args, bad] of [
  ['bot/route/current', current, [{ sourceMessageId: '' }, { sourceMessageId: 'x'.repeat(257) }, { intentId }]],
  ['bot/route/list', list, [{ intentId: ' ' }, { cursor: '' }, { cursor: 'a'.repeat(257) },
    ...[0, 1.5, 51, '20'].map(limit => ({ limit }))]],
  ['bot/route/select', select, [{ expectedRevision: -1 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
    { operationId: '' }, { optionId: 'x\ny' }, { approve: true }, { targetRef: 'x' }]],
]) {
  test(`T25 ${method} 只接受当前私聊话题和本方法字段`, () => {
    const frame = value => p.parseBotClientFrame(JSON.stringify({ t: 'req', id: 'r1', method, args: value }));
    assert.deepEqual(frame(args).args, args);
    if (method === 'bot/route/select') assert.equal(frame({ ...args, expectedRevision: 0 }).args.expectedRevision, 0);
    if (method === 'bot/route/list') {
      for (const limit of [1, 50]) assert.deepEqual(frame({ ...args, limit, cursor: 'c1' }).args, { ...args, limit, cursor: 'c1' });
    }
    for (const change of [...Object.keys(args).map(key => ({ [key]: undefined })), ...bad,
      { threadId: 'group:x' }, { threadId: ' ' }, { originThreadId: threadId }, { hostId: 'h' }]) {
      assert.throws(() => frame({ ...args, ...change }), { code: 'protocol/args-invalid' });
    }
  });
}

test('T04 current 空结果、未派发意图与仅选择回执严格分离', () => {
  const found = { intentId, ...metadata };
  const selected = { ...found, selectionRef: 'ref_1' };
  assert.deepEqual(p.parseBotRouteCurrentResponse({}), {});
  assert.deepEqual(p.parseBotRouteCurrentResponse(found), found);
  assert.equal(p.parseBotRouteCurrentResponse({ ...found, revision: 0 }).revision, 0);
  assert.deepEqual(p.parseBotRouteSelectResponse(selected), selected);
  for (const bad of [selected, { intentId }, metadata, null, [], { ...found, expiresAt: 0 }]) {
    assert.equal(p.parseBotRouteCurrentResponse(bad), null);
  }
  for (const bad of [found, { ...selected, revision: -1 }, { ...selected, selectionRef: '' }, { ...selected, approved: true }]) {
    assert.equal(p.parseBotRouteSelectResponse(bad), null);
  }
});

test('T04 候选页只包含有限展示字段，拒绝重复、越界和超出 UTF-8 预算的整页', () => {
  const parse = p.parseBotRouteListResponse;
  assert.deepEqual(parse(page), page);
  const options = Array.from({ length: 50 }, (_, i) => ({ ...continuation, optionId: `id_${i}` }));
  const last = { ...metadata, options, complete: true };
  assert.deepEqual(parse(last), last);
  for (const change of [{ available: 'yes' }, { mode: 'send' }, { sessionLabel: 's' }, { hostId: 'h' },
    { hostLabel: '\n' }, { workspaceLabel: ' ' }, { workspaceLabel: 'a'.repeat(513) }]) {
    assert.equal(parse({ ...last, options: [{ ...option, ...change }] }), null);
  }
  const wide = '中'.repeat(512);
  const oversized = { ...last, options: options.map(x => ({ ...x, hostLabel: wide, workspaceLabel: wide, sessionLabel: wide })) };
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > 224 * 1024);
  for (const bad of [oversized, { ...last, options: [...options, option] }, { ...page, options: [option, option] },
    { ...page, nextCursor: '' }, { ...page, options: [] }, { ...last, hidden: true }]) assert.equal(parse(bad), null);
});

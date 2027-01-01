import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '../src/index.ts';

const accountId = `acc_${'A'.repeat(22)}`, threadId = `main:demo:${accountId}`;
const args = { schemaVersion: 1, threadId, turnId: 'turn_17' };
const caps = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_TOOL_TRACE];
const context = {
  schemaVersion: 1, protocolVersion: p.BOT_PROTOCOL_VERSION, threadId, accountId, botId: 'demo',
  nodeId: `bn_${'1'.repeat(32)}`, registrationId: `reg_${'A'.repeat(22)}`, deviceId: `d_${'2'.repeat(32)}`,
  leaseId: `lease_${'A'.repeat(22)}`, bindingId: `bb_${'d'.repeat(32)}`,
  negotiatedCaps: caps, privateRecords: true, toolTrace: true, threadsSummary: { activeThreadId: threadId, totalCount: 1 },
  limits: Object.fromEntries(['maxFrameBytes', 'maxAttachmentBytes', 'maxAttachmentChunkBytes', 'maxDeliverableChunkBytes',
    'confirmationTtlMs'].map(k => [k, p.BOT_DEFAULT_LIMITS[k]])),
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 }, policyRevision: 1, leaseExpiresAt: 2000,
  policyExpiresAt: 2000, selectedModel: null, modelCatalog: [], capabilityPacks: ['core'], activeTurn: null, pendingConfirmations: [],
};

test('trace needs both offers, private records and explicit owner context, with no push or turn fields', () => {
  const { toolTrace, ...echo } = context;
  assert.equal(p.acceptsBotToolTrace(caps, p.parseBotContextV1(echo)), false);
  assert.equal(p.acceptsBotToolTrace(caps, p.parseBotContextV1(context)), true);
  for (const cap of caps.slice(1)) {
    const reduced = caps.filter(c => c !== cap);
    assert.equal(p.acceptsBotToolTrace(reduced, context), false);
    assert.equal(p.parseBotContextV1({ ...context, negotiatedCaps: reduced }), null);
  }
  for (const patch of [{ privateRecords: false }, { toolTrace: false }, { threadId: 'main:other:owner' },
    { threadsSummary: { activeThreadId: 'group:abc', totalCount: 1 } }]) {
    assert.equal(p.parseBotContextV1({ ...context, ...patch }), null);
  }
  const req = (args, method = 'bot/private/toolTrace') => p.parseBotClientFrame(JSON.stringify({ t: 'req', id: 'wire', method, args }));
  assert.deepEqual(req(args).args, args);
  for (const patch of [{ schemaVersion: 2 }, { threadId: 'group:x' }, { threadId: 'x'.repeat(257) },
    { threadId: `t:demo:${accountId}:ct_${'1'.repeat(32)}` }, { turnId: 'x'.repeat(129) }, { turnId: '' },
    { turnId: '../a' }, { accountId }, { spaceId: 'other' }, { cursor: 'page' }]) {
    assert.throws(() => req({ ...args, ...patch }), { code: 'protocol/args-invalid' });
  }
  assert.throws(() => req({ requestId: 'ok', text: '你好', toolTrace }, 'bot/turn/send'));
  assert.throws(() => p.parseBotServerFrame(JSON.stringify({ t: 'bot/private/toolTrace', ...args })));
});

test('trace accepts only bounded ordered events, fixed labels, observed usage and exact unavailable', () => {
  const e = { seq: 2, step: 2, kind: 'read', label: '日历查询', status: 'ok', elapsedMs: 240 };
  const full = { schemaVersion: 1, state: 'available', modelRequests: 3, discoveries: 1, businessCalls: 1, elapsedMs: 1240,
    events: [{ seq: 1, step: 1, kind: 'add', label: '日历查询' }, e], truncated: false };
  const empty = { schemaVersion: 1, state: 'unavailable' };
  assert.deepEqual(p.parseBotToolTraceResult(empty), empty);
  assert.equal(p.parseBotToolTraceResult({ ...empty, modelRequests: 0 }), null);
  assert.deepEqual(p.parseBotToolTraceResult(full), full);
  assert.ok(p.isBotToolTraceResult({ ...full, inputTokens: 1, cachedInputTokens: 0 }));
  const events = Array.from({ length: 64 }, (_, i) => ({ ...e, seq: i + 1 }));
  const truncated = { ...full, events, businessCalls: 104, truncated: true };
  assert.deepEqual(p.parseBotToolTraceResult(truncated), truncated);
  assert.equal(p.parseBotToolTraceResult({ ...truncated, events: [...events, { ...e, seq: 65 }] }), null);
  for (const patch of [{ businessCalls: 0 }, { modelRequests: -1 }, { elapsedMs: 0.5 }, { cachedInputTokens: -0 },
    { outputTokens: Number.MAX_SAFE_INTEGER + 1 }, { extra: 'secret' }, { events: [e, e] }, { events: [e, full.events[0]] }]) {
    assert.equal(p.parseBotToolTraceResult({ ...full, ...patch }), null);
  }
  for (const patch of [{ seq: 0 }, { step: 0 }, { kind: 'prepare' }, { status: 'success' }, { label: '私人姓名' },
    { body: 'secret' }, { args: {} }, { elapsedMs: -10 }]) assert.equal(p.isBotToolTraceResult({ ...full, events: [{ ...e, ...patch }] }), false);
  const { status, ...missing } = e;
  assert.equal(p.isBotToolTraceResult({ ...full, events: [missing] }), false);
  let invoked = false;
  assert.equal(p.parseBotToolTraceResult({ ...full, get events() { invoked = true; return []; } }), null);
  assert.equal(invoked, false);
});

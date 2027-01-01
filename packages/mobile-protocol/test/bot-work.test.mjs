import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '../src/index.ts';

const accountId = `acc_${'A'.repeat(22)}`, threadId = `main:demo:${accountId}`;
const origin = { schemaVersion: 1, requestId: 'Q2', threadId };
const selection = { timeZone: 'Asia/Shanghai', viewRef: 'L1', ordinal: 2 };
const args = { ...origin, ...selection, query: { need: 'status' } };
const item = { ref: 'R2', run: 'ended', goal: 'unverified', artifact: 'unverified', observedAt: 1000, evidence: ['E2'] };
const found = { outcome: 'found', coverage: 'partial', items: [item] };
const first = { ...origin, seq: 1, phase: 'partial', viewRef: 'L2', ...found };
const context = {
  schemaVersion: 1, protocolVersion: p.BOT_PROTOCOL_VERSION, threadId, accountId, botId: 'demo',
  nodeId: `bn_${'1'.repeat(32)}`, registrationId: `reg_${'A'.repeat(22)}`, deviceId: `d_${'2'.repeat(32)}`,
  leaseId: `lease_${'A'.repeat(22)}`, bindingId: `bb_${'d'.repeat(32)}`,
  negotiatedCaps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_WORK_LOOKUP], workLookup: true,
  threadsSummary: { activeThreadId: threadId, totalCount: 1 },
  limits: Object.fromEntries(['maxFrameBytes', 'maxAttachmentBytes', 'maxAttachmentChunkBytes', 'maxDeliverableChunkBytes',
    'confirmationTtlMs'].map(k => [k, p.BOT_DEFAULT_LIMITS[k]])),
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 }, policyRevision: 1, leaseExpiresAt: 2000,
  policyExpiresAt: 2000, selectedModel: null, modelCatalog: [], capabilityPacks: ['core'], activeTurn: null, pendingConfirmations: [],
};

test('W1 requires actual offer, negotiated threads and explicit acceptance, plus coord grants across topics', () => {
  const { workLookup, ...echo } = context;
  const caps = context.negotiatedCaps;
  assert.deepEqual(p.parseBotContextV1(echo), echo);
  assert.equal(p.acceptsBotWork(caps, echo), false);
  assert.equal(p.acceptsBotWork(caps, p.parseBotContextV1(context)), true);
  assert.equal(p.acceptsBotWork(caps, context, 'visible'), false);
  for (const patch of [{ workLookup: false }, { threadId: 'group:1' }, { threadId: 'main:other:owner' }, { botId: 'shared-group' },
    { threadsSummary: { activeThreadId: 'main:other:owner', totalCount: 1 } },
    { negotiatedCaps: caps.slice(0, 2) }, { negotiatedCaps: caps.slice(2) }]) assert.equal(p.parseBotContextV1({ ...context, ...patch }), null);
  const offered = [...caps, p.BOT_CAP_COORD_TOPICS, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_COORD_VIEW];
  const ctx = p.parseBotContextV1({ ...context, negotiatedCaps: offered, coordTopics: true, coordView: true, dshDispatch: true });
  assert.equal(p.acceptsBotWork(offered, ctx, 'visible'), true);
  for (const cap of offered.slice(1)) assert.equal(p.acceptsBotWork(offered.filter(c => c !== cap), ctx, 'visible'), false);
});

test('W1 model arguments carry only read conditions, dates are real and intervals exclusive', () => {
  const query = { need: 'artifact', scope: 'visible', targetRef: 'R2', hint: '销售表', cursor: 'next' };
  for (const period of [{ basis: 'assigned', day: 'yesterday' }, { basis: 'activity', day: '2024-02-29' },
    { basis: 'finished', fromDay: '2026-12-31', untilDay: '2027-01-01' }]) {
    assert.deepEqual(p.parseBotWorkReadArgs({ ...query, period }), { ...query, period });
  }
  for (const period of [{ day: '2026-02-29' }, { day: 'today', untilDay: '2026-01-01' }, { day: 'tomorrow' },
    { fromDay: '2026-12-31', untilDay: '2026-12-31' }, { fromDay: '2026-12-31' }, { day: 'today', basis: 'sync' }]) {
    assert.equal(p.parseBotWorkReadArgs({ ...query, period: { basis: 'assigned', ...period } }), null);
  }
  for (const key of ['accountId', 'hostId', 'path', 'method', 'authEpoch', 'deviceId', 'botId', 'action', 'ordinal', 'viewRef']) {
    assert.equal(p.parseBotWorkReadArgs({ ...query, [key]: 'x' }), null);
  }
  for (const patch of [{ need: 'send' }, { scope: 'all' }, { targetRef: 'r'.repeat(129) }, { cursor: 'x'.repeat(257) },
    { hint: ' ' }, { hint: '字'.repeat(257) }, { targetRef: '../etc' }]) assert.equal(p.parseBotWorkReadArgs({ ...query, ...patch }), null);
  let reads = 0;
  assert.equal(p.parseBotWorkReadArgs({ get need() { reads++; return 'status'; } }), null);
  assert.equal(reads, 0);
});

test('W1 exact lookup and optional turn context reject invalid origins and selections', () => {
  const req = (method, args) => p.parseBotClientFrame(JSON.stringify({ t: 'req', id: 'wire', method, args })).args;
  const turn = { threadId, text: '现在呢', requestId: 'R3' };
  assert.deepEqual(req('bot/turn/send', turn), turn);
  assert.deepEqual(req('bot/work/lookup', args), args);
  assert.deepEqual(req('bot/turn/send', { ...turn, workContext: selection }).workContext, selection);
  const { viewRef, ...noView } = args;
  for (const bad of [noView, ...[{ schemaVersion: 2 }, { ordinal: 0 }, { ordinal: 21 }, { ordinal: 1.5 }, { requestId: 'a'.repeat(129) },
    { timeZone: '+01:00' }, { timeZone: 'Invalid/Zone' }, { timeZone: '' }, { query: { need: 'status', targetRef: 'R2' } },
    { threadId: 'group:abc' }, { threadId: `t:demo:${accountId}:ct_${'1'.repeat(32)}` }, { threadId: 'x'.repeat(257) },
    { deviceId: 'phone' }].map(x => ({ ...args, ...x }))]) assert.throws(() => req('bot/work/lookup', bad), { code: 'protocol/args-invalid' });
  for (const patch of [{ threadId: undefined }, { spaceTarget: 's' }, { workContext: { ...selection, query: args.query } }]) {
    assert.throws(() => req('bot/turn/send', { ...turn, workContext: selection, ...patch }), { code: 'protocol/args-invalid' });
  }
});

test('W1 coverage, disambiguation and evidence cannot imply an unsupported total or file claim', () => {
  const parse = p.parseBotWorkReadResult;
  const empty = { ...found, items: [], count: 0, coverage: 'complete' };
  const choice = { outcome: 'choose', coverage: 'partial', items: [{ ...item, label: '甲' }, { ...item, ref: 'R3', label: '乙', evidence: ['E3'] }] };
  const fact = { kind: 'changes', text: '已改表头', evidence: ['E2'] };
  for (const good of [empty, choice, { ...found, nextCursor: 'next' }, { ...found, items: [{ ...item, facts: [fact] }] },
    { outcome: 'choose', coverage: 'unknown', prompt: '哪一份？' }, { outcome: 'unavailable', coverage: 'unknown' }]) assert.deepEqual(parse(good), good);
  for (const bad of [{ ...found, count: 1 }, { ...empty, coverage: 'unknown' }, { ...empty, nextCursor: 'next' }, { ...found, items: [] },
    { ...found, items: [item, item] }, { ...choice, items: [choice.items[0]] }, { ...choice, items: [choice.items[0], { ...choice.items[1], label: '甲 ' }] },
    { ...found, items: Array.from({ length: 21 }, (_, i) => ({ ...item, ref: `R${i}` })) }, { ...found, outcome: 'unavailable' }]) assert.equal(parse(bad), null);
  for (const patch of [{ evidence: [] }, { evidence: ['R2'] }, { evidence: ['E2', 'E2'] }, { evidence: Array.from({ length: 17 }, (_, i) => `e${i}`) },
    { facts: [{ ...fact, evidence: ['foreign'] }] }, { facts: [{ ...fact, text: 'x'.repeat(513) }] }, { facts: [{ ...fact, kind: 'send' }] },
    { facts: Array(32).fill({ ...fact, text: '字'.repeat(512) }) }, { observedAt: -1 }, { goal: 'ended' }, { artifact: 'open' },
    { label: 'a'.repeat(81) }, { run: 'success' }, { path: '/secret' }]) assert.equal(parse({ ...found, items: [{ ...item, ...patch }] }), null);
});

test('W1 lookup, model and private device events have disjoint status and output fields', () => {
  const signal = { outcome: 'shown_in_app' }, fallback = { schemaVersion: 1, requestId: 'Q3', outcome: 'needs_context' };
  const app = { ...found, items: [{ ...item, entryRef: 'entry' }] };
  assert.deepEqual(p.parseBotWorkReadResult(signal), signal);
  assert.deepEqual(p.parseBotWorkLookupResult(fallback), fallback);
  assert.deepEqual(p.parseBotWorkVisibleResult(app), app);
  assert.deepEqual(p.parseBotWorkLookupResult(first), first);
  for (const bad of [app, fallback, first, { ...signal, count: 1 }]) assert.equal(p.parseBotWorkReadResult(bad), null);
  for (const bad of [signal, { ...fallback, items: [] }, { ...first, seq: 2 }, { ...first, coverage: 'complete' },
    { ...first, viewRef: 'R2' }, { ...first, viewRef: 'E2' }]) assert.equal(p.parseBotWorkLookupResult(bad), null);
  const clear = { t: 'bot/work/view', ...origin, seq: 3, phase: 'clear' };
  const frame = { t: clear.t, ...first, seq: 2, phase: 'final' };
  const decode = v => p.parseBotServerFrame(JSON.stringify(v));
  for (const v of [frame, clear]) assert.deepEqual(decode(v), v);
  for (const v of [{ ...clear, items: [] }, { ...clear, viewRef: 'L1' }, { ...frame, seq: 0 }, { ...frame, ...signal }, { ...frame, ...fallback }]) {
    assert.throws(() => decode(v), { code: 'protocol/bad-frame' });
  }
});

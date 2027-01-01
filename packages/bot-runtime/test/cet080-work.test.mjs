import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { appClientFor, connectWs } from './p456-transport-fixture.mjs';
import { setup } from './p4-fixture.mjs';
import { access, reader, source } from './cet080-fixture.mjs';
import { dialogue } from './cet080-samples.mjs';

const query = { need: 'status' };
const lookup = (threadId, requestId = 'Q') => ({ schemaVersion: 1, threadId, requestId, timeZone: 'Asia/Shanghai', query });

test('W1 signed loopback: production rejects both extensions before a turn, retains old reads', async t => {
  const f = await setup(t);
  for (const extra of [[], [p.BOT_CAP_WORK_LOOKUP]]) {
    const client = connectWs(f.url);
    t.after(() => client.close());
    await client.waitOpen();
    const reply = await client.handshake(appClientFor(f), [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, ...extra]);
    assert.equal(reply.t, 'bot/accepted');
    assert.ok(!reply.context.negotiatedCaps.includes(p.BOT_CAP_WORK_LOOKUP) && !Object.hasOwn(reply.context, 'workLookup'));
    assert.equal((await client.rpc('bot/work/lookup', lookup(f.threadId))).error.code, 'capability/unavailable');
    assert.equal((await client.rpc('bot/turn/send', { requestId: 'R', threadId: f.threadId, text: '查询',
      workContext: { timeZone: 'Asia/Shanghai' } })).error.code, 'capability/unavailable');
    assert.ok((await client.rpc('bot/thread/list')).ok);
    const history = await client.rpc('bot/history', { threadId: f.threadId });
    assert.ok(history.ok && !JSON.stringify(history).includes('查询'));
    assert.deepEqual(history.value.items, []);
    assert.equal(f.model.calls.length + f.sends.length + f.creates.length, 0);
  }
});

test('W1 blind dialogue projection never forwards evaluation columns or executes accessors', () => {
  const row = { 用户原话: '前面那件呢？', 编号: 'S001', 预置上下文: '隐藏', 样本类型: '标签', 通过条件: '答案', 评审提示: '提示',
    get 合成事实与时序() { throw new Error('private'); }, get 预期动作() { throw new Error('private'); } };
  const script = message => assert.deepEqual(message, { role: 'user', content: '前面那件呢？' });
  script(dialogue(row));
  assert.throws(() => script(row));
  for (const invalid of [{ ...dialogue(row) }, { 用户原话: 'S001' }, { 用户表达或测试动作: 'H01' }, { 用户原话: ['数据'] }]) {
    assert.throws(() => dialogue(invalid));
  }
});

test('W1 fast lookup and bot_work_read agree on verified facts, no upgrade from ended or declared', () => {
  const a = access(), r = reader(a), row = source(a, '报表'), args = lookup(a.threadId);
  const fast = r.lookup(args, [row]);
  assert.deepEqual(r.lookup(args, [row], { needsContext: true }), fast);
  assert.throws(() => r.lookup({ ...args, query: { need: 'changes' } }, [row]), { code: 'protocol/args-invalid' });
  const result = r.bot_work_read('T', query, [row]);
  const item = result.items[0];
  for (const key of ['label', 'observedAt', 'run', 'goal', 'artifact']) assert.equal(fast.items[0][key], item[key]);
  assert.equal(item.run, 'ended'); assert.equal(item.goal, 'unverified'); assert.equal(item.artifact, 'declared');
  assert.ok(r.verifies('T', item, row));
  for (const patch of [{ goal: 'complete' }, { artifact: 'readable' }, { facts: [{ kind: 'content', text: '猜测', evidence: item.evidence }] },
    { evidence: [item.ref] }, { evidence: fast.items[0].evidence }]) assert.equal(r.verifies('T', { ...item, ...patch }, row), false);
  for (const key of ['object', 'host', 'fileVersion', 'revision', 'attempt', 'run', 'originalRequest']) {
    const stale = structuredClone(row);
    stale.version[key] = key === 'revision' ? 3 : 'replaced';
    assert.equal(r.verifies('T', item, stale), false);
    assert.deepEqual(r.bot_work_read('T', query, [stale]), { outcome: 'unavailable', coverage: 'unknown' });
  }
  row.readable = false;
  assert.throws(() => r.lookup(args, [row]), { code: 'permission/denied' });
  assert.equal(r.verifies('T', item, row), false);
});

test('W1 original ordinal survives refresh without renumbering, never substitutes another machine or edition', () => {
  const a = access(), r = reader(a), one = source(a, '甲电脑 · 表格'), two = source(a, '乙电脑 · 表格');
  const list = r.lookup(lookup(a.threadId), [one, two], { ambiguous: true });
  assert.equal(list.outcome, 'choose');
  const pick = { ...lookup(a.threadId, 'Q2'), viewRef: list.viewRef, ordinal: 2 };
  r.endTurn();
  assert.equal(r.lookup(pick, [two, one]).items[0].label, two.proof.label);
  let n = 2;
  function choose(rows, patch, options) {
    const result = r.lookup({ ...pick, requestId: `Q${++n}`, ...patch }, rows, options);
    assert.equal(result.outcome, 'choose'); assert.ok(result.prompt && !result.items);
  }
  choose([one]); choose([one, { ...two, readable: false }]); choose([one, two], { ordinal: 3 });
  choose([one, two], { viewRef: list.items[1].ref }); choose([one, two], {}, { kind: 'files' });
  choose([one, two], { query: { ...query, hint: one.proof.label } });
  choose([one, source(a, two.proof.label, { ...two.version, revision: 3 })]);
  assert.equal(reader(access()).lookup(pick, [one, two]).outcome, 'choose');
});

test('W1 access, origin, grant, time and connection are rechecked even on repeated inputs', () => {
  const a = access(), row = source(a, 'test');
  for (const key of ['nodeId','deviceId','botId','registrationId','leaseId','bindingId','accountId','policyRevision']) {
    const live = structuredClone(a);
    live.context[key] = 'changed';
    assert.notEqual(p.checkBotWorkAccess(a, live, 'current', 1100), 'ok');
  }
  for (const key of Object.keys(a.context.authEpoch)) {
    const live = structuredClone(a); live.context.authEpoch[key]++;
    assert.equal(p.checkBotWorkAccess(a, live, 'current', 1100), 'permission/denied');
  }
  for (const patch of [{ allowed: false }, { scene: 'other' }, { generation: 2 }, { spaceId: 'restricted' }, { loginSessionId: 'other' },
    { connectionId: 'new' }, { threadId: 'main:other:x' }, { grantRevision: 2 }]) {
    const r = reader(a);
    r.lookup(lookup(a.threadId), [row]);
    r.update({ ...a, ...patch });
    assert.throws(() => r.lookup(lookup(a.threadId), [row]), { code: 'permission/denied' });
  }
  assert.equal(p.checkBotWorkAccess(a, null, 'current', 1100), 'offline');
  assert.equal(p.checkBotWorkAccess(a, a, 'current', 2000), 'expired');
  assert.throws(() => reader(a).lookup(lookup('main:foreign:owner'), [row]), { code: 'permission/denied' });
  const old = access(); delete old.context.workLookup;
  assert.throws(() => reader(old).lookup(lookup(old.threadId), []), { code: 'capability/unavailable' });
});

test('W1 partial reads have no total, cursors and model references expire and cannot change scope', () => {
  const a = access(), r = reader(a), one = source(a, '公开'), two = source(a, '隐藏');
  two.readable = false;
  const result = r.bot_work_read('T', query, [one, two], null, { more: true });
  assert.ok(result.nextCursor && result.coverage === 'partial' && !Object.hasOwn(result, 'count'));
  assert.ok(!JSON.stringify(result).includes('隐藏'));
  const next = { ...query, cursor: result.nextCursor }, ref = { ...query, targetRef: result.items[0].ref };
  for (const input of [next, ref]) assert.equal(r.bot_work_read('T', input, [one]).outcome, 'found');
  assert.equal(r.bot_work_read('T', next, [one], null, { snapshot: 2 }).outcome, 'unavailable');
  assert.equal(r.bot_work_read('T', { ...next, need: 'recap' }, [one]).outcome, 'unavailable');
  for (const input of [next, ref]) assert.notEqual(r.bot_work_read('new', input, [one]).outcome, 'found');
  assert.equal(r.bot_work_read('T', { ...ref, targetRef: result.items[0].evidence[0] }, [one]).outcome, 'choose');
  r.endTurn();
  for (const input of [next, ref]) assert.notEqual(r.bot_work_read('T', input, [one]).outcome, 'found');
  assert.equal(r.verifies('T', result.items[0], one), false);
});

test('W1 loss of coord negotiation retires visible requests, original positions, cursors and targets, preserving current access', () => {
  const a = access(), r = reader(a), rows = [source(a, '甲'), source(a, '乙')];
  const visible = { ...query, scope: 'visible' };
  const original = { ...lookup(a.threadId), query: visible };
  const local = r.lookup(lookup(a.threadId, 'local'), rows);
  const list = r.lookup(original, rows);
  const pick = { ...original, requestId: 'pick', viewRef: list.viewRef, ordinal: 2 };
  let page;
  const show = frame => { page = frame; return true; };
  r.bot_work_read('T', visible, [rows[0]], show, { more: true });
  const cursor = page.nextCursor, targetRef = page.items[0].ref;
  const reduced = structuredClone(a);
  delete reduced.context.coordTopics;
  reduced.context.negotiatedCaps = reduced.context.negotiatedCaps.filter(c => c !== p.BOT_CAP_COORD_TOPICS);
  assert.ok(p.parseBotContextV1(reduced.context));
  r.update(reduced);
  assert.throws(() => r.lookup(pick, rows), { code: 'capability/unavailable' });
  assert.equal(r.lookup({ ...lookup(a.threadId, 'local2'), viewRef: local.viewRef, ordinal: 2 }, rows).items[0].label, '乙');
  r.update(a);
  assert.equal(r.lookup({ ...pick, requestId: 'pick2' }, rows).outcome, 'choose');
  assert.throws(() => r.lookup(original, rows), { code: 'permission/denied' });
  assert.equal(r.bot_work_read('T', { ...visible, cursor }, rows, show).outcome, 'unavailable');
  assert.equal(r.bot_work_read('T', { ...visible, targetRef }, rows, show).outcome, 'choose');
  assert.equal(r.lookup({ ...original, requestId: 'fresh' }, rows).items.length, 2);
});

test('W1 a partial collection page is not an ambiguous target, next page binds filter, snapshot and grant', () => {
  const a = access(), r = reader(a), rows = [source(a, '甲'), source(a, '乙')];
  const page = r.bot_work_read('T', query, rows, null, { more: true });
  assert.equal(page.outcome, 'found'); assert.equal(page.items.length, 2);
  assert.ok(page.nextCursor && page.coverage === 'partial' && !Object.hasOwn(page, 'count'));
  const next = { ...query, cursor: page.nextCursor };
  assert.equal(r.bot_work_read('T', next, [source(a, '丙')]).items[0].label, '丙');
  assert.equal(r.bot_work_read('T', { ...next, hint: 'other' }, rows).outcome, 'unavailable');
  assert.equal(r.bot_work_read('T', next, rows, null, { snapshot: 2 }).outcome, 'unavailable');
  const ambiguous = r.bot_work_read('T', query, rows, null, { ambiguous: true, more: true });
  assert.equal(ambiguous.outcome, 'choose'); assert.ok(!ambiguous.nextCursor && !Object.hasOwn(ambiguous, 'count'));
  r.update({ ...a, grantRevision: 2 });
  assert.throws(() => r.bot_work_read('T', next, rows), { code: 'permission/denied' });
});

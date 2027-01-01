import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BOT_CAP_COORD_TOPICS, BOT_CAP_PERSONAL, parseBotWorkViewFrame } from '@dsh-mobile/protocol';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { WorkReader } from '../lib/work-read.js';
import { evaluateWork } from '../lib/work-evidence.js';
import { BotLedger } from '../lib/ledger.js';
import { CoordService } from '../lib/coord-service.js';
import { fixtureDir, defer } from './fixture-cleanup.mjs';
import { access } from './cet080-fixture.mjs';

// The W1 fixture supplies only an authenticated identity. Facts below are computed from raw events.
const clock = Date.parse('2026-12-29T09:30:00+08:00');
const yesterday = Date.parse('2026-12-28T21:10:00+08:00');
const timeZone = 'Asia/Shanghai';
const signal = new AbortController().signal;
const status = { need: 'status' };
const period = { basis: 'assigned', day: 'yesterday' };
const file = { seq: 42, index: 0, version: 'v1' };
const current = { timeZone };
const one = result => { assert.equal(result.outcome, 'found'); assert.equal(result.items.length, 1); return result.items[0]; };
const event = (r, kind, fields = {}) => ({ binding: { ...r.binding }, id: kind, at: r.observedAt, observedAt: r.observedAt, kind, ...fields });
function record(name, hostId = 'mac', requirement = 1) {
  const { accountId, nodeId, botId, threadId } = access().context;
  const binding = { accountId, nodeId, botId, threadId, spaceId: null, authority: 'jobs', originalId: name,
    requirement, hostId, grantEpoch: 1, requestId: randomUUID(), sessionId: 'session', attemptId: randomUUID(), runId: randomUUID() };
  return { binding, assignedAt: yesterday, activity: [yesterday], observedAt: yesterday, title: name,
    events: [], pending: false, sequence: 1, canonical: true, freshness: 'current' };
}
function finish(r) {
  r.required = { checks: ['check'], deliveries: ['declared'] };
  r.events.push(event(r, 'run', { state: 'ended' }), event(r, 'check', { passed: true }), event(r, 'declared', { file }),
    event(r, 'result', { success: true }), event(r, 'final', { resultId: 'result', ...r.required }));
  return r;
}
function fixture(rows = []) {
  const owner = access();
  owner.context.leaseExpiresAt = owner.context.policyExpiresAt = clock + 60000;
  const { accountId, nodeId, botId } = owner.context;
  const grants = { access: owner, hosts: ['mac', 'win'].map((hostId, i) => ({ hostId, label: ['Mac', 'Windows'][i],
    grantEpoch: 1, actions: ['status', 'artifact', 'content', 'recap'] })), completeSources: ['journal'] };
  const frames = [], probes = [];
  const source = { id: 'journal', projection: 'current', nodeId, accountId, botId, page: () => ({ rows }) };
  const sources = [source];
  const reader = new WorkReader(() => grants, sources, () => clock, (conn, device, frame) => {
    assert.equal(conn, owner.connectionId); assert.equal(device, owner.context.deviceId);
    assert.ok(parseBotWorkViewFrame(frame)); frames.push(frame);
  });
  const turn = (selection, ctx = current) => reader.begin(randomUUID(), ctx, selection);
  const read = (query = status, selection, ctx) => turn(selection, ctx).read(query, signal);
  const display = async (query, selection, ctx) => {
    assert.deepEqual(await turn(selection, ctx).display(query, signal), { outcome: 'shown_in_app' });
    return frames.at(-1);
  };
  return { owner, grants, reader, rows, sources, source, frames, probes, turn, read, display };
}

test('S009–012 同名原序、刷新、另一机的明确关联、原序丢失和原件替换', async () => {
  const east = finish(record('华东销售表')), all = record('全国销售表', 'win');
  east.relation = all.relation = 'sales';
  all.events.push(event(all, 'run', { state: 'running' }), event(all, 'step', { text: '正在查重' }));
  const f = fixture([east, all]);
  const query = { need: 'artifact', hint: '销售表', period };
  const list = await f.display(query);
  assert.equal(list.outcome, 'choose');
  assert.deepEqual(list.items.map(x => x.label), ['Mac · 华东销售表', 'Windows · 全国销售表']);
  f.rows.reverse();
  assert.equal((await f.display(query)).items[0].label, list.items[1].label);
  const second = { timeZone, viewRef: list.viewRef, ordinal: 2 };
  const selected = one(await f.read(status, {}, second));
  assert.equal(selected.run, 'running'); assert.equal(selected.facts[0].text, '正在查重');
  f.source.inspect = async b => {
    f.probes.push(b); return [event(east, 'opened', { declarationId: 'declared', file, observedAt: clock })];
  };
  const other = await f.display(query, { otherHost: true }, second);
  const card = one(other);
  assert.ok(card.entryRef); assert.equal(card.artifact, 'readable'); assert.equal(card.label, list.items[0].label);
  assert.deepEqual(f.probes, [east.binding]);
  delete east.relation;
  assert.equal((await f.display(query, { otherHost: true }, second)).outcome, 'choose');
  f.reader.clear(list.viewRef);
  assert.equal((await f.display(query, {}, second)).outcome, 'choose');
  east.events.find(e => e.kind === 'declared').file = { ...file, version: 'v2' };
  const stale = await f.display(query, { entryRef: card.entryRef }, { timeZone, viewRef: other.viewRef, ordinal: 1 });
  assert.equal(stale.outcome, 'choose'); assert.ok(!stale.items);
});

for (const mode of ['abort','revoke','ignored']) test(`并发启动时同步中止 ${mode} 不遗留未处理拒绝`, { timeout:1500 }, async t => {
  const f = fixture(['甲','乙','丙'].map(name => record(name)));
  const caller = new AbortController(), late = Promise.withResolvers(), events = [];
  f.source.concurrency = 2;
  f.source.inspect = async (b, _, stop) => {
    events.push(b.originalId);
    if (b.originalId === '甲') {
      if (mode === 'ignored') await late.promise;
      else await new Promise(resolve => setImmediate(resolve));
      assert.equal(stop.aborted,true);
    } else if (mode === 'revoke') f.owner.grantRevision++;
    else caller.abort();
    return [];
  };
  await assert.rejects(f.turn({collection:true}).display(status,caller.signal), error =>
    error.code === 'turn/cancelled' || mode === 'revoke' && error.code === 'permission/denied');
  assert.deepEqual(events,['甲','乙']); assert.deepEqual(f.frames,[]);
  late.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events,['甲','乙']); assert.deepEqual(f.frames,[]); f.reader.close();
  t.diagnostic(JSON.stringify({mode,sent:events.length,frames:f.frames.length}));
});

test('S065 两项先出，慢主机超时只留未知，最终同号、无全量统计', async () => {
  const a = finish(record('报表')), b = finish(record('首页')), c = record('打包', 'win');
  c.events.push(event(c, 'run', { state: 'running' }));
  const f = fixture([a, b, c]);
  const late = Promise.withResolvers();
  f.source.inspect = async binding => {
    f.probes.push(binding.requestId);
    if (binding.hostId === 'win') return late.promise;
    return [];
  };
  const result = f.display({ ...status, period }, { collection: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.frames[0].phase, 'partial');
  assert.deepEqual(f.frames[0].items.map(x => x.goal), ['complete', 'complete']);
  late.reject(new DOMException('slow', 'TimeoutError'));
  const final = await result;
  assert.equal(final.requestId, f.frames[0].requestId); assert.equal(final.seq, 2); assert.equal(final.phase, 'final');
  assert.equal(final.viewRef, f.frames[0].viewRef); assert.deepEqual(final.items[0], f.frames[0].items[0]);
  assert.deepEqual(final.items.map(i => i.goal), ['complete', 'complete', 'unverified']);
  assert.equal(final.items[2].run, 'unknown'); assert.equal(final.items[2].observedAt, yesterday);
  assert.doesNotMatch(JSON.stringify(final), /离线/);
  assert.ok(f.frames.every(x => !('count' in x) && x.coverage === 'partial'));
  assert.deepEqual(f.probes, f.rows.map(r => r.binding.requestId));
});

test('S098 清单全过只证实清单，历史运行、单轮、文件声明、可打开和内容独立', async () => {
  const old = finish(record('报表')), latest = record('报表', 'mac', 2);
  old.observedAt = clock; old.sequence = 20;
  latest.events.push(event(latest, 'run', { state: 'ended' }), event(latest, 'checklist', { passed: 2, total: 2, truncated: false }));
  const f = fixture([latest, old]);
  const item = one(await f.read());
  assert.equal(item.goal, 'unverified'); assert.equal(item.run, 'ended'); assert.equal(item.artifact, 'unverified');
  assert.deepEqual(item.facts.map(x => x.text), ['本次清单已全部通过。']);
  assert.equal(one(await f.read(status, { requirement: 1 })).artifact, 'declared');
  assert.equal(one(await f.read(status, { attemptId: old.binding.attemptId })).goal, 'complete');
  f.source.inspect = async () => old.events;
  const mismatch = one(await f.read());
  assert.equal(mismatch.goal, 'unverified'); assert.equal(mismatch.artifact, 'unverified');
  assert.doesNotMatch(JSON.stringify(mismatch), /已全部通过/);
});

test('最终事实逐项复核，清单默认必要，只有明确非必要才可独立结算', () => {
  const goal = r => evaluateWork(r, [], clock, false).item.goal;
  assert.equal(goal(finish(record('报表'))), 'complete');
  for (const modify of [r => { r.pending = true; }, r => { delete r.required; }, r => { delete r.binding.requirement; },
    r => { r.required.checklist = true; }, r => { r.events.pop(); }, r => { r.events[1].passed = false; },
    r => { r.events[2].file = { ...file, version: '' }; }, r => { r.events[4].resultId = 'wrong'; },
    r => { r.events[3].observedAt = clock + 1; }, r => { r.events[3].success = false; },
    r => r.events.push(event(r, 'run', { id: 'other', state: 'failed' })),
    r => r.events.push(event(r, 'checklist', { passed: 1, total: 2, truncated: false })),
    r => r.events.push(event(r, 'checklist', { passed: 2, total: 2, truncated: true }))]) {
    const r = finish(record('报表')); modify(r); assert.equal(goal(r), 'unverified', String(modify));
  }
  const r = finish(record('报表'));
  r.events.push(event(r, 'checklist', { passed: 1, total: 2, truncated: false, required: false }));
  assert.equal(goal(r), 'complete'); r.required.checklist = true; assert.equal(goal(r), 'unverified');
});

test('同版正文冲突不取首份，保留独立事实，仅按原号读取，错坐标与缺页不采信', async () => {
  const r = finish(record('报告')), f = fixture([r]);
  const body = (id, text, patch = {}) => event(r, 'content', { id, text, declarationId: 'declared', file, complete: true, observedAt: clock, ...patch });
  let live = [event(r, 'opened', { declarationId: 'declared', file, observedAt: clock }), body('a', 'valueA'), body('b', 'valueB')];
  f.source.inspect = async b => { f.probes.push(b); return live; };
  const read = async () => one(await f.read({ need: 'content' }));
  const item = await read();
  assert.doesNotMatch(JSON.stringify(item), /valueA|valueB/);
  assert.equal(item.goal, 'complete'); assert.equal(item.artifact, 'readable'); assert.equal(item.run, 'ended');
  assert.match(JSON.stringify(item), /正文不一致/);
  live = [body('a', 'valueA'), body('b', 'valueA')];
  assert.equal((await read()).facts.filter(x => x.kind === 'content').length, 1);
  assert.doesNotMatch(JSON.stringify(await f.read()), /valueA/);
  for (const patch of [{ observedAt: yesterday }, { complete: false }, { declarationId: 'wrong' }, { file: { ...file, version: 'v2' } }, { file: { ...file, index: 1 } }]) {
    live = [body('x', 'never', patch)]; assert.doesNotMatch(JSON.stringify(await read()), /never/);
  }
  assert.ok(f.probes.every(x => x.requestId === r.binding.requestId));
});

test('原请求丢回执只核原号，受理不证实运行，错号、错误主机、尝试与矛盾终态均降级', async () => {
  const r = record('处理'), f = fixture([r]);
  let proof = event(r, 'run', { state: 'accepted' });
  f.source.inspect = async b => { f.probes.push(b); return [proof]; };
  assert.equal(one(await f.read()).run, 'accepted');
  for (const key of ['accountId', 'nodeId', 'botId', 'hostId', 'grantEpoch', 'requestId', 'attemptId', 'runId', 'requirement', 'sessionId']) {
    proof = event(r, 'run', { state: 'ended', binding: { ...r.binding, [key]: 'wrong' } });
    assert.equal(one(await f.read()).run, 'unknown', key);
  }
  r.events.push(event(r, 'run', { state: 'ended' }));
  proof = event(r, 'run', { state: 'failed', id: 'failure' });
  assert.equal(one(await f.read()).run, 'unknown'); assert.equal(f.probes.length, 12);
  for (const b of f.probes) assert.deepEqual(b, r.binding);
});

function local(t, initialized = true) {
  const f = fixture(), s = f.owner.context;
  const { accountId, botId, nodeId, threadId } = s;
  const path = join(fixtureDir(t, 'work-reader-'), 'ledger.db');
  const ledger = new BotLedger(path);
  defer(t, () => ledger.close());
  ledger.threads.ensureMainThread(botId, accountId, clock - 100000);
  if (initialized) assert.equal(ledger.spaces.threadScope(botId, accountId, threadId), null);
  const other = ledger.threads.createThread(botId, accountId, '别题', 10, clock - 90000).threadId;
  ledger.setDshDispatchEnabled(botId, accountId, true);
  const session = { ...s, context: s, loginSessionId: f.owner.loginSessionId, loginAbsoluteExpiresAt: clock + 60000, scope: { threadId } };
  const policy = { nodeId, nodeEpoch: 1, policyRevision: 1, grants: [{ botId, accountId, grantEpoch: 1 }],
    subjectEpochs: [{ botId, accountId, authEpoch: s.authEpoch }] };
  const accountPolicy = { dshHosts: structuredClone(f.grants.hosts) };
  const dsh = { usable: () => true, canSee: () => true };
  const service = new CoordService(ledger, { coordEnabled: () => true, managedSkillSpace: () => null,
    checkRuntimeAccess: () => ({ allowed: true, policy }), checkAccountBotAccess: () => ({ allowed: true, policy, accountPolicy }) },
    dsh, () => clock, () => assert.fail('读取话题正文'), () => assert.fail('通知'));
  f.sources.splice(0, 1, service.workSource(session));
  const insert = (title, thread = threadId, hostId = 'mac', message = randomUUID(), route = 'ordinary') => {
    const source = { nodeId, botId, accountId, spaceId: '', threadId: thread, route, sourceMessageId: message, requestId: randomUUID(),
      auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, grantEpoch: 1, switchRevision: 1, hostId, sessionId: 'session' } };
    return ledger.coord.start(source, { revision: 0, kind: 'progress', delivery: 'accepted', at: clock - 1000, summary: '受理' },
      { title, maxPerBot: 100 });
  };
  const monitor = new DatabaseSync(path, { readOnly: true });
  defer(t, () => monitor.close());
  const version = () => monitor.prepare('PRAGMA data_version').get().data_version;
  return { ...f, ledger, dsh, accountPolicy, insert, other, version, session, scope: [botId, accountId, threadId] };
}

test('个人队列从原轮实际入队，查证只报告排队，撤去独立授权后不可见', async t => {
  const f = local(t), { session, ledger, dsh } = f;
  const { botId, accountId, nodeId, context } = session, { threadId } = session.scope;
  context.personal = true;
  context.negotiatedCaps.push(BOT_CAP_PERSONAL);
  Object.assign(session.scope, { permissions: { dshDispatch: true }, botGrantEpoch: 1 });
  const host = f.accountPolicy.dshHosts[0];
  Object.assign(host, { hostId: `h_${'1'.repeat(32)}`, tailnetEndpoint: 'local', tlsSpkiSha256B64: 'fixture' });
  const epoch = taskHash([accountId, botId, nodeId, host.hostId, 1, host.grantEpoch, host.tailnetEndpoint, host.tlsSpkiSha256B64]);
  let observations = 0;
  dsh.personalEpoch = () => epoch;
  dsh.turnGrant = () => ({ revision: 1, hosts: [host] });
  dsh.personal = async (_, id, request) => {
    assert.equal(id, host.hostId);
    assert.equal(request.action, 'observe');
    observations++;
    return { observation: { state: 'running', cursor: 'cursor', nativePending: false } };
  };
  ledger.personal.attach(dsh);
  const turnId = 'export_turn';
  ledger.beginTurnIntent({ botId, accountId, threadId, turnId, requestId: 'req_export', argsDigest: taskHash('导出'), now: clock });
  ledger.markTurnDispatched(turnId, clock);
  const id = taskHash(['personal', accountId, botId, turnId]);
  await ledger.personal.request(session, { hostId: host.hostId, sessionId: 'queue', action: 'enqueue', id, text: '导出' }, signal, turnId);
  const before = [observations, f.version()];
  const page = () => f.sources[0].page({ access: f.owner, across: false, need: 'status', now: clock, allows: () => true });
  const [row] = page().rows;
  assert.equal(row.binding.dispatchId, id);
  assert.equal(row.binding.runId, undefined);
  assert.equal(f.sources[0].needsInspection(row, 'status'), false);
  const { item } = evaluateWork(row, [], clock, false);
  assert.equal(item.run, 'unknown');
  assert.match(item.facts[0].text, /已排队/);
  context.personal = false;
  assert.deepEqual(page().rows, []);
  assert.deepEqual([observations, f.version()], before);
});

test('普通协调按项核实全部成员，单个裸终态引用不能结算计划，成员撤权整体隐藏', async t => {
  const f = local(t);
  const first = f.insert('核对两份报告', f.owner.threadId, 'mac', 'shared');
  const second = f.insert('核对两份报告', f.owner.threadId, 'win', 'shared');
  const db = f.ledger.coord;
  db.append(first, { at: clock - 400, revision: 1, kind: 'final', execution: 'succeeded', runId: 'run1', evidenceRef: 'unbound', summary: '完成' });
  db.append(second, { at: clock - 200, revision: 1, kind: 'progress', execution: 'running', runId: 'run2', summary: '处理',
    observation: { sourceId: 'src', revision: 1, kind: 'running', verifiedAt: clock } });
  const before = f.version();
  const result = await f.read({ need: 'recap' }, { collection: true });
  assert.equal(result.items?.length, 2);
  assert.equal(result.items[0].goal, 'unverified');
  assert.equal(result.items[1].run, 'running');
  assert.equal(result.count, undefined);
  assert.equal(f.version(), before);
  f.accountPolicy.dshHosts.pop();
  assert.equal((await f.read(status)).outcome, 'unavailable');
});

test('原号补读只接受同一运行，错号不复用，原始状态不落账', async t => {
  const f = local(t);
  const requestId = `bot_${'d'.repeat(32)}`;
  const id = f.insert('导出');
  const db = f.ledger.coord, previous = db.row(id);
  db.purge(...f.scope);
  const { nodeId, botId, accountId, threadId, auth } = previous;
  const item = db.start({ nodeId, botId, accountId, threadId, auth, spaceId: '', sourceMessageId: 'original', route: 'ordinary', requestId },
    { revision: 0, at: clock - 20, kind: 'failure', delivery: 'unknown', summary: '待核实' });
  const calls = [];
  let wrong = false;
  f.dsh.observeWork = async (_, target) => {
    calls.push(target.requestId);
    return { requestId: wrong ? 'wrong' : requestId, runId: 'a'.repeat(64), sourceId: 'b'.repeat(64), revision: 4, at: clock, kind: 'running' };
  };
  const version = f.version();
  assert.equal(one(await f.read()).run, 'running');
  wrong = true;
  assert.equal(one(await f.read()).run, 'unknown');
  assert.deepEqual(calls, [requestId, requestId]);
  assert.equal(db.row(item).delivery, 'unknown');
  assert.equal(f.version(), version);
});

test('冷账本缺空间服务时拒绝，不在查证时建表', async t => {
  const f = local(t, false);
  const before = f.version();
  await assert.rejects(f.read(), { code: 'permission/denied' });
  assert.equal(f.ledger.spaceScopeReady, false); assert.equal(f.version(), before);
});

test('本题目标仅限本轮，错指或换版重新选择，同题受限材料仅供原设备', async () => {
  const a = record('甲'), b = record('乙'), f = fixture([a, b]);
  const turn = f.turn();
  const list = await turn.read(status, signal);
  const targetRef = list.items[1].ref;
  assert.equal(one(await turn.read({ ...status, targetRef }, signal)).label, 'Mac · 乙');
  assert.equal((await turn.read({ ...status, targetRef, hint: '甲' }, signal)).outcome, 'choose');
  b.binding.requirement++;
  assert.equal((await turn.read({ ...status, targetRef }, signal)).outcome, 'choose');
  turn.end(); assert.equal((await f.read({ ...status, targetRef })).outcome, 'choose');
  b.audience = 'device';
  assert.deepEqual(await f.read({ ...status, hint: '乙' }), { outcome: 'shown_in_app' });
  assert.equal(one(f.frames[0]).label, 'Mac · 乙');
});

test('实际协调账本第 51 项、H1 原主机锁、证据防改、失权和删除，无旁路写入', async t => {
  const f = local(t);
  const id = f.insert('月结核对');
  f.ledger.coord.append(id, { at: clock - 500, revision: 1, runId: 'run', kind: 'closed', summary: '本轮结束', ended: true,
    observation: { kind: 'turn_end', sourceId: 'obs', revision: 1, verifiedAt: clock } });
  for (let i = 0; i < 50; i++) {
    const later = f.insert(`电脑任务${i}`);
    f.ledger.coord.append(later, { at: clock - 100, revision: 1, kind: 'progress', summary: '等待' });
  }
  const before = f.version();
  const turn = f.reader.begin('test-request', current);
  const query = { ...status, hint: '月结' };
  assert.throws(() => turn.readWork('wrong', 'mac', query, signal));
  assert.equal((await turn.readWork('test-request', 'win', query, signal)).outcome, 'unavailable');
  const item = one(await turn.readWork('test-request', 'mac', query, signal));
  assert.equal(item.run, 'ended'); assert.equal(item.goal, 'unverified'); assert.equal(item.artifact, 'unverified');
  assert.ok(turn.verifies(item)); assert.ok(!turn.verifies({ ...item, goal: 'complete' }));
  assert.equal(f.version(), before);
  f.accountPolicy.dshHosts[0].grantEpoch++;
  assert.ok(!turn.verifies(item));
  const hidden = await f.read(query);
  assert.deepEqual(hidden, await f.read({ ...status, hint: '不存在' }));
  f.ledger.coord.purge(...f.scope);
  assert.deepEqual(await f.read(query), hidden);
});

test('实际协调投影只发到本设备，跨题不进返回值，撤协商再恢复及清空均不可复活旧序', async t => {
  const f = local(t);
  f.insert('跨题特征词', f.other, 'win');
  const before = f.version();
  assert.equal((await f.read()).outcome, 'unavailable');
  const query = { ...status, scope: 'visible' };
  assert.deepEqual(await f.read(query), { outcome: 'shown_in_app' });
  const first = f.frames[0];
  assert.match(one(first).label, /跨题特征词/);
  const ctx = { timeZone, viewRef: first.viewRef, ordinal: 1 };
  assert.equal((await f.read(status, {}, ctx)).outcome, 'choose');
  const saved = f.owner.offered;
  f.owner.offered = saved.filter(cap => cap !== BOT_CAP_COORD_TOPICS);
  await assert.rejects(f.read(query), { code: 'permission/denied' });
  f.owner.offered = saved;
  assert.equal((await f.display(query, {}, ctx)).outcome, 'choose');
  assert.equal(f.version(), before);
  f.ledger.coord.beginErase(f.scope[0], f.scope[1], f.other);
  assert.equal((await f.display(query)).outcome, 'unavailable');
});

test('整目标任一事项失权隐藏，未接入或受限来源不能报全量或零', async t => {
  const f = local(t);
  f.insert('公开'); f.insert('受限', f.owner.threadId, 'mac', 'common'); f.insert('受限', f.owner.threadId, 'missing', 'common');
  f.insert('受管', f.owner.threadId, 'mac', 'managed', 'managed');
  f.insert('个人', f.owner.threadId, 'win', 'personal', 'personal');
  const reader = new WorkReader(() => ({ ...f.grants, completeSources: ['coord'] }), f.sources, () => clock);
  const read = hint => reader.begin(randomUUID(), current, { collection: true }).read({ ...status, ...(hint && { hint }) }, signal);
  const result = await read();
  assert.match(one(result).label, /公开/); assert.equal(result.coverage, 'partial'); assert.ok(!('count' in result));
  for (const hint of ['受限', '受管', '个人', '不存在']) assert.deepEqual(await read(hint), { outcome: 'unavailable', coverage: 'unknown' });
});

test('重复页、循环游标、来源并集按原委托去重，条件、修订、失权或重放不能续页', async () => {
  const rows = Array.from({ length: 51 }, (_, i) => record(`工作${i}`));
  const f = fixture(rows);
  f.source.page = (_, cursor) => cursor ? { rows: rows.slice(18) } : { rows: rows.slice(0, 20), nextCursor: 'more' };
  const turn = f.turn({ collection: true });
  const first = await turn.read(status, signal);
  assert.equal(first.items.length, 20); assert.equal(first.coverage, 'partial'); assert.ok(!('count' in first));
  const more = { ...status, cursor: first.nextCursor };
  assert.equal((await turn.read({ ...more, hint: '工作' }, signal)).outcome, 'unavailable');
  const second = await turn.read(more, signal);
  assert.equal((await turn.read(more, signal)).outcome, 'unavailable');
  const last = await turn.read({ ...status, cursor: second.nextCursor }, signal);
  const labels = [...first.items, ...second.items, ...last.items].map(i => i.label);
  assert.equal(new Set(labels).size, 51); assert.equal(labels.length, 51);
  const again = await turn.read(status, signal);
  rows[50].sequence++;
  assert.equal((await turn.read({ ...status, cursor: again.nextCursor }, signal)).outcome, 'unavailable');
  f.source.page = () => ({ rows: rows.slice(0, 2), nextCursor: 'again' });
  const loop = await f.read(status, { collection: true });
  assert.equal(loop.items.length, 2); assert.equal(loop.coverage, 'partial'); assert.ok(!('count' in loop));
  f.source.page = () => ({ rows: [rows[0]] });
  f.sources.push({ ...f.source, id: 'mirror', page: () => ({ rows: [rows[0], rows[1]] }) });
  const union = new WorkReader(() => ({ ...f.grants, completeSources: ['journal', 'mirror'] }), f.sources, () => clock);
  const list = () => union.begin(randomUUID(), current, { collection: true }).read(status, signal);
  assert.equal((await list()).count, 2);
  rows[1].canonical = false; assert.ok(!('count' in await list()));
  rows[1].canonical = true; rows[1].freshness = 'offline'; assert.ok(!('count' in await list()));
  f.owner.grantRevision++;
  await assert.rejects(turn.read(more, signal));
});

test('本轮时区按本地日期半开区间，夏令时 23 和 25 小时，委托、事件、终态三种口径', async () => {
  for (const [day, from, until] of [['2026-03-08', '2026-03-08T05:00Z', '2026-03-09T04:00Z'],
    ['2026-11-01', '2026-11-01T04:00Z', '2026-11-02T05:00Z']]) {
    const rows = [Date.parse(from) - 1, Date.parse(from), Date.parse(until) - 1, Date.parse(until)].map((at, i) => {
      const r = record(`day${i}`); r.assignedAt = at; r.observedAt = at; r.activity = [at]; return finish(r);
    });
    rows[0].activity.push(Date.parse(from));
    const f = fixture(rows);
    for (const basis of ['assigned', 'activity', 'finished']) {
      const r = await f.read({ ...status, period: { basis, day } }, { collection: true }, { timeZone: 'America/New_York' });
      assert.deepEqual(r.items.map(i => i.label.at(-1)), basis === 'activity' ? ['0', '1', '2'] : ['1', '2']);
    }
  }
});

test('运行中换登录、连接、设备、许可、策略、话题、授权或注销，结果不投递', async () => {
  for (const mutate of [a => a.loginSessionId += 'x', a => a.connectionId += 'x', a => a.generation++, a => a.grantRevision++,
    a => a.context.deviceId = `d_${'4'.repeat(32)}`, a => a.context.policyRevision++, a => a.spaceId = 'another',
    a => a.threadId += 'x', a => a.context.authEpoch.registration++, a => a.allowed = false, a => a.scene = 'other',
    (_, f) => f.grants.hosts[0].grantEpoch++, (_, f) => f.reader.close()]) {
    const f = fixture([record('private')]);
    f.source.inspect = async () => { mutate(f.owner, f); return []; };
    await assert.rejects(f.display(status), undefined, String(mutate));
    assert.equal(f.frames.length, 0);
  }
});

test('显式纠正淘汰迟到请求，已删内容、越权来源和外 Bot 不读取、不回填', async () => {
  const a = record('报表'), b = record('包', 'win'), f = fixture([a, b]);
  let probes = 0;
  f.sources.push({ ...f.source, botId: 'another', id: 'other', page() { probes++; } });
  const wait = Promise.withResolvers();
  f.source.inspect = async () => wait.promise;
  const old = f.display(status, { hostId: 'mac' });
  const rejected = assert.rejects(old, { code: 'turn/cancelled' });
  delete f.source.inspect;
  const corrected = await f.display(status, { original: b.binding });
  wait.resolve([]); await rejected;
  assert.match(one(corrected).label, /Windows/); assert.equal(f.frames.length, 1); assert.equal(probes, 0);
  f.source.inspect = async () => { f.rows.pop(); return []; };
  assert.equal((await f.read(status, { hostId: 'win' })).outcome, 'unavailable');
  assert.equal((await f.read(status, { hostId: 'denied' })).outcome, 'unavailable');
  await assert.rejects(f.read({ ...status, botId: 'another' }), { code: 'protocol/args-invalid' });
});

test('设备页仅供原连接按原条件续查，模型和其他设备不得复用，清理、重放或换版即失效', async () => {
  const f = fixture(Array.from({ length: 21 }, (_, i) => record(`表${i}`)));
  const list = { collection: true };
  const first = await f.display(status, list);
  const more = { ...status, cursor: first.nextCursor };
  assert.equal((await f.read(more, list)).outcome, 'unavailable');
  assert.equal((await f.read({ ...status, targetRef: first.items[0].ref })).outcome, 'choose');
  assert.equal((await fixture(f.rows).display(more, list)).outcome, 'unavailable');
  assert.equal((await f.display(more, list, { timeZone: 'UTC' })).outcome, 'unavailable');
  assert.equal((await f.display({ ...more, hint: '表' }, list)).outcome, 'unavailable');
  assert.match(one(await f.display(more, list)).label, /表20$/);
  assert.equal((await f.display(more, list)).outcome, 'unavailable');
  const next = await f.display(status, list);
  f.reader.clear(next.viewRef);
  assert.equal((await f.display({ ...status, cursor: next.nextCursor }, list)).outcome, 'unavailable');
  const expired = await f.display(status, list);
  f.rows[20].binding.requirement++;
  assert.equal((await f.display({ ...status, cursor: expired.nextCursor }, list)).outcome, 'unavailable');
  assert.throws(() => f.reader.begin(expired.requestId, current));
});

test('部分帧清理后迟到结果不得恢复，接收失败不返回已展示', async () => {
  const f = fixture([record('甲'), record('乙')]);
  const wait = Promise.withResolvers();
  f.source.inspect = async b => b.originalId === '甲' ? [] : wait.promise;
  const result = f.display(status, { collection: true });
  await new Promise(resolve => setImmediate(resolve));
  f.reader.clear(f.frames[0].viewRef); wait.resolve([]);
  await assert.rejects(result, { code: 'turn/cancelled' }); assert.equal(f.frames.length, 1);
  const rejected = new WorkReader(() => f.grants, f.sources, () => clock, () => false);
  assert.equal((await rejected.begin('q', current).display(status, signal)).outcome, 'unavailable');
});

test('同题仅设备可见，模型首查分流后仅设备能按原条件续页', async () => {
  const f = fixture(Array.from({ length: 21 }, (_, i) => ({ ...record(`表${i}`), audience: 'device' })));
  const query = { need: 'status', scope: 'current' }, selection = { collection: true };
  assert.deepEqual(await f.read(query, selection), { outcome: 'shown_in_app' });
  const [page] = f.frames;
  assert.equal(page.items.length, 20); assert.ok(page.nextCursor);
  const more = { cursor: page.nextCursor, scope: 'current', need: 'status' };
  assert.equal((await f.read(more, selection)).outcome, 'unavailable');
  assert.equal((await f.display({ ...more, period }, selection)).outcome, 'unavailable');
  assert.match(one(await f.display(more, selection)).label, /表20$/);
  assert.equal((await f.display(more, selection)).outcome, 'unavailable');
});

test('完成日不以筛选后的已核实项冒充总数，失效位置不复活或递补', async () => {
  const first = finish(record('报表')), second = finish(record('导出'));
  const f = fixture([first, second]);
  const view = await f.display(status);
  const selected = { timeZone, viewRef: view.viewRef, ordinal: 1 };
  second.freshness = 'offline';
  const result = await f.read({ ...status, period: { basis: 'finished', day: 'yesterday' } }, { collection: true });
  assert.equal(result.coverage, 'partial'); assert.ok(!('count' in result)); assert.equal(one(result).goal, 'complete');
  f.rows.shift();
  assert.equal((await f.read(status, {}, selected)).outcome, 'choose');
  f.rows.push(first);
  assert.equal((await f.read(status, {}, selected)).outcome, 'choose');
  assert.match(one(await f.read(status, {}, { ...selected, ordinal: 2 })).label, /导出/);
});

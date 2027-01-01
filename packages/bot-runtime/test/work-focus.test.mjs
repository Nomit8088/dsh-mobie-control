import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { CoordService } from '../lib/coord-service.js';
import { BotLedger } from '../lib/ledger.js';
import { WorkConnection, WORK_RECHECK } from '../lib/work-query.js';
import { access } from './cet080-fixture.mjs';
import { defer, fixtureDir } from './fixture-cleanup.mjs';

const now = Date.parse('2026-12-29T09:30:00+08:00');
const timeZone = 'Asia/Shanghai', signal = new AbortController().signal;
const status = { need: 'status' };
const at = (view, ordinal = 1) => ({ timeZone, viewRef: view.viewRef, ordinal });

function scenario(t) {
  const owner = access(), ctx = owner.context;
  const { accountId, botId, threadId, nodeId } = ctx;
  ctx.leaseExpiresAt = ctx.policyExpiresAt = now + 60000;
  const ledger = new BotLedger(join(fixtureDir(t, 'work-focus-'), 'ledger.db'));
  defer(t, () => ledger.close());
  ledger.threads.ensureMainThread(botId, accountId, now - 1000000);
  ledger.spaces.threadScope(botId, accountId, threadId);
  const other = ledger.threads.createThread(botId, accountId, '另一题', 10, now - 900000).threadId;
  ledger.setDshDispatchEnabled(botId, accountId, true);
  const session = { ...ctx, context: ctx, loginSessionId: owner.loginSessionId, loginAbsoluteExpiresAt: now + 60000, scope: { threadId } };
  const policy = { nodeId, nodeEpoch: 1, policyRevision: 1, grants: [{ botId, accountId, grantEpoch: 1 }],
    subjectEpochs: [{ botId, accountId, authEpoch: ctx.authEpoch }] };
  const hosts = ['Mac', 'Windows'].map(hostId => ({ hostId, label: hostId, grantEpoch: 1, actions: ['status','recap','blocker','artifact'] }));
  const accountPolicy = { dshHosts: structuredClone(hosts) };
  const originals = new Map();
  const service = new CoordService(ledger, { coordEnabled: () => true, managedSkillSpace: () => null,
    checkRuntimeAccess: () => ({ allowed: true, policy }), checkAccountBotAccess: () => ({ allowed: true, policy, accountPolicy }) },
  { usable: () => true, canSee: () => true }, () => now, () => assert.fail('读取聊天'), () => assert.fail('通知'), (scope, id) => {
    assert.equal(scope.threadId, threadId);
    return originals.get(id);
  });
  const grants = { access: owner, hosts, completeSources: ['coord'] };
  const frames = [];
  const connection = new WorkConnection(threadId, () => grants, [service.workSource(session)], () => now, frame => !!frames.push(frame));
  defer(t, () => connection.close());
  function add(title, { topic = threadId, hostId = 'Mac', message = randomUUID(), text, assigned = now - 30000,
    observed = now - 100, state = 'running', summary = '核对中' } = {}) {
    if (text) originals.set(message, { sourceKind: 'user', text, revision: 1 });
    const id = ledger.coord.start({ nodeId, accountId, botId, threadId: topic, spaceId: '', route: 'ordinary',
      sourceMessageId: `user:${message}`, requestId: `bot_${randomUUID().replaceAll('-', '')}`, auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
        grantEpoch: 1, switchRevision: 1, hostId, sessionId: 'session' } },
    { revision: 0, kind: 'progress', delivery: 'accepted', at: assigned, summary: '已受理' }, { title, maxPerBot: 100 });
    ledger.coord.append(id, { at: observed, revision: 1, runId: randomUUID(), execution: state, summary,
      kind: state === 'failed' ? 'failure' : 'progress', observation: { kind: state, sourceId: randomUUID(), revision: 1, verifiedAt: observed } });
    return id;
  }
  const trial = (text, context = { timeZone }) => connection.trial(randomUUID(), text, 'mock', context).workTurn;
  async function lookup(query, context = { timeZone }) {
    let first;
    await connection.lookup({ schemaVersion: 1, requestId: randomUUID(), threadId, ...context, query }, signal, reply => !!(first = reply));
    return first;
  }
  return { add, other, ledger, frames, trial, lookup, connection, accountPolicy, grants,
    purge: () => ledger.coord.purge(botId, accountId, threadId) };
}

test('跨题列表在普通回合按原序只向原设备展示，显式本题范围或撤权不得借用', async t => {
  const f = scenario(t);
  f.add('清点货架', { topic: f.other, observed: now - 10 });
  f.add('清点样机', { topic: f.other, hostId: 'Windows', summary: '正在扫描条码' });
  const list = await f.lookup({ need: 'recap', scope: 'visible' });
  assert.match(list.items[1].label, /清点样机/);
  const follow = f.trial('第二项进展怎样？', at(list, 2));
  assert.deepEqual(await follow.read(status, signal), { outcome: 'shown_in_app' });
  assert.equal(follow.answer(), '');
  assert.equal(f.frames.at(-1).items[0].entryRef, list.items[1].entryRef);
  assert.match(JSON.stringify(f.frames.at(-1)), /扫描条码/);
  const byName = f.trial('货架的进展呢？', { timeZone, viewRef: list.viewRef });
  assert.deepEqual(await byName.read({ ...status, hint: '货架' }, signal), { outcome: 'shown_in_app' });
  assert.equal(f.frames.at(-1).items[0].entryRef, list.items[0].entryRef);
  const ambiguous = f.trial('清点的呢？', { timeZone, viewRef: list.viewRef });
  await ambiguous.read({ ...status, hint: '清点' }, signal);
  assert.equal(f.frames.at(-1).outcome, 'choose');
  assert.equal((await f.lookup({ ...status, scope: 'current' }, at(list, 2))).outcome, 'choose');
  f.accountPolicy.dshHosts.pop();
  f.connection.check(true);
  assert.equal((await f.lookup(status, at(list, 2))).outcome, 'choose');
});

for (const scope of [undefined, 'visible']) test(`同一授权委托的关联主机与早先执行，排除同名不同目标 ${scope ?? 'default'}`, async t => {
  const f = scenario(t), message = randomUUID();
  f.add('复核季度利润', { message });
  f.add('复核季度利润', { message, hostId: 'Windows', assigned: now - 20000 });
  f.add('复核季度利润', { message, hostId: 'Windows', assigned: now - 10000, state: 'failed' });
  f.add('复核季度利润', { hostId: 'Windows' });
  f.add('复核季度利润', { message, hostId: 'Windows', topic: f.other });
  const list = await f.lookup({ need: 'recap' });
  const first = list.items.findIndex(item => item.label.includes('Mac')) + 1;
  const follow = f.trial('另一台上的进展呢？', at(list, first));
  const query = scope ? { ...status, scope } : status;
  assert.deepEqual(await follow.read(query, signal), { outcome: 'shown_in_app' });
  const choices = f.frames.at(-1);
  assert.equal(choices.outcome, 'choose');
  assert.equal(choices.items.length, 2);
  const earlier = f.trial('同台早先那次呢？', at(choices, 2));
  assert.deepEqual(await earlier.read(query, signal), { outcome: 'shown_in_app' });
  assert.equal(f.frames.at(-1).items[0].run, 'running');
  f.accountPolicy.dshHosts.pop();
  assert.equal((await f.lookup(status, at(list, first))).outcome, 'choose');
});

test('同题按原委托检索别称、产物类型及长词错字，短名和异版不作模糊替换', async t => {
  const f = scenario(t);
  f.add('电脑任务', { text: '请打安卓安装包，这一版叫青松包', state: 'failed' });
  f.add('销售报表');
  for (const [hint, expected] of [['青松包', 'failed'], ['Android APK', 'failed'], ['销受报表', 'running']]) {
    const result = await f.lookup({ ...status, hint });
    assert.equal(result.items?.[0].run, expected, hint);
  }
  for (const hint of ['青杉包', '销售报表v2']) assert.equal((await f.lookup({ ...status, hint })).outcome, 'needs_context');
});

test('点名改口解除上次选择，下一轮省略对象时按刚核实的同一原件重查', async t => {
  const f = scenario(t);
  f.add('首页'); f.add('结算', { state: 'failed' });
  const before = await f.lookup({ ...status, hint: '首页' });
  const stale = f.trial('不是首页，我问的是结算。', at(before));
  assert.equal((await stale.read({ ...status, hint: '首页' }, signal)).outcome, 'choose');
  const correction = f.trial('不对，我问的是结算。', at(before));
  await correction.read({ ...status, hint: '结算' }, signal);
  assert.match(correction.answer(), /结算.*失败/);
  correction.end();
  f.add('新通知');
  const next = f.trial('那现在呢？');
  assert.equal((await next.read(status, signal)).items[0].run, 'failed');
  f.purge();
  assert.doesNotMatch(next.answer(), /结算|首页/);
});

test('离线只列带本地时间的上次记录，保留零模型快查', async t => {
  const f = scenario(t);
  const id = f.add('交货单', { assigned: now - 50000000, observed: now - 44400000 });
  f.ledger.coord.contact(id, 2, 'offline');
  const turn = f.trial('任务状态如何？');
  assert.equal(await turn.quick(signal), true);
  assert.match(turn.answer(), /离线.*2026-12-28 21:10.*执行/);
  assert.match(turn.answer(), /当前.*未核实/);
});

test('跨题最后一项看登记时间，晚到的旧事件不抢焦点，列表缺失时不得猜测', async t => {
  const f = scenario(t), query = { ...status, scope: 'visible', hint: '旧目标' };
  f.add('旧目标', { assigned: now - 30000, observed: now - 1 });
  f.add('最近目标', { topic: f.other, hostId: 'Windows', assigned: now - 10000, observed: now - 100 });
  const last = () => f.trial('最后委托的那件如何了？').read(query, signal);
  assert.deepEqual(await last(), { outcome: 'shown_in_app' });
  assert.match(f.frames.at(-1).items[0].label, /最近目标/);
  assert.equal(f.frames.at(-1).coverage, 'partial');
  f.accountPolicy.dshHosts.pop();
  await last();
  assert.equal(f.frames.at(-1).outcome, 'unavailable');
});

test('换周区间、明确日期和已声明的外部来源约束不能由工具省略或覆盖', async t => {
  const f = scenario(t);
  f.add('热力图', { assigned: Date.parse('2026-12-27T23:59:59+08:00') });
  const ask = (text, period) => f.trial(text).read({ ...status, hint: '热力图', ...(period && { period }) }, signal);
  const week = { basis: 'assigned', fromDay: '2026-12-21', untilDay: '2026-12-28' };
  assert.equal((await ask('上周让你做的热力图呢？')).outcome, 'found');
  assert.equal((await ask('上周让你做的热力图呢？', week)).outcome, 'found');
  assert.equal((await ask('上周让你做的热力图呢？', { ...week, untilDay: '2026-12-29' })).outcome, 'choose');
  assert.equal((await ask('昨天的热力图呢？', { basis: 'activity', day: 'today' })).outcome, 'choose');
  for (const text of ['我配对的电脑上的热力图呢？','那个受管任务的详情呢？','清空前的热力图呢？','独立助手能看到热力图吗？']) {
    assert.equal((await ask(text)).outcome, 'unavailable');
  }
});

test('文件原序跳过纯工作项，内容摘录不会被恢复，同一委托历史要求先于晚到事件', async t => {
  const { grants } = scenario(t), { context, threadId } = grants.access;
  grants.hosts[0].actions.push('content');
  const { nodeId, botId, accountId } = context;
  const frames = [];
  const record = (title, requirement, hasFile = true) => {
    const binding = { nodeId, botId, accountId, threadId, hostId: 'Mac', grantEpoch: 1, spaceId: null, authority: 'jobs',
      originalId: title, requestId: randomUUID(), sessionId: 's', runId: randomUUID(), attemptId: randomUUID(), requirement };
    const stamp = { binding, observedAt: now, at: now - 1 };
    return { title, binding, observedAt: now, assignedAt: now - (requirement === 1 ? 86400000 : 1000), activity: [now - 1],
      sequence: requirement === 1 ? 5 : 1, canonical: true, freshness: 'current', pending: false,
      events: [{ ...stamp, kind: 'run', id: 'run', state: requirement === 1 ? 'failed' : 'running' },
        ...(hasFile ? [{ ...stamp, kind: 'declared', id: 'file', file: { seq: 1, index: 0, version: 'v1' } }] : [])] };
  };
  const rows = [record('任务', 2, false), record('日报', 2), record('周报', 2), record('周报', 1)];
  const source = { id: 'coord', nodeId, botId, accountId, projection: 'current', page: () => ({ rows }),
    async inspect(binding, need) {
      return need === 'content' ? [{ binding, kind: 'content', at: now, observedAt: now, id: 'content', declarationId: 'file',
        file: { seq: 1, index: 0, version: 'v1' }, complete: true, text: '仅限这次的摘录' }] : [];
    } };
  const work = new WorkConnection(threadId, () => grants, [source], () => now, frame => !!frames.push(frame));
  defer(t, () => work.close());
  const trial = (text, ctx = { timeZone }) => work.trial(randomUUID(), text, 'mock', ctx).workTurn;
  await trial('列出工作').read({ need: 'recap' }, signal);
  const body = trial('第二份讲了什么？', at(frames.at(-1), 3));
  await body.read({ need: 'content' }, signal);
  assert.match(body.answer(), /周报.*仅限这次的摘录/);
  work.remember('file', body.answer(), body);
  assert.equal(work.restore('file'), WORK_RECHECK);
  const read = (text, period) => trial(text).read({ ...status, hint: '周报', ...(period && { period }) }, signal);
  assert.equal((await read('最初的周报第一版呢？')).items[0].run, 'failed');
  assert.equal((await read('周报昨天那版呢？', { basis: 'assigned', day: 'yesterday' })).items[0].run, 'failed');
  assert.equal((await read('最新一版周报呢？')).items[0].run, 'running');
});

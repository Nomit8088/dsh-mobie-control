import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { WorkConnection, WORK_RECHECK } from '../lib/work-query.js';
import { access } from './cet080-fixture.mjs';

const now = Date.parse('2026-11-09T08:30:00+08:00');
const timeZone = 'Asia/Shanghai', signal = new AbortController().signal;
const status = { need: 'status' };

function fixture(t) {
  const owner = access(), { nodeId, accountId, botId, threadId } = owner.context;
  owner.context.leaseExpiresAt = owner.context.policyExpiresAt = now + 60000;
  const hosts = ['Mac', 'Windows'].map(label => ({ label, hostId: randomUUID(), grantEpoch: 1,
    actions: ['status', 'recap', 'changes', 'content', 'artifact'] }));
  const grants = { access: owner, hosts, completeSources: ['jobs'] };
  const probes = [], rows = [], frames = [];
  const source = { id: 'jobs', projection: 'coord', nodeId, accountId, botId, page: () => ({ rows }),
    async inspect(binding, need) { probes.push([binding.requestId, need]); return []; } };
  const work = new WorkConnection(threadId, () => grants, [source], () => now, frame => !!frames.push(frame));
  t.after(() => work.close());
  const trial = (text, view, ordinal) => work.trial(randomUUID(), text, 'mock',
    { timeZone, ...(view && { viewRef: view.viewRef, ordinal }) }).workTurn;
  const add = (title, host = 0, hoursAgo = 24) => {
    const binding = { nodeId, accountId, botId, threadId, spaceId: null, authority: 'jobs', originalId: randomUUID(),
      hostId: hosts[host].hostId, grantEpoch: 1, sessionId: 'session', requestId: randomUUID(), attemptId: randomUUID(), runId: randomUUID(), requirement: 2 };
    const assignedAt = now - hoursAgo * 3600000;
    const row = { title, binding, assignedAt, activity: [assignedAt], observedAt: now, sequence: 1,
      canonical: true, freshness: 'current', pending: false, events: [] };
    rows.push(row);
    return row;
  };
  const event = (row, kind, data) => ({ binding: { ...row.binding }, id: kind, kind, at: now, observedAt: now, ...data });
  return { add, event, frames, hosts, probes, rows, source, trial, work };
}

test('以原位置排除原机，只列同一委托的关联尝试，缺证时给定位提示', async t => {
  const f = fixture(t);
  const base = f.add('封样'), anchor = f.add('留样', 1);
  base.relation = anchor.relation = 'batch';
  await f.trial('列出工作').read({ need: 'recap' }, signal);
  const list = f.frames.at(-1);
  assert.equal(list.items[1].label, 'Windows · 留样');
  f.rows.reverse();
  f.add('复查').relation = 'batch';
  f.add('无关');
  f.probes.length = 0;
  const turn = f.trial('第二项在另外一台上的情况呢？', list, 2);
  assert.match(turn.answer(), /另一台.*执行时段/);
  assert.deepEqual(await turn.read(status, signal), { outcome: 'shown_in_app' });
  assert.equal(turn.answer(), '');
  assert.equal(f.frames.at(-1).outcome, 'choose');
  assert.deepEqual(f.frames.at(-1).items.map(i => i.label), ['Mac · 封样', 'Mac · 复查']);
  assert.deepEqual(f.probes, []);
});

test('撤销点名电脑后清退旧卡，不借另一机的同名记录或透露数量', async t => {
  const f = fixture(t);
  f.add('旧卡标题', 1); f.add('同类文件');
  await f.trial('列出工作').read({ need: 'recap' }, signal);
  f.hosts.pop(); f.work.check(true);
  assert.equal(f.frames.at(-1).phase, 'clear');
  f.probes.length = 0;
  const turn = f.trial('Win 上的任务进度如何？');
  assert.match(turn.answer(), /授权范围.*无法核实/);
  assert.equal((await turn.read(status, signal)).outcome, 'unavailable');
  assert.doesNotMatch(turn.answer(), /旧卡标题|同类文件|\d/);
  assert.deepEqual(f.probes, []);
  assert.doesNotMatch(f.trial('另一个账号上的任务呢？').answer(), /指定电脑/);
});

test('单项最近完成以核实的最终事件排序，任务汇总和原委托回顾仍保留完整范围', async t => {
  const f = fixture(t);
  for (const [title, minutes] of [['复核', 2], ['审阅', 40], ['仍待确认', 1]]) {
    const row = f.add(title, 0, 48), at = now - minutes * 60000;
    row.required = { checks: ['check'], deliveries: [] };
    row.events.push(f.event(row, 'run', { at, state: 'ended' }), f.event(row, 'result', { at, success: true }),
      f.event(row, 'check', { at, passed: true }), f.event(row, 'final', { ...row.required, at, resultId: 'result' }));
    if (minutes === 1) row.pending = true;
  }
  const query = { need: 'recap', scope: 'visible', period: { basis: 'finished', day: 'today' } };
  const ask = async (text, q = query) => {
    assert.deepEqual(await f.trial(text).read(q, signal), { outcome: 'shown_in_app' });
    return f.frames.at(-1).items.map(i => i.label);
  };
  assert.deepEqual(await ask('最近完成的是哪一项？'), ['Mac · 复核']);
  assert.match(f.frames.at(-1).items[0].facts[0].text, /08:28/);
  assert.equal((await ask('最近完成的工作有哪些？')).length, 2);
  assert.deepEqual(await ask('还记得上周交代的审阅吗？', { need: 'recap', scope: 'visible', hint: '审阅' }), ['Mac · 审阅']);
});

test('按当地晚间重跑批次查进度，仅有白天重做或旧标题时不冒用', async t => {
  const f = fixture(t);
  const day = f.add('库存重做', 0, 22), night = f.add('库存重做', 0, 11);
  day.activity.push(night.assignedAt);
  f.add('库存初版', 0, 10);
  night.events.push(f.event(night, 'run', { state: 'failed' }));
  const query = { ...status, hint: '库存', period: { basis: 'activity', day: 'yesterday' } };
  const run = () => f.trial('昨晚重新跑的库存怎么样？').read(query, signal);
  assert.equal((await run()).items[0].run, 'failed');
  f.rows.splice(1, 1);
  assert.equal((await run()).outcome, 'unavailable');
  assert.deepEqual(f.probes, [[night.binding.requestId, 'status']]);
});

test('白天登记的重做可按原运行首次事件查到，错尝试、仅受理和白天开始的晚间更新不算', async t => {
  const f = fixture(t), at = now - 11 * 3600000;
  const add = state => {
    const row = f.add('核价重做', 0, 22);
    row.attemptAt = row.assignedAt;
    row.activity.push(at);
    row.events.push(f.event(row, 'run', { state, at }));
    return row;
  };
  const target = add('failed');
  add('failed').events[0].binding.attemptId = randomUUID();
  add('accepted');
  const early = add('failed');
  early.events.push(f.event(early, 'run', { id: 'start', state: 'running', at: early.assignedAt + 1000 }));
  const ask = basis => f.trial('昨晚重做的核价进度如何？').read({ ...status, hint: '核价', period: { basis, day: 'yesterday' } }, signal);
  assert.equal((await ask('activity')).items[0].run, 'failed');
  assert.equal((await ask('assigned')).outcome, 'unavailable');
  assert.deepEqual(f.probes, [[target.binding.requestId, 'status']]);
});

test('原投递离线保留未知，错尝试、旧话题提示及无关记录不能作回执', async t => {
  const f = fixture(t), retry = f.add('库存重做');
  retry.freshness = 'offline'; delete retry.binding.runId;
  const receipt = f.event(retry, 'receipt', { state: 'unknown' });
  retry.events.push(receipt);
  f.add('结算');
  const ask = async hint => {
    const turn = f.trial('重跑那次送达了吗？');
    await turn.read({ ...status, hint }, signal);
    return turn.answer();
  };
  assert.match(await ask('重跑'), /库存重做.*原请求.*未核实.*未重新提交/);
  assert.doesNotMatch(await ask('结算'), /结算|库存/);
  receipt.binding.attemptId = randomUUID();
  assert.match(await ask('重跑'), /记录不一致/);
  assert.deepEqual(f.probes, []);
  const original = f.trial('只查结算进度，不要重跑。');
  assert.match((await original.read({ ...status, hint: '结算' }, signal)).items[0].label, /结算/);
});

test('变更查询不把聊天和清单当成实际改动，同题按引用补读完整报告且不恢复正文', async t => {
  const f = fixture(t), row = f.add('盘点变更报告');
  const file = { seq: 2, index: 0, version: 'rev2' };
  row.events.push(f.event(row, 'declared', { file }), f.event(row, 'checklist', { passed: 1, total: 1, truncated: true }));
  f.source.inspect = async (binding, need) => {
    assert.deepEqual(binding, row.binding);
    return need === 'content' ? [f.event(row, 'content', { declarationId: 'declared', file, complete: true, text: '新增核算列' })] : [];
  };
  const turn = f.trial('盘点改了哪些地方？');
  const result = await turn.read({ need: 'changes', hint: '盘点' }, signal);
  assert.match(turn.answer(), /聊天回复不能证明实际改动/);
  assert.doesNotMatch(turn.answer(), /全部通过|新增核算列/);
  await turn.read({ need: 'content', targetRef: result.items[0].ref }, signal);
  assert.match(turn.answer(), /新增核算列/);
  f.work.remember('answer', turn.answer(), turn);
  assert.equal(f.work.restore('answer'), WORK_RECHECK);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { BotError, parseBotWorkViewFrame } from '@dsh-mobile/protocol';
import { WorkConnection, WORK_RECHECK } from '../lib/work-query.js';
import { access } from './cet080-fixture.mjs';

const signal = new AbortController().signal;
const tick = () => new Promise(resolve => setImmediate(resolve));
const timeZone = 'UTC';
const status = { need: 'status' };
const recap = { need: 'recap' };
const position = (view, ordinal) => ({ viewRef: view.viewRef, ordinal });

test('W5 普通原号由受理首次绑定运行时可续查，换运行或换请求必须重选', async () => {
  for (const change of ['runId','requestId']) {
    const f = fixture();
    f.source.id = 'coord'; f.source.projection = 'coord'; f.grants.completeSources = ['coord'];
    f.rows.pop();
    const row = f.rows[0];
    Object.assign(row.binding, { authority:'coord', requirement:undefined, sessionId:'session', runId:undefined });
    const conn = f.open();
    const first = await f.lookup('initial',{ ...status,scope:'visible' },{},conn);
    row.sequence++; row.binding.runId = 'first-run';
    const detail = await f.lookup('first-run',status,position(first,1),conn);
    assert.equal(detail.outcome,'found');
    row.sequence++; row.binding[change] = 'other';
    assert.equal((await f.lookup('switched',status,position(detail,1),conn)).outcome,'choose');
    assert.equal((await f.lookup('switched-again',status,position(first,1),conn)).outcome,'choose');
  }
});

function fixture() {
  const owner = access();
  const { accountId, botId, nodeId, threadId } = owner.context;
  const hosts = ['a', 'b'].map(hostId => ({ hostId, label: `Host ${hostId}`, grantEpoch: 1, actions: ['status', 'recap'] }));
  const grants = { access: owner, hosts, completeSources: ['journal'] };
  const rows = hosts.map(({ hostId, grantEpoch }) => ({
    binding: { accountId, botId, nodeId, threadId, spaceId: null, hostId, grantEpoch, authority: 'jobs',
      originalId: hostId, requestId: `job-${hostId}`, requirement: 1 },
    title: `任务${hostId}`, sequence: 1, assignedAt: 900, observedAt: 1000, activity: [900],
    canonical: true, freshness: 'current', events: [],
  }));
  const frames = [], probes = [], requests = new Map();
  const source = { id: 'journal', projection: 'current', accountId, botId, nodeId, page: () => ({ rows }) };
  const open = (sources = [source]) => new WorkConnection(threadId, () => grants, sources, () => 1100, frame => {
    frames.push(frame); return true;
  }, requests);
  const work = open();
  const lookup = async (requestId, query = status, context = {}, connection = work) => {
    let answer;
    await connection.lookup({ schemaVersion: 1, threadId, timeZone, requestId, query, ...context }, signal,
      first => { answer = first; return true; });
    return answer;
  };
  function pause(host) {
    const gate = Promise.withResolvers();
    source.inspect = async (binding, _, stop) => {
      probes.push({ host: binding.hostId, stop });
      return binding.hostId === host ? gate.promise : [];
    };
    return gate;
  }
  return { owner, hosts, grants, source, rows, frames, probes, work, lookup, open, pause };
}

for (const loss of ['removed', 'epoch', 'action', 'inspection']) test(`W5 慢来源 ${loss}，原部分帧保留且终帧不报总数`, async () => {
  const f = fixture(), gate = f.pause('b');
  const pending = f.lookup('batch', recap);
  await tick();
  assert.deepEqual(f.probes.map(p => p.host), ['a', 'b']);
  if (loss === 'removed') f.grants.hosts = f.hosts.slice(0, 1);
  if (loss === 'epoch') f.hosts[1].grantEpoch++;
  if (loss === 'action') f.hosts[1].actions = ['status'];
  if (loss === 'inspection') gate.reject(new BotError('permission/denied'));
  else {
    f.work.check(true);
    assert.ok(f.probes[1].stop.aborted);
    f.grants.hosts = f.hosts; f.hosts[1].grantEpoch = 1; f.hosts[1].actions = ['status', 'recap'];
    gate.resolve([]);
  }
  const first = await pending;
  assert.equal(first.phase, 'partial'); assert.equal(first.items.length, 1);
  const [last] = f.frames;
  assert.ok(parseBotWorkViewFrame(last));
  assert.deepEqual(last, { t: 'bot/work/view', ...first, phase: 'final', seq: 2 });
  assert.equal(last.coverage, 'partial'); assert.ok(!('count' in last) && !('nextCursor' in last));
  f.work.check(true); await tick(); assert.equal(f.frames.length, 1);
  assert.match((await f.lookup('selected', status, position(first, 1))).items[0].label, /任务a/);
  assert.equal((await f.lookup('missing', status, position(first, 2))).outcome, 'choose');
});

test('W5 已展示来源失权立即 clear，未撤权的独立视图、恢复文本和原序继续有效', async () => {
  const f = fixture();
  for (const id of ['a', 'b']) {
    const turn = f.work.trial(`turn-${id}`, '查进度', 'mock', { timeZone }).workTurn;
    await turn.read({ ...status, hint: `任务${id}` }, signal);
    f.work.remember(id, turn.answer(), turn); turn.end();
  }
  const a = await f.lookup('first', { ...status, hint: '任务a' });
  const b = await f.lookup('second', { ...status, hint: '任务b' });
  const gate = f.pause('b'), pending = f.lookup('batch', recap);
  await tick(); f.grants.hosts = f.hosts.slice(1); f.work.check();
  assert.deepEqual(f.frames.map(v => [v.requestId, v.phase, v.seq]), [['first', 'clear', 2], ['batch', 'clear', 2]]);
  f.grants.hosts = f.hosts; gate.resolve([]); await pending;
  assert.equal(f.work.restore('a'), WORK_RECHECK); assert.match(f.work.restore('b'), /任务b/);
  assert.equal((await f.lookup('gone', status, position(a, 1))).outcome, 'choose');
  assert.match((await f.lookup('kept', status, position(b, 1))).items[0].label, /任务b/);
  assert.equal(f.frames.length, 2);
});

test('W5 混合终帧清除不波及此前已明确选定的独立项，清空、切换和恢复不能重放', async () => {
  const f = fixture(), list = await f.lookup('list', recap);
  assert.equal(list.count, 2);
  const gate = f.pause('b'), pick = position(list, 2), pending = f.lookup('selected', status, pick);
  await tick(); const lost = f.rows.shift(); f.work.check(true);
  assert.deepEqual(f.frames.map(v => [v.requestId, v.phase]), [['list', 'clear']]);
  gate.resolve([]); const kept = await pending;
  assert.match(kept.items[0].label, /任务b/);
  f.rows.unshift(lost); f.work.check(true);
  assert.deepEqual(await f.lookup('selected', status, pick), kept);
  assert.equal((await f.lookup('old-list', status, pick)).outcome, 'choose');
  f.owner.generation++; assert.throws(() => f.work.check(), { code: 'permission/denied' });
  const restored = f.open();
  await assert.rejects(f.lookup('selected', status, pick, restored), { code: 'turn/result-unknown' });
  await assert.rejects(f.lookup('selected', recap, pick, restored), { code: 'turn/request-id-conflict' });
  assert.equal((await f.lookup('old-position', status, position(kept, 1), restored)).outcome, 'choose');
  assert.deepEqual(f.probes.map(p => p.host), ['b']);
});

for (const loss of ['inventory', 'page', 'inspection']) test(`W5 同机独立来源 ${loss} 仅撤对应来源，旧序、旧回执均不复活`, async () => {
  const f = fixture();
  f.rows[1].binding.hostId = 'a';
  const sources = f.rows.map(row => ({ ...f.source, id: row.title, page: () => ({ rows: [row] }) }));
  f.grants.completeSources = sources.map(s => s.id);
  const conn = f.open(sources);
  const lookup = (id, query, ctx) => f.lookup(id, query, ctx, conn);
  const a = await lookup('a', { ...status, hint: '任务a' });
  const b = await lookup('b', { ...status, hint: '任务b' });
  if (loss === 'inventory') f.grants.completeSources = ['任务b'];
  if (loss === 'page') sources[0].page = () => { throw new BotError('permission/denied'); };
  if (loss === 'inspection') {
    sources[0].inspect = async () => { throw new BotError('permission/denied'); };
    await assert.rejects(lookup('denied', status, position(a, 1)), { code: 'permission/denied' });
    delete sources[0].inspect;
  }
  conn.check(true);
  f.grants.completeSources = sources.map(s => s.id);
  sources[0].page = () => ({ rows: [f.rows[0]] });
  conn.check(true);
  assert.deepEqual(f.frames.map(v => [v.requestId, v.phase]), [['a', 'clear']]);
  assert.equal((await lookup('gone', status, position(a, 1))).outcome, 'choose');
  assert.match((await lookup('kept', status, position(b, 1))).items[0].label, /任务b/);
});

test('W5 首帧前已发现记录清空，原记录先恢复也不能接纳迟到结果', async () => {
  const f = fixture(), gate = f.pause('b');
  const pending = f.lookup('single', { ...status, hint: '任务b' });
  const rejected = assert.rejects(pending, { code: 'turn/cancelled' });
  await tick(); const row = f.rows.pop(); f.work.check(true);
  assert.ok(f.probes[0].stop.aborted);
  f.rows.push(row); gate.resolve([]); await rejected;
  await assert.rejects(f.lookup('single', { ...status, hint: '任务b' }), { code: 'turn/result-unknown' });
  assert.deepEqual(f.frames, []);
  assert.match((await f.lookup('fresh', { ...status, hint: '任务b' })).items[0].label, /任务b/);
});

test('W5 并发慢项先入队，快项先展示，慢项撤权后迟到不改变原序', async () => {
  const f = fixture(), gate = f.pause('a');
  f.source.concurrency = 2;
  const pending = f.lookup('parallel', recap);
  await tick();
  assert.deepEqual(f.probes.map(p => p.host), ['a', 'b']);
  f.grants.hosts = f.hosts.slice(1); f.work.check(true);
  const first = await pending;
  assert.equal(first.phase, 'partial'); assert.match(first.items[0].label, /任务b/);
  gate.resolve([]); await tick();
  assert.deepEqual(f.frames, [{ t: 'bot/work/view', ...first, seq: 2, phase: 'final' }]);
  assert.ok(!('count' in first));
  const next = await f.lookup('pick', status, position(first, 1));
  assert.match(next.items[0].label, /任务b/);
});

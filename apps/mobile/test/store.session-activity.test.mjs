import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppStore } from '../src/store/store.ts';
import { createFakeDeps, makeFakeHost, makeFakeSession } from '../src/store/fake-client.ts';
import { createChatReducer } from '../src/chat/index.ts';
import { AppClientImpl } from '../src/protocol/app-client.ts';
import { mergeJobOutput } from '../src/store/session-activity.ts';

const support = { subagents: true, jobs: true, jobOutput: true, jobKill: true };
const child = { id: 'child', parentSessionId: 'main', depth: 1, mode: 'one-shot', activity: 'running', hasChildren: false, historyAvailable: true };
const job = { id: 'job', owner: 'main', kind: 'shell', label: 'test task', status: 'running', startedAt: 1, output: { total: 6, earliest: 0 } };
const output = { sessionId: 'main', job, chunks: [{ at: 0, text: 'hello\n' }], next: 6, lossy: false, truncated: false };
const roster = { sessionId: 'main', support, subagents: [child], jobs: [job], truncated: false };
const event = (seq, text) => ({ type: 'event', event: { type: 'assistant/message', seq, time: seq, data: { turn: seq, step: 0, message: { role: 'assistant', content: [{ type: 'text', text }] } } } });
const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function fixture(options = {}) {
  const deps = createFakeDeps({ sessions: [makeFakeSession({ sessionId: 'main' }), makeFakeSession({ sessionId: 'other' })], activity: { main: roster }, jobOutputs: { job: output }, ...options });
  deps.createChatReducer = createChatReducer;
  const store = createAppStore(deps); const state = () => store.getState();
  await state().init(); await tick(); await state().openSession('main');
  return { deps, store, state };
}

test('activity is on demand; child detail and paging reuse reducer without replacing parent subscription', async () => {
  const history = { sessionId: 'main', childSessionId: 'child', cursor: 55, records: Array.from({ length: 55 }, (_, i) => event(i + 1, `message ${i + 1}`)), hasMore: false, truncated: false };
  const { deps, state } = await fixture({ subagentHistories: { child: history } });
  try {
    assert.equal(deps.client.calls.some((call) => call.method === 'sessionActivity'), false);
    await state().refreshSessionActivity(); assert.deepEqual(state().sessionActivity.value, roster);
    const parentChat = state().chat; const parentSub = state().chatSubId;
    await state().openSubagentDetail('child');
    assert.equal(state().subagentDetail.chat.items.length, 50); assert.equal(state().subagentDetail.chat.hasMore, true);
    await state().loadOlderSubagentHistory();
    assert.equal(state().subagentDetail.chat.items.length, 55);
    assert.equal(state().subagentDetail.chat.items[0].text, 'message 1');
    const call = deps.client.calls.filter((call) => call.method === 'subagentHistory').at(-1);
    assert.deepEqual(call.args, { sessionId: 'main', childSessionId: 'child', throughSeq: 55, beforeSeq: 6, maxMessages: 50 });
    assert.equal(state().activeSessionId, 'main'); assert.equal(state().chat, parentChat); assert.equal(state().chatSubId, parentSub);
    assert.equal(deps.client.calls.filter((call) => call.method === 'openSession').length, 1);
  } finally { state().dispose(); }
});

test('detail refresh preserves paged history and replays newer compaction against retained records', async () => {
  const history = { sessionId: 'main', childSessionId: 'child', cursor: 55, records: Array.from({ length: 55 }, (_, i) => event(i + 1, `message ${i + 1}`)), hasMore: false, truncated: false };
  const { deps, state } = await fixture({ subagentHistories: { child: history } });
  try {
    await state().openSubagentDetail('child'); await state().loadOlderSubagentHistory();
    deps.client.subagentHistory = async () => ({ ...history, cursor: 56, records: [...history.records.slice(6), event(56, 'new message')], hasMore: true });
    await state().refreshSubagentDetail();
    assert.equal(state().subagentDetail.chat.items.length, 56);
    assert.equal(state().subagentDetail.chat.items[0].text, 'message 1');
    assert.equal(state().subagentDetail.chat.hasMore, false);
    const compacted = event(57, 'summary'); compacted.event.surfaceOp = { op: 'replace', startSeq: 1, endSeq: 5 };
    deps.client.subagentHistory = async () => ({ ...history, cursor: 57, records: [compacted], hasMore: true });
    await state().refreshSubagentDetail();
    assert.equal(state().subagentDetail.chat.items.length, 52);
    assert.equal(state().subagentDetail.chat.items[0].text, 'message 6');
    assert.equal(state().subagentDetail.chat.items.at(-1).text, 'summary');
    assert.equal(state().subagentDetail.chat.hasMore, false);
  } finally { state().dispose(); }
});

test('paging older messages never resurrects records replaced in the opening window', async () => {
  const { deps, state } = await fixture();
  try {
    const compacted = event(57, 'summary'); compacted.event.surfaceOp = { op: 'replace', startSeq: 1, endSeq: 5 };
    deps.client.subagentHistory = async (args) => ({ sessionId: 'main', childSessionId: 'child', cursor: 57, records: args.beforeSeq === undefined ? [compacted] : Array.from({ length: 5 }, (_, i) => event(i + 1, `old ${i}`)), hasMore: args.beforeSeq === undefined, truncated: false });
    await state().openSubagentDetail('child'); await state().loadOlderSubagentHistory();
    assert.deepEqual(state().subagentDetail.chat.items.map((item) => item.text), ['summary']);
    assert.equal(state().subagentDetail.chat.hasMore, false);
  } finally { state().dispose(); }
});

test('a refresh beyond the retained window exposes recoverable history instead of hiding a gap', async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.subagentHistory = async () => ({ sessionId: 'main', childSessionId: 'child', cursor: 1, records: [event(1, 'old')], hasMore: false, truncated: false });
    await state().openSubagentDetail('child');
    deps.client.subagentHistory = async () => ({ sessionId: 'main', childSessionId: 'child', cursor: 100, records: [event(100, 'new')], hasMore: true, truncated: false });
    await state().refreshSubagentDetail();
    assert.deepEqual(state().subagentDetail.chat.items.map((item) => item.text), ['new']);
    assert.equal(state().subagentDetail.chat.hasMore, true); assert.equal(state().subagentDetail.truncated, true);
  } finally { state().dispose(); }
});

test('background output catches up by next offset, deduplicates, and cancellation remains an admission', async () => {
  const { deps, state } = await fixture();
  try {
    await state().openJobDetail('job');
    const wait = deferred(); let reads = 0;
    deps.client.jobOutput = async (args) => { reads++; assert.equal(args.from, 6); return wait.promise; };
    const first = state().refreshJobOutput(); await state().refreshJobOutput(); assert.equal(reads, 1);
    wait.resolve({ ...output, chunks: [{ at: 6, text: 'next\n' }], next: 11 }); await first;
    assert.equal(state().jobDetail.value.chunks.map((chunk) => chunk.text).join(''), 'hello\nnext\n');
    const kill = deferred(); let kills = 0; deps.client.killJob = () => { kills++; return kill.promise; };
    const cancellation = state().cancelActivityJob('job'); assert.equal(await state().cancelActivityJob('job'), false);
    kill.resolve({ sessionId: 'main', jobId: 'job', status: 'requested' }); assert.equal(await cancellation, true);
    assert.equal(kills, 1); assert.equal(state().jobDetail.value.job.status, 'running');
    assert.equal(state().jobDetail.cancelStatus, 'requested'); assert.equal(state().jobDetail.cancelling, false);
  } finally { state().dispose(); }
});

test('session/host switches, close, disconnect and dispose invalidate late reads', async () => {
  for (const change of ['session', 'host', 'close', 'offline', 'dispose']) {
    const hosts = [makeFakeHost(), makeFakeHost({ hostId: 'second-host', hostName: 'Second' })];
    const { deps, state } = await fixture({ hosts });
    try {
      const list = deferred(); const detail = deferred(); const out = deferred();
      deps.client.sessionActivity = () => list.promise; deps.client.subagentHistory = () => detail.promise; deps.client.jobOutput = () => out.promise;
      const pending = [state().refreshSessionActivity(), state().openSubagentDetail('child'), state().openJobDetail('job')];
      if (change === 'session') await state().openSession('other');
      if (change === 'host') await state().selectHost(hosts[1].hostId);
      if (change === 'close') await state().closeSession();
      if (change === 'offline') deps.client.emitPhase({ kind: 'offline' });
      if (change === 'dispose') state().dispose();
      list.resolve(roster); detail.resolve({ sessionId: 'main', childSessionId: 'child', cursor: 1, records: [event(1, 'old')], hasMore: false, truncated: false }); out.resolve(output);
      await Promise.all(pending);
      assert.equal(state().sessionActivity.value, null, change); assert.equal(state().subagentDetail, null, change); assert.equal(state().jobDetail, null, change);
    } finally { state().dispose(); }
  }
});

test('closing or replacing a detail rejects its pending response even within the same session', async () => {
  const { deps, state } = await fixture();
  try {
    const old = deferred(); deps.client.jobOutput = () => old.promise;
    const first = state().openJobDetail('job'); state().closeJobDetail();
    deps.client.jobOutput = async () => ({ ...output, job: { ...job, id: 'new' }, chunks: [] });
    await state().openJobDetail('new'); old.resolve(output); await first;
    assert.equal(state().jobDetail.jobId, 'new'); assert.deepEqual(state().jobDetail.value.chunks, []);
  } finally { state().dispose(); }
});

test('unsupported and offline actions make no RPC; errors preserve retryable details', async () => {
  const { deps, state } = await fixture({ capabilities: ['session/list', 'session/subscribe'] });
  try {
    await state().refreshSessionActivity(); assert.equal(state().sessionActivity.status, 'unsupported');
    await state().openSubagentDetail('child'); assert.equal(state().subagentDetail.status, 'unsupported');
    await state().openJobDetail('job'); assert.equal(state().jobDetail.status, 'unsupported');
    assert.equal(await state().cancelActivityJob('job'), false);
    assert.equal(deps.client.calls.some((call) => ['sessionActivity', 'jobOutput', 'subagentHistory', 'killJob'].includes(call.method)), false);
    deps.client.emitPhase({ kind: 'offline' }); await state().refreshSessionActivity(); assert.equal(state().sessionActivity.status, 'offline');
  } finally { state().dispose(); }
  const enabled = await fixture();
  try {
    enabled.deps.client.sessionActivity = async () => { throw new Error('server failed'); };
    await enabled.state().refreshSessionActivity(); assert.equal(enabled.state().sessionActivity.status, 'error'); assert.match(enabled.state().sessionActivity.error, /server failed/);
    enabled.deps.client.jobOutput = async () => { throw new Error('read failed'); };
    await enabled.state().openJobDetail('job'); assert.equal(enabled.state().jobDetail.status, 'error');
  } finally { enabled.state().dispose(); }
});

test('wrong session/child/job responses fail closed', async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.sessionActivity = async () => ({ ...roster, sessionId: 'other' }); await state().refreshSessionActivity(); assert.equal(state().sessionActivity.status, 'error');
    deps.client.subagentHistory = async () => ({ sessionId: 'main', childSessionId: 'wrong', records: [], cursor: 0, hasMore: false, truncated: false });
    await state().openSubagentDetail('child'); assert.equal(state().subagentDetail.status, 'error');
    deps.client.jobOutput = async () => ({ ...output, job: { ...job, owner: 'other' } }); await state().openJobDetail('job'); assert.equal(state().jobDetail.status, 'error');
  } finally { state().dispose(); }
});

test('output retention is bounded and offset overlap does not duplicate chunks', () => {
  const first = mergeJobOutput(null, output);
  assert.equal(mergeJobOutput(first, output).chunks.length, 1);
  const huge = mergeJobOutput(null, { ...output, chunks: Array.from({ length: 600 }, (_, i) => ({ at: i * 1000, text: 'x'.repeat(1000) })) });
  assert.equal(huge.lossy, true); assert.equal(huge.chunks[0].gapBefore, true);
  assert.ok(huge.chunks.length <= 512); assert.ok(huge.chunks.reduce((n, c) => n + c.text.length, 0) <= 128 * 1024);
});

test('real AppClient activity facade uses exact RPCs and never subscribes or changes the active session', async () => {
  const client = new AppClientImpl({ events: {} }); const calls = [];
  client.connection = { isReady: true, hello: { caps: ['session/activity', 'session/activity/history', 'session/job/output', 'session/job/kill'] }, rpc: async (method, args) => { calls.push([method, args]); return {}; } };
  client.activeSessionIdValue = 'main'; client.activeSubId = 'parent-sub';
  await client.sessionActivity('main'); await client.subagentHistory({ sessionId: 'main', childSessionId: 'child' });
  await client.jobOutput({ sessionId: 'main', jobId: 'job', from: 6 }); await client.killJob({ sessionId: 'main', jobId: 'job' });
  assert.deepEqual(calls.map(([method]) => method), ['session/activity', 'session/activity/history', 'session/job/output', 'session/job/kill']);
  assert.equal(client.activeSessionId, 'main'); assert.equal(client.activeSubId, 'parent-sub');
  client.connection.hello.caps = []; await assert.rejects(client.sessionActivity('main'), /不支持/); assert.equal(calls.length, 4);
  client.connection.isReady = false; await assert.rejects(client.jobOutput({ sessionId: 'main', jobId: 'job' }), /尚未连接/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { ActivityService } from '../src/activity.ts';
import { Bridge } from '../src/bridge.ts';

const event = (seq, body = 'hello') => ({ type: 'event', event: { type: 'assistant/message', seq, time: 1, data: { text: body } } });
function fixture(options = {}) {
  const calls = [];
  const rows = options.rows ?? [
    { kind: 'child', id: 'child', parentId: 'parent', depth: 1, mode: 'continuable', label: 'Review', activity: 'running', hasChildren: true },
    { kind: 'child', id: 'nested', parentId: 'child', depth: 2, mode: 'one-shot', activity: 'inactive', hasChildren: false },
    { kind: 'child', id: 'external', parentId: 'parent', depth: 1, mode: 'external', activity: 'inactive', hasChildren: false },
    { kind: 'diagnostic', id: 'broken', parentId: 'parent', depth: 1, reason: 'corrupt' },
  ];
  const job = (id, owner = 'parent') => ({ id, owner, kind: 'bash', label: 'run', status: 'running', startedAt: 1, output: { total: 10, earliest: 0 } });
  const jobsById = new Map([['own', job('own')], ['foreign', job('foreign', 'other')], ['global', job('global', undefined)]]);
  jobsById.get('global').owner = undefined;
  const jobs = {
    list(caller) { calls.push(['list', caller]); return [...jobsById.values()]; },
    get(id, caller) { calls.push(['get', id, caller]); const value = jobsById.get(id); if (!value) throw new Error('missing'); return value; },
    read() { throw new Error('model consuming cursor must never be touched'); },
    readAt(id, from, caller) { calls.push(['readAt', id, from, caller]); return options.output ?? { chunks: [{ at: 0, text: '0123456789', channel: 'stdout' }], next: 10, lossy: false }; },
    kill(id, caller, reason) { calls.push(['kill', id, caller, reason]); return options.killStatus ?? 'requested'; },
  };
  const controller = {
    projections: async ({ sessionId }) => { calls.push(['projections', sessionId]); return { kind: 'sequenced', asOfSeq: 20, values: {} }; },
    resolveAgent() { throw new Error('read-only inspection must not activate an agent'); },
    prompt() { throw new Error('inspection must not prompt'); },
    follow(request, signal) {
      calls.push(['follow', request, signal]);
      return (async function* () {
        try { yield { type: 'snapshot', cursor: 20, records: [event(18), event(20)], hasMore: true }; }
        finally { calls.push(['follow-released', signal.aborted]); }
      })();
    },
    page: async (request) => { calls.push(['page', request]); return { records: [event(12), event(15)], hasMore: false }; },
  };
  const services = options.services ?? { jobs, subagents: { listDescendants: async (id, signal) => { calls.push(['descendants', id, signal]); return rows; } } };
  const ctx = { sessionController: controller, get: (name) => services[name] };
  const service = new ActivityService(controller, { getService: ctx.get, maxFrameBytes: options.maxFrameBytes });
  return { service, calls, ctx, jobs, jobsById, services };
}

test('activity roster reports support, descendants and exact-owned jobs only', async () => {
  const { service, calls } = fixture();
  const value = await service.list({ sessionId: 'parent' });
  assert.deepEqual(value.support, { subagents: true, jobs: true, jobOutput: true, jobKill: true });
  assert.deepEqual(value.jobs.map((job) => job.id), ['own']);
  assert.equal(value.subagents[1].parentSessionId, 'child');
  assert.equal(value.subagents[1].depth, 2);
  assert.equal(value.subagents[2].historyAvailable, false);
  assert.equal(value.subagents[3].diagnostic, 'corrupt');
  assert.equal(value.subagents[3].historyAvailable, false);
  assert.equal(calls.some(([name]) => name === 'follow'), false);
});

test('optional services degrade independently and never block ordinary sessions', async () => {
  const { service } = fixture({ services: {} });
  const value = await service.list({ sessionId: 'parent' });
  assert.deepEqual(value.support, { subagents: false, jobs: false, jobOutput: false, jobKill: false });
  assert.deepEqual(value.jobs, []);
  assert.deepEqual(value.subagents, []);
  await assert.rejects(service.output({ sessionId: 'parent', jobId: 'own' }), { code: 'activity/unavailable' });
  await assert.rejects(service.kill({ sessionId: 'parent', jobId: 'own' }), { code: 'activity/unavailable' });
});

test('missing subagent catalog projection is a supported graceful degradation', async () => {
  const { service } = fixture({ services: { subagents: { listDescendants: async () => { throw Object.assign(new Error('missing projection'), { code: 'SUBAGENT_CONTROL_PROJECTIONS_UNAVAILABLE' }); } } } });
  assert.equal((await service.list({ sessionId: 'parent' })).support.subagents, false);
});

test('subagent history uses the catalog parent, releases temporary snapshot, and pages at fixed cut', async () => {
  const { service, calls } = fixture();
  const opening = await service.history({ sessionId: 'parent', childSessionId: 'nested' });
  assert.equal(opening.cursor, 20);
  assert.equal(opening.records[0].event.seq, 18);
  assert.deepEqual(calls.find(([name]) => name === 'follow')[1].address, { kind: 'subagent', parentSessionId: 'child', childSessionId: 'nested', mode: 'one-shot' });
  assert.deepEqual(calls.find(([name]) => name === 'follow-released'), ['follow-released', true]);
  const older = await service.history({ sessionId: 'parent', childSessionId: 'nested', throughSeq: 20, beforeSeq: 18, maxMessages: 10 });
  assert.equal(older.cursor, 20);
  assert.deepEqual(calls.find(([name]) => name === 'page')[1], { address: { kind: 'subagent', parentSessionId: 'child', childSessionId: 'nested', mode: 'one-shot' }, throughSeq: 20, beforeSeq: 18, maxMessages: 10 });
  assert.equal(calls.filter(([name]) => name === 'follow').length, 1);
});

test('foreign, external and diagnostic child histories cannot reach the session reader', async () => {
  const { service, calls } = fixture();
  await assert.rejects(service.history({ sessionId: 'parent', childSessionId: 'unrelated' }), { code: 'activity/not-owned' });
  for (const childSessionId of ['external', 'broken']) await assert.rejects(service.history({ sessionId: 'parent', childSessionId }), { code: 'activity/history-unavailable' });
  assert.equal(calls.some(([name]) => ['follow', 'page'].includes(name)), false);
});

test('job output and cancellation reject foreign and globally unowned jobs before touching work', async () => {
  const { service, calls } = fixture();
  for (const jobId of ['foreign', 'global', 'missing']) {
    await assert.rejects(service.output({ sessionId: 'parent', jobId }), { code: 'activity/not-owned' });
    await assert.rejects(service.kill({ sessionId: 'parent', jobId }), { code: 'activity/not-owned' });
  }
  assert.equal(calls.some(([name]) => ['readAt', 'kill'].includes(name)), false);
});

test('output reads remain non-consuming, paginate partial chunks and preserve UTF-8 offsets', async () => {
  const { service, calls } = fixture({ output: { chunks: [{ at: 0, text: '你好😀ABC', channel: 'stdout' }], next: 13, lossy: false } });
  const first = await service.output({ sessionId: 'parent', jobId: 'own', maxBytes: 7 });
  assert.equal(first.chunks[0].text, '你好');
  assert.equal(first.next, 6);
  assert.equal(first.truncated, true);
  const second = await service.output({ sessionId: 'parent', jobId: 'own', from: first.next, maxBytes: 7 });
  assert.equal(second.chunks[0].text, '😀ABC');
  assert.equal(second.chunks[0].at, 6);
  assert.equal(second.next, 13);
  assert.equal(second.truncated, false);
  assert.deepEqual(calls.filter(([name]) => name === 'readAt').map((call) => call.slice(1)), [['own', 0, 'parent'], ['own', 6, 'parent']]);
});

test('lossy retention and bounded responses are explicit, including tiny escaped chunks', async () => {
  const chunks = Array.from({ length: 10000 }, (_, at) => ({ at, text: '\u0000', gapBefore: true }));
  const { service, jobsById } = fixture({ maxFrameBytes: 8192, output: { chunks, next: 10000, lossy: true } });
  jobsById.get('own').output = { total: 10000, earliest: 5 };
  const value = await service.output({ sessionId: 'parent', jobId: 'own' });
  assert.equal(value.lossy, true);
  assert.equal(value.truncated, true);
  assert.ok(value.next > 0 && value.next < 10000);
  assert.ok(Buffer.byteLength(JSON.stringify(value)) < 8192);
});

test('history leaf clipping stays within configured response budget', async () => {
  const { service, ctx } = fixture({ maxFrameBytes: 8192 });
  ctx.sessionController.page = async () => ({ records: [event(10, 'x'.repeat(100000))], hasMore: false });
  const value = await service.history({ sessionId: 'parent', childSessionId: 'child', throughSeq: 20 });
  assert.equal(value.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(value)) < 8192);
});

test('kill forwards exact caller and returns admission without claiming settlement', async () => {
  const { service, calls } = fixture();
  assert.deepEqual(await service.kill({ sessionId: 'parent', jobId: 'own', reason: 'phone request' }), { sessionId: 'parent', jobId: 'own', status: 'requested' });
  assert.deepEqual(calls.find(([name]) => name === 'kill'), ['kill', 'own', 'parent', 'phone request']);
});

test('invalid pagination and output limits fail before service side effects', async () => {
  const { service, calls } = fixture();
  for (const args of [{ from: -1 }, { from: 0.5 }, { maxBytes: 0 }, { maxBytes: 2 }, { maxBytes: 65537 }]) await assert.rejects(service.output({ sessionId: 'parent', jobId: 'own', ...args }), { code: 'protocol/args-invalid' });
  await assert.rejects(service.history({ sessionId: 'parent', childSessionId: 'child', maxMessages: 101 }), { code: 'protocol/args-invalid' });
  assert.deepEqual(calls, []);
});

test('bridge dispatch advertises only available operations and rechecks revoked bindings', async () => {
  const { ctx } = fixture();
  const bridge = new Bridge(ctx, { dataDir: '.tmp/activity-unused' });
  bridge.store = { current: { version: 3 } };
  let admitted = { admit: true };
  bridge.platformPlane = { admission: { recheckConnection: () => admitted } };
  const connection = {
    platformMode: true, platformPrincipal: { accountId: 'acc_1' }, platformAuthorization: { mode: 'exclusive' },
    bindingId: 'b1', deviceId: 'd1', authEpoch: 1, capturePublicationGuard: () => () => {}, close() {},
  };
  const rpc = (method, args) => bridge.handleRequest(connection, { t: 'req', id: 'r1', method, args });
  assert.ok(bridge.capabilities().includes('session/activity'));
  assert.ok(bridge.capabilities().includes('session/job/kill'));
  assert.equal((await rpc('session/activity', { sessionId: 'parent' })).value.jobs[0].id, 'own');
  assert.equal((await rpc('session/activity/history', { sessionId: 'parent', childSessionId: 'child' })).ok, true);
  assert.equal((await rpc('session/job/output', { sessionId: 'parent', jobId: 'own' })).ok, true);
  assert.equal((await rpc('session/job/kill', { sessionId: 'parent', jobId: 'own' })).value.status, 'requested');
  assert.equal((await rpc('session/job/output', { sessionId: 'parent', jobId: 'own', from: 'bad' })).error.code, 'protocol/args-invalid');
  admitted = { admit: false, code: 'auth/binding-revoked' };
  assert.equal((await rpc('session/job/kill', { sessionId: 'parent', jobId: 'own' })).error.code, 'auth/role-forbidden');
  const missing = new Bridge({ get: () => undefined }, {});
  assert.ok(missing.capabilities().includes('session/activity'));
  for (const cap of ['session/activity/history', 'session/job/output', 'session/job/kill']) assert.equal(missing.capabilities().includes(cap), false);
});

test('rosters expose truncation instead of exceeding the configured frame budget', async () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ kind: 'child', id: `child-${i}`, parentId: 'parent', depth: 1, mode: 'continuable', label: 'x'.repeat(512), activity: 'inactive', hasChildren: false }));
  const { service } = fixture({ rows, maxFrameBytes: 8192 });
  const value = await service.list({ sessionId: 'parent' });
  assert.equal(value.truncated, true);
  assert.ok(value.subagents.length > 0 && value.subagents.length < rows.length);
  assert.ok(Buffer.byteLength(JSON.stringify(value)) < 8192);
});

test('output metadata and escaped text also fit the minimum 1 KiB frame ceiling', async () => {
  const { service, jobsById } = fixture({ maxFrameBytes: 1024, output: { chunks: [{ at: 0, text: '\u0000'.repeat(2000) }], next: 2000, lossy: false } });
  Object.assign(jobsById.get('own'), { kind: '\u0000'.repeat(5000), label: '\u0000'.repeat(5000), progress: '\u0000'.repeat(5000), detail: '\u0000'.repeat(5000) });
  const value = await service.output({ sessionId: 'parent', jobId: 'own' });
  assert.ok(value.next > 0);
  assert.equal(value.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify({ t: 'res', id: 'r1', ok: true, value })) < 1024);
});

test('subagent snapshot failures release their temporary observation', async () => {
  const { service, ctx, calls } = fixture();
  ctx.sessionController.follow = (_request, signal) => (async function* () {
    try { yield { type: 'snapshot', cursor: -1, records: [] }; }
    finally { calls.push(['failed-follow-released', signal.aborted]); }
  })();
  await assert.rejects(service.history({ sessionId: 'parent', childSessionId: 'child' }), { code: 'activity/history-unavailable' });
  assert.deepEqual(calls.find(([name]) => name === 'failed-follow-released'), ['failed-follow-released', true]);
});

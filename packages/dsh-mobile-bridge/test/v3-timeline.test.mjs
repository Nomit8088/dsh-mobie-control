import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDshTimelineLocateReply, parseDshTimelineSummary } from '@dsh-mobile/protocol';
import { timelineHost } from './support/v3-timeline-host.mjs';

const binding = { accountId: 'owner', nodeId: 'node', botId: 'bot', spaceId: 'space', threadId: 'thread', hostId: 'host',
  grantEpoch: 4, policyRevision: 9, workspaceId: 'ws', sessionId: 'session', bindingRevision: 2, requestId: 'new' };
const fixture = () => timelineHost(binding);

test('continuing a session cannot attach the previous active 70% tree to the new request', async () => {
  const f = fixture();
  f.start(1, 'old'); f.change(1, 7); f.end(1);
  const runId = f.start(2, binding.requestId);
  await assert.rejects(f.locate, { code: 'timeline/not-found' });
  await assert.rejects(f.summary, { code: 'timeline/not-found' });
  f.change(2, 8);
  const event = f.events.at(-2);
  const evidence = { requestId: binding.requestId, runId, revision: event.seq + 1, completed: false, stage: '核对资料' };
  assert.deepEqual(parseDshTimelineLocateReply(await f.locate()).evidence, evidence);
  const summary = parseDshTimelineSummary(await f.summary());
  assert.deepEqual(summary.evidence, evidence);
  assert.equal(summary.observedAt, event.time);
  assert.equal(summary.weightedProgress, 8000);
  assert.equal(parseDshTimelineSummary({ ...summary, evidence: { ...evidence, stage: '错误\n标题' } }), null);
  f.end(2); f.start(3, 'another');
  await assert.rejects(f.summary, { code: 'timeline/not-found' });
});

test('only a successfully ended original turn with a real completion transition proves a finished checklist', async () => {
  const f = fixture();
  f.start(1, binding.requestId); f.change(1, 10);
  assert.equal((await f.summary()).evidence.completed, false);
  f.end(1);
  assert.equal((await f.summary()).evidence.completed, true);
  f.events.at(-3).data.receipt.before = f.state.calls[0].receipt.before = 1;
  assert.equal((await f.summary()).evidence.completed, false);
  f.events.at(-1).data.reason.kind = 'error';
  await assert.rejects(f.summary, { code: 'timeline/not-found' });
});

test('legacy ordinary RPCs still trace, missing or contradictory evidence never reports progress', async () => {
  for (const mutate of [f => { f.events[3].data.content[0].text = '替换'; }, f => { f.events[4].data.turn++; },
    f => { f.events[6].data.message.isError = true; }, f => { f.events.pop(); }, f => { f.state.calls.length = 0; },
    f => { f.state.calls[0].receipt = f.events[5].data.receipt = null; }, f => { f.state.view.trees[0].tasks[0].timeShare++; }]) {
    const f = fixture();
    f.start(1, binding.requestId, true); f.change(1, 5, '无效\n标题');
    const summary = await f.summary();
    assert.equal(summary.weightedProgress, 5000);
    assert.equal(summary.evidence.stage, undefined);
    mutate(f);
    await assert.rejects(f.summary, { code: 'timeline/not-found' });
  }
});

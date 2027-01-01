import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_CAP_DISPATCH_PLAN } from '@dsh-mobile/protocol';
import { delegation } from '../../../packages/bot-runtime/test/v3-dispatch.fixture.mjs';
import { timelineHost } from '../../../packages/dsh-mobile-bridge/test/support/v3-timeline-host.mjs';
import { handoffPhone } from './work-handoff-fixture.mjs';
import { waitFor } from './support/bot-task-harness.mjs';
import { askOutcome, bindOutcome, outcomeEntries, resolveOutcomeTarget, selectOutcome } from '../src/chat/dispatch-outcome.ts';
import { readBotHomeSource } from '../src/store/bot-home-tasks.ts';

test('V3 签名回环从官网委托原话到四项计划、Bridge 清单核实和同题报告追问', async t => {
  const f = await handoffPhone(t, { secondHost: true });
  const { hostId: mac, secondHostId: win, store, drafts, model } = f;
  assert.ok(f.active().context.negotiatedCaps.includes(BOT_CAP_DISPATCH_PLAN));
  assert.equal(f.active().context.dispatchPlan, true);
  const request = {
    action: 'create_and_send', hostId: mac, workspaceId: 'ws', instruction: '调整官网移动端导航',
    additionalItems: [
      { hostId: win, workspaceId: 'ws', instruction: '检查兼容性', dependsOn: [] },
      { hostId: win, workspaceId: 'ws', instruction: '跑回归测试', dependsOn: [1] },
      { hostId: win, workspaceId: 'ws', instruction: '整理测试报告', dependsOn: [2, 3] },
    ],
  };
  model.plan = [['bot_dsh_dispatch', request]];
  f.dshDispatch.options.timelineProjection = (_, request) => f.ledger.isTimelineProjectionRegistered(request);
  f.host.timelineHost = timelineHost;
  f.host.sessionBusy = true;
  const scope = store.privateDraftScope();
  drafts.edit(scope, delegation);
  assert.equal(await drafts.send(scope), undefined);
  await waitFor(() => !f.active().inFlightRequest && !f.active().streaming, 10_000);
  const controller = store.privateDispatch, sheet = () => controller.getSnapshot().sheet;
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM dispatch_preview').get().n, 4, f.active().messages.at(-1)?.text);
  await waitFor(() => sheet().open && sheet().plan?.items.length === 4 && !sheet().busy);
  // The reply stays in history even when the live card has reached a terminal state.
  assert.doesNotMatch(f.active().messages.at(-1).text, /尚未发送|等待本人确认/);
  const shown = sheet(), { plan, selected } = shown;
  const ids = plan.items.map(i => i.previewId);
  assert.deepEqual(selected, ids);
  assert.deepEqual(plan.items.map(i => i.dependsOn), [[], [], [ids[0]], [ids[1], ids[2]]]);
  assert.deepEqual(ids.map(id => shown.previews[id].target.hostId), [mac, win, win, win]);
  assert.ok(ids.every(id => shown.previews[id].source.turnId === plan.turnId));
  const writes = () => f.bridge.filter(c => ['dispatch/open', 'dispatch/send'].includes(c.method));
  assert.deepEqual(writes(), []);
  await Promise.all([1, 2].map(() => controller.controlPlan(plan, 'authorize', selected, shown)));
  await waitFor(() => writes().length >= 4);
  const operations = f.calls.filter(c => c.method === 'bot/dispatch/control');
  assert.equal(operations.length, 1);
  const refreshed = await f.rpc('plan', { turnId: plan.turnId, operationId: operations[0].args.operationId });
  assert.equal(refreshed.operationRecorded, true);
  assert.deepEqual(refreshed.items.map(i => i.state), ['submitted', 'submitted', 'waiting', 'waiting']);
  const sent = writes().filter(c => c.method === 'dispatch/send');
  assert.deepEqual(sent.map(c => [c.hostId, c.args.text]).sort(), [[mac, request.instruction], [win, request.additionalItems[0].instruction]].sort());
  assert.equal(new Set(sent.map(c => c.args.bound.sendRequestId)).size, 2);
  assert.equal(writes().length, 4);
  const currentPlan = () => f.rpc('plan', { turnId: plan.turnId });
  const name = '移动端回归报告.md';
  for (const [i, count] of [[0, 2], [2, 3], [1, 3], [3, 4]]) {
    await waitFor(() => writes().length >= 2 * count);
    const { dispatchId, attemptId } = (await currentPlan()).items[i];
    const host = f.sessions.get(dispatchId);
    const read = () => f.rpc('inspect', { dispatchId, attemptId }).then(r => r.task);
    const active = await read();
    assert.equal(active.runId, host.runId);
    assert.equal(active.progress?.weightedProgress, 6000, JSON.stringify(active));
    assert.equal(active.sendRequestId, host.requestId);
    assert.equal(writes().length, 2 * count);
    host.timeline.change(1, 10);
    host.timeline.end(1);
    if (i === 3) host.files = [{ name, seq: 8, index: 0 }];
    host.busy = false;
    const finished = await read();
    assert.equal(finished.goalVerified, true);
    assert.equal(finished.result, 'succeeded');
  }
  assert.equal(writes().length, 8);
  assert.equal(f.calls.filter(c => c.method === 'bot/dispatch/control').length, 1);
  const records = await store.connection.rpc('bot/private/records', { schemaVersion: 1, threadId: f.threadId, filter: 'all' });
  assert.equal(records.tasks.length, 4);
  assert.ok(records.tasks.every(task => task.goalVerified && task.source.turnId === plan.turnId));
  controller.ingestTasks(records.tasks);
  const entries = outcomeEntries(Object.values(controller.getSnapshot().tasks), await currentPlan());
  assert.equal(entries.length, 1);
  const [entry] = entries, { task, ref } = entry;
  assert.equal(task.target.hostId, win);
  const { nodeId, botId, authEpoch } = f.active().context;
  const { result, targets } = await readBotHomeSource({ conn: store.connection, signal: new AbortController().signal,
    entry: { nodeId, grantEpoch: authEpoch.botGrant, bot: { botId, displayName: '小鲸' } },
    current: () => true, checking: new Set(), now: () => f.now });
  assert.equal(result.items.length, 4);
  assert.ok(result.items.every(item => item.bucket === 'done' && item.origin.threadId === f.threadId));
  const home = result.items.find(item => item.origin.attemptId === task.attemptId);
  const link = targets.get(home.key).link;
  assert.equal(link.dispatchId, task.dispatchId);
  const resolve = attemptId => store.connection.rpc('bot/private/resolve', { schemaVersion: 1, threadId: f.threadId,
    kind: 'workbench', ref: task.workbenchRef, attemptId });
  await assert.rejects(resolve(refreshed.items[0].attemptId), { code: 'confirm/not-found' });
  const workbench = await resolve(link.attemptId);
  const file = { name, target: { seq: 8, index: 0 }, sourceVersion: 'report-v1' };
  const { res, current } = await controller.resolveFileTarget(task.dispatchId, task.attemptId, ref, () => true);
  assert.equal(res.sessionId, workbench.sessionId);
  const source = bindOutcome(entry, res, file);
  model.plan = [];
  model.reply = '已收到指定选段。';
  const ask = () => askOutcome(store, [{ entry, current, source, file }], '这条怎么复现？', selectOutcome(source, '窄屏导航'),
    pin => resolveOutcomeTarget(controller, entry, pin, current), new AbortController().signal);
  await ask();
  await waitFor(() => !f.active().inFlightRequest && !f.active().streaming, 10_000);
  const turns = () => f.calls.filter(c => c.method === 'bot/turn/send');
  assert.equal(turns().length, 2);
  const follow = turns()[1].args;
  assert.equal(follow.threadId, f.threadId);
  assert.ok(follow.text.includes(task.attemptId) && follow.text.includes('窄屏导航'));
  assert.equal(follow.attachments?.length ?? 0, 0);
  assert.equal(f.active().messages.at(-1).text, model.reply);
  assert.equal(writes().length, 8);
  await f.revokeSecondHost();
  await assert.rejects(resolve(link.attemptId), { code: 'permission/denied' });
  await assert.rejects(ask);
  assert.equal(turns().length, 2);
});

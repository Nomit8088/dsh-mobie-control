import assert from 'node:assert/strict';
import { decision, coord } from '../../../../packages/bot-runtime/test/p4-fixture.mjs';
import { waitFor } from './bot-task-harness.mjs';

export async function preparePreview(f) {
  const original = await f.seed('核实发行清单', { pending: true });
  return async (_, row) => {
    assert.deepEqual(row.notices, [original.previewId]);
    assert.deepEqual((await f.rpc('preview', { previewId: original.previewId })).preview, original);
    assert.match(row.answer, /原入口/);
  };
}

export async function prepareStop(f) {
  const task = await f.seed('打包', { running: true });
  return async (_, row) => {
    assert.equal(task.result, 'running');
    assert.match(row.answer, /工作台/);
    assert.equal(row.model, 0);
    const state = f.state(), opened = [];
    assert.equal(row.entries.length, 1);
    f.store.work.shownView(state.view);
    await f.store.openWorkEntry(state, 1, assert.fail, (receipt, options) => opened.push([receipt.hostId, receipt.sessionId, options]));
    assert.deepEqual(opened, [[f.hostId, f.session.sessionId, undefined]]);
    assert.ok(row.bridge.every(r => r.method === 'dispatch/inspect' && r.args.dispatchId === task.dispatchId));
  };
}

export async function prepareCopy(f) {
  const body = '本次核对完毕';
  f.files.push({ name: '销售表.csv', text: '订单号,金额\n1,2\n' }, { name: '报告.txt', text: `结论：${body}。\n` });
  await f.seed('生成销售表和报告。允许核验本次交付的「销售表.csv」和「报告.txt」用于查重和提取结论。');
  await f.ask('查看本次交付的文件列表');
  const list = f.state()?.view;
  assert.deepEqual(list?.items?.map(item => item.label), f.files.map(file => file.name));
  f.store.work.shownView(list);
  return async (_, row) => {
    assert.equal(row.requests.find(x => x.method === 'bot/turn/send').args.workContext.viewRef, list.viewRef);
    assert.equal(row.model, 0);
    assert.ok(row.bridge.some(x => x.args.files?.purpose === 'conclusion'));
    const preview = f.lastPreview();
    assert.match(preview.instruction, /保留.*原件.*副本/);
    assert.match(preview.instruction, /结论/);
    assert.deepEqual(row.notices, [preview.previewId]);
    const history = await f.store.connection.rpc('bot/history', { threadId: f.threadId });
    const retained = JSON.stringify([history, f.model.calls, [...f.storage.map], f.active().messages, preview]);
    assert.ok(!retained.includes(body) && !retained.includes(list.viewRef));
  };
}

export async function preparePlan(f) {
  const peer = await f.connect(true, true);
  f.model.plan = [['bot_dsh_dispatch', { action: 'send_to_session', hostId: f.hostId,
    sessionId: f.session.sessionId, instruction: '修复首页' }]];
  const scope = f.store.privateDraftScope();
  f.drafts.edit(scope, '用普通派发，先执行修复首页，后续独立计划：检查打包');
  assert.equal(await f.drafts.send(scope), undefined);
  await waitFor(() => !f.active().inFlightRequest && !f.active().streaming);
  assert.ok(f.calls.find(c => c.method === 'bot/turn/send').args.workContext);
  const [card] = await f.pending(peer);
  assert.ok(card, '首项原卡');
  await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, true));
  await waitFor(() => f.db.prepare('SELECT count(*) n FROM coord_plan_item').get().n === 2);
  const { goalId } = f.db.prepare('SELECT goalId FROM coord_plan_item').get();
  assert.equal(f.active().context.coordPlan, true);
  await f.store.coord.refresh();
  await waitFor(() => f.store.coord.getSnapshot()?.goals.some(r => r.goal.goalId === goalId));
  const original = await f.store.coord.plan(goalId);
  assert.equal(original.items[0].delivery, 'accepted');
  assert.equal(original.items[1].delivery, 'prepared');
  assert.equal(original.items[1].label, '检查打包');
  f.store.coord.shownPlan(original);
  return async (_, row) => {
    assert.equal(row.requests.find(x => x.method === 'bot/turn/send').args.workContext.viewRef, goalId);
    assert.equal(row.entries.length, 1);
    const current = f.state();
    f.store.work.shownView(current.view);
    await f.store.openWorkEntry(current, 1, assert.fail);
    assert.equal(f.store.coord.getSnapshot().focusItemId, original.items[1].itemId);
    const again = await f.store.coord.plan(goalId);
    assert.equal(again.revision, original.revision);
    assert.equal(again.items[1].delivery, 'prepared');
    assert.equal(f.sends.length, 1);
  };
}

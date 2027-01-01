import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { handoffPhone } from './work-handoff-fixture.mjs';

function addPlan(f) {
  const { nodeId, accountId, botId, threadId, accountEpoch, botGrantEpoch, nodeEpoch } = f.scope;
  const sourceMessageId = randomUUID(), switchRevision = f.ledger.getDshDispatchSettings(botId, accountId).revision;
  const source = i => ({ nodeId, accountId, botId, threadId, spaceId: '', sourceMessageId, route: 'ordinary',
    requestId: `bot_${randomUUID().replaceAll('-', '')}`, auth: { accountEpoch, botGrantEpoch, nodeEpoch,
      hostId: f.hostId, grantEpoch: 5, sessionId: `plan_${i}`, workspaceId: 'ws', switchRevision } });
  const at = f.now - 1000;
  f.ledger.coord.createPlan([
    { source: source(1), label: '修复首页', fact: { revision: 0, at, kind: 'progress', summary: '正在修复首页', delivery: 'accepted', execution: 'running' } },
    { source: source(2), label: '检查打包', fact: { revision: 0, at, kind: 'progress', summary: '尚未受理', delivery: 'prepared' } },
  ], { title: '计划', maxPerBot: 100 });
}

for (const variant of ['唯一完成', '没有历史', '两件完成', '撤权', '配置换版', '假答复', '没有完成', '核实时已完成', '核实时只有会话忙', '出卡后又完成一件']) {
  test(`继续修改按原委托选会话，保留在跑项、待定预览和计划，${variant}`, async t => {
    const f = await handoffPhone(t);
    const first = await f.seed('生成全国表', { sessionId: 's1', running: variant === '没有完成' });
    const busy = await f.seed('打包', { running: true, sessionId: 's2' });
    const pending = await f.seed('核实发行清单', { pending: true });
    addPlan(f);
    if (variant === '两件完成') await f.seed('生成华东表', { sessionId: 's3' });
    if (variant !== '没有历史') {
      await f.ask('刚才做的是哪张表？', undefined, variant === '假答复' ? '华东表。' : '全国表。');
      assert.equal(f.terminal().text, variant === '假答复' ? '华东表。' : '全国表。');
    }
    if (variant === '撤权') t.mock.method(f.dshDispatch, 'canSee', () => false);
    if (variant === '配置换版') f.host.configRevision = 'd'.repeat(64);
    if (variant === '核实时已完成') f.sessions.get(busy.dispatchId).busy = false;
    if (variant === '核实时只有会话忙') f.sessions.get(busy.dispatchId).unverified = true;
    // Background observation advances its own revision without changing the plan or its decisions.
    const snapshot = () => ['* FROM dispatch_intent', '* FROM coord_plan_item', 'goalId,hold FROM coord_goal',
      `itemId,ordinal,json_extract(record,'$.execution'),json_extract(record,'$.delivery'),json_extract(record,'$.pending') FROM coord_item`,
      '* FROM private_decisions', '* FROM coord_operation'].map(fields => f.db.prepare(`SELECT ${fields} ORDER BY rowid`).all());
    const before = snapshot(), count = () => f.db.prepare('SELECT count(*) n FROM dispatch_preview').get().n;
    const start = f.bridge.length, prior = count(), model = f.model.calls.length;
    await f.ask('还是刚才那个，继续改，只修重复订单。');
    assert.equal(f.model.calls.length, model);
    assert.deepEqual(snapshot(), before);
    const calls = f.bridge.slice(start);
    assert.ok(calls.every(r => ['dispatch/catalog', 'dispatch/inspect', 'coord/observe'].includes(r.method)));
    assert.equal(f.db.prepare('SELECT state FROM dispatch_preview WHERE preview_id=?').get(pending.previewId).state, 'pending');
    if (!['唯一完成', '没有历史', '出卡后又完成一件'].includes(variant)) {
      assert.equal(count(), prior);
      assert.match(f.terminal().text, /哪项.*原会话.*版本/);
      return;
    }
    assert.equal(count(), prior + 1);
    const p = f.lastPreview();
    assert.equal(p.target.mode, 'continue');
    assert.equal(p.target.sessionId, 's1');
    assert.equal(p.catalog.configRevision, 'c'.repeat(64));
    assert.match(p.instruction, /保留其他要求。\n生成全国表\n本次限制：只修重复订单$/u);
    for (const task of [first, busy]) {
      const original = f.bridge.find(r => r.method === 'dispatch/send' && r.args.bound.dispatchId === task.dispatchId).args.bound;
      assert.ok(calls.some(({ method, args }) => method === 'dispatch/inspect' && args.dispatchId === task.dispatchId
        && args.attemptId === task.attemptId && args.sendRequestId === original.sendRequestId));
    }
    if (variant === '出卡后又完成一件') {
      await f.seed('生成华东表', { sessionId: 's3' });
      const source = f.ledger.dispatchConfig.getPreview(f.scope, p.previewId);
      assert.ok(source?.originalWork);
      await f.ask('有啥要我批的？');
      const state = f.state();
      assert.equal(state.view.items.length, 1);
      f.store.work.shownView(state.view);
      await f.store.openWorkEntry(state, 1, assert.fail);
      assert.equal(f.store.privateDispatch.getSnapshot().sheet.preview?.previewId, pending.previewId);
    }
  });
}

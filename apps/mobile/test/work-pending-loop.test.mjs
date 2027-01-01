import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coord, decision } from '../../../packages/bot-runtime/test/p4-fixture.mjs';
import { waitFor } from './support/bot-task-harness.mjs';
import { handoffPhone } from './work-handoff-fixture.mjs';

async function show(f, text, n) {
  const before = f.model.calls.length;
  assert.equal(await f.ask(text), undefined);
  const state = f.state();
  assert.equal(f.model.calls.length, before);
  assert.equal(state?.view?.items?.length, n, JSON.stringify(state));
  assert.ok(state.view.items.every(i => i.entryRef?.startsWith('we_')));
  assert.doesNotMatch(JSON.stringify(state), /ik_|cfm_|argsDigest/);
  f.store.work.shownView(state.view);
  return state;
}

test('普通原卡在另一连接可查，原题重验后才聚焦，拒绝后旧入口失效', async t => {
  const f = await handoffPhone(t, { ordinary: true }), peer = await f.connect();
  const card = await f.detach(peer);
  const state = await show(f, '上个手机没批的那笔普通派发还在吗？', 1);
  await f.store.openWorkEntry(state, 1, assert.fail);
  assert.equal(f.store.coord.getSnapshot().focusPending?.confirmId, card.confirmId);
  f.store.coord.closeOriginal();
  await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, false));
  await f.store.openWorkEntry(state, 1, assert.fail);
  assert.equal(f.store.coord.getSnapshot()?.focusPending, undefined);
  assert.equal(f.sends.length, 0);
});

test('同一原运行有审批和问题，只展示本人可办项，原卡撤销后拒绝跳转', async t => {
  const f = await handoffPhone(t, { ordinary: true }), peer = await f.connect();
  const card = await f.detach(peer);
  await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, true));
  await waitFor(() => f.reads.length > 0);
  const pair = ['approval', 'question'].map((kind, i) => ({ kind, interactionKey: `ik_${randomUUID()}`,
    revision: i + 3, createdAt: f.now, expiresAt: f.now + 10000 }));
  f.host.interactions = pair;
  for (const text of ['还有哪些任务需要我确认？', '有任务等我确认吗？', '有啥要我批的？', '还有什么等我批的吗？']) {
    const state = await show(f, text, 1);
    assert.match(JSON.stringify(state), /工作台审批/);
    assert.doesNotMatch(JSON.stringify(state), /工作台提问/);
  }
  const state = await show(f, '还有什么卡在我这儿？', 2);
  const index = state.view.items.findIndex(i => JSON.stringify(i).includes('工作台提问')) + 1;
  const opened = [];
  const open = () => f.store.openWorkEntry(state, index, assert.fail, (receipt, key) => opened.push([receipt.sessionId, key]));
  await open();
  assert.deepEqual(opened, [[f.session.sessionId, { interactionKey: pair[1].interactionKey }]]);
  f.host.interactions = [pair[0]];
  await open();
  assert.equal(opened.length, 1);
  f.host.offline = true;
  await f.ask('还有什么等我批的吗？');
  assert.equal(f.state()?.view?.coverage, 'partial');
  assert.equal(f.sends.length, 1);
  assert.ok(f.reads.every(r => r.requestId === f.sends[0].requestId));
});

test('配置预览原号重开，查询和点击都不消费原审批', async t => {
  const f = await handoffPhone(t);
  const card = await f.seed('核实签名', { pending: true });
  const state = await show(f, '有啥要我批的？', 1);
  await f.store.openWorkEntry(state, 1, assert.fail);
  assert.equal(f.store.privateDispatch.getSnapshot().sheet.preview?.previewId, card.previewId);
  assert.ok(!f.bridge.some(r => r.method === 'dispatch/send'));
});

const op = () => `op_${randomBytes(16).toString('base64url')}`;
test('指定运行只能回原工作台，换轮或错对象不跳转也不停止', async t => {
  const f = await handoffPhone(t);
  await f.seed('打包', { running: true });
  await f.ask('停掉正在跑的这一次发布，后面的计划别动。');
  assert.equal(f.state()?.view?.items?.[0]?.entryRef, undefined);
  await f.ask('停掉正在跑的这一次打包，后面的计划别动。');
  const state = f.state();
  assert.ok(state?.view?.items[0].entryRef);
  f.store.work.shownView(state.view);
  f.host.sessionBusy = false;
  let opened = false;
  await f.store.openWorkEntry(state, 1, assert.fail, () => { opened = true; });
  assert.equal(opened, false);
  assert.ok(!f.bridge.some(r => r.method.includes('stop')));
});

test('重做只经本人原卡，同号幂等，错号、改配、换号和二次提交不出站', async t => {
  const f = await handoffPhone(t);
  const first = await f.seed('生成全国表');
  await f.ask('按原配置重新做一遍全国表。');
  const p = f.lastPreview(), args = { previewId: p.previewId, confirmId: p.confirmId, expectedRevision: p.revision,
    bindingDigest: p.bindingDigest, choice: p.choice, scope: 'session', secondCheckConfirmed: true, operationId: op() };
  const sends = () => f.bridge.filter(r => r.method === 'dispatch/send');
  for (const bad of [{ confirmId: `cfm_${'0'.repeat(24)}` }, { choice: { ...p.choice, model: 'changed' } }, { expectedRevision: 2 }]) {
    await assert.rejects(f.rpc('confirm', { ...args, ...bad, operationId: op() }));
  }
  assert.equal(sends().length, 1);
  const { task } = await f.rpc('confirm', args);
  assert.equal(task.delivery, 'accepted');
  assert.notEqual(task.attemptId, first.attemptId);
  assert.equal((await f.rpc('confirm', args)).task.dispatchId, task.dispatchId);
  await assert.rejects(f.rpc('confirm', { ...args, operationId: op() }));
  assert.equal(sends().length, 2);
  assert.notEqual(sends()[0].args.bound.sendRequestId, sends()[1].args.bound.sendRequestId);
  assert.equal(f.bridge.filter(r => r.method === 'dispatch/open').length, 1);
});

for (const when of ['未展示', '展示后换版', '确认前换版', '同版确认']) test(`查重原件${when}，仅同版逐次批准可投递`, async t => {
  const f = await handoffPhone(t), name = '采购.csv', text = '订单号,金额\n001,80\n001,90\n';
  f.files.push({ name, text });
  await f.seed('生成采购表。允许核验本次交付的「采购.csv」用于查重。');
  const initial = f.lastPreview().previewId;
  const replace = () => writeFileSync(join(f.fileRoot(), name), text.replace('90', '91'));
  if (when !== '未展示') {
    await f.ask('查看本次交付的文件列表');
    f.store.work.shownView(f.state().view);
  }
  if (when === '展示后换版') replace();
  await f.ask('看看表格有没有问题，有重复就帮我改。');
  const p = f.lastPreview();
  if (['未展示', '展示后换版'].includes(when)) assert.equal(p.previewId, initial);
  else {
    assert.notEqual(p.previewId, initial);
    assert.match(p.instruction, /1 条重复记录/);
    const confirm = () => f.rpc('confirm', { previewId: p.previewId, confirmId: p.confirmId, expectedRevision: p.revision,
      bindingDigest: p.bindingDigest, choice: p.choice, scope: 'session', secondCheckConfirmed: true, operationId: op() });
    if (when === '确认前换版') { replace(); await assert.rejects(confirm()); }
    else assert.equal((await confirm()).task.delivery, 'accepted');
  }
  assert.equal(f.bridge.filter(r => r.method === 'dispatch/send').length, when === '同版确认' ? 2 : 1);
});

test('撤回、复合写及模型自提议均不能准备重做', async t => {
  const f = await handoffPhone(t);
  await f.seed('生成全国表');
  const id = f.lastPreview().previewId;
  await f.ask('能用原配置重做全国表吗？');
  for (const text of ['算了。', '可以。', '继续改，只修重复订单并提交。', '按原配置重做全国表，先别做。', '翻译「按原配置重做全国表」']) {
    await f.ask(text, undefined, '用原配置重做全国表吗？');
    assert.equal(f.lastPreview().previewId, id);
  }
  assert.equal(f.bridge.filter(r => r.method === 'dispatch/send').length, 1);
});

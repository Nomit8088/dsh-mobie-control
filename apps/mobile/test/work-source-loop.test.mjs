import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_WORK_READ } from '@dsh-mobile/protocol';
import { decision, coord } from '../../../packages/bot-runtime/test/p4-fixture.mjs';
import { phone } from './support/work-loop.mjs';
import { waitFor } from './support/bot-task-harness.mjs';

test('同一原委托经手机快查、节点直答和普通原文核实执行中，不补造具体步骤', async t => {
  const f = await phone(t, false), peer = await f.connect();
  f.model.plan = [['bot_dsh_dispatch', { action: 'send_to_session', sessionId: 's1', hostId: f.hostId, instruction: '修复表格适配' }]];
  const sent = await peer.rpc('bot/turn/send', { requestId: 'origin_table', threadId: f.threadId,
    text: '帮我把 Cetus 首页的表格适配修好。' });
  assert.ok(sent.ok);
  await f.terminal(peer, sent.value.turnId);
  const [card] = await f.pending(peer);
  assert.ok(card);
  await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, true));
  const db = f.ledger.coord, scope = { ...f.scope, spaceId: '', visible: () => true };
  const goal = db.list(scope, { threadId: f.threadId }, f.now).goals[0];
  await waitFor(() => db.items(scope, goal.goalId)[0].observation?.kind === 'running');
  const row = db.items(scope, goal.goalId)[0];
  assert.equal(row.requestId, f.sends[0].requestId);
  const routes = [];
  for (const text of ['刚刚让你安排的表格适配做完了吗？', '那个任务做完了吗？', '任务状态如何？', '请帮我查一下这项任务的状态。', '表格适配做得怎么样了？']) {
    const start = f.calls.length, n = f.model.calls.length, draft = f.store.privateDraftScope();
    f.model.plan = [[BOT_WORK_READ, { need: 'status', ...(text.includes('表格适配') && { hint: '表格适配' }) }]];
    f.model.reply = '已经搞定。';
    f.drafts.edit(draft, text);
    assert.equal(await f.drafts.send(draft), undefined);
    await waitFor(() => !f.active().streaming && !f.active().inFlightRequest);
    const calls = f.calls.slice(start), model = f.model.calls.length - n;
    const route = calls.at(-1).method === 'bot/work/lookup' ? '手机快查' : model ? '原文工具' : '节点直答';
    routes.push(route);
    const answer = route === '手机快查' ? f.display() : f.active().messages.at(-1).text;
    assert.match(answer, /正在执行|执行中|运行中/);
    assert.doesNotMatch(answer, /已经搞定|列宽|目标已完成|已核实整体完成/);
    assert.deepEqual(db.row(row.itemId), row);
    assert.equal(f.sends.length, 1);
    assert.ok(f.reads.every(r => r.requestId === row.requestId));
    t.diagnostic(JSON.stringify({ text, route, model, methods: calls.map(c => c.method), answer, sends: f.sends.length }));
  }
  assert.deepEqual(routes, ['手机快查', '手机快查', '节点直答', '节点直答', '原文工具']);
});

for (const lost of [false, true]) test(`普通派发经原卡一次批准，手机复核原号和本人委托（丢回执 ${lost}）`, async t => {
  const f = await phone(t, false);
  const peer = await f.connect();
  const card = await f.detach(peer);
  f.host.loseReceipt = lost;
  const result = await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, true));
  assert.equal(result.state, 'claimed');
  await waitFor(() => f.sends.length === 1);
  const db = f.ledger.coord;
  const view = { ...f.scope, spaceId:'', visible: () => true };
  const visible = () => db.list(view, { threadId: f.threadId }, f.now).goals[0];
  await waitFor(() => visible() && db.items(view, visible().goalId)[0].observation);
  const { sessionId, requestId } = f.sends[0];
  const initial = f.reads.length;
  const send = async (text, query) => {
    const scope = f.store.privateDraftScope();
    f.model.plan = query ? [[BOT_WORK_READ, query]] : [];
    f.model.reply = '任务已全部完成。';
    f.drafts.edit(scope, text);
    assert.equal(await f.drafts.send(scope), undefined);
    await waitFor(() => !f.active().inFlightRequest && !f.active().streaming);
    assert.equal(f.sends.length, 1);
    assert.equal(f.creates.length, 0);
    assert.equal(f.active().pendingConfirmations.length, 0);
    assert.ok(f.reads.every(r => r.requestId === requestId && r.sessionId === sessionId));
  };
  await send('那个任务做完了吗？');
  assert.equal(f.state()?.view.items?.[0]?.run, 'running', f.display());
  assert.ok(f.reads.length >= initial && initial > 0);
  if (!lost) {
    await send('首页做得怎么样了？', { need: 'status', hint: '首页' });
    assert.match(f.active().messages.at(-1).text, /正在执行/);
    assert.doesNotMatch(f.active().messages.at(-1).text, /全部完成|帮我把|bot_/);
  }
  f.host.requestId = `bot_${'e'.repeat(32)}`;
  const row = db.items(view, visible().goalId)[0];
  db.contact(row.itemId, row.revision, 'stale');
  await send('那个任务做完了吗？');
  assert.equal(f.state().view.items[0].run, 'unknown');
  assert.equal(f.state().view.items[0].goal, 'unverified');
  t.diagnostic(JSON.stringify({ lost, reads: f.reads.length, sends: f.sends.length, methods: f.calls.map(c => c.method) }));
});

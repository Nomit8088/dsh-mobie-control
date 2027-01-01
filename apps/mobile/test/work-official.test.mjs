import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { waitFor } from './support/bot-task-harness.mjs';
import { phone } from './support/work-loop.mjs';
import { handoffPhone } from './work-handoff-fixture.mjs';
import { coord, decision } from '../../../packages/bot-runtime/test/p4-fixture.mjs';
import { BOT_WORK_READ } from '@dsh-mobile/protocol';
import { PrivateDrafts } from '../src/chat/private-draft.ts';
import { mount } from './p5-loop-ui.mjs';

const lookup = 'bot/work/lookup', turn = 'bot/turn/send';
const yesterday = { need: 'recap', scope: 'visible', period: { basis: 'assigned', day: 'yesterday' } };

function source(f, threadId = f.threadId, grantEpoch = 5) {
  const { nodeId, botId, accountId } = f.scope;
  // A stable page requires no asynchronous follow observer. The changing-page case below mutates the ledger explicitly.
  return { nodeId, botId, accountId, threadId, spaceId: '', route: 'ordinary', sourceMessageId: randomUUID(), workFollow: 'quiet',
    requestId: `bot_${randomUUID().replaceAll('-', '')}`, auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, grantEpoch,
      switchRevision: f.ledger.getDshDispatchSettings(botId, accountId).revision, hostId: f.hostId, sessionId: 's1' } };
}

const accepted = at => ({ revision: 0, kind: 'progress', delivery: 'accepted', at, summary: '受理' });
function insert(f, title, at, threadId) {
  return f.ledger.coord.start(source(f, threadId), accepted(at), { title, maxPerBot: 100 });
}

function yesterdayNoon(f) {
  const date = new Date(f.now);
  date.setDate(date.getDate() - 1);
  return date.setHours(12, 0, 0, 0);
}

function plan(f, title, labels, hidden = false, at = f.now - 100) {
  return f.ledger.coord.createPlan(labels.map((label, i) => ({ label,
    source: source(f, f.threadId, hidden && i === 1 ? 4 : 5), fact: accepted(at) })), { title, maxPerBot: 100 });
}

for (const ordinary of [true, false]) test(`普通私聊明确派发带本机时区，原卡只创建一次，决定前不投递，普通卡=${ordinary}`, async t => {
  const f = await handoffPhone(t, { ordinary });
  f.model.plan = [['bot_dsh_dispatch', { action: 'send_to_session', sessionId: 's1', hostId: f.hostId, instruction: '修复首页' }]];
  const scope = f.store.privateDraftScope();
  f.drafts.edit(scope, ordinary ? '帮我用普通派发修复 Cetus 首页' : '帮我把 Cetus 首页改好');
  assert.equal(await f.drafts.send(scope), undefined);
  await waitFor(() => !f.active().inFlightRequest && !f.active().streaming);
  const sends = f.calls.filter(c => c.method === turn);
  assert.equal(sends.length, 1);
  assert.ok(sends[0].args.workContext?.timeZone);
  const cards = await f.store.connection.rpc('bot/dispatch/pending', { threadId: f.threadId });
  assert.equal(cards.items.length, Number(ordinary), f.active().messages.at(-1)?.text);
  assert.equal(f.db.prepare('SELECT count(*) n FROM dispatch_preview').get().n, Number(!ordinary), f.active().messages.at(-1)?.text);
  assert.ok(!f.bridge.some(c => ['dispatch/open', 'dispatch/send'].includes(c.method)));
  assert.equal(f.creates.length + f.sends.length, 0);
});

test('同题快查、节点直接答和原文查证只采用同一普通委托的结轮证据', async t => {
  const f = await phone(t, false);
  const id = insert(f, '核对月结', f.now - 200);
  assert.ok(f.ledger.coord.append(id, { at: f.now - 100, revision: 1, runId: randomUUID(), kind: 'closed',
    summary: '本轮结束', ended: true, observation: { kind: 'turn_end', sourceId: randomUUID(), revision: 1, verifiedAt: f.now } }));
  const original = f.ledger.coord.row(id);
  await f.send('那个任务做完了吗？');
  assert.match(f.display(), /核对月结.*本轮已结束.*目标完成情况待核实/s);
  const view = f.state().view;
  assert.equal(view.items[0].entryRef, original.goalId);
  assert.equal(view.requestId, f.calls[0].args.requestId);
  await f.send('任务状态如何？');
  const direct = f.active().messages.at(-1).text;
  assert.equal(f.model.calls.length, 0);
  const text = '月结弄好了没？';
  await f.send(text, { need: 'status', hint: '月结' }, '已全部交付。');
  assert.equal(f.calls.at(-1).args.text, text);
  assert.deepEqual(f.calls.map(c => c.method), [lookup, turn, turn]);
  assert.ok(f.model.calls.length);
  assert.match(direct, /核对月结.*本轮已结束.*整体完成情况未核实/s);
  assert.equal(f.active().messages.at(-1).text, direct);
  assert.deepEqual(f.ledger.coord.row(id), original);
  assert.equal(view.coverage, 'complete');
});

test('同题普通计划逐项列出，失权成员所在整个目标不出现在卡片或总数', async t => {
  const f = await phone(t, false);
  const { itemIds } = plan(f, '客户回访', ['汇总意见', '校对名单']);
  const hidden = plan(f, '内部调查', ['调查甲', '调查乙'], true);
  // A first coord/get changes both items from accepted to running. Publish the list after that transition.
  await f.store.coord.refresh();
  await f.send('列一下本话题的所有工作。', { need: 'recap' });
  const shown = f.display();
  const view = f.state().view;
  assert.equal(view.outcome, 'found');
  assert.equal(view.items.length, itemIds.length);
  assert.equal(new Set(view.items.map(i => i.ref)).size, itemIds.length);
  assert.match(shown, /汇总意见/);
  assert.match(shown, /校对名单/);
  assert.doesNotMatch(JSON.stringify([shown, f.frames, f.model.calls]), /内部调查|调查甲|调查乙/);
  assert.ok(!JSON.stringify(view).includes(hidden.goalId));
  assert.equal(view.count, undefined, '两个独立子项来自同一委托，不能按行数给出委托总数');
  assert.doesNotMatch(shown, /共 \d+ 项/);
  await f.server.enforcePolicyNow();
  await f.send('第二项');
  assert.equal(f.calls.at(-1).args.viewRef, view.viewRef);
  assert.equal(f.calls.at(-1).args.ordinal, 2);
  assert.deepEqual(f.state().view.items.map(i => i.label), [view.items[1].label]);
});

// Render the actual row with the screen callbacks and the signed sender's drafts.
const WorkView = mount({ renderer: {
  configure() {},
  react: () => ({ useRef: current => ({ current }), useState: value => [value, () => {}], useLayoutEffect: fn => fn() }),
  load: load => load('ui/codex/WorkView').WorkView,
} });
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
function askRow(f, ordinal, originalUnavailable = false) {
  const screen = f.ui.render();
  const editor = screen.find(n => n.type === 'PrivateComposer').props;
  editor.drafts.fillWorkAsk = f.drafts.fillWorkAsk.bind(f.drafts);
  const view = screen.find(n => n.type === 'WorkView').props;
  if (originalUnavailable) view.canOpen = () => false;
  f.ui.press(nodes(WorkView(view)), new RegExp(`^追问 ${ordinal}\\.`));
}

test('追问单项详情的第一行绑定当前视图，编辑后仍查原目标，口语第二项仍按原列表', async t => {
  const f = await phone(t);
  f.record('汇总意见');
  f.record('校对名单');
  await f.send('列出全部工作。', { need: 'recap' });
  const scope = f.store.privateDraftScope(), list = f.state().view;
  assert.equal(f.drafts.fillWorkAsk(scope, f.state(), 1), false, '未显示的视图不提供序号');
  askRow(f, 2);
  assert.equal(f.drafts.current().text, '第 2 项现在怎么样了？');
  assert.equal(await f.drafts.send(scope), undefined);
  assert.equal(f.drafts.current().workAsk, undefined);
  assert.equal(f.calls.at(-1).args.ordinal, 2);
  const detail = f.state().view;
  assert.notEqual(detail.viewRef, list.viewRef);
  assert.equal(detail.items[0].label, list.items[1].label);
  askRow(f, 1);
  assert.equal(f.drafts.current().text, '第 1 项现在怎么样了？');
  f.drafts.edit(scope, '这项现在卡在哪里？');
  assert.equal(await f.drafts.send(scope), undefined);
  const { method, args } = f.calls.at(-1);
  assert.deepEqual([method, args.viewRef, args.ordinal, args.query.need], [lookup, detail.viewRef, 1, 'blocker']);
  assert.equal(f.state().view.items[0].label, list.items[1].label);
  assert.doesNotMatch(JSON.stringify([f.active().messages, [...f.storage.map]]), /这项现在卡在哪里|第 2 项现在怎么样了|校对名单|汇总意见/);
  f.display();
  await f.send('第二项');
  assert.equal(f.calls.at(-1).args.viewRef, list.viewRef);
  assert.equal(f.calls.at(-1).args.ordinal, 2);
});

test('追问不覆盖草稿，改问其他来源或序号不发，清空后恢复普通输入', async t => {
  const f = await phone(t, false);
  plan(f, '客户回访', ['汇总意见', '校对名单']);
  await f.store.coord.refresh();
  await f.send('列出全部工作。', { need: 'recap' });
  const scope = f.store.privateDraftScope(), calls = f.calls.length;
  f.drafts.edit(scope, '保留原稿');
  askRow(f, 1, true);
  assert.equal(f.drafts.current().text, '保留原稿');
  assert.equal(f.drafts.current().workAsk, undefined);
  f.drafts.edit(scope, '');
  askRow(f, 2, true);
  const other = f.state().view.items[0].label.match(/汇总意见|校对名单/)[0];
  for (const text of ['@另一个Bot 第二项进展如何？', '第 1 项现在怎么样了？', '第 2 项重新提交', `那个${other}进度如何？`]) {
    f.drafts.edit(scope, text);
    assert.match(await f.drafts.send(scope), /重新选择/);
    assert.equal(f.drafts.current().text, text);
    assert.equal(f.calls.length, calls);
  }
  f.drafts.edit(scope, '');
  assert.equal(f.drafts.current().workAsk, undefined);
  await f.send('第一项');
  assert.equal(f.calls.at(-1).args.ordinal, 1);
});

test('追问后续页、关闭和撤权都要求重选，不透传原文或错查同号新记录', async t => {
  const f = await phone(t, false);
  batch(f);
  await f.send('昨天派发的任务做完了几项？');
  const scope = f.store.privateDraftScope();
  for (const reason of ['next', 'dismiss', 'revoked']) {
    const previous = f.state();
    askRow(f, 2, true);
    if (reason === 'next') await next(f, yesterday);
    if (reason === 'dismiss') f.store.work.clear();
    if (reason === 'revoked') { f.toggleOff(); await waitFor(() => !f.state()); }
    const calls = f.calls.length;
    assert.match(await f.drafts.send(scope), /重新选择/);
    assert.equal(f.calls.length, calls);
    f.drafts.edit(scope, '');
    assert.equal(f.drafts.fillWorkAsk(scope, previous, 1), false);
    if (reason === 'dismiss') await f.send('昨天派发的任务做完了几项？');
  }
});

test('追问不跨话题、页面卸载或重挂，切回原话题不再按旧序号查找', async t => {
  const f = await phone(t, false);
  plan(f, '客户回访', ['汇总意见', '校对名单']);
  await f.store.coord.refresh();
  const other = f.ledger.threads.createThread(f.scope.botId, f.scope.accountId, randomUUID()).threadId;
  await f.send('列出全部工作。', { need: 'recap' });
  const scope = f.store.privateDraftScope();
  askRow(f, 2, true);
  const route = new PrivateDrafts(f.store, {}, 'route');
  const close = route.mount();
  assert.equal(route.fillWorkAsk(scope, f.state(), 1), true);
  close();
  const restored = new PrivateDrafts(f.store, {}, 'route');
  t.after(restored.mount());
  assert.equal(restored.hasContent(), false);
  const calls = f.calls.length;
  assert.ok(await f.store.selectThread(other));
  assert.equal(f.drafts.hasContent(), false);
  assert.ok(await f.store.selectThread(f.threadId));
  assert.match(await f.drafts.send(scope), /重新选择/);
  assert.equal(f.calls.length, calls);
});

test('追问准备期间清空后再编辑，不发旧请求也不冲掉新草稿', async t => {
  const f = await phone(t);
  f.record('汇总意见');
  await f.send('列出全部工作。', { need: 'recap' });
  const scope = f.store.privateDraftScope(), calls = f.calls.length;
  askRow(f, 1);
  const sending = f.drafts.send(scope);
  f.drafts.edit(scope, '');
  f.drafts.edit(scope, '新提问');
  assert.match(await sending, /重新选择/);
  assert.equal(f.calls.length, calls);
  assert.equal(f.drafts.current().text, '新提问');
  assert.equal(f.drafts.current().workAsk, undefined);
});

test('委托日与活动日按手机时区分别过滤，今天才更新的旧委托不算今天新增', async t => {
  const f = await phone(t, false);
  const id = insert(f, '旧委托', yesterdayNoon(f));
  assert.ok(f.ledger.coord.append(id, { revision: 1, kind: 'progress', at: f.now, summary: '更新进度' }));
  insert(f, '新委托', f.now);
  await f.send('今天交代的工作有哪些？', { need: 'recap', period: { basis: 'assigned', day: 'today' } });
  assert.match(f.display(), /新委托/);
  assert.doesNotMatch(f.display(), /旧委托/);
  await f.send('今天有进展的工作有哪些？', { need: 'recap', period: { basis: 'activity', day: 'today' } });
  assert.match(f.display(), /新委托/);
  assert.match(f.display(), /旧委托/);
  assert.ok(f.calls.every(c => c.method === turn && c.args.workContext.timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone));
});

// Populate the ordinary ledger. A final reference alone does not prove a verified delivery.
function batch(f, tailThread = f.threadId) {
  const rows = [];
  for (let i = 1; i <= 51; i++) {
    const title = i === 51 ? '月结' : `日常工作 ${i}`;
    const at = yesterdayNoon(f) - i * 10;
    const id = insert(f, title, at, i === 51 ? tailThread : f.threadId);
    if (i <= 30 || i === 51) assert.ok(f.ledger.coord.append(id, { revision: 1, kind: 'final', at: at + 1,
      runId: randomUUID(), execution: 'succeeded', evidenceRef: randomUUID(), summary: '收到结算引用' }));
    rows.push(f.ledger.coord.row(id).goalId);
  }
  return rows;
}

async function next(f, query) {
  const previous = f.state().view, length = f.calls.length;
  assert.ok(previous.nextCursor);
  const buttons = f.ui.view('WorkView');
  f.ui.press(buttons, /^下一页$/);
  f.ui.press(buttons, /^下一页$/);
  assert.notEqual(f.state()?.view, previous, '点击应开始续页并使旧按钮失效');
  await waitFor(() => f.state()?.view?.phase === 'final');
  assert.equal(f.calls.length, length + 1);
  const { method, args } = f.calls.at(-1);
  assert.equal(method, lookup);
  assert.equal(args.threadId, previous.threadId);
  assert.equal(args.timeZone, f.calls[0].args.workContext?.timeZone ?? f.calls[0].args.timeZone);
  assert.equal(args.ordinal, undefined);
  assert.equal(args.viewRef, undefined);
  assert.deepEqual(args.query, { ...query, cursor: previous.nextCursor });
  assert.equal(f.state().view.requestId, args.requestId);
  assert.equal(new Set(f.calls.map(c => c.args.requestId)).size, f.calls.length);
}

async function allPages(f, expected, query) {
  const ids = [];
  for (let offset = 0; offset < expected.length; offset += 20) {
    if (offset) await next(f, query);
    const view = f.state().view;
    const summary = f.ui.view('WorkView');
    assert.equal(summary.filter(n => /^(追问|查看原记录) \d+\./.test(n.props.accessibilityLabel)).length, Math.min(3, view.items.length));
    f.ui.press(summary, /^查看全部查询结果$/);
    const shown = f.display();
    assert.equal(view.outcome, 'found', JSON.stringify({offset, calls:f.calls.map(c=>c.args.query),frames:f.frames.map(v=>[v.phase,v.outcome,v.items?.length])}));
    assert.equal(view.coverage, 'partial');
    assert.equal(view.count, undefined);
    assert.doesNotMatch(shown, /目标已完成|共 \d+ 项|内部调查|调查甲|调查乙/);
    assert.equal(view.items.length, Math.min(20, expected.length - offset));
    for (const item of view.items) {
      assert.ok(shown.includes(item.label));
      ids.push(item.entryRef);
    }
    assert.equal(!!view.nextCursor, ids.length < expected.length);
  }
  assert.deepEqual(ids, expected);
  assert.equal(new Set(ids).size, expected.length);
  assert.doesNotMatch(f.display(), /下一页/);
  assert.equal(f.sends.length + f.creates.length, 0);
}

test('S069 昨日快查沿原条件读全 51 项，隐藏失权目标，不以裸引用统计完成', async t => {
  const f = await phone(t, false), rows = batch(f);
  plan(f, '内部调查', ['调查甲', '调查乙'], true, yesterdayNoon(f));
  await f.send('昨天派发的任务做完了几项？');
  assert.deepEqual(f.calls[0].args.query, yesterday);
  const first = f.display();
  await allPages(f, rows, yesterday);
  assert.match(first, /51\s*项.*\b0\s*项有完成证据/s);
  assert.equal(f.model.calls.length, 0);
});

test('S070 原文按昨日活动找到末页月结，未查证的最终引用不能证明整体完成', async t => {
  const f = await phone(t, false);
  batch(f);
  const text = '昨天的月结搞定了吧？';
  await f.send(text, { need: 'status', hint: '月结', period: { basis: 'activity', day: 'yesterday' } }, '已全部完成。');
  assert.deepEqual(f.calls.map(c => [c.method, c.args.text]), [[turn, text]]);
  const answer = f.active().messages.at(-1).text;
  assert.match(answer, /月结.*未核实/s);
  assert.doesNotMatch(answer, /已全部完成|已核实整体完成|日常工作/);
});

test('S071 原文列表缺少末页时废弃旧游标，重新查证 50 项，续页不重发原文', async t => {
  const f = await phone(t, false);
  const { botId, accountId } = f.scope;
  const tail = f.ledger.threads.createThread(botId, accountId, randomUUID()).threadId;
  const rows = batch(f, tail);
  const text = '昨天交代的那些活儿一共搞定多少件了？';
  await f.send(text, yesterday);
  assert.equal(f.calls[0].method, turn);
  const resume = { need: 'recap' };
  await next(f, resume);
  assert.deepEqual(f.state().view.items.map(i => i.entryRef), rows.slice(20, 40));
  f.ledger.coord.beginErase(botId, accountId, tail);
  await next(f, resume);
  assert.equal(f.state().view.outcome, 'unavailable');
  assert.doesNotMatch(f.display(), /日常工作|月结|共 \d+ 项/);
  await f.send(text, yesterday);
  const first = f.display();
  await allPages(f, rows.slice(0, 50), resume);
  assert.match(first, /50\s*项.*\b0\s*项有完成证据/s);
  assert.deepEqual(f.calls.filter(c => c.method === turn).map(c => c.args.text), [text, text]);
  assert.doesNotMatch(JSON.stringify([f.active().messages, f.model.calls, [...f.storage.map]]), /日常工作|月结/);
});

test('未命中的同题快查交回原文一次，续页沿用节点核定的跨题筛选条件', async t => {
  const f = await phone(t, false);
  const other = f.ledger.threads.createThread(f.scope.botId, f.scope.accountId, randomUUID()).threadId;
  const ids = [];
  for (let i = 1; i <= 21; i++) {
    const id = insert(f, `巡检 ${i}`, f.now - i, other);
    ids.push(f.ledger.coord.row(id).goalId);
  }
  insert(f, '排除条目', f.now - 22, other);
  const text = '巡检任务进度如何？';
  await f.send(text, { need: 'recap', scope: 'visible', hint: '巡检' });
  assert.deepEqual(f.calls.map(c => c.method), [lookup, turn]);
  assert.equal(f.calls[0].args.query.need, 'status');
  assert.equal(f.calls[1].args.text, text);
  await allPages(f, ids, { need: 'recap' });
  assert.doesNotMatch(JSON.stringify([f.active().messages, f.model.calls, [...f.storage.map]]), /排除条目|巡检 21/);
});

test('普通原卡投递后后台跟进更新原号，旧页失效，主动重查沿新快照翻页且不重投', async t => {
  const f = await phone(t, false), peer = await f.connect();
  const card = await f.detach(peer), db = f.ledger.coord;
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  f.host.holdObserve = () => gate.promise;
  assert.equal((await coord(peer, 'bot/dispatch/decide', decision(f.threadId, card, true))).state, 'claimed');
  await waitFor(() => f.reads.length > 0);
  const { requestId, sessionId } = f.sends[0];
  const live = db.following(f.scope).find(r => r.requestId === requestId);
  assert.ok(live && !live.workFollow && !live.observation);
  const ids = [db.row(live.itemId).goalId];
  for (let i = 1; i <= 20; i++) {
    const at = f.now - i * 10;
    const id = db.start({ ...source(f), workFollow: undefined }, accepted(at), { title: `此前委托 ${i}`, maxPerBot: 100 });
    assert.ok(db.append(id, { revision: 1, kind: 'closed', at: at + 1, ended: true, summary: '历史轮次结束',
      runId: randomUUID(), observation: { kind: 'turn_end', sourceId: randomUUID(), revision: 1, verifiedAt: at + 1 } }));
    ids.push(db.row(id).goalId);
  }
  const ask = async () => {
    const scope = f.store.privateDraftScope();
    f.model.plan = [[BOT_WORK_READ, { need: 'recap', scope: 'visible' }]];
    f.drafts.edit(scope, '列出我交代过的所有工作。');
    assert.equal(await f.drafts.send(scope), undefined);
    await waitFor(() => !f.active().inFlightRequest && !f.active().streaming && !!f.state()?.view?.nextCursor);
    assert.deepEqual(f.state().view.items.map(r => r.entryRef), ids.slice(0, 20));
    return f.state().view.nextCursor;
  };
  const old = await ask();
  gate.resolve();
  await waitFor(() => db.row(live.itemId).observation?.kind === 'running');
  if (f.state()?.view?.nextCursor) {
    await next(f, { need: 'recap' });
    assert.equal(f.state().view.outcome, 'unavailable');
  } else assert.ok(f.frames.some(v => v.phase === 'clear'));
  assert.notEqual(await ask(), old);
  assert.equal(f.state().view.items[0].run, 'running');
  await next(f, { need: 'recap' });
  assert.deepEqual(f.state().view.items.map(r => r.entryRef), ids.slice(20));
  assert.equal(f.state().view.nextCursor, undefined);
  assert.ok(f.reads.every(r => r.requestId === requestId && r.sessionId === sessionId));
  assert.equal(f.sends.length, 1);
  assert.equal(f.creates.length, 0);
  t.diagnostic(JSON.stringify({ sends: f.sends.length, reads: f.reads.length, methods: f.calls.map(c => c.method) }));
});

test('手机续页前撤销电脑授权，旧按钮不发请求且临时列表消失', async t => {
  const f = await phone(t, false);
  for (let i = 0; i < 21; i++) insert(f, `未公开条目 ${i}`, yesterdayNoon(f));
  await f.send('昨天交代的任务完成了几项？');
  const buttons = f.ui.view('WorkView');
  assert.ok(f.state().view.nextCursor);
  f.toggleOff();
  await waitFor(() => !f.state());
  f.ui.press(buttons, /^下一页$/);
  assert.equal(f.state(), null);
  assert.equal(f.calls.length, 1);
  assert.doesNotMatch(JSON.stringify([f.active().messages, [...f.storage.map]]), /未公开条目/);
});

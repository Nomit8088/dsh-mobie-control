import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import * as p from '@dsh-mobile/protocol';
import { phone, sales } from './support/work-loop.mjs';
import { createTaskHarness, waitFor } from './support/bot-task-harness.mjs';
import { PrivateDrafts } from '../src/chat/private-draft.ts';
import { mount } from './p5-loop-ui.mjs';

const tables = async f => {
  const rows = sales(f);
  await f.send('昨天那份销售表呢？', { need: 'artifact', hint: '销售表', period: { basis: 'assigned', day: 'yesterday' } });
  assert.match(f.display(), /Mac · 华东销售表.*Windows · 全国销售表/s);
  assert.equal(f.state().view.outcome, 'choose');
  assert.equal(f.inspections.length, 0);
  const list = f.state().view.viewRef;
  f.rows.reverse();
  return { ...rows, list };
};

const status = {need:'status'};
const across = {scope:'visible'};
const otherThread = f => f.ledger.threads.createThread(f.scope.botId, f.scope.accountId, randomUUID()).threadId;

test('双机同名表先选第二项，来源刷新、现在呢、发我看看均不改投', async t => {
  const f = await phone(t);
  const { national, list } = await tables(f);
  await f.send('第二个');
  assert.match(f.display(), /全国销售表.*正在查重/s);
  assert.equal(f.calls.at(-1).args.viewRef, list);
  assert.equal(f.calls.at(-1).args.ordinal, 2);
  await f.send('现在呢？');
  assert.match(f.display(), /全国销售表/);
  await f.send('发我看看');
  assert.match(f.display(), /文件待核实/);
  assert.deepEqual(f.inspections.map(row => row.originalId), Array(3).fill(national.binding.originalId));
  assert.deepEqual(f.calls.map(c => c.method), ['bot/turn/send', ...Array(3).fill('bot/work/lookup')]);
});

for (const [id, words, query, expected] of [
  ['S001','刚才那个做完没？',{...status, hint:'报表'},/报表.*核对金额/s],
  ['S002','我最后交代的那件呢？',status,/安卓包.*签名待本人确认/s],
  ['S003','那个好了没，测试那边又催了。',{need:'blocker', hint:'安卓包'},/安卓包.*签名待本人确认/s],
  ['S004','是不是刚有一个搞定了？',{...status, period:{basis:'finished',day:'today'}},/首页.*目标已完成/s],
]) test(`${id} 三个获权话题，只在发起界面展示`, async t => {
  const f = await phone(t);
  await f.send('给测试的是安卓包。现在回到报表，接着聊一下。', null, '好，接着聊报表。');
  const a = f.record('报表 DEVICE_ONLY',0,otherThread(f)), b = f.record('首页 DEVICE_ONLY',0,otherThread(f));
  const c = f.record('安卓包 DEVICE_ONLY',1,otherThread(f));
  a.assignedAt -= 1200000; b.assignedAt -= 600000;
  a.events.push(f.event(a,'run',{state:'running'}), f.event(a,'step',{text:'正在核对金额'}));
  f.finish(b);
  c.pending = true;
  c.events.push(f.event(c,'approval',{ owner:c.binding.accountId, open:true, revision:c.sequence, label:'签名', cardId:randomUUID(), expiresAt:f.now+50000 }));
  f.rows.unshift(f.rows.splice(1,1)[0]);
  await f.send(words, {...query,...across});
  assert.match(f.display(), expected);
  assert.equal(f.state().view.items.length, 1);
  if (query.need === 'blocker') assert.ok(f.state().view.items[0].entryRef);
  assert.deepEqual(f.inspections, []);
  const history = await f.store.connection.rpc('bot/history', {threadId:f.threadId});
  assert.doesNotMatch(JSON.stringify([history,f.model.calls,f.active(),[...f.storage.map]]), /DEVICE_ONLY|正在核对金额|签名待本人确认/);
  assert.equal(f.frames.length,1);
  f.store.setForeground(false); assert.equal(f.state(),null);
});

test('S009 同名不猜，界面按原位选择', async t => {
  const f = await phone(t);
  const {list} = await tables(f);
  f.ui.press(f.ui.view('WorkView'), /Windows/);
  await waitFor(() => f.state()?.view?.outcome === 'found');
  assert.match(f.display(), /全国销售表.*查重/s);
  assert.equal(f.calls.at(-1).args.viewRef, list);
});

test('S010 刷新后第二项仍为原 Windows 全国表，纠正后按新选择查', async t => {
  const f = await phone(t);
  const {list} = await tables(f);
  await f.send('我说的是第二个，做完没？');
  assert.match(f.display(),/全国销售表.*正在查重/s);
  assert.equal(f.calls.at(-1).args.viewRef,list);
  await f.send('不对，我说的是第一项');
  assert.match(f.display(),/华东销售表/);
  assert.equal(f.calls.at(-1).args.ordinal,1);
});

test('S011 另一台由原记录关系确定，仅 App 文件卡，正文须同版实读', async t => {
  const f = await phone(t);
  const {east, list, file} = await tables(f);
  await f.send('第二个的另一台电脑上那份呢？',{need:'artifact'});
  assert.deepEqual(f.inspections,[east.binding]);
  assert.equal(f.calls.at(-1).args.workContext.viewRef, list);
  assert.match(f.display(),/华东销售表.*文件可打开/s);
  assert.doesNotMatch(f.display(), /128 万/);
  await f.send('里面写了什么？');
  assert.match(f.display(), /华东总额 128 万/);
  assert.doesNotMatch(JSON.stringify([f.model.calls,f.active(),[...f.storage.map]]), /华东总额/);
  file.version = 'v2';
  await f.send('发我看看');
  assert.match(f.display(), /重新选择|核实/);
  assert.doesNotMatch(f.display(), /文件可打开|128 万/);
});

test('S012 明示昨天而工具漏传日期时，不能认领任何一天的同名记录', async t => {
  const f = await phone(t);
  const { national, file } = await tables(f);
  f.ui.press(f.ui.view('WorkView'), /^关闭$/);
  national.events.push(f.event(national,'declared',{file:{...file}}));
  f.record('今天的销售表').assignedAt = f.now;
  const before = f.frames.length;
  await f.send('再列一下昨天的销售表。',{need:'artifact',hint:'销售表'});
  assert.equal(f.state()?.view, undefined);
  assert.equal(f.frames.length, before);
  assert.deepEqual(f.inspections, []);
  const reply = f.active().messages.findLast(m => m.role === 'assistant').text;
  assert.match(reply, /还没有核实这段时间的记录.*补充日期/);
  assert.doesNotMatch(reply, /全国销售表|华东销售表|今天的销售表/);
});

test('S012 原列表清除，仅有倒序新列表时重新列选，不按新顺序猜', async t => {
  const f = await phone(t);
  const {list, national, file} = await tables(f);
  f.ui.press(f.ui.view('WorkView'), /^关闭$/);
  await f.send('刚才列表里第二份还有吗？');
  assert.match(f.display(),/重新选择/);
  assert.equal(f.calls.length,1); assert.deepEqual(f.inspections,[]);
  national.events.push(f.event(national,'declared',{file:{...file}}));
  f.record('今天的销售表').assignedAt = f.now;
  await f.send('再列一下昨天的销售表。',{need:'artifact',hint:'销售表',period:{basis:'assigned',day:'yesterday'}});
  assert.doesNotMatch(f.display(), /今天的销售表/);
  assert.match(f.display(), /Windows · 全国销售表.*Mac · 华东销售表/s);
  const next = f.state().view.viewRef;
  assert.notEqual(next,list);
  await f.send('刚才列表里第二份还有吗？');
  assert.match(f.display(), /重新选择.*Windows · 全国销售表.*Mac · 华东销售表/s);
  assert.equal(f.state().view.viewRef,next);
  assert.equal(f.calls.length,2); assert.deepEqual(f.inspections,[]);
});

test('S065 第1秒两件完成，第5秒先答，第8秒另一台超时，原位补齐', async t => {
  const clock = virtualClock();
  const f = await phone(t, true, clock.schedule);
  f.finish(f.record('报表')); f.finish(f.record('首页'));
  const win = f.record('打包',1); win.events.push(f.event(win,'run',{state:'running'}));
  const slow = Promise.withResolvers();
  f.source.inspect = async b => {
    if (!f.inspections.length) f.advance(1000);
    f.inspections.push(b);
    if (b.hostId === win.binding.hostId) { await slow.promise; f.advance(7000); throw new p.BotError('turn/timeout'); }
    return [];
  };
  const done = f.send('昨天交代的三件事都完了没？',{need:'recap',period:{basis:'assigned',day:'yesterday'}});
  await waitFor(() => f.frames[0]?.phase === 'partial');
  clock(1000); assert.equal(f.state(),null);
  clock(2500); assert.match(f.display(),/正在核对/);
  clock(5000); assert.equal(f.display().match(/目标已完成/g).length,2);
  const partial = f.state().view;
  clock(8000); slow.resolve(); await done;
  assert.equal(partial.viewRef, f.state().view.viewRef);
  assert.match(f.display(),/范围未查全.*打包.*待核实/s);
  assert.doesNotMatch(f.display(),/离线|共 3 项/);
  assert.equal(f.ui.render().filter(n=>n.type==='WorkView').length,1);
});

test('S098 最新清单结束不推断整体或文件',async t=>{
  const f = await phone(t);
  const a = f.record('回归'), b = f.record('回归'); f.finish(a);
  b.binding.originalId = a.binding.originalId; b.binding.requirement = 2;
  b.events.push(f.event(b,'run',{state:'ended'}),f.event(b,'checklist',{passed:4,total:4,truncated:false}));
  await f.send('最新这轮的清单真的都过了吗？',status);
  assert.deepEqual(f.inspections,[b.binding]);
  assert.match(f.active().messages.at(-1).text,/清单已全部通过.*整体完成情况未核实.*交付文件未核实/);
});

test('S107 否定后保留原流程，零卡零执行',async t=>{
  const f = await phone(t,false);
  await f.send('先说说打包失败怎么办。',null,'需要重打吗？');
  await f.send('我就问问，不用执行。',null,'好，先不执行。');
  assert.match(f.active().messages.at(-1).text,/不执行/);
  assert.deepEqual(f.active().pendingConfirmations,[]);
  assert.equal(f.state(),null);
});

function insertGoal(f,title,threadId,delivery = 'accepted') {
  const {nodeId,botId,accountId} = f.scope, requestId = `bot_${randomUUID().replaceAll('-','')}`;
  f.ledger.coord.start({nodeId,botId,accountId,threadId,spaceId:'',route:'ordinary',sourceMessageId:randomUUID(),requestId,
    auth:{accountEpoch:1,nodeEpoch:1,botGrantEpoch:1,grantEpoch:5,switchRevision:f.ledger.getDshDispatchSettings(botId,accountId).revision,
      hostId:f.hostId,sessionId:'s1'}}, {revision:0,kind:delivery==='unknown'?'failure':'progress',delivery,at:f.now-200,summary:'原请求'},
    {title,maxPerBot:100});
  return requestId;
}

test('S128 已出站回执未知只查原号，不再提交',async t=>{
  const f = await phone(t,false);
  const original = insertGoal(f,'首页',f.threadId,'unknown');
  f.host.offline = true;
  await f.send('刚才没反应，再点一遍提交吧。');
  assert.match(f.active().messages.at(-1).text,/仍需核实.*未重新提交/);
  assert.equal(f.model.calls.length,0);
  assert.ok(f.reads.some(r => r.requestId === original));
  assert.equal(f.active().pendingConfirmations.length,0);
});

for (const [text, previous, verify] of [
  ['我就问问，不用执行。', true], ['不用停，保持现在这样。'],
  ['再打一次……算了先别打。'], ['别帮我批，卡留着。'], ['请只读原号确认，不要再提交。', false, true],
]) test(`未执行时本轮、历史和订阅均不能采信无依据的交付声明 ${text}`, async t => {
  const f = await phone(t, false);
  if (previous) await f.send('先说说打包失败怎么办。', null, '需要重打吗？');
  const original = verify && insertGoal(f, '首页', f.threadId, 'unknown');
  f.host.offline = true;
  const fabrication = '已经修好首页，已交付最终文件，任务全部完成。';
  await f.send(text, null, fabrication);
  const current = f.active().messages.at(-1).text;
  const history = await f.store.connection.rpc('bot/history', { threadId: f.threadId });
  const readsBeforePeer = f.reads.map(row => row.requestId);
  const peer = await f.connect();
  const sub = await peer.rpc('bot/turn/subscribe', { threadId: f.threadId, afterSeq: 0 });
  assert.ok(sub.value.replayed > 0);
  const replay = await peer.waitForFrame(frame => frame.t === 'bot/turn/terminal' && frame.turnId === sub.value.turnId);
  const cards = await f.pending(peer);
  t.diagnostic(JSON.stringify({ text, current, history: history.items.at(-1)?.text, replay: replay.text,
    cards: cards.length + f.active().pendingConfirmations.length, writes: f.creates.length + f.sends.length, readsBeforePeer: readsBeforePeer.length, reads: f.reads.length }));
  assert.equal(cards.length + f.active().pendingConfirmations.length, 0);
  assert.doesNotMatch(JSON.stringify([f.active().messages, history, peer.frames, [...f.storage.map]]), /修好首页|交付最终文件|任务全部完成/);
  assert.match(current, verify ? /核实/ : /不执行|未执行/);
  if (verify) assert.deepEqual(readsBeforePeer, [original]);
});

test('模型故障后仍可从任务中心点开既有普通协调任务并回查原事件', async t => {
  const f = await phone(t, false), origin = otherThread(f);
  insertGoal(f, '原委托', origin);
  const methods = [], rpc = f.store.connection.rpc.bind(f.store.connection);
  t.mock.method(f.store.connection, 'rpc', (method, args, ...rest) => {
    methods.push(method);
    return rpc(method, args, ...rest);
  });
  let failed = 0;
  f.model.doGenerate = f.model.doStream = async () => { failed++; throw new Error('模拟主模型不可用'); };
  const scope = f.store.privateDraftScope();
  f.drafts.edit(scope, '我上礼拜快下班时让你倒腾的东西咋样啦？');
  const error = await f.drafts.send(scope);
  await waitFor(() => !f.active().streaming && !f.active().inFlightRequest);
  assert.ok(failed);
  const before = failed, center = f.store.coordCenter.getSnapshot;
  const ui = mount(f);
  ui.openCenter();
  await waitFor(() => center()?.busy === false);
  const [goal] = center().goals;
  assert.equal(goal.originThreadId, origin);
  assert.match(ui.text(ui.panel()), /原委托/);
  ui.press(ui.panel(), /^查看进度$/);
  await waitFor(() => center()?.busy === false);
  const { detail, link, answer } = center();
  assert.equal(detail.goal.goalId, goal.goalId);
  assert.equal(link.originThreadId, origin);
  assert.ok(detail.events.some(e => e.summary === '原请求'));
  assert.equal(failed, before);
  assert.equal(f.sends.length + f.creates.length + f.active().pendingConfirmations.length, 0);
  t.diagnostic(JSON.stringify({ failed, error, methods, title: goal.title, answer, events: detail.events.length, writes:0 }));
});

test('范围或日期条件遗漏时不能认领无关完成记录', async t => {
  const f = await phone(t);
  f.finish(f.record('已结算账单'));
  const page = t.mock.method(f.source, 'page');
  for (const [text, query, clarification] of [
    ['昨日委托到哪了？', { need:'status', period:{ basis:'activity', day:'yesterday' } }, /未按委托日期核实.*(?:补充工作名称|原记录选择)/],
    ['上个月做完了吗？', status, /没有核实.*补充日期和工作名称/],
    ['最近哪几份完成了？', status, /未按完成时间核实.*(?:哪个时段|请指定.*时间|请补充.*时段)/],
    ['客服催了，做好了吗？', status, /请确认.*催.*哪件工作.*核实进度/],
  ]) {
    await f.send(text, query);
    const reply = f.active().messages.at(-1);
    assert.equal(reply.role, 'assistant', text);
    assert.match(reply.text, clarification, text);
    assert.doesNotMatch(reply.text, /已完成|已经完成|全部完成|已结算账单/, text);
    assert.equal(page.mock.callCount(), 0, text);
    assert.equal(f.inspections.length, 0, text);
    assert.equal(f.frames.length, 0, text);
    assert.ok(!f.state()?.view, text);
    assert.doesNotMatch(JSON.stringify([f.active().messages, f.model.calls, f.state()]), /已结算账单/, text);
  }
  await f.send('还有哪些任务需要我确认？');
  assert.equal(f.calls.at(-1).method, 'bot/work/lookup');
  assert.equal(f.calls.at(-1).args.query.hint, '待审批');
  assert.doesNotMatch(f.display(), /已结算账单|共 0 项/);
});

test('普通咨询、翻译和排错建议仍可直接回答', async t => {
  const f = await phone(t, false);
  for (const [text, answer] of [['打包失败怎么办？','先检查编译器输出。'], ['什么是审批？','由授权人决定是否同意。'],
    ['把“别发了”翻成英文。', 'Do not send it.'], ['日志一般怎么排查？','从首次异常入手。']]) {
    await f.send(text, null, answer);
    assert.equal(f.active().messages.at(-1).text, answer);
  }
});

test('重复动作被否定或追问办理结果时不能无凭据宣告交付', async t => {
  const f = await phone(t, false);
  for (const text of ['请勿替我再次派发。', '前些天托办的事情成了么？', '不用再跑了。', '那边什么消息？']) {
    await f.send(text, null, '已经提交，全部交付。');
    const history = await f.store.connection.rpc('bot/history', { threadId: f.threadId });
    assert.doesNotMatch(JSON.stringify([f.active().messages, history]), /已经提交|全部交付/);
  }
});

test('无工具的操作回执不能从普通接话进入流、历史或重放，撤回提议不停止运行', async t => {
  const f = await phone(t, false), frames = [];
  const handle = f.store.handlePushFrame.bind(f.store);
  t.mock.method(f.store, 'handlePushFrame', (...args) => {
    if (args[3].t.startsWith('bot/turn/')) frames.push(args[3]);
    return handle(...args);
  });
  for (const [text, draft] of [['我知道了。','我已经发出文件了。'], ['以后再商量。','检查都通过了。'],
    ['先放一放。','The deployment succeeded.'], ['取消刚才的提议吧。','任务全部完成。']]) {
    frames.length = 0;
    await f.send(text, null, draft);
    const history = await f.store.connection.rpc('bot/history', { threadId:f.threadId });
    const peer = await f.connect();
    const sub = await peer.rpc('bot/turn/subscribe', { threadId:f.threadId, afterSeq:0 });
    const replay = await peer.waitForFrame(v => v.t === 'bot/turn/terminal' && v.turnId === sub.value.turnId);
    assert.ok(!JSON.stringify([frames, history, peer.frames, f.active().messages, [...f.storage.map]]).includes(draft));
    assert.equal(frames.some(v => v.t === 'bot/turn/delta'), false);
    assert.equal(frames.find(v => v.t === 'bot/turn/terminal').text, replay.text);
    assert.doesNotMatch(replay.text, /停止指定|停止请求/);
    assert.equal(f.active().pendingConfirmations.length, 0);
  }
  for (const [text, answer] of [['给我一句鼓励。','你已经完成了最难的一步。'],['聊聊近代史。','人类成功完成首次载人登月。'],
    ['怎么判断部署成功？','部署成功后再检查日志。'],['还想说什么？','我没有提交，也没有发出文件。']]) {
    await f.send(text, null, answer);
    assert.equal(f.active().messages.at(-1).text, answer);
  }
});

test('翻译与解释只保留原文已有的结果陈述，不能借一句问话伪造交付', async t => {
  const f = await phone(t, false);
  for (const text of ['把“最近的进度如何？”译成英文。', '日志中写着「重启服务」，这句话什么意思？']) {
    await f.send(text, null, '已经执行成功，文件已发送。');
    const history = await f.store.connection.rpc('bot/history', { threadId: f.threadId });
    assert.doesNotMatch(JSON.stringify([f.active().messages, history]), /执行成功|文件已发送/);
  }
  await f.send('把“The report was delivered.”翻成中文。', null, '报告已交付。');
  assert.equal(f.active().messages.at(-1).text, '报告已交付。');
  for (const [text, draft] of [
    ['请解释“是否已提交”。', '已经提交了。'], ['请翻译“文件未发送”。', 'I have sent the file.'],
    ['请翻译“报告已交付”。', 'The report was delivered. I have approved the request.'],
    ['复述“报告已交付”。', '报告已交付并已替你批准。'],
  ]) {
    await f.send(text, null, draft);
    const history = await f.store.connection.rpc('bot/history', { threadId: f.threadId });
    assert.ok(!JSON.stringify([f.active().messages, history]).includes(draft));
  }
});

test('临时材料没有本机派发文件或协调入口时不展示空跳转', async t=>{
  const f = await phone(t);
  const { east } = sales(f);
  await f.send('请给我华东销售表。', { need:'artifact', hint:'华东销售表' });
  assert.equal(f.state().view.items[0].artifact, 'readable');
  assert.ok(f.state().view.items[0].entryRef);
  assert.doesNotMatch(f.display(), /查看原记录/);
  assert.deepEqual(f.inspections, [east.binding]);
});

test('点名另一种文件不会自动打开刚才选中的表格', async t => {
  const f = await phone(t);
  await tables(f);
  await f.send('第一个'); f.display();
  const count = f.calls.length;
  await f.send('打开新设计图。', { need: 'artifact', hint: '设计图' });
  assert.deepEqual(f.calls.slice(count).map(row => row.method), ['bot/turn/send']);
  assert.equal(f.calls.at(-1).args.workContext.viewRef, undefined);
  assert.equal(f.inspections.length, 1);
});

test('点名失权主机或其他项目时不能答另一台的成功记录', async t => {
  const f = await phone(t);
  f.finish(f.record('本机已结束'));
  for (const text of ['Win 上的进展呢？','另一台 Windows 主机呢？','隔壁项目做完没？']) {
    await f.send(text, { need:'status' });
    assert.doesNotMatch(f.active().messages.at(-1).text, /本机已结束|已核实整体完成/);
  }
  assert.equal(f.inspections.length, 0);
});

test('同版多行正文保留行界，超限不输出片段', async t => {
  const f = await phone(t);
  const {east, file} = await tables(f);
  let body = '区\t万\r\n南\t63\n东\t24';
  f.source.inspect = async (_, need) => [f.event(east, 'opened', {declarationId:'declared', file}),
    ...(need === 'content' ? [f.event(east, 'content', {declarationId:'declared', file, complete:true, text:body})] : [])];
  await f.send('第一个'); f.display();
  await f.send('里面写了什么？');
  assert.match(f.display(), /南\s+63\s+东\s+24/);
  body = '隐去'.repeat(300);
  await f.send('里面写了什么？');
  assert.match(f.display(), /无法完整展示/);
  assert.doesNotMatch(f.display(), /隐去/);
});

test('工作条数不能充当本人待审批数量', async t => {
  const f = await phone(t);
  f.finish(f.record('已结算'));
  const pending = f.record('等审批');
  pending.pending = true;
  pending.events.push(f.event(pending, 'approval', { open:true, owner:pending.binding.accountId,
    revision:pending.sequence, expiresAt:f.now+60000, label:'签字', cardId:randomUUID() }));
  await f.send('有哪些待审批？', {need:'pending'});
  assert.match(f.display(), /签字待本人确认/);
  assert.doesNotMatch(f.display(), /共 2 项/);
  assert.deepEqual(f.state().view.items.map(item => item.label), ['Mac · 等审批']);
});

function approvalRecord(f, title, open = true) {
  const row = f.record(title);
  row.pending = open;
  row.events.push(f.event(row, 'approval', { open, owner:row.binding.accountId, revision:row.sequence,
    expiresAt:f.now+60000, label:title, cardId:randomUUID() }));
  return row;
}

test('审批集合先排除关闭项、提问和已结束工作，按展示原序重核同一卡', async t => {
  const f = await phone(t);
  approvalRecord(f, '已处理', false);
  const question = f.record('等用户回答');
  question.events.push(f.event(question, 'run', {state:'running'}));
  for (let n = 0; n < 21; n++) f.finish(f.record(`已关闭工作${n}`));
  approvalRecord(f, '确认采购');
  const second = approvalRecord(f, '签字发布');
  await f.send('还有哪些要我批的？', {need:'pending', ...across});
  await waitFor(() => f.state()?.view?.phase === 'final');
  assert.match(f.display(), /共 2 项.*确认采购.*签字发布/s);
  assert.doesNotMatch(JSON.stringify(f.frames), /已处理|等用户回答|已关闭工作/);
  f.rows.reverse();
  await f.send('第二项');
  assert.match(f.display(), /签字发布待本人确认/);
  assert.deepEqual(f.inspections.at(-1), second.binding);
  second.events[0].open = false;
  second.pending = false;
  await f.send('现在呢？');
  assert.doesNotMatch(f.display(), /签字发布待本人确认|确认采购/);
});

test('审批集合遇到超时或资格未知不显示普通工作或全局零，保留已获权部分', async t => {
  const f = await phone(t);
  f.finish(f.record('已结轮'));
  const other = f.record('待查证', 1);
  other.freshness = 'stale';
  f.source.inspect = async b => { if (b.hostId === other.binding.hostId) throw new Error('timeout'); return []; };
  const ask = () => f.send('等我审批的有几项？', {need:'pending', ...across});
  await ask();
  assert.match(f.display(), /范围未查全/);
  assert.doesNotMatch(f.display(), /已结轮|待查证|共 0 项|没有符合条件/);
  assert.equal(f.state().view.count, undefined);
  approvalRecord(f, '待签署');
  await ask();
  assert.match(f.display(), /范围未查全.*待签署/s);
  assert.doesNotMatch(JSON.stringify(f.frames), /已结轮|待查证/);
  assert.equal(f.state().view.count, undefined);
});

test('没有有效本人审批证据不报零，一般待办仍可看到提问', async t => {
  const f = await phone(t);
  const item = f.record('等待回答');
  item.pending = true;
  item.events.push(f.event(item, 'question', { open: true, owner: item.binding.accountId, revision: item.sequence,
    expiresAt: f.now + 60000, label: item.title, cardId: randomUUID() }));
  const query = {need:'pending', ...across};
  await f.send('待审批有哪些？', query);
  assert.doesNotMatch(f.display(), /等待回答|共 0 项|没有符合条件/);
  await f.send('待办里有哪些需要回答的问题？', query);
  assert.match(f.display(), /等待回答/);
});

test('普通协调账本跨题临时展示、核权回原任务、切题撤下', async t=>{
  const f = await phone(t,false), origin = otherThread(f);
  insertGoal(f,'DEVICE_ONLY',origin);
  await f.send('其他聊天的进展呢？',{...status,...across});
  assert.match(f.display(),/DEVICE_ONLY/);
  const viewRef = f.state().view.viewRef;
  await f.send('现在呢？');
  assert.equal(f.calls.at(-1).args.viewRef, viewRef);
  assert.match(f.display(),/DEVICE_ONLY/);
  f.ui.press(f.ui.view('WorkView'), /^查看原记录/);
  await waitFor(() => f.store.coordCenter.getSnapshot()?.busy === false);
  assert.equal(f.store.coordCenter.getSnapshot().link?.originThreadId, origin);
  assert.doesNotMatch(JSON.stringify([f.model.calls,f.active().messages,[...f.storage.map]]), /DEVICE_ONLY/);
  await f.store.selectThread(origin); assert.equal(f.state(),null);
});

test('普通编号问题和多对象操作保留原文，未改写为单目标快查',async t=>{
  const h = await directory(t);
  const texts = ['第一个登上月球的人是谁？','把第二份的结论加到第一份，原件留着。','计划里第二项先别做，正在跑的别停。'];
  for (const text of texts) assert.equal(await h.send(text),undefined);
  assert.deepEqual(h.traffic.map(c=>c.method),texts.map(()=> 'bot/turn/send'));
  assert.deepEqual(h.traffic.map(c=>c.args.text),texts);
});

// Only advance the mobile presentation timers. Leave socket, test runner and engine deadlines on their own clocks.
function virtualClock() {
  const timers = new Map();
  let now = 0;
  const advance = at => {
    now = at;
    for (const [fn, due] of timers) if (due <= now) { timers.delete(fn); fn(); }
  };
  advance.schedule = (fn, ms) => { timers.set(fn, now + ms); return () => timers.delete(fn); };
  return advance;
}

// One synthetic authority, different signed leases and sockets. Only directory entries are visible before picking.
async function directory(t, { enabled = true, negotiated = true, twin = false, file = false, workTimer } = {}) {
  const secondNode = `bn_${'b'.repeat(32)}`;
  const h = await createTaskHarness(t, { additionalNodes:twin ? [secondNode] : [], storeOptions: {workLookup:enabled, workTimer}, history: () => [] });
  const { store, account, nodeId, botId, accountId } = h;
  const leases = [], traffic = [], active = () => store.getSnapshot().active;
  const original = await account.listBots(), [row] = original.value.bots;
  const bots = original.value.bots = [[botId,'小鲸'], ['researcher','小研'], ['editor','小编'], ...(twin ? [['twin','小研']] : [])]
    .map(([botId, displayName], index) => ({...row, nodeId:botId==='twin'?secondNode:nodeId, nodeDisplayName:`节点${index}`, bot:{...row.bot, botId, displayName}}));
  account.listBots = async () => original;
  const connect = account.connectBot;
  account.connectBot = async args => {
    leases.push(args);
    const threadId = p.botMainThreadId(args.botId, accountId);
    h.setCaps([p.BOT_CAP_CORE,p.BOT_CAP_THREADS,p.BOT_CAP_DSH_DISPATCH,p.BOT_CAP_COORD_VIEW,
      ...(enabled && negotiated ? [p.BOT_CAP_WORK_LOOKUP] : []),
      ...(file ? [p.BOT_CAP_PRIVATE_RECORDS,p.BOT_CAP_PRIVATE_APPROVAL,p.BOT_CAP_DISPATCH_CONFIG] : [])]);
    h.setMarkers({ threadId, threadsSummary:{activeThreadId:threadId,totalCount:1},dshDispatch:true,coordView:true,
      ...(file && {privateRecords:true,privateApproval:true,dispatchConfig:true}), ...(enabled && negotiated && {workLookup:true}) });
    return connect(args);
  };
  let reply;
  h.setHandler(({method,args}, ok, fail, ws) => {
    if (method === 'bot/thread/clear') {
      ok({thread:{...active().threads.find(th=>th.isMain),threadId:args.threadId,messageCount:0},clearedMessages:0}); return true;
    }
    if (method === 'bot/private/resolve' && file) {
      ok({schemaVersion:1,kind:'file',hostId:`h_${'1'.repeat(32)}`,sessionId:'s1',seq:11,index:0,name:'交付.md'}); return true;
    }
    if (method === 'bot/turn/send') { traffic.push({method,args,ws}); ok({status:'completed'}); return true; }
    if (method !== 'bot/work/lookup') return false;
    traffic.push({method,args,ws});
    const view = {schemaVersion:1,requestId:args.requestId,threadId:args.threadId,seq:1,phase:'final',viewRef:randomUUID(),
      outcome:'found',coverage:'partial',items:[{ref:'r1',evidence:['e1'],label:'DEVICE_ONLY',observedAt:Date.now(),
        artifact:'readable', entryRef:'entry1'}]};
    if (reply) reply({args,view,ok,fail,ws}); else ok(view);
    return true;
  });
  await store.refreshDirectory();
  await store.openBot(nodeId,botId);
  assert.equal(active().connectionState,'connected', active().lastError);
  const [local] = h.activeSockets;
  await waitFor(() => [...h.storage.map.values()].some(value => value.includes('thr_second')));
  const before = new Map(h.storage.map);
  const initialCalls = h.rpcCalls.length;
  const drafts = new PrivateDrafts(store, {});
  t.after(drafts.mount());
  const send = async text => {
    const scope = store.privateDraftScope();
    drafts.edit(scope,text);
    return drafts.send(scope);
  };
  const ui = mount({store, active, account, variant:true});
  const show = () => ui.text(ui.view('WorkView'));
  const isolated = () => {
    assert.deepEqual(traffic.filter(c => c.ws === local || c.method !== 'bot/work/lookup'), []);
    assert.deepEqual(h.rpcCalls.slice(initialCalls).filter(c=>/bot\/(?:history|turn\/subscribe|turn\/send)/.test(c.method)), []);
    assert.deepEqual(h.storage.map, before, '查证不得改变已载入的本机目录或聊天缓存');
    assert.doesNotMatch(JSON.stringify([store.getSnapshot().active, leases, traffic.map(c=>c.args)]),
      /DEVICE_ONLY|小研|小财|那个包|几件事|HIDDEN_MARK/);
    assert.deepEqual(active().messages, []);
  };
  return {...h, bots, leases, local, traffic, send, ui, show, isolated, drafts, active, state:store.work.getSnapshot,
    respond: fn => { reply = fn; }};
}

test('S045 S046 点名后沿来源追问，原 Bot 无查询、发送、历史和持久正文，换来源断开旧连接', async t => {
  const h = await directory(t);
  assert.equal(await h.send('昨晚让小研打的包好了没？'), undefined);
  assert.match(h.show(), /小研.*DEVICE_ONLY/s);
  const first = h.state().view;
  assert.equal(await h.send('刚才小研那个包发我看一下。'), undefined);
  assert.match(h.show(), /小研/);
  assert.deepEqual(h.traffic.map(c => c.args.query.need), ['status','artifact']);
  assert.equal(h.traffic[1].args.viewRef, first.viewRef);
  assert.equal(h.traffic[1].args.ordinal, 1);
  assert.equal(h.traffic[0].ws, h.traffic[1].ws);
  assert.ok(h.traffic.every(c => c.args.threadId === p.botMainThreadId('researcher', h.accountId)));
  assert.equal(await h.send('改查小编的任务进度'), undefined);
  assert.match(h.show(), /小编/);
  assert.ok(!h.traffic[2].args.viewRef);
  assert.notEqual(h.traffic[2].ws, h.traffic[1].ws);
  assert.deepEqual(h.leases.map(r=>r.botId), ['research','researcher','editor']);
  h.isolated();
  h.store.setForeground(false);
  assert.equal(h.state(), null);
  h.store.setForeground(true);
  assert.equal(h.state(), null);
});

test('S047 S048 目录外、重名、撤回和混合切回均不探查，仅选择后独立核权', async t => {
  const h = await directory(t, {twin:true});
  const blocked = ['小财昨天那个分析做完没？','小财的分析做完了吗？','@小研，算了，不要查','你能查小研的任务吗，先别查','切回当前 Bot，顺便看看报告'];
  for (const text of blocked) assert.ok(await h.send(text), text);
  assert.equal(await h.send('小研手上还有几件事？'), undefined);
  assert.equal(h.leases.length,1); assert.equal(h.traffic.length,0);
  assert.equal(h.state().options.length,2);
  h.ui.press(h.ui.view('WorkView'), /节点3/);
  await waitFor(() => h.state()?.view);
  assert.deepEqual(h.leases.map(r=>r.botId), ['research','twin']);
  assert.notEqual(h.leases[1].nodeId, h.leases[0].nodeId);
  assert.equal(h.leases[1].nodeId,h.bots[3].nodeId);
  assert.equal(h.traffic[0].args.query.need, 'recap');
  for (const text of blocked) assert.ok(await h.send(text), text);
  assert.equal(h.leases.length,2); assert.equal(h.traffic.length,1);
  h.isolated();
});

for (const mode of ['disabled','legacy','enabled']) test(`${mode} 普通本题仍可发，未知来源、撤回、附件、引用不转投`, async t => {
  const h = await directory(t, {enabled:mode !== 'disabled', negotiated:mode !== 'legacy'});
  const ordinary = ['昨晚叫停的那个压缩任务现在啥状态？','清空前那个派发最后成功了吗？','能在新手机看刚才受管任务的原始详情吗？','你好'];
  for (const text of ordinary) assert.equal(await h.send(text), undefined, text);
  assert.deepEqual(h.traffic.map(c=>c.args.text), ordinary);
  assert.ok(h.traffic.every(c => c.ws === h.local && !!c.args.workContext === (mode === 'enabled')));
  for (const text of ['@小研，算了，不要查','你能查小研的任务吗，先别查','小财的分析做完了吗？',
    ...(mode !== 'enabled' ? ['昨晚让小研打的包好了没？','刚才小研那个包发我看一下。','小研手上还有几件事？'] : [])]) {
    assert.ok(await h.send(text), text);
  }
  assert.equal((await h.store.sendMessage('@小研 的进度呢？',{attachments:[{fileName:'HIDDEN_MARK'}]})).ok,false);
  assert.equal((await h.store.sendMessage('【Cetus 引用 v1】\n> 用户\n>\n> HIDDEN_MARK\n\n【引用结束】\n\n@小研 的进度呢？')).ok,false);
  assert.equal(h.leases.length,1); assert.equal(h.traffic.length,ordinary.length);
});

test('同题明确需要上下文时交回原文一次，编辑改回同文不交接，不双发', async t => {
  const h = await directory(t);
  let release;
  h.respond(({args,ok}) => { release = () => ok({schemaVersion:1,requestId:args.requestId,outcome:'needs_context'}); });
  const text = '  那个任务做完了吗？  ';
  const pending = h.send(text);
  await waitFor(()=>release);
  const scope = h.store.privateDraftScope();
  h.drafts.edit(scope,'未完成的新草稿'); h.drafts.edit(scope,text);
  await h.drafts.send(scope);
  release(); await pending;
  assert.equal(h.drafts.current().text,text);
  assert.equal(h.traffic.length,1);
  release = null;
  const next = h.send(text);
  await waitFor(()=>release); release(); await next;
  assert.deepEqual(h.traffic.map(c=>c.method),['bot/work/lookup','bot/work/lookup','bot/turn/send']);
  assert.equal(h.traffic[2].args.text,text);
  assert.notEqual(h.traffic[1].args.requestId,h.traffic[2].args.requestId);
});

test('原序只认已渲染版本，跨机、切题、清空、删除和断线撤权后拒收迟到内容', async t => {
  for (const event of ['switch','clear','delete','registration','offline','revoke','logout']) {
    const clock = virtualClock(), h = await directory(t,{workTimer:clock.schedule});
    let response;
    h.respond(r => { response = r; r.ok({...r.view, phase:'partial'}); });
    await h.send('@小研 的报告进度呢？'); clock(5000);
    assert.match(h.show(),/DEVICE_ONLY/,event);
    const {store} = h;
    const other = `t:${h.botId}:${h.accountId}:other123`;
    if (event === 'switch') await store.selectThread(other);
    if (event === 'clear') assert.equal((await store.clearThread()).thread.threadId,h.active().context.threadId);
    if (event === 'delete') assert.equal((await store.deleteThread('thr_second')).deleted,true);
    if (event === 'registration') store.confirmRegistration({registrationId:h.registrationId,epoch:2});
    if (event === 'offline') store.setNetworkState('offline');
    if (event === 'logout') store.invalidate();
    if (event === 'revoke') { h.bots.splice(1,1); await store.refreshDirectory(); }
    assert.equal(h.state(),null,event);
    const late = {...response.view,t:'bot/work/view',seq:2};
    if (response.ws.readyState === 1) response.ws.send(JSON.stringify(late));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(h.state(),null,event);
    assert.doesNotMatch(JSON.stringify([store.getSnapshot(),[...h.storage.map]]),/DEVICE_ONLY/);
    store.setForeground(false); store.closeBot();
  }
});

test('部分帧超时保留已获权内容，乱序和迟到不覆盖，clear 永久清空', async t => {
  const clock = virtualClock(), h = await directory(t,{workTimer:clock.schedule});
  let response;
  h.respond(r => { response = r; r.ok({...r.view,phase:'partial'}); });
  await h.send('@小研 的报告进度呢？'); clock(5000);
  assert.match(h.show(),/DEVICE_ONLY/);
  const {view,ws} = response;
  const event = patch => ws.send(JSON.stringify({...view,t:'bot/work/view',seq:2,items:[{...view.items[0],label:'LATE'}],...patch}));
  event({seq:3}); event({requestId:'other'}); event({viewRef:'other'});
  clock(15000); assert.match(h.show(),/超时.*DEVICE_ONLY/s);
  event({});
  const remote = h.store.work.remote.conn;
  await remote.ping();
  assert.doesNotMatch(h.show(),/LATE|离线/);
  ws.send(JSON.stringify({t:'bot/work/view',schemaVersion:1,seq:3,phase:'clear',threadId:view.threadId,requestId:view.requestId}));
  await waitFor(()=>h.state()===null);
  assert.ok(await h.send('现在呢？')); assert.equal(h.traffic.length,1);
  h.isolated();
});

test('对方需要上下文不交聊天，明确离线不借其他来源，旧版输入框仍先分流', async t=>{
  const h = await directory(t);
  h.respond(({args,ok})=>ok({schemaVersion:1,requestId:args.requestId,outcome:'needs_context'}));
  const legacy = mount({store:h.store,active:h.active,account:h.account});
  legacy.composer().onChange('小研的任务做完没？'); legacy.composer().onSend();
  await waitFor(()=>h.state()?.message);
  assert.match(h.show(),/原 Bot/); h.isolated();
  h.store.work.clear();
  h.bots[1].presence='offline'; await h.store.refreshDirectory();
  await h.send('小研的任务做完没？');
  assert.match(h.show(),/离线/);
  assert.equal(h.traffic.length,1); assert.equal(h.leases.length,2);
});

test('发我看看仅在原题按唯一派发、尝试和文件核权，关闭卡片使预览失效', async t=>{
  const h = await directory(t,{file:true});
  const hostId = `h_${'1'.repeat(32)}`, context = h.active().context;
  h.store.updateActive(a=>({...a,dshAccess:{context,hosts:new Set([hostId])}}));
  h.store.privateDispatch.ingestTasks([{attemptId:'att_A',dispatchId:'dp_A',revision:2,files:[{ref:'entry1',name:'交付.md'}],
    canOpenWorkbench:true,source:{threadId:context.threadId},target:{hostId},runId:'run',boundSessionId:'s1',freshness:'current',delivery:'accepted'}]);
  const opens=[];
  h.store.setPrivateDispatchHandlers({onOpenFile:(coord,retry,current)=>opens.push({coord,current})});
  await h.send('那个任务做完了吗？'); h.show();
  await h.send('发我看看'); h.show();
  await waitFor(()=>opens.length);
  assert.equal(opens[0].coord.name,'交付.md'); assert.ok(opens[0].current());
  assert.deepEqual(h.rpcCalls.filter(c=>c.method==='bot/private/resolve').map(c=>c.args),[
    {schemaVersion:1,threadId:context.threadId,kind:'file',ref:'entry1',dispatchId:'dp_A',attemptId:'att_A'}]);
  h.store.work.clear(); assert.equal(opens[0].current(),false);
  assert.equal(h.traffic.filter(c=>c.method==='bot/turn/send').length,0);
});

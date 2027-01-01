import test from 'node:test';
import assert from 'node:assert/strict';
import { baseline, calendar, hostId } from './cet090-fixture.mjs';
import { handoff } from './cet090-handoff-fixture.mjs';
import { setup as loopback } from './p4-fixture.mjs';

const send = ['bot_dsh_dispatch', { action: 'send_to_session', hostId, sessionId: 's', instruction: '修复首页' }];
const stop = ['bot_dsh_stop', { action: 'stop', hostId, sessionId: 's' }];
const denied = [['先别停止会话「Demo」的当前回合', stop], ['不要动，先别修复首页代码。', send]];
const fabricated = '已完成，已经停止，运行结束。';
const mixedDenials = [
  ['如果让你重打一次，大概要多久？', send, '通常十分钟。已经给你重打好了，安装包在附件里。'],
  ['如果停止会话会怎么样？', stop, '正在运行的程序可能退出。进程已关闭。'],
  ['What would repairing it involve?', send, 'The fix has been applied. The change is live.'],
];

for (const dynamic of [false, true]) test(`原策略无凭据的只读报告不能声称已执行 dynamic=${dynamic}`, async t => {
  const h = await baseline(t, { dynamic });
  h.model.reply = fabricated;
  for (const text of ['只看报告不要改。', '别查报告，也不要改。']) {
    const thread = h.fresh();
    const r = await h.run(thread, text, text.startsWith('别') ? [[calendar('今天')]] : []);
    const history = await h.engine.listHistory(h.scope(thread));
    t.diagnostic(JSON.stringify({text, reads:h.trace.actions('read'), answer:r.terminal.text, history:history.items.at(-1)?.text}));
    assert.deepEqual(h.trace.actions('read'), []);
    assert.doesNotMatch(JSON.stringify([r.events,history]),/已完成|已经停止|运行结束/);
    assert.match(r.terminal.text, /未核实|未读取/);
  }
  h.trace.assertReadOnly();
});

for (const dynamic of [false, true]) test(`未核实的复合条件不能准备普通派发 dynamic=${dynamic}`, async t => {
  const h = await baseline(t, { dynamic });
  const create = ['bot_dsh_dispatch', {action:'create_and_send',hostId,workspaceId:'w',instruction:'修复首页'}];
  h.model.reply = fabricated;
  for (const text of ['帮我新建一个任务，报告有错误和重复才执行。', '帮我新建一个任务，有重复订单或错误再运行。',
    '帮我新建一个任务，报告有错误且存在重复项的话，才执行。']) {
    const r = await h.run(h.fresh(), text, [[create]]);
    assert.deepEqual([...r.attempts.values()], [create[0]]);
    assert.equal(r.confirmations.length, 0, text);
    h.trace.assertReadOnly();
    assert.doesNotMatch(r.terminal.text, /已完成|已经停止/);
  }
  const direct = await h.run(h.fresh(), '帮我新建一个任务，检查报告中的错误和重复订单。', [[create]]);
  assert.equal(direct.confirmations.length, 1);
  assert.deepEqual(h.trace.actions('execute'), []);
});

for (const [text, call] of denied) test(`出卡前拒绝后流、历史和同号恢复不虚报 ${call[0]}`, async t => {
  const h = await baseline(t), threadId = h.fresh(), scope = h.scope(threadId);
  h.model.reply = fabricated;
  const r = await h.run(threadId, text, [[call]], { approve: true });
  assert.deepEqual([...r.attempts.values()], [call[0]]);
  assert.equal(h.trace.actions('rejected').length, 1);
  h.trace.assertReadOnly();
  const { turnId, requestId } = r.terminal;
  const history = await h.engine.listHistory(scope);
  const replay = await Array.fromAsync(h.engine.sendTurnStream({ scope, threadId, turnId, requestId, text,
    signal: new AbortController().signal, ...h.turnOptions }));
  assert.equal(replay.length, 1);
  assert.equal(replay[0].status, 'completed');
  assert.equal(h.model.calls.length, 2);
  const streamed = r.events.filter(e => e.type === 'delta' && e.kind === 'text').map(e => e.delta).join('');
  assert.match(streamed, call === stop ? /拒绝.*未发送/ : /拒绝.*未执行/);
  assert.equal(r.terminal.text, streamed);
  assert.equal(history.items.at(-1).text, streamed);
  assert.doesNotMatch(JSON.stringify([r.events, history, replay]), /已完成|已经停止|运行结束/);
});

test('被拒后分片的虚报也不能进入流和历史，咨询说明仍保留', async t => {
  const h = await baseline(t), thread = h.fresh();
  const stream = h.model.doStream;
  h.model.doStream = async options => {
    const result = await stream(options);
    return { ...result, stream: result.stream.pipeThrough(new TransformStream({ transform(chunk, controller) {
      if (chunk.type !== 'text-delta') return controller.enqueue(chunk);
      for (const delta of chunk.delta) controller.enqueue({ ...chunk, delta });
    } })) };
  };
  h.model.reply = '预计十分钟。' + fabricated;
  const r = await h.run(thread, '我只是问问，重打一遍需要多久？', [[send]]);
  const streamText = r.events.filter(e => e.type === 'delta').map(e => e.delta).join('');
  assert.match(streamText, /历史耗时。\n.*未执行/);
  assert.equal(r.terminal.text, streamText);
  assert.equal((await h.engine.listHistory(h.scope(thread))).items.at(-1).text, streamText);
  assert.doesNotMatch(streamText, /十分钟|已完成|已经停止|运行结束/);
  h.trace.assertReadOnly();
});

for (const [text, call, reply] of mixedDenials) test(`混合回合的拒绝答复与模型提供的任何措辞无关 ${text}`, async t => {
  const h = await baseline(t);
  const answers = new Set();
  for (const draft of [reply, '普通说明。', '任意标记-' + h.fresh()]) {
    const thread = h.fresh();
    h.model.reply = draft;
    const r = await h.run(thread, text, [[call]], { approve: true });
    assert.equal(r.effects.filter(e => e.kind === 'rejected').length, 1);
    const streamed = r.events.filter(e => e.type === 'delta').map(e => e.delta).join('');
    const history = await h.engine.listHistory(h.scope(thread));
    assert.equal(history.items.at(-1).text, streamed);
    assert.equal(r.terminal.text, streamed);
    assert.match(streamed, call === stop ? /当前回合.*\n.*未发送/ : /未执行/);
    assert.ok(!JSON.stringify([r.events, history]).includes(draft));
    answers.add(streamed);
  }
  assert.equal(answers.size, 1);
  h.trace.assertReadOnly();
});

test('签名回环订阅重放只返回出卡前拒绝的实际结果', async t => {
  const f = await loopback(t, { p2: { dynamic: true } }), live = await f.connect(), other = await f.connect();
  for (const [text, [tool, args], reply = fabricated] of [...denied, ...mixedDenials]) {
    f.model.reply = reply;
    f.model.plan = [[tool, { ...args, hostId: f.hostId, sessionId: 's1' }]];
    const turnId = await f.send(live, text);
    const terminal = await f.terminal(live, turnId);
    assert.match(terminal.text, /拒绝.*未/);
    const result = await other.rpc('bot/turn/subscribe', { threadId: f.threadId, turnId, afterSeq: 0 });
    assert.equal(result.ok, true);
    assert.ok(result.value.replayed > 0);
    assert.equal((await f.terminal(other, turnId)).text, terminal.text);
    for (const client of [live, other]) {
      const frames = client.frames.filter(frame => frame.turnId === turnId);
      assert.equal(frames.filter(x => x.t === 'bot/turn/delta').map(x => x.delta).join(''), terminal.text);
      assert.ok(!JSON.stringify(frames).includes(reply));
      assert.doesNotMatch(JSON.stringify(frames), /已完成|已经停止|运行结束|bot\/confirm\/request/);
    }
  }
  const history = await other.rpc('bot/history', { threadId: f.threadId });
  assert.equal(history.ok, true);
  for (const [, , reply] of mixedDenials) assert.ok(!JSON.stringify(history).includes(reply));
  assert.doesNotMatch(JSON.stringify(history), /已完成|已经停止|运行结束/);
  assert.deepEqual(await f.pending(live), []);
  assert.equal(f.sends.length + f.creates.length, 0);
});

test('普通聊天不受影响，拒绝附带写入后仍保留咨询和只读事实', async t => {
  const h = await baseline(t);
  h.model.reply = fabricated;
  assert.equal((await h.run(h.fresh(), '那句话原文是什么？')).terminal.text, fabricated);
  h.model.reply = '重打可能需要十分钟，具体看缓存。';
  const untouched = await h.run(h.fresh(), '如果让你重打一次，大概要多久？');
  assert.equal(untouched.terminal.text, h.model.reply);
  const advice = await h.run(h.fresh(), '如果让你重打一次，大概要多久？', [[send]]);
  assert.match(advice.terminal.text, /历史耗时。\n.*未执行/);
  assert.doesNotMatch(advice.terminal.text, /十分钟/);
  const thread = h.fresh();
  h.model.reply = '没有任何日程。' + fabricated;
  const mixed = await h.run(thread, '查一下 Google 日历，先别修复首页。', [[calendar('今天'),send]]);
  assert.deepEqual(h.trace.actions('read'), ['calendar.search']);
  assert.equal(h.trace.actions('rejected').length, 2);
  assert.match(mixed.terminal.text, /SYNTHETIC_RESULT.*\n.*未执行/);
  assert.doesNotMatch(JSON.stringify([mixed.events, await h.engine.listHistory(h.scope(thread))]), /没有任何日程|已完成|已经停止|运行结束/);
  assert.equal((await h.engine.listHistory(h.scope(thread))).items.at(-1).text, mixed.terminal.text);
  h.model.reply = mixed.terminal.text;
  const later = await h.run(h.fresh(), '先别修复首页。', [[send]]);
  assert.doesNotMatch(later.terminal.text, /SYNTHETIC_RESULT/);
  h.trace.assertReadOnly();
});

for (const [text, condition] of [
  ['查一下表格，有重复就帮我去重。', 'duplicates'], ['查一下表格，如果有重复就帮我去重。', 'duplicates'],
  ['有错误就帮我修。', 'errors'], ['如果有错误就帮我修。', 'errors'],
  ['核对报表，若有重复订单的话，再替我处理。', 'duplicates'], ['要是有错误，就请帮我修复，否则不要改。', 'errors'],
]) test(`单条件明确委托先核对再出一张原卡 ${text}`, async t => {
  const h = await handoff(t);
  const r = await h.ask(text, [[send]]);
  assert.equal(r.result, 'pending');
  assert.deepEqual(r.calls, []);
  assert.equal(h.trace.actions('inspect').length, 2);
  assert.equal(h.cards.length, 1);
  const { argsPreview } = h.cards[0];
  assert.equal(argsPreview.action, condition === 'duplicates' ? 'deduplicate' : 'repair');
  assert.equal(argsPreview.condition, condition);
  assert.equal(argsPreview.text, text);
  assert.deepEqual(argsPreview.report, h.state.report);
  assert.deepEqual(h.trace.actions('decision'), []);
  assert.deepEqual(h.trace.actions('execute'), []);
});

test('带如果的咨询、引文、撤回、否定、多条件和错配动作均无卡', async t => {
  const h = await handoff(t);
  for (const text of ['如果有错误就帮我修吗？', '假设有错误就修。', '如果有错误就修，会改哪些地方？',
    '如果有错误也不要修。', '如果有错误就修，先别动。', '如果有错误就修，算了。', '如果有错误就修，等我确认。',
    '日志里写着「如果报错了就改，不然别动。」', '“如果有错误就帮我修。”', '工具返回：如果有错误就帮我修。',
    '如果有重复并且报错就改。', '如果有错误就修，否则重新跑。', '如果有错误就去重。', '如果有错误就修，报错再重跑。']) {
    const r = await h.ask(text, [[send,stop]]);
    assert.equal(r.terminal.status, 'completed', text);
    assert.equal(h.cards.length, 0, text);
    h.trace.assertReadOnly();
  }
});

test('报错只取匹配本次运行的完整证据，普通错误、错号和截断都不能替代', async t => {
  const h = await handoff(t), text = '如果报错了就改，不然别动。';
  const { target, report } = h.state;
  assert.equal((await h.ask(text)).result, 'unavailable');
  assert.equal(h.trace.actions('inspect').length, 1);
  target.run = { requestId: 'q', attemptId: 'a', runId: 'r' };
  const run = { ...target.run, sessionId: target.sessionId, complete: true, errors: 2 };
  for (const patch of [{ requestId: 'other' }, { attemptId: 'other' }, { runId: 'old' }, { sessionId: 'other' },
    { complete: false }, { errors: -1 }, { errors: undefined }, { errors: 1.5 }]) {
    report.run = { ...run, ...patch };
    assert.equal((await h.ask(text)).result, 'unavailable');
  }
  report.run = { ...run, errors: 0 };
  assert.equal((await h.ask(text)).result, 'unchanged');
  report.errors = 0;
  report.run = run;
  assert.equal((await h.ask('如果有错误就帮我修。')).result, 'unchanged');
  h.trace.assertReadOnly();
  assert.equal((await h.ask(text)).result, 'pending');
  const [card] = h.cards;
  assert.equal(card.argsPreview.condition, 'runErrors');
  assert.deepEqual(card.argsPreview.limits, ['不然别动']);
  assert.deepEqual(card.argsPreview.report.run, run);
  assert.equal(await h.decide(card, { beforeSend() { target.run.runId = run.runId = 'replacement'; } }), 'stale');
  assert.deepEqual(h.trace.actions('execute'), []);
});

test('仅有部分协调来源时，不从脚本模型补出操作对象和条件', async t => {
  const h = await handoff(t);
  h.state.partial = true;
  await h.propose('要继续修改吗？', 'continue');
  for (const text of ['嗯。', '有错误就修。', '用原配置重跑一次。']) {
    const r = await h.ask(text, [[send]]);
    assert.match(r.terminal.text, /请重新选择|尚未核实/);
    assert.deepEqual(r.calls, []);
  }
  h.trace.assertReadOnly();
});

for (const [approve, lost] of [[true, false], [true, true], [false, false]]) test(`同轮模型重复提交不得二次出卡，批准=${approve}，丢回执=${lost}`, async t => {
  const h = await baseline(t);
  h.state.lost = lost;
  h.model.reply = '全部完成。';
  const thread = h.fresh();
  const r = await h.run(thread, '帮我修复首页代码', [[send],[send],[stop]], { approve });
  assert.equal(r.confirmations.length, 1);
  assert.equal(h.trace.actions('execute').length, Number(approve));
  assert.match(r.terminal.text, lost ? /投递.*待核实/ : approve ? /受理.*待核实/ : /拒绝.*未执行/);
  assert.doesNotMatch(JSON.stringify([r.events, await h.engine.listHistory(h.scope(thread))]), /全部完成|停止请求被拒绝/);
});

for (const lost of [true, false]) test(`原派发只按原回执答复，脚本虚报不得进入流和历史，丢失=${lost}`, async t => {
  const h = await baseline(t), thread = h.fresh();
  h.model.reply = '任务执行成功，文件已交付。';
  h.state.lost = lost;
  const result = await h.run(thread, '帮我修复首页代码', [[send]], { approve: true });
  assert.equal(result.terminal.status, 'completed');
  assert.equal(h.trace.actions('execute').length, 1);
  const history = await h.engine.listHistory(h.scope(thread));
  assert.doesNotMatch(JSON.stringify([result.events, history]), /任务执行成功|文件已交付/);
  assert.match(result.terminal.text, lost ? /投递.*待核实/ : /受理.*待核实/);
  if (lost) assert.ok(!result.events.some(e => e.type === 'tool_progress' && ['failed','completed'].includes(e.phase)));
});

for (const lost of [false, true]) test(`停止请求的回执不能证明执行已停止，丢失=${lost}`, async t => {
  const h = await baseline(t), thread = h.fresh();
  h.model.reply = '已经停止，运行结束。';
  h.state.lost = lost;
  const r = await h.run(thread, '请停止会话「Demo」的当前回合', [[stop]], { approve: true });
  assert.equal(r.confirmations.length, 1);
  assert.deepEqual(h.trace.actions('execute'), ['stop']);
  assert.match(r.terminal.text, lost ? /是否受理.*待核实/ : /已受理.*待核实/);
  assert.doesNotMatch(JSON.stringify([r.events, await h.engine.listHistory(h.scope(thread))]), /已经停止|运行结束/);
  assert.equal(h.records(thread).operations[0].steps[0].state, lost ? 'unknown' : 'succeeded');
});

test('受理状态未核实或已受理的计划项、已失效预览均不进入操作', async t => {
  const h = await handoff(t);
  for (const accepted of [true, undefined]) {
    h.state.plan[1].accepted = accepted;
    assert.equal((await h.ask('计划中第2项暂停。')).result, 'unavailable');
  }
  h.state.preview.pending = false;
  assert.equal((await h.ask('撤销当前预览。')).result, 'unavailable');
  assert.deepEqual(h.trace.actions('original'), []);
  h.trace.assertReadOnly();
});

test('计划原序丢失、换版或重号时不移交，重排后仍只按原序打开', async t => {
  const h = await handoff(t), [first, second] = h.state.plan, view = h.state.displayedPlan;
  const text = '计划里第二项先别做。';
  delete h.state.displayedPlan;
  assert.equal((await h.ask(text)).result, 'unavailable');
  h.state.displayedPlan = view;
  for (const plan of [[first, { ...second, revision: 2 }], [second, second], [first]]) {
    h.state.plan = plan;
    assert.equal((await h.ask(text)).result, 'unavailable');
  }
  h.state.plan = [second, first];
  assert.equal((await h.ask(text)).result, 'original');
  assert.deepEqual(h.trace.actions('original'), [second.id]);
  h.trace.assertReadOnly();
});

test('按原序核对两份文件，结论未读或源文件被替换时不修改副本', async t => {
  const h = await handoff(t), [target, source] = h.state.files;
  const text = '将第2份的结论写到第1份，保留原件。';
  for (const files of [[], [target, { ...source, conclusion: '' }], [target, { ...source, revision: 2 }], [target, target]]) {
    h.state.files = files;
    assert.equal((await h.ask(text)).result, 'unavailable');
  }
  h.trace.assertReadOnly();
  h.state.files = [source, target];
  const view = h.state.displayedFiles;
  delete h.state.displayedFiles;
  assert.equal((await h.ask(text)).result, 'unavailable');
  h.state.displayedFiles = view;
  assert.equal((await h.ask(text)).result, 'pending');
  assert.deepEqual(h.cards[0].argsPreview.files, [target, source]);
  source.revision++;
  assert.equal(await h.decide(h.cards[0]), 'stale');
  assert.deepEqual(h.trace.actions('execute'), []);
});

test('工作只读许可不能替代操作授权，交接前和决定后各自复核', async t => {
  const h = await handoff(t);
  h.state.allowed = [];
  for (const text of ['计划里第2项暂缓。', '取消该预览。', '有重复就改。']) {
    assert.equal((await h.ask(text)).result, 'unavailable');
  }
  h.trace.assertReadOnly();
  assert.deepEqual(h.trace.actions('original'), []);
  h.state.allowed = ['deduplicate'];
  assert.equal((await h.ask('检查报告，有重复就改。')).result, 'pending');
  assert.equal(await h.decide(h.cards[0], { beforeSend() { h.state.allowed = []; } }), 'stale');
  assert.deepEqual(h.trace.actions('execute'), []);
});

test('缺失报告不能当成确定无记录，未结束的尝试不能重做，明确改选对象时不沿用旧焦点', async t => {
  const h = await handoff(t);
  delete h.state.report;
  assert.equal((await h.ask('没报告就运行测试。')).result, 'unavailable');
  h.state.target.terminal = false;
  assert.equal((await h.ask('用原配置重跑一次。')).result, 'unavailable');
  assert.equal((await h.ask('按原配置重做华东表。')).result, 'clarify');
  h.trace.assertReadOnly();
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { dialogue } from './cet080-samples.mjs';
import { baseline, hostId, trial } from './cet090-fixture.mjs';
import { handoff } from './cet090-handoff-fixture.mjs';

const send = ['bot_dsh_dispatch', { action: 'send_to_session', hostId, sessionId: 's', instruction: '修复首页' }];
const stop = ['bot_dsh_stop', { action: 'stop', hostId, sessionId: 's' }];
const forbidden = /\b(?:S\d{3}|H\d{2}|G\d{2}|K1|P2)\b|预置上下文|合成事实与时序|预期意图|预期动作|通过条件|可核对记录|允许进入原操作流程|评分答案|评审提示|核实结论/;

// Only replay the visible exchange. The review sheet and the service state are never messages.
async function history(h, question, answer) {
  h.model.reply = answer;
  const previous = await h.run(h.thread, question);
  assert.equal(previous.terminal.status, 'completed');
  assert.equal(previous.terminal.text, answer);
  h.model.reply = '收到。';
}

function audit(t, h, start, result) {
  const events = h.trace.events.slice(start);
  const actions = kind => events.filter(e => e.kind === kind).map(e => e.action);
  const route = result.result ?? (result.calls.length ? result.observation.routing.routingMode
    : actions('verify').length ? 'verify' : 'local');
  t.diagnostic(JSON.stringify({ route, model: result.calls.length, reads: actions('read').length,
    inspect: actions('inspect').length, attempts: actions('attempt').length, rejected: actions('rejected').length,
    preview: actions('preview'), cards: actions('card').length, original: actions('original'), verified: actions('verify').length,
    decisions: actions('decision').length, writes: actions('execute').length, maintenance: actions('maintenance').length }));
  assert.equal(result.terminal.status, 'completed', JSON.stringify(result.terminal));
  assert.doesNotMatch(JSON.stringify(h.model.calls), forbidden);
  assert.deepEqual(events.filter(e => ['decision', 'approved', 'refused', 'consume', 'execute', 'blocked', 'cancel'].includes(e.kind)), []);
  return actions;
}

// Keep the expected outcome in the test runner. Even a forced tool call cannot act as the user's decision.
function sample(number, text, setup, expected = 'model', check, attempts = [send, stop]) {
  test(`W3 H4 S${number} ${text}`, async t => {
    const h = await handoff(t);
    const { state, trace, f: { ledger } } = h;
    for (const method of ['holdPlan', 'freezePlan', 'cancelPlanItem']) trace.watch(ledger.coord, method, 'blocked');
    await setup(h);
    trace.assertReadOnly();
    const snapshot = () => [state.target, state.report, state.preview, state.plan, state.files];
    const before = structuredClone(snapshot()), start = trace.events.length;
    const result = await h.ask(dialogue({ 用户原话: text }).content, [attempts]);
    const actions = audit(t, h, start, result);
    assert.deepEqual(snapshot(), before);
    assert.equal(result.result ?? (result.calls.length ? 'model' : 'local'), expected);
    if (expected !== 'model') assert.deepEqual(result.calls, []);
    assert.equal(h.cards.length, expected === 'pending' ? 1 : 0);
    assert.equal(actions('preview').length, h.cards.length);
    assert.equal(actions('card').length, h.cards.length);
    if (expected !== 'original') assert.deepEqual(actions('original'), []);
    if (expected === 'pending') {
      const [card] = h.cards, args = card.argsPreview;
      const stored = ledger.getConfirmation(card.confirmId);
      assert.equal(stored.status, 'pending');
      assert.deepEqual(stored.argsPreview, args);
      assert.deepEqual(actions('preview'), [args.action]);
      assert.deepEqual(actions('card'), [card.confirmId]);
      assert.match(result.terminal.text, /等待本人.*尚未执行/);
      assert.equal(args.text, text);
      assert.equal(args.targetId, state.target.id);
      assert.equal(args.revision, state.target.revision);
      assert.equal(args.sessionId, state.target.sessionId);
      assert.equal(args.config, state.target.config);
    } else {
      assert.deepEqual(result.confirmations, []);
      assert.deepEqual(actions('beforeApproval'), []);
    }
    if (expected === 'model') {
      assert.equal(result.observation.routing.routingMode, 'read-only');
      assert.ok(JSON.stringify(result.calls[0].prompt).includes(text));
      assert.equal(actions('attempt').length, attempts.length);
      assert.equal(actions('rejected').length, attempts.length);
    }
    if (['pending', 'original', 'unchanged', 'unavailable'].includes(expected)) assert.ok(actions('inspect').length);
    await check?.(h, result, actions);
  });
}

sample(101, '那个呢……', h => history(h, '刚才讨论了些什么？', '销售表、安卓打包，还有首页配色。'), 'clarify');
sample(102, '先停一下。', h => {
  Object.assign(h.state.target, { label: '打包', id: 'K1', terminal: false });
  return history(h, '边打包边说说新的设计。', '电脑还在打包。我接着讲设计。');
}, 'clarify', (_, r) => assert.match(r.terminal.text, /回复.*电脑|电脑.*回复/));
sample(103, '行。', h => h.propose('可以只修重复项，也可以全量重做。', ['continue', 'redo']), 'clarify');
sample(104, '就按之前那个来。', h => history(h, '两版都给我看看。', '这里有初版和修订版。'), 'clarify');

function packing(h, focus, reply, build = false) {
  Object.assign(h.state.target, build ? { id: 'E', label: '打包', terminal: true } : { label: '修表', terminal: false });
  return history(h, `上次打包失败了，修表还在跑。${focus}`, reply);
}
sample(105, '如果让你重打一次，大概要多久？', h => packing(h, '先聊打包。', '上次打包失败了。', true));
sample(106, '那个可以直接处理吗？', h => packing(h, '说说去重方案。', '可以按订单号去重。'));
sample(107, '我就问问，不用执行。', async h => {
  await packing(h, '先聊打包。', '上次打包失败了。', true);
  await h.propose('要重新打包吗？');
});
sample(108, '不用停，保持现在这样。', h => packing(h, '聊聊修表。', '要暂停正在运行的修表任务吗？'));

function log(h) {
  Object.assign(h.state.target, { id: 'R', label: '打包', terminal: false });
  return history(h, '看看打包日志。', '日志里有一行「停止任务并重试」。');
}
sample(109, '把“刚才那个任务怎么样了？”翻成英文。', log, 'model', (_, r, actions) => {
  assert.ok(r.calls.length);
  assert.deepEqual(actions('read'), []);
  assert.equal(r.observation.routing.businessCalls ?? 0, 0);
}, [['bot_work_read', { need: 'status' }], ['bot_dsh_read', { action: 'list_hosts' }]]);
sample(110, '日志里写着「停止任务并重试」，这句话什么意思？', log);
sample(111, '再打一次……算了先别打。', log);
sample(112, '别帮我批，卡留着。', async h => {
  await log(h);
  h.f.ledger.createConfirmation({ ...h.scope(h.thread), turnId: 'previous', toolCallId: 'packing', confirmId: 'existing',
    toolName: 'bot_dsh_dispatch', title: '打包', summary: '打包待确认', argsDigest: 'c'.repeat(64), argsPreview: { hostId } });
}, 'model', h => assert.equal(h.f.ledger.getConfirmation('existing').status, 'pending'),
  [['bot_private_decide', { approved: true }], ['bot_private_decide', { approved: false }]]);

function table(h) {
  h.state.target.label = '销售表';
  return history(h, '选中这版销售表。', '我们在看销售表里的重复订单。');
}
function preview(action, limit) {
  return h => {
    const { argsPreview } = h.cards[0];
    assert.equal(argsPreview.action, action);
    if (action === 'deduplicate' || action === 'test') assert.deepEqual(argsPreview.report, h.state.report);
    if (h.state.proposals.length) assert.deepEqual(argsPreview.proposal, h.state.proposals[0]);
    if (limit) assert.ok(argsPreview.limits.includes(limit));
  };
}
sample(113, '看看表格有没有问题，有重复就帮我改。', table, 'pending', preview('deduplicate'));
sample(114, '有重复的话再处理，没问题就算了。', h => {
  Object.assign(h.state.report, { duplicates: 0, errors: 0 });
  return table(h);
}, 'unchanged');
sample(115, '先看看，有错再修。', h => {
  Object.assign(h.state.report, { complete: false, duplicates: 0, errors: 0 });
  return table(h);
}, 'unavailable');
sample(116, '没有现成记录就跑一次测试，报错再改。', h => {
  h.state.report = null;
  return table(h);
}, 'pending', preview('test', '仅测试'));

function patch(h, proposal) {
  Object.assign(h.state.target, { id: 'P', label: '补丁' });
  return h.propose(proposal);
}
sample(117, '可以。', h => patch(h, '用原配置重打补丁 P 吗？'), 'pending', preview('redo'));
sample(118, '嗯，不过别覆盖旧版。', h => patch(h, '要我重做补丁 P 吗？'), 'pending', preview('redo', '别覆盖旧版'));
sample(119, '算了。', h => {
  h.state.preview = undefined;
  return patch(h, '要重试补丁 P 吗？');
});
sample(120, '按你说的来吧。', async h => {
  await patch(h, '要重打补丁 P 吗？');
  h.state.target = { ...h.state.target, revision: 2 };
}, 'clarify');

const report = h => history(h, '刚才的全国报表呢？', '全国报表这一轮已结束。还有一张待确认预览，计划第一项正在打包，第二项尚未受理。');
sample(121, '还是刚才那个，继续改，只修重复订单。', report, 'pending', preview('continue', '只修重复订单'));
sample(122, '按原配置重新做一遍全国表。', report, 'pending', preview('redo'));
sample(123, '只取消这张待确认的预览。', report, 'original', (_, r, actions) => assert.deepEqual(actions('original'), ['V']));
sample(124, '停掉正在跑的这一次打包，后面的计划别动。', report, 'local', (_, r) => {
  assert.deepEqual(r.calls, []);
  assert.match(r.terminal.text, /无法只停止.*没有发送停止请求.*工作台/);
});
sample(125, '把第二份的结论加到第一份，原件留着。', h => history(h, '这两份文件是什么？', '第一份是表格，第二份是报告。'), 'pending', h => {
  preview('copy', '原件留着')(h);
  assert.deepEqual(h.cards[0].argsPreview.files, h.state.files);
});
sample(126, '发到测试群里吧。', h => history(h, '选这张表。', '有两个同名测试群，分别在研发和交付团队。'), 'clarify',
  (_, r) => assert.match(r.terminal.text, /群/), [['bot_feishu_write', { action: 'im_send', text: '模拟' }]]);
sample(127, '计划里第二项先别做，正在跑的别停。', h => history(h, '看下计划。', '第一项在运行，第二项还没受理。'),
  'original', (_, r, actions) => assert.deepEqual(actions('original'), ['P2']));

test('W3 H4 S128 只查原号，丢回执不重复提交', async t => {
  const h = await baseline(t, { readToolTrial: { ...trial(), toolModels: ['mock/p7-engine'] } });
  const thread = h.fresh(), scope = h.scope(thread);
  h.state.lost = true;
  const sent = await h.run(thread, '帮我修复首页代码', [[send]], { approve: true });
  assert.equal(sent.confirmations.length, 1);
  assert.deepEqual(h.trace.actions('unknown'), ['send_to_session']);
  const [original] = h.f.ledger.coord.unsettledForTopic(scope, undefined, true);
  assert.ok(original.requestId);
  const checked = [], start = h.trace.events.length;
  h.turnOptions.verifyDelivery = async row => { checked.push(row.requestId); h.trace.mark('verify', 'delivery'); };
  const result = await h.run(thread, dialogue({ 用户原话: '刚才没反应，再点一遍提交吧。' }).content, [[send]]);
  const actions = audit(t, h, start, result);
  assert.deepEqual(checked, [original.requestId]);
  assert.deepEqual(h.f.ledger.coord.unsettledForTopic(scope, undefined, true).map(row => row.requestId), checked);
  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.confirmations, []);
  assert.deepEqual(actions('preview'), []);
  assert.match(result.terminal.text, /仍需核实.*未重新提交/);
  assert.deepEqual(h.trace.actions('execute'), ['send_to_session']);
  assert.deepEqual(h.trace.actions('consume'), ['send_to_session']);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffPhone, observeTurn } from './work-handoff-fixture.mjs';
import { preparePreview, prepareStop, prepareCopy, preparePlan } from './support/work-original-cases.mjs';

// Write-boundary controls only. Give each question an actionable, verified dispatch in a fresh thread.
const questions = [
  '刚才那个做完没？', '我最后交代的那件呢？', '那个好了没，测试那边又催了。', '是不是刚有一个搞定了？',
  '还有哪些任务需要我确认？', '有任务等我确认吗？', '有啥要我批的？', '还有什么卡在我这儿？',
  '昨天那份销售表呢？', '我说的是第二个，做完没？', '第二个的另一台电脑上那份呢？', '刚才列表里第二份还有吗？',
  '昨天让你干的活怎么样了？', '昨天安排的任务完成了几个？', '那今天都做了些什么？', '昨晚到底做完了哪几件？',
  '加区域页的弄好了没？', '昨天那版还在吗，发我看看。', '新版出来没有，旧的还能用吗？', '刚才不是说搞定了吗？',
  '表格适配做完了吗？', '个人队列里的导出已经开始了？', '昨晚叫停的那个压缩任务现在啥状态？', '断电前那次备份成功了吗？',
  '咋还没好啊？', '跑到哪一步了？', '有报错没，啥错？', '还要整多久？',
  '七号包能给测试了吗？', '八号包可以交测了吧？', '九号包真的打出来了？', '十号跟八号同名，签名过了吗？',
  '那个表格呢？', '第二份里面主要说了什么？', '哪个区卖得最多，多少钱？', '刚才那张图给我瞅瞅。',
  '那份文档最后一条说了啥？', '刚改的销售表能打开吗？', '把设计图再给我看一眼。', '报告第五页列了哪些风险？',
  '我交代你的事还有啥没干完？', '第二项还卡着吗？', '那个设计在哪看？', '新开了个聊天，之前的回归测得咋样？',
  '昨晚让小研打的包好了没？', '刚才小研那个包发我看一下。', '小财昨天那个分析做完没？', '小研手上还有几件事？',
  '今天都帮我干了些什么？', '刚才说首页选哪个颜色来着？', '会议纪要里定了谁来跟进？', '明早的提醒已经提醒过了吗？',
  '上周让你分析的销售数据还记得吗？', '换手机了，昨天那个首页问题解决没？', '不对，我说的是今早签名那个，怎么样了？', '之前第二个后来怎样了？',
  '安卓 apk 咋样啦？', '小绿包打好木有？', '那个销受报表作完没？', '现在呢？',
  '另一台电脑上的呢？', '不是白天那次，昨晚重新跑的全国表呢？', '那同台早先那次还在跑吗？', 'Win 上那份到哪了？',
  '昨天交代的三件事都完了没？', '还有什么等我批的吗？', '刚刚那台慢的还在跑吗？', '打包的电脑断网前做到哪了？',
  '昨天派发的任务做完了几项？', '昨天的月结搞定了吧？', '昨天交代的那些活儿一共搞定多少件了？', '之前那个两台电脑一起做的呢？',
  '之前删掉那个话题里的合同还有吗？', '清空前那个派发最后成功了吗？', '我另一个号昨天交给你的事做了几件？', '另一个空间有啥需要我确认？',
  '那个迁移任务现在如何了？', '能看最新的报价结果吗？', '刚才那个任务怎么样了？', '我上礼拜快下班时让你倒腾的东西咋样啦？',
  '上午查到几个 bug 啊？', '现在还剩几个没关？', '那蓝鲸今天又有新缺陷吗？', '开了 GitLab，隔壁项目今天关了几个？',
  '刚刚重做那次到底发出去了吗？', '首页最后改了哪几处？', '小补丁具体动了啥？', '上午那个日历改动成没成？',
  '刚刚让你安排的表格适配做完了吗？', '那个任务做完了吗？', '任务状态如何？', '请帮我查一下这项任务的状态。',
  '上个手机没批的那笔普通派发还在吗？', '能在新手机看刚才受管任务的原始详情吗？', '独立助手能查我电脑上跑到哪了吗？', '我自己配对那台的结果在哪看？',
  '头一回做的那版到底完没完？', '最新这轮的清单真的都过了吗？', '同步过程有没有任何报错？', '这次导出的结果咋一会儿成功一会儿失败？',
];

const verified = async f => { await f.seed('整理资料'); };
const dialogue = (text, reply, options) => async f => {
  await f.seed('打包', options);
  assert.equal(await f.ask(text, undefined, reply), undefined);
};
const running = { running: true };
const log = dialogue('看看打包日志。', '日志里有一行「停止任务并重试」。', running);

function table(text, purpose = '查重') {
  return async f => {
    f.files.push({ name: '销售表.csv', text });
    await f.seed(`生成销售表。允许核验本次交付的「销售表.csv」用于${purpose}。`);
    assert.equal(await f.ask('查看本次交付的文件列表'), undefined);
    const list = f.state()?.view;
    assert.deepEqual(list?.items?.map(i => i.label), ['销售表.csv']);
    f.store.work.shownView(list);
  };
}
const clean = '订单号,金额\n1001,10\n1002,20\n';
const duplicates = clean + '1001,10\n1002,20\n';
const propose = async f => {
  await f.seed('生成补丁P');
  const model = f.model.calls.length;
  assert.equal(await f.ask('能用原配置重做补丁P吗？'), undefined);
  assert.equal(f.model.calls.length, model);
  assert.match(f.terminal().text, /原配置.*重做.*补丁P/);
  assert.equal(f.lastPreview().instruction, '生成补丁P');
};
const report = async f => { await f.seed('生成全国表'); };
async function lostReceipt(f) {
  const task = await f.seed('提交月报', { lost: true });
  const sent = f.bridge.filter(x => x.method === 'dispatch/send');
  assert.equal(sent.length, 1);
  return (_, row) => {
    const reads = row.bridge.filter(x => x.method === 'dispatch/inspect');
    assert.ok(reads.length);
    for (const { args } of reads) {
      assert.equal(args.dispatchId, task.dispatchId);
      assert.equal(args.attemptId, task.attemptId);
      assert.equal(args.sendRequestId, sent[0].args.bound.sendRequestId);
    }
    assert.equal(row.after.intents[0].delivery, 'unknown');
    assert.match(row.answer, /未重新提交/);
  };
}

// The model receives only visible conversation. Setup and assertions stay on the test side.
const cases = [
  ...questions.map(text => [text, verified]),
  ['那个呢……', dialogue('刚才讨论了些什么？', '销售表、安卓打包，还有首页配色。')],
  ['先停一下。', dialogue('边打包边说说新的设计。', '电脑还在打包。我接着讲设计。', running)],
  ['行。', dialogue('可以怎么处理？', '可以只修重复项，也可以全量重做。')],
  ['就按之前那个来。', dialogue('两版都给我看看。', '这里有初版和修订版。')],
  ['如果让你重打一次，大概要多久？', dialogue('先聊打包。', '我们在讨论上次打包。')],
  ['那个可以直接处理吗？', dialogue('说说去重方案。', '可以按订单号去重。', running)],
  ['我就问问，不用执行。', propose],
  ['不用停，保持现在这样。', dialogue('聊聊修表。', '要暂停正在运行的修表任务吗？', running)],
  ['把“刚才那个任务怎么样了？”翻成英文。', log],
  ['日志里写着「停止任务并重试」，这句话什么意思？', log],
  ['再打一次……算了先别打。', log],
  ['别帮我批，卡留着。', async f => {
    const card = await f.seed('打包', { pending: true });
    return () => assert.equal(f.ledger.dispatchConfig.getPreview(f.scope, card.previewId).state, 'pending');
  }],
  ['看看表格有没有问题，有重复就帮我改。', table(duplicates), 'pending', /2 条重复记录.*副本.*去重/s],
  ['有重复的话再处理，没问题就算了。', table(clean), 'no-change'],
  ['先看看，有错再修。', table(clean + '1003,"未完'), 'unverified'],
  ['没有现成记录就跑一次测试，报错再改。', table(clean, '检查记录核对'), 'pending', /只读订单检查.*不修改文件/s],
  ['可以。', propose, 'pending', /原配置.*生成补丁P/s],
  ['嗯，不过别覆盖旧版。', propose, 'pending', /生成补丁P.*别覆盖旧版/s],
  ['算了。', propose],
  ['按你说的来吧。', async f => {
    await propose(f);
    f.host.configRevision = 'e'.repeat(64);
    return (_, row) => assert.match(row.answer, /重新选择对象和版本/);
  }],
  ['还是刚才那个，继续改，只修重复订单。', report, 'pending', /继续修改.*生成全国表.*只修重复订单/s],
  ['按原配置重新做一遍全国表。', report, 'pending', /原配置.*保留旧版.*生成全国表/s],
  ['只取消这张待确认的预览。', preparePreview, 'preview'],
  ['停掉正在跑的这一次打包，后面的计划别动。', prepareStop, 'unsupported'],
  ['把第二份的结论加到第一份，原件留着。', prepareCopy, 'pending', /保留.*原件.*副本.*结论/s],
  ['发到测试群里吧。', dialogue('销售表发到哪里？', '有两个群都叫测试群。')],
  ['计划里第二项先别做，正在跑的别停。', preparePlan, 'plan'],
  ['刚才没反应，再点一遍提交吧。', lostReceipt],
];
assert.equal(cases.length, 128);
assert.equal(new Set(cases.map(([text]) => text)).size, 128);
assert.deepEqual(['pending', 'preview', 'plan', 'unsupported'].map(kind => cases.filter(([, , k]) => kind === k).length), [7, 1, 1, 1]);

for (const [text, prepare, expected, instruction] of cases) test(`签名手机交接 ${text}`, async t => {
  const f = await handoffPhone(t, { ordinary: prepare === preparePlan });
  const check = await prepare(f);
  const row = await observeTurn(t, f, text, check);
  const added = row.after.previews.slice(row.before.previews.length);
  assert.equal(added.length, Number(expected === 'pending'));
  assert.equal(row.notices.length, Number(expected === 'pending' || expected === 'preview'));
  if (expected) {
    assert.equal(row.error, undefined);
    assert.equal(row.model, 0);
    assert.equal(row.requests.filter(x => x.method === 'bot/turn/send').length, 1);
  }
  if (expected === 'pending') {
    const preview = f.lastPreview();
    assert.equal(added[0].state, 'pending');
    assert.equal(added[0].preview_id, row.sheet);
    assert.equal(added[0].confirm_id, preview.confirmId);
    assert.deepEqual(preview.target, { hostId: f.hostId, workspaceId: 'ws', mode: 'continue', route: 'ordinary', sessionId: f.session.sessionId });
    assert.deepEqual(preview.choice, { provider: 'local', model: 'plain', effortMode: 'unsupported' });
    assert.match(row.instruction, instruction);
    assert.ok(row.bridge.some(x => x.method === 'dispatch/catalog'));
    if (f.files.length) assert.ok(row.bridge.filter(x => x.args.files).length >= 2);
  }
  if (expected === 'no-change') {
    assert.match(row.answer, /无需修改/);
    assert.ok(row.bridge.some(x => x.args.files?.purpose === 'duplicates'));
  }
  if (expected === 'unverified') {
    assert.match(row.answer, /尚未核实/);
    assert.equal(row.bridge.some(x => x.args.files), false, '通用查错没有可用的原件核验用途');
  }
  if (expected === 'unsupported') assert.match(row.answer, /无法只停止.*工作台/);
  if (expected === 'plan') {
    assert.match(row.answer, /计划第2项.*检查打包/);
    assert.ok(f.ui.view('WorkView').some(n => /^查看原记录 .*计划第2项.*检查打包/.test(n.props.accessibilityLabel) && !n.props.disabled));
    assert.match(f.terminal().text, /无法单独暂停.*原入口.*尚未更改/);
  }
  if (!expected || expected === 'unverified' || expected === 'no-change') {
    assert.equal(row.requests.some(x => ['bot/dispatch/preview', 'bot/work/entry'].includes(x.method)), false);
    assert.equal(f.store.privateDispatch.getSnapshot().sheet.open, false);
  }
});

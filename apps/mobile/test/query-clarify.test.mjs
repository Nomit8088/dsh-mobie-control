import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import * as p from '@dsh-mobile/protocol';
import { createTaskHarness } from './support/bot-task-harness.mjs';
import { mount } from './p5-loop-ui.mjs';
import { renderBot } from './personal-bot-render.mjs';
import { PersonalBot } from '../src/personal/bot/bot.ts';
import { personalWorkQuestion } from '../src/chat/work-source.ts';
import { managedDetailQuestion } from '../src/store/bot-work.ts';

async function chat(t, managed = false) {
  const h = await createTaskHarness(t, { history: () => [], storeOptions: { workLookup: !managed },
    handleTask: ({ method }, ok, fail) => method === 'bot/task/list' ? ok({ items: [], syncedAt: Date.now() })
      : fail('permission/denied', 'denied') });
  const { store, account, botId, nodeId, accountId } = h;
  if (!managed) {
    const threadId = p.botMainThreadId(botId, accountId);
    h.setCaps([p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_COORD_VIEW,
      p.BOT_CAP_WORK_LOOKUP, p.BOT_CAP_WORK_ENTRY]);
    h.setMarkers({ threadId, threadsSummary: { activeThreadId: threadId, totalCount: 1 },
      coordView: true, dshDispatch: true, workLookup: true });
  }
  await store.openBot(nodeId, botId);
  const active = () => store.getSnapshot().active;
  assert.equal(active().connectionState, 'connected', active().lastError);
  const ui = mount({ store, active, account, variant: true });
  const read = async text => {
    assert.deepEqual(await store.sendMessage(text), { ok: true, status: 'lookup' });
    return ui.text(ui.view('WorkView'));
  };
  const calls = () => h.rpcCalls.filter(c => /^(?:bot\/(?:turn|work)\/|bot\/task\/get)/.test(c.method));
  return { ...h, active, read, calls };
}

test('未展示原序时逐项说明待查内容，不投递、不猜位置', async t => {
  const h = await chat(t);
  for (const [text, intent] of [['上次第四个进展如何？', '进度'], ['第三个怎么样了？', '进度'],
    ['之前第二项卡在哪？', '卡点'], ['第一份里面写了什么？', '文件内容'], ['刚才第三份还能打开吗？', '文件']]) {
    const answer = await h.read(text);
    assert.match(answer, /顺序.*重新选择.*名称/);
    assert.ok(answer.includes(intent), answer);
  }
  assert.deepEqual(h.calls(), []);
  assert.deepEqual(h.active().messages, []);
});

test('受管入口按当前设备会话核权，普通待办与任务中心权限分开', async t => {
  for (const managed of [true, false]) {
    const h = await chat(t, managed);
    assert.equal(h.store.work.enabled, !managed);
    assert.equal(h.active().tasks.supported, managed);
    const answer = await h.read('换了设备以后，还能查受管任务里的原文吗？');
    assert.match(answer, /这台手机无法.*读取.*原始详情.*原设备.*任务中心/);
    assert.match(answer, managed ? /设备登记授权.*本机已获授权/ : /普通派发.*不包含受管任务详情/);
    assert.deepEqual(h.calls(), []);
    assert.deepEqual(h.active().messages, []);
  }
  for (const text of ['查普通派发的进度', '删除受管任务的原始记录', '查看受管任务详情并提交']) {
    assert.equal(managedDetailQuestion(text), false);
  }
});

test('托管聊天只引导到独立工作台，电脑查询不自动切换或探查', async t => {
  const h = await chat(t);
  const answer = await h.read('个人工作台上交付的结果在哪里看？');
  assert.match(answer, /托管 Bot.*连接与设备.*工作台.*授权.*原会话.*结果/);
  assert.equal(h.store.work.getSnapshot().personal, true);
  assert.deepEqual(h.calls(), []);
  assert.deepEqual(h.active().messages, []);
});

test('独立 Bot 在登记操作前拦下未点名连接的电脑查询，保留草稿和工作台入口', async () => {
  const thread = { threadId: 'main', title: '主话题', isMain: true, pinned: false, archived: false,
    messageCount: 0, lastMessageAt: null, createdAt: 1, updatedAt: 1 };
  const bot = new PersonalBot({ connectionId: 'local', check() {}, dispatch: assert.fail,
    binding: { kind: 'bot', name: '示例', targetId: 'local', bindingId: 'test', grantRev: 1, deviceKey: 'key' },
    context: { kind: 'bot', targetId: 'local', ownerRef: 'owner', botId: 'test', activeThreadId: 'main',
      features: { turnStatus: true, threadsSummary: true } },
    supports: method => p.PERSONAL_METHODS.bot.includes(method),
    native: { personalStorageGet: async () => null, personalStorageSet: assert.fail, randomBytes: assert.fail },
    read: async method => method === 'bot/thread/list' ? { threads: [thread] }
      : { threadId: 'main', items: [], hasMore: false, nextCursor: null } });
  await bot.load();
  const { field, render } = renderBot(bot);
  const text = '能查电脑上的编译进度吗？';
  assert.equal(personalWorkQuestion(text), false);
  assert.equal(personalWorkQuestion('电脑文件怎么压缩？', true), false);
  assert.equal(personalWorkQuestion('电脑任务管理器怎么打开？', true), false);
  field('输入消息').onChangeText(text);
  field('发送').onPress();
  await tick();
  assert.match(JSON.stringify(render()), /独立个人 Bot.*没有查询电脑任务的权限.*已配对.*工作台.*原会话/);
  assert.ok(field('返回连接列表'));
  assert.equal(field('输入消息').value, text);
  assert.deepEqual(bot.getSnapshot().operations, []);
  bot.dispose();
});

test('手机保留节点的澄清终帧，不显示零项或无匹配', async t => {
  const h = await chat(t);
  h.setHandler(({ method, args }, ok) => {
    if (method !== 'bot/work/lookup') return false;
    ok({ schemaVersion: 1, requestId: args.requestId, threadId: args.threadId, seq: 1, phase: 'final',
      viewRef: 'choice', outcome: 'choose', coverage: 'unknown', prompt: '要核对哪台电脑的进度？' });
    return true;
  });
  const answer = await h.read('那项任务进度如何？');
  assert.match(answer, /要核对哪台电脑的进度/);
  assert.doesNotMatch(answer, /匹配|0 项|没有符合|无法核实/);
  assert.deepEqual(h.calls().map(c => c.method), ['bot/work/lookup']);
});

test('普通派发只按当前授权查待办，不把旧设备标识当作权限', async t => {
  const h = await chat(t);
  h.setHandler(({ method, args }, ok) => {
    if (method !== 'bot/work/lookup') return false;
    ok({ schemaVersion: 1, requestId: args.requestId, threadId: args.threadId, seq: 1, phase: 'final',
      viewRef: 'dispatch', outcome: 'unavailable', coverage: 'unknown' });
    return true;
  });
  await h.read('请查一下旧设备上未审批的普通派发。');
  assert.deepEqual(h.calls().map(c => c.args.query), [{ need: 'pending', hint: '普通派发' }]);
  assert.deepEqual(h.active().messages, []);
});

test('按展示顺序查唯一图片，改查另一台时仅携带原锚点，纠正日期时清除旧位置', async t => {
  const h = await chat(t);
  h.setHandler(({ method, args }, ok) => {
    if (method === 'bot/turn/send') { ok({ status: 'completed' }); return true; }
    if (method !== 'bot/work/lookup') return false;
    const labels = args.viewRef ? ['示意图.png'] : ['摘要.txt', '示意图.png'];
    ok({ schemaVersion: 1, requestId: args.requestId, threadId: args.threadId, seq: 1, phase: 'final',
      viewRef: args.viewRef ? 'detail' : 'list', outcome: 'found', coverage: 'complete', count: labels.length,
      items: labels.map((label, i) => ({ label, ref: `row${i}`, observedAt: 1, evidence: ['proof'], artifact: 'declared' })) });
    return true;
  });
  for (const [text, related] of [['另一台机器上的进度呢？', true], ['不对，改问昨晚那轮的进度。', false]]) {
    await h.read('那项任务进度如何？');
    await h.read('那张图片给我看一下。');
    const { query, ordinal, viewRef } = h.calls().at(-1).args;
    assert.deepEqual([query.need, ordinal, viewRef], ['artifact', 2, 'list']);
    assert.equal((await h.store.sendMessage(text)).ok, true);
    const request = h.calls().at(-1);
    assert.equal(request.method, 'bot/turn/send');
    assert.equal(request.args.text, text);
    const context = request.args.workContext;
    assert.deepEqual([context.viewRef, context.ordinal], related ? ['detail', 1] : [undefined, undefined]);
  }
});

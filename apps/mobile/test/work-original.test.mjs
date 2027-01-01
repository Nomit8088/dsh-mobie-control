import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { DISPATCH_CONFIG } from '../src/chat/private-chat-variant.ts';
import { PrivateDispatchController } from '../src/store/private-dispatch.ts';
import { createTaskHarness, HOST_1, waitFor } from './support/bot-task-harness.mjs';

// Real mobile sender and signed socket, simulated responses at the original business boundary.
async function phone(t, old = false) {
  const h = await createTaskHarness(t, { history: () => [], storeOptions: { workLookup: true },
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_WORK_LOOKUP, p.BOT_CAP_DSH_DISPATCH,
      p.BOT_CAP_COORD_VIEW, p.BOT_CAP_COORD_TOPICS, p.BOT_CAP_PENDING_DISPATCH, p.BOT_CAP_COORD_PLAN,
      ...(old ? [] : [p.BOT_CAP_WORK_ENTRY])] });
  const { store, botId, accountId, nodeId, rpcCalls } = h;
  const threadId = p.botMainThreadId(botId, accountId);
  h.setMarkers({ threadId, threadsSummary: { activeThreadId: threadId, totalCount: 1 }, workLookup: true,
    coordView: true, coordTopics: true, pendingDispatch: true, coordPlan: true, dshDispatch: true });
  const card = { confirmId: 'dispatch_1', revision: 2, toolCallId: 'call', turnId: 'turn', argsDigest: 'a'.repeat(64),
    expiresAt: Date.now() + 60_000, preview: { title: '核对', summary: '普通派发', action: 'create_and_send',
      hostId: HOST_1, hostName: '电脑', workspaceName: '工作区', instruction: '核对原件' } };
  const goal = { goalId: 'g_plan', title: '独立计划', originThreadId: threadId, revision: 3, updatedAt: 1, hold: false };
  const items = ['running', 'unknown'].map((execution, i) => ({ itemId: `i_${i}`, revision: i + 1,
    route: 'ordinary', delivery: i ? 'prepared' : 'accepted', execution, pending: 'none', freshness: 'current', updatedAt: 1 }));
  const plan = { goalId: goal.goalId, revision: goal.revision, syncedAt: 1,
    items: items.map(row => ({ ...row, label: row.itemId, dependsOn: [], ready: true })),
    summary: { total: 2, received: 1, ready: 1, successful: 0, failed: 0, blocked: 0 } };
  const entryRef = `we_${randomUUID()}`;
  const reply = { entry: { kind: 'dispatch', threadId, confirmId: card.confirmId, revision: card.revision },
    items: [{ ref: 'only', observedAt: 1, entryRef, label: 'DEVICE_ONLY', evidence: ['proof'] }] };
  h.setHandler(({ method, args }, ok, fail, socket) => {
    switch (method) {
      case 'bot/dsh/connection': ok({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: '电脑', displayAlias: null, online: true }] }); break;
      case 'bot/coord/watch': ok({ enabled: args.enabled }); break;
      case 'bot/dispatch/pending': ok({ items: [card] }); break;
      case 'bot/coord/list': {
        const respond = (revision = goal.revision) => {
          goal.revision = revision;
          ok({ goals: [{ ...goal, originThreadId: args.threadId }], syncedAt: 1 });
        };
        if (reply.holdList) reply.holdList(respond); else respond();
        break;
      }
      case 'bot/coord/get': ok({ goal: { ...goal, originThreadId: args.threadId }, items, lastSeq: 0, syncedAt: 1 }); break;
      case 'bot/coord/plan': ok(plan); break;
      case 'bot/work/lookup': case 'bot/turn/send': {
        const view = { schemaVersion: 1, threadId, requestId: args.requestId, seq: 1, viewRef: randomUUID(), phase: 'final',
          coverage: 'complete', outcome: 'found', items: reply.items };
        if (method === 'bot/work/lookup') ok(view);
        else { socket.send(JSON.stringify({ t: 'bot/work/view', ...view })); ok({ status: 'completed' }); }
        break;
      }
      case 'bot/work/entry': {
        const respond = () => ok({ schemaVersion: 1, entry: reply.entry });
        if (reply.hold) reply.hold(respond); else respond();
        break;
      }
      default: return false;
    }
    return true;
  });
  await store.refreshDirectory();
  await store.openBot(nodeId, botId);
  const context = store.getSnapshot().active.context;
  await store.dshConnection(context, { action: 'list' });
  await waitFor(() => store.coord.getSnapshot()?.busy === false);
  const send = async text => {
    assert.equal(store.tryCoordQuery(text), false);
    assert.equal((await store.sendMessage(text)).ok, true);
    const state = store.work.getSnapshot();
    assert.ok(state?.view);
    store.work.shownView(state.view);
    return state;
  };
  const open = (state, workbench) => store.openWorkEntry(state, 1, assert.fail, workbench);
  const calls = method => rpcCalls.filter(r => r.method === method).map(r => r.args);
  t.after(() => assert.deepEqual(rpcCalls.filter(r => /\/(?:hold|cancel|decide|confirm|prepare|revise|respond)$/.test(r.method)), []));
  return { ...h, calls, send, open, threadId, card, plan, reply };
}

test('私聊按本人待批、待答和全部待办分流，原号及修订匹配才聚焦派发卡', async t => {
  const f = await phone(t);
  const approval = { need: 'pending', scope: 'visible', hint: '待审批' };
  for (const text of ['还有哪些任务需要我确认？', '有任务等我确认吗？', '有啥要我批的？', '还有什么等我批的吗？']) {
    await f.send(text);
    assert.deepEqual(f.calls('bot/work/lookup').at(-1).query, approval);
  }
  await f.send('还有什么卡在我这儿？');
  assert.deepEqual(f.calls('bot/work/lookup').at(-1).query, { need: 'pending', scope: 'visible' });
  await f.send('有哪些需要我回答的问题？');
  assert.deepEqual(f.calls('bot/work/lookup').at(-1).query, { need: 'pending', scope: 'visible', hint: '待回答' });
  const state = await f.send('上个手机没批的那笔普通派发还在吗？');
  assert.deepEqual(f.calls('bot/work/lookup').at(-1).query, { need: 'pending', hint: '普通派发' });
  assert.deepEqual(f.calls('bot/turn/send'), []);
  assert.ok(f.store.canOpenWorkEntry(state, 1));
  await f.open(state);
  const coord = f.store.coord;
  assert.deepEqual(coord.getSnapshot().focusPending, { confirmId: f.card.confirmId, revision: 2 });
  assert.deepEqual(f.calls('bot/work/entry'), [{ schemaVersion: 1, threadId: f.threadId,
    viewRef: state.view.viewRef, entryRef: f.reply.items[0].entryRef }]);
  coord.closeOriginal();
  f.card.revision++;
  await f.open(state);
  assert.equal(coord.getSnapshot().focusPending, undefined);
  assert.doesNotMatch(JSON.stringify([f.store.getSnapshot(), [...f.storage.map]]), /DEVICE_ONLY|we_[a-f0-9-]{36}/);
});

test('宿主入口只交只读关联键，切题后的迟到回包不得跳转', async t => {
  const f = await phone(t);
  const interactionKey = `ik_${randomUUID()}`;
  f.reply.entry = { kind: 'workbench', hostId: HOST_1, sessionId: 'original', interactionKey };
  const state = await f.send('有哪些需要我回答的问题？');
  const opened = [];
  await f.open(state, (...args) => opened.push(args));
  assert.equal(opened[0][0].sessionId, 'original');
  assert.deepEqual(opened[0][1], { interactionKey });
  const gate = Promise.withResolvers();
  f.reply.hold = gate.resolve;
  const opening = f.open(state, (...args) => opened.push(args));
  const release = await gate.promise;
  await f.store.selectThread(`t:${f.botId}:${f.accountId}:other123`);
  release(); await opening;
  assert.equal(opened.length, 1);
  assert.equal(f.store.work.getSnapshot(), null);
  assert.doesNotMatch(JSON.stringify([f.store.getSnapshot(), [...f.storage.map]]), /DEVICE_ONLY|ik_[a-f0-9-]{36}/);
});

test('在途列表刷新尊重期间打开或关闭的原计划，换版不恢复焦点', async t => {
  const f = await phone(t), coord = f.store.coord;
  const plan = await coord.plan(f.plan.goalId);
  coord.shownPlan(plan);
  const entry = { kind: 'plan', threadId: f.threadId, goalId: plan.goalId, itemId: 'i_1', revision: 2 };
  for (const action of ['open', 'close', 'changed']) {
    const gate = Promise.withResolvers();
    f.reply.holdList = gate.resolve;
    const refresh = coord.refresh();
    const release = await gate.promise;
    if (action === 'close') coord.closeOriginal();
    else assert.equal(await coord.openOriginal(entry, () => true, 2), true);
    release(action === 'changed' ? 4 : 3);
    await refresh;
    assert.equal(coord.getSnapshot().focusItemId, action === 'open' ? 'i_1' : undefined);
  }
});

test('只绑定已展示计划原序，重验后仅打开未受理单项，重排或受理即失效', async t => {
  const f = await phone(t), coord = f.store.coord;
  const plan = await coord.plan(f.plan.goalId);
  assert.equal(coord.planSelection(2), undefined);
  coord.shownPlan(plan);
  const state = await f.send('计划里第二项先别做，正在跑的别停。');
  const { workContext } = f.calls('bot/turn/send')[0];
  assert.equal(workContext.viewRef, plan.goalId);
  assert.equal(workContext.ordinal, 2);
  f.reply.entry = { kind: 'plan', threadId: f.threadId, goalId: plan.goalId, itemId: 'i_1', revision: 2 };
  await f.open(state);
  assert.equal(coord.getSnapshot().focusItemId, 'i_1');
  coord.closeOriginal();
  f.plan.items.reverse();
  await f.open(state);
  assert.equal(coord.getSnapshot().focusItemId, undefined);
  f.plan.items.reverse()[1].delivery = 'accepted';
  await f.open(f.store.work.getSnapshot());
  assert.equal(coord.getSnapshot().focusItemId, undefined);
  assert.equal(f.calls('bot/coord/plan').length, 4);
});

test('跨文件修改只交用户原句和原序引用，原报告正文不入普通发送、快照和本机缓存', async t => {
  const f = await phone(t);
  f.reply.items = ['table', 'report'].map(ref => ({ ref, observedAt: 1, artifact: 'readable', evidence: ['proof'] }));
  const list = await f.send('那个任务做完了吗？');
  f.reply.items = [{ ...f.reply.items[1], facts: [{ kind: 'content', text: 'PRIVATE_CONCLUSION', evidence: ['proof'] }] }];
  await f.send('第二份的结论是什么？');
  const read = f.calls('bot/work/lookup').at(-1);
  assert.equal(read.ordinal, 2);
  assert.equal(read.query.need, 'content');
  const text = '把第二份的结论加到第一份，原件留着。';
  f.reply.items = [{ ref: 'result', observedAt: 1, evidence: ['proof'] }];
  await f.send(text);
  const [turn] = f.calls('bot/turn/send');
  assert.equal(turn.text, text);
  assert.deepEqual(turn.workContext, { timeZone: read.timeZone, viewRef: list.view.viewRef });
  const saved = JSON.stringify([f.store.getSnapshot(), [...f.storage.map]]);
  assert.ok(!saved.includes(list.view.viewRef));
  assert.doesNotMatch(JSON.stringify([turn, saved]), /PRIVATE_CONCLUSION/);
});

test('旧节点保留协调查询，不尝试打开未协商的入口', async t => {
  const f = await phone(t, true);
  assert.equal(f.store.tryCoordQuery('还有哪些任务需要我确认？'), true);
  const state = await f.send('那个任务做完了吗？');
  assert.equal(f.store.canOpenWorkEntry(state, 1), false);
  await f.open(state, assert.fail);
  assert.deepEqual(f.calls('bot/work/entry'), []);
});

test('原配置预览只重读原号，不准备新卡，换号、跨题或换版不能打开', { skip: !DISPATCH_CONFIG }, async () => {
  const calls = [], threadId = 'main:bot:me';
  const action = { previewId: 'pv', originRef: 'origin', originRevision: 1 };
  const preview = { ...action, revision: 2, source: { threadId }, expiresAt: Date.now() + 60_000,
    target: { hostId: HOST_1 }, catalog: { catalogRevision: 1 } };
  const conn = { context: { threadId, botId: 'bot', privateRecords: true, privateApproval: true, threadsSummary: {},
    dshDispatch: true, dispatchConfig: true, negotiatedCaps: [p.BOT_CAP_PRIVATE_APPROVAL, p.BOT_CAP_PRIVATE_RECORDS,
      p.BOT_CAP_THREADS, p.BOT_CAP_DISPATCH_CONFIG, p.BOT_CAP_DSH_DISPATCH] }, isOpen: () => true,
    rpc: async (method, args) => { calls.push([method, args.previewId]); return { preview: structuredClone(preview) }; } };
  const ctrl = new PrivateDispatchController({ getConnection: () => conn, getTopic: () => ({ threadId }),
    getOwnerKeys: () => ({ scope: 'demo', login: 'user' }), requests: {} });
  const open = () => ctrl.openFromActionResult(action, undefined, { expectedRevision: 2 });
  await open();
  assert.equal(ctrl.getSnapshot().sheet.preview.previewId, 'pv');
  for (const patch of [{ revision: 3 }, { previewId: 'other' }, { originRef: 'other' }, { source: { threadId: 'other' } }]) {
    Object.assign(preview, action, { revision: 2 }, patch);
    await open();
    assert.equal(ctrl.getSnapshot().sheet.preview, undefined);
  }
  assert.deepEqual(calls, Array(5).fill(['bot/dispatch/preview', 'pv']));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { createTaskHarness, waitFor } from './support/bot-task-harness.mjs';

const item = ref => ({ ref, label: `来源${ref}`, observedAt: 1, evidence: [`e_${ref}`], entryRef: `file_${ref}`, artifact: 'readable' });

// Exercise the actual per-socket frame filter and the store, with synthetic accounts and a loopback server.
async function setup(t, { twins = false, partial = false, hold = false, labels } = {}) {
  const timers = new Map();
  const workTimer = (fn, ms) => { timers.set(ms, fn); return () => timers.delete(ms); };
  const h = await createTaskHarness(t, { history: () => [], storeOptions: { workLookup: true, workTimer },
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_WORK_LOOKUP, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_COORD_VIEW] });
  const { account, store, nodeId, botId, accountId } = h;
  const directory = await account.listBots(), bots = directory.value.bots, [local] = bots;
  if (twins) for (const id of ['left', 'right']) bots.push({ ...local, nodeDisplayName: id,
    bot: { ...local.bot, botId: id, displayName: '小研' } });
  account.listBots = async () => directory;
  const connect = account.connectBot;
  account.connectBot = args => {
    const threadId = p.botMainThreadId(args.botId, accountId);
    h.setMarkers({ threadId, threadsSummary: { activeThreadId: threadId, totalCount: 1 }, workLookup: true,
      coordView: true, dshDispatch: true });
    return connect(args);
  };
  const calls = [];
  h.setHandler(({ method, args }, ok, fail, socket) => {
    if (method === 'bot/thread/clear') {
      const main = store.getSnapshot().active.threads.find(row => row.isMain);
      ok({ thread: { ...main, threadId: args.threadId, messageCount: 0 }, clearedMessages: 0 });
      return true;
    }
    if (method !== 'bot/work/lookup') return false;
    const { requestId, threadId } = args;
    const items = args.viewRef ? [item('B')] : [item('A'), item('B')];
    if (labels && !args.viewRef) items.forEach((entry, i) => { entry.label = labels[i]; });
    const first = { schemaVersion: 1, requestId, threadId, seq: 1, viewRef: `view_${calls.length}`, outcome: 'found', items,
      ...(partial ? { phase: 'partial', coverage: 'partial' } : { phase: 'final', coverage: 'complete', count: items.length }) };
    const frame = data => socket.send(JSON.stringify({ t: 'bot/work/view', schemaVersion: 1, requestId, threadId, seq: 2, ...data }));
    const reply = () => ok(first);
    calls.push({ args, reply, clear: () => frame({ phase: 'clear' }), finish: () => frame({ ...first, seq: 2, phase: 'final' }),
      late: () => frame({ ...first, seq: 2, phase: 'final', items: [item('LATE')] }) });
    if (!hold || calls.length !== 2) reply();
    return true;
  });
  await store.refreshDirectory();
  await store.openBot(nodeId, botId);
  const work = store.work, state = work.getSnapshot;
  const show = () => { work.shownView(state().view); return state(); };
  const send = async text => assert.equal((await store.sendMessage(text)).ok, true);
  return { ...h, work, state, show, send, bots, calls, timers };
}

for (const [name, labels, partial, ordinal] of [
  ['唯一表格', ['摘要.pdf','明细.CSV'], false, 2],
  ['两个表格', ['摘要.xlsx','明细.csv'], false],
  ['后缀不符', ['明细.csv.txt','摘要.pdf'], false],
  ['仍在加载', ['摘要.pdf','明细.csv'], true],
]) test(`文件类别追问只查已展示的唯一原位置，${name}`, async t => {
  const { send, show, calls, timers, state } = await setup(t, { labels, partial });
  await send('那个任务做完了吗？');
  if (partial) timers.get(5000)();
  show();
  await send('那个表格呢？');
  if (ordinal) {
    assert.equal(calls.length, 2);
    assert.equal(calls[1].args.ordinal, ordinal);
    assert.equal(calls[1].args.viewRef, 'view_0');
    assert.doesNotMatch(JSON.stringify(calls[1].args), /明细|摘要/);
  } else {
    assert.equal(calls.length, 1);
    assert.match(state().message, /重新选择/);
  }
});

for (const hold of [false, true]) test(`原列表撤下，独立核权的第二项${hold ? '在途' : '已展示'}仍可查，旧序不能复用`, async t => {
  const { work, state, show, send, calls, store } = await setup(t, { hold });
  await send('那个任务做完了吗？');
  const list = show();
  assert.equal(list.view.count, 2);
  const detail = work.choose(list, 2);
  await waitFor(() => calls.length === 2);
  if (!hold) { await detail; show(); }
  calls[0].clear();
  await store.connection.ping();
  if (hold) { calls[1].reply(); await detail; show(); }
  assert.deepEqual(state()?.view?.items, [item('B')]);
  assert.equal(state().view.count, 1);
  await work.choose(list, 1);
  await send('现在呢？');
  assert.equal(calls[2].args.viewRef, 'view_1');
  show();
  await send('刚才列表里第一份还有吗？');
  assert.match(state().message, /重新选择/);
  assert.equal(calls.length, 3);
});

test('部分卡撤下时预览立即失效，旧回包、计时器和重连不能恢复内容或位置', async t => {
  const { work, state, show, send, calls, store, timers, nodeId, botId, storage } = await setup(t, { partial: true });
  await send('那个任务做完了吗？');
  timers.get(5000)();
  const list = show(), deadline = timers.get(15000);
  let current;
  await work.open(list, 1, assert.fail, async (ref, live) => { assert.equal(ref, 'file_A'); current = live; return true; }, assert.fail);
  assert.ok(current());
  calls[0].clear(); calls[0].late();
  await store.connection.ping();
  assert.equal(current(), false);
  assert.equal(state(), null);
  store.closeBot();
  await store.openBot(nodeId, botId);
  await send('那个任务做完了吗？');
  timers.get(5000)();
  const fresh = show();
  deadline();
  assert.equal(state(), fresh);
  assert.equal(current(), false);
  await work.choose(list, 2);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify([store.getSnapshot(), [...storage.map]]), /来源A|file_A|LATE/);
});

for (const event of ['切题再返回', '清空原题']) test(`${event}后，旧选择的迟到首答不再显示或提供预览`, async t => {
  const { work, state, show, send, calls, store, botId, accountId } = await setup(t, { hold: true });
  await send('那个任务做完了吗？');
  const list = show(), pending = work.choose(list, 2);
  await waitFor(() => calls.length === 2);
  if (event === '切题再返回') {
    await store.selectThread(`t:${botId}:${accountId}:other123`);
    await store.selectThread(list.view.threadId);
  } else await store.clearThread();
  calls[1].reply();
  await pending;
  assert.equal(state(), null);
  const open = t.mock.fn();
  await work.open(list, 1, open, open, open);
  assert.equal(open.mock.callCount(), 0);
  await send('刚才列表里第二份还有吗？');
  assert.match(state().message, /重新选择/);
  assert.equal(calls.length, 2);
});

test('合法终帧替换后只允许新布局开启预览，不被旧预览的异步回执占用', async t => {
  const { work, state, show, send, calls, store, timers } = await setup(t, { partial: true });
  await send('那个任务做完了吗？');
  timers.get(5000)();
  const first = show(), pending = Promise.withResolvers();
  let old, live;
  const opening = work.open(first, 1, assert.fail, (ref, current) => { old = current; return pending.promise; }, assert.fail);
  calls[0].finish();
  await store.connection.ping();
  assert.equal(old(), false);
  const early = t.mock.fn();
  await work.open(state(), 2, early, early, early);
  assert.equal(early.mock.callCount(), 0);
  await work.open(show(), 2, assert.fail, async (ref, current) => { live = current; return true; }, assert.fail);
  pending.resolve(false);
  await opening;
  assert.ok(live());
  assert.equal(state().message, undefined);
});

test('重名候选仅保留仍获权项，旧点击不改投，本题主机撤回不清独立 Bot', async t => {
  const { work, state, bots, send, calls, store } = await setup(t, { twins: true });
  const context = store.getSnapshot().active.context;
  const hosts = ids => store.updateActive(a => ({ ...a, dshAccess: { context, hosts: new Set(ids) } }));
  hosts(['local']);
  await send('小研的任务进度呢？');
  const choice = state();
  assert.equal(choice.options.length, 2);
  const [left] = bots.splice(1, 1);
  await store.refreshDirectory();
  assert.deepEqual(state()?.options, ['小研 · right']);
  await work.chooseSource(choice, 0);
  assert.equal(calls.length, 0);
  await work.chooseSource(state(), 0);
  const remote = state();
  assert.match(remote.view.threadId, /:right:/);
  hosts([]);
  assert.equal(state(), remote);
  bots.splice(1, 1, left);
  await store.refreshDirectory();
  assert.equal(state(), null);
  assert.equal(work.hasRemote, false);
  assert.equal(calls.length, 1);
});

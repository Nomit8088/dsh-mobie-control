import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_CHAT_FOLLOW,
  BOT_CAP_PENDING_DISPATCH, BOT_CAP_TASK_PUSH, BOT_CAP_WORK_LOOKUP,
  BOT_CHAT_FOLLOW_CHANGED, parseBotCoordRpcArgs, parseBotCoordResult } from '@dsh-mobile/protocol';
import { CoordLedger } from '../lib/coord-ledger.js';
import { CoordService } from '../lib/coord-service.js';
import { chatFollowProjection, followMode, followTargets } from '../../../apps/mobile/src/chat/chat-follow.ts';
import { dispatchNotificationKind } from '../lib/work-follow.js';
import { fixtureDir } from './fixture-cleanup.mjs';
import { setup, coord, decision } from './p4-fixture.mjs';
import { appClientFor, connectWs } from './p456-transport-fixture.mjs';
import { fixture, threadId, turnId, win } from './v3-dispatch.fixture.mjs';

const method = 'bot/coord/follow';
const get = threadId => ({ action:'get', threadId });
const set = (threadId, expectedRevision, target, mode) => ({ action:'set', threadId, expectedRevision, target, mode });
const target = '1'.repeat(64);

for (const multi of [false,true]) test(`whole-work stop covers ${multi?'multiple computers and dependencies':'one submitted item'} without changing push or execution`, async t => {
  const f = fixture(t), { session, data } = f;
  Object.assign(session.context,{ coordView:true, chatFollow:true, taskPush:false, threadsSummary:true,
    leaseExpiresAt:session.leaseExpiresAt, policyExpiresAt:session.leaseExpiresAt });
  session.context.negotiatedCaps.push(BOT_CAP_COORD_VIEW,BOT_CAP_CHAT_FOLLOW);
  const { view, items } = await f.prepare();
  await f.control(view,'authorize',{ items:multi ? items : items.slice(0,1) });
  await new Promise(resolve => setImmediate(resolve));
  const plan = await f.plan();
  const plans = { [turnId]:plan };
  for (const row of plan.items) if (row.attemptId) await f.inspect(row);
  const tasks = f.service.tasksForRecords(session,{threadId});
  assert.equal(tasks.length, multi ? 2 : 1);
  const ledger = f.service.deps.ledger;
  ledger.threads.ensureMainThread(session.botId,session.accountId,1);
  const admission = { coordEnabled:()=>true, managedSkillSpace:()=>undefined, checkRuntimeAccess:()=>({allowed:true}) };
  const service = new CoordService(ledger,admission,{ ...f.dsh,usable:()=>true },()=>data.time,assert.fail,assert.fail);
  t.after(()=>service.close());
  service.followTasks = (actor,id) => f.service.tasksForFollow(actor,id);
  const peer = { session, closed:false, coordWatch:threadId, closedSignal:new AbortController() };
  const command = text => service.hooks(peer,session,threadId,'control',()=>{},text).workFollow();
  const prefs = args => service.rpc(peer,session,method,args);
  let snapshot = await prefs(get(threadId));
  const change = async (key,mode) => { snapshot = await prefs(set(threadId,snapshot.revision,key,mode)); };
  const attempt = followTargets({task:tasks[0]})[0];
  const waiting = followTargets({ threadId,turnId,previewId:items[2].previewId });
  await change('bot','quiet');
  await change(target,'detail'); // A different work item in the same topic.
  await change(attempt,'detail');
  if (multi) await change(followTargets({task:tasks[1]},plans)[1],'detail');
  await change(waiting[0],'detail');
  snapshot = await prefs(get(threadId));
  const before = data.time++;
  const project = at => chatFollowProjection(threadId,snapshot,tasks.map(task=>({ ...task,
    progress:{ observedAt:at,stage:'正在检查',sourceRevision:2,treeId:'tree' } })),[],plans);
  assert.equal(project(before).reports.length,tasks.length);
  data.visible.delete(win);
  assert.match(command('停止跟进'),/没有更改/);
  assert.deepEqual(await prefs(get(threadId)),snapshot);
  data.visible.add(win);
  const revision = snapshot.revision;
  assert.match(command('停止跟进'),/已停止/);
  snapshot = await prefs(get(threadId));
  assert.equal(snapshot.revision,revision+1);
  assert.equal(project(before).reports.length,tasks.length);
  assert.deepEqual(project(data.time).reports,[]);
  assert.equal(followMode(snapshot,waiting),'off');
  for (const task of tasks) {
    assert.equal(followMode(snapshot,followTargets({task},plans)),'off');
    assert.equal(followMode(snapshot,followTargets({task})),'off');
    assert.equal(project(data.time).visible({ role:'assistant',createdAt:data.time,dispatchReceipt:{
      hostId:task.target.hostId,attemptId:task.attemptId,dispatchId:task.dispatchId,milestone:'failed' } }),false);
  }
  await change(attempt,'detail');
  assert.equal(project(data.time).reports.length,1);
  assert.match(command('停止跟进'),/已停止/);
  snapshot = await prefs(get(threadId));
  assert.deepEqual(project(data.time).reports,[]);
  assert.match(command('分阶段汇报'),/分阶段汇报/);
  snapshot = await prefs(get(threadId));
  assert.equal(project(data.time).reports.length,tasks.length);
  assert.equal(followMode(snapshot,[target,'bot']),'detail');
  assert.equal(followMode(snapshot,['bot']),'quiet');
  assert.equal(session.context.taskPush,false);
  assert.deepEqual(ledger.coord.due(data.time),[]);
  assert.equal(data.sent.length,tasks.length);
  assert.deepEqual(await f.plan(),plan);
});

test('signed follow commands change only the original work chat preference without sending or asking a model', async t => {
  const f = await setup(t, {p2:{dynamic:true}});
  f.config.skills.managedSpaces = [];
  const {threadId} = f;
  const c = connectWs(f.url);
  f.cleanup.defer(() => c.close());
  await c.waitOpen();
  const {context} = await c.handshake(appClientFor(f),[BOT_CAP_CORE,BOT_CAP_THREADS,BOT_CAP_DSH_DISPATCH,
    BOT_CAP_COORD_VIEW,BOT_CAP_PENDING_DISPATCH,BOT_CAP_TASK_PUSH,BOT_CAP_WORK_LOOKUP,BOT_CAP_CHAT_FOLLOW]);
  assert.equal(context.chatFollow,true);
  await coord(c,'bot/coord/watch',{threadId,enabled:true});
  const card = await f.detach(c);
  await coord(c,'bot/dispatch/decide',decision(threadId,card,true));
  f.model.plan = [];
  const calls = f.model.calls.length;
  const [goal] = (await coord(c,'bot/coord/list',{threadId})).goals;
  for (const [command,expected,mode] of [['停止跟进',/已停止这项工作的额外汇报/,'off'],['分阶段汇报',/分阶段汇报/,'detail']]) {
    assert.match((await f.terminal(c,await f.send(c,command))).text,expected);
    const latest = (await coord(c,method,get(threadId))).changes.at(-1);
    assert.equal(latest.mode,mode);
    const [item] = (await coord(c,'bot/coord/get',{threadId,goalId:goal.goalId})).items;
    assert.equal(latest.target,createHash('sha256').update(JSON.stringify(['coord',threadId,item.itemId])).digest('hex'));
    assert.equal(item.delivery,'accepted');
  }
  assert.equal(f.sends.length,1);
  assert.equal(f.model.calls.length,calls);
});

test('chat follow RPC validates Bot levels, opaque per-item targets, revisions and closed field sets', () => {
  const valid = set('thread',0,'bot','key');
  for (const args of [get('thread'), valid, set('thread',2,target,'off'), set('thread',2,target,'inherit')]) {
    assert.deepEqual(parseBotCoordRpcArgs(method,args),args);
  }
  for (const patch of [{ target:'attempt-name' }, { mode:'inherit' }, { mode:'off' }, { expectedRevision:-1 },
    { action:'get' }, { threadId:'group:other' }, { overwrite:true }]) {
    assert.equal(parseBotCoordRpcArgs(method,{ ...valid,...patch }),null);
  }
  assert.equal(parseBotCoordResult(method,{threadId:'thread', revision:1, changes:[{target:'bot',mode:'off',at:2}]}),null);
  assert.deepEqual(['needs_user','failed','interrupted','cancelled','turn_end','succeeded'].map(dispatchNotificationKind),
    [...Array(4).fill('bot/task-attention'), 'bot/task-milestone', 'bot/task-milestone']);
});

test('same account and Bot recover preferences across SQLite reopen, with independent topics and no task mutation', t => {
  const path = join(fixtureDir(t,'v3-follow-'),'follow.db');
  const view = { nodeId:'node', accountId:'account', botId:'bot', threadId:'thread', spaceId:'', visible:()=>true };
  let db = new DatabaseSync(path), ledger = new CoordLedger(db);
  const id = ledger.start({ ...view, requestId:'original', route:'ordinary', auth:{hostId:'host'}, sourceMessageId:'user:turn' },
    {revision:0,kind:'progress',at:100,delivery:'accepted',summary:'已受理'});
  const original = ledger.row(id);
  ledger.chatFollow(view, set('thread',0,'bot','detail'), 110);
  const quiet = ledger.chatFollow(view, set('thread',1,target,'off'), 120);
  assert.throws(() => ledger.chatFollow(view,set('thread',1,'bot','quiet'),120), { code:'dsh/target-changed' });
  db.close(); db = new DatabaseSync(path); ledger = new CoordLedger(db);
  try {
    assert.deepEqual(ledger.chatFollow(view,get('thread'),130),quiet);
    assert.deepEqual(ledger.row(id),original);
    for (const patch of [{ nodeId:'different' },{ botId:'different' },{ accountId:'other' },{ spaceId:'other' }]) {
      assert.deepEqual(ledger.chatFollow({...view,...patch},get('thread'),130).changes,[]);
    }
    assert.deepEqual(ledger.chatFollow({...view,threadId:'other'},get('other'),130).changes,[{ mode:'detail', target:'bot', at:110 }]);
    assert.deepEqual(ledger.due(135),[]);
    ledger.beginErase('bot','account','thread');
    assert.throws(() => ledger.chatFollow(view,get('thread'),140), { code:'permission/denied' });
    ledger.purge('bot','account','thread');
    const changed = ledger.chatFollow(view,get('thread'),150);
    assert.deepEqual(changed.changes,[{ mode:'detail', target:'bot', at:110 }]);
    assert.ok(changed.revision > quiet.revision);
    ledger.purge('bot','account');
    assert.deepEqual(ledger.chatFollow(view,get('thread'),160).changes,[]);
  } finally { db.close(); }
});

test('two signed Bot connections synchronize by invalidation, reject stale edits and leave push disabled', async t => {
  const f = await setup(t);
  const { threadId } = f;
  const open = async (modern = true) => {
    const c = connectWs(f.url); f.cleanup.defer(() => c.close()); await c.waitOpen();
    const accepted = await c.handshake(appClientFor(f),[BOT_CAP_CORE,BOT_CAP_THREADS,BOT_CAP_DSH_DISPATCH,
      BOT_CAP_COORD_VIEW,...(modern ? [BOT_CAP_CHAT_FOLLOW] : [])]);
    assert.equal(accepted.t, 'bot/accepted');
    assert.equal(accepted.context.chatFollow,modern ? true : undefined);
    assert.equal(accepted.context.taskPush,undefined);
    await coord(c,'bot/coord/watch',{threadId,enabled:true});
    return c;
  };
  const a = await open(), b = await open(), legacy = await open(false);
  assert.equal((await legacy.rpc(method,get(threadId))).ok,false);
  const initial = await coord(a,method,get(threadId));
  const updated = await coord(a,method,set(threadId,initial.revision,'bot','detail'));
  const frame = await b.waitForFrame(f => f.t === 'bot/coord/changed' && f.goalId === BOT_CHAT_FOLLOW_CHANGED);
  assert.deepEqual(frame,{ t:'bot/coord/changed', goalId:BOT_CHAT_FOLLOW_CHANGED, revision:updated.revision, lastSeq:0 });
  assert.equal((await b.rpc(method,set(threadId,initial.revision,'bot','quiet'))).ok,false);
  assert.deepEqual(await coord(b,method,get(threadId)),updated);
  b.close();
  assert.deepEqual(await coord(await open(),method,get(threadId)),updated);
  assert.equal(f.sends.length,0);
  assert.equal(f.model.calls.length,0);
});

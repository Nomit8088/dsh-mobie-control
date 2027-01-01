import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { BOT_CAP_CHAT_FOLLOW, BOT_CAP_COORD_VIEW, BOT_CHAT_FOLLOW_CHANGED } from '@dsh-mobile/protocol';
import { BotCoordStore } from '../src/store/bot-coord.ts';
import { chatFollowProjection, followMode, followTargets, phoneLevel, phoneLevels } from '../src/chat/chat-follow.ts';
import { overnightLeave, overnightScope, overnightTasks } from '../src/chat/overnight.ts';
import { PlatformPush } from '../src/store/platform-push.ts';
import { DEFAULT_NOTIFICATION_DND } from '../src/store/notification-prefs.ts';

const threadId = 'thread', turnId = 'turn', attemptId = 'attempt', dispatchId = 'dispatch', hostId = 'mac';
const original = { nodeId:'node', accountId:'account', botId:'bot', threadId, bindingId:'bound', registrationId:'r',
  deviceId:'phone', privateRecords:true, authEpoch:{ botGrant:2 }, chatFollow:true, coordView:true,
  negotiatedCaps:[BOT_CAP_CHAT_FOLLOW,BOT_CAP_COORD_VIEW], policyExpiresAt:100000, leaseExpiresAt:100000 };
const task = { attemptId, dispatchId, runId:'run', boundSessionId:'s', source:{ threadId, turnId }, target:{ hostId },
  hostName:'电脑', freshness:'current', delivery:'accepted', result:'running', revision:5,
  progress:{ observedAt:120, treeId:'tree', sourceRevision:1, stage:'校对文档' } };
const plans = { [turnId]:{ turnId, items:[{ previewId:'before', attemptId, dispatchId }] } };
const prefs = { threadId, revision:0, changes:[] };
const active = { nodeId:'node', botId:'bot', activeThreadId:threadId, connectionState:'connected', context:original,
  dshAccess:{context:original, hosts:new Set([hostId])} };

test('plan defaults, exact per-item opt-out, inheritance and event-time preference survive a submitted preview', () => {
  const preview = followTargets({ threadId, turnId, previewId:'before' });
  const submitted = followTargets({ task },plans);
  assert.deepEqual(submitted.slice(1),preview);
  assert.equal(submitted[0],followTargets({task})[0]);
  assert.deepEqual(followTargets({task},{ [turnId]:{ ...plans[turnId],turnId:'other' } }),followTargets({task}));
  assert.notDeepEqual(followTargets({ threadId:'other',turnId,previewId:'before' }),preview);
  assert.notDeepEqual(followTargets({ threadId,turnId:'other',previewId:'before' }),preview);
  assert.notDeepEqual(followTargets({task:{...task,target:{hostId:'other'}}}),followTargets({task}));
  assert.equal(followMode(prefs,preview),'key');
  const updated = { ...prefs, changes:[{target:'bot',mode:'detail',at:100},{target:preview[0],mode:'off',at:150},
    {target:preview[0],mode:'inherit',at:200}] };
  assert.equal(followMode(updated,preview,149),'detail');
  assert.equal(followMode(updated,preview,150),'off');
  assert.equal(followMode(updated,submitted,150),'off');
  assert.equal(followMode({...updated, changes:updated.changes.concat({target:submitted[0],mode:'inherit',at:160})},submitted,160),'detail');
  assert.equal(followMode(updated,preview,200),'detail');
  assert.equal(followMode(updated,followTargets({threadId,turnId,previewId:'next'}),150),'detail');
  assert.deepEqual(phoneLevels.map(phoneLevel), [0,1,2,3]);
  assert.equal(phoneLevel(['bot/task-result']),-1);
});

test('current stage replaces itself; single runs never imply goal completion; off leaves user text untouched', () => {
  const receipt = { role:'assistant', createdAt:110, dispatchReceipt:{ attemptId, dispatchId, hostId, milestone:'succeeded' } };
  const goals = [{goal:{ originThreadId:threadId }, lastSeq:2,
    items:[{itemId:'item',revision:2,execution:'succeeded',delivery:'accepted',pending:'none',freshness:'current'}],
    events:[{itemId:'item',seq:1,kind:'failure',eventId:'1',occurredAt:100,revision:1},
      {itemId:'item',seq:2,kind:'final',eventId:'2',occurredAt:120,revision:2}] }];
  const project = (mode, source=task) => chatFollowProjection(threadId, {...prefs,changes:mode?[{target:'bot',mode,at:1}]:[]},[source],goals,plans);
  assert.deepEqual(project().reports.map(e=>e.eventId), ['1']);
  assert.equal(project().visible(receipt),false);
  assert.equal(project('detail').visible(receipt),true);
  const progress = project('detail').reports.at(-1);
  assert.equal(progress.summary,'电脑 · 校对文档');
  const next = project('detail',{...task, progress:{...task.progress,sourceRevision:2,stage:'验收'}});
  assert.equal(next.reports.at(-1).eventId,progress.eventId);
  assert.equal(next.reports.at(-1).summary,'电脑 · 验收');
  assert.equal(project('detail',{...task,freshness:'offline'}).reports.length,1);
  goals[0].goal.completedAt = 120;
  assert.deepEqual(project().reports.map(e=>e.eventId),['1','2']);
  assert.deepEqual(project('quiet').reports.map(e=>e.eventId),['1']);
  goals[0].items[0].freshness = 'stale';
  assert.deepEqual(project().reports.map(e=>e.eventId),['1']);
  const stopped = chatFollowProjection(threadId,{...prefs,changes:[{target:followTargets({task},plans)[0],mode:'off',at:100}]},[task],goals,plans);
  const urgent = {...receipt,dispatchReceipt:{...receipt.dispatchReceipt,milestone:'needs_user'}};
  assert.equal(stopped.visible(urgent),false);
  assert.equal(stopped.visible({...urgent,createdAt:99}),true);
  assert.equal(stopped.visible({role:'user',text:'drec:attempt:succeeded'}),true);
  assert.equal(project('detail').visible({...receipt,dispatchReceipt:{...receipt.dispatchReceipt,hostId:'other'}}),false);
});

test('lost preference ACK causes only readback, with double-tap, stale events, revoked and legacy peers fenced', async () => {
  const store = new BotCoordStore({ now:()=>1000, current:()=>true });
  const calls = [];
  let snapshot = prefs;
  const conn = { context:original, offeredCaps:original.negotiatedCaps, isOpen:()=>true,
    async rpc(method, args) {
      if (method === 'bot/coord/watch') return {enabled:args.enabled};
      if (method === 'bot/coord/list') return {goals:[],syncedAt:1000};
      assert.equal(method,'bot/coord/follow');
      calls.push(args.action);
      if (args.action === 'get') return snapshot;
      snapshot = {...snapshot,revision:1, changes:[{ target:args.target,mode:args.mode,at:1000 }]};
      throw Error('ACK lost');
    } };
  store.bind(active,conn); await flush();
  const old = store.getSnapshot().chatFollow;
  const results = await Promise.all([store.changeChatFollow(old,'bot','detail'),store.changeChatFollow(old,'bot','quiet')]);
  assert.deepEqual(results,[true,false]);
  assert.equal(await store.changeChatFollow(old,'bot','quiet'),false);
  assert.deepEqual(calls,['get','set','get']);
  const changed = { t:'bot/coord/changed', goalId:BOT_CHAT_FOLLOW_CHANGED, revision:1,lastSeq:0 };
  store.changed(changed); await flush(); assert.equal(calls.length,3);
  snapshot = {...prefs, revision:2, changes:[{target:'bot',mode:'quiet',at:1200}]};
  store.changed({...changed,revision:2}); await flush();
  assert.equal(store.getSnapshot().chatFollow.revision,2);
  store.bind(active,{...conn,offeredCaps:[BOT_CAP_COORD_VIEW]}); await flush();
  assert.equal(store.getSnapshot().chatFollow,undefined);
  store.bind({...active,connectionState:'revoked'},null);
  assert.equal(store.getSnapshot(),null);
  store.bind(active,{...conn,offeredCaps:[BOT_CAP_COORD_VIEW]}); await flush();
  assert.equal(store.getSnapshot().chatFollow,undefined);
  assert.deepEqual(calls,['get','set','get','get']);
  store.clear();
});

test('overnight restoration only uses newly verified attempts of the same grant, original host, topic and turn', () => {
  const since = new Date(2026,11,31,22).getTime(), morning = new Date(2027,0,1,8).getTime();
  const scope = overnightScope(active), raw = `${scope}:${since}`;
  assert.equal(overnightLeave(raw,scope,morning),since);
  assert.equal(overnightLeave(raw,scope,since+1000),undefined);
  assert.equal(overnightLeave(raw,overnightScope({...active,activeThreadId:'another'}),morning),undefined);
  assert.equal(overnightLeave(raw,overnightScope({...active,context:{...original,authEpoch:{botGrant:3}}}),morning),undefined);
  const fresh = {...active, privateRecovery:{syncedAt:morning,attempts:[attemptId,'other']}};
  const tasks = [task,{...task,attemptId:'other',source:{threadId,turnId:'second'}}];
  assert.deepEqual(overnightTasks(active,tasks,since),[]);
  assert.deepEqual(overnightTasks(fresh,tasks,since),[task]);
  assert.deepEqual(overnightTasks({...fresh,offlineReadOnly:true},tasks,since),[]);
  assert.deepEqual(overnightTasks({...fresh,revokedReason:'revoked'},tasks,since),[]);
  assert.deepEqual(overnightTasks({...fresh,dshAccess:{context:original,hosts:new Set()}},tasks,since),[]);
});

test('FCM display sync persists only current scoped DND and mute rules, never unread or chat data', async t => {
  const scope = {scopeKey:'one',accountId:'account',platformOrigin:'https://example.org'};
  const calls = [];
  const native = { addListener() {}, setScope:()=>true,getState:async()=>({status:'unsupported',preferences:[]}),
    setDeliveryPreferences(...args){ calls.push(args); return true; } };
  const push = new PlatformPush({ native, account:{}, admission:()=>({scope,hosts:new Map(),routeReady:false}) });
  push.setForeground(true); await flush(); t.after(()=>{ push.setForeground(false); push.invalidate(); });
  const settings = {scope,loaded:true,dnd:DEFAULT_NOTIFICATION_DND,mutedTargets:{'bot:n:b':{muted:true}},unread:{'bot:n:b':{count:4}}};
  assert.equal(push.syncDisplayPreferences('hidden',{}, {...settings,loaded:false}),false);
  assert.equal(push.syncDisplayPreferences('hidden',{}, {...settings,scope:{...scope,accountId:'other'}}),false);
  assert.equal(push.syncDisplayPreferences('hidden',{},settings),true);
  assert.equal(push.syncDisplayPreferences('hidden',{},settings),true);
  assert.equal(calls.length,1);
  assert.deepEqual(JSON.parse(calls[0][3]),{...DEFAULT_NOTIFICATION_DND,muted:{'bot:n:b':false}});
  assert.equal(push.syncDisplayPreferences('hidden',{}, {...settings,dnd:{...DEFAULT_NOTIFICATION_DND,enabled:true}}),true);
  assert.equal(calls.length,2);
});

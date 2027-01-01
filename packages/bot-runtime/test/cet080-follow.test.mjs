import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import * as p from '@dsh-mobile/protocol';
import { BotLedger } from '../lib/ledger.js';
import { CoordService } from '../lib/coord-service.js';
import { BotNotificationPublisher } from '../lib/notifications.js';
import { acceptsFollow, followCommand, followPreference } from '../lib/work-follow.js';
import { fixtureDir, defer } from './fixture-cleanup.mjs';
import { access } from './cet080-fixture.mjs';
import { setup, coord, decision } from './p4-fixture.mjs';
import { appClientFor, connectWs } from './p456-transport-fixture.mjs';

// Exercise the original publisher up to the platform boundary. No timers, network or OS notifications.
async function fixture(t, instruction = '修复首页，结束告诉我') {
  const path = join(fixtureDir(t,'follow-'), 'events.db');
  const state = { time: 1000, enabled: true, active: true, published: [], retired: [], reads: [], calls: 0 };
  const { context, offered, threadId } = access();
  const { botId, accountId, nodeId, authEpoch } = context;
  const owner = { botId, accountId, nodeId };
  const host = { hostId: 'machine', grantEpoch: 1 };
  const policy = { nodeId, nodeEpoch: 1, policyRevision: 1, grants: [{ botId, accountId, grantEpoch: 1 }],
    subjectEpochs: [{ botId, accountId, authEpoch }] };
  const admission = { workFollowEnabled: () => state.enabled, workDispatchEnabled: () => state.active, coordEnabled: () => true, workModel: () => 'mock/a',
    managedSkillSpace: () => undefined, coordTopicOptions: () => ({ autoArchive: false, autoCreate: false }),
    loadFreshPolicy: () => ({ ok: true, policy }), checkRuntimeAccess: () => ({ allowed: state.active, policy }),
    checkAccountBotAccess: () => ({ allowed: state.active, policy, accountPolicy: { dshHosts: [host] } }) };
  const now = () => state.time;
  const dsh = { usable: () => true, canSee: () => state.active, observe: async (_, args) => {
    state.reads.push(args.requestId);
    if (state.timeout) throw new Error('timeout');
    return state.observation;
  } };
  const publisher = new BotNotificationPublisher({ nodeId, admission, now,
    taskPushCapabilities: async () => {
      if (state.barrier) await state.barrier();
      return { kinds: ['bot/task-attention','bot/task-milestone','bot/task-result'] };
    }, publishEvent: async request => {
      (request.action === 'publish' ? state.published : state.retired).push(request);
      if (state.lost && request.action === 'publish') throw new Error('lost acknowledgement');
      return { state: request.action === 'publish' ? 'recorded' : 'revoked', eventId: request.eventId };
    } });
  async function connect(device) {
    const caps = [...offered,p.BOT_CAP_TASK_PUSH];
    const session = { ...owner, deviceId: device, loginSessionId: 'login', loginAbsoluteExpiresAt: 90000, authEpoch,
      scope: { threadId, permissions: { dshDispatch: true } }, workOffer: caps,
      context: { ...context, deviceId: device, negotiatedCaps: caps, taskPush: true, leaseExpiresAt: 90000, policyExpiresAt: 90000 } };
    const peer = { session, closed: false, closedSignal: new AbortController() };
    await state.service.rpc(peer,session,'bot/coord/watch',{ threadId, enabled: true });
    return peer;
  }
  async function open() {
    const ledger = state.ledger = new BotLedger(path);
    ledger.threads.ensureMainThread(botId,accountId,1);
    ledger.spaces.threadScope(botId, accountId, threadId);
    if (!ledger.getDshDispatchSettings(botId, accountId).enabled) ledger.setDshDispatchEnabled(botId, accountId, true);
    ledger.reconcileCrashedTurns(now());
    state.service = new CoordService(ledger, admission, dsh, now, () => instruction, () => publisher);
    state.a = await connect('phone-a'); state.b = await connect('phone-b');
  }
  async function close() {
    for (const peer of [state.a,state.b]) { peer.closed = true; peer.closedSignal.abort(); }
    await state.service.close(); state.ledger.close();
  }
  await open(); defer(t, close);
  const hooks = state.service.hooks(state.a,state.a.session,threadId,'turn',()=>{},instruction);
  const target = { host, switchRevision: state.ledger.getDshDispatchSettings(botId,accountId).revision, sessionId: 'session' };
  hooks.trackDispatch('sending','request',target);
  hooks.trackDispatch('accepted','request',target);
  const view = state.service.view(state.a.session,threadId);
  const { goalId } = state.ledger.coord.list(view,{threadId},now()).goals[0];
  const item = () => state.ledger.coord.items(state.service.view(state.a.session,threadId),goalId)[0];
  const refresh = () => state.service.rpc(state.a,state.a.session,'bot/coord/get',{threadId,goalId});
  state.observation = { requestId: 'request', sourceId: 'source', revision: 1, runId: 'run', kind: 'running', at: now() };
  await refresh();
  assert.equal(item().execution,'running');
  const binding = { ...owner, threadId, spaceId: null, authority: 'adapter', originalId: goalId, hostId: host.hostId,
    grantEpoch: 1, sessionId: 'session', requestId: 'request', requirement: 1, attemptId: 'first', runId: 'run' };
  // Simulated source snapshots never write completion, a file, a card or a model response to the ledger.
  function snapshot(events, changes = {}) {
    const b = { ...binding, ...changes };
    state.live = { binding: b, title: 'PRIVATE', sequence: 3, assignedAt: 900, observedAt: now(), canonical: true,
      freshness: 'current', activity: [now()], pending: events.some(e => e.kind === 'approval'),
      events: events.map((e,i) => ({ binding: b, at: now(), observedAt: now(), id: String(i), ...e })) };
    return { binding: b, sequence: 3, eventId: state.live.events.at(-1).id };
  }
  const send = (hint, peer = state.a) => state.service.workEvent(peer,peer.session,hint,() => { state.calls++; return state.live; });
  const restart = async () => { await close(); await open(); };
  const command = (text, peer = state.a) => state.service.hooks(peer,peer.session,threadId,'control',()=>{},text).workFollow?.();
  return Object.assign(state, { item, send, snapshot, refresh, restart, host, threadId, goalId, owner, connect, command });
}
const failed = [{ kind:'run', state:'failed', id:'failure' }];
const running = { kind:'run', state:'running' };
const stage = { kind:'check', passed:true, id:'stage' };
function verify(f, expected) {
  assert.deepEqual(f.published.map(r=>r.kind), expected);
  for (const r of f.published) {
    assert.equal(r.threadId, f.threadId); assert.equal(r.accountId, f.owner.accountId); assert.equal(r.botId, f.owner.botId);
    assert.doesNotMatch(JSON.stringify(r), /PRIVATE|secret|attemptId|request-text|cardId/);
  }
}

test('W5 同一失败，观察/推送、双设备、重连、SQLite 重启共 6 次，只给原话题一次', async t => {
  const f = await fixture(t);
  assert.equal(f.item().workFollow,'finish');
  const hint = f.snapshot(failed);
  await Promise.all([f.send(hint), f.send(hint), f.send(hint,f.b)]);
  await f.send(hint,await f.connect('phone-c'));
  await f.restart();
  const reads = f.calls;
  await f.send(hint); await f.send(hint,f.b);
  assert.equal(f.calls,reads+2);
  verify(f,['bot/task-attention']);
  assert.equal(f.item().execution,'running');
  assert.deepEqual(f.reads,['request']);
});

test('W5 模拟阶段与原待办同批，优先本人。原生已通知时另一设备重放仍静默', async t => {
  const f = await fixture(t,'修复首页，分阶段汇报');
  const card = { kind:'approval', cardId:'secret', label:'PRIVATE', open:true, owner:f.owner.accountId, expiresAt:1200, revision:3 };
  const first = f.snapshot([running,stage,card]);
  await Promise.all([f.send({ ...first, eventId:'stage',stageId:'build' }), f.send(first,f.b)]);
  const next = f.snapshot([running,stage,{ ...card, id:'native' }]);
  await Promise.all([f.send({ ...next,eventId:'stage',stageId:'build' }),f.send({ ...next,nativeApproval:true })]);
  await f.send(next,f.b);
  verify(f,['bot/task-attention']); assert.equal(f.published[0].expiresAt,1200);
});

test('W5 结束告诉我，普通进度、阶段和单轮结束不提醒，介入与已核实完成分开', async t => {
  const f = await fixture(t);
  await f.send(f.snapshot([running]));
  await f.send({ ...f.snapshot([running,stage]), stageId:'build' });
  await f.send(f.snapshot([running,{ kind:'approval', label:'待答',cardId:'question',open:true,owner:f.owner.accountId,revision:3,expiresAt:1200 }]));
  const end = {kind:'run',state:'ended'};
  await f.send(f.snapshot([end]));
  const hint = f.snapshot([end,{kind:'result',success:true,id:'result'}, {kind:'final',id:'done',resultId:'result',checks:[],deliveries:[]}]);
  await f.send(hint); verify(f,['bot/task-attention']);
  f.live.required = { checks:[], deliveries:[] };
  await f.send(hint); verify(f,['bot/task-attention','bot/task-result']);
  assert.equal(f.item().execution,'running');
  const newer = f.snapshot([running],{requirement:2});
  await f.send(hint); await f.send(newer);
  f.snapshot([running],{attemptId:'reopen'}); await f.send(hint);
  verify(f,['bot/task-attention','bot/task-result']);
});

test('W5 同一来源事件乱序与历史补录，原号不变，按版本和尝试独立去重', async t => {
  const f = await fixture(t,'修复首页，按阶段汇报');
  const hint = { ...f.snapshot([running,stage]),stageId:'build' };
  await f.send(hint); await f.send(hint);
  const past = f.snapshot(failed);
  await f.send({ ...past, historical:true }); await f.send(past);
  const current = f.snapshot(failed,{requirement:2});
  await f.send(past); await f.send({...current,sequence:2}); await f.send(current);
  const retry = f.snapshot(failed,{requirement:2,attemptId:'second'});
  await f.send(current); await f.send(retry);
  verify(f,['bot/task-milestone','bot/task-attention','bot/task-attention']);
  assert.equal(new Set(f.published.map(r=>r.eventId)).size,3);
});

test('W5 模拟时钟无事件零轮询，超时、乱序和错号静默，重启刷新只查原号', async t => {
  const f = await fixture(t);
  for (let i=0;i<20;i++) { f.time+=1000; f.service.tick([f.a,f.b]); }
  assert.deepEqual(f.reads,['request']);
  f.timeout = true; await f.refresh(); f.timeout = false;
  assert.equal(f.item().freshness,'stale');
  await f.restart();
  f.observation = { ...f.observation, kind:'failed', revision:0 }; await f.refresh();
  f.time += 16000; f.observation = { ...f.observation, requestId:'wrong', revision:2 }; await f.refresh();
  verify(f,[]); assert.equal(f.item().execution,'running');
  f.time += 16000; f.observation = { ...f.observation, requestId:'request', at:f.time }; await f.refresh();
  await f.refresh();
  assert.deepEqual(f.reads,Array(5).fill('request'));
  verify(f,['bot/task-attention']); assert.equal(f.item().execution,'failed');
});

test('W5 重启后原授权变化、跨题跨 Bot 和清空均不访问异域记录', async t => {
  const f = await fixture(t);
  const hint = f.snapshot(failed);
  for (const key of ['nodeId','threadId','botId','accountId','originalId','sessionId','hostId','requestId','runId']) {
    await f.send({...hint,binding:{...hint.binding,[key]:'outside'}});
  }
  await f.restart(); f.host.grantEpoch++; await f.send(hint);
  await assert.rejects(f.refresh());
  f.host.grantEpoch--; f.ledger.coord.purge(f.owner.botId,f.owner.accountId,f.threadId); await f.send(hint);
  assert.equal(f.calls,0); verify(f,[]);
});

test('W5 能力复核在途撤权或重开，平台替身收不到失效对象', async t => {
  const f = await fixture(t);
  f.barrier = () => { f.active=false; };
  await f.send(f.snapshot(failed)); f.active=true;
  f.barrier = () => { f.snapshot([running],{requirement:3}); };
  await f.send(f.snapshot(failed,{requirement:2}));
  verify(f,[]);
});

test('W5 不明确、否定、引用与无协商均不创建跟进或补发', async t => {
  const f = await fixture(t,'修复首页');
  for (const text of ['修复首页','请翻译“结束告诉我”','如果弄完告诉我','不要跟进','结束告诉我，算了','举例，按阶段汇报']) assert.equal(followPreference(text),undefined);
  assert.equal(followPreference('弄完告诉我'),'finish');
  assert.equal(followPreference('修复首页，持续跟进'),'important');
  await f.send(f.snapshot(failed)); assert.equal(f.calls,0);
  assert.equal(acceptsFollow({...f.a.session, workOffer:[]}), false);
  verify(f,[]);
});

test('W5 首次主动启用前的失败与新订阅前的旧事件均不补发', async t => {
  const f = await fixture(t,'修复首页');
  const before = f.snapshot(failed);
  f.time++; assert.match(f.command('结束时通知我'),/核实结果/);
  await f.send(before);
  const offline = f.snapshot(failed,{requirement:2});
  f.time++; await f.restart(); await f.send(offline); verify(f,[]);
  await f.send(f.snapshot(failed,{requirement:3})); verify(f,['bot/task-attention']);
});

test('W5 停止订阅、丢通知回执、独立关停后保留原对象和原号，不新增发送', async t => {
  const f = await fixture(t);
  const hint = f.snapshot(failed);
  await f.service.rpc(f.a,f.a.session,'bot/coord/watch',{threadId:f.threadId,enabled:false});
  await f.send(hint); verify(f,[]);
  f.lost=true; await f.send(hint,f.b); await f.send(hint,f.b);
  f.enabled=false; f.service.tick([f.b]); f.enabled=true;
  await f.send(f.snapshot(failed,{requirement:2}),f.b);
  assert.equal(f.item().workFollow,'quiet'); assert.equal(f.item().requestId,'request');
  assert.equal(f.retired.length,1); verify(f,['bot/task-attention']);
});

test('W5 仅本人单一指令可撤回。引用、咨询、否定原委托、误指和多目标均保持原状态', async t => {
  const f = await fixture(t);
  for (const text of ['“停止跟进。”','请翻译「不必汇报了」','可以不用再提醒我了吗？','停止跟进会怎么样？',
    '改完首页，不用再提醒我了。','不要停止跟进。','停止跟进另一台的文件。','不用再提醒我了，停止任务。','如果结束时通知我呢？']) {
    assert.equal(followCommand(text),undefined,text); assert.equal(f.command(text),undefined);
  }
  const {auth} = f.item();
  f.ledger.coord.start({ ...f.owner, threadId:f.threadId, spaceId:'', route:'ordinary', auth, requestId:'other', sourceMessageId:'user:other' },
    { revision:0, at:f.time, kind:'progress', delivery:'accepted', summary:'受理' });
  assert.match(f.command('停止跟进。'),/没有更改/);
  assert.equal(f.item().workFollow,'finish'); await f.send(f.snapshot(failed)); verify(f,['bot/task-attention']);
});

test('W5 另一设备在发布前撤回，重连、重启仍静默，重新启用只接新事件', async t => {
  const f = await fixture(t);
  const initial = f.item();
  const blocked = f.snapshot(failed);
  let withdrawn;
  f.barrier = () => { withdrawn = f.command('不用再提醒我了。',f.b); };
  await f.send(blocked); assert.match(withdrawn,/已取消/); verify(f,[]);
  delete f.barrier;
  f.time++; const during = f.snapshot(failed,{requirement:2});
  await f.send(during,await f.connect('phone-b')); await f.restart(); await f.send(during);
  assert.equal(f.item().workFollow,'quiet'); verify(f,[]);
  f.time++; assert.match(f.command('完成之后请告诉我。',f.b),/核实结果/);
  await f.send(during); verify(f,[]);
  f.time++; await f.send(f.snapshot(failed,{requirement:3})); verify(f,['bot/task-attention']);
  const current = f.item();
  for (const key of ['requestId','runId','observation','delivery','execution','revision','pending','auth']) assert.deepEqual(current[key],initial[key]);
  assert.deepEqual(f.reads,['request']);
});

test('W5 连续授权改偏好时保留新失败，历史和撤回重开同刻仍静默', async t => {
  const f = await fixture(t,'修复首页');
  assert.match(f.command('结束告诉我'),/核实结果/);
  const prior = f.snapshot(failed);
  f.time++; assert.match(f.command('继续跟进'),/关键变化/);
  await f.send(prior); verify(f,[]);
  f.time++; await f.send(f.snapshot(failed,{requirement:2})); verify(f,['bot/task-attention']);
  assert.match(f.command('停止跟进。'),/已取消/);
  assert.match(f.command('结束告诉我'),/核实结果/);
  const tied = f.snapshot(failed,{requirement:3});
  await f.send(tied);
  assert.match(f.command('分阶段汇报'),/关键变化/);
  await f.send(tied); verify(f,['bot/task-attention']);
  f.time++; await f.send(f.snapshot(failed,{requirement:4})); verify(f,['bot/task-attention','bot/task-attention']);
});

test('W5 撤回并立即重开，旧一代提醒不能借新授权送出', async t => {
  const f = await fixture(t);
  const responses=[];
  f.barrier = () => {
    responses.push(f.command('停止跟进。'),f.command('结束时通知我'));
  };
  await f.send(f.snapshot(failed)); verify(f,[]);
  assert.match(responses[0],/已取消/); assert.match(responses[1],/核实结果/);
  delete f.barrier;
  f.time+=16000;
  f.observation = { ...f.observation, at:f.time, revision:2, kind:'failed' };
  await f.refresh(); verify(f,['bot/task-attention']);
});

test('W5 关停后重启保留原待办、原审批号、原回执和原号查询，不自动恢复跟进', async t => {
  const f = await fixture(t);
  const pendingThread = f.ledger.threads.createThread(f.owner.botId,f.owner.accountId,'原审批').threadId;
  const scope = { ...f.owner,threadId:pendingThread,spaceId:'' };
  const action = { ...scope, confirmId:'confirm',turnId:'approval',toolCallId:'tool',argsDigest:'1'.repeat(64),
    requestId:'approval-origin',sourceMessageId:'user:approval',text:'修复表格',createdAt:f.time,expiresAt:80000,
    preview:{action:'send_to_session',hostId:f.host.hostId,hostName:'电脑',workspaceName:'工作区',sessionId:'session',
      instruction:'修复表格',title:'确认',summary:'派发'} };
  const before = f.item();
  f.ledger.coord.detach(scope,before.auth,action,()=>{},undefined,'finish');
  const pending = () => f.ledger.coord.list(f.service.view(f.a.session,pendingThread),{threadId:pendingThread},f.time,true).items;
  const original = pending(); assert.equal(original.length,1);
  f.enabled=false; await f.restart();
  assert.deepEqual(pending(),original); assert.equal(f.item().workFollow,'quiet');
  assert.deepEqual(f.item().observation,before.observation);
  f.enabled=true; await f.restart();
  assert.deepEqual(pending(),original);
  await f.send(f.snapshot(failed)); await f.refresh();
  assert.deepEqual(f.reads,['request','request']); verify(f,[]);
});

for (const {optIn = '结束告诉我',withdraw,update,attached} of [
  {}, {withdraw:'不用再提醒我了。'}, {optIn:'结束时通知我',withdraw:'停止跟进。'}, {optIn:'完成之后请告诉我',withdraw:'不必汇报了。'},
  {update:'继续跟进'}, {update:'分阶段汇报'}, {update:'继续跟进',attached:true}, {update:'分阶段汇报',attached:true},
])
test(`W5 签名回环，${attached ? '委托附带' : '单独'}${optIn} → ${withdraw ?? update ?? '保留'}，原审批只认领一次，重连和旧端不重复`, async t => {
  const published = [];
  const f = await setup(t, { p2:{dynamic:true}, coordPublisher:()=>({
    async publishTaskOnce(report) { assert.ok(report.reauthorize()); published.push(report); return 'recorded'; },
    async revokeTaskOnce() {},
  }) });
  f.config.skills.managedSpaces = [];
  delete f.config.dshDispatch.coordView;
  delete f.config.dshDispatch.taskPush;
  const {threadId} = f;
  async function open(modern) {
    const c = connectWs(f.url); f.cleanup.defer(()=>c.close()); await c.waitOpen();
    const result = await c.handshake(appClientFor(f),[p.BOT_CAP_CORE,p.BOT_CAP_THREADS,p.BOT_CAP_DSH_DISPATCH,
      p.BOT_CAP_COORD_VIEW,p.BOT_CAP_PENDING_DISPATCH,p.BOT_CAP_TASK_PUSH,...(modern?[p.BOT_CAP_WORK_LOOKUP]:[])]);
    assert.equal(result.context.workLookup,modern ? true : undefined);
    assert.equal(result.context.taskPush, true);
    await coord(c,'bot/coord/watch',{threadId,enabled:true}); return c;
  }
  const c = await open(true);
  f.model.plan = [['bot_dsh_dispatch',{action:'send_to_session',sessionId:f.session.sessionId,hostId:f.hostId,instruction:'修复首页'}]];
  const turnId = await f.send(c,'帮我把 Cetus 首页改好' + (attached ? `，${optIn}` : ''));
  await f.terminal(c,turnId);
  const [card] = await f.pending(c);
  assert.ok(card); assert.equal(f.sends.length,0);
  const args = decision(threadId,card,true);
  await coord(c,'bot/dispatch/decide',args);
  await coord(c,'bot/dispatch/decide',args);
  const [goal] = (await coord(c,'bot/coord/list',{threadId})).goals;
  const target = { threadId,goalId:goal.goalId };
  const calls = f.model.calls.length;
  f.model.plan = [];
  if (!attached) assert.match((await f.terminal(c,await f.send(c,optIn))).text,/核实结果/);
  if (update) assert.match((await f.terminal(c,await f.send(c,update))).text,/关键变化/);
  if (withdraw) assert.match((await f.terminal(c,await f.send(c,withdraw))).text,/已取消这项工作的跟进提醒/);
  assert.equal(f.model.calls.length,calls);
  assert.deepEqual(await f.pending(c),[]);
  f.host.kind='failed';
  const detail = await coord(c,'bot/coord/get',target);
  assert.equal(detail.items[0].execution,'failed');
  assert.equal(detail.goal.completedAt,undefined);
  const {events} = await coord(c,'bot/coord/events',{...target,afterSeq:0});
  assert.deepEqual(events.map(e => [e.seq,e.kind,e.occurredAt]),
    ['pending','closed','closed','failure'].map((kind,i) => [i+1,kind,f.now]));
  assert.equal(f.sends.length,1); assert.equal(f.reads.length,1);
  assert.equal(f.reads[0].requestId,f.sends[0].requestId);
  assert.equal(published.length,withdraw ? 0 : 1);
  if (!withdraw) assert.equal(published[0].threadId,threadId);
  c.close();
  for (const modern of [true,false]) {
    const peer = await open(modern);
    assert.equal((await coord(peer,'bot/coord/get',target)).items[0].execution,'failed');
    if (!modern) assert.equal((await peer.rpc('bot/work/lookup',{threadId,schemaVersion:1,requestId:'check',timeZone:'UTC',query:{need:'status'}})).ok,false);
    peer.close();
  }
  assert.equal(f.sends.length,1); assert.equal(f.reads.length,1); assert.equal(published.length,withdraw ? 0 : 1); assert.equal(f.model.calls.length,calls);
});

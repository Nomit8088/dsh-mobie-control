import test from 'node:test';
import assert from 'node:assert/strict';
import { botMainThreadId } from '@dsh-mobile/protocol';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { BotLedger } from '../lib/ledger.js';
import { CoordService } from '../lib/coord-service.js';
import { followUpTitle } from '../lib/coord-intent.js';
import { dispatchAuthorization } from '../lib/pending-action.js';

const original = '请长期跟进表格适配，分阶段汇报';
const owner = { nodeId:`bn_${'1'.repeat(32)}`, accountId:'account', botId:'bot_research' };
const origin = botMainThreadId(owner.botId,owner.accountId);
const host = { hostId:`h_${'2'.repeat(32)}`, grantEpoch:1, tailnetEndpoint:'local', tlsSpkiSha256B64:'test' };
const target = { host, switchRevision:1, sessionId:'session' };
const authEpoch = { account:1, node:1, botGrant:1, registration:1 };
const denied = { code:'permission/denied' };
const day = 86400000;

function fixture(t) {
  const ledger = new BotLedger(':memory:');
  ledger.threads.ensureMainThread(owner.botId,owner.accountId,1);
  const other = ledger.threads.createThread(owner.botId,owner.accountId,'其他话题').threadId;
  ledger.setDshDispatchEnabled(owner.botId,owner.accountId,true);
  const options = { autoCreate:true, autoArchive:false, maxPerBot:20, archiveDays:7 };
  const state = { now:1000, space:'p', allowed:true, active:true, hosts:[host], text:original };
  const session = { ...owner, deviceId:'phone', loginSessionId:'login', loginAbsoluteExpiresAt:100*day, authEpoch,
    scope:{ threadId:origin, permissions:{dshDispatch:true}, botGrantEpoch:1 },
     context:{ coordTopics:true, coordPlan:true, threadsSummary:{activeThreadId:origin}, coordView:true, dshDispatch:true,
      personal:true, tasks:true, tasksView:true, tasksExecute:true, managedSkillSpaceId:'p', negotiatedCaps:
       ['threads','coord-view','coord-topics','coord-plan','personal','tasks','tasks-view','tasks-execute','dsh-dispatch'].map(c=>'bot/v1/'+c) } };
  const conn = { session, closed:false, closedSignal:new AbortController(), coordThread:other, coordWatch:other };
  const policy = { ...owner, nodeEpoch:1, policyRevision:1, grants:[{...owner,grantEpoch:1}], subjectEpochs:[{...owner,authEpoch}] };
   const admission = { coordEnabled:()=>true, coordTopicOptions:()=>options, coordPlanOptions:()=>({maxConcurrent:2}), managedSkillSpace:()=>({spaceId:state.space}),
    checkAccountBotAccess:()=>({allowed:state.allowed,policy,accountPolicy:{dshHosts:state.hosts}}),
    checkRuntimeAccess:()=>({allowed:state.active}), loadFreshPolicy:()=>({ok:true,policy}) };
  const personalEpoch = taskHash([owner.accountId,owner.botId,owner.nodeId,host.hostId,1,1,host.tailnetEndpoint,host.tlsSpkiSha256B64]);
  const dsh = { usable:()=>state.hosts.length>0, canSee:(_,id)=>state.hosts.some(h=>h.hostId===id), personalEpoch:()=>personalEpoch,
    turnGrant:()=>({revision:1,hosts:[host]}) };
  const service = new CoordService(ledger,admission,dsh,()=>state.now,()=>state.text,()=>undefined);
  t.after(async()=>{ await service.close(); ledger.close(); });
  const rpc = (method,args) => service.rpc(conn,session,'bot/coord/'+method,{threadId:other,...args});
  function start(id,text=original) {
    ledger.beginTurnIntent({...owner,threadId:origin,turnId:id,requestId:'chat'+id,argsDigest:taskHash(text),now:state.now,
      accountQuotas:{maxDailyTurns:50,maxDailyTokens:5000}});
    ledger.markTurnDispatched(id,state.now);
    return service.hooks(conn,session,origin,id,()=>{},text);
  }
  function register(id,text,prepared=target) {
    const hooks = start(id,text);
    hooks.trackDispatch('sending','request'+id,prepared);
    ledger.settleTurn(id,'completed',{estimatedTokens:1},state.now);
    return hooks;
  }
  return { ledger, options, state, session, conn, personalEpoch, service, start, register, rpc, other, dsh };
}

test('T09 需明确持续跟进或阶段汇报，不从工作量、举例或否定语句推断', ()=>{
  for (const text of [original,'请用普通派发新建会话，修复表格适配并验证，分阶段向我汇报进度',
    '请让电脑分阶段完成表格适配，持续跟进并反馈进展','请用个人队列修复表格适配并测试，定期反馈进展']) {
    assert.equal(followUpTitle(text),'表格适配',text);
  }
  for (const text of [`不要${original}`,`示例：${original}`,`请翻译“${original}”`,`${original}，无需跟进`,
    '请用普通派发新建会话，修复代码，分阶段汇报开关默认关闭','请用普通派发新建会话，修复表格适配，持续跟进就免了',
    '请用普通派发新建会话，修复长期跟进按钮，定期报告生成器报错',
    '请修复表格适配并验证，不要分阶段向我汇报进度','请修复表格适配无需长期跟进','请让电脑分阶段完成表格适配并测试',
    '请长期跟进表格适配吗？','请修复表格适配并测试后汇报进度','请新建会话，整理长期跟进表格适配的例句','请用普通派发新建会话，修复表格适配']) {
    assert.equal(followUpTitle(text),undefined,text);
  }
  assert.equal(followUpTitle('请持续跟进Project-S，定期反馈'),'电脑任务');
});

test('T09 仅原用户明确多轮意图和可信登记一起触发，标题不带私聊或凭据', async t=>{
  const { register, service, session, rpc } = fixture(t);
  for (const [i,text] of ['查进度','开子代理验证后回复','分阶段汇报是什么意思？','不要长期跟进表格适配，分阶段汇报',
    `请翻译“${original}”`, `示例：${original}`, '请长期跟进表格适配吗？', '修复表格适配并回归'].entries()) register('short'+i,text);
  assert.deepEqual(service.listTopics(session),[]);
  register('long','请用普通派发新建会话，'+original);
  register('secret','请长期跟进密码重置，分阶段汇报');
  const topics = service.listTopics(session);
  assert.equal(topics.length,2);
  assert.ok(topics.some(topic=>topic.title.includes('表格适配')));
  const page = await rpc('list',{across:true});
  assert.doesNotMatch(JSON.stringify([page,topics]),/密码|分阶段汇报|请长期跟进|user:|requestlong/);
  assert.equal(page.goals.length,10);
});

test('T09 跨话题只读使用授权来源，原话题读写范围与订阅保持不变', async t=>{
  const { register, service, session, conn, rpc, options, ledger, other } = fixture(t);
  register('long');
  t.mock.method(ledger.coord,'sweep',()=>assert.fail('只读查询不能执行过期清理'));
  assert.equal((await rpc('list',{})).goals.length,0);
  const {goals:[{goalId}]} = await rpc('list',{across:true});
  const topic = await rpc('topic',{goalId});
  assert.equal(topic.originThreadId,origin);
  assert.equal(topic.topicThreadId,service.listTopics(session)[0].threadId);
  await assert.rejects(rpc('get',{goalId}),denied);
  await assert.rejects(rpc('events',{goalId,afterSeq:0}),denied);
  assert.equal((await rpc('get',{goalId,threadId:origin})).items.length,1);
  assert.equal((await rpc('events',{goalId,threadId:origin,afterSeq:0})).events.length,1);
  assert.deepEqual([conn.coordThread,conn.coordWatch],[other,other]);
  options.autoCreate=false;
  register('off');
  const second = (await rpc('list',{across:true})).goals.find(g=>g.goalId!==goalId);
  options.autoCreate=true;
  assert.equal((await rpc('topic',{goalId:second.goalId})).topicThreadId,undefined);
  assert.equal(service.listTopics(session).length,1);
});

test('T09 旧连接、撤权、空间变化、原授权失效不泄露话题或恢复旧权限', async t=>{
  const { register, state, service, session, rpc, ledger } = fixture(t);
  session.context.coordTopics=false;
  register('old');
  await assert.rejects(rpc('list',{across:true}),{code:'capability/unavailable'});
  session.context.coordTopics=true;
  assert.deepEqual(service.listTopics(session),[]);
  register('long');
  const [{threadId}] = service.listTopics(session);
  const {goals:[{goalId}]} = await rpc('list',{across:true,topicThreadId:threadId});
  for (const change of [{space:'other'},{allowed:false},{hosts:[]},{active:false}]) {
    Object.assign(state,change);
    assert.deepEqual(service.listTopics(session,true),[]);
    await assert.rejects(rpc('topic',{goalId}),denied);
    await assert.rejects(rpc('topic',{goalId:'missing'}),denied);
    assert.throws(()=>service.updateTopic(session,threadId,{archived:true}),denied);
    assert.throws(()=>service.deleteTopic(session,threadId),denied);
    Object.assign(state,{space:'p',allowed:true,hosts:[host],active:true});
  }
  ledger.setDshDispatchEnabled(owner.botId,owner.accountId,false);
  ledger.setDshDispatchEnabled(owner.botId,owner.accountId,true);
  assert.deepEqual(service.listTopics(session,true),[]);
  assert.deepEqual((await rpc('list',{across:true})).goals,[]);
  await assert.rejects(rpc('topic',{goalId}),denied);
});

test('T09 来源话题不存在时不暴露孤立关联，直达与不存在使用同一拒绝码', async t=>{
  const { register, service, session, ledger, rpc } = fixture(t);
  register('long');
  const [{threadId}] = service.listTopics(session);
  const {goals:[{goalId}]} = await rpc('list',{across:true});
  const getThread = ledger.threads.getThread.bind(ledger.threads);
  t.mock.method(ledger.threads,'getThread',(bot,account,id)=>id===origin ? null : getThread(bot,account,id));
  assert.deepEqual(service.listTopics(session,true),[]);
  assert.deepEqual((await rpc('list',{across:true})).goals,[]);
  await assert.rejects(rpc('topic',{goalId}),denied);
  await assert.rejects(rpc('topic',{goalId:'missing'}),denied);
  assert.throws(()=>service.updateTopic(session,threadId,{pinned:true}),denied);
  assert.throws(()=>service.deleteTopic(session,threadId),denied);
});

test('T09 无权目标不占当前可见话题容量，达到上限后仍只在原处跟进', async t=>{
  const { register, service, session, options, state, rpc } = fixture(t);
  options.maxPerBot=3; // One main topic, one regular chat and one visible task topic.
  register('first');
  const [{threadId}] = service.listTopics(session);
  state.hosts=[{...host,grantEpoch:2}];
  assert.deepEqual(service.listTopics(session),[]);
  const current = {...target,host:state.hosts[0]};
  register('second',original,current);
  const [visible] = service.listTopics(session);
  assert.ok(visible && visible.threadId!==threadId);
  register('third',original,current);
  assert.equal(service.listTopics(session).length,1);
  assert.equal((await rpc('list',{across:true})).goals.length,2);
});

test('T09 个人与受管只采信各自执行上下文，未协商、跨回合和篡改原文不建话题', async t=>{
  const { start, ledger, service, session, conn, personalEpoch, state, rpc } = fixture(t);
  function personal(id,turnId) {
    start(id);
    const e = {...owner,authEpoch,botGrantEpoch:1,epoch:personalEpoch,threadId:origin,hostId:host.hostId,sessionId:'session',
      sourceTurnId:id,sourceMessageId:'user:'+id,requestId:'personal'+id,itemId:'q'+id,phase:'waiting',revision:1};
    service.withSource(conn,session,()=>ledger.personal.onObservation(e),turnId,original);
    ledger.settleTurn(id,'completed',{estimatedTokens:1},state.now);
  }
  personal('wrong','other');
  session.context.coordTopics=false;
  personal('old','old');
  session.context.coordTopics=true;
  personal('valid','valid');
  assert.equal(service.listTopics(session).length,1);
  const scope = {...owner,threadId:origin,spaceId:'p',platformId:'platform',deviceId:'phone',deviceEpoch:1,accountEpoch:1,nodeEpoch:1,botGrantEpoch:1};
  async function managed(id,text,peer=conn) {
    start(id,text);
    ledger.settleTurn(id,'completed',{estimatedTokens:1},state.now);
    const sourceMessageId = 'user:'+id;
    ledger.rememberTaskInput(scope,sourceMessageId,text);
    const e = {scope,sourceMessageId,sourceMessageIds:[sourceMessageId],hostId:host.hostId,sessionId:'session',grantEpoch:1,switchRevision:1,
      requestId:'managed'+id,taskId:'task',commandId:'cmd'+id,phase:'recorded'};
    await service.withSource(peer,peer.session,async()=>{ await Promise.resolve(); ledger.tasks.onObservation(e); });
  }
  const old = {...conn,session:{...session,context:{...session.context,coordTopics:false}}};
  await Promise.all([managed('m1',original),managed('m2',original,old),managed('m3','普通消息')]);
  assert.equal(service.listTopics(session).length,2);
  const {goals} = await rpc('list',{across:true});
  assert.equal(goals.length,6);
  session.context.tasksView=false;
  session.context.personal=false;
  assert.deepEqual(service.listTopics(session),[]);
  assert.deepEqual((await rpc('list',{across:true})).goals,[]);
});

test('T09 分离待办仅从发起话题决定，跨话题列表、关联和详情不切换权限或暴露预览', async t=>{
  const { start, service, session, conn, state, rpc, dsh, other, ledger } = fixture(t);
  session.context.pendingDispatch = true;
  session.context.negotiatedCaps.push('bot/v1/pending-dispatch');
  const card = { confirmId:'c', turnId:'turn', toolCallId:'call', argsDigest:'1'.repeat(64) };
  start('turn').detachDispatch({...owner,...card,threadId:origin,requestId:'chatturn',sourceMessageId:'user:turn',
    createdAt:state.now,expiresAt:2*day,text:original,authorization:dispatchAuthorization(session,dsh),target,
    settlement:{estimatedTokens:1},preview:{action:'send_to_session',hostId:host.hostId,hostName:'电脑',workspaceName:'工作区',
      sessionId:'session',instruction:'机密预览',title:'派发',summary:'派发'}});
  const list = await rpc('list',{across:true});
  const goalId = list.goals[0].goalId;
  const topic = await rpc('topic',{goalId});
  assert.ok(topic.topicThreadId);
  const detail = await rpc('get',{goalId,threadId:topic.originThreadId});
  assert.doesNotMatch(JSON.stringify([list,topic,detail]),/机密预览|confirmId|toolCallId|argsDigest/);
  const decide = {...card,threadId:origin,expectedRevision:1,operationId:'op',approved:false};
  await assert.rejects(service.rpc(conn,session,'bot/dispatch/decide',decide),denied);
  assert.equal(conn.coordThread,other);
  await rpc('watch',{threadId:origin,enabled:true});
  const sibling = {...host,hostId:`h_${'4'.repeat(32)}`};
  const [first] = ledger.coord.items(service.view(session,origin),goalId);
  ledger.coord.start({...owner,threadId:origin,spaceId:'p',auth:{...first.auth,hostId:sibling.hostId},route:'ordinary',
    sourceMessageId:first.sourceMessageId,requestId:'sibling'}, {at:state.now,revision:0,kind:'progress',summary:'其他事项'});
  await assert.rejects(service.rpc(conn,session,'bot/dispatch/decide',decide),denied);
  state.hosts=[host,sibling];
  assert.equal((await service.rpc(conn,session,'bot/dispatch/decide',decide)).state,'denied');
});

for (const phase of ['发布前','发布中','发布后']) test(`T09 同一目标另一事项${phase}失权，停止提醒并撤销已送达事件`, async t=>{
  const { start, ledger, service, state, rpc } = fixture(t);
  const second = {...host,hostId:`h_${'3'.repeat(32)}`};
  state.hosts=[host,second];
  const hooks = start('shared');
  hooks.trackDispatch('sending','a',target);
  hooks.trackDispatch('sending','b',{...target,host:second});
  hooks.trackDispatch('unknown','a',target);
  const [{eventId}] = ledger.coord.due(state.now);
  const sends=[],revokes=[];
  const publisher = {
    publishTaskOnce:async event=>{
      sends.push(event.eventId);
      if (phase==='发布中') {
        state.hosts=[host];
        sends.push(event.reauthorize());
      }
      return 'recorded';
    },
    revokeTaskOnce:async event=>revokes.push(event.eventId),
  };
  if (phase==='发布前') state.hosts=[host];
  await service.drain(publisher,[]);
  state.hosts=[host];
  state.now+=3000;
  service.tick([]);
  await service.drain(publisher,[]);
  assert.deepEqual(sends,phase==='发布前' ? [] : phase==='发布中' ? [eventId,false] : [eventId]);
  assert.deepEqual(revokes,phase==='发布前' ? [] : [eventId]);
  assert.deepEqual((await rpc('list',{across:true})).goals,[]);
});

test('T10 只在启用且有可信整体终态时归档，恢复、删除与迟到登记不重派', async t=>{
  const { register, state, service, session, conn, rpc, ledger, options } = fixture(t);
  const hooks = register('long');
  const archived = [];
  service.onArchived = (scope,id)=>archived.push([scope.accountId,id]);
  const [{threadId}] = service.listTopics(session);
  const {goals:[{goalId}]} = await rpc('list',{across:true});
  const [row] = ledger.coord.items(service.view(session,origin),goalId);
  const append = fact=>assert.ok(ledger.coord.append(row.itemId,{at:state.now,summary:'进度',...fact}));
  append({kind:'closed',revision:1,delivery:'accepted',ended:true,runId:'run'});
  options.autoArchive=true;
  state.now+=8*day;
  service.tick([conn]);
  assert.equal(service.listTopics(session).length,1);
  append({kind:'final',revision:2,execution:'succeeded',runId:'run',evidenceRef:'synthetic-test'});
  state.now+=7*day-1000;
  service.tick([conn]);
  assert.equal(service.listTopics(session).length,1);
  state.now+=1000;
  options.autoArchive=false;
  service.tick([conn]);
  assert.equal(service.listTopics(session).length,1);
  state.now+=day;
  options.autoArchive=true;
  state.active=false;
  service.tick([conn]);
  state.active=true;
  assert.equal(service.listTopics(session).length,1);
  const preview = ledger.coord.topics.preview.bind(ledger.coord.topics);
  const race = t.mock.method(ledger.coord.topics,'preview',(...args)=>{
    const candidates = preview(...args);
    state.allowed=false;
    return candidates;
  });
  state.now+=day;
  service.tick([conn]);
  assert.equal(race.mock.calls[0].result.length,1);
  race.mock.restore();
  state.allowed=true;
  assert.equal(service.listTopics(session).length,1);
  assert.deepEqual(archived,[]);
  state.now+=day;
  service.tick([conn]);
  assert.deepEqual(archived,[[owner.accountId,threadId]]);
  assert.deepEqual(service.listTopics(session),[]);
  assert.equal((await rpc('topic',{goalId})).archived,true);
  assert.equal(service.listTopics(session,true)[0].threadId,threadId);
  service.updateTopic(session,threadId,{archived:false});
  state.now+=day;
  service.tick([conn]);
  assert.equal(service.listTopics(session)[0].threadId,threadId);
  service.deleteTopic(session,threadId);
  hooks.trackDispatch('accepted','requestlong',target);
  assert.equal((await rpc('topic',{goalId})).topicThreadId,undefined);
  assert.deepEqual(service.listTopics(session,true),[]);
});

test('P6 service trackDispatch claims a planned host and enforces the configured concurrency fence', t => {
  const { ledger, service, session, conn, state } = fixture(t);
  const source = id => ({ ...owner, threadId:origin, spaceId:'p', route:'ordinary', requestId:id,
    sourceMessageId:'user:p6-service', auth:{ accountEpoch:1, nodeEpoch:1, botGrantEpoch:1,
      hostId:host.hostId, grantEpoch:1, switchRevision:1, sessionId:'session', loginSessionId:'login', loginExpiresAt:100*day } });
  const created = ledger.coord.createPlan([
    { source:source('planned-a'), fact:{ revision:0, kind:'progress', at:state.now, delivery:'prepared', summary:'待发送' }, resourceKey:'host:shared' },
    { source:source('planned-b'), fact:{ revision:0, kind:'progress', at:state.now, delivery:'prepared', summary:'待发送' }, resourceKey:'host:shared' },
  ]);
  const hooks = service.hooks(conn,session,origin,'p6-service',()=>{},original);
  hooks.trackDispatch('sending','planned-a',target);
  assert.equal(ledger.coord.row(created.itemIds[0]).delivery,'sending');
  assert.throws(() => hooks.trackDispatch('sending','planned-b',target), { code:'dsh/target-changed' });
});

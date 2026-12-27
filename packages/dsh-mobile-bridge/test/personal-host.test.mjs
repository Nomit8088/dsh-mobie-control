import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempDisposableSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge } from '../lib/bridge.js';
import { SessionService } from '../lib/sessions.js';
import { WorkspaceService } from '../lib/workspaces.js';
import { parsePersonalHostReply } from '@dsh-mobile/protocol';

const hostId = 'h_'+'a'.repeat(32), sessionId = 's1', requestId = 'request-0001';
const linkType = process.platform === 'win32' ? 'junction' : 'dir';
function setup(t) {
  const temp = mkdtempDisposableSync(join(tmpdir(),'personal-'));
  const dataDir = realpathSync.native(temp.path);
  const projectRoot = join(dataDir,'projects'), worktreeRoot = join(dataDir,'trees');
  const path = join(projectRoot,'source');
  mkdirSync(path,{recursive:true}); mkdirSync(worktreeRoot);
  const scope = {accountId:'owner',nodeId:'node',hostId,grantEpoch:1,authorize() {}};
  const grant = {accountId:'owner',nodeId:'node',hostId,grantEpoch:1,botId:'bot',hostApprovalRequired:true,projectRoot,worktreeRoot};
  const policy = {hostId,hostStatus:'enabled',hostApproval:'approved',issuedAt:0,expiresAt:100,mode:'exclusive',
    exclusiveOwnerAccountId:'owner',members:[{accountId:'owner',status:'enabled'}],botHostGrants:[grant]};
  const workspaces = [{id:'w1',path,defaultEnvironmentId:'env1',sessionIds:[sessionId]}];
  const registry = {list:()=>workspaces,archivedSessionIds:[],
    get:id=>workspaces.find(w=>w.id===id),resolveBySession:id=>workspaces.find(w=>w.sessionIds.includes(id)),
    environments:{
      mainDirectory:id=>workspaces.find(w=>w.defaultEnvironmentId===id)?.path,
      get(id){const w=workspaces.find(w=>w.defaultEnvironmentId===id);
        return w && {id,resources:[{kind:'dir',path:w.path},...(w.extra??[])]};},
    },
  };
  const events = [], calls = [], others = [];
  const makeSession=(id,cwd)=>({id,header:{id,cwd},get seq(){return id===sessionId ? events.length : 0},snapshotEvents:()=>[...events],
    readonlyView(){return {header:this.header,seq:this.seq,getState:key=>{
      const values={environment:this.environment??null,workingDirectory:this.workingDirectory??this.header.cwd,workingDirectoryHost:this.host??null};
      if (key in values) return {value:values[key],meta:{registered:true,error:false,seq:this.seq-1}};
    }}}});
  const session = makeSession(sessionId,path);
  const agent = {id:sessionId,session,status:'idle',inbox:{nextStep:[],nextTurn:[]}};
  const state = {pendingInput:[],permission:'workspace-write',flush:true,agents:[agent],jobs:[]};
  const services = {agents:{get:id=>state.agents.find(a=>a.id===id),list:()=>state.agents},
    sessions:{get:id=>services.agents.get(id)?.session,flush:async()=>state.flush},
    sandboxPolicy:{resolve:({session})=>({workspaceRoot:session.header.cwd,sessionId:session.id})},
    jobs:{list:id=>state.jobs?.filter(job=>id === undefined || job.owner===undefined || job.owner===id)},
    permissionPresets:{current:()=>state.permission,resolve:sandbox=>({sandbox:state.sandbox??sandbox,approval:state.approval??'ask'})},approval:{request(){assert.fail('Bot must never answer owner approvals')}}};
  const controller = {
    resolveAgent:async()=>({agent}),list:async()=>({items:[{sessionId},...others]}),
    state:async()=>({active:true,cursor:session.seq-1,running:agent.status==='running',queue:[...agent.inbox.nextTurn,...agent.inbox.nextStep],pendingInput:state.pendingInput}),
    projections:async()=>({kind:'sequenced',asOfSeq:session.seq-1,values:{}}),
    async create(args){ calls.push(args);workspaces[0].sessionIds.push('s2');state.agents.push({...agent,id:'s2',session:makeSession('s2',path)});return {sessionId:'s2'} },
    async prompt(args){ calls.push(args);return {accepted:true} },
    cancel(args){ calls.push(args);return {accepted:true} },
  };
  const bridge = new Bridge({sessionController:controller,get:name=>services[name]}, {personalBot:grant,dataDir});
  bridge.hostId = hostId;
  bridge.platformPlane = {businessAvailable:true,time:()=>({trusted:true,now:1}),trust:{isHalted:()=>false},
    authority:{isLoaded:true,current:{},effectivePolicy:()=>policy}};
  bridge.sessions = new SessionService(controller);
  bridge.pending = {botSnapshot:()=>({items:[]})};
  bridge.workspaces = new WorkspaceService(registry,{
    async create({path}) {const workspaceId=`w${workspaces.length+1}`;workspaces.push({id:workspaceId,defaultEnvironmentId:`env-${workspaceId}`,path,sessionIds:[]});return {workspace:{workspaceId,path}}},
    rename(){},delete(){},
  },{defaultWorkspacePath:path,host:{get:name=>services[name]}});
  t.after(()=>{bridge.personalHost?.close();bridge.dispatchConfig?.close();temp.remove()});
  async function run(args) {
    const result = await bridge.handleBotDshRequest(scope,{id:'1',method:'personal/control',args:{botId:'bot',...args}});
    assert.ok(parsePersonalHostReply(result.value));
    return result.value;
  }
  const observe = async id=>(await run({action:'observe',sessionId,...(id ? {requestId:id} : {})})).observation;
  const send = cursor=>run({action:'send',sessionId,requestId,text:'hello',cursor});
  function append(type,data){events.push({seq:events.length,type,data,time:100})}
  function turn(n,kind,rpcId) {
    const message={id:`m${n}`,role:'user',source:{kind:'user',rpcId},content:[{type:'text',text:'hello'}]};
    append('agent/inbox/spliced',{target:'next-turn',start:0,inserted:[message]});
    append('turn/start',{turn:n});
    append('agent/inbox/spliced',{target:'next-turn',start:0,inserted:[],removedCount:1});
    append('user/message',message);
    if (kind) append('turn/end',{turn:n,reason:{kind}});
  }
  return {scope,grant,bridge,policy,state,agent,events,calls,others,run,observe,send,turn,path,controller,workspaces,services,append,makeSession};
}

test('RC1 personal dispatch rejects multi-root, remote and switched environments at the same cwd',async t=>{
  const {observe,send,grant,agent,workspaces,calls}=setup(t);
  const {cursor}=await observe();
  workspaces[0].extra=[{kind:'dir',path:grant.worktreeRoot}];
  await assert.rejects(send(cursor));
  delete workspaces[0].extra;
  agent.session.host={hostId:'remote',cwd:agent.session.header.cwd};
  await assert.rejects(send(cursor));
  delete agent.session.host;
  workspaces[0].defaultEnvironmentId='env2';
  await assert.rejects(send(cursor));
  assert.deepEqual(calls,[]);
});

test('RC1 personal recovery does not settle the original intent after environment replacement',async t=>{
  const {observe,send,turn,bridge,workspaces,calls}=setup(t);
  await send((await observe()).cursor);
  turn(1,'completed',calls[0].requestId);
  bridge.personalHost.close();bridge.personalHost=undefined;
  workspaces[0].defaultEnvironmentId='env2';
  const result=await observe(requestId);
  assert.equal(result.state,'unknown');
  assert.equal(result.completedId,undefined);
  assert.equal(calls.length,1);
});

test('RC1 active and cold unknown queues never grant a personal send',async t=>{
  const {observe,controller,calls}=setup(t);
  const read=controller.state;
  for(const active of [true,false]) {
    controller.state=async()=>({...await read(),active,queue:null});
    await assert.rejects(observe(),{code:'operation/unknown'});
  }
  assert.deepEqual(calls,[]);
});

test('mandatory personal dispatch keeps owner observation and rejects legacy sends and mismatched bot scope', async t => {
  const {scope,bridge,calls,observe,send,run}=setup(t);
  bridge.config.dispatchConfigMandatory=true;
  await assert.rejects(observe(),{code:'permission/denied'});
  scope.configScope='paired';
  scope.configLease={payload:{botId:'bot',route:'personal'}};
  assert.deepEqual(await run({action:'discover'}),{personal:true,defaultWorkspaceId:'w1'});
  const observed=await observe();
  assert.equal(observed.state,'idle');
  await assert.rejects(send(observed.cursor),{code:'permission/denied'});
  scope.configLease.payload.botId='other';
  await assert.rejects(observe(),{code:'permission/denied'});
  assert.deepEqual(calls,[]);
});

test('personal lease, current owner, grant and approval gates apply at dispatch',async t=>{
  const {scope,grant,bridge,policy,state,calls,observe,send,run,controller}=setup(t);
  const identity=JSON.stringify(['owner','node',hostId,1]);
  assert.equal(bridge.personalAuthorized(identity,'bot'),true);
  assert.deepEqual(await run({action:'discover'}),{personal:true,defaultWorkspaceId:'w1'});
  assert.equal(bridge.personalHost,undefined);
  await assert.rejects(run({action:'discover',botId:'wrong'}),{code:'permission/denied'});
  assert.equal(bridge.personalAuthorized(identity,'other'),false);
  await assert.rejects(run({action:'observe',sessionId,botId:'other'}),{code:'permission/denied'});
  scope.grantEpoch=2;
  await assert.rejects(observe(),{code:'permission/denied'});
  scope.grantEpoch=1;
  grant.hostApprovalRequired=false;
  await assert.rejects(observe(),{code:'permission/denied'});
  grant.hostApprovalRequired=true;
  const {cursor}=await observe();
  for (const preset of ['danger-full-access','auto','custom','alias']) {
    state.permission=preset;state.sandbox=preset==='danger-full-access' ? preset : 'workspace-write';
    await assert.rejects(send(cursor),{code:'permission/denied'});
  }
  state.permission='workspace-write';state.sandbox='danger-full-access';
  await assert.rejects(send(cursor),{code:'permission/denied'});
  delete state.sandbox;
  state.permission='workspace-write';state.approval='never';
  await assert.rejects(send(cursor),{code:'permission/denied'});
  state.approval='ask';
  await assert.rejects(bridge.handleBotDshRequest(scope,{method:'session/send',args:{}}),{code:'permission/denied'});
  const read=controller.state;
  controller.state=async()=>{policy.botHostGrants=[];return read()};
  await assert.rejects(send(cursor),{code:'permission/denied'});
  assert.equal(bridge.personalAuthorized(identity,'bot'),false);
  assert.equal(calls.length,0);
});

test('create receipt survives process reopen and an uncertain create is never retried',async t=>{
  const {run,bridge,calls,controller}=setup(t);
  const request={action:'open',workspaceId:'w1',requestId};
  const value=await run(request);
  assert.deepEqual(value,{workspaceId:'w1',sessionId:'s2'});
  bridge.personalHost.close();bridge.personalHost=undefined;
  assert.deepEqual(await run(request),value);
  assert.deepEqual(calls,[{workspaceId:'w1'}]);
  controller.create=async()=>{calls.push('lost');throw Error('lost')};
  const uncertain={...request,requestId:'request-0002'};
  await assert.rejects(run(uncertain));await assert.rejects(run(uncertain));
  assert.equal(calls.length,2);
});

test('only an exact persisted input and turn end complete the Bot request, even after owner X',async t=>{
  const {calls,observe,send,turn,agent,state,events}=setup(t);
  const initial=await observe();assert.equal(initial.state,'idle');
  assert.deepEqual(await send(initial.cursor),{accepted:true});
  assert.equal((await observe(requestId)).state,'unknown');
  await assert.rejects(send(initial.cursor));
  assert.equal(calls.length,1);assert.equal(calls[0].mode,'queue');
  turn(1,null,calls[0].requestId);agent.status='running';
  assert.equal((await observe(requestId)).requestId,requestId);
  state.pendingInput=['approval'];assert.equal((await observe(requestId)).state,'waiting');
  state.pendingInput=[];agent.status='idle';events.push({seq:4,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}});
  turn(2,'error','owner');
  state.flush=undefined;await assert.rejects(observe(requestId),{code:'operation/unknown'});
  state.flush=true;
  const after=await observe(requestId);assert.equal(after.completedId,requestId);assert.equal(after.state,'failed');
  assert.equal((await observe('other-0001')).completedId,undefined);
  events[3].data.content[0].text='changed';
  assert.equal((await observe(requestId)).state,'unknown');
});

test('yield to native queue and same directory, reject stale stop and cancel only this session',async t=>{
  const {observe,send,turn,agent,run,calls,others,path,events}=setup(t);
  agent.inbox.nextStep.push({id:'owner'});
  const native=await observe();assert.equal(native.nativePending,true);await assert.rejects(send(native.cursor));
  agent.inbox.nextStep=[];others.push({sessionId:'s3',running:true,cwd:path});
  const conflict=await observe();assert.equal(conflict.state,'conflict');await assert.rejects(send(conflict.cursor));
  others.length=0;turn(1,null,'owner');agent.status='running';
  const stop=cursor=>run({action:'stop',sessionId,cursor});
  const current=await observe();events.push({type:'step/start',seq:4,data:{}});
  await assert.rejects(stop(current.cursor));await stop((await observe()).cursor);
  assert.deepEqual(calls,[{sessionId}]);
});

test('aborted request keeps its own endedId and a later normal owner turn cannot complete it',async t=>{
  const {observe,send,turn,calls}=setup(t);
  await send((await observe()).cursor);turn(1,'aborted',calls[0].requestId);
  const stopped=await observe(requestId);assert.equal(stopped.state,'stopped');assert.equal(stopped.endedId,requestId);
  turn(2,'completed','owner');const later=await observe(requestId);
  assert.equal(later.state,'completed');assert.equal(later.endedId,requestId);assert.equal(later.completedId,undefined);
});

test('a registered session path replaced by a symlink cannot authorize a new send',async t=>{
  const {observe,grant,path,calls}=setup(t);
  renameSync(path,path+'-saved');symlinkSync(grant.worktreeRoot,path,linkType);
  await assert.rejects(observe(),{code:'operation/unknown'});
  assert.equal(calls.length,0);
});

test('open replay cannot rebind a receipt to a different physical workspace',async t=>{
  const {run,grant,workspaces,calls}=setup(t);
  const request={action:'open',workspaceId:'w1',requestId};
  await run(request);
  workspaces[0].path=grant.worktreeRoot;
  await assert.rejects(run(request),{code:'operation/unknown'});
  assert.equal(calls.length,1);
});

test('overlapping live children, projected directories and outstanding jobs block personal sends',async t=>{
  const {observe,send,state,grant,path,others,workspaces,calls,makeSession}=setup(t);
  const child=join(path,'child');mkdirSync(child);
  const sibling=path+'2';mkdirSync(sibling);
  const {cursor}=await observe();
  const peer={id:'child',status:'running',session:makeSession('child',child),inbox:{nextStep:[],nextTurn:[]}};
  state.agents.push(peer);
  assert.equal((await observe()).state,'conflict');
  peer.session.header.cwd=grant.projectRoot;
  assert.equal((await observe()).state,'conflict');
  peer.session.header.cwd=sibling;
  assert.equal((await observe()).state,'idle');
  workspaces.push({id:'w2',defaultEnvironmentId:'env2',path:sibling,sessionIds:['child']});
  others.push({sessionId:'child',cwd:sibling});
  peer.session.workingDirectory=child;
  assert.equal((await observe()).state,'conflict');
  peer.status='idle';
  state.jobs=[{owner:'child',status:'running'}];
  assert.equal((await observe()).state,'conflict');
  others.length=0;
  delete peer.session.workingDirectory;
  assert.equal((await observe()).state,'idle');
  state.jobs=[{owner:sessionId,status:'stopping',attached:true}];
  assert.equal((await observe()).state,'conflict');
  await assert.rejects(send(cursor));assert.equal(calls.length,0);
  state.jobs[0].status='killed';
  assert.equal((await observe()).state,'unknown');
});

test('jobs outside the live agent registry still fence their own workspace',async t=>{
  const {state,observe,workspaces,others,grant,path}=setup(t);
  state.jobs=[{owner:'cold',status:'running'}];
  workspaces[0].sessionIds.push('cold');
  assert.equal((await observe()).state,'conflict');
  workspaces[0].sessionIds.pop();others.push({sessionId:'cold',cwd:path});
  assert.equal((await observe()).state,'conflict');
  others[0].cwd=grant.worktreeRoot;
  assert.equal((await observe()).state,'conflict'); // The list cwd cannot release a job's fence.
  state.jobs=[];
  assert.equal((await observe()).state,'idle');
});

test('unowned activity and unavailable jobs block sends but preserve observation and stop',async t=>{
  const {state,services,observe,send,agent,run,calls,turn}=setup(t);
  state.jobs=[{status:'running'}];
  const uncertain=await observe();assert.equal(uncertain.state,'unknown');
  await assert.rejects(send(uncertain.cursor));assert.equal(calls.length,0);
  state.jobs=[{id:'old',status:'failed',startedAt:5,finishedAt:8}];
  assert.equal((await observe()).state,'idle');
  services.jobs.list=()=>{throw Error('reload')};
  assert.equal((await observe()).state,'unknown');
  delete services.jobs;
  assert.equal((await observe()).state,'unknown');
  turn(1,null,'owner');agent.status='running';
  await run({action:'stop',sessionId,cursor:(await observe()).cursor});
  assert.equal(calls.length,1);
});

test('failed and killed job views require matching producer settlement until registry removal',async t=>{
  const {state,observe,append}=setup(t);
  const job={id:'bash-123',owner:sessionId,startedAt:10,finishedAt:20,status:'failed'};
  state.jobs=[job];
  const settle=props=>append('job/settled',{...job,jobId:job.id,producerReported:true,cause:'producer',...props});
  assert.equal((await observe()).state,'unknown');
  settle({producerReported:false,cause:'teardown'});
  assert.equal((await observe()).state,'unknown');
  settle({owner:'other'});settle({finishedAt:21});
  assert.equal((await observe()).state,'unknown');
  settle({});
  assert.equal((await observe()).state,'idle');
  job.status='killed';
  assert.equal((await observe()).state,'unknown');
  settle({cause:'kill'});
  assert.equal((await observe()).state,'idle');
  job.status='completed';
  assert.equal((await observe()).state,'idle');
  state.jobs=[];
  assert.equal((await observe()).state,'idle');
});

test('authorized roots permit registration and local new-branch worktree only',async t=>{
  const {run,path,grant,workspaces}=setup(t);
  const workspace=(mode,name,extra={})=>run({action:'workspace',mode,name,...extra});
  for(const name of ['..','../evil','a/b','a\\b','-b','/tmp']) await assert.rejects(workspace('create',name));
  symlinkSync(grant.worktreeRoot,join(grant.projectRoot,'link'),linkType);await assert.rejects(workspace('register','link'));
  const newProject=await workspace('create','项目1');assert.equal(workspaces[1].id,newProject.workspaceId);
  mkdirSync(join(grant.projectRoot,'existing'));await workspace('register','existing');
  const git=(...args)=>execFileSync('git',args,{cwd:path,encoding:'utf8',env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).trim();
  git('init','-q');writeFileSync(join(path,'note'),'base');git('add','note');
  git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','base');
  const original=git('branch','--show-current');writeFileSync(join(path,'note'),'owner changes');
  await workspace('worktree','feature',{workspaceId:'w1'});
  const linked=join(grant.worktreeRoot,'feature');
  assert.equal(git('-C',linked,'branch','--show-current'),'cetus/feature');
  assert.equal(git('branch','--show-current'),original);assert.equal(git('remote'),'');
  assert.equal(readFileSync(join(path,'note'),'utf8'),'owner changes');assert.equal(readFileSync(join(linked,'note'),'utf8'),'base');
  await assert.rejects(workspace('worktree','feature',{workspaceId:'w1'}));
  git('branch','cetus/conflict');await assert.rejects(workspace('worktree','conflict',{workspaceId:'w1'}));
});

test('node → host → owner panel keeps pending items after an intervening desktop stop and later success',async t=>{
  const {PersonalQueue}=await import('../../bot-runtime/lib/personal-queue.js');
  const {DatabaseSync}=await import('node:sqlite');
  const {registerPanel}=await import('../lib/personal-panel.js');
  const {run,calls,turn,agent,bridge}=setup(t);
  const db=new DatabaseSync(':memory:');
  const node=new PersonalQueue(db);
  const identity=JSON.stringify(['owner','node',hostId,1]);
  let route;
  const close=registerPanel({register(r){route=r;return async()=>{};}},identity,'bot',()=>bridge.personalAuthorized(identity,'bot'));
  t.after(async()=>{await close(); await node.close(); db.close();});
  node.attach({personalEpoch:()=> 'epoch', personal:(_,host,req)=>{assert.equal(host,hostId); return run(req);}});
  const actor={nodeId:'node',accountId:'owner',botId:'bot',scope:{permissions:{dshDispatch:true}},
    context:{personal:true,dshDispatch:true,negotiatedCaps:['bot/v1/personal']}};
  const request=(args)=>node.request(actor,{hostId,sessionId,...args});
  const list=()=>request({action:'list'});
  const web=async args=>{
    const result=await route.fetch(new Request('http://localhost/api/cetus/queue',{method:'POST',
      headers:{'content-type':'application/json','x-cetus-panel':'1'},body:JSON.stringify({hostId,sessionId,...args})}));
    assert.equal(result.status,200);
    return result.json();
  };
  agent.status='running';
  await request({action:'enqueue',text:'draft',id:'intent01'});
  await request({action:'enqueue',text:'second',id:'intent02'});
  await list(); await list();
  const {view}=await web({action:'list'});
  await web({action:'edit',id:'intent01',revision:view.revision,text:'hello'});
  assert.equal((await list()).items[0].text,'hello');
  turn(1,'aborted','desktop1'); turn(2,'completed','desktop2'); agent.status='idle';
  const interrupted=await list();
  assert.equal(interrupted.state,'completed'); assert.equal(interrupted.paused,true); assert.equal(calls.length,0);
  await request({action:'resume',revision:interrupted.revision});
  await list(); assert.equal(calls[0].content[0].text,'hello');
  turn(3,'completed',calls[0].requestId);
  agent.inbox.nextTurn.push({id:'desktop3'});
  await list(); await list(); assert.equal(calls.length,1);
  agent.inbox.nextTurn=[]; turn(4,'completed','desktop3');
  await list(); assert.equal(calls.length,2); assert.equal(calls[1].content[0].text,'second');
});

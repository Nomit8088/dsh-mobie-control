import assert from 'node:assert/strict';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { CordisTaskHost } from '../lib/task-cordis-host.js';
import { sessionReady } from '../lib/task-environment.js';
import { createTaskResourceInventory } from '../lib/task-resource-adapter.js';
import { coordinates, taskContext, taskEnvironments, taskRegistry, taskSession, taskWorkspace } from './fixtures/task-environment.mjs';
import { makeTree } from './task-resource-adapter.fixture.mjs';

const actor = {platformId:'p',nodeId:'n',accountId:'a',botId:'b',spaceId:'s'};
const now = 1_700_000_000_000;
function fixture(t) {
  const hosts = [];
  t.after(() => hosts.forEach(host => host.close()));
  const {root, wt1, other} = makeTree(t, {withGit:false});
  const workspace = taskWorkspace('ws', [], wt1);
  const registry = taskRegistry([workspace, taskWorkspace('same', [], wt1)]);
  const events = [], calls = [], agents = new Map();
  let session, prompts = 0, appends = 0;
  const query = { async observeSession() {
    return { source:agents.has(session.id)?'live':'prepared', header:session.header, cursor:session.seq - 1, persistedEventCount:session.seq,
      data:session.readonlyView(), [Symbol.dispose]() {} };
  } };
  const controller = {
    async create({sessionId,workspaceId,...extra}) {
      assert.equal(workspaceId, 'ws');
      assert.deepEqual(extra, {});
      workspace.sessionIds.push(sessionId);
      session = { ...taskSession(sessionId,wt1), id:sessionId, get seq() { return events.length; }, snapshotEvents:() => structuredClone(events) };
      agents.set(sessionId,{id:sessionId,session,status:'idle',inbox:{nextTurn:[],nextStep:[]}});
      return {sessionId};
    },
    async prompt({requestId,content}) {
      prompts++;
      const message = {id:'m',role:'user',source:{kind:'user',rpcId:requestId},content};
      events.push({seq:0,time:1,type:'agent/inbox/spliced',data:{target:'next-turn',start:0,inserted:[message]}});
      return {accepted:true};
    },
    async list() { return {items:[{sessionId:session.id}]}; },
    async events(request) {
      calls.push(request);
      const cursor = request.throughSeq ?? events.length - 1;
      const end = request.beforeSeq ?? cursor + 1;
      return {cursor,hasMore:end>1,records:events.slice(Math.max(0,end-1),end).map(event => ({type:'event',event}))};
    },
  };
  const persistence = {async open(id,access) {
    return {id,access,header:session.header,read:async () => ({events:structuredClone(events)}),
      async append(plan) { appends++; events.push(...plan); },async flush() {},async close() {}};
  }};
  const sessions = { get:id => agents.get(id)?.session, async flush() { return true; } };
  const make = (options = {}) => {
    const host = new CordisTaskHost({dbPath:join(root,'task.sqlite'),hostId:'h',now:()=>now,grant:()=>5,controlPollAgeMs:()=>0,
      host:taskContext(sessions),taskEnvironments,workspaceRegistry:()=>registry,agents:()=>agents,sessions:()=>sessions,
      sessionController:controller,sessionQuery:()=>query,...options});
    hosts.push(host);
    return host;
  };
  function command(sessionId) {
    const kind = sessionId ? 'message' : 'bind';
    const payload = {scope:actor,actions:['inspect'],expiresAt:now+120_000,
      target:{...coordinates,hostId:'h',workspaceId:'ws',grantEpoch:5,...(sessionId && {sessionId})},
      ...(sessionId && {messages:[{text:'check'}]})};
    return [{...actor,hostId:'h',taskId:'t',commandId:taskHash(kind),kind,revision:1,payloadDigest:taskHash(payload)},payload];
  }
  const send = (host, sid) => host.run(...command(sid),false,()=>{},actor);
  const status = (host, sid) => host.run(command(sid)[0],undefined,true,()=>{},actor);
  return {make,send,status,controller,query,agents,persistence,registry,workspace,wt1,other,calls,events,sessions,
    get session(){return session;},get prompts(){return prompts;},get appends(){return appends;}};
}

test('RC1 task evidence fixes the first cut, rejects gaps, malformed records and cursor drift', async t => {
  const f = fixture(t), host = f.make();
  f.controller.list = async () => ({items:[{sessionId:'s'}]});
  assert.equal(await host.readSessionEvents('missing'),null);
  assert.deepEqual(await host.readSessionEvents('s'),{events:[],inheritedEventCount:0});
  f.calls.length = 0;
  for (let seq = 0; seq < 3; seq++) f.events.push({seq,type:'marker',data:{},time:1});
  assert.deepEqual(await host.readSessionEvents('s'),{events:f.events,inheritedEventCount:0});
  assert.deepEqual(f.calls.map(({throughSeq,beforeSeq})=>[throughSeq,beforeSeq]),[[undefined,undefined],[2,2],[2,1]]);
  for (const patch of [{cursor:2.5},{cursor:-0},{hasMore:true,records:[]},{records:[{type:'event',event:f.events[0]}]},
    {records:[{type:'event',event:f.events[2]},{type:'other'}]}]) {
    const original = f.controller.events;
    f.controller.events = async request => ({...await original(request),...patch});
    assert.equal(await host.readSessionEvents('s'),null);
    f.controller.events = original;
  }
  const original = f.controller.events;
  f.controller.events = async request => ({...await original(request),cursor:request.beforeSeq ? 3 : 2});
  assert.equal(await host.readSessionEvents('s'),null);
  delete f.controller.events;
  f.controller.page = t.mock.fn();
  assert.equal(await host.readSessionEvents('s'),null);
  assert.equal(f.controller.page.mock.callCount(),0);
});

for (const change of ['host','environment','membership','roots','replacement']) {
  test(`RC1 task blocks changed ${change} on bound reads, cached receipts and prompt`,async t=>{
    const f = fixture(t), host = f.make();
    await host.recover();
    const {sessionId:sid} = await f.send(host);
    assert.equal(host.taskSessionReadState(actor,'t',sid),'readable');
    if (change === 'host') f.session.states.workingDirectoryHost = {id:'remote',cwd:f.wt1};
    if (change === 'environment') f.session.states.environment = {id:'env_same'};
    if (change === 'membership') f.registry.resolveBySession = () => f.registry.get('same');
    if (change === 'roots') f.workspace.resources.push({kind:'dir',path:f.other});
    if (change === 'replacement') { renameSync(f.wt1, `${f.wt1}_old`); mkdirSync(f.wt1); }
    assert.notEqual(host.taskSessionReadState(actor,'t',sid),'readable');
    await assert.rejects(f.status(host));
    await assert.rejects(f.send(host,sid));
    assert.equal(f.prompts,0);
  });
}

test('RC1 task revalidates after prompt, retains unknown operation and never replays it',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  const original = f.controller.prompt;
  f.controller.prompt = async args => {
    const answer = await original(args);
    f.session.states.workingDirectoryHost = {id:'remote',cwd:f.wt1};
    return answer;
  };
  await assert.rejects(f.send(host,sid));
  await assert.rejects(f.send(host,sid));
  assert.equal(f.prompts,1);
});

test('RC1 crash recovery never appends if the environment changes after the intent',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  assert.equal((await f.send(host,sid)).phase,'accepted');
  host.close(); f.agents.clear();
  const next = f.make({sessionPersistence:()=>f.persistence,onRecoverStep(stage) {
    if (stage === 'recover.intent') f.session.states.workingDirectoryHost = {id:'remote',cwd:f.wt1};
  }});
  const [entry] = await next.recover();
  assert.equal(entry.closed,false);
  assert.equal(entry.reason,'target-changed');
  assert.deepEqual(next.unrecoveredRootSessions(),[sid]);
  assert.equal(f.appends,0);
  assert.equal(f.prompts,1);
});

test('RC1 inventory and session readiness require the actual host, environment, and a known empty queue',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId} = await f.send(host);
  const target = {workspaceId:'ws',hostId:'h',sessionId};
  const inv = createTaskResourceInventory({host:taskContext(f.sessions),workspaceRegistry:()=>f.registry,agents:()=>f.agents,
    map:()=>({version:1,workspaces:{ws:{directory:f.wt1,revision:1,shared:[]}}})});
  const state = {cursor:-1,active:true,running:false,pendingInput:[],queue:[]};
  const ready = sessionReady(()=>f.query,{state:async()=>state},()=>f.registry,taskContext(f.sessions));
  assert.equal(await ready(sessionId,f.wt1,'ws'),true);
  assert.deepEqual(inv.resourcesFor({},target),[{kind:'directory',path:f.wt1}]);
  state.queue = null;
  assert.equal(await ready(sessionId,f.wt1,'ws'),false);
  state.queue = [];
  f.session.states.workingDirectoryHost = {id:'elsewhere',cwd:f.wt1};
  assert.equal(await ready(sessionId,f.wt1,'ws'),false);
  assert.equal(inv.resourcesFor({},target),null);
});

test('RC1 older task rows without target proof cannot adopt the current environment after migration',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  assert.equal((await f.send(host,sid)).phase,'accepted');
  host.db.exec('ALTER TABLE cordis_task_bindings DROP COLUMN target_identity; ALTER TABLE cordis_task_roots DROP COLUMN target_identity;');
  host.close();
  f.agents.clear();
  const next = f.make({sessionPersistence:()=>f.persistence});
  const [entry] = await next.recover();
  assert.equal(entry.reason,'target-changed');
  assert.notEqual(next.taskSessionReadState(actor,'t',sid),'readable');
  await assert.rejects(f.status(next));
  await assert.rejects(f.status(next,sid));
  assert.equal(f.appends,0);
  assert.equal(f.prompts,1);
});

test('RC1 live task rejects mismatched publication identity, stale holder and duplicate membership',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  assert.notEqual(host.taskSessionReadState(actor,'t',sid,'stale-capture'),'readable');
  f.registry.get('same').sessionIds.push(sid);
  const inv = createTaskResourceInventory({host:taskContext(f.sessions),workspaceRegistry:()=>f.registry,agents:()=>f.agents,
    map:()=>({version:1,workspaces:{ws:{directory:f.wt1,revision:1,shared:[]}}})});
  assert.equal(inv.resourcesFor({}, {workspaceId:'ws',hostId:'h',sessionId:sid}),null);
  f.registry.get('same').sessionIds.pop();
  f.sessions.get = () => ({...f.session});
  await assert.rejects(f.send(host,sid));
  assert.equal(f.prompts,0);
});

test('RC1 refuses a prepared tail beyond the durable event count',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  assert.equal((await f.send(host,sid)).phase,'accepted');
  f.agents.clear();
  const query = f.query.observeSession;
  f.query.observeSession = async () => ({...await query(),persistedEventCount:0});
  await assert.rejects(f.status(host,sid));
  assert.equal(f.prompts,1);
});

test('RC1 refuses a foreign environment before reading any original events',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  f.session.states.environment = {id:'env_same'};
  const snapshot = t.mock.method(f.session,'snapshotEvents');
  await assert.rejects(f.send(host,sid));
  assert.equal(snapshot.mock.callCount(),0);
  assert.equal(f.prompts,0);
});

test('RC1 recovery refuses a persistence handle for a different root even with matching session id and event count',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  assert.equal((await f.send(host,sid)).phase,'accepted');
  host.close();
  f.agents.clear();
  const open = f.persistence.open;
  f.persistence.open = async (id,access) => ({...await open(id,access),header:{id,cwd:access==='write'?f.other:f.wt1}});
  const next = f.make({sessionPersistence:()=>f.persistence});
  const [entry] = await next.recover();
  assert.equal(entry.reason,'mismatch');
  assert.equal(f.appends,0);
});

test('RC1 task discovery does not follow a moved binding to a different workspace at the same path',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  f.workspace.sessionIds.length = 0;
  f.registry.get('same').sessionIds.push(sid);
  const {items} = await host.discover({accountId:'a',taskWrites:true,authorize(){},taskLease:{payload:{
    purpose:'discover',botHostGrantEpoch:5,policyRevision:coordinates.policyRevision,expiresAt:now+1000}}},
    {scope:actor,filter:{sessionId:sid}});
  assert.deepEqual(items,[]);
});

test('RC1 cannot certify a cold read after live ownership changes during pagination',async t=>{
  const f = fixture(t), host = f.make();
  await host.recover();
  const {sessionId:sid} = await f.send(host);
  assert.equal((await f.send(host,sid)).phase,'accepted');
  const agent = f.agents.get(sid);
  f.agents.clear();
  const events = f.controller.events;
  f.controller.events = async req => {
    const page = await events(req);
    f.agents.set(sid,agent);
    return page;
  };
  await assert.rejects(f.status(host,sid));
  assert.equal(f.prompts,1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { mkdtempDisposableSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { SessionService } from '../lib/sessions.js';
import { PersonalHost } from '../lib/personal-host.js';
import { Bridge } from '../lib/bridge.js';
import { WorkspaceService } from '../lib/workspaces.js';

// Opt in with the npm CLI directory. Expose private classes in memory only for this pinned fixture.
const install = process.env.DSH_PHASE_A_RUNTIME_ROOT;
async function runtime() {
  const require = createRequire(join(install,'package.json'));
  assert.equal(require('./package.json').version,'0.4.0-rc.1');
  const load = name => import(pathToFileURL(require.resolve('@deepseek-ai/'+name)).href);
  async function internals(name, exports) {
    const url = pathToFileURL(require.resolve('@deepseek-ai/'+name)).href + '?personal-events';
    const hook = registerHooks({load(id, context, next) {
      const result = next(id, context);
      if (id !== url) return result;
      return {...result,source:Buffer.from(result.source).toString()+`\nexport { ${exports} };`};
    }});
    try { return await import(url); } finally { hook.deregister(); }
  }
  return {
    ...await load('cordis'), ...await load('dsh-session'), ...await load('dsh-session-data'),
    ...await load('dsh-session-store'), ...await load('dsh-session-persistence-jsonl'),
    ...await internals('dsh-agent-loop','ReactLoopInbox,inboxProjectionDefinition'),
    ...await internals('dsh-api-session-controller','ApiSessionAgentController,SessionCommandController,HistoryController,StateController'),
  };
}

test('RC1 controller, Inbox, durable receipts and Bot history', {skip:!install}, async t => {
  const dsh = await runtime();
  const temp = mkdtempDisposableSync(join(tmpdir(),'personal-events-'));
  const cwd = realpathSync.native(temp.path);
  const ctx = new dsh.Context();
  ctx.remoteAccess = {allows:()=>true};
  const store = new dsh.SessionStore(ctx);
  const backend = new dsh.JsonlSessionPersistence(ctx,{root:join(cwd,'logs'),compression:'none'});
  const sessionId = 'test-personal-events';
  const header = dsh.buildSessionHeader(sessionId,{cwd});
  const writer = await backend.create(header);
  let host = new PersonalHost(cwd);
  t.after(async()=>{host.close();await writer.close();temp.remove()});
  const sessionData = new dsh.SessionDataService(ctx);
  for (const [key, value] of Object.entries({workingDirectory:cwd,workingDirectoryHost:null,environment:null})) {
    await sessionData.register({key,init:()=>value,apply:(state,event)=>key==='environment' && event.type==='environment/change' ? event.data : state});
  }
  const data = events => new dsh.ArraySessionData(dsh.checkSessionLog(sessionId,header,events,0,'snapshot'),sessionData);
  const session = store.prepare(data([]),{mode:'create'});
  store.enter(session);
  store.announce(session);
  const projection = dsh.inboxProjectionDefinition;
  const inbox = new dsh.ReactLoopInbox(()=>session.snapshotEvents().reduce(projection.apply,projection.init()),session,{emit(){}});
  const stops = [];
  const agent = {id:sessionId,status:'idle',session,inbox,followup:message=>inbox.append('next-turn',message),cancel:(...args)=>stops.push(args)};
  const services = {
    sessions:store, agents:new Map([[sessionId,agent]]),
    sandboxPolicy:{resolve:()=>({sessionId,workspaceRoot:cwd})},
    typertGateway:{getPendingRemoteEvents:()=>[]},
    attachments:{admitPromptContent:async parts=>parts},
    fileUploads:{bindPrompt:()=>({commit(){},[Symbol.dispose](){}}),retirePrompt(){}},
    sessionProjections:{getProjections:()=>({asOfSeq:session.seq-1,values:{workingDirectory:cwd}})},
    sessionQuery:{observeSession:async()=>({header,cursor:session.seq-1,events:session.snapshotEvents(),[Symbol.dispose](){}})},
    on:ctx.on.bind(ctx),effect:ctx.effect.bind(ctx),
  };
  const controller = new dsh.SessionController(ctx,{});
  controller.agents = new dsh.ApiSessionAgentController(services);
  controller.commands = new dsh.SessionCommandController(services,controller.agents,cwd);
  controller.historyController = new dsh.HistoryController(services);
  controller.stateController = new dsh.StateController(services,controller.historyController);
  controller.listState = {list:async()=>[{sessionId,cwd,running:agent.status==='running'}]};
  const sessions = new SessionService(controller);
  const workspace={id:'w',defaultEnvironmentId:'env',sessionIds:[sessionId]};
  const workspaces=new WorkspaceService({list:()=>[workspace],get:()=>workspace,resolveBySession:()=>workspace,
    archivedSessionIds:[],environments:{get:id=>({id,resources:[{kind:'dir',path:cwd}]}),mainDirectory:()=>cwd}},
    undefined,{host:{get:name=>services[name]}});
  const deps = {sessions,controller,agent:id=>services.agents.get(id),jobs:()=>[],pending:()=>false,approval:()=>true,authorize(){},
    flush:s=>store.flush(s),workspaces};
  const call = args=>host.control('scope',{botId:'bot'},{sessionId,...args},deps);
  const observe = async requestId=>(await call({action:'observe',requestId})).observation;
  const send = async requestId=>call({action:'send',requestId,text:'same',cursor:(await observe()).cursor});
  function claim(turn) {
    agent.status='running'; session.append('turn/start',{turn});
    return inbox.claim('next-turn',turn)[0];
  }
  function record(turn,message) {
    session.append('step/start',{turn,step:1});
    session.append('user/message',message,{surfaceOp:'append'});
    session.append('step/end',{turn,step:1});
  }
  function end(turn,reason) {session.append('turn/end',{turn,reason});agent.status='idle'}
  const first = 'request-one';
  await send(first);
  assert.equal((await observe(first)).nativePending,true);
  const message = claim(1);
  await t.test('poll after claim before step must not discard request identity',async()=>{
    const pending = await observe(first);
    assert.deepEqual([pending.requestId,pending.state,pending.completedId,pending.endedId],[first,'waiting',undefined,undefined]);
  });
  session.append('step/start',{turn:1,step:1});
  await t.test('poll during request preparation cannot mark an unrecorded claim completed',async()=>{
    const pending = await observe(first);
    assert.deepEqual([pending.requestId,pending.state,pending.completedId,pending.endedId],[first,'waiting',undefined,undefined]);
  });
  session.append('user/message',message,{surfaceOp:'append'});
  session.append('step/end',{turn:1,step:1});
  const current = await observe(first);
  assert.equal(current.requestId,first);
  await call({action:'stop',cursor:current.cursor});
  assert.deepEqual(stops,[[{kind:'user'},{keepInbox:true}]]);
  end(1,{kind:'aborted',reason:{kind:'user'}});
  await t.test('stop cannot cross a closed turn while agent is winding down',async()=>{
    agent.status='running';
    try { await assert.rejects(call({action:'stop',cursor:(await observe()).cursor}),{code:'operation/unknown'}); }
    finally {agent.status='idle'}
    assert.equal(stops.length,1);
  });
  await assert.rejects(observe(first),{code:'operation/unknown'});
  let written = 0;
  ctx.on('session/flush',async s=>{
    const batch = s.snapshotEvents(written);
    if (batch.length) await writer.append(batch);
    await writer.flush(); written+=batch.length;
  });
  assert.equal((await observe(first)).endedId,first);
  await assert.rejects(call({action:'stop',cursor:current.cursor}));
  const second = 'request-two';
  await send(second);
  record(2,claim(2));end(2,{kind:'max-tokens'});
  assert.equal((await observe(second)).endedId,second);
  assert.equal((await observe()).state,'failed');
  const third = 'request-three';
  await send(third);
  const returned = claim(3);
  inbox.returnClaims(); end(3,{kind:'aborted',reason:{kind:'user'}});
  assert.equal((await observe(third)).nativePending,true);
  await t.test('cancel before step returns the original pending request without success',async()=>{
    const pending = await observe(third);
    assert.deepEqual([pending.requestId,pending.state,pending.completedId,pending.endedId],[third,'waiting',undefined,undefined]);
  });
  const retry = claim(4);
  assert.equal(retry.id,returned.id);
  record(4,retry);end(4,{kind:'completed'});
  assert.equal((await observe(third)).completedId,third);
  host.close();host = new PersonalHost(cwd);
  const reader = await new dsh.JsonlSessionPersistence(new dsh.Context(),{root:join(cwd,'logs'),compression:'none'}).open(sessionId,'read');
  const stored = await reader.read();await reader.close();
  assert.deepEqual(stored.events,session.snapshotEvents());
  const restored = dsh.Session.fromData(data(stored.events),{mode:'restore'});
  assert.deepEqual(restored.snapshotEvents(0,written),stored.events);
  assert.equal((await observe(third)).completedId,third);
  await assert.rejects(send(third));
  const bridge = new Bridge({sessionController:controller},{dataDir:cwd});
  bridge.sessions=sessions;
  const page = await bridge.handleBotDshRequest({authorize(){}},{id:'1',method:'session/history',args:{sessionId,maxMessages:1}});
  assert.equal(page.value.hasMore,true);
  assert.equal(page.value.records.at(-1).event.data.reason,'completed');
  assert.ok(!JSON.stringify(page.value).includes('personal_'));
  await t.test('a new owner turn during durable flush invalidates the old observation',async()=>{
    const original = deps.flush;
    deps.flush = async s=>{await original(s);claim(5);return true};
    try {await assert.rejects(observe(third),{code:'operation/unknown'})} finally {deps.flush=original}
    assert.equal((await observe(third)).completedId,third);
    end(5,{kind:'completed'});
  });
  await t.test('owner input during admission does not make the queued Bot request look running', async()=>{
    const admit = services.attachments.admitPromptContent;
    services.attachments.admitPromptContent = async parts=>{
      services.attachments.admitPromptContent = admit;
      await sessions.prompt({requestId:'owner-extra',sessionId,content:parts,mode:'queue'});
      return parts;
    };
    await send('request-four');
    record(6,claim(6));
    const pending = await observe('request-four');
    assert.deepEqual([pending.state,pending.nativePending,pending.completedId],['waiting',true,undefined]);
    end(6,{kind:'completed'});
    record(7,claim(7));end(7,{kind:'completed'});
    assert.equal((await observe('request-four')).completedId,'request-four');
  });
});

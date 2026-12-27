import test from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOT_DSH_OBSERVE, botDshProofSigningBytes, platformCanonicalJson, parseDshObserveReply,
  parseDshObserveRequest, isBotDshAccepted } from '@dsh-mobile/protocol';
import { Bridge } from '../src/bridge.ts';
import { DispatchObservation } from '../src/dispatch-observation.ts';
import { sha256Hex } from '../src/platform-http.ts';
import { SessionService } from '../src/sessions.ts';
import { WorkspaceService } from '../src/workspaces.ts';
import { taskContext, taskRegistry, taskSession, taskWorkspace } from './fixtures/task-environment.mjs';
import { fixture, listener, send, rpc } from './bot-dsh-fixture.mjs';

const args = {sessionId:'s1',requestId:'bot_'+'3'.repeat(32)};
const observe = {capability:BOT_DSH_OBSERVE,scopeDigest:'a'.repeat(64)};
function proof(f, offer, challenge) {
  const bytes = botDshProofSigningBytes('bot-node-proof',sha256Hex(platformCanonicalJson(offer)),challenge.nonce);
  return {t:'platform/bot-hello',schemaVersion:1,botNodeProof:sign(null,bytes,f.node.privateKey).toString('base64url')};
}

test('P4 v1 proof covers the origin, capability and exact accepted response',async t=>{
  const f = await fixture(t);
  const offer = {...f.offer(),observe};
  const h = f.plane.createBotDshHandshake();
  assert.equal(h.offer(offer).code,'protocol/bad-frame');
  assert.equal(h.offer({...offer,observe:{...observe,extra:true}},true).code,'protocol/bad-frame');
  const challenge = h.offer(offer,true);
  const changed = {...offer,observe:{...observe,scopeDigest:'c'.repeat(64)}};
  assert.equal(h.hello(proof(f,changed,challenge)).code,'auth/invalid');
  assert.equal(h.observeScope,undefined);
  const old = {t:'platform/bot-accepted',schemaVersion:1};
  assert.equal(isBotDshAccepted(old,true),false);
  assert.equal(isBotDshAccepted({...old,observe:BOT_DSH_OBSERVE},false),false);
  assert.equal(isBotDshAccepted({...old,observe:BOT_DSH_OBSERVE,extra:1},true),false);
  for(const value of [{...args,extra:1},{...args,requestId:'frame-id'},{...args,sessionId:'../s'}]) assert.equal(parseDshObserveRequest(value),null);
});

test('P4 a missing baseline cannot be backfilled, reused or observed under a new grant',async t=>{
  const dir=mkdtempDisposableSync(join(tmpdir(),'p4-static-'));
  const journal=new DispatchObservation(dir.path);
  t.after(()=>{journal.close();dir.remove();});
  const scope={accountId:'a',nodeId:'n',hostId:'h',grantEpoch:1,observeScope:observe.scopeDigest,authorize(){}};
  let reads=0;
  const host={resolve:async()=>{reads++;throw new Error('snapshot unavailable');}};
  await journal.reserve(scope,args,'text',host);
  await assert.rejects(journal.read(scope,args,host),{code:'operation/unknown'});
  await assert.rejects(journal.read({...scope,grantEpoch:2},args,host),{code:'operation/unknown'});
  assert.equal(reads,1);
  await assert.rejects(journal.reserve(scope,args,'text',host),{code:'operation/unknown'});
});

test('P4 TLS exact dispatch survives restart, disconnect and later turns without a second prompt',async t=>{
  const f = await fixture(t);
  const dir = mkdtempDisposableSync(join(tmpdir(),'p4-observe-'));
  const events = [];
  const add = (type,data) => events.push({type,data,seq:events.length,time:f.now + events.length});
  const session = {...taskSession('s1'),id:'s1',get seq(){return events.length;},snapshotEvents:()=>events.slice()};
  const agent = {id:'s1',status:'idle',session,inbox:{nextTurn:[],nextStep:[]}};
  let prompts = 0, reads = 0, flush = async()=>true;
  const controller = {resolveAgent:async()=>{reads++;return {agent};},prompt:async req=>{
    prompts++;
    assert.equal(req.requestId,'bot_dsh_'+sha256Hex(JSON.stringify([f.accountId,f.lease().payload.nodeId,args.requestId])));
    const msg = {id:'msg',role:'user',source:{kind:'user',rpcId:req.requestId},content:req.content};
    agent.inbox.nextTurn.push(msg);
    add('agent/inbox/spliced',{target:'next-turn',start:0,inserted:[msg]});
    throw new Error('lost response');
  }};
  const sessions = {get:id=>id==='s1'?session:undefined,flush:s=>flush(s)};
  const services = {agents:{get:()=>agent},sessions,sessionQuery:{async observeSession(){
    return {source:'live',header:session.header,cursor:session.seq-1,data:session.readonlyView(),[Symbol.dispose]() {}};
  }}};
  const host = {sessionController:controller,get:name=>services[name]??taskContext(sessions).get(name)};
  const bridge = new Bridge(host,{dataDir:dir.path});
  bridge.workspaces = new WorkspaceService(taskRegistry([taskWorkspace('ws',['s1'])]),{}, {host});
  bridge.sessions = new SessionService(controller,{});
  t.after(()=>{bridge.sessions.dispose();bridge.observations?.close();dir.remove();});
  const {open} = await listener(t,f,{allowObserve:true,onRequest:(scope,frame)=>bridge.handleBotDshRequest(scope,frame)});
  async function connect(cap) {
    const ws = await open();
    assert.equal(ws.advertised,BOT_DSH_OBSERVE);
    const offer = {...f.offer(),...(cap?{observe:cap}:{})};
    const challenge = await send(ws,offer);
    assert.ok(isBotDshAccepted(await send(ws,proof(f,offer,challenge)),!!cap));
    return ws;
  }
  const old = await connect();
  assert.equal((await rpc(old,'coord/observe',args)).ok,false);
  const first = await connect(observe);
  const request = {...args,mode:'queue',content:[{type:'text',text:'private instruction'}]};
  assert.equal((await rpc(first,'session/send',request)).ok,false);
  assert.equal(prompts,1);
  first.close();bridge.observations.close();bridge.observations=undefined;
  const other = await connect({...observe,scopeDigest:'b'.repeat(64)});
  assert.equal((await rpc(other,'coord/observe',args)).ok,false);
  assert.equal(reads,1);
  const current = await connect(observe);
  const read = async()=>{
    const res = await rpc(current,'coord/observe',args);
    assert.ok(parseDshObserveReply(res.value),JSON.stringify(res));
    assert.ok(!JSON.stringify(res).includes('private'));
    return res.value.records[0];
  };
  const bound = await read();
  assert.equal(bound.kind,'bound');
  assert.equal((await rpc(current,'coord/observe',{...args,sessionId:'s2'})).ok,false);
  const [msg] = agent.inbox.nextTurn.splice(0,1);
  add('turn/start',{turn:1});agent.status='running';
  add('agent/inbox/spliced',{target:'next-turn',start:0,inserted:[],removedCount:1});
  assert.equal((await rpc(current,'coord/observe',args)).ok,false);
  add('user/message',msg);
  const running = await read();
  assert.equal(running.kind,'running');assert.equal(running.runId,bound.runId);
  add('turn/end',{turn:1,reason:{kind:'completed'}});agent.status='idle';
  flush=async()=>false;
  assert.equal((await rpc(current,'coord/observe',args)).ok,false);
  flush=async()=>true;
  const done = await read();
  assert.equal(done.kind,'turn_end');assert.ok(done.revision>running.revision);
  assert.equal(parseDshObserveReply({records:[{...done,kind:'goal_done'}],resetRequired:false}),null);
  add('turn/start',{turn:2});add('turn/end',{turn:2,reason:{kind:'error'}});
  assert.deepEqual(await read(),done);
  assert.equal((await rpc(current,'session/send',request)).ok,false);
  assert.equal(prompts,1);
  events[3].data={...msg,content:[{type:'text',text:'different'}]};
  assert.equal((await rpc(current,'coord/observe',args)).ok,false);
});

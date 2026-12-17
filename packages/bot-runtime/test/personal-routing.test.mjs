import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { personalTool } from '../lib/capabilities/personal.js';
import { PersonalOpen } from '../lib/personal-open.js';

const hostId = 'h_'+'a'.repeat(32);
const workspaceId='work', text='  原文继续\n';
function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const sends=[], receipts=[], calls=[], sessions=[];
  const ledger={personalOpen:new PersonalOpen(db),personal:{request:async (_,args)=>{
    sends.push(args); return {paused:false,items:[{id:args.id,state:'waiting'}]};
  }}};
  const service={personalEpoch:()=> 'epoch',personal:async (_,host,args)=>{
    calls.push(args); return args.action==='discover'?{personal:true}:{workspaceId,sessionId:'new'};
  },read:async (_,args)=> args.action==='list_workspaces'?{workspaces:[{workspaceId,title:'Project'}]}:{sessions:[...sessions],hasMore:false}};
  const tool=personalTool(service,{botId:'bot',accountId:'owner'},new AbortController().signal,
    {ledger,turnId:'t1',text},r=>receipts.push(r));
  return {service,sends,receipts,calls,sessions,run:(action,extra={})=>tool.execute({action,hostId,...extra},{})};
}

test('personal route verifies workspace, reuses a single match and preserves the original intent',async t=>{
  const {run,sessions,sends,calls,receipts}=fixture(t);
  sessions.push({workspaceId,sessionId:'one'});
  const target={choice:'only_match',sessionId:'one',workspaceId};
  await assert.rejects(run('route',target));
  await run('inspect'); await run('sessions',{workspaceId});
  sessions.push({workspaceId,sessionId:'two'});
  await assert.rejects(run('route',target));
  await run('sessions',{workspaceId});
  await run('route',{...target,choice:'explicit_session'});
  assert.equal(sends.length,1); assert.equal(sends[0].text,text);
  assert.equal(receipts[0].sessionId,'one'); assert.deepEqual(calls.map(c=>c.action),['discover']);
  await assert.rejects(run('route',{...target,choice:'explicit_session'}));
});
test('lost session creation response reserves the original turn across retries',async t=>{
  const {run,service,sends}=fixture(t);
  await run('inspect'); await run('sessions',{workspaceId});
  let count=0;
  service.personal=async()=>{count++; throw new Error('lost');};
  for(let i=0;i<2;i++) await assert.rejects(run('route',{workspaceId,choice:'new_task'}));
  assert.equal(count,1); assert.equal(sends.length,0);
});
test('new task opens an independent session, then registers exactly one queue item',async t=>{
  const {run,calls,sends}=fixture(t);
  await run('inspect'); await run('sessions',{workspaceId});
  await run('route',{workspaceId,choice:'new_task'});
  assert.equal(calls[1].action,'open'); assert.equal(calls[1].requestId,sends[0].id);
  assert.equal(sends[0].sessionId,'new');
});

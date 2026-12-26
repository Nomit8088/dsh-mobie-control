import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { TaskJournal, taskHash } from '@dsh-mobile/protocol/task-journal';
import { createHash } from 'node:crypto';
import { createDshTaskCall, DSH_TASK_INLINE_BYTES, DSH_TASK_PART_RETRY_DELAYS_MS } from '../lib/dsh-task-call.js';
import { MAX_INBOUND_FRAME_BYTES, platformCanonicalJson } from '@dsh-mobile/protocol';
import { fixture } from './dsh-task-fixture.mjs';

function setup(kind='message',status=false,fault,canDispatch) {
  const route = {method:status?'task/status':kind==='bind'?'task/bind':'task/submit'};
  const {args,metrics,options,hostId} = fixture(fault,route);
  args.payload.target = {grantEpoch:1};
  const command = args.command = {...args.scope,platformId:'fixture',hostId,...args.command,kind,revision:0,payloadDigest:taskHash(args.payload)};
  const db = new DatabaseSync(':memory:');
  const journal = new TaskJournal(db);
  journal.begin(command);
  const {requestId} = journal.status(command);
  db.close();
  route.value = {requestId,phase:kind==='bind'?'bound':'accepted',sessionId:'s'};
  const call = createDshTaskCall({...options,canDispatch});
  return {route,metrics,args,run:()=>call(command,args.payload,status)};
}
for (const kind of ['bind','message']) for (const status of [false,true]) test(`${kind} statusOnly=${status} validates original receipt`,async()=>{
  const {run,route,metrics} = setup(kind,status);
  assert.deepEqual(await run(),route.value);
  assert.deepEqual(metrics,{http:2,dial:1,sent:1,closed:1});
});

test('drain during task handshake prevents the final dispatch without losing an issued request',async()=>{
  let checks = 0;
  const {run,metrics} = setup('message',false,undefined,()=>++checks===1);
  await assert.rejects(run,{code:'turn/busy'});
  assert.deepEqual(metrics,{http:2,dial:1,sent:0,closed:1});
  await assert.rejects(run,{code:'turn/busy'});
  assert.equal(metrics.http,2);
});

test('no receipt returns null and complete progress needs a turn and sequence',async()=>{
  const {route,run} = setup('message',true);
  const complete = {...route.value,phase:'completed',turnId:'t',sourceSeq:7};
  for (const value of [null,complete,{requestId:complete.requestId,phase:'unknown'}]) {
    route.value = value; assert.deepEqual(await run(),value);
  }
});

test('foreign request, wrong phase, invalid progress or extra fields cannot become receipts',async()=>{
  for (const patch of [{requestId:'other'},{phase:'bound'},{phase:'completed'},{sourceSeq:-1},{sessionId:''},{extra:1}]) {
    const {run,route,metrics} = setup();
    Object.assign(route.value,patch);
    await assert.rejects(run,{code:'dsh/target-changed'});
    assert.equal(metrics.sent,1);
  }
});

test('invalid grant epoch rejected before directory lookup',async()=>{
  const {args,metrics,run} = setup();
  for (const grantEpoch of [undefined,0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1]) {
    args.payload.target.grantEpoch = grantEpoch;
    await assert.rejects(run,{code:'dsh/target-changed'});
  }
  assert.equal(metrics.http,0);
});

test('lost write stays unknown without retry',async()=>{
  const {metrics,run} = setup('message',false,'lost');
  await assert.rejects(run,{code:'dsh/result-unknown'});
  assert.equal(metrics.sent,1);
});

// A fake Bridge that buffers parts exactly as the route does and records every frame.
function chunking(kind='message',status=false,{size=120_000,inlineBytes=4096,fail,refuseWrite,partRetryDelaysMs=[],signal,authorize}={}) {
  const route = {capabilities:['task/bind','task/submit','task/status','task/context/put']};
  const {args,metrics,options,hostId} = fixture(undefined,route);
  args.payload = {...args.payload,contextId:'ctx_1',target:{grantEpoch:1},messages:[{text:'y'.repeat(size)}]};
  const command = {...args.scope,platformId:'fixture',hostId,...args.command,kind,revision:0,payloadDigest:taskHash(args.payload)};
  const db = new DatabaseSync(':memory:');const journal = new TaskJournal(db);journal.begin(command);
  const {requestId} = journal.status(command);db.close();
  const frames = [], chunks = new Map();
  route.handle = frame => {
    frames.push(frame);
    if (frame.method === 'task/context/put') {
      const {part,manifest} = frame.args;
      const refused = fail?.(frame,frames.length);
      if (refused) return {ok:false,error:{code:typeof refused === 'string' ? refused : 'permission/denied'}};
      chunks.set(part.partIndex,Buffer.from(part.data,'base64url'));
      const received = chunks.size;
      return {ok:true,value:fail?.bad ? fail.bad(frame) : {received,verified:received===manifest.partCount}};
    }
    if (refuseWrite) return {ok:false,error:{code:refuseWrite}};
    const {manifest} = frame.args;
    if (manifest) {
      const bytes = Buffer.concat([...chunks.keys()].sort((a,b)=>a-b).map(i=>chunks.get(i)));
      assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.digest);
      assert.equal(taskHash(JSON.parse(bytes)),command.payloadDigest);
    } else if (frame.method === 'task/status') {
      assert.deepEqual(Object.keys(frame.args).sort(),['command','scope']);
      assert.equal(frame.args.command.payloadDigest,command.payloadDigest);
    }
    return {ok:true,value:status?null:{requestId,phase:kind==='bind'?'bound':'accepted',sessionId:'s'}};
  };
  const call = createDshTaskCall({...options,...(signal?{signal}:{}),...(authorize?{authorize}:{}),inlineBytes,partRetryDelaysMs});
  return {frames,metrics,args,command,run:()=>call(command,args.payload,status)};
}

for (const kind of ['bind','message']) test(`${kind} write uploads parts before the manifest`,async()=>{
  const c = chunking(kind,false);
  const result = await c.run();
  assert.equal(result.phase,kind==='bind'?'bound':'accepted');
  const method = kind==='bind'?'task/bind':'task/submit';
  const puts = c.frames.filter(f=>f.method==='task/context/put');
  assert.equal(puts.length,Math.ceil(Buffer.byteLength(platformCanonicalJson(c.args.payload))/(48*1024)));
  assert.deepEqual(c.frames.map(f=>f.method),[...puts.map(()=> 'task/context/put'),method]);
  assert.deepEqual(puts.map(f=>f.args.part.partIndex),puts.map((_,i)=>i));
  const last = c.frames.at(-1).args;
  assert.deepEqual(Object.keys(last).sort(),['command','manifest','scope']);
  assert.equal(last.manifest.digest,c.command.payloadDigest);
  // One lease and one channel per RPC.
  assert.deepEqual(c.metrics,{http:2*c.frames.length,dial:c.frames.length,sent:c.frames.length,closed:c.frames.length});
});

for (const kind of ['bind','message']) test(`r8 U3: ${kind} large statusOnly uses digest-only task/status with zero part uploads`,async()=>{
  const c = chunking(kind,true,{size:900*1024,inlineBytes:DSH_TASK_INLINE_BYTES});
  const result = await c.run();
  assert.equal(result,null);
  assert.deepEqual(c.frames.map(f=>f.method),['task/status']);
  assert.deepEqual(Object.keys(c.frames[0].args).sort(),['command','scope']);
  assert.equal(c.frames[0].args.command.payloadDigest,c.command.payloadDigest);
  assert.deepEqual(c.metrics,{http:2,dial:1,sent:1,closed:1});
});

test('payloads at the threshold stay inline and one byte more is chunked',async()=>{
  for (const extra of [0,1]) {
    const probe = chunking('message',false,{size:1000});
    const bytes = Buffer.byteLength(platformCanonicalJson(probe.args.payload));
    const c = chunking('message',false,{size:1000,inlineBytes:bytes - extra});
    await c.run();
    assert.deepEqual(c.frames.map(f=>f.method),extra ? ['task/context/put','task/submit'] : ['task/submit']);
    if (!extra) assert.deepEqual(Object.keys(c.frames[0].args).sort(),['command','payload','scope']);
  }
  assert.equal(DSH_TASK_INLINE_BYTES,192*1024);assert.equal(MAX_INBOUND_FRAME_BYTES,256*1024);
  const {options} = fixture(undefined,{});
  for (const inlineBytes of [0,-1,1.5,DSH_TASK_INLINE_BYTES+1]) assert.throws(()=>createDshTaskCall({...options,inlineBytes}),{code:'dsh/target-changed'});
});

test('a failed or inconsistent part never sends the commit',async()=>{
  const failing = chunking('message',false,{fail:(frame,n)=>n===2});
  await assert.rejects(failing.run());
  assert.ok(failing.frames.every(f=>f.method==='task/context/put'));
  for (const bad of [()=>({received:0,verified:false}),()=>({received:99,verified:true}),()=>({received:1,verified:true}),
    ()=>({received:1,verified:false,extra:1}),()=>null]) {
    const c = chunking('message',false,{fail:Object.assign(()=>false,{bad})});
    await assert.rejects(c.run(),{code:'dsh/target-changed'});
    assert.ok(c.frames.every(f=>f.method==='task/context/put'));
  }
});

test('an unsplittable large payload is rejected before any network call',async()=>{
  const c = chunking('message',false);
  delete c.args.payload.contextId;
  c.command.payloadDigest = taskHash(c.args.payload);
  await assert.rejects(c.run(),{code:'dsh/target-changed'});
  assert.equal(c.metrics.http,0);
});

test('every frame produced by the default threshold fits the direct socket limit',async()=>{
  for (const size of [DSH_TASK_INLINE_BYTES-4096, 300*1024, 900*1024]) {
    const c = chunking('message',false,{size,inlineBytes:DSH_TASK_INLINE_BYTES});
    await c.run();
    for (const frame of c.frames) assert.ok(Buffer.byteLength(platformCanonicalJson({t:'req',id:'x'.repeat(32),method:frame.method,args:frame.args})) < MAX_INBOUND_FRAME_BYTES);
    assert.equal(c.frames.at(-1).args.payload === undefined, size > DSH_TASK_INLINE_BYTES - 4096);
  }
});

test('V-6: a capacity refusal is reported apart from a revoked grant and never sends the commit',async()=>{
  for (const [refusal,code] of [['transport/rate-limited','transport/rate-limited'],['permission/denied','permission/denied']]) {
    const c = chunking('message',false,{fail:()=>refusal});
    await assert.rejects(c.run(),{code});
    assert.deepEqual(c.frames.map(f=>f.method),['task/context/put']);
  }
});

test('R11: a part refused for capacity is re-sent after a wait, and the upload then completes',async()=>{
  assert.deepEqual(DSH_TASK_PART_RETRY_DELAYS_MS,[1000,3000,6000]);
  const c = chunking('message',false,{fail:(frame,n)=>n<=2&&'transport/rate-limited',partRetryDelaysMs:[0,0,0]});
  const result = await c.run();
  assert.equal(result.phase,'accepted');
  const puts = c.frames.filter(f=>f.method==='task/context/put');
  assert.deepEqual(puts.slice(0,3).map(f=>f.args.part.partIndex),[0,0,0],'the refused part is re-sent, not skipped');
  assert.equal(c.frames.at(-1).method,'task/submit');
});

test('R11: part retries are bounded, only cover capacity refusals, and never resend the write',async()=>{
  const always = chunking('message',false,{fail:()=>'transport/rate-limited',partRetryDelaysMs:[0,0,0]});
  await assert.rejects(always.run(),{code:'transport/rate-limited'});
  assert.deepEqual(always.frames.map(f=>f.method),Array(4).fill('task/context/put'),'one try plus three retries');
  const denied = chunking('message',false,{fail:()=>'permission/denied',partRetryDelaysMs:[0,0,0]});
  await assert.rejects(denied.run(),{code:'permission/denied'});
  assert.equal(denied.frames.length,1,'an authority refusal is never retried');
  const write = chunking('message',false,{size:100,refuseWrite:'transport/rate-limited',partRetryDelaysMs:[0,0,0]});
  await assert.rejects(write.run(),{code:'dsh/result-unknown'});
  assert.deepEqual(write.frames.map(f=>f.method),['task/submit'],'the write itself is never retried');
  const {options} = fixture(undefined,{});
  for (const partRetryDelaysMs of [[-1],[1.5],[30_001],[0,0,0,0,0,0],'x']) {
    assert.throws(()=>createDshTaskCall({...options,partRetryDelaysMs}),{code:'dsh/target-changed'});
  }
});

test('R11: an abort during the retry wait stops the upload without a commit',async()=>{
  const ac = new AbortController();
  const reason = new Error('caller stopped');
  // Abort right after the first refusal, deterministically, while the 10 s wait is pending.
  const c = chunking('message',false,{fail:()=>'transport/rate-limited',partRetryDelaysMs:[10_000],signal:ac.signal});
  const started = Date.now();
  const run = c.run();
  // Abort once the refused request has fully finished (its socket is closed), i.e. during the retry wait.
  const poll = setInterval(()=>{ if (c.metrics.closed>=1) { clearInterval(poll); ac.abort(reason); } },1);
  await assert.rejects(run,e=>e===reason,'the caller\'s own abort reason surfaces');
  assert.ok(Date.now()-started < 5_000,'aborted before the retry wait finished');
  assert.deepEqual(c.frames.map(f=>f.method),['task/context/put']);
});
test('V-6: a capacity refusal of the write itself stays a conservative unknown result',async()=>{
  const c = chunking('message',false,{size:100,refuseWrite:'transport/rate-limited'});
  await assert.rejects(c.run(),{code:'dsh/result-unknown'});
  assert.deepEqual(c.frames.map(f=>f.method),['task/submit']);
});

test('R11: a revocation during the retry wait stops the upload before the part is re-sent',async()=>{
  let revoked = false;
  const authorize = () => { if (revoked) throw Object.assign(new Error('revoked'),{code:'permission/denied'}); };
  const c = chunking('message',false,{authorize,partRetryDelaysMs:[30],fail:(frame,n)=>{
    if (n===1) { setTimeout(()=>{ revoked = true; },5); return 'transport/rate-limited'; }
  }});
  await assert.rejects(c.run(),{code:'permission/denied'});
  assert.deepEqual(c.frames.map(f=>f.method),['task/context/put'],'no part is re-sent after the grant is gone');
});

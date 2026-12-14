import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectHistory, followHistory, sha256 } from './task-history.mjs';

function fixture() {
  const header={id:'fixture',cwd:'/synthetic',isSeeded:false,version:4,createdAt:1};
  const events=[], inputs=[];
  const add=(type,data,extra={})=>events.push({seq:events.length,time:42,type,data,...extra});
  for(const turn of [1,2]) {
    const text=`  原文 ${turn}\r\n `, requestId=`r${turn}`, messageId=`m${turn}`;
    inputs.push({commandId:`c${turn}`,requestId,messageId,turn,insertSeq:events.length,textDigest:sha256(text)});
    const msg={id:messageId,role:'user',source:{kind:'user',rpcId:requestId},content:[{type:'text',text}]};
    add('agent/inbox/spliced',{target:'next-turn',start:0,inserted:[msg]});
    add('turn/start',{turn});
    add('agent/inbox/spliced',{target:'next-turn',start:0,removedCount:1,inserted:[]});
    for(let step=1;step<=turn;step++) {
      add('step/start',{turn,step});
      if(step===1)add('user/message',structuredClone(msg),{surfaceOp:'append'});
      add('step/end',{turn,step});
    }
    add('turn/end',{turn,reason:{kind:'completed'}});
  }
  const snapshot={header,inheritedEventCount:0,events};
  const evidence={sessionId:header.id,createdAt:1,workspace:header.cwd,exclusive:true,syntheticFixture:true,inputs,physicalDigest:sha256(JSON.stringify(snapshot))};
  return {snapshot,evidence};
}

test('exact original turn and sequence, including second multi-step turn, no mutation or text disclosure',()=>{
  const {snapshot,evidence}=fixture(),saved=structuredClone({snapshot,evidence});
  for(const turn of [1,2])assert.deepEqual(inspectHistory(snapshot,evidence,`c${turn}`),{
    phase:'completed',sessionId:'fixture',requestId:`r${turn}`,turnId:String(turn),sourceSeq:turn===1?6:15});
  assert.deepEqual(inspectHistory(snapshot,evidence,'missing'),{phase:'unknown'});
  assert.deepEqual({snapshot,evidence},saved);
});
const faults={
  session:s=>s.header.id='other',workspace:s=>s.header.cwd='/other',creation:s=>s.header.createdAt++,
  depth:s=>s.header.delegationDepth=1,
  child:s=>Object.assign(s.header,{origin:'subagent',parentSession:'parent',delegationDepth:1}),
  malformed:(s,a)=>{
    a.inputs[0].textDigest=sha256('x\uFFFD');
    s.events[0].data.inserted[0].content[0].text=s.events[4].data.content[0].text='x\uD800';
  },
  seeded:s=>s.header.isSeeded=true,inherited:s=>s.inheritedEventCount=1,version:s=>s.header.version=3,
  untrusted:(_,a)=>a.exclusive=false,missing:(_,a)=>a.inputs.pop(),request:(_,a)=>a.inputs[0].requestId='wrong',
  reused:(_,a)=>a.inputs[1].commandId='c1',identity:(_,a)=>a.inputs[0].messageId='different',
  digest:(_,a)=>a.inputs[0].textDigest=sha256('changed'),offset:(_,a)=>a.inputs[0].insertSeq=2,
  edit:s=>s.events[4].data.content[0].text='edited',principal:s=>s.events[4].data.source.principal={kind:'owner'},
  splice:s=>s.events[0].data.inserted.push(s.events[4].data),steer:s=>s.events[2].data.target='next-step',
  cancel:s=>s.events[2].data.outcome='canceled',missingClaim:s=>s.events.splice(2,1),gap:s=>s.events[3].seq++,
  mixed:s=>s.events[12].type='user/message',step:s=>s.events[13].data.step=1,turn:s=>s.events[6].data.turn=2,
  synthetic:s=>s.events[6].data.reason.kind='interrupted',abort:s=>s.events[6].data.reason.kind='aborted',
  partial:s=>s.events.pop(),trailing:s=>s.events.push({type:'session/end-seed'}),
  compaction:s=>s.events[0].type='session/compacted',tool:s=>s.events[5].type='tool/result',extra:s=>s.events[6].synthetic=true,
};
for(const [name,mutate] of Object.entries(faults))test(`unknown on ${name} even if snapshot digest matches`,()=>{
  const {snapshot,evidence}=fixture();mutate(snapshot,evidence);evidence.physicalDigest=sha256(JSON.stringify(snapshot));
  for(const id of ['c1','c2'])assert.deepEqual(inspectHistory(snapshot,evidence,id),{phase:'unknown'});
});
test('query suffix cannot replace independent physical read',()=>{
  const {snapshot,evidence}=fixture();snapshot.events[6].time++;
  assert.deepEqual(inspectHistory(snapshot,evidence,'c1'),{phase:'unknown'});
  assert.deepEqual(inspectHistory(snapshot,null,'c1'),{phase:'unknown'});
});

test('legacy empty steps require independent explicit fixture evidence',()=>{
  const {snapshot,evidence}=fixture();
  for(const flag of [undefined,false,'true',1]) {
    assert.deepEqual(inspectHistory(snapshot,{...evidence,syntheticFixture:flag},'c1'),{phase:'unknown'});
  }
});

function toolTurn() {
  const {snapshot,evidence}=fixture();
  delete evidence.syntheticFixture;
  evidence.inputs.length=1;
  const rows=snapshot.events;
  rows.length=5;
  const add=(type,data,extra={})=>rows.push({type,seq:rows.length,time:42,data,...extra});
  const source={kind:'model',provider:'fixture',model:'offline'};
  const finish={type:'chunk',time:42,chunk:{type:'finish',reason:{kind:'stop'}}};
  const call={id:'call1',name:'offline'};
  const stamp={time0:42,index:0,dt:[]};
  const append={surfaceOp:'append'};
  add('assistant/message',{turn:1,step:1,message:{id:'a1',role:'assistant',source,
    content:[{type:'tool-call',...call,arguments:'{}'}]},
    stream:[{type:'tool-call-chunks',...stamp,...call,args:['{}']},finish]},append);
  add('tool/call',{turn:1,step:1,callId:'call1',name:'offline',arguments:'{}'});
  add('tool/result',{turn:1,step:1,message:{id:'result',role:'tool',toolCallId:'call1',isError:false,
    source:{kind:'tool',callId:'call1'},content:[{type:'text',text:'ok'}]}},append);
  add('step/end',{turn:1,step:1});
  add('step/start',{turn:1,step:2});
  add('assistant/message',{turn:1,step:2,message:{id:'a2',role:'assistant',source,content:[{type:'text',text:'done'}]},
    stream:[{type:'text-chunks',...stamp,dt:[1],texts:['do','ne']},finish]},append);
  add('step/end',{turn:1,step:2});
  add('turn/end',{turn:1,reason:{kind:'completed'}});
  evidence.physicalDigest=sha256(JSON.stringify(snapshot));
  return {snapshot,evidence};
}
test('completed physical tool turn returns only the original end coordinates',()=>{
  const {snapshot,evidence}=toolTurn();
  assert.deepEqual(inspectHistory(snapshot,evidence,'c1'),{phase:'completed',sessionId:'fixture',requestId:'r1',turnId:'1',sourceSeq:12});
  for(let n=0;n<snapshot.events.length;n++){
    const prefix={...snapshot,events:snapshot.events.slice(0,n)};
    const truncated={...evidence,physicalDigest:sha256(JSON.stringify(prefix))};
    assert.deepEqual(inspectHistory(prefix,truncated,'c1'),{phase:'unknown'});
    assert.deepEqual(inspectHistory(snapshot,truncated,'c1'),{phase:'unknown'});
  }
});
for(const [name,change] of Object.entries({
  source:r=>r[5].data.message.source.kind='user', role:r=>r[5].data.message.role='user',
  interrupted:r=>r[10].data.interrupted=true, finish:r=>r[10].data.stream[1].chunk.reason.kind='max-tokens',
  stream:r=>r[10].data.stream[0].texts.reverse(), mismatch:r=>r[5].data.message.content[0].arguments='[]',
  callId:r=>r[6].data.callId='wrong', name:r=>r[6].data.name='wrong', args:r=>r[6].data.arguments='[]',
  step:r=>r[6].data.step=2, turn:r=>r[7].data.turn=2, result:r=>r[7].data.message.toolCallId='other',
  origin:r=>r[7].data.message.source.callId='other', duplicate:r=>r[7].data.message.id='a1',
  failure:r=>r[7].data.message.isError=true, missing:r=>r.splice(6,1), repeated:r=>r.splice(7,0,structuredClone(r[7])),
  extra:r=>r.splice(8,0,structuredClone(r[4])), missingAssistant:r=>r.splice(10,1),
  missingStep:r=>r.splice(9,3), synthetic:r=>r[12].data.reason.kind='interrupted',
  TOOL_NOT_STARTED:r=>r[7].data.error={code:'TOOL_NOT_STARTED'},
  TOOL_OUTCOME_UNKNOWN:r=>r[7].data.error={code:'TOOL_OUTCOME_UNKNOWN'},
  query:(_,snapshot)=>snapshot.cursor=12
}))test(`reject tool history ${name} despite matching digest and continuous seq`,()=>{
  const {snapshot,evidence}=toolTurn();change(snapshot.events,snapshot);
  snapshot.events.forEach((row,i)=>row.seq=i);
  evidence.physicalDigest=sha256(JSON.stringify(snapshot));
  assert.deepEqual(inspectHistory(snapshot,evidence,'c1'),{phase:'unknown'});
});

function connection() {
  const {snapshot,evidence}=toolTurn();
  const frames=snapshot.events.map(event=>({type:'event',event}));
  const opening={type:'snapshot',header:structuredClone(snapshot.header),cursor:10,projections:{asOfSeq:10},
    records:frames.slice(8,11),hasMore:true};
  const pages=[{cursor:10,records:frames.slice(4,8),hasMore:true},{cursor:10,records:frames.slice(0,4),hasMore:false}];
  const live=[frames[10],frames[11],frames[11],frames[12]];
  snapshot.events=structuredClone(snapshot.events.slice(0,6));
  evidence.physicalDigest=sha256(JSON.stringify(snapshot));
  const state={opening,pages,live,snapshot,evidence,closed:false,requests:[],abort:new AbortController()};
  const controller={
    async *follow(req,signal){
      assert.equal(signal,state.abort.signal);assert.equal(req.activate,false);assert.ok(!('throughSeq' in req));
      assert.deepEqual(req.address,{kind:'session',sessionId:'fixture'});
      try { yield opening;yield* live; } finally { state.closed=true; }
    },
    async events(req,signal){
      assert.equal(signal,state.abort.signal);assert.equal(req.throughSeq,10);assert.ok(!('activate' in req));
      assert.deepEqual(req.address,{kind:'session',sessionId:'fixture'});
      state.requests.push(req.beforeSeq);
      return pages.shift();
    }
  };
  state.read=()=>followHistory(controller,snapshot,evidence,state.abort.signal);
  return state;
}
test('reconnect rechecks full prefix and emits only new contiguous hints, no receipts',async()=>{
  const f=connection();
  assert.deepEqual(await Array.fromAsync(f.read()),[6,7,8,9,10,11,12].map(seq=>({sessionId:'fixture',seq})));
  assert.deepEqual(f.requests,[8,4]);assert.equal(f.closed,true);
  const g=connection();g.snapshot.events.push(...g.pages[0].records.slice(2).map(x=>x.event));
  g.evidence.physicalDigest=sha256(JSON.stringify(g.snapshot));
  assert.deepEqual((await Array.fromAsync(g.read())).map(x=>x.seq),[8,9,10,11,12]);
});
for(const [name,change] of Object.entries({
  stale:f=>f.opening.cursor=5, session:f=>f.opening.header.id='other', reincarnation:f=>f.opening.header.createdAt++,
  projection:f=>f.opening.projections.asOfSeq++, type:f=>f.opening.type='ready',
  gap:f=>f.opening.records.pop(), missing:f=>f.pages[0].records.splice(1,1), empty:f=>f.pages[0].records=[],
  changedCut:f=>f.pages[0].cursor++, short:f=>f.pages[0].hasMore=false, long:f=>f.pages[1].hasMore=true,
  rewind:f=>f.pages[0].records.reverse(), overlap:f=>f.pages[0].records.push(f.opening.records[0]),
  prefix:f=>f.pages[1].records[0].event.time++, malformed:f=>f.pages[1].records[0].type='notice'
}))test(`reconnect fails before emitting on ${name}`,async()=>{
  const f=connection();change(f);await assert.rejects(f.read().next(),/invalid|mismatch|inconsistent/);
  assert.equal(f.closed,true);
});
for(const fault of ['gap','conflict','type'])test(`reject live ${fault} and release subscription`,async()=>{
  const f=connection();
  if(fault==='gap') f.live.splice(1,2);
  if(fault==='conflict'){f.live[2]=structuredClone(f.live[1]);f.live[2].event.time++}
  if(fault==='type') f.live[2]={type:'snapshot'};
  await assert.rejects(Array.fromAsync(f.read()),/stream mismatch|invalid event/);assert.equal(f.closed,true);
});
test('reject untrusted prefix before subscribing, respect cancellation and consumer close',async()=>{
  for(const flag of [{exclusive:false},{syntheticFixture:true}]) {
    const f=connection();Object.assign(f.evidence,flag);await assert.rejects(f.read().next(),/unverified/);assert.equal(f.closed,false);
  }
  const g=connection(),it=g.read();await it.next();g.abort.abort();await assert.rejects(it.next(),{name:'AbortError'});assert.equal(g.closed,true);
  const h=connection();for await(const hint of h.read()){assert.equal(hint.seq,6);break}assert.equal(h.closed,true);
});

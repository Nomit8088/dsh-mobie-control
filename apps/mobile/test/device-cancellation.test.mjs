import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceExecutor } from '../src/device/executor.ts';
import { createAppClient } from '../src/protocol/app-client.ts';
const deferred = () => { let resolve, reject; const promise = new Promise((a,b)=>{resolve=a;reject=b}); return {promise,resolve,reject}; };
const tick = () => new Promise(resolve=>setImmediate(resolve));
function setup(overrides={}, gateOverrides={}) {
 const results=[], writes=[];
 const kernel={fsRoots:()=>['/root'],fsList:async()=>[],fsRead:async()=>({data:'',bytes:0,eof:true}),fsWrite:async(...args)=>{writes.push(args);return {bytes:1}},mediaRecent:async()=>[],calendarUpcoming:async()=>[],toolStates:async()=>[{id:'fs.read',v:1,state:'granted',granted:['/root']}],...overrides};
 const gate={resolveWrite:async()=>({kind:'allow',grant:{grantId:'g'},viaTicket:{ticketId:'t'}}),confirmWrite:async()=>true,approveWrite:async()=>({ticketId:'t'}),consumeTicket:async()=>({ok:true}),...gateOverrides};
 const executor=new DeviceExecutor(kernel,{sendDeviceResult:value=>results.push(value)},undefined,gate);
 return {executor,results,writes,kernel,gate};
}
const writeArgs={path:'/root/a.txt',data:'YQ=='};
test('cancel while awaiting confirmation settles without late native write',async()=>{
 const prompt=deferred(),entered=deferred(); let signal;
 const h=setup({}, {confirmWrite:(_p,_b,options)=>{signal=options.signal;entered.resolve();return prompt.promise;}});
 const pending=h.executor.handle({callId:'c',tool:'fs.write',args:writeArgs},()=>{});
 await entered.promise; h.executor.cancel('c'); await pending;
 assert.equal(signal.aborted,true); assert.equal(h.results[0].error.code,'device/cancelled');
 prompt.resolve(true); await tick(); assert.equal(h.writes.length,0); assert.equal(h.results.length,1);
});
test('deadline expires an unresolved confirmation and late permission cannot execute',async()=>{
 const prompt=deferred(); const h=setup({}, {confirmWrite:()=>prompt.promise});
 await h.executor.handle({callId:'d',tool:'fs.write',args:writeArgs,deadlineMs:10},()=>{});
 assert.equal(h.results[0].error.code,'device/timeout'); prompt.resolve(true); await tick(); assert.equal(h.writes.length,0);
});
test('pre-aborted local request never enters the native kernel and never sends remotely',async()=>{
 let reads=0;const h=setup({fsRead:async()=>{reads++;return {}}});const abort=new AbortController();abort.abort();
 await assert.rejects(h.executor.executeLocal('fs.read',{path:'/root/a'},{signal:abort.signal}),{code:'device/cancelled'});
 assert.equal(reads,0); assert.equal(h.results.length,0);
});
test('local calls return value through shared policy without remote publication',async()=>{
 const h=setup();assert.deepEqual(await h.executor.executeLocal('fs.list',{root:'/root'}),{ok:true,entries:[]});assert.equal(h.results.length,0);
});
test('write policy is checked again after confirmation',async()=>{
 let checks=0;const h=setup({}, {resolveWrite:async()=>++checks===1?{kind:'allow',grant:{grantId:'g'},viaTicket:{ticketId:'t'}}:{kind:'deny',reason:'revoked'}});
 await assert.rejects(h.executor.executeLocal('fs.write',writeArgs),{code:'device/scope-not-granted'});assert.equal(h.writes.length,0);
});
test('cancel during native write reports unknown effect and never falsely reports cancelled',async()=>{
 const native=deferred(),entered=deferred(); const h=setup({fsWrite:()=>{entered.resolve();return native.promise;}});
 const pending=h.executor.handle({callId:'w',tool:'fs.write',args:writeArgs},()=>{});await entered.promise;h.executor.cancel('w');await pending;
 assert.equal(h.results[0].ok,false);assert.equal(h.results[0].error.code,'device/result-unknown');
 native.resolve({bytes:1});await tick();assert.equal(h.results.length,1);
});
test('unresponsive native write obeys deadline with unknown effect rather than hanging',async(t)=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
 const entered=deferred();
 const h=setup({fsWrite:()=>{entered.resolve();return new Promise(()=>{});}});
 const pending=assert.rejects(h.executor.executeLocal('fs.write',writeArgs,{deadlineMs:10}),{code:'device/result-unknown'});
 await entered.promise;
 t.mock.timers.tick(11);
 await pending;
});
test('cancelAll cancels all remote waits without cancelling independent local task',async()=>{
 const pendingRead=deferred(),localRead=deferred();let calls=0;const h=setup({fsRead:()=>++calls===1?pendingRead.promise:localRead.promise});
 const remote=h.executor.handle({callId:'r',tool:'fs.read',args:{path:'/root/a'}},()=>{});await tick();const local=h.executor.executeLocal('fs.read',{path:'/root/b'});await tick();h.executor.cancelAll();await remote;
 localRead.resolve({data:'',bytes:0,eof:true});await local;assert.equal(h.results[0].error.code,'device/cancelled');pendingRead.resolve({});
});
test('per-call result sink overrides default remote publication',async()=>{
 const h=setup();const original=[];await h.executor.handle({callId:'x',tool:'fs.list',args:{root:'/root'}},()=>{},{sendDeviceResult:value=>original.push(value)});
 assert.equal(h.results.length,0);assert.equal(original.length,1);
});
test('fs.roots intersects native, tool scopes and read policy; writable reflects write policy',async()=>{
 const kernel={fsRoots:()=>['/read','/hidden','/write','/denied'],toolStates:async()=>[{id:'fs.list',v:1,state:'granted',granted:['/read','/write','/denied']},{id:'fs.write',v:1,state:'granted',granted:['/write']}]};
 const gate={resolveWrite:async()=>({kind:'needs-confirm',grant:{grantId:'g'},prompt:{path:''}})};
 const h=setup(kernel,gate);const executor=new DeviceExecutor(h.kernel,{sendDeviceResult:()=>assert.fail()},undefined,h.gate,{resolveRead:async path=>path==='/denied'?{kind:'deny',reason:'no'}:{kind:'allow'}});
 assert.deepEqual(await executor.executeLocal('fs.roots',{}),{ok:true,roots:[{path:'/read',writable:false},{path:'/write',writable:true}]});
});
function fakeClient() {
 const client=createAppClient({transport:{},crypto:{},store:{},events:{onPhase:()=>{}},appVersion:'test',platform:'test'});
 let cancels=0;client.deviceExecutor={cancelAll:()=>{cancels++},cancel:()=>{},toolStates:async()=>[]};return {client,cancels:()=>cancels};
}
test('app client teardown, remote close and revocation cancel device calls',()=>{
 const h=fakeClient();const connection={close:()=>{}};h.client.connection=connection;
 h.client.teardownConnection('switch');assert.equal(h.cancels(),1);
 h.client.connection=connection;h.client.handleConnectionClosed(connection,h.client.connectionToken,{code:1000,reason:'closed'});assert.equal(h.cancels(),2);
 h.client.handleRevoked({reason:'revoked'});assert.equal(h.cancels(),3);
});
test('app client result remains attached to original connection and stale calls refuse',async()=>{
 const h=fakeClient();let sink;let handles=0;const first=[],second=[];
 const a={sendDeviceResult:x=>first.push(x)},b={sendDeviceResult:x=>second.push(x)};
 h.client.connection=a;h.client.deviceExecutor.handle=async(_args,_respond,resultSink)=>{sink=resultSink;handles++};
 h.client.handleDeviceCall(a,{callId:'c',tool:'media.search',args:{}},()=>{});
 sink.sendDeviceResult({callId:'c',ok:true});assert.equal(first.length,1);
 h.client.connection=b;sink.sendDeviceResult({callId:'c',ok:true});assert.equal(second.length,0);assert.equal(first.length,1);
 let reply;h.client.handleDeviceCall(a,{callId:'old',tool:'media.search',args:{}},x=>reply=x);assert.equal(reply.code,'device/offline');assert.equal(handles,1);
});

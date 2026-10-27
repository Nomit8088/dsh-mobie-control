import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceToolChannel } from '../src/device-tools.ts';
function harness(options={}) {
 const frames=[],definitions=[];
 const store={current:{bindings:{b:{authEpoch:1}},deviceGrants:{g:{bindingId:'b',toolId:'fs.read',scope:'fs.read:/root',authEpoch:1},w:{bindingId:'b',toolId:'fs.write',scope:'fs.write:/root',authEpoch:1}}}};
 const channel=new DeviceToolChannel({tools:{register:definition=>{definitions.push(definition);return ()=>{}}},store,authorize:()=>({ok:true}),...options});
 const connection={id:'c',bindingId:'b',authEpoch:1,deviceId:'d',send:frame=>{frames.push(frame);return true;}};
 return {channel,connection,frames,definition:definitions.find(x=>x.name==='device_fs_read'),writeDefinition:definitions.find(x=>x.name==='device_fs_write')};
}
test('pre-aborted execution sends no device request or pending bookkeeping',async()=>{
 const h=harness();try {await h.channel.setCapabilities(h.connection,[{id:'fs.read',v:1,state:'granted'}]);const abort=new AbortController();abort.abort();await assert.rejects(h.definition.execute({deviceId:'d',path:'/root/a'},{signal:abort.signal}),{code:'device/cancelled'});assert.equal(h.frames.length,0);assert.equal(h.channel.pendingCount,0);}finally{h.channel.dispose();}
});
test('expired connection lease denies device execution even if binding authorization allows',async()=>{
 const h=harness({now:()=>100});h.connection.authLeaseExpiresAt=99;
 try {await h.channel.setCapabilities(h.connection,[{id:'fs.read',v:1,state:'granted'}]);await assert.rejects(h.definition.execute({deviceId:'d',path:'/root/a'},{signal:new AbortController().signal}),{code:'auth/lease-expired'});assert.equal(h.frames.length,0);}finally{h.channel.dispose();}
});
test('live lease bounds deadline sent to the phone',async()=>{
 const h=harness({now:()=>100});h.connection.authLeaseExpiresAt=250;
 try {await h.channel.setCapabilities(h.connection,[{id:'fs.read',v:1,state:'granted'}]);const pending=h.definition.execute({deviceId:'d',path:'/root/a'},{signal:new AbortController().signal});assert.equal(h.frames[0].args.deadlineMs,150);h.channel.onResult({t:'device/tool/result',callId:h.frames[0].args.callId,ok:true,value:{ok:true}},'c');await pending;}finally{h.channel.dispose();}
});
test('settled device request removes abort listener and cannot emit a late cancel',async()=>{
 const h=harness();try {await h.channel.setCapabilities(h.connection,[{id:'fs.read',v:1,state:'granted'}]);const abort=new AbortController();const pending=h.definition.execute({deviceId:'d',path:'/root/a'},{signal:abort.signal});h.channel.onResult({t:'device/tool/result',callId:h.frames[0].args.callId,ok:true,value:{}},'c');await pending;abort.abort();assert.equal(h.frames.length,1);assert.equal(h.channel.acceptedCount,0);}finally{h.channel.dispose();}
});
test('authorization failure preserves lease and revocation reason before dispatch',async()=>{
 const h=harness({authorize:()=>({ok:false,code:'auth/lease-expired'})});try{await h.channel.setCapabilities(h.connection,[{id:'fs.read',v:1,state:'granted'}]);await assert.rejects(h.definition.execute({deviceId:'d',path:'/root/a'},{signal:new AbortController().signal}),{code:'auth/lease-expired'});assert.equal(h.frames.length,0);}finally{h.channel.dispose();}
});
test('dispatched write cancellation reports unknown effect rather than suggesting safe retry',async()=>{
 const h=harness({writeEnabled:true});try{await h.channel.setCapabilities(h.connection,[{id:'fs.write',v:1,state:'granted'}]);const abort=new AbortController();const pending=h.writeDefinition.execute({deviceId:'d',path:'/root/a',data:'YQ=='},{signal:abort.signal});abort.abort();await assert.rejects(pending,{code:'device/owner-unavailable'});assert.equal(h.channel.pendingCount,0);}finally{h.channel.dispose();}
});
test('dispatched write loses its connection with unknown effect',async()=>{
 const h=harness({writeEnabled:true});try{await h.channel.setCapabilities(h.connection,[{id:'fs.write',v:1,state:'granted'}]);const pending=h.writeDefinition.execute({deviceId:'d',path:'/root/a',data:'YQ=='},{signal:new AbortController().signal});h.channel.clearConnection('c');await assert.rejects(pending,{code:'device/owner-unavailable'});}finally{h.channel.dispose();}
});
test('dispose preserves unknown effect for an already dispatched write',async()=>{
 const h=harness({writeEnabled:true});await h.channel.setCapabilities(h.connection,[{id:'fs.write',v:1,state:'granted'}]);
 const pending=h.writeDefinition.execute({deviceId:'d',path:'/root/a',data:'YQ=='},{signal:new AbortController().signal});
 h.channel.dispose();await assert.rejects(pending,{code:'device/owner-unavailable'});assert.equal(h.channel.pendingCount,0);assert.equal(h.channel.acceptedCount,0);
});
test('old-connection result cannot settle a call on another connection',async()=>{
 const h=harness();try{await h.channel.setCapabilities(h.connection,[{id:'fs.read',v:1,state:'granted'}]);const abort=new AbortController();const pending=h.definition.execute({deviceId:'d',path:'/root/a'},{signal:abort.signal});pending.catch(()=>{});h.channel.onResult({t:'device/tool/result',callId:h.frames[0].args.callId,ok:true,value:{}},'other');assert.equal(h.channel.pendingCount,1);abort.abort();await assert.rejects(pending,{code:'device/cancelled'});assert.equal(h.channel.pendingCount,0);}finally{h.channel.dispose();}
});

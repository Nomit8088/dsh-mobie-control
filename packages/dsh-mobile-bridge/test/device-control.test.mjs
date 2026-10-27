import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CAP_DEVICE_CONTROL_V2 } from '@dsh-mobile/protocol';
import { DeviceControlChannel } from '../src/device-control.ts';
import { DeviceTaskOwners } from '../src/device-task-owners.ts';
import { receiveDeviceImage, assertDeviceImageRoute } from '../src/device-images.ts';

const human = id => ({ id, role:'user', source:{kind:'user'}, content:[{type:'text',text:'goal'}] });
const tools = () => ({ definitions:new Map(), register(definition) { this.definitions.set(definition.name, definition); return () => this.definitions.delete(definition.name); } });
function agent(id='s') { const scoped=tools(), messages=[]; return { id, session:{id,requestHeader:()=>({config:{provider:'p',model:'visual'}})}, options:{provider:'wrong',model:'wrong'}, ctx:{get:name=>name==='tools'?scoped:undefined}, steer:message=>messages.push(message), inject:message=>messages.push(message), scoped,messages }; }
function harness(services={}) {
 const global=tools(), listeners=new Map(), frames=[], calls=[]; let now=1000;
 const channel=new DeviceControlChannel({tools:global,hostBootId:'boot',now:()=>now,authorize:()=>({ok:true}),getService:name=>services[name],on:(event,handler)=>{listeners.set(event,handler);return()=>listeners.delete(event);}});
 const phone={id:'c1',generation:1,capabilities:[CAP_DEVICE_CONTROL_V2],deviceId:'phone',bindingId:'binding',authEpoch:1,send:frame=>{frames.push(frame);calls.push(frame.method);return true;}};
 channel.connect(phone);
 const a=agent();
 const emit=(event,payload,next)=>listeners.get(event)?.(payload,next);
 const admit=async(message=human('input1'),target=a)=>{emit('agent/inbox/inserted',{agent:target,message});return emit('agent/pre-step',{agent:target,messages:[message],signal:new AbortController().signal},async()=>({kind:'enter',messages:[message]}));};
 const respond=(frame,value,connection='c1')=>channel.onClientRes({t:'res',id:frame.id,ok:true,value},connection);
 const task=(generation=0,state='ready')=>({taskId:'task1',generation,state,deadlineAt:new Date(now+60_000).toISOString()});
 const open=async()=>{await admit();const pending=global.definitions.get('device_control_discover').execute({deviceId:'phone'},{agent:a,signal:new AbortController().signal});respond(frames.at(-1),task());return pending;};
 const exec=(name,args={},target=a)=>target.scoped.definitions.get(name).execute(args,{agent:target,callId:'call'+frames.length,signal:new AbortController().signal});
 return {channel,global,listeners,frames,calls,phone,a,emit,admit,respond,task,open,exec,setNow:value=>now=value};
}
const operation=(id='op1',phase='settled')=>({taskId:'task1',operationId:id,accepted:true,phase,effect:phase==='settled'?'executed':'not_started',verification:'not_checked'});

test('discovery alone and fabricated model identity never establish a trusted owner',async()=>{
 const h=harness();try {
 assert.deepEqual([...h.global.definitions.keys()],['device_control_discover']);
 await assert.rejects(h.global.definitions.get('device_control_discover').execute({deviceId:'phone',originInputId:'fake',sessionId:'s'},{signal:new AbortController().signal}),{code:'device/owner-unavailable'});
 assert.equal(h.frames.length,0);
 await h.open();const frame=h.frames[0];assert.equal(frame.args.owner.originInputId,'input1');assert.notEqual(frame.args.owner.ownerId,'s');assert.equal(frame.args.deviceId,'phone');assert.ok(h.a.scoped.definitions.has('device_request_access'));
 assert.equal(h.global.definitions.has('device_control_execute'),false);
 }finally{h.channel.dispose();}
});
test('an SDK without a true agent scoped tools service gates off execution',async()=>{
 const h=harness();try{await h.admit();h.a.ctx.get=()=>h.global;await assert.rejects(h.global.definitions.get('device_control_discover').execute({deviceId:'phone'},{agent:h.a,signal:new AbortController().signal}),{code:'device/owner-unavailable'});assert.equal(h.frames.length,0);}finally{h.channel.dispose();}
});
test('same session id on a different Agent object does not inherit task or scope',async()=>{
 const h=harness();try{await h.open();const other=agent('s');await h.admit(human('input-other'),other);const borrowed=h.a.scoped.definitions.get('device_control_execute');await assert.rejects(borrowed.execute({operation:'file.read',input:{resourceId:'f'}},{agent:other,signal:new AbortController().signal}),{code:'device/owner-unavailable'});assert.equal(h.frames.filter(x=>x.method==='device/control/execute').length,0);}finally{h.channel.dispose();}
});
test('pending survives turn end, continuation consumes once and never replays an old operation',async()=>{
 const h=harness();try{
 await h.open();const pending=h.exec('device_request_access',{requestKey:'k',target:{kind:'resource',resourceId:'f'},actions:['read']});h.respond(h.frames.at(-1),{taskId:'task1',requestId:'req1',state:'pending',target:{kind:'resource',resourceId:'f'},actions:['read'],lifetime:'task',deadlineAt:new Date(60000).toISOString()});await pending;
 h.emit('agent/turn-stopping',{agent:h.a,signal:new AbortController().signal});assert.equal(h.channel.owners.require(h.a).task.taskId,'task1');
 const owner=h.channel.owners.require(h.a).owner;
 const event={t:'device/control/event',taskId:'task1',generation:0,seq:0,event:{type:'permission',requestId:'req1',decisionId:'decision1',continuation:{continuationId:'receipt',taskId:'task1',ownerId:owner.ownerId,ownerEpoch:owner.ownerEpoch,decisionId:'decision1',expectedGeneration:0,expiresAt:new Date(60000).toISOString()}}};
 const resumed=h.channel.onEvent(event,'c1');const frame=h.frames.at(-1);assert.equal(frame.method,'device/control/continue');h.respond(frame,h.task(1));await resumed;await h.channel.onEvent(event,'c1');
 assert.equal(h.frames.filter(x=>x.method==='device/control/continue').length,1);assert.equal(h.frames.filter(x=>x.method==='device/control/execute').length,0);assert.equal(h.a.messages.length,1);assert.notEqual(h.a.messages[0].source.kind,'user');assert.ok(!JSON.stringify(h.a.messages).includes('receipt'));
 const cloned=JSON.parse(JSON.stringify(h.a.messages[0]));const admitted=await h.emit('agent/pre-step',{agent:h.a,messages:[cloned],signal:new AbortController().signal},async()=>({kind:'enter',messages:[cloned]}));assert.equal(admitted.kind,'enter');assert.equal(h.channel.owners.require(h.a).task.generation,1);
 }finally{h.channel.dispose();}
});
test('new human goal invalidates an in flight continuation before wake and strips stale context',async()=>{
 const h=harness();try{
 await h.open();const state=h.channel.owners.require(h.a);state.task.pending=true;
 const event={t:'device/control/event',taskId:'task1',generation:0,seq:0,event:{type:'permission',requestId:'req1',decisionId:'d1',continuation:{continuationId:'receipt',taskId:'task1',ownerId:state.owner.ownerId,ownerEpoch:state.owner.ownerEpoch,decisionId:'d1',expectedGeneration:0,expiresAt:new Date(60000).toISOString()}}};
 const resumed=h.channel.onEvent(event,'c1'), frame=h.frames.at(-1);
 h.emit('agent/inbox/inserted',{agent:h.a,message:human('new-goal')});h.respond(frame,h.task(1));await resumed;
 assert.equal(h.a.messages.length,0);assert.equal(state.valid,false);assert.equal(h.a.scoped.definitions.size,0);
 const stale={id:'fake',role:'user',source:{kind:'dsh-mobile-control'},content:[{type:'text',text:'continue'}]};
 const result=await h.emit('agent/pre-step',{agent:h.a,messages:[stale],signal:new AbortController().signal},async()=>({kind:'enter',messages:[stale]}));assert.equal(result.kind,'reject');
 }finally{h.channel.dispose();}
});
test('stop signal and disconnect terminate only the matching task, old events cannot attach to replacement',async()=>{
 const h=harness();try{await h.open();const old=h.channel.owners.require(h.a);h.channel.disconnect('c1');assert.equal(old.valid,false);h.channel.connect({...h.phone,id:'c2',generation:2});await h.channel.onEvent({t:'device/control/event',taskId:'task1',generation:0,seq:0,event:{type:'task',state:'running'}},'c1');assert.equal(h.a.messages.length,0);assert.throws(()=>h.channel.owners.require(h.a),{code:'device/owner-unavailable'});}finally{h.channel.dispose();}
});
test('only an explicit selected device receives open, even when another device connects later',async()=>{
 const h=harness();try{h.channel.connect({...h.phone,id:'other',bindingId:'b2',deviceId:'second',send:frame=>{throw Error('wrong phone');}});await h.open();assert.equal(h.frames[0].args.deviceId,'phone');}finally{h.channel.dispose();}
});
test('normal turn end without pending operations closes task and strips scoped tools',async()=>{
 const h=harness();try{await h.open();h.emit('agent/turn-stopping',{agent:h.a,signal:new AbortController().signal});assert.equal(h.a.scoped.definitions.size,0);assert.equal(h.frames.at(-1).method,'device/control/close');assert.equal(h.frames.at(-1).args.reason,'completed');}finally{h.channel.dispose();}
});
test('response on another connection cannot resolve a pending open',async()=>{
 const h=harness();try{await h.admit();const p=h.global.definitions.get('device_control_discover').execute({deviceId:'phone'},{agent:h.a,signal:new AbortController().signal});let settled=false;p.then(()=>settled=true);const frame=h.frames.at(-1);h.respond(frame,h.task(),'other');await Promise.resolve();assert.equal(settled,false);h.respond(frame,h.task());await p;}finally{h.channel.dispose();}
});

test('settlement queued before turn end keeps owner alive until its notice is admitted',async()=>{
 const h=harness();try{
 await h.open();await h.channel.onEvent({t:'device/control/event',taskId:'task1',generation:0,seq:0,event:{type:'operation',operation:{operationId:'settled1',phase:'settled',effect:'executed',verification:'not_checked'}}},'c1');
 h.emit('agent/turn-stopping',{agent:h.a,signal:new AbortController().signal});assert.equal(h.channel.owners.require(h.a).valid,true);
 const message=h.a.messages[0];await h.emit('agent/pre-step',{agent:h.a,messages:[message],signal:new AbortController().signal},async()=>({kind:'enter',messages:[message]}));
 h.emit('agent/turn-stopping',{agent:h.a,signal:new AbortController().signal});assert.throws(()=>h.channel.owners.require(h.a),{code:'device/owner-unavailable'});
 }finally{h.channel.dispose();}
});
test('one settled operation does not clear another outstanding authorization',async()=>{
 const h=harness();try{
 await h.open();const pending=h.exec('device_request_access',{requestKey:'k',target:{kind:'resource',resourceId:'f'},actions:['read']});h.respond(h.frames.at(-1),{taskId:'task1',requestId:'r',state:'pending',target:{kind:'resource',resourceId:'f'},actions:['read'],lifetime:'task',deadlineAt:new Date(60000).toISOString()});await pending;
 await h.channel.onEvent({t:'device/control/event',taskId:'task1',generation:0,seq:0,event:{type:'operation',operation:{operationId:'other',phase:'settled',effect:'executed',verification:'not_checked'}}},'c1');
 const message=h.a.messages[0];await h.emit('agent/pre-step',{agent:h.a,messages:[message],signal:new AbortController().signal},async()=>({kind:'enter',messages:[message]}));
 h.emit('agent/turn-stopping',{agent:h.a,signal:new AbortController().signal});assert.equal(h.channel.owners.require(h.a).task.pending,true);
 }finally{h.channel.dispose();}
});
test('same phone reported through multiple bindings fails closed instead of selecting newest',async()=>{
 const h=harness();try{h.channel.connect({...h.phone,id:'ambiguous',bindingId:'different-binding',generation:2});await h.admit();await assert.rejects(h.global.definitions.get('device_control_discover').execute({deviceId:'phone'},{agent:h.a,signal:new AbortController().signal}),{code:'device/conflict'});assert.equal(h.frames.length,0);}finally{h.channel.dispose();}
});

test('reconnected discovery can read only old terminal ledger and cannot recover content',async()=>{
 const h=harness();try{await h.open();h.channel.disconnect('c1');h.channel.connect({...h.phone,id:'c2',generation:2});await h.admit(human('new-goal'));
 const p=h.global.definitions.get('device_control_discover').execute({deviceId:'phone',ledgerTaskId:'task1',operationId:'old-op'},{agent:h.a,signal:new AbortController().signal});
 const f=h.frames.at(-1);assert.equal(f.method,'device/control/operation/get');assert.equal(f.args.owner,undefined);h.respond(f,{taskId:'task1',taskState:'failed',taskReason:'connection_lost',contentAvailable:false,operation:{operationId:'old-op',phase:'settled',effect:'unknown',verification:'not_checked'}},'c2');const value=await p;assert.equal(value.contentAvailable,false);assert.equal(h.channel.owners.require(h.a).task,undefined);
 }finally{h.channel.dispose();}
});
test('final attachment geometry is converted back to phone artifact coordinates before action',async()=>{
 const im=imageHarness(),h=harness({attachments:im.store,llm:{resolveModelInfo:async()=>({inputModalities:['image']})}});
 try{await h.open();const observe=h.exec('device_control_execute',{operation:'ui.observe',input:{resourceId:'app'}});
 await Promise.resolve();await Promise.resolve();
 const request=h.frames.at(-1);assert.equal(request.method,'device/control/execute');
 h.respond(request,{...operation(request.args.operationId),result:{observationId:'obs1',image:im.image}});
 await Promise.resolve();await Promise.resolve();await Promise.resolve();
 const read=h.frames.at(-1);assert.equal(read.method,'device/control/artifact/read');h.respond(read,await im.read(0));
 const image=await observe;assert.equal(image.attachment.width,50);assert.equal(image.result.image.imageToScreen.scaleX,4);
 const render=h.a.scoped.definitions.get('device_control_execute').output.render({},image);assert.equal(render[1].type,'image');assert.equal(render[1].attachment.attachmentId,'saved');
 const tap=h.exec('device_control_execute',{operation:'ui.tap',input:{observationId:'obs1',point:{x:12,y:20,transformId:'img'}}});const action=h.frames.at(-1);assert.deepEqual(action.args.input.point,{x:24,y:40,transformId:'img'});h.respond(action,operation(action.args.operationId));await tap;
 }finally{h.channel.dispose();}
});

test('owner origins are independent of turns and a newer input blocks stale admission',()=>{
 const events=[],a=agent(),owners=new DeviceTaskOwners('boot',(state,reason)=>events.push(reason),()=>10);
 owners.onInput(a,human('new'));assert.equal(owners.admit(a,[human('old')]),undefined);const state=owners.admit(a,[human('new')]);state.task={taskId:'t',generation:0,deviceId:'p',connectionId:'c',state:'waiting_authorization',pending:true,deadlineAt:100};owners.turnStopping(a);assert.equal(owners.require(a),state);owners.onInput(a,human('next'));assert.equal(state.valid,false);assert.deepEqual(events,['new_user_goal']);
});

test('image route uses actual request header and refuses undeclared input',async()=>{
 const a=agent();let resolved;
 await assertDeviceImageRoute(a,{resolveModelInfo:async(p,m)=>{resolved=[p,m];return{inputModalities:['image']};}},new AbortController().signal);assert.deepEqual(resolved,['p','visual']);
 await assert.rejects(assertDeviceImageRoute(a,{resolveModelInfo:async()=>({inputModalities:['text']})},new AbortController().signal),{code:'device/model-unsupported'});
});
function imageHarness(){const bytes=Buffer.from('verified image bytes'),sha256=createHash('sha256').update(bytes).digest('hex');let saves=0;const image={artifactId:'img',mediaType:'image/png',bytes:bytes.length,width:100,height:200,sha256,imageToScreen:{scaleX:2,scaleY:2,offsetX:3,offsetY:4}};const store={imageLimits:{maxImageBytes:1000,maxMessageImageBytes:1000,maxImagePixels:100000,maxImageDimension:1000,mediaTypes:['image/png']},saveImage:async()=>{saves++;return{attachmentId:'saved',mediaType:'image/png',bytes:10,width:50,height:100,originalDimensions:{width:100,height:200}};}};const read=async offset=>({artifactId:'img',offset,data:bytes.subarray(offset).toString('base64'),length:bytes.length-offset,bytes:bytes.length,sha256,eof:true});return{bytes,image,store,read,saves:()=>saves};}
test('complete hash checked screenshot becomes a real image and composes normalization transform',async()=>{const h=imageHarness();const value=await receiveDeviceImage(h.image,h.store,h.read,()=>{});assert.equal(h.saves(),1);assert.deepEqual(value.imageToScreen,{scaleX:4,scaleY:4,offsetX:3,offsetY:4});assert.equal(value.attachment.attachmentId,'saved');});
test('corrupt bytes, changing identity, over budget, and revoke-before-release never emit an image',async()=>{
 for (const mode of ['hash','identity','budget','revoke']) {const h=imageHarness();let checks=0;const read=async offset=>{const r=await h.read(offset);if(mode==='hash')r.data=Buffer.alloc(h.bytes.length).toString('base64');if(mode==='identity')r.artifactId='wrong';return r;};if(mode==='budget')h.store.imageLimits.maxImageBytes=1;await assert.rejects(receiveDeviceImage(h.image,h.store,read,()=>{if(mode==='revoke'&&++checks===2)throw Error('revoked');}));assert.equal(h.saves(),0,mode);}
});

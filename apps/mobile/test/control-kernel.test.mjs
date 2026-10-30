import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlService, projectControlEvent, decodeBase64, encodeBase64 } from '../src/device/control-service.ts';
import { createNativeControlAdapter } from '../src/device/control-native.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { validateDeviceControlValue, parseDeviceControlEvent, CAP_DEVICE_CONTROL_V2 } from '@dsh-mobile/protocol';
const digest = data => Buffer.from(sha256(data)).toString('hex');
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve=r; }); return {promise,resolve}; };
const own = (value='goal') => ({ownerId:'owner:'+value,originInputId:'input:'+value,ownerEpoch:1,hostBootId:'boot',sessionId:'session',agentId:'agent'});
const resource = (resourceId='file:a',extra={}) => ({resourceId,kind:'file',displayName:'a.txt',locator:{uri:'content://docs/document/'+resourceId,provider:'docs',documentId:resourceId},systemActions:['read','create','modify','rename','move','delete'],...extra});
async function harness(extra={}) {
 const memory = extra.memory ?? new Map(); const contexts=new Map(),calls=[],barriers=[],events=[];let now=1000,ids=0;
 const storage={get:async key=>memory.get(key)??null,set:async(key,value)=>{if(extra.failWrite?.())throw Error('disk full');memory.set(key,value)},delete:async key=>{memory.delete(key)},keys:async()=>[...memory.keys()]};
 const native={installContext:async ctx=>{contexts.set(ctx.taskId,structuredClone(ctx))},revokeTask:async taskId=>{barriers.push(taskId);contexts.delete(taskId)},invalidateTask:async taskId=>{contexts.delete(taskId)},checkContext:async ctx=>{const actual=contexts.get(ctx.taskId);if(!actual||actual.generation!==ctx.generation)throw Object.assign(Error('native context revoked'),{code:'device/permission-revoked'})},execute:async input=>{calls.push(input);return extra.execute ? extra.execute(input) : {effect:'executed',verification:'not_checked',result:input.operation==='ui.observe'?{observationId:'obs:'+calls.length,packageName:'example.maps',windowId:7,rotation:0,nodes:[{nodeId:'n1'}]}:{data:'c2VjcmV0',version:'v1'}}},...extra.native};
 const service=await createControlService({storage,native,now:()=>now,id:()=>String(++ids),onEvent:e=>events.push(e),taskTtlMs:10000,requestTtlMs:5000,leaseTtlMs:1000,...extra.options});
 const connect = (sourceId='local:assistant',connectionId)=>service.connectSource(connectionId?{sourceId,kind:'host',connectionId,authLeaseExpiresAt:now+100000}:{sourceId,kind:'local'});
 const caller=await connect();
 return {service,caller,connect,native,storage,memory,contexts,calls,barriers,events,advance:ms=>{now+=ms},open:(name='goal',who=caller)=>service.open(who,{deviceId:'phone',owner:own(name)}),get now(){return now}};
}
async function approved(h, task, target, requested=['read']) {
 const request=await h.service.requestAccess(h.caller,{taskId:task.taskId,taskGeneration:task.generation,requestKey:'access:'+target.resourceId,target:{kind:'resource',resourceId:target.resourceId},actions:requested});
 await h.service.decideRequest({requestId:request.requestId,selectionRevision:0,decision:'approved'});
 const status=await h.service.status(h.caller,task.taskId,own());
 return h.service.continueTask(h.caller,{taskId:task.taskId,expectedGeneration:status.continuation.expectedGeneration,continuationId:status.continuation.continuationId,decisionId:status.continuation.decisionId,owner:own()});
}
async function ready(h,target=resource(),grantActions=['read']) { await h.service.registerResource(target);await h.service.grant({sourceId:'local:assistant',resourceId:target.resourceId,actions:grantActions});return h.open(); }
const run=(h,task,operationId='op:1',operation='file.read',input={resourceId:'file:a'})=>h.service.execute(h.caller,{taskId:task.taskId,taskGeneration:task.generation,operationId,operation,input});

test('opaque callers reject forged identity, cross-source task IDs and stale connections',async()=>{
 const h=await harness();const task=await h.open();await assert.rejects(h.service.status({...h.caller},task.taskId),{code:'device/identity-invalid'});
 const host=await h.connect('host:a','connection:a');await assert.rejects(h.service.status(host,task.taskId),{code:'device/identity-invalid'});
 const remote=await h.open('remote',host);const replacement=await h.connect('host:a','connection:b');await assert.rejects(h.service.status(host,remote.taskId),{code:'device/identity-invalid'});
 const ledger=await h.service.status(replacement,remote.taskId);assert.equal(ledger.taskReason,'connection_lost');assert.equal(ledger.contentAvailable,false);
 await assert.rejects(h.service.execute(replacement,{taskId:remote.taskId,operationId:'op:new',operation:'file.read',input:{resourceId:'file:a'}}),{code:'device/continuation-invalid'});
 await h.service.dispose();
});
test('long-term grants isolate sources and allow repeated operations without confirmation',async()=>{
 const h=await harness();const task=await ready(h);assert.equal((await run(h,task)).phase,'ready');await h.service.waitForIdle();assert.equal((await h.service.operationGet(h.caller,task.taskId,'op:1')).effect,'executed');
 await run(h,task,'op:2');await h.service.waitForIdle();assert.equal(h.calls.length,2);assert.equal((await h.service.snapshot()).requests.length,0);
 const other=await h.connect('host:b','connection:b'), t=await h.open('other',other);const pending=await h.service.execute(other,{taskId:t.taskId,taskGeneration:t.generation,operationId:'op:other',operation:'file.read',input:{resourceId:'file:a'}});assert.equal(pending.phase,'waiting');assert.equal(h.calls.length,2);await h.service.dispose();
});
test('pending returns immediately, approval never executes, trusted one-shot continuation retains same task grant',async()=>{
 const h=await harness();await h.service.registerResource(resource());const task=await h.open();const input={taskId:task.taskId,taskGeneration:1,operationId:'op:wait',operation:'file.read',input:{resourceId:'file:a'}};
 const pending=await h.service.execute(h.caller,input);assert.equal(pending.phase,'waiting');assert.equal(h.calls.length,0);
 const requests=(await h.service.snapshot()).requests;await h.service.decideRequest({requestId:requests[0].requestId,selectionRevision:0,decision:'approved'});assert.equal(h.calls.length,0);
 const status=await h.service.status(h.caller,task.taskId,own());assert.equal(status.state,'waiting_continuation');assert.equal((await h.service.snapshot()).continuations.length,0,'UI snapshot has no credentials');
 await assert.rejects(h.service.continueTask(h.caller,{taskId:task.taskId,expectedGeneration:1,continuationId:status.continuation.continuationId,decisionId:status.continuation.decisionId,owner:own('forged')}),{code:'device/continuation-invalid'});
 const receipt={taskId:task.taskId,expectedGeneration:1,continuationId:status.continuation.continuationId,decisionId:status.continuation.decisionId,owner:own()};
 const resumed=await h.service.continueTask(h.caller,receipt);assert.equal(resumed.generation,2);assert.equal(h.calls.length,0);assert.equal((await h.service.continueTask(h.caller,receipt)).alreadyConsumed,true);
 await h.service.execute(h.caller,{...input,taskGeneration:2});await h.service.waitForIdle();assert.equal(h.calls.length,1);
 await h.service.close(h.caller,task.taskId);assert.equal((await h.service.snapshot()).grants.filter(g=>g.lifetime==='task').length,0);await h.service.dispose();
});
test('new user goal in same session invalidates old receipt and temporary grants',async()=>{
 const h=await harness();await h.service.registerResource(resource());const task=await h.open();await h.service.requestAccess(h.caller,{taskId:task.taskId,requestKey:'r',target:{kind:'resource',resourceId:'file:a'},actions:['read']});
 const request=(await h.service.snapshot()).requests[0];await h.service.decideRequest({requestId:request.requestId,selectionRevision:0,decision:'approved'});const old=await h.service.status(h.caller,task.taskId,own());await h.open('new');
 await assert.rejects(h.service.continueTask(h.caller,{taskId:task.taskId,expectedGeneration:1,continuationId:old.continuation.continuationId,decisionId:old.continuation.decisionId,owner:own()}),{code:'device/continuation-invalid'});assert.equal((await h.service.snapshot()).grants.length,0);await h.service.dispose();
});
test('request deduplication remembers denied resource and changed request keys cannot reprompt',async()=>{
 const h=await harness();await h.service.registerResource(resource());const task=await h.open();const base={taskId:task.taskId,target:{kind:'resource',resourceId:'file:a'},actions:['read']};
 const a=await h.service.requestAccess(h.caller,{...base,requestKey:'a'}), b=await h.service.requestAccess(h.caller,{...base,requestKey:'b'});assert.equal(a.requestId,b.requestId);
 await h.service.decideRequest({requestId:a.requestId,selectionRevision:0,decision:'denied'});const denied=await h.service.requestAccess(h.caller,{...base,requestKey:'c'});assert.equal(denied.state,'denied');assert.equal((await h.service.snapshot()).requests.length,1);
 await assert.rejects(h.service.requestAccess(h.caller,{...base,requestKey:'a',actions:['delete']}),{code:'device/conflict'});await h.service.dispose();
});
test('resource intents cannot access hinted paths; mismatched selection is superseded and requires explicit new decision',async()=>{
 const h=await harness();const task=await h.open();const request=await h.service.requestAccess(h.caller,{taskId:task.taskId,requestKey:'intent',target:{kind:'intent',intent:{kind:'file',selection:'existing',displayNameHint:'bill.csv',locationHint:'../../secret'}},actions:['read']});
 assert.equal((await h.service.snapshot()).resources.length,0);await assert.rejects(run(h,task,'op:intent','file.read',{resourceId:request.target.intentId}),{code:'device/intent-not-resolved'});assert.equal(h.calls.length,0);
 await assert.rejects(h.service.decideRequest({requestId:request.requestId,selectionRevision:0,decision:'approved'}),{code:'device/intent-not-resolved'});
 const mismatch=await h.service.selectRequest(request.requestId,resource('file:other',{displayName:'different.csv'}));assert.equal(mismatch.state,'superseded');
 await assert.rejects(h.service.decideRequest({requestId:request.requestId,selectionRevision:1,decision:'approved'}),{code:'device/conflict'});
 const accepted=await h.service.decideRequest({requestId:request.requestId,selectionRevision:1,decision:'approved',acceptSelectionChange:true});assert.notEqual(accepted.requestId,request.requestId);assert.equal(accepted.resolvedResourceId,'file:other');
 const snapshot=await h.service.snapshot();assert.equal(snapshot.requests[0].state,'superseded');assert.equal(snapshot.grants[0].resourceId,'file:other');assert.equal(snapshot.grants[0].lifetime,'task');await h.service.dispose();
});
test('late OS selection after cancellation and after authorization timeout cannot grant',async()=>{
 const h=await harness();const task=await h.open();const request=await h.service.requestAccess(h.caller,{taskId:task.taskId,requestKey:'late',target:{kind:'intent',intent:{kind:'file',selection:'existing'}},actions:['read']});
 await h.service.stopTask(task.taskId);await assert.rejects(h.service.selectRequest(request.requestId,resource()),{code:'device/conflict'});assert.equal((await h.service.snapshot()).resources.length,0);
 const next=await h.open('timeout'), r=await h.service.requestAccess(h.caller,{taskId:next.taskId,requestKey:'timeout',target:{kind:'intent',intent:{kind:'file',selection:'existing'}},actions:['read']});h.advance(5001);
 await assert.rejects(h.service.selectRequest(r.requestId,resource()),{code:'device/conflict'});const snapshot=await h.service.snapshot();assert.equal(snapshot.grants.length,0);assert.equal(snapshot.tasks.find(t=>t.taskId===next.taskId).state,'expired');await h.service.dispose();
});
test('single-file temporary grant never covers sibling or next logical task',async()=>{
 const h=await harness();await h.service.registerResource(resource());await h.service.registerResource(resource('file:b'));const task=await h.open();const resumed=await approved(h,task,resource());
 await run(h,resumed);await h.service.waitForIdle();assert.equal(h.calls.length,1);const sibling=await run(h,resumed,'op:sibling','file.read',{resourceId:'file:b'});assert.equal(sibling.phase,'waiting');
 const next=await h.open('next');assert.equal((await run(h,next,'op:next')).phase,'waiting');await h.service.dispose();
});
test('all cards of a multi-resource move must settle before a continuation is issued',async()=>{
 const h=await harness();await h.service.registerResource(resource());await h.service.registerResource(resource('directory:to',{kind:'directory'}));const task=await h.open();await run(h,task,'op:move','file.move',{resourceId:'file:a',destinationResourceId:'directory:to',expectedVersion:'v1'});
 const requests=(await h.service.snapshot()).requests;assert.equal(requests.length,2);await h.service.decideRequest({requestId:requests[0].requestId,selectionRevision:0,decision:'approved'});assert.equal((await h.service.status(h.caller,task.taskId,own())).continuation,undefined);
 await h.service.decideRequest({requestId:requests[1].requestId,selectionRevision:0,decision:'approved'});assert.ok((await h.service.status(h.caller,task.taskId,own())).continuation);await h.service.dispose();
});
test('directory permissions use verified ancestry, default modification does not grant deletion, move checks destination',async()=>{
 const h=await harness();await h.service.registerResource(resource('directory:root',{kind:'directory'}));await h.service.registerResource(resource('file:a',{parentResourceId:'directory:root'}));await h.service.registerResource(resource('directory:to',{kind:'directory'}));
 await h.service.grant({sourceId:'local:assistant',resourceId:'directory:root',actions:['read','modify','move']});const task=await h.open();await run(h,task);await h.service.waitForIdle();assert.equal(h.calls.length,1);
 const move=await run(h,task,'op:move','file.move',{resourceId:'file:a',destinationResourceId:'directory:to',expectedVersion:'v1'});assert.equal(move.phase,'waiting');assert.equal(move.waiting.resourceId,'directory:to');assert.equal(h.calls.length,1);
 const next=await h.open('delete');const deleted=await run(h,next,'op:delete','file.delete',{resourceId:'file:a',expectedVersion:'v1'});assert.equal(deleted.phase,'waiting');assert.deepEqual(deleted.waiting.actions,['delete']);await h.service.dispose();
});
test('operation ledger commits before native dispatch, retries do not replay, changed parameters conflict',async()=>{
 const h=await harness({execute:async input=>{const snapshot=JSON.parse([...h.memory.values()][0]);assert.equal(snapshot.operations.find(o=>o.operationId===input.operationId).phase,'dispatched');return {effect:'executed',result:{text:'private payload'}}}});const task=await ready(h);await run(h,task);await h.service.waitForIdle();await run(h,task);assert.equal(h.calls.length,1);
 await assert.rejects(run(h,task,'op:1','file.read',{resourceId:'file:a',offset:1}),{code:'device/conflict'});assert.ok(![...h.memory.values()][0].includes('private payload'));await h.service.dispose();
});
test('disconnect stops remote task but leaves local task alive; reconnect can only reconcile content-free ledger',async()=>{
 const work=deferred();const h=await harness({execute:()=>work.promise});await h.service.registerResource(resource());const remote=await h.connect('host:a','conn:one');await h.service.grant({sourceId:'host:a',resourceId:'file:a',actions:['read']});const task=await h.open('remote',remote);const local=await h.open('local');
 await h.service.execute(remote,{taskId:task.taskId,operationId:'op:r',operation:'file.read',input:{resourceId:'file:a'}});await tick();const stopping=h.service.disconnect(remote);await assert.rejects(h.service.status(remote,task.taskId),{code:'device/identity-invalid'});await stopping;
 assert.equal((await h.service.status(h.caller,local.taskId)).state,'ready');const next=await h.connect('host:a','conn:two');let ledger=await h.service.operationGet(next,task.taskId,'op:r');assert.equal(ledger.effect,'unknown');assert.equal(ledger.contentAvailable,false);
 work.resolve({effect:'executed',result:{text:'must never return'}});await h.service.waitForIdle();ledger=await h.service.rpc(next,'device/control/operation/get',{taskId:task.taskId,operationId:'op:r'});assert.equal(ledger.operation.effect,'executed');assert.equal(ledger.contentAvailable,false);assert.ok(!JSON.stringify(ledger).includes('must never return'));await h.service.dispose();
});
test('stop begins native barrier before queued storage settles and drops late content',async()=>{
 const entered=deferred(),work=deferred();const h=await harness({execute:()=>{entered.resolve();return work.promise}});const task=await ready(h);await run(h,task);await entered.promise;
 const stopping=h.service.stopTask(task.taskId);assert.ok(h.barriers.includes(task.taskId),'native barrier invoked synchronously before awaiting JS transaction');await stopping;work.resolve({effect:'executed',result:{text:'late secret'}});await h.service.waitForIdle();assert.equal((await h.service.operationGet(h.caller,task.taskId,'op:1')).contentAvailable,false);await h.service.dispose();
});
test('strict submission setting blocks unadapted UI actions, default permits authorized actions',async()=>{
 const h=await harness();const app=resource('app:maps',{kind:'app',packageName:'example.maps',userId:'serial:0',systemActions:['observe','act']});await h.service.registerResource(app);await h.service.grant({sourceId:'local:assistant',resourceId:app.resourceId,actions:['observe','act']});const task=await h.open();
 await run(h,task,'op:observe','ui.observe',{resourceId:app.resourceId});await h.service.waitForIdle();await run(h,task,'op:tap','ui.tap',{observationId:'obs:1',nodeId:'n1'});await h.service.waitForIdle();assert.equal(h.calls.length,2);
 await h.service.updateSettings({confirmFinalSubmission:true});const strict=await h.open('strict');const blocked=await run(h,strict,'op:open','ui.openApp',{resourceId:app.resourceId});assert.equal(blocked.waiting.kind,'confirmation');assert.equal(blocked.error.code,'device/submission-checkpoint-required');assert.equal(h.calls.length,2);await h.service.dispose();
});
test('UI lease is exclusive, independent file reads are not blocked by another UI task',async()=>{
 const h=await harness();const app=resource('app:maps',{kind:'app',packageName:'example.maps',userId:'serial:0',systemActions:['observe','act']});await h.service.registerResource(app);await h.service.registerResource(resource());await h.service.grant({sourceId:'local:assistant',resourceId:app.resourceId,actions:['observe']});await h.service.grant({sourceId:'local:assistant',resourceId:'file:a',actions:['read']});const first=await h.open('first');await run(h,first,'op:ui','ui.observe',{resourceId:app.resourceId});await h.service.waitForIdle();
 const other=await h.service.open(h.caller,{deviceId:'phone',owner:{...own('other'),agentId:'another-agent'}});await assert.rejects(run(h,other,'op:other','ui.observe',{resourceId:app.resourceId}),{code:'device/control-busy'});await run(h,other,'op:file');await h.service.waitForIdle();assert.equal(h.calls.length,2);await h.service.dispose();
});
test('observations are bound to task and generation and old UI steps settle without replay on continuation',async()=>{
 const h=await harness();const app=resource('app:maps',{kind:'app',packageName:'example.maps',userId:'serial:0',systemActions:['observe','act']});await h.service.registerResource(app);await h.service.grant({sourceId:'local:assistant',resourceId:app.resourceId,actions:['observe']});const task=await h.open();await run(h,task,'op:ui','ui.observe',{resourceId:app.resourceId});await h.service.waitForIdle();const pending=await run(h,task,'op:tap','ui.tap',{observationId:'obs:1',nodeId:'n1'});assert.equal(pending.phase,'waiting');const request=(await h.service.snapshot()).requests[0];await h.service.decideRequest({requestId:request.requestId,selectionRevision:0,decision:'approved'});const status=await h.service.status(h.caller,task.taskId,own());const next=await h.service.continueTask(h.caller,{taskId:task.taskId,expectedGeneration:status.continuation.expectedGeneration,continuationId:status.continuation.continuationId,decisionId:status.continuation.decisionId,owner:own()});
 const ledger=await h.service.operationGet(h.caller,task.taskId,'op:tap');assert.equal(ledger.effect,'not_started');assert.equal(ledger.error.code,'device/stale-observation');await assert.rejects(run(h,next,'op:new','ui.tap',{observationId:'obs:1',nodeId:'n1'}),{code:'device/stale-observation'});assert.equal(h.calls.length,1);await h.service.dispose();
});
test('artifacts enforce task ownership, sequential/canonical chunks, hash sealing and generation expiry',async()=>{
 const h=await harness();const task=await h.open();const bytes=new TextEncoder().encode('private upload');const meta={taskId:task.taskId,mediaType:'text/plain',totalBytes:bytes.length,sha256:digest(bytes)};const {uploadId}=await h.service.artifactBegin(h.caller,meta);
 await assert.rejects(h.service.artifactChunk(h.caller,{taskId:task.taskId,uploadId,offset:1,data:encodeBase64(bytes)}),{code:'device/conflict'});await h.service.artifactChunk(h.caller,{taskId:task.taskId,uploadId,offset:0,data:encodeBase64(bytes)});assert.equal((await h.service.artifactChunk(h.caller,{taskId:task.taskId,uploadId,offset:0,data:encodeBase64(bytes)})).duplicate,true);
 await assert.rejects(h.service.artifactChunk(h.caller,{taskId:task.taskId,uploadId,offset:0,data:encodeBase64(new Uint8Array(bytes.length))}),{code:'device/conflict'});const sealed=await h.service.artifactSeal(h.caller,{taskId:task.taskId,uploadId});assert.equal(sealed.sha256,meta.sha256);const chunk=await h.service.readArtifact(h.caller,{taskId:task.taskId,artifactId:uploadId,maxBytes:65536});assert.equal(Buffer.from(chunk.data,'base64').toString(),'private upload');assert.equal(chunk.length,bytes.length);assert.ok(![...h.memory.values()][0].includes('private upload'));
 const other=await h.service.open(h.caller,{deviceId:'phone',owner:{...own('other'),agentId:'another'}});await assert.rejects(h.service.readArtifact(h.caller,{taskId:other.taskId,artifactId:uploadId}),{code:'device/permission-expired'});await h.service.stopTask(task.taskId);await assert.rejects(h.service.readArtifact(h.caller,{taskId:task.taskId,artifactId:uploadId}),{code:'device/continuation-invalid'});await h.service.dispose();
});
test('write dispatch resolves sealed artifact only after resource and version checks',async()=>{
 const h=await harness();const task=await ready(h,resource(),['read','modify']);const data=new Uint8Array([1,2,3]);const upload=await h.service.artifactBegin(h.caller,{taskId:task.taskId,mediaType:'application/octet-stream',totalBytes:3,sha256:digest(data)});await h.service.artifactChunk(h.caller,{taskId:task.taskId,uploadId:upload.uploadId,offset:0,data:'AQID'});await h.service.artifactSeal(h.caller,{taskId:task.taskId,uploadId:upload.uploadId});
 await assert.rejects(run(h,task,'op:no-version','file.modify',{resourceId:'file:a',artifactId:upload.uploadId}),{code:'protocol/args-invalid'});assert.equal((await h.service.snapshot()).operations.length,0,'failed validation rolls back accepted ledger');await run(h,task,'op:write','file.modify',{resourceId:'file:a',artifactId:upload.uploadId,expectedVersion:'v1'});await h.service.waitForIdle();assert.equal(h.calls[0].input.dataBase64,'AQID');await h.service.dispose();
});
test('process restart drops all temporary state but preserves persistent grants and unknown ledger',async()=>{
 const work=deferred(),h=await harness({execute:()=>work.promise});const task=await ready(h);await run(h,task);await tick();const restarted=await harness({memory:h.memory});const snapshot=await restarted.service.snapshot();assert.equal(snapshot.tasks[0].state,'failed');assert.equal(snapshot.tasks[0].reason,'process_restarted');assert.equal(snapshot.operations[0].effect,'unknown');assert.equal(snapshot.grants[0].lifetime,'persistent');assert.equal(snapshot.continuations.length,0);assert.equal(snapshot.lease,undefined);
 work.resolve({effect:'executed'});await h.service.waitForIdle();await h.service.dispose();await restarted.service.dispose();
});
test('storage failure before native dispatch fails closed and never performs an operation',async()=>{
 let broken=false;const h=await harness({failWrite:()=>broken});const task=await ready(h);broken=true;await assert.rejects(run(h,task),/disk full/);assert.equal(h.calls.length,0);await assert.rejects(h.service.status(h.caller,task.taskId),{code:'device/unavailable'});
});
test('policy updates and source re-registration never revive revoked source or widen grants',async()=>{
 const h=await harness();await ready(h);await h.service.setSourceEnabled('local:assistant',false);await h.service.registerSource({sourceId:'local:assistant',kind:'local',displayName:'Renamed'});assert.equal((await h.service.snapshot()).sources[0].enabled,false);await assert.rejects(h.open('revoked'),{code:'device/permission-revoked'});await h.service.setSourceEnabled('local:assistant',true);await h.open('enabled');await h.service.dispose();
});
test('RPC projections and decision events satisfy the shared strict protocol validators',async()=>{
 const h=await harness();const args={deviceId:'phone',owner:own()};const task=await h.service.rpc(h.caller,'device/control/open',args);assert.match(task.deadlineAt,/Z$/);validateDeviceControlValue('device/control/open',task);
 const request=await h.service.rpc(h.caller,'device/control/permission/request',{taskId:task.taskId,taskGeneration:task.generation,requestKey:'p',target:{kind:'intent',intent:{kind:'file',selection:'existing',displayNameHint:'a.txt'}},actions:['read']});assert.equal(request.lifetime,'task');assert.deepEqual(Object.keys(request.target).sort(),['intentId','kind']);
 const selected=await h.service.selectRequest(request.requestId,resource());await h.service.decideRequest({requestId:request.requestId,selectionRevision:selected.selectionRevision,decision:'approved'});const wire=h.events.map(projectControlEvent).filter(Boolean);assert.ok(wire.some(e=>e.event.continuation));for(const event of wire)parseDeviceControlEvent(event,[CAP_DEVICE_CONTROL_V2]);
 const status=await h.service.rpc(h.caller,'device/control/status',{taskId:task.taskId,owner:own()});validateDeviceControlValue('device/control/status',status);await h.service.rpc(h.caller,'device/control/continue',{taskId:task.taskId,expectedGeneration:status.continuation.expectedGeneration,continuationId:status.continuation.continuationId,decisionId:status.continuation.decisionId,owner:own()});
 await h.service.rpc(h.caller,'device/control/close',{taskId:task.taskId,reason:'completed'});const ledger=await h.service.rpc(h.caller,'device/control/status',{taskId:task.taskId});validateDeviceControlValue('device/control/status',ledger);assert.equal(ledger.contentAvailable,false);await h.service.dispose();
});
test('base64 rejects noncanonical pad bits and malformed inputs without allocating an oversized buffer',()=>{
 assert.throws(()=>decodeBase64('Zh==',65536),{code:'protocol/args-invalid'});assert.throws(()=>decodeBase64('!!!!',65536),{code:'protocol/args-invalid'});assert.throws(()=>decodeBase64('AAAA',1),{code:'device/too-large'});assert.deepEqual(decodeBase64(encodeBase64(new Uint8Array([0,255,42])),100),new Uint8Array([0,255,42]));
});
test('trusted create selection grants exactly one file creation, existing file cannot impersonate create',async()=>{
 const h=await harness();const selected=resource('file:new',{displayName:'new.txt',selection:'create',mimeType:'text/plain'});await h.service.registerResource(selected);const task=await h.open();const resumed=await approved(h,task,selected,['create','read']);
 const data=new Uint8Array([97]);const upload=await h.service.artifactBegin(h.caller,{taskId:task.taskId,mediaType:'text/plain',totalBytes:1,sha256:digest(data)});await h.service.artifactChunk(h.caller,{taskId:task.taskId,uploadId:upload.uploadId,offset:0,data:'YQ=='});await h.service.artifactSeal(h.caller,{taskId:task.taskId,uploadId:upload.uploadId});
 await run(h,resumed,'op:create','file.create',{resourceId:selected.resourceId,name:'new.txt',artifactId:upload.uploadId});await h.service.waitForIdle();assert.equal(h.calls.length,1);assert.equal(h.calls[0].input.dataBase64,'YQ==');
 await assert.rejects(run(h,resumed,'op:repeat','file.create',{resourceId:selected.resourceId,name:'new.txt',artifactId:upload.uploadId}),{code:'device/conflict'});
 const snapshot=await h.service.snapshot();assert.equal(snapshot.resources.find(r=>r.resourceId===selected.resourceId).selection,'existing');await h.service.dispose();
});
test('selector mismatch includes actual MIME and existing versus create semantics',async()=>{
 const h=await harness();const task=await h.open();const request=await h.service.requestAccess(h.caller,{taskId:task.taskId,requestKey:'mime',target:{kind:'intent',intent:{kind:'file',selection:'create',displayNameHint:'a.txt',mimeTypes:['text/plain']}},actions:['create']});
 const selected=await h.service.selectRequest(request.requestId,resource('file:mime',{selection:'existing',mimeType:'application/pdf'}));assert.equal(selected.state,'superseded');assert.equal(selected.selectionChanged,true);await h.service.decideRequest({requestId:request.requestId,selectionRevision:1,decision:'denied'});assert.equal((await h.service.snapshot()).grants.length,0);await h.service.dispose();
});
test('image point coordinates use the trusted observation transform and reject foreign transforms',async()=>{
 const image={artifactId:'image:one',width:100,height:200,bytes:10,mediaType:'image/jpeg',sha256:'a'.repeat(64),imageToScreen:{scaleX:2,scaleY:2,offsetX:10,offsetY:20}};
 const h=await harness({execute:async input=>input.operation==='ui.observe'?{effect:'executed',result:{observationId:'obs:image',image,nodes:[]}}:{effect:'executed',result:{dispatched:true}}});const app=resource('app:maps',{kind:'app',packageName:'example.maps',userId:'serial:0',systemActions:['observe','act']});const task=await ready(h,app,['observe','act']);
 await run(h,task,'op:image','ui.observe',{resourceId:app.resourceId});await h.service.waitForIdle();
 await run(h,task,'op:bad','ui.tap',{observationId:'obs:image',point:{x:5,y:6,transformId:'image:foreign'}});await h.service.waitForIdle();assert.equal(h.calls.length,1);assert.equal((await h.service.operationGet(h.caller,task.taskId,'op:bad')).effect,'not_started');
 await run(h,task,'op:tap','ui.tap',{observationId:'obs:image',point:{x:5,y:6,transformId:'image:one'}});await h.service.waitForIdle();assert.deepEqual(h.calls[1].input.point,{x:5,y:6,transformId:'image:one'});assert.equal(h.calls[1].input.x,undefined);assert.equal(h.calls[1].input.y,undefined);
 await assert.rejects(run(h,task,'op:stale','ui.tap',{observationId:'obs:image',point:{x:5,y:6,transformId:'image:one'}}),{code:'device/stale-observation'});assert.equal(h.calls.length,2);await h.service.dispose();
});
test('native adapter assembles metadata for multi-chunk screenshots without confusing chunk and whole sizes',async()=>{
 const payload=new Uint8Array(70000);payload.fill(37);const checksum=digest(payload);const adapter=createNativeControlAdapter({deviceControlCheckContext:async()=>{},deviceControlReadArtifact:async(_ctx,_id,offset,maxBytes)=>{const chunk=payload.slice(offset,offset+maxBytes);return {offset,data:encodeBase64(chunk),bytes:chunk.length,totalBytes:payload.length,mediaType:'image/jpeg',eof:offset+chunk.length===payload.length,sha256:checksum}}});
 const first=await adapter.readArtifact({},'image:large',0,65536);assert.equal(first.bytes,65536);assert.equal(first.totalBytes,70000);assert.equal(first.eof,false);const last=await adapter.readArtifact({},'image:large',65536,65536);assert.equal(last.bytes,4464);assert.equal(last.totalBytes,70000);assert.equal(last.eof,true);
});
test('content release rejects revocation, pause and stop while the native release check is awaiting',async(t)=>{
 for(const mode of ['revoke','pause','stop','disable']) await t.test(mode,async()=>{
  const h=await harness();const task=await ready(h);await run(h,task);await h.service.waitForIdle();const entered=deferred(),gate=deferred();let block=true;
  h.native.checkContext=async()=>{if(block){block=false;entered.resolve();await gate.promise}};
  const read=h.service.operationGet(h.caller,task.taskId,'op:1');await entered.promise;
  const denied=mode==='revoke'?h.service.revoke({sourceId:'local:assistant',resourceId:'file:a'}):mode==='pause'?h.service.updateSettings({paused:true}):mode==='stop'?h.service.stopTask(task.taskId):h.service.setSourceEnabled('local:assistant',false);
  gate.resolve();await assert.rejects(read,{code:mode==='stop'?'device/permission-expired':'device/permission-revoked'});await denied;assert.equal((await h.service.snapshot()).tasks.find(t=>t.taskId===task.taskId).state,'cancelled');await h.service.dispose();
 });
});
test('content release checks stop again after a durable-store await, not only before commit',async()=>{
 const h=await harness();const task=await ready(h);await run(h,task);await h.service.waitForIdle();const entered=deferred(),gate=deferred();const set=h.storage.set;let block=true;
 h.storage.set=async(key,value)=>{if(block){block=false;entered.resolve();await gate.promise}return set(key,value)};
 const read=h.service.operationGet(h.caller,task.taskId,'op:1');await entered.promise;const stopped=h.service.stopTask(task.taskId);gate.resolve();await assert.rejects(read,{code:'device/continuation-invalid'});await stopped;await h.service.dispose();
});
test('resolved intents merge with an existing actual-resource card and retain immutable request-key hashes',async()=>{
 const h=await harness();await h.service.registerResource(resource());const task=await h.open();const direct={taskId:task.taskId,requestKey:'direct',target:{kind:'resource',resourceId:'file:a'},actions:['read']};const canonical=await h.service.requestAccess(h.caller,direct);
 const intent={taskId:task.taskId,requestKey:'intent',target:{kind:'intent',intent:{kind:'file',selection:'existing',displayNameHint:'a.txt'}},actions:['read']};const request=await h.service.requestAccess(h.caller,intent);const selected=await h.service.selectRequest(request.requestId,resource());assert.equal(selected.requestId,canonical.requestId);
 assert.equal((await h.service.requestAccess(h.caller,intent)).requestId,canonical.requestId);assert.equal((await h.service.requestAccess(h.caller,{...direct,requestKey:'resource-alias'})).requestId,canonical.requestId);assert.equal((await h.service.requestAccess(h.caller,{...direct,requestKey:'resource-alias'})).requestId,canonical.requestId);
 await assert.rejects(h.service.requestAccess(h.caller,{...direct,requestKey:'resource-alias',actions:['delete']}),{code:'device/conflict'});assert.equal((await h.service.snapshot()).requests.filter(r=>r.state==='pending').length,1);await h.service.dispose();
});
test('each task owns a contiguous wire event sequence including pending permission cards',async()=>{
 const h=await harness();await h.service.registerResource(resource());const a=await h.open('a'),b=await h.service.open(h.caller,{deviceId:'phone',owner:{...own('b'),agentId:'other'}});
 for(const task of [a,b])await h.service.requestAccess(h.caller,{taskId:task.taskId,requestKey:'r',target:{kind:'resource',resourceId:'file:a'},actions:['read']});
 const events=h.events.map(projectControlEvent).filter(Boolean);for(const task of [a,b]){const ownEvents=events.filter(e=>e.taskId===task.taskId);assert.deepEqual(ownEvents.map(e=>e.seq),ownEvents.map((_,i)=>i+1));assert.ok(ownEvents.some(e=>e.event.type==='permission'&&!e.event.decisionId))}await h.service.dispose();
});
test('native adapter preserves stable listing cursor and pagination metadata for list and search',async()=>{
 const calls=[];const cursor='a'.repeat(64)+':25';const adapter=createNativeControlAdapter({deviceControlCheckContext:async()=>{},deviceControlExecute:async input=>{calls.push(input);return {effect:'executed',result:{entries:[],recursive:false,hasMore:true,nextCursor:cursor}}}});
 for(const operation of ['file.list','file.search']){const result=await adapter.execute({context:{},operationId:'op:'+operation,operation,input:{resourceId:'directory:one',cursor,limit:25,...(operation==='file.search'?{query:'report'}:{})}});assert.equal(calls.at(-1).input.cursor,cursor);assert.equal(calls.at(-1).input.max,25);assert.equal(calls.at(-1).input.limit,undefined);assert.equal(result.result.hasMore,true);assert.equal(result.result.nextCursor,cursor)}
});
test('native adapter fails closed on old APK and verifies artifact byte metadata',async()=>{
 const old=createNativeControlAdapter({});await assert.rejects(old.installContext({}),{code:'device/version-unsupported'});
 const adapter=createNativeControlAdapter({deviceControlCheckContext:async()=>{},deviceControlReadArtifact:async()=>({offset:0,data:'YQ==',bytes:1,eof:true,sha256:'a'.repeat(64)})});const result=await adapter.readArtifact({},'image:a',0,65536);assert.equal(result.length,1);assert.equal(result.artifactId,'image:a');
 const bad=createNativeControlAdapter({deviceControlCheckContext:async()=>{},deviceControlReadArtifact:async()=>({offset:1,data:'YQ==',bytes:1,eof:true,sha256:'a'.repeat(64)})});await assert.rejects(bad.readArtifact({},'image:a',0,65536),{code:'device/conflict'});
});

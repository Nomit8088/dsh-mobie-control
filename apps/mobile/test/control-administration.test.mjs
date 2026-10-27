import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlService } from '../src/device/control-service.ts';
import { createControlAdministration, hostControlSourceId } from '../src/native/control-integration.ts';

const host = { hostId:'host-a',bindingId:'binding-a',hostName:'电脑 A' };
const owner = { ownerId:'owner:1',originInputId:'input:1',ownerEpoch:1,sessionId:'session:1',agentId:'agent:1',hostBootId:'boot:1' };
const document = { uri:'content://docs/document/one',flags:3,provider:'docs',documentId:'one',displayName:'账单.csv',userId:'serial:0',selection:'existing',mimeType:'text/csv',systemActions:['read','modify','rename','move','delete'] };
async function harness() {
 const memory=new Map(), contexts=new Map(), calls=[];let serial=0,chosen=document, finishPick;
 const native={
  deviceControlCapabilities:async()=>({apiLevel:34,accessibilityEnabled:true,screenshotSupported:true,windowScreenshotSupported:true,profileSupported:true,userId:'serial:0',workspacePath:'/private/device-workspace',submissionAdapters:[],mediaProjectionRequired:false}),
  deviceControlListApps:async()=>[{packageName:'example.maps',userId:'serial:0',displayName:'地图'}],
  deviceControlOpenAccessibilitySettings:async()=>{},ensureDevicePermission:async()=>false,
  safPickTree:async()=>({uri:'content://docs/tree/root',flags:1}),safPersistTree:async(...args)=>{calls.push(['persist-tree',...args])},
  safPersistDocument:async(...args)=>{calls.push(['persist-doc',...args])},
  deviceControlSelectDocument:async()=>chosen,
  deviceControlPickDocument:async()=>finishPick ? new Promise(resolve=>{finishPick.resolve=resolve}) : chosen,
 };
 const service=await createControlService({storage:{get:async k=>memory.get(k)??null,set:async(k,v)=>{memory.set(k,v)},delete:async k=>{memory.delete(k)},keys:async()=>[...memory.keys()]},id:()=>String(++serial),native:{installContext:async c=>{contexts.set(c.taskId,c)},invalidateTask:async t=>{contexts.delete(t)},revokeTask:async t=>{contexts.delete(t)},checkContext:async()=>{},execute:async()=>({effect:'executed',result:{}})}});
 const options={service,native,hostStore:{list:async()=>[host]},client:{phase:{kind:'offline'},currentHost:null},platform:{toolStates:async()=>[{id:'media.search',state:'partial'},{id:'calendar.read',state:'denied'}]},migrationPending:async()=>true};
 const control=await createControlAdministration(options);
 return {...control,service,native,calls,setChosen:v=>{chosen=v},beginPick:()=>{finishPick={};return finishPick},connect:()=>control.runtime.connect({sourceId:hostControlSourceId(host),hostId:host.hostId,bindingId:host.bindingId,hostBootId:'boot:1',connectionId:'conn:1',generation:1,deviceId:'phone',authLeaseExpiresAt:Date.now()+100000})};
}

test('administration discovers real resources and paired offline sources without granting capabilities',async()=>{
 const h=await harness();try {
 const s=await h.api.snapshot();assert.equal(s.grants.length,0);assert.equal(s.migrationPending,true);assert.equal(s.sources.find(r=>r.kind==='host').online,false);assert.equal(s.capabilities.find(r=>r.id==='media').status,'partial');
 assert.ok(s.resources.some(r=>r.resourceId==='resource:workspace'));assert.equal(s.capabilities.find(r=>r.id==='screen').status,'unconfigured');
 const apps=await h.api.listApps();assert.equal(apps[0].userId,'serial:0');assert.ok(!JSON.stringify(apps).includes('locator'));
 const after=await h.api.snapshot();assert.equal(after.grants.length,0);
 await h.api.saveGrant({sourceId:'local:assistant',resourceId:apps[0].resourceId,actions:['observe','act']});
 assert.deepEqual((await h.api.snapshot()).grants[0].actions,['act','observe']);
 }finally{await h.service.dispose()}
});
test('cancelled picker is not success; readonly OS tree cannot mint write or delete grants',async()=>{
 const h=await harness();try {
 h.setChosen(null);assert.equal(await h.api.pickResource({kind:'file',sourceId:'local:assistant',writable:false}),null);
 const tree=await h.api.pickResource({kind:'directory',sourceId:'local:assistant',writable:true});assert.deepEqual(tree.systemActions,['read']);assert.deepEqual(h.calls[0],['persist-tree','content://docs/tree/root',1]);
 await assert.rejects(h.api.saveGrant({sourceId:'local:assistant',resourceId:tree.resourceId,actions:['read','modify']}),{code:'device/permission-denied'});
 assert.equal((await h.api.snapshot()).grants.length,0);
 }finally{await h.service.dispose()}
});
test('phone request binds selected physical file and grants only on explicit decision',async()=>{
 const h=await harness();const runtime=await h.connect();try {
 const task=await runtime.rpc('device/control/open',{deviceId:'phone',owner});
 const pending=await runtime.rpc('device/control/permission/request',{taskId:task.taskId,taskGeneration:task.generation,requestKey:'bill',target:{kind:'intent',intent:{kind:'file',selection:'existing',displayNameHint:'账单.csv'}},actions:['read']});
 const selected=await h.api.selectRequestResource(pending.requestId);assert.equal(selected.resolvedResource.displayName,'账单.csv');assert.equal(selected.selectionChanged,false);assert.equal((await h.api.snapshot()).grants.length,0);
 await h.api.decideRequest({requestId:selected.requestId,selectionRevision:selected.selectionRevision,decision:'approved',acceptSelectionChange:false});
 const snapshot=await h.api.snapshot();assert.equal(snapshot.grants[0].lifetime,'task');assert.equal(snapshot.grants[0].taskId,task.taskId);
 assert.ok(!JSON.stringify(snapshot).includes('continuationId'));assert.ok(!JSON.stringify(snapshot).includes(document.uri));
 }finally{await runtime.disconnect();await h.service.dispose()}
});
test('selection mismatch remains explicit, and the approved replacement identifies the superseded request',async()=>{
 const h=await harness();const runtime=await h.connect();try {
 const task=await runtime.rpc('device/control/open',{deviceId:'phone',owner});const p=await runtime.rpc('device/control/permission/request',{taskId:task.taskId,taskGeneration:1,requestKey:'bill',target:{kind:'intent',intent:{kind:'file',selection:'existing',displayNameHint:'other.csv'}},actions:['read']});
 const selected=await h.api.selectRequestResource(p.requestId);assert.equal(selected.selectionChanged,true);assert.equal(selected.state,'superseded');assert.equal((await h.api.snapshot()).grants.length,0);
 await h.api.decideRequest({requestId:selected.requestId,selectionRevision:selected.selectionRevision,decision:'approved',acceptSelectionChange:true});
 assert.ok((await h.api.snapshot()).requests.some(r=>r.replacesRequestId===p.requestId&&r.state==='approved'));
 }finally{await runtime.disconnect();await h.service.dispose()}
});
test('late OS selection cannot register or authorize content after user stops the task',async()=>{
 const h=await harness();const runtime=await h.connect();try {
 const task=await runtime.rpc('device/control/open',{deviceId:'phone',owner});const p=await runtime.rpc('device/control/permission/request',{taskId:task.taskId,taskGeneration:1,requestKey:'bill',target:{kind:'intent',intent:{kind:'file',selection:'existing'}},actions:['read']});
 const wait=h.beginPick();const selecting=h.api.selectRequestResource(p.requestId);while(!wait.resolve)await new Promise(r=>setImmediate(r));
 await h.api.stopTask(task.taskId);wait.resolve(document);await assert.rejects(selecting);
 const snapshot=await h.service.snapshot();assert.equal(snapshot.grants.length,0);assert.ok(!snapshot.resources.some(r=>r.locator?.uri===document.uri));
 }finally{await runtime.disconnect();await h.service.dispose()}
});
test('runtime refuses mismatched device, boot, binding and never re-enables a revoked offline source',async()=>{
 const h=await harness();const runtime=await h.connect();try {
 await assert.rejects(runtime.rpc('device/control/open',{deviceId:'other-phone',owner}),{code:'device/identity-invalid'});
 await assert.rejects(runtime.rpc('device/control/open',{deviceId:'phone',owner:{...owner,hostBootId:'other-boot'}}),{code:'device/identity-invalid'});
 await h.api.setSourceEnabled(hostControlSourceId(host),false);await h.api.snapshot();
 await assert.rejects(runtime.rpc('device/control/open',{deviceId:'phone',owner}),{code:'device/permission-revoked'});
 assert.equal((await h.api.snapshot()).sources.find(r=>r.kind==='host').enabled,false);
 }finally{await runtime.disconnect();await h.service.dispose()}
});

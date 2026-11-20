import test from 'node:test';
import assert from 'node:assert/strict';
import { createControlService } from '../src/device/control-service.ts';
import { createControlAdministration } from '../src/native/control-integration.ts';

const document = { uri:'content://docs/document/one',flags:3,provider:'docs',documentId:'one',displayName:'账单.csv',userId:'serial:0',selection:'existing',mimeType:'text/csv',systemActions:['read','modify','rename','move','delete'] };
async function harness() {
 const memory=new Map(), contexts=new Map(), calls=[];let serial=0,chosen=document, finishPick;
 const permissions = [{id:'media',status:'partial',canAskAgain:true},{id:'calendar',status:'denied',canAskAgain:true}];
 const capabilities = {apiLevel:34,accessibilityEnabled:true,screenshotSupported:true,windowScreenshotSupported:true,profileSupported:true,userId:'serial:0',workspacePath:'/private/device-workspace',submissionAdapters:[],mediaProjectionRequired:false};
 const native={
  deviceControlCapabilities:async()=>({...capabilities}),
  deviceSystemPermissionStates:async()=>permissions.map(row=>({...row})),
  deviceControlListApps:async()=>[{packageName:'example.maps',userId:'serial:0',displayName:'地图'}],
  deviceControlOpenAccessibilitySettings:async()=>{calls.push(['accessibility-settings'])},
  deviceControlOpenPermissionSettings:async id=>{calls.push(['app-permission-settings',id])},
  ensureDevicePermission:async permission=>{calls.push(['request-permission',permission]);return false},
  safPickTree:async()=>({uri:'content://docs/tree/root',flags:1}),safPersistTree:async(...args)=>{calls.push(['persist-tree',...args])},
  safPersistDocument:async(...args)=>{calls.push(['persist-doc',...args])},
  deviceControlSelectDocument:async()=>chosen,
  deviceControlPickDocument:async()=>finishPick ? new Promise(resolve=>{finishPick.resolve=resolve}) : chosen,
 };
 const service=await createControlService({storage:{get:async k=>memory.get(k)??null,set:async(k,v)=>{memory.set(k,v)},delete:async k=>{memory.delete(k)},keys:async()=>[...memory.keys()]},id:()=>String(++serial),native:{installContext:async c=>{contexts.set(c.taskId,c)},invalidateTask:async t=>{contexts.delete(t)},revokeTask:async t=>{contexts.delete(t)},checkContext:async()=>{},execute:async()=>({effect:'executed',result:{}})}});
 const options={service,native,platform:{toolStates:async()=>[{id:'media.search',state:'partial'},{id:'calendar.read',state:'denied'}]},migrationPending:async()=>true};
 const control=await createControlAdministration(options);
 return {...control,service,native,calls,permissions,capabilities,setChosen:v=>{chosen=v},beginPick:()=>{finishPick={};return finishPick}};
}

test('system grants and source authorization remain independent, and refresh uses real OS metadata',async()=>{
 const h=await harness();try {
 h.permissions.forEach(row=>{row.status='granted';row.canAskAgain=false});
 const s=await h.api.snapshot();
 for(const id of ['media','calendar']) { const capability=s.capabilities.find(row=>row.id===id);assert.equal(capability.status,'unconfigured');assert.deepEqual(capability.systemPermission,{status:'granted',canAskAgain:false});assert.equal(await h.api.ensureSystemPermission(id),true); }
 assert.equal(h.calls.length,0);assert.equal(s.grants.length,0);
 h.permissions[0]={id:'media',status:'partial',canAskAgain:true};
 h.permissions[1]={id:'calendar',status:'denied',canAskAgain:false};
 const changed=await h.api.snapshot();assert.deepEqual(changed.capabilities.find(row=>row.id==='media').systemPermission,{status:'partial',canAskAgain:true});assert.deepEqual(changed.capabilities.find(row=>row.id==='calendar').systemPermission,{status:'denied',canAskAgain:false});
 assert.equal(changed.grants.length,0);
 }finally{await h.service.dispose()}
});
test('permission request is gated by actual canAskAgain and never navigates or grants a source',async()=>{
 const h=await harness();try {
 h.permissions[1].canAskAgain=false;
 assert.equal(await h.api.ensureSystemPermission('calendar'),false);assert.equal(h.calls.length,0);
 h.permissions[1].canAskAgain=true;
 await h.api.ensureSystemPermission('calendar');assert.deepEqual(h.calls,[['request-permission','android.permission.READ_CALENDAR']]);
 h.calls.length=0;await h.api.ensureSystemPermission('media');assert.deepEqual(h.calls,[['request-permission','android.permission.READ_MEDIA_IMAGES']]);
 h.calls.length=0;h.capabilities.accessibilityEnabled=false;
 assert.equal(await h.api.ensureSystemPermission('screen'),false);assert.equal(h.calls.length,0);
 assert.equal((await h.api.snapshot()).grants.length,0);
 }finally{await h.service.dispose()}
});
test('explicit system settings route independently of permission requests and reject unrelated capabilities',async()=>{
 const h=await harness();try {
 await h.api.openSystemPermissionSettings('screen');await h.api.openSystemPermissionSettings('media');await h.api.openSystemPermissionSettings('calendar');
 assert.deepEqual(h.calls,[['accessibility-settings'],['app-permission-settings','media'],['app-permission-settings','calendar']]);
 await assert.rejects(h.api.openSystemPermissionSettings('files'),{code:'protocol/args-invalid'});
 assert.equal((await h.api.snapshot()).grants.length,0);
 }finally{await h.service.dispose()}
});
test('screen unsupported reasons distinguish OS version from unsafe Android profile identity',async()=>{
 const h=await harness();try {
 h.capabilities.profileSupported=false;
 let screen=(await h.api.snapshot()).capabilities.find(row=>row.id==='screen');
 assert.equal(screen.status,'unsupported');assert.match(screen.detail,/用户资料/);assert.doesNotMatch(screen.detail,/系统版本不支持/);
 h.capabilities.profileSupported=true;h.capabilities.apiLevel=29;
 screen=(await h.api.snapshot()).capabilities.find(row=>row.id==='screen');assert.match(screen.detail,/Android 11/);assert.doesNotMatch(screen.detail,/用户资料无法安全验证/);
 }finally{await h.service.dispose()}
});
test('missing native permission metadata fails safely without guessing re-askability',async()=>{
 const h=await harness();try {
 delete h.native.deviceSystemPermissionStates;
 const calendar=(await h.api.snapshot()).capabilities.find(row=>row.id==='calendar');assert.deepEqual(calendar.systemPermission,{status:'denied',canAskAgain:false});
 assert.equal(await h.api.ensureSystemPermission('calendar'),false);assert.equal(h.calls.length,0);
 delete h.native.deviceControlOpenPermissionSettings;
 await assert.rejects(h.api.openSystemPermissionSettings('calendar'),{code:'device/version-unsupported'});
 }finally{await h.service.dispose()}
});

test('administration registers only the local assistant source and real resources without granting capabilities',async()=>{
 const h=await harness();try {
 const s=await h.api.snapshot();assert.equal(s.grants.length,0);assert.equal(s.migrationPending,true);
 assert.deepEqual(s.sources.map(r=>r.sourceId),['local:assistant']);assert.equal(s.sources[0].kind,'local');assert.equal(s.sources[0].online,true);assert.equal(s.sources[0].enabled,true);
 assert.equal(s.capabilities.find(r=>r.id==='media').status,'partial');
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
test('disabling the local source records a revocation and re-enabling is explicit',async()=>{
 const h=await harness();try {
 await h.api.setSourceEnabled('local:assistant',false);
 const disabled=await h.api.snapshot();
 const source=disabled.sources.find(r=>r.sourceId==='local:assistant');
 assert.equal(source.enabled,false);
 // The local source stays "online" because the phone itself is reachable; the
 // enabled flag is what gates grants and tasks.
 assert.equal(source.online,true);
 assert.ok(disabled.audit.some(a=>a.sourceId==='local:assistant'&&a.decision==='revoked'));
 await h.api.setSourceEnabled('local:assistant',true);
 const enabled=(await h.api.snapshot()).sources.find(r=>r.sourceId==='local:assistant');
 assert.equal(enabled.enabled,true);
 assert.ok((await h.api.snapshot()).audit.some(a=>a.decision==='enabled'));
 }finally{await h.service.dispose()}
});

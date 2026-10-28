import test from 'node:test';
import assert from 'node:assert/strict';
import { grantDraft, persistentActions, resourceAuthorization, categoryResources, categoryAuthorizationCount, changeGrantAction, systemPermissionView, activeRequest } from '../src/screens/device-control-model.ts';
const file={resourceId:'file:one',kind:'file',displayName:'Alpha.csv',identitySummary:'提供者',systemActions:['read','modify','delete']};
const app={resourceId:'app:one',kind:'app',displayName:'QQ',identitySummary:'com.qq',userId:'profile:one',systemActions:['observe','act']};
const snapshot=()=>({resources:[file,app,{...app,resourceId:'app:two',displayName:'Maps',identitySummary:'dev.maps'}],grants:[],tasks:[],requests:[]});
test('persistent editor unions only this source/resource persistent bits, preserving explicit delete',()=>{
 const s=snapshot();s.grants=[{sourceId:'a',resourceId:file.resourceId,lifetime:'persistent',actions:['read','delete']},{sourceId:'a',resourceId:file.resourceId,lifetime:'task',actions:['modify']},{sourceId:'b',resourceId:file.resourceId,lifetime:'persistent',actions:['modify']}];
 assert.deepEqual(grantDraft(s,'a',file),['read','delete']);assert.deepEqual(persistentActions(s,'a',file),['read','delete']);
 assert.deepEqual(grantDraft(s,'new-source',file),['read']);assert.equal(resourceAuthorization(s,'new-source',file),'未授权');
 s.grants=s.grants.filter(row=>row.lifetime==='task');assert.deepEqual(grantDraft(s,'a',file),['read']);assert.match(resourceAuthorization(s,'a',file),/仅当前任务：修改/);
});
test('action dependencies are deterministic and deleting remains independent',()=>{
 assert.deepEqual(changeGrantAction([], 'act',true),['observe','act']);
 assert.deepEqual(changeGrantAction(['observe','act','delete'],'observe',false),['delete']);
 assert.deepEqual(changeGrantAction(['read','modify','delete'],'modify',false),['read','delete']);
});
test('resource search is category-scoped, normalized, profile-aware and deduplicated',()=>{
 const s=snapshot();assert.deepEqual(categoryResources(s,'apps',undefined,' COM.QQ ').map(row=>row.resourceId),['app:one']);
 assert.deepEqual(categoryResources(s,'apps',undefined,'profile:one').map(row=>row.displayName),['Maps','QQ']);
 assert.deepEqual(categoryResources(s,'files',undefined,'qq'),[]);
 assert.deepEqual(categoryResources(s,'apps',[app,app],''),[app]);
 assert.deepEqual(categoryResources(s,'apps',[],''),[]);
 s.grants=[{sourceId:'a',resourceId:app.resourceId,lifetime:'persistent',actions:['observe']},{sourceId:'a',resourceId:app.resourceId,lifetime:'persistent',actions:['act']},{sourceId:'a',resourceId:'app:two',lifetime:'task',actions:['observe']}];
 assert.equal(categoryAuthorizationCount(s,'a','apps'),1);assert.equal(categoryAuthorizationCount(s,'b','apps'),0);
});
test('system permission and source configuration are not conflated; permanent denial never re-prompts',()=>{
 const cap={id:'media',label:'相册',status:'unconfigured',canRequestSystemPermission:true};
 assert.deepEqual(systemPermissionView(cap,true),{label:'系统权限状态待核对',action:'request',actionLabel:'检查系统权限'});
 for(const status of ['granted','partial'])assert.equal(systemPermissionView({...cap,systemPermission:{status,canAskAgain:true}},true).action,'settings');
 assert.equal(systemPermissionView({...cap,systemPermission:{status:'denied',canAskAgain:false}},true).action,'settings');
 assert.equal(systemPermissionView({...cap,systemPermission:{status:'denied',canAskAgain:false}},false).action,'none');
 assert.equal(systemPermissionView({...cap,systemPermission:{status:'unknown',canAskAgain:true}},true).action,'request');
 assert.equal(systemPermissionView({...cap,systemPermission:{status:'not_required',canAskAgain:false}},true).action,'none');
});
test('active request excludes inactive tasks, expiry and replaced intents',()=>{
 const s=snapshot(),req={requestId:'r:one',taskId:'t:one',state:'pending',deadlineAt:new Date(10_000).toISOString()};s.requests=[req];s.tasks=[{taskId:'t:one'}];
 assert.equal(activeRequest(s,'r:one',1),req);assert.equal(activeRequest(s,'r:one',10_000),undefined);
 s.requests.push({...req,requestId:'r:two',replacesRequestId:'r:one',state:'approved'});assert.equal(activeRequest(s,'r:one',1),undefined);
 s.requests=[req];s.tasks=[];assert.equal(activeRequest(s,'r:one',1),undefined);
});

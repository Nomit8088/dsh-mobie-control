import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { TaskJournal, taskHash } from '../../packages/mobile-protocol/lib/task-journal.js';
import { TaskService } from '../../packages/bot-runtime/lib/task-service.js';
import { TaskCommands, encodeTaskCommand } from '../../packages/bot-runtime/lib/task-command.js';
import { IsolatedHostCommands } from '../../packages/dsh-mobile-bridge/test/task-commit.fixture.ts';

test('lost bind then lost submit: reopen both sides and read each original command without replay',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'two-journals-'));
  const scope={platformId:'p',nodeId:'n',accountId:'a',botId:'b',spaceId:'dev',threadId:'topic',deviceId:'phone',
    deviceEpoch:4,accountEpoch:1,nodeEpoch:1,botGrantEpoch:2};
  const workspace={hostId:'mac',projectId:'demo',workspaceId:'w4',versionFamily:'4.5.x',title:'demo',registered:true,
    archived:false,online:true,environmentRevision:3,catalogRevision:5,grantEpoch:2,policyRevision:7,switchRevision:1,
    enforceableActions:['inspect'],connectorRevisions:{},skillIds:[]};
  const directory=[workspace];
  const source={messageId:'m',threadId:'topic',spaceId:'dev',sourceRevision:1,source:'human',text:'仅检查合成任务。'};
  const sources={assertAccess(){},async readMessage(id){return id==='m'?source:null;},async discover(){return directory;},
    matchesSnapshot(items,target){return isDeepStrictEqual(items,[source]) && directory.some(v=>isDeepStrictEqual(v,target));}};
  const now=()=>5000;
  let nodeDb,hostDb,service,node,host,journal,approved,sessionId;
  const writes=[];
  function open(readOnly=false) {
    nodeDb?.close();hostDb?.close();
    nodeDb=new DatabaseSync(join(dir,'node.db'));
    hostDb=new DatabaseSync(join(dir,'host.db'),{readOnly});
    journal=new TaskJournal(nodeDb);
    service=new TaskService({db:nodeDb,now});
    node=new TaskCommands(journal,service);
    host=new IsolatedHostCommands(hostDb,workspace.hostId,{now,async prepare(c){writes.push(c.kind);},
      verify:method=>({method,commandDigest:taskHash(approved),generation:1,expiresAt:6000,sessionId})});
  }
  t.after(()=>{nodeDb.close();hostDb.close();rmSync(dir,{recursive:true,force:true});});
  open();host.changeAuthority(0,true);
  const rpc=(m,args)=>service.handle(scope,`bot/task/${m}`,args,sources);
  const messageIds=['m'];
  const {routes:[{routeId}]}=await rpc('resolve',{messageIds});
  const {contextId}=await rpc('context/build',{messageIds,routeId,operationId:'build'});
  const {taskId,previewId,digest}=await rpc('prepare',{contextId,routeId,actions:['inspect'],operationId:'prepare'});
  await rpc('confirm',{taskId,previewId,digest,decision:'allow',operationId:'allow'});
  const grant=await service.authorized(scope,taskId,sources);
  for (const kind of ['bind','message']) {
    const expected=kind==='bind'?grant:{...grant,target:{...grant.target,sessionId},bindingRevision:grant.bindingRevision+1};
    approved=encodeTaskCommand(scope,expected,kind).command;
    const operation=node.send(scope,taskId,sources,async(c,p,only)=>{
      assert.equal(only,false);
      await host.run(c,p);
      throw Error('drop reply');
    });
    await assert.rejects(operation,{code:'dsh/result-unknown'});
    assert.equal(journal.status(approved).phase,'unknown');
    open(true);
    const ref={taskId,commandId:approved.commandId,requestId:journal.status(approved).requestId};
    const receipt=await node.status(scope,ref,sources,async(c,id)=>host.lookup(c,id));
    assert.equal(receipt.phase,kind==='bind'?'bound':'accepted');
    assert.equal(hostDb.prepare('SELECT total_changes() n').get().n,0);
    assert.equal(hostDb.prepare('SELECT count(*) n FROM host_commits').get().n,writes.length);
    assert.equal(nodeDb.prepare('SELECT count(*) n FROM task_commands').get().n,writes.length);
    if(kind==='bind') {
      assert.deepEqual(writes,['bind']);
      assert.equal(nodeDb.prepare('SELECT count(*) n FROM task_bindings').get().n,0);
      sessionId=receipt.sessionId;
      directory.push({...workspace,sessionId});
      open();
    } else assert.equal(receipt.sessionId,sessionId);
  }
  assert.deepEqual(writes,['bind','message']);
});

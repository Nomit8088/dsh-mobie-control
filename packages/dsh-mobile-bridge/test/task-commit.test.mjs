import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskJournal, taskHash } from '@dsh-mobile/protocol/task-journal';
import { IsolatedHostCommands } from './task-commit.fixture.ts';
import { assertAbruptExit } from './fixtures/abrupt-exit.mjs';

const denied = {code:'permission/denied'};
const hostModule = new URL('./task-commit.fixture.ts',import.meta.url).href;
const journalModule = import.meta.resolve('@dsh-mobile/protocol/task-journal');
const body = {contextId:'ctx', actions:['inspect'], text:'合成原文，不可复制进命令库'};
function fixture(t,kind) {
  const dir = mkdtempSync(join(tmpdir(),'host-commit-'));
  const path = join(dir,'host.db');
  const command = {platformId:'p',nodeId:'n',accountId:'owner',botId:'b',spaceId:'sp',hostId:'h',taskId:'t',
    revision:1,kind,commandId:'one',payloadDigest:taskHash(body)};
  const state = {generation:1,commandDigest:taskHash(command),expiresAt:200,...(kind==='message'?{sessionId:'s'}:{})};
  let now = 100;
  const authority = {verify:method=>({method,...state}),now:()=>now,async prepare(){}};
  const db = new DatabaseSync(path,{timeout:3000});
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const host = new IsolatedHostCommands(db,'h',authority);
  host.changeAuthority(0,true);
  const count = table => db.prepare(`SELECT count(*) n FROM ${table}`).get().n;
  const journal = new TaskJournal(db);
  return {dir,path,db,command,state,authority,host,count,journal,expire(){now=200;}};
}

function childCode(f,code) {
  return `import {DatabaseSync} from 'node:sqlite';
    import {IsolatedHostCommands} from '${hostModule}';
    import {TaskJournal} from '${journalModule}';
    const command=${JSON.stringify(f.command)}, body=${JSON.stringify(body)}, state=${JSON.stringify(f.state)};
    const db=new DatabaseSync('host.db',{timeout:3000});
    const authority={verify:method=>({method,...state}),now:()=>100,async prepare(){}};
    const host=new IsolatedHostCommands(db,'h',authority);
    ${code}`;
}

for (const kind of ['bind','message']) {
  for (const fault of ['revoke','regrant','expiry','method','digest','session','payload','async verifier']) {
    test(`${kind} rejects ${fault} after preparation and consumes the original intent`,async t=>{
      const f=fixture(t,kind);
      f.authority.prepare=async (_,payload)=>{
        await Promise.resolve();
        switch(fault) {
          case 'revoke': f.host.changeAuthority(1,false); break;
          case 'regrant': f.host.changeAuthority(1,false); f.state.generation=f.host.changeAuthority(2,true); break;
          case 'expiry': f.expire(); break;
          case 'method': f.state.method='task/discover'; break;
          case 'digest': f.state.commandDigest='other'; break;
          case 'session': f.state.sessionId='other'; break;
          case 'payload': payload.text='changed'; break;
          case 'async verifier': f.authority.verify=async method=>({method,...f.state}); break;
        }
      };
      await assert.rejects(f.host.run(f.command,body),denied);
      assert.equal(f.journal.status(f.command).phase,'unknown');
      assert.equal(f.count('host_commits'),0);
      if (fault==='regrant') {
        assert.equal((await f.host.run(f.command,body)).phase,'unknown');
        assert.throws(()=>f.host.changeAuthority(1,true),denied);
      }
    });
  }

  test(`${kind} rejects unapproved input before registering any intent`,async t=>{
    const f=fixture(t,kind);
    for(const field of ['hostId','taskId','accountId','botId','spaceId','nodeId','commandId','revision','payloadDigest'])
      await assert.rejects(f.host.run({...f.command,[field]:'other'},body),denied);
    await assert.rejects(f.host.run(f.command,{...body,actions:['writeCode']}),denied);
    assert.equal(f.host.lookup(f.command,'missing'),null);
    assert.equal(f.count('task_commands'),0);
  });

  for(const scenario of ['race','revoke','commit first']) test(`${kind} two processes: ${scenario}`,{timeout:15000},async t=>{
    const f=fixture(t,kind);
    const code=childCode(f,`
      authority.prepare=async()=>{process.send('ready');await new Promise(r=>process.once('message',r))};
      try {process.send(await host.run(command,body));} catch(e) {process.send({code:e.code});}
      db.close();process.disconnect();`);
    const child=spawn(process.execPath,['--input-type=module','-e',code],{cwd:f.dir,stdio:['ignore','ignore','inherit','ipc']});
    const exit=once(child,'exit');
    try {
      assert.equal((await Promise.race([once(child,'message'),exit]))[0],'ready');
      if(scenario==='race') {
        f.authority.prepare=assert.fail;
        assert.equal((await f.host.run(f.command,body)).phase,'unknown');
      }
      if(scenario==='revoke') f.host.changeAuthority(1,false);
      const answer=once(child,'message');child.send('continue');
      const [result]=await Promise.race([answer,exit]);
      if(scenario==='revoke') assert.deepEqual(result,denied);
      else {
        assert.deepEqual(f.host.lookup(f.command,result.requestId),result);
        if(scenario==='commit first') {
          f.host.changeAuthority(1,false);
          assert.throws(()=>f.host.lookup(f.command,result.requestId),denied);
        }
      }
      assert.equal((await exit)[0],0);
      assert.equal(f.count('host_commits'),scenario==='revoke'?0:1);
      assert.equal(f.count('task_commands'),1);
    } finally {if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');await exit;}
  });

  for(const point of ['intent','before commit','before projection','lost reply']) test(`${kind} abrupt exit ${point}, reopen both journals`,t=>{
    const f=fixture(t,kind);
    const code=childCode(f,`
      const node=new TaskJournal(new DatabaseSync('node.db'));
      node.begin(command);
      import {writeSync} from 'node:fs';
      const crash=()=>{
        writeSync(1,'${point}');
        process.kill(process.pid,'SIGKILL');
      };
      if('${point}'==='intent') authority.prepare=crash;
      db.function('crash',crash);
      if('${point}'==='before commit') db.exec('CREATE TEMP TRIGGER stop BEFORE INSERT ON host_commits BEGIN SELECT crash(); END');
      if('${point}'==='before projection') db.exec('CREATE TEMP TRIGGER stop BEFORE UPDATE ON task_commands BEGIN SELECT crash(); END');
      await host.run(command,body);
      if('${point}'==='lost reply') crash();`);
    const child=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:f.dir,timeout:10000});
    assertAbruptExit(child,point);
    const db=new DatabaseSync(f.path,{readOnly:true}), node=new DatabaseSync(join(f.dir,'node.db'));
    try {
      const reader=new IsolatedHostCommands(db,'h',f.authority);
      const journal=new TaskJournal(node),{requestId}=journal.status(f.command);
      assert.throws(()=>reader.lookup(f.command,'wrong'),denied);
      const value=reader.lookup(f.command,requestId);
      const committed=['before projection','lost reply'].includes(point);
      assert.equal(value.phase,committed?(kind==='bind'?'bound':'accepted'):'unknown');
      if(committed) assert.deepEqual(journal.record(f.command,value),value);
      assert.deepEqual(reader.lookup(f.command,requestId),value);
      assert.equal(f.count('host_commits'),Number(committed));
      assert.equal(db.prepare('SELECT total_changes() n').get().n,0);
      assert.equal(f.journal.status(f.command).phase,point==='lost reply'?value.phase:'unknown');
    } finally {node.close();db.close();}
  });
}

for(const kind of ['bind','message']) {
  test(`${kind} cached evidence requires separate status authority and matching generation`,async t=>{
    const f=fixture(t,kind);
    const original=await f.host.run(f.command,body);
    assert.deepEqual(await f.host.run(f.command,body),original);
    f.state.method=kind==='bind'?'task/bind':'task/submit';
    assert.throws(()=>f.host.lookup(f.command,original.requestId),denied);
    await assert.rejects(f.host.run(f.command,body),denied);
    f.state.method='task/status';
    assert.deepEqual(f.host.lookup(f.command,original.requestId),original);
    await assert.rejects(f.host.run(f.command,body),denied);
    f.host.changeAuthority(1,false);
    f.state.generation=f.host.changeAuthority(2,true);
    assert.throws(()=>f.host.lookup(f.command,original.requestId),denied);
    assert.equal(f.count('host_commits'),1);
  });
  test(`${kind} cannot switch to a renewed lease during preparation`,async t=>{
    const f=fixture(t,kind);
    f.authority.prepare=async()=>{f.expire();f.state.expiresAt=300;};
    await assert.rejects(f.host.run(f.command,body),denied);
    assert.equal(f.count('host_commits'),0);
  });
  test(`${kind} divergent committed coordinates cannot complete a read`,async t=>{
    const f=fixture(t,kind);
    const result=await f.host.run(f.command,body);
    f.db.exec("UPDATE host_commits SET session_id='other'");
    assert.throws(()=>f.host.lookup(f.command,result.requestId),denied);
  });
}

import { sign } from 'node:crypto';
import { botTaskSigningBytes, verifyBotTaskLease } from '@dsh-mobile/protocol';
import { newKey, trustKey, trustKeyset, verifyRaw } from '../../mobile-protocol/test/trust-fixtures.mjs';

// Synthetic trusted provider. No platform registration or task transport.
for (const fault of ['none','signature','policy','device','scope','owner','membership','method','availability']) {
  test(`signed task admission after final wait: ${fault}`,async t=>{
    const issuer='platform-fixture', gateway=newKey(), host=newKey();
    const hostId=`h_${host.kid.slice(0,32)}`,accountId=`acc_${'A'.repeat(22)}`,nodeId=`bn_${'b'.repeat(32)}`;
    const scope={platformId:issuer,accountId,nodeId,botId:'bot',spaceId:'sp',threadId:'thread',deviceId:'phone',
      deviceEpoch:1,nodeEpoch:4,accountEpoch:1,botGrantEpoch:2};
    const command={platformId:issuer,accountId,nodeId,botId:'bot',spaceId:'sp',hostId,taskId:'task_1',revision:1,
      kind:'message',commandId:'msg',payloadDigest:taskHash({...body,scope})};
    const authEpoch={account:1,host:2,membership:3,node:4};
    const policy={scope:structuredClone(scope),revision:3,owner:accountId,epochs:{...authEpoch},idle:true};
    const ctx={issuer,hostId,accountId,nodeId,grantEpoch:2,verify:verifyRaw,time:{now:1000,lastTrustedNow:1000,trusted:true},
      keyset:trustKeyset(issuer,[trustKey(gateway.publicKey)])};
    const unsigned={schemaVersion:1,issuer,kid:gateway.kid,purpose:'bot-task-lease',audience:{kind:'host',hostId},payload:{
      schemaVersion:1,accountId,hostId,nodeId,nodeKeyFingerprint:'b'.repeat(64),hostPublicKey:host.publicKey,authEpoch,
      botHostGrantEpoch:2,issuedAt:1000,expiresAt:26000,policyRevision:3,capabilities:['task/submit','task/status'],
      purpose:'task',taskId:command.taskId,scopeDigest:taskHash(scope),leaseId:`lease_${'A'.repeat(22)}`,
      requestedCaps:['task/submit','task/status'],tailnetEndpoint:'wss://host.test.ts.net:8123/mobile/bot-v2',tlsSpkiSha256B64:'A'.repeat(43)}};
    const issue=()=>({...unsigned,signature:sign(null,botTaskSigningBytes(unsigned),gateway.privateKey).toString('base64url')});
    let proof=issue(), prepared=0;
    const db=new DatabaseSync(':memory:');
    t.after(()=>db.close());
    const commands=new IsolatedHostCommands(db,hostId,{
      verify(method){
        const lease=verifyBotTaskLease(proof,ctx);
        if (!lease || lease.purpose!=='task' || lease.taskId!==command.taskId || !lease.requestedCaps.includes(method)
          || lease.scopeDigest!==taskHash(policy.scope) || lease.policyRevision!==policy.revision || policy.owner!==accountId
          || taskHash(policy.epochs)!==taskHash(lease.authEpoch) || (method!=='task/status' && !policy.idle)) return;
        return {commandDigest:taskHash(command),method,generation:1,expiresAt:lease.expiresAt,sessionId:'s'};
      },
      now:()=>ctx.time.now,
      async prepare(){
        await Promise.resolve();prepared++;
        if(fault==='signature') proof.signature='A'.repeat(86);
        if(fault==='policy') policy.revision++;
        if(fault==='device') policy.scope.deviceEpoch++;
        if(fault==='scope') policy.scope.threadId='other';
        if(fault==='owner') policy.owner='other';
        if(fault==='membership') policy.epochs.membership++;
        if(fault==='method') {unsigned.payload.requestedCaps=['task/status'];proof=issue();}
        if(fault==='availability') policy.idle=false;
      }
    });
    commands.changeAuthority(0,true);
    const operation=commands.run(command,{...body,scope});
    if(fault==='none') assert.equal((await operation).phase,'accepted');
    else await assert.rejects(operation,denied);
    assert.equal(prepared,1);
    assert.equal(db.prepare('SELECT count(*) n FROM host_commits').get().n,Number(fault==='none'));
  });
}

for (const kind of ['bind','message']) test(`${kind} a competing process cannot revoke inside final admission`,async t=>{
  const f=fixture(t,kind);
  let prepared=false, observed=false;
  f.authority.prepare=async()=>{prepared=true;};
  f.authority.verify=method=>{
    if(prepared && !observed){
      assert.equal(f.db.isTransaction,true);
      const code=childCode(f,`
        db.exec('PRAGMA busy_timeout=25');
        try { host.changeAuthority(1,false);process.exitCode=1; }
        catch(e) { if(e.errcode!==5) throw e; }
        db.close();`);
      const child=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:f.dir,timeout:10000});
      assert.equal(child.status,0,child.stderr.toString());
      observed=true;
    }
    return {method,...f.state};
  };
  await f.host.run(f.command,body);
  assert.equal(observed,true);
  assert.equal(f.count('host_commits'),1);
  assert.equal(f.host.changeAuthority(1,false),2);
});

for (const fault of ['ignore','generation','enabled']) test(`authority rejects silent ${fault} and rolls back`,t=>{
  const f=fixture(t,'bind');
  const trigger=fault==='ignore'?'BEFORE UPDATE ON host_authority BEGIN SELECT RAISE(IGNORE)':
    `AFTER UPDATE ON host_authority BEGIN UPDATE host_authority SET ${fault}=1`;
  f.db.exec(`CREATE TEMP TRIGGER fault ${trigger}; END`);
  assert.throws(()=>f.host.changeAuthority(1,false),denied);
  assert.equal(f.db.isTransaction,false);
  assert.deepEqual({...f.db.prepare('SELECT * FROM host_authority').get()},{host:'h',generation:1,enabled:1});
});

for (const kind of ['bind','message']) {
  for (const fault of ['ignore','request_id','command_digest','generation','session_id','ignore proof','rewrite proof']) {
    test(`${kind} rolls back incomplete effect: ${fault}`,async t=>{
      const f=fixture(t,kind);
      f.db.exec('CREATE TABLE host_commit_proofs (command_id TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT');
      const table=fault.includes('proof')?'host_commit_proofs':'host_commits';
      const field=table==='host_commits'?fault:'digest';
      const trigger=fault.startsWith('ignore')?`BEFORE INSERT ON ${table} BEGIN SELECT RAISE(IGNORE)`:
        `AFTER INSERT ON ${table} BEGIN UPDATE ${table} SET ${field}=${fault==='generation'?2:"'other'"}`;
      f.db.exec(`CREATE TEMP TRIGGER fault ${trigger}; END`);
      await assert.rejects(f.host.run(f.command,body),denied);
      assert.equal(f.db.isTransaction,false);
      assert.equal(f.count('host_commits'),0);
      assert.equal(f.count('host_commit_proofs'),0);
      assert.equal(f.journal.status(f.command).phase,'unknown');
      f.authority.prepare=assert.fail;
      assert.equal((await f.host.run(f.command,body)).phase,'unknown');
    });
  }

  for(const projected of [false,true]) test(`${kind} legacy row without proof denied with projected=${projected}`,async t=>{
    const f=fixture(t,kind);
    const {requestId}=f.journal.begin(f.command).receipt;
    f.db.prepare('INSERT INTO host_commits VALUES(?,?,?,?,?)').run('one',requestId,f.state.commandDigest,1,'s');
    if(projected) f.journal.record(f.command,{requestId,phase:kind==='bind'?'bound':'accepted',sessionId:'s'});
    const db=new DatabaseSync(f.path,{readOnly:true});
    try {
      const reader=new IsolatedHostCommands(db,'h',f.authority);
      assert.throws(()=>reader.lookup(f.command,requestId),denied);
      assert.equal(db.prepare('SELECT total_changes() n').get().n,0);
    } finally {db.close();}
    f.authority.prepare=assert.fail;
    await assert.rejects(f.host.run(f.command,body),denied);
    assert.equal(f.db.prepare("SELECT name FROM sqlite_schema WHERE name='host_commit_proofs'").get(),undefined);
  });

  for(const orphan of ['proof','commit','both','proof with intent','commit with intent']) {
    test(`${kind} orphan evidence cannot replay: ${orphan}`,async t=>{
      const f=fixture(t,kind);
      const {requestId}=await f.host.run(f.command,body);
      if(orphan.startsWith('proof')) f.db.exec('DELETE FROM host_commits');
      if(orphan.startsWith('commit')) f.db.exec('DELETE FROM host_commit_proofs');
      if(!orphan.includes('intent')) f.db.exec('DELETE FROM task_commands');
      let prepares=0;
      f.authority.prepare=async()=>{prepares++};
      assert.throws(()=>f.host.lookup(f.command,requestId),denied);
      await assert.rejects(f.host.run(f.command,body),denied);
      assert.equal(prepares,0);
      assert.equal(f.count('task_commands'),Number(orphan.includes('intent')));
    });
  }
}

test('bind after projection interruption requires independent generated session proof',async t=>{
  const f=fixture(t,'bind');
  f.db.exec("CREATE TEMP TRIGGER stop BEFORE UPDATE ON task_commands BEGIN SELECT RAISE(ABORT,'stop'); END");
  await assert.rejects(f.host.run(f.command,body),/stop/);
  const {requestId,phase}=f.journal.status(f.command);
  assert.equal(phase,'unknown');
  const initial=f.host.lookup(f.command,requestId);
  assert.equal(initial.phase,'bound');
  f.db.exec("UPDATE host_commits SET session_id='different'");
  assert.throws(()=>f.host.lookup(f.command,requestId),denied);
  await assert.rejects(f.host.run(f.command,body),denied);
});

for(const final of ['completed','failed','cancelled']) test(`message progress through ${final} retains turn and sequence on duplicate and read-only restart`,async t=>{
  const f=fixture(t,'message');
  const accepted=await f.host.run(f.command,body);
  f.authority.prepare=assert.fail;
  let sourceSeq=0;
  for(const phase of ['queued','running',final]) {
    const next={...accepted,phase,turnId:'turn-1',sourceSeq:++sourceSeq};
    assert.deepEqual(f.journal.record(f.command,next),next);
    assert.deepEqual(f.host.lookup(f.command,next.requestId),next);
    assert.deepEqual(await f.host.run(f.command,body),next);
    assert.deepEqual(f.journal.record(f.command,{...next,phase:'accepted',sourceSeq:0}),next);
    assert.throws(()=>f.journal.record(f.command,{...next,turnId:'foreign'}));
    const db=new DatabaseSync(f.path,{readOnly:true});
    try {
      const reader=new IsolatedHostCommands(db,'h',f.authority);
      assert.deepEqual(reader.lookup(f.command,next.requestId),next);
      assert.equal(db.prepare('SELECT total_changes() n').get().n,0);
    } finally {db.close();}
  }
  f.state.method='task/submit';
  await assert.rejects(f.host.run(f.command,body),denied);
  assert.equal(f.count('host_commits'),1);
});

for(const kind of ['bind','message']) test(`${kind} ignored projection cannot report success or replay`,async t=>{
  const f=fixture(t,kind);
  f.db.exec('CREATE TEMP TRIGGER stop BEFORE UPDATE ON task_commands BEGIN SELECT RAISE(IGNORE); END');
  await assert.rejects(f.host.run(f.command,body),/receipt update not committed/);
  const {requestId,phase}=f.journal.status(f.command);
  assert.equal(phase,'unknown');
  f.authority.prepare=assert.fail;
  const durable=f.host.lookup(f.command,requestId);
  assert.equal(durable.phase,kind==='bind'?'bound':'accepted');
  assert.deepEqual(await f.host.run(f.command,body),durable);
  assert.equal(f.count('host_commits'),1);
});

test('unverified progress injected during projection is rejected even with status admission',async t=>{
  const f=fixture(t,'message');
  f.state.method='task/submit';
  f.db.exec(`CREATE TEMP TRIGGER progress AFTER UPDATE ON task_commands BEGIN
    UPDATE task_commands SET receipt=json_set(receipt,'$.phase','running','$.turnId','t','$.sourceSeq',3); END`);
  await assert.rejects(f.host.run(f.command,body),/invalid persisted receipt/);
  f.state.method='task/status';
  const id=f.db.prepare('SELECT request_id FROM task_commands').get().request_id;
  assert.throws(()=>f.host.lookup(f.command,id),/invalid persisted receipt/);
});

test('final status check observes revoke after leaving read snapshot',async t=>{
  const f=fixture(t,'bind');
  const {requestId}=await f.host.run(f.command,body);
  let calls=0;
  f.authority.verify=method=>{
    if(++calls===2) f.host.changeAuthority(1,false);
    return {method,...f.state};
  };
  assert.throws(()=>f.host.lookup(f.command,requestId),denied);
  assert.equal(calls,2);
});

test('status rejects single-row corruption of the original terminal turn',async t=>{
  const f=fixture(t,'message');
  const initial=await f.host.run(f.command,body);
  const done={...initial,phase:'completed',turnId:'turn-1',sourceSeq:3};
  f.journal.record(f.command,done);
  assert.throws(()=>f.journal.record(f.command,{...done,sourceSeq:999}),/conflicting/);
  assert.deepEqual(f.host.lookup(f.command,initial.requestId),done);
  f.db.exec("UPDATE task_commands SET receipt=json_set(receipt,'$.turnId','foreign','$.sourceSeq',15)");
  assert.throws(()=>f.host.lookup(f.command,initial.requestId),/invalid persisted/);
});

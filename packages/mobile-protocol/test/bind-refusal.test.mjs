import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { TaskJournal, bindRefusalProof, verifyBindRefusal, isTaskReceipt, taskHash, taskRefusal } from '../lib/task-journal.js';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const journal = new TaskJournal(db);
  const scope = { platformId:'p', accountId:'a', nodeId:'n', botId:'b', spaceId:'s' };
  const target = { hostId:'h', workspaceId:'w', projectId:'project', versionFamily:'v', grantEpoch:1 };
  const payload = { scope, target, grantId:'g', actions:['inspect'], contextId:'ctx', contextDigest:taskHash([]), expiresAt:1000 };
  const taskId = 't', commandId = taskHash([taskId,'bind','initial']);
  const command = { ...scope, hostId:'h', taskId, commandId, kind:'bind', revision:1, payloadDigest:taskHash(payload) };
  const { fresh, receipt } = journal.begin(command);
  assert.equal(fresh,true);
  const original = { taskId, commandId, requestId:receipt.requestId };
  const targetDigest = taskHash(target);
  const ctx = { command, original, payload, targetDigest, hostVersion:'task.bindRefusal/v1', nodeVersion:'task.bindRefusal/v1' };
  const decision = { ...original, targetDigest, payloadDigest:command.payloadDigest, stage:'refused-before-create', sourceSeq:1, refusal:'busy' };
  return { db, journal, ctx, decision };
}

for (const first of ['refused-before-create','creating']) {
  test(`intent then ${first}: one decision, no replay after lost response`, t => {
    const { db, journal, ctx, decision } = fixture(t);
    db.exec("CREATE TABLE gate(stage TEXT); INSERT INTO gate VALUES ('pending')");
    let creates = 0;
    function decide(stage) {
      if (!db.prepare("UPDATE gate SET stage=? WHERE stage='pending'").run(stage).changes) return false;
      if (stage === 'creating') creates++; // create succeeded, response lost
      return true;
    }
    assert.ok(decide(first));
    assert.equal(decide('refused-before-create'),false);
    assert.equal(decide('creating'),false);
    const prior = [];
    for (let i=0; i<3; i++) {
      assert.equal(journal.begin(ctx.command).fresh,false);
      const reply = bindRefusalProof(ctx,{ ...decision, ...db.prepare('SELECT stage FROM gate').get() });
      assert.equal(verifyBindRefusal(ctx,reply,prior),first === 'creating' ? 'unknown' : 'refused');
      if (reply) prior.push(structuredClone(reply));
      assert.equal(journal.status(ctx.command).phase,'unknown');
    }
    assert.equal(creates,first === 'creating' ? 1 : 0);
  });
}

test('detached proof binds original IDs, exact target, payload, scope and revision', t => {
  const { ctx, decision, journal } = fixture(t);
  const proof = bindRefusalProof(ctx,decision);
  const { command, original, payload } = ctx;
  assert.equal(proof.sessionId,'s_' + createHash('sha256').update(command.commandId+'\0'+original.requestId).digest('hex').slice(0,32));
  assert.equal(isTaskReceipt(command,proof),false);
  assert.throws(() => journal.record(command,proof));
  for (const key of Object.keys(original)) {
    assert.equal(verifyBindRefusal({...ctx,original:{...original,[key]:'other'}},proof,[]),'unknown');
  }
  for (const key of Object.keys(command)) {
    const changed = {...command,[key]:key === 'revision' ? 2 : key === 'kind' ? 'message' : taskHash('other')};
    assert.equal(verifyBindRefusal({...ctx,command:changed},proof,[]),'unknown');
  }
  for (const change of [{actions:['test']},{contextId:'other'},{target:{...payload.target,workspaceId:'other'}}]) {
    assert.equal(verifyBindRefusal({...ctx,payload:{...payload,...change}},proof,[]),'unknown');
  }
  for (const change of [{sessionId:'existing'},{hostId:'other'},{workspaceId:''},{grantEpoch:'1'}]) {
    const target = {...payload.target,...change};
    const altered = {...payload,target};
    const payloadDigest = taskHash(altered), targetDigest = taskHash(target);
    assert.equal(bindRefusalProof({...ctx,payload:altered,command:{...command,payloadDigest},targetDigest},
      {...decision,payloadDigest,targetDigest}),null);
  }
  assert.equal(verifyBindRefusal({...ctx,targetDigest:taskHash('other')},proof,[]),'unknown');
});

test('missing negotiation, ordinary cancellation, absent evidence and contradictions stay unknown', t => {
  const { ctx, decision } = fixture(t);
  const proof = bindRefusalProof(ctx,decision);
  const other = bindRefusalProof(ctx,{...decision,refusal:'unverified'});
  assert.equal(verifyBindRefusal(ctx,other,[]),'refused');
  for (const key of ['hostVersion','nodeVersion']) for (const version of [undefined,true,'task.bindRefusal/v2']) {
    const old = {...ctx,[key]:version};
    assert.equal(bindRefusalProof(old,decision),null);
    assert.equal(verifyBindRefusal(old,proof,[]),'unknown');
  }
  const cancelled = {requestId:proof.requestId,sessionId:proof.sessionId,phase:'cancelled',sourceSeq:1};
  for (const value of [null,undefined,{error:'permission/denied'},cancelled,
    taskRefusal(ctx.command,proof.requestId,proof.sessionId,1,'busy'),{...proof,turnId:'turn'},
    {...proof,created:true},{...proof,stage:'creating'},{...proof,sourceSeq:0},{...proof,sourceSeq:1.5},
    ...Object.keys(proof).map(key => ({...proof,[key]:'other'}))]) {
    assert.equal(verifyBindRefusal(ctx,value,[]),'unknown');
  }
  for (const conflict of [other,bindRefusalProof(ctx,{...decision,sourceSeq:2}),cancelled,
    {...cancelled,phase:'bound'},{stage:'creating'}]) {
    assert.equal(verifyBindRefusal(ctx,proof,[proof,conflict]),'unknown');
  }
});
